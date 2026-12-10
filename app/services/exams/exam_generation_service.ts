import { lockExamOwner, pruneUnfinishedAttempts } from '#services/exams/exam_attempt_lifecycle'
import { randomInt } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import Answer from '#models/answer'
import AnswerQuestion from '#models/answer_question'
import ExamAttempt from '#models/exam_attempt'
import Question from '#models/question'
import type Subject from '#models/subject'
import { InvalidExamInputError } from '#services/exams/invalid_exam_input_error'
import { AttemptConflictError } from '#services/exams/attempt_conflict_error'
import {
  DEFAULT_EXAM_RULE,
  MAX_UNFINISHED_ATTEMPTS,
  type ExamMode,
  getSubjectExamRule,
} from '#services/exams/exam_config'

export type GeneratedQuestionOption = {
  name: string
  order: string
}

export type GeneratedQuestion = {
  id: number
  question: string
  exam: string
  image: string
  question_type: string
  options: GeneratedQuestionOption[]
}

export type GenerateExamParams = {
  subject: Subject
  mode: ExamMode
  userId: number | null
  nOfQuestions: number | null
  filter: string | null
  attemptId?: string
  penalizingFactor?: number | null
}

export default class ExamGenerationService {
  async generate(params: GenerateExamParams): Promise<GeneratedQuestion[]> {
    if (params.attemptId && params.userId === null)
      throw new AttemptConflictError('Authentication required for stored attempts')
    let selectedQuestions: Question[] = []

    if (params.mode === 'realistic') {
      selectedQuestions = await this.generateRealistic(params.subject)
    } else if (params.mode === 'new') {
      selectedQuestions = await this.generateNew(
        params.subject.id,
        params.userId!,
        DEFAULT_EXAM_RULE.n_of_questions
      )
    } else if (params.mode === 'wrong') {
      selectedQuestions = await this.generateWrong(
        params.subject.id,
        params.userId!,
        DEFAULT_EXAM_RULE.n_of_questions
      )
    } else if (params.mode === 'hard') {
      selectedQuestions = await this.generateHard(
        params.subject.id,
        DEFAULT_EXAM_RULE.n_of_questions
      )
    } else if (params.mode === 'custom') {
      selectedQuestions = await this.generateCustom(
        params.subject.id,
        params.userId!,
        params.nOfQuestions!,
        params.filter
      )
    } else {
      selectedQuestions = await this.generateDefault(params.subject.id)
    }

    const selected = this.shuffle(selectedQuestions)
    const result = this.serializeQuestions(selected)
    if (params.attemptId) {
      try {
        await db.transaction(async (trx) => {
          await lockExamOwner(trx, params.userId!)
          const existing = await ExamAttempt.query({ client: trx })
            .where('user_id', params.userId!)
            .where('id', params.attemptId!)
            .first()
          if (existing)
            throw new AttemptConflictError('Attempt ID already exists; recover it or use a new ID')
          await pruneUnfinishedAttempts(trx, params.userId!)
          const pending = await ExamAttempt.query({ client: trx })
            .where('user_id', params.userId!)
            .whereNull('result')
            .count('* as total')
            .firstOrFail()
          const slotsNeeded = Number(pending.$extras.total) - MAX_UNFINISHED_ATTEMPTS + 1
          if (slotsNeeded > 0) {
            // The owner lock serializes eviction with grading, saves and account deletion.
            const oldest = await ExamAttempt.query({ client: trx })
              .where('user_id', params.userId!)
              .whereNull('result')
              .orderBy('updated_at')
              .orderBy('row_id')
              .limit(slotsNeeded)
            await ExamAttempt.query({ client: trx })
              .where('user_id', params.userId!)
              .whereNull('result')
              .whereIn(
                'row_id',
                oldest.map((attempt) => attempt.rowId)
              )
              .delete()
          }
          await ExamAttempt.create(
            {
              id: params.attemptId,
              userId: params.userId!,
              subjectId: params.subject.id,
              mode: params.mode,
              snapshot: {
                nOfQuestions: params.nOfQuestions,
                penalizingFactor: params.penalizingFactor ?? (params.mode === 'custom' ? 0 : null),
                questions: result.map((item) => {
                  const source = selected.find((question) => question.id === item.id)
                  if (!source) throw new Error(`Snapshot question ${item.id} is unavailable`)
                  return {
                    ...item,
                    correctOption: source.correctOption,
                    options: item.options.map((option) => {
                      const canonical = source.options.find((value) => value.order === option.order)
                      if (!canonical)
                        throw new Error(
                          `Snapshot option ${option.order} is unavailable for question ${item.id}`
                        )
                      return { ...option, id: canonical.id }
                    }),
                  }
                }),
              },
            },
            { client: trx }
          )
        })
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '23505')
          throw new AttemptConflictError('Attempt ID already exists; recover it or use a new ID')
        throw error
      }
    }
    return result
  }

  private async generateDefault(subjectId: number): Promise<Question[]> {
    const eligibleQuestions = await this.loadEligibleQuestions(
      subjectId,
      DEFAULT_EXAM_RULE.minimum_options
    )
    return this.takeRandom(eligibleQuestions, DEFAULT_EXAM_RULE.n_of_questions)
  }

  private async generateRealistic(subject: Subject): Promise<Question[]> {
    const subjectRule = getSubjectExamRule(subject.slug)
    const eligibleQuestions = await this.loadEligibleQuestions(
      subject.id,
      subjectRule.minimum_options
    )
    return this.takeRandom(eligibleQuestions, subjectRule.n_of_questions)
  }

  private async generateNew(
    subjectId: number,
    userId: number,
    nOfQuestions: number
  ): Promise<Question[]> {
    const eligibleQuestions = await this.loadEligibleQuestions(
      subjectId,
      DEFAULT_EXAM_RULE.minimum_options
    )
    const answeredQuestionIds = await this.getAnsweredQuestionIds(userId, subjectId)

    const unseenQuestions = eligibleQuestions.filter(
      (question) => !answeredQuestionIds.has(question.id)
    )
    return this.fillFromPools(unseenQuestions, eligibleQuestions, nOfQuestions)
  }

  private async generateWrong(
    subjectId: number,
    userId: number,
    nOfQuestions: number
  ): Promise<Question[]> {
    const eligibleQuestions = await this.loadEligibleQuestions(
      subjectId,
      DEFAULT_EXAM_RULE.minimum_options
    )
    const latestQuestionStatus = await this.getLatestQuestionWrongStatus(userId, subjectId)

    const wrongQuestions = eligibleQuestions.filter(
      (question) => latestQuestionStatus.get(question.id) === true
    )
    return this.fillFromPools(wrongQuestions, eligibleQuestions, nOfQuestions)
  }

  private async generateHard(subjectId: number, nOfQuestions: number): Promise<Question[]> {
    const eligibleQuestions = await this.loadEligibleQuestions(
      subjectId,
      DEFAULT_EXAM_RULE.minimum_options
    )

    const wrongCountByQuestion = await this.getWrongCountByQuestion(subjectId)
    if (wrongCountByQuestion.size === 0) {
      return this.takeRandom(eligibleQuestions, nOfQuestions)
    }

    const totalSubjectQuestions = await this.getSubjectQuestionCount(subjectId)
    const hardPoolSize = Math.max(1, Math.floor(totalSubjectQuestions / 2))

    const hardestQuestionIds = [...wrongCountByQuestion.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, hardPoolSize)
      .map(([questionId]) => questionId)

    const hardestQuestionIdSet = new Set(hardestQuestionIds)
    const hardestQuestions = eligibleQuestions.filter((question) =>
      hardestQuestionIdSet.has(question.id)
    )

    return this.fillFromPools(hardestQuestions, eligibleQuestions, nOfQuestions)
  }

  private async generateCustom(
    subjectId: number,
    userId: number,
    nOfQuestions: number,
    filter: string | null
  ): Promise<Question[]> {
    if (filter === 'new') {
      return this.generateNew(subjectId, userId, nOfQuestions)
    }

    const eligibleQuestions = await this.loadEligibleQuestions(
      subjectId,
      DEFAULT_EXAM_RULE.minimum_options
    )
    return this.takeRandom(eligibleQuestions, nOfQuestions)
  }

  private async loadEligibleQuestions(
    subjectId: number,
    minimumOptions: number
  ): Promise<Question[]> {
    const questions = await Question.query()
      .where('subjectId', subjectId)
      .preload('options')
      .preload('questionType')

    return questions.filter((question) => {
      const correctOption = question.correctOption.trim().toUpperCase()
      return (
        question.options.length >= minimumOptions &&
        question.options.some((option) => option.order === correctOption)
      )
    })
  }

  private async getAnsweredQuestionIds(userId: number, subjectId: number): Promise<Set<number>> {
    const answers = await Answer.query()
      .where('userId', userId)
      .where('subjectId', subjectId)
      .select(['id'])

    if (answers.length === 0) {
      return new Set()
    }

    const answerQuestions = await AnswerQuestion.query()
      .whereIn(
        'answerId',
        answers.map((answer) => answer.id)
      )
      .select(['questionId'])

    return new Set(answerQuestions.map((answerQuestion) => answerQuestion.questionId))
  }

  private async getLatestQuestionWrongStatus(
    userId: number,
    subjectId: number
  ): Promise<Map<number, boolean>> {
    const answerQuestions = await AnswerQuestion.query()
      .join('answers', 'answer_questions.answer_id', 'answers.id')
      .where('answers.user_id', userId)
      .where('answers.subject_id', subjectId)
      .orderBy('answer_questions.id', 'asc')
      .select(['answer_questions.question_id', 'answer_questions.is_wrong'])

    const statusByQuestion = new Map<number, boolean>()
    for (const answerQuestion of answerQuestions) {
      statusByQuestion.set(answerQuestion.questionId, answerQuestion.isWrong)
    }

    return statusByQuestion
  }

  private async getWrongCountByQuestion(subjectId: number): Promise<Map<number, number>> {
    const wrongCounts = await AnswerQuestion.query()
      .join('answers', 'answer_questions.answer_id', 'answers.id')
      .where('answers.subject_id', subjectId)
      .where('answer_questions.is_wrong', true)
      .select('answer_questions.question_id as grouped_question_id')
      .count('* as wrong_count')
      .groupBy('answer_questions.question_id')

    const wrongCountByQuestion = new Map<number, number>()
    for (const wrongCount of wrongCounts) {
      const questionId = Number(wrongCount.$extras.grouped_question_id)
      const count = Number(wrongCount.$extras.wrong_count)
      wrongCountByQuestion.set(questionId, count)
    }

    return wrongCountByQuestion
  }

  private async getSubjectQuestionCount(subjectId: number): Promise<number> {
    const queryResult = await Question.query().where('subjectId', subjectId).count('* as total')
    const total = queryResult[0].$extras.total
    return Number(total)
  }

  private fillFromPools(
    primaryPool: Question[],
    fallbackPool: Question[],
    targetSize: number
  ): Question[] {
    const availableUniqueQuestions = new Set(fallbackPool.map((question) => question.id)).size
    if (availableUniqueQuestions < targetSize) {
      throw new InvalidExamInputError(
        `Insufficient questions to generate exam: requested ${targetSize}, available ${availableUniqueQuestions}`
      )
    }

    const selectedPrimaryCount = Math.min(targetSize, primaryPool.length)
    const selectedPrimaryQuestions = this.takeRandom(primaryPool, selectedPrimaryCount)

    if (selectedPrimaryQuestions.length >= targetSize) {
      return selectedPrimaryQuestions
    }

    const selectedQuestionIds = new Set(selectedPrimaryQuestions.map((question) => question.id))
    const fallbackQuestions = fallbackPool.filter(
      (question) => !selectedQuestionIds.has(question.id)
    )

    return [
      ...selectedPrimaryQuestions,
      ...this.takeRandom(fallbackQuestions, targetSize - selectedPrimaryQuestions.length),
    ]
  }

  private serializeQuestions(questions: Question[]): GeneratedQuestion[] {
    return questions.map((question) => ({
      id: question.id,
      question: question.question,
      exam: question.exam,
      image: question.image,
      question_type: question.questionType.name,
      options: this.shuffle(question.options).map((option) => ({
        name: option.name,
        order: option.order,
      })),
    }))
  }

  private takeRandom<T>(items: T[], count: number): T[] {
    if (items.length < count) {
      throw new InvalidExamInputError(
        `Insufficient questions to generate exam: requested ${count}, available ${items.length}`
      )
    }

    return this.shuffle(items).slice(0, count)
  }

  private shuffle<T>(items: T[]): T[] {
    const shuffledItems = [...items]

    for (let currentIndex = shuffledItems.length - 1; currentIndex > 0; currentIndex--) {
      const randomIndex = randomInt(currentIndex + 1)
      ;[shuffledItems[currentIndex], shuffledItems[randomIndex]] = [
        shuffledItems[randomIndex],
        shuffledItems[currentIndex],
      ]
    }

    return shuffledItems
  }
}

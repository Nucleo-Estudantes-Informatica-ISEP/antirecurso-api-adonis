import { createHash } from 'node:crypto'
import { InvalidExamInputError } from '#services/exams/invalid_exam_input_error'
import { AttemptConflictError } from '#services/exams/attempt_conflict_error'
import { lockExamOwner } from '#services/exams/exam_attempt_lifecycle'
import db from '@adonisjs/lucid/services/db'
import Answer from '#models/answer'
import AnswerQuestion from '#models/answer_question'
import ExamAttempt from '#models/exam_attempt'
import ExamState from '#models/exam_state'
import Option from '#models/option'
import Question from '#models/question'
import Score from '#models/score'
import type Subject from '#models/subject'
import {
  DEFAULT_EXAM_RULE,
  type ExamMode,
  MAX_SCORE,
  PASSING_SCORE_TOLERANCE,
  getSubjectExamRule,
  normalizeSubjectSlug,
} from '#services/exams/exam_config'

export type VerifyExamAnswerInput = {
  question_id: number
  selected_option?: string
}

export type VerifyExamInput = {
  subject: Subject
  mode: ExamMode
  answers: VerifyExamAnswerInput[]
  userId: number | null
  time: number | null
  nOfQuestions: number | null
  penalizingFactor: number | null
  attemptId?: string
}

export type VerifyExamResult = {
  id: number
  score: number
  wrong_answers: number
  passed: boolean
  subject: string
}

type TransactionClient = Awaited<ReturnType<typeof db.transaction>>

export default class ExamVerificationService {
  async verify(input: VerifyExamInput): Promise<VerifyExamResult> {
    const realisticRule = getSubjectExamRule(input.subject.slug)
    const configuredCount = this.resolveQuestionCount(
      input.mode,
      realisticRule.n_of_questions,
      input.nOfQuestions
    )
    if (!input.attemptId) this.validateExpectedAnswerCount(input.answers, configuredCount)
    this.validateUniqueQuestionAnswers(input.answers)

    let correctAnswers = 0
    let nOfNotAnswered = 0

    const trx = await db.transaction()
    try {
      if (input.userId !== null) await lockExamOwner(trx, input.userId)
      if (input.userId !== null && !input.attemptId) {
        const state = await ExamState.query({ client: trx })
          .where('user_id', input.userId)
          .where('subject_id', input.subject.id)
          .where('mode', input.mode)
          .where('is_completed', false)
          .forUpdate()
          .first()
        if (state?.attemptId)
          throw new AttemptConflictError(
            `Stored exam state requires attempt_id; recover it with GET /exams/attempts/${state.attemptId}, or clear the draft with DELETE /exams/state?subject_id=${input.subject.id}&mode=${input.mode} before verifying a new legacy exam`
          )
      }
      const attempt =
        input.attemptId && input.userId !== null
          ? await ExamAttempt.query({ client: trx })
              .where('id', input.attemptId)
              .where('user_id', input.userId)
              .where('subject_id', input.subject.id)
              .where('mode', input.mode)
              .forUpdate()
              .first()
          : null
      if (input.attemptId && !attempt)
        throw new AttemptConflictError('Attempt unavailable for this identity')

      // The old API generated ten-question IARTI snapshots between the slug change and rollout.
      const usedFallbackRule =
        input.mode === 'realistic' &&
        attempt?.snapshot.questions.length === DEFAULT_EXAM_RULE.n_of_questions &&
        normalizeSubjectSlug(input.subject.slug) === 'iarti'
      const nOfQuestions = usedFallbackRule ? DEFAULT_EXAM_RULE.n_of_questions : configuredCount
      if (attempt) this.validateExpectedAnswerCount(input.answers, nOfQuestions)

      const requestPayload = {
        subject: input.subject.id,
        mode: input.mode,
        count: nOfQuestions,
        penalty: input.mode === 'custom' ? (input.penalizingFactor ?? 0) : null,
        answers: input.answers
          .map((item) => ({
            id: item.question_id,
            order: this.normalizeOptionValue(item.selected_option),
          }))
          .sort((a, b) => a.id - b.id),
      }
      const requestHash = createHash('sha256').update(JSON.stringify(requestPayload)).digest('hex')
      if (attempt) {
        if (attempt.result) {
          // Earlier hashes used raw counts/penalties, including null for custom zero penalty.
          const previousHashes = [nOfQuestions, attempt.snapshot.nOfQuestions].map((count) =>
            createHash('sha256')
              .update(
                JSON.stringify({
                  ...requestPayload,
                  count,
                  penalty:
                    input.mode !== 'custom'
                      ? attempt.snapshot.penalizingFactor
                      : requestPayload.penalty === 0
                        ? null
                        : requestPayload.penalty,
                })
              )
              .digest('hex')
          )
          if (
            attempt.requestHash !== requestHash &&
            !previousHashes.some((hash) => hash === attempt.requestHash)
          )
            throw new AttemptConflictError('Attempt already submitted with different answers')
          await trx.commit()
          return attempt.result
        }
        if (
          attempt.snapshot.questions.length !== nOfQuestions ||
          (input.mode === 'custom' &&
            (attempt.snapshot.penalizingFactor ?? 0) !== (input.penalizingFactor ?? 0)) ||
          JSON.stringify(
            [...attempt.snapshot.questions.map((item) => item.id)].sort((a, b) => a - b)
          ) !== JSON.stringify(input.answers.map((item) => item.question_id).sort((a, b) => a - b))
        ) {
          throw new AttemptConflictError('Attempt questions or configuration changed')
        }
      }
      const questionMap = attempt
        ? new Map(attempt.snapshot.questions.map((item) => [item.id, item]))
        : await this.getQuestionMap(input.answers, input.subject.id)
      const userAnswer = await Answer.create(
        {
          score: 0,
          userId: input.userId,
          mode: input.mode,
          time: input.time,
          subjectId: input.subject.id,
        },
        { client: trx }
      )

      const questionIds = [...questionMap.keys()]
      const optionMap = attempt
        ? this.getSnapshotOptionMap(attempt.snapshot.questions)
        : await this.getOptionMap(questionIds, trx)

      const grading: NonNullable<ExamAttempt['snapshot']['grading']> = []
      for (const answerPayload of input.answers) {
        const question = questionMap.get(answerPayload.question_id)
        if (!question) {
          continue
        }

        const selectedOption = this.normalizeOptionValue(answerPayload.selected_option)
        const correctOption = this.normalizeOptionValue(question.correctOption)
        if (!correctOption || !optionMap.has(this.toOptionMapKey(question.id, correctOption))) {
          if (attempt) throw new AttemptConflictError('Attempt has no valid correct option')
          throw new InvalidExamInputError('A submitted question has no valid correct option')
        }

        let optionId: number | null = null
        if (selectedOption !== null) {
          const resolvedOptionId = optionMap.get(this.toOptionMapKey(question.id, selectedOption))
          if (resolvedOptionId === undefined) {
            throw new InvalidExamInputError(
              `Invalid selected_option "${answerPayload.selected_option}" for question ${question.id}`
            )
          }
          optionId = resolvedOptionId
        }

        const isWrong = correctOption !== selectedOption
        grading.push({ questionId: question.id, optionId, isWrong })
        if (!isWrong) {
          correctAnswers++
        }

        if (selectedOption === null) {
          nOfNotAnswered++
        }

        await AnswerQuestion.create(
          {
            answerId: userAnswer.id,
            questionId: question.id,
            optionId,
            isWrong,
          },
          { client: trx }
        )
      }

      const wrongAnswers = Math.max(0, nOfQuestions - nOfNotAnswered - correctAnswers)
      const questionScore = MAX_SCORE / nOfQuestions
      let penalty = 0
      if (input.mode === 'realistic') {
        penalty = (usedFallbackRule ? DEFAULT_EXAM_RULE : realisticRule).penalizing_factor
      } else if (input.mode === 'custom') {
        penalty = input.penalizingFactor ?? 0
      }
      const rawScore = correctAnswers * questionScore - wrongAnswers * questionScore * penalty

      const normalizedScore = Number(Math.max(0, rawScore).toFixed(2))
      const persistedScore = Math.round(normalizedScore)
      const passed = normalizedScore >= MAX_SCORE / 2 - PASSING_SCORE_TOLERANCE

      userAnswer.score = persistedScore
      userAnswer.useTransaction(trx)
      await userAnswer.save()

      if (input.userId !== null) {
        await this.updateScoreboard(input.subject.id, input.userId, persistedScore, trx)
        await ExamState.query({ client: trx })
          .where('user_id', input.userId)
          .where('subject_id', input.subject.id)
          .where('mode', input.mode)
          .if(
            !!input.attemptId,
            (query) => query.where('attempt_id', input.attemptId!),
            (query) => query.whereNull('attempt_id')
          )
          .update({ isCompleted: true })
      }

      const result = {
        id: userAnswer.id,
        score: normalizedScore,
        wrong_answers: wrongAnswers,
        passed,
        subject: input.subject.name,
      }
      if (attempt) {
        attempt.merge({ result, requestHash, snapshot: { ...attempt.snapshot, grading } })
        await attempt.save()
      }
      await trx.commit()
      return result
    } catch (error) {
      if (!trx.isCompleted) await trx.rollback()
      if (
        input.attemptId &&
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '23503'
      )
        throw new AttemptConflictError('Attempt question or option no longer available')
      throw error
    }
  }

  private resolveQuestionCount(
    mode: ExamMode,
    realisticCount: number,
    nOfQuestions: number | null
  ): number {
    if (mode === 'realistic') {
      return realisticCount
    }

    if (mode === 'custom') {
      if (nOfQuestions === null) {
        throw new InvalidExamInputError('Custom exams require n_of_questions')
      }

      return nOfQuestions
    }

    return DEFAULT_EXAM_RULE.n_of_questions
  }

  private validateExpectedAnswerCount(
    answers: VerifyExamAnswerInput[],
    expectedQuestionsCount: number
  ): void {
    if (answers.length !== expectedQuestionsCount) {
      throw new InvalidExamInputError(
        `Invalid answers payload: expected ${expectedQuestionsCount} answers, received ${answers.length}`
      )
    }
  }

  private validateUniqueQuestionAnswers(answers: VerifyExamAnswerInput[]): void {
    const seenQuestionIds = new Set<number>()
    const duplicateQuestionIds = new Set<number>()

    for (const answer of answers) {
      if (seenQuestionIds.has(answer.question_id)) {
        duplicateQuestionIds.add(answer.question_id)
      } else {
        seenQuestionIds.add(answer.question_id)
      }
    }

    if (duplicateQuestionIds.size > 0) {
      throw new InvalidExamInputError(
        `Invalid answers payload: duplicate question IDs [${[...duplicateQuestionIds].join(', ')}]`
      )
    }
  }

  private async getQuestionMap(
    answers: VerifyExamAnswerInput[],
    subjectId: number
  ): Promise<Map<number, Question>> {
    const questionIds = [...new Set(answers.map((answer) => answer.question_id))]
    const questions = await Question.query().whereIn('id', questionIds)

    if (questions.length !== questionIds.length) {
      const foundQuestionIds = new Set(questions.map((question) => question.id))
      const missingQuestionIds = questionIds.filter(
        (questionId) => !foundQuestionIds.has(questionId)
      )

      throw new InvalidExamInputError(
        `Invalid question list: unknown question IDs [${missingQuestionIds.join(', ')}]`
      )
    }

    const subjectMismatches = questions
      .filter((question) => question.subjectId !== subjectId)
      .map((question) => `${question.id}(subject:${question.subjectId})`)

    if (subjectMismatches.length > 0) {
      throw new InvalidExamInputError(
        `Question-subject mismatch: expected subject ${subjectId}, but found questions [${subjectMismatches.join(', ')}]`
      )
    }

    const questionMap = new Map<number, Question>()
    for (const question of questions) {
      questionMap.set(question.id, question)
    }

    return questionMap
  }

  private async getOptionMap(questionIds: number[], trx: TransactionClient) {
    const options = await Option.query({ client: trx }).whereIn('questionId', questionIds)

    const optionMap = new Map<string, number>()
    for (const option of options) {
      optionMap.set(this.toOptionMapKey(option.questionId, option.order), option.id)
    }

    return optionMap
  }

  private async updateScoreboard(
    subjectId: number,
    userId: number,
    scoreToAdd: number,
    trx: TransactionClient
  ): Promise<void> {
    const userScore = await Score.query({ client: trx })
      .where('subjectId', subjectId)
      .where('userId', userId)
      .forUpdate()
      .first()

    if (userScore) {
      userScore.score += scoreToAdd
      userScore.useTransaction(trx)
      await userScore.save()
      return
    }

    try {
      await Score.create(
        {
          score: scoreToAdd,
          userId,
          subjectId,
        },
        { client: trx }
      )
    } catch (error: any) {
      // Unique constraint violation — a concurrent request created the row
      // between our SELECT and INSERT. Re-read with lock and update.
      if (error.code === '23505') {
        const existing = await Score.query({ client: trx })
          .where('subjectId', subjectId)
          .where('userId', userId)
          .forUpdate()
          .firstOrFail()
        existing.score += scoreToAdd
        existing.useTransaction(trx)
        await existing.save()
      } else {
        throw error
      }
    }
  }

  private getSnapshotOptionMap(questions: ExamAttempt['snapshot']['questions']) {
    const optionMap = new Map<string, number>()
    for (const question of questions) {
      for (const option of question.options) {
        const order = this.normalizeOptionValue(option.order)
        if (!order || !/^[A-Z0-9]$/.test(order))
          throw new AttemptConflictError('Attempt contains an invalid option key')
        const key = this.toOptionMapKey(question.id, order)
        if (optionMap.has(key))
          throw new AttemptConflictError('Attempt contains ambiguous option keys')
        optionMap.set(key, option.id)
      }
    }
    return optionMap
  }

  private toOptionMapKey(questionId: number, optionOrder: string): string {
    return `${questionId}:${optionOrder}`
  }

  private normalizeOptionValue(value: string | null | undefined): string | null {
    if (typeof value !== 'string') {
      return null
    }

    const normalizedValue = value.trim().toUpperCase()
    return normalizedValue.length > 0 ? normalizedValue : null
  }
}

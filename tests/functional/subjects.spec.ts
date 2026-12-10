import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import ZitadelAuthService from '#services/auth/zitadel_auth_service'
import Subject from '#models/subject'
import QuestionType from '#models/question_type'
import Question from '#models/question'
import Option from '#models/option'
import Note from '#models/note'
import Answer from '#models/answer'
import Score from '#models/score'
import User from '#models/user'
import ExamState from '#models/exam_state'
import {
  adminPayload,
  createOidcFixture,
  installFetchMock,
  userPayload,
} from '#tests/helpers/token_factory'

test.group('Subjects in-place course-unit renames', (group) => {
  group.each.setup(() => limiter.clear(['memory']))

  const suffix = randomUUID().slice(0, 8)
  const USER_SUB = `subjects-user-${suffix}`
  const USER_EMAIL = `subjects-user-${suffix}@example.test`
  const ADMIN_SUB = `subjects-admin-${suffix}`
  const ADMIN_EMAIL = `subjects-admin-${suffix}@example.test`

  let userToken: string
  let adminToken: string
  let restoreFetch: () => void
  let renamedSubject: Subject
  let laterSubject: Subject
  let user: User
  let admin: User
  let note: Note
  let questions: Question[] = []

  group.setup(async () => {
    ZitadelAuthService.clearCachesForTests()
    const fixture = await createOidcFixture()
    restoreFetch = installFetchMock(fixture.jwk)
    userToken = await fixture.sign(userPayload(USER_SUB, USER_EMAIL))
    adminToken = await fixture.sign(adminPayload(ADMIN_SUB, ADMIN_EMAIL))

    renamedSubject = await Subject.create({
      name: 'Algoritmia Avançada',
      slug: 'algav',
      year: 2022,
    })

    laterSubject = await Subject.create({
      name: `Later Subject ${suffix}`,
      slug: `later-${suffix}`,
      year: 2023,
    })

    user = await User.create({
      authSubject: USER_SUB,
      email: USER_EMAIL,
      name: 'Subjects Test User',
      emailVerifiedAt: DateTime.now(),
    })

    admin = await User.create({
      authSubject: ADMIN_SUB,
      email: ADMIN_EMAIL,
      name: 'Subjects Test Admin',
      emailVerifiedAt: DateTime.now(),
    })

    const qType = await QuestionType.create({ name: 'MC', subjectId: renamedSubject.id })

    // iarti/algav realistic rule requires 5 questions with at least 5 options each
    questions = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        Question.create({
          question: `ALGAV rename regression question ${idx + 1} (${suffix})`,
          image: '',
          exam: 'algav',
          correctOption: 'A',
          subjectId: renamedSubject.id,
          questionTypeId: qType.id,
        })
      )
    )

    for (const q of questions) {
      await Option.createMany([
        { name: 'Option A', order: 'A', questionId: q.id },
        { name: 'Option B', order: 'B', questionId: q.id },
        { name: 'Option C', order: 'C', questionId: q.id },
        { name: 'Option D', order: 'D', questionId: q.id },
        { name: 'Option E', order: 'E', questionId: q.id },
      ])
    }

    note = await Note.create({
      title: `Resumos de ALGAV ${suffix}`,
      url: 'https://example.com/algav.pdf',
      description: 'Legacy ALGAV notes',
      views: 0,
      nPages: 12,
      uploadId: null,
      userId: user.id,
      subjectId: renamedSubject.id,
    })

    // Seed 3 historical exams so scoreboard threshold (MIN_ANSWERS=3) is met before rename
    await Answer.createMany([
      { score: 80, userId: user.id, subjectId: renamedSubject.id, mode: 'realistic', time: 120 },
      { score: 90, userId: user.id, subjectId: renamedSubject.id, mode: 'realistic', time: 110 },
      { score: 70, userId: user.id, subjectId: renamedSubject.id, mode: 'default', time: 100 },
    ])
    await Score.create({
      userId: user.id,
      subjectId: renamedSubject.id,
      score: 240,
      showScoreboard: true,
    })
    await ExamState.create({
      userId: user.id,
      subjectId: renamedSubject.id,
      mode: 'default',
      isCompleted: false,
      revision: 1,
      state: {
        version: 2,
        subjectId: renamedSubject.id,
        mode: 'default',
        questionIds: [questions[0].id],
        answers: [],
        time: 10,
        currentQuestionIndex: 0,
        totalQuestions: 1,
        answered: 0,
      },
    })
  })

  group.teardown(async () => {
    restoreFetch()
    ZitadelAuthService.clearCachesForTests()
    await ExamState.query().where('subjectId', renamedSubject.id).delete()
    await Score.query().where('subjectId', renamedSubject.id).delete()
    await Answer.query().where('subjectId', renamedSubject.id).delete()
    await note.delete()
    await Option.query()
      .whereIn(
        'questionId',
        questions.map((q) => q.id)
      )
      .delete()
    await Question.query().where('subjectId', renamedSubject.id).delete()
    await QuestionType.query().where('subjectId', renamedSubject.id).delete()
    await user.delete()
    await admin.delete()
    await renamedSubject.delete()
    await laterSubject.delete()
  })

  test('preserves ID, deterministic ordering, associations, and exam/stats rules after renaming algav to iarti', async ({
    client,
    assert,
  }) => {
    const originalId = renamedSubject.id

    // Rename in place (same stable PK, new official name and slug)
    renamedSubject.name = 'Inteligência Artificial'
    renamedSubject.slug = 'iarti'
    await renamedSubject.save()

    // 1. GET /subjects returns updated name/slug in deterministic id ascending order
    const listRes = await client.get('/subjects')
    listRes.assertStatus(200)
    const listBody = listRes.body() as { id: number; name: string; slug: string; year: number }[]
    const renamedIdx = listBody.findIndex((s) => s.id === originalId)
    const laterIdx = listBody.findIndex((s) => s.id === laterSubject.id)
    assert.isAbove(renamedIdx, -1)
    assert.isAbove(laterIdx, renamedIdx)
    assert.deepEqual(listBody[renamedIdx], {
      id: originalId,
      name: 'Inteligência Artificial',
      slug: 'iarti',
      year: 2022,
    })

    // 2. GET /subjects?with_questions=true preserves question association
    const withQuestionsRes = await client.get('/subjects?with_questions=true')
    withQuestionsRes.assertStatus(200)
    const withQuestionsBody = withQuestionsRes.body() as {
      id: number
      name: string
      slug: string
    }[]
    const matched = withQuestionsBody.find((s) => s.id === originalId)
    assert.isDefined(matched)
    assert.equal(matched?.name, 'Inteligência Artificial')
    assert.equal(matched?.slug, 'iarti')

    // 3. GET /subjects/:id returns updated display metadata
    const showRes = await client.get(`/subjects/${originalId}`)
    showRes.assertStatus(200)
    showRes.assertBodyContains({
      id: originalId,
      name: 'Inteligência Artificial',
      slug: 'iarti',
      year: 2022,
    })

    // 4. Notes endpoints preserve association and expose updated subject name/slug
    const subjectNotesRes = await client.get(`/subjects/${originalId}/notes`)
    subjectNotesRes.assertStatus(200)
    assert.equal(subjectNotesRes.body().data.length, 1)
    assert.deepEqual(subjectNotesRes.body().data[0].subject, {
      id: originalId,
      name: 'Inteligência Artificial',
      slug: 'iarti',
    })

    const noteShowRes = await client.get(`/notes/${note.id}`)
    noteShowRes.assertStatus(200)
    assert.deepEqual(noteShowRes.body().subject, {
      id: originalId,
      name: 'Inteligência Artificial',
      slug: 'iarti',
    })

    // 5. Realistic exam generation and verification apply iarti/algav rule (5 questions, 1/4 penalty)
    const genRes = await client.get(`/exams/generate/${originalId}?mode=realistic`)
    genRes.assertStatus(200)
    const generated = genRes.body() as { id: number }[]
    assert.equal(generated.length, 5)

    // 4 correct + 1 wrong with 1/4 penalty => ((4 - 0.25) / 5) * 100 = 75
    const verifyRes = await client
      .post('/exams/verify')
      .header('Authorization', `Bearer ${userToken}`)
      .json({
        subject_id: originalId,
        mode: 'realistic',
        time: 90,
        answers: generated.map((q, idx) => ({
          question_id: q.id,
          selected_option: idx === 0 ? 'B' : 'A',
        })),
      })
    verifyRes.assertStatus(200)
    assert.equal(verifyRes.body().score, 75)
    assert.equal(verifyRes.body().subject, 'Inteligência Artificial')

    // 6. Subject stats preserve exam_weight (0.5), min_grade (7.5), and historical exams
    const statsRes = await client
      .get(`/subjects/${originalId}/stats`)
      .header('Authorization', `Bearer ${userToken}`)
    statsRes.assertStatus(200)
    assert.equal(statsRes.body().exam_weight, 0.5)
    assert.equal(statsRes.body().min_grade, 7.5)
    assert.equal(statsRes.body().n_of_exams_taken, 4)

    // 7. Scoreboard, pending exams, user scores/history, and admin stats reflect new name
    const scoreboardRes = await client.get(`/subjects/${originalId}/scoreboard/all`)
    scoreboardRes.assertStatus(200)
    assert.equal(scoreboardRes.body().subject_id, originalId)
    assert.equal(scoreboardRes.body().name, 'Inteligência Artificial')
    assert.equal(scoreboardRes.body().total, 4)

    const pendingRes = await client
      .get('/exams/pending')
      .header('Authorization', `Bearer ${userToken}`)
    pendingRes.assertStatus(200)
    const pendingItem = (pendingRes.body().data as { subject_id: number; subject: string }[]).find(
      (item) => item.subject_id === originalId
    )
    assert.equal(pendingItem?.subject, 'Inteligência Artificial')

    const scoresRes = await client
      .get('/user/scores')
      .header('Authorization', `Bearer ${userToken}`)
    scoresRes.assertStatus(200)
    const scoreItem = (scoresRes.body() as { subject_id: number; subject: string }[]).find(
      (item) => item.subject_id === originalId
    )
    assert.equal(scoreItem?.subject, 'Inteligência Artificial')

    const adminExamsRes = await client
      .get('/admin/exams')
      .header('Authorization', `Bearer ${adminToken}`)
    adminExamsRes.assertStatus(200)
    const adminEntry = (
      adminExamsRes.body().exams_per_subject as { name: string; count: number }[]
    ).find((row) => row.name === 'Inteligência Artificial')
    assert.isDefined(adminEntry)
    assert.isAtLeast(adminEntry!.count, 4)

    const examsHistoryRes = await client
      .get('/exams')
      .header('Authorization', `Bearer ${userToken}`)
    examsHistoryRes.assertStatus(200)
    const historyRows = examsHistoryRes.body().data as { id: number; subject: string }[]
    assert.isTrue(historyRows.some((row) => row.subject === 'Inteligência Artificial'))

    const examReviewRes = await client
      .get(`/exams/${verifyRes.body().id}`)
      .header('Authorization', `Bearer ${userToken}`)
    examReviewRes.assertStatus(200)
    assert.equal(examReviewRes.body().subject, 'Inteligência Artificial')

    const userAnswersRes = await client
      .get('/user/answers')
      .header('Authorization', `Bearer ${userToken}`)
    userAnswersRes.assertStatus(200)
    assert.isTrue(
      (userAnswersRes.body() as { subject: string }[]).some(
        (row) => row.subject === 'Inteligência Artificial'
      )
    )
  })

  test('retains backwards-compatible realistic exam and stats rules for legacy algav slug', async ({
    client,
    assert,
  }) => {
    renamedSubject.slug = 'algav'
    await renamedSubject.save()

    const genRes = await client.get(`/exams/generate/${renamedSubject.id}?mode=realistic`)
    genRes.assertStatus(200)
    assert.equal((genRes.body() as { id: number }[]).length, 5)

    const statsRes = await client
      .get(`/subjects/${renamedSubject.id}/stats`)
      .header('Authorization', `Bearer ${userToken}`)
    statsRes.assertStatus(200)
    assert.equal(statsRes.body().exam_weight, 0.5)
    assert.equal(statsRes.body().min_grade, 7.5)
  })

  test('grades and replays stored fallback attempts after the iarti rule is enabled', async ({
    client,
    assert,
  }) => {
    async function generateAttempt(questionCount: number) {
      const attemptId = randomUUID()
      const generated = await client
        .get(`/exams/generate/${renamedSubject.id}?mode=realistic&attempt_id=${attemptId}`)
        .header('Authorization', `Bearer ${userToken}`)
      generated.assertStatus(200)
      const generatedQuestions = generated.body() as { id: number }[]
      assert.lengthOf(generatedQuestions, questionCount)

      return {
        subject_id: renamedSubject.id,
        mode: 'realistic',
        attempt_id: attemptId,
        answers: generatedQuestions.map((question, index) => ({
          question_id: question.id,
          selected_option: index === 0 ? 'B' : 'A',
        })),
      }
    }

    const verify = (payload: object) =>
      client.post('/exams/verify').header('Authorization', `Bearer ${userToken}`).json(payload)

    const scoreboard = () =>
      Score.query().where('subject_id', renamedSubject.id).where('user_id', user.id).firstOrFail()

    const scoreBefore = await scoreboard()
    renamedSubject.slug = 'algav'
    await renamedSubject.save()
    const beforeRename = await generateAttempt(5)

    // An unrecognized slug reproduces the rule used by the API before it knew iarti.
    renamedSubject.slug = 'unrecognized-iarti'
    await renamedSubject.save()
    const completed = await generateAttempt(10)
    const pending = await generateAttempt(10)
    const originalResult = await verify(completed)
    originalResult.assertStatus(200)
    assert.equal(originalResult.body().score, 90)

    renamedSubject.slug = 'iarti'
    await renamedSubject.save()

    const replay = await verify(completed)
    replay.assertStatus(200)
    assert.deepEqual(replay.body(), originalResult.body())

    const untracked = await verify({ ...pending, attempt_id: undefined })
    untracked.assertStatus(400)

    const resumed = await verify(pending)
    resumed.assertStatus(200)
    assert.equal(resumed.body().score, 90)
    assert.equal(resumed.body().wrong_answers, 1)

    const legacy = await verify(beforeRename)
    legacy.assertStatus(200)
    assert.equal(legacy.body().score, 75)

    const finalScore = await scoreboard()
    assert.equal(finalScore.score, scoreBefore.score + 90 + 90 + 75)
  })
})

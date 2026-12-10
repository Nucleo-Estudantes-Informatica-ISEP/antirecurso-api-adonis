import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { randomUUID } from 'node:crypto'
import Integrity from '../../database/migrations/1792100000003_enforce_schema_integrity.js'

async function withFixture(
  run: (fixture: Awaited<ReturnType<typeof createFixture>>) => Promise<void>
) {
  const trx = await db.transaction()
  try {
    await run(await createFixture(trx))
  } finally {
    await trx.rollback()
  }
}

async function createFixture(trx: TransactionClientContract) {
  const now = new Date()
  const timestamps = { created_at: now, updated_at: now }
  const key = randomUUID()
  const [{ id: userId }] = await trx
    .table('users')
    .insert({ name: 'Schema test', email: `${key}@example.test`, ...timestamps })
    .returning('id')
  const subjects = await trx
    .table('subjects')
    .insert([
      { slug: `a-${key}`, name: 'Subject A', year: 1, ...timestamps },
      { slug: `b-${key}`, name: 'Subject B', year: 1, ...timestamps },
    ])
    .returning('id')
  const [subject, otherSubject] = subjects
  const types = await trx
    .table('question_types')
    .insert(subjects.map(({ id }) => ({ name: 'Type', subject_id: id, ...timestamps })))
    .returning('id')
  const question = {
    question: 'Prompt',
    image: '',
    exam: '',
    correct_option: 'A',
    subject_id: subject.id,
    question_type_id: types[0].id,
    ...timestamps,
  }
  const [{ id: questionId }, { id: otherQuestionId }] = await trx
    .table('questions')
    .insert([question, { ...question, question: 'Other prompt' }])
    .returning('id')
  const option = { name: 'Choice', order: 'A', question_id: questionId, ...timestamps }
  const [{ id: optionId }, { id: otherOptionId }] = await trx
    .table('options')
    .insert([option, { ...option, question_id: otherQuestionId }])
    .returning('id')
  const identity = { user_id: userId, subject_id: subject.id, mode: 'default' }
  const [{ id: answerId }] = await trx
    .table('answers')
    .insert({ ...identity, score: 100, ...timestamps })
    .returning('id')
  const attempt = { ...identity, id: randomUUID(), snapshot: '{}', ...timestamps }
  await trx.table('exam_attempts').insert(attempt)
  return {
    trx,
    otherSubject,
    question,
    otherTypeId: types[1].id,
    option,
    otherOptionId,
    attempt,
    answerQuestion: {
      answer_id: answerId,
      question_id: questionId,
      option_id: optionId,
      ...timestamps,
    },
    state: { ...identity, attempt_id: attempt.id, state: '{}' },
  }
}

test.group('PostgreSQL schema integrity', () => {
  test('questions belong to their type’s subject and options have unique keys per question', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, question, otherTypeId, option }) => {
      await assert.rejects(
        () =>
          trx.transaction(async (savepoint) => {
            await savepoint
              .table('questions')
              .insert({ ...question, question_type_id: otherTypeId })
          }),
        /questions_type_subject_foreign/
      )
      await assert.rejects(
        () =>
          trx.transaction(async (savepoint) => {
            await savepoint.table('options').insert({ ...option, name: 'Duplicate key' })
          }),
        /options_question_order_unique/
      )
      for (const order of ['a', '?']) {
        await assert.rejects(
          () =>
            trx.transaction(async (savepoint) => {
              await savepoint.table('options').insert({ ...option, order })
            }),
          /options_order_canonical/
        )
      }
      await trx.table('options').insert({ ...option, order: '0' })
      await trx.from('question_types').where('id', question.question_type_id).delete()
      assert.isNull(await trx.from('questions').where('id', option.question_id).first())
      assert.isNull(await trx.from('options').where('question_id', option.question_id).first())
    })
  })

  test('answer details only select options from their question and survive option deletion', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, answerQuestion, otherOptionId }) => {
      await assert.rejects(
        () =>
          trx.transaction(async (savepoint) => {
            await savepoint
              .table('answer_questions')
              .insert({ ...answerQuestion, option_id: otherOptionId })
          }),
        /answer_questions_option_question_foreign/
      )
      await trx.table('answer_questions').insert(answerQuestion)
      await trx.from('options').where('id', answerQuestion.option_id).delete()
      const saved = await trx
        .from('answer_questions')
        .where('answer_id', answerQuestion.answer_id)
        .firstOrFail()
      assert.equal(saved.question_id, answerQuestion.question_id)
      assert.isNull(saved.option_id)
    })
  })

  test('bound exam states must match the attempt subject and mode and cascade on discard', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, state, attempt, otherSubject }) => {
      for (const mismatch of [{ subject_id: otherSubject.id }, { mode: 'realistic' }]) {
        await assert.rejects(
          () =>
            trx.transaction(async (savepoint) => {
              await savepoint.table('exam_states').insert({ ...state, ...mismatch })
            }),
          /exam_states_attempt_identity_foreign/
        )
      }
      await trx
        .table('exam_states')
        .insert([state, { ...state, mode: 'realistic', attempt_id: null }])
      await trx
        .from('exam_attempts')
        .where('user_id', attempt.user_id)
        .where('id', attempt.id)
        .delete()
      const states = await trx.from('exam_states').where('user_id', attempt.user_id)
      assert.lengthOf(states, 1)
      assert.isNull(states[0].attempt_id)
      assert.equal(states[0].mode, 'realistic')
    })
  })

  test('exam state revisions are positive and committed attempts have both replay fields', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, state, attempt }) => {
      await assert.rejects(
        () =>
          trx.transaction(async (savepoint) => {
            await savepoint.table('exam_states').insert({ ...state, revision: 0 })
          }),
        /exam_states_revision_positive/
      )
      const result = JSON.stringify({ id: 1 })
      const requestHash = 'a'.repeat(64)
      const query = (client: TransactionClientContract) =>
        client.from('exam_attempts').where('user_id', attempt.user_id).where('id', attempt.id)
      for (const incomplete of [
        { result },
        { request_hash: requestHash },
        { result: 'null', request_hash: requestHash },
      ]) {
        await assert.rejects(
          () =>
            trx.transaction(async (savepoint) => {
              await query(savepoint).update(incomplete)
            }),
          /exam_attempts_replay_pair/
        )
      }
      await query(trx).update({ result, request_hash: requestHash })
      const committed = await query(trx).firstOrFail()
      assert.deepEqual(committed.result, { id: 1 })
      assert.equal(committed.request_hash, requestHash)
    })
  })

  test('event windows cannot end before they start', async ({ assert }) => {
    await withFixture(async ({ trx }) => {
      const now = new Date()
      await assert.rejects(
        () =>
          trx.transaction(async (savepoint) => {
            await savepoint.table('events').insert({
              name: 'Event',
              start_date: '2026-03-02',
              end_date: '2026-03-01',
              created_at: now,
              updated_at: now,
            })
          }),
        /events_date_order/
      )
    })
  })

  test('a legacy case collision blocks upgrade without rewriting option identities', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, option }) => {
      await new Integrity(trx, 'schema integrity').execDown()
      const [{ id: conflictingId }] = await trx
        .table('options')
        .insert({ ...option, order: 'a' })
        .returning('id')

      await assert.rejects(
        () => trx.transaction((savepoint) => new Integrity(savepoint, 'schema integrity').execUp()),
        /options_order_canonical/
      )
      const preserved = await trx.from('options').where('id', conflictingId).firstOrFail()
      assert.equal(preserved.order, 'a')

      await trx.from('options').where('id', conflictingId).update({ order: 'B' })
      await new Integrity(trx, 'schema integrity').execUp()
      const corrected = await trx.from('options').where('id', conflictingId).firstOrFail()
      assert.equal(corrected.order, 'B')
    })
  })

  test('upgrade keeps existing rows and rolls back atomically if legacy data conflicts', async ({
    assert,
  }) => {
    await withFixture(async ({ trx, state, attempt, answerQuestion, otherOptionId }) => {
      const migration = new Integrity(trx, 'schema integrity')
      await migration.execDown()
      await trx.table('exam_states').insert(state)
      await trx.table('answer_questions').insert({ ...answerQuestion, option_id: otherOptionId })
      await assert.rejects(
        () => trx.transaction((savepoint) => new Integrity(savepoint, 'schema integrity').execUp()),
        /answer_questions_option_question_foreign/
      )

      const details = trx.from('answer_questions').where('answer_id', answerQuestion.answer_id)
      const conflictingDetail = await details.clone().firstOrFail()
      assert.equal(conflictingDetail.option_id, otherOptionId)
      const uniqueKey = await trx.rawQuery(
        "SELECT to_regclass('options_question_order_unique') AS name"
      )
      assert.isNull(uniqueKey.rows[0].name)

      await details.clone().update({ option_id: answerQuestion.option_id })
      await new Integrity(trx, 'schema integrity').execUp()
      const repairedDetail = await details.firstOrFail()
      assert.equal(repairedDetail.option_id, answerQuestion.option_id)
      const saved = await trx.from('exam_states').where('user_id', attempt.user_id).firstOrFail()
      assert.equal(saved.attempt_id, attempt.id)
    })
  })
})

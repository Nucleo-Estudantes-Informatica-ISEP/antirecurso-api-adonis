import { test } from '@japa/runner'
import {
  DEFAULT_EXAM_RULE,
  getSubjectExamRule,
  normalizeSubjectSlug,
} from '#services/exams/exam_config'

test.group('Subject slug normalization and exam rules', () => {
  test('normalizes renamed course-unit aliases and casing to canonical slug', ({ assert }) => {
    assert.equal(normalizeSubjectSlug('iarti'), 'iarti')
    assert.equal(normalizeSubjectSlug('algav'), 'iarti')
    assert.equal(normalizeSubjectSlug('  ALGAV  '), 'iarti')
    assert.equal(normalizeSubjectSlug('IARTI'), 'iarti')
    assert.equal(normalizeSubjectSlug(' RCOMP '), 'rcomp')
  })

  test('resolves identical realistic exam rules for iarti and legacy algav alias', ({ assert }) => {
    const expected = {
      n_of_questions: 5,
      penalizing_factor: 1 / 4,
      minimum_options: 5,
    }

    assert.deepEqual(getSubjectExamRule('iarti'), expected)
    assert.deepEqual(getSubjectExamRule('algav'), expected)
    assert.deepEqual(getSubjectExamRule('ALGAV'), expected)
    assert.deepEqual(getSubjectExamRule(' IARTI '), expected)
    assert.deepEqual(getSubjectExamRule('unknown-course'), DEFAULT_EXAM_RULE)
  })
})

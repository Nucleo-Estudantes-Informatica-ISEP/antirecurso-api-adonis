import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw("SET LOCAL lock_timeout = '5s'")
    this.schema.raw(`
      ALTER TABLE question_types
        ADD CONSTRAINT question_types_id_subject_unique UNIQUE (id, subject_id)
    `)
    this.schema.raw(`
      ALTER TABLE questions
        ADD CONSTRAINT questions_type_subject_foreign FOREIGN KEY (question_type_id, subject_id)
          REFERENCES question_types (id, subject_id) ON DELETE CASCADE,
        DROP CONSTRAINT questions_question_type_id_foreign
    `)
    this.schema.raw(`
      ALTER TABLE options
        ADD CONSTRAINT options_order_canonical CHECK ("order" COLLATE "C" ~ '^[A-Z0-9]$'),
        ADD CONSTRAINT options_question_order_unique UNIQUE (question_id, "order"),
        ADD CONSTRAINT options_id_question_unique UNIQUE (id, question_id)
    `)
    this.schema.raw(`
      ALTER TABLE answer_questions
        ADD CONSTRAINT answer_questions_option_question_foreign FOREIGN KEY (option_id, question_id)
          REFERENCES options (id, question_id) ON DELETE SET NULL (option_id),
        DROP CONSTRAINT answer_questions_option_id_foreign
    `)
    this.schema.raw(`
      ALTER TABLE exam_attempts
        ADD CONSTRAINT exam_attempts_state_identity_unique UNIQUE (user_id, id, subject_id, mode),
        ADD CONSTRAINT exam_attempts_replay_pair CHECK (
          (result IS NULL AND request_hash IS NULL)
          OR (result IS NOT NULL AND jsonb_typeof(result) = 'object' AND request_hash IS NOT NULL)
        )
    `)
    this.schema.raw(`
      ALTER TABLE exam_states
        ADD CONSTRAINT exam_states_attempt_identity_foreign
          FOREIGN KEY (user_id, attempt_id, subject_id, mode)
          REFERENCES exam_attempts (user_id, id, subject_id, mode) ON DELETE CASCADE,
        ADD CONSTRAINT exam_states_revision_positive CHECK (revision > 0),
        DROP CONSTRAINT exam_states_owner_attempt_foreign
    `)
    this.schema.raw(`
      ALTER TABLE events
        ADD CONSTRAINT events_date_order CHECK (end_date >= start_date)
    `)
  }

  async down() {
    this.schema.raw("SET LOCAL lock_timeout = '5s'")
    this.schema.raw('ALTER TABLE events DROP CONSTRAINT events_date_order')
    this.schema.raw(`
      ALTER TABLE exam_states
        DROP CONSTRAINT exam_states_attempt_identity_foreign,
        DROP CONSTRAINT exam_states_revision_positive,
        ADD CONSTRAINT exam_states_owner_attempt_foreign FOREIGN KEY (user_id, attempt_id)
          REFERENCES exam_attempts (user_id, id) ON DELETE CASCADE
    `)
    this.schema.raw(`
      ALTER TABLE exam_attempts
        DROP CONSTRAINT exam_attempts_replay_pair,
        DROP CONSTRAINT exam_attempts_state_identity_unique
    `)
    this.schema.raw(`
      ALTER TABLE answer_questions
        DROP CONSTRAINT answer_questions_option_question_foreign,
        ADD CONSTRAINT answer_questions_option_id_foreign FOREIGN KEY (option_id)
          REFERENCES options (id) ON DELETE SET NULL
    `)
    this.schema.raw(`
      ALTER TABLE options
        DROP CONSTRAINT options_id_question_unique,
        DROP CONSTRAINT options_question_order_unique,
        DROP CONSTRAINT options_order_canonical
    `)
    this.schema.raw(`
      ALTER TABLE questions
        DROP CONSTRAINT questions_type_subject_foreign,
        ADD CONSTRAINT questions_question_type_id_foreign FOREIGN KEY (question_type_id)
          REFERENCES question_types (id) ON DELETE CASCADE
    `)
    this.schema.raw('ALTER TABLE question_types DROP CONSTRAINT question_types_id_subject_unique')
  }
}

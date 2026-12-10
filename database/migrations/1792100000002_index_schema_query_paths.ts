import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.raw("SET LOCAL lock_timeout = '5s'")
    this.schema.raw('CREATE INDEX answers_owner_history_idx ON answers (user_id, created_at DESC)')
    this.schema.raw(
      'CREATE INDEX answers_subject_scoreboard_idx ON answers (subject_id, mode) INCLUDE (user_id, score)'
    )
    this.schema.raw('CREATE INDEX questions_subject_idx ON questions (subject_id)')
    this.schema.raw(
      'CREATE INDEX answer_questions_question_option_idx ON answer_questions (question_id, option_id)'
    )
  }

  async down() {
    this.schema.raw("SET LOCAL lock_timeout = '5s'")
    this.schema.raw('DROP INDEX answer_questions_question_option_idx')
    this.schema.raw('DROP INDEX questions_subject_idx')
    this.schema.raw('DROP INDEX answers_subject_scoreboard_idx')
    this.schema.raw('DROP INDEX answers_owner_history_idx')
  }
}

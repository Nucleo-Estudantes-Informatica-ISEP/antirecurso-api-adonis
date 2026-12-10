import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import ExamAttempt from '#models/exam_attempt'
import ExamState from '#models/exam_state'
import { UnauthorizedError } from '#services/auth/zitadel_auth_service'
import env from '#start/env'

export async function lockExamOwner(trx: TransactionClientContract, userId: number) {
  // One existing row protects absent state/score rows and the cross-subject cap, before child locks.
  const user = await User.query({ client: trx }).where('id', userId).forUpdate().first()
  if (!user) throw new UnauthorizedError('Account no longer available')
}

export function unfinishedAttemptCutoff() {
  const cutoff = DateTime.utc()
    .minus({ days: env.get('EXAM_RETENTION_DAYS') })
    .toSQL()
  if (!cutoff) throw new Error('EXAM_RETENTION_DAYS exceeds the supported date range')
  return cutoff
}

export function prunableAttempts(cutoff: string, trx?: TransactionClientContract) {
  return (
    ExamAttempt.query({ client: trx })
      .whereNull('result')
      .where('updated_at', '<', cutoff)
      // The FK cascades bound drafts, so delete the attempt only if every bound draft can expire.
      .whereNotExists(
        ExamState.query({ client: trx })
          .select('id')
          .whereColumn('exam_states.user_id', 'exam_attempts.user_id')
          .whereColumn('exam_states.attempt_id', 'exam_attempts.id')
          .where((draft) => {
            draft
              .where('is_completed', true)
              .orWhereNull('updated_at')
              .orWhere('updated_at', '>=', cutoff)
          })
      )
  )
}

export function prunableStandaloneDrafts(cutoff: string, trx?: TransactionClientContract) {
  return ExamState.query({ client: trx })
    .whereNull('attempt_id')
    .where('is_completed', false)
    .where('updated_at', '<', cutoff)
}

export async function pruneUnfinishedAttempts(
  trx: TransactionClientContract,
  userId: number,
  cutoff = unfinishedAttemptCutoff()
) {
  // Caller holds the owner lock; cascading draft deletion follows the same order as discard.
  const [deleted] = await prunableAttempts(cutoff, trx).where('user_id', userId).delete()
  return deleted
}

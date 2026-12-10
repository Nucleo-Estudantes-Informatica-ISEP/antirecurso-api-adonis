import { BaseCommand, flags } from '@adonisjs/core/ace'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import User from '#models/user'
import env from '#start/env'
import {
  prunableAttempts,
  prunableStandaloneDrafts,
  pruneUnfinishedAttempts,
  unfinishedAttemptCutoff,
} from '#services/exams/exam_attempt_lifecycle'

export default class PruneExamAttempts extends BaseCommand {
  static commandName = 'exams:prune-attempts'
  static description = 'Delete stale unfinished exam attempts and drafts'
  static options = { startApp: true }

  @flags.boolean({ description: 'Report eligible attempts and standalone drafts without deleting' })
  declare dryRun: boolean | undefined

  async run() {
    const jobLogger = logger.child({
      job: 'exams.prune_attempts',
      dry_run: this.dryRun ?? false,
      retention_days: env.get('EXAM_RETENTION_DAYS'),
    })
    const startedAt = Date.now()

    jobLogger.info('job started')
    try {
      const cutoff = unfinishedAttemptCutoff()
      const counts = this.dryRun ? await this.preview(cutoff) : await this.prune(cutoff)
      const action = this.dryRun ? 'Would delete' : 'Deleted'
      this.logger.info(
        `${action} (unfinished attempts: ${counts.attempts}, standalone drafts: ${counts.standalone_drafts}, cutoff: ${cutoff})`
      )
      jobLogger.info({ ...counts, cutoff, duration_ms: Date.now() - startedAt }, 'job finished')
    } catch (error) {
      jobLogger.error({ err: error, duration_ms: Date.now() - startedAt }, 'job failed')
      throw error
    }
  }

  private async preview(cutoff: string) {
    const attempts = await prunableAttempts(cutoff).count('* as total').firstOrFail()
    const drafts = await prunableStandaloneDrafts(cutoff).count('* as total').firstOrFail()
    return {
      attempts: Number(attempts.$extras.total),
      standalone_drafts: Number(drafts.$extras.total),
    }
  }

  private async prune(cutoff: string) {
    let attempts = 0
    let drafts = 0
    let ownersProcessed = 0
    let lastOwner = 0

    for (;;) {
      const owners = await User.query()
        .select('id')
        .where('id', '>', lastOwner)
        .where((query) => {
          query
            .whereExists(prunableAttempts(cutoff).whereColumn('exam_attempts.user_id', 'users.id'))
            .orWhereExists(
              prunableStandaloneDrafts(cutoff).whereColumn('exam_states.user_id', 'users.id')
            )
        })
        .orderBy('id')
        .limit(100)
      if (!owners.length) break

      for (const { id } of owners) {
        const deleted = await db.transaction(async (trx) => {
          const user = await User.query({ client: trx }).where('id', id).forUpdate().first()
          if (!user) return null

          const deletedAttempts = await pruneUnfinishedAttempts(trx, id, cutoff)
          const [deletedDrafts] = await prunableStandaloneDrafts(cutoff, trx)
            .where('user_id', id)
            .delete()
          return { attempts: deletedAttempts, drafts: deletedDrafts }
        })
        if (deleted) {
          attempts += deleted.attempts
          drafts += deleted.drafts
          ownersProcessed += 1
        }
        lastOwner = id
      }
    }
    return { attempts, standalone_drafts: drafts, owners_processed: ownersProcessed }
  }
}

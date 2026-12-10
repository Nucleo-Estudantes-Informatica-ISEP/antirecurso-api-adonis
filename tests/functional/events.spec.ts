import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import Event from '#models/event'
import ZitadelAuthService from '#services/auth/zitadel_auth_service'
import { adminPayload, createOidcFixture, installFetchMock } from '#tests/helpers/token_factory'

test.group('Event date ranges', () => {
  test('a partial edit rejected after a concurrent commit returns 400 and keeps the valid range', async ({
    client,
    assert,
  }) => {
    ZitadelAuthService.clearCachesForTests()
    const fixture = await createOidcFixture()
    const key = randomUUID()
    const token = await fixture.sign(adminPayload(key, `${key}@example.test`))
    const event = await Event.create({
      name: 'Concurrent date edit',
      startDate: DateTime.fromISO('2026-03-01'),
      endDate: DateTime.fromISO('2026-03-30'),
    })

    const restoreFetch = installFetchMock(fixture.jwk)
    const writer = await db.transaction()
    const knex = db.connection().getWriteClient()
    const { promise: updateStarted, resolve: signalUpdate } = Promise.withResolvers<void>()
    const onQuery = ({ sql }: { sql: string }) => {
      if (sql.startsWith('update "events"')) signalUpdate()
    }

    try {
      await writer.from('events').where('id', event.id).update({ end_date: '2026-03-10' })
      knex.on('query', onQuery)
      const pending = client
        .patch(`/events/${event.id}`)
        .header('authorization', `Bearer ${token}`)
        .json({ start_date: '2026-03-20' })
        .then((response) => response)

      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          updateStarted,
          pending.then(() => {
            throw new Error('Event request ended before reaching the update')
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Event request never reached the update')),
              5000
            )
          }),
        ])
        await writer.commit()

        const response = await pending
        response.assertStatus(400)
        response.assertBody({ message: 'End date must be after or equal to start date' })
        await event.refresh()
        assert.equal(event.startDate.toISODate(), '2026-03-01')
        assert.equal(event.endDate.toISODate(), '2026-03-10')
      } finally {
        clearTimeout(timer)
        if (!writer.isCompleted) await writer.rollback()
        await pending.catch(() => {})
      }
    } finally {
      knex.off('query', onQuery)
      if (!writer.isCompleted) await writer.rollback()
      restoreFetch()
      ZitadelAuthService.clearCachesForTests()
      await event.delete()
    }
  })
})

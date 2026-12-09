import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { accountSubjectHash } from '#services/auth/user_identity'
import ZitadelAuthService from '#services/auth/zitadel_auth_service'
import StorageService, { StorageRequestError } from '#services/storage_service'
import Subject from '#models/subject'
import Note from '#models/note'
import User from '#models/user'
import {
  adminPayload,
  createOidcFixture,
  installFetchMock,
  userPayload,
} from '#tests/helpers/token_factory'

test.group('Notes', (group) => {
  const suffix = randomUUID().slice(0, 8)
  const USER_SUB = `notes-user-${suffix}`
  const USER_EMAIL = `notes-user-${suffix}@example.test`

  let userToken: string
  let oidcFixture: Awaited<ReturnType<typeof createOidcFixture>>
  let restoreFetch: () => void
  let subject: Subject
  let note: Note
  let seedUser: User

  group.setup(async () => {
    ZitadelAuthService.clearCachesForTests()
    oidcFixture = await createOidcFixture()
    restoreFetch = installFetchMock(oidcFixture.jwk)
    userToken = await oidcFixture.sign(userPayload(USER_SUB, USER_EMAIL))

    subject = await Subject.create({
      name: `Notes Subject ${suffix}`,
      slug: `notes-subject-${suffix}`,
      year: 2,
    })

    seedUser = await User.create({
      authSubject: USER_SUB,
      email: USER_EMAIL,
      name: 'Notes Test User',
      emailVerifiedAt: DateTime.now(),
    })

    note = await Note.create({
      title: `Test Note ${suffix}`,
      url: 'https://example.com/test.pdf',
      description: 'A test note',
      views: 0,
      nPages: null,
      uploadId: null,
      userId: seedUser.id,
      subjectId: subject.id,
    })
  })

  group.teardown(async () => {
    restoreFetch()
    ZitadelAuthService.clearCachesForTests()
    await note.delete()
    await seedUser.delete()
    await subject.delete()
  })

  // --- Listing (public / optional auth) ---

  test('GET /subjects/:id/notes without token returns list', async ({ client, assert }) => {
    const res = await client.get(`/subjects/${subject.id}/notes`)
    res.assertStatus(200)
    assert.isArray(res.body().data)
    assert.notProperty(res.body().data[0].user, 'email')
  })

  test('GET /subjects/:id/notes with unknown subject returns 404', async ({ client }) => {
    const res = await client.get('/subjects/999999/notes')
    res.assertStatus(404)
  })

  test('GET /notes/:id returns note details', async ({ client, assert }) => {
    const res = await client.get(`/notes/${note.id}`)
    res.assertStatus(200)
    res.assertBodyContains({ id: note.id, title: note.title, user: { id: seedUser.id } })
    assert.notProperty(res.body().user, 'email')
  })

  test('GET /notes/:id with unknown id returns 404', async ({ client }) => {
    const res = await client.get('/notes/999999')
    res.assertStatus(404)
  })

  // --- View tracking (auth required) ---

  test('POST /notes/:id/view without token returns 401', async ({ client }) => {
    const res = await client.post(`/notes/${note.id}/view`)
    res.assertStatus(401)
  })

  test('POST /notes/:id/view with token increments view count', async ({ client, assert }) => {
    await note.refresh()
    const before = note.views

    const res = await client
      .post(`/notes/${note.id}/view`)
      .header('authorization', `Bearer ${userToken}`)
    res.assertStatus(200)
    res.assertBodyContains({ url: 'https://example.com/test.pdf' })

    await note.refresh()
    assert.equal(note.views, before + 1)
  })

  test('POST /notes/:id/view with unknown note returns 404', async ({ client }) => {
    const res = await client
      .post('/notes/999999/view')
      .header('authorization', `Bearer ${userToken}`)
    res.assertStatus(404)
  })

  test('POST /notes/:id/view prefers verified private storage copy while retaining external url provenance', async ({
    client,
    assert,
  }) => {
    const uploadId = randomUUID()
    const preserved = await Note.create({
      title: `Preserved External Note ${suffix}`,
      url: 'https://drive.google.com/file/d/example-id/view',
      description: 'External note with private copy',
      views: 0,
      nPages: 12,
      uploadId,
      userId: seedUser.id,
      subjectId: subject.id,
    })

    const originalConfigured = StorageService.prototype.isConfigured
    const originalExists = StorageService.prototype.exists
    const originalDownload = StorageService.prototype.downloadNote
    const pdfBytes = Buffer.from('%PDF-1.7\npreserved-test')
    const downloadedPaths: string[] = []

    try {
      StorageService.prototype.isConfigured = () => true
      StorageService.prototype.exists = async (path) => path === `distribution/notes/${uploadId}`
      StorageService.prototype.downloadNote = async (path) => {
        downloadedPaths.push(path)
        return {
          $metadata: {},
          ContentType: 'application/pdf',
          Body: Readable.from([pdfBytes]),
        } as unknown as Awaited<ReturnType<StorageService['downloadNote']>>
      }

      const viewRes = await client
        .post(`/notes/${preserved.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      viewRes.assertStatus(200)
      const signedUrl = viewRes.body().url as string
      assert.isTrue(signedUrl.startsWith(`/api/protected/notes/${preserved.id}/file?expires=`))

      const query = signedUrl.slice(signedUrl.indexOf('?'))
      const unauthFileRes = await client.get(`/notes/${preserved.id}/file${query}`)
      unauthFileRes.assertStatus(401)

      const tamperedQuery = `${query.slice(0, -1)}${query.endsWith('0') ? '1' : '0'}`
      const tamperedFileRes = await client
        .get(`/notes/${preserved.id}/file${tamperedQuery}`)
        .header('authorization', `Bearer ${userToken}`)
      tamperedFileRes.assertStatus(403)

      const fileRes = await client
        .get(`/notes/${preserved.id}/file${query}`)
        .header('authorization', `Bearer ${userToken}`)
      fileRes.assertStatus(200)
      assert.equal(fileRes.headers()['content-type'], 'application/pdf')
      assert.equal(fileRes.headers()['cache-control'], 'private, no-store')
      assert.deepEqual(fileRes.body(), pdfBytes)
      assert.deepEqual(downloadedPaths, [`distribution/notes/${uploadId}`])

      const showRes = await client.get(`/notes/${preserved.id}`)
      showRes.assertStatus(200)
      assert.equal(showRes.body().url, 'https://drive.google.com/file/d/example-id/view')
      assert.equal(showRes.body().upload_id, uploadId)
    } finally {
      StorageService.prototype.isConfigured = originalConfigured
      StorageService.prototype.exists = originalExists
      StorageService.prototype.downloadNote = originalDownload
      await preserved.delete()
    }
  })

  test('POST /notes/:id/view returns 500 on transient storage failure even when external url is present', async ({
    client,
  }) => {
    const dualSource = await Note.create({
      title: `Transient Storage Error Note ${suffix}`,
      url: 'https://drive.google.com/file/d/transient-error/view',
      description: 'Dual-source note under transient S3 outage',
      views: 0,
      nPages: 5,
      uploadId: randomUUID(),
      userId: seedUser.id,
      subjectId: subject.id,
    })

    const originalConfigured = StorageService.prototype.isConfigured
    const originalExists = StorageService.prototype.exists

    try {
      StorageService.prototype.isConfigured = () => true
      StorageService.prototype.exists = async () => {
        throw new StorageRequestError('Upstream storage error', 500)
      }

      const res = await client
        .post(`/notes/${dualSource.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      res.assertStatus(500)
    } finally {
      StorageService.prototype.isConfigured = originalConfigured
      StorageService.prototype.exists = originalExists
      await dualSource.delete()
    }
  })

  test('replacing a preserved PDF with note_uploads ownership cleans both copies on account deletion', async ({
    client,
    assert,
  }) => {
    const authorSub = `preserved-owner-${randomUUID().slice(0, 8)}`
    const authorEmail = `${authorSub}@example.test`
    const authorUser = await User.create({
      authSubject: authorSub,
      email: authorEmail,
      name: 'Preserved Note Owner',
      emailVerifiedAt: DateTime.now(),
    })
    const authorAdminToken = await oidcFixture.sign(adminPayload(authorSub, authorEmail))
    const preservedUploadId = randomUUID()
    const replacementUploadId = randomUUID()

    const preservedNote = await Note.create({
      title: `Preserved Replaceable Note ${suffix}`,
      url: 'https://drive.google.com/file/d/replaceable-id/view',
      description: 'Preserved copy replaced before account deletion',
      views: 0,
      nPages: 8,
      uploadId: preservedUploadId,
      userId: authorUser.id,
      subjectId: subject.id,
    })

    await db.table('note_uploads').insert([
      { id: preservedUploadId, user_id: authorUser.id, created_at: new Date() },
      { id: replacementUploadId, user_id: authorUser.id, created_at: new Date() },
    ])

    const originalPromote = StorageService.prototype.promoteUploadedNote
    const originalDeleteAssets = StorageService.prototype.deleteNoteAssets
    const deletedUploadIds: string[] = []

    try {
      StorageService.prototype.promoteUploadedNote = async () => {}
      StorageService.prototype.deleteNoteAssets = async (id) => {
        deletedUploadIds.push(id)
      }

      const patchRes = await client
        .patch(`/notes/${preservedNote.id}`)
        .header('authorization', `Bearer ${authorAdminToken}`)
        .json({ upload_id: replacementUploadId })
      patchRes.assertStatus(200)
      assert.equal(patchRes.body().upload_id, replacementUploadId)
      assert.equal(patchRes.body().url, 'https://drive.google.com/file/d/replaceable-id/view')

      const deleteRes = await client
        .delete('/user')
        .header('authorization', `Bearer ${authorAdminToken}`)
        .json({ confirmation: 'DELETE_ANTIRECURSO_DATA' })
      deleteRes.assertStatus(204)
      assert.sameMembers(deletedUploadIds, [preservedUploadId, replacementUploadId])
      assert.isNull(await Note.find(preservedNote.id))
    } finally {
      StorageService.prototype.promoteUploadedNote = originalPromote
      StorageService.prototype.deleteNoteAssets = originalDeleteAssets
      await db.from('note_uploads').whereIn('id', [preservedUploadId, replacementUploadId]).delete()
      await db
        .from('deleted_accounts')
        .where('subject_hash', accountSubjectHash(authorSub))
        .delete()
      await Note.query().where('id', preservedNote.id).delete()
      await User.query().where('id', authorUser.id).delete()
    }
  })

  test('POST /notes/:id/view falls back to external url when stale upload_id is missing or storage is unconfigured', async ({
    client,
  }) => {
    const staleNote = await Note.create({
      title: `Stale Upload External Note ${suffix}`,
      url: 'https://myisepipp-my.sharepoint.com/:w:/g/personal/example',
      description: 'External note with stale upload id',
      views: 0,
      nPages: 10,
      uploadId: randomUUID(),
      userId: seedUser.id,
      subjectId: subject.id,
    })

    const originalConfigured = StorageService.prototype.isConfigured
    const originalExists = StorageService.prototype.exists

    try {
      StorageService.prototype.isConfigured = () => true
      StorageService.prototype.exists = async () => false

      const missingRes = await client
        .post(`/notes/${staleNote.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      missingRes.assertStatus(200)
      missingRes.assertBodyContains({
        url: 'https://myisepipp-my.sharepoint.com/:w:/g/personal/example',
      })

      StorageService.prototype.isConfigured = () => false
      const unconfiguredRes = await client
        .post(`/notes/${staleNote.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      unconfiguredRes.assertStatus(200)
      unconfiguredRes.assertBodyContains({
        url: 'https://myisepipp-my.sharepoint.com/:w:/g/personal/example',
      })
    } finally {
      StorageService.prototype.isConfigured = originalConfigured
      StorageService.prototype.exists = originalExists
      await staleNote.delete()
    }
  })

  test('POST /notes/:id/view keeps 400 and 503 errors for private-only notes without external url', async ({
    client,
  }) => {
    const privateOnly = await Note.create({
      title: `Missing Private Note ${suffix}`,
      url: null,
      description: 'Private note without stored object',
      views: 0,
      nPages: 10,
      uploadId: randomUUID(),
      userId: seedUser.id,
      subjectId: subject.id,
    })

    const originalConfigured = StorageService.prototype.isConfigured
    const originalExists = StorageService.prototype.exists

    try {
      StorageService.prototype.isConfigured = () => true
      StorageService.prototype.exists = async () => false
      const missingRes = await client
        .post(`/notes/${privateOnly.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      missingRes.assertStatus(400)

      StorageService.prototype.isConfigured = () => false
      StorageService.prototype.exists = originalExists
      const unconfiguredRes = await client
        .post(`/notes/${privateOnly.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      unconfiguredRes.assertStatus(503)
    } finally {
      StorageService.prototype.isConfigured = originalConfigured
      StorageService.prototype.exists = originalExists
      await privateOnly.delete()
    }
  })

  test('POST /notes/:id/view returns 404 when neither private copy nor url is set', async ({
    client,
  }) => {
    const emptyNote = await Note.create({
      title: `Empty Note ${suffix}`,
      url: null,
      description: null,
      views: 0,
      nPages: null,
      uploadId: null,
      userId: seedUser.id,
      subjectId: subject.id,
    })

    try {
      const res = await client
        .post(`/notes/${emptyNote.id}/view`)
        .header('authorization', `Bearer ${userToken}`)
      res.assertStatus(404)
    } finally {
      await emptyNote.delete()
    }
  })

  // --- Like (auth required) ---

  test('POST /notes/:id/like without token returns 401', async ({ client }) => {
    const res = await client.post(`/notes/${note.id}/like`)
    res.assertStatus(401)
  })

  test('POST /notes/:id/like with token toggles like', async ({ client, assert }) => {
    const res = await client
      .post(`/notes/${note.id}/like`)
      .header('authorization', `Bearer ${userToken}`)
    res.assertStatus(200)
    assert.isTrue(res.body().is_liked)
  })
})

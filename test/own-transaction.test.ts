import { buildConfig, createLocalReq, getPayload, initTransaction, killTransaction, commitTransaction, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startDb, type TestDb } from './db.js'
import { auditTrail, recordEvent } from '../src/index.js'

// An entry written in a transaction of its own must leave the caller's request as it found it.
let testDb: TestDb
let p: Payload

beforeAll(async () => {
  testDb = await startDb()
  p = await getPayload({
    key: 'owntx',
    config: await buildConfig({
      secret: 'a-made-up-app-secret-for-tests-only-0123456789',
      telemetry: false,
      typescript: { autoGenerate: false },
      db: testDb.adapter('owntx'),
      collections: [{ slug: 'users', auth: true, fields: [] }, { slug: 'notes', access: { read: () => true }, fields: [{ name: 'text', type: 'text' }] }],
      plugins: [auditTrail({ collections: ['notes'], actions: ['read'] })],
    }),
  } as never)
}, 120_000)
afterAll(async () => {
  await p?.destroy()
  await testDb?.stop()
})

const event = (req: PayloadRequest, actor?: unknown) => ({ action: 'read', subject: { collection: 'notes', id: 'n1' }, actor, req }) as never

describe('an entry written in its own transaction', () => {
  it('leaves the request without a transaction id, and a later transaction on it works', async () => {
    const user = (await p.create({ collection: 'users' as never, data: { email: 'staff@example.test', password: 'made-up-pw-123' } as never, overrideAccess: true })) as { id: string }
    const req = await createLocalReq({}, p)
    expect(req.transactionID).toBeUndefined()
    await recordEvent(p, event(req, user.id))
    expect(req.transactionID).toBeUndefined()

    // What a site does next on the same request: start its own transaction and write in it.
    const joined = !(await initTransaction(req))
    expect(joined).toBe(false)
    expect(req.transactionID).toBeTruthy()
    const note = (await p.create({ collection: 'notes' as never, data: { text: 'after' } as never, overrideAccess: true, req })) as { id: string }
    await commitTransaction(req)
    expect(((await p.findByID({ collection: 'notes' as never, id: note.id, overrideAccess: true })) as unknown as { text: string }).text).toBe('after')
  })

  it('also leaves the request alone when the entry is refused', async () => {
    const req = await createLocalReq({}, p)
    await expect(recordEvent(p, { ...(event(req) as object), action: 'not-an-action' } as never)).rejects.toThrow()
    expect(req.transactionID).toBeUndefined()
    await killTransaction(req)
  })
})

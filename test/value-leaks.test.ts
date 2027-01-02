import { BasePayload, buildConfig, type CollectionConfig, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { rawCollection, rawRows, startDb, type TestDb } from './db.js'
import { entryHash, valuesHash } from '../src/chain.js'
import { auditTrail, pruneAuditTrail, verifyAuditTrail } from '../src/index.js'

/**
 * A reader of the trail who may not read values must not get them back from anything they can read, and the value
 * log must never hold a sub-field the startup check would refuse on its own. Made-up sites and data only.
 */
const SECRET = 'a-made-up-app-secret-for-tests-only-0123456789'
let testDb: TestDb
let n = 0
const users: CollectionConfig = { slug: 'users', auth: true, fields: [{ name: 'role', type: 'text' }, { name: 'fav', type: 'relationship', relationTo: 'animals' }] }
// Another collection a logged group links to, with a field only some may read and a link to an account.
const breeders: CollectionConfig = { slug: 'breeders', access: { read: () => true, create: () => true }, fields: [{ name: 'name', type: 'text' }, { name: 'phone', type: 'text', access: { read: () => false } }, { name: 'contact', type: 'relationship', relationTo: 'users' }] }
const notes: CollectionConfig = { slug: 'notes', access: { read: () => true, create: () => true, update: () => true }, fields: [{ name: 'text', type: 'text' }, { name: 'count', type: 'number' }] }
const animals: CollectionConfig = {
  slug: 'animals',
  access: { read: () => true, create: () => true, update: () => true },
  fields: [
    { name: 'label', type: 'text' },
    {
      name: 'details',
      type: 'group',
      fields: [
        { name: 'weight', type: 'number' },
        { name: 'vetNote', type: 'text', hidden: true },
        { name: 'quietNote', type: 'text', admin: { hidden: true } },
        { name: 'staffOnly', type: 'text', access: { read: () => false } },
        { name: 'code', type: 'text', custom: { secret: true } },
        { name: 'cipher', type: 'text', custom: { encrypted: true } },
        { name: 'ownerName', type: 'text' },
        { name: 'keeper', type: 'relationship', relationTo: 'users' },
        { type: 'collapsible', label: 'More', fields: [{ name: 'tucked', type: 'text', hidden: true }, { name: 'colour', type: 'text' }] },
        { name: 'breeder', type: 'relationship', relationTo: 'breeders' },
        { name: 'either', type: 'relationship', relationTo: ['breeders', 'notes'] },
        { name: 'fans', type: 'join', collection: 'users', on: 'fav' } as never,
        { name: 'nick', type: 'text', virtual: true, hooks: { afterRead: [() => 'VIRTUAL-nick'] } },
        { type: 'tabs', tabs: [{ name: 'health', fields: [{ name: 'score', type: 'number' }, { name: 'diagnosis', type: 'text', hidden: true }] }] },
      ],
    },
    { name: 'rows', type: 'array', fields: [{ name: 'tag', type: 'text' }, { name: 'rowSecret', type: 'text', hidden: true }, { name: 'ref', type: 'relationship', relationTo: 'breeders' }] },
    { name: 'parts', type: 'blocks', blocks: [{ slug: 'part', fields: [{ name: 'kind', type: 'text' }, { name: 'pin', type: 'text', custom: { encrypted: true } }] }] },
  ],
}
const isAdmin = ({ req }: { req: { user?: unknown } }) => (req.user as { role?: string } | null)?.role === 'admin'

async function site() {
  const config = await buildConfig({
    secret: SECRET,
    telemetry: false,
    typescript: { autoGenerate: false },
    db: testDb.adapter(`leaks${++n}`),
    collections: [users, notes, breeders, animals],
    plugins: [
      auditTrail({
        collections: ['notes', 'animals'],
        values: { notes: ['count'], animals: ['details', 'rows', 'parts'] },
        personal: ['ownerName'],
        access: { read: () => true, values: isAdmin as never },
        sealGraceMinutes: 0,
        extraFields: [{ name: 'tenant', type: 'text' }],
        extra: () => ({ tenant: 't1' }),
      }),
    ],
  })
  return new BasePayload().init({ config })
}
const reader = { id: 'reader-1', role: 'viewer', collection: 'users' }
const admin = { id: 'admin-1', role: 'admin', collection: 'users' }
const view = async (p: Payload, user: Record<string, unknown>) => (await p.find({ collection: 'audit-events' as never, sort: ['chainKey', 'seq'], limit: 0, pagination: false, depth: 0, overrideAccess: false, user: user as never })).docs as unknown as Record<string, any>[]

/** Every guess a trail-only reader could make for a count going from one two-digit number to another, checked against what they can read. */
function guesses(e: Record<string, any>) {
  const extra = { tenant: e.tenant }
  const found: string[] = []
  for (let before = 0; before < 100; before++)
    for (let after = 0; after < 100; after++) {
      const vh = valuesHash({ count: { after, before } })
      if (e.valuesHash === vh || entryHash({ ...e, extra, valuesHash: vh } as never) === e.hash) found.push(`${before}->${after}`)
    }
  return found
}

beforeAll(async () => {
  testDb = await startDb()
}, 120_000)
afterAll(async () => {
  await testDb?.stop()
})

describe('a trail reader without access.values', () => {
  it('can’t read valuesHash, and can’t check guesses against valuesHash or the entry hash, before or after values are cleared', async () => {
    const p = await site()
    const note = (await p.create({ collection: 'notes', data: { text: 'a', count: 3 } as never, overrideAccess: true })) as unknown as { id: string }
    await p.update({ collection: 'notes', id: note.id, data: { count: 42 } as never, overrideAccess: true })
    const seen = (await view(p, reader)).find((e) => e.seq === 2)!
    expect(seen.changedFields).toEqual(['count'])
    expect(seen.values ?? null).toBeNull()
    expect(seen.valuesHash ?? null).toBeNull()
    await expect(p.find({ collection: 'audit-events' as never, where: { valuesHash: { exists: true } }, overrideAccess: false, user: reader as never })).rejects.toThrow()
    // The reconstruction is right: with the stored values (salt included) it gives the entry's hash.
    const stored = (await rawRows(p, 'audit-events')).find((e) => e.seq === 2)!
    expect(entryHash({ ...seen, extra: { tenant: seen.tenant }, valuesHash: valuesHash(stored.values) } as never)).toBe(seen.hash)
    expect(guesses({ ...seen, valuesHash: stored.valuesHash })).toEqual([])
    // A reader who may read values sees them as logged, without the salt.
    const full = (await view(p, admin)).find((e) => e.seq === 2)!
    expect(full.values).toEqual({ count: { before: 3, after: 42 } })
    expect(full.valuesHash).toBe(stored.valuesHash)
    expect((await verifyAuditTrail(p)).ok).toBe(true)
    // Cleared by age: the salt goes with the values, so nothing left can be checked against a guess.
    await pruneAuditTrail(p, { valuesOlderThanDays: 0, now: new Date(Date.now() + 60_000) })
    const after = (await rawRows(p, 'audit-events')).find((e) => e.seq === 2)!
    expect(after.values ?? null).toBeNull()
    expect(guesses({ ...(await view(p, reader)).find((e) => e.seq === 2)!, valuesHash: after.valuesHash })).toEqual([])
    expect((await verifyAuditTrail(p)).ok).toBe(true)
    await p.destroy()
  })

  it('an entry written before the salt still verifies, and its valuesHash stays behind access.values', async () => {
    const p = await site()
    const note = (await p.create({ collection: 'notes', data: { text: 'a', count: 5 } as never, overrideAccess: true })) as unknown as { id: string }
    await p.update({ collection: 'notes', id: note.id, data: { count: 6 } as never, overrideAccess: true })
    // Rewrite the newest entry the way 0.2.2 wrote it: values with no salt, and the hashes built from them.
    const e = (await view(p, admin)).find((x) => x.seq === 2)!
    const old = { count: { before: 5, after: 6 } }
    const vh = valuesHash(old)
    const hash = entryHash({ ...e, extra: { tenant: e.tenant }, valuesHash: vh } as never)
    await rawCollection(p, 'audit-events').updateOne({ hash: e.hash }, { $set: { values: old, valuesHash: vh, hash } })
    await rawCollection(p, 'audit-events-heads').updateOne({ key: e.chainKey }, { $set: { hash } })
    expect((await verifyAuditTrail(p)).ok).toBe(true)
    expect((await view(p, reader)).find((x) => x.seq === 2)!.valuesHash ?? null).toBeNull()
    expect((await view(p, admin)).find((x) => x.seq === 2)!.values).toEqual(old)
    await p.destroy()
  })
})

describe('sub-fields of a logged group, array or blocks field', () => {
  it('starts as before, and leaves out every sub-field the startup check would refuse on its own', async () => {
    const p = await site()
    const keeper = (await p.create({ collection: 'users', data: { email: 'keeper@example.invalid', password: 'pw-made-up-long', role: 'member' } as never })) as unknown as { id: string }
    const details = (w: number, s: string) => ({ weight: w, vetNote: `VET-${s}`, quietNote: `QUIET-${s}`, staffOnly: `STAFF-${s}`, code: `CODE-${s}`, cipher: `CIPHER-${s}`, ownerName: `OWNER-${s}`, keeper: keeper.id, tucked: `TUCKED-${s}`, colour: `colour-${s}`, health: { score: w, diagnosis: `DIAG-${s}` } })
    const a = (await p.create({ collection: 'animals', data: { label: 'x', details: details(10, 'one'), rows: [{ tag: 'tag-one', rowSecret: 'ROWSECRET-one' }], parts: [{ blockType: 'part', kind: 'kind-one', pin: 'PIN-one' }] } as never, overrideAccess: true })) as unknown as { id: string }
    await p.update({ collection: 'animals', id: a.id, data: { details: details(11, 'two'), rows: [{ tag: 'tag-two', rowSecret: 'ROWSECRET-two' }], parts: [{ blockType: 'part', kind: 'kind-two', pin: 'PIN-two' }] } as never, overrideAccess: true })
    const stored = (await rawRows(p, 'audit-events')).filter((e) => e.subjectCollection === 'animals' && e.values)
    expect(stored).toHaveLength(1)
    const text = JSON.stringify(stored[0]!.values)
    for (const off of ['VET-', 'QUIET-', 'STAFF-', 'CODE-', 'CIPHER-', 'OWNER-', 'TUCKED-', 'DIAG-', 'ROWSECRET-', 'PIN-', '"keeper"']) expect(text).not.toContain(off)
    // (A block row with more than one field is stored by its id only, as before.)
    for (const kept of ['colour-one', 'colour-two', 'tag-one', 'tag-two']) expect(text).toContain(kept)
    const v = (await view(p, admin)).find((e) => e.subjectCollection === 'animals' && e.values)!.values
    expect(v.details.before).toMatchObject({ weight: 10, colour: 'colour-one', health: { score: 10 } })
    expect(v.details.after).toMatchObject({ weight: 11, colour: 'colour-two', health: { score: 11 } })
    // A change only to left-out sub-fields logs no values for that field.
    await p.update({ collection: 'animals', id: a.id, data: { details: { ...details(11, 'two'), vetNote: 'VET-three', code: 'CODE-three' } } as never, overrideAccess: true })
    const latest = (await rawRows(p, 'audit-events')).filter((e) => e.subjectCollection === 'animals').sort((x, y) => y.seq - x.seq)[0]!
    expect(latest.changedFields).toContain('details')
    expect(latest.values ?? null).toBeNull()
    expect(JSON.stringify(await rawRows(p, 'audit-events'))).not.toContain('-three')
    expect((await verifyAuditTrail(p)).ok).toBe(true)
    await p.destroy()
  })

  it('stores links to other documents as ids only, at any depth, and leaves out joins and virtual fields', async () => {
    const p = await site()
    const kid = (await p.create({ collection: 'users', data: { email: 'contact-person@example.invalid', password: 'pw-made-up-long', role: 'member' } as never })) as unknown as { id: string }
    const breeder = async (s: string) => (await p.create({ collection: 'breeders', data: { name: `BREEDER-NAME-${s}`, phone: `PHONE-${s}`, contact: kid.id } as never, overrideAccess: true })) as unknown as { id: string }
    const b1 = await breeder('one')
    const b2 = await breeder('two')
    const a = (await p.create({ collection: 'animals', data: { details: { weight: 1, breeder: b1.id, either: { relationTo: 'breeders', value: b1.id } }, rows: [{ tag: 't1', ref: b1.id }], parts: [{ blockType: 'part', kind: 'kind-one' }] } as never, overrideAccess: true })) as unknown as { id: string }
    await p.update({ collection: 'users', id: kid.id, data: { fav: a.id } as never, overrideAccess: true })
    // Saved with Payload's default depth, so the saved copies carry the linked documents in full.
    await p.update({ collection: 'animals', id: a.id, data: { details: { weight: 2, breeder: b2.id, either: { relationTo: 'breeders', value: b2.id } }, rows: [{ tag: 't2', ref: b2.id }], parts: [{ blockType: 'part', kind: 'kind-two' }] } as never, overrideAccess: true })
    const e = (await rawRows(p, 'audit-events')).filter((x) => x.subjectCollection === 'animals' && x.values).at(-1)!
    const text = JSON.stringify(e.values)
    for (const off of ['BREEDER-NAME', 'PHONE-', 'contact-person', 'VIRTUAL-', '"fans"', '"nick"', '"contact"']) expect(text).not.toContain(off)
    const same = (x: unknown, id: unknown) => expect(String(x)).toBe(String(id))
    same(e.values.details.after.breeder, b2.id)
    same(e.values.details.before.breeder, b1.id)
    expect(e.values.details.after.either.relationTo).toBe('breeders')
    same(e.values.details.after.either.value, b2.id)
    same(e.values.rows.after[0].ref, b2.id)
    expect(e.values.rows.after[0].tag).toBe('t2')
    // Rows keep their allowed sub-fields, whatever their number.
    expect(e.values.parts.after[0]).toMatchObject({ blockType: 'part', kind: 'kind-two' })
    expect(e.values.parts.before[0]).toMatchObject({ blockType: 'part', kind: 'kind-one' })
    expect((await verifyAuditTrail(p)).ok).toBe(true)
    await p.destroy()
  })
})

# Changelog

## 0.2.2 (2027-01-01)

- Security release. Update to 0.2.2; nothing else to change. Some saves that changed a published record on a collection with draft autosave could go unrecorded. An autosave is now skipped only when the record's stored copy is the same after the write as before it, so every write that changes the published record gets an entry, and real draft autosaves stay unrecorded as before. Tested: 118 tests, 2 of them new, on MongoDB and Postgres; one new test fails without the change. Not tested: localized collections, globals (the plugin doesn't record them).

## 0.2.1 (2026-12-07)

- An entry written in a transaction of its own (an event recorded on a request that had none, such as a read audit) no longer leaves that finished transaction's id on the caller's request. Payload's data loader, shared by the request and the plugin's copy of it, wrote the id back onto the original request, so a later `initTransaction(req)` joined a transaction that was already committed. Depending on the adapter, later writes in the request then failed, or (seen on MongoDB) ran with no transaction around them. The copy now has its own data loader. Tested: 2 new tests, 116 in all on MongoDB and Postgres (the id stays absent after a successful and after a refused entry; a new transaction and write on the same request succeed), MongoDB. Not tested: Postgres, which CI runs; the seal and verify paths, which build their own requests and never touch a caller's.

## 0.2.0 (2026-11-25)

- A list field going from missing or null to `[]` is no longer listed as a change. A site that added an array field to users saw an entry on each older user's first save, with nothing changed. Missing, null and an empty list now compare equal, for readable fields and for hidden fields compared as stored. Adding or removing items still counts, and an empty string, `0` or `false` still differ from missing. The hash chain is untouched: only the comparison changed. Tested: 4 new unit tests on the comparison, full suite on MongoDB. Not tested here: Postgres (CI runs it) and the reporting site's own users.

- Works on Payload's Postgres adapter (`@payloadcms/db-postgres`) as well as MongoDB. The plugin already used Payload's Local API and `where` queries, so three things changed:
  - Verify read entries sharing one millisecond in the wrong order when ids are numbers: it compared ids as text, so id 10 came before id 9, while the database and the seal sort them as numbers. A full verify after a seal could report a break on an intact trail. Ids are now compared as numbers when both are.
  - With `onWriteError: 'log'`, a failed entry write ran inside the change's transaction. Postgres aborts a transaction after a failed statement, which took the change with it. The write now runs inside a savepoint, rolled back if it fails, so the change stays. MongoDB is unchanged.
  - A required site field in `extraFields` can't be stored empty on Postgres (not null). See the README's limits.
- The same 110 tests run on both databases: `npm test` (MongoDB) and `npm run test:postgres` (Postgres, a throwaway server from `embedded-postgres`). CI runs both. Raw tampering in the tests goes through one helper (`test/db.ts`) that uses the driver on MongoDB and the adapter's own methods on Postgres.
- Test teardown on Postgres now ends every database pool and waits for the connections to close before it stops the embedded server. Before, the run passed but reported 74 unhandled "terminating connection" errors and failed CI. Test-only; nothing in `src` changed. Tested: the Postgres suite, 110 passed, zero unhandled errors. Not tested: other Postgres versions.
- Tested: all 110 tests on MongoDB (a replica set) and on PostgreSQL 18, with Payload 3.92.1, three runs of the Postgres suite without a failure. That covers entries on create, update and delete, the append-only and read refusals, verify, seals, adoption and pruning.
- Not tested: SQLite, `@payloadcms/db-vercel-postgres`, Neon or any managed Postgres, older Postgres versions, and the MongoDB-only index drop and rebuild check (on Postgres that test checks the declared index and verify only). The savepoint path needs `@payloadcms/db-postgres/drizzle` or `@payloadcms/db-vercel-postgres/drizzle` to resolve; with neither it runs without one.
## 0.1.0 (2026-11-13)

- `verifyAuditTrail` no longer reads the whole trail into memory. It reads a page at a time (`pageSize`, default 1,000), keeps only the running state, and gives the same answer as before for every case tested. A read that fails, returns more than asked or comes back out of order now gives a failed result naming the place (`ok: false, finished: false`) where a failed read used to throw. Existing calls work unchanged.
- New verify options: `from` (a seal's or checkpoint's digest: check only what was written after it), `stopAfter` (stop after that many entries; the result is not finished, never ok) and `onProgress`. The result gains `finished`, `partial`, `range` and `summary`, so a partial check can't be read as a full one.
- The trail gets a compound index on `chainKey` and `seq`, which verify's paging sorts by. It's declared in the collection's `indexes`, not created by the plugin at startup.
- From the security read of 8a3bebb:
  - A seal head with no seals is a break ("every seal is missing"). It used to pass. With the head removed too, only a check `from` a digest kept elsewhere notices; the README says so.
  - A check `from` a checkpoint no longer reports a false link break when a surviving seal links to an older checkpoint: from a checkpoint, every seal is read, as in a full verify.
  - The verify result lists every cut it read (`cuts`), and the summary names them, so a checkpoint nobody wrote stands out.
  - `pruneAuditTrail` runs a full verify before `olderThanDays` cuts anything and refuses on a break (`verify: false` skips it).
- Fixed: after a second prune, verify reported "a seal doesn't link to the seal before it" on an intact trail. A checkpoint now records, inside its digest, the digest of each seal its cut removes that a remaining seal links to (`pins`), and verify accepts a seal whose predecessor is gone only where a checkpoint recorded it. This also closes a gap: the oldest seal could be removed with its entries, and verify passed. A checkpoint written before this change records nothing, so a trail pruned by an earlier build reports a link break; no version was published with the old format.
- Setting a password (create, update, or a reset by emailed link) records `password` by name, when the stored hash or salt changed. They're never listed, so it used to leave no entry. Found by the first site that used it; its tests are ported.
- A hidden or read-restricted field no longer shows as changed on every update. It's compared as stored, read inside the write's transaction before and after, so a change made by a site hook or a restore is still recorded and an unchanged one isn't. Only digests are kept, in memory, per request and per write (a stack, so nested and concurrent writes don't mix), never in `req.context`.
- Several writes at once on one request (a hook fanning out updates) each keep their own reading, keyed by record. An update whose earlier reading is missing fails, or with `onWriteError: 'log'` is logged and recorded from the saved copies; it's never guessed quietly.
- A reset that fails leaves nothing behind on the request: a later sign-in on it forgets the reset's reading.
- An auth collection's create no longer lists `collection`.
- `onWriteError: 'log'` logs the error's name, not its message.
- `fromPluginEvent` finds Payload when an event has no `req`: from the event's `payload`, a `{ payload }` binding, or the one Payload the plugin started on (it refuses to guess between several). MFA's `start(payload, { userId })` raises such an event.
- `fromPluginEvent` no longer rejects a plugin's action when the write fails for an event without a `req`: there's no transaction to undo, so it logs the error's name and returns. A mapper error, an unknown action or origin, or no Payload found still throw, with or without a `req`, as do failed writes with a `req`. `onError: 'fail'` throws always; `onError: 'log'` is as before, now logging the name only.
- The README's `via` example records the Hats hat worn as well as the account, as Hats' README promises.

- From the 2026-11-10 test self-audit: with `onWriteError: 'log'`, a failed entry can no longer undo the change it records (it's written through the database adapter in that mode), and without transactions the chain's head is put back when an entry fails, so verify never reports a break that didn't happen. Events recorded through `recordEvent` get the site's own fields from its `extra` resolver unless the caller gave them.

- `adoptExistingEntries(payload)`: a one-time adoption seal for a site switching from its own audit log, so its unhashed entries pass verify and are tamper-evident from then on (asked for while wiring it into the first site, 2026-11-10). Regular seals cover only hashed entries and continue from the newest seal of any kind; prune keeps adopted entries until a cut passes them all.
- Each entry's hash now covers its logged values' own hash, so removing that hash can't unlock editing the values (found by the adoption's security read).

First version, extracted from the first site's own audit trail, with the decisions in `docs/adr/0001-design.md` (including the pre-publish read and the owner's choice of a tamper-evident trail): field names never values, same-transaction writes that fail closed, `via`, the opt-in value log with startup refusals, the sink for other plugins, per-record hash chains, seals, retention with checkpoints, and `verifyAuditTrail`. After the reviewer's read of `21b195e`: autosave is skipped only for a real draft autosave of that record; entries written outside a request transaction get their own; each entry hashes when the one before it was written; pruning cuts only at a seal's end.

Tested: 25 tests. The head check and the conditional seal head were each checked to fail their tests when removed. Not yet used on a site.

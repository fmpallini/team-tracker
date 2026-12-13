// test/browser-copy-fixtures.test.ts — browser copies (the IndexedDB live store) a released build left behind, opened
// by today's code. test/tmv-fixtures.test.ts does the same for the .tmv files; read its header for why frozen bytes.
//
// The stakes here are the edits a file does not have yet: a copy with `unwrittenChanges` holds up to a whole auto-save
// interval (1–24 h) of work. If an update can no longer open the copy the previous build left (the row-key HMAC, the
// AAD layout, the meta's shape, the record paths of doc-records.ts), that work is gone. Each fixture is the raw rows of
// one copy (meta, records, blobs), bytes as {"$b64": …}, restored as is into a fresh database.
//
// Adding one: as for the .tmv files, `WRITE_FORMAT_FIXTURES=1 npx vitest run test/tmv-fixtures.test.ts
// test/browser-copy-fixtures.test.ts` on the release that changed the copy's layout, then add it to FIXTURES. It never
// overwrites a fixture.
import { readFileSync, writeFileSync } from 'node:fs'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { openLiveDb, type LiveDb, type LiveMeta, type BlobEntry } from '../src/core/live-db'
import { createLiveStore } from '../src/core/live-store'
import { readDoc } from '../src/core/live-open'
import { serializeRecords, splitDoc } from '../src/core/doc-records'
import { blobCodec, recordCodec, resetSessionKey } from '../src/core/crypto'
import { createImageStore } from '../src/core/image-store'
import { migrate } from '../src/core/document'
import { GOLDEN_IMAGES, GOLDEN_PASSWORD, GOLDEN_STAMP, goldenDoc } from './fixtures/tmv/content'

/** The releases whose browser copies are frozen here, with the schema version each one wrote. */
const FIXTURES = [{ release: '4.1.4', schema: 22 }]

interface Dump { meta: LiveMeta; records: { key: string; value: unknown }[]; blobs: BlobEntry[] }

// Relative to the repo root, where vitest runs (jsdom's import.meta.url is not a file: URL).
const fixturePath = (name: string): string => `test/fixtures/browser-copy/${name}`
const b64 = (b: Uint8Array): string => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''))
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

const toJson = (dump: Dump): string =>
  JSON.stringify(dump, (_k, v: unknown) => (ArrayBuffer.isView(v) ? { $b64: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) } : v), 1) + '\n'
const fromJson = (text: string): Dump =>
  JSON.parse(text, (_k, v: unknown) => (v && typeof v === 'object' && typeof (v as { $b64?: unknown }).$b64 === 'string' ? unb64((v as { $b64: string }).$b64) : v)) as Dump

async function freshDb(): Promise<LiveDb> {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  return openLiveDb(new IDBFactory())
}

beforeEach(() => resetSessionKey())
afterEach(() => { resetSessionKey(); vi.unstubAllGlobals() })

describe.each(FIXTURES)('the $release browser copies (schema $schema)', ({ release, schema }) => {
  describe.each([
    { kind: 'encrypted', password: GOLDEN_PASSWORD },
    { kind: 'plain', password: null },
  ])('the $kind copy', ({ kind, password }) => {
    test('opens with every record, picture and the unwritten-changes flag it was left with', async () => {
      const dump = fromJson(readFileSync(fixturePath(`${release}-${kind}.json`), 'utf-8'))
      const db = await freshDb()
      const docId = dump.meta.docId
      await db.commit(docId, { putRecords: dump.records, deleteRecords: [], putBlobs: dump.blobs, deleteBlobs: [], meta: dump.meta })

      const meta = (await db.getMeta(docId))!
      expect(meta).toMatchObject({
        docId: goldenDoc().docId, encrypted: password !== null, schemaVersion: schema, unwrittenChanges: true,
        lastWriteId: GOLDEN_STAMP.writeId, knownWriteIds: [GOLDEN_STAMP.writeId], fileName: 'Golden 4.1.4.tmv',
      })
      const codec = password === null ? null : await recordCodec(password, meta.salt!)
      if (codec) expect(await codec.verifyCheck(meta.check!)).toBe(true)

      const { records, blobs, legacyBlobs } = await createLiveStore(db, docId, codec).load()
      expect(legacyBlobs).toBe(false)
      expect(readDoc(records)).toMatchObject({ ...goldenDoc(), schemaVersion: expect.any(Number) as number })

      // Picture rows hold the bytes exactly as the file would (sealed under the file key when encrypted).
      const images = createImageStore(password === null ? null : await blobCodec(password, meta.salt!))
      for (const [id, stored] of blobs) images.adoptStored(id, stored)
      for (const img of GOLDEN_IMAGES) {
        const bytes = await images.getPlain(img.id)
        expect(bytes && Array.from(bytes)).toEqual(Array.from(img.bytes))
      }
    }, 30_000)
  })
})

describe.skipIf(!process.env.WRITE_FORMAT_FIXTURES)('writing this release\'s browser copies (WRITE_FORMAT_FIXTURES=1)', () => {
  test('writes <version>-encrypted.json and <version>-plain.json, and never over an existing file', async () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf-8')) as { version: string }
    const doc = migrate(goldenDoc())
    // Under the encrypted .tmv fixture's own salt: a real copy is sealed under its file's key.
    const salt = readFileSync(`test/fixtures/tmv/${version}-encrypted.tmv`).slice(5, 21)

    for (const kind of ['encrypted', 'plain'] as const) {
      const db = await freshDb()
      const images = createImageStore(kind === 'encrypted' ? await blobCodec(GOLDEN_PASSWORD, salt) : null)
      const putBlobs = new Map<string, Uint8Array>()
      for (const img of GOLDEN_IMAGES) {
        images.putPlain(img.id, img.bytes)
        putBlobs.set(img.id, (await images.getStored(img.id))!)
      }
      const store = createLiveStore(db, doc.docId, kind === 'encrypted' ? await recordCodec(GOLDEN_PASSWORD, salt) : null)
      await store.write({
        clear: true,
        puts: serializeRecords(splitDoc(doc)),
        putBlobs,
        meta: {
          fileName: `Golden ${version}.tmv`, fileId: 'golden-file-id',
          lastWriteId: GOLDEN_STAMP.writeId, knownWriteIds: [GOLDEN_STAMP.writeId], lastFileWriteAt: GOLDEN_STAMP.savedAt,
          // Edits made after that write: the case where the copy is all there is.
          unwrittenChanges: true,
        },
      })
      const all = await db.readAll(doc.docId)
      const dump: Dump = { meta: (await db.getMeta(doc.docId))!, records: all.records, blobs: all.blobs }
      writeFileSync(fixturePath(`${version}-${kind}.json`), new TextEncoder().encode(toJson(dump)), { flag: 'wx' })
    }
  }, 30_000)
})

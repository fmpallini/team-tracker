// src/core/live-store.ts — one document's slice of the browser live store:
// path-addressed records (doc-records.ts) sealed with the file's own key
// (crypto.ts's recordCodec) on top of the raw IndexedDB layer (live-db.ts).
//
// Row layout. A row's key is derived from its path: HMAC-SHA256 of the path under a
// per-document random secret (`LiveMeta.keySecret`, sealed under the document's key when it is
// encrypted), cut to 128 bits. The same path always lands on the same row, so a write needs no
// map of what exists (and no read of the stored rows), while no key reveals a title, a name or
// a date to anyone without the secret. The row value is
//   encrypted:  { s: sealed JSON text of { path, value } }   AAD = `<docId>:<key>`
//   plain:      { t: that JSON text }
// A record arrives as the JSON text of its value (the persister has serialized it to diff it) and is
// spliced into the row's text as it is, never parsed and stringified again.
// The AAD ties a row to its document and key, so rows swapped between keys (or
// documents) fail to open instead of yielding another record's content.
// A password change keeps the secret (only its sealing changes), so every row keeps its key
// and `rekey` just re-seals them in place.
// Image blobs are stored exactly as the file holds them (ImageStore.getStored:
// already sealed under the file key, or raw for a plain file); this module never seals the bytes. A picture's row
// key is derived the same way from `blob:<imageId>`, and the row carries the image id in `name`, sealed (AAD
// `<docId>:blob:<key>`) when the copy is encrypted: an image id is the SHA-256 prefix of the picture's bytes, so as a
// bare key it would tell anyone able to read the browser's storage which known picture a protected document holds.
// Rows written by earlier builds are keyed by the image id and have no `name`; `load` reports them (`legacyBlobs`) and
// `rekey` rewrites every picture row under its derived key, which is how live-open.ts moves such a copy.
//
// Header-key coupling (the 3.2.0 bug class): the codec handed to
// `createLiveStore` must come from the same `recordCodec` call whose `salt` ends
// up in `meta`, never from a second lookup of the global session-key cache.
import type { RecordCodec } from './crypto'
import { CorruptFileError } from './crypto'
import type { DocRecords } from './doc-records'
import type { BlobEntry, LiveDb, LiveMeta } from './live-db'
import { SCHEMA_VERSION } from './document'

export interface LiveChange {
  /** path → the JSON text of the record's value. */
  puts?: ReadonlyMap<string, string>
  deletes?: string[]
  putBlobs?: Map<string, Uint8Array>
  deleteBlobs?: string[]
  meta?: Partial<LiveMeta>
  /** Replace the document wholesale: every existing record and blob goes in the same commit, under a fresh meta (and key secret). */
  clear?: boolean
}

export interface LiveStore {
  readonly docId: string
  readonly encrypted: boolean
  meta(): Promise<LiveMeta | undefined>
  /**
   * Reads and opens every record and blob (by image id). Rejects with CorruptFileError if the copy's key secret or any
   * row does not open under this store's codec. `legacyBlobs`: some picture rows are still keyed by image id (see top).
   */
  load(): Promise<{ records: DocRecords; blobs: Map<string, Uint8Array>; legacyBlobs: boolean }>
  /**
   * What the document holds, without reading a value: the number of records, which of `imageIds` it holds a picture
   * row for, and how many picture rows are none of those (a picture the document lacks, or a row from an earlier build).
   * Rejects with CorruptFileError when the copy cannot be written under this store's codec (no key secret, or one that
   * does not open).
   */
  stat(imageIds: Iterable<string>): Promise<{ records: number; blobIds: string[]; otherBlobs: number }>
  /**
   * Reads and opens the one record at `path` (undefined: the copy has none), without touching the others. Rejects with
   * CorruptFileError when the key secret or the row does not open under this store's codec, or the row names another path.
   */
  read(path: string): Promise<unknown>
  /** One atomic commit. Throws (and changes nothing, in the store or in memory) if the commit fails. */
  write(change: LiveChange): Promise<void>
  /** Re-seals every record under `codec` (null: plain), replaces the blobs with `blobs`, and updates meta, in one commit; only then swaps the codec. A failure leaves the old codec in force. */
  rekey(codec: RecordCodec | null, blobs: Map<string, Uint8Array>): Promise<void>
  /** Points the store at the key the copy is under now (another tab may have re-keyed it) and drops what it remembered of the copy's meta. */
  useCodec(codec: RecordCodec | null): void
  /** Deletes the document's meta, records and blobs. */
  remove(): Promise<void>
}

interface Payload { path: string; value: unknown }
type Row = { s: Uint8Array } | { t: string }

const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export function createLiveStore(db: LiveDb, docId: string, initialCodec: RecordCodec | null): LiveStore {
  let codec = initialCodec
  // The meta as this store last saw it (null: not read yet; undefined: there is none). Only the tab holding the write
  // lock writes, and a takeover goes through `useCodec` (live-follow.ts), so a flush need not read it again.
  let metaCache: LiveMeta | undefined | null = null
  // The row-key HMAC key, with the sealed secret it was opened from: a meta that carries other bytes means another key.
  let keyed: { sealed: Uint8Array; hmac: CryptoKey } | null = null

  const aad = (key: string) => `${docId}:${key}`
  const nameAad = (key: string) => `${docId}:blob:${key}`
  const secretAad = `${docId}:key-secret`

  async function seal(c: RecordCodec | null, key: string, text: string): Promise<Row> {
    return c ? { s: await c.seal(aad(key), enc(text)) } : { t: text }
  }

  async function open(c: RecordCodec | null, key: string, row: unknown): Promise<Payload> {
    // isView, not instanceof: bytes read back from IndexedDB can come from another realm.
    const r = row as Partial<{ s: Uint8Array; t: string }> | null
    let payload: unknown
    try {
      if (r && ArrayBuffer.isView(r.s)) {
        if (!c) throw new CorruptFileError()
        payload = JSON.parse(dec(await c.open(aad(key), r.s)))
      } else if (r && typeof r.t === 'string' && !c) {
        payload = JSON.parse(r.t)
      } else {
        throw new CorruptFileError()
      }
    } catch { throw new CorruptFileError() }
    if (!payload || typeof (payload as Payload).path !== 'string') throw new CorruptFileError()
    return payload as Payload
  }

  const sealSecret = (c: RecordCodec | null, secret: Uint8Array): Promise<Uint8Array> => (c ? c.seal(secretAad, secret) : Promise.resolve(secret))

  /** The secret in `m`, opened under `c`. A copy without one (written by an earlier build) or whose one does not open is unusable. */
  async function openSecret(c: RecordCodec | null, m: LiveMeta): Promise<Uint8Array> {
    const sealed = m.keySecret as Uint8Array | undefined
    if (!sealed || !ArrayBuffer.isView(sealed)) throw new CorruptFileError()
    if (!c) {
      if (m.encrypted) throw new CorruptFileError()
      return sealed
    }
    try { return await c.open(secretAad, sealed) } catch { throw new CorruptFileError() }
  }

  const hmacOf = (secret: Uint8Array): Promise<CryptoKey> =>
    crypto.subtle.importKey('raw', secret.slice(), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])

  async function keyer(m: LiveMeta): Promise<CryptoKey> {
    if (keyed && m.keySecret && sameBytes(keyed.sealed, m.keySecret)) return keyed.hmac
    const hmac = await hmacOf(await openSecret(codec, m))
    keyed = { sealed: m.keySecret, hmac }
    return hmac
  }

  const rowKey = async (hmac: CryptoKey, path: string): Promise<string> =>
    hex(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, enc(path))).subarray(0, 16))
  const blobKey = (hmac: CryptoKey, imageId: string): Promise<string> => rowKey(hmac, `blob:${imageId}`)

  async function blobRow(c: RecordCodec | null, hmac: CryptoKey, imageId: string, bytes: Uint8Array): Promise<BlobEntry> {
    const id = await blobKey(hmac, imageId)
    return { id, bytes, name: c ? await c.seal(nameAad(id), enc(imageId)) : imageId }
  }

  /** The image id a picture row holds (null: a row from an earlier build, keyed by it). A name that does not open, or that does not derive the row's own key, is corrupt. */
  async function openBlobName(c: RecordCodec | null, hmac: CryptoKey | null, row: BlobEntry): Promise<string | null> {
    if (row.name === undefined) return null
    let imageId: string
    try {
      if (c && ArrayBuffer.isView(row.name)) imageId = dec(await c.open(nameAad(row.id), row.name as Uint8Array))
      else if (!c && typeof row.name === 'string') imageId = row.name
      else throw new CorruptFileError()
    } catch { throw new CorruptFileError() }
    if (!hmac || (await blobKey(hmac, imageId)) !== row.id) throw new CorruptFileError()
    return imageId
  }

  async function freshMeta(c: RecordCodec | null): Promise<LiveMeta> {
    return {
      docId, encrypted: c !== null, salt: c ? c.salt : null, check: c ? await c.makeCheck() : null,
      keySecret: await sealSecret(c, crypto.getRandomValues(new Uint8Array(16))),
      lastWriteId: null, knownWriteIds: [],
      unwrittenChanges: false, schemaVersion: SCHEMA_VERSION, fileName: '', modifiedAt: Date.now(), lastFileWriteAt: null,
    }
  }

  async function currentMeta(): Promise<LiveMeta | undefined> {
    if (metaCache === null) metaCache = await db.getMeta(docId)
    return metaCache
  }

  return {
    docId,
    get encrypted() { return codec !== null },

    async meta() {
      metaCache = await db.getMeta(docId)
      return metaCache
    },

    async load() {
      const meta = await db.getMeta(docId)
      const hmac = meta ? await keyer(meta) : null
      const all = await db.readAll(docId)
      const records: DocRecords = new Map()
      for (const row of all.records) {
        const { path, value } = await open(codec, row.key, row.value)
        records.set(path, value)
      }
      const blobs = new Map<string, Uint8Array>()
      let legacyBlobs = false
      for (const row of all.blobs) {
        const imageId = await openBlobName(codec, hmac, row)
        if (imageId === null) legacyBlobs = true
        blobs.set(imageId ?? row.id, row.bytes)
      }
      return { records, blobs, legacyBlobs }
    },

    async stat(imageIds) {
      const meta = await currentMeta()
      if (!meta) return { records: 0, blobIds: [], otherBlobs: 0 }
      const hmac = await keyer(meta)
      const { records, blobKeys } = await db.stat(docId)
      const held = new Set(blobKeys)
      const blobIds: string[] = []
      for (const id of imageIds) if (held.has(await blobKey(hmac, id))) blobIds.push(id)
      return { records, blobIds, otherBlobs: held.size - blobIds.length }
    },

    async read(path) {
      const meta = await currentMeta()
      if (!meta) return undefined
      const key = await rowKey(await keyer(meta), path)
      const row = await db.readRecord(docId, key)
      if (row === undefined) return undefined
      const payload = await open(codec, key, row)
      if (payload.path !== path) throw new CorruptFileError()
      return payload.value
    },

    async write(change) {
      const existing = await currentMeta()
      // Clearing starts the document over: a fresh meta, with a fresh secret, replaces whatever the old one said.
      const base = change.clear || !existing ? await freshMeta(codec) : existing
      const hmac = await keyer(base)
      const putRecords: { key: string; value: unknown }[] = []
      for (const [path, json] of change.puts ?? []) {
        const key = await rowKey(hmac, path)
        putRecords.push({ key, value: await seal(codec, key, `{"path":${JSON.stringify(path)},"value":${json}}`) })
      }
      const deleteRecords = change.clear ? [] : await Promise.all((change.deletes ?? []).map((p) => rowKey(hmac, p)))
      const putBlobs: BlobEntry[] = []
      for (const [imageId, bytes] of change.putBlobs ?? []) putBlobs.push(await blobRow(codec, hmac, imageId, bytes))
      // The image id itself too: the picture's row may still be one from an earlier build, keyed by it.
      const deleteBlobs = change.clear ? [] : (await Promise.all((change.deleteBlobs ?? []).map(async (imageId) => [await blobKey(hmac, imageId), imageId]))).flat()
      const needsMeta = existing === undefined || change.meta !== undefined || putRecords.length > 0 || deleteRecords.length > 0
        || (change.putBlobs?.size ?? 0) > 0 || (change.deleteBlobs?.length ?? 0) > 0
      const meta: LiveMeta | undefined = needsMeta ? { ...base, ...change.meta, docId, modifiedAt: Date.now() } : undefined
      await db.commit(docId, {
        putRecords, deleteRecords, putBlobs, deleteBlobs,
        meta,
        clear: change.clear,
      })
      // Only after the commit: a failed one must leave what this store believes about the copy as it was.
      if (meta) metaCache = meta
    },

    async rekey(next, blobs) {
      const all = await db.readAll(docId)
      const existing = await db.getMeta(docId)
      const secret = existing ? await openSecret(codec, existing) : crypto.getRandomValues(new Uint8Array(16))
      // The secret stays, so every row keeps its key and is re-sealed in place.
      const putRecords: { key: string; value: unknown }[] = []
      for (const row of all.records) {
        const payload = await open(codec, row.key, row.value)
        putRecords.push({ key: row.key, value: await seal(next, row.key, JSON.stringify(payload)) })
      }
      // Every picture is written afresh under its derived key, so a row from an earlier build (keyed by image id) is dropped
      // with the pictures no longer in the set.
      const hmac = await hmacOf(secret)
      const putBlobs: BlobEntry[] = []
      for (const [imageId, bytes] of blobs) putBlobs.push(await blobRow(next, hmac, imageId, bytes))
      const kept = new Set(putBlobs.map((b) => b.id))
      const meta: LiveMeta = {
        ...(existing ?? await freshMeta(next)),
        encrypted: next !== null, salt: next ? next.salt : null, check: next ? await next.makeCheck() : null,
        keySecret: await sealSecret(next, secret),
        modifiedAt: Date.now(),
      }
      await db.commit(docId, {
        putRecords, deleteRecords: [], putBlobs,
        deleteBlobs: all.blobs.map((b) => b.id).filter((key) => !kept.has(key)),
        meta,
      })
      codec = next
      metaCache = meta
      keyed = null
    },

    useCodec(next) {
      codec = next
      metaCache = null
      keyed = null
    },

    async remove() {
      await db.deleteDoc(docId)
      metaCache = null
      keyed = null
    },
  }
}

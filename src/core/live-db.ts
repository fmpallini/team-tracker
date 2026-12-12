// src/core/live-db.ts — the raw IndexedDB layer under the browser live store
// (live-store.ts adds sealing, live-persist.ts adds diffing). A database of its
// own, separate from idb.ts's `team-tracker` key/value store, because it needs
// per-document ranges and multi-store transactions.
//
//   meta    key docId                one LiveMeta per document
//   records key [docId, recordKey]   { docId, key, value }
//   blobs   key [docId, blobKey]     { docId, id, bytes, name }
//
// A blob row's `id` is the row key live-store.ts derives for the picture, and `name` the image id it holds, in the
// form live-store.ts gives it (sealed for an encrypted copy). Rows written by earlier builds have no `name`: their key is
// the image id itself.
//
// Everything a document owns is reachable by the range [docId] .. [docId, []]
// (an array sorts after any string key part).
import { stall } from './stall'

export interface LiveMeta {
  docId: string
  encrypted: boolean
  /** The PBKDF2 salt the records are sealed under (same as the file header's); null for plain documents. */
  salt: Uint8Array | null
  /** Sealed known plaintext, so the password can be tested without opening a record. */
  check: Uint8Array | null
  /**
   * The random secret the document's record keys are derived from (live-store.ts): sealed under the document's key when
   * it is encrypted, raw when it is not. Fixed for the life of the copy, so a password change keeps every key.
   */
  keySecret: Uint8Array
  /** writeId of the last file write or file load this browser knows about. */
  lastWriteId: string | null
  /** The last 20 writeIds this browser produced or loaded, newest first. */
  knownWriteIds: string[]
  /** True while the browser copy has edits the file at `lastWriteId` lacks. */
  unwrittenChanges: boolean
  schemaVersion: number
  fileName: string
  /**
   * Which file on disk the copy follows (core/file-identity.ts's id): an OS copy of that file carries the same docId, and
   * must not take the copy over (live-open.ts). Absent on a copy from before this field, or kept only where files had no id.
   */
  fileId?: string
  modifiedAt: number
  lastFileWriteAt: number | null
}

export interface LiveBatch {
  putRecords: { key: string; value: unknown }[]
  deleteRecords: string[]
  putBlobs: BlobEntry[]
  deleteBlobs: string[]
  meta?: LiveMeta
  /** Delete every record and blob of the document first, in the same transaction: the batch then replaces the document wholesale. */
  clear?: boolean
}

/** One picture row: `id` is its row key, `name` the image id as live-store.ts stores it (absent on a row from an earlier build). */
export interface BlobEntry { id: string; bytes: Uint8Array; name?: unknown }

export interface LiveDb {
  getMeta(docId: string): Promise<LiveMeta | undefined>
  listMeta(): Promise<LiveMeta[]>
  readAll(docId: string): Promise<{ records: { key: string; value: unknown }[]; blobs: BlobEntry[] }>
  /** One record row's value, or undefined when there is none. */
  readRecord(docId: string, key: string): Promise<unknown>
  /** What the document holds, without reading a value: the number of records and the row keys of its blobs. */
  stat(docId: string): Promise<{ records: number; blobKeys: string[] }>
  /** One transaction over all three stores: everything in `batch` lands, or nothing does (a rejection keeps the browser's error name, e.g. QuotaExceededError). */
  commit(docId: string, batch: LiveBatch): Promise<void>
  deleteDoc(docId: string): Promise<void>
  close(): void
}

const DB_VERSION = 1

interface RecordRow { docId: string; key: string; value: unknown }
interface BlobRow extends BlobEntry { docId: string }

/** Every key whose first part is `docId`. */
const docRange = (docId: string): IDBKeyRange => IDBKeyRange.bound([docId], [docId, []])

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

function whenDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

export async function openLiveDb(factory: IDBFactory | undefined = globalThis.indexedDB, name = 'team-tracker-live'): Promise<LiveDb> {
  if (!factory) throw new Error('IndexedDB is unavailable')
  const idb: IDBFactory = factory
  // One cached connection, like idb.ts. It must notice when it stops being usable (the browser
  // force-closed it, or another tab wants to upgrade the database) and reopen on the next call.
  let conn: Promise<IDBDatabase> | null = null
  let closed = false

  function connect(): Promise<IDBDatabase> {
    if (closed) return Promise.reject(new Error('live database is closed'))
    if (conn) return conn
    // A wedged backend never answers the open (core/stall.ts): every open then waited forever on this cached promise.
    // The deadline rejects instead, so sharedLiveDb() falls back to running without a browser copy and the next open
    // tries afresh; a connection that turns up late is closed unused.
    const opening = stall(new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(name, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'docId' })
        if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: ['docId', 'key'] })
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: ['docId', 'id'] })
      }
      req.onsuccess = () => {
        const db = req.result
        db.addEventListener('close', () => { conn = null })
        db.addEventListener('versionchange', () => { db.close(); conn = null })
        resolve(db)
      }
      req.onblocked = () => console.error('IndexedDB open is blocked by another tab holding an older connection')
      req.onerror = () => {
        conn = null // a failed open must not poison later calls
        reject(req.error ?? new Error('IndexedDB open request failed'))
      }
    }), `IndexedDB open (${name})`, { onLate: (db) => db.close() })
    opening.catch(() => {
      if (conn === opening) conn = null
    })
    conn = opening
    return conn
  }

  await connect()

  async function read<T>(stores: string[], fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const db = await connect()
    const tx = db.transaction(stores, 'readonly')
    return fn(tx)
  }

  return {
    getMeta: (docId) => read(['meta'], (tx) => request<LiveMeta | undefined>(tx.objectStore('meta').get(docId))),
    listMeta: () => read(['meta'], (tx) => request<LiveMeta[]>(tx.objectStore('meta').getAll())),
    readAll: (docId) => read(['records', 'blobs'], async (tx) => {
      const [records, blobs] = await Promise.all([
        request<RecordRow[]>(tx.objectStore('records').getAll(docRange(docId))),
        request<BlobRow[]>(tx.objectStore('blobs').getAll(docRange(docId))),
      ])
      return { records: records.map((r) => ({ key: r.key, value: r.value })), blobs: blobs.map((b) => ({ id: b.id, bytes: b.bytes, ...(b.name !== undefined ? { name: b.name } : {}) })) }
    }),
    readRecord: (docId, key) => read(['records'], async (tx) =>
      (await request<RecordRow | undefined>(tx.objectStore('records').get([docId, key])))?.value),
    stat: (docId) => read(['records', 'blobs'], async (tx) => {
      const [records, blobKeys] = await Promise.all([
        request<number>(tx.objectStore('records').count(docRange(docId))),
        request<IDBValidKey[]>(tx.objectStore('blobs').getAllKeys(docRange(docId))),
      ])
      return { records, blobKeys: blobKeys.map((k) => (k as [string, string])[1]) }
    }),
    async commit(docId, batch) {
      const db = await connect()
      const tx = db.transaction(['meta', 'records', 'blobs'], 'readwrite')
      const done = whenDone(tx)
      try {
        const records = tx.objectStore('records'), blobs = tx.objectStore('blobs')
        if (batch.clear) {
          records.delete(docRange(docId))
          blobs.delete(docRange(docId))
        }
        for (const r of batch.putRecords) records.put({ docId, key: r.key, value: r.value } satisfies RecordRow)
        for (const k of batch.deleteRecords) records.delete([docId, k])
        for (const b of batch.putBlobs) blobs.put({ docId, id: b.id, bytes: b.bytes, ...(b.name !== undefined ? { name: b.name } : {}) } satisfies BlobRow)
        for (const id of batch.deleteBlobs) blobs.delete([docId, id])
        if (batch.meta) tx.objectStore('meta').put(batch.meta)
      } catch (e) {
        try { tx.abort() } catch { /* already finished */ }
        done.catch(() => {})
        throw e
      }
      await done
    },
    async deleteDoc(docId) {
      const db = await connect()
      const tx = db.transaction(['meta', 'records', 'blobs'], 'readwrite')
      const done = whenDone(tx)
      tx.objectStore('meta').delete(docId)
      tx.objectStore('records').delete(docRange(docId))
      tx.objectStore('blobs').delete(docRange(docId))
      await done
    },
    close() {
      closed = true
      void conn?.then((db) => db.close(), () => {})
      conn = null
    },
  }
}

let shared: Promise<LiveDb | null> | null = null

/**
 * The app's one connection, opened on first use. Null when the browser cannot open IndexedDB (private mode,
 * blocked storage): the document then runs from memory and the file alone. A failure is not remembered, so the
 * next document opened tries again.
 */
export function sharedLiveDb(): Promise<LiveDb | null> {
  shared ??= openLiveDb().catch((e: unknown) => {
    console.error(e)
    shared = null
    return null
  })
  return shared
}

/** Test seam: forgets the shared connection (closing it) so the next call opens afresh. */
export function resetSharedLiveDb(): void {
  const old = shared
  shared = null
  void old?.then((db) => db?.close())
}

// jsdom has no IndexedDB implementation (verified: `typeof window.indexedDB
// === 'undefined'`), so every other test file that touches core/idb.ts mocks
// it out entirely (`vi.mock('../src/core/idb', ...)`). That leaves idb.ts's
// own logic — connection caching, the "failed open doesn't poison future
// calls" retry behavior, the actual get/set/del wrappers — completely
// unexercised. fake-indexeddb (dev-only) closes that gap.
import 'fake-indexeddb/auto'
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { STALL_MS } from '../src/core/stall'

// Each test dynamically re-imports the module after `vi.resetModules()` so
// its module-scoped `dbPromise` cache starts fresh — otherwise the first
// test to run would permanently decide whether later tests see a cached
// connection or a fresh `indexedDB.open()` call.
async function freshIdb() {
  vi.resetModules()
  return import('../src/core/idb')
}

test('set then get round-trips the value', async () => {
  const { idbSet, idbGet } = await freshIdb()
  await idbSet('k1', { hello: 'world' })
  await expect(idbGet('k1')).resolves.toEqual({ hello: 'world' })
})

test('get on a missing key resolves undefined, not an error', async () => {
  const { idbGet } = await freshIdb()
  await expect(idbGet('does-not-exist')).resolves.toBeUndefined()
})

test('set overwrites an existing value for the same key', async () => {
  const { idbSet, idbGet } = await freshIdb()
  await idbSet('k2', 'first')
  await idbSet('k2', 'second')
  await expect(idbGet('k2')).resolves.toBe('second')
})

test('del removes the key', async () => {
  const { idbSet, idbGet, idbDel } = await freshIdb()
  await idbSet('k3', 'value')
  await idbDel('k3')
  await expect(idbGet('k3')).resolves.toBeUndefined()
})

test('idbSetDurable resolves only once its transaction has committed, asking for strict durability', async () => {
  const { idbSetDurable, idbGet } = await freshIdb()
  // Every transaction the module opens: the durability it asked for, and whether it had committed.
  const seen: { durability: unknown; committed: boolean }[] = []
  const open = indexedDB.open.bind(indexedDB)
  const spy = vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
    const req = open(...args)
    req.addEventListener('success', () => {
      const db = req.result
      const transaction = db.transaction.bind(db)
      db.transaction = ((names: string | string[], mode?: IDBTransactionMode, opts?: IDBTransactionOptions) => {
        const t = transaction(names, mode, opts)
        const entry = { durability: opts?.durability, committed: false }
        seen.push(entry)
        t.addEventListener('complete', () => { entry.committed = true })
        return t
      }) as typeof db.transaction
    })
    return req
  })
  await idbSetDurable('durable', { at: 1 })
  expect(seen).toEqual([{ durability: 'strict', committed: true }]) // committed by the time it resolved
  await expect(idbGet('durable')).resolves.toEqual({ at: 1 })
  spy.mockRestore()
})

// Callers write a durable marker (permission-probe.ts) precisely because they act on it having reached disk: a
// transaction that does not commit must reject, not resolve as if the marker were there.
test('idbSetDurable rejects when its transaction aborts instead of committing, and nothing is stored', async () => {
  const { idbSetDurable, idbGet } = await freshIdb()
  const open = indexedDB.open.bind(indexedDB)
  const spy = vi.spyOn(indexedDB, 'open').mockImplementation((...args) => {
    const req = open(...args)
    req.addEventListener('success', () => {
      const db = req.result
      const transaction = db.transaction.bind(db)
      db.transaction = ((names: string | string[], mode?: IDBTransactionMode, opts?: IDBTransactionOptions) => {
        const t = transaction(names, mode, opts)
        // After the module has queued its put and wired its handlers, as a quota error or a closing backend would.
        if (opts?.durability === 'strict') queueMicrotask(() => t.abort())
        return t
      }) as typeof db.transaction
    })
    return req
  })
  await expect(idbSetDurable('marker', 1)).rejects.toThrow(/IndexedDB transaction (failed|aborted)/)
  spy.mockRestore()
  await expect(idbGet('marker')).resolves.toBeUndefined()
})

test('idbKeysWithPrefix lists exactly the string keys under the prefix', async () => {
  const { idbSet, idbKeysWithPrefix } = await freshIdb()
  await idbSet('tt-perm-probe:a', 1)
  await idbSet('tt-perm-probe:b', 2)
  await idbSet('tt-perm-prompt-crash', 3)
  await idbSet('lastHandle', 4)
  expect((await idbKeysWithPrefix('tt-perm-probe:')).sort()).toEqual(['tt-perm-probe:a', 'tt-perm-probe:b'])
  expect(await idbKeysWithPrefix('nothing-here:')).toEqual([])
})

test('stores non-string values (e.g. a FileSystemFileHandle-shaped object) intact', async () => {
  const { idbSet, idbGet } = await freshIdb()
  const handle = { kind: 'file', name: 'team.tmv' }
  await idbSet('k4', handle)
  await expect(idbGet('k4')).resolves.toEqual(handle)
})

test('reuses a single cached connection across multiple calls instead of reopening every time', async () => {
  const { idbSet, idbGet, idbDel } = await freshIdb()
  const openSpy = vi.spyOn(indexedDB, 'open')
  await idbSet('k5', 'a')
  await idbGet('k5')
  await idbDel('k5')
  expect(openSpy).toHaveBeenCalledTimes(1)
  openSpy.mockRestore()
})

// Matches the source comment: "a failed open must not poison future calls
// with a rejected cache entry" — openDb() resets its cached promise to null
// on error specifically so the next call gets a fresh attempt instead of
// replaying the same rejection forever.
test('a failed open does not poison the cache — the next call gets a fresh, working attempt', async () => {
  const { idbGet } = await freshIdb()
  const openSpy = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
    const req = {} as IDBOpenDBRequest
    queueMicrotask(() => {
      Object.defineProperty(req, 'error', { value: new Error('boom'), configurable: true })
      req.onerror?.(new Event('error'))
    })
    return req
  })

  await expect(idbGet('k6')).rejects.toThrow('boom')
  openSpy.mockRestore()

  // Real indexedDB.open() again — no lingering rejected promise.
  await expect(idbGet('k6')).resolves.toBeUndefined()
})

describe('the cached connection recovers instead of failing every later call', () => {
  /** Runs `fn` while recording every connection indexedDB.open() hands out. */
  async function captureConnections<T>(fn: () => Promise<T>): Promise<{ result: T; dbs: IDBDatabase[] }> {
    const dbs: IDBDatabase[] = []
    const realOpen = indexedDB.open.bind(indexedDB)
    const spy = vi.spyOn(indexedDB, 'open').mockImplementation((name: string, version?: number) => {
      const req = realOpen(name, version)
      req.addEventListener('success', () => { dbs.push(req.result) })
      return req
    })
    try {
      return { result: await fn(), dbs }
    } finally {
      spy.mockRestore()
    }
  }

  test('a connection the browser closed underneath us is reopened by the next call', async () => {
    const { idbSet, idbGet } = await freshIdb()
    const { dbs } = await captureConnections(async () => {
      await idbSet('k', 'v1')
    })
    expect(dbs).toHaveLength(1)
    // What Chrome does under storage pressure / "clear site data": the
    // connection is force-closed and `close` is dispatched at it.
    dbs[0]!.close()
    // fake-indexeddb only accepts its own event class in dispatchEvent(), so
    // fire the `close` listeners it holds directly.
    const listeners = (dbs[0] as unknown as { listeners: { type: string; callback: () => void }[] }).listeners
    listeners.filter((l) => l.type === 'close').forEach((l) => l.callback())

    await expect(idbGet('k')).resolves.toBe('v1')
  })

  test('a newer-version request from another tab is not blocked by our open connection', async () => {
    const { idbSet } = await freshIdb()
    await idbSet('k', 'v1')

    const upgraded = await new Promise<'upgraded' | 'blocked' | 'timeout'>((resolve) => {
      const req = indexedDB.open('team-tracker', 2)
      req.onblocked = () => resolve('blocked')
      req.onsuccess = () => { req.result.close(); resolve('upgraded') }
      req.onerror = () => resolve('timeout')
      setTimeout(() => resolve('timeout'), 1000)
    })

    expect(upgraded).toBe('upgraded')
  })
})

describe('a backend that never answers (core/stall.ts)', () => {
  /** Hands out open requests that never fire any event, until `answer()` is called — then a working fake. */
  function wedgedFactory(): { factory: IDBFactory; pending: IDBOpenDBRequest[]; heal: () => void } {
    const real = new FakeIDBFactory()
    const state = { wedged: true, pending: [] as IDBOpenDBRequest[] }
    const factory = {
      open: (name: string, version?: number) => {
        if (!state.wedged) return real.open(name, version)
        const req = {} as IDBOpenDBRequest
        state.pending.push(req)
        return req
      },
    } as unknown as IDBFactory
    return { factory, pending: state.pending, heal: () => { state.wedged = false } }
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  test('the open rejects with a StallError instead of hanging, and the next call opens afresh', async () => {
    const wedged = wedgedFactory()
    vi.stubGlobal('indexedDB', wedged.factory)
    const { idbGet, idbSet } = await freshIdb()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const first = idbGet('lastHandle')
    const assertion = expect(first).rejects.toMatchObject({ name: 'StallError' })
    await vi.advanceTimersByTimeAsync(STALL_MS)
    await assertion
    vi.useRealTimers()

    wedged.heal()
    await idbSet('k', 'v')
    await expect(idbGet('k')).resolves.toBe('v')
  })

  test('a connection that turns up after the deadline is closed, not kept', async () => {
    const wedged = wedgedFactory()
    vi.stubGlobal('indexedDB', wedged.factory)
    const { idbGet } = await freshIdb()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const assertion = expect(idbGet('k')).rejects.toMatchObject({ name: 'StallError' })
    await vi.advanceTimersByTimeAsync(STALL_MS)
    await assertion

    const late = { close: vi.fn(), addEventListener: vi.fn() }
    const req = wedged.pending[0] as unknown as { result: unknown; onsuccess: () => void }
    req.result = late
    req.onsuccess()
    await Promise.resolve()
    await Promise.resolve()
    expect(late.close).toHaveBeenCalled()
  })
})

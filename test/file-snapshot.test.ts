import { createFileSnapshot, followAutoSaveInterval, writeOpenOnceWritable, type FileHealth, type FileSnapshotDeps } from '../src/core/file-snapshot'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { contentFingerprint } from '../src/core/snapshot'
import { parsePlainWithVersion } from '../src/core/crypto'
import type { FileSession } from '../src/core/fs'
import type { LivePersister } from '../src/core/live-persist'

const fsMocks = vi.hoisted(() => {
  class ExternalChangeError extends Error {}
  return {
    ExternalChangeError,
    writeFile: vi.fn(async (_s: unknown, _b: Uint8Array) => {}),
    downloadFallback: vi.fn(),
    // The asking itself (prompt, or picker where the prompt crashed) is fs.ts's, covered by fs.test.ts.
    requestWriteAccess: vi.fn(async (_s: unknown, _o: { copyBytes(): Promise<Uint8Array>; discardExternal?: boolean }): Promise<'granted' | 'rewrite' | 'denied'> => 'granted'),
  }
})
vi.mock('../src/core/fs', () => fsMocks)

const HOUR = 60 * 60_000

function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  return {
    schedule: (fn: () => void, ms: number) => {
      const id = next++
      pending.set(id, { fn, ms })
      return () => { pending.delete(id) }
    },
    count: () => pending.size,
    delays: () => [...pending.values()].map((t) => t.ms),
    fire: () => { const all = [...pending.values()]; pending.clear(); all.forEach((t) => t.fn()) },
  }
}

let clock: number
const session = (withHandle = true): FileSession => ({ handle: withHandle ? ({} as unknown as FileSystemFileHandle) : null, name: 'f.tmv', lastModified: 1 })

function rig(over: Partial<FileSnapshotDeps> & { handle?: boolean; dirty?: boolean } = {}) {
  const store: Store = createStore(createEmptyDocument('en-US'))
  if (over.dirty !== false) store.update((d) => { d.nav.split = true })
  const persister = { flush: vi.fn(async () => {}), markFileWritten: vi.fn(async () => {}), markFileCurrent: vi.fn(async () => {}) } as unknown as LivePersister & { flush: ReturnType<typeof vi.fn>; markFileWritten: ReturnType<typeof vi.fn>; markFileCurrent: ReturnType<typeof vi.fn> }
  const timers = manualTimers()
  const onExternalChange = vi.fn()
  const snap = createFileSnapshot({
    store, session: session(over.handle !== false), getPassword: () => null, persister,
    onExternalChange, now: () => clock, schedule: timers.schedule, ...over,
  })
  return { store, snap, persister, timers, onExternalChange }
}

beforeEach(() => {
  clock = 1_000_000
  fsMocks.writeFile.mockReset().mockImplementation(async () => {})
  fsMocks.downloadFallback.mockReset()
  fsMocks.requestWriteAccess.mockReset().mockImplementation(async () => 'granted')
})

describe('a write the file does not need is skipped', () => {
  const setInterval = (store: Store, min: number) => store.update((d) => { d.prefs.autoSaveMin = min })

  test('an edit undone before the close: nothing written, dirty cleared, the browser copy told the file is current', async () => {
    const { store, snap, persister } = rig({ dirty: false, fileMatchesDoc: true })
    store.update((d) => { d.prefs.autoSaveMin = 120 })
    store.update((d) => { d.prefs.autoSaveMin = 60 })
    expect(store.dirty).toBe(true)
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
    expect(store.dirty).toBe(false)
    expect(persister.markFileCurrent).toHaveBeenCalledTimes(1)
  })

  test('an update that changed nothing writes nothing on the timer', async () => {
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    store.update(() => {}) // an update that changed nothing
    expect(await snap.writeNow('timer')).toEqual({ ok: true })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
  })

  test('navigation alone never writes: the store does not even turn dirty', async () => {
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    store.updateNav((d) => { d.nav.split = true })
    expect(store.dirty).toBe(false)
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
  })

  test('a real edit is written, and undoing a later one back to the written content is skipped again', async () => {
    const { store, snap, persister } = rig({ dirty: false, fileMatchesDoc: true })
    setInterval(store, 120)
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    setInterval(store, 180)
    setInterval(store, 120)
    expect(await snap.writeNow('timer')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    expect(persister.markFileCurrent).toHaveBeenCalledTimes(1)
    setInterval(store, 60)
    await snap.writeNow('timer')
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(2)
  })

  test('a document not known to match its file (browser copy ahead at open) is always written', async () => {
    const { store, snap } = rig({ dirty: false })
    store.markDirty()
    await snap.writeNow('close')
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('fileHolds(null), after another tab may have written the file, writes even content equal to the old fingerprint', async () => {
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    snap.fileHolds(null)
    store.update(() => {}) // an update that changed nothing
    await snap.writeNow('close')
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('a fingerprint handed over by fileWritten / fileReloaded / fileHolds is what later writes compare with', async () => {
    const { store, snap } = rig({ dirty: false })
    snap.fileReloaded(await contentFingerprint(store.doc))
    store.update(() => {}) // an update that changed nothing
    await snap.writeNow('close')
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
  })

  test('an edit landing during the comparison is written, not skipped', async () => {
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    store.update(() => {}) // an update that changed nothing
    const close = snap.writeNow('close')
    store.update((d) => { d.prefs.autoSaveMin = 120 })
    await close
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('typing still inside an editor debounce counts: a clean document whose editors hold an edit is written', async () => {
    const ref: { store?: Store } = {}
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true, flushPending: () => ref.store!.update((d) => { d.prefs.autoSaveMin = 120 }) })
    ref.store = store
    await snap.writeNow('timer')
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test("'open' and 'export' always write", async () => {
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    store.update(() => {}) // an update that changed nothing
    await snap.writeNow('open')
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })
})

describe('writeNow', () => {
  test('writes through the file handle, commits the stamp it wrote, and marks the document saved', async () => {
    const { store, snap, persister } = rig()
    const revBefore = store.rev

    expect(await snap.writeNow('close')).toEqual({ ok: true })

    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    const bytes = fsMocks.writeFile.mock.calls[0]![1]
    const stamp = parsePlainWithVersion(bytes)!.stamp!
    expect(persister.markFileWritten).toHaveBeenCalledWith(stamp, revBefore)
    expect(store.dirty).toBe(false)
    expect(fsMocks.downloadFallback).not.toHaveBeenCalled()
  })

  test('commits pending editor input and the browser copy before it serializes', async () => {
    const order: string[] = []
    const persister = { flush: vi.fn(async () => { order.push('persister') }), markFileWritten: vi.fn(async () => {}) }
    const { snap } = rig({ flushPending: () => order.push('editors'), persister: persister as never })
    fsMocks.writeFile.mockImplementation(async () => { order.push('write') })
    await snap.writeNow('close')
    expect(order).toEqual(['editors', 'persister', 'write'])
  })

  test('a clean document is not written for the timer or for close, but is for open and export', async () => {
    const { snap } = rig({ dirty: false })
    expect(await snap.writeNow('timer')).toEqual({ ok: true })
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
    expect(await snap.writeNow('open')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    expect(await snap.writeNow('export')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(2)
  })

  test('a read-only tab never writes', async () => {
    const { store, snap } = rig()
    store.setReadOnly(true)
    expect(await snap.writeNow('close')).toEqual({ ok: false, reason: 'readonly' })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
  })

  test('an edit that lands during the write is not in the bytes, so the document stays dirty', async () => {
    const { store, snap } = rig()
    fsMocks.writeFile.mockImplementation(async () => { store.update((d) => { d.nav.split = false }) })
    expect(await snap.writeNow('timer')).toEqual({ ok: true })
    expect(store.dirty).toBe(true)
    // and no trailing write is queued: the next moment (timer, close) takes it
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('two calls at once share one write', async () => {
    const { snap } = rig()
    let release!: () => void
    fsMocks.writeFile.mockImplementation(() => new Promise<void>((r) => { release = r }))
    const a = snap.writeNow('timer')
    const b = snap.writeNow('timer')
    await vi.waitFor(() => expect(fsMocks.writeFile).toHaveBeenCalled())
    release()
    expect(await Promise.all([a, b])).toEqual([{ ok: true }, { ok: true }])
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('a close that joins a write already in flight still leaves the file current: it writes again for edits made since', async () => {
    const { store, snap } = rig()
    let release!: () => void
    fsMocks.writeFile.mockImplementationOnce(() => new Promise<void>((r) => { release = r }))
    const timer = snap.writeNow('timer')
    await vi.waitFor(() => expect(fsMocks.writeFile).toHaveBeenCalled())
    store.update((d) => { d.prefs.autoSaveMin += 60 })
    const close = snap.writeNow('close')
    release()
    await Promise.all([timer, close])
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(2)
    expect(store.dirty).toBe(false)
  })

  test('the failure of a write the persister could not record does not turn a good file write into a failure', async () => {
    const { store, snap } = rig({ persister: { flush: vi.fn(async () => {}), markFileWritten: vi.fn(async () => { throw new Error('idb gone') }) } as never })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(store.dirty).toBe(false)
    spy.mockRestore()
  })

  test('a failed browser flush before the write does not stop the file write either', async () => {
    const { snap } = rig({ persister: { flush: vi.fn(async () => { throw new Error('quota') }), markFileWritten: vi.fn(async () => {}) } as never })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  test('without browser storage (no persister) it still writes', async () => {
    const { store, snap } = rig({ persister: null })
    expect(await snap.writeNow('close')).toEqual({ ok: true })
    expect(store.dirty).toBe(false)
  })
})

describe('failures', () => {
  test('a write that fails leaves the document dirty, the persister untouched, and the health on error', async () => {
    const { store, snap, persister } = rig()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.writeFile.mockRejectedValue(new Error('disk full'))
    expect(await snap.writeNow('close')).toEqual({ ok: false, reason: 'error' })
    expect(store.dirty).toBe(true)
    expect(persister.markFileWritten).not.toHaveBeenCalled()
    expect(snap.health()).toMatchObject({ kind: 'error' })
    spy.mockRestore()
  })

  test('a lapsed permission shows as such; re-granting clears it and writes what was waiting', async () => {
    const handle = {} as unknown as FileSystemFileHandle
    fsMocks.requestWriteAccess.mockResolvedValueOnce('granted')
    const session = { handle, name: 'f.tmv', lastModified: 1 }
    const { store, snap } = rig({ session })
    fsMocks.writeFile.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    expect(await snap.writeNow('timer')).toEqual({ ok: false, reason: 'permission' })
    expect(snap.health()).toEqual({ kind: 'permission' })

    expect(await snap.resolveGrants()).toBe(true)
    expect(fsMocks.requestWriteAccess).toHaveBeenCalledWith(session, expect.objectContaining({ copyBytes: expect.any(Function) }))
    expect(snap.health().kind).toBe('ok')
    expect(store.dirty).toBe(false)
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(2)
  })

  test('resolveGrants reports false when the user declines, and the health stays on permission', async () => {
    const handle = {} as unknown as FileSystemFileHandle
    fsMocks.requestWriteAccess.mockResolvedValueOnce('denied')
    const { snap } = rig({ session: { handle, name: 'f.tmv', lastModified: 1 } })
    fsMocks.writeFile.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))
    await snap.writeNow('timer')
    expect(await snap.resolveGrants()).toBe(false)
    expect(snap.health()).toEqual({ kind: 'permission' })
  })

  test('a grant that emptied the file (the save picker) writes the document even when nothing was edited', async () => {
    fsMocks.requestWriteAccess.mockResolvedValueOnce('rewrite')
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    expect(await snap.resolveGrants()).toBe(true)
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
    expect(store.dirty).toBe(false)
  })

  test('an emptied file whose write then fails stays owed: the next timer writes it, clean document or not', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.requestWriteAccess.mockResolvedValueOnce('rewrite')
    const { store, snap } = rig({ dirty: false, fileMatchesDoc: true })
    fsMocks.writeFile.mockRejectedValueOnce(new Error('disk full'))
    await snap.resolveGrants()
    expect(store.dirty).toBe(true)
    expect(await snap.writeNow('timer')).toEqual({ ok: true })
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })

  test('the copy for another file picked is the document as it is now', async () => {
    const { snap } = rig()
    await snap.resolveGrants()
    const { copyBytes } = fsMocks.requestWriteAccess.mock.calls[0]![1]
    const bytes = await copyBytes()
    expect(parsePlainWithVersion(bytes)).not.toBeNull()
  })

  test('a file changed outside before the grant was asked: the conflict modal, not the grant', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.requestWriteAccess.mockRejectedValueOnce(new fsMocks.ExternalChangeError())
    const { snap, onExternalChange } = rig()
    expect(await snap.resolveGrants()).toBe(false)
    expect(onExternalChange).toHaveBeenCalledTimes(1)
    expect(snap.health()).toEqual({ kind: 'error', message: 'conflict' })
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  test('an external change opens the conflict handler once, not again while it is up', async () => {
    let open = false
    const { snap, onExternalChange } = rig({ isConflictOpen: () => open })
    fsMocks.writeFile.mockRejectedValue(new fsMocks.ExternalChangeError())
    onExternalChange.mockImplementation(() => { open = true })
    expect(await snap.writeNow('timer')).toEqual({ ok: false, reason: 'conflict' })
    expect(onExternalChange).toHaveBeenCalledTimes(1)
    // while the modal is up a further attempt does not even touch the file
    expect(await snap.writeNow('timer')).toEqual({ ok: false, reason: 'conflict' })
    expect(onExternalChange).toHaveBeenCalledTimes(1)
    expect(fsMocks.writeFile).toHaveBeenCalledTimes(1)
  })

  test('a later success resets the health to ok', async () => {
    const { snap } = rig()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.writeFile.mockRejectedValueOnce(new Error('x'))
    await snap.writeNow('timer')
    expect(snap.health().kind).toBe('error')
    await snap.writeNow('open')
    expect(snap.health()).toEqual({ kind: 'ok', lastWrittenAt: clock })
    spy.mockRestore()
  })
})

describe('writes made outside writeNow (the conflict overwrite, a password change)', () => {
  test('fileWritten: the health is ok again, the write counts as the last one, and a conflict failure is over', async () => {
    const { snap } = rig()
    fsMocks.writeFile.mockRejectedValueOnce(new fsMocks.ExternalChangeError())
    await snap.writeNow('close')
    expect(snap.health()).toMatchObject({ kind: 'error', message: 'conflict' })
    clock += 5000
    snap.fileWritten(null)
    expect(snap.health()).toEqual({ kind: 'ok', lastWrittenAt: clock })
    expect(snap.isOverdue()).toBe(false)
  })

  test('fileWritten also clears a failure that was not about a conflict: a successful write supersedes it', async () => {
    const { snap } = rig()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.writeFile.mockRejectedValueOnce(new Error('disk full'))
    await snap.writeNow('close')
    snap.fileWritten(null)
    expect(snap.health().kind).toBe('ok')
    spy.mockRestore()
  })

  test('fileReloaded: the conflict is over but no write is claimed', async () => {
    const { snap } = rig()
    fsMocks.writeFile.mockRejectedValueOnce(new fsMocks.ExternalChangeError())
    await snap.writeNow('close')
    clock += 5000
    snap.fileReloaded(null)
    expect(snap.health()).toEqual({ kind: 'ok', lastWrittenAt: null })
  })

  test('fileReloaded never hides some other kind of failure', async () => {
    const { snap } = rig()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    fsMocks.writeFile.mockRejectedValueOnce(new Error('disk full'))
    await snap.writeNow('close')
    snap.fileReloaded(null)
    expect(snap.health().kind).toBe('error')
    spy.mockRestore()
  })

  test('fileWriteFailed puts the health on the failure that happened', () => {
    const { snap } = rig()
    snap.fileWriteFailed('permission')
    expect(snap.health()).toEqual({ kind: 'permission' })
    snap.fileWriteFailed('error')
    expect(snap.health()).toMatchObject({ kind: 'error' })
  })
})

describe('nextWriteAt', () => {
  const prefs = (autoSaveMin: number) => ({ ...createEmptyDocument('en-US').prefs, autoSaveMin })

  test('is one interval after open, then after the last successful write', async () => {
    const { snap } = rig()
    snap.scheduleFrom(prefs(60))
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
    clock += 20 * 60_000
    await snap.writeNow('close')
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
  })

  test('a timer tick that writes nothing (clean document) still moves it and notifies, so the pill repaints', async () => {
    const { snap, timers } = rig({ dirty: false })
    snap.scheduleFrom(prefs(60))
    const seen = vi.fn()
    snap.subscribe(seen)
    seen.mockClear()
    clock += HOUR
    timers.fire()
    await snap.flush()
    expect(fsMocks.writeFile).not.toHaveBeenCalled()
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
    expect(seen).toHaveBeenCalled()
  })

  test('follows the configured interval, clamped to 1..24 hours', () => {
    const { snap } = rig()
    snap.scheduleFrom(prefs(180))
    expect(snap.nextWriteAt()).toBe(clock + 3 * HOUR)
    snap.scheduleFrom(prefs(1))
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
  })

  test('without a file handle it is the moment the last export turns stale', async () => {
    const { snap } = rig({ handle: false })
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
    clock += 10 * 60_000
    await snap.writeNow('export')
    expect(snap.nextWriteAt()).toBe(clock + HOUR)
  })
})

describe('isOverdue', () => {
  test('is true only for a dirty document whose last write (or open) is a full interval old', () => {
    const { store, snap } = rig()
    expect(snap.isOverdue()).toBe(false)
    clock += HOUR - 1
    expect(snap.isOverdue()).toBe(false)
    clock += 1
    expect(snap.isOverdue()).toBe(true)
    store.markSaved()
    expect(snap.isOverdue()).toBe(false)
  })

  test('a write resets the clock', async () => {
    const { store, snap } = rig()
    clock += 2 * HOUR
    expect(snap.isOverdue()).toBe(true)
    await snap.writeNow('close')
    store.update((d) => { d.nav.split = false })
    expect(store.dirty).toBe(true)
    expect(snap.isOverdue()).toBe(false)
  })
})

describe('subscribe', () => {
  test('tells the subscriber the current health at once and every change after, until it unsubscribes', async () => {
    const { snap } = rig()
    const seen: FileHealth[] = []
    const off = snap.subscribe((h) => seen.push(h))
    expect(seen).toEqual([{ kind: 'ok', lastWrittenAt: null }])
    await snap.writeNow('close')
    expect(seen.map((h) => h.kind)).toEqual(['ok', 'writing', 'ok'])
    off()
    await snap.writeNow('open')
    expect(seen).toHaveLength(3)
  })
})

describe('runExclusive and flush', () => {
  test('runs the function alone: a write requested meanwhile waits for it, and nothing interleaves', async () => {
    const { snap } = rig()
    const events: string[] = []
    let release!: () => void
    const exclusive = snap.runExclusive(async () => {
      events.push('fn-start')
      await new Promise<void>((r) => { release = r })
      events.push('fn-end')
    })
    fsMocks.writeFile.mockImplementation(async () => { events.push('write') })
    const write = snap.writeNow('close')
    await new Promise((r) => setTimeout(r, 5))
    expect(events).toEqual(['fn-start'])
    release()
    await Promise.all([exclusive, write])
    expect(events).toEqual(['fn-start', 'fn-end', 'write'])
  })

  test('two exclusive callers run one after the other', async () => {
    const { snap } = rig()
    const events: string[] = []
    const run = (name: string) => snap.runExclusive(async () => {
      events.push(`${name}-start`)
      await new Promise((r) => setTimeout(r, 5))
      events.push(`${name}-end`)
    })
    await Promise.all([run('a'), run('b')])
    expect(events).toEqual(['a-start', 'a-end', 'b-start', 'b-end'])
  })

  test('flush resolves once the write in flight has settled', async () => {
    const { snap } = rig()
    let release!: () => void
    fsMocks.writeFile.mockImplementation(() => new Promise<void>((r) => { release = r }))
    const w = snap.writeNow('timer')
    let flushed = false
    const f = snap.flush().then(() => { flushed = true })
    await vi.waitFor(() => expect(fsMocks.writeFile).toHaveBeenCalled())
    expect(flushed).toBe(false)
    release()
    await Promise.all([w, f])
    expect(flushed).toBe(true)
  })

  test('a function that throws does not wedge the gate', async () => {
    const { snap } = rig()
    await expect(snap.runExclusive(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await snap.writeNow('close')).toEqual({ ok: true })
  })
})

describe('writeOpenOnceWritable (a document opened ahead of its file)', () => {
  const fakeSnapshot = () => ({ writeNow: vi.fn(async () => ({ ok: true }) as const) })

  test('a writable tab writes the file at once, for the open, and only once', () => {
    const store = createStore(createEmptyDocument('en-US'))
    const snap = fakeSnapshot()
    writeOpenOnceWritable(store, snap)
    store.setReadOnly(true)
    store.setReadOnly(false)
    expect(snap.writeNow.mock.calls).toEqual([['open']])
  })

  test('a read-only tab writes nothing until the lock makes it writable, then writes once', () => {
    const store = createStore(createEmptyDocument('en-US'))
    store.setReadOnly(true)
    const snap = fakeSnapshot()
    writeOpenOnceWritable(store, snap)
    expect(snap.writeNow).not.toHaveBeenCalled()
    store.setReadOnly(false)
    store.setReadOnly(true)
    store.setReadOnly(false)
    expect(snap.writeNow.mock.calls).toEqual([['open']])
  })

  test('cancelled before the tab became writable (the document closed), it never writes', () => {
    const store = createStore(createEmptyDocument('en-US'))
    store.setReadOnly(true)
    const snap = fakeSnapshot()
    writeOpenOnceWritable(store, snap)()
    store.setReadOnly(false)
    expect(snap.writeNow).not.toHaveBeenCalled()
  })
})

describe('followAutoSaveInterval', () => {
  test('a new auto-save interval re-arms the timer from the new prefs and repaints; other edits do neither', () => {
    const store = createStore(createEmptyDocument('en-US'))
    const snap = { scheduleFrom: vi.fn() }
    const onRearm = vi.fn()
    const off = followAutoSaveInterval(store, snap, onRearm)

    store.update((d) => { d.prefs.theme = 'dark' })
    store.update((d) => { d.favorites.push({ teamId: 't1', ref: { kind: 'risks' } }) })
    store.updateNav((d) => { d.nav.split = true })
    expect(snap.scheduleFrom).not.toHaveBeenCalled()

    store.update((d) => { d.prefs.autoSaveMin = 180 })
    expect(snap.scheduleFrom).toHaveBeenCalledTimes(1)
    expect(snap.scheduleFrom.mock.calls[0]![0]).toMatchObject({ autoSaveMin: 180 })
    expect(onRearm).toHaveBeenCalledTimes(1)

    store.update((d) => { d.prefs.autoSaveMin = 180 })
    expect(snap.scheduleFrom).toHaveBeenCalledTimes(1)

    off()
    store.update((d) => { d.prefs.autoSaveMin = 240 })
    expect(snap.scheduleFrom).toHaveBeenCalledTimes(1)
    expect(onRearm).toHaveBeenCalledTimes(1)
  })
})

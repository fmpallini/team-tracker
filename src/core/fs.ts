import { idbGet, idbSet } from './idb'
import { armPromptProbe, promptCrashHere } from './permission-probe'

export interface FileSession {
  handle: FileSystemFileHandle | null // null in fallback mode
  name: string
  lastModified: number // updated after each read/write
}

export const supportsFsApi: boolean = typeof window !== 'undefined' && 'showOpenFilePicker' in window

export class ExternalChangeError extends Error {}

/**
 * The browser did not grant read-write access to a remembered or OS-launched
 * file: blocked in the site / installed-app settings, or "Don't allow" in the
 * prompt. The two are indistinguishable (both come back as not 'granted'), so
 * the caller's message has to cover both. Distinct from `null`, which means
 * "nothing to open" (no stored handle) — without it a refusal looked like a
 * button that does nothing.
 */
export class FilePermissionError extends Error {}

/** A remembered or OS-launched file is no longer where its handle points: moved, renamed or deleted. */
export class FileMissingError extends Error {}

/**
 * Read-write access has to be asked for, and Chromium asks only right after a click in the page
 * (`requestPermission` otherwise throws SecurityError "User activation is required"). A file the OS launched the app
 * with (double-click, File Handling API) arrives that way: no click, and write access not yet granted. The caller gets
 * a click (a dialog's button) and calls again from inside it.
 */
export class PermissionNeedsClickError extends Error {
  /** `repick`: the click will open the file picker in the file's folder, not the browser's prompt (see `openFromHandle`). */
  constructor(readonly fileName: string, readonly repick = false) {
    super(`read-write access to ${fileName} needs a click to be asked for`)
  }
}

/** A DOMException's name. Not `instanceof Error`: jsdom's DOMException is not an Error (browsers' is). */
function errorName(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : undefined
}

/**
 * Size and SHA-256 of what this session last read from, or wrote to, its file.
 * Lets `writeFile` tell a real external edit from a mere mtime bump (cloud-sync
 * clients and antivirus touch files without changing them): when the mtime
 * moved, identical content is not a conflict. Only the digest is kept: holding
 * the bytes themselves pinned a second copy of the whole file, pictures
 * included, for the rest of the session after every write. The digest promise
 * holds the bytes only until it settles. Keyed by session (not stored on it) so
 * `FileSession` keeps its shape.
 */
const baselines = new WeakMap<FileSession, { size: number; digest: Promise<ArrayBuffer> }>()

function setBaseline(session: FileSession, bytes: Uint8Array): void {
  const digest = crypto.subtle.digest('SHA-256', bytes as BufferSource)
  digest.catch(() => {}) // a failed digest only means "no baseline": contentMatchesBaseline then reports a change
  baselines.set(session, { size: bytes.length, digest })
}

/**
 * The "reopen last" pointer is a convenience. A failure to persist it
 * (IndexedDB quota, blocked, closed) must never turn an already-completed read
 * or write into an error — the save would report failure, stay dirty and skip
 * the bookkeeping that follows even though the bytes are on disk.
 */
async function rememberHandle(handle: FileSystemFileHandle): Promise<void> {
  try {
    await idbSet('lastHandle', handle)
  } catch (e) {
    console.error(e)
  }
}

function isAbortError(e: unknown): boolean {
  return errorName(e) === 'AbortError'
}

async function readHandle(handle: FileSystemFileHandle): Promise<{ bytes: Uint8Array; lastModified: number }> {
  const file = await handle.getFile()
  const buf = await file.arrayBuffer()
  return { bytes: new Uint8Array(buf), lastModified: file.lastModified }
}

/** The picker's filter. An unregistered app-specific MIME type keeps it to .tmv — see `pickOpen`. */
const TMV_TYPES = [{ description: 'Team Tracker', accept: { 'application/vnd.teamtracker.tmv': ['.tmv'] } }]

/** `startIn`: a file whose folder the picker opens in. */
export async function pickOpen(startIn?: FileSystemHandle): Promise<{ session: FileSession; bytes: Uint8Array } | null> {
  try {
    const [handle] = await window.showOpenFilePicker({
      ...(startIn ? { startIn } : {}),
      // A bare showOpenFilePicker() grant is read-only, so the first save then
      // has to upgrade `readwrite` from 'prompt' — and off a no-activation
      // trigger (the auto-save interval) that upgrade can't prompt and fails
      // with an opaque error. Asking for 'readwrite' here spends the picker's
      // own user gesture on the full grant, matching what `openFromHandle`
      // does for the reopen/relaunch path.
      mode: 'readwrite',
      // Chromium expands a registered MIME type like application/octet-stream
      // into every OS-associated extension for that type, so the picker's
      // filter ends up listing far more than .tmv. An unregistered app-
      // specific MIME type has no OS associations to merge in, keeping the
      // filter to .tmv alone (TMV_TYPES).
      types: TMV_TYPES,
    })
    if (!handle) return null
    const { bytes, lastModified } = await readHandle(handle)
    const session: FileSession = { handle, name: handle.name, lastModified }
    setBaseline(session, bytes)
    await rememberHandle(handle)
    return { session, bytes }
  } catch (e) {
    if (isAbortError(e)) return null
    throw e
  }
}

export async function pickCreate(suggestedName: string): Promise<FileSession | null> {
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: TMV_TYPES,
    })
    const { lastModified } = await readHandle(handle)
    // No idbSet('lastHandle') here: the picker has just created an EMPTY file,
    // and the caller may still back out (the create flow's password prompt)
    // — "reopen last" would then land on a 0-byte file and report it corrupt.
    // writeFile/forceWrite repoint it once real bytes are on disk.
    return { handle, name: handle.name, lastModified }
  } catch (e) {
    if (isAbortError(e)) return null
    throw e
  }
}

/**
 * Shared by `reopenLast` (handle pulled from IndexedDB) and the File Handling
 * API launch path (handle handed in by the OS/browser on `.tmv` double-click,
 * see `pwa/manifest.json`'s `file_handlers` and `ui/start.ts`'s
 * `window.launchQueue` consumer) — both need the same permission re-check
 * before reading, since a handle persisted or received across a launch
 * doesn't carry its earlier grant with it.
 *
 * A lapsed grant on a handle restored from IndexedDB makes `requestPermission()`
 * below show Chromium's "Persistent Permissions" prompt ("Allow this time" /
 * "Allow on every visit" / "Don't allow"), which can crash Edge itself (seen on
 * 158, in a plain tab as well as the installed app). The prompt is watched by
 * permission-probe.ts; once it has crashed this browser at this major version,
 * the file picker opens in the file's folder instead (it has never crashed), and
 * whatever file the user picks there opens — null when they cancel.
 */
export async function openFromHandle(
  handle: FileSystemFileHandle,
  persist = true,
  /**
   * false: never prompt — a grant that is not already there is a FilePermissionError. For the start screen's
   * auto-reopen, which runs without a click: a prompt with no user gesture either auto-denies or throws in Chromium.
   */
  prompt = true
): Promise<{ session: FileSession; bytes: Uint8Array } | null> {
  let permission = await handle.queryPermission({ mode: 'readwrite' })
  if (permission !== 'granted' && prompt) {
    if (await promptCrashHere()) return repick(handle)
    try {
      permission = await askReadWrite(handle)
    } catch (e) {
      if (errorName(e) === 'SecurityError') throw new PermissionNeedsClickError(handle.name)
      throw e
    }
  }
  if (permission !== 'granted') throw new FilePermissionError()
  let read: { bytes: Uint8Array; lastModified: number }
  try {
    read = await readHandle(handle)
  } catch (e) {
    // A handle outlives its file: moved, renamed or deleted since (or a cloud folder / drive not there right now).
    if (errorName(e) === 'NotFoundError') throw new FileMissingError()
    throw e
  }
  const { bytes, lastModified } = read
  const session: FileSession = { handle, name: handle.name, lastModified }
  setBaseline(session, bytes)
  // `reopenLast` passes persist:false — the handle it hands in came from this
  // same IndexedDB entry, so writing it straight back is a no-op round trip.
  if (persist) await rememberHandle(handle)
  return { session, bytes }
}

/**
 * The picker in place of the prompt that crashed, opened in the file's folder; it needs a click just the same. Whether
 * Chromium falls back to its default folder when that folder is gone, or refuses, is not documented: a NotFoundError
 * (from the picker or from reading the picked file) reads as the file having moved, which is what it means here.
 */
async function repick(handle: FileSystemFileHandle): Promise<{ session: FileSession; bytes: Uint8Array } | null> {
  try {
    return await pickOpen(handle)
  } catch (e) {
    if (errorName(e) === 'SecurityError') throw new PermissionNeedsClickError(handle.name, true)
    if (errorName(e) === 'NotFoundError') throw new FileMissingError()
    throw e
  }
}

/**
 * `requestPermission`, watched (permission-probe.ts). A prompt that threw never showed (no click to ask from), so its
 * probe goes at once; one that was answered stays armed until the open it started has settled.
 */
async function askReadWrite(handle: FileSystemHandle): Promise<PermissionState> {
  const answered = await armPromptProbe()
  try {
    const state = await handle.requestPermission({ mode: 'readwrite' })
    answered?.(true)
    return state
  } catch (e) {
    answered?.(false)
    throw e
  }
}

/**
 * Read-write access to the open file again, after the browser dropped it mid-session ("Grant access…"). Needs the
 * click that got here. Where the prompt has crashed this browser (permission-probe.ts), the picker opens in the file's
 * folder instead: the grant follows the file, so picking that same file restores it; another file grants nothing.
 */
export async function requestWriteAccess(handle: FileSystemFileHandle): Promise<boolean> {
  if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true
  if (!(await promptCrashHere())) return (await askReadWrite(handle)) === 'granted'
  let picked: FileSystemFileHandle | undefined
  try {
    ;[picked] = await window.showOpenFilePicker({ startIn: handle, mode: 'readwrite', types: TMV_TYPES })
  } catch (e) {
    if (isAbortError(e)) return false
    throw e
  }
  if (!picked || !(await picked.isSameEntry(handle))) return false
  return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted'
}

export async function reopenLast(): Promise<{ session: FileSession; bytes: Uint8Array } | null> {
  const handle = await idbGet<FileSystemFileHandle>('lastHandle')
  if (!handle) return null
  return openFromHandle(handle, false)
}

/**
 * Whether the page can still read and write `handle` without asking — the start screen's silent check for
 * auto-reopen. Only queries, never prompts, and reads nothing: the file itself is read only when it is actually
 * opened. Chromium keeps a grant while any window of the site is open, and across launches only after "Allow on
 * every visit".
 */
export async function hasReadWriteAccess(handle: FileSystemFileHandle): Promise<boolean> {
  return (await handle.queryPermission({ mode: 'readwrite' })) === 'granted'
}

/**
 * Compares two sessions by their underlying file-system entry (not
 * name/path, so it stays correct across renames) — e.g. so a File Handling
 * API launch (see `ui/start.ts`) can detect it's re-launching the file
 * that's already open rather than reopening it from disk over unsaved
 * in-memory edits. `false` in fallback mode, where sessions have no handle.
 */
export async function sameEntry(a: FileSession, b: FileSession): Promise<boolean> {
  if (!a.handle || !b.handle) return false
  return a.handle.isSameEntry(b.handle)
}

/**
 * A `showOpenFilePicker()` handle carries only a read grant until `pickOpen`'s
 * `mode: 'readwrite'` kicks in, and a persisted handle can have had its grant
 * lapse mid-session. `createWritable()` in that state throws an opaque
 * `NotAllowedError` — and off a no-activation trigger (the auto-save interval)
 * Chromium can surface it as an even less specific failure that
 * file-snapshot.ts can't tell apart from a generic write error, so it
 * lands on the generic error instead of "Grant access…".
 * Querying first (never prompts, needs no activation) collapses every such case into one
 * recognizable `NotAllowedError` that routes to the grant-recovery path.
 */
async function assertWritable(handle: FileSystemFileHandle): Promise<void> {
  if (typeof handle.queryPermission !== 'function') return
  if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    throw new DOMException('write permission not granted for this file handle', 'NotAllowedError')
  }
}

export async function writeFile(session: FileSession, bytes: Uint8Array): Promise<void> {
  const { handle } = session
  if (!handle) throw new Error('writeFile requires a file handle (fallback mode has no handle)')
  await assertWritable(handle)
  const current = await handle.getFile()
  if (current.lastModified !== session.lastModified) {
    if (!(await contentMatchesBaseline(session, current))) throw new ExternalChangeError()
    session.lastModified = current.lastModified
  }
  const writable = await handle.createWritable()
  await writable.write(bytes as BufferSource)
  await writable.close()
  const after = await handle.getFile()
  session.lastModified = after.lastModified
  setBaseline(session, bytes)
  await rememberHandle(handle)
}

/** True when the file on disk still holds exactly what this session last read or wrote — i.e. only its mtime moved. */
async function contentMatchesBaseline(session: FileSession, file: File): Promise<boolean> {
  const known = baselines.get(session)
  if (!known) return false
  if (typeof file.size === 'number' && file.size !== known.size) return false
  const disk = await file.arrayBuffer()
  if (disk.byteLength !== known.size) return false
  try {
    const [a, b] = await Promise.all([known.digest, crypto.subtle.digest('SHA-256', disk)])
    const x = new Uint8Array(a), y = new Uint8Array(b)
    return x.every((v, i) => v === y[i])
  } catch {
    return false
  }
}

export async function forceWrite(session: FileSession, bytes: Uint8Array): Promise<void> {
  const { handle } = session
  if (!handle) throw new Error('forceWrite requires a file handle (fallback mode has no handle)')
  await assertWritable(handle)
  const writable = await handle.createWritable()
  await writable.write(bytes as BufferSource)
  await writable.close()
  const after = await handle.getFile()
  session.lastModified = after.lastModified
  setBaseline(session, bytes)
  await rememberHandle(handle)
}

export async function readCurrent(session: FileSession): Promise<Uint8Array> {
  const { handle } = session
  if (!handle) throw new Error('readCurrent requires a file handle (fallback mode has no handle)')
  const { bytes, lastModified } = await readHandle(handle)
  session.lastModified = lastModified
  setBaseline(session, bytes)
  return bytes
}

/**
 * One-shot save for the team export/import feature — unlike `pickCreate`,
 * there's no ongoing `FileSession` to hand back (the export file is written
 * once and never reopened by this app), so this skips the handle-tracking
 * machinery entirely. Returns false on user cancel (caller should just do
 * nothing, not fall back to `downloadFallback` — that would defeat Cancel).
 */
export async function pickSaveJson(suggestedName: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    })
    const writable = await handle.createWritable()
    await writable.write(bytes as BufferSource)
    await writable.close()
    return true
  } catch (e) {
    if (isAbortError(e)) return false
    throw e
  }
}

export function downloadFallback(name: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Not 0: Firefox and Safari (the browsers that take this path) start the
  // download asynchronously and cancel it if the URL is revoked first.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

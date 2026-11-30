// src/core/permission-probe.ts — learning that the browser's own file-permission prompt crashes it, so the app stops
// showing it.
//
// Asking for read-write access to a remembered file (`requestPermission` on a handle restored from IndexedDB) makes
// Chromium show its "Persistent Permissions" prompt ("Allow this time" / "Allow on every visit" / "Don't allow"). On
// Edge, answering it can take the whole browser down — DevTools included — in a plain tab as well as the installed app.
// That is Edge's bug, out of the page's reach. The only way around it is not to show that prompt, and open the file
// picker in the file's folder instead (the picker has never crashed) — at the cost of one more step and of "Allow on
// every visit", the only way to a grant that outlives the window. So the app gives that up only where the prompt has
// actually crashed, and learns it this way:
//
// - A probe is armed just before the prompt: a `tt-perm-probe:<id>` record in IndexedDB naming the browser and its
//   major version, written durably (`idbSetDurable`: committed with strict durability) BEFORE the prompt is shown.
//   Not localStorage: Chromium writes localStorage back seconds after the call (up to a minute after start-up), so a
//   browser that dies in between loses the write. 4.0.1 kept the probe there and learned nothing from a real crash;
//   killing the whole browser one second after a write keeps the IndexedDB record and loses the localStorage key, on
//   Edge and on Chromium alike.
// - The probe stays armed through the whole open — prompt, read, password, mount — in case the crash comes after the
//   answer. It ends `SETTLE_MS` after the last answer once no open flow holds it (`hold()`), or at once on `pagehide`:
//   the page went away normally, so whatever happened next, it was not this crash.
// - Ending a probe deletes its record, but an IndexedDB delete started while the page unloads may be cut off. So it
//   first leaves a `tt-perm-probe-closed:<id>` mark in localStorage, synchronously: on a normal close the browser lives
//   on and writes it back; only a crash loses it, and a crash is exactly when there is no such mark. The mark goes
//   once the delete has landed.
// - While armed, the arming tab holds a Web Lock named after the probe, taken BEFORE the record is written and handed
//   back only AFTER it is deleted, so no other tab ever sees a live probe with its lock free. A crash releases every
//   lock. So at the next launch a probe record whose lock nobody holds and that has no closed mark is a prompt the
//   browser did not survive; one whose lock is held belongs to a tab still running (another window mid-prompt).
// - That probe becomes the crash record (`tt-perm-prompt-crash`, IndexedDB), keyed by brand and major version only: a
//   browser's frequent minor updates do not bring the prompt back, a new major (when the bug may be fixed) tries it
//   once more, re-armed. The record keeps the version that crashed, not the one that found it.
//
// Every browser learns for itself — each keeps its own storage for the site — and the installed app and a tab share
// theirs, as they share the bug. A kill, power cut or reboot inside the window reads as a crash too; it costs only the
// picker step until the next major version. Where the probe cannot be armed (no Web Locks, no IndexedDB, a write that
// does not land in time), the prompt is shown as before, unwatched.
import { idbDel, idbGet, idbKeysWithPrefix, idbSetDurable } from './idb'
import { stall } from './stall'

export const PROBE_PREFIX = 'tt-perm-probe:'
export const CLOSED_PREFIX = 'tt-perm-probe-closed:'
export const CRASH_KEY = 'tt-perm-prompt-crash'
/** How long after the last answer (and the end of the open it started) a probe stays armed. */
export const SETTLE_MS = 30_000
/** A probe's own lock is uncontended, so it is granted at once; past this the prompt goes ahead unwatched. */
const LOCK_MS = 1_000
/** The probe's durable write; past this the prompt goes ahead unwatched (it must still come inside the click's activation). */
const WRITE_MS = 1_500
/** Launch-time reads (probe records, the lock query, the crash record); past this nothing is concluded. */
const READ_MS = 2_000

/** The prompt crashed this browser at this major version. */
export interface PromptCrash {
  /** Brand and major version, e.g. "Microsoft Edge 158". */
  browser: string
  /** Crashes recorded in a row for this same browser version. */
  count: number
  /** When the crashing prompt was armed (epoch ms). */
  lastAt: number
}

interface UaBrand { brand: string; version: string }

/** The browser's brand and major version — nothing finer, so minor updates never count as a new browser. */
export function browserKey(nav: Navigator): string {
  const brands = (nav as Navigator & { userAgentData?: { brands?: UaBrand[] } }).userAgentData?.brands
  if (brands && brands.length > 0) {
    // Chromium lists a deliberately garbled fake brand ("Not?A_Brand") and itself next to the real product.
    const real = brands.filter((b) => !/not.?a.?brand/i.test(b.brand))
    const pick = real.find((b) => b.brand !== 'Chromium') ?? real[0]
    if (pick) return `${pick.brand} ${pick.version.split('.')[0]}`
  }
  const ua = nav.userAgent
  for (const [re, name] of [[/\bEdg\/(\d+)/, 'Microsoft Edge'], [/\bOPR\/(\d+)/, 'Opera'], [/\bChrome\/(\d+)/, 'Google Chrome'], [/\bFirefox\/(\d+)/, 'Firefox']] as const) {
    const m = re.exec(ua)
    if (m) return `${name} ${m[1]}`
  }
  return 'unknown'
}

/** Where probes and the crash record live: IndexedDB in the app. `put` resolves only once the value is on disk. */
export interface ProbeStore {
  put: (key: string, value: unknown) => Promise<void>
  get: (key: string) => Promise<unknown>
  del: (key: string) => Promise<void>
  keys: (prefix: string) => Promise<string[]>
}

export interface ProbeEnv {
  store: () => ProbeStore | null
  /** localStorage, for the closed marks only. */
  marks: () => Storage | null
  locks: () => LockManager | null
  nav: () => Navigator
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (id: unknown) => void
  onPageHide: (fn: () => void) => void
  newId: () => string
}

/**
 * Settles the probe armed for one prompt. `shown: false` — the prompt never appeared (it threw, e.g. for want of a
 * click) — ends the probe at once; otherwise it stays for `SETTLE_MS` after the open that asked settles.
 */
export type ProbeAnswered = (shown: boolean) => void

export interface PromptProbe {
  /** Turns probes a crash left behind into the crash record. Runs once per page load; later calls share it. */
  check: () => Promise<void>
  /** The crash record, when it is for this browser and major version: the prompt must not be shown. */
  crashHere: () => Promise<PromptCrash | null>
  /** Arms a probe for a prompt about to be shown; null when it cannot be (the prompt then goes ahead unwatched). */
  arm: () => Promise<ProbeAnswered | null>
  /** Keeps armed probes from settling while an open flow runs (read, password, mount); call the result when it ends. */
  hold: () => () => void
}

function readCrash(v: unknown): PromptCrash | null {
  const c = v as Partial<PromptCrash> | null | undefined
  return c && typeof c.browser === 'string' && typeof c.count === 'number' && typeof c.lastAt === 'number'
    ? { browser: c.browser, count: c.count, lastAt: c.lastAt }
    : null
}

function readProbe(v: unknown): { browser: string; at: number } | null {
  const p = v as { browser?: unknown; at?: unknown } | null | undefined
  return p && typeof p.browser === 'string' && typeof p.at === 'number' ? { browser: p.browser, at: p.at } : null
}

const closedMark = (key: string): string => CLOSED_PREFIX + key.slice(PROBE_PREFIX.length)

export function createPromptProbe(env: ProbeEnv): PromptProbe {
  let checked: Promise<void> | null = null
  /** This page's armed probes: key → ends it (closed mark, record deleted, lock handed back). */
  const armed = new Map<string, () => void>()
  let unanswered = 0
  let holds = 0
  let settleTimer: unknown = null
  let pageHideHooked = false

  function mark(name: string, on: boolean): void {
    try {
      const marks = env.marks()
      if (on) marks?.setItem(name, '1')
      else marks?.removeItem(name)
    } catch { /* storage refused: the record's delete still ends the probe */ }
  }

  function endAll(): void {
    for (const end of armed.values()) end()
    armed.clear()
  }

  /** (Re)starts the settle countdown when nothing keeps the probes armed; any new activity restarts it. */
  function reschedule(): void {
    if (settleTimer !== null) {
      env.clearTimer(settleTimer)
      settleTimer = null
    }
    if (armed.size === 0 || unanswered > 0 || holds > 0) return
    settleTimer = env.setTimer(() => {
      settleTimer = null
      endAll()
    }, SETTLE_MS)
  }

  async function detect(): Promise<void> {
    const store = env.store()
    const locks = env.locks()
    if (!store || !locks) return
    const keys = await stall(store.keys(PROBE_PREFIX), 'permission probes read', { ms: READ_MS })
    const marks = env.marks()
    // Marks whose probe record is already gone (its delete landed, but the page went before it could drop the mark).
    if (marks) {
      const live = new Set(keys.map(closedMark))
      const stale: string[] = []
      for (let i = 0; i < marks.length; i++) {
        const k = marks.key(i)
        if (k?.startsWith(CLOSED_PREFIX) && !live.has(k)) stale.push(k)
      }
      for (const k of stale) mark(k, false)
    }
    if (keys.length === 0) return
    const { held } = await stall(locks.query(), 'locks.query', { ms: READ_MS })
    const alive = new Set((held ?? []).map((l) => l.name))
    for (const key of keys) {
      if (alive.has(key)) continue // a tab still running holds it: mid-prompt, not crashed
      const closedNormally = marks?.getItem(closedMark(key)) != null
      const probe = readProbe(await store.get(key))
      if (probe && !closedNormally) {
        const prev = readCrash(await store.get(CRASH_KEY))
        const record: PromptCrash = { browser: probe.browser, count: prev?.browser === probe.browser ? prev.count + 1 : 1, lastAt: probe.at }
        await store.put(CRASH_KEY, record)
      }
      await store.del(key)
      mark(closedMark(key), false)
    }
  }

  function check(): Promise<void> {
    // Never rejects: a failed or stalled check leaves the probes for the next launch, and the prompt as it was.
    checked ??= detect().catch((e: unknown) => { console.error(e) })
    return checked
  }

  async function crashHere(): Promise<PromptCrash | null> {
    await check()
    const store = env.store()
    if (!store) return null
    let crash: PromptCrash | null
    try {
      crash = readCrash(await stall(store.get(CRASH_KEY), 'permission crash record read', { ms: READ_MS }))
    } catch (e) {
      console.error(e)
      return null
    }
    return crash && crash.browser === browserKey(env.nav()) ? crash : null
  }

  async function arm(): Promise<ProbeAnswered | null> {
    const store = env.store()
    const locks = env.locks()
    if (!store || !locks) return null
    const key = PROBE_PREFIX + env.newId()
    const lock: { release: (() => void) | null } = { release: null }
    // The lock first, then the record: see the header.
    const granted = await new Promise<boolean>((resolve) => {
      let gaveUp = false
      const timer = env.setTimer(() => { gaveUp = true; resolve(false) }, LOCK_MS)
      locks.request(key, { ifAvailable: true }, (l) => {
        env.clearTimer(timer)
        // A grant after the deadline is handed straight back: returning settles the callback, releasing the lock.
        if (!l || gaveUp) { resolve(false); return undefined }
        return new Promise<void>((release) => { lock.release = release; resolve(true) })
      }).catch(() => { env.clearTimer(timer); resolve(false) })
    })
    if (!granted) return null
    const releaseLock = (): void => { lock.release?.() }
    try {
      // On disk before the prompt shows: the browser may die the moment it is answered.
      await stall(store.put(key, { browser: browserKey(env.nav()), at: env.now() }), 'permission probe write', {
        ms: WRITE_MS,
        onLate: () => { store.del(key).catch((e: unknown) => { console.error(e) }) }, // landed too late to watch anything
      })
    } catch (e) {
      console.error(e)
      releaseLock()
      return null
    }
    let ended = false
    armed.set(key, () => {
      if (ended) return
      ended = true
      // Synchronous, and kept by a browser that lives on: says "closed normally" even if the delete below is cut off.
      mark(closedMark(key), true)
      // The lock is handed back only once the record is gone (or the delete failed, leaving the mark to speak).
      store.del(key)
        .then(() => { mark(closedMark(key), false) }, (e: unknown) => { console.error(e) })
        .finally(releaseLock)
    })
    if (!pageHideHooked) {
      pageHideHooked = true
      // The page went away normally: nothing armed here was a crash.
      env.onPageHide(() => {
        if (settleTimer !== null) env.clearTimer(settleTimer)
        settleTimer = null
        endAll()
      })
    }
    unanswered++
    reschedule()
    let settled = false
    return (shown: boolean) => {
      if (settled) return
      settled = true
      unanswered--
      if (!shown) {
        armed.get(key)?.()
        armed.delete(key)
      }
      reschedule()
    }
  }

  function hold(): () => void {
    holds++
    reschedule()
    let released = false
    return () => {
      if (released) return
      released = true
      holds--
      reschedule()
    }
  }

  return { check, crashHere, arm, hold }
}

const idbProbeStore: ProbeStore = { put: idbSetDurable, get: idbGet, del: idbDel, keys: idbKeysWithPrefix }

const probe = createPromptProbe({
  store: () => (typeof indexedDB === 'undefined' ? null : idbProbeStore),
  marks: () => {
    try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } // refused in strict privacy modes
  },
  locks: () => (typeof navigator !== 'undefined' && navigator.locks) || null,
  nav: () => navigator,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  onPageHide: (fn) => window.addEventListener('pagehide', fn),
  newId: () => crypto.randomUUID(),
})

export const checkPromptCrash = probe.check
export const promptCrashHere = probe.crashHere
export const armPromptProbe = probe.arm
export const holdPromptProbes = probe.hold

// src/core/permission-probe.ts — learning that the browser's own file-permission prompt crashes it, so the app stops
// showing it.
//
// Asking for read-write access to a remembered file (`requestPermission` on a handle restored from IndexedDB) makes
// Chromium show its "Persistent Permissions" prompt ("Allow this time" / "Allow on every visit" / "Don't allow"). On
// Edge, answering it can take the whole browser down — DevTools included — in a plain tab as well as the installed app.
// That is Edge's bug, out of the page's reach: the 3.9.6–3.9.8 diagnostic log showed the prompt resolving normally and
// the browser dying moments later, while the document mounted. The only way around it is not to show that prompt, and
// open the file picker in the file's folder instead (the picker has never crashed) — at the cost of one more step and
// of "Allow on every visit", the only way to a grant that outlives the window. So the app gives that up only where the
// prompt has actually crashed, and learns it this way:
//
// - A probe is armed just before the prompt: a `tt-perm-probe:<id>` key in localStorage, naming the browser and its
//   major version. localStorage, not IndexedDB: the diagnostic log proved its writes survive this very crash (lines
//   written milliseconds before it were there afterwards), it reads synchronously, and IndexedDB is what core/stall.ts
//   documents wedging after the browser relaunches.
// - The probe stays armed through the whole open — prompt, read, password, mount — because the crash comes after the
//   answer, not on it. It is removed `SETTLE_MS` after the last answer once no open flow holds it (`hold()`), or at
//   once on `pagehide`: the page went away normally, so whatever happened, it was not this crash.
// - While armed, the arming tab holds a Web Lock of the same name. A crash releases every lock, so on the next launch a
//   probe key whose lock nobody holds is a prompt that did not survive, and one whose lock is held belongs to a tab
//   still running (another window mid-prompt). The lock is taken BEFORE the key is written, so no other tab can ever
//   see the key with its lock still free.
// - A leftover probe becomes the crash record (`tt-perm-prompt-crash`), keyed by brand and major version only: a
//   browser's frequent minor updates do not bring the prompt back, a new major (when the bug may be fixed) tries it
//   once more, re-armed. The record keeps the version that crashed, not the one that found it.
//
// Every browser learns for itself — each keeps its own storage for the site — and the installed app and a tab share
// theirs, as they share the bug. A kill, power cut or reboot inside the window reads as a crash too; it costs only the
// picker step until the next major version. Where the probe cannot be armed (no Web Locks, storage refused), the prompt
// is shown as before, unwatched.
import { stall } from './stall'

export const PROBE_PREFIX = 'tt-perm-probe:'
export const CRASH_KEY = 'tt-perm-prompt-crash'
/** How long after the last answer (and the end of the open it started) a probe stays armed. */
export const SETTLE_MS = 30_000
/** A probe's own lock is uncontended, so it is granted at once; past this the prompt goes ahead unwatched. */
const LOCK_MS = 1_000
/** The launch-time lock query; past this the leftover probes stay for the next launch to judge. */
const QUERY_MS = 2_000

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

export interface ProbeEnv {
  storage: () => Storage | null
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
 * click) — drops the probe at once; otherwise it stays for `SETTLE_MS` after the open that asked settles.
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

function readCrash(storage: Storage): PromptCrash | null {
  try {
    const v = JSON.parse(storage.getItem(CRASH_KEY) ?? 'null') as Partial<PromptCrash> | null
    if (v && typeof v.browser === 'string' && typeof v.count === 'number' && typeof v.lastAt === 'number') {
      return { browser: v.browser, count: v.count, lastAt: v.lastAt }
    }
  } catch { /* unreadable: no record */ }
  return null
}

function readProbe(storage: Storage, key: string): { browser: string; at: number } | null {
  try {
    const v = JSON.parse(storage.getItem(key) ?? 'null') as { browser?: unknown; at?: unknown } | null
    if (v && typeof v.browser === 'string' && typeof v.at === 'number') return { browser: v.browser, at: v.at }
  } catch { /* unreadable: nothing to learn from it */ }
  return null
}

export function createPromptProbe(env: ProbeEnv): PromptProbe {
  let checked: Promise<void> | null = null
  /** This page's armed probes: key → removes the key and releases its lock. */
  const armed = new Map<string, () => void>()
  let unanswered = 0
  let holds = 0
  let settleTimer: unknown = null
  let pageHideHooked = false

  function dropAll(): void {
    for (const drop of armed.values()) drop()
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
      dropAll()
    }, SETTLE_MS)
  }

  async function detect(): Promise<void> {
    const storage = env.storage()
    const locks = env.locks()
    if (!storage || !locks) return
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(PROBE_PREFIX)) keys.push(key)
    }
    if (keys.length === 0) return
    const { held } = await stall(locks.query(), 'locks.query', { ms: QUERY_MS })
    const alive = new Set((held ?? []).map((l) => l.name))
    for (const key of keys) {
      if (alive.has(key)) continue // a tab still running holds it: mid-prompt, not crashed
      const probe = readProbe(storage, key)
      storage.removeItem(key)
      if (!probe) continue
      const prev = readCrash(storage)
      const record: PromptCrash = { browser: probe.browser, count: prev?.browser === probe.browser ? prev.count + 1 : 1, lastAt: probe.at }
      storage.setItem(CRASH_KEY, JSON.stringify(record))
    }
  }

  function check(): Promise<void> {
    // Never rejects: a failed or stalled check leaves the probes for the next launch, and the prompt as it was.
    checked ??= detect().catch((e: unknown) => { console.error(e) })
    return checked
  }

  async function crashHere(): Promise<PromptCrash | null> {
    await check()
    const storage = env.storage()
    if (!storage) return null
    const crash = readCrash(storage)
    return crash && crash.browser === browserKey(env.nav()) ? crash : null
  }

  async function arm(): Promise<ProbeAnswered | null> {
    const storage = env.storage()
    const locks = env.locks()
    if (!storage || !locks) return null
    const key = PROBE_PREFIX + env.newId()
    const lock: { release: (() => void) | null } = { release: null }
    // The lock first, then the key: see the header.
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
      storage.setItem(key, JSON.stringify({ browser: browserKey(env.nav()), at: env.now() }))
    } catch {
      releaseLock()
      return null
    }
    armed.set(key, () => {
      try { storage.removeItem(key) } catch { /* nothing left to do */ }
      releaseLock()
    })
    if (!pageHideHooked) {
      pageHideHooked = true
      // The page went away normally: nothing armed here was a crash.
      env.onPageHide(() => {
        if (settleTimer !== null) env.clearTimer(settleTimer)
        settleTimer = null
        dropAll()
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

const probe = createPromptProbe({
  storage: () => {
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

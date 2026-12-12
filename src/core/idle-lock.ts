// src/core/idle-lock.ts — the idle half of auto-lock: tells main.ts when a tab has gone IDLE_LOCK_MS without input, so
// it can close a password-protected document the way the 🔒 button does (main.ts decides what "armed" means and what
// closing involves). The event target is injected so tests drive it with a plain EventTarget and fake timers.
//
// Wall clock, not a countdown. A sleeping machine (or a throttled background tab) runs no timers, so the check is
// `now - lastInput >= idleMs` against Date.now(), made every CHECK_MS, when the tab comes back into view, and on the
// first input itself: input after the period ran out locks rather than counting as use, or a user returning to a
// woken laptop would reset the clock with the very mouse move that should have found the document locked.

export const IDLE_LOCK_MS = 4 * 60 * 60 * 1000
const CHECK_MS = 60_000
const INPUT_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const

export interface IdleWatchDeps {
  /** Where input is heard: the document (capture phase, so a handler that stops propagation still counts as use). */
  target: EventTarget
  /** Read when the period runs out: whether to lock at all (a protected document with the pref on). */
  armed(): boolean
  onIdle(): void
  idleMs?: number
}

/** Starts watching; returns the stop function, which removes the timer and every listener. */
export function watchIdle(deps: IdleWatchDeps): () => void {
  const idleMs = deps.idleMs ?? IDLE_LOCK_MS
  let last = Date.now()

  /** True when the period ran out: the clock restarts either way, so a close that was kept open retries a full period later. */
  function expired(): boolean {
    const now = Date.now()
    if (now - last < idleMs) return false
    last = now
    if (deps.armed()) deps.onIdle()
    return true
  }

  const onInput = (): void => {
    if (!expired()) last = Date.now()
  }
  const onVisibility = (): void => { expired() }
  const opts: AddEventListenerOptions = { capture: true, passive: true }

  for (const type of INPUT_EVENTS) deps.target.addEventListener(type, onInput, opts)
  deps.target.addEventListener('visibilitychange', onVisibility)
  const timer = setInterval(expired, CHECK_MS)

  return () => {
    clearInterval(timer)
    for (const type of INPUT_EVENTS) deps.target.removeEventListener(type, onInput, opts)
    deps.target.removeEventListener('visibilitychange', onVisibility)
  }
}

// src/ui/tooltip.ts
//
// Themed tooltips in place of the browser's own `title` popups, for every element in the app that has a `title`
// (iconButton() gives every icon-only button one). The browser's popup ignores the theme, waits about a second, and
// never appears for the keyboard; this one follows the palette, shows sooner, shows on keyboard focus of a button,
// and, once one is up, the next one along a toolbar shows at once.
//
// No call site changes: `title` stays the source of truth. While an element is the tooltip's anchor its `title` is
// taken off (the only way to keep the browser's own popup from showing on top) and put back as soon as it stops
// being the anchor, so outside that moment the markup, the accessible name fallback and the tests see the title
// exactly as written. A title the code rewrites while it is off (a locale switch, a state change) is picked up by
// the MutationObserver and becomes the new text and the one put back.
//
// One tooltip at a time, the most specific one: titles nest (a due badge inside a team row, a row button inside a
// risk row), and the browser falls back to the nearest ancestor that still has a title. So the anchor's titled
// ancestors give theirs up too, for as long as the anchor does; the pointer moving from the badge onto the row
// itself then makes the row the anchor, and its own tooltip shows.
//
// Lifetime: installed once for the tab (main.ts), above any open document. It holds the current anchor only while
// it is the anchor, and drops it on every pointerdown and keydown, so closing a document (a click or a shortcut)
// never leaves this module pinning that document's DOM. The one element remembered past that, the button just
// pressed (whose tooltip must not come back while the pointer stays on it), is held weakly.

/** Hover time before the first tooltip shows. */
export const SHOW_DELAY_MS = 450
/** After a tooltip hides, another shown within this window skips the delay (moving along a toolbar). */
export const WARM_MS = 400
const GAP_PX = 6
const EDGE_PX = 4

/** What takes a tooltip on keyboard focus: things you press. A field or a row with a title shows it on hover only. */
const FOCUS_TIP_SELECTOR = 'button, [role="button"], [role="tab"], a[href], summary'

function focusVisible(target: HTMLElement): boolean {
  try {
    return target.matches(':focus-visible')
  } catch {
    return true // a DOM without :focus-visible (jsdom): every focus counts as a keyboard one
  }
}

export function installTooltips(): () => void {
  const tip = document.createElement('div')
  tip.className = 'tt-tooltip'
  tip.id = 'tt-tooltip'
  tip.setAttribute('role', 'tooltip')
  tip.hidden = true
  document.body.appendChild(tip)

  let anchor: HTMLElement | null = null
  /** The anchor and its titled ancestors, each with the title taken off it (to put back on release). */
  const held = new Map<HTMLElement, string>()
  let describedBy: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let shownUntil = 0
  let pressed: WeakRef<HTMLElement> | null = null
  const text = (): string => (anchor ? held.get(anchor) ?? '' : '')
  const watcher = new MutationObserver((records) => {
    for (const { target } of records) {
      if (!(target instanceof HTMLElement) || !held.has(target)) continue
      const next = target.getAttribute('title')
      if (next === null) continue
      target.removeAttribute('title')
      held.set(target, next)
      if (target !== anchor) continue
      if (next === '') return void release() // cleared: nothing to show, nothing to put back
      tip.textContent = next
      if (!tip.hidden) place()
    }
  })

  /** The element whose tooltip `target` shows: the nearest one with a title, counting those whose title is held here. */
  function owner(target: Element | null): HTMLElement | null {
    for (let n = target; n; n = n.parentElement) if (n instanceof HTMLElement && (held.has(n) || n.hasAttribute('title'))) return n
    return null
  }

  /** Makes `target` the anchor, taking its title, and every titled ancestor's, off at once (before the browser's own delay runs out). */
  function arm(target: HTMLElement, delay: number): void {
    release()
    if (!target.getAttribute('title')) return
    anchor = target
    for (let n: HTMLElement | null = target; n; n = n.parentElement) {
      const title = n.getAttribute('title')
      if (title === null) continue
      held.set(n, title)
      n.removeAttribute('title')
      watcher.observe(n, { attributes: true, attributeFilter: ['title'] })
    }
    timer = setTimeout(show, delay)
  }

  function show(): void {
    timer = null
    if (!anchor) return
    if (!anchor.isConnected) return void release()
    tip.textContent = text()
    tip.hidden = false
    place()
    // The tooltip describes its anchor for a screen reader, unless it only repeats the name already read.
    const name = (anchor.getAttribute('aria-label') ?? anchor.textContent ?? '').trim()
    if (name !== text().trim()) {
      describedBy = anchor.getAttribute('aria-describedby')
      anchor.setAttribute('aria-describedby', describedBy ? `${describedBy} ${tip.id}` : tip.id)
    }
  }

  /** Below the anchor, centred; above it when there is no room below; kept inside the window. */
  function place(): void {
    if (!anchor) return
    const a = anchor.getBoundingClientRect()
    const t = tip.getBoundingClientRect()
    const vw = document.documentElement.clientWidth
    const vh = document.documentElement.clientHeight
    let top = a.bottom + GAP_PX
    if (top + t.height > vh - EDGE_PX && a.top - GAP_PX - t.height >= EDGE_PX) top = a.top - GAP_PX - t.height
    const left = Math.min(Math.max(EDGE_PX, a.left + a.width / 2 - t.width / 2), Math.max(EDGE_PX, vw - EDGE_PX - t.width))
    tip.style.top = `${Math.round(top)}px`
    tip.style.left = `${Math.round(left)}px`
  }

  /** Hides the tooltip and gives the anchor and its ancestors their titles (and the anchor its aria-describedby) back. */
  function release(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
    watcher.disconnect()
    if (!tip.hidden) shownUntil = Date.now()
    tip.hidden = true
    for (const [n, title] of held) if (title && !n.hasAttribute('title')) n.setAttribute('title', title)
    held.clear()
    if (!anchor) return
    if (anchor.getAttribute('aria-describedby')?.split(' ').includes(tip.id)) {
      if (describedBy) anchor.setAttribute('aria-describedby', describedBy)
      else anchor.removeAttribute('aria-describedby')
    }
    describedBy = null
    anchor = null
  }

  const delay = (): number => (Date.now() - shownUntil < WARM_MS || !tip.hidden ? 0 : SHOW_DELAY_MS)

  function onPointerOver(e: PointerEvent): void {
    if (e.pointerType === 'touch') return
    const target = e.target instanceof Element ? e.target : null
    // The same owner (the pointer moved onto a child of the anchor) keeps the tooltip; an inner element with a
    // title of its own takes over, being the more specific one.
    const next = owner(target)
    if (next && next === anchor) return
    if (next && next === pressed?.deref()) return
    pressed = null
    if (!next) return release()
    arm(next, delay())
  }

  function onPointerDown(e: PointerEvent): void {
    const target = e.target instanceof Element ? e.target : null
    const held = anchor && target && anchor.contains(target) ? anchor : null
    release()
    pressed = held ? new WeakRef(held) : null
  }

  function onFocusIn(e: FocusEvent): void {
    const target = e.target
    if (!(target instanceof HTMLElement) || owner(target) !== target || !target.matches(FOCUS_TIP_SELECTOR)) return
    // Only a keyboard focus: a click focuses its button too, and the pointer path already owns that one.
    if (!focusVisible(target)) return
    arm(target, delay())
  }

  function onFocusOut(e: FocusEvent): void {
    if (anchor && e.target === anchor) release()
  }

  const hide = (): void => release()
  const opts = { capture: true, passive: true } as const
  document.addEventListener('pointerover', onPointerOver, opts)
  document.addEventListener('pointerdown', onPointerDown, opts)
  document.addEventListener('focusin', onFocusIn, opts)
  document.addEventListener('focusout', onFocusOut, opts)
  document.addEventListener('keydown', hide, opts)
  document.addEventListener('scroll', hide, opts)
  document.addEventListener('wheel', hide, opts)
  document.documentElement.addEventListener('pointerleave', hide, opts)
  window.addEventListener('blur', hide)
  window.addEventListener('resize', hide)

  return () => {
    release()
    document.removeEventListener('pointerover', onPointerOver, opts)
    document.removeEventListener('pointerdown', onPointerDown, opts)
    document.removeEventListener('focusin', onFocusIn, opts)
    document.removeEventListener('focusout', onFocusOut, opts)
    document.removeEventListener('keydown', hide, opts)
    document.removeEventListener('scroll', hide, opts)
    document.removeEventListener('wheel', hide, opts)
    document.documentElement.removeEventListener('pointerleave', hide, opts)
    window.removeEventListener('blur', hide)
    window.removeEventListener('resize', hide)
    tip.remove()
  }
}

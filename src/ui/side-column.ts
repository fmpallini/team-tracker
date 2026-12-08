// src/ui/side-column.ts — the column beside a note editor (the daily-notes calendar, the person/team notes list):
// one collapsed/open state per pane side, shared by whatever of them that side shows, so "more room or not, on that
// side" is one choice. The calendar (modules/daily-notes.ts) and the list (ui/notes-list.ts) each register while
// mounted and get their state through `apply`; they keep their own classes.
//
// Two layers, as for the sidebar and the split view:
// - the user's choice, `nav.sideCollapsed[paneIdx]`, written through updateNav (navigation, never dirty, allowed in a
//   read-only tab);
// - a transient narrow fold on top of it (never instead of it): a pane too narrow for a column beside its editor
//   folds it. A toggle click while folded means "show it anyway": it lifts the fold and makes the choice "shown".
import type { Doc } from '../core/types'
import type { Store } from '../core/store'

/**
 * A pane body narrower than this folds its side column: a ~240px column leaves too little for the editor. It was the
 * calendar's window threshold, and in single view without the sidebar the window was the pane, so single view folds
 * where it did; split view now folds each pane at its own width.
 */
export const SIDE_COLUMN_FOLD_BELOW_PX = 560

/** The element panes.ts mounts a module into; a side column measures the one it sits in. */
const PANE_BODY = '.tt-pane-body'

/**
 * The user's own choice for pane slot `paneIdx`, read defensively: a hand-edited plain file may hold anything in nav,
 * and only `true` folds. The slot is `ModuleCtx.paneIdx` (left = 0, right = 1), not the pane's content: swapping the
 * sides (panes.ts's swapPaneSides swaps the histories, not the bodies) leaves each side's state where it was, and
 * single view uses the visible pane's own index.
 */
export function sideCollapsedPref(doc: Doc, paneIdx: 0 | 1): boolean {
  const v: unknown = doc.nav.sideCollapsed
  return Array.isArray(v) && v[paneIdx] === true
}

interface Entry {
  store: Store
  paneIdx: 0 | 1
  el: HTMLElement
  apply(collapsed: boolean, unfoldedInPlace: boolean): void
  /** What `apply` was last given, so an unfold in place can be told apart from a (re-)mount. */
  collapsed?: boolean
  /** The pane body this entry measures, once it sits in one (and ResizeObserver exists). */
  body?: HTMLElement
  observer?: ResizeObserver
  gone: boolean
}
const entries = new Set<Entry>()

/**
 * The narrow fold, per pane body. Keyed by the body element, not by the mounted column: a note switch remounts the
 * column into the same body (withDisposal tears the old one down first), and a lift must survive that. Edge-triggered
 * like ui/responsive.ts: `narrow` is what the width last said (null = not measured yet) and `folded` only follows a
 * crossing, so a lift lasts until the pane next crosses below the threshold. A new document gets new pane bodies
 * (a fresh shell), so nothing carries over from a closed one; the WeakMap lets old bodies go.
 */
interface BodyFold { narrow: boolean | null; folded: boolean }
const bodyFolds = new WeakMap<HTMLElement, BodyFold>()

/**
 * The window-width fallback, for where a pane cannot be measured (no ResizeObserver, e.g. jsdom): set through
 * setSideColumnSpaceConstrained, it folds both sides, and a toggle while folded lifts it for both (the rule before the
 * per-pane fold). ui/responsive.ts no longer sets it: it needs ResizeObserver itself, and with one each pane is measured.
 */
let spaceConstrained = false

const canMeasure = (): boolean => typeof ResizeObserver !== 'undefined'

/** Whether slot `paneIdx` is folded by width now. */
function foldedByWidth(paneIdx: 0 | 1): boolean {
  if (!canMeasure()) return spaceConstrained
  for (const e of entries) {
    if (e.paneIdx === paneIdx && e.body && bodyFolds.get(e.body)?.folded === true) return true
  }
  return false
}

/** The pref, or the narrow fold on top of it. */
export function isSideCollapsed(store: Store, paneIdx: 0 | 1): boolean {
  return sideCollapsedPref(store.doc, paneIdx) || foldedByWidth(paneIdx)
}

function applyEntry(e: Entry): void {
  if (e.gone) return
  const collapsed = isSideCollapsed(e.store, e.paneIdx)
  const unfoldedInPlace = e.collapsed === true && !collapsed
  e.collapsed = collapsed
  e.apply(collapsed, unfoldedInPlace)
}

function applyWhere(pred: (e: Entry) => boolean): void {
  for (const e of Array.from(entries)) if (pred(e)) applyEntry(e)
}

function setPref(store: Store, paneIdx: 0 | 1, collapsed: boolean): void {
  store.updateNav((d) => {
    // A fresh, well-formed pair: the stored value may be damaged (see sideCollapsedPref).
    const next: [boolean, boolean] = [sideCollapsedPref(d, 0), sideCollapsedPref(d, 1)]
    next[paneIdx] = collapsed
    d.nav.sideCollapsed = next
  })
}

/**
 * Flips slot `paneIdx` through updateNav (never dirty); whatever that side shows follows. While the side is folded by
 * width it is collapsed whatever the pref says, so a click there means "show it anyway": it lifts the fold (for that
 * pane; for both under the window fallback, as before) and makes the pref "shown", as the sidebar toggle and the
 * split button do for theirs.
 */
export function toggleSideColumn(store: Store, paneIdx: 0 | 1): void {
  if (foldedByWidth(paneIdx)) {
    if (canMeasure()) {
      for (const e of entries) {
        const fold = e.paneIdx === paneIdx && e.body ? bodyFolds.get(e.body) : undefined
        if (fold) fold.folded = false
      }
    } else {
      spaceConstrained = false
    }
    if (sideCollapsedPref(store.doc, paneIdx)) setPref(store, paneIdx, false)
    applyWhere((e) => !canMeasure() || e.paneIdx === paneIdx)
    return
  }
  setPref(store, paneIdx, !sideCollapsedPref(store.doc, paneIdx))
  applyWhere((e) => e.store === store && e.paneIdx === paneIdx)
}

/** The window fallback's narrow flag (see `spaceConstrained`). */
export function setSideColumnSpaceConstrained(constrained: boolean): void {
  spaceConstrained = constrained
  applyWhere(() => true)
}

function measure(body: HTMLElement, width: number): void {
  const narrow = width < SIDE_COLUMN_FOLD_BELOW_PX
  let fold = bodyFolds.get(body)
  if (!fold) {
    fold = { narrow: null, folded: false }
    bodyFolds.set(body, fold)
  }
  if (fold.narrow === narrow) return // no crossing: a lift stays lifted
  fold.narrow = narrow
  fold.folded = narrow
  applyWhere((e) => e.body === body)
}

/** Starts measuring the pane body `e.el` sits in; none (not placed in a pane, or no ResizeObserver) leaves it unmeasured. */
function observe(e: Entry): void {
  if (e.gone || !canMeasure()) return
  const body = e.el.closest<HTMLElement>(PANE_BODY)
  if (!body) return
  e.body = body
  // One observer per entry, disconnected on unregister. Its first callback reports the current width.
  e.observer = new ResizeObserver((records) => measure(body, records[0]?.contentRect.width ?? body.clientWidth))
  e.observer.observe(body)
  // The body may already be measured (a remount): a column placed late takes that fold now, not at the next report.
  if (e.collapsed !== undefined && e.collapsed !== isSideCollapsed(e.store, e.paneIdx)) applyEntry(e)
}

/**
 * A mounted calendar column or notes list; `apply` gets the collapsed state and whether it just unfolded in place
 * (to fade in only then, not on every remount); the first call comes before this returns. Returns unregister, for the
 * column's teardown.
 *
 * `el` is the column itself: the pane body it sits in is what gets measured. A module builds its layout before
 * appending it to the pane body, so a column not yet placed is looked up again in a microtask, by which time the
 * synchronous render that built it has placed it (panes.ts's renderBody); unregistering first cancels that.
 */
export function registerSideColumn(entry: { store: Store; paneIdx: 0 | 1; el: HTMLElement; apply(collapsed: boolean, unfoldedInPlace: boolean): void }): () => void {
  const e: Entry = { store: entry.store, paneIdx: entry.paneIdx, el: entry.el, apply: (c, u) => entry.apply(c, u), gone: false }
  entries.add(e)
  if (e.el.closest(PANE_BODY)) observe(e)
  else if (canMeasure()) queueMicrotask(() => observe(e))
  applyEntry(e)
  return () => {
    e.gone = true
    entries.delete(e)
    e.observer?.disconnect()
  }
}

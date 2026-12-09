// src/ui/panes.ts — central navigation hub; every module open goes through here.
import type { Store } from '../core/store'
import { findTeam as docFindTeam } from '../core/document'
import type { Shell, SaveStatusInfo } from './shell'
import type { Doc, Loc, ModuleRef, NoteNode, Person, Team } from '../core/types'
import { currentLoc, lastLocForTeam, latestReachableIndex, locsConflict, navigateHistory, openLoc, pruneEmptyDailies, reachableHistory, sameLoc } from '../core/nav'
import { isFavorite, toggleFavorite } from '../core/favorites'
import { FIXED_MODULE_KEYS, titleFor } from '../core/module-items'
import { TEAM_MAIN_NOTE, noteLoc, ownerTree, resolveNoteLoc, type NoteOwner, type NoteTree } from '../core/notes'
import { createPaneLayout, type PaneLayout } from '../core/pane-layout'
import { t, todayIso, type Locale, type MsgKey } from '../core/i18n'
import { createSearchIndex, type SearchIndex } from '../core/search'
import { el, saveFocus, type SavedFocus } from './dom'
import { paintSelection, clampMove, selectableRowProps } from './select-list'
import { toast } from './modal'
import { showContextMenu, type ContextMenuItem } from './context-menu'
import { blockedByModal } from './hotkeys'
import { MODULE_FKEY_FIRST } from './app-hotkeys'
import { ADD_TEAM_REQUEST_EVENT } from './sidebar'
import { clearSearchHighlight } from './search-highlight'
import { icon, kindIcon, iconButton } from './icons'
import { watchDayChange } from './day-change'
import { collectDueItems, moduleDueSummary } from '../core/due'
import { scopeTouchesSections, type Section } from '../core/scope'
// Runtime dependency in one direction only: modules/lifecycle.ts imports
// ModuleCtx/ModuleRenderer from here as *types*, which are erased at build.
import { disposeContainer } from '../modules/lifecycle'

export type ModuleRenderer = (container: HTMLElement, loc: Loc, ctx: ModuleCtx) => void

/**
 * The one sliver of Shell a module is allowed to see: mirroring the header's
 * save pill (health/label/tooltip already formatted) and triggering the
 * same action a click on it does. Deliberately narrower than `Shell`
 * itself — a module has no business touching the sidebar, prefs, or any of
 * Shell's other two dozen methods, and a narrow interface keeps every other
 * module test's fake ModuleCtx a two-line stub instead of a full Shell mock.
 * See action-items.ts's expanded-modal header pill, the first consumer.
 */
export interface SaveStatusApi {
  requestPillAction(): void
  subscribeSaveState(cb: (info: SaveStatusInfo) => void): () => void
}

export interface ModuleCtx {
  store: Store
  pm: PaneManager
  paneIdx: 0 | 1
  locale: Locale
  /** One instance per document, shared by every module's backlinks-chip lookups — see createPaneManager's own construction of it below. */
  searchIndex: SearchIndex
  saveStatus: SaveStatusApi
}

/** What main.ts holds: the module-facing interface plus what only the app shell calls, outside every module test's fake. */
export type AppPaneManager = PaneManager & {
  searchIndex: SearchIndex
  switchPane(idx: 0 | 1): void
  printFocused(): void
}

export interface PaneManager {
  /**
   * `keepFocus`: the navigation is a side effect of an action taken in another pane (a note deleted from pane 0's
   * list that pane 1 was showing), so `nav.focusedPane` stays where it was — and with it the keyboard, since a
   * module takes DOM focus on mount only in the focused pane.
   */
  openInPane(paneIdx: 0 | 1, loc: Loc, opts?: { force?: boolean; flashTitle?: boolean; keepFocus?: boolean }): void
  /**
   * Writes both panes' targets in one store update and renders once —
   * for programmatic full-layout writes (team switch, first-visit default
   * layout) where both panes are being resynced together. Two sequential
   * `openInPane(..., { force: true })` calls reach the same end state but
   * render each pane twice (once per call's own renderAll()), including once
   * for the hidden pane while unsplit with content about to be overwritten
   * by the second call anyway. `force` semantics apply to both (no
   * cross-pane duplicate-module check, no hidden-pane staleness cleanup) —
   * appropriate here since both panes are being freshly set, not read then
   * compared against each other.
   */
  openBothPanes(target0: Loc, target1: Loc, focusedPane: 0 | 1): void
  openInFocused(loc: Loc): void
  /**
   * Opens `target` in whichever pane is *not* `fromIdx` — the pane that
   * doesn't host the click that triggered this navigation (an @-ref chip
   * click, per the Task decision to always keep the source pane's content
   * untouched) — turning split view on first if it's currently off. If
   * `target` conflicts with `fromIdx`'s own current Loc (the chip's target
   * module is already the one open in the pane hosting the click), there is
   * no useful secondary-pane outcome: navigates `fromIdx` itself instead,
   * without touching split state. Returns the pane index the target
   * actually landed in.
   */
  openInSecondaryPane(fromIdx: 0 | 1, target: Loc): 0 | 1
  toggleSplit(): void
  renderAll(): void
  registerModule(kind: ModuleRef['kind'], render: ModuleRenderer): void
  /**
   * Driven by the responsive-layout ResizeObserver (src/ui/responsive.ts):
   * forces single-pane view when the window is too narrow, independent of
   * (and without persisting over) `nav.split`/`nav.teamSplit`. Purely
   * transient — never written to the doc, so a resize alone never marks the
   * file dirty. If pane 1 was the one being worked in, narrowing brings its
   * module into the visible pane and focuses it (widening puts both back) —
   * see PaneLayout.setSpaceHidden.
   */
  setSplitSpaceConstrained(hidden: boolean): void
  /**
   * Tears down every document-level listener `createPaneManager` registered.
   * Must be called when the document this pane manager belongs to is closed
   * (main.ts's `closeFile()`), or each close-file → open-file cycle leaks a
   * listener pinning the closed document's store, Doc, and detached DOM.
   */
  dispose(): void
}

type PaneMenuRow = {
  kind: 'daily' | 'general' | 'stakeholders' | 'members' | 'actions' | 'milestones' | 'risks'
  ref: ModuleRef
  labelKey: MsgKey
}

/** The pane bar's module menu: whole-board entries only, no people, no per-item cards — see buildModuleItems (core/module-items.ts) for the fuller Ctrl+Shift+K equivalent. */
function paneMenuItems(): PaneMenuRow[] {
  return [
    { kind: 'general', ref: { kind: 'general' }, labelKey: 'module_general_notes' },
    { kind: 'daily', ref: { kind: 'daily', date: todayIso() }, labelKey: 'module_daily' },
    ...FIXED_MODULE_KEYS.map(({ kind, key }): PaneMenuRow => ({ kind, ref: { kind }, labelKey: key })),
  ]
}

const SPLIT_MIN_PCT = 20
const SPLIT_MAX_PCT = 80

/**
 * Print-window overrides layered on top of a clone of the app's own <style>
 * tag (see printPane below) — the app stylesheet alone gets us real borders/
 * colors for whatever module is on screen (table-like rows, badges, etc.),
 * this trims it down to something printable: white page, interactive chrome
 * (buttons, dropdown carets, input/select borders) stripped since a printed
 * page can't be clicked, current values kept as plain text.
 */
const PRINT_CSS = `
  body { background: #fff; color: #000; padding: 1rem; }
  .tt-print-header { font-size: .7rem; color: #666; margin-bottom: .75rem; padding-bottom: .35rem; border-bottom: 1px solid #999; }
  .tt-print-content { border: 1px solid #999; border-radius: 3px; padding: 1rem; }
  .tt-print-content button, .tt-print-content .tt-btn { display: none !important; }
  /* Daily notes' calendar picker is a navigation aid, not content — always
     hidden on the printed page (whether or not it was expanded/collapsed on
     screen), so the note itself gets the full page width. */
  .tt-print-content .tt-daily-calendar-col { display: none !important; }
  .tt-print-content input, .tt-print-content select, .tt-print-content textarea {
    border: none !important; background: none !important; color: #000 !important;
    padding: 0 !important; pointer-events: none; appearance: none; -webkit-appearance: none;
  }
  /* A printed page can't scroll: the module's scroll containers must flow to
     their full height/width or Chrome paints frozen scrollbars in the A4
     preview and clips the rest (seen on the milestones pane, whose timeline
     SVG carries a fixed pixel width computed from the on-screen pane). The
     SVG has a viewBox, so max-width scales it proportionally into the page. */
  .tt-print-content .tt-milestones { height: auto !important; overflow: visible !important; }
  .tt-print-content .tt-milestone-timeline { overflow: visible !important; }
  .tt-print-content .tt-milestone-svg { max-width: 100%; height: auto; }
  .tt-print-content .editor { max-height: none !important; overflow: visible !important; }
`

function otherPaneIdx(idx: 0 | 1): 0 | 1 {
  return idx === 0 ? 1 : 0
}

/**
 * One `PaneLayout` per `PaneManager`, keyed by Store so the module-level free
 * functions below (which main.ts and sidebar.ts call without a PaneManager in
 * hand) can reach the same transient layout state. Replaced — not
 * accumulated — if a store ever gets a second manager, and GC'd with the store.
 */
const layoutsByStore = new WeakMap<Store, PaneLayout>()

/**
 * Invalidates `store`'s stashed pane-0 content (see `layoutsByStore` above)
 * from outside `createPaneManager`'s closure — e.g. sidebar.ts's
 * `deleteTeam`, which prunes `d.nav.panes[*].history` directly rather than
 * through `openInPane`/`stepPaneHistory`, so it would otherwise leave a stash
 * referencing the deleted team's history restorable by a later re-split.
 * No-op if `store` has no registered `PaneManager` yet.
 */
export function invalidateUnsplitStash(store: Store): void {
  layoutsByStore.get(store)?.invalidateStash()
}

/**
 * Applies one history step (back/forward) to pane `idx`, skipping over any
 * entry that would conflict with the other pane's current Loc (same rule
 * `navigateHistory` itself enforces). Returns whether the nav state changed.
 * Exported (rather than a `PaneManager` method, to keep that interface
 * exactly matching the task contract) so main.ts's global Alt+ArrowLeft/Right
 * hotkey can drive the focused pane's history without reaching into
 * `createPaneManager`'s internals.
 */
export function stepPaneHistory(store: Store, idx: 0 | 1, dir: -1 | 1): boolean {
  const owned = layoutsByStore.get(store)
  if (owned) return owned.stepHistory(idx, dir)
  // No PaneManager for this store yet (unit tests drive the free function
  // directly): fall back to a throwaway controller. Its stash starts empty,
  // which is exactly right for a store that has no live layout.
  return createPaneLayout(store).stepHistory(idx, dir)
}

/** Convenience wrapper: steps the currently focused pane's history and re-renders. */
export function navigateFocusedHistory(pm: PaneManager, store: Store, dir: -1 | 1): void {
  if (stepPaneHistory(store, store.doc.nav.focusedPane, dir)) {
    pm.renderAll()
  }
}

/**
 * Jumps pane `idx` straight to the newest entry its history can reach — see
 * `PaneLayout.jumpToLatest`. Free function for the same reason as
 * `stepPaneHistory` above: main.ts's global Alt+Shift+ArrowUp hotkey drives
 * it without reaching into `createPaneManager`'s internals.
 */
export function jumpPaneHistoryToLatest(store: Store, idx: 0 | 1): boolean {
  const owned = layoutsByStore.get(store)
  if (owned) return owned.jumpToLatest(idx)
  return createPaneLayout(store).jumpToLatest(idx)
}

/** Convenience wrapper: jumps the currently focused pane's history to its newest entry and re-renders. */
export function jumpFocusedHistoryToLatest(pm: PaneManager, store: Store): void {
  if (jumpPaneHistoryToLatest(store, store.doc.nav.focusedPane)) {
    pm.renderAll()
  }
}

/**
 * Mouse side buttons (4 = back, 5 = forward, as `MouseEvent.button` 3/4) step
 * the focused pane's history — same effect as Alt+Shift+←/→. `canNavigate` is
 * main.ts's gate (an open modal swallows the press; a modeless card modal
 * closes first, like the hotkeys). Always consumes the press so the browser's
 * own page-back navigation never fires. Returns a disposer.
 */
export function installMouseHistoryButtons(pm: PaneManager, store: Store, canNavigate: () => boolean): () => void {
  const isSide = (e: MouseEvent): boolean => e.button === 3 || e.button === 4
  function onMouseUp(e: MouseEvent): void {
    if (!isSide(e)) return
    e.preventDefault()
    if (blockedByModal() || !canNavigate()) return
    navigateFocusedHistory(pm, store, e.button === 3 ? -1 : 1)
  }
  function onAuxClick(e: MouseEvent): void {
    if (isSide(e)) e.preventDefault()
  }
  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('auxclick', onAuxClick)
  return () => {
    document.removeEventListener('mouseup', onMouseUp)
    document.removeEventListener('auxclick', onAuxClick)
  }
}

/** How long a press on ◀/▶ must be held to open the history list (same as right-click). */
const HISTORY_LONG_PRESS_MS = 500

/**
 * Whether pane 1 is on screen for this store: the persisted split and not hidden by a narrow
 * window. A free function (like the other pane helpers below) so they can ask without a
 * `PaneManager` in hand; falls back to the raw flag for a store with no live layout.
 */
export function isSplitVisible(store: Store): boolean {
  return layoutsByStore.get(store)?.splitVisible() ?? store.doc.nav.split
}

/**
 * Focuses pane `idx` directly — main.ts's global Alt+ArrowLeft (pane 0) /
 * Alt+ArrowRight (pane 1) hotkey. A free function rather than a
 * `PaneManager` method for the same reason as `stepPaneHistory` above: keeps
 * the interface matching the task contract instead of every module test's
 * `fakePM()` needing a new no-op. Returns whether focus actually changed.
 */
export function setFocusedPane(store: Store, idx: 0 | 1): boolean {
  if (store.doc.nav.focusedPane === idx) return false
  // Pane 1 can't take focus while it's off screen (unsplit, or hidden by a
  // narrow window) — every focused-pane action would then land on a pane the
  // user can't see.
  if (idx === 1 && !isSplitVisible(store)) return false
  store.updateNav((d) => {
    d.nav.focusedPane = idx
  })
  return true
}

/**
 * Swaps panes 0 and 1's contents (and focus along with whichever one was
 * focused) — main.ts's global Alt+ArrowDown hotkey. No-op while unsplit,
 * since there is only one visible side to swap. Invalidates the unsplit
 * stash (core/pane-layout.ts) since it assumes pane 0 is the one that
 * survives un-splitting, an assumption a swap can invalidate.
 */
export function swapPaneSides(store: Store): boolean {
  if (!isSplitVisible(store)) return false
  store.updateNav((d) => {
    const tmp = d.nav.panes[0]
    d.nav.panes[0] = d.nav.panes[1]
    d.nav.panes[1] = tmp
    d.nav.focusedPane = d.nav.focusedPane === 0 ? 1 : 0
  })
  invalidateUnsplitStash(store)
  return true
}

/**
 * Falls back to focusing the first selectable row/card matching `selector`
 * (within `container`) on a plain (no-modifier) arrow keypress, for when
 * nothing at all is focused — e.g. the user clicked into a pane's empty
 * background, landing focus on document.body. Document-level because at that
 * point no element-scoped listener would ever see the keydown. Scoped to the
 * pane `ctx` belongs to (so a background listener in an unfocused pane never
 * fires) and to whichever arrow `keys` the caller cares about (2 for a 1D
 * list, 4 for a 2D grid — see action-items.ts's kanban board), and never
 * competes with main.ts's Alt+Arrow pane-layout hotkeys since it ignores any
 * modified keypress. Shared by risks.ts/milestones.ts/action-items.ts, each
 * of which also does the identical thing at mount time (see their own
 * `container.querySelector(selector)?.focus()` call). Returns a disposer.
 */
export function installArrowFallbackFocus(ctx: ModuleCtx, container: HTMLElement, selector: string, keys: readonly string[]): () => void {
  function onKeydown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (!keys.includes(e.key)) return
    if (document.activeElement !== document.body) return
    if (ctx.paneIdx !== ctx.store.doc.nav.focusedPane) return
    if (blockedByModal()) return
    const first = container.querySelector<HTMLElement>(`${selector}[tabindex="0"]`) ?? container.querySelector<HTMLElement>(selector)
    if (!first) return
    e.preventDefault()
    first.focus()
  }
  document.addEventListener('keydown', onKeydown)
  return () => document.removeEventListener('keydown', onKeydown)
}

/**
 * Takes focus out of a pane's content to its bar, for an editor's Escape: Tab
 * is the editor's own there, so this is the way out of it by keyboard. The
 * current tab when the pane is wide enough for the strip; the dropdown when
 * CSS has hidden the strip (a hidden element refuses focus).
 */
export function focusPaneBar(from: HTMLElement): void {
  const bar = from.closest('.tt-pane')?.querySelector('.tt-pane-bar')
  if (!bar) return
  const tab = bar.querySelector<HTMLElement>('.tt-pane-tab[tabindex="0"]')
  tab?.focus()
  if (document.activeElement !== tab) bar.querySelector<HTMLElement>('.tt-pane-modules-btn')?.focus()
}

/**
 * Dispatched on a pane's body for Alt+N and the palette's "Add" commands. A module that holds items listens on its
 * container; the notes modules' side list (ui/note-tree-panel.ts) answers with its New note.
 */
export const NEW_ITEM_EVENT = 'tt-new-item'

export function requestNewItem(paneIdx: 0 | 1): void {
  document.querySelectorAll<HTMLElement>('.tt-pane-body')[paneIdx]?.dispatchEvent(new CustomEvent(NEW_ITEM_EVENT))
}

/** Dispatched on a pane's body for Alt+O. Only a person's notes listen: it starts a new 1:1 there. */
export const NEW_ONE_ON_ONE_EVENT = 'tt-new-one-on-one'

export function requestNewOneOnOne(paneIdx: 0 | 1): void {
  document.querySelectorAll<HTMLElement>('.tt-pane-body')[paneIdx]?.dispatchEvent(new CustomEvent(NEW_ONE_ON_ONE_EVENT))
}

/**
 * Dispatched on a pane's body by the breadcrumb's "Show in list" (a folder step's menu), with the folder's
 * id. The notes module mounted there listens through its side list (ui/note-tree-panel.ts): it unfolds the list, opens
 * every folder above the folder (the folder itself keeps its own open/closed state), and scrolls the folder's row
 * into view, focused and picked.
 */
export const REVEAL_NOTE_FOLDER_EVENT = 'tt-reveal-note-folder'

/**
 * Dispatched on a pane's body by a breadcrumb folder step's "New note here". The notes module mounted there (a
 * person's or the team's) runs its own new-note flow — the same name dialog, add and open as its list's New
 * note button — so the bar never keeps a second copy of it. Nothing else listens: on any other module the
 * bar has no folder steps.
 */
export const NEW_NOTE_EVENT = 'tt-new-note'

/** NEW_NOTE_EVENT's detail: the folder the new note goes into, null meaning the owner's top level. */
export interface NewNoteDetail { parentId: string | null }

/** Where a pane's focus lands with nothing remembered: what each module focuses on mount. */
const PANE_DEFAULT_FOCUS = '.editor, [data-item-id][tabindex="0"]'

/**
 * What the module bar's breadcrumb shows after its trail tab (buildTabs), for either owner alike: a person (below
 * Stakeholders or Members) or the team's notes (below General notes), on the fixed note (`note` undefined: Main,
 * Team notes) or on one of the tree's notes, which carries the folders above it (`folders`, outermost first; []
 * on the fixed note), so both get the same folder steps and the same ▾. `tree` is the owner's tree as crumbsFor
 * read it (a snapshot: the menus call crumbsFor again when they open).
 */
type Crumbs = { teamId: string; owner: NoteOwner; tree: NoteTree; note: NoteNode | undefined; folders: NoteNode[] } & (
  | { kind: 'person'; group: 'stakeholders' | 'members'; person: Person }
  | { kind: 'general' }
)

function crumbsFor(doc: Doc, cur: Loc | null): Crumbs | null {
  if (!cur) return null
  const ref = cur.ref
  const team = docFindTeam(doc, cur.teamId)
  if (!team) return null
  if (ref.kind === 'person') {
    const person = team[ref.group].find((p) => p.id === ref.personId)
    if (!person) return null
    const owner: NoteOwner = { kind: 'person', teamId: cur.teamId, personId: person.id, group: ref.group }
    return { kind: 'person', group: ref.group, person, ...ownerCrumbs(team, owner, ref.noteId) }
  }
  if (ref.kind !== 'general') return null
  return { kind: 'general', ...ownerCrumbs(team, { kind: 'team', teamId: cur.teamId }, ref.noteId) }
}

/**
 * The owner-neutral part of the crumbs. A folder, a dangling id or the reserved TEAM_MAIN_NOTE is never open in a
 * pane (resolveNoteLoc sends it to Main / Team notes): the crumbs read the fixed note, as the pane does.
 */
function ownerCrumbs(team: Team, owner: NoteOwner, noteId: string | undefined): Omit<Crumbs, 'kind' | 'group' | 'person'> {
  const tree = ownerTree(team, owner)
  const found = noteId === undefined || (owner.kind === 'team' && noteId === TEAM_MAIN_NOTE) ? undefined : tree.node(noteId)
  const note = found?.kind === 'folder' ? undefined : found
  return { teamId: owner.teamId, owner, tree, note, folders: note ? folderChain(tree, note) : [] }
}

/**
 * The folders the side list shows `node` under (core/notes.ts's NoteTree, one index for the whole path): a damaged
 * parentId (missing, a note, a cycle) ends the path at the top level, as the list shows it.
 */
function folderChain(tree: NoteTree, node: NoteNode): NoteNode[] {
  return tree.path(node.id).slice(0, -1)
}

/**
 * What a bar painted of its folder steps, so a folder renamed or a note moved to another folder (even a same-named
 * one, whose step would otherwise keep the old folder's id) repaints it. For either owner.
 */
function crumbSignature(doc: Doc, cur: Loc | null): string {
  const crumbs = crumbsFor(doc, cur)
  return crumbs ? JSON.stringify(crumbs.folders.map((f) => [f.id, f.title])) : ''
}

/** The F-key hint of pane-menu row `i`: F1 is Help, so the rows start at F2 (app-hotkeys.ts routes the same keys). */
const moduleFKey = (i: number): string => `F${i + MODULE_FKEY_FIRST}`

/** Per-module due counts for the active team (core/due.ts moduleDueSummary), keyed by module kind; a module with nothing due has no entry. */
type DueCounts = { overdue: number; dueSoon: number }
type DueState = ReadonlyMap<string, DueCounts>
/** The sections whose edits can move a due dot: tasks and milestones, a person's 1:1 dates, the due-soon window and default cadence, a team's removal. A notes keystroke is none of them. */
const DUE_SECTIONS: readonly Section[] = ['actions', 'milestones', 'people', 'prefs', 'teams']

/** "2 overdue, 1 due soon", or just the half that is not zero. */
function dueText(lc: Locale, c: DueCounts): string {
  const overdue = String(c.overdue)
  const soon = String(c.dueSoon)
  if (c.overdue > 0 && c.dueSoon > 0) return t(lc, 'pane_due_state', { overdue, soon })
  return c.overdue > 0 ? t(lc, 'pane_due_overdue', { overdue }) : t(lc, 'pane_due_soon', { soon })
}

/** A dot only, no count (the sidebar's due button already counts): red when anything is overdue, brass when all of it is still ahead, the .tt-team-due-badge rule. */
function dueDot(c: DueCounts): HTMLElement {
  return el('span', { class: 'tt-due-dot' + (c.overdue > 0 ? '' : ' soon'), 'aria-hidden': 'true' })
}

/** A module's icon wearing its due dot, inside the icon's wrapper so it sits on the icon's corner, clear of the tab's F-key tag. */
function kindIconWithDue(kind: PaneMenuRow['kind'], c: DueCounts | undefined): HTMLElement {
  const ic = kindIcon(kind)
  if (c) ic.append(dueDot(c))
  return ic
}

/**
 * F2..F8 global hotkey handler (main.ts): jumps the focused pane straight to
 * one of the 7 fixed pane-menu rows (see paneMenuItems) by its position,
 * matching the "F<n>" hint each row shows in the pane's module dropdown.
 * No-op with no active team or an out-of-range index (index is `e.key`'s
 * digit minus MODULE_FKEY_FIRST, so always 0-6 in practice, but stay defensive
 * since a caller could pass anything).
 */
export function openPaneModuleByIndex(pm: PaneManager, store: Store, index: number): void {
  const teamId = store.doc.nav.activeTeamId
  const row = paneMenuItems()[index]
  if (!teamId || !row) return
  pm.openInFocused({ teamId, ref: row.ref })
}

export function teamHasHistory(store: Store, teamId: string): boolean {
  return store.doc.nav.panes.some((p) => p.history.some((loc) => loc.teamId === teamId))
}

/** First-ever open of a team lands in a split view — general notes on the left, members on the right — instead of the last-used single-pane layout. */
export function openTeamDefaultLayout(pm: PaneManager, store: Store, teamId: string): void {
  store.updateNav((d) => { d.nav.split = true; d.nav.focusedPane = 0; d.nav.teamSplit[teamId] = true })
  pm.openBothPanes({ teamId, ref: { kind: 'general' } }, { teamId, ref: { kind: 'members' } }, 0)
}

/**
 * Returning to a team that already has history: restores whether it was last
 * viewed split or single, and — per pane — whichever module it was last
 * showing for this team (from that pane's own history), not a blanket reset
 * to today's daily notes.
 *
 * `focusedPane` is derived from whether pane 1 is actually visible (the
 * remembered split, unless a narrow window is hiding it), never hardcoded —
 * pane 1 is only ever visible while split, so focusing it while restoring a
 * single-pane layout would silently point every focused-pane action
 * (Ctrl+Shift+K palette picks, the due-date reminder list, Alt+arrow history) at a
 * pane the user can't see, making it look like selecting an item did
 * nothing. Same invariant `toggleSplit` enforces when un-splitting.
 */
export function restoreTeamLayout(pm: PaneManager, store: Store, teamId: string): void {
  const rememberedSplit = store.doc.nav.teamSplit[teamId] ?? false
  store.updateNav((d) => {
    d.nav.activeTeamId = teamId
    d.nav.split = rememberedSplit
  })

  // Both panes always get resynced to the new team, regardless of whether
  // it's remembered split or single — `rememberedSplit` only controls
  // *visibility* (d.nav.split, above). Leaving pane 1 unsynced whenever a
  // team's remembered layout is single would let it keep the *previous*
  // team's Loc; that stale state then resurfaces (mixing two teams across
  // visible panes) the moment split is toggled back on. `force: true`
  // (via openBothPanes) bypasses openInPane's same-module dedup guard, which
  // exists for live user actions, not this automated per-pane restore —
  // without it, the write for whichever pane runs second is silently
  // dropped whenever the two remembered Locs happen to share a module kind.
  const landingLoc = (): Loc => ({ teamId, ref: { kind: 'general' } })
  const pane0Last = lastLocForTeam(store.doc.nav.panes[0], teamId)
  const pane1Last = lastLocForTeam(store.doc.nav.panes[1], teamId)
  // Resolved before the clash check below: a remembered entry can name a note deleted since, which shows as
  // that owner's Main / Team notes (resolveNoteLoc), so it must clash exactly as Main would.
  const target0 = resolveNoteLoc(store.doc, pane0Last ?? landingLoc())
  let target1 = resolveNoteLoc(store.doc, pane1Last ?? { teamId, ref: { kind: 'members' } })
  // Each pane's remembered Loc for this team is picked from its own
  // independent history and can coincidentally land on the same module kind
  // even though the two panes never conflicted live (e.g. pane 0 had since
  // moved on to a different team by the time pane 1 picked up that same kind
  // for this one). openBothPanes intentionally skips the duplicate guard
  // (see its own doc comment) — resolve the clash here, or it lands on
  // screen (immediately if remembered split, or the next time split is
  // toggled on otherwise) as the same module open in both panes at once.
  if (locsConflict(target1, target0)) {
    const fallback: Loc = { teamId, ref: { kind: 'members' } }
    target1 = locsConflict(fallback, target0) ? { teamId, ref: { kind: 'stakeholders' } } : fallback
  }
  // Focus pane 1 only if it's actually on screen — a narrow window hides it even
  // for a team remembered as split.
  pm.openBothPanes(target0, target1, isSplitVisible(store) ? 1 : 0)
}

export function createPaneManager(shell: Shell, store: Store): AppPaneManager {
  const modules = new Map<ModuleRef['kind'], ModuleRenderer>()
  const menuOpen: [boolean, boolean] = [false, false]
  const menuSelected: [number, number] = [0, 0]
  const menuListEls: [HTMLElement | null, HTMLElement | null] = [null, null]
  /**
   * One-shot "flash this pane's title on the next renderBar" flag, set by an
   * `openInPane(..., { flashTitle: true })` call and consumed by renderBar.
   * Only the non-obvious day moves opt in — the overscroll flip and the
   * Alt+, / Alt+. content jump, which skip over empty days — so the header
   * blink means "you landed somewhere you didn't pick by hand". A plain
   * Alt+[/] step, a calendar pick, history nav etc. leave it false.
   */
  const pendingTitleFlash: [boolean, boolean] = [false, false]
  let splitPct = 50
  // `layout$` (not `layout`, which is this closure's own render function
  // below) owns the transient un-split-stash / history-stepping policy —
  // see src/core/pane-layout.ts.
  const layout$ = createPaneLayout(store)
  layoutsByStore.set(store, layout$)
  /** A loc as the pane will show it (a deleted note → its owner's Main / Team notes): what every conflict check judges. */
  const resolveLoc = (loc: Loc): Loc => resolveNoteLoc(store.doc, loc)

  // One SearchIndex per document, shared by every module's backlinks-chip
  // lookups instead of each one re-walking the team's free-text fields from
  // scratch on every render. Wired to store.subscribe() so a scoped
  // store.update() drops only the affected team's cache entry rather than
  // clearing every team's — a document-level listener in the same category
  // dispose() below already tears down for other concerns.
  const searchIndex = createSearchIndex(() => store.doc, () => store.rev)

  function dueState(teamId: string | null): DueState {
    return teamId === null ? new Map() : moduleDueSummary(collectDueItems(store.doc, todayIso()), teamId)
  }
  const dueSignature = (due: DueState): string => JSON.stringify([...due])
  // Also refreshes the bars' titles and favorite stars. A person pane's name is otherwise only
  // painted by renderBar() on navigation, so renaming that person from the
  // *other* pane — whose body re-renders itself off its own subscription —
  // left this bar showing the old name. A rename is scoped `{ teamId }` with
  // no sections, so gate on the painted text actually differing rather than on
  // scope: keeps a notes keystroke from rebuilding the bars. Same subscription
  // as the search index (not a second one) so the per-document listener count
  // test/lifecycle.test.ts baselines stays put. The star is gated the same way
  // (painted aria-pressed vs. the store), so a favorite removed from the
  // sidebar or the data cleanup repaints it.
  //
  // The due dots ride this same subscription: an edit in one of DUE_SECTIONS
  // recomputes the due state once and repaints a bar only when it differs from
  // what the bar last painted (its data-due signature), so a task edit that
  // moves no count does not rebuild the bars, and a notes keystroke never
  // even recomputes.
  const unsubscribeSearchIndex = store.subscribe((scope) => {
    searchIndex.invalidate(scope)
    const dueSig = scopeTouchesSections(scope, DUE_SECTIONS) ? dueSignature(dueState(store.doc.nav.activeTeamId)) : null
    // A note body typed anywhere is scoped { teamId, sections: ['notes'] } exactly, and moves no folder step:
    // only other changes walk the tree for the breadcrumb's signature.
    const notesOnly = scope?.sections?.length === 1 && scope.sections[0] === 'notes'
    for (const idx of [0, 1] as const) {
      if (idx === 1 && !effectiveSplit()) break
      if (dueSig !== null && barEls[idx].dataset.due !== dueSig) {
        renderBar(idx)
        continue
      }
      const cur = currentLoc(store.doc.nav.panes[idx])
      if (!cur) continue
      const painted = barEls[idx].querySelector('.tt-pane-title-text')?.textContent
      const paintedStar = barEls[idx].querySelector('.tt-pane-fav-btn')?.getAttribute('aria-pressed')
      // The split button's tooltip names the *other* pane's module, so a rename over there repaints this bar too.
      const paintedSplit = barEls[idx].querySelector<HTMLElement>('.tt-pane-split-btn')?.title
      if (
        (painted != null && painted !== titleFor(store.doc, cur, localeNow())) ||
        (paintedStar != null && paintedStar !== String(isFavorite(store.doc, cur))) ||
        (paintedSplit != null && paintedSplit !== splitTitle(idx, localeNow())) ||
        (!notesOnly && (barEls[idx].dataset.crumbs ?? '') !== crumbSignature(store.doc, cur))
      ) renderBar(idx)
    }
  })

  // A nav-only mutation (pane focus, history step, team switch) bumps store.rev
  // without any content change; telling the index so keeps its prepared
  // candidates and backlinks alive across navigation instead of rebuilding
  // them for every team on the next read. Relies on updateNav's contract
  // (core/store.ts): its callback touches doc.nav and nothing searchable.
  const unsubscribeNavAck = store.onMutate((kind) => {
    if (kind === 'nav') searchIndex.acknowledgeNav()
  })

  // A window left open overnight fires no store change, yet the new day turns a
  // due-soon item overdue: the same signature check when the user comes back
  // to the window on another day. dispose() unbinds it.
  const stopDayWatch = watchDayChange(() => {
    const dueSig = dueSignature(dueState(store.doc.nav.activeTeamId))
    for (const idx of [0, 1] as const) {
      if (idx === 1 && !effectiveSplit()) break
      if (barEls[idx].dataset.due !== dueSig) renderBar(idx)
    }
  })

  // The narrow Shell slice every ModuleCtx gets — see SaveStatusApi's doc
  // comment for why this isn't `shell` itself.
  const saveStatus: SaveStatusApi = {
    requestPillAction: () => shell.requestPillAction(),
    subscribeSaveState: (cb) => shell.subscribeSaveState(cb),
  }

  function effectiveSplit(): boolean {
    return layout$.splitVisible()
  }

  function localeNow(): Locale {
    return store.doc.prefs.locale
  }

  // --- persistent DOM skeleton (built once; content mutated in place) ---
  const barEls: [HTMLElement, HTMLElement] = [el('div', { class: 'tt-pane-bar' }), el('div', { class: 'tt-pane-bar' })]
  const bodyEls: [HTMLElement, HTMLElement] = [el('div', { class: 'tt-pane-body' }), el('div', { class: 'tt-pane-body' })]
  // Focus left behind in a pane the user switched away from, with an editor's
  // caret; dropped whenever that pane remounts.
  const paneFocus: [SavedFocus | null, SavedFocus | null] = [null, null]
  // The row, card or box last focused in each visited module, so coming back
  // (history, F-keys) lands where the user left instead of on the first item.
  // In memory only: a place in a list is not worth a document write.
  const itemMemo = new Map<string, string>()
  const locKey = (loc: Loc): string => JSON.stringify([loc.teamId, loc.ref])
  bodyEls.forEach((body, idx) => {
    body.addEventListener('focusin', (e) => {
      const id = (e.target as Element).closest<HTMLElement>('[data-item-id]')?.dataset.itemId
      const loc = currentLoc(store.doc.nav.panes[idx as 0 | 1])
      if (id && loc) itemMemo.set(locKey(loc), id)
    })
  })
  const paneEls: [HTMLElement, HTMLElement] = [
    el('div', { class: 'tt-pane', 'data-pane-idx': '0' }, barEls[0], bodyEls[0]),
    el('div', { class: 'tt-pane', 'data-pane-idx': '1' }, barEls[1], bodyEls[1]),
  ]
  // Capture phase, not bubble: nested handlers (split button, module menu
  // items, ref chips, ...) can themselves change nav.focusedPane and
  // re-render synchronously (e.g. openInPane's focusOther branch). A
  // bubble-phase listener here would run *after* those, silently
  // overwriting whatever they just set back to "whichever pane this click
  // started in" — capture runs top-down before the click ever reaches its
  // target, so this always lands first.
  paneEls[0].addEventListener('click', () => focusPaneOnClick(0), true)
  paneEls[1].addEventListener('click', () => focusPaneOnClick(1), true)

  // Set only while a drag is in flight, so dispose() (see PaneManager.dispose
  // below) can tear down a drag's document-level listeners and pending frame
  // if it runs mid-drag. Without this, the self-removing mousemove/mouseup
  // listeners added below would survive dispose() until the next mouseup
  // anywhere on the page — the same class of leak Tasks 2 and 3 fixed for
  // this object's other listeners.
  let dragCleanup: (() => void) | null = null

  const dividerEl = el('div', { class: 'tt-pane-divider' })
  dividerEl.addEventListener('mousedown', (downEvt) => {
    downEvt.preventDefault()
    // The raw mousemove stream fires far faster than the screen refreshes, and
    // each event did a getBoundingClientRect() read followed by a style write
    // — a forced synchronous layout per event. Coalesce into one write per
    // animation frame instead: store the latest clientX, and let a single
    // pending frame apply whichever position was most recent.
    let pendingX: number | null = null
    let frame: number | null = null

    function applyPending(): void {
      frame = null
      if (pendingX === null) return
      const rect = gridEl.getBoundingClientRect()
      const raw = rect.width > 0 ? ((pendingX - rect.left) / rect.width) * 100 : splitPct
      pendingX = null
      splitPct = Math.min(SPLIT_MAX_PCT, Math.max(SPLIT_MIN_PCT, raw))
      gridEl.style.gridTemplateColumns = `${splitPct}fr 6px ${100 - splitPct}fr`
    }

    function onMove(ev: MouseEvent): void {
      pendingX = ev.clientX
      if (frame === null) frame = requestAnimationFrame(applyPending)
    }
    function unbind(): void {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    function onUp(): void {
      unbind()
      dragCleanup = null
      // Flush whatever the last frame hasn't applied yet, so the divider
      // always lands exactly where the pointer was released.
      if (frame !== null) {
        cancelAnimationFrame(frame)
        applyPending()
      }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    // Only the unbinding is shared with onUp: a normal mouseup flushes the
    // pending frame (the divider lands where the pointer was released), while
    // dispose() mid-drag deliberately drops it — the pane grid is going away.
    dragCleanup = () => {
      unbind()
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
    }
  })

  const gridEl = el('div', { class: 'tt-panes-grid' }, paneEls[0], dividerEl, paneEls[1])

  // No teams yet: the pane shell (bars, borders, split divider) has nothing
  // meaningful to show and just adds visual noise around the CTA — hidden in
  // layout() in favor of this single, screen-centered call to action. Text
  // nodes are re-synced (not rebuilt) in layout() so a locale change picks
  // up the new strings without needing its own wiring here.
  const noTeamsTitleEl = el('p', {})
  const noTeamsBtn = el(
    'button',
    {
      class: 'tt-btn tt-btn-primary',
      type: 'button',
      onclick: () => document.dispatchEvent(new CustomEvent(ADD_TEAM_REQUEST_EVENT)),
    }
  )
  // Below the button, not above it: the button stays the single primary
  // action, and the hint answers the question the empty screen otherwise
  // leaves hanging — what is a team, and what am I about to get?
  const noTeamsHintEl = el('p', { class: 'tt-no-teams-hint' })
  const noTeamsEl = el('div', { class: 'tt-no-teams' }, el('div', { class: 'tt-pane-cta' }, noTeamsTitleEl, noTeamsBtn, noTeamsHintEl))

  shell.panesRoot.innerHTML = ''
  shell.panesRoot.append(gridEl, noTeamsEl)

  // Closes any open module dropdown when clicking outside of it.
  const onDocumentClick = (e: MouseEvent): void => {
    if (!menuOpen[0] && !menuOpen[1]) return
    const target = e.target as HTMLElement
    if (target.closest('.tt-pane-modules-btn') || target.closest('.tt-pane-menu')) return
    closeMenu(0)
    closeMenu(1)
    renderBar(0)
    renderBar(1)
  }
  document.addEventListener('click', onDocumentClick)

  function focusPaneOnClick(idx: 0 | 1): void {
    if (store.doc.nav.focusedPane === idx) return
    store.updateNav((d) => {
      d.nav.focusedPane = idx
    })
    layout()
  }

  function layout(): void {
    const nav = store.doc.nav
    const lc = localeNow()
    const hasTeams = store.doc.teams.length > 0
    gridEl.style.display = hasTeams ? '' : 'none'
    noTeamsEl.style.display = hasTeams ? 'none' : ''
    if (!hasTeams) {
      noTeamsTitleEl.textContent = t(lc, 'empty_no_teams_title')
      noTeamsBtn.replaceChildren(icon('plus', 14), t(lc, 'empty_no_teams_btn'))
      noTeamsHintEl.textContent = t(lc, 'empty_no_teams_hint')
    }
    const split = effectiveSplit()
    gridEl.dataset.split = String(split)
    paneEls[1].style.display = split ? '' : 'none'
    dividerEl.style.display = split ? '' : 'none'
    // fr, not %: the two flexible columns plus the fixed 6px divider must
    // share exactly 100% of the grid's width. Percent columns don't account
    // for a sibling fixed-width column at all — splitPct% + 6px + (100 -
    // splitPct)% always summed to 100% *plus* 6px, overflowing the container
    // by the divider's width and forcing a horizontal scrollbar. fr columns
    // share whatever space is left *after* fixed-width columns are
    // subtracted, so the total is always exactly 100%.
    gridEl.style.gridTemplateColumns = split ? `${splitPct}fr 6px ${100 - splitPct}fr` : '1fr'
    paneEls[0].classList.toggle('focused', nav.focusedPane === 0)
    paneEls[1].classList.toggle('focused', nav.focusedPane === 1)
  }

  function goHistory(idx: 0 | 1, dir: -1 | 1): void {
    if (!layout$.stepHistory(idx, dir)) return
    renderAll()
  }

  function historyEntryLabel(loc: Loc): string {
    return titleFor(store.doc, loc, localeNow())
  }

  /** Tooltip for ◀/▶: names where the click lands (when reachable), the hotkey, and the right-click hint. */
  function historyBtnTitle(dir: -1 | 1, target: Loc | null): string {
    const lc = localeNow()
    const hotkey = dir === -1 ? 'Alt+Shift+←' : 'Alt+Shift+→'
    const base = target
      ? t(lc, dir === -1 ? 'pane_back_to_title' : 'pane_forward_to_title', { dest: historyEntryLabel(target) })
      : t(lc, dir === -1 ? 'pane_back_title' : 'pane_forward_title')
    return `${base} (${hotkey})
${t(lc, 'pane_history_hint')}`
  }

  /** The pane's reachable history as a click-to-jump list (newest first, current entry ticked), anchored under `anchor`. */
  function openHistoryMenu(idx: 0 | 1, anchor: HTMLElement): void {
    const nav = store.doc.nav
    const entries = reachableHistory(nav.panes[idx], currentLoc(nav.panes[otherPaneIdx(idx)]), nav.activeTeamId, resolveLoc)
    if (entries.length < 2) return
    const items: ContextMenuItem[] = entries.map((e) => ({
      label: historyEntryLabel(e.loc),
      icon: kindIcon(e.loc.ref.kind),
      checked: e.current,
      onClick: () => {
        if (layout$.jumpToIndex(idx, e.index)) renderAll()
      },
    }))
    const rect = anchor.getBoundingClientRect()
    showContextMenu(rect.left, rect.bottom + 2, items, { selectedIndex: entries.findIndex((e) => e.current) })
  }

  /** Right-click, or press-and-hold, on a ◀/▶ button opens the history list; the click that ends a hold is swallowed. */
  function bindHistoryMenu(btn: HTMLButtonElement, idx: 0 | 1): void {
    let timer: ReturnType<typeof setTimeout> | null = null
    let held = false
    const cancel = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      cancel()
      openHistoryMenu(idx, btn)
    })
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      held = false
      cancel()
      timer = setTimeout(() => {
        timer = null
        held = true
        openHistoryMenu(idx, btn)
      }, HISTORY_LONG_PRESS_MS)
    })
    btn.addEventListener('pointerup', cancel)
    btn.addEventListener('pointerleave', cancel)
    btn.addEventListener('pointercancel', cancel)
    btn.addEventListener(
      'click',
      (e) => {
        if (!held) return
        held = false
        e.stopImmediatePropagation()
      },
      true
    )
  }

  function openInPane(idx: 0 | 1, rawTarget: Loc, opts?: { force?: boolean; flashTitle?: boolean; keepFocus?: boolean }): void {
    clearSearchHighlight()
    // Resolve a stale note ref (deleted note, folder) up front, so every check below judges the loc that will
    // actually be shown: a stale ref to Mei's page next to a pane already on Mei's Main must hit the same-note
    // block and openLoc's dedupe exactly as opening Main directly would. renderBody still resolves too, for
    // history steps and renderAll, which never pass through here.
    const target = resolveNoteLoc(store.doc, rawTarget)
    const nav = store.doc.nav
    const otherIdx = otherPaneIdx(idx)
    // The "same module open in both panes" conflict only makes sense while
    // both panes are actually visible. Unsplit, the other pane is hidden but
    // still holds a stashed current Loc — without this, opening a module
    // here that happens to match that stashed Loc would silently refuse
    // (focusOther) and hand focus to a pane the user can't even see.
    // "Visible" is the effective split, not the persisted `nav.split`: a window
    // too narrow for two panes hides pane 1 just the same while `nav.split`
    // stays true.
    const visibleSplit = effectiveSplit()
    //
    // `force` skips this guard entirely. It's for programmatic per-pane
    // resyncs (team switch, first-visit default layout) that restore each
    // pane's own independently-remembered Loc for the newly active team —
    // not a live user action picking a module. Applying the duplicate-guard
    // there would silently drop one pane's write whenever the two remembered
    // Locs happen to share a kind, leaving that pane stuck on the previous
    // team while the other one switches — exactly the "mixed teams across
    // panes" bug this is guarding against.
    const otherRaw = visibleSplit && !opts?.force ? currentLoc(nav.panes[otherIdx]) : null
    // The other pane's entry is resolved too: it may still name a note deleted since, and shows its owner's Main.
    const other = otherRaw && resolveLoc(otherRaw)
    const result = openLoc(nav.panes[idx], target, other)
    if (result.type === 'focusOther') {
      store.updateNav((d) => {
        d.nav.focusedPane = otherIdx
      })
      toast(t(localeNow(), 'toast_focus_other'))
      // Neither pane's Loc changed here — only which one is focused — so
      // there is nothing for either body to pick up; remounting either would
      // only destroy in-pane state (an expanded follow-up row, a caret, ...)
      // for no visible benefit. renderAll([]) still refreshes both bars
      // (focus highlighting, back/forward state).
      renderAll([])
      return
    }
    // Pane 1 (not "whichever pane isn't idx") is the one CSS actually hides
    // while unsplit — layout() never hides pane 0. So only a write that just
    // landed on the *visible* pane (idx 0) can leave the hidden pane 1
    // showing a stale duplicate; a write into pane 1 itself doesn't touch
    // what's on screen and needs no cleanup.
    if (!visibleSplit && idx === 0) {
      const hiddenPane = nav.panes[1]
      const hiddenCur = currentLoc(hiddenPane)
      if (hiddenCur && locsConflict(target, resolveLoc(hiddenCur))) {
        const stepped = navigateHistory(hiddenPane, -1, null, hiddenCur.teamId, resolveLoc)
        store.updateNav((d) => {
          d.nav.panes[1] = stepped ?? { history: hiddenPane.history, index: -1 }
        })
      }
    }
    store.updateNav((d) => {
      d.nav.panes[idx] = result.pane
      if (!opts?.keepFocus) d.nav.focusedPane = idx
    })
    // Real navigation into pane 0 — see core/pane-layout.ts.
    if (idx === 0) layout$.noteRealNavigation(0)
    if (opts?.flashTitle) pendingTitleFlash[idx] = true
    // Only `idx` actually navigated — the other pane's Loc, and so its
    // mounted module instance, is untouched. Remounting it too (the old
    // unconditional renderAll()) tore down and rebuilt that instance from
    // scratch on every navigation anywhere, silently collapsing an expanded
    // milestone/risk follow-up row, dropping an in-progress edit's caret,
    // etc. in whichever pane the user *wasn't* navigating — e.g. clicking an
    // @mention chip inside an expanded risk row to open its target in the
    // other pane used to collapse that very row out from under the click.
    renderAll([idx])
  }

  /**
   * Alt+Left/Right: moves the user between panes without touching either body.
   * A remount here (as openInPane's comment explains) would reset an editor's
   * caret and its undo stack and collapse expanded rows just for looking at the
   * other pane, so only the bars repaint, and DOM focus moves by hand: back to
   * where it was when that pane was left, else to what the module focuses on mount.
   */
  function switchPane(to: 0 | 1): void {
    const from = otherPaneIdx(to)
    const leaving = bodyEls[from].contains(document.activeElement) ? saveFocus() : null
    if (!setFocusedPane(store, to)) return
    if (leaving) paneFocus[from] = leaving
    renderAll([])
    focusPaneContent(to)
  }

  function focusPaneContent(idx: 0 | 1): void {
    if (paneFocus[idx]?.restore()) return
    const body = bodyEls[idx]
    const loc = currentLoc(store.doc.nav.panes[idx])
    const remembered = loc ? itemMemo.get(locKey(loc)) : undefined
    const row = remembered ? body.querySelector<HTMLElement>(`[data-item-id="${remembered}"][tabindex]`) : null
    ;(row ?? body.querySelector<HTMLElement>(PANE_DEFAULT_FOCUS))?.focus()
  }

  function openBothPanes(target0: Loc, target1: Loc, focusedPane: 0 | 1): void {
    clearSearchHighlight()
    // otherCurrent=null means locsConflict() is never true (see its own
    // `if (b === null) return false` guard), so 'focusOther' is unreachable
    // here — matches openInPane's own `force: true` semantics.
    // Resolved first, as in openInPane, so openLoc's dedupe sees what will be shown.
    const result0 = openLoc(store.doc.nav.panes[0], resolveNoteLoc(store.doc, target0), null)
    const result1 = openLoc(store.doc.nav.panes[1], resolveNoteLoc(store.doc, target1), null)
    if (result0.type !== 'opened' || result1.type !== 'opened') return
    store.updateNav((d) => {
      d.nav.panes[0] = result0.pane
      d.nav.panes[1] = result1.pane
      d.nav.focusedPane = focusedPane
    })
    // Always a real (programmatic) navigation into pane 0 — see
    // core/pane-layout.ts.
    layout$.invalidateStash()
    renderAll()
  }

  function openInFocused(target: Loc): void {
    openInPane(store.doc.nav.focusedPane, target)
  }

  function openInSecondaryPane(fromIdx: 0 | 1, rawTarget: Loc): 0 | 1 {
    const target = resolveNoteLoc(store.doc, rawTarget) // see openInPane: judge the loc that will be shown
    const sourceLoc = currentLoc(store.doc.nav.panes[fromIdx])
    if (sourceLoc && locsConflict(target, resolveLoc(sourceLoc))) {
      openInPane(fromIdx, target)
      return fromIdx
    }
    if (!effectiveSplit()) {
      store.updateNav((d) => {
        d.nav.split = true
        if (d.nav.activeTeamId) d.nav.teamSplit[d.nav.activeTeamId] = true
      })
      layout$.showSplit()
    }
    const toIdx = otherPaneIdx(fromIdx)
    openInPane(toIdx, target)
    return toIdx
  }

  /**
   * Toggles against the *effective* (visible) split state, not the raw
   * persisted `nav.split` — when the responsive layout (responsive.ts) has
   * force-hidden the split view because the panes area is narrow, clicking this
   * button means "show it anyway" and must also clear that transient
   * override, or the click would appear to do nothing. See
   * PaneManager.setSplitSpaceConstrained. The un-split stash (pulling pane
   * 1's content into pane 0, and restoring it on re-split) lives in
   * core/pane-layout.ts — see `layout$.applyToggleSplit`.
   */
  function toggleSplit(): void {
    const wasVisible = effectiveSplit()
    layout$.applyToggleSplit(wasVisible)
    renderAll()
  }

  function setSplitSpaceConstrained(hidden: boolean): void {
    if (layout$.isSpaceHidden() === hidden) return
    const navChanged = layout$.setSpaceHidden(hidden)
    // Un-hiding makes pane 1 visible again; it was skipped by renderAll()
    // for as long as it was hidden, so its content needs a real render now.
    // Hiding only re-lays-out, unless narrowing pulled pane 1's content into
    // pane 0 (the pane in use stays in view) — then pane 0 needs a real render too.
    if (!hidden || navChanged) renderAll()
    else layout()
  }

  function openMenu(idx: 0 | 1): void {
    const other = otherPaneIdx(idx)
    if (menuOpen[other]) {
      closeMenu(other)
      renderBar(other)
    }
    const cur = currentLoc(store.doc.nav.panes[idx])
    const rows = paneMenuItems()
    const foundIdx = cur ? rows.findIndex((r) => r.kind === cur.ref.kind) : -1
    menuSelected[idx] = foundIdx === -1 ? 0 : foundIdx
    menuOpen[idx] = true
    document.addEventListener('keydown', idx === 0 ? onMenuKeydown0 : onMenuKeydown1, true)
  }

  function closeMenu(idx: 0 | 1): void {
    if (!menuOpen[idx]) return
    menuOpen[idx] = false
    // Detach directly (mirrors sidebar.ts's closeTeamSwitcher's switcherEl.remove())
    // rather than relying on a follow-up renderBar() to wipe it via innerHTML —
    // dispose() below calls closeMenu() with no renderBar() afterward, so the
    // menu must be self-removing or it would linger in the torn-down bar.
    menuListEls[idx]?.remove()
    menuListEls[idx] = null
    document.removeEventListener('keydown', idx === 0 ? onMenuKeydown0 : onMenuKeydown1, true)
  }

  function toggleMenu(idx: 0 | 1): void {
    if (menuOpen[idx]) closeMenu(idx)
    else openMenu(idx)
    renderBar(idx)
  }

  function makeMenuKeydownHandler(idx: 0 | 1): (e: KeyboardEvent) => void {
    return (e: KeyboardEvent): void => {
      // This dropdown can still be open (and this capturing listener still
      // attached) if a modal opens on top of it without the two ever having
      // a chance to interact — e.g. an async save-conflict error modal
      // popping up while the menu is open. Without this guard, Enter here
      // would navigate the pane behind the modal instead of being consumed
      // by the modal's own keydown handling.
      if (blockedByModal()) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const count = paneMenuItems().length
        menuSelected[idx] = clampMove(menuSelected[idx], e.key === 'ArrowDown' ? 1 : -1, count)
        paintSelection(menuListEls[idx], '.tt-pane-menu-item', menuSelected[idx])
        return
      }
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault()
        menuSelected[idx] = e.key === 'Home' ? 0 : paneMenuItems().length - 1
        paintSelection(menuListEls[idx], '.tt-pane-menu-item', menuSelected[idx])
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const teamId = store.doc.nav.activeTeamId
        const row = paneMenuItems()[menuSelected[idx]]
        if (!teamId || !row) return
        closeMenu(idx)
        openInPane(idx, { teamId, ref: row.ref })
        return
      }
      // 1..7 picks that row outright; a letter jumps to the next row whose
      // label starts with it (repeat presses cycle). Modified keys stay free
      // for the global hotkeys.
      if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
        const rows = paneMenuItems()
        const digit = Number(e.key)
        if (Number.isInteger(digit) && digit >= 1 && digit <= rows.length) {
          e.preventDefault()
          const teamId = store.doc.nav.activeTeamId
          const row = rows[digit - 1]
          if (!teamId || !row) return
          closeMenu(idx)
          openInPane(idx, { teamId, ref: row.ref })
          return
        }
        const lc = localeNow()
        const letter = e.key.toLocaleLowerCase(lc)
        for (let step = 1; step <= rows.length; step++) {
          const i = (menuSelected[idx] + step) % rows.length
          if (t(lc, rows[i]!.labelKey).toLocaleLowerCase(lc).startsWith(letter)) {
            e.preventDefault()
            menuSelected[idx] = i
            paintSelection(menuListEls[idx], '.tt-pane-menu-item', i)
            return
          }
        }
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeMenu(idx)
        renderBar(idx)
      }
    }
  }
  const onMenuKeydown0 = makeMenuKeydownHandler(0)
  const onMenuKeydown1 = makeMenuKeydownHandler(1)

  function buildMenu(idx: 0 | 1, teamId: string, due: DueState): HTMLElement {
    const lc = localeNow()

    function pick(ref: ModuleRef): void {
      closeMenu(idx)
      openInPane(idx, { teamId, ref })
    }

    const curKind = currentLoc(store.doc.nav.panes[idx])?.ref.kind
    const itemBtns = paneMenuItems().map((row, i) => {
      const counts = due.get(row.kind)
      const dueLabel = counts ? `${t(lc, row.labelKey)} · ${dueText(lc, counts)}` : null
      return el(
        'button',
        {
          type: 'button',
          ...(dueLabel !== null ? { title: dueLabel, 'aria-label': dueLabel } : {}),
          ...(row.kind === curKind ? { 'aria-current': 'true' } : {}),
          ...selectableRowProps({
            class: 'tt-pane-menu-item',
            selected: i === menuSelected[idx],
            onCommit: () => pick(row.ref),
            onHover: () => {
              menuSelected[idx] = i
              paintSelection(menuListEls[idx], '.tt-pane-menu-item', menuSelected[idx])
            },
          }),
        },
        el('span', { class: 'tt-pane-menu-check' }, row.kind === curKind ? '✓' : ''),
        kindIconWithDue(row.kind, counts),
        el('span', { class: 'tt-pane-menu-label' }, t(lc, row.labelKey)),
        el('span', { class: 'tt-pane-menu-hotkey' }, moduleFKey(i))
      )
    })

    const listEl = el('div', { class: 'tt-pane-menu' }, ...itemBtns)
    menuListEls[idx] = listEl
    return listEl
  }

  /** Opens a print-only window with a clone of the pane's current module content — whatever it is (note editor, risks table, people tree, ...) — plus a clone of the app's own stylesheet (see PRINT_CSS) and a small discreet header identifying the team/module/detail being printed. Content is inserted via appendChild(cloneNode), never through document.write, matching src/ui/editor.ts's prior print implementation this replaces. */
  function printPane(idx: 0 | 1): void {
    const lc = localeNow()
    const cur = currentLoc(store.doc.nav.panes[idx])
    if (!cur) return
    const team = docFindTeam(store.doc, cur.teamId)

    const w = window.open('', '_blank')
    if (!w) return
    w.document.write('<!doctype html><html><head><title>Team Tracker</title></head><body></body></html>')
    w.document.close()

    const appStyle = document.querySelector('style')
    if (appStyle) w.document.head.appendChild(appStyle.cloneNode(true))
    const printStyle = w.document.createElement('style')
    printStyle.textContent = PRINT_CSS
    w.document.head.appendChild(printStyle)

    const header = w.document.createElement('div')
    header.className = 'tt-print-header'
    header.textContent = [t(lc, 'app_name'), team?.name, titleFor(store.doc, cur, lc)].filter(Boolean).join(' · ')

    const content = w.document.createElement('div')
    content.className = 'tt-print-content'
    const clone = bodyEls[idx].cloneNode(true) as HTMLElement
    // cloneNode copies an <input>'s typed value but not a <select>'s current
    // choice: the clone falls back to each select's first option, so every
    // printed risk read chance 1 / impact 1 / "Mitigate". Copy the choice across
    // (same tree, so the two lists line up one to one).
    const liveSelects = bodyEls[idx].querySelectorAll('select')
    clone.querySelectorAll('select').forEach((s, i) => {
      s.selectedIndex = liveSelects[i]?.selectedIndex ?? s.selectedIndex
    })
    content.appendChild(clone)

    w.document.body.append(header, content)
    w.focus()
    w.print()
  }

  /**
   * The module tabs: the same seven rows as the dropdown, laid out as a strip.
   * Both live in the bar and CSS shows one — the bar is a size container, so
   * a pane wide enough for the strip gets tabs (full names, then icon-only
   * with the current one named) and a narrow one — split or not — keeps the
   * dropdown. Nothing here measures, which is also why jsdom sees both.
   *
   * The current tab carries the pane's full title (a daily note's date, which
   * the title flash also draws attention to). A pane on a person has no tab of
   * its own: the person gets a non-clickable current tab right after the
   * module its group came from (Stakeholders or Members), which stays marked
   * as the trail leading to it. So does General notes for the team's notes,
   * Team notes included. That current tab is a breadcrumb (buildCrumbs).
   * Roving tabindex: one Tab stop per strip, arrows move within it, the
   * breadcrumb's step buttons included.
   * A module with something due wears a dot on its icon, the current tab too.
   */
  function buildTabs(idx: 0 | 1, teamId: string | null, cur: Loc | null, flashTitle: boolean, due: DueState): HTMLElement {
    const lc = localeNow()
    const rows = paneMenuItems()
    const curKind = cur?.ref.kind
    const crumbs = teamId === null ? null : crumbsFor(store.doc, cur)
    // A person belongs to the module its group came from, the team's notes (Team notes too) to General notes: that
    // tab stays lit (as the trail) and the breadcrumb sits right after it.
    const parentKind = cur?.ref.kind === 'person' ? cur.ref.group : crumbs?.kind === 'general' ? 'general' : null
    const activeKind = parentKind === null ? curKind : null
    const focusKind = parentKind ?? curKind
    const hasFocus = rows.some((row) => row.kind === focusKind)
    const currentTitle = cur ? titleFor(store.doc, cur, lc) : ''
    const labelEl = (text: string, flash: boolean): HTMLElement =>
      el('span', { class: flash ? 'tt-pane-tab-label tt-pane-title-flash' : 'tt-pane-tab-label' }, text)

    const tabs: HTMLElement[] = rows.map((row, i) => {
      const active = row.kind === activeKind
      // Already showing what the tab opens: the active tab, or General notes' trail tab on Team notes.
      const here = active || (cur !== null && teamId !== null && sameLoc({ teamId, ref: row.ref }, cur))
      const label = t(lc, row.labelKey)
      const text = active ? currentTitle : label
      const counts = due.get(row.kind)
      const dueSuffix = counts ? ` · ${dueText(lc, counts)}` : ''
      return el(
        'button',
        {
          type: 'button',
          class: 'tt-pane-tab' + (active ? ' active' : '') + (row.kind === parentKind ? ' trail' : ''),
          title: `${label} (${moduleFKey(i)})${dueSuffix}`,
          'aria-label': text + dueSuffix,
          'aria-keyshortcuts': moduleFKey(i),
          ...(active ? { 'aria-current': 'true' } : {}),
          tabindex: row.kind === focusKind || (!hasFocus && i === 0) ? '0' : '-1',
          disabled: teamId === null,
          onclick: (e: Event) => {
            if (!teamId) return
            // The way back in after an editor's Escape. A remount would lose its caret and undo.
            if (here && (e as MouseEvent).detail === 0) { focusPaneContent(idx); return }
            openInPane(idx, { teamId, ref: row.ref })
            // The bar is rebuilt by the navigation; a keyboard activation keeps its place: the strip's one Tab stop,
            // the new active tab, or the trail tab when it leads to a breadcrumb (General notes on Team notes).
            if ((e as MouseEvent).detail === 0) barEls[idx].querySelector<HTMLElement>('.tt-pane-tab[tabindex="0"]')?.focus()
          },
        },
        kindIconWithDue(row.kind, counts),
        labelEl(text, active && flashTitle),
        // The key hint is drawn by CSS (attr(data-key)), not a text node: it is decoration beside the name (the shortcut
        // itself is aria-keyshortcuts), and as text it read as part of the tab's visible label ("General notesF2").
        el('span', { class: 'tt-pane-tab-key', 'aria-hidden': 'true', 'data-key': moduleFKey(i) })
      )
    })
    if (cur && parentKind !== null) {
      const child = crumbs
        ? buildCrumbs(idx, crumbs, currentTitle, labelEl, flashTitle)
        // A person not (or no longer) found: their pane's title alone, as before there were note steps.
        : el(
          'span',
          { class: 'tt-pane-tab active child', 'aria-current': 'true', title: currentTitle },
          crumbSep(), kindIcon('person'), labelEl(currentTitle, flashTitle)
        )
      tabs.splice(rows.findIndex((row) => row.kind === parentKind) + 1, 0, child)
    }

    const strip = el('div', { class: 'tt-pane-tabs', role: 'group', 'aria-label': t(lc, 'pane_modules_title') }, ...tabs)
    strip.addEventListener('keydown', (e) => {
      const key = (e as KeyboardEvent).key
      if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return
      const buttons = Array.from(strip.querySelectorAll<HTMLButtonElement>('button.tt-pane-tab:not(:disabled), button.tt-pane-crumb:not(:disabled)'))
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (at === -1) return
      e.preventDefault()
      // The breadcrumb holds both its full and its folded steps and CSS shows one (buildCrumbs); a hidden
      // button refuses focus, so the walk goes on past it to the next one that takes it.
      const dir = key === 'ArrowRight' || key === 'End' ? 1 : -1
      let i = key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : at + dir
      const step = key === 'Home' ? 1 : key === 'End' ? -1 : dir
      for (; i >= 0 && i < buttons.length && i !== at; i += step) {
        buttons[i]!.focus()
        if (document.activeElement === buttons[i]) return
      }
    })
    return strip
  }

  /** The › between breadcrumb steps: decoration, the steps' own names carry the path. */
  function crumbSep(): HTMLElement {
    const sep = icon('chevRight', 12)
    sep.classList.add('tt-pane-crumb-sep')
    return sep
  }

  /** A menu's anchor below the step that opened it. */
  function belowOf(btn: HTMLElement): { x: number; y: number } {
    const rect = btn.getBoundingClientRect()
    return { x: rect.left, y: rect.bottom + 2 }
  }

  /** Opens `loc` from a breadcrumb step or menu; the note already open is only focused (a remount would drop its caret and undo). */
  function openFromCrumb(idx: 0 | 1, loc: Loc): void {
    if (sameLoc(loc, currentLoc(store.doc.nav.panes[idx]))) { focusPaneContent(idx); return }
    openInPane(idx, loc)
  }

  /**
   * The current tab of a person or team-note pane, as breadcrumb steps after the trail tab:
   * - person: `› Ana ▾` on Main; `› Ana › 1:1 prep › Q1 ▾` on another note, where the name opens Main;
   * - team note: `› Projects › Ingress › Kickoff ▾`.
   * Each folder step, a person's or the team's alike, opens a menu of its contents (openFolderMenu). The breadcrumb
   * only navigates or creates: the ▾ (lastStepMenu) switches between the note's siblings. With two folders or
   * more, a folded form of the folder steps is built too (`… › Ingress`, the `…` a menu of the hidden ones)
   * and CSS shows one of the two by the bar's width, as it does tabs/dropdown: nothing measures, so jsdom
   * sees both. Step buttons are tabindex -1: the strip's arrows reach them, its one Tab stop stays the trail tab.
   */
  function buildCrumbs(
    idx: 0 | 1, crumbs: Crumbs, currentTitle: string,
    labelEl: (text: string, flash: boolean) => HTMLElement, flashTitle: boolean
  ): HTMLElement {
    const lc = localeNow()
    const step = (cls: string, text: string, title: string, onclick: (btn: HTMLButtonElement, e: MouseEvent) => void, menu = false): HTMLButtonElement => {
      const btn: HTMLButtonElement = el('button', {
        type: 'button', class: `tt-pane-crumb ${cls}`, tabindex: '-1', title,
        ...(menu ? { 'aria-haspopup': 'menu' } : {}),
        onclick: (e: Event) => onclick(btn, e as MouseEvent),
      }, text)
      return btn
    }
    const last = (text: string): HTMLElement => {
      const label = labelEl(text, flashTitle)
      label.classList.add('tt-pane-crumb-current')
      return label
    }
    const menuBtn = iconButton({
      bare: true, class: 'tt-pane-crumb tt-pane-crumb-menu', title: t(lc, 'notes_switch_title'), icon: 'chevDown', size: 12, tabindex: '-1',
      onclick: () => {
        // Built from the store at click time, never from `crumbs`: the bar is repainted only when what it
        // paints changes, and a delete's Undo (core/undo-delete.ts) or a replaced document swaps in new team
        // objects without that, so the ones captured when the bar was built can be stale copies.
        const fresh = crumbsFor(store.doc, currentLoc(store.doc.nav.panes[idx]))
        if (!fresh) return
        const { x, y } = belowOf(menuBtn)
        showContextMenu(x, y, lastStepMenu(idx, fresh))
      },
    })
    menuBtn.setAttribute('aria-haspopup', 'menu')

    // One folder-step builder for both owners: a step per folder, its menu read from the store when it opens.
    const { folders, owner } = crumbs
    const folderStep = (f: NoteNode): HTMLButtonElement =>
      step('tt-pane-crumb-folder', f.title, `${f.title} · ${t(lc, 'notes_folder_menu_title')}`, (btn) => {
        const { x, y } = belowOf(btn)
        openFolderMenu(idx, owner, f.id, x, y)
      }, true)
    const steps = (list: readonly NoteNode[]): HTMLElement[] => list.flatMap((f) => [folderStep(f), crumbSep()])
    const folderParts = (): HTMLElement[] => {
      if (folders.length === 0) return []
      if (folders.length === 1) return [el('span', { class: 'tt-pane-crumbs-steps' }, ...steps(folders))]
      const hidden = folders.slice(0, -1)
      const path = hidden.map((f) => f.title).join(' › ')
      const ellipsis = step('tt-pane-crumb-ellipsis', '…', path, (btn) => {
        const { x, y } = belowOf(btn)
        showContextMenu(x, y, hidden.map((f): ContextMenuItem => ({
          label: f.title, icon: icon('folder'), onClick: () => openFolderMenu(idx, owner, f.id, x, y),
        })))
      }, true)
      ellipsis.setAttribute('aria-label', path)
      return [
        el('span', { class: 'tt-pane-crumbs-steps tt-pane-crumbs-full' }, ...steps(folders)),
        el('span', { class: 'tt-pane-crumbs-steps tt-pane-crumbs-folded' }, ellipsis, crumbSep(), ...steps(folders.slice(-1))),
      ]
    }

    // One path for both owners: a person's own step (their name, opening Main) when on another note, then the
    // folder steps, then the last step — the open note, or the fixed note: the person's name, or Team notes.
    const { note } = crumbs
    const parts: (HTMLElement | null)[] = [crumbSep()]
    if (crumbs.kind === 'person') {
      const { person } = crumbs
      parts.push(kindIcon('person'))
      if (note) {
        parts.push(step('tt-pane-crumb-person', person.name, `${person.name} · ${t(lc, 'notes_person_main')}`, (_btn, e) => {
          openFromCrumb(idx, noteLoc(owner))
          // The bar is rebuilt by the navigation; a keyboard activation stays in the strip, on the new last step.
          if (e.detail === 0) barEls[idx].querySelector<HTMLElement>('.tt-pane-crumb-menu')?.focus()
        }), crumbSep())
      }
    }
    const fixedTitle = crumbs.kind === 'person' ? crumbs.person.name : t(lc, 'notes_team_main')
    parts.push(...folderParts(), last(note ? note.title : fixedTitle), menuBtn)
    return el('div', { class: 'tt-pane-tab active child tt-pane-crumbs', 'aria-current': 'true', title: currentTitle }, ...parts)
  }

  /**
   * A folder step's menu, for a person's folder and a team's alike: the folder's sub-folders, then its notes, each in
   * their manual order (NoteTree.children). A sub-folder shows its own contents in the same place, a note opens.
   * Then "Show in list" asks the notes module in this pane to reveal the folder in its side list
   * (REVEAL_NOTE_FOLDER_EVENT), and "New note here" asks it to create a note in the folder (NEW_NOTE_EVENT, its
   * name dialog first) — the breadcrumb's one way to create, so a collapsed side list never blocks it. Read from
   * the store when opened, so it is never staler than the click.
   */
  function openFolderMenu(idx: 0 | 1, owner: NoteOwner, folderId: string, x: number, y: number): void {
    const team = docFindTeam(store.doc, owner.teamId)
    if (!team) return
    const lc = localeNow()
    const kids = ownerTree(team, owner).children(folderId)
    const items: ContextMenuItem[] = [
      ...kids.filter((n) => n.kind === 'folder').map((f): ContextMenuItem => ({
        label: f.title, icon: icon('folder'), onClick: () => openFolderMenu(idx, owner, f.id, x, y),
      })),
      ...kids.filter((n) => n.kind !== 'folder').map((n): ContextMenuItem => ({
        label: n.title, icon: icon('note'), onClick: () => openFromCrumb(idx, noteLoc(owner, n.id)),
      })),
      {
        label: t(lc, 'notes_reveal_in_list'), icon: icon('list'),
        onClick: () => bodyEls[idx].dispatchEvent(new CustomEvent(REVEAL_NOTE_FOLDER_EVENT, { detail: { folderId } })),
      },
      {
        label: t(lc, 'notes_new_note_here'), icon: icon('fileAdd'),
        onClick: () => bodyEls[idx].dispatchEvent(new CustomEvent<NewNoteDetail>(NEW_NOTE_EVENT, { detail: { parentId: folderId } })),
      },
    ]
    showContextMenu(x, y, items)
  }

  /**
   * The ▾ menu of the breadcrumb's last step: only the notes at the open note's level (its folder's notes, or the
   * owner's top-level notes after Main / Team notes, never a folder), the current one checked. Nothing else: the
   * breadcrumb navigates or creates only, so a note's own actions (Duplicate, Copy to…, Move to…, Rename, Delete)
   * live in the side list alone, and creating goes through a folder step's "New note here" (or the list, Alt+N).
   * On Main / Team notes it is the top level's list, the fixed note checked.
   */
  function lastStepMenu(idx: 0 | 1, crumbs: Crumbs): ContextMenuItem[] {
    const lc = localeNow()
    const { owner, tree } = crumbs
    const openId = crumbs.note?.id
    const parentId = crumbs.folders.at(-1)?.id ?? null
    const noteItem = (label: string, checked: boolean, loc: Loc): ContextMenuItem =>
      ({ label, icon: icon('note'), checked, onClick: () => openFromCrumb(idx, loc) })
    const main = t(lc, owner.kind === 'person' ? 'notes_person_main' : 'notes_team_main')
    return [
      ...(parentId === null ? [noteItem(main, openId === undefined, noteLoc(owner))] : []),
      ...tree.children(parentId).filter((n) => n.kind !== 'folder').map((n) => noteItem(n.title, n.id === openId, noteLoc(owner, n.id))),
    ]
  }

  /**
   * The split button's tooltip in pane `idx`'s bar: what a click does, naming
   * the module it opens or closes. A click anywhere in a pane focuses it first
   * (the capture listener on paneEls), and un-splitting keeps the focused
   * pane, so in split view each bar's button keeps its own pane and closes the
   * other. Alt+↑ is named only in single view: in split view it acts on the
   * focused pane, which need not be this bar's (and a focus change repaints no
   * bar, so a focus-dependent title would go stale).
   */
  function splitTitle(idx: 0 | 1, lc: Locale): string {
    const panes = store.doc.nav.panes
    if (!effectiveSplit()) {
      const right = currentLoc(panes[1])
      const open = right ? t(lc, 'pane_split_open_title', { module: titleFor(store.doc, right, lc) }) : t(lc, 'pane_split_open_empty_title')
      return `${open} (Alt+↑)`
    }
    const other = currentLoc(panes[otherPaneIdx(idx)])
    const module = other ? titleFor(store.doc, other, lc) : t(lc, 'pane_empty')
    return t(lc, idx === 0 ? 'pane_split_close_right_title' : 'pane_split_close_left_title', { module })
  }

  function renderBar(idx: 0 | 1): void {
    const barEl = barEls[idx]
    barEl.innerHTML = ''
    const lc = localeNow()
    const nav = store.doc.nav
    const pane = nav.panes[idx]
    const other = currentLoc(nav.panes[otherPaneIdx(idx)])
    const cur = currentLoc(pane)
    const backPane = navigateHistory(pane, -1, other, nav.activeTeamId, resolveLoc)
    const fwdPane = navigateHistory(pane, 1, other, nav.activeTeamId, resolveLoc)
    const canBack = backPane !== null
    const canFwd = fwdPane !== null
    const backTarget = backPane ? (backPane.history[backPane.index] ?? null) : null
    const fwdTarget = fwdPane ? (fwdPane.history[fwdPane.index] ?? null) : null
    const canLatest = latestReachableIndex(pane, other, nav.activeTeamId, resolveLoc) !== -1

    // Consume the one-shot flash flag (set by openInPane's `flashTitle` opt).
    const flashTitle = pendingTitleFlash[idx]
    pendingTitleFlash[idx] = false

    const backBtn = iconButton({
      class: 'tt-pane-nav-btn tt-pane-back-btn',
      title: historyBtnTitle(-1, backTarget),
      icon: 'back',
      disabled: !canBack,
      onclick: () => goHistory(idx, -1),
    })
    const fwdBtn = iconButton({
      class: 'tt-pane-nav-btn tt-pane-fwd-btn',
      title: historyBtnTitle(1, fwdTarget),
      icon: 'next',
      disabled: !canFwd,
      onclick: () => goHistory(idx, 1),
    })
    bindHistoryMenu(backBtn, idx)
    bindHistoryMenu(fwdBtn, idx)
    // Only while the pane sits in the past of its own history — the same jump
    // Alt+Shift+↑ does, made clickable.
    const latestBtn = canLatest
      ? iconButton({
        class: 'tt-pane-nav-btn tt-pane-latest-btn',
        title: `${t(lc, 'pane_latest_title')} (Alt+Shift+↑)`,
        icon: 'latest',
        onclick: () => {
          if (layout$.jumpToLatest(idx)) renderAll()
        },
      })
      : null
    const teamId = nav.activeTeamId
    const due = dueState(teamId)
    barEl.dataset.due = dueSignature(due)
    barEl.dataset.crumbs = crumbSignature(store.doc, cur)
    // Dots sit only on the module that has the due items. The closed dropdown
    // shows the current module, so it carries that module's dot, as its tab does.
    const curDue = cur ? due.get(cur.ref.kind) : undefined
    const modulesBtn = el(
      'button',
      {
        class: 'tt-pane-title-trigger tt-pane-modules-btn',
        type: 'button',
        title: (teamId ? `${t(lc, 'pane_modules_title')} (${moduleFKey(0)}–${moduleFKey(paneMenuItems().length - 1)})` : t(lc, 'pane_no_team'))
          + (curDue ? ` · ${dueText(lc, curDue)}` : ''),
        disabled: teamId === null,
        onclick: () => toggleMenu(idx),
      },
      el(
        'span',
        { class: flashTitle ? 'tt-pane-title-text tt-pane-title-flash' : 'tt-pane-title-text' },
        cur ? titleFor(store.doc, cur, lc) : t(lc, 'pane_empty')
      ),
      el('span', { class: 'tt-pane-title-chev' }, icon('chevDown', 12)),
      ...(curDue ? [dueDot(curDue)] : [])
    )
    const isFav = cur !== null && isFavorite(store.doc, cur)
    const favBtn = el(
      'button',
      {
        class: 'tt-btn tt-btn-icon tt-pane-fav-btn',
        type: 'button',
        title: t(lc, isFav ? 'pane_fav_remove_title' : 'pane_fav_add_title'),
        'aria-pressed': String(isFav),
        disabled: cur === null,
        // Unscoped on purpose (core/scope.ts): a toggle is rare, and a wrong narrow scope would leave a star stale.
        onclick: () => { if (cur) store.update((d) => { toggleFavorite(d, cur) }) },
      },
      icon(isFav ? 'starFill' : 'star')
    )
    const split = effectiveSplit()
    const splitBtn = iconButton({
      class: 'tt-pane-split-btn',
      title: splitTitle(idx, lc),
      icon: split ? (idx === 0 ? 'splitShowRight' : 'splitShowLeft') : 'splitOpen',
      onclick: () => toggleSplit(),
    })
    splitBtn.dataset.split = String(split)

    const moduleTriggerWrap = el(
      'div',
      { class: 'tt-pane-title-trigger-wrap' },
      modulesBtn,
      ...(menuOpen[idx] && teamId !== null ? [buildMenu(idx, teamId, due)] : [])
    )
    const left = el(
      'div',
      { class: 'tt-pane-bar-left' },
      backBtn, fwdBtn, ...(latestBtn ? [latestBtn] : []), moduleTriggerWrap, buildTabs(idx, teamId, cur, flashTitle, due)
    )
    // Printing has no button here: Ctrl+P and the fast switch print the focused pane (printFocused).
    const right = el('div', { class: 'tt-pane-bar-right' }, favBtn, splitBtn)
    barEl.append(left, right)
  }

  /**
   * A person's page belongs to their group's org chart, so opening it makes
   * that person the box the chart lands on, whichever way it was opened: a
   * double-click on the box already did (its focusin), but the fast switch, a
   * due 1:1, search, an @mention or a favorite never touch the chart. Back (or
   * the chart's tab) then lands on that person; so does switching to the other
   * pane when it already shows the chart, whose saved focus would otherwise
   * win (focusPaneContent).
   */
  function rememberPersonInChart(idx: 0 | 1, teamId: string, ref: { personId: string; group: 'stakeholders' | 'members' }): void {
    const chart = locKey({ teamId, ref: { kind: ref.group } })
    itemMemo.set(chart, ref.personId)
    const other = otherPaneIdx(idx)
    const otherLoc = currentLoc(store.doc.nav.panes[other])
    if (otherLoc && locKey(otherLoc) === chart) paneFocus[other] = null
  }

  /**
   * What each pane body last showed, as team + module kind ('' for an empty pane or placeholder, undefined before its
   * first mount). A body that switches from one module or team to another fades in (.tt-module-enter, styles.css's tt-fade-in list); one that stays put (a day step,
   * a jump between notes, a remount after a layout change) does not, so stepping through days never blinks.
   */
  const shownKind: [string | undefined, string | undefined] = [undefined, undefined]

  function renderBody(idx: 0 | 1): void {
    const container = bodyEls[idx]
    paneFocus[idx] = null
    container.classList.remove('tt-module-enter')
    // Tear the outgoing module down before its DOM goes, on every path: the
    // renderer's own withDisposal() only runs when there IS a renderer, so an
    // emptied pane (last team deleted) or an unregistered kind used to leave
    // the old instance subscribed to the store and listening on document.
    disposeContainer(container)
    container.innerHTML = ''
    const lc = localeNow()
    let loc = currentLoc(store.doc.nav.panes[idx])
    if (loc) {
      // A favorite, history entry or mention can name a note deleted since (or a folder). Drop the dangling
      // noteId here, before the module mounts, so it opens the owner's Main / Team notes rather than a blank
      // pane. The history entry is rewritten in place, so ◀/▶ and the bar title agree with what is shown, and
      // through updateNav: where the user looks is never a change the file must be written for. This is the
      // one place every route to a pane body passes (openInPane, history steps, team switches, renderAll).
      const resolved = resolveNoteLoc(store.doc, loc)
      if (resolved !== loc) {
        // Backstop: the other visible pane may already show that owner's Main / Team notes. Every route here
        // checks conflicts on resolved locs (openInPane, nav.ts's walks, restoreTeamLayout), but a route that
        // forgets must still not mount a second editor on one field: each editor's onChange writes its own
        // full, stale markdown over the other's. So this pane shows the module's "note deleted" placeholder
        // instead (the person-notes/general-notes ruling for a refused jump), and its entry is left unrewritten
        // so the bar and history still name what was deleted. When both panes hold a stale ref to one owner,
        // pane 0 keeps the note: it renders first and its entry, rewritten, is no longer stale for pane 1.
        const otherRaw = effectiveSplit() ? currentLoc(store.doc.nav.panes[otherPaneIdx(idx)]) : null
        const otherShown = otherRaw && resolveNoteLoc(store.doc, otherRaw)
        const otherYields = otherRaw !== otherShown && idx === 0
        if (!otherYields && locsConflict(resolved, otherShown)) {
          container.appendChild(el('div', { class: 'tt-pane-placeholder' }, t(lc, 'notes_note_gone')))
          shownKind[idx] = ''
          return
        }
        const pane = store.doc.nav.panes[idx]
        store.updateNav((d) => { d.nav.panes[idx].history[pane.index] = resolved })
        loc = resolved
      }
    }
    if (!loc) {
      container.appendChild(el('div', { class: 'tt-pane-empty' }, t(lc, 'pane_empty')))
      shownKind[idx] = ''
      return
    }
    if (loc.ref.kind === 'person') rememberPersonInChart(idx, loc.teamId, loc.ref)
    const renderer = modules.get(loc.ref.kind)
    if (!renderer) {
      container.appendChild(el('div', { class: 'tt-pane-placeholder' }, t(lc, 'module_placeholder')))
      shownKind[idx] = ''
      return
    }
    const kind = `${loc.teamId} ${loc.ref.kind}`
    if (shownKind[idx] && shownKind[idx] !== kind) {
      // The class was taken off above; a layout read of the still-empty body (cheap) lets adding it back replay the fade.
      void container.offsetWidth
      container.classList.add('tt-module-enter')
    }
    shownKind[idx] = kind
    const ctx: ModuleCtx = { store, pm, paneIdx: idx, locale: lc, searchIndex, saveStatus }
    // Read first: the module's own mount focus lands on its first row and
    // would overwrite this. Applied only when the module did take focus, so a
    // remount never pulls it out of a field elsewhere. A search or @ref jump
    // focuses its item a frame later, and so still wins.
    const remembered = itemMemo.get(locKey(loc))
    renderer(container, loc, ctx)
    if (remembered && container.contains(document.activeElement)) {
      container.querySelector<HTMLElement>(`[data-item-id="${remembered}"][tabindex]`)?.focus()
    }
  }

  /**
   * Pane 1 is skipped entirely while it isn't visible (unsplit, or split
   * force-hidden by the responsive layout) — layout() has already set
   * `display: none` on it, so rendering into it is pure wasted work, and
   * single-pane is the common case. Every path that makes pane 1 visible
   * again must call renderAll() so its skipped-while-hidden DOM is rebuilt:
   * toggleSplit() already does, and setSplitSpaceConstrained() below was
   * changed to do the same.
   *
   * Skipping the render is only half the saving: the module instance already
   * mounted in pane 1 keeps its own store.subscribe() alive and would go on
   * re-rendering into a `display: none` container on every mutation — and a
   * module's own renderAll() (rebuilding every rich-editor bundle) is the
   * expensive part, not this function. So the hidden pane's instance is
   * disposed outright; the rebuild-on-becoming-visible above is what makes
   * that safe.
   *
   * `bodies` (default both) lets a caller that knows exactly which pane(s)
   * just navigated skip remounting the other one — see openInPane's own
   * calls below. renderBody() unconditionally tears down and rebuilds the
   * module instance in that container (disposeContainer), which loses any
   * transient in-pane state the module itself owns (an expanded follow-up
   * row in milestones/risks, an in-progress caret, ...); a pane whose Loc
   * didn't change has no reason to pay that cost; its content is already
   * kept live by its own store.subscribe(). renderBar() stays unconditional
   * either way — cheap, stateless, and both panes' focus highlighting/
   * back-forward state can change on every navigation regardless of which
   * pane's body actually needs remounting.
   */
  function renderAll(bodies: readonly (0 | 1)[] = [0, 1]): void {
    layout()
    renderBodies(bodies)
    // Bodies first, bars after: mounting a new body tears the old one down,
    // and a daily-note editor commits its pending text on the way out — so a
    // day just typed into is already non-empty when judged below. Pruning
    // before the bars are painted also keeps their one-shot title flash (see
    // renderBar) from being consumed by a throwaway first paint.
    pruneEmptyDailyHistory()
    renderBar(0)
    if (effectiveSplit()) renderBar(1)
  }

  function renderBodies(bodies: readonly (0 | 1)[]): void {
    if (bodies.includes(0)) renderBody(0)
    if (!effectiveSplit()) {
      disposeContainer(bodyEls[1])
      return
    }
    if (bodies.includes(1)) renderBody(1)
  }

  /**
   * Days with no note stay out of the history list — see core/nav.ts's
   * pruneEmptyDailies. Runs on every render so it covers every way of leaving
   * a day (openInPane, back/forward, team switch). Only writes (and so only
   * marks the doc dirty) when something was actually dropped.
   */
  function pruneEmptyDailyHistory(): void {
    const hasNote = (teamId: string, date: string): boolean =>
      (docFindTeam(store.doc, teamId)?.dailyNotes[date] ?? '') !== ''
    const pruned = ([0, 1] as const).map((idx) => pruneEmptyDailies(store.doc.nav.panes[idx], hasNote))
    if (pruned[0] === null && pruned[1] === null) return
    store.updateNav((d) => {
      if (pruned[0]) d.nav.panes[0] = pruned[0]
      if (pruned[1]) d.nav.panes[1] = pruned[1]
    })
  }

  // Exposes searchIndex beyond the PaneManager interface (which module tests'
  // fakePM()s implement without it) so main.ts can hand this same instance to
  // mountSearch instead of it building a second, independent one — see
  // ui/search-ui.ts's mountSearch doc comment.
  const pm = {
    openInPane,
    openBothPanes,
    openInFocused,
    openInSecondaryPane,
    toggleSplit,
    switchPane,
    printFocused: () => printPane(store.doc.nav.focusedPane),
    renderAll,
    registerModule(kind, render) {
      modules.set(kind, render)
    },
    setSplitSpaceConstrained,
    dispose(): void {
      closeMenu(0)
      closeMenu(1)
      document.removeEventListener('click', onDocumentClick)
      unsubscribeSearchIndex()
      unsubscribeNavAck()
      stopDayWatch()
      // Tear down an in-flight divider drag, if any — see dragCleanup above.
      dragCleanup?.()
      dragCleanup = null
      // The mounted modules' own teardowns. Their store subscriptions die with
      // the document anyway, but ui/atref.ts's and ui/template-picker.ts's
      // dropdowns append to document.body and hold a capturing document
      // 'mousedown' listener while open — closing the file with one open would
      // otherwise strand the overlay on top of the start screen, which only
      // clears #app.
      disposeContainer(bodyEls[0])
      disposeContainer(bodyEls[1])
    },
    searchIndex,
  } satisfies AppPaneManager

  renderAll()
  return pm
}

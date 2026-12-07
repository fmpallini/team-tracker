// src/ui/notes-list.ts — the side list of a person's notes (flat) or a team's note tree, mounted to the left
// of the notes editor by the person-notes and general-notes modules. Pure view: the module hands in the rows
// (already flattened, folders' open state applied) and the current note, and gets every action back through
// a callback; it re-calls `refresh()` when the store changes. The list never subscribes to the store itself.
//
// Rows: Main (pinned first: not draggable, no rename or delete, nothing drops above it), then the notes, and
// in the team tree folders (▸/▾) with their contents indented by `depth`. Keyboard per the ui-consistency
// rules: one Tab stop, ↑/↓ and Home/End/PageUp/PageDown walk, Enter opens (a folder: opens or closes it),
// Space opens the row menu, F2 renames, Delete deletes, Ctrl+↑/↓ reorder among siblings and, in the tree,
// Ctrl+← moves out to the parent's level and Ctrl+→ into the folder just above.
import type { Store } from '../core/store'
import type { ChangeScope } from '../core/scope'
import { t, type Locale } from '../core/i18n'
import type { ContextMenuItem } from './context-menu'
import { clearClasses, el, keepRowFocus, rovingRows } from './dom'
import { icon, iconButton, setIconButtonTitle } from './icons'
import { isMoveChord, isPlainKey } from './hotkeys'
import { jumpIndex } from './select-list'
import { dragAutoscroll } from './drag-autoscroll'

export interface NotesListRow { id: string; kind: 'main' | 'note' | 'folder'; title: string; depth: number; open?: boolean; badge?: string }

export interface NotesListOpts {
  store: Store; locale: Locale; heading: string; tree: boolean // tree = team (shows New folder, ▸/▾)
  rows(): NotesListRow[]; currentId(): string | null // null = the main row
  onOpen(id: string | null): void; onNew(kind: 'note' | 'folder'): void
  onRename(id: string): void; onDelete(id: string): void; onMenu(id: string | null, x: number, y: number): void
  /**
   * Drag or Ctrl+Arrow: put `id` under `parentId` (null = top level) at `index` among that parent's children
   * counted *without* `id` itself, the convention of core/notes.ts's placePersonNote / placeTeamNode. An index
   * past the end means last (Number.MAX_SAFE_INTEGER when the target folder is closed and its size unseen).
   */
  onPlace(id: string, parentId: string | null, index: number): void
  onToggleFolder(id: string): void
}

const ROW = '.tt-notes-list-row'
const END_DROP = 'tt-notes-list-end-drop'
const DROP_CLASSES = ['tt-notes-list-drop-before', 'tt-notes-list-drop-after', 'tt-notes-list-drop-into']
/** "Last" for a folder whose children the list cannot see (it is closed); the place functions clamp it. */
const LAST = Number.MAX_SAFE_INTEGER

/**
 * Transient "the window is too narrow for the notes list" flag, set by main.ts's responsive layout at the
 * calendar's threshold (ui/responsive.ts's CALENDAR_HIDE_BELOW_PX). It folds the list on top of — never
 * instead of — the user's own `nav.notesListCollapsed`: while it's on the list is collapsed regardless of the
 * pref, and when it clears each mounted list reverts to whatever the pref says. Its toggle stays, as the
 * sidebar's and the split view's do: a click while folded lifts the flag (see toggleNotesList). Module-level
 * (window width is global) with one entry per mounted list so each can read its own store's pref; entries
 * are dropped by the list's dispose().
 */
let notesListSpaceConstrained = false
/** `collapsed` is what the list last showed, so an unfold can be told apart from a (re-)mount. */
interface MountedList { root: HTMLElement; store: Store; locale: Locale; toggleBtn: HTMLButtonElement; collapsed?: boolean }
const mountedLists = new Set<MountedList>()

/** The pref, read defensively: a hand-edited plain file may hold anything there, and only `true` folds. */
function prefCollapsed(store: Store): boolean {
  return store.doc.nav.notesListCollapsed === true
}

function applyCollapsed(entry: MountedList): void {
  const collapsed = notesListSpaceConstrained || prefCollapsed(entry.store)
  entry.root.classList.toggle('tt-notes-list-collapsed', collapsed)
  // Fade the rows in only when the list unfolds in place (styles.css .tt-notes-list-reveal), not when a
  // module re-mounts it already open — that would blink the list on every note switch.
  if (entry.collapsed === true && !collapsed) entry.root.classList.add('tt-notes-list-reveal')
  setIconButtonTitle(entry.toggleBtn, t(entry.locale, collapsed ? 'notes_list_show' : 'notes_list_hide'))
  entry.toggleBtn.setAttribute('aria-expanded', String(!collapsed))
  entry.collapsed = collapsed
}

/**
 * Shows/hides every mounted notes list (nav.notesListCollapsed is per document and shared by the person and
 * team panes, so they all follow). While the window is too narrow for the list it is folded whatever the
 * pref says, so a click there means "show it anyway": it lifts the narrow-window flag (responsive.ts is
 * edge-triggered, so the flag only returns on the next crossing below the threshold) and makes the pref
 * "shown", as the sidebar toggle and the split button do for theirs. updateNav: never marks the file dirty.
 */
export function toggleNotesList(store: Store): void {
  if (notesListSpaceConstrained) {
    notesListSpaceConstrained = false
    if (prefCollapsed(store)) store.updateNav((d) => { d.nav.notesListCollapsed = false })
    for (const entry of mountedLists) applyCollapsed(entry)
    return
  }
  store.updateNav((d) => { d.nav.notesListCollapsed = d.nav.notesListCollapsed !== true })
  for (const entry of mountedLists) if (entry.store === store) applyCollapsed(entry)
}

export function setNotesListSpaceConstrained(constrained: boolean): void {
  notesListSpaceConstrained = constrained
  for (const entry of mountedLists) applyCollapsed(entry)
}

/**
 * Whether a store change leaves the list's rows as they were, so the module can skip `refresh()`: rows show
 * titles, order and nesting only, which change under `{ teamId }` (no sections) or an unscoped update, while
 * a note body typed in any notes editor is `{ teamId, sections: ['notes'] }` exactly. Anything else, however
 * narrow, rebuilds: a stale list is worse than a redundant rebuild (core/scope.ts's rule).
 */
export function rowsUnchangedBy(scope: ChangeScope | null): boolean {
  const sections = scope?.sections
  return sections !== undefined && sections.length === 1 && sections[0] === 'notes'
}

/** The row menu of a note or folder (Rename, Delete); Main and Team notes are neither renamed nor deleted, so none. */
export function noteRowMenuItems(lc: Locale, id: string | null, on: { onRename(id: string): void; onDelete(id: string): void }): ContextMenuItem[] {
  if (id === null) return []
  return [
    { label: t(lc, 'notes_rename'), icon: icon('edit'), onClick: () => on.onRename(id) },
    { label: t(lc, 'notes_delete'), icon: icon('trash'), danger: true, onClick: () => on.onDelete(id) },
  ]
}

/** Where a visible row sits: its parent (null = top level) and its index among that parent's children. */
interface Place { parentId: string | null; index: number }

/**
 * Each row's place, worked out from the flat rows alone: a row's parent is the nearest open folder above it
 * at a shallower depth. Children of a closed folder are not in the rows, but they are never anyone's
 * siblings either, so a visible row's index among its visible siblings is its real index. `counts` is how
 * many visible children each parent has (a closed folder: none seen). Main has no place.
 */
function computePlaces(rows: NotesListRow[]): { places: (Place | null)[]; counts: Map<string | null, number> } {
  const chain: { id: string; depth: number }[] = []
  const counts = new Map<string | null, number>()
  const places = rows.map((r): Place | null => {
    if (r.kind === 'main') return null
    while (chain.length > 0 && chain[chain.length - 1]!.depth >= r.depth) chain.pop()
    const parentId = chain[chain.length - 1]?.id ?? null
    const index = counts.get(parentId) ?? 0
    counts.set(parentId, index + 1)
    if (r.kind === 'folder' && r.open === true) chain.push({ id: r.id, depth: r.depth })
    return { parentId, index }
  })
  return { places, counts }
}

/**
 * Where a drop lands on a row, by the pointer's height in it: a note splits in halves (before/after), a
 * folder keeps its middle half for "into" (people-tree.ts's computeDropPosition bands). No layout (height 0,
 * as in jsdom) reads as "into" a folder and "after" a note.
 */
function dropBand(kind: NotesListRow['kind'], offsetY: number, height: number): 'before' | 'after' | 'into' {
  if (kind === 'folder') {
    if (height <= 0) return 'into'
    const ratio = offsetY / height
    return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'into'
  }
  if (height <= 0) return 'after'
  return offsetY < height / 2 ? 'before' : 'after'
}

export interface NotesListHandle {
  root: HTMLElement
  refresh(): void
  /**
   * Unfolds a folded list, refreshes it and scrolls row `id` into view. Precondition: the row is in `rows()`,
   * i.e. the caller has already opened every folder above it (nav.collapsedNoteFolders); a row hidden in a
   * closed folder is not there to scroll to, and the call then only unfolds the list. `focus` also moves the
   * focus (and so the Tab stop, `selectedId()`) to it, as after New folder.
   */
  reveal(id: string, opts?: { focus?: boolean }): void
  /** The Tab-stop row's id: the row the user last moved to in the list, else the open note; null for Main. */
  selectedId(): string | null
  /** Re-titles the list (heading and its accessible name), e.g. after the person is renamed. */
  setHeading(text: string): void
  dispose(): void
}

export function createNotesList(opts: NotesListOpts): NotesListHandle {
  const lc = opts.locale
  // Every listener below is bound to this signal, so dispose() takes them all down at once. The header
  // buttons are built by iconButton(), whose onclick can't take a signal, so they check it instead.
  const lifetime = new AbortController()
  const { signal } = lifetime
  const live = (fn: () => void) => (): void => { if (!signal.aborted) fn() }

  const toggleBtn = iconButton({ class: 'tt-notes-list-toggle', title: t(lc, 'notes_list_hide'), icon: 'list', onclick: live(() => toggleNotesList(opts.store)) })
  const newFolderBtn = opts.tree
    ? iconButton({ class: 'tt-notes-list-new-folder', title: t(lc, 'notes_new_folder'), icon: 'folderAdd', onclick: live(() => opts.onNew('folder')) })
    : null
  const newNoteBtn = iconButton({ class: 'tt-notes-list-new-note', title: t(lc, 'notes_new_note'), icon: 'fileAdd', onclick: live(() => opts.onNew('note')) })
  const headingEl = el('span', { class: 'tt-notes-list-heading' }, opts.heading)
  const header = el('div', { class: 'tt-notes-list-header' }, toggleBtn, headingEl, newFolderBtn, newNoteBtn)
  const body = el('div', { class: 'tt-notes-list-body', role: opts.tree ? 'tree' : 'list', 'aria-label': opts.heading })
  const root = el('aside', { class: opts.tree ? 'tt-notes-list tt-notes-list-tree' : 'tt-notes-list' }, header, body)

  let shown: NotesListRow[] = []
  let places: (Place | null)[] = []
  let counts = new Map<string | null, number>()

  /** The id the callbacks speak: null for Main. */
  const idOf = (r: NotesListRow): string | null => (r.kind === 'main' ? null : r.id)
  const currentRowId = (): string | null => {
    const cur = opts.currentId()
    return cur === null ? (shown.find((r) => r.kind === 'main')?.id ?? null) : cur
  }
  const rowEls = (): HTMLElement[] => Array.from(body.querySelectorAll<HTMLElement>(ROW))
  const rowAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(ROW) : null
  const indexOfRow = (rowEl: HTMLElement): number => rowEls().indexOf(rowEl)
  const openMenuAt = (r: NotesListRow, x: number, y: number): void => opts.onMenu(idOf(r), x, y)

  function buildRow(r: NotesListRow, current: boolean): HTMLElement {
    const isMain = r.kind === 'main'
    const isFolder = r.kind === 'folder'
    const classes = ['tt-notes-list-row']
    if (isMain) classes.push('tt-notes-list-main')
    if (current) classes.push('tt-notes-list-current')
    const attrs: Record<string, string> = { class: classes.join(' '), 'data-item-id': r.id, 'data-kind': r.kind, role: opts.tree ? 'treeitem' : 'listitem', tabindex: '-1', title: r.title }
    if (!isMain) attrs.draggable = 'true'
    if (opts.tree) attrs['aria-level'] = String(r.depth + 1)
    if (isFolder) attrs['aria-expanded'] = String(r.open === true)
    if (current) attrs['aria-current'] = 'page'
    const twisty = opts.tree
      ? el('span', { class: 'tt-notes-list-twisty' }, isFolder ? icon(r.open === true ? 'chevDown' : 'chevRight', 12) : null)
      : null
    const more = iconButton({
      class: 'tt-notes-list-more-btn', title: t(lc, 'notes_row_more'), icon: 'more', tabindex: '-1',
      onclick: (e) => {
        // The row's own click would open the note under the menu.
        e.stopPropagation()
        if (signal.aborted) return
        const rect = more.getBoundingClientRect()
        openMenuAt(r, rect.left, rect.bottom + 2)
      },
    })
    more.setAttribute('aria-haspopup', 'menu')
    const row = el('div', attrs,
      twisty,
      icon(isFolder ? 'folder' : 'note'),
      el('span', { class: 'tt-notes-list-title' }, r.title),
      r.badge ? el('span', { class: 'tt-notes-list-badge' }, r.badge) : null,
      more)
    // Through the CSSOM rather than a style attribute: the indent is the one per-row value styles.css reads.
    row.style.setProperty('--depth', String(Math.max(0, Math.floor(r.depth) || 0)))
    return row
  }

  // Below the last row: a drop there lands last at the top level. Without it nothing could, once the last
  // top-level row is an open folder (its row and its children's rows all place inside it). In flow and always
  // there, filling the rest of the list (styles.css), so nothing reflows on dragstart (see people-tree.ts's
  // root drop zone for why that matters). Kept across rebuilds; aria-hidden: it is a drag target only.
  const endDrop = el('div', { class: END_DROP, 'aria-hidden': 'true' })

  function rebuild(): void {
    shown = opts.rows()
    ;({ places, counts } = computePlaces(shown))
    const cur = opts.currentId()
    body.replaceChildren(...shown.map((r) => buildRow(r, r.kind === 'main' ? cur === null : r.id === cur)), endDrop)
  }

  const stops = rovingRows(body, ROW)
  function refresh(): void {
    if (signal.aborted) return
    keepRowFocus(body, ROW, rebuild)
    // The Tab stop follows the open note, unless the user is in the list: then it stays where they are.
    if (body.contains(document.activeElement)) stops.refresh()
    else stops.setActive(currentRowId())
  }

  // --- keyboard moves (Ctrl+Arrow) -----------------------------------------------------------------------

  /** The visible row at index `i`'s previous sibling's index in `shown`, or -1 when it is the first. */
  function previousSiblingAt(i: number): number {
    const place = places[i]
    if (!place || place.index === 0) return -1
    for (let j = i - 1; j >= 0; j--) {
      const p = places[j]
      if (p && p.parentId === place.parentId && p.index === place.index - 1) return j
    }
    return -1
  }

  /** What Ctrl+`key` does to row `i`, or null when the key means nothing there (an end, Main, the flat list's ←/→). */
  function moveFor(key: string, i: number): (() => void) | null {
    const r = shown[i]
    const place = places[i]
    if (!r || !place) return null
    const siblings = counts.get(place.parentId) ?? 0
    if (key === 'ArrowUp') return place.index > 0 ? () => opts.onPlace(r.id, place.parentId, place.index - 1) : null
    if (key === 'ArrowDown') return place.index < siblings - 1 ? () => opts.onPlace(r.id, place.parentId, place.index + 1) : null
    if (!opts.tree) return null
    if (key === 'ArrowLeft') {
      if (place.parentId === null) return null
      const parentAt = shown.findIndex((x) => x.id === place.parentId)
      const parentPlace = places[parentAt]
      // Just after the folder it leaves, among that folder's siblings.
      return parentPlace ? () => opts.onPlace(r.id, parentPlace.parentId, parentPlace.index + 1) : null
    }
    if (key === 'ArrowRight') {
      const folder = shown[previousSiblingAt(i)]
      if (folder?.kind !== 'folder') return null
      return () => {
        // Opened first, so the moved row stays in view and keepRowFocus finds it again after the rebuild.
        if (folder.open !== true) opts.onToggleFolder(folder.id)
        opts.onPlace(r.id, folder.id, folder.open === true ? (counts.get(folder.id) ?? 0) : LAST)
      }
    }
    return null
  }

  body.addEventListener('keydown', (e) => {
    const rowEl = rowAt(e.target)
    // Keys on the row itself only: the ⋯ button keeps its own Enter/Space.
    if (!rowEl || e.target !== rowEl) return
    const i = indexOfRow(rowEl)
    const r = shown[i]
    if (!r) return
    if (isMoveChord(e)) {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
      e.preventDefault()
      moveFor(e.key, i)?.()
      return
    }
    if (!isPlainKey(e)) return
    const all = rowEls()
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const to = step !== 0 ? Math.max(0, Math.min(i + step, all.length - 1)) : jumpIndex(i, e.key, all.length)
    if (to !== null) {
      e.preventDefault()
      all[to]?.focus()
      all[to]?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (r.kind === 'folder') opts.onToggleFolder(r.id)
      else opts.onOpen(idOf(r))
      return
    }
    if (e.key === ' ') {
      e.preventDefault()
      const rect = rowEl.getBoundingClientRect()
      openMenuAt(r, rect.left + 16, rect.bottom)
      return
    }
    if (r.kind === 'main') return // Main is neither renamed nor deleted
    if (e.key === 'F2') {
      e.preventDefault()
      opts.onRename(r.id)
      return
    }
    if (e.key === 'Delete') {
      e.preventDefault()
      opts.onDelete(r.id)
    }
  }, { signal })

  body.addEventListener('click', (e) => {
    const rowEl = rowAt(e.target)
    const r = rowEl ? shown[indexOfRow(rowEl)] : undefined
    if (!r) return
    if (r.kind === 'folder') opts.onToggleFolder(r.id)
    else opts.onOpen(idOf(r))
  }, { signal })

  // Right-click, or the keyboard's menu key / Shift+F10 on the focused row.
  body.addEventListener('contextmenu', (e) => {
    const rowEl = rowAt(e.target)
    const r = rowEl ? shown[indexOfRow(rowEl)] : undefined
    if (!r) return
    e.preventDefault()
    openMenuAt(r, e.clientX, e.clientY)
  }, { signal })

  // --- drag and drop ---------------------------------------------------------------------------------------

  // Per list: a row dragged from another list (the other pane) is not this list's to place.
  let draggedId: string | null = null

  /** Dropping the dragged row below the last row: last at the top level, or null when no drag of this list's is on. */
  function endDropIntent(): { parentId: null; index: number } | null {
    return draggedId !== null && shown.some((x) => x.id === draggedId) ? { parentId: null, index: LAST } : null
  }

  /** Where dropping the dragged row on `rowEl` at `clientY` puts it, or null where it can't go. */
  function dropIntent(rowEl: HTMLElement, clientY: number): { parentId: string | null; index: number; mark: 'before' | 'after' | 'into' } | null {
    const i = indexOfRow(rowEl)
    const d = shown.findIndex((x) => x.id === draggedId)
    const r = shown[i]
    if (!r || d === -1 || i === d) return null
    // Not into itself: a folder's visible contents follow it, deeper, until the next row at its depth or above.
    const dragged = shown[d]!
    if (dragged.kind === 'folder' && i > d && shown.slice(d + 1, i + 1).every((x) => x.depth > dragged.depth)) return null
    // Main is pinned first: anything dropped on it lands first at the top level, just below it.
    if (r.kind === 'main') return { parentId: null, index: 0, mark: 'after' }
    const rect = rowEl.getBoundingClientRect()
    const band = dropBand(r.kind, clientY - rect.top, rect.height)
    const childCount = counts.get(r.id) ?? 0
    if (band === 'into') return { parentId: r.id, index: r.open === true ? childCount : LAST, mark: 'into' }
    // Below an open folder's row is its first child, so that is where "after" it lands.
    if (band === 'after' && r.kind === 'folder' && r.open === true && childCount > 0) return { parentId: r.id, index: 0, mark: 'after' }
    const place = places[i]!
    const from = places[d]
    // Indices count the siblings without the dragged row (see onPlace): one earlier in the same parent shifts it.
    const shift = from && from.parentId === place.parentId && from.index < place.index ? 1 : 0
    return { parentId: place.parentId, index: place.index + (band === 'after' ? 1 : 0) - shift, mark: band }
  }

  function endDrag(): void {
    draggedId = null
    clearClasses(body, ROW, ...DROP_CLASSES, 'tt-notes-list-row-dragging')
    endDrop.classList.remove('tt-notes-list-drop-end')
    body.classList.remove('tt-notes-list-dragging')
  }

  body.addEventListener('dragstart', (e) => {
    const rowEl = rowAt(e.target)
    if (!rowEl || rowEl.dataset.kind === 'main') return
    draggedId = rowEl.dataset.itemId ?? null
    // On the source row itself, not only on the body: a rebuild mid-drag (a store change from the other pane)
    // detaches the row, and the dragend the browser then fires on it no longer bubbles up here. A listener on
    // the target still runs, so the drag ends even then, instead of leaving `draggedId` set for the next drag
    // over this list to be placed with. Ending twice (the body's listener too, when attached) is harmless.
    rowEl.addEventListener('dragend', endDrag, { signal, once: true })
    // Classes only: anything that moved the layout during dragstart would make Chrome cancel the drag
    // (see people-tree.ts's root drop zone).
    body.classList.add('tt-notes-list-dragging')
    rowEl.classList.add('tt-notes-list-row-dragging')
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', rowEl.dataset.itemId ?? '')
      e.dataTransfer.effectAllowed = 'move'
    }
  }, { signal })
  body.addEventListener('dragover', (e) => {
    if (e.target === endDrop) {
      clearClasses(body, ROW, ...DROP_CLASSES)
      if (!endDropIntent()) return
      e.preventDefault()
      endDrop.classList.add('tt-notes-list-drop-end')
      return
    }
    endDrop.classList.remove('tt-notes-list-drop-end')
    const rowEl = rowAt(e.target)
    const intent = rowEl ? dropIntent(rowEl, e.clientY) : null
    clearClasses(body, ROW, ...DROP_CLASSES)
    if (!rowEl || !intent) return
    e.preventDefault()
    rowEl.classList.add(`tt-notes-list-drop-${intent.mark}`)
  }, { signal })
  body.addEventListener('dragleave', (e) => {
    rowAt(e.target)?.classList.remove(...DROP_CLASSES)
    if (e.target === endDrop) endDrop.classList.remove('tt-notes-list-drop-end')
  }, { signal })
  body.addEventListener('drop', (e) => {
    const rowEl = rowAt(e.target)
    const intent = e.target === endDrop ? endDropIntent() : rowEl ? dropIntent(rowEl, e.clientY) : null
    const srcId = draggedId
    // The drop's own data must name the row this list believes is dragged. Chromium can skip the dragend of a
    // row detached mid-drag (a rebuild), leaving `draggedId` stale; a later drop of another drag (a row of the
    // other pane's list, a file) would then move the stale note. dragstart wrote the id, and drop is the one
    // event besides it where the data is readable. No data (none in jsdom) is refused the same way.
    const own = srcId !== null && e.dataTransfer?.getData('text/plain') === srcId
    // Cleared before onPlace: its store update rebuilds the rows, which can detach the drag source before
    // its own dragend fires.
    endDrag()
    if (!intent || srcId === null || !own) return
    e.preventDefault()
    opts.onPlace(srcId, intent.parentId, intent.index)
  }, { signal })
  body.addEventListener('dragend', endDrag, { signal })
  // A row held at the list's edge scrolls it (the wheel is silent during a native drag).
  const unbindDragScroll = dragAutoscroll(body)

  // Registered for the lifetime of this list so setNotesListSpaceConstrained() can fold/unfold it as the
  // window crosses the narrow threshold; unregistered in dispose().
  const entry: MountedList = { root, store: opts.store, locale: lc, toggleBtn }
  mountedLists.add(entry)
  applyCollapsed(entry)
  refresh()

  return {
    root,
    refresh,
    selectedId(): string | null {
      const stop = body.querySelector<HTMLElement>(`${ROW}[tabindex="0"]`)
      return !stop || stop.dataset.kind === 'main' ? null : (stop.dataset.itemId ?? null)
    },
    setHeading(text: string): void {
      headingEl.textContent = text
      body.setAttribute('aria-label', text)
    },
    reveal(id: string, revealOpts: { focus?: boolean } = {}): void {
      if (signal.aborted) return
      // "Reveal in list": a folded list unfolds, as a click on its toggle would.
      if (entry.collapsed === true) toggleNotesList(opts.store)
      refresh()
      const rowEl = rowEls().find((r) => r.dataset.itemId === id)
      rowEl?.scrollIntoView?.({ block: 'nearest' })
      if (revealOpts.focus === true) rowEl?.focus()
    },
    dispose(): void {
      lifetime.abort()
      unbindDragScroll()
      mountedLists.delete(entry)
    },
  }
}

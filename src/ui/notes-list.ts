// src/ui/notes-list.ts — the side list of a person's or a team's note tree, mounted to the left of the notes
// editor by ui/note-tree-panel.ts (for the person-notes and general-notes modules). Pure view: the panel hands in the rows
// (already flattened, folders' open state applied) and the current note, and gets every action back through
// a callback; it re-calls `refresh()` when the store changes. The list never subscribes to the store itself.
//
// Rows: Main (pinned first: not draggable, no rename or delete, nothing drops above it), then the folders (▸/▾)
// and notes, their contents indented by `depth`. Keyboard per the ui-consistency
// rules: one Tab stop, ↑/↓ and Home/End/PageUp/PageDown walk, Enter opens (a folder: opens or closes it),
// Space opens the row menu, F2 renames, Delete deletes, Ctrl+↑/↓ reorder among siblings, Ctrl+← moves out to
// the parent's level and Ctrl+→ into the folder just above. A pointer-down on the list's header or empty space
// (not a button or a row) puts the focus on the Tab-stop row, so the arrows work at once after a click.
//
// The open note's backlinks chip (the panel builds it) sits on its row, between the title and the ⋯; with the
// list folded, or the open note's row hidden in a closed folder, it sits in the header under the toggle instead.
import type { Store } from '../core/store'
import type { ChangeScope } from '../core/scope'
import { t, type Locale } from '../core/i18n'
import { clearClasses, el, keepRowFocus, rovingRows } from './dom'
import { icon, iconButton, setIconButtonTitle } from './icons'
import { isMoveChord, isPlainKey } from './hotkeys'
import { jumpIndex } from './select-list'
import { dragAutoscroll } from './drag-autoscroll'
import { registerSideColumn, toggleSideColumn } from './side-column'

export interface NotesListRow { id: string; kind: 'main' | 'note' | 'folder'; title: string; depth: number; open?: boolean; badge?: string }

export interface NotesListOpts {
  store: Store; locale: Locale; heading: string
  /** The pane slot the list sits in: its collapse is that side's, shared with the calendar (ui/side-column.ts). */
  paneIdx: 0 | 1
  rows(): NotesListRow[]; currentId(): string | null // null = the main row
  /** The open note's backlinks chip, or null when nothing mentions it; built afresh on each call. */
  backlinks(): HTMLElement | null
  onOpen(id: string | null): void; onNew(kind: 'note' | 'folder'): void
  onRename(id: string): void; onDelete(id: string): void; onMenu(id: string | null, x: number, y: number): void
  /**
   * Drag or Ctrl+Arrow: put `id` under `parentId` (null = top level) at `index` among that parent's children
   * counted *without* `id` itself, the convention of core/notes.ts's placeNode. An index
   * past the end means last (Number.MAX_SAFE_INTEGER when the target folder is closed and its size unseen).
   */
  onPlace(id: string, parentId: string | null, index: number): void
  onToggleFolder(id: string): void
}

const ROW = '.tt-notes-list-row'
const END_DROP = 'tt-notes-list-end-drop'
const CHIP_SLOT = 'tt-notes-list-chip-slot'
const PICKED = 'tt-notes-list-picked'
const DROP_CLASSES = ['tt-notes-list-drop-before', 'tt-notes-list-drop-after', 'tt-notes-list-drop-into']
/** "Last" for a folder whose children the list cannot see (it is closed); the place functions clamp it. */
const LAST = Number.MAX_SAFE_INTEGER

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
   * focus (and so the Tab stop, `selectedId()`) to it, as after New folder. `highlight` (with `focus`) also
   * marks the row picked (`tt-notes-list-picked`, the keyboard-selected fill) until it loses focus: Show in list.
   */
  reveal(id: string, opts?: { focus?: boolean; highlight?: boolean }): void
  /** Re-renders only the backlinks chip (on the open row, or under the toggle); every row element stays. */
  refreshBacklinks(): void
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

  const toggleBtn = iconButton({ class: 'tt-notes-list-toggle', title: t(lc, 'notes_list_hide'), icon: 'list', onclick: live(() => toggleSideColumn(opts.store, opts.paneIdx)) })
  const newFolderBtn = iconButton({ class: 'tt-notes-list-new-folder', title: t(lc, 'notes_new_folder'), icon: 'folderAdd', onclick: live(() => opts.onNew('folder')) })
  const newNoteBtn = iconButton({ class: 'tt-notes-list-new-note', title: t(lc, 'notes_new_note'), icon: 'fileAdd', onclick: live(() => opts.onNew('note')) })
  const headingEl = el('span', { class: 'tt-notes-list-heading' }, opts.heading)
  // The chip's place when it is not on a row: under the toggle in the folded strip (as the calendar's
  // tt-daily-calendar-header), or beside it when the open note's row is hidden in a closed folder.
  const badgeSlot = el('span', { class: 'tt-notes-list-badge-slot' })
  const header = el('div', { class: 'tt-notes-list-header' }, toggleBtn, badgeSlot, headingEl, newFolderBtn, newNoteBtn)
  // A tree: a single-select widget whose rows are
  // focusable and say which one is open (aria-selected), walked by the arrow keys rovingRows gives it. A plain
  // list of focusable listitems announced neither. Not a listbox: an option's children are presentational, so
  // the row's "more" button inside one is a control assistive tech cannot reach (axe's nested-interactive,
  // WCAG 4.1.2); a treeitem may hold it.
  const body = el('div', { class: 'tt-notes-list-body', role: 'tree', 'aria-label': opts.heading })
  const root = el('aside', { class: 'tt-notes-list' }, header, body)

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
    const attrs: Record<string, string> = { class: classes.join(' '), 'data-item-id': r.id, 'data-kind': r.kind, role: 'treeitem', 'aria-selected': String(current), tabindex: '-1', title: r.title }
    if (!isMain) attrs.draggable = 'true'
    attrs['aria-level'] = String(r.depth + 1)
    if (isFolder) attrs['aria-expanded'] = String(r.open === true)
    if (current) attrs['aria-current'] = 'page'
    const twisty = el('span', { class: 'tt-notes-list-twisty' }, isFolder ? icon(r.open === true ? 'chevDown' : 'chevRight', 12) : null)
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
      // The open row's backlinks chip goes here (renderBacklinks), between the title and the ⋯.
      current ? el('span', { class: CHIP_SLOT }) : null,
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
    renderBacklinks()
  }

  let collapsed = false
  /**
   * Puts the open note's backlinks chip in its one place: the open row's slot while the list is open and that row
   * is shown, else the header's slot (folded strip, or the row hidden in a closed folder, so the chip never
   * vanishes). Only the two slots' contents change, never a row, so focus and the rows' identity stay.
   */
  function renderBacklinks(): void {
    if (signal.aborted) return
    const rowSlot = collapsed ? null : body.querySelector<HTMLElement>(`.${CHIP_SLOT}`)
    const chip = opts.backlinks()
    for (const slot of body.querySelectorAll<HTMLElement>(`.${CHIP_SLOT}`)) slot.replaceChildren()
    badgeSlot.replaceChildren()
    if (chip) (rowSlot ?? badgeSlot).appendChild(chip)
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

  /** What Ctrl+`key` does to row `i`, or null when the key means nothing there (an end, Main, ← at the top level). */
  function moveFor(key: string, i: number): (() => void) | null {
    const r = shown[i]
    const place = places[i]
    if (!r || !place) return null
    const siblings = counts.get(place.parentId) ?? 0
    if (key === 'ArrowUp') return place.index > 0 ? () => opts.onPlace(r.id, place.parentId, place.index - 1) : null
    if (key === 'ArrowDown') return place.index < siblings - 1 ? () => opts.onPlace(r.id, place.parentId, place.index + 1) : null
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

  // Click-to-keyboard: a pointer-down on the header or the list's empty space (not on a button, which keeps its
  // own focus, nor on a row, which the browser focuses itself) moves the focus to the Tab-stop row, the open
  // note's or the one last moved to, so the arrow keys work at once. The mousedown that follows is cancelled on
  // the same spots, or the browser would take that focus back to the page (a click on a non-focusable spot
  // blurs). A folded list's rows are hidden: nothing to focus.
  const isEmptySpot = (target: EventTarget | null): boolean =>
    target instanceof Element && !collapsed && !target.closest(`button, ${ROW}`)
  root.addEventListener('pointerdown', (e) => {
    if (!isEmptySpot(e.target)) return
    body.querySelector<HTMLElement>(`${ROW}[tabindex="0"]`)?.focus()
  }, { signal })
  root.addEventListener('mousedown', (e) => {
    if (isEmptySpot(e.target)) e.preventDefault()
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

  // This pane side's collapse, shared with the calendar (ui/side-column.ts), for the lifetime of this list;
  // unregistered in dispose().
  const unregisterSideColumn = registerSideColumn({
    store: opts.store, paneIdx: opts.paneIdx, el: root, toggle: toggleBtn,
    apply(isCollapsed, unfoldedInPlace) {
      collapsed = isCollapsed
      root.classList.toggle('tt-notes-list-collapsed', isCollapsed)
      // Fade the rows in only when the list unfolds in place (styles.css .tt-notes-list-reveal), not when a
      // module re-mounts it already open — that would blink the list on every note switch.
      if (unfoldedInPlace) root.classList.add('tt-notes-list-reveal')
      setIconButtonTitle(toggleBtn, t(lc, isCollapsed ? 'notes_list_show' : 'notes_list_hide'))
      toggleBtn.setAttribute('aria-expanded', String(!isCollapsed))
      // The chip moves between the open row and the folded strip.
      renderBacklinks()
    },
  })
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
    refreshBacklinks: renderBacklinks,
    reveal(id: string, revealOpts: { focus?: boolean; highlight?: boolean } = {}): void {
      if (signal.aborted) return
      // Show in list (and any other reveal): a folded list unfolds, as a click on its toggle would.
      if (collapsed) toggleSideColumn(opts.store, opts.paneIdx)
      refresh()
      const rowEl = rowEls().find((r) => r.dataset.itemId === id)
      rowEl?.scrollIntoView?.({ block: 'nearest' })
      if (revealOpts.focus !== true || !rowEl) return
      rowEl.focus()
      if (revealOpts.highlight !== true) return
      // Picked until the focus leaves this row (an arrow key, a click elsewhere). A rebuild replaces the element,
      // and with it the mark: the highlight is a pointer to where Show in list went, not a state to keep.
      rowEl.classList.add(PICKED)
      rowEl.addEventListener('focusout', () => rowEl.classList.remove(PICKED), { signal, once: true })
    },
    dispose(): void {
      lifetime.abort()
      unbindDragScroll()
      unregisterSideColumn()
    },
  }
}

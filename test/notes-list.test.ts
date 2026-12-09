import { readFileSync } from 'node:fs'
import { createNotesList, rowsUnchangedBy, type NotesListOpts, type NotesListRow } from '../src/ui/notes-list'
import { toggleSideColumn } from '../src/ui/side-column'
import { paneBody, placed, stubResizeObserver } from './resize-observer-stub'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'

const TREE: NotesListRow[] = [
  { id: 'main', kind: 'main', title: 'Team notes', depth: 0 },
  { id: 'f1', kind: 'folder', title: 'Projects', depth: 0, open: true },
  { id: 'n1', kind: 'note', title: 'Q1 kickoff', depth: 1 },
  { id: 'n2', kind: 'note', title: 'Retro', depth: 1 },
  { id: 'f2', kind: 'folder', title: 'Archive', depth: 0, open: false },
  { id: 'n3', kind: 'note', title: 'Loose', depth: 0 },
]

const FLAT: NotesListRow[] = [
  { id: 'main', kind: 'main', title: 'Main', depth: 0, badge: '1:1s' },
  { id: 'a', kind: 'note', title: 'Career plan', depth: 0 },
  { id: 'b', kind: 'note', title: 'Feedback', depth: 0 },
]

type Spies = { [K in 'onOpen' | 'onNew' | 'onRename' | 'onDelete' | 'onMenu' | 'onPlace' | 'onToggleFolder']: ReturnType<typeof vi.fn> }

function mount(rows: NotesListRow[], opts: { store?: Store; current?: string | null; paneIdx?: 0 | 1; parent?: HTMLElement; backlinks?: () => HTMLElement | null } = {}) {
  const store = opts.store ?? createStore(createEmptyDocument('en-US'))
  const spies: Spies = {
    onOpen: vi.fn(), onNew: vi.fn(), onRename: vi.fn(), onDelete: vi.fn(), onMenu: vi.fn(), onPlace: vi.fn(), onToggleFolder: vi.fn(),
  }
  const listOpts: NotesListOpts = {
    store, paneIdx: opts.paneIdx ?? 0, locale: 'en-US', heading: 'Team notes',
    rows: () => rows, currentId: () => opts.current ?? null, backlinks: opts.backlinks ?? (() => null),
    ...(spies as unknown as Pick<NotesListOpts, keyof Spies>),
  }
  const list = createNotesList(listOpts)
  ;(opts.parent ?? document.body).appendChild(list.root)
  return { store, spies, list }
}

/** The DataTransfer a browser hands every event of one drag (jsdom has none): dragstart writes it, drop reads it. */
function fakeTransfer(): DataTransfer {
  const data = new Map<string, string>()
  return {
    setData: (k: string, v: string) => { data.set(k, v) },
    getData: (k: string) => data.get(k) ?? '',
    effectAllowed: 'uninitialized', dropEffect: 'none',
  } as unknown as DataTransfer
}

function dragEvent(type: string, dt: DataTransfer): MouseEvent {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'dataTransfer', { value: dt })
  return ev
}

function row(root: HTMLElement, id: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(`.tt-notes-list-row[data-item-id="${id}"]`)
  if (!found) throw new Error(`row ${id} not found`)
  return found
}

function key(target: HTMLElement, k: string, init: KeyboardEventInit = {}): void {
  target.focus()
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('createNotesList', () => {
  test('renders main first and indents tree rows by depth', () => {
    const { list } = mount(TREE)
    const rows = Array.from(list.root.querySelectorAll<HTMLElement>('.tt-notes-list-row'))
    expect(rows.map((r) => r.dataset.itemId)).toEqual(['main', 'f1', 'n1', 'n2', 'f2', 'n3'])
    expect(rows[0]!.classList.contains('tt-notes-list-main')).toBe(true)
    expect(rows[0]!.getAttribute('draggable')).not.toBe('true') // Main stays put
    expect(row(list.root, 'n1').style.getPropertyValue('--depth')).toBe('1')
    expect(row(list.root, 'f1').style.getPropertyValue('--depth')).toBe('0')
    expect(row(list.root, 'f1').getAttribute('aria-expanded')).toBe('true')
    expect(row(list.root, 'f2').getAttribute('aria-expanded')).toBe('false')
    // Every list offers New folder: a person's notes are a tree as a team's are.
    expect(list.root.querySelector('.tt-notes-list-new-folder')).not.toBeNull()
    const flat = mount(FLAT)
    expect(flat.list.root.querySelector('.tt-notes-list-new-folder')).not.toBeNull()
    expect(row(flat.list.root, 'main').textContent).toContain('1:1s')
  })

  test('the current row is marked; null marks Main', () => {
    const { list } = mount(TREE, { current: 'n2' })
    expect(row(list.root, 'n2').classList.contains('tt-notes-list-current')).toBe(true)
    expect(row(list.root, 'main').classList.contains('tt-notes-list-current')).toBe(false)
    const other = mount(TREE, { current: null })
    expect(row(other.list.root, 'main').classList.contains('tt-notes-list-current')).toBe(true)
  })

  test('roles: a tree of treeitems (one level when there are no folders), aria-selected on the open note only', () => {
    const tree = mount(TREE, { current: 'n2' })
    expect(tree.list.root.querySelector('.tt-notes-list-body')!.getAttribute('role')).toBe('tree')
    const treeRows = Array.from(tree.list.root.querySelectorAll<HTMLElement>('.tt-notes-list-row'))
    expect(treeRows.every((r) => r.getAttribute('role') === 'treeitem')).toBe(true)
    expect(treeRows.map((r) => r.getAttribute('aria-selected'))).toEqual(['false', 'false', 'false', 'true', 'false', 'false'])
    const flat = mount(FLAT, { current: null })
    expect(flat.list.root.querySelector('.tt-notes-list-body')!.getAttribute('role')).toBe('tree')
    const flatRows = Array.from(flat.list.root.querySelectorAll<HTMLElement>('.tt-notes-list-row'))
    expect(flatRows.every((r) => r.getAttribute('role') === 'treeitem' && r.getAttribute('aria-level') === '1')).toBe(true)
    expect(flatRows.map((r) => r.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
  })

  test('Enter opens (Main as null), Space opens the menu, F2 renames, Delete deletes', () => {
    const { list, spies } = mount(TREE)
    key(row(list.root, 'n1'), 'Enter')
    expect(spies.onOpen).toHaveBeenLastCalledWith('n1')
    key(row(list.root, 'main'), 'Enter')
    expect(spies.onOpen).toHaveBeenLastCalledWith(null)
    key(row(list.root, 'f2'), 'Enter')
    expect(spies.onToggleFolder).toHaveBeenLastCalledWith('f2')
    key(row(list.root, 'n2'), ' ')
    expect(spies.onMenu).toHaveBeenLastCalledWith('n2', expect.any(Number), expect.any(Number))
    key(row(list.root, 'n2'), 'F2')
    expect(spies.onRename).toHaveBeenLastCalledWith('n2')
    key(row(list.root, 'n2'), 'Delete')
    expect(spies.onDelete).toHaveBeenLastCalledWith('n2')
    // Main has no rename or delete.
    key(row(list.root, 'main'), 'F2')
    key(row(list.root, 'main'), 'Delete')
    expect(spies.onRename).toHaveBeenCalledTimes(1)
    expect(spies.onDelete).toHaveBeenCalledTimes(1)
  })

  test('arrows walk the rows', () => {
    const { list } = mount(TREE)
    key(row(list.root, 'f1'), 'ArrowDown')
    expect(document.activeElement).toBe(row(list.root, 'n1'))
    key(row(list.root, 'n1'), 'ArrowUp')
    expect(document.activeElement).toBe(row(list.root, 'f1'))
    key(row(list.root, 'f1'), 'End')
    expect(document.activeElement).toBe(row(list.root, 'n3'))
  })

  test('Ctrl+ArrowDown calls onPlace with index+1', () => {
    const { list, spies } = mount(TREE)
    key(row(list.root, 'n1'), 'ArrowDown', { ctrlKey: true })
    expect(spies.onPlace).toHaveBeenLastCalledWith('n1', 'f1', 1)
    const flat = mount(FLAT)
    key(row(flat.list.root, 'a'), 'ArrowDown', { ctrlKey: true })
    expect(flat.spies.onPlace).toHaveBeenLastCalledWith('a', null, 1)
    // Up from the first note: nowhere to go (Main is pinned above it).
    key(row(flat.list.root, 'a'), 'ArrowUp', { ctrlKey: true })
    expect(flat.spies.onPlace).toHaveBeenCalledTimes(1)
    key(row(flat.list.root, 'b'), 'ArrowUp', { ctrlKey: true })
    expect(flat.spies.onPlace).toHaveBeenLastCalledWith('b', null, 0)
  })

  test('Ctrl+ArrowRight in a tree moves into the folder above', () => {
    const rows: NotesListRow[] = [
      { id: 'main', kind: 'main', title: 'Team notes', depth: 0 },
      { id: 'f1', kind: 'folder', title: 'Projects', depth: 0, open: true },
      { id: 'n1', kind: 'note', title: 'Q1 kickoff', depth: 1 },
      { id: 'n2', kind: 'note', title: 'Retro', depth: 1 },
      { id: 'n3', kind: 'note', title: 'Loose', depth: 0 },
    ]
    const { list, spies } = mount(rows)
    key(row(list.root, 'n3'), 'ArrowRight', { ctrlKey: true })
    expect(spies.onPlace).toHaveBeenLastCalledWith('n3', 'f1', 2) // last inside the folder

    // Into a closed folder: it opens first, so the moved note stays in view.
    const closed = mount(TREE)
    key(row(closed.list.root, 'n3'), 'ArrowRight', { ctrlKey: true })
    expect(closed.spies.onToggleFolder).toHaveBeenLastCalledWith('f2')
    expect(closed.spies.onPlace).toHaveBeenLastCalledWith('n3', 'f2', Number.MAX_SAFE_INTEGER)

    // Ctrl+Left moves out, just after the parent folder.
    key(row(closed.list.root, 'n1'), 'ArrowLeft', { ctrlKey: true })
    expect(closed.spies.onPlace).toHaveBeenLastCalledWith('n1', null, 1)
  })

  test('drag: onto a folder goes into it, onto Main goes first, never into itself', () => {
    const { list, spies } = mount(TREE)
    const dt = fakeTransfer()
    const fire = (id: string, type: string): MouseEvent => {
      const ev = dragEvent(type, dt)
      row(list.root, id).dispatchEvent(ev)
      return ev
    }
    // No layout in jsdom: a folder reads as its middle ("into"), a note as its lower half ("after").
    fire('n3', 'dragstart')
    fire('f1', 'drop')
    expect(spies.onPlace).toHaveBeenLastCalledWith('n3', 'f1', 2)
    fire('n3', 'dragstart')
    fire('main', 'drop')
    expect(spies.onPlace).toHaveBeenLastCalledWith('n3', null, 0)
    fire('n1', 'dragstart')
    fire('n2', 'drop')
    expect(spies.onPlace).toHaveBeenLastCalledWith('n1', 'f1', 1) // after n2, counted without n1
    expect(list.root.querySelector('[draggable="true"][data-item-id="main"]')).toBeNull()

    fire('f1', 'dragstart')
    expect(fire('n2', 'dragover').defaultPrevented).toBe(false) // its own contents refuse it
    expect(fire('n3', 'dragover').defaultPrevented).toBe(true)
    fire('f1', 'dragend')
    expect(spies.onPlace).toHaveBeenCalledTimes(3)
  })

  test('its toggle flips its own side of nav.sideCollapsed without marking the store dirty', () => {
    const { list, store } = mount(TREE, { paneIdx: 1 })
    const toggle = list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(toggle.title).toBe('Hide notes list (Alt+C)')
    toggle.click()
    expect(store.doc.nav.sideCollapsed).toEqual([false, true])
    expect(store.dirty).toBe(false)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    expect(toggle.title).toBe('Show notes list (Alt+C)')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggleSideColumn(store, 0) // the other side: this list stays folded
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    toggleSideColumn(store, 1)
    expect(store.doc.nav.sideCollapsed).toEqual([true, false])
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(list.root.classList.contains('tt-notes-list-reveal')).toBe(true) // only an unfold fades in
  })

  test('folding the list from a focused row puts focus on its toggle, by Alt+C or by the toggle itself', () => {
    // The folded list hides its rows (display: none): focus left on one would fall to <body>, and the arrows stop.
    const { list, store } = mount(TREE)
    const toggle = list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!
    const rowEl = (id: string): HTMLElement => list.root.querySelector<HTMLElement>(`.tt-notes-list-row[data-item-id="${id}"]`)!
    rowEl('n1').focus()
    toggleSideColumn(store, 0) // Alt+C (main.ts) toggles the focused pane's side
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    expect(document.activeElement).toBe(toggle)
    toggleSideColumn(store, 0) // unfolding moves nothing
    expect(document.activeElement).toBe(toggle)

    rowEl('n2').focus()
    toggle.click() // jsdom's click() does not focus the button: the fold itself must
    expect(document.activeElement).toBe(toggle)
    toggle.click()

    // Focus outside the list is not the list's to move.
    const outside = document.body.appendChild(document.createElement('button'))
    outside.focus()
    toggleSideColumn(store, 0)
    expect(document.activeElement).toBe(outside)
  })

  test('a narrow pane folds the list whatever the pref says, and a toggle click lifts it', async () => {
    const ro = stubResizeObserver()
    const body = paneBody()
    const { list, store } = mount(TREE, { parent: body })
    await placed()
    ro.report(body, 400)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    expect(store.doc.nav.sideCollapsed).toEqual([false, false]) // transient only

    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!.click()
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])

    // A manual collapse survives the fold coming and going.
    toggleSideColumn(store, 0)
    ro.report(body, 900)
    ro.report(body, 400)
    ro.report(body, 900)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    list.dispose()
  })

  test('a junk sideCollapsed reads as shown', () => {
    const store = createStore(createEmptyDocument('en-US'))
    ;(store.doc.nav as unknown as Record<string, unknown>).sideCollapsed = 'yes'
    const { list } = mount(TREE, { store })
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
  })

  test('refresh rebuilds rows and keeps focus on the same row', () => {
    let rows = TREE
    const store = createStore(createEmptyDocument('en-US'))
    const list = createNotesList({
      store, paneIdx: 0, locale: 'en-US', heading: 'Team notes', rows: () => rows, currentId: () => null, backlinks: () => null,
      onOpen() {}, onNew() {}, onRename() {}, onDelete() {}, onMenu() {}, onPlace() {}, onToggleFolder() {},
    })
    document.body.appendChild(list.root)
    row(list.root, 'n2').focus()
    rows = [TREE[0]!, TREE[1]!, TREE[3]!, TREE[2]!]
    list.refresh()
    expect(document.activeElement).toBe(row(list.root, 'n2'))
    expect(list.root.querySelectorAll('.tt-notes-list-row')).toHaveLength(4)
  })

  test('reveal unfolds a folded list', () => {
    const { list, store } = mount(TREE, { paneIdx: 1 })
    toggleSideColumn(store, 1)
    list.reveal('n1')
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
  })

  test('reveal with focus moves the focus and the Tab stop to the row', () => {
    const { list } = mount(TREE, { current: 'n1' })
    list.reveal('f2', { focus: true })
    expect(document.activeElement).toBe(row(list.root, 'f2'))
    expect(list.selectedId()).toBe('f2')
  })

  test('the header buttons ask for a new note or folder', () => {
    const { list, spies } = mount(TREE)
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    expect(spies.onNew).toHaveBeenLastCalledWith('note')
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-folder')!.click()
    expect(spies.onNew).toHaveBeenLastCalledWith('folder')
  })

  test('a rebuild mid-drag cannot leave a stale dragged row behind', () => {
    const { list, spies } = mount(TREE)
    const source = row(list.root, 'n3')
    source.dispatchEvent(new MouseEvent('dragstart', { bubbles: true, cancelable: true }))
    // A store change elsewhere rebuilds the rows: the drag source is detached, so its dragend no longer
    // bubbles to the list.
    list.refresh()
    expect(source.isConnected).toBe(false)
    source.dispatchEvent(new MouseEvent('dragend', { bubbles: true, cancelable: true }))
    // A later drag that did not start here (the other pane's list, a file) is not this list's to place.
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true })
    row(list.root, 'f1').dispatchEvent(over)
    expect(over.defaultPrevented).toBe(false)
    row(list.root, 'f1').dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true }))
    expect(spies.onPlace).not.toHaveBeenCalled()
    expect(list.root.querySelector('.tt-notes-list-dragging')).toBeNull()
  })

  test('a drop whose own data names another row is refused, so a stale drag cannot move the wrong note', () => {
    const { list, spies } = mount(TREE)
    // n3's drag never ended here (Chromium can skip dragend on a row detached mid-drag), and the drop that
    // follows belongs to another drag, of n1 from the other pane's list.
    row(list.root, 'n3').dispatchEvent(dragEvent('dragstart', fakeTransfer()))
    const other = fakeTransfer()
    other.setData('text/plain', 'n1')
    row(list.root, 'f1').dispatchEvent(dragEvent('drop', other))
    row(list.root, 'n3').dispatchEvent(dragEvent('dragstart', fakeTransfer()))
    row(list.root, 'f1').dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true })) // no data at all
    expect(spies.onPlace).not.toHaveBeenCalled()
    expect(list.root.querySelector('.tt-notes-list-dragging')).toBeNull()

    // Its own drag's data matches: placed.
    const own = fakeTransfer()
    row(list.root, 'n3').dispatchEvent(dragEvent('dragstart', own))
    row(list.root, 'f1').dispatchEvent(dragEvent('drop', own))
    expect(spies.onPlace).toHaveBeenLastCalledWith('n3', 'f1', 2)
  })

  test('a trailing drop zone puts a row last at the top level, even below an open folder', () => {
    const rows: NotesListRow[] = [
      { id: 'main', kind: 'main', title: 'Team notes', depth: 0 },
      { id: 'n3', kind: 'note', title: 'Loose', depth: 0 },
      { id: 'f1', kind: 'folder', title: 'Projects', depth: 0, open: true },
      { id: 'n1', kind: 'note', title: 'Q1 kickoff', depth: 1 },
    ]
    const { list, spies } = mount(rows)
    const end = list.root.querySelector<HTMLElement>('.tt-notes-list-end-drop')!
    expect(end).not.toBeNull()
    expect(end.matches('.tt-notes-list-row')).toBe(false)
    const dt = fakeTransfer()
    row(list.root, 'n1').dispatchEvent(dragEvent('dragstart', dt))
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true })
    end.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)
    expect(end.classList.contains('tt-notes-list-drop-end')).toBe(true)
    end.dispatchEvent(dragEvent('drop', dt))
    expect(spies.onPlace).toHaveBeenLastCalledWith('n1', null, Number.MAX_SAFE_INTEGER)
    expect(end.classList.contains('tt-notes-list-drop-end')).toBe(false)
    // It survives a rebuild, and refuses a drag that did not start in this list.
    list.refresh()
    const again = list.root.querySelector<HTMLElement>('.tt-notes-list-end-drop')!
    const foreign = new MouseEvent('dragover', { bubbles: true, cancelable: true })
    again.dispatchEvent(foreign)
    expect(foreign.defaultPrevented).toBe(false)
  })

  test('setHeading renames the heading and the list\'s accessible name', () => {
    const { list } = mount(FLAT)
    list.setHeading("Ana's notes")
    expect(list.root.querySelector('.tt-notes-list-heading')?.textContent).toBe("Ana's notes")
    expect(list.root.querySelector('.tt-notes-list-body')?.getAttribute('aria-label')).toBe("Ana's notes")
  })

  test('selectedId is the Tab-stop row: the current note, or the row the user moved to; null on Main', () => {
    const { list } = mount(TREE, { current: 'n2' })
    expect(list.selectedId()).toBe('n2')
    key(row(list.root, 'n2'), 'ArrowDown')
    expect(list.selectedId()).toBe('f2')
    key(row(list.root, 'main'), 'Home')
    expect(list.selectedId()).toBeNull()
  })

  test('rowsUnchangedBy: only a note-body edit leaves the rows alone', () => {
    expect(rowsUnchangedBy({ teamId: 'T1', sections: ['notes'] })).toBe(true)
    expect(rowsUnchangedBy({ teamId: 'T1' })).toBe(false)
    expect(rowsUnchangedBy({ teamId: 'T1', sections: ['notes', 'people'] })).toBe(false)
    expect(rowsUnchangedBy({ teamId: 'T1', sections: [] })).toBe(false)
    expect(rowsUnchangedBy(null)).toBe(false)
  })

  describe('backlinks chip', () => {
    const chip = (): HTMLElement => {
      const b = document.createElement('button')
      b.className = 'tt-backlinks-chip'
      b.textContent = '↩ 2'
      return b
    }

    test('the backlinks chip sits on the open row when the list is open, before its ⋯', () => {
      const { list } = mount(TREE, { current: 'n1', backlinks: chip })
      const cur = row(list.root, 'n1')
      const found = cur.querySelector('.tt-backlinks-chip')
      expect(found).not.toBeNull()
      const kids = Array.from(cur.querySelectorAll('.tt-backlinks-chip, .tt-notes-list-more-btn'))
      expect(kids.map((k) => k.className.includes('tt-backlinks-chip'))).toEqual([true, false])
      expect(list.root.querySelectorAll('.tt-backlinks-chip')).toHaveLength(1)
      expect(list.root.querySelector('.tt-notes-list-badge-slot .tt-backlinks-chip')).toBeNull()
    })

    test('on Main the chip sits on the Main row', () => {
      const { list } = mount(FLAT, { current: null, backlinks: chip })
      expect(row(list.root, 'main').querySelector('.tt-backlinks-chip')).not.toBeNull()
    })

    test('the backlinks chip sits under the toggle when the list is collapsed', () => {
      const { list, store } = mount(TREE, { current: 'n1', backlinks: chip })
      toggleSideColumn(store, 0)
      const slot = list.root.querySelector('.tt-notes-list-header > .tt-notes-list-badge-slot')!
      expect(slot.querySelector('.tt-backlinks-chip')).not.toBeNull()
      expect(slot.previousElementSibling?.classList.contains('tt-notes-list-toggle')).toBe(true)
      expect(list.root.querySelector('.tt-notes-list-body .tt-backlinks-chip')).toBeNull()
      // Unfolded again: back on the row.
      toggleSideColumn(store, 0)
      expect(slot.querySelector('.tt-backlinks-chip')).toBeNull()
      expect(row(list.root, 'n1').querySelector('.tt-backlinks-chip')).not.toBeNull()
    })

    test('the open note hidden in a closed folder keeps its chip, under the toggle', () => {
      const { list } = mount(TREE.filter((r) => r.id !== 'n1'), { current: 'n1', backlinks: chip })
      expect(list.root.querySelector('.tt-notes-list-badge-slot .tt-backlinks-chip')).not.toBeNull()
    })

    test('no chip (nothing mentions it) leaves both slots empty', () => {
      const { list } = mount(TREE, { current: 'n1' })
      expect(list.root.querySelector('.tt-backlinks-chip')).toBeNull()
    })

    test('refreshBacklinks keeps every row element identical', () => {
      let count = 1
      const { list } = mount(TREE, {
        current: 'n1',
        backlinks: () => {
          if (count === 0) return null
          const b = chip()
          b.textContent = `↩ ${count}`
          return b
        },
      })
      const before = Array.from(list.root.querySelectorAll('.tt-notes-list-row'))
      row(list.root, 'n2').focus()
      count = 3
      list.refreshBacklinks()
      const after = Array.from(list.root.querySelectorAll('.tt-notes-list-row'))
      after.forEach((r, i) => expect(r).toBe(before[i]))
      expect(row(list.root, 'n1').querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 3')
      expect(document.activeElement).toBe(row(list.root, 'n2'))
      count = 0
      list.refreshBacklinks()
      expect(list.root.querySelector('.tt-backlinks-chip')).toBeNull()
    })
  })

  describe('click-to-keyboard', () => {
    const pointerdown = (target: Element): MouseEvent => {
      const ev = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
      target.dispatchEvent(ev)
      return ev
    }
    const mousedown = (target: Element): MouseEvent => {
      const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
      target.dispatchEvent(ev)
      return ev
    }

    test('a pointerdown on the list header or empty space focuses the Tab-stop row, so arrows work at once', () => {
      const { list, spies } = mount(TREE, { current: 'n1' })
      const body = list.root.querySelector<HTMLElement>('.tt-notes-list-body')!
      pointerdown(body)
      expect(document.activeElement).toBe(row(list.root, 'n1'))
      expect(row(list.root, 'n1').getAttribute('tabindex')).toBe('0')
      // The mousedown after it must not take the focus back to the page (a click on a non-focusable spot would).
      expect(mousedown(body).defaultPrevented).toBe(true)

      ;(document.activeElement as HTMLElement).blur()
      pointerdown(list.root.querySelector('.tt-notes-list-end-drop')!)
      expect(document.activeElement).toBe(row(list.root, 'n1'))

      // The last row the user moved to is the Tab stop, so a click on empty space returns there.
      key(row(list.root, 'n1'), 'ArrowDown')
      ;(document.activeElement as HTMLElement).blur()
      pointerdown(list.root.querySelector('.tt-notes-list-heading')!)
      expect(document.activeElement).toBe(row(list.root, 'n2'))
      key(document.activeElement as HTMLElement, 'Enter')
      expect(spies.onOpen).toHaveBeenCalledWith('n2')
    })

    test('a pointerdown on a header button, a row or its ⋯ leaves the focus to them', () => {
      const { list } = mount(TREE, { current: 'n1' })
      const newNote = list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!
      newNote.focus()
      expect(pointerdown(newNote).defaultPrevented).toBe(false)
      expect(mousedown(newNote).defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(newNote)
      // A row: the browser focuses the row itself (it is focusable); the list does not redirect it to the stop.
      const r = row(list.root, 'n3')
      pointerdown(r)
      expect(mousedown(r).defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(newNote)
      const more = r.querySelector('.tt-notes-list-more-btn')!
      pointerdown(more)
      expect(mousedown(more).defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(newNote)
    })

    test('a folded list does not reach for its hidden rows', () => {
      const { list, store } = mount(TREE, { current: 'n1' })
      toggleSideColumn(store, 0)
      pointerdown(list.root.querySelector('.tt-notes-list-header')!)
      expect(document.activeElement).toBe(document.body)
    })
  })

  test('reveal with highlight focuses the row and marks it picked until it loses focus', () => {
    const { list } = mount(TREE, { current: 'n1' })
    list.reveal('f2', { focus: true, highlight: true })
    const f2 = row(list.root, 'f2')
    expect(document.activeElement).toBe(f2)
    expect(f2.getAttribute('tabindex')).toBe('0')
    expect(f2.classList.contains('tt-notes-list-picked')).toBe(true)
    // The open note keeps its own current styling.
    expect(row(list.root, 'n1').classList.contains('tt-notes-list-current')).toBe(true)
    key(f2, 'ArrowDown')
    expect(f2.classList.contains('tt-notes-list-picked')).toBe(false)
    // Without highlight nothing is picked.
    list.reveal('f1', { focus: true })
    expect(list.root.querySelector('.tt-notes-list-picked')).toBeNull()
  })

  test('dispose removes listeners', async () => {
    const ro = stubResizeObserver()
    const body = paneBody()
    const { list, spies } = mount(TREE, { parent: body })
    await placed()
    expect(ro.liveCount()).toBe(1)
    list.dispose()
    key(row(list.root, 'n1'), 'Enter')
    key(row(list.root, 'n1'), 'ArrowDown', { ctrlKey: true })
    row(list.root, 'n1').click()
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!.click()
    expect(spies.onOpen).not.toHaveBeenCalled()
    expect(spies.onPlace).not.toHaveBeenCalled()
    expect(spies.onNew).not.toHaveBeenCalled()
    // Unregistered from the narrow fold too.
    expect(ro.liveCount()).toBe(0)
    ro.report(body, 400)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
  })
})

// axe (e2e/a11y.spec.ts) measured the badge's --muted on the current row's --selected wash below AA in several palettes.
test("the badge on the current row reads in full text color, not --muted", () => {
  const css = readFileSync('styles.css', 'utf-8')
  const at = css.indexOf('.tt-notes-list-current .tt-notes-list-badge {')
  expect(at).toBeGreaterThan(-1)
  expect(css.slice(at, css.indexOf('}', at))).toMatch(/color: var\(--fg\)/)
})

test('styles: Show in list picks with --selected, the folded strip stacks toggle and chip, the toggle stands --sp-2 off the heading', () => {
  const css = readFileSync('styles.css', 'utf-8')
  const rule = (sel: string): string => {
    const at = css.indexOf(`${sel} {`)
    expect(at, sel).toBeGreaterThan(-1)
    return css.slice(at, css.indexOf('}', at))
  }
  expect(rule('.tt-notes-list-row.tt-notes-list-picked')).toContain('background: var(--selected)')
  expect(rule('.tt-notes-list-collapsed .tt-notes-list-header')).toContain('flex-direction: column')
  // The header's --sp-1 gap plus the toggle's --sp-1 margin.
  expect(rule('.tt-notes-list-header')).toContain('gap: var(--sp-1)')
  expect(rule('.tt-notes-list-toggle')).toContain('margin-right: var(--sp-1)')
})

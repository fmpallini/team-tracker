import { createNotesList, setNotesListSpaceConstrained, toggleNotesList, type NotesListOpts, type NotesListRow } from '../src/ui/notes-list'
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

function mount(rows: NotesListRow[], opts: { tree?: boolean; store?: Store; current?: string | null } = {}) {
  const store = opts.store ?? createStore(createEmptyDocument('en-US'))
  const spies: Spies = {
    onOpen: vi.fn(), onNew: vi.fn(), onRename: vi.fn(), onDelete: vi.fn(), onMenu: vi.fn(), onPlace: vi.fn(), onToggleFolder: vi.fn(),
  }
  const listOpts: NotesListOpts = {
    store, locale: 'en-US', heading: 'Team notes', tree: opts.tree ?? true,
    rows: () => rows, currentId: () => opts.current ?? null,
    ...(spies as unknown as Pick<NotesListOpts, keyof Spies>),
  }
  const list = createNotesList(listOpts)
  document.body.appendChild(list.root)
  return { store, spies, list }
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
  setNotesListSpaceConstrained(false)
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
    // The tree header offers New folder; the flat person list does not.
    expect(list.root.querySelector('.tt-notes-list-new-folder')).not.toBeNull()
    const flat = mount(FLAT, { tree: false })
    expect(flat.list.root.querySelector('.tt-notes-list-new-folder')).toBeNull()
    expect(row(flat.list.root, 'main').textContent).toContain('1:1s')
  })

  test('the current row is marked; null marks Main', () => {
    const { list } = mount(TREE, { current: 'n2' })
    expect(row(list.root, 'n2').classList.contains('tt-notes-list-current')).toBe(true)
    expect(row(list.root, 'main').classList.contains('tt-notes-list-current')).toBe(false)
    const other = mount(TREE, { current: null })
    expect(row(other.list.root, 'main').classList.contains('tt-notes-list-current')).toBe(true)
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
    const flat = mount(FLAT, { tree: false })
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
    const fire = (id: string, type: string): MouseEvent => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true })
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

  test('toggleNotesList flips nav.notesListCollapsed without marking the store dirty', () => {
    const { list, store } = mount(TREE)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    toggleNotesList(store)
    expect(store.doc.nav.notesListCollapsed).toBe(true)
    expect(store.dirty).toBe(false)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    toggleNotesList(store)
    expect(store.doc.nav.notesListCollapsed).toBe(false)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(list.root.classList.contains('tt-notes-list-reveal')).toBe(true) // only an unfold fades in
  })

  test('a constrained window folds the list whatever the pref says, and a toggle click lifts it', () => {
    const { list, store } = mount(TREE)
    setNotesListSpaceConstrained(true)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
    expect(store.doc.nav.notesListCollapsed).toBe(false) // transient only

    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!.click()
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(store.doc.nav.notesListCollapsed).toBe(false)

    // A manual collapse survives the constraint coming and going.
    toggleNotesList(store)
    setNotesListSpaceConstrained(true)
    setNotesListSpaceConstrained(false)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(true)
  })

  test('a junk notesListCollapsed reads as shown', () => {
    const store = createStore(createEmptyDocument('en-US'))
    ;(store.doc.nav as unknown as Record<string, unknown>).notesListCollapsed = 'yes'
    const { list } = mount(TREE, { store })
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
  })

  test('refresh rebuilds rows and keeps focus on the same row', () => {
    let rows = TREE
    const store = createStore(createEmptyDocument('en-US'))
    const list = createNotesList({
      store, locale: 'en-US', heading: 'Team notes', tree: true, rows: () => rows, currentId: () => null,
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
    const { list, store } = mount(TREE)
    toggleNotesList(store)
    list.reveal('n1')
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(store.doc.nav.notesListCollapsed).toBe(false)
  })

  test('the header buttons ask for a new note or folder', () => {
    const { list, spies } = mount(TREE)
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    expect(spies.onNew).toHaveBeenLastCalledWith('note')
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-folder')!.click()
    expect(spies.onNew).toHaveBeenLastCalledWith('folder')
  })

  test('dispose removes listeners', () => {
    const { list, spies } = mount(TREE)
    list.dispose()
    key(row(list.root, 'n1'), 'Enter')
    key(row(list.root, 'n1'), 'ArrowDown', { ctrlKey: true })
    row(list.root, 'n1').click()
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    list.root.querySelector<HTMLButtonElement>('.tt-notes-list-toggle')!.click()
    expect(spies.onOpen).not.toHaveBeenCalled()
    expect(spies.onPlace).not.toHaveBeenCalled()
    expect(spies.onNew).not.toHaveBeenCalled()
    // Unregistered from the narrow-window fold too.
    setNotesListSpaceConstrained(true)
    expect(list.root.classList.contains('tt-notes-list-collapsed')).toBe(false)
  })
})

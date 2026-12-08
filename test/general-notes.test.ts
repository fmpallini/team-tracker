import { renderGeneralNotes } from '../src/modules/general-notes'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { createSearchIndex } from '../src/core/search'
import { NEW_ITEM_EVENT, NEW_NOTE_EVENT, REVEAL_NOTE_FOLDER_EVENT, type PaneManager, type ModuleCtx } from '../src/ui/panes'
import { t } from '../src/core/i18n'
import { placed, stubResizeObserver } from './resize-observer-stub'
import type { Loc, Team } from '../src/core/types'
import { disposeContainer } from '../src/modules/lifecycle'
import { placeNode, removeNode, resolveNoteLoc } from '../src/core/notes'
import { NOTE_ACTION_EVENT } from '../src/ui/note-menu'

function fakePM(): PaneManager & { calls: { idx: 0 | 1; loc: Loc }[] } {
  const calls: { idx: 0 | 1; loc: Loc }[] = []
  return {
    calls,
    openInPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc }) },
    openBothPanes: () => {},
    openInFocused: () => {},
    openInSecondaryPane: () => 0,
    toggleSplit: () => {},
    renderAll: () => {},
    registerModule: () => {},
    setSplitSpaceConstrained: () => {},
    dispose: () => {},
  }
}

function makeTeam(overrides: Partial<Team> = {}): Team {
  return {
    id: 'T1', name: 'Team 1', emoji: '🚀',
    stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {},
    generalNotes: '',
    ...overrides,
  }
}

/** Every container `setup` made, so afterEach can tear down what was rendered into it (person-notes.test.ts). */
const mounted: HTMLElement[] = []

function setup(team: Team): { container: HTMLElement; store: Store; pm: ReturnType<typeof fakePM> } {
  const doc = createEmptyDocument('en-US')
  doc.teams.push(team)
  doc.nav.activeTeamId = team.id
  const store = createStore(doc)
  const pm = fakePM()
  const container = document.createElement('div')
  document.body.appendChild(container)
  mounted.push(container)
  return { container, store, pm }
}

function render(container: HTMLElement, loc: Loc, store: Store, pm: PaneManager, paneIdx: 0 | 1 = 0): void {
  const searchIndex = createSearchIndex(() => store.doc, () => store.rev)
  const ctx: ModuleCtx = { store, pm, paneIdx, locale: 'en-US', searchIndex, saveStatus: { requestPillAction: () => {}, subscribeSaveState: () => () => {} } }
  renderGeneralNotes(container, loc, ctx)
}

function editorEl(container: HTMLElement): HTMLElement {
  const found = container.querySelector<HTMLElement>('.editor')
  if (!found) throw new Error('.editor not found')
  return found
}

function setBlockText(editor: HTMLElement, text: string): void {
  editor.innerHTML = `<div>${text}</div>`
  const textNode = editor.firstChild!.firstChild as Text | null
  const range = document.createRange()
  if (textNode) range.setStart(textNode, textNode.textContent!.length)
  else range.setStart(editor.firstChild!, 0)
  range.collapse(true)
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
}

function fireInput(editor: HTMLElement): void {
  editor.dispatchEvent(new Event('input', { bubbles: true }))
}

afterEach(() => {
  for (const container of mounted.splice(0)) disposeContainer(container)
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('renderGeneralNotes', () => {
  test('loads existing generalNotes content into the editor', () => {
    const team = makeTeam({ generalNotes: '## Team scratchpad' })
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm)

    expect(container.querySelector('.editor h2')?.textContent).toBe('Team scratchpad')
  })

  test('renders an empty editor when generalNotes is undefined (older-doc case)', () => {
    const team = makeTeam()
    delete (team as { generalNotes?: string }).generalNotes
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    expect(() => render(container, loc, store, pm)).not.toThrow()
    expect(editorEl(container).textContent).toBe('')
  })

  test('onChange persists the edited markdown into team.generalNotes', () => {
    vi.useFakeTimers()
    const team = makeTeam()
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm)

    setBlockText(editorEl(container), 'New note')
    fireInput(editorEl(container))
    vi.advanceTimersByTime(400)

    expect(store.doc.teams[0]!.generalNotes).toBe('New note')
  })

  test('onChange scopes its store update to { teamId, sections: ["notes"] } so unrelated panes are not rebuilt', () => {
    vi.useFakeTimers()
    const team = makeTeam()
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm)

    const seen: unknown[] = []
    store.subscribe((scope) => seen.push(scope))

    setBlockText(editorEl(container), 'New note')
    fireInput(editorEl(container))
    vi.advanceTimersByTime(400)

    expect(seen).toEqual([{ teamId: 'T1', sections: ['notes'] }])
  })

  test('clearing the notes (whitespace-only) persists an empty string', () => {
    vi.useFakeTimers()
    const team = makeTeam({ generalNotes: 'existing' })
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm)

    setBlockText(editorEl(container), '   ')
    fireInput(editorEl(container))
    vi.advanceTimersByTime(400)

    expect(store.doc.teams[0]!.generalNotes).toBe('')
  })

  test('double render into the same container disposes the previous instance: no duplicate @ dropdowns', () => {
    const team = makeTeam()
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }

    render(container, loc, store, pm)
    setBlockText(editorEl(container), '@')
    fireInput(editorEl(container))
    expect(document.querySelectorAll('.tt-atref-dropdown')).toHaveLength(1)

    container.innerHTML = ''
    render(container, loc, store, pm)
    setBlockText(editorEl(container), '@')
    fireInput(editorEl(container))

    expect(document.querySelectorAll('.tt-atref-dropdown')).toHaveLength(1)
  })

  test('template picker only offers scope:any templates', () => {
    vi.useFakeTimers()
    const team = makeTeam()
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm)

    setBlockText(editorEl(container), '/')
    fireInput(editorEl(container))

    const items = document.querySelectorAll('.tt-atref-item')
    expect(items.length).toBe(4) // only the scope:'any' builtins (Meeting, Weekly status, Decision, Retro) out of the 8 builtins
    ;(items[0] as HTMLElement).click()
    vi.advanceTimersByTime(500)

    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    expect(store.doc.teams[0]!.generalNotes).toBeTruthy()
  })

  test('clicking a ref chip navigates via makeRefClickHandler using the pane it was mounted in', () => {
    const team = makeTeam({
      stakeholders: [{ id: 'stk-1', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
      generalNotes: '@[Carla](person:stk-1) ',
    })
    const { container, store, pm } = setup(team)
    const loc: Loc = { teamId: 'T1', ref: { kind: 'general' } }
    render(container, loc, store, pm, 1)

    const chip = container.querySelector<HTMLAnchorElement>('a.ref')!
    chip.click()

    expect(pm.calls).toEqual([{ idx: 1, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } } }])
  })

  test('renaming a milestone mentioned here live-updates its @mention chip in place', () => {
    const team = makeTeam({ generalNotes: 'See @[Old](milestone:m1) soon' })
    team.milestones.push({ id: 'm1', date: '2026-08-04', title: 'Old', done: false, followup: '' })
    const { container, store, pm } = setup(team)
    render(container, { teamId: 'T1', ref: { kind: 'general' } }, store, pm)
    const chip = container.querySelector<HTMLElement>('a.ref[data-ref="milestone:m1"]')!

    store.update((d) => { d.teams[0]!.milestones[0]!.title = 'New' }, { teamId: 'T1' })

    const after = container.querySelector<HTMLElement>('a.ref[data-ref="milestone:m1"]')!
    expect(after).toBe(chip)
    expect(after.textContent).toBe('@New')
  })

  test('its own keystrokes (notes-scoped) leave the editor DOM alone', () => {
    const team = makeTeam({ generalNotes: 'See @[Old](milestone:m1)' })
    team.milestones.push({ id: 'm1', date: '2026-08-04', title: 'Old', done: false, followup: '' })
    const { container, store, pm } = setup(team)
    render(container, { teamId: 'T1', ref: { kind: 'general' } }, store, pm)
    const editor = editorEl(container)
    const spy = vi.spyOn(editor, 'querySelectorAll')

    store.update((d) => { d.teams[0]!.generalNotes = 'typed' }, { teamId: 'T1', sections: ['notes'] })

    expect(spy).not.toHaveBeenCalled()
  })
})

describe('team notes tree', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView
  beforeEach(() => { Element.prototype.scrollIntoView = () => {} })
  afterEach(() => { Element.prototype.scrollIntoView = originalScrollIntoView })

  const TEAM_LOC: Loc = { teamId: 'T1', ref: { kind: 'general' } }
  const noteLoc = (noteId: string): Loc => ({ teamId: 'T1', ref: { kind: 'general', noteId } })

  /** Team notes, then Projects (Q1 kickoff, Archive (Old)) and a loose note; a daily note mentions Q1 kickoff and Team notes. */
  function treeTeam(): Team {
    return makeTeam({
      generalNotes: 'team body',
      noteTree: [
        { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
        { id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: 'f1', order: 0, body: 'kickoff body' },
        { id: 'f2', kind: 'folder', title: 'Archive', parentId: 'f1', order: 1, body: '' },
        { id: 'n3', kind: 'note', title: 'Old', parentId: 'f2', order: 0, body: '' },
        { id: 'n2', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' },
      ],
      dailyNotes: { '2026-12-01': 'See @[Q1 kickoff](tnote:n1) and @[Team notes](tnote:main)' },
    })
  }
  const team = (store: Store): Team => store.doc.teams[0]!
  const node = (store: Store, id: string) => team(store).noteTree!.find((n) => n.id === id)

  /** A pane manager that remounts the container on openInPane, as ui/panes.ts's renderBody does (resolving stale refs). */
  function remountingPM(container: HTMLElement, store: Store): ReturnType<typeof fakePM> {
    const pm = fakePM()
    pm.openInPane = (idx: 0 | 1, loc: Loc) => {
      pm.calls.push({ idx, loc })
      disposeContainer(container)
      container.innerHTML = ''
      render(container, resolveNoteLoc(store.doc, loc), store, pm, idx)
    }
    return pm
  }
  const rowIds = (container: HTMLElement): string[] =>
    Array.from(container.querySelectorAll<HTMLElement>('.tt-notes-list-row')).map((r) => r.dataset.itemId!)
  const row = (container: HTMLElement, id: string): HTMLElement => container.querySelector<HTMLElement>(`.tt-notes-list-row[data-item-id="${id}"]`)!
  function saveName(name: string): void {
    const input = document.querySelector<HTMLInputElement>('input[name="tt-note-name"]')!
    input.value = name
    Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-modal-buttons button')).find((b) => b.textContent?.includes('Save'))!.click()
  }
  function key(target: HTMLElement, k: string, init: KeyboardEventInit = {}): void {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
  }

  test('the list shows Team notes first, then the tree depth-first, beside the editor', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    expect(container.querySelector('.tt-notes-list-heading')?.textContent).toBe('Team notes')
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n3', 'n2'])
    expect(row(container, 'main').querySelector('.tt-notes-list-title')?.textContent).toBe('Team notes')
    expect(row(container, 'main').classList.contains('tt-notes-list-current')).toBe(true)
    expect(row(container, 'n3').style.getPropertyValue('--depth')).toBe('2')
    expect(editorEl(container).textContent).toBe('team body')
    expect(container.querySelector('.tt-notes-list')?.nextElementSibling?.contains(editorEl(container))).toBe(true)
  })

  test('a damaged tree (cycle, missing parent) still lists every node, at the top level', () => {
    const t = makeTeam({
      noteTree: [
        { id: 'a', kind: 'folder', title: 'A', parentId: 'b', order: 0, body: '' },
        { id: 'b', kind: 'folder', title: 'B', parentId: 'a', order: 1, body: '' },
        { id: 'c', kind: 'note', title: 'C', parentId: 'gone', order: 2, body: '' },
      ],
    })
    const { container, store, pm } = setup(t)
    render(container, TEAM_LOC, store, pm)
    expect(rowIds(container).sort()).toEqual(['a', 'b', 'c', 'main'])
  })

  test('typing in a team note writes node.body', () => {
    vi.useFakeTimers()
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    expect(editorEl(container).textContent).toBe('kickoff body')
    expect(row(container, 'n1').classList.contains('tt-notes-list-current')).toBe(true)

    const seen: unknown[] = []
    store.subscribe((scope) => seen.push(scope))
    setBlockText(editorEl(container), 'Agenda')
    fireInput(editorEl(container))
    vi.advanceTimersByTime(400)

    expect(node(store, 'n1')!.body).toBe('Agenda')
    expect(team(store).generalNotes).toBe('team body')
    expect(seen).toEqual([{ teamId: 'T1', sections: ['notes'] }])
  })

  test('typing in a team note keeps the editor node, its focus and caret, and leaves the side list unbuilt', () => {
    // The spec's anti-goal: a keystroke must never re-render the side list or the editor and steal the caret.
    vi.useFakeTimers()
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    const editor = editorEl(container)
    const rowsBefore = rowIds(container).map((id) => row(container, id))
    editor.focus()
    setBlockText(editor, 'Agenda')
    const caret = window.getSelection()!.getRangeAt(0)
    const [caretNode, caretOffset] = [caret.startContainer, caret.startOffset]
    const seen: unknown[] = []
    store.subscribe((scope) => seen.push(scope))
    fireInput(editor)
    vi.advanceTimersByTime(400)

    expect(seen).toEqual([{ teamId: 'T1', sections: ['notes'] }])
    expect(editorEl(container)).toBe(editor)
    expect(document.activeElement).toBe(editor)
    const after = window.getSelection()!.getRangeAt(0)
    expect([after.startContainer, after.startOffset]).toEqual([caretNode, caretOffset])
    rowIds(container).forEach((id, i) => expect(row(container, id)).toBe(rowsBefore[i]))
  })

  test('a note-body edit leaves the side list alone; a title change rebuilds it', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    const before = row(container, 'n1')
    store.update((d) => { d.teams[0]!.noteTree![1]!.body = 'typed' }, { teamId: 'T1', sections: ['notes'] })
    expect(row(container, 'n1')).toBe(before)
    store.update((d) => { d.teams[0]!.noteTree![1]!.title = 'Kickoff' }, { teamId: 'T1' })
    expect(row(container, 'n1').textContent).toContain('Kickoff')
  })

  test('the open note moved into a closed folder (same team) opens that folder, so its row stays in view, focus untouched', () => {
    const { container, store, pm } = setup(treeTeam())
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f2'] })
    render(container, noteLoc('n2'), store, pm)
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n2'])
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    store.update((d) => { placeNode(d.teams[0]!.noteTree!, 'n2', 'f2', 0) }, { teamId: 'T1' })
    expect(store.doc.nav.collapsedNoteFolders).toEqual([])
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n2', 'n3'])
    expect(row(container, 'n2').classList.contains('tt-notes-list-current')).toBe(true)
    expect(document.activeElement).toBe(outside)
    expect(store.dirty).toBe(true) // the move itself; opening the folder is nav only
    // A folder closed by hand afterwards stays closed: only a change of the open note's path opens it.
    row(container, 'f2').click()
    store.update((d) => { d.teams[0]!.noteTree!.find((n) => n.id === 'n1')!.title = 'Renamed' }, { teamId: 'T1' })
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f2'])
    outside.remove()
  })

  test('collapsing a folder hides its children and does not mark dirty', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    row(container, 'f1').click()
    expect(rowIds(container)).toEqual(['main', 'f1', 'n2'])
    expect(row(container, 'f1').getAttribute('aria-expanded')).toBe('false')
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f1'])
    expect(store.dirty).toBe(false)
    row(container, 'f1').click()
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n3', 'n2'])
    expect(store.doc.nav.collapsedNoteFolders).toEqual([])
  })

  test('junk in collapsedNoteFolders is ignored', () => {
    const { container, store, pm } = setup(treeTeam())
    ;(store.doc.nav as unknown as Record<string, unknown>).collapsedNoteFolders = 'f1'
    render(container, TEAM_LOC, store, pm)
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n3', 'n2'])
    ;(store.doc.nav as unknown as Record<string, unknown>).collapsedNoteFolders = [7, null, 'f2']
    row(container, 'f1').click() // closes f1, keeping f2 closed and dropping the junk
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f2', 'f1'])
  })

  test('the other pane\'s list follows a folder toggled here', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    const other = document.createElement('div')
    document.body.appendChild(other)
    mounted.push(other)
    render(other, noteLoc('n2'), store, pm, 1)
    row(container, 'f1').click()
    expect(rowIds(other)).toEqual(['main', 'f1', 'n2'])
  })

  test('Ctrl+Right into a closed folder opens it and moves the note in', () => {
    const { container, store, pm } = setup(treeTeam())
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f1'] })
    render(container, TEAM_LOC, store, pm)
    key(row(container, 'n2'), 'ArrowRight', { ctrlKey: true })
    expect(store.doc.nav.collapsedNoteFolders).toEqual([])
    expect(node(store, 'n2')!.parentId).toBe('f1')
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n3', 'n2'])
    expect(row(container, 'n2').style.getPropertyValue('--depth')).toBe('1')
  })

  test('New note inside the current folder', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    const seen: unknown[] = []
    store.subscribe((scope) => seen.push(scope))
    container.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    saveName('Q2 kickoff')
    const created = team(store).noteTree!.find((n) => n.title === 'Q2 kickoff')!
    expect(created.kind).toBe('note')
    expect(created.parentId).toBe('f1')
    expect(seen[0]).toEqual({ teamId: 'T1' })
    expect(pm.calls.at(-1)).toEqual({ idx: 0, loc: noteLoc(created.id) })
  })

  test('New note goes into the selected folder row first, and top level from Team notes', () => {
    const { container, store, pm } = setup(treeTeam())
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f2'] })
    render(container, TEAM_LOC, store, pm)
    container.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    saveName('Top')
    expect(team(store).noteTree!.find((n) => n.title === 'Top')!.parentId).toBeNull()

    row(container, 'f2').focus()
    container.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    saveName('Inside')
    expect(team(store).noteTree!.find((n) => n.title === 'Inside')!.parentId).toBe('f2')
    // The closed folder opens, so the new (open) note shows in the list.
    expect(store.doc.nav.collapsedNoteFolders).toEqual([])
  })

  test('New folder goes into the open note\'s folder and is revealed, not opened', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    container.querySelector<HTMLButtonElement>('.tt-notes-list-new-folder')!.click()
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('New folder')
    saveName('Plans')
    const created = team(store).noteTree!.find((n) => n.title === 'Plans')!
    expect(created.kind).toBe('folder')
    expect(created.parentId).toBe('f1')
    expect(pm.calls).toEqual([])
    expect(document.activeElement).toBe(row(container, created.id))
    expect(rowIds(container)).toContain(created.id)
  })

  test('Rename from the row menu renames a folder; Team notes has only Duplicate and Copy to…', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    row(container, 'f1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item'))
    expect(items.map((b) => b.textContent)).toEqual(['New note here', 'New subfolder here', 'Duplicate', 'Copy to…', 'Move to…', 'Rename', 'Delete'])
    items[5]!.click()
    saveName('Work')
    expect(node(store, 'f1')!.title).toBe('Work')
    expect(row(container, 'f1').textContent).toContain('Work')

    row(container, 'main').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    expect(Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.textContent)).toEqual(['Duplicate', 'Copy to…'])
  })

  test('Move to… within the team keeps the open note in place; to another team the pane goes to Team notes', () => {
    const { container, store } = setup(treeTeam())
    store.update((d) => { d.teams.push(makeTeam({ id: 'T2', name: 'Team 2', noteTree: [] })) })
    const pm = remountingPM(container, store)
    render(container, noteLoc('n1'), store, pm)
    const moveTo = (teamId: string, optionIndex: number): void => {
      row(container, 'f1').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item')).find((b) => b.textContent === 'Move to…')!.click()
      const [teamSel, folderSel] = Array.from(document.querySelectorAll<HTMLSelectElement>('.tt-modal-dialog select'))
      teamSel!.value = teamId
      teamSel!.dispatchEvent(new Event('change', { bubbles: true }))
      folderSel!.selectedIndex = optionIndex
      Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-modal-dialog button')).find((b) => b.textContent === 'Move')!.click()
    }
    moveTo('T1', 0) // the top level: Projects goes last, after Loose
    expect(pm.calls).toEqual([])
    expect(rowIds(container).indexOf('f1')).toBeGreaterThan(rowIds(container).indexOf('n2'))

    moveTo('T2', 0)
    expect(pm.calls.at(-1)!.loc).toEqual(TEAM_LOC)
    expect(store.doc.teams[1]!.noteTree!.map((n) => n.title)).toEqual(['Projects', 'Q1 kickoff', 'Archive', 'Old'])
    expect(store.doc.teams[0]!.dailyNotes['2026-12-01']).toBe('See ~Q1 kickoff~ and @[Team notes](tnote:main)')
  })

  test('Rename and Delete asked through NOTE_ACTION_EVENT (the breadcrumb ▾) run the list\'s own flows', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    container.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'rename', id: 'n2' } }))
    saveName('Tidy')
    expect(node(store, 'n2')!.title).toBe('Tidy')
    container.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'delete', id: 'f1' } }))
    expect(node(store, 'f1')).toBeUndefined()
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Folder deleted with 2 notes')
  })

  test('deleting a folder with the open note inside lands on Team notes; Undo restores the subtree and a daily-note mention', () => {
    const { container, store } = setup(treeTeam())
    const pm = remountingPM(container, store)
    render(container, noteLoc('n1'), store, pm)

    key(row(container, 'f1'), 'Delete')

    expect(pm.calls.map((c) => c.loc)).toEqual([TEAM_LOC])
    expect(editorEl(container).textContent).toBe('team body')
    expect(team(store).noteTree!.map((n) => n.id)).toEqual(['n2'])
    expect(team(store).dailyNotes['2026-12-01']).not.toContain('tnote:n1')
    expect(rowIds(container)).toEqual(['main', 'n2'])
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Folder deleted with 2 notes')

    document.querySelector<HTMLButtonElement>('.tt-toast-action')!.click()
    expect(team(store).noteTree!.map((n) => n.id).sort()).toEqual(['f1', 'f2', 'n1', 'n2', 'n3'])
    expect(team(store).dailyNotes['2026-12-01']).toBe('See @[Q1 kickoff](tnote:n1) and @[Team notes](tnote:main)')
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n3', 'n2'])
  })

  test('a folder toast counts one note, or none, in its own words', () => {
    const { container, store, pm } = setup(treeTeam())
    store.update((d) => { d.teams[0]!.noteTree!.push({ id: 'f9', kind: 'folder', title: 'Empty', parentId: null, order: 2, body: '' }) })
    render(container, TEAM_LOC, store, pm)
    const lastToast = (): string | null | undefined => Array.from(document.querySelectorAll('.tt-toast-msg')).at(-1)?.textContent
    key(row(container, 'f2'), 'Delete')
    expect(lastToast()).toBe('Folder deleted with 1 note')
    key(row(container, 'f9'), 'Delete')
    expect(lastToast()).toBe('Folder deleted')
  })

  test('NEW_NOTE_EVENT on the container (the breadcrumb ▾ + New note) runs the same new-note flow', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    container.dispatchEvent(new CustomEvent(NEW_NOTE_EVENT))
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('New note')
    saveName('Q2 kickoff')
    const created = team(store).noteTree!.find((n) => n.title === 'Q2 kickoff')!
    expect(created.parentId).toBe('f1')
    expect(pm.calls.at(-1)).toEqual({ idx: 0, loc: noteLoc(created.id) })
  })

  test('NEW_NOTE_EVENT with parent: current puts the note beside the open one, whatever row the list has selected', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    row(container, 'f2').focus() // the list's own New note would go into f2
    container.dispatchEvent(new CustomEvent(NEW_NOTE_EVENT, { detail: { parent: 'current' } }))
    saveName('Beside')
    expect(team(store).noteTree!.find((n) => n.title === 'Beside')!.parentId).toBe('f1')

    // Without it, the list's rule: the selected folder.
    row(container, 'f2').focus()
    container.dispatchEvent(new CustomEvent(NEW_NOTE_EVENT))
    saveName('Inside')
    expect(team(store).noteTree!.find((n) => n.title === 'Inside')!.parentId).toBe('f2')
  })

  test('REVEAL_NOTE_FOLDER_EVENT unfolds the list, opens the folders above it (not it), and scrolls to it, focused and picked; nothing else moves', () => {
    const { container, store, pm } = setup(treeTeam())
    store.updateNav((d) => {
      d.nav.sideCollapsed = [true, false]
      d.nav.collapsedNoteFolders = ['f1', 'f2']
    })
    render(container, noteLoc('n2'), store, pm)
    const list = container.querySelector<HTMLElement>('.tt-notes-list')!
    const editor = editorEl(container)
    expect(list.classList.contains('tt-notes-list-collapsed')).toBe(true)
    const scrolled: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push((this as HTMLElement).dataset.itemId ?? '') }

    container.dispatchEvent(new CustomEvent(REVEAL_NOTE_FOLDER_EVENT, { detail: { folderId: 'f2' } }))

    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
    expect(list.classList.contains('tt-notes-list-collapsed')).toBe(false)
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f2'])
    expect(rowIds(container)).toEqual(['main', 'f1', 'n1', 'f2', 'n2'])
    expect(scrolled).toContain('f2')
    expect(document.activeElement).toBe(row(container, 'f2'))
    expect(row(container, 'f2').classList.contains('tt-notes-list-picked')).toBe(true)
    expect(store.dirty).toBe(false)
    expect(pm.calls).toEqual([])
    expect(editorEl(container)).toBe(editor)
  })

  test('REVEAL_NOTE_FOLDER_EVENT also lifts the narrow-pane fold', async () => {
    const ro = stubResizeObserver()
    try {
      const { container, store, pm } = setup(treeTeam())
      container.classList.add('tt-pane-body') // as panes.ts mounts it: the list measures this pane
      render(container, noteLoc('n2'), store, pm)
      await placed()
      ro.report(container, 400)
      const list = container.querySelector<HTMLElement>('.tt-notes-list')!
      expect(list.classList.contains('tt-notes-list-collapsed')).toBe(true)
      container.dispatchEvent(new CustomEvent(REVEAL_NOTE_FOLDER_EVENT, { detail: { folderId: 'f1' } }))
      expect(list.classList.contains('tt-notes-list-collapsed')).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('mounting a note inside closed folders opens them once, without marking dirty', () => {
    const { container, store, pm } = setup(treeTeam())
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f1', 'f2', 'other'] })
    render(container, noteLoc('n3'), store, pm)
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['other'])
    expect(rowIds(container)).toContain('n3')
    expect(row(container, 'n3').classList.contains('tt-notes-list-current')).toBe(true)
    expect(store.dirty).toBe(false)

    // A note at the top level leaves closed folders closed.
    const other = document.createElement('div')
    document.body.appendChild(other)
    mounted.push(other)
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f1'] })
    render(other, noteLoc('n2'), store, pm, 1)
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f1'])
  })

  test('deleting a note that is not open stays put, with the note toast', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    key(row(container, 'n2'), 'Delete')
    expect(pm.calls).toEqual([])
    expect(node(store, 'n2')).toBeUndefined()
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Note deleted')
    expect(editorEl(container).textContent).toBe('kickoff body')
  })

  test('a note deleted from the other pane sends this pane to Team notes', () => {
    const { container, store } = setup(treeTeam())
    const pm = remountingPM(container, store)
    render(container, noteLoc('n1'), store, pm)
    store.update((d) => { removeNode(d.teams[0]!, { kind: 'team', teamId: 'T1' }, 'f1') }, { teamId: 'T1' })
    expect(pm.calls.map((c) => c.loc)).toEqual([TEAM_LOC])
    expect(editorEl(container).textContent).toBe('team body')
  })

  test('a note deleted while the other pane holds Team notes (navigation refused) leaves a placeholder', () => {
    vi.useFakeTimers()
    const { container, store, pm } = setup(treeTeam()) // fakePM: openInPane never remounts, as a refused openInPane
    render(container, noteLoc('n1'), store, pm)
    setBlockText(editorEl(container), 'typed last')
    fireInput(editorEl(container))
    store.update((d) => { removeNode(d.teams[0]!, { kind: 'team', teamId: 'T1' }, 'n1') }, { teamId: 'T1' })
    expect(pm.calls.map((c) => c.loc)).toEqual([TEAM_LOC])
    expect(container.querySelector('.editor')).toBeNull()
    expect(container.textContent).toBe('This note was deleted')
    expect(team(store).generalNotes).toBe('team body')
  })

  test('a folder id opens Team notes', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('f1'), store, pm)
    expect(editorEl(container).textContent).toBe('team body')
    expect(row(container, 'main').classList.contains('tt-notes-list-current')).toBe(true)
  })

  test('backlinks chip on Team notes counts tnote:main mentions', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    expect(row(container, 'main').querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 1')
    // The header carries no backlinks chip: it lives in the side list now.
    expect(container.querySelector('.tt-general-notes-badge-slot')).toBeNull()
    expect(container.querySelectorAll('.tt-backlinks-chip')).toHaveLength(1)
    // A new mention elsewhere (a daily note: 'notes') refreshes it.
    store.update((d) => { d.teams[0]!.dailyNotes['2026-12-02'] = '@[Team notes](tnote:main)' }, { teamId: 'T1', sections: ['notes'] })
    expect(container.querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 2')
  })

  test('backlinks chip on a team note counts tnote:<id> mentions', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    expect(row(container, 'n1').querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 1')
  })

  test('the team folder menu offers New note here and New subfolder here first', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, TEAM_LOC, store, pm)
    row(container, 'n2').focus() // the list's own New note would go to the top level
    row(container, 'f2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item'))
    expect(items.map((b) => b.textContent).slice(0, 2)).toEqual([t('en-US', 'notes_new_note_here'), t('en-US', 'notes_new_subfolder_here')])
    items[0]!.click()
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('New note')
    saveName('Here')
    const created = team(store).noteTree!.find((n) => n.title === 'Here')!
    expect([created.kind, created.parentId]).toEqual(['note', 'f2'])
    expect(pm.calls.at(-1)).toEqual({ idx: 0, loc: noteLoc(created.id) })
  })

  test('Alt+N in a team-notes pane opens the New note dialog', () => {
    const { container, store, pm } = setup(treeTeam())
    render(container, noteLoc('n1'), store, pm)
    container.dispatchEvent(new CustomEvent(NEW_ITEM_EVENT))
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('New note')
    saveName('Q2')
    expect(team(store).noteTree!.find((n) => n.title === 'Q2')!.parentId).toBe('f1')
  })

  test('teardown leaves no subscriptions', () => {
    const { container, store, pm } = setup(treeTeam())
    let live = 0
    const subscribe = store.subscribe.bind(store)
    store.subscribe = (fn) => {
      live++
      const off = subscribe(fn)
      return () => { live--; off() }
    }
    let mutateLive = 0
    const onMutate = store.onMutate.bind(store)
    store.onMutate = (fn) => {
      mutateLive++
      const off = onMutate(fn)
      return () => { mutateLive--; off() }
    }
    render(container, noteLoc('n1'), store, pm)
    expect(container.querySelector('.tt-notes-list')).not.toBeNull()
    expect(live).toBeGreaterThan(0)
    disposeContainer(container)
    expect(live).toBe(0)
    expect(mutateLive).toBe(0)
  })
})

import { mountNoteTreePanel, type NoteTreePanel, type NoteTreePanelSpec } from '../src/ui/note-tree-panel'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { createSearchIndex } from '../src/core/search'
import { NEW_ITEM_EVENT, NEW_NOTE_EVENT, REVEAL_NOTE_FOLDER_EVENT, type ModuleCtx, type PaneManager } from '../src/ui/panes'
import { NOTE_ACTION_EVENT } from '../src/ui/note-menu'
import type { Loc, Team } from '../src/core/types'

function fakePM(): PaneManager & { calls: Loc[] } {
  const calls: Loc[] = []
  return {
    calls,
    openInPane: (_idx: 0 | 1, loc: Loc) => { calls.push(loc) },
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

function team(): Team {
  return {
    id: 'T1', name: 'Team 1', emoji: '🚀', stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {}, generalNotes: '',
    noteTree: [
      { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
      { id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: 'f1', order: 0, body: '' },
      { id: 'n2', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' },
    ],
  }
}

function mount(setup: { tree?: Team['noteTree']; prepare?: (tm: Team) => void; collapsed?: string[]; spec?: Partial<NoteTreePanelSpec> } = {}): { container: HTMLElement; store: Store; pm: ReturnType<typeof fakePM>; panel: NoteTreePanel; mutateLive: () => number } {
  const doc = createEmptyDocument('en-US')
  const tm = team()
  if (setup.tree) tm.noteTree = setup.tree
  setup.prepare?.(tm)
  doc.teams.push(tm)
  doc.nav.activeTeamId = 'T1'
  if (setup.collapsed) doc.nav.collapsedNoteFolders = setup.collapsed
  const store = createStore(doc)
  let live = 0
  const onMutate = store.onMutate.bind(store)
  store.onMutate = (fn) => {
    live++
    const off = onMutate(fn)
    return () => { live--; off() }
  }
  const pm = fakePM()
  const searchIndex = createSearchIndex(() => store.doc, () => store.rev)
  const ctx: ModuleCtx = { store, pm, paneIdx: 0, locale: 'en-US', searchIndex, saveStatus: { requestPillAction: () => {}, subscribeSaveState: () => () => {} } }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const spec: NoteTreePanelSpec = {
    owner: { kind: 'team', teamId: 'T1' },
    noteId: 'n1',
    heading: 'Team notes',
    mainTitle: 'Team notes',
    locFor: (id) => ({ teamId: 'T1', ref: id === undefined ? { kind: 'general' } : { kind: 'general', noteId: id } }),
    focusEditor: () => {},
    leave: () => {},
    ...setup.spec,
  }
  const panel = mountNoteTreePanel(container, ctx, spec)
  container.appendChild(panel.root)
  return { container, store, pm, panel, mutateLive: () => live }
}

const rows = (root: HTMLElement): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.tt-notes-list-row'))

afterEach(() => {
  document.body.innerHTML = ''
})

describe('mountNoteTreePanel', () => {
  test('release() removes every pane-body listener and disposes the list', () => {
    const { container, store, pm, panel, mutateLive } = mount()
    expect(mutateLive()).toBe(1)
    panel.release()
    panel.release() // idempotent
    expect(mutateLive()).toBe(0)

    container.dispatchEvent(new CustomEvent(NEW_NOTE_EVENT))
    container.dispatchEvent(new CustomEvent(NEW_ITEM_EVENT))
    container.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'rename', id: 'n2' } }))
    container.dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'delete', id: 'n2' } }))
    store.updateNav((d) => { d.nav.collapsedNoteFolders = ['f1'] })
    container.dispatchEvent(new CustomEvent(REVEAL_NOTE_FOLDER_EVENT, { detail: { folderId: 'f1' } }))
    panel.root.querySelector<HTMLButtonElement>('.tt-notes-list-new-note')!.click()
    rows(panel.root).find((r) => r.dataset.itemId === 'n2')!.click()

    expect(document.querySelector('.tt-modal-title')).toBeNull()
    expect(store.doc.teams[0]!.noteTree!.map((n) => n.id)).toEqual(['f1', 'n1', 'n2'])
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f1'])
    expect(pm.calls).toEqual([])
  })

  test('a body-only store change does not rebuild the rows', () => {
    const { store, panel } = mount()
    const before = rows(panel.root)
    store.update((d) => { d.teams[0]!.noteTree![1]!.body = 'typed' }, { teamId: 'T1', sections: ['notes'] })
    panel.onStoreChange({ teamId: 'T1', sections: ['notes'] })
    rows(panel.root).forEach((r, i) => expect(r).toBe(before[i]))

    store.update((d) => { d.teams[0]!.noteTree![1]!.title = 'Kickoff' }, { teamId: 'T1' })
    panel.onStoreChange({ teamId: 'T1' })
    expect(rows(panel.root)[2]).not.toBe(before[2])
    expect(rows(panel.root)[2]!.textContent).toContain('Kickoff')
  })

  test('setHeading re-titles the list', () => {
    const { panel } = mount()
    panel.setHeading('Projects')
    expect(panel.root.querySelector('.tt-notes-list-heading')?.textContent).toBe('Projects')
  })

  test("Show in list opens only the folder's ancestors, focuses and highlights the folder row", () => {
    const { container, store, panel } = mount({
      tree: [
        { id: 'a', kind: 'folder', title: 'A', parentId: null, order: 0, body: '' },
        { id: 'f', kind: 'folder', title: 'F', parentId: 'a', order: 0, body: '' },
        { id: 'in', kind: 'note', title: 'Inside F', parentId: 'f', order: 0, body: '' },
        { id: 'n2', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' },
      ],
      collapsed: ['a', 'f'],
      spec: { noteId: 'n2' },
    })
    container.dispatchEvent(new CustomEvent(REVEAL_NOTE_FOLDER_EVENT, { detail: { folderId: 'f' } }))
    expect(store.doc.nav.collapsedNoteFolders).toEqual(['f'])
    expect(rows(panel.root).map((r) => r.dataset.itemId)).toEqual(['main', 'a', 'f', 'n2'])
    const f = rows(panel.root)[2]!
    expect(document.activeElement).toBe(f)
    expect(f.classList.contains('tt-notes-list-picked')).toBe(true)
    expect(f.getAttribute('tabindex')).toBe('0')
    expect(f.getAttribute('aria-expanded')).toBe('false')
    expect(store.dirty).toBe(false)
  })

  describe('backlinks chip', () => {
    const chipText = (panel: NoteTreePanel): string | undefined => panel.root.querySelector('.tt-backlinks-chip')?.textContent ?? undefined

    test('on Team notes it counts tnote:main, on a team note tnote:<id>, on the open row', () => {
      const main = mount({ spec: { noteId: undefined } })
      main.store.update((d) => { d.teams[0]!.dailyNotes['2026-12-01'] = '@[Team notes](tnote:main)' }, { teamId: 'T1', sections: ['notes'] })
      main.panel.onStoreChange({ teamId: 'T1', sections: ['notes'] })
      expect(rows(main.panel.root)[0]!.querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 1')
      main.panel.release()
      document.body.innerHTML = ''

      const note = mount()
      expect(chipText(note.panel)).toBeUndefined()
      const before = rows(note.panel.root)
      // A mention typed elsewhere ('notes' only): the chip follows, the rows stay.
      note.store.update((d) => { d.teams[0]!.dailyNotes['2026-12-01'] = '@[Q1 kickoff](tnote:n1)' }, { teamId: 'T1', sections: ['notes'] })
      note.panel.onStoreChange({ teamId: 'T1', sections: ['notes'] })
      rows(note.panel.root).forEach((r, i) => expect(r).toBe(before[i]))
      expect(rows(note.panel.root).find((r) => r.dataset.itemId === 'n1')!.querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 1')
    })

    test("a person's Main shows the person's chip, another of their notes the pnote: one", () => {
      const owner: NoteTreePanelSpec['owner'] = { kind: 'person', teamId: 'T1', personId: 'p1', group: 'members' }
      const prepare = (tm: Team): void => {
        tm.members.push({
          id: 'p1', name: 'Ana', role: '', parentId: null, order: 0, notes: '',
          notePages: [{ id: 'pn1', kind: 'note', title: 'Career', parentId: null, order: 0, body: '' }],
        })
        tm.dailyNotes['2026-12-01'] = '@[Ana](person:p1)'
        tm.dailyNotes['2026-12-02'] = '@[Ana](person:p1) and @[Career](pnote:pn1)'
      }
      const m = mount({ prepare, spec: { owner, noteId: undefined } })
      expect(rows(m.panel.root)[0]!.querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 2')
      m.panel.release()
      document.body.innerHTML = ''

      const n = mount({ prepare, spec: { owner, noteId: 'pn1' } })
      expect(rows(n.panel.root).find((r) => r.dataset.itemId === 'pn1')!.querySelector('.tt-backlinks-chip')?.textContent).toBe('↩ 1')
      expect(chipText(n.panel)).toBe('↩ 1')
    })
  })
})

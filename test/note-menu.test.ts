import { leavePanesShowing, noteMenuItems, NOTE_ACTION_EVENT, type NoteActionDetail } from '../src/ui/note-menu'
import { createShell } from '../src/ui/shell'
import { createPaneManager, type AppPaneManager } from '../src/ui/panes'
import { renderPersonNotes } from '../src/modules/person-notes'
import { renderGeneralNotes } from '../src/modules/general-notes'
import { flushAllEditors } from '../src/ui/editor'
import { currentLoc } from '../src/core/nav'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { findTeamNode, ownerNodes, ownerTree, teamTree, type NoteOwner } from '../src/core/notes'
import { showContextMenu } from '../src/ui/context-menu'
import type { ModuleCtx, PaneManager } from '../src/ui/panes'
import type { Loc, Person, Team, TeamNoteNode } from '../src/core/types'

afterEach(() => {
  document.body.innerHTML = ''
})

function person(id: string, name: string, role = '', extra: Partial<Person> = {}): Person {
  return { id, name, role, parentId: null, order: 0, notes: '', ...extra }
}
function node(id: string, kind: 'folder' | 'note', title: string, parentId: string | null, order: number, body = ''): TeamNoteNode {
  return { id, kind, title, parentId, order, body }
}
function team(id: string, name: string, extra: Partial<Team> = {}): Team {
  return { id, name, emoji: '', stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {}, ...extra }
}

function fakePM(): PaneManager {
  return {
    openInPane: () => {}, openBothPanes: () => {}, openInFocused: () => {}, openInSecondaryPane: () => 1,
    toggleSplit: () => {}, renderAll: () => {}, registerModule: () => {}, setSplitSpaceConstrained: () => {}, dispose: () => {},
  }
}

function setup(...teams: Team[]): { store: Store; ctx: ModuleCtx } {
  const doc = createEmptyDocument('en-US')
  doc.teams.push(...teams)
  doc.nav.activeTeamId = teams[0]!.id
  const store = createStore(doc)
  const ctx = { store, pm: fakePM(), paneIdx: 0, locale: 'en-US' } as unknown as ModuleCtx
  return { store, ctx }
}

function open(items: ReturnType<typeof noteMenuItems>): void {
  showContextMenu(0, 0, items)
}
function clickMenu(label: string): void {
  Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item')).find((b) => b.textContent === label)!.click()
}
function modalButton(label: string): HTMLButtonElement {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-modal-dialog button')).find((b) => b.textContent === label)!
}
function selects(): HTMLSelectElement[] {
  return Array.from(document.querySelectorAll<HTMLSelectElement>('.tt-modal-dialog select'))
}
function options(select: HTMLSelectElement): [string, string][] {
  return Array.from(select.options).map((o) => [o.value, o.textContent ?? ''])
}
function pick(teamId: string, optionId: string): void {
  const [teamSel, optSel] = selects()
  teamSel!.value = teamId
  teamSel!.dispatchEvent(new Event('change', { bubbles: true }))
  optSel!.value = optionId
}

function peopleTeams(): Team[] {
  return [
    team('T1', 'Alpha', {
      members: [
        person('p1', 'Ana', 'Dev', { notes: 'main', notePages: [{ id: 'n1', kind: 'note', title: 'Career', parentId: null, body: 'ask @[Bruno](person:p2)', order: 0 }] }),
        person('p2', 'Bruno', 'QA', { notes: 'see @[Career](pnote:n1)' }),
      ],
      stakeholders: [person('s1', 'Sam', '')],
    }),
    team('T2', 'Beta', { members: [person('q1', 'Carla', 'Lead')] }),
  ]
}

const ANA: NoteOwner = { kind: 'person', teamId: 'T1', personId: 'p1', group: 'members' }
const TEAM1: NoteOwner = { kind: 'team', teamId: 'T1' }
const MEI: NoteOwner = { kind: 'person', teamId: 'T1', personId: 'mei', group: 'members' }
const BRUNO: NoteOwner = { kind: 'person', teamId: 'T1', personId: 'bruno', group: 'stakeholders' }

/** Mei has a folder (with a subfolder and a note) and a top-level note; Bruno, a stakeholder, an Inbox folder. */
function folderTeams(): Team[] {
  return [
    team('T1', 'Alpha', {
      members: [person('mei', 'Mei Chen', 'Lead', {
        notePages: [
          node('f', 'folder', '1:1 prep', null, 0),
          node('sub', 'folder', 'Archive', 'f', 0),
          node('n1', 'note', 'Q1', 'f', 1, 'ask @[Bruno](person:bruno)'),
          node('other', 'note', 'Other', null, 1),
        ],
      })],
      stakeholders: [person('bruno', 'Bruno', '', { notePages: [node('bf', 'folder', 'Inbox', null, 0)] })],
      generalNotes: 'about @[Q1](pnote:n1)',
    }),
    team('T2', 'Beta', { members: [person('carla', 'Carla')] }),
  ]
}

describe('menu items', () => {
  test('a note gets Duplicate, Copy to…, Move to…, Rename, Delete, the danger item last', () => {
    const { ctx } = setup(...peopleTeams())
    const items = noteMenuItems(ctx, { owner: ANA, id: 'n1' }, { rename: vi.fn(), delete: vi.fn() })
    expect(items.map((i) => i.label)).toEqual(['Duplicate', 'Copy to…', 'Move to…', 'Rename', 'Delete'])
    expect(items.map((i) => !!i.danger)).toEqual([false, false, false, false, true])
  })

  test("Main's menu has no Move/Rename/Delete", () => {
    const { ctx } = setup(...peopleTeams())
    const main = noteMenuItems(ctx, { owner: ANA, id: null })
    expect(main.map((i) => i.label)).toEqual(['Duplicate', 'Copy to…'])
    const teamMain = noteMenuItems(ctx, { owner: TEAM1, id: null })
    expect(teamMain.map((i) => i.label)).toEqual(['Duplicate', 'Copy to…'])
  })

  test('Rename and Delete run the given actions', () => {
    const { ctx } = setup(...peopleTeams())
    const rename = vi.fn()
    const del = vi.fn()
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }, { rename, delete: del }))
    clickMenu('Rename')
    expect(rename).toHaveBeenCalledWith('n1')
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }, { rename, delete: del }))
    clickMenu('Delete')
    expect(del).toHaveBeenCalledWith('n1')
  })

  test('without actions, Rename and Delete ask the pane body through NOTE_ACTION_EVENT', () => {
    const { ctx } = setup(...peopleTeams())
    const body = document.createElement('div')
    body.className = 'tt-pane-body'
    document.body.appendChild(body)
    const seen: NoteActionDetail[] = []
    body.addEventListener(NOTE_ACTION_EVENT, (e) => seen.push((e as CustomEvent<NoteActionDetail>).detail))
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'n9' }))
    clickMenu('Rename')
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'n9' }))
    clickMenu('Delete')
    expect(seen).toEqual([{ action: 'rename', id: 'n9' }, { action: 'delete', id: 'n9' }])
  })
})

describe('person notes', () => {
  test('Duplicate puts "<title> (copy)" right after the note, with a toast', () => {
    const { store, ctx } = setup(...peopleTeams())
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }))
    clickMenu('Duplicate')
    expect(store.doc.teams[0]!.members[0]!.notePages!.map((n) => n.title)).toEqual(['Career', 'Career (copy)'])
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Duplicated')
  })

  test('the person picker lists all teams, current first, people as "name · role", its own person included', () => {
    const { ctx } = setup(...peopleTeams())
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }))
    clickMenu('Move to…')
    const [teamSel, optSel] = selects()
    expect(options(teamSel!).map(([id]) => id)).toEqual(['T1', 'T2'])
    expect(options(optSel!)).toEqual([['p1', 'Ana · Dev'], ['p2', 'Bruno · QA'], ['s1', 'Sam']])
    expect(modalButton('Move')).toBeTruthy()
  })

  test('the person picker lists each person then their folders, indented', () => {
    const teams = folderTeams()
    const { ctx } = setup(...teams)
    open(noteMenuItems(ctx, { owner: MEI, id: 'n1' }))
    clickMenu('Copy to…')
    const rows = options(selects()[1]!).map(([id, label]) => [id, label.replace(/\u00a0/g, '_')])
    expect(rows).toEqual([
      ['mei', 'Mei Chen · Lead'], ['mei/f', '__1:1 prep'], ['mei/sub', '____Archive'],
      ['bruno', 'Bruno'], ['bruno/bf', '__Inbox'],
    ])
  })

  test("a move excludes the moving folder's own subtree in its own person", () => {
    const { ctx } = setup(...folderTeams())
    open(noteMenuItems(ctx, { owner: MEI, id: 'f' }))
    clickMenu('Move to…')
    expect(options(selects()[1]!).map(([id]) => id)).toEqual(['mei', 'bruno', 'bruno/bf'])
  })

  test("a move into another person's folder lands there, named \"Bruno › Inbox\"", () => {
    const { store, ctx } = setup(...folderTeams())
    open(noteMenuItems(ctx, { owner: MEI, id: 'f' }))
    clickMenu('Move to…')
    pick('T1', 'bruno/bf')
    modalButton('Move').click()
    const t1 = store.doc.teams[0]!
    expect(ownerTree(t1, BRUNO).children('bf').map((n) => n.id)).toEqual(['f'])
    expect(ownerTree(t1, BRUNO).children('f').map((n) => n.id)).toEqual(['sub', 'n1'])
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Moved to Bruno › Inbox')
  })

  test('Duplicate of a person folder copies its contents right after it', () => {
    const { store, ctx } = setup(...folderTeams())
    open(noteMenuItems(ctx, { owner: MEI, id: 'f' }))
    clickMenu('Duplicate')
    const tree = ownerTree(store.doc.teams[0]!, MEI)
    const top = tree.children(null)
    expect(top.map((n) => n.title)).toEqual(['1:1 prep', '1:1 prep (copy)', 'Other'])
    expect(tree.children(top[1]!.id).map((n) => n.title)).toEqual(['Archive', 'Q1'])
  })

  test('Undo of a cross-team person-folder move restores both teams', () => {
    const { store, ctx } = setup(...folderTeams())
    const before = structuredClone(store.doc.teams)
    open(noteMenuItems(ctx, { owner: MEI, id: 'f' }))
    clickMenu('Move to…')
    pick('T2', 'carla')
    modalButton('Move').click()
    const [t1, t2] = store.doc.teams
    expect(ownerNodes(t1!, MEI)!.map((n) => n.id)).toEqual(['other'])
    expect(t1!.generalNotes).toBe('about ~Q1~')
    expect(t2!.members[0]!.notePages!.map((n) => n.id)).toEqual(expect.arrayContaining(['f', 'sub', 'n1']))
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Moved to Beta › Carla')
    document.querySelector<HTMLButtonElement>('.tt-toast-action')!.click()
    expect(store.doc.teams).toEqual(before)
  })

  test('deleting a person folder sends the other pane off a note inside it before the delete', () => {
    const { store, ctx } = setup(...folderTeams())
    store.doc.nav.split = true
    const calls: { idx: number; loc: unknown }[] = []
    ctx.pm.openInPane = (idx, loc) => { calls.push({ idx, loc }) }
    const meiLoc = (noteId?: string): Loc => ({ teamId: 'T1', ref: noteId === undefined ? { kind: 'person', personId: 'mei', group: 'members' } : { kind: 'person', personId: 'mei', group: 'members', noteId } })
    store.doc.nav.panes[0] = { history: [meiLoc('other')], index: 0 }
    store.doc.nav.panes[1] = { history: [meiLoc('n1')], index: 0 }
    leavePanesShowing(ctx, { owner: MEI, id: 'f' }, 'f')
    expect(calls).toEqual([{ idx: 1, loc: meiLoc() }])
  })

  test('copy to a person of another team strips mentions and toasts the target', () => {
    const { store, ctx } = setup(...peopleTeams())
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }))
    clickMenu('Copy to…')
    pick('T2', 'q1')
    modalButton('Copy').click()
    expect(store.doc.teams[1]!.members[0]!.notePages!.map((n) => [n.title, n.body])).toEqual([['Career', 'ask Bruno']])
    expect(store.doc.teams[0]!.members[0]!.notePages).toHaveLength(1)
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Copied to Beta › Carla')
  })

  test('a same-team move keeps the id and the mention of it', () => {
    const { store, ctx } = setup(...peopleTeams())
    open(noteMenuItems(ctx, { owner: ANA, id: 'n1' }))
    clickMenu('Move to…')
    pick('T1', 'p2')
    modalButton('Move').click()
    const t1 = store.doc.teams[0]!
    expect(t1.members[0]!.notePages).toEqual([])
    expect(t1.members[1]!.notePages!.map((n) => n.id)).toEqual(['n1'])
    expect(t1.members[1]!.notes).toBe('see @[Career](pnote:n1)')
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Moved to Bruno')
  })
})

describe('person notes, moved away while open', () => {
  test("a move to another team first takes the pane to the person's Main; a pane on another note stays", () => {
    const { store, ctx } = setup(...peopleTeams())
    const calls: { idx: number; loc: unknown; noteStillThere: boolean }[] = []
    ctx.pm.openInPane = (idx, loc) => { calls.push({ idx, loc, noteStillThere: !!store.doc.teams[0]!.members[0]!.notePages?.length }) }
    store.doc.nav.panes[0] = { history: [{ teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members' } }], index: 0 }
    const target = { owner: ANA, id: 'n1' } as const
    open(noteMenuItems(ctx, target))
    clickMenu('Move to…')
    pick('T2', 'q1')
    modalButton('Move').click()
    expect(calls).toEqual([]) // the pane was on Main, not on the note
    document.querySelector<HTMLButtonElement>('.tt-toast-action')!.click()
    store.doc.nav.panes[0] = { history: [{ teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members', noteId: 'n1' } }], index: 0 }
    open(noteMenuItems(ctx, target))
    clickMenu('Move to…')
    pick('T2', 'q1')
    modalButton('Move').click()
    expect(calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members' } }, noteStillThere: true }])
  })
})

describe('team notes', () => {
  function treeTeams(): Team[] {
    return [
      team('T1', 'Alpha', {
        noteTree: [
          node('f', 'folder', 'Projects', null, 0),
          node('sub', 'folder', 'Ingress', 'f', 0),
          node('n1', 'note', 'Kickoff', 'sub', 0, 'with @[Ana](person:p1)'),
          node('g', 'folder', 'Archive', null, 1),
          node('g2', 'folder', 'Old', 'g', 0),
          node('other', 'note', 'Other', null, 2, 'links @[Kickoff](tnote:n1)'),
        ],
        dailyNotes: { '2026-12-01': 'kick @[Kickoff](tnote:n1)' },
      }),
      team('T2', 'Beta', { noteTree: [node('h', 'folder', 'Inbox', null, 0)] }),
    ]
  }

  test("the picker excludes the node's own subtree", () => {
    const { ctx } = setup(...treeTeams())
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'f' }))
    clickMenu('Move to…')
    const [teamSel, optSel] = selects()
    expect(options(teamSel!).map(([id]) => id)).toEqual(['T1', 'T2'])
    const t1 = options(optSel!)
    expect(t1.map(([id]) => id)).not.toContain('f')
    expect(t1.map(([id]) => id)).not.toContain('sub')
    // "Top level" first, then the folders in tree order, indented by depth.
    expect(t1.map(([, label]) => label.replace(/\u00a0/g, '_'))).toEqual(['Top level', 'Archive', '__Old'])
    teamSel!.value = 'T2'
    teamSel!.dispatchEvent(new Event('change', { bubbles: true }))
    expect(options(selects()[1]!).map(([, label]) => label)).toEqual(['Top level', 'Inbox'])
  })

  test('move offers Undo that restores both teams', () => {
    const { store, ctx } = setup(...treeTeams())
    const before = structuredClone(store.doc.teams)
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'f' }))
    clickMenu('Move to…')
    pick('T2', 'h')
    modalButton('Move').click()
    const [t1, t2] = store.doc.teams
    expect(findTeamNode(t1!, 'f')).toBeUndefined()
    expect(teamTree(t2!).children('h').map((n) => n.title)).toEqual(['Projects'])
    expect(findTeamNode(t1!, 'other')!.body).toBe('links ~Kickoff~')
    expect(t1!.dailyNotes['2026-12-01']).toBe('kick ~Kickoff~')
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Moved to Beta › Inbox')
    document.querySelector<HTMLButtonElement>('.tt-toast-action')!.click()
    expect(store.doc.teams).toEqual(before)
  })

  // The pane must mount its fallback while the mentions are still live: mounted after the move, its editor read the
  // flattened text and its next keystroke wrote that over the mentions the move's Undo had restored.
  test('a move to another team first takes the pane off a note inside the moved folder; within the team it stays', () => {
    const { store, ctx } = setup(...treeTeams())
    const calls: { idx: number; loc: unknown; folderStillThere: boolean }[] = []
    ctx.pm.openInPane = (idx, loc) => { calls.push({ idx, loc, folderStillThere: !!findTeamNode(store.doc.teams[0]!, 'f') }) }
    store.doc.nav.panes[0] = { history: [{ teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } }], index: 0 }
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'f' }))
    clickMenu('Move to…')
    pick('T1', 'g')
    modalButton('Move').click()
    expect(calls).toEqual([])
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'f' }))
    clickMenu('Move to…')
    pick('T2', 'h')
    modalButton('Move').click()
    expect(calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'general' } }, folderStillThere: true }])
    expect(findTeamNode(store.doc.teams[0]!, 'f')).toBeUndefined()
  })

  test('Duplicate of a folder copies its contents right after it', () => {
    const { store, ctx } = setup(...treeTeams())
    open(noteMenuItems(ctx, { owner: TEAM1, id: 'f' }))
    clickMenu('Duplicate')
    const top = teamTree(store.doc.teams[0]!).children(null)
    expect(top.map((n) => n.title)).toEqual(['Projects', 'Projects (copy)', 'Archive', 'Other'])
    expect(teamTree(store.doc.teams[0]!).children(top[1]!.id).map((n) => n.title)).toEqual(['Ingress'])
  })

  test('copying Team notes to the top level of another team lands an ordinary note titled Team notes', () => {
    const { store, ctx } = setup(...treeTeams())
    store.update((d) => { d.teams[0]!.generalNotes = 'team text' })
    open(noteMenuItems(ctx, { owner: TEAM1, id: null }))
    clickMenu('Copy to…')
    pick('T2', selects()[1]!.options[0]!.value)
    modalButton('Copy').click()
    expect(teamTree(store.doc.teams[1]!).children(null).map((n) => [n.title, n.body])).toEqual([['Inbox', ''], ['Team notes', 'team text']])
    expect(document.querySelector('.tt-toast-msg')?.textContent).toBe('Copied to Beta')
  })
})

// --- split view: the other pane on a note that leaves -------------------------------------------------------
// Pane 1 shows a note that pane 0 deletes or moves to another team, and the note's fallback (Main / Team notes)
// mentions it. Pane 1 must mount that fallback *before* the change: mounted after, its editor read the flattened
// `~Title~` (no ref to relink), and one keystroke after the Undo wrote it over the restored mention.
describe('split view: a pane on a leaving note goes first, so the Undo relinks its mentions', () => {
  function stubMatchMedia(): void {
    window.matchMedia = ((query: string): MediaQueryList => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }

  function app(...teams: Team[]): { store: Store; pm: AppPaneManager; ctx0: ModuleCtx } {
    stubMatchMedia()
    const doc = createEmptyDocument('en-US')
    doc.teams.push(...teams)
    doc.nav.activeTeamId = teams[0]!.id
    const store = createStore(doc)
    const shell = createShell('en-US')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('person', renderPersonNotes)
    pm.registerModule('general', renderGeneralNotes)
    if (!store.doc.nav.split) pm.toggleSplit()
    const ctx0 = { store, pm, paneIdx: 0, locale: 'en-US' } as unknown as ModuleCtx
    return { store, pm, ctx0 }
  }

  const paneEditor = (idx: 0 | 1): HTMLElement | null => document.querySelector<HTMLElement>(`[data-pane-idx="${idx}"] .editor`)
  const paneBody = (idx: 0 | 1): HTMLElement => document.querySelectorAll<HTMLElement>('.tt-pane-body')[idx]!

  /** A keystroke in pane `idx`'s editor, committed at once. */
  function typeIn(idx: 0 | 1, text: string): void {
    const ed = paneEditor(idx)!
    ;(ed.lastElementChild ?? ed).appendChild(document.createTextNode(text))
    ed.dispatchEvent(new Event('input', { bubbles: true }))
    flushAllEditors()
  }

  function undo(): void {
    document.querySelector<HTMLButtonElement>('.tt-toast-action')!.click()
  }

  const ana = (store: Store): Person => store.doc.teams[0]!.members[0]!
  const personLoc = (noteId?: string): Loc =>
    ({ teamId: 'T1', ref: noteId === undefined ? { kind: 'person', personId: 'p1', group: 'members' } : { kind: 'person', personId: 'p1', group: 'members', noteId } })

  function personTeams(): Team[] {
    return [
      team('T1', 'Alpha', {
        members: [person('p1', 'Ana', '', {
          notes: 'See @[Career plan](pnote:n1)',
          notePages: [{ id: 'n1', kind: 'note', title: 'Career plan', parentId: null, body: 'grow', order: 0 }, { id: 'n2', kind: 'note', title: 'Goals', parentId: null, body: '', order: 1 }],
        })],
      }),
      team('T2', 'Beta', { members: [person('q1', 'Carla')] }),
    ]
  }

  test('person note deleted from the other pane (the ▾ route): pane 1 goes to Main first; typed after Undo, the mention survives', () => {
    const { store, pm } = app(...personTeams())
    pm.openInPane(0, personLoc('n2'))
    pm.openInPane(1, personLoc('n1'))
    paneBody(0).dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'delete', id: 'n1' } satisfies NoteActionDetail }))
    expect(currentLoc(store.doc.nav.panes[1])).toEqual(personLoc())
    expect(ana(store).notes).toBe('See ~Career plan~')
    undo()
    expect(paneEditor(1)!.querySelector('a.ref[data-ref="pnote:n1"]')).not.toBeNull()
    typeIn(1, ' more')
    expect(ana(store).notes).toContain('@[Career plan](pnote:n1)')
    expect(ana(store).notes).toContain('more')
  })

  test('folder deleted from the other pane: pane 1 on a note inside goes to Team notes first; typed after Undo, the mention survives', () => {
    const { store, pm } = app(team('T1', 'Alpha', {
      generalNotes: 'See @[Kickoff](tnote:k)',
      noteTree: [node('f', 'folder', 'Projects', null, 0), node('k', 'note', 'Kickoff', 'f', 0, 'agenda'), node('r', 'note', 'Retro', null, 1)],
    }))
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'r' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'general', noteId: 'k' } })
    paneBody(0).dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'delete', id: 'f' } satisfies NoteActionDetail }))
    expect(currentLoc(store.doc.nav.panes[1])).toEqual({ teamId: 'T1', ref: { kind: 'general' } })
    expect(store.doc.teams[0]!.generalNotes).toBe('See ~Kickoff~')
    undo()
    typeIn(1, ' more')
    expect(store.doc.teams[0]!.generalNotes).toContain('@[Kickoff](tnote:k)')
  })

  test('person note moved to another team from pane 0: pane 1 on it goes to Main first; typed after Undo, the mention survives', () => {
    const { store, pm, ctx0 } = app(...personTeams())
    pm.openInPane(0, personLoc('n2'))
    pm.openInPane(1, personLoc('n1'))
    open(noteMenuItems(ctx0, { owner: ANA, id: 'n1' }))
    clickMenu('Move to…')
    pick('T2', 'q1')
    modalButton('Move').click()
    expect(store.doc.teams[1]!.members[0]!.notePages!.map((n) => n.id)).toEqual(['n1'])
    expect(currentLoc(store.doc.nav.panes[1])).toEqual(personLoc())
    undo()
    typeIn(1, ' more')
    expect(ana(store).notes).toContain('@[Career plan](pnote:n1)')
  })

  test('a pane that cannot go (the other pane already shows Main) becomes a placeholder, never an editor on flattened text', () => {
    const { store, pm } = app(...personTeams())
    pm.openInPane(0, personLoc())
    pm.openInPane(1, personLoc('n1'))
    paneBody(0).dispatchEvent(new CustomEvent(NOTE_ACTION_EVENT, { detail: { action: 'delete', id: 'n1' } satisfies NoteActionDetail }))
    expect(paneEditor(1)).toBeNull()
    expect(document.querySelector('[data-pane-idx="1"] .tt-pane-placeholder')).not.toBeNull()
    // Pane 0's editor was mounted before the delete: flattened in place, relinked by the Undo.
    undo()
    expect(paneEditor(0)!.querySelector('a.ref[data-ref="pnote:n1"]')).not.toBeNull()
    typeIn(0, ' more')
    expect(ana(store).notes).toContain('@[Career plan](pnote:n1)')
  })

  test('a Delete-key delete in pane 0\'s list keeps the keyboard in pane 0 while pane 1 leaves the note', () => {
    const { store, pm } = app(...personTeams())
    pm.openInPane(1, personLoc('n1'))
    pm.openInPane(0, personLoc('n2'))
    const row = document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-notes-list-row[data-item-id="n1"]')!
    row.focus()
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    expect(currentLoc(store.doc.nav.panes[1])).toEqual(personLoc())
    expect(store.doc.nav.focusedPane).toBe(0)
    expect(paneBody(0).contains(document.activeElement)).toBe(true)
    expect(document.querySelector('[data-pane-idx="0"]')!.classList.contains('focused')).toBe(true)
  })

  test('a read-only tab moves no pane', () => {
    const { store, ctx } = setup(...personTeams())
    const calls: unknown[] = []
    ctx.pm.openInPane = (idx, loc) => { calls.push({ idx, loc }) }
    store.doc.nav.panes[0] = { history: [personLoc('n1')], index: 0 }
    store.setReadOnly(true)
    leavePanesShowing(ctx, { owner: ANA, id: 'n1' }, 'n1')
    expect(calls).toEqual([])
    store.setReadOnly(false)
    leavePanesShowing(ctx, { owner: ANA, id: 'n1' }, 'n1')
    expect(calls).toEqual([{ idx: 0, loc: personLoc() }])
  })
})

import { describe, test, expect } from 'vitest'
import {
  TEAM_MAIN_NOTE, teamNodes, findTeamNode, findPersonNote, findNode, noteTree, teamTree, personTree, ownerTree,
  ownerNodes, ensureOwnerNodes, notesInDisplayOrder, subtreeIds, addNode, placeNode, removeNode, notePath,
  ownerOfLoc, noteLoc, ownerPerson, ownerPresent, personOwner, personNoteOwner, resolveNoteLoc, type NoteOwner, type PersonNoteOwner,
} from '../src/core/notes'
import { teamRefCandidates } from '../src/core/search'
import { createEmptyDocument, createEmptyTeam } from '../src/core/document'
import type { Loc, NoteNode, Person, Team } from '../src/core/types'

function person(id: string, name: string, extra: Partial<Person> = {}): Person {
  return { id, name, role: '', parentId: null, order: 0, notes: '', ...extra }
}
function team(extra: Partial<Team> = {}): Team {
  return {
    id: 'T1', name: 'Team', emoji: '', stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {}, ...extra,
  }
}
function node(id: string, kind: 'folder' | 'note', title: string, parentId: string | null, order = 0, body = ''): NoteNode {
  return { id, kind, title, parentId, order, body }
}
const TEAM: NoteOwner = { kind: 'team', teamId: 'T1' }
const member = (personId: string): NoteOwner => ({ kind: 'person', teamId: 'T1', personId, group: 'members' })
/** The team's tree array, created when absent (as a caller would through ensureOwnerNodes). */
const treeOf = (tm: Team): NoteNode[] => (tm.noteTree ??= [])

describe('readers on absent fields', () => {
  test('the readers are empty when the optional field is absent, and only ensureOwnerNodes creates it', () => {
    const p = person('p', 'Mei')
    const tm = team({ members: [p] })
    expect(teamNodes(tm)).toEqual([])
    expect(personTree(p).children(null)).toEqual([])
    expect(findPersonNote(p, 'x')).toBeUndefined()
    expect(findTeamNode(tm, 'x')).toBeUndefined()
    expect(findNode(undefined, 'x')).toBeUndefined()
    expect(ownerNodes(tm, TEAM)).toBeUndefined()
    expect(ownerNodes(tm, member('p'))).toBeUndefined()
    expect(tm.noteTree).toBeUndefined()
    expect(p.notePages).toBeUndefined()
    expect(ensureOwnerNodes(tm, TEAM)).toBe(tm.noteTree)
    expect(ensureOwnerNodes(tm, member('p'))).toBe(p.notePages)
    expect(p.notePages).toEqual([])
    expect(ensureOwnerNodes(tm, member('nobody'))).toBeUndefined()
    expect(ownerNodes(tm, { kind: 'person', teamId: 'T1', personId: 'p', group: 'stakeholders' })).toBeUndefined()
    expect(TEAM_MAIN_NOTE).toBe('main')
  })

  test('a person tree sorts by order without touching the stored array', () => {
    const p = person('p', 'Mei', { notePages: [node('b', 'note', 'B', null, 1), node('a', 'note', 'A', null, 0)] })
    expect(personTree(p).children(null).map((n) => n.id)).toEqual(['a', 'b'])
    expect(p.notePages!.map((n) => n.id)).toEqual(['b', 'a'])
  })

  test('ownerOfLoc names the owner of a person or general ref, nothing else', () => {
    expect(ownerOfLoc({ teamId: 'T1', ref: { kind: 'general', noteId: 'n' } })).toEqual(TEAM)
    expect(ownerOfLoc({ teamId: 'T1', ref: { kind: 'person', personId: 'p', group: 'members', noteId: 'n' } })).toEqual(member('p'))
    expect(ownerOfLoc({ teamId: 'T1', ref: { kind: 'risks' } })).toBeNull()
  })

  test('noteLoc is the inverse of ownerOfLoc: the fixed note has no noteId, a tree note carries its id', () => {
    const stakeholder: NoteOwner = { kind: 'person', teamId: 'T2', personId: 's', group: 'stakeholders' }
    expect(noteLoc(TEAM)).toEqual({ teamId: 'T1', ref: { kind: 'general' } })
    expect(noteLoc(TEAM, 'n')).toEqual({ teamId: 'T1', ref: { kind: 'general', noteId: 'n' } })
    expect(noteLoc(member('p'))).toEqual({ teamId: 'T1', ref: { kind: 'person', personId: 'p', group: 'members' } })
    expect(noteLoc(stakeholder, 'n')).toEqual({ teamId: 'T2', ref: { kind: 'person', personId: 's', group: 'stakeholders', noteId: 'n' } })
    // No `noteId: undefined` key on the fixed note's ref: favorites and history compare refs by their keys.
    expect('noteId' in noteLoc(member('p')).ref).toBe(false)
    expect('noteId' in noteLoc(TEAM).ref).toBe(false)
    for (const owner of [TEAM, member('p'), stakeholder]) {
      for (const id of [undefined, 'n']) {
        const loc = noteLoc(owner, id)
        expect(ownerOfLoc(loc)).toEqual(owner)
        expect(noteLoc(ownerOfLoc(loc)!, id)).toEqual(loc)
      }
    }
    for (const loc of [
      { teamId: 'T1', ref: { kind: 'general' } },
      { teamId: 'T1', ref: { kind: 'general', noteId: 'n' } },
      { teamId: 'T1', ref: { kind: 'person', personId: 'p', group: 'members' } },
      { teamId: 'T1', ref: { kind: 'person', personId: 'p', group: 'stakeholders', noteId: 'n' } },
    ] as Loc[]) {
      const ref = loc.ref as { noteId?: string }
      expect(noteLoc(ownerOfLoc(loc)!, ref.noteId)).toEqual(loc)
    }
  })

  test('ownerPerson, personOwner and personNoteOwner find a person by owner, by id, and by a note they hold', () => {
    const mei = person('p', 'Mei', { notePages: [node('f', 'folder', 'F', null), node('n', 'note', 'N', 'f')] })
    const sam = person('s', 'Sam', { notePages: [node('m', 'note', 'M', null)] })
    const tm = team({ members: [mei], stakeholders: [sam] })
    const samOwner: NoteOwner = { kind: 'person', teamId: 'T1', personId: 's', group: 'stakeholders' }
    expect(ownerPerson(tm, member('p') as PersonNoteOwner)).toBe(mei)
    expect(ownerPerson(tm, { kind: 'person', teamId: 'T1', personId: 'p', group: 'stakeholders' })).toBeUndefined()
    expect(ownerPresent(tm, TEAM)).toBe(true)
    expect(ownerPresent(tm, member('p'))).toBe(true)
    expect(ownerPresent(tm, member('gone'))).toBe(false)
    expect(personOwner(tm, 'p')).toEqual(member('p'))
    expect(personOwner(tm, 's')).toEqual(samOwner)
    expect(personOwner(tm, 'gone')).toBeUndefined()
    expect(personNoteOwner(tm, 'n')).toEqual({ owner: member('p'), node: mei.notePages![1] })
    expect(personNoteOwner(tm, 'f')?.node.kind).toBe('folder') // the caller decides what a folder means
    expect(personNoteOwner(tm, 'm')).toEqual({ owner: samOwner, node: sam.notePages![0] })
    expect(personNoteOwner(tm, 'x')).toBeUndefined()
  })
})

describe('team note tree', () => {
  test('children treats orphan and cyclic nodes as top level', () => {
    const tm = team({ noteTree: [
      node('a', 'note', 'A', 'gone'), node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
    ] })
    const top = teamTree(tm).children(null).map((n) => n.id)
    expect(top).toContain('a')
    expect(top).toContain('b')
    expect(top).toContain('c')
    const path = teamTree(tm).path('b')
    expect(path[path.length - 1]!.id).toBe('b')
  })

  test('a node under a cycle (not in it) stays under its parent; a note never holds children', () => {
    const tree = noteTree([
      node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
      node('d', 'note', 'D', 'b'),
      node('n', 'note', 'N', null), node('k', 'note', 'K', 'n'),
    ])
    expect(tree.children('b').map((x) => x.id)).toEqual(['d'])
    expect(tree.children('n')).toEqual([])
    expect(tree.children(null).map((x) => x.id).sort()).toEqual(['b', 'c', 'k', 'n'])
  })

  test('children sorts by order and an unknown kind counts as a note', () => {
    const odd = { id: 'x', kind: 'weird', title: 'X', parentId: null, order: 0, body: '' } as unknown as NoteNode
    const tree = noteTree([
      node('f', 'folder', 'F', null, 2), odd, node('y', 'note', 'Y', 'x', 0), node('n', 'note', 'N', 'f', 5), node('m', 'note', 'M', 'f', 1),
    ])
    expect(tree.children(null).map((n) => n.id)).toEqual(['x', 'y', 'f'])
    expect(tree.children('f').map((n) => n.id)).toEqual(['m', 'n'])
  })

  test('path is root to node as the list nests it: it stops at a missing parent and at a cycle', () => {
    const tree = noteTree([
      node('f1', 'folder', 'Projects', null), node('f2', 'folder', 'Ingress', 'f1'), node('n', 'note', 'Q1', 'f2'),
      node('c1', 'note', 'Loop', 'c2'), node('c2', 'folder', 'Loop folder', 'c1'), node('o', 'note', 'Orphan', 'gone'),
    ])
    expect(tree.path('n').map((x) => x.id)).toEqual(['f1', 'f2', 'n'])
    // c1 and c2 parent each other, so both show at top level (children): the path agrees with the list.
    expect(tree.path('c1').map((x) => x.id)).toEqual(['c1'])
    expect(tree.path('o').map((x) => x.id)).toEqual(['o'])
    expect(tree.path('nope')).toEqual([])
  })

  test('subtreeIds is the node plus everything under it, and terminates on a cycle', () => {
    const tree = noteTree([
      node('f1', 'folder', 'F1', null), node('f2', 'folder', 'F2', 'f1'), node('n', 'note', 'N', 'f2'), node('z', 'note', 'Z', null),
      node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
    ])
    expect(subtreeIds(tree, 'f1').sort()).toEqual(['f1', 'f2', 'n'])
    expect(subtreeIds(tree, 'z')).toEqual(['z'])
    expect(subtreeIds(tree, 'b')).toContain('b')
    expect(subtreeIds(tree, 'nope')).toEqual([])
  })

  test('addNode appends last among its siblings with a fresh id', () => {
    const tm = team()
    const f = addNode(treeOf(tm), 'folder', 'Projects', null)
    const a = addNode(treeOf(tm), 'note', 'A', f.id)
    const b = addNode(treeOf(tm), 'note', 'B', f.id)
    const top = addNode(treeOf(tm), 'note', 'Top', null)
    expect(f).toMatchObject({ kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' })
    expect([a.order, b.order, top.order]).toEqual([0, 1, 1])
    expect(new Set([f.id, a.id, b.id, top.id]).size).toBe(4)
    expect(teamNodes(tm)).toHaveLength(4)
  })

  test('placeNode reorders within a folder and renumbers 0..n-1', () => {
    const tm = team()
    const a = addNode(treeOf(tm), 'note', 'A', null)
    const b = addNode(treeOf(tm), 'note', 'B', null)
    const c = addNode(treeOf(tm), 'note', 'C', null)
    expect(placeNode(treeOf(tm), c.id, null, 0)).toBe(true)
    expect(teamTree(tm).children(null).map((n) => n.title)).toEqual(['C', 'A', 'B'])
    expect(teamTree(tm).children(null).map((n) => n.order)).toEqual([0, 1, 2])
    expect(placeNode(treeOf(tm), a.id, null, 99)).toBe(true)
    expect(teamTree(tm).children(null).map((n) => n.title)).toEqual(['C', 'B', 'A'])
    expect(b.order).toBe(1)
  })

  test('placeNode re-parents, closing the gap left behind', () => {
    const tm = team()
    const f = addNode(treeOf(tm), 'folder', 'F', null)
    const a = addNode(treeOf(tm), 'note', 'A', null)
    const b = addNode(treeOf(tm), 'note', 'B', null)
    const c = addNode(treeOf(tm), 'note', 'C', null)
    expect(placeNode(treeOf(tm), b.id, f.id, 0)).toBe(true)
    expect(b.parentId).toBe(f.id)
    expect(teamTree(tm).children(f.id).map((n) => n.id)).toEqual([b.id])
    expect(teamTree(tm).children(null).map((n) => [n.id, n.order])).toEqual([[f.id, 0], [a.id, 1], [c.id, 2]])
    expect(placeNode(treeOf(tm), b.id, null, 1)).toBe(true)
    expect(teamTree(tm).children(null).map((n) => n.id)).toEqual([f.id, b.id, a.id, c.id])
    expect(teamTree(tm).children(null).map((n) => n.order)).toEqual([0, 1, 2, 3])
  })

  test('placeNode refuses moving a folder into its own descendant', () => {
    const tm = team({ noteTree: [node('f1', 'folder', 'F1', null), node('f2', 'folder', 'F2', 'f1')] })
    const before = JSON.stringify(tm.noteTree)
    expect(placeNode(tm.noteTree!, 'f1', 'f2', 0)).toBe(false)
    expect(placeNode(tm.noteTree!, 'f1', 'f1', 0)).toBe(false)
    expect(JSON.stringify(tm.noteTree)).toBe(before)
  })

  test('placeNode refuses an unknown node, a missing parent and a note as parent', () => {
    const tm = team({ noteTree: [node('f', 'folder', 'F', null), node('n', 'note', 'N', null), node('m', 'note', 'M', null)] })
    const before = JSON.stringify(tm.noteTree)
    expect(placeNode(tm.noteTree!, 'nope', null, 0)).toBe(false)
    expect(placeNode(tm.noteTree!, 'm', 'gone', 0)).toBe(false)
    expect(placeNode(tm.noteTree!, 'm', 'n', 0)).toBe(false)
    expect(JSON.stringify(tm.noteTree)).toBe(before)
  })

  test('placeNode refuses a move that would close a cycle in a damaged tree', () => {
    const tm = team({ noteTree: [node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b')] })
    expect(placeNode(tm.noteTree!, 'b', 'c', 0)).toBe(false)
  })

  test('removeNode removes the subtree and unlinks its notes', () => {
    const tm = team({
      noteTree: [node('f', 'folder', 'Folder', null), node('n1', 'note', 'Kickoff', 'f')],
      dailyNotes: { '2026-01-01': 'see @[Kickoff](tnote:n1) today' },
    })
    expect(removeNode(tm, TEAM, 'f')).toBe(1)
    expect(tm.dailyNotes['2026-01-01']).toBe('see ~Kickoff~ today')
    expect(teamNodes(tm)).toEqual([])
  })

  test('removeNode keeps the rest of the tree and mentions of other notes; unknown id removes nothing', () => {
    const tm = team({
      noteTree: [node('a', 'note', 'A', null), node('b', 'note', 'B', null)],
      generalNotes: '@[A](tnote:a) @[B](tnote:b) @[Team](tnote:main)',
    })
    expect(removeNode(tm, TEAM, 'nope')).toBe(0)
    expect(removeNode(tm, TEAM, 'a')).toBe(1)
    expect(teamNodes(tm).map((n) => n.id)).toEqual(['b'])
    expect(tm.generalNotes).toBe('~A~ @[B](tnote:b) @[Team](tnote:main)')
  })

  test('removeNode never unlinks the reserved main target, even for a damaged node with that id', () => {
    const tm = team({
      noteTree: [node('main', 'note', 'Impostor', null)],
      generalNotes: '@[Team notes](tnote:main)',
    })
    expect(removeNode(tm, TEAM, 'main')).toBe(1)
    expect(tm.generalNotes).toBe('@[Team notes](tnote:main)')
  })

  test('notePath joins the folders and the note title', () => {
    const tm = team({ noteTree: [
      node('f1', 'folder', 'Projects', null), node('f2', 'folder', 'Ingress migration', 'f1'), node('n', 'note', 'Q1 kickoff', 'f2'),
    ] })
    expect(notePath(tm, TEAM, 'n')).toBe('Projects › Ingress migration › Q1 kickoff')
    expect(notePath(tm, TEAM, 'f1')).toBe('Projects')
    expect(notePath(tm, TEAM, 'gone')).toBe('')
  })
})

describe('teamTree: one index every reader shares', () => {
  /** A hand-edited tree: a note under a note, an orphan, a two-folder cycle with a note hanging off it, a three-node cycle. */
  const damaged = (): Team => team({ noteTree: [
    node('f', 'folder', 'Projects', null, 0), node('n', 'note', 'Plan', 'f', 0),
    node('k', 'note', 'Under a note', 'n', 1), node('o', 'note', 'Orphan', 'gone', 2),
    node('b', 'folder', 'B', 'c', 3), node('c', 'folder', 'C', 'b', 4), node('d', 'note', 'D', 'b', 0),
    node('x', 'folder', 'X', 'z', 5), node('y', 'folder', 'Y', 'x', 6), node('z', 'folder', 'Z', 'y', 7), node('w', 'note', 'W', 'z', 0),
  ] })

  test('parentOf, children and path agree on a damaged tree, whichever way the tree is built', () => {
    const tm = damaged()
    const tree = teamTree(tm)
    expect(tree.children(null).map((n) => n.id)).toEqual(['f', 'k', 'o', 'b', 'c', 'x', 'y', 'z'])
    expect(tree.children('b').map((n) => n.id)).toEqual(['d'])
    expect(tree.children('z').map((n) => n.id)).toEqual(['w'])
    expect(tree.children('n')).toEqual([])
    for (const id of ['k', 'o', 'b', 'c', 'x', 'y', 'z']) expect(tree.parentOf(tree.node(id)!)).toBeNull()
    expect(tree.parentOf(tree.node('d')!)).toBe('b')
    expect(tree.parentOf(findTeamNode(tm, 'n')!)).toBe('f')
    expect(ownerTree(tm, TEAM).children(null).map((n) => n.id)).toEqual(tree.children(null).map((n) => n.id))
    expect(noteTree(tm.noteTree!).children(null).map((n) => n.id)).toEqual(tree.children(null).map((n) => n.id))
  })

  test('the hover path, the search title and the list placement agree on a damaged tree', () => {
    const tm = damaged()
    const tree = teamTree(tm)
    for (const n of teamNodes(tm)) {
      const path = tree.path(n.id)
      // Each step of the path is listed under the one before it, the first at the top level: where the list puts it.
      path.forEach((step, i) => expect(tree.parentOf(step)).toBe(i === 0 ? null : path[i - 1]!.id))
      expect(path.at(-1)).toBe(n)
      expect(notePath(tm, TEAM, n.id)).toBe(path.map((x) => x.title).join(' › '))
    }
    expect(notePath(tm, TEAM, 'k')).toBe('Under a note')
    expect(notePath(tm, TEAM, 'w')).toBe('Z › W')
    expect(notesInDisplayOrder(tree).map((n) => n.id)).toEqual(['n', 'k', 'o', 'd', 'w'])
  })

  /** ~1000 nodes in ~100 folders, nested three deep, each holding notes: the shape that took ~1 s per walk before. */
  function largeTree(): NoteNode[] {
    const nodes: NoteNode[] = []
    for (let f = 0; f < 100; f++) {
      const parent = f < 10 ? null : f < 40 ? `f${f % 10}` : `f${10 + (f % 30)}`
      nodes.push(node(`f${f}`, 'folder', `Folder ${f}`, parent, f))
      for (let i = 0; i < 9; i++) nodes.push(node(`f${f}n${i}`, 'note', `Note ${f}.${i}`, `f${f}`, 100 + i))
    }
    return nodes
  }

  test('a large tree walks in well under a frame budget (one index per walk, not a scan per folder)', () => {
    const tm = team({ noteTree: largeTree() })
    const start = performance.now()
    const order = notesInDisplayOrder(teamTree(tm))
    const walkMs = performance.now() - start
    const t0 = performance.now()
    const cands = teamRefCandidates(tm, 'en-US')
    const candMs = performance.now() - t0
    expect(order).toHaveLength(900)
    expect(cands.teamNotes).toHaveLength(901)
    expect(cands.teamNotes[1]!.path).toBe('Folder 0 › Folder 10 › Folder 60')
    // Generous bounds (the walk takes ~1 ms here): they only catch a return to quadratic work, not CI noise.
    expect(walkMs).toBeLessThan(50)
    expect(candMs).toBeLessThan(50)
  })

  test('a person tree is O(n): 900 notes in 100 folders walk under 50 ms', () => {
    const p = person('p', 'Mei', { notePages: largeTree() })
    const tm = team({ members: [p] })
    const start = performance.now()
    const order = notesInDisplayOrder(personTree(p))
    const walkMs = performance.now() - start
    const t0 = performance.now()
    const cands = teamRefCandidates(tm, 'en-US')
    const candMs = performance.now() - t0
    expect(order).toHaveLength(900)
    expect(cands.personNotes).toHaveLength(900)
    expect(cands.personNotes[0]!.path).toBe('Mei › Folder 0 › Folder 10 › Folder 60 › Note 60.0')
    expect(walkMs).toBeLessThan(50)
    expect(candMs).toBeLessThan(50)
  })
})

describe('person notes', () => {
  test('addNode on a person appends with order = count and a fresh id', () => {
    const p = person('p', 'Mei')
    const a = addNode(p.notePages ??= [], 'note', 'A', null)
    const b = addNode(p.notePages, 'note', 'B', null)
    expect(a).toMatchObject({ kind: 'note', title: 'A', body: '', order: 0, parentId: null })
    expect(b.order).toBe(1)
    expect(a.id).not.toBe(b.id)
    expect(findPersonNote(p, a.id)).toBe(a)
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['A', 'B'])
  })

  test('placeNode on a person renumbers 0..n-1', () => {
    const p = person('p', 'Mei')
    const pages = (p.notePages ??= [])
    const a = addNode(pages, 'note', 'A', null)
    addNode(pages, 'note', 'B', null)
    const c = addNode(pages, 'note', 'C', null)
    placeNode(pages, c.id, null, 0)
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['C', 'A', 'B'])
    expect(personTree(p).children(null).map((n) => n.order)).toEqual([0, 1, 2])
    placeNode(pages, a.id, null, 99)
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['C', 'B', 'A'])
    expect(placeNode(pages, 'nope', null, 0)).toBe(false)
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['C', 'B', 'A'])
  })

  test('a person tree nests folders like a team tree', () => {
    const p = person('p', 'Mei Chen')
    const tm = team({ members: [p] })
    const f = addNode(p.notePages ??= [], 'folder', '1:1 prep', null)
    const n = addNode(p.notePages, 'note', 'Q1', f.id)
    const tree = personTree(p)
    expect(tree.children(null).map((x) => x.id)).toEqual([f.id])
    expect(tree.children(f.id).map((x) => x.id)).toEqual([n.id])
    expect(notePath(tm, member('p'), n.id)).toBe('Mei Chen › 1:1 prep › Q1')
    expect(notePath(tm, member('p'), 'gone')).toBe('')
    expect(notePath(tm, member('nobody'), n.id)).toBe('')
  })

  test('removeNode unlinks pnote mentions in another person\'s note', () => {
    const mei = person('p1', 'Mei Chen')
    const lu = person('p2', 'Lu', { notes: 'talk about @[Career plan](pnote:PLACEHOLDER) and @[Mei Chen](person:p1)' })
    const tm = team({ members: [mei, lu] })
    const page = addNode(mei.notePages ??= [], 'note', 'Career plan', null)
    lu.notes = lu.notes.replace('PLACEHOLDER', page.id)
    addNode(mei.notePages, 'note', 'Keep', null)
    expect(removeNode(tm, member('p1'), page.id)).toBe(1)
    expect(lu.notes).toBe('talk about ~Career plan~ and @[Mei Chen](person:p1)')
    expect(personTree(mei).children(null).map((n) => n.title)).toEqual(['Keep'])
  })

  test('removeNode on a person folder unlinks every pnote inside it', () => {
    const mei = person('p1', 'Mei Chen')
    const tm = team({ members: [mei], noteTree: [node('t', 'note', 'Team page', null, 0, 'see @[Q1](pnote:PLACEHOLDER)')] })
    const f = addNode(mei.notePages ??= [], 'folder', '1:1 prep', null)
    const sub = addNode(mei.notePages, 'folder', 'Old', f.id)
    const n = addNode(mei.notePages, 'note', 'Q1', sub.id)
    const keep = addNode(mei.notePages, 'note', 'Keep', null)
    tm.noteTree![0]!.body = tm.noteTree![0]!.body.replace('PLACEHOLDER', n.id)
    expect(removeNode(tm, member('p1'), f.id)).toBe(1)
    expect(tm.noteTree![0]!.body).toBe('see ~Q1~')
    expect(mei.notePages).toEqual([keep])
  })

  test('removeNode of an unknown id, or of a missing person, changes nothing', () => {
    const mei = person('p1', 'Mei')
    const tm = team({ members: [mei] })
    addNode(mei.notePages ??= [], 'note', 'A', null)
    expect(removeNode(tm, member('p1'), 'nope')).toBe(0)
    expect(removeNode(tm, member('nobody'), mei.notePages[0]!.id)).toBe(0)
    expect(mei.notePages).toHaveLength(1)
  })

  test('placeNode refuses a person folder into its own subtree', () => {
    const p = person('p', 'Mei')
    const pages = (p.notePages ??= [])
    const f = addNode(pages, 'folder', 'F', null)
    const inner = addNode(pages, 'folder', 'Inner', f.id)
    const before = JSON.stringify(pages)
    expect(placeNode(pages, f.id, inner.id, 0)).toBe(false)
    expect(JSON.stringify(pages)).toBe(before)
  })
})

describe('resolveNoteLoc', () => {
  function docWithNotes() {
    const doc = createEmptyDocument('en-US')
    const tm = createEmptyTeam('t1', 'Alpha', '🅰️', 'en-US')
    tm.members.push(person('m1', 'Mei', { notePages: [node('a', 'note', 'Career plan', null), node('pf', 'folder', '1:1 prep', null)] }))
    tm.noteTree = [node('f1', 'folder', 'Projects', null), node('n1', 'note', 'Q1 kickoff', 'f1')]
    doc.teams.push(tm)
    return doc
  }
  const pl = (noteId?: string): Loc => ({ teamId: 't1', ref: { kind: 'person', personId: 'm1', group: 'members', ...(noteId ? { noteId } : {}) } })
  const gl = (noteId?: string): Loc => ({ teamId: 't1', ref: noteId ? { kind: 'general', noteId } : { kind: 'general' } })

  test('keeps a live person page and a live team note (same object)', () => {
    const doc = docWithNotes()
    const live = pl('a')
    expect(resolveNoteLoc(doc, live)).toBe(live)
    const liveG = gl('n1')
    expect(resolveNoteLoc(doc, liveG)).toBe(liveG)
  })

  test('drops a deleted noteId: the owner\'s Main / Team notes', () => {
    const doc = docWithNotes()
    expect(resolveNoteLoc(doc, pl('deleted'))).toEqual(pl())
    expect(resolveNoteLoc(doc, gl('deleted'))).toEqual(gl())
  })

  test('drops a folder id', () => {
    const doc = docWithNotes()
    expect(resolveNoteLoc(doc, gl('f1'))).toEqual(gl())
  })

  test('resolveNoteLoc sends a person ref naming a folder to Main', () => {
    const doc = docWithNotes()
    expect(resolveNoteLoc(doc, pl('pf')).ref).toEqual({ kind: 'person', personId: 'm1', group: 'members' })
  })

  test('the reserved Team notes id becomes the fixed note', () => {
    expect(resolveNoteLoc(docWithNotes(), gl(TEAM_MAIN_NOTE))).toEqual(gl())
  })

  test('a Loc with no noteId, or of another kind, is returned as is', () => {
    const doc = docWithNotes()
    const main = pl()
    expect(resolveNoteLoc(doc, main)).toBe(main)
    const risks: Loc = { teamId: 't1', ref: { kind: 'risks' } }
    expect(resolveNoteLoc(doc, risks)).toBe(risks)
  })

  test('a missing person or team is left to the existing "not found" handling', () => {
    const doc = docWithNotes()
    const nobody: Loc = { teamId: 't1', ref: { kind: 'person', personId: 'zzz', group: 'members', noteId: 'a' } }
    expect(resolveNoteLoc(doc, nobody)).toBe(nobody)
    const noTeam: Loc = { teamId: 'gone', ref: { kind: 'general', noteId: 'n1' } }
    expect(resolveNoteLoc(doc, noTeam)).toBe(noTeam)
  })

  test('a non-folder node of any other kind counts as a note', () => {
    const doc = docWithNotes()
    doc.teams[0]!.noteTree!.push({ ...node('w', 'note', 'Weird', null), kind: 'page' as unknown as 'note' })
    const live = gl('w')
    expect(resolveNoteLoc(doc, live)).toBe(live)
  })
})

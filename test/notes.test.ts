import { describe, test, expect } from 'vitest'
import {
  TEAM_MAIN_NOTE, personNotes, findPersonNote, teamNodes, findTeamNode, childrenOf, nodePath, descendantIds,
  addPersonNote, addTeamNode, placePersonNote, placeTeamNode, removePersonNote, removeTeamNode,
  personNotePath, teamNotePath, resolveNoteLoc, teamTree, shownParent, teamNotesInDisplayOrder,
} from '../src/core/notes'
import { teamRefCandidates } from '../src/core/search'
import { createEmptyDocument, createEmptyTeam } from '../src/core/document'
import type { Loc, Person, Team, TeamNoteNode } from '../src/core/types'

function person(id: string, name: string, extra: Partial<Person> = {}): Person {
  return { id, name, role: '', parentId: null, order: 0, notes: '', ...extra }
}
function team(extra: Partial<Team> = {}): Team {
  return {
    id: 'T1', name: 'Team', emoji: '', stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {}, ...extra,
  }
}
function node(id: string, kind: 'folder' | 'note', title: string, parentId: string | null, order = 0, body = ''): TeamNoteNode {
  return { id, kind, title, parentId, order, body }
}

describe('readers on absent fields', () => {
  test('personNotes and teamNodes are [] when the optional field is absent', () => {
    expect(personNotes(person('p', 'Mei'))).toEqual([])
    expect(teamNodes(team())).toEqual([])
    expect(findPersonNote(person('p', 'Mei'), 'x')).toBeUndefined()
    expect(findTeamNode(team(), 'x')).toBeUndefined()
    expect(TEAM_MAIN_NOTE).toBe('main')
  })

  test('personNotes sorts by order without touching the stored array', () => {
    const p = person('p', 'Mei', { notePages: [
      { id: 'b', title: 'B', body: '', order: 1 }, { id: 'a', title: 'A', body: '', order: 0 },
    ] })
    expect(personNotes(p).map((n) => n.id)).toEqual(['a', 'b'])
    expect(p.notePages!.map((n) => n.id)).toEqual(['b', 'a'])
  })
})

describe('team note tree', () => {
  test('childrenOf treats orphan and cyclic nodes as top level', () => {
    const tm = team({ noteTree: [
      node('a', 'note', 'A', 'gone'), node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
    ] })
    const top = childrenOf(tm, null).map((n) => n.id)
    expect(top).toContain('a')
    expect(top).toContain('b')
    expect(top).toContain('c')
    const path = nodePath(tm, 'b')
    expect(path[path.length - 1]!.id).toBe('b')
  })

  test('a node under a cycle (not in it) stays under its parent; a note never holds children', () => {
    const tm = team({ noteTree: [
      node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
      node('d', 'note', 'D', 'b'),
      node('n', 'note', 'N', null), node('k', 'note', 'K', 'n'),
    ] })
    expect(childrenOf(tm, 'b').map((x) => x.id)).toEqual(['d'])
    expect(childrenOf(tm, 'n')).toEqual([])
    expect(childrenOf(tm, null).map((x) => x.id).sort()).toEqual(['b', 'c', 'k', 'n'])
  })

  test('childrenOf sorts by order and an unknown kind counts as a note', () => {
    const odd = { id: 'x', kind: 'weird', title: 'X', parentId: null, order: 0, body: '' } as unknown as TeamNoteNode
    const tm = team({ noteTree: [
      node('f', 'folder', 'F', null, 2), odd, node('y', 'note', 'Y', 'x', 0), node('n', 'note', 'N', 'f', 5), node('m', 'note', 'M', 'f', 1),
    ] })
    expect(childrenOf(tm, null).map((n) => n.id)).toEqual(['x', 'y', 'f'])
    expect(childrenOf(tm, 'f').map((n) => n.id)).toEqual(['m', 'n'])
  })

  test('nodePath is root to node as the list nests it: it stops at a missing parent and at a cycle', () => {
    const tm = team({ noteTree: [
      node('f1', 'folder', 'Projects', null), node('f2', 'folder', 'Ingress', 'f1'), node('n', 'note', 'Q1', 'f2'),
      node('c1', 'note', 'Loop', 'c2'), node('c2', 'folder', 'Loop folder', 'c1'), node('o', 'note', 'Orphan', 'gone'),
    ] })
    expect(nodePath(tm, 'n').map((x) => x.id)).toEqual(['f1', 'f2', 'n'])
    // c1 and c2 parent each other, so both show at top level (childrenOf): the path agrees with the list.
    expect(nodePath(tm, 'c1').map((x) => x.id)).toEqual(['c1'])
    expect(nodePath(tm, 'o').map((x) => x.id)).toEqual(['o'])
    expect(nodePath(tm, 'nope')).toEqual([])
  })

  test('descendantIds is the node plus everything under it, and terminates on a cycle', () => {
    const tm = team({ noteTree: [
      node('f1', 'folder', 'F1', null), node('f2', 'folder', 'F2', 'f1'), node('n', 'note', 'N', 'f2'), node('z', 'note', 'Z', null),
      node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b'),
    ] })
    expect(descendantIds(tm, 'f1').sort()).toEqual(['f1', 'f2', 'n'])
    expect(descendantIds(tm, 'z')).toEqual(['z'])
    expect(descendantIds(tm, 'b')).toContain('b')
    expect(descendantIds(tm, 'nope')).toEqual([])
  })

  test('addTeamNode appends last among its siblings with a fresh id', () => {
    const tm = team()
    const f = addTeamNode(tm, 'folder', 'Projects', null)
    const a = addTeamNode(tm, 'note', 'A', f.id)
    const b = addTeamNode(tm, 'note', 'B', f.id)
    const top = addTeamNode(tm, 'note', 'Top', null)
    expect(f).toMatchObject({ kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' })
    expect([a.order, b.order, top.order]).toEqual([0, 1, 1])
    expect(new Set([f.id, a.id, b.id, top.id]).size).toBe(4)
    expect(teamNodes(tm)).toHaveLength(4)
  })

  test('placeTeamNode reorders within a folder and renumbers 0..n-1', () => {
    const tm = team()
    const a = addTeamNode(tm, 'note', 'A', null)
    const b = addTeamNode(tm, 'note', 'B', null)
    const c = addTeamNode(tm, 'note', 'C', null)
    expect(placeTeamNode(tm, c.id, null, 0)).toBe(true)
    expect(childrenOf(tm, null).map((n) => n.title)).toEqual(['C', 'A', 'B'])
    expect(childrenOf(tm, null).map((n) => n.order)).toEqual([0, 1, 2])
    expect(placeTeamNode(tm, a.id, null, 99)).toBe(true)
    expect(childrenOf(tm, null).map((n) => n.title)).toEqual(['C', 'B', 'A'])
    expect(b.order).toBe(1)
  })

  test('placeTeamNode re-parents, closing the gap left behind', () => {
    const tm = team()
    const f = addTeamNode(tm, 'folder', 'F', null)
    const a = addTeamNode(tm, 'note', 'A', null)
    const b = addTeamNode(tm, 'note', 'B', null)
    const c = addTeamNode(tm, 'note', 'C', null)
    expect(placeTeamNode(tm, b.id, f.id, 0)).toBe(true)
    expect(b.parentId).toBe(f.id)
    expect(childrenOf(tm, f.id).map((n) => n.id)).toEqual([b.id])
    expect(childrenOf(tm, null).map((n) => [n.id, n.order])).toEqual([[f.id, 0], [a.id, 1], [c.id, 2]])
    expect(placeTeamNode(tm, b.id, null, 1)).toBe(true)
    expect(childrenOf(tm, null).map((n) => n.id)).toEqual([f.id, b.id, a.id, c.id])
    expect(childrenOf(tm, null).map((n) => n.order)).toEqual([0, 1, 2, 3])
  })

  test('placeTeamNode refuses moving a folder into its own descendant', () => {
    const tm = team({ noteTree: [node('f1', 'folder', 'F1', null), node('f2', 'folder', 'F2', 'f1')] })
    const before = JSON.stringify(tm.noteTree)
    expect(placeTeamNode(tm, 'f1', 'f2', 0)).toBe(false)
    expect(placeTeamNode(tm, 'f1', 'f1', 0)).toBe(false)
    expect(JSON.stringify(tm.noteTree)).toBe(before)
  })

  test('placeTeamNode refuses an unknown node, a missing parent and a note as parent', () => {
    const tm = team({ noteTree: [node('f', 'folder', 'F', null), node('n', 'note', 'N', null), node('m', 'note', 'M', null)] })
    const before = JSON.stringify(tm.noteTree)
    expect(placeTeamNode(tm, 'nope', null, 0)).toBe(false)
    expect(placeTeamNode(tm, 'm', 'gone', 0)).toBe(false)
    expect(placeTeamNode(tm, 'm', 'n', 0)).toBe(false)
    expect(JSON.stringify(tm.noteTree)).toBe(before)
  })

  test('placeTeamNode refuses a move that would close a cycle in a damaged tree', () => {
    const tm = team({ noteTree: [node('b', 'folder', 'B', 'c'), node('c', 'folder', 'C', 'b')] })
    expect(placeTeamNode(tm, 'b', 'c', 0)).toBe(false)
  })

  test('removeTeamNode removes the subtree and unlinks its notes', () => {
    const tm = team({
      noteTree: [node('f', 'folder', 'Folder', null), node('n1', 'note', 'Kickoff', 'f')],
      dailyNotes: { '2026-01-01': 'see @[Kickoff](tnote:n1) today' },
    })
    expect(removeTeamNode(tm, 'f')).toBe(1)
    expect(tm.dailyNotes['2026-01-01']).toBe('see ~Kickoff~ today')
    expect(teamNodes(tm)).toEqual([])
  })

  test('removeTeamNode keeps the rest of the tree and mentions of other notes; unknown id removes nothing', () => {
    const tm = team({
      noteTree: [node('a', 'note', 'A', null), node('b', 'note', 'B', null)],
      generalNotes: '@[A](tnote:a) @[B](tnote:b) @[Team](tnote:main)',
    })
    expect(removeTeamNode(tm, 'nope')).toBe(0)
    expect(removeTeamNode(tm, 'a')).toBe(1)
    expect(teamNodes(tm).map((n) => n.id)).toEqual(['b'])
    expect(tm.generalNotes).toBe('~A~ @[B](tnote:b) @[Team](tnote:main)')
  })

  test('removeTeamNode never unlinks the reserved main target, even for a damaged node with that id', () => {
    const tm = team({
      noteTree: [node('main', 'note', 'Impostor', null)],
      generalNotes: '@[Team notes](tnote:main)',
    })
    expect(removeTeamNode(tm, 'main')).toBe(1)
    expect(tm.generalNotes).toBe('@[Team notes](tnote:main)')
  })

  test('teamNotePath joins the folders and the note title', () => {
    const tm = team({ noteTree: [
      node('f1', 'folder', 'Projects', null), node('f2', 'folder', 'Ingress migration', 'f1'), node('n', 'note', 'Q1 kickoff', 'f2'),
    ] })
    expect(teamNotePath(tm, 'n')).toBe('Projects › Ingress migration › Q1 kickoff')
    expect(teamNotePath(tm, 'f1')).toBe('Projects')
    expect(teamNotePath(tm, 'gone')).toBe('')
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

  test('parentOf, children, path and childrenOf agree with the old per-call rules on a damaged tree', () => {
    const tm = damaged()
    const tree = teamTree(tm)
    expect(tree.children(null).map((n) => n.id)).toEqual(['f', 'k', 'o', 'b', 'c', 'x', 'y', 'z'])
    expect(tree.children('b').map((n) => n.id)).toEqual(['d'])
    expect(tree.children('z').map((n) => n.id)).toEqual(['w'])
    expect(tree.children('n')).toEqual([])
    for (const id of ['k', 'o', 'b', 'c', 'x', 'y', 'z']) expect(tree.parentOf(tree.node(id)!)).toBeNull()
    expect(tree.parentOf(tree.node('d')!)).toBe('b')
    expect(shownParent(tm, findTeamNode(tm, 'n')!)).toBe('f')
    expect(childrenOf(tm, null).map((n) => n.id)).toEqual(tree.children(null).map((n) => n.id))
  })

  test('the hover path, the search title and the list placement agree on a damaged tree', () => {
    const tm = damaged()
    const tree = teamTree(tm)
    for (const n of teamNodes(tm)) {
      const path = nodePath(tm, n.id)
      // Each step of the path is listed under the one before it, the first at the top level: where the list puts it.
      path.forEach((step, i) => expect(tree.parentOf(step)).toBe(i === 0 ? null : path[i - 1]!.id))
      expect(path.at(-1)).toBe(n)
      expect(teamNotePath(tm, n.id)).toBe(path.map((x) => x.title).join(' › '))
    }
    expect(teamNotePath(tm, 'k')).toBe('Under a note')
    expect(teamNotePath(tm, 'w')).toBe('Z › W')
    expect(teamNotesInDisplayOrder(tm).map((n) => n.id)).toEqual(['n', 'k', 'o', 'd', 'w'])
  })

  test('a large tree walks in well under a frame budget (one index per walk, not a scan per folder)', () => {
    // ~1000 nodes in ~100 folders, nested three deep, each holding notes: the shape that took ~1 s per walk before.
    const nodes: TeamNoteNode[] = []
    for (let f = 0; f < 100; f++) {
      const parent = f < 10 ? null : f < 40 ? `f${f % 10}` : `f${10 + (f % 30)}`
      nodes.push(node(`f${f}`, 'folder', `Folder ${f}`, parent, f))
      for (let i = 0; i < 9; i++) nodes.push(node(`f${f}n${i}`, 'note', `Note ${f}.${i}`, `f${f}`, 100 + i))
    }
    const tm = team({ noteTree: nodes })
    const start = performance.now()
    const order = teamNotesInDisplayOrder(tm)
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
})

describe('person notes', () => {
  test('addPersonNote appends with order = count and a fresh id', () => {
    const p = person('p', 'Mei')
    const a = addPersonNote(p, 'A')
    const b = addPersonNote(p, 'B')
    expect(a).toMatchObject({ title: 'A', body: '', order: 0 })
    expect(b.order).toBe(1)
    expect(a.id).not.toBe(b.id)
    expect(findPersonNote(p, a.id)).toBe(a)
    expect(personNotes(p).map((n) => n.title)).toEqual(['A', 'B'])
  })

  test('placePersonNote renumbers 0..n-1', () => {
    const p = person('p', 'Mei')
    const a = addPersonNote(p, 'A')
    addPersonNote(p, 'B')
    const c = addPersonNote(p, 'C')
    placePersonNote(p, c.id, 0)
    expect(personNotes(p).map((n) => n.title)).toEqual(['C', 'A', 'B'])
    expect(personNotes(p).map((n) => n.order)).toEqual([0, 1, 2])
    placePersonNote(p, a.id, 99)
    expect(personNotes(p).map((n) => n.title)).toEqual(['C', 'B', 'A'])
    placePersonNote(p, 'nope', 0)
    expect(personNotes(p).map((n) => n.title)).toEqual(['C', 'B', 'A'])
  })

  test('removePersonNote unlinks pnote mentions in another person\'s note', () => {
    const mei = person('p1', 'Mei Chen')
    const lu = person('p2', 'Lu', { notes: 'talk about @[Career plan](pnote:PLACEHOLDER) and @[Mei Chen](person:p1)' })
    const tm = team({ members: [mei, lu] })
    const page = addPersonNote(mei, 'Career plan')
    lu.notes = lu.notes.replace('PLACEHOLDER', page.id)
    addPersonNote(mei, 'Keep')
    removePersonNote(tm, mei, page.id)
    expect(lu.notes).toBe('talk about ~Career plan~ and @[Mei Chen](person:p1)')
    expect(personNotes(mei).map((n) => [n.title, n.order])).toEqual([['Keep', 0]])
  })

  test('removePersonNote of an unknown id changes nothing', () => {
    const mei = person('p1', 'Mei')
    const tm = team({ members: [mei] })
    addPersonNote(mei, 'A')
    removePersonNote(tm, mei, 'nope')
    expect(personNotes(mei)).toHaveLength(1)
  })

  test('personNotePath is "Person › Note"', () => {
    const p = person('p', 'Mei Chen')
    const n = addPersonNote(p, 'Career plan')
    expect(personNotePath(p, n)).toBe('Mei Chen › Career plan')
  })
})

describe('resolveNoteLoc', () => {
  function docWithNotes() {
    const doc = createEmptyDocument('en-US')
    const tm = createEmptyTeam('t1', 'Alpha', '🅰️', 'en-US')
    tm.members.push(person('m1', 'Mei', { notePages: [{ id: 'a', title: 'Career plan', body: '', order: 0 }] }))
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

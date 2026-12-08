import {
  duplicatePersonNote, duplicateTeamNode, transferPersonNote, transferTeamNode,
} from '../src/core/note-transfer'
import { findTeamNode, personTree, subtreeIds, teamTree, TEAM_MAIN_NOTE } from '../src/core/notes'
import type { Person, Team, TeamNoteNode } from '../src/core/types'

const suffix = (title: string): string => `${title} (copy)`

function person(id: string, name: string, extra: Partial<Person> = {}): Person {
  return { id, name, role: '', parentId: null, order: 0, notes: '', ...extra }
}

function node(id: string, kind: 'folder' | 'note', title: string, parentId: string | null, order: number, body = ''): TeamNoteNode {
  return { id, kind, title, parentId, order, body }
}

function team(id: string, extra: Partial<Team> = {}): Team {
  return {
    id, name: id, emoji: '', stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {}, ...extra,
  }
}

describe('duplicatePersonNote', () => {
  test('places the copy right after the original, titled with the suffix, with a fresh id', () => {
    const p = person('p1', 'Ana', {
      notePages: [
        { id: 'a', kind: 'note', title: 'Career', parentId: null, body: 'see @[Bruno](person:p2)', order: 0 },
        { id: 'b', kind: 'note', title: 'Goals', parentId: null, body: '', order: 1 },
      ],
    })
    const tm = team('T1', { members: [p] })
    const copy = duplicatePersonNote(tm, p, 'a', suffix, 'Main')
    expect(copy.id).not.toBe('a')
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['Career', 'Career (copy)', 'Goals'])
    // Same team: mentions inside stay live.
    expect(copy.body).toBe('see @[Bruno](person:p2)')
  })

  test('duplicating Main gives an ordinary note titled with the fixed name, first in the list', () => {
    const p = person('p1', 'Ana', { notes: 'main body', notePages: [{ id: 'a', kind: 'note', title: 'Career', parentId: null, body: '', order: 0 }] })
    const tm = team('T1', { members: [p] })
    const copy = duplicatePersonNote(tm, p, null, suffix, 'Main')
    expect(copy.title).toBe('Main')
    expect(copy.body).toBe('main body')
    expect(personTree(p).children(null).map((n) => n.id)).toEqual([copy.id, 'a'])
    expect(p.notes).toBe('main body')
  })
})

describe('duplicateTeamNode', () => {
  test('duplicateTeamNode re-ids a folder subtree and keeps structure', () => {
    const tm = team('T1', {
      noteTree: [
        node('f', 'folder', 'Projects', null, 0),
        node('sub', 'folder', 'Ingress', 'f', 0),
        node('n1', 'note', 'Kickoff', 'sub', 0, 'kick'),
        node('n2', 'note', 'Plan', 'f', 1, 'plan'),
        node('after', 'note', 'After', null, 1),
      ],
    })
    const copy = duplicateTeamNode(tm, 'f', suffix, 'Team notes')
    expect(copy.title).toBe('Projects (copy)')
    expect(copy.kind).toBe('folder')
    const oldIds = new Set(['f', 'sub', 'n1', 'n2', 'after'])
    const newIds = subtreeIds(teamTree(tm), copy.id)
    expect(newIds).toHaveLength(4)
    for (const id of newIds) expect(oldIds.has(id)).toBe(false)
    // Placed right after the original, before 'after'.
    expect(teamTree(tm).children(null).map((n) => n.title)).toEqual(['Projects', 'Projects (copy)', 'After'])
    // Same shape below the copy: only the root carries the suffix.
    const kids = teamTree(tm).children(copy.id)
    expect(kids.map((n) => [n.kind, n.title])).toEqual([['folder', 'Ingress'], ['note', 'Plan']])
    expect(teamTree(tm).children(kids[0]!.id).map((n) => [n.title, n.body])).toEqual([['Kickoff', 'kick']])
    // The original is untouched.
    expect(teamTree(tm).children('f').map((n) => n.id)).toEqual(['sub', 'n2'])
    expect(teamTree(tm).children('sub').map((n) => n.id)).toEqual(['n1'])
  })

  test('duplicating Team notes gives a top-level note titled with the fixed name, first', () => {
    const tm = team('T1', { generalNotes: 'team body', noteTree: [node('a', 'note', 'A', null, 0)] })
    const copy = duplicateTeamNode(tm, TEAM_MAIN_NOTE, suffix, 'Team notes')
    expect([copy.kind, copy.title, copy.body, copy.parentId]).toEqual(['note', 'Team notes', 'team body', null])
    expect(teamTree(tm).children(null).map((n) => n.id)).toEqual([copy.id, 'a'])
  })
})

describe('transferPersonNote', () => {
  function twoTeams(): Team[] {
    const t1 = team('T1', {
      members: [
        person('p1', 'Ana', { notePages: [{ id: 'n1', kind: 'note', title: 'Career', parentId: null, body: 'with @[Bruno](person:p2) and @[Risk](risk:r1)', order: 0 }] }),
        person('p2', 'Bruno', { notes: 'see @[Career](pnote:n1)' }),
      ],
      dailyNotes: { '2026-12-01': 'about @[Career](pnote:n1)' },
    })
    const t2 = team('T2', { stakeholders: [person('q1', 'Carla')] })
    return [t1, t2]
  }

  test('same-team move of a person note keeps its id, so mentions still resolve', () => {
    const teams = twoTeams()
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: 'n1' }, { teamId: 'T1', personId: 'p2' }, 'move', 'Main')
    const [t1] = teams
    expect(t1!.members[0]!.notePages).toEqual([])
    const moved = t1!.members[1]!.notePages!
    expect(moved.map((n) => [n.id, n.title])).toEqual([['n1', 'Career']])
    // Nothing is rewritten: the body and every mention of it stay as they were.
    expect(moved[0]!.body).toBe('with @[Bruno](person:p2) and @[Risk](risk:r1)')
    expect(t1!.members[1]!.notes).toBe('see @[Career](pnote:n1)')
    expect(t1!.dailyNotes['2026-12-01']).toBe('about @[Career](pnote:n1)')
  })

  test('cross-team move strips mentions inside and unlinks mentions in the source', () => {
    const teams = twoTeams()
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: 'n1' }, { teamId: 'T2', personId: 'q1' }, 'move', 'Main')
    const [t1, t2] = teams
    expect(t1!.members[0]!.notePages).toEqual([])
    const landed = t2!.stakeholders[0]!.notePages!
    expect(landed).toHaveLength(1)
    expect(landed[0]!.title).toBe('Career')
    expect(landed[0]!.body).toBe('with Bruno and Risk')
    expect(t1!.members[1]!.notes).toBe('see ~Career~')
    expect(t1!.dailyNotes['2026-12-01']).toBe('about ~Career~')
  })

  test('cross-team copy leaves the source untouched', () => {
    const teams = twoTeams()
    const before = structuredClone(teams[0]!)
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: 'n1' }, { teamId: 'T2', personId: 'q1' }, 'copy', 'Main')
    expect(teams[0]).toEqual(before)
    const landed = teams[1]!.stakeholders[0]!.notePages!
    expect(landed).toHaveLength(1)
    expect(landed[0]!.id).not.toBe('n1')
    expect(landed[0]!.body).toBe('with Bruno and Risk')
  })

  test('a copy is appended last at the target, with a fresh id even in the same team', () => {
    const teams = twoTeams()
    teams[0]!.members[1]!.notePages = [{ id: 'x', kind: 'note', title: 'X', parentId: null, body: '', order: 0 }]
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: 'n1' }, { teamId: 'T1', personId: 'p2' }, 'copy', 'Main')
    const pages = personTree(teams[0]!.members[1]!).children(null)
    expect(pages.map((n) => n.title)).toEqual(['X', 'Career'])
    expect(pages[1]!.id).not.toBe('n1')
    expect(pages[1]!.body).toBe('with @[Bruno](person:p2) and @[Risk](risk:r1)')
    expect(teams[0]!.members[0]!.notePages).toHaveLength(1)
  })

  test('copying Main creates a note titled Main at the target', () => {
    const teams = twoTeams()
    teams[0]!.members[0]!.notes = 'main @[Bruno](person:p2)'
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: null }, { teamId: 'T2', personId: 'q1' }, 'copy', 'Main')
    const landed = teams[1]!.stakeholders[0]!.notePages!
    expect(landed.map((n) => [n.title, n.body])).toEqual([['Main', 'main Bruno']])
    expect(teams[0]!.members[0]!.notes).toBe('main @[Bruno](person:p2)')
  })

  test('copying Main to its own person is a Duplicate: placed right after Main', () => {
    const teams = twoTeams()
    teams[0]!.members[0]!.notes = 'main'
    transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: null }, { teamId: 'T1', personId: 'p1' }, 'copy', 'Main')
    expect(personTree(teams[0]!.members[0]!).children(null).map((n) => [n.title, n.body])).toEqual([['Main', 'main'], ['Career', expect.any(String)]])
  })

  test('moving Main throws', () => {
    const teams = twoTeams()
    expect(() => transferPersonNote(teams, { teamId: 'T1', personId: 'p1', noteId: null }, { teamId: 'T2', personId: 'q1' }, 'move', 'Main')).toThrow()
  })
})

describe('transferTeamNode', () => {
  function twoTeams(): Team[] {
    const t1 = team('T1', {
      noteTree: [
        node('f', 'folder', 'Projects', null, 0),
        node('n1', 'note', 'Kickoff', 'f', 0, 'see @[Plan](tnote:n2) and @[Ana](person:p1)'),
        node('n2', 'note', 'Plan', 'f', 1, 'plan'),
        node('other', 'note', 'Other', null, 1, 'links @[Kickoff](tnote:n1)'),
        node('g', 'folder', 'Archive', null, 2),
      ],
      generalNotes: 'team @[Plan](tnote:n2)',
    })
    const t2 = team('T2', { noteTree: [node('h', 'folder', 'Inbox', null, 0)] })
    return [t1, t2]
  }

  test('same-team move keeps ids and nothing is rewritten', () => {
    const teams = twoTeams()
    transferTeamNode(teams, { teamId: 'T1', id: 'f' }, { teamId: 'T1', parentId: 'g' }, 'move', 'Team notes')
    const t1 = teams[0]!
    expect(teamTree(t1).children('g').map((n) => n.id)).toEqual(['f'])
    expect(teamTree(t1).children('f').map((n) => n.id)).toEqual(['n1', 'n2'])
    expect(findTeamNode(t1, 'other')!.body).toBe('links @[Kickoff](tnote:n1)')
  })

  test('cross-team move of a folder strips mentions inside and unlinks the source', () => {
    const teams = twoTeams()
    transferTeamNode(teams, { teamId: 'T1', id: 'f' }, { teamId: 'T2', parentId: 'h' }, 'move', 'Team notes')
    const [t1, t2] = teams
    expect(t1!.noteTree!.map((n) => n.id)).toEqual(['other', 'g'])
    const landed = teamTree(t2!).children('h')
    expect(landed.map((n) => n.title)).toEqual(['Projects'])
    const inside = teamTree(t2!).children(landed[0]!.id)
    expect(inside.map((n) => [n.title, n.body])).toEqual([['Kickoff', 'see Plan and Ana'], ['Plan', 'plan']])
    expect(findTeamNode(t1!, 'other')!.body).toBe('links ~Kickoff~')
    expect(t1!.generalNotes).toBe('team ~Plan~')
  })

  test('cross-team copy leaves the source untouched and re-ids the subtree', () => {
    const teams = twoTeams()
    const before = structuredClone(teams[0]!)
    transferTeamNode(teams, { teamId: 'T1', id: 'f' }, { teamId: 'T2', parentId: null }, 'copy', 'Team notes')
    expect(teams[0]).toEqual(before)
    const top = teamTree(teams[1]!).children(null)
    expect(top.map((n) => n.title)).toEqual(['Inbox', 'Projects'])
    const inside = teamTree(teams[1]!).children(top[1]!.id)
    expect(inside.map((n) => n.title)).toEqual(['Kickoff', 'Plan'])
    for (const n of [top[1]!, ...inside]) expect(['f', 'n1', 'n2']).not.toContain(n.id)
    expect(inside[0]!.body).toBe('see Plan and Ana')
  })

  test('a same-team move into its own subtree changes nothing', () => {
    const teams = twoTeams()
    teams[0]!.noteTree!.push(node('sub', 'folder', 'Sub', 'f', 2))
    const before = structuredClone(teams[0]!)
    transferTeamNode(teams, { teamId: 'T1', id: 'f' }, { teamId: 'T1', parentId: 'sub' }, 'move', 'Team notes')
    expect(teams[0]).toEqual(before)
  })

  test('copying Team notes creates a note titled Team notes at the target', () => {
    const teams = twoTeams()
    transferTeamNode(teams, { teamId: 'T1', id: TEAM_MAIN_NOTE }, { teamId: 'T2', parentId: 'h' }, 'copy', 'Team notes')
    expect(teamTree(teams[1]!).children('h').map((n) => [n.kind, n.title, n.body])).toEqual([['note', 'Team notes', 'team Plan']])
  })

  test('moving Team notes throws', () => {
    expect(() => transferTeamNode(twoTeams(), { teamId: 'T1', id: TEAM_MAIN_NOTE }, { teamId: 'T2', parentId: null }, 'move', 'Team notes')).toThrow()
  })
})

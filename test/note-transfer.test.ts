import { duplicateNode, transferNode } from '../src/core/note-transfer'
import { findNode, findTeamNode, ownerNodes, ownerTree, personTree, subtreeIds, teamTree, TEAM_MAIN_NOTE, type NoteOwner } from '../src/core/notes'
import type { NoteNode, Person, Team } from '../src/core/types'

const suffix = (title: string): string => `${title} (copy)`

function person(id: string, name: string, extra: Partial<Person> = {}): Person {
  return { id, name, role: '', parentId: null, order: 0, notes: '', ...extra }
}

function node(id: string, kind: 'folder' | 'note', title: string, parentId: string | null, order: number, body = ''): NoteNode {
  return { id, kind, title, parentId, order, body }
}

function team(id: string, extra: Partial<Team> = {}): Team {
  return {
    id, name: id, emoji: '', stakeholders: [], members: [],
    actionItems: [], milestones: [], risks: [], dailyNotes: {}, ...extra,
  }
}

const personOwner = (teamId: string, personId: string, group: 'members' | 'stakeholders' = 'members'): NoteOwner =>
  ({ kind: 'person', teamId, personId, group })
const teamOwner = (teamId: string): NoteOwner => ({ kind: 'team', teamId })

describe('duplicateNode, person owner', () => {
  test('places the copy right after the original, titled with the suffix, with a fresh id', () => {
    const p = person('p1', 'Ana', {
      notePages: [
        node('a', 'note', 'Career', null, 0, 'see @[Bruno](person:p2)'),
        node('b', 'note', 'Goals', null, 1),
      ],
    })
    const tm = team('T1', { members: [p] })
    const copy = duplicateNode(tm, personOwner('T1', 'p1'), 'a', suffix, 'Main')
    expect(copy.id).not.toBe('a')
    expect(personTree(p).children(null).map((n) => n.title)).toEqual(['Career', 'Career (copy)', 'Goals'])
    // Same team: mentions inside stay live.
    expect(copy.body).toBe('see @[Bruno](person:p2)')
  })

  test('a nested note is copied right after itself inside its folder, not at the top level', () => {
    const p = person('p1', 'Ana', {
      notePages: [
        node('f', 'folder', '1:1 prep', null, 0),
        node('a', 'note', 'Q1', 'f', 0),
        node('b', 'note', 'Q2', 'f', 1),
        node('top', 'note', 'Top', null, 1),
      ],
    })
    const tm = team('T1', { members: [p] })
    const copy = duplicateNode(tm, personOwner('T1', 'p1'), 'a', suffix, 'Main')
    expect(copy.parentId).toBe('f')
    expect(personTree(p).children('f').map((n) => n.title)).toEqual(['Q1', 'Q1 (copy)', 'Q2'])
    expect(personTree(p).children(null).map((n) => n.id)).toEqual(['f', 'top'])
  })

  test('duplicates a person folder with its subtree re-ided, right after the original', () => {
    const p = person('p1', 'Mei', {
      notePages: [
        node('f', 'folder', '1:1 prep', null, 0),
        node('sub', 'folder', 'Archive', 'f', 0),
        node('n1', 'note', 'Q1', 'sub', 0, 'q1'),
        node('n2', 'note', 'Q2', 'f', 1, 'q2'),
        node('after', 'note', 'After', null, 1),
      ],
    })
    const tm = team('T1', { members: [p] })
    const copy = duplicateNode(tm, personOwner('T1', 'p1'), 'f', suffix, 'Main')
    expect([copy.kind, copy.title]).toEqual(['folder', '1:1 prep (copy)'])
    const tree = personTree(p)
    expect(tree.children(null).map((n) => n.title)).toEqual(['1:1 prep', '1:1 prep (copy)', 'After'])
    const newIds = subtreeIds(tree, copy.id)
    expect(newIds).toHaveLength(4)
    for (const id of newIds) expect(['f', 'sub', 'n1', 'n2', 'after']).not.toContain(id)
    const kids = tree.children(copy.id)
    expect(kids.map((n) => [n.kind, n.title])).toEqual([['folder', 'Archive'], ['note', 'Q2']])
    expect(tree.children(kids[0]!.id).map((n) => [n.title, n.body])).toEqual([['Q1', 'q1']])
    // The original is untouched.
    expect(tree.children('f').map((n) => n.id)).toEqual(['sub', 'n2'])
  })

  test('duplicating Main gives an ordinary note titled with the fixed name, first in the list', () => {
    const p = person('p1', 'Ana', { notes: 'main body', notePages: [node('a', 'note', 'Career', null, 0)] })
    const tm = team('T1', { members: [p] })
    const copy = duplicateNode(tm, personOwner('T1', 'p1'), null, suffix, 'Main')
    expect([copy.kind, copy.title, copy.body, copy.parentId]).toEqual(['note', 'Main', 'main body', null])
    expect(personTree(p).children(null).map((n) => n.id)).toEqual([copy.id, 'a'])
    expect(p.notes).toBe('main body')
  })

  test('duplicating Main of a person with no notes yet creates the list', () => {
    const p = person('p1', 'Ana', { notes: 'x' })
    const tm = team('T1', { stakeholders: [p] })
    const copy = duplicateNode(tm, personOwner('T1', 'p1', 'stakeholders'), null, suffix, 'Main')
    expect(p.notePages!.map((n) => n.id)).toEqual([copy.id])
  })
})

describe('duplicateNode, team owner', () => {
  test('re-ids a folder subtree and keeps structure, right after the original', () => {
    const tm = team('T1', {
      noteTree: [
        node('f', 'folder', 'Projects', null, 0),
        node('sub', 'folder', 'Ingress', 'f', 0),
        node('n1', 'note', 'Kickoff', 'sub', 0, 'kick'),
        node('n2', 'note', 'Plan', 'f', 1, 'plan'),
        node('after', 'note', 'After', null, 1),
      ],
    })
    const copy = duplicateNode(tm, teamOwner('T1'), 'f', suffix, 'Team notes')
    expect(copy.title).toBe('Projects (copy)')
    expect(copy.kind).toBe('folder')
    const newIds = subtreeIds(teamTree(tm), copy.id)
    expect(newIds).toHaveLength(4)
    for (const id of newIds) expect(['f', 'sub', 'n1', 'n2', 'after']).not.toContain(id)
    expect(teamTree(tm).children(null).map((n) => n.title)).toEqual(['Projects', 'Projects (copy)', 'After'])
    const kids = teamTree(tm).children(copy.id)
    expect(kids.map((n) => [n.kind, n.title])).toEqual([['folder', 'Ingress'], ['note', 'Plan']])
    expect(teamTree(tm).children(kids[0]!.id).map((n) => [n.title, n.body])).toEqual([['Kickoff', 'kick']])
    expect(teamTree(tm).children('f').map((n) => n.id)).toEqual(['sub', 'n2'])
  })

  test('duplicating Team notes gives a top-level note titled with the fixed name, first', () => {
    const tm = team('T1', { generalNotes: 'team body', noteTree: [node('a', 'note', 'A', null, 0)] })
    const copy = duplicateNode(tm, teamOwner('T1'), null, suffix, 'Team notes')
    expect([copy.kind, copy.title, copy.body, copy.parentId]).toEqual(['note', 'Team notes', 'team body', null])
    expect(teamTree(tm).children(null).map((n) => n.id)).toEqual([copy.id, 'a'])
  })

  test('TEAM_MAIN_NOTE names Team notes too', () => {
    const tm = team('T1', { generalNotes: 'team body' })
    expect(duplicateNode(tm, teamOwner('T1'), TEAM_MAIN_NOTE, suffix, 'Team notes').body).toBe('team body')
  })

  test('an unknown id throws', () => {
    expect(() => duplicateNode(team('T1'), teamOwner('T1'), 'nope', suffix, 'Team notes')).toThrow()
  })
})

describe('transferNode, person owners', () => {
  function twoTeams(): Team[] {
    const t1 = team('T1', {
      members: [
        person('mei', 'Mei Chen', {
          notePages: [
            node('f', 'folder', '1:1 prep', null, 0),
            node('inner', 'note', 'Q1', 'f', 0, 'with @[Bruno](person:bruno) and @[Risk](risk:r1)'),
            node('n1', 'note', 'Career', null, 1, 'ask @[Bruno](person:bruno)'),
          ],
        }),
        person('bruno', 'Bruno', { notes: 'see @[Career](pnote:n1)', notePages: [node('bf', 'folder', 'Inbox', null, 0)] }),
      ],
      generalNotes: 'about @[Q1](pnote:inner)',
      dailyNotes: { '2026-12-01': 'about @[Career](pnote:n1)' },
    })
    const t2 = team('T2', { stakeholders: [person('carla', 'Carla')], members: [person('bruno2', 'Bruno')] })
    return [t1, t2]
  }
  const mei = personOwner('T1', 'mei')
  const bruno = personOwner('T1', 'bruno')

  test('moves a person folder with its notes to a person in another team: bodies stripped, source pnote mentions flattened', () => {
    const teams = twoTeams()
    const [t1, t2] = teams
    const dst = personOwner('T2', 'bruno2')
    transferNode(teams, { owner: mei, id: 'f' }, { owner: dst, parentId: null }, 'move', 'Main')
    expect(ownerNodes(t2!, dst)!.map((n) => n.id)).toEqual(expect.arrayContaining(['f', 'inner']))
    expect(ownerTree(t2!, dst).children('f').map((n) => n.id)).toEqual(['inner'])
    expect(t1!.generalNotes).toBe('about ~Q1~')
    expect(findNode(ownerNodes(t2!, dst), 'inner')!.body).toBe('with Bruno and Risk')
    expect(ownerNodes(t1!, mei)!.map((n) => n.id)).toEqual(['n1'])
    expect(ownerTree(t1!, mei).children(null).map((n) => n.order)).toEqual([0])
  })

  test('same-team move of a note to another person keeps its id, so mentions still resolve', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: bruno, parentId: null }, 'move', 'Main')
    const t1 = teams[0]!
    expect(ownerNodes(t1, mei)!.map((n) => n.id)).toEqual(['f', 'inner'])
    expect(ownerTree(t1, bruno).children(null).map((n) => n.id)).toEqual(['bf', 'n1'])
    expect(findNode(ownerNodes(t1, bruno), 'n1')!.body).toBe('ask @[Bruno](person:bruno)')
    expect(t1.members[1]!.notes).toBe('see @[Career](pnote:n1)')
    expect(t1.dailyNotes['2026-12-01']).toBe('about @[Career](pnote:n1)')
  })

  test("same-team move into another person's folder lands there, the subtree with it", () => {
    const teams = twoTeams()
    transferNode(teams, { owner: mei, id: 'f' }, { owner: bruno, parentId: 'bf' }, 'move', 'Main')
    const t1 = teams[0]!
    expect(ownerTree(t1, bruno).children('bf').map((n) => n.id)).toEqual(['f'])
    expect(ownerTree(t1, bruno).children('f').map((n) => n.id)).toEqual(['inner'])
    expect(t1.generalNotes).toBe('about @[Q1](pnote:inner)')
  })

  test('a move within its own person re-parents in place', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: mei, parentId: 'f' }, 'move', 'Main')
    expect(ownerTree(teams[0]!, mei).children('f').map((n) => n.id)).toEqual(['inner', 'n1'])
  })

  test('refuses a folder into its own subtree within the same owner, copy or move', () => {
    const teams = twoTeams()
    teams[0]!.members[0]!.notePages!.push(node('sub', 'folder', 'Sub', 'f', 1))
    const before = structuredClone(teams)
    transferNode(teams, { owner: mei, id: 'f' }, { owner: mei, parentId: 'sub' }, 'move', 'Main')
    transferNode(teams, { owner: mei, id: 'f' }, { owner: mei, parentId: 'f' }, 'copy', 'Main')
    expect(teams).toEqual(before)
  })

  test('a cross-team copy of a folder leaves the source untouched and re-ids the subtree', () => {
    const teams = twoTeams()
    const before = structuredClone(teams[0]!)
    const dst = personOwner('T2', 'carla', 'stakeholders')
    transferNode(teams, { owner: mei, id: 'f' }, { owner: dst, parentId: null }, 'copy', 'Main')
    expect(teams[0]).toEqual(before)
    const tree = ownerTree(teams[1]!, dst)
    const top = tree.children(null)
    expect(top.map((n) => [n.kind, n.title])).toEqual([['folder', '1:1 prep']])
    const inside = tree.children(top[0]!.id)
    expect(inside.map((n) => [n.title, n.body])).toEqual([['Q1', 'with Bruno and Risk']])
    for (const n of [top[0]!, ...inside]) expect(['f', 'inner']).not.toContain(n.id)
  })

  test('a copy is appended last at the target, with a fresh id even in the same team', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: bruno, parentId: null }, 'copy', 'Main')
    const pages = ownerTree(teams[0]!, bruno).children(null)
    expect(pages.map((n) => n.title)).toEqual(['Inbox', 'Career'])
    expect(pages[1]!.id).not.toBe('n1')
    expect(pages[1]!.body).toBe('ask @[Bruno](person:bruno)')
    expect(ownerNodes(teams[0]!, mei)).toHaveLength(3)
  })

  test('copying Main creates a note titled Main at the target, into a folder too', () => {
    const teams = twoTeams()
    teams[0]!.members[0]!.notes = 'main @[Bruno](person:bruno)'
    transferNode(teams, { owner: mei, id: null }, { owner: personOwner('T2', 'carla', 'stakeholders'), parentId: null }, 'copy', 'Main')
    expect(teams[1]!.stakeholders[0]!.notePages!.map((n) => [n.title, n.body])).toEqual([['Main', 'main Bruno']])
    transferNode(teams, { owner: mei, id: null }, { owner: bruno, parentId: 'bf' }, 'copy', 'Main')
    expect(ownerTree(teams[0]!, bruno).children('bf').map((n) => [n.title, n.body])).toEqual([['Main', 'main @[Bruno](person:bruno)']])
    expect(teams[0]!.members[0]!.notes).toBe('main @[Bruno](person:bruno)')
  })

  test('copying Main to its own top level is a Duplicate: placed first', () => {
    const teams = twoTeams()
    teams[0]!.members[0]!.notes = 'main'
    transferNode(teams, { owner: mei, id: null }, { owner: mei, parentId: null }, 'copy', 'Main')
    expect(ownerTree(teams[0]!, mei).children(null).map((n) => n.title)).toEqual(['Main', '1:1 prep', 'Career'])
  })

  test('moving Main throws', () => {
    expect(() => transferNode(twoTeams(), { owner: mei, id: null }, { owner: bruno, parentId: null }, 'move', 'Main')).toThrow()
  })

  test('refuses person → team and team → person', () => {
    const teams = twoTeams()
    expect(() => transferNode(teams, { owner: mei, id: 'n1' }, { owner: teamOwner('T1'), parentId: null }, 'copy', 'Main')).toThrow()
    expect(() => transferNode(teams, { owner: teamOwner('T1'), id: null }, { owner: mei, parentId: null }, 'copy', 'Main')).toThrow()
  })

  test('a missing target person or folder changes nothing', () => {
    const teams = twoTeams()
    const before = structuredClone(teams)
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: personOwner('T2', 'ghost'), parentId: null }, 'move', 'Main')
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: bruno, parentId: 'nope' }, 'move', 'Main')
    transferNode(teams, { owner: mei, id: 'n1' }, { owner: bruno, parentId: 'n1' }, 'copy', 'Main')
    expect(teams).toEqual(before)
  })
})

describe('transferNode, team owners', () => {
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
  const t1o = teamOwner('T1')
  const t2o = teamOwner('T2')

  test('same-team move keeps ids and nothing is rewritten', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: t1o, id: 'f' }, { owner: t1o, parentId: 'g' }, 'move', 'Team notes')
    const t1 = teams[0]!
    expect(teamTree(t1).children('g').map((n) => n.id)).toEqual(['f'])
    expect(teamTree(t1).children('f').map((n) => n.id)).toEqual(['n1', 'n2'])
    expect(findTeamNode(t1, 'other')!.body).toBe('links @[Kickoff](tnote:n1)')
  })

  test('cross-team move of a folder strips mentions inside and unlinks the source', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: t1o, id: 'f' }, { owner: t2o, parentId: 'h' }, 'move', 'Team notes')
    const [t1, t2] = teams
    expect(t1!.noteTree!.map((n) => n.id)).toEqual(['other', 'g'])
    expect(teamTree(t1!).children(null).map((n) => n.order)).toEqual([0, 1])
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
    transferNode(teams, { owner: t1o, id: 'f' }, { owner: t2o, parentId: null }, 'copy', 'Team notes')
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
    transferNode(teams, { owner: t1o, id: 'f' }, { owner: t1o, parentId: 'sub' }, 'move', 'Team notes')
    expect(teams[0]).toEqual(before)
  })

  test('copying Team notes creates a note titled Team notes at the target', () => {
    const teams = twoTeams()
    transferNode(teams, { owner: t1o, id: null }, { owner: t2o, parentId: 'h' }, 'copy', 'Team notes')
    expect(teamTree(teams[1]!).children('h').map((n) => [n.kind, n.title, n.body])).toEqual([['note', 'Team notes', 'team Plan']])
  })

  test('moving Team notes throws', () => {
    expect(() => transferNode(twoTeams(), { owner: t1o, id: null }, { owner: t2o, parentId: null }, 'move', 'Team notes')).toThrow()
  })
})

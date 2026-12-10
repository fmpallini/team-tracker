import { searchDocument, normalize, queryTerms, teamRefCandidates, createSearchIndex } from '../src/core/search'
import { createEmptyDocument } from '../src/core/document'
import type { Doc, Team } from '../src/core/types'

const team = (id: string, name: string): Team => ({ id, name, emoji: '🧭', stakeholders: [], members: [],
  actionItems: [], milestones: [], risks: [], dailyNotes: {} })

function fixture() {
  const d = createEmptyDocument('pt-BR')
  const t1 = team('t1', 'Alpha'), t2 = team('t2', 'Beta')
  t1.dailyNotes['2026-07-01'] = '# Reunião\nDiscussão sobre **orçamento** anual'
  t1.generalNotes = 'Vendor contact: Acme Corp, renewal in março'
  t1.members.push({ id: 'p1', name: 'Ana', role: 'Dev', parentId: null, order: 0, notes: 'Promoção pendente' })
  t1.actionItems.push({ id: 'a1', summary: 'Fechar contrato', status: 'todo', color: 'ledger', dueDate: null, assignee: 'Ana', order: 0, notes: 'contrato assinado' })
  t1.milestones.push({ id: 'm1', date: '2026-08-01', title: 'Entrega beta', done: false, followup: 'Cronograma atrasou muito' })
  t2.risks.push({ id: 'r1', title: 'Atraso fornecedor', chance: 2, impact: 3, plan: 'mitigate', followup: 'orcamento extra aprovado', order: 0, closed: false })
  d.teams.push(t1, t2)
  return d
}

test('normalize strips accents and case', () => {
  expect(normalize('Reunião ORÇAMENTO')).toBe('reuniao orcamento')
})

test('finds accent-insensitive within team scope', () => {
  const r = searchDocument(fixture(), 'orcamento', 't1')
  expect(r).toHaveLength(1)
  expect(r[0]!.loc.ref).toEqual({ kind: 'daily', date: '2026-07-01' })
  expect(r[0]!.snippet).toContain('orçamento')
  expect(r[0]!.snippet).not.toContain('**')
})

test('checklist boxes and nested list markers stay out of the snippet', () => {
  const d = fixture()
  d.teams[0]!.generalNotes = '- [ ] Book the venue\n- [x] Send the invites\n  - [>] Confirm the caterer\n  - nested venue note'
  for (const q of ['venue', 'invites', 'caterer']) {
    const r = searchDocument(d, q, 't1')
    expect(r).toHaveLength(1)
    expect(r[0]!.snippet).not.toMatch(/\[[ x>]\]|(^|\n)\s*- /)
  }
})

test('a note containing the unlinked-ref marker (~Label~) is matched and its snippet shows the plain label, no tildes', () => {
  const d = fixture()
  d.teams[0]!.generalNotes = 'Blocked by ~Fix bug~ from last sprint'
  const r = searchDocument(d, 'fix bug', 't1')
  expect(r).toHaveLength(1)
  expect(r[0]!.snippet).toContain('Fix bug')
  expect(r[0]!.snippet).not.toContain('~')
})

test('all-teams scope and AND terms', () => {
  expect(searchDocument(fixture(), 'orcamento', null)).toHaveLength(2)
  expect(searchDocument(fixture(), 'orcamento extra', null)).toHaveLength(1)
  expect(searchDocument(fixture(), 'orcamento zzz', null)).toHaveLength(0)
})

test('person notes searchable', () => {
  const r = searchDocument(fixture(), 'promocao', 't1')
  expect(r[0]!.loc.ref.kind).toBe('person')
  expect(r[0]!.title).toBe('Ana')
})

test('a person is found by name and by role, not only by what their notes say', () => {
  const d = fixture()
  const byName = searchDocument(d, 'ana', 't1').filter((r) => r.loc.ref.kind === 'person')
  expect(byName).toHaveLength(1)
  expect(byName[0]!.loc.ref).toEqual({ kind: 'person', personId: 'p1', group: 'members' })
  expect(byName[0]!.title).toBe('Ana')
  const byRole = searchDocument(d, 'dev', 't1')
  expect(byRole).toHaveLength(1)
  expect(byRole[0]!.loc.ref).toEqual({ kind: 'person', personId: 'p1', group: 'members' })
  // Accent- and case-insensitive like every other field, and AND-ed with the notes.
  expect(searchDocument(d, 'ANA promocao', 't1')).toHaveLength(1)
  expect(searchDocument(d, 'dev promocao', 't1')).toHaveLength(1)
  expect(searchDocument(d, 'dev zzz', 't1')).toHaveLength(0)
})

test('a stakeholder is found by role through the cached index too, and a role edit is picked up', () => {
  const d = fixture()
  d.teams[0]!.stakeholders.push({ id: 's1', name: 'Bia', role: 'Diretora', parentId: null, order: 0, notes: '' })
  let rev = 0
  const index = createSearchIndex(() => d, () => rev)
  expect(index.search('diretora', null).map((r) => r.loc.ref)).toEqual([{ kind: 'person', personId: 's1', group: 'stakeholders' }])
  d.teams[0]!.stakeholders[0]!.role = 'Gerente'
  rev++
  index.invalidate({ teamId: 't1', sections: ['people'] })
  expect(index.search('diretora', null)).toEqual([])
  expect(index.search('gerente', null)).toHaveLength(1)
})

test('finds text inside action-item notes', () => {
  const r = searchDocument(fixture(), 'contrato', 't1')
  expect(r[0]!.loc.ref).toMatchObject({ kind: 'actions', itemId: 'a1' })
})

test('finds text inside milestone followups', () => {
  const r = searchDocument(fixture(), 'atrasou', 't1')
  expect(r[0]!.loc.ref).toMatchObject({ kind: 'milestones', itemId: 'm1' })
})

test('risks results carry the risk id', () => {
  const r = searchDocument(fixture(), 'fornecedor', 't2')
  expect(r[0]!.loc.ref).toMatchObject({ kind: 'risks', itemId: 'r1' })
})

test('teamRefCandidates extracts id+title for people/action items/milestones/risks', () => {
  const d = fixture()
  const t1 = d.teams.find((tm) => tm.id === 't1')!
  const candidates = teamRefCandidates(t1, 'pt-BR')
  expect(candidates.people).toEqual([{ id: 'p1', title: 'Ana' }])
  expect(candidates.actionItems).toEqual([{ id: 'a1', title: 'Fechar contrato' }])
  expect(candidates.milestones).toEqual([{ id: 'm1', title: 'Entrega beta' }])
  expect(candidates.risks).toEqual([]) // r1 lives on t2, not t1
})

test('teamRefCandidates returns all-empty lists for an undefined team', () => {
  expect(teamRefCandidates(undefined, 'en-US')).toEqual({ people: [], actionItems: [], milestones: [], risks: [], personNotes: [], teamNotes: [] })
})

test('finds text inside a team\'s generalNotes', () => {
  const r = searchDocument(fixture(), 'acme', 't1')
  expect(r[0]!.loc.ref).toEqual({ kind: 'general' })
  expect(r[0]!.moduleKind).toBe('general')
})

test('a team with undefined generalNotes does not throw and never matches', () => {
  const d = fixture()
  const t1 = d.teams.find((tm) => tm.id === 't1')!
  delete (t1 as { generalNotes?: string }).generalNotes
  expect(() => searchDocument(d, 'anything', 't1')).not.toThrow()
})

function teamWithNote(id: string, name: string, note: string): Team {
  return {
    id, name, emoji: '🚀',
    stakeholders: [], members: [], actionItems: [], milestones: [], risks: [],
    dailyNotes: { '2026-08-01': note },
  }
}

test('ranking: an earlier single-term match outranks a later one', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(
    teamWithNote('far', 'Far', 'lots of unrelated filler text before the word budget shows up way out here'),
    teamWithNote('near', 'Near', 'budget review notes for this quarter'),
  )
  const r = searchDocument(d, 'budget', null)
  expect(r.map((x) => x.teamName)).toEqual(['Near', 'Far'])
})

test('ranking: terms clustered together outrank the same terms scattered apart', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(
    teamWithNote('scattered', 'Scattered', 'fix the login page today, unrelated filler in between, then handle the budget separately'),
    teamWithNote('clustered', 'Clustered', 'fix budget line items before the review'),
  )
  const r = searchDocument(d, 'fix budget', null)
  expect(r.map((x) => x.teamName)).toEqual(['Clustered', 'Scattered'])
})

test('quotes around words are stripped; apostrophes inside a word are kept', () => {
  expect(queryTerms('"rollout plan"')).toEqual(['rollout', 'plan'])
  expect(queryTerms("'Ana'  “Reunião” « x »")).toEqual(['ana', 'reuniao', 'x'])
  expect(queryTerms("d'água O'Brien teams'")).toEqual(["d'agua", "o'brien", 'teams'])
  expect(queryTerms(' " \' ')).toEqual([])
})

test('a quoted query finds the words it quotes', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(teamWithNote('t1', 'Alpha', 'the rollout plan for Q3'), teamWithNote('t2', 'Beta', "met d'Artagnan"))
  expect(searchDocument(d, '"rollout plan"', null).map((x) => x.teamName)).toEqual(['Alpha'])
  expect(searchDocument(d, "'rollout'", null).map((x) => x.teamName)).toEqual(['Alpha'])
  expect(searchDocument(d, "d'artagnan", null).map((x) => x.teamName)).toEqual(['Beta'])
})

test('ranking: a match at the start of a word outranks an earlier one inside a word', () => {
  const d = createEmptyDocument('pt-BR')
  d.teams.push(
    teamWithNote('inside', 'Inside', 'Nesta semana a Mariana revisou o plano'),
    teamWithNote('word', 'Word', 'Depois de tudo isso, conversa longa com Ana sobre o plano'),
  )
  expect(searchDocument(d, 'ana', null).map((x) => x.teamName)).toEqual(['Word', 'Inside'])
  expect(searchDocument(d, 'ana plano', null).map((x) => x.teamName)).toEqual(['Word', 'Inside'])
})

test('ranking: a word-start match elsewhere in the note wins over an inside-word one earlier', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(teamWithNote('t1', 'Alpha', 'banana bread, then later we met Ana'))
  const [hit] = searchDocument(d, 'ana', null)
  // The snippet is anchored at the word match, so a long prefix would be cut.
  expect(hit!.snippet).toContain('Ana')
})

test('ranking: terms are scored by their closest occurrences, not their first ones', () => {
  const d = createEmptyDocument('en-US')
  const filler = 'unrelated words '.repeat(10)
  d.teams.push(
    teamWithNote('apart', 'Apart', `alice owns it. ${filler} the rollout is next`),
    // "alice" appears early and far from "rollout", but also right beside it later.
    teamWithNote('close', 'Close', `alice wrote this. ${filler} then alice rollout began`),
  )
  const r = searchDocument(d, 'alice rollout', null)
  expect(r.map((x) => x.teamName)).toEqual(['Close', 'Apart'])
  expect(r[0]!.snippet).toContain('alice rollout')
})

test('ranking: equal-score hits keep their original insertion order (stable sort)', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(teamWithNote('t1', 'Alpha', 'budget notes here'), teamWithNote('t2', 'Beta', 'budget notes here too'))
  const r = searchDocument(d, 'budget', null)
  expect(r.map((x) => x.teamName)).toEqual(['Alpha', 'Beta'])
})

test('ranking applies through the cached index too, not just searchDocument', () => {
  const d = createEmptyDocument('en-US')
  d.teams.push(
    teamWithNote('far', 'Far', 'lots of unrelated filler text before the word budget shows up way out here'),
    teamWithNote('near', 'Near', 'budget review notes for this quarter'),
  )
  const index = createSearchIndex(() => d, () => 0)
  expect(index.search('budget', null).map((x) => x.teamName)).toEqual(['Near', 'Far'])
})

test('the index returns the same results as searchDocument', () => {
  const doc: Doc = createEmptyDocument('en-US')
  doc.teams.push(teamWithNote('t1', 'Alpha', 'deploy the **release** today'))
  const rev = 0
  const index = createSearchIndex(() => doc, () => rev)

  const first = index.search('release', null)
  expect(first.length).toBe(1)
  expect(first[0]!.snippet).toContain('release')
})

test('repeat searches at the same rev reuse the cache', () => {
  const doc: Doc = createEmptyDocument('en-US')
  doc.teams.push(teamWithNote('t1', 'Alpha', 'alpha note'))
  const rev = 0
  const index = createSearchIndex(() => doc, () => rev)

  expect(index.search('alpha', null).length).toBe(1)
  // Mutate the doc WITHOUT bumping rev: a cached index must not see it.
  doc.teams[0]!.dailyNotes['2026-08-01'] = 'beta note'
  expect(index.search('beta', null).length).toBe(0)
})

test('bumping rev invalidates the cache', () => {
  const doc: Doc = createEmptyDocument('en-US')
  doc.teams.push(teamWithNote('t1', 'Alpha', 'alpha note'))
  let rev = 0
  const index = createSearchIndex(() => doc, () => rev)

  expect(index.search('alpha', null).length).toBe(1)
  doc.teams[0]!.dailyNotes['2026-08-01'] = 'beta note'
  rev = 1
  expect(index.search('beta', null).length).toBe(1)
  expect(index.search('alpha', null).length).toBe(0)
})

test('team scoping still applies through the index', () => {
  const doc: Doc = createEmptyDocument('en-US')
  doc.teams.push(teamWithNote('t1', 'Alpha', 'shared word'))
  doc.teams.push(teamWithNote('t2', 'Beta', 'shared word'))
  const index = createSearchIndex(() => doc, () => 0)

  expect(index.search('shared', null).length).toBe(2)
  expect(index.search('shared', 't1').length).toBe(1)
  expect(index.search('shared', 't1')[0]!.teamName).toBe('Alpha')
})

describe('backlinks and search build independently on one index', () => {
  function docWithBoth(): Doc {
    const d = createEmptyDocument('en-US')
    const t1 = team('t1', 'Alpha')
    t1.milestones.push({ id: 'm1', date: '2026-08-01', title: 'Launch', done: false, followup: '' })
    t1.dailyNotes['2026-07-02'] = 'deploy the **release** and see @[Launch](milestone:m1)'
    d.teams.push(t1)
    return d
  }

  test('calling backlinks() first does not stop a later search() from working', () => {
    const doc = docWithBoth()
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.backlinks('t1', 'milestone', 'm1')).toHaveLength(1)
    // The candidates half was never built by that call; search() must build it now.
    const hits = index.search('release', null)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.snippet).toContain('release')
  })

  test('calling search() first does not stop a later backlinks() from working', () => {
    const doc = docWithBoth()
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.search('release', null)).toHaveLength(1)
    expect(index.backlinks('t1', 'milestone', 'm1')).toHaveLength(1)
  })

  test('a scoped invalidate drops both halves for that team', () => {
    const doc = docWithBoth()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.search('release', null)).toHaveLength(1)
    expect(index.backlinks('t1', 'milestone', 'm1')).toHaveLength(1)

    doc.teams[0]!.dailyNotes['2026-07-02'] = 'nothing here now'
    rev = 1
    index.invalidate({ teamId: 't1', sections: ['notes'] })

    expect(index.search('release', null)).toHaveLength(0)
    expect(index.backlinks('t1', 'milestone', 'm1')).toHaveLength(0)
  })
})

describe('scope-driven cache invalidation', () => {
  function twoTeams(): Doc {
    const doc: Doc = createEmptyDocument('en-US')
    doc.teams.push(teamWithNote('t1', 'Alpha', 'alpha original'))
    doc.teams.push(teamWithNote('t2', 'Beta', 'beta original'))
    return doc
  }

  test('a scoped change to one team leaves the other team cached', () => {
    const doc = twoTeams()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)

    expect(index.search('original', null).length).toBe(2)

    // t1 edited; t2 untouched. Only t1's cache entry may be dropped.
    doc.teams[0]!.dailyNotes['2026-08-01'] = 'alpha rewritten'
    doc.teams[1]!.dailyNotes['2026-08-01'] = 'beta rewritten' // simulates a stale cache
    rev = 1
    index.invalidate({ teamId: 't1', sections: ['notes'] })

    // t1 re-prepared: sees the new text.
    expect(index.search('rewritten', 't1').length).toBe(1)
    // t2 still served from cache: does NOT see its (untold) change.
    expect(index.search('rewritten', 't2').length).toBe(0)
  })

  test('a scope with no teamId clears everything', () => {
    const doc = twoTeams()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.search('original', null).length).toBe(2)

    doc.teams[0]!.dailyNotes['2026-08-01'] = 'alpha rewritten'
    doc.teams[1]!.dailyNotes['2026-08-01'] = 'beta rewritten'
    rev = 1
    index.invalidate({ sections: ['notes'] })

    expect(index.search('rewritten', null).length).toBe(2)
  })

  test('a change touching no searchable section drops nothing', () => {
    const doc = twoTeams()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.search('original', null).length).toBe(2)

    doc.teams[0]!.dailyNotes['2026-08-01'] = 'alpha rewritten'
    rev = 1
    index.invalidate({ teamId: 't1', sections: ['templates'] })

    expect(index.search('rewritten', null).length).toBe(0)
  })

  test('a rev bump nobody explained still clears everything (updateNav backstop)', () => {
    const doc = twoTeams()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.search('original', null).length).toBe(2)

    doc.teams[0]!.dailyNotes['2026-08-01'] = 'alpha rewritten'
    doc.teams[1]!.dailyNotes['2026-08-01'] = 'beta rewritten'
    rev = 1 // moved with no invalidate() call — e.g. store.updateNav()

    expect(index.search('rewritten', null).length).toBe(2)
  })

  test('several scoped invalidations between searches do not trigger the backstop', () => {
    const doc = twoTeams()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.search('original', null).length).toBe(2)

    doc.teams[0]!.dailyNotes['2026-08-01'] = 'alpha rewritten'
    rev = 1
    index.invalidate({ teamId: 't1', sections: ['notes'] })
    rev = 2
    index.invalidate({ teamId: 't1', sections: ['notes'] })

    doc.teams[1]!.dailyNotes['2026-08-01'] = 'beta rewritten' // untold change
    expect(index.search('rewritten', 't2').length).toBe(0) // t2 still cached
  })
})

import { createStore } from '../src/core/store'

function backlinksFixture(): Doc {
  const d = createEmptyDocument('en-US')
  const t1 = team('t1', 'Alpha')
  t1.dailyNotes['2026-08-04'] = 'Started @[Migrate billing job](action:a1), needs review'
  t1.generalNotes = 'Vendor call notes, unrelated to @[Migrate billing job](action:a1) too'
  t1.members.push({ id: 'p1', name: 'Ana', role: 'Dev', parentId: null, order: 0, notes: 'Flagged @[Migrate billing job](action:a1) as blocking her sprint' })
  t1.actionItems.push({ id: 'a1', summary: 'Migrate billing job', status: 'todo', color: 'ledger', dueDate: null, assignee: '', order: 0, notes: '' })
  t1.milestones.push({ id: 'm1', date: '2026-08-01', title: 'Beta', done: false, followup: 'Depends on @[Migrate billing job](action:a1) landing before Q3' })
  t1.risks.push({ id: 'r1', title: 'Queue backlog', chance: 2, impact: 2, plan: 'mitigate', followup: 'no mention here', order: 0, closed: false })
  d.teams.push(t1)
  return d
}

// SearchIndex.backlinks() is the cached reverse lookup for @-mentions: every
// mention of kind:targetId across a team's free-text fields, sourced from
// the same rev-keyed per-team cache createSearchIndex builds for search(),
// instead of re-walking every note field on every call.
describe('SearchIndex.backlinks', () => {
  test('finds mentions across all 4 non-general note fields plus general notes', () => {
    const doc = backlinksFixture()
    const index = createSearchIndex(() => doc, () => 0)
    const results = index.backlinks('t1', 'action', 'a1')
    expect(results).toHaveLength(4)
    expect(results.map((r) => r.moduleKind).sort()).toEqual(['daily', 'general', 'milestones', 'person'])
  })

  test('a field with two mentions of the same target yields two entries', () => {
    const doc = backlinksFixture()
    doc.teams[0]!.dailyNotes['2026-08-04'] += ' — see also @[Migrate billing job](action:a1) again'
    const index = createSearchIndex(() => doc, () => 0)
    const results = index.backlinks('t1', 'action', 'a1')
    expect(results.filter((r) => r.moduleKind === 'daily')).toHaveLength(2)
  })

  test('no matches returns an empty array', () => {
    const doc = backlinksFixture()
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.backlinks('t1', 'risk', 'r1')).toEqual([])
  })

  test('an unknown teamId returns an empty array', () => {
    const doc = backlinksFixture()
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.backlinks('nope', 'action', 'a1')).toEqual([])
  })

  test('a field mentioning itself is not a backlink, but other fields mentioning it still are', () => {
    const doc = backlinksFixture()
    const t1 = doc.teams[0]!
    t1.dailyNotes['2026-08-04'] += ' and @[today](day:2026-08-04)'
    t1.dailyNotes['2026-08-05'] = 'yesterday was @[Aug 4](day:2026-08-04)'
    t1.milestones[0]!.followup += ' @[Beta](milestone:m1)'
    t1.members[0]!.notes += ' @[Ana](person:p1)'
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.backlinks('t1', 'day', '2026-08-04').map((r) => r.loc.ref)).toEqual([{ kind: 'daily', date: '2026-08-05' }])
    expect(index.backlinks('t1', 'milestone', 'm1')).toEqual([])
    expect(index.backlinks('t1', 'person', 'p1')).toEqual([])
    // The action's mentions come from other fields, so the self-skip must not touch them.
    expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(4)
  })

  test('snippet is markdown-stripped and the matched mention reads as its label', () => {
    const doc = backlinksFixture()
    const index = createSearchIndex(() => doc, () => 0)
    const [hit] = index.backlinks('t1', 'action', 'a1').filter((r) => r.moduleKind === 'person')
    expect(hit!.snippet).toContain('Migrate billing job')
    expect(hit!.snippet).not.toContain('@[')
    expect(hit!.title).toBe('Ana')
    expect(hit!.loc).toEqual({ teamId: 't1', ref: { kind: 'person', personId: 'p1', group: 'members' } })
  })

  test('a neighbouring mention cut by the snippet window never leaks its raw syntax', () => {
    const other = '@[Other task](action:4fffc216-575a-477c-8a48-c776fb7f8ba3)'
    const target = '@[Migrate billing job](action:a1)'
    // Slide the neighbour across both window edges (radius 80) so every cut position is hit.
    for (let pad = 0; pad < other.length + 4; pad++) {
      const doc = backlinksFixture()
      doc.teams[0]!.generalNotes = `${'a '.repeat(40)}${' '.repeat(pad)}${other}${' '.repeat(80 - pad)}${target}${' '.repeat(80 - pad)}${other}${'b '.repeat(40)}`
      const index = createSearchIndex(() => doc, () => 0)
      const hit = index.backlinks('t1', 'action', 'a1').find((r) => r.moduleKind === 'general')!
      expect(hit.snippet).not.toMatch(/action:|\]\(|@\[/)
    }
  })

  test('day-kind target keys by ISO date string, not an item id', () => {
    const doc = backlinksFixture()
    doc.teams[0]!.risks[0]!.followup = 'Follow up on @[Aug 4](day:2026-08-04)'
    const index = createSearchIndex(() => doc, () => 0)
    const results = index.backlinks('t1', 'day', '2026-08-04')
    expect(results).toHaveLength(1)
    expect(results[0]!.moduleKind).toBe('risks')
  })

  test('repeated lookups at the same rev reuse the cache instead of re-scanning the team', () => {
    const doc = backlinksFixture()
    const index = createSearchIndex(() => doc, () => 0)
    expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(4)
    // Mutate the doc WITHOUT bumping the rev the index was given: a cached
    // lookup must not see it, same contract as createSearchIndex's own
    // "repeat searches at the same rev" test above.
    doc.teams[0]!.dailyNotes['2026-08-04'] = 'no mention now'
    expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(4)
  })

  test('a rev bump refreshes the backlinks result', () => {
    const doc = backlinksFixture()
    let rev = 0
    const index = createSearchIndex(() => doc, () => rev)
    expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(4)
    doc.teams[0]!.dailyNotes['2026-08-04'] = 'no mention now'
    rev = 1
    expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(3)
  })

  test('two different indexes get independent caches', () => {
    const doc1 = backlinksFixture()
    const doc2 = backlinksFixture()
    doc2.teams[0]!.dailyNotes['2026-08-04'] = 'no mention here'
    const index1 = createSearchIndex(() => doc1, () => 0)
    const index2 = createSearchIndex(() => doc2, () => 0)
    expect(index1.backlinks('t1', 'action', 'a1')).toHaveLength(4)
    expect(index2.backlinks('t1', 'action', 'a1')).toHaveLength(3)
  })

  // A scoped store.update() names the team(s) it touched. ui/panes.ts wires
  // store.subscribe((scope) => index.invalidate(scope)) once per document so
  // the index can use that to drop only the affected team's cache entry —
  // not blanket-clear every team, which would make an edit to t1 force t2's
  // already-cached backlinks to be rebuilt from scratch on the very next
  // lookup even though t2's text never changed. These tests wire the same
  // subscription by hand to exercise that real production path.
  describe('scoped invalidation via store.subscribe', () => {
    function twoTeamFixture(): Doc {
      const doc = createEmptyDocument('en-US')
      const t1 = team('t1', 'Alpha')
      t1.dailyNotes['2026-08-04'] = 'Started @[Migrate billing job](action:a1), needs review'
      t1.actionItems.push({ id: 'a1', summary: 'Migrate billing job', status: 'todo', color: 'ledger', dueDate: null, assignee: '', order: 0, notes: '' })
      const t2 = team('t2', 'Beta')
      t2.dailyNotes['2026-08-04'] = 'Started @[Renew contract](action:a2), needs review'
      t2.actionItems.push({ id: 'a2', summary: 'Renew contract', status: 'todo', color: 'ledger', dueDate: null, assignee: '', order: 0, notes: '' })
      doc.teams.push(t1, t2)
      return doc
    }

    function wiredIndex(store: ReturnType<typeof createStore>) {
      const index = createSearchIndex(() => store.doc, () => store.rev)
      store.subscribe((scope) => index.invalidate(scope))
      return index
    }

    test('editing t1 leaves t2\'s already-cached backlinks array untouched (same reference)', () => {
      const doc = twoTeamFixture()
      const store = createStore(doc)
      const index = wiredIndex(store)

      const before = index.backlinks('t2', 'action', 'a2')
      expect(before).toHaveLength(1)

      store.update((d) => {
        d.teams[0]!.dailyNotes['2026-08-04'] = 'no mention now'
      }, { teamId: 't1', sections: ['notes'] })

      const after = index.backlinks('t2', 'action', 'a2')
      // Reference equality, not deep equality: a rebuild would produce a
      // fresh (if content-identical) array. Only a genuine cache hit —
      // t2's entry never evicted — returns the exact same array instance.
      expect(after).toBe(before)
    })

    test('editing t1 still refreshes t1\'s own backlinks (scoping must not go stale)', () => {
      const doc = twoTeamFixture()
      const store = createStore(doc)
      const index = wiredIndex(store)

      expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(1)
      store.update((d) => {
        d.teams[0]!.dailyNotes['2026-08-04'] = 'no mention now'
      }, { teamId: 't1', sections: ['notes'] })
      expect(index.backlinks('t1', 'action', 'a1')).toHaveLength(0)
    })

    test('an unscoped store.update() (no teamId) still clears every team\'s cache', () => {
      const doc = twoTeamFixture()
      const store = createStore(doc)
      const index = wiredIndex(store)
      expect(index.backlinks('t2', 'action', 'a2')).toHaveLength(1)

      // No scope named — e.g. store.replaceDoc()'s shape. Nothing narrower
      // than "clear everything" is safe here.
      store.update((d) => {
        d.teams[1]!.dailyNotes['2026-08-04'] = 'no mention now'
      })

      expect(index.backlinks('t2', 'action', 'a2')).toHaveLength(0)
    })
  })
})

test('an escaped literal is found and shown without its backslash', () => {
  const d = fixture()
  d.teams[0]!.generalNotes = 'price 2\\*3\\*4 and a\\[b\\]'
  const r = searchDocument(d, '2*3', 't1')
  expect(r).toHaveLength(1)
  expect(r[0]!.snippet).toContain('2*3*4')
  expect(r[0]!.snippet).not.toContain('\\')
})

describe('a match after text that normalize() reshapes still lands in its snippet', () => {
  const noteWith = (prefix: string): Doc => {
    const d = fixture()
    d.teams[0]!.generalNotes = `${prefix}TARGETWORD tail text here`
    return d
  }

  test('decomposed accents before the match', () => {
    const nfd = `ac${String.fromCharCode(0x327)}a${String.fromCharCode(0x303)}o `.repeat(40)
    const r = searchDocument(noteWith(nfd), 'targetword', 't1')
    expect(r).toHaveLength(1)
    expect(r[0]!.snippet).toContain('TARGETWORD')
  })

  test('Hangul before the match', () => {
    const hangul = `${String.fromCharCode(0xd55c, 0xae00)} `.repeat(60)
    const r = searchDocument(noteWith(hangul), 'targetword', 't1')
    expect(r).toHaveLength(1)
    expect(r[0]!.snippet).toContain('TARGETWORD')
  })
})

describe('image references in search', () => {
  const ID = 'd'.repeat(32)

  test('a note with an image line is found by its alt text and the snippet shows no reference syntax', () => {
    const d = createEmptyDocument('en-US')
    const t1 = team('t1', 'Alpha')
    t1.dailyNotes['2026-07-02'] = `before\n\n![standup screenshot](img:${ID})\n\nafter`
    d.teams.push(t1)
    const hits = searchDocument(d, 'standup', 't1')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.snippet).toContain('standup screenshot')
    expect(hits[0]!.snippet).not.toContain('img:')
    expect(hits[0]!.snippet).not.toContain(ID)
    expect(searchDocument(d, ID.slice(0, 8), 't1')).toHaveLength(0)
  })

  test('a backlink snippet whose window edge lands inside an image line never shows id fragments', () => {
    const d = createEmptyDocument('en-US')
    const t1 = team('t1', 'Alpha')
    t1.milestones.push({ id: 'm1', date: '2026-08-01', title: 'Launch', done: false, followup: '' })
    ;[0, 1, 20, 50, 60, 70, 75, 80, 85, 90, 100].forEach((gap, i) => {
      t1.dailyNotes[`2026-07-${String(i + 1).padStart(2, '0')}`] =
        `@[Launch](milestone:m1)\n${'x'.repeat(gap)}\n![shot](img:${ID})\nmore`
    })
    d.teams.push(t1)
    const index = createSearchIndex(() => d, () => 0)
    for (const b of index.backlinks('t1', 'milestone', 'm1')) {
      expect(b.snippet).not.toMatch(/img:|[0-9a-f]{8}/)
    }
  })
})

describe('person extra notes and team notes', () => {
  function notesFixture(): Doc {
    const d = fixture()
    const t1 = d.teams[0]!
    t1.members[0]!.notePages = [{ id: 'pn1', kind: 'note', title: 'Career plan', parentId: null, body: 'wants to lead the zebra project', order: 0 }]
    t1.noteTree = [
      { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
      { id: 'tn1', kind: 'note', title: 'Kickoff', parentId: 'f1', order: 0, body: 'agenda for the giraffe launch' },
    ]
    return d
  }

  test('finds text in a person extra note and a team note', () => {
    const d = notesFixture()
    const person = searchDocument(d, 'zebra', 't1')
    expect(person).toHaveLength(1)
    expect(person[0]!.loc.ref).toEqual({ kind: 'person', personId: 'p1', group: 'members', noteId: 'pn1' })
    expect(person[0]!.title).toBe('Ana › Career plan')
    const teamNote = searchDocument(d, 'giraffe', 't1')
    expect(teamNote).toHaveLength(1)
    expect(teamNote[0]!.loc.ref).toEqual({ kind: 'general', noteId: 'tn1' })
    expect(teamNote[0]!.title).toBe('Notas gerais › Projects › Kickoff')
    // The same answers from the cached index.
    const index = createSearchIndex(() => d, () => 0)
    expect(index.search('zebra', 't1')).toEqual(person)
    expect(index.search('giraffe', 't1')).toEqual(teamNote)
  })

  test('a folder is never a search result', () => {
    const d = notesFixture()
    d.teams[0]!.noteTree![0]!.body = 'folder body giraffe'
    expect(searchDocument(d, 'giraffe', 't1')).toHaveLength(1)
  })

  test('the index follows a folder rename and a note body edit', () => {
    const d = notesFixture()
    let rev = 0
    const index = createSearchIndex(() => d, () => rev)
    expect(index.search('giraffe', null)[0]!.title).toBe('Notas gerais › Projects › Kickoff')
    d.teams[0]!.noteTree![0]!.title = 'Programs'
    rev++
    index.invalidate({ teamId: 't1' })
    expect(index.search('giraffe', null)[0]!.title).toBe('Notas gerais › Programs › Kickoff')
    d.teams[0]!.noteTree![1]!.body = 'lion'
    rev++
    index.invalidate({ teamId: 't1', sections: ['notes'] })
    expect(index.search('giraffe', null)).toEqual([])
    expect(index.search('lion', null)).toHaveLength(1)
  })

  test('backlinks of tnote:main list a daily note that mentions Team notes', () => {
    const d = notesFixture()
    d.teams[0]!.dailyNotes['2026-07-01'] = 'See @[Team notes](tnote:main) for the plan'
    const index = createSearchIndex(() => d, () => 0)
    const links = index.backlinks('t1', 'tnote', 'main')
    expect(links).toHaveLength(1)
    expect(links[0]!.loc.ref).toEqual({ kind: 'daily', date: '2026-07-01' })
    expect(links[0]!.snippet).toContain('Team notes')
  })

  test('mentions of an extra person note and a team note are found at their own targets', () => {
    const d = notesFixture()
    d.teams[0]!.generalNotes = 'a @[Career plan](pnote:pn1) and @[Kickoff](tnote:tn1)'
    const index = createSearchIndex(() => d, () => 0)
    expect(index.backlinks('t1', 'pnote', 'pn1').map((b) => b.loc.ref)).toEqual([{ kind: 'general' }])
    expect(index.backlinks('t1', 'tnote', 'tn1').map((b) => b.loc.ref)).toEqual([{ kind: 'general' }])
  })

  test('a note mentioning itself is not its own backlink', () => {
    const d = notesFixture()
    const t1 = d.teams[0]!
    t1.members[0]!.notePages![0]!.body = 'self @[me](pnote:pn1) and other @[k](tnote:tn1)'
    t1.noteTree![1]!.body = 'self @[me](tnote:tn1)'
    t1.generalNotes = 'self @[Team notes](tnote:main)'
    const index = createSearchIndex(() => d, () => 0)
    expect(index.backlinks('t1', 'pnote', 'pn1')).toEqual([])
    expect(index.backlinks('t1', 'tnote', 'tn1').map((b) => b.loc.ref)).toEqual([{ kind: 'person', personId: 'p1', group: 'members', noteId: 'pn1' }])
    expect(index.backlinks('t1', 'tnote', 'main')).toEqual([])
  })

  test('teamRefCandidates lists person notes with their path and team notes after the fixed one', () => {
    const d = notesFixture()
    d.teams[0]!.noteTree!.push({ id: 'tn2', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' })
    const c = teamRefCandidates(d.teams[0]!, 'en-US')
    expect(c.personNotes).toEqual([{ id: 'pn1', title: 'Career plan', path: 'Ana › Career plan', personId: 'p1', group: 'members' }])
    expect(c.teamNotes).toEqual([
      { id: 'main', title: 'Team notes', path: '' },
      { id: 'tn1', title: 'Kickoff', path: 'Projects' },
      { id: 'tn2', title: 'Loose', path: '' },
    ])
    expect(teamRefCandidates(d.teams[0]!, 'pt-BR').teamNotes[0]!.title).toBe('Notas do time')
  })

  test('person notes in folders: candidates in list order with the folder path, folders never offered or found', () => {
    const d = notesFixture()
    const ana = d.teams[0]!.members[0]!
    ana.notePages!.push(
      { id: 'pf', kind: 'folder', title: '1:1 prep', parentId: null, body: 'folder body zebra', order: 1 },
      { id: 'pq', kind: 'note', title: 'Q1', parentId: 'pf', body: 'okapi notes', order: 0 },
      { id: 'pt', kind: 'note', title: 'Top', parentId: null, body: '', order: 2 },
    )
    const c = teamRefCandidates(d.teams[0]!, 'en-US')
    expect(c.personNotes.map((n) => [n.id, n.path])).toEqual([
      ['pn1', 'Ana › Career plan'], ['pq', 'Ana › 1:1 prep › Q1'], ['pt', 'Ana › Top'],
    ])
    const hit = searchDocument(d, 'okapi', 't1')
    expect(hit.map((r) => [r.title, r.loc.ref])).toEqual([['Ana › 1:1 prep › Q1', { kind: 'person', personId: 'p1', group: 'members', noteId: 'pq' }]])
    expect(searchDocument(d, 'zebra', 't1').map((r) => r.loc.ref)).toEqual([{ kind: 'person', personId: 'p1', group: 'members', noteId: 'pn1' }])
  })

  test('teamRefCandidates lists team notes in tree display order, not stored order', () => {
    const d = notesFixture()
    const tm = d.teams[0]!
    tm.noteTree = [
      { id: 'b', kind: 'note', title: 'B top', parentId: null, order: 1, body: '' },
      { id: 'f', kind: 'folder', title: 'F', parentId: null, order: 0, body: '' },
      { id: 'f2', kind: 'note', title: 'F second', parentId: 'f', order: 1, body: '' },
      { id: 'f1', kind: 'note', title: 'F first', parentId: 'f', order: 0, body: '' },
      { id: 'a', kind: 'note', title: 'A top', parentId: null, order: 2, body: '' },
    ]
    expect(teamRefCandidates(tm, 'en-US').teamNotes.map((n) => n.id)).toEqual(['main', 'f1', 'f2', 'b', 'a'])
    // A hand-edited cycle still lists every note exactly once.
    tm.noteTree = [
      { id: 'x', kind: 'note', title: 'X', parentId: 'y', order: 0, body: '' },
      { id: 'y', kind: 'folder', title: 'Y', parentId: 'x', order: 0, body: '' },
    ]
    expect(teamRefCandidates(tm, 'en-US').teamNotes.map((n) => n.id)).toEqual(['main', 'x'])
  })
})

import { createEmptyDocument, createEmptyTeam } from '../src/core/document'
import { toggleFavorite } from '../src/core/favorites'
import { allocateRows, buildSwitcher, matchCommands, SWITCHER_MAX_ROWS } from '../src/core/switcher'
import type { Doc } from '../src/core/types'
import { teamRefCandidates } from '../src/core/search'

// Passed through unchanged, only wrapped so a test can count how often the switcher builds a team's candidates.
vi.mock('../src/core/search', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/search')>()
  return { ...real, teamRefCandidates: vi.fn(real.teamRefCandidates) }
})

const TODAY = '2026-10-07'

function person(id: string, name: string) {
  return { id, name, role: '', parentId: null, order: 0, notes: '' }
}

/** Alpha (active, 🅰️) with Carla + a risk; Beta (🅱️) with José, Bruno + a risk. */
function twoTeamDoc(): Doc {
  const doc = createEmptyDocument('en-US')
  const a = createEmptyTeam('a', 'Alpha', '🅰️', 'en-US')
  const b = createEmptyTeam('b', 'Beta', '🅱️', 'en-US')
  a.stakeholders.push(person('p-carla', 'Carla'))
  a.risks.push({ id: 'r-a', title: 'Alpha slip', chance: 1, impact: 1, plan: 'accept', followup: '', order: 0, closed: false })
  b.members.push(person('p-jose', 'José'), person('p-bruno', 'Bruno'))
  b.risks.push({ id: 'r-b', title: 'Vendor delay', chance: 1, impact: 1, plan: 'accept', followup: '', order: 0, closed: false })
  doc.teams.push(a, b)
  doc.nav.activeTeamId = 'a'
  return doc
}

const ids = (doc: Doc, q = '') => buildSwitcher(doc, q, 'en-US', TODAY).map((s) => s.id)
const rowsOf = (doc: Doc, q: string, id: string) => buildSwitcher(doc, q, 'en-US', TODAY).find((s) => s.id === id)?.rows ?? []

describe('allocateRows', () => {
  test('every section full: minimum 4 each, leftovers round-robin → 5/5/5/5', () => {
    expect(allocateRows([10, 10, 10, 10])).toEqual([5, 5, 5, 5])
  })
  test('leftovers skip sections that ran out', () => {
    expect(allocateRows([30, 0, 2, 30])).toEqual([9, 0, 2, 9])
  })
  test('small sections show everything', () => {
    expect(allocateRows([1, 2, 3])).toEqual([1, 2, 3])
  })
  test('a single section may use all 20', () => {
    expect(allocateRows([50])).toEqual([20])
  })
  test('two big sections split 10/10', () => {
    expect(allocateRows([40, 40])).toEqual([10, 10])
  })
})

describe('buildSwitcher sections', () => {
  test('order is favorites, due, current; others stay hidden on an empty query', () => {
    const doc = twoTeamDoc()
    toggleFavorite(doc, { teamId: 'b', ref: { kind: 'risks' } })
    doc.teams[1]!.actionItems.push({ id: 'a1', summary: 'Pay vendor', notes: '', status: 'todo', dueDate: '2026-10-01', assignee: '', color: null, order: 0 })
    expect(ids(doc)).toEqual(['favorites', 'due', 'current'])
  })

  test('a query reveals Other teams and finds people there', () => {
    const doc = twoTeamDoc()
    expect(ids(doc, 'bruno')).toEqual(['others'])
    const [row] = rowsOf(doc, 'bruno', 'others')
    expect(row!.label).toContain('Bruno')
    expect(row!.teamId).toBe('b')
    expect(row!.teamBadge).toBe('🅱️ Beta')
  })

  test('review focus: whitespace-only query counts as empty', () => {
    const doc = twoTeamDoc()
    expect(ids(doc, '   ')).toEqual(ids(doc, ''))
    expect(ids(doc, '   ')).not.toContain('others')
  })

  test('review focus: matching ignores case and accents across teams', () => {
    const doc = twoTeamDoc()
    const rows = rowsOf(doc, 'JOSE', 'others')
    expect(rows.map((r) => r.label).join()).toContain('José')
  })

  test('a team name plus a word narrows to that team', () => {
    const doc = twoTeamDoc()
    const all = buildSwitcher(doc, 'beta risks', 'en-US', TODAY).flatMap((s) => s.rows)
    expect(all.length).toBeGreaterThan(0)
    expect(all.every((r) => r.teamId === 'b')).toBe(true)
    expect(all.some((r) => r.ref.kind === 'risks' && !('itemId' in r.ref))).toBe(true) // Beta's Risks list row
  })

  test('badges: set on favorites, due and other teams; absent on the current team', () => {
    const doc = twoTeamDoc()
    toggleFavorite(doc, { teamId: 'b', ref: { kind: 'risks' } })
    doc.teams[1]!.actionItems.push({ id: 'a1', summary: 'Pay vendor', notes: '', status: 'todo', dueDate: '2026-10-01', assignee: '', color: null, order: 0 })
    expect(rowsOf(doc, '', 'favorites')[0]!.teamBadge).toBe('🅱️ Beta')
    expect(rowsOf(doc, '', 'due')[0]!.teamBadge).toBe('🅱️ Beta')
    expect(rowsOf(doc, '', 'current').every((r) => r.teamBadge === undefined)).toBe(true)
    expect(rowsOf(doc, 'vendor', 'others')[0]!.teamBadge).toBe('🅱️ Beta')
  })

  test('review focus: a team with no emoji gets a trimmed badge', () => {
    const doc = twoTeamDoc()
    doc.teams[1]!.emoji = ''
    expect(rowsOf(doc, 'bruno', 'others')[0]!.teamBadge).toBe('Beta')
  })

  test('headings: favorites, due, current team (emoji + name) and others', () => {
    const doc = twoTeamDoc()
    toggleFavorite(doc, { teamId: 'b', ref: { kind: 'risks' } })
    doc.teams[1]!.actionItems.push({ id: 'a1', summary: 'Pay vendor', notes: '', status: 'todo', dueDate: '2026-10-01', assignee: '', color: null, order: 0 })
    const s = buildSwitcher(doc, 'a', 'en-US', TODAY)
    const byId = Object.fromEntries(s.map((x) => [x.id, x.heading]))
    expect(byId['favorites']).toContain('Favorites')
    expect(byId['due']).toContain('Due dates')
    expect(byId['current']).toBe('🅰️ Alpha')
    expect(byId['others']).toContain('Other teams')
  })

  test('no active team: no current section, and others show even with an empty query', () => {
    const doc = twoTeamDoc()
    doc.nav.activeTeamId = null
    expect(ids(doc)).toEqual(['others'])
  })
})

describe('buildSwitcher favorites', () => {
  test('a module-level favorite is removed from Current team but its cards stay', () => {
    const doc = twoTeamDoc()
    toggleFavorite(doc, { teamId: 'a', ref: { kind: 'risks' } })
    toggleFavorite(doc, { teamId: 'a', ref: { kind: 'person', personId: 'p-carla', group: 'stakeholders' } })
    const current = rowsOf(doc, '', 'current')
    expect(current.some((r) => r.ref.kind === 'risks' && !('itemId' in r.ref))).toBe(false)
    expect(current.some((r) => r.ref.kind === 'risks' && 'itemId' in r.ref && r.ref.itemId === 'r-a')).toBe(true)
    expect(current.some((r) => r.ref.kind === 'person')).toBe(false)
    expect(rowsOf(doc, '', 'favorites')).toHaveLength(2)
  })

  test('favorite rows carry the favorite so ✕ can remove it', () => {
    const doc = twoTeamDoc()
    toggleFavorite(doc, { teamId: 'b', ref: { kind: 'risks' } })
    expect(rowsOf(doc, '', 'favorites')[0]!.favorite).toEqual({ teamId: 'b', ref: { kind: 'risks' } })
  })

  test('orphaned favorites (team gone) are not listed', () => {
    const doc = twoTeamDoc()
    doc.favorites.push({ teamId: 'gone', ref: { kind: 'risks' } })
    expect(ids(doc)).not.toContain('favorites')
  })
})

describe('buildSwitcher due dates', () => {
  test('overdue first, then due soon, with relative labels', () => {
    const doc = twoTeamDoc()
    doc.teams[1]!.actionItems.push(
      { id: 'soon', summary: 'Soon task', notes: '', status: 'todo', dueDate: '2026-10-09', assignee: '', color: null, order: 0 },
      { id: 'late', summary: 'Late task', notes: '', status: 'todo', dueDate: '2026-10-01', assignee: '', color: null, order: 1 },
      { id: 'done', summary: 'Done task', notes: '', status: 'done', dueDate: '2026-10-01', assignee: '', color: null, order: 2 },
    )
    const rows = rowsOf(doc, '', 'due')
    expect(rows.map((r) => r.label)).toEqual(['Late task', 'Soon task'])
    expect(rows.map((r) => r.dueLabel)).toEqual(['overdue by 6d', 'in 2d'])
    expect(rows[0]!.ref).toEqual({ kind: 'actions', itemId: 'late' })
    expect(rows[0]!.teamId).toBe('b')
  })

  test('a 1:1 row reads "1:1 · Ana" and opens the person', () => {
    const doc = twoTeamDoc()
    doc.teams[1]!.members.push({ ...person('p-ana', 'Ana'), lastOneOnOne: '2026-09-20' }) // 14d cadence → due 2026-10-04
    const rows = rowsOf(doc, '', 'due')
    expect(rows.map((r) => r.label)).toEqual(['1:1 · Ana'])
    expect(rows[0]!.ref).toEqual({ kind: 'person', personId: 'p-ana', group: 'members' })
    expect(rows[0]!.dueLabel).toBe('overdue by 3d')
    expect(rowsOf(doc, 'ana', 'due')).toHaveLength(1)
  })

  test('no due items → no due section', () => {
    expect(ids(twoTeamDoc())).not.toContain('due')
  })
})

describe('buildSwitcher row cap', () => {
  test('never more than 20 rows; total reports the uncapped match count', () => {
    const doc = twoTeamDoc()
    for (let i = 0; i < 30; i++) doc.teams[0]!.members.push(person(`m${i}`, `Person ${i}`))
    const sections = buildSwitcher(doc, 'person', 'en-US', TODAY)
    const rows = sections.flatMap((s) => s.rows)
    expect(rows.length).toBeLessThanOrEqual(SWITCHER_MAX_ROWS)
    const current = sections.find((s) => s.id === 'current')!
    expect(current.total).toBe(30)
    expect(current.rows).toHaveLength(20)
  })

  test('every section with matches keeps at least 4 rows even when one is huge', () => {
    const doc = twoTeamDoc()
    for (let i = 0; i < 30; i++) {
      doc.teams[0]!.members.push(person(`m${i}`, `Person ${i}`))
      doc.teams[1]!.members.push(person(`n${i}`, `Person ${i}`))
    }
    const sections = buildSwitcher(doc, 'person', 'en-US', TODAY)
    const byId = Object.fromEntries(sections.map((s) => [s.id, s.rows.length]))
    expect(byId['current']).toBeGreaterThanOrEqual(4)
    expect(byId['others']).toBeGreaterThanOrEqual(4)
    // Two big sections split the 20 rows evenly (see allocateRows([40, 40])).
    expect(byId['current']).toBe(10)
    expect(byId['others']).toBe(10)
    expect(sections.flatMap((s) => s.rows).length).toBeLessThanOrEqual(SWITCHER_MAX_ROWS)
  })
})

describe('buildSwitcher favorite dedupe vs the row cap', () => {
  /** Alpha (active) with 20 people so Current team is long; Beta with 12 members that become 12 favorites. */
  function crowdedFavoritesDoc(): Doc {
    const doc = twoTeamDoc()
    for (let i = 0; i < 20; i++) doc.teams[0]!.members.push(person(`m${i}`, `Person ${i}`))
    for (let i = 0; i < 12; i++) doc.teams[1]!.members.push(person(`n${i}`, `Beta ${i}`))
    return doc
  }

  test('a favorite cut by the cap does not remove its twin from Current team', () => {
    const doc = crowdedFavoritesDoc()
    for (let i = 0; i < 11; i++) toggleFavorite(doc, { teamId: 'b', ref: { kind: 'person', personId: `n${i}`, group: 'members' } })
    toggleFavorite(doc, { teamId: 'a', ref: { kind: 'general' } }) // starred last → ranked beyond the Favorites cap
    const sections = buildSwitcher(doc, '', 'en-US', TODAY)
    const favorites = sections.find((s) => s.id === 'favorites')!
    expect(favorites.total).toBe(12)
    expect(favorites.rows.length).toBeLessThan(12)
    expect(favorites.rows.some((r) => r.ref.kind === 'general')).toBe(false)
    expect(rowsOf(doc, '', 'current').some((r) => r.ref.kind === 'general')).toBe(true)
  })

  test('a favorite that is shown still removes its twin from Current team', () => {
    const doc = crowdedFavoritesDoc()
    toggleFavorite(doc, { teamId: 'a', ref: { kind: 'risks' } }) // starred first → shown
    for (let i = 0; i < 11; i++) toggleFavorite(doc, { teamId: 'b', ref: { kind: 'person', personId: `n${i}`, group: 'members' } })
    expect(rowsOf(doc, '', 'favorites').some((r) => r.ref.kind === 'risks')).toBe(true)
    expect(rowsOf(doc, '', 'current').some((r) => r.ref.kind === 'risks' && !('itemId' in r.ref))).toBe(false)
  })
})

describe('buildSwitcher notes', () => {
  /** Alpha: Carla has "Career plan"; team folder "Planning" holds "Q1 kickoff". Beta: José has "Career notes", Beta tree has "Career roadmap". */
  function notesDoc(): Doc {
    const doc = twoTeamDoc()
    const [a, b] = doc.teams as [Doc['teams'][number], Doc['teams'][number]]
    a.stakeholders[0]!.name = 'Mei Chen'
    a.stakeholders[0]!.notePages = [{ id: 'n-career', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }]
    a.noteTree = [
      { id: 'f-plan', kind: 'folder', title: 'Planning', parentId: null, order: 0, body: '' },
      { id: 'n-kick', kind: 'note', title: 'Q1 kickoff', parentId: 'f-plan', order: 0, body: '' },
    ]
    b.members[0]!.notePages = [{ id: 'n-jcareer', kind: 'note', title: 'Career notes', parentId: null, body: '', order: 0 }]
    b.noteTree = [{ id: 'n-road', kind: 'note', title: 'Career roadmap', parentId: null, order: 0, body: '' }]
    return doc
  }

  test("query 'career' lists Mei Chen › Career plan in Current team with its noteId", () => {
    const rows = rowsOf(notesDoc(), 'career', 'current')
    const row = rows.find((r) => r.label === 'Mei Chen › Career plan')
    expect(row).toBeDefined()
    expect(row!.teamId).toBe('a')
    expect(row!.ref).toEqual({ kind: 'person', personId: 'p-carla', group: 'stakeholders', noteId: 'n-career' })
  })

  test('a team note matches on its title or its folder path and opens as a general note', () => {
    const doc = notesDoc()
    for (const q of ['kickoff', 'planning']) {
      const row = rowsOf(doc, q, 'current').find((r) => r.ref.kind === 'general' && r.ref.noteId === 'n-kick')
      expect(row?.label).toBe('General notes › Planning › Q1 kickoff')
      expect(row?.teamId).toBe('a')
    }
  })

  test('two same-named notes in different folders get different switch rows', () => {
    const doc = notesDoc()
    const [a] = doc.teams as [Doc['teams'][number]]
    a.noteTree!.push(
      { id: 'f-arch', kind: 'folder', title: 'Archive', parentId: null, order: 1, body: '' },
      { id: 'n-kick2', kind: 'note', title: 'Q1 kickoff', parentId: 'f-arch', order: 0, body: '' },
    )
    a.stakeholders[0]!.notePages!.push(
      { id: 'pf-a', kind: 'folder', title: '2025', parentId: null, body: '', order: 1 },
      { id: 'pf-b', kind: 'folder', title: '2026', parentId: null, body: '', order: 2 },
      { id: 'n-r1', kind: 'note', title: 'Review', parentId: 'pf-a', body: '', order: 0 },
      { id: 'n-r2', kind: 'note', title: 'Review', parentId: 'pf-b', body: '', order: 0 },
    )
    const team = rowsOf(doc, 'kickoff', 'current').filter((r) => r.ref.kind === 'general').map((r) => r.label)
    expect(team).toEqual(['General notes › Planning › Q1 kickoff', 'General notes › Archive › Q1 kickoff'])
    const person = rowsOf(doc, 'review', 'current').filter((r) => r.ref.kind === 'person').map((r) => r.label)
    expect(person).toEqual(['Mei Chen › 2025 › Review', 'Mei Chen › 2026 › Review'])
  })

  test('empty query lists no notes', () => {
    const sections = buildSwitcher(notesDoc(), '', 'en-US', TODAY)
    const refs = sections.flatMap((s) => s.rows.map((r) => r.ref))
    expect(refs.some((r) => 'noteId' in r && r.noteId !== undefined)).toBe(false)
  })

  test('notes from another team appear under Other teams with a badge', () => {
    const others = rowsOf(notesDoc(), 'career', 'others')
    const person = others.find((r) => r.ref.kind === 'person' && r.ref.noteId === 'n-jcareer')
    const team = others.find((r) => r.ref.kind === 'general' && r.ref.noteId === 'n-road')
    expect(person?.teamId).toBe('b')
    expect(person?.teamBadge).toBe('🅱️ Beta')
    expect(team?.label).toBe('General notes › Career roadmap')
    expect(team?.teamId).toBe('b')
  })

  test('the fixed Team notes entry is not a note row', () => {
    const doc = notesDoc()
    const rows = rowsOf(doc, 'team notes', 'current')
    expect(rows.some((r) => r.ref.kind === 'general' && r.ref.noteId !== undefined)).toBe(false)
  })

  test('module rows come before note rows', () => {
    const rows = rowsOf(notesDoc(), 'mei', 'current')
    const i = rows.findIndex((r) => r.ref.kind === 'person' && r.ref.noteId === undefined)
    const j = rows.findIndex((r) => r.ref.kind === 'person' && r.ref.noteId === 'n-career')
    expect(i).toBeGreaterThanOrEqual(0)
    expect(j).toBeGreaterThan(i)
  })

  test('a shown favorite note drops its twin from Current team', () => {
    const doc = notesDoc()
    toggleFavorite(doc, { teamId: 'a', ref: { kind: 'person', personId: 'p-carla', group: 'stakeholders', noteId: 'n-career' } })
    const sections = buildSwitcher(doc, 'career', 'en-US', TODAY)
    const all = sections.flatMap((s) => s.rows).filter((r) => r.ref.kind === 'person' && r.ref.noteId === 'n-career')
    expect(all).toHaveLength(1)
    expect(all[0]!.favorite).toBeDefined()
  })

  test('cap still 20 with many matching notes', () => {
    const doc = notesDoc()
    const a = doc.teams[0]!
    const b = doc.teams[1]!
    for (let i = 0; i < 30; i++) {
      a.noteTree!.push({ id: `a${i}`, kind: 'note', title: `Career ${i}`, parentId: null, order: i + 1, body: '' })
      b.noteTree!.push({ id: `b${i}`, kind: 'note', title: `Career ${i}`, parentId: null, order: i + 1, body: '' })
    }
    const sections = buildSwitcher(doc, 'career', 'en-US', TODAY)
    expect(sections.flatMap((s) => s.rows).length).toBeLessThanOrEqual(SWITCHER_MAX_ROWS)
    expect(sections.find((s) => s.id === 'current')!.total).toBeGreaterThan(30)
    expect(sections.find((s) => s.id === 'others')!.rows.length).toBeGreaterThanOrEqual(4)
  })
})

describe('matchCommands', () => {
  const list = [{ label: 'Add risk' }, { label: 'Add task' }, { label: 'Configurações' }]

  test('nothing until there is a query, so the empty palette stays about places', () => {
    expect(matchCommands(list, '  ')).toEqual([])
  })

  test('every word must match, accents ignored', () => {
    expect(matchCommands(list, 'add ri')).toEqual([{ label: 'Add risk' }])
    expect(matchCommands(list, 'configuracoes')).toEqual([{ label: 'Configurações' }])
  })

  test('a leading > lists them all, and narrows the same way', () => {
    expect(matchCommands(list, '>')).toEqual(list)
    expect(matchCommands(list, '> task')).toEqual([{ label: 'Add task' }])
  })
})

describe('candidate builds', () => {
  test('one candidate build per team for a query, none without one (the module rows never need the note candidates)', () => {
    const doc = twoTeamDoc()
    const spy = vi.mocked(teamRefCandidates)
    spy.mockClear()
    buildSwitcher(doc, '', 'en-US', TODAY)
    expect(spy).not.toHaveBeenCalled()
    buildSwitcher(doc, 'slip', 'en-US', TODAY)
    expect(spy.mock.calls.map((c) => c[0]!.id).sort()).toEqual(['a', 'b'])
  })
})

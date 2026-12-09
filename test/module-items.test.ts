import { createEmptyDocument, createEmptyTeam } from '../src/core/document'
import { buildModuleItems, titleFor } from '../src/core/module-items'
import { t } from '../src/core/i18n'
import type { Team } from '../src/core/types'

test('buildModuleItems includes one entry per action item/milestone/risk, after the whole-board entries', () => {
  const team: Team = {
    id: 'T1', name: 'Team 1', emoji: '🚀', stakeholders: [], members: [],
    actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
    milestones: [{ id: 'm1', date: '2026-08-01', title: 'Ship v2', done: false, followup: '' }],
    risks: [{ id: 'r1', title: 'Vendor delay', chance: 1, impact: 1, plan: 'accept', followup: '', order: 0, closed: false }],
    dailyNotes: {},
  }
  const items = buildModuleItems(team, 'en-US')

  expect(items).toContainEqual({ label: 'Fix bug', ref: { kind: 'actions', itemId: 'a1' } })
  expect(items).toContainEqual({ label: 'Ship v2', ref: { kind: 'milestones', itemId: 'm1' } })
  expect(items).toContainEqual({ label: 'Vendor delay', ref: { kind: 'risks', itemId: 'r1' } })

  const actionsBoardIdx = items.findIndex((i) => i.ref.kind === 'actions' && !('itemId' in i.ref && i.ref.itemId))
  const actionItemIdx = items.findIndex((i) => i.ref.kind === 'actions' && 'itemId' in i.ref && i.ref.itemId === 'a1')
  expect(actionItemIdx).toBeGreaterThan(actionsBoardIdx)
})

test('buildModuleItems with no team includes the general-notes entry, the daily-notes entry, and all 5 whole-board entries, but no per-item entries', () => {
  const items = buildModuleItems(null, 'en-US')
  expect(items).toEqual([
    { label: 'General notes', ref: { kind: 'general' } },
    { label: expect.any(String), ref: { kind: 'daily', date: expect.any(String) } },
    { label: 'Stakeholders', ref: { kind: 'stakeholders' } },
    { label: 'Members', ref: { kind: 'members' } },
    { label: 'Tasks', ref: { kind: 'actions' } },
    { label: 'Milestones', ref: { kind: 'milestones' } },
    { label: 'Risks', ref: { kind: 'risks' } },
  ])
})

test('buildModuleItems places the daily-notes entry immediately after general, before any per-person entries', () => {
  const team: Team = {
    id: 'T1', name: 'Team 1', emoji: '🚀',
    stakeholders: [{ id: 'stk-1', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
    members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
  }
  const items = buildModuleItems(team, 'en-US')
  expect(items[0]!.ref).toEqual({ kind: 'general' })
  expect(items[1]!.ref.kind).toBe('daily')
})

test('buildModuleItems labels are plain titles — the UI draws the module icon from ref.kind', () => {
  const team: Team = {
    id: 'T1', name: 'Team 1', emoji: '🚀',
    stakeholders: [{ id: 'stk-1', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
    members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
  }
  const items = buildModuleItems(team, 'en-US')

  expect(items[0]!.label).toBe('General notes')
  expect(items[1]!.label).toBe('Daily notes')
  expect(items).toContainEqual({ label: 'Carla', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } })
})

describe('titleFor', () => {
  function docWithPerson() {
    const doc = createEmptyDocument('en-US')
    const team = createEmptyTeam('t1', 'Alpha', '🅰️', 'en-US')
    team.members.push({ id: 'm1', name: 'Bruno', role: '', parentId: null, order: 0, notes: '' })
    doc.teams.push(team)
    return doc
  }

  test('person: the name, or the generic person title when the person is gone', () => {
    const doc = docWithPerson()
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'person', personId: 'm1', group: 'members' } }, 'en-US')).toBe('Bruno')
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'person', personId: 'zzz', group: 'members' } }, 'en-US')).toBe(t('en-US', 'module_person'))
    expect(titleFor(doc, { teamId: 'gone', ref: { kind: 'person', personId: 'm1', group: 'members' } }, 'en-US')).toBe(t('en-US', 'module_person'))
  })

  test('person extra note: "Name › Note"; Main and a dangling noteId show the bare name', () => {
    const doc = docWithPerson()
    doc.teams[0]!.members[0]!.notePages = [{ id: 'n1', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }]
    const at = (noteId?: string) => ({ teamId: 't1', ref: { kind: 'person' as const, personId: 'm1', group: 'members' as const, ...(noteId ? { noteId } : {}) } })
    expect(titleFor(doc, at('n1'), 'en-US')).toBe('Bruno › Career plan')
    expect(titleFor(doc, at(), 'en-US')).toBe('Bruno')
    expect(titleFor(doc, at('gone'), 'en-US')).toBe('Bruno')
  })

  test('person note in a folder: "Name › Folder › Note"; the folder itself shows the bare name', () => {
    const doc = docWithPerson()
    doc.teams[0]!.members[0]!.notePages = [
      { id: 'f1', kind: 'folder', title: '1:1 prep', parentId: null, body: '', order: 0 },
      { id: 'n1', kind: 'note', title: 'Q1', parentId: 'f1', body: '', order: 0 },
    ]
    const at = (noteId: string) => ({ teamId: 't1', ref: { kind: 'person' as const, personId: 'm1', group: 'members' as const, noteId } })
    expect(titleFor(doc, at('n1'), 'en-US')).toBe('Bruno › 1:1 prep › Q1')
    expect(titleFor(doc, at('f1'), 'en-US')).toBe('Bruno')
  })

  test('team note: "General notes › Title"; Team notes, the reserved id, a folder and a dangling id show the bare title', () => {
    const doc = docWithPerson()
    doc.teams[0]!.noteTree = [
      { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
      { id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: 'f1', order: 0, body: '' },
      { id: 'n2', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' },
    ]
    const at = (noteId?: string) => ({ teamId: 't1', ref: noteId ? { kind: 'general' as const, noteId } : { kind: 'general' as const } })
    const base = t('en-US', 'module_general_notes')
    expect(titleFor(doc, at('n2'), 'en-US')).toBe(`${base} › Loose`)
    expect(titleFor(doc, at(), 'en-US')).toBe(base)
    expect(titleFor(doc, at('main'), 'en-US')).toBe(base)
    expect(titleFor(doc, at('f1'), 'en-US')).toBe(base)
    expect(titleFor(doc, at('gone'), 'en-US')).toBe(base)
  })

  test('titleFor includes the folder path for person and team notes', () => {
    const doc = docWithPerson()
    doc.teams[0]!.members[0]!.name = 'Mei Chen'
    doc.teams[0]!.members[0]!.notePages = [
      { id: 'pf', kind: 'folder', title: '1:1 prep', parentId: null, body: '', order: 0 },
      { id: 'pq', kind: 'note', title: 'Q1', parentId: 'pf', body: '', order: 0 },
    ]
    doc.teams[0]!.noteTree = [
      { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
      { id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: 'f1', order: 0, body: '' },
    ]
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId: 'pq' } }, 'en-US')).toBe('Mei Chen › 1:1 prep › Q1')
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'general', noteId: 'n1' } }, 'en-US')).toBe('General notes › Projects › Q1 kickoff')
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'general', noteId: 'n1' } }, 'pt-BR')).toBe(`${t('pt-BR', 'module_general_notes')} › Projects › Q1 kickoff`)
  })

  test('whole-board kinds use their module titles', () => {
    const doc = docWithPerson()
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'risks' } }, 'en-US')).toBe(t('en-US', 'module_risks'))
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'general' } }, 'en-US')).toBe(t('en-US', 'module_general_notes'))
  })

  test('daily: module title, a dot, and the weekday date', () => {
    const doc = docWithPerson()
    expect(titleFor(doc, { teamId: 't1', ref: { kind: 'daily', date: '2026-10-07' } }, 'en-US')).toContain(' · ')
  })
})

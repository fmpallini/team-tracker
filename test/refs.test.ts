import { refPattern, unlinkRefsInText, unlinkRefsInTeam, parsePersonRef, parseUnlinkMarker, formatPersonRef } from '../src/core/refs'
import type { Team } from '../src/core/types'

describe('parsePersonRef', () => {
  test('parses a whole-string person mention into its id and label', () => {
    expect(parsePersonRef('@[Carla](person:p1)')).toEqual({ id: 'p1', label: 'Carla' })
  })

  test('returns null for plain text', () => {
    expect(parsePersonRef('Carla')).toBeNull()
  })

  test('returns null when the mention is only part of the string', () => {
    expect(parsePersonRef('see @[Carla](person:p1) now')).toBeNull()
  })

  test('returns null for a mention of a different kind', () => {
    expect(parsePersonRef('@[Fix bug](action:a1)')).toBeNull()
  })
})

describe('parseUnlinkMarker', () => {
  test('parses a whole-string muted marker into its label', () => {
    expect(parseUnlinkMarker('~Carla~')).toBe('Carla')
  })

  test('returns null for plain text', () => {
    expect(parseUnlinkMarker('Carla')).toBeNull()
  })

  test('returns null when the marker is only part of the string', () => {
    expect(parseUnlinkMarker('see ~Carla~ now')).toBeNull()
  })
})

describe('formatPersonRef', () => {
  test('formats an id/name pair into mention syntax', () => {
    expect(formatPersonRef('p1', 'Carla')).toBe('@[Carla](person:p1)')
  })

  test('strips brackets/parens from the name so the mention syntax cannot be broken', () => {
    expect(formatPersonRef('p1', 'Carla (Lead) [VP]')).toBe('@[Carla Lead VP](person:p1)')
  })
})

describe('refPattern', () => {
  test('refPattern matches pnote and tnote', () => {
    const md = 'a @[Plan](pnote:pn1) b @[Q1](tnote:n1) c @[Team notes](tnote:main)'
    const found = [...md.matchAll(refPattern())].map((m) => m[2])
    expect(found).toEqual(['pnote:pn1', 'tnote:n1', 'tnote:main'])
    expect([...md.matchAll(refPattern('pnote'))].map((m) => m[2])).toEqual(['pnote:pn1'])
  })

  test('unlinkRefsInText turns a pnote and a tnote mention into ~Title~', () => {
    expect(unlinkRefsInText('x @[A](pnote:p1) y @[B](tnote:t1)', 'pnote', new Map([['p1', 'Plan']]))).toBe('x ~Plan~ y @[B](tnote:t1)')
    expect(unlinkRefsInText('x @[B](tnote:t1)', 'tnote', new Map([['t1', 'Q1']]))).toBe('x ~Q1~')
  })
})

describe('unlinkRefsInText', () => {
  test('rewrites a matching ref to a muted ~title~ marker', () => {
    const text = 'see @[Fix bug](action:a1) for details'
    expect(unlinkRefsInText(text, 'action', new Map([['a1', 'Fix bug']]))).toBe('see ~Fix bug~ for details')
  })

  test('uses the passed-in current title, not the stale label frozen in the mention', () => {
    const text = 'see @[Fix bug](action:a1) for details'
    expect(unlinkRefsInText(text, 'action', new Map([['a1', 'Fix the bug for real']]))).toBe('see ~Fix the bug for real~ for details')
  })

  test('leaves refs of a different kind untouched', () => {
    const text = 'see @[Fix bug](action:a1) and @[Ana](person:a1)'
    expect(unlinkRefsInText(text, 'action', new Map([['a1', 'Fix bug']]))).toBe('see ~Fix bug~ and @[Ana](person:a1)')
  })

  test('leaves refs of the same kind but a different id untouched', () => {
    const text = 'see @[Fix bug](action:a1) and @[Other](action:a2)'
    expect(unlinkRefsInText(text, 'action', new Map([['a1', 'Fix bug']]))).toBe('see ~Fix bug~ and @[Other](action:a2)')
  })

  test('leaves day refs untouched regardless of kind (day is never a RefKind)', () => {
    const text = 'ver @[02/07/2026](day:2026-07-02)'
    expect(unlinkRefsInText(text, 'action', new Map([['2026-07-02', 'x']]))).toBe(text)
  })

  test('no-ops when titles is empty', () => {
    const text = 'see @[Fix bug](action:a1)'
    expect(unlinkRefsInText(text, 'action', new Map())).toBe(text)
  })

  test('no-ops on text with no refs', () => {
    expect(unlinkRefsInText('plain text', 'action', new Map([['a1', 'Fix bug']]))).toBe('plain text')
  })

  test('rewrites multiple matching refs in one pass', () => {
    const text = '@[A](risk:r1) and @[B](risk:r2) and @[C](risk:r3)'
    expect(unlinkRefsInText(text, 'risk', new Map([['r1', 'A'], ['r3', 'C']]))).toBe('~A~ and @[B](risk:r2) and ~C~')
  })

  test('sanitizes every markdown-special character in the title so the marker can never reactivate formatting or spoof another mention', () => {
    const text = 'see @[Fix bug](action:a1) for details'
    expect(unlinkRefsInText(text, 'action', new Map([['a1', 'Fix *bug* now <u>@[Ana](person:p1)</u>']])))
      .toBe('see ~Fix _bug_ now _u___Ana__person:p1__/u_~ for details')
  })
})

describe('unlinkRefsInTeam', () => {
  function team(): Team {
    return {
      id: 't1', name: 'Team 1', emoji: '🚀',
      stakeholders: [{ id: 's1', name: 'Carla', role: '', parentId: null, order: 0, notes: 'ping @[Fix bug](action:a1)' }],
      members: [{ id: 'm1', name: 'Bruno', role: '', parentId: null, order: 0, notes: 'no refs here' }],
      actionItems: [{ id: 'a2', summary: 'Other', notes: 'see @[Fix bug](action:a1)', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [{ id: 'mi1', date: '2026-08-01', title: 'Ship', done: false, followup: 'blocked by @[Fix bug](action:a1)' }],
      risks: [{ id: 'r1', title: 'Risk', chance: 1, impact: 1, plan: 'accept', followup: 'linked to @[Fix bug](action:a1)', order: 0, closed: false }],
      dailyNotes: { '2026-07-01': 'today: @[Fix bug](action:a1)' },
      generalNotes: 'also see @[Fix bug](action:a1)',
    }
  }

  test('unlinks the given ids across every note-bearing field on the team, using the passed-in title as a muted ~title~ marker', () => {
    const tm = team()
    unlinkRefsInTeam(tm, 'action', new Map([['a1', 'Fix bug']]))
    expect(tm.stakeholders[0]!.notes).toBe('ping ~Fix bug~')
    expect(tm.members[0]!.notes).toBe('no refs here')
    expect(tm.actionItems[0]!.notes).toBe('see ~Fix bug~')
    expect(tm.milestones[0]!.followup).toBe('blocked by ~Fix bug~')
    expect(tm.risks[0]!.followup).toBe('linked to ~Fix bug~')
    expect(tm.dailyNotes['2026-07-01']).toBe('today: ~Fix bug~')
    expect(tm.generalNotes).toBe('also see ~Fix bug~')
  })

  test('unlinks to the current title even when it differs from the mention label frozen at creation time (rename-then-delete)', () => {
    const tm = team()
    unlinkRefsInTeam(tm, 'action', new Map([['a1', 'Fix the login bug']]))
    expect(tm.stakeholders[0]!.notes).toBe('ping ~Fix the login bug~')
    expect(tm.actionItems[0]!.notes).toBe('see ~Fix the login bug~')
  })

  test('leaves generalNotes as undefined when it was never set (no crash)', () => {
    const tm = team()
    delete (tm as { generalNotes?: string }).generalNotes
    expect(() => unlinkRefsInTeam(tm, 'action', new Map([['a1', 'Fix bug']]))).not.toThrow()
    expect(tm.generalNotes).toBe('')
  })

  test('no-ops when titles is empty', () => {
    const tm = team()
    const before = JSON.stringify(tm)
    unlinkRefsInTeam(tm, 'action', new Map())
    expect(JSON.stringify(tm)).toBe(before)
  })

  test('unlinkRefsInTeam sweeps notePages and noteTree bodies', () => {
    const tm = team()
    tm.members[0]!.notePages = [{ id: 'pn1', kind: 'note', title: 'Plan', parentId: null, body: 'see @[X](risk:r1)', order: 0 }]
    tm.noteTree = [{ id: 'n1', kind: 'note', title: 'Kickoff', parentId: null, order: 0, body: 'also @[X](risk:r1)' }]
    unlinkRefsInTeam(tm, 'risk', new Map([['r1', 'X']]))
    expect(tm.members[0]!.notePages[0]!.body).toBe('see ~X~')
    expect(tm.noteTree[0]!.body).toBe('also ~X~')
  })

  test('also unlinks a person reference held in an action item\'s assignee field', () => {
    const tm = team()
    tm.actionItems[0]!.assignee = '@[Carla](person:s1)'
    unlinkRefsInTeam(tm, 'person', new Map([['s1', 'Carla']]))
    expect(tm.actionItems[0]!.assignee).toBe('~Carla~')
  })
})

import { stripAllRefs } from '../src/core/refs'

describe('stripAllRefs', () => {
  test('flattens every ref kind to its plain label', () => {
    const text = 'ping @[Ana](person:p1) about @[Fix bug](action:a1) before @[Ship](milestone:m1) and @[Vendor](risk:r1)'
    expect(stripAllRefs(text)).toBe('ping Ana about Fix bug before Ship and Vendor')
  })

  test('leaves day refs and plain text untouched aside from person/action/milestone/risk', () => {
    const text = 'see you @[02/07/2026](day:2026-07-02), no other refs here'
    expect(stripAllRefs(text)).toBe('see you 02/07/2026, no other refs here')
  })

  test('no-ops on text with no refs', () => {
    expect(stripAllRefs('plain text, nothing to strip')).toBe('plain text, nothing to strip')
  })
})

import { createEditor, type Editor, type EditorHooks } from '../src/ui/editor'
import { attachAtAutocomplete, filterAtItems, makeRefClickHandler, makeRefLabelResolver, navigateToLoc, type AtItem, type AtAutocompleteHandle } from '../src/ui/atref'
import type { RefCandidate } from '../src/core/search'
import type { LabelResolver } from '../src/core/markdown'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { createShell, type Shell } from '../src/ui/shell'
import { createPaneManager, type PaneManager } from '../src/ui/panes'
import { renderActionItems } from '../src/modules/action-items'
import type { Loc } from '../src/core/types'
import { formatDateWithWeekday, t, type Locale } from '../src/core/i18n'

// jsdom does not implement matchMedia; createShell() needs it to watch the
// OS theme preference (same stub as test/search-expand-highlight.test.ts).
function stubMatchMedia(): void {
  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

function makeHooks(): EditorHooks {
  return {
    onChange() {},
    onRefClick() {},
    onAtTrigger() {},
    onSlashTrigger() {},
  }
}

function candidates(overrides: Partial<Parameters<typeof filterAtItems>[0]> = {}): Parameters<typeof filterAtItems>[0] {
  return { people: [], actionItems: [], milestones: [], risks: [], personNotes: [], teamNotes: [], ...overrides }
}

describe('filterAtItems', () => {
  const people: RefCandidate[] = [
    { id: 'p1', title: 'Ana' },
    { id: 'p2', title: 'María' },
    { id: 'p3', title: 'Bruno' },
  ]

  test('substring match is accent- and case-insensitive', () => {
    const items = filterAtItems(candidates({ people }), 'mar', 'pt-BR')
    expect(items.filter((i) => i.kind === 'person').map((i) => (i as { name: string }).name)).toEqual(['María'])
  })

  test('empty typed text returns all people plus the 3 relative days and the format-hint item', () => {
    const items = filterAtItems(candidates({ people }), '', 'pt-BR')
    expect(items.filter((i) => i.kind === 'person')).toHaveLength(3)
    expect(items.filter((i) => i.kind === 'day')).toHaveLength(4) // @today discoverability: bare '@' shows hoje/ontem/amanhã + the today+2 format-hint item
  })

  test('no substring match yields an empty person list', () => {
    expect(filterAtItems(candidates({ people }), 'zzz', 'pt-BR').filter((i) => i.kind === 'person')).toEqual([])
  })

  test('a complete pt-BR date (dd/mm/yyyy) appends a day item', () => {
    const items = filterAtItems(candidates(), '02/07/2026', 'pt-BR')
    expect(items).toContainEqual({ kind: 'day', date: '2026-07-02' })
  })

  test('a complete en-US date (mm/dd/yyyy) appends a day item', () => {
    const items = filterAtItems(candidates(), '07/02/2026', 'en-US')
    expect(items).toContainEqual({ kind: 'day', date: '2026-07-02' })
  })

  test('invalid or incomplete date text does not append a day item', () => {
    expect(filterAtItems(candidates(), '99/99/9999', 'pt-BR').some((i) => i.kind === 'day')).toBe(false)
    expect(filterAtItems(candidates(), '02/07', 'pt-BR').some((i) => i.kind === 'day')).toBe(false)
  })

  function isoShift(days: number): string {
    const d = new Date(); d.setDate(d.getDate() + days)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  test('offers relative days in pt-BR, tagged with the trigger word', () => {
    expect(filterAtItems(candidates(), 'hoje', 'pt-BR')).toContainEqual({ kind: 'day', date: isoShift(0), relativeWord: 'hoje' })
    expect(filterAtItems(candidates(), 'ont', 'pt-BR')).toContainEqual({ kind: 'day', date: isoShift(-1), relativeWord: 'ontem' })
    expect(filterAtItems(candidates(), 'amanh', 'pt-BR')).toContainEqual({ kind: 'day', date: isoShift(1), relativeWord: 'amanhã' })
  })

  test('offers relative days in en-US, tagged with the trigger word', () => {
    expect(filterAtItems(candidates(), 'tomo', 'en-US')).toContainEqual({ kind: 'day', date: isoShift(1), relativeWord: 'tomorrow' })
  })

  test('offers all three relative days plus a today+2 format-hint item on empty input (bare @ discoverability)', () => {
    const days = filterAtItems(candidates(), '', 'pt-BR').filter((i) => i.kind === 'day')
    expect(days).toEqual([
      { kind: 'day', date: isoShift(0), relativeWord: 'hoje' },
      { kind: 'day', date: isoShift(-1), relativeWord: 'ontem' },
      { kind: 'day', date: isoShift(1), relativeWord: 'amanhã' },
      { kind: 'day', date: isoShift(2) }, // format-hint: no relativeWord, demonstrates the typed-date format
    ])
  })

  test('offers "next/last <weekday>" days after the relative words, tagged with the phrase', () => {
    const days = filterAtItems(candidates(), 'next fri', 'en-US').filter((i) => i.kind === 'day')
    expect(days).toHaveLength(1)
    const [day] = days as { kind: 'day'; date: string; relativeWord?: string }[]
    expect(day!.relativeWord).toBe('next friday')
    const d = new Date(day!.date + 'T00:00:00')
    expect(d.getDay()).toBe(5)
    expect(day!.date > isoShift(0) && day!.date <= isoShift(7)).toBe(true)
  })

  test('offers weekday phrases in pt-BR', () => {
    const days = filterAtItems(candidates(), 'sábado passado', 'pt-BR').filter((i) => i.kind === 'day')
    expect(days).toEqual([{ kind: 'day', date: expect.any(String), relativeWord: 'sábado passado' }])
  })

  test('a bare @ does not list weekday phrases', () => {
    const days = filterAtItems(candidates(), '', 'en-US').filter((i) => i.kind === 'day') as { relativeWord?: string }[]
    expect(days.map((i) => i.relativeWord)).toEqual(['today', 'yesterday', 'tomorrow', undefined])
  })

  test('groups results by type in a fixed order: people, dates, actions, milestones, risks', () => {
    const items = filterAtItems({
      people: [{ id: 'p1', title: 'Eva' }],
      actionItems: [{ id: 'a1', title: 'Fix regression' }],
      milestones: [{ id: 'm1', title: 'Release v2' }],
      risks: [{ id: 'r1', title: 'Vendor delay' }],
      personNotes: [],
      teamNotes: [],
    }, 'e', 'pt-BR') // 'e' matches Eva and all three items; unlike 'a' (which also
    // startsWith-matches pt-BR's "amanhã" -> normalized "amanha"), no relative-day
    // word (hoje/ontem/amanhã) starts with 'e', so no 'day' item leaks into the group order.
    expect(items.map((i) => i.kind)).toEqual(['person', 'action', 'milestone', 'risk'])
  })

  describe('person and team notes', () => {
    const personNotes = [
      { id: 'pn1', title: 'Career plan', path: 'Mei Chen › Career plan', personId: 'p1', group: 'members' as const },
      { id: 'pn2', title: 'Career plan', path: 'Ana Lopes › Career plan', personId: 'p2', group: 'stakeholders' as const },
      { id: 'pn3', title: 'Goals', path: 'Mei Chen › Goals', personId: 'p1', group: 'members' as const },
    ]
    const teamNotes = [
      { id: 'main', title: 'Team notes', path: '' },
      { id: 'tn1', title: 'Q1 kickoff', path: 'Projects' },
    ]

    test("'career' lists the Career plan notes of two people, each with its path", () => {
      const items = filterAtItems(candidates({ personNotes, teamNotes }), 'career', 'en-US')
      expect(items.filter((i) => i.kind === 'pnote')).toEqual([
        { kind: 'pnote', id: 'pn1', title: 'Career plan', path: 'Mei Chen › Career plan' },
        { kind: 'pnote', id: 'pn2', title: 'Career plan', path: 'Ana Lopes › Career plan' },
      ])
    })

    test("'mei' lists Mei's notes through their path", () => {
      const items = filterAtItems(candidates({ personNotes, teamNotes }), 'mei', 'en-US')
      expect(items.filter((i) => i.kind === 'pnote').map((i) => (i as { id: string }).id)).toEqual(['pn1', 'pn3'])
    })

    test('team notes match on title or path; Team notes leads the group on a bare @', () => {
      const bare = filterAtItems(candidates({ personNotes, teamNotes }), '', 'en-US')
      expect(bare.filter((i) => i.kind === 'tnote')).toEqual([
        { kind: 'tnote', id: 'main', title: 'Team notes', path: '' },
        { kind: 'tnote', id: 'tn1', title: 'Q1 kickoff', path: 'Projects' },
      ])
      const byPath = filterAtItems(candidates({ personNotes, teamNotes }), 'project', 'en-US')
      expect(byPath.filter((i) => i.kind === 'tnote').map((i) => (i as { id: string }).id)).toEqual(['tn1'])
    })

    test('order: people, days, person notes, team notes, then actions, milestones, risks; each note group capped', () => {
      const many = Array.from({ length: 8 }, (_, i) => ({ id: `pn${i}`, title: `Note ${i}`, path: `Eva › Note ${i}`, personId: 'p1', group: 'members' as const }))
      const items = filterAtItems({
        people: [{ id: 'p1', title: 'Eva' }],
        actionItems: [{ id: 'a1', title: 'Eva action' }],
        milestones: [{ id: 'm1', title: 'Eva milestone' }],
        risks: [{ id: 'r1', title: 'Eva risk' }],
        personNotes: many,
        teamNotes: [{ id: 'main', title: 'Team notes', path: '' }, { id: 'tn1', title: 'Eva kickoff', path: '' }],
      }, 'eva', 'en-US')
      const kinds = items.map((i) => i.kind)
      expect(kinds.filter((k) => k === 'pnote')).toHaveLength(5)
      expect([...new Set(kinds)]).toEqual(['person', 'pnote', 'tnote', 'action', 'milestone', 'risk'])
    })
  })

  test('caps each group at 5 results', () => {
    const actionItems = Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, title: `Item ${i}` }))
    const items = filterAtItems(candidates({ actionItems }), '', 'pt-BR')
    expect(items.filter((i) => i.kind === 'action')).toHaveLength(5)
  })

  test('substring match on action item/milestone/risk titles', () => {
    const items = filterAtItems({
      people: [],
      actionItems: [{ id: 'a1', title: 'Fix login bug' }, { id: 'a2', title: 'Ship release' }],
      milestones: [{ id: 'm1', title: 'Beta launch' }],
      risks: [{ id: 'r1', title: 'Vendor delay' }],
      personNotes: [],
      teamNotes: [],
    }, 'bug', 'pt-BR')
    expect(items).toEqual([{ kind: 'action', id: 'a1', title: 'Fix login bug' }])
  })
})

describe('attachAtAutocomplete', () => {
  let editor: Editor | null = null

  afterEach(() => {
    editor?.destroy()
    editor = null
    document.body.innerHTML = ''
  })

  function setup(
    locale: Locale = 'pt-BR',
    people: RefCandidate[] = [
      { id: 'ana-id', title: 'Ana' },
      { id: 'bruno-id', title: 'Bruno' },
    ],
    extra: Partial<Parameters<typeof filterAtItems>[0]> = {},
    resolveRef?: LabelResolver
  ): { editorEl: HTMLElement; picks: AtItem[]; handle: AtAutocompleteHandle } {
    const picks: AtItem[] = []
    editor = createEditor(makeHooks(), locale)
    document.body.appendChild(editor.root)
    const handle = attachAtAutocomplete(editor, {
      getRefCandidates: () => ({ people, actionItems: [], milestones: [], risks: [], personNotes: [], teamNotes: [], ...extra }),
      locale,
      onPick: (item) => picks.push(item),
      ...(resolveRef ? { resolveRef } : {}),
    })
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editorEl, picks, handle }
  }

  // Directly (re)writes the current block's text and places the caret at its
  // end — simpler than simulating real keystroke-by-keystroke DOM mutation,
  // and exercises the same code path since attachAtAutocomplete re-derives
  // its state from the live selection on every 'input' event.
  function setBlockText(editorEl: HTMLElement, text: string): void {
    editorEl.innerHTML = `<div>${text}</div>`
    const textNode = editorEl.firstChild!.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  function fireInput(editorEl: HTMLElement): void {
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function fireKey(editorEl: HTMLElement, key: string): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    editorEl.dispatchEvent(e)
    return e
  }

  // Regression: attachAtAutocomplete's own dispose() — removing the AT_TRIGGER_EVENT
  // listener plus any open dropdown's document/element listeners — was never
  // invoked or asserted on anywhere in this file. This is exactly the leak
  // class src/modules/lifecycle.ts exists to prevent app-wide, on a widget
  // mounted into every rich-text module.
  describe('dispose()', () => {
    test('closes an already-open dropdown', () => {
      const { editorEl, handle } = setup()
      setBlockText(editorEl, '@')
      fireInput(editorEl)
      expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull()

      handle.dispose()

      expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    })

    test('removes the AT_TRIGGER_EVENT listener — a later @ no longer opens the dropdown', () => {
      const { editorEl, handle } = setup()

      handle.dispose()
      setBlockText(editorEl, '@')
      fireInput(editorEl)

      expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    })

    test('leaves no dangling document-level mousedown listener after a dropdown session', () => {
      const addSpy = vi.spyOn(document, 'addEventListener')
      const removeSpy = vi.spyOn(document, 'removeEventListener')
      const { editorEl, handle } = setup()
      setBlockText(editorEl, '@')
      fireInput(editorEl)

      handle.dispose()

      const adds = addSpy.mock.calls.filter((c) => c[0] === 'mousedown').length
      const removes = removeSpy.mock.calls.filter((c) => c[0] === 'mousedown').length
      expect(removes).toBe(adds)
      addSpy.mockRestore()
      removeSpy.mockRestore()
    })

    test('is idempotent — calling it twice does not throw', () => {
      const { editorEl, handle } = setup()
      setBlockText(editorEl, '@')
      fireInput(editorEl)

      handle.dispose()
      expect(() => handle.dispose()).not.toThrow()
    })
  })

  test('typing @ opens the dropdown listing all people plus the 3 relative-day suggestions and the format-hint item, under group headers', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)

    const dropdown = document.querySelector('.tt-atref-dropdown')
    expect(dropdown).not.toBeNull()
    expect(dropdown!.querySelectorAll('.tt-atref-item')).toHaveLength(6) // 2 people + 3 relative days + 1 format-hint
    expect(dropdown!.querySelectorAll('.tt-atref-group-header')).toHaveLength(2) // People, Dates
  })

  test('relative-day rows show the trigger word so it\'s discoverable ("@hoje · <date>")', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)

    const today = new Date()
    const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    const rows = Array.from(document.querySelectorAll('.tt-atref-item')).map((r) => r.textContent)
    expect(rows).toContain(`@hoje · ${formatDateWithWeekday(todayIso, 'pt-BR')}`)
  })

  test('hovering a row does not replace its DOM node (real-browser click requires mousedown/mouseup on the same element)', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)

    const rowsBefore = Array.from(document.querySelectorAll('.tt-atref-item'))
    rowsBefore[1]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
    const rowsAfter = Array.from(document.querySelectorAll('.tt-atref-item'))

    expect(rowsAfter[0]).toBe(rowsBefore[0])
    expect(rowsAfter[1]).toBe(rowsBefore[1])
    expect(rowsAfter[1]!.classList.contains('selected')).toBe(true)
    expect(rowsAfter[0]!.classList.contains('selected')).toBe(false)
  })

  test('typing after @ filters the list; Enter inserts the chip and removes the typed text', () => {
    const { editorEl, picks } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@A')
    fireInput(editorEl)
    setBlockText(editorEl, '@An')
    fireInput(editorEl)

    const dropdown = document.querySelector('.tt-atref-dropdown')!
    expect(dropdown.querySelectorAll('.tt-atref-item')).toHaveLength(1)

    fireKey(editorEl, 'Enter')

    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip).not.toBeNull()
    expect(chip.getAttribute('contenteditable')).toBe('false')
    expect(chip.dataset.ref).toBe('person:ana-id')
    expect(chip.textContent).toBe('@Ana')
    expect(chip.title).toBe(t('pt-BR', 'editor_ref_hint'))
    // Trailing separator is a non-breaking space (not a plain space): a
    // mention is almost always the last thing on the line, and a plain
    // space there is CSS-collapsed to zero width, leaving Chrome no real
    // caret slot to land on — see the doc comment on atref.ts's commit().
    expect(editorEl.textContent).toBe('@Ana ') // typed "@An" fully replaced, chip + trailing nbsp, nothing left over
    expect(picks).toEqual([{ kind: 'person', id: 'ana-id', name: 'Ana' }])

    // Caret lands after the trailing space, ready for the user to keep typing.
    const sel = window.getSelection()!
    const caretRange = sel.getRangeAt(0)
    expect(caretRange.collapsed).toBe(true)
    const preCaret = document.createRange()
    preCaret.selectNodeContents(editorEl.firstElementChild as HTMLElement)
    preCaret.setEnd(caretRange.startContainer, caretRange.startOffset)
    expect(preCaret.toString()).toBe('@Ana ')
  })

  test('a person note row shows its path muted after the title and inserts @[title](pnote:id)', () => {
    const { editorEl, picks } = setup('en-US', [], {
      personNotes: [{ id: 'pn1', title: 'Career plan', path: 'Mei Chen › Career plan', personId: 'p1', group: 'members' }],
    })
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@career')
    fireInput(editorEl)
    const row = document.querySelector('.tt-atref-item')!
    expect(row.firstChild!.textContent).toBe('Career plan')
    expect(row.querySelector('.tt-atref-path')!.textContent).toBe('Mei Chen › Career plan')

    fireKey(editorEl, 'Enter')
    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.dataset.ref).toBe('pnote:pn1')
    expect(chip.textContent).toBe('@Career plan')
    expect(picks).toEqual([{ kind: 'pnote', id: 'pn1', title: 'Career plan', path: 'Mei Chen › Career plan' }])
  })

  // A chip picked from the list carries its path on hover at once, as one rendered from markdown does: the editor's
  // own refresh never runs for a note-body keystroke, so a tooltip without it stayed the bare hint until a reopen.
  test("a picked note chip's tooltip is the resolver's path, then the hint", () => {
    const resolve: LabelResolver = (target) =>
      target.kind === 'tnote' && target.id === 'tn1' ? { label: 'Q1 kickoff', path: 'Projects › Q1 kickoff' } : null
    const { editorEl } = setup('en-US', [], { teamNotes: [{ id: 'tn1', title: 'Q1 kickoff', path: 'Projects' }] }, resolve)
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@q1')
    fireInput(editorEl)
    fireKey(editorEl, 'Enter')
    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.dataset.ref).toBe('tnote:tn1')
    expect(chip.title).toBe(`Projects › Q1 kickoff
${t('en-US', 'editor_ref_hint')}`)
  })

  test('the Team notes row is the title only and inserts tnote:main', () => {
    const { editorEl } = setup('en-US', [], { teamNotes: [{ id: 'main', title: 'Team notes', path: '' }] })
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@team')
    fireInput(editorEl)
    const row = document.querySelector('.tt-atref-item')!
    expect(row.querySelector('.tt-atref-path')).toBeNull()
    expect(row.textContent).toBe('Team notes')
    fireKey(editorEl, 'Enter')
    expect((editorEl.querySelector('a.ref') as HTMLAnchorElement).dataset.ref).toBe('tnote:main')
  })

  test('a dropdown left open when the editor goes read-only inserts no chip on Enter', () => {
    const { editorEl, picks } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@An')
    fireInput(editorEl)
    editorEl.setAttribute('contenteditable', 'false') // what setEditorsReadOnly(true) does

    fireKey(editorEl, 'Enter')

    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    expect(editorEl.querySelector('a.ref')).toBeNull()
    expect(editorEl.textContent).toBe('@An')
    expect(picks).toEqual([])
  })

  test('an email address (no matches) does not trap Enter: the dropdown closes and Enter reaches the editor', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, 'john@')
    fireInput(editorEl)
    setBlockText(editorEl, 'john@acme.com')
    fireInput(editorEl)
    expect(document.querySelectorAll('.tt-atref-item')).toHaveLength(0)

    const e = fireKey(editorEl, 'Enter')

    expect(e.defaultPrevented).toBe(false)
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
  })

  test('with zero matches, arrows are not swallowed and the dropdown stays (it may refill as typing goes on)', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@zzz')
    fireInput(editorEl)
    expect(document.querySelectorAll('.tt-atref-item')).toHaveLength(0)

    expect(fireKey(editorEl, 'ArrowDown').defaultPrevented).toBe(false)
    expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull()
  })

  test('Escape cancels and leaves the literal @text as typed', () => {
    const { editorEl, picks } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@An')
    fireInput(editorEl)

    fireKey(editorEl, 'Escape')

    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    expect(editorEl.querySelector('a.ref')).toBeNull()
    expect(editorEl.textContent).toBe('@An')
    expect(picks).toEqual([])
  })

  test('Escape that closes the dropdown does not propagate to document (would close a modal underneath)', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@An')
    fireInput(editorEl)
    expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull()

    const docSpy = vi.fn()
    document.addEventListener('keydown', docSpy)
    try {
      fireKey(editorEl, 'Escape')
      expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
      expect(docSpy).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', docSpy)
    }
  })

  test('a complete date typed after @ offers a "go to day" item and inserts a day chip', () => {
    const { editorEl, picks } = setup('pt-BR')
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@02/07/2026')
    fireInput(editorEl)

    const dropdown = document.querySelector('.tt-atref-dropdown')!
    expect(dropdown.textContent).toContain('02/07/2026')

    fireKey(editorEl, 'Enter')

    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.dataset.ref).toBe('day:2026-07-02')
    expect(chip.textContent).toBe('@Qui, 02/07/2026')
    expect(picks).toEqual([{ kind: 'day', date: '2026-07-02' }])
  })

  test('group headers are icon-prefixed', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)

    const headers = Array.from(document.querySelectorAll('.tt-atref-group-header'))
    expect(headers[0]!.querySelector('.tt-kind-person')).not.toBeNull() // People
    expect(headers[1]!.querySelector('.tt-kind-daily')).not.toBeNull() // Dates
  })

  test('the format-hint item (today+2, no relative word) is a real, selectable item that inserts a normal day chip', () => {
    const { editorEl, picks } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)

    const dayRows = Array.from(document.querySelectorAll('.tt-atref-item')).filter((r) => !r.textContent?.startsWith('@'))
    const hintRow = dayRows[dayRows.length - 1]! // last of the 4 date rows: hoje/ontem/amanhã then the hint
    const d = new Date(); d.setDate(d.getDate() + 2)
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    // No relativeWord -> plain "go to day" phrasing (same as any typed-exact-date match), which
    // doubles as a worked example of the dd/mm/yyyy format since the date itself is shown that way.
    expect(hintRow.textContent).toBe(t('pt-BR', 'atref_goto_day', { date: formatDateWithWeekday(iso, 'pt-BR') }))

    hintRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.dataset.ref).toBe(`day:${iso}`)
    expect(picks).toEqual([{ kind: 'day', date: iso }])
  })

  test('deleting back past the @ closes the dropdown', () => {
    const { editorEl } = setup()
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull()

    setBlockText(editorEl, 'hello')
    fireInput(editorEl)

    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
  })

  test('person name with brackets and parens is sanitized in chip textContent', () => {
    const { editorEl, picks } = setup('pt-BR', [
      { id: 'ana-id', title: 'Ana [Sales] (RH)' },
    ])
    setBlockText(editorEl, '@')
    fireInput(editorEl)
    setBlockText(editorEl, '@Ana')
    fireInput(editorEl)

    const dropdown = document.querySelector('.tt-atref-dropdown')!
    expect(dropdown.querySelectorAll('.tt-atref-item')).toHaveLength(1)

    fireKey(editorEl, 'Enter')

    const chip = editorEl.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.dataset.ref).toBe('person:ana-id')
    expect(chip.textContent).toBe('@Ana Sales RH')
    expect(picks).toEqual([{ kind: 'person', id: 'ana-id', name: 'Ana [Sales] (RH)' }])
  })

  test('stress: 300 open/close cycles leave no accumulated document listeners or stray dropdown DOM nodes', () => {
    const { editorEl } = setup()
    const addSpy = vi.spyOn(document, 'addEventListener')
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    const netDocumentListeners = (): number => addSpy.mock.calls.length - removeSpy.mock.calls.length

    for (let i = 0; i < 300; i++) {
      setBlockText(editorEl, '@')
      fireInput(editorEl) // open()
      setBlockText(editorEl, '@An')
      fireInput(editorEl)
      fireKey(editorEl, 'Escape') // close()
      expect(document.querySelectorAll('.tt-atref-dropdown'), `stray dropdown at cycle ${i}`).toHaveLength(0)
      expect(netDocumentListeners(), `leaked document listener at cycle ${i}`).toBe(0)
    }

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })
})

describe('makeRefClickHandler', () => {
  function fakePM(): PaneManager & { calls: { idx: 0 | 1; loc: Loc; secondary?: boolean }[] } {
    const calls: { idx: 0 | 1; loc: Loc; secondary?: boolean }[] = []
    return {
      calls,
      openInPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc }) },
      openBothPanes: () => {},
      openInFocused: () => { throw new Error('onRefClick must navigate the editor\'s own pane via openInPane, not openInFocused') },
      openInSecondaryPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc, secondary: true }); return idx === 0 ? 1 : 0 },
      toggleSplit: () => {},
      renderAll: () => {},
      registerModule: () => {},
      setSplitSpaceConstrained: () => {},
      dispose: () => {},
    }
  }

  function setupStore(): Store {
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [{ id: 'stk-1', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
      members: [{ id: 'mem-1', name: 'Bruno', role: '', parentId: null, order: 0, notes: '' }],
      actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    return createStore(doc)
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('person found in stakeholders -> openInPane (editor\'s own pane) with the resolved group', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'stk-1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } } }])
  })

  test('person found in members -> openInPane (editor\'s own pane) with the resolved group', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'mem-1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'mem-1', group: 'members' } } }])
  })

  test('person not found -> silently does not navigate (no toast — matches the other 3 kinds\' dangling-ref behavior)', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'missing' }, { secondary: false })

    expect(pm.calls).toEqual([])
    expect(document.querySelector('.tt-toast')).toBeNull()
  })

  test('pnote opens its owner at that note; tnote opens the team notes (main = no noteId); a dangling pnote does nothing', () => {
    const store = setupStore()
    store.update((d) => { d.teams[0]!.members[0]!.notePages = [{ id: 'pn1', kind: 'note', title: 'Plan', parentId: null, body: '', order: 0 }] })
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'pnote', id: 'pn1' }, { secondary: false })
    handler({ kind: 'pnote', id: 'gone' }, { secondary: false })
    handler({ kind: 'tnote', id: 'n1' }, { secondary: false })
    handler({ kind: 'tnote', id: 'main' }, { secondary: false })

    expect(pm.calls.map((c) => c.loc.ref)).toEqual([
      { kind: 'person', personId: 'mem-1', group: 'members', noteId: 'pn1' },
      { kind: 'general', noteId: 'n1' },
      { kind: 'general' },
    ])
  })

  test('pnote of a stakeholder opens the owner in the stakeholders group with noteId', () => {
    const store = setupStore()
    store.update((d) => { d.teams[0]!.stakeholders[0]!.notePages = [{ id: 'pn9', kind: 'note', title: 'Plan', parentId: null, body: '', order: 0 }] })
    const pm = fakePM()
    makeRefClickHandler(store, pm, 1, 'pt-BR', 'T1')({ kind: 'pnote', id: 'pn9' }, { secondary: false })
    expect(pm.calls).toEqual([{ idx: 1, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders', noteId: 'pn9' } } }])
  })

  test('day -> openInPane with the daily note Loc for the team parameter', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'day', date: '2026-07-02' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } } }])
  })

  test('navigates the editor\'s own pane (1), not whichever pane currently has focus', () => {
    // Regression test: onRefClick fires while the click is still bubbling up
    // from the <a class="ref"> chip, *before* the outer .tt-pane div's own
    // click handler updates store.doc.nav.focusedPane. A handler that used
    // pm.openInFocused() instead of pm.openInPane(paneIdx, ...) would target
    // whatever pane was focused *before* this click, not the pane the chip
    // actually lives in.
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 1, 'pt-BR', 'T1')

    handler({ kind: 'day', date: '2026-07-02' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 1, loc: { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } } }])
  })

  test('two teams: chip from team A is resolved against team A even when nav.activeTeamId = team B', () => {
    // Regression test: ref clicks must use the owning team (passed as a parameter),
    // not the currently active team (store.doc.nav.activeTeamId). If the user has
    // team B open but clicks a person chip from team A (e.g., copied across modules
    // or lingering from earlier edits), we should navigate to that person within team A.
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [{ id: 'alice-t1', name: 'Alice', role: '', parentId: null, order: 0, notes: '' }],
      members: [],
      actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
    doc.teams.push({
      id: 'T2', name: 'Team 2', emoji: '🎯',
      stakeholders: [{ id: 'alice-t2', name: 'Alice', role: '', parentId: null, order: 0, notes: '' }],
      members: [],
      actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T2' // user is viewing team B
    const store = createStore(doc)
    const pm = fakePM()

    // Handler for team A (the module this chip lives in)
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    // Click a person chip referencing team A's Alice
    handler({ kind: 'person', id: 'alice-t1' }, { secondary: false })

    // Should resolve against team A, finding alice-t1 in stakeholders
    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'alice-t1', group: 'stakeholders' } } }])
  })

  function setupStoreWithItems(): Store {
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [], members: [],
      actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [{ id: 'm1', date: '2026-08-01', title: 'Ship v2', done: false, followup: '' }],
      risks: [{ id: 'r1', title: 'Vendor delay', chance: 1, impact: 1, plan: 'accept', followup: '', order: 0, closed: false }],
      dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    return createStore(doc)
  }

  test('action -> openInPane on the actions board with the item id', () => {
    const store = setupStoreWithItems()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'action', id: 'a1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'actions', itemId: 'a1' } } }])
  })

  test('milestone -> openInPane on the milestones board with the item id', () => {
    const store = setupStoreWithItems()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'milestone', id: 'm1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'milestones', itemId: 'm1' } } }])
  })

  test('risk -> openInPane on the risks board with the item id', () => {
    const store = setupStoreWithItems()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'risk', id: 'r1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'risks', itemId: 'r1' } } }])
  })

  test('action/milestone/risk not found -> still opens the board, no throw', () => {
    const store = setupStoreWithItems()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    expect(() => handler({ kind: 'action', id: 'missing' }, { secondary: false })).not.toThrow()
    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'actions', itemId: 'missing' } } }])
  })

  test('prefs.openRefsInSecondaryPane = true routes a plain click through openInSecondaryPane', () => {
    const store = setupStore()
    store.update((d) => { d.prefs.openRefsInSecondaryPane = true })
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'stk-1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } }, secondary: true }])
  })

  test('prefs.openRefsInSecondaryPane = false + opts.secondary = true still routes through openInSecondaryPane', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'stk-1' }, { secondary: true })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } }, secondary: true }])
  })

  test('prefs off + no modifier -> openInPane (unchanged default)', () => {
    const store = setupStore()
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'person', id: 'stk-1' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'stk-1', group: 'stakeholders' } } }])
  })

  test('day target respects the OR-routing too', () => {
    const store = setupStore()
    store.update((d) => { d.prefs.openRefsInSecondaryPane = true })
    const pm = fakePM()
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')

    handler({ kind: 'day', date: '2026-07-02' }, { secondary: false })

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } }, secondary: true }])
  })
})

describe('makeRefClickHandler - card highlight (real pane, mirrors search-ui.ts commit())', () => {
  const originalRAF = window.requestAnimationFrame
  const originalScrollIntoView = Element.prototype.scrollIntoView

  afterEach(() => {
    document.body.innerHTML = ''
    window.requestAnimationFrame = originalRAF
    Element.prototype.scrollIntoView = originalScrollIntoView
  })

  test('clicking an @-mention action-item chip flashes the target card, same as a search-result click', () => {
    stubMatchMedia()
    Element.prototype.scrollIntoView = () => {}
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [], members: [],
      actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [], risks: [], dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    const store = createStore(doc)
    const shell: Shell = createShell('pt-BR')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('actions', renderActionItems)

    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')
    handler({ kind: 'action', id: 'a1' }, { secondary: false })

    if (!raf) throw new Error('ref click handler did not schedule a requestAnimationFrame callback')
    ;(raf as FrameRequestCallback)(0)

    const card = document.querySelector('[data-item-id="a1"]')
    expect(card).not.toBeNull()
    expect(card!.classList.contains('tt-search-target-flash')).toBe(true)
  })

  test('when routed to the secondary pane, the highlight flash targets that pane\'s body, not the click\'s own pane', () => {
    stubMatchMedia()
    Element.prototype.scrollIntoView = () => {}
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [], members: [],
      actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [], risks: [], dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    const store = createStore(doc)
    const shell: Shell = createShell('pt-BR')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('actions', renderActionItems)
    pm.registerModule('daily', () => {})

    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    // Click originates in pane 0 (the daily notes editor); secondary routing
    // must open the action item in pane 1 and flash *that* pane's card.
    const handler = makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')
    handler({ kind: 'action', id: 'a1' }, { secondary: true })

    if (!raf) throw new Error('ref click handler did not schedule a requestAnimationFrame callback')
    ;(raf as FrameRequestCallback)(0)

    const paneBodies = document.querySelectorAll('.tt-pane-body')
    const cardInPane1 = paneBodies[1]!.querySelector('[data-item-id="a1"]')
    expect(cardInPane1).not.toBeNull()
    expect(cardInPane1!.classList.contains('tt-search-target-flash')).toBe(true)
  })

  test('when the other pane already shows the target module, the item is revealed there, not in the click\'s own pane', () => {
    stubMatchMedia()
    Element.prototype.scrollIntoView = () => {}
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [], members: [],
      actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [], risks: [], dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    const store = createStore(doc)
    const shell: Shell = createShell('pt-BR')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('actions', renderActionItems)
    pm.registerModule('daily', () => {})

    // Actions in pane 1, daily notes in pane 0, focus back on pane 0.
    pm.openInSecondaryPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-08-04' } })
    expect(store.doc.nav.focusedPane).toBe(0)

    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    makeRefClickHandler(store, pm, 0, 'pt-BR', 'T1')({ kind: 'action', id: 'a1' }, { secondary: false })

    expect(store.doc.nav.focusedPane).toBe(1) // the "already open" focus hop
    if (!raf) throw new Error('ref click handler did not schedule a requestAnimationFrame callback')
    ;(raf as FrameRequestCallback)(0)

    const card = document.querySelectorAll('.tt-pane-body')[1]!.querySelector('[data-item-id="a1"]')
    expect(card).not.toBeNull()
    expect(card!.classList.contains('tt-search-target-flash')).toBe(true)
  })
})

describe('navigateToLoc', () => {
  function fakePM(): PaneManager & { calls: { idx: 0 | 1; loc: Loc; secondary?: boolean }[] } {
    const calls: { idx: 0 | 1; loc: Loc; secondary?: boolean }[] = []
    return {
      calls,
      openInPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc }) },
      openBothPanes: () => {},
      openInFocused: () => { throw new Error('navigateToLoc must use openInPane, not openInFocused') },
      openInSecondaryPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc, secondary: true }); return idx === 0 ? 1 : 0 },
      toggleSplit: () => {},
      renderAll: () => {},
      registerModule: () => {},
      setSplitSpaceConstrained: () => {},
      dispose: () => {},
    }
  }

  function setupStore(): Store {
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({ id: 'T1', name: 'Team 1', emoji: '🚀', stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {} })
    return createStore(doc)
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  test('plain navigation -> openInPane on the same pane', () => {
    const store = setupStore()
    const pm = fakePM()
    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members' } }, { secondary: false })
    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members' } } }])
  })

  test('opts.secondary -> openInSecondaryPane', () => {
    const store = setupStore()
    const pm = fakePM()
    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-08-04' } }, { secondary: true })
    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'daily', date: '2026-08-04' } }, secondary: true }])
  })

  test('prefs.openRefsInSecondaryPane routes even without the modifier', () => {
    const store = setupStore()
    store.update((d) => { d.prefs.openRefsInSecondaryPane = true })
    const pm = fakePM()
    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'general' } }, { secondary: false })
    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'general' } }, secondary: true }])
  })

  test('actions/milestones/risks target -> schedules highlight; day/person/general do not', () => {
    const store = setupStore()
    const pm = fakePM()
    let raf: FrameRequestCallback | null = null
    const originalRAF = window.requestAnimationFrame
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-08-04' } }, { secondary: false })
    expect(raf).toBeNull()

    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'actions', itemId: 'a1' } }, { secondary: false })
    expect(raf).not.toBeNull()

    window.requestAnimationFrame = originalRAF
  })

  test('opts.focusItemId makes a stakeholders/members target schedule + apply the highlight to the landed pane', () => {
    const store = setupStore()
    const pm = fakePM()
    const originalRAF = window.requestAnimationFrame
    const originalScrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {}
    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    const paneBody = document.createElement('div')
    paneBody.className = 'tt-pane-body'
    paneBody.appendChild(Object.assign(document.createElement('div'), { className: 'tt-org-box' })).setAttribute('data-item-id', 'p1')
    document.body.appendChild(paneBody)

    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'members' } }, { secondary: false, focusItemId: 'p1' })
    expect(raf).not.toBeNull()
    ;(raf as unknown as FrameRequestCallback)(0)

    expect(paneBody.querySelector('[data-item-id="p1"]')!.classList.contains('tt-search-target-flash')).toBe(true)

    window.requestAnimationFrame = originalRAF
    Element.prototype.scrollIntoView = originalScrollIntoView
  })

  test('without opts.focusItemId a stakeholders/members target schedules no highlight', () => {
    const store = setupStore()
    const pm = fakePM()
    const originalRAF = window.requestAnimationFrame
    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    navigateToLoc(store, pm, 0, { teamId: 'T1', ref: { kind: 'members' } }, { secondary: false })
    expect(raf).toBeNull()

    window.requestAnimationFrame = originalRAF
  })
})

describe('makeRefLabelResolver', () => {
  function setupStore(): Store {
    const doc = createEmptyDocument('pt-BR')
    doc.teams.push({
      id: 'T1', name: 'Team 1', emoji: '🚀',
      stakeholders: [{ id: 's1', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
      members: [],
      actionItems: [{ id: 'a1', summary: 'Fix bug', notes: '', status: 'todo', dueDate: null, assignee: '', color: 'ledger', order: 0 }],
      milestones: [{ id: 'm1', date: '2026-08-01', title: 'Ship v2', done: false, followup: '' }],
      risks: [{ id: 'r1', title: 'Vendor delay', chance: 1, impact: 1, plan: 'accept', followup: '', order: 0, closed: false }],
      dailyNotes: {},
    })
    doc.nav.activeTeamId = 'T1'
    return createStore(doc)
  }

  test('resolves the current name/title for each kind', () => {
    const resolve = makeRefLabelResolver(setupStore(), 'T1')
    expect(resolve({ kind: 'person', id: 's1' })).toEqual({ label: 'Carla' })
    expect(resolve({ kind: 'action', id: 'a1' })).toEqual({ label: 'Fix bug' })
    expect(resolve({ kind: 'milestone', id: 'm1' })).toEqual({ label: 'Ship v2' })
    expect(resolve({ kind: 'risk', id: 'r1' })).toEqual({ label: 'Vendor delay' })
  })

  test('resolves day to the formatted date in the store\'s current locale', () => {
    const resolve = makeRefLabelResolver(setupStore(), 'T1')
    expect(resolve({ kind: 'day', date: '2026-07-02' })).toEqual({ label: formatDateWithWeekday('2026-07-02', 'pt-BR') })
  })

  test('returns null for an id that no longer exists', () => {
    const resolve = makeRefLabelResolver(setupStore(), 'T1')
    expect(resolve({ kind: 'action', id: 'missing' })).toBeNull()
  })

  test('renaming an item changes what the resolver returns on the next call (live, not cached)', () => {
    const store = setupStore()
    const resolve = makeRefLabelResolver(store, 'T1')
    expect(resolve({ kind: 'action', id: 'a1' })).toEqual({ label: 'Fix bug' })
    store.update((d) => { d.teams[0]!.actionItems[0]!.summary = 'Fix login bug' })
    expect(resolve({ kind: 'action', id: 'a1' })).toEqual({ label: 'Fix login bug' })
  })

  test('resolves a person note (path: the owner) and a team note (path: its folders), stopping at a cyclic parent', () => {
    const store = setupStore()
    store.update((d) => {
      const tm = d.teams[0]!
      tm.stakeholders[0]!.notePages = [{ id: 'pn1', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }]
      tm.noteTree = [
        { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
        { id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: 'f1', order: 0, body: '' },
        { id: 'c1', kind: 'note', title: 'Loop', parentId: 'c2', order: 0, body: '' },
        { id: 'c2', kind: 'folder', title: 'Loop folder', parentId: 'c1', order: 0, body: '' },
      ]
    })
    const resolve = makeRefLabelResolver(store, 'T1')
    expect(resolve({ kind: 'pnote', id: 'pn1' })).toEqual({ label: 'Career plan', path: 'Carla › Career plan' })
    expect(resolve({ kind: 'tnote', id: 'n1' })).toEqual({ label: 'Q1 kickoff', path: 'Projects › Q1 kickoff' })
    expect(resolve({ kind: 'tnote', id: 'main' })).toEqual({ label: t('pt-BR', 'notes_team_main') })
    // c1 and c2 parent each other, so the list shows both at top level: the hover path says the same.
    expect(resolve({ kind: 'tnote', id: 'c1' })).toEqual({ label: 'Loop', path: 'Loop' })
    expect(resolve({ kind: 'pnote', id: 'gone' })).toBeNull()
    expect(resolve({ kind: 'tnote', id: 'gone' })).toBeNull()
  })

  test('a person note in a folder hovers with the folder chain; a person folder resolves to nothing', () => {
    const store = setupStore()
    store.update((d) => {
      d.teams[0]!.stakeholders[0]!.notePages = [
        { id: 'pf', kind: 'folder', title: '1:1 prep', parentId: null, body: '', order: 0 },
        { id: 'pq', kind: 'note', title: 'Q1', parentId: 'pf', body: '', order: 0 },
      ]
    })
    const resolve = makeRefLabelResolver(store, 'T1')
    expect(resolve({ kind: 'pnote', id: 'pq' })).toEqual({ label: 'Q1', path: 'Carla › 1:1 prep › Q1' })
    expect(resolve({ kind: 'pnote', id: 'pf' })).toBeNull()
  })
})

import {
  renderPeopleTree,
  childrenOf,
  isDescendant,
  computeDropPosition,
  moveInTree,
  moveToRoot,
  moveAmongSiblings,
  deletePerson,
} from '../src/modules/people-tree'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { unlinkRefsInTeam } from '../src/core/refs'
import { todayIso } from '../src/core/i18n'
import { addDaysIso } from '../src/core/date'
import { disposeContainer } from '../src/modules/lifecycle'
import { createSearchIndex } from '../src/core/search'
import { closeAnyContextMenu } from '../src/ui/context-menu'
import { NEW_ITEM_EVENT } from '../src/ui/panes'
import type { PaneManager, ModuleCtx } from '../src/ui/panes'
import type { Loc, Person, Team } from '../src/core/types'

function fakePM(): PaneManager & { calls: { idx: 0 | 1; loc: Loc }[] } {
  const calls: { idx: 0 | 1; loc: Loc }[] = []
  return {
    calls,
    openInPane: (idx: 0 | 1, loc: Loc) => { calls.push({ idx, loc }) },
    openBothPanes: () => {},
    openInFocused: (loc: Loc) => { calls.push({ idx: 0, loc }) },
    openInSecondaryPane: () => 0,
    toggleSplit: () => {},
    renderAll: () => {},
    registerModule: () => {},
    setSplitSpaceConstrained: () => {},
    dispose: () => {},
  }
}

function person(overrides: Partial<Person>): Person {
  return { id: 'p', name: 'Name', role: '', parentId: null, order: 0, notes: '', ...overrides }
}

function makeTeam(overrides: Partial<Team> = {}): Team {
  return {
    id: 'T1', name: 'Team 1', emoji: '🚀',
    stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
    ...overrides,
  }
}

function setup(team: Team, group: 'stakeholders' | 'members' = 'members'): { container: HTMLElement; store: Store; pm: ReturnType<typeof fakePM>; loc: Loc } {
  const doc = createEmptyDocument('en-US')
  doc.teams.push(team)
  doc.nav.activeTeamId = team.id
  const store = createStore(doc)
  const pm = fakePM()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const loc: Loc = { teamId: team.id, ref: { kind: group } }
  return { container, store, pm, loc }
}

function render(container: HTMLElement, loc: Loc, store: Store, pm: PaneManager, group: 'stakeholders' | 'members', paneIdx: 0 | 1 = 0): void {
  const searchIndex = createSearchIndex(() => store.doc, () => store.rev)
  const ctx: ModuleCtx = { store, pm, paneIdx, locale: 'en-US', searchIndex, saveStatus: { requestPillAction: () => {}, subscribeSaveState: () => () => {} } }
  renderPeopleTree(group)(container, loc, ctx)
}

function clickByTitleOrText(root: ParentNode, text: string): void {
  const btn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent === text || b.title === text)
  if (!btn) throw new Error(`button "${text}" not found`)
  btn.click()
}

function boxes(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.tt-org-box'))
}

function menuLabels(): string[] {
  return Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.textContent ?? '')
}

/** Right-clicks `box` and picks `label` from the context menu it opens. */
function chooseFromMenu(box: HTMLElement, label: string): void {
  box.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  const item = Array.from(document.querySelectorAll<HTMLElement>('.tt-context-menu-item')).find((b) => b.textContent === label)
  if (!item) throw new Error(`menu item "${label}" not found`)
  item.click()
}

afterEach(() => {
  closeAnyContextMenu()
  document.body.innerHTML = ''
})

describe('pure helpers', () => {
  test('childrenOf returns roots sorted by order', () => {
    const people = [
      person({ id: 'b', order: 1 }),
      person({ id: 'a', order: 0 }),
      person({ id: 'c', order: 2, parentId: 'a' }),
    ]
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['a', 'b'])
    expect(childrenOf(people, 'a').map((p) => p.id)).toEqual(['c'])
  })

  test('isDescendant: a node is its own descendant (self) and detects nested descendants', () => {
    const people = [
      person({ id: 'a', parentId: null }),
      person({ id: 'b', parentId: 'a' }),
      person({ id: 'c', parentId: 'b' }),
      person({ id: 'x', parentId: null }),
    ]
    expect(isDescendant(people, 'a', 'a')).toBe(true)
    expect(isDescendant(people, 'c', 'a')).toBe(true)
    expect(isDescendant(people, 'b', 'c')).toBe(false)
    expect(isDescendant(people, 'x', 'a')).toBe(false)
  })

  test('computeDropPosition: top quarter is before, bottom quarter is after, middle half is child', () => {
    expect(computeDropPosition(0, 100)).toBe('before')
    expect(computeDropPosition(24, 100)).toBe('before')
    expect(computeDropPosition(25, 100)).toBe('child')
    expect(computeDropPosition(50, 100)).toBe('child')
    expect(computeDropPosition(75, 100)).toBe('child')
    expect(computeDropPosition(76, 100)).toBe('after')
    expect(computeDropPosition(100, 100)).toBe('after')
  })

  test('computeDropPosition: degenerates to child for a zero/negative height row', () => {
    expect(computeDropPosition(0, 0)).toBe('child')
    expect(computeDropPosition(5, -1)).toBe('child')
  })

  test('moveAmongSiblings: swaps with the neighbour inside one parent only, renumbering; no-ops at the ends', () => {
    const people = [
      person({ id: 'r', parentId: null, order: 0 }),
      person({ id: 'a', parentId: 'r', order: 0 }),
      person({ id: 'b', parentId: 'r', order: 1 }),
      person({ id: 'c', parentId: 'r', order: 2 }),
      person({ id: 'x', parentId: null, order: 1 }),
    ]
    moveAmongSiblings(people, 'c', -1)
    expect(childrenOf(people, 'r').map((p) => [p.id, p.order])).toEqual([['a', 0], ['c', 1], ['b', 2]])
    moveAmongSiblings(people, 'a', -1)
    moveAmongSiblings(people, 'b', 1)
    moveAmongSiblings(people, 'nope', 1)
    expect(childrenOf(people, 'r').map((p) => p.id)).toEqual(['a', 'c', 'b'])
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['r', 'x'])
  })

  test('moveToRoot: promotes a nested person to the end of the root list, renumbering both groups', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'b', parentId: null, order: 1 }),
      person({ id: 'c', parentId: 'a', order: 0 }),
      person({ id: 'd', parentId: 'a', order: 1 }),
    ]
    moveToRoot(people, 'c')
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(childrenOf(people, 'a').map((p) => p.id)).toEqual(['d'])
    expect(childrenOf(people, 'a').map((p) => p.order)).toEqual([0])
  })

  test('moveToRoot: no-ops for a person already at the root and for unknown ids', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'b', parentId: null, order: 1 }),
    ]
    moveToRoot(people, 'a')
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['a', 'b'])
    moveToRoot(people, 'nope')
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['a', 'b'])
  })

  test('moveInTree: reparents as a child and appends at the end, renumbering both groups', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'b', parentId: null, order: 1 }),
      person({ id: 'c', parentId: 'a', order: 0 }),
    ]
    moveInTree(people, 'b', 'a', 'child')
    expect(people.find((p) => p.id === 'b')!.parentId).toBe('a')
    expect(childrenOf(people, 'a').map((p) => p.id)).toEqual(['c', 'b'])
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['a'])
  })

  test('moveInTree: reorders as a sibling before/after the target', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'b', parentId: null, order: 1 }),
      person({ id: 'c', parentId: null, order: 2 }),
    ]
    moveInTree(people, 'c', 'a', 'before')
    expect(childrenOf(people, null).map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  test('moveInTree: refuses to drop a node onto itself or onto its own descendant (cycle guard)', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'b', parentId: 'a', order: 0 }),
    ]
    moveInTree(people, 'a', 'a', 'child')
    moveInTree(people, 'a', 'b', 'child') // 'b' is a descendant of 'a' — forbidden
    expect(people.find((p) => p.id === 'a')!.parentId).toBeNull()
    expect(people.find((p) => p.id === 'b')!.parentId).toBe('a')
  })

  test('deletePerson: promotes children into the deleted node\'s slot among its former siblings', () => {
    const people = [
      person({ id: 'a', parentId: null, order: 0 }),
      person({ id: 'mid', parentId: null, order: 1 }),
      person({ id: 'z', parentId: null, order: 2 }),
      person({ id: 'child1', parentId: 'mid', order: 0 }),
      person({ id: 'child2', parentId: 'mid', order: 1 }),
    ]
    const result = deletePerson(people, 'mid')
    expect(result.map((p) => p.id)).not.toContain('mid')
    expect(childrenOf(result, null).map((p) => p.id)).toEqual(['a', 'child1', 'child2', 'z'])
    expect(result.find((p) => p.id === 'child1')!.parentId).toBeNull()
    expect(result.find((p) => p.id === 'child2')!.parentId).toBeNull()
  })

  test('deletePerson: deleting a leaf with no children just removes it', () => {
    const people = [person({ id: 'a', parentId: null, order: 0 }), person({ id: 'b', parentId: null, order: 1 })]
    const result = deletePerson(people, 'a')
    expect(result.map((p) => p.id)).toEqual(['b'])
    expect(result[0]!.order).toBe(0)
  })

  test('deletePerson: deleting an id that does not exist is a no-op', () => {
    const people = [person({ id: 'a' })]
    expect(deletePerson(people, 'nope')).toBe(people)
  })
})

describe('renderPeopleTree', () => {
  test('renders roots sorted by order, with children nested and indented', () => {
    const team = makeTeam({
      members: [
        person({ id: 'b', name: 'Bruno', order: 1 }),
        person({ id: 'a', name: 'Ana', order: 0 }),
        person({ id: 'c', name: 'Carla', parentId: 'a', order: 0 }),
      ],
    })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    const names = boxes(container).map((b) => b.querySelector('.tt-org-name')!.textContent)
    expect(names).toEqual(['Ana', 'Carla', 'Bruno'])

    // Carla is nested inside a's .tt-org-children wrapper.
    const carlaBox = boxes(container).find((b) => b.querySelector('.tt-org-name')!.textContent === 'Carla')!
    expect(carlaBox.closest('.tt-org-children')).not.toBeNull()
  })

  test('renders name and role on separate lines', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', role: 'PM', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    const box = boxes(container)[0]!
    expect(box.querySelector('.tt-org-name')!.textContent).toBe('Ana')
    expect(box.querySelector('.tt-org-role')!.textContent).toBe('PM')
  })

  test('box has a hover hint telling the user to double-click to open notes', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    const box = boxes(container)[0]!
    expect(box.title).toBe('Double-click or Enter to open notes · Right-click or Space for more actions · Ctrl+←/→ to reorder · Ctrl+↑/↓ to change level')
  })

  test('double-click on a box opens person notes via pm.openInPane at the module\'s paneIdx', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members', 1)

    const box = boxes(container)[0]!
    box.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))

    expect(pm.calls).toEqual([{ idx: 1, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'a', group: 'members' } } }])
  })

  describe('keyboard', () => {
    const key = (el: Element, k: string): void => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) }
    function chart(): { container: HTMLElement; pm: ReturnType<typeof setup>['pm']; boxById: (id: string) => HTMLElement } {
      const team = makeTeam({ members: [
        person({ id: 'boss', name: 'Boss', order: 0 }),
        person({ id: 'a', name: 'Ana', parentId: 'boss', order: 0 }),
        person({ id: 'b', name: 'Bia', parentId: 'boss', order: 1 }),
      ] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members')
      return { container, pm, boxById: (id) => container.querySelector<HTMLElement>(`.tt-org-box[data-person-id="${id}"]`)! }
    }

    test('every box is focusable', () => {
      const { boxById } = chart()
      boxById('a').focus()
      expect(document.activeElement).toBe(boxById('a'))
    })

    test('Enter opens the person notes, like a double-click', () => {
      const { boxById, pm } = chart()
      key(boxById('a'), 'Enter')
      expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'a', group: 'members' } } }])
    })

    test('arrows walk the chart: Down to the first report, Right to the next sibling, Left back, Up to the manager', () => {
      const { boxById } = chart()
      const boss = boxById('boss')
      boss.focus()
      key(boss, 'ArrowDown')
      expect(document.activeElement).toBe(boxById('a'))
      key(boxById('a'), 'ArrowRight')
      expect(document.activeElement).toBe(boxById('b'))
      key(boxById('b'), 'ArrowLeft')
      expect(document.activeElement).toBe(boxById('a'))
      key(boxById('a'), 'ArrowUp')
      expect(document.activeElement).toBe(boss)
    })

    test('opening the chart focuses its root, so the arrows work at once', () => {
      const { boxById } = chart()
      expect(document.activeElement).toBe(boxById('boss'))
    })

    test('the pane that is not focused leaves focus where it is', () => {
      const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members', 1)
      expect(document.activeElement).toBe(document.body)
    })

    test('with nothing focused, an arrow key starts the walk at the root', () => {
      const { boxById } = chart()
      ;(document.activeElement as HTMLElement).blur()
      expect(document.activeElement).toBe(document.body)
      key(document.body, 'ArrowDown')
      expect(document.activeElement).toBe(boxById('boss'))
    })

    test('an arrow at the edge of the chart does nothing', () => {
      const { boxById } = chart()
      boxById('boss').focus()
      key(boxById('boss'), 'ArrowUp')
      key(boxById('boss'), 'ArrowLeft')
      expect(document.activeElement).toBe(boxById('boss'))
    })

    test('a key pressed on the box own button is not hijacked', () => {
      const { boxById, pm } = chart()
      key(boxById('a').querySelector('.tt-people-more-btn')!, 'Enter')
      expect(pm.calls).toEqual([])
    })

    test('Space opens the context menu, like a right-click', () => {
      const { boxById } = chart()
      key(boxById('a'), ' ')
      expect(menuLabels()).toEqual(['Open notes', 'Edit person', 'Add report', 'Move later', 'Move up a level', 'Delete person'])
    })

    test('Ctrl+Left/Right reorders among siblings and keeps focus; a plain arrow still just walks', () => {
      const team = makeTeam({ members: [
        person({ id: 'a', name: 'Ana', order: 0 }),
        person({ id: 'b', name: 'Bia', order: 1 }),
      ] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members')
      document.body.appendChild(container)
      const ids = (): string[] => boxes(container).map((b) => b.dataset.personId!)
      const a = boxes(container)[0]!
      a.focus()
      a.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }))
      expect(ids()).toEqual(['b', 'a'])
      expect((document.activeElement as HTMLElement).dataset.personId).toBe('a')
    })

    test('the menu offers Move earlier / Move later only where there is room, and applies them', () => {
      const team = makeTeam({ members: [
        person({ id: 'a', name: 'Ana', order: 0 }),
        person({ id: 'b', name: 'Bia', order: 1 }),
        person({ id: 'c', name: 'Cid', order: 2 }),
      ] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members')
      const box = (id: string): HTMLElement => container.querySelector<HTMLElement>(`.tt-org-box[data-person-id="${id}"]`)!
      box('a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      expect(menuLabels()).toContain('Move later')
      expect(menuLabels()).not.toContain('Move earlier')
      closeAnyContextMenu()
      box('c').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      expect(menuLabels()).toContain('Move earlier')
      expect(menuLabels()).not.toContain('Move later')
      closeAnyContextMenu()
      chooseFromMenu(box('b'), 'Move earlier')
      expect(boxes(container).map((b) => b.dataset.personId)).toEqual(['b', 'a', 'c'])
    })

    test('focus survives the tree rebuild a store change causes', () => {
      const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members')
      document.body.appendChild(container)
      container.querySelector<HTMLElement>('.tt-org-box')!.focus()

      store.update((d) => { d.teams[0]!.members[0]!.role = 'Lead' }, { teamId: 'T1', sections: ['people'] })

      expect((document.activeElement as HTMLElement).dataset.personId).toBe('a')
    })
  })

  test('shows a placeholder when the group is empty', () => {
    const team = makeTeam()
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    expect(container.querySelector('.tt-people-empty')).not.toBeNull()
  })

  // Regression: the empty tree used to render `pane_empty` ("No module open"),
  // which contradicted the pane bar, the "+ Person" button next to it, and the
  // fact that the module was plainly open.
  test('the empty placeholder is group-specific and never says "No module open"', () => {
    for (const [group, expected] of [
      ['members', 'No members yet. Add the first one, then drag people onto each other to build the reporting line.'],
      ['stakeholders', 'No stakeholders yet. Add the people outside the team who care what it ships.'],
    ] as const) {
      const team = makeTeam()
      const { container, store, pm, loc } = setup(team, group)
      render(container, loc, store, pm, group)
      expect(container.querySelector('.tt-people-empty .tt-empty-state-text')!.textContent).toBe(expected)
    }
  })

  test('"+ Person" adds a root person via a modal', () => {
    const team = makeTeam()
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    clickByTitleOrText(container, '+ Person')
    const nameInput = document.querySelector('input[name="tt-person-name"]') as HTMLInputElement
    const roleInput = document.querySelector('input[name="tt-person-role"]') as HTMLInputElement
    nameInput.value = 'Diana'
    nameInput.dispatchEvent(new Event('input'))
    roleInput.value = 'Eng'
    roleInput.dispatchEvent(new Event('input'))
    clickByTitleOrText(document.body, 'Save')

    expect(store.doc.teams[0]!.members).toHaveLength(1)
    const added = store.doc.teams[0]!.members[0]!
    expect(added.name).toBe('Diana')
    expect(added.role).toBe('Eng')
    expect(added.parentId).toBeNull()
    expect(added.order).toBe(0)
    expect(added.notes).toBe('')
  })

  test('add modal requires a name', () => {
    const team = makeTeam()
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    clickByTitleOrText(container, '+ Person')
    clickByTitleOrText(document.body, 'Save')

    expect(document.querySelector('.tt-field-error')?.textContent).toBe('Name is required')
    expect(store.doc.teams[0]!.members).toHaveLength(0)
  })

  test('a box holds no action buttons but ⋯, whose click opens the context menu', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    const box = boxes(container)[0]!
    const buttons = Array.from(box.querySelectorAll('button'))
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-label')).toBe('More actions')

    buttons[0]!.click()
    expect(menuLabels()).toEqual(['Open notes', 'Edit person', 'Add report', 'Delete person'])
    expect(pm.calls).toEqual([])
  })

  test('the menu Add report adds a child under that node', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Add report')
    const nameInput = document.querySelector('input[name="tt-person-name"]') as HTMLInputElement
    nameInput.value = 'Child'
    nameInput.dispatchEvent(new Event('input'))
    clickByTitleOrText(document.body, 'Save')

    const child = store.doc.teams[0]!.members.find((p) => p.name === 'Child')!
    expect(child.parentId).toBe('a')
  })

  test('the menu Edit person edits name/role in place', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', role: 'PM', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Edit person')
    const nameInput = document.querySelector('input[name="tt-person-name"]') as HTMLInputElement
    expect(nameInput.value).toBe('Ana')
    nameInput.value = 'Ana Renamed'
    nameInput.dispatchEvent(new Event('input'))
    clickByTitleOrText(document.body, 'Save')

    expect(store.doc.teams[0]!.members[0]!.name).toBe('Ana Renamed')
    expect(store.doc.teams[0]!.members[0]!.role).toBe('PM')
  })

  test('people-tree edit persists cadence fields', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0, lastOneOnOne: '2026-03-01' })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Edit person')
    // The Default option quotes the members' default from Preferences.
    const every = document.querySelector('select.tt-person-cadence-select') as HTMLSelectElement
    expect(every.options[0]!.textContent).toBe('Default (14 days)')
    every.value = 'custom'
    every.dispatchEvent(new Event('change'))
    ;(document.querySelector('input.tt-person-cadence-days-input') as HTMLInputElement).value = '21'
    const last = document.querySelector('.tt-date-picker-input') as HTMLInputElement
    last.value = ''
    last.dispatchEvent(new Event('blur'))
    clickByTitleOrText(document.body, 'Save')

    const ana = store.doc.teams[0]!.members[0]!
    expect(ana.oneOnOneEveryDays).toBe(21)
    expect('lastOneOnOne' in ana).toBe(false)

    // Back to Default: the field is deleted, not stored as undefined.
    chooseFromMenu(boxes(container)[0]!, 'Edit person')
    const again = document.querySelector('select.tt-person-cadence-select') as HTMLSelectElement
    expect(again.value).toBe('custom')
    again.value = 'default'
    again.dispatchEvent(new Event('change'))
    clickByTitleOrText(document.body, 'Save')
    expect('oneOnOneEveryDays' in store.doc.teams[0]!.members[0]!).toBe(false)
  })

  test('a stakeholder has no default cadence to quote', () => {
    const team = makeTeam({ stakeholders: [person({ id: 's', name: 'Sam', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'stakeholders')
    render(container, loc, store, pm, 'stakeholders')

    chooseFromMenu(boxes(container)[0]!, 'Edit person')
    expect((document.querySelector('select.tt-person-cadence-select') as HTMLSelectElement).options[0]!.textContent).toBe('Default (none)')
  })

  test('the add dialog has no cadence fields', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Add report')
    expect(document.querySelector('.tt-person-cadence-select')).toBeNull()
  })

  test('the menu Delete person deletes at once (no confirm dialog), promoting children', () => {
    const team = makeTeam({
      members: [
        person({ id: 'a', name: 'Ana', order: 0 }),
        person({ id: 'child', name: 'Child', parentId: 'a', order: 0 }),
      ],
    })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Delete person')
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()

    const remaining = store.doc.teams[0]!.members
    expect(remaining.map((p) => p.name)).toEqual(['Child'])
    expect(remaining[0]!.parentId).toBeNull()
    expect(document.querySelector('.tt-toast-action')?.textContent).toBe('Undo')
  })

  test('the menu Open notes opens the person notes', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Open notes')

    expect(pm.calls).toEqual([{ idx: 0, loc: { teamId: 'T1', ref: { kind: 'person', personId: 'a', group: 'members' } } }])
  })

  test('double render into the same container disposes the previous store subscription (no duplicate tree rebuilds/leaks)', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm, loc } = setup(team, 'members')

    render(container, loc, store, pm, 'members')
    container.innerHTML = ''
    render(container, loc, store, pm, 'members')

    expect(() => store.update((d) => { d.teams[0]!.members[0]!.name = 'Ana 2' })).not.toThrow()
    expect(boxes(container)).toHaveLength(1)
    expect(boxes(container)[0]!.querySelector('.tt-org-name')!.textContent).toBe('Ana 2')
  })

  test('a defensive no-op when loc.ref.kind does not match the registered group', () => {
    const team = makeTeam({ stakeholders: [person({ id: 'a', name: 'Ana', order: 0 })] })
    const { container, store, pm } = setup(team, 'stakeholders')
    const wrongLoc: Loc = { teamId: 'T1', ref: { kind: 'members' } }
    render(container, wrongLoc, store, pm, 'stakeholders')
    expect(container.children).toHaveLength(0)
  })

  test('the menu delete unlinks references to the deleted person from another person\'s notes', () => {
    const team = makeTeam({
      members: [
        person({ id: 'a', name: 'Ana', order: 0 }),
        person({ id: 'b', name: 'Bruno', order: 1, notes: 'ping @[Ana](person:a) about this' }),
      ],
    })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    const anaBox = boxes(container).find((b) => b.querySelector('.tt-org-name')!.textContent === 'Ana')!
    chooseFromMenu(anaBox, 'Delete person')

    const remaining = store.doc.teams[0]!.members
    expect(remaining.map((p) => p.name)).toEqual(['Bruno'])
    expect(remaining[0]!.notes).toBe('ping ~Ana~ about this')
  })

  test('the menu delete turns mentions of the person\'s extra notes into ~Title~, and Undo restores them', () => {
    const team = makeTeam({
      members: [
        person({ id: 'a', name: 'Ana', order: 0, notePages: [{ id: 'pn1', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }] }),
      ],
      dailyNotes: { '2026-07-01': 'see @[Career plan](pnote:pn1) today' },
    })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')

    chooseFromMenu(boxes(container)[0]!, 'Delete person')
    expect(store.doc.teams[0]!.dailyNotes['2026-07-01']).toBe('see ~Career plan~ today')

    ;(document.querySelector('.tt-toast-action') as HTMLButtonElement).click()
    expect(store.doc.teams[0]!.members.map((p) => p.name)).toEqual(['Ana'])
    expect(store.doc.teams[0]!.dailyNotes['2026-07-01']).toBe('see @[Career plan](pnote:pn1) today')
  })

  describe('root drop zone', () => {
    function nestedTeam(): Team {
      return makeTeam({
        members: [
          person({ id: 'a', name: 'Ana', parentId: null, order: 0 }),
          person({ id: 'c', name: 'Carla', parentId: 'a', order: 0 }),
        ],
      })
    }

    test('appears when dragging a nested person and promotes them to the top level on drop', () => {
      const { container, store, pm, loc } = setup(nestedTeam(), 'members')
      render(container, loc, store, pm, 'members')

      const zone = container.querySelector<HTMLElement>('.tt-people-root-drop')!
      expect(zone).not.toBeNull()
      expect(zone.classList.contains('active')).toBe(false)

      const carlaBox = boxes(container).find((b) => b.querySelector('.tt-org-name')!.textContent === 'Carla')!
      carlaBox.dispatchEvent(new Event('dragstart', { bubbles: true }))
      expect(zone.classList.contains('active')).toBe(true)

      const over = new Event('dragover', { bubbles: true, cancelable: true })
      zone.dispatchEvent(over)
      expect(over.defaultPrevented).toBe(true)

      zone.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      const members = store.doc.teams[0]!.members
      expect(members.find((p) => p.id === 'c')!.parentId).toBeNull()
      expect(childrenOf(members, null).map((p) => p.id)).toEqual(['a', 'c'])
      expect(zone.classList.contains('active')).toBe(false)
    })

    test('does not appear when dragging a person already at the top level', () => {
      const { container, store, pm, loc } = setup(nestedTeam(), 'members')
      render(container, loc, store, pm, 'members')

      const zone = container.querySelector<HTMLElement>('.tt-people-root-drop')!
      const anaBox = boxes(container).find((b) => b.querySelector('.tt-org-name')!.textContent === 'Ana')!
      anaBox.dispatchEvent(new Event('dragstart', { bubbles: true }))
      expect(zone.classList.contains('active')).toBe(false)
    })
  })
})

describe('person delete undo', () => {
  function mountTeamWithMentionedParent(): { store: Store; teamId: string; container: HTMLElement } {
    const team = makeTeam({
      members: [
        person({ id: 'parent', name: 'Ann', order: 0 }),
        person({ id: 'child1', name: 'Child1', parentId: 'parent', order: 0 }),
        person({ id: 'child2', name: 'Child2', parentId: 'parent', order: 1 }),
        person({ id: 'sib', name: 'Sib', order: 1 }),
      ],
      generalNotes: 'cc @[Ann](person:parent) about this',
    })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    return { store, teamId: team.id, container }
  }

  test('offers an undo toast that restores the deleted person, their reparented children, renumbered siblings, and the unlinked mention', () => {
    const { store, teamId, container } = mountTeamWithMentionedParent()
    const before = structuredClone(store.doc.teams.find((t) => t.id === teamId))

    const parentBox = boxes(container).find((b) => b.querySelector('.tt-org-name')!.textContent === 'Ann')!
    chooseFromMenu(parentBox, 'Delete person')
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()

    const afterDelete = store.doc.teams.find((t) => t.id === teamId)!
    expect(afterDelete.members.map((p) => p.id)).not.toContain('parent')

    const undoBtn = document.querySelector<HTMLButtonElement>('.tt-toast-action')
    expect(undoBtn?.textContent).toBe('Undo')

    undoBtn!.click()

    expect(store.doc.teams.find((t) => t.id === teamId)).toEqual(before)
  })
})

test('deleting a person unlinks every reference to them across the team\'s notes', () => {
  const doc = createEmptyDocument('pt-BR')
  doc.teams.push({
    id: 'T1', name: 'Team 1', emoji: '🚀',
    stakeholders: [{ id: 'carla', name: 'Carla', role: '', parentId: null, order: 0, notes: '' }],
    members: [{ id: 'bruno', name: 'Bruno', role: '', parentId: null, order: 0, notes: 'ping @[Carla](person:carla)' }],
    actionItems: [], milestones: [], risks: [],
    dailyNotes: { '2026-07-01': 'saw @[Carla](person:carla) today' },
  })
  const store = createStore(doc)
  store.update((d) => {
    const tm = d.teams.find((t) => t.id === 'T1')!
    unlinkRefsInTeam(tm, 'person', new Map([['carla', 'Carla']]))
    tm.stakeholders = deletePerson(tm.stakeholders, 'carla')
  })
  const tm = store.doc.teams[0]!
  expect(tm.members[0]!.notes).toBe('ping ~Carla~')
  expect(tm.dailyNotes['2026-07-01']).toBe('saw ~Carla~ today')
  expect(tm.stakeholders).toEqual([])
})

describe('keyboard: restructuring the chart', () => {
  const press = (target: Element, init: KeyboardEventInit): void => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) }
  const chart = (): Team => makeTeam({ members: [
    person({ id: 'boss', name: 'Boss', parentId: null, order: 0 }),
    person({ id: 'x', name: 'X', parentId: 'boss', order: 0 }),
    person({ id: 'y', name: 'Y', parentId: 'boss', order: 1 }),
  ] })
  const box = (container: HTMLElement, id: string): HTMLElement => container.querySelector<HTMLElement>(`.tt-org-box[data-person-id="${id}"]`)!
  const parentOf = (store: Store, id: string): string | null => store.doc.teams[0]!.members.find((p) => p.id === id)!.parentId

  test('Ctrl+Down files a person under the sibling before them, focus following', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'y').focus()
    press(box(container, 'y'), { key: 'ArrowDown', ctrlKey: true })
    expect(parentOf(store, 'y')).toBe('x')
    expect(document.activeElement).toBe(box(container, 'y'))
  })

  test('with no sibling before them there is nobody to file under', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'x').focus()
    press(box(container, 'x'), { key: 'ArrowDown', ctrlKey: true })
    expect(parentOf(store, 'x')).toBe('boss')
  })

  test('Ctrl+Up lifts a person next to their manager, up to the root', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'x').focus()
    press(box(container, 'x'), { key: 'ArrowUp', ctrlKey: true })
    expect(parentOf(store, 'x')).toBeNull()
    expect(document.activeElement).toBe(box(container, 'x'))
    press(box(container, 'x'), { key: 'ArrowUp', ctrlKey: true })
    expect(parentOf(store, 'x')).toBeNull()
  })

  test('the menu offers the same moves, only where they apply', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'y').focus()
    press(box(container, 'y'), { key: ' ' })
    expect(menuLabels()).toEqual(expect.arrayContaining(['Move up a level', 'Move under X']))
    closeAnyContextMenu()
    box(container, 'boss').focus()
    press(box(container, 'boss'), { key: ' ' })
    expect(menuLabels().some((l) => l.startsWith('Move up') || l.startsWith('Move under'))).toBe(false)
    closeAnyContextMenu()
  })

  test('Alt+arrows leave the walk alone', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'x').focus()
    press(box(container, 'x'), { key: 'ArrowUp', altKey: true })
    expect(document.activeElement).toBe(box(container, 'x'))
  })

  test('deleting from the menu lands on a neighbour', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    box(container, 'x').focus()
    press(box(container, 'x'), { key: ' ' })
    Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item')).find((b) => b.textContent === 'Delete person')!.click()
    expect(document.activeElement).toBe(box(container, 'y'))
  })
})

describe('keyboard: faster entry', () => {
  const press = (target: Element, init: KeyboardEventInit): void => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) }
  const chart = (): Team => makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 }), person({ id: 'b', name: 'Bia', order: 1 }), person({ id: 'c', name: 'Cid', order: 2 })] })

  test('Delete on a box deletes the person and lands on a neighbour', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    const box = boxes(container)[1]!
    box.focus()
    press(box, { key: 'Delete' })
    expect(store.doc.teams[0]!.members.map((p) => p.id)).toEqual(['a', 'c'])
    expect((document.activeElement as HTMLElement).dataset.personId).toBe('c')
  })

  test('Home and End reach the ends of the chart', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    boxes(container)[1]!.focus()
    press(document.activeElement!, { key: 'End' })
    expect((document.activeElement as HTMLElement).dataset.personId).toBe('c')
    press(document.activeElement!, { key: 'Home' })
    expect((document.activeElement as HTMLElement).dataset.personId).toBe('a')
  })

  test('the new-item request opens the add-person form', () => {
    const { container, store, pm, loc } = setup(chart())
    render(container, loc, store, pm, 'members')
    container.dispatchEvent(new CustomEvent(NEW_ITEM_EVENT))
    expect(document.querySelector('input[name="tt-person-name"]')).not.toBeNull()
    press(document.activeElement!, { key: 'Escape' })
  })
})

test('the chart is one Tab stop, and the ⋯ button leaves the tab order: Space opens the same menu', () => {
  const { container, store, pm, loc } = setup(makeTeam({ members: [person({ id: 'a', name: 'Ana', order: 0 }), person({ id: 'b', name: 'Bia', order: 1 })] }))
  render(container, loc, store, pm, 'members')
  expect(boxes(container).map((b) => b.tabIndex)).toEqual([0, -1])
  expect((boxes(container)[0]!.querySelector('.tt-people-more-btn') as HTMLElement).tabIndex).toBe(-1)
})

describe('overdue 1:1 mark', () => {
  const mark = (box: HTMLElement): HTMLElement | null => box.querySelector<HTMLElement>('.tt-org-due')

  test('overdue member gets .tt-org-due with "1:1 overdue by 3 days"', () => {
    // Last 1:1 17 days ago on a 14-day cadence: due 3 days ago.
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -17) })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    const m = mark(boxes(container)[0]!)!
    expect(m.getAttribute('role')).toBe('img')
    expect(m.getAttribute('aria-label')).toBe('1:1 overdue by 3 days')
    expect(m.title).toBe('1:1 overdue by 3 days')
  })

  test('one day overdue uses the singular', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -15) })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    expect(mark(boxes(container)[0]!)!.getAttribute('aria-label')).toBe('1:1 overdue by 1 day')
  })

  test('due today and due soon get the brass mark, like the module tab dot; later, never met or no cadence get none', () => {
    const team = makeTeam({
      members: [
        person({ id: 'a', name: 'Ana', order: 0, oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -13) }),
        person({ id: 'b', name: 'Bia', order: 1, oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -14) }),
        person({ id: 'e', name: 'Eva', order: 2, oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -10) }),
        person({ id: 'f', name: 'Fabi', order: 3, oneOnOneEveryDays: 30, lastOneOnOne: addDaysIso(todayIso(), -1) }),
        person({ id: 'c', name: 'Caio', order: 4, oneOnOneEveryDays: 14 }),
        person({ id: 'd', name: 'Duda', order: 5, lastOneOnOne: addDaysIso(todayIso(), -400), oneOnOneEveryDays: null }),
      ],
    })
    const { container, store, pm, loc } = setup(team, 'members')
    store.update((d) => { d.prefs.oneOnOneDefaultDays = 0; d.prefs.dueSoonDays = 7 })
    render(container, loc, store, pm, 'members')
    const [ana, bia, eva, fabi, caio, duda] = boxes(container)
    expect(mark(ana!)!.classList.contains('soon')).toBe(true)
    expect(mark(ana!)!.getAttribute('aria-label')).toBe('1:1 due in 1 day')
    expect(mark(bia!)!.getAttribute('aria-label')).toBe('1:1 due today')
    expect(mark(eva!)!.getAttribute('aria-label')).toBe('1:1 due in 4 days')
    expect(mark(fabi!)).toBeNull() // 29 days out, past the 7-day window
    expect(mark(caio!)).toBeNull()
    expect(mark(duda!)).toBeNull()
  })

  test('an overdue mark is red, not the brass due-soon one', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', oneOnOneEveryDays: 14, lastOneOnOne: addDaysIso(todayIso(), -17) })] })
    const { container, store, pm, loc } = setup(team, 'members')
    render(container, loc, store, pm, 'members')
    expect(mark(boxes(container)[0]!)!.classList.contains('soon')).toBe(false)
  })

  test('prefs change (default cadence) repaints marks', () => {
    const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', lastOneOnOne: addDaysIso(todayIso(), -10) })] })
    const { container, store, pm, loc } = setup(team, 'members')
    store.update((d) => { d.prefs.oneOnOneDefaultDays = 14; d.prefs.dueSoonDays = 0 })
    render(container, loc, store, pm, 'members')
    expect(container.querySelectorAll('.tt-org-due').length).toBe(0)
    store.update((d) => { d.prefs.oneOnOneDefaultDays = 7 }, { sections: ['prefs'] })
    expect(mark(boxes(container)[0]!)!.getAttribute('aria-label')).toBe('1:1 overdue by 3 days')
  })

  test('the mark repaints when the calendar day moves while the chart sits open', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 5, 10, 12))
      const team = makeTeam({ members: [person({ id: 'a', name: 'Ana', oneOnOneEveryDays: 14, lastOneOnOne: '2026-05-27' })] })
      const { container, store, pm, loc } = setup(team, 'members')
      render(container, loc, store, pm, 'members')
      expect(mark(boxes(container)[0]!)!.getAttribute('aria-label')).toBe('1:1 due today')
      vi.setSystemTime(new Date(2026, 5, 11, 12))
      window.dispatchEvent(new Event('focus'))
      expect(mark(boxes(container)[0]!)!.getAttribute('aria-label')).toBe('1:1 overdue by 1 day')
      expect(mark(boxes(container)[0]!)!.classList.contains('soon')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  test('teardown releases the day-change listener', () => {
    const { container, store, pm, loc } = setup(makeTeam({ members: [person({ id: 'a', name: 'Ana' })] }), 'members')
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    try {
      render(container, loc, store, pm, 'members')
      const focusAdds = add.mock.calls.filter(([type]) => type === 'focus')
      expect(focusAdds.length).toBeGreaterThan(0)
      disposeContainer(container)
      for (const [, fn] of focusAdds) expect(remove.mock.calls.some(([type, f]) => type === 'focus' && f === fn)).toBe(true)
    } finally {
      add.mockRestore()
      remove.mockRestore()
    }
  })
})

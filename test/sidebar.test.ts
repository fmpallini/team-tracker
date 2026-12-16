import { mountSidebar, ADD_TEAM_REQUEST_EVENT, type SidebarHandle } from '../src/ui/sidebar'
import { createShell, type Shell } from '../src/ui/shell'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { todayIso } from '../src/core/i18n'
import type { Loc } from '../src/core/types'
import { createPaneManager, type PaneManager } from '../src/ui/panes'
import { renderActionItems } from '../src/modules/action-items'
import { showModal } from '../src/ui/modal'

function fakePM(): PaneManager & { openInFocused: ReturnType<typeof vi.fn<(loc: Loc) => void>> } {
  return {
    openInPane: () => {},
    openBothPanes: () => {},
    openInFocused: vi.fn<(loc: Loc) => void>(),
    openInSecondaryPane: () => 0,
    toggleSplit: () => {},
    renderAll: () => {},
    registerModule: () => {},
    setSplitSpaceConstrained: () => {},
    dispose: () => {},
  }
}

// jsdom does not implement matchMedia; createShell() needs it to watch the
// OS theme preference.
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

// mountSidebar's document-level ADD_TEAM_REQUEST_EVENT listener (and its
// store subscriptions) would otherwise accumulate across every setup() call
// in this file — dispose() (this task) lets the top-level afterEach() below
// tear down each test's sidebar before the next one mounts, so listener
// counts stay exact instead of "at least N" from prior tests' leftovers.
let lastSidebarHandle: SidebarHandle | undefined

function setup(): {
  shell: Shell
  store: Store
  pm: ReturnType<typeof fakePM>
  selectTeam: ReturnType<typeof vi.fn>
  renderPanes: ReturnType<typeof vi.fn>
  sidebar: ReturnType<typeof mountSidebar>
} {
  document.body.innerHTML = ''
  stubMatchMedia()
  const doc = createEmptyDocument('en-US')
  const store = createStore(doc)
  const shell = createShell('en-US')
  document.body.appendChild(shell.root)
  const pm = fakePM()
  const selectTeam = vi.fn((id: string) => {
    store.updateNav((d) => { d.nav.activeTeamId = id })
  })
  const renderPanes = vi.fn()
  const sidebar = mountSidebar(shell, store, pm, { selectTeam, renderPanes })
  lastSidebarHandle = sidebar
  return { shell, store, pm, selectTeam, renderPanes, sidebar }
}

function addTeam(store: Store, name: string, emoji = '🚀'): void {
  store.update((d) => {
    d.teams.push({
      id: name, name, emoji,
      stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
  })
}

function items(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.tt-team-item'))
}

function clickByText(text: string): void {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)
  if (!btn) throw new Error(`button "${text}" not found`)
  btn.click()
}

afterEach(() => {
  lastSidebarHandle?.dispose()
  lastSidebarHandle = undefined
  document.body.innerHTML = ''
})

test('renders teams in array order with number, emoji and name', () => {
  const { store } = setup()
  addTeam(store, 'Alpha', '🅰️')
  addTeam(store, 'Beta', '🅱️')

  const rows = items()
  expect(rows).toHaveLength(2)
  expect(rows[0]!.querySelector('.tt-team-num')?.textContent).toBe('1')
  expect(rows[0]!.querySelector('.tt-team-emoji')?.textContent).toBe('🅰️')
  expect(rows[0]!.querySelector('.tt-team-name')?.textContent).toBe('Alpha')
  expect(rows[1]!.querySelector('.tt-team-num')?.textContent).toBe('2')
})

test('no visible Alt+N badge on any team row; first 9 still get the hover tooltip, 10th does not', () => {
  const { store } = setup()
  for (let i = 1; i <= 10; i++) addTeam(store, `Team ${i}`)

  const rows = items()
  expect(document.querySelectorAll('.tt-team-hotkey')).toHaveLength(0)
  expect(rows[0]!.title).toBe('Shortcut: Alt+number')
  expect(rows[8]!.title).toBe('Shortcut: Alt+number')
  expect(rows[9]!.title).toBe('')
})

test('active team is highlighted based on nav.activeTeamId', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.update((d) => { d.nav.activeTeamId = 'Beta' })

  const rows = items()
  expect(rows[0]!.classList.contains('active')).toBe(false)
  expect(rows[1]!.classList.contains('active')).toBe(true)
})

test('clicking a team calls selectTeam', () => {
  const { store, selectTeam } = setup()
  addTeam(store, 'Alpha')
  items()[0]!.click()
  expect(selectTeam).toHaveBeenCalledWith('Alpha')
})

test('selectTeam via updateNav re-renders the highlight immediately (hotkey path, via store.onMutate)', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.updateNav((d) => { d.nav.activeTeamId = 'Beta' })
  expect(items()[1]!.classList.contains('active')).toBe(true)
})

test('store.replaceDoc (conflict-modal reload path) re-renders the sidebar', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  expect(items()).toHaveLength(1)

  const reloadedDoc = createEmptyDocument('en-US')
  reloadedDoc.teams.push({
    id: 'Beta', name: 'Beta', emoji: '🅱️',
    stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
  })
  reloadedDoc.nav.activeTeamId = 'Beta'
  store.replaceDoc(reloadedDoc)

  const rows = items()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.querySelector('.tt-team-name')?.textContent).toBe('Beta')
  expect(rows[0]!.classList.contains('active')).toBe(true)
})

test('the list is headed "Teams" and the add control is a labelled row, not a bare plus', () => {
  setup()
  expect(document.querySelector('.tt-sidebar-heading')?.textContent).toBe('Teams')
  const add = document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!
  expect(add.textContent).toBe('New team')
  expect(add.title).toBe('New team')
})

test('+ button opens modal that adds a team via crypto.randomUUID', () => {
  const { store } = setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  const emojiInput = document.querySelector('input[name="tt-team-emoji"]') as HTMLInputElement
  nameInput.value = 'Gamma'
  nameInput.dispatchEvent(new Event('input'))
  emojiInput.value = '🐙'
  emojiInput.dispatchEvent(new Event('input'))
  clickByText('Save')

  expect(store.doc.teams).toHaveLength(1)
  expect(store.doc.teams[0]!.name).toBe('Gamma')
  expect(store.doc.teams[0]!.emoji).toBe('🐙')
  expect(store.doc.teams[0]!.id).toMatch(/[0-9a-f-]{36}/)
  expect(store.doc.nav.activeTeamId).toBe(store.doc.teams[0]!.id)
})

// A read-only tab (no cross-tab write lock) refuses the store write; selecting
// the never-created team would point both panes at a team that doesn't exist.
test('+ modal in a read-only store creates nothing and does not select a ghost team', () => {
  const { store, selectTeam } = setup()
  store.setReadOnly(true)
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  ;(document.querySelector('input[name="tt-team-name"]') as HTMLInputElement).value = 'Gamma'
  clickByText('Save')

  expect(store.doc.teams).toHaveLength(0)
  expect(selectTeam).not.toHaveBeenCalled()
  expect(document.querySelector('.tt-modal-overlay')).toBeNull()
})

test('canceling the add-team modal disposes the emoji picker (no leaked listener)', () => {
  setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const emojiInput = document.querySelector<HTMLInputElement>('input[name="tt-team-emoji"]')!
  emojiInput.dispatchEvent(new Event('focus'))
  expect(document.querySelector('.tt-emoji-popup')).not.toBeNull()

  clickByText('Cancel')

  // The picker's own `focus` listener is torn down by dispose(); firing
  // `input` post-dispose must not throw or reopen the popup.
  emojiInput.value = '😀'
  emojiInput.dispatchEvent(new Event('input'))
  expect(document.querySelector('.tt-emoji-popup')).toBeNull()
})

test('a new team is seeded with default names for the urgent/blocked/in-review colors', () => {
  const { store } = setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  nameInput.value = 'Gamma'
  nameInput.dispatchEvent(new Event('input'))
  const emojiInput = document.querySelector('input[name="tt-team-emoji"]') as HTMLInputElement
  emojiInput.value = '🐙'
  emojiInput.dispatchEvent(new Event('input'))
  clickByText('Save')

  expect(store.doc.teams[0]!.actionTagNames).toEqual({
    rust: 'Process', brass: 'People', slate: 'Financial', sage: 'Technical', plum: 'Operations', ledger: 'Legal',
  })
})

test('+ modal requires a name', () => {
  setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  clickByText('Save')
  expect(document.querySelector('.tt-field-error')?.textContent).toBe('Name is required')
  expect(document.querySelectorAll('.tt-modal-overlay')).toHaveLength(1)
})

test('+ modal closes on a backdrop click', () => {
  setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const o = document.querySelector('.tt-modal-overlay')!
  o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  o.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(document.querySelectorAll('.tt-modal-overlay')).toHaveLength(0)
})

test('+ modal allows a blank emoji — no default is silently persisted', () => {
  const { store } = setup()
  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  nameInput.value = 'Gamma'
  nameInput.dispatchEvent(new Event('input'))
  clickByText('Save')

  expect(document.querySelectorAll('.tt-modal-overlay')).toHaveLength(0)
  expect(store.doc.teams).toHaveLength(1)
  expect(store.doc.teams[0]!.emoji).toBe('')
})

test('adding a team while another already exists still auto-selects the new team', () => {
  const { store, selectTeam } = setup()
  addTeam(store, 'Alpha')
  store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })

  document.querySelector<HTMLButtonElement>('.tt-team-add-btn')!.click()
  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  nameInput.value = 'Beta'
  nameInput.dispatchEvent(new Event('input'))
  const emojiInput = document.querySelector('input[name="tt-team-emoji"]') as HTMLInputElement
  emojiInput.value = '🅱️'
  emojiInput.dispatchEvent(new Event('input'))
  clickByText('Save')

  const newTeam = store.doc.teams.find((t) => t.name === 'Beta')!
  expect(selectTeam).toHaveBeenCalledWith(newTeam.id)
  expect(store.doc.nav.activeTeamId).toBe(newTeam.id)
})

test('pencil icon opens edit modal to rename/re-emoji a team', () => {
  const { store } = setup()
  addTeam(store, 'Alpha', '🅰️')
  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()

  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  expect(nameInput.value).toBe('Alpha')
  nameInput.value = 'Alpha Renamed'
  nameInput.dispatchEvent(new Event('input'))
  clickByText('Save')

  expect(store.doc.teams[0]!.name).toBe('Alpha Renamed')
})

test('canceling the edit-team modal disposes the emoji picker (no leaked listener)', () => {
  const { store } = setup()
  addTeam(store, 'Alpha', '🅰️')
  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()

  const emojiInput = document.querySelector<HTMLInputElement>('input[name="tt-team-emoji"]')!
  emojiInput.dispatchEvent(new Event('focus'))
  expect(document.querySelector('.tt-emoji-popup')).not.toBeNull()

  clickByText('Cancel')

  emojiInput.value = '😀'
  emojiInput.dispatchEvent(new Event('input'))
  expect(document.querySelector('.tt-emoji-popup')).toBeNull()
})

function rightClick(row: HTMLElement): void {
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
}

test('right-clicking a team row offers Edit, which opens the edit dialog', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  rightClick(items()[0]!)

  const labels = Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.textContent)
  expect(labels).toEqual(['Edit team', 'Delete'])
  clickByText('Edit team')
  expect(document.querySelector<HTMLInputElement>('input[name="tt-team-name"]')!.value).toBe('Alpha')
})

test('right-click Delete confirms, then removes the team', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  rightClick(items()[0]!)
  clickByText('Delete')
  expect(store.doc.teams).toHaveLength(1)
  clickByText('Delete')
  expect(store.doc.teams).toEqual([])
})

test('deleting a team re-renders the pane view — a stale module display would otherwise survive the last team being removed', () => {
  const { store, renderPanes } = setup()
  addTeam(store, 'Alpha')
  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.teams).toEqual([])
  expect(renderPanes).toHaveBeenCalledOnce()
})

test('deleting a team fires store.onMutate — lets a save trigger see the now-dirty doc immediately, not just on the next auto-save tick', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  let mutateCount = 0
  const off = store.onMutate(() => mutateCount++)

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.dirty).toBe(true)
  expect(mutateCount).toBeGreaterThanOrEqual(1)
  off()
})

test('delete with confirmation removes team, reassigns activeTeamId, and prunes pane history', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  const locA: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'Beta', ref: { kind: 'actions' } }
  store.update((d) => {
    d.nav.activeTeamId = 'Alpha'
    d.nav.panes = [
      { history: [locA, locB], index: 1 },
      { history: [locA], index: 0 },
    ]
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()
  clickByText('Delete')
  expect(document.querySelector('.tt-modal-message')?.textContent).toBe('Delete team Alpha and all its data?')
  clickByText('Delete')

  expect(store.doc.teams.map((tm) => tm.id)).toEqual(['Beta'])
  expect(store.doc.nav.activeTeamId).toBe('Beta')
  expect(store.doc.nav.panes[0]).toEqual({ history: [locB], index: 0 })
  // Pane 1 only ever had the deleted team (Alpha) open and never had Beta
  // open in *this* pane before, so it falls back to Beta's general notes
  // rather than being left empty.
  expect(store.doc.nav.panes[1]).toEqual({
    history: [{ teamId: 'Beta', ref: { kind: 'general' } }],
    index: 0,
  })
})

test('deleting a team removes its nav.teamSplit entry and restores the next team\'s remembered split state', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.update((d) => {
    d.nav.activeTeamId = 'Alpha'
    d.nav.split = true
    d.nav.teamSplit = { Alpha: true, Beta: false }
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // Alpha
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.nav.teamSplit).toEqual({ Beta: false })
  expect(store.doc.nav.split).toBe(false) // restored from Beta's remembered (false), not left at Alpha's (true)
})

test('delete team restores the newly active team\'s own last-used module in a pane that had it open before', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  const locA: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
  const locBRisks: Loc = { teamId: 'Beta', ref: { kind: 'risks' } }
  store.update((d) => {
    d.nav.activeTeamId = 'Alpha'
    d.nav.panes = [
      { history: [locBRisks, locA], index: 1 }, // this pane visited Beta's risks before landing on Alpha
      { history: [], index: -1 },
    ]
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // Alpha
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.nav.activeTeamId).toBe('Beta')
  // Restores Beta's risks module — what this pane last showed for Beta —
  // instead of resetting to daily notes.
  expect(store.doc.nav.panes[0]).toEqual({ history: [locBRisks], index: 0 })
})

test('deleting the last remaining team clears activeTeamId and leaves panes empty', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  const locA: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
  store.update((d) => {
    d.nav.activeTeamId = 'Alpha'
    d.nav.panes = [
      { history: [locA], index: 0 },
      { history: [], index: -1 },
    ]
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.teams).toEqual([])
  expect(store.doc.nav.activeTeamId).toBeNull()
  expect(store.doc.nav.panes[0]).toEqual({ history: [], index: -1 })
})

test('delete team whose Locs precede the current entry preserves the current Loc', () => {
  const { store } = setup()
  addTeam(store, 'T1')
  addTeam(store, 'T2')
  const locT1: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locT2a: Loc = { teamId: 'T2', ref: { kind: 'actions' } }
  const locT2b: Loc = { teamId: 'T2', ref: { kind: 'milestones' } }
  store.update((d) => {
    d.nav.activeTeamId = 'T2'
    d.nav.panes = [
      { history: [locT1, locT2a, locT2b], index: 1 }, // current = locT2a
      { history: [], index: -1 },
    ]
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // T1
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.nav.panes[0]).toEqual({ history: [locT2a, locT2b], index: 0 })
})

test('delete team owning the current entry falls back to the last remaining Loc', () => {
  const { store } = setup()
  addTeam(store, 'T2')
  addTeam(store, 'T1')
  const locT2a: Loc = { teamId: 'T2', ref: { kind: 'actions' } }
  const locT1a: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  store.update((d) => {
    d.nav.activeTeamId = 'T1'
    d.nav.panes = [
      { history: [locT2a, locT1a], index: 1 }, // current = locT1a, owned by T1
      { history: [], index: -1 },
    ]
  })

  const editBtn = items()[1]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // T1
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.nav.panes[0]).toEqual({ history: [locT2a], index: 0 })
})

test('delete team resyncs both panes without landing on the same module twice for the new active team', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  const locBRisks: Loc = { teamId: 'Beta', ref: { kind: 'risks' } }
  const locAActions: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
  const locAMilestones: Loc = { teamId: 'Alpha', ref: { kind: 'milestones' } }
  store.update((d) => {
    d.nav.activeTeamId = 'Alpha'
    d.nav.split = true
    d.nav.teamSplit = { Alpha: true, Beta: true }
    d.nav.panes = [
      // Both panes independently visited Beta's risks module at some earlier
      // point, then moved on to Alpha (the team about to be deleted) — each
      // pane's own history has no other Beta entry to fall back to.
      { history: [locBRisks, locAActions], index: 1 },
      { history: [locBRisks, locAMilestones], index: 1 },
    ]
  })

  const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // Alpha
  editBtn.click()
  clickByText('Delete')
  clickByText('Delete')

  expect(store.doc.nav.activeTeamId).toBe('Beta')
  const pane0 = store.doc.nav.panes[0]!
  const pane1 = store.doc.nav.panes[1]!
  const cur0 = pane0.history[pane0.index]!
  const cur1 = pane1.history[pane1.index]!
  // Both panes are visible (split stayed on, per Beta's remembered layout) —
  // they must not both resolve to the same module kind for Beta.
  expect(cur0.teamId).toBe('Beta')
  expect(cur1.teamId).toBe('Beta')
  expect(cur0.ref.kind).not.toBe(cur1.ref.kind)
})

describe('team delete undo', () => {
  test('offers an undo toast that restores both teams and nav exactly, and re-syncs the pane view', () => {
    const { store, renderPanes } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    const locA: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
    const locB: Loc = { teamId: 'Beta', ref: { kind: 'actions' } }
    store.update((d) => {
      d.nav.activeTeamId = 'Alpha' // deleted team must be the active one
      d.nav.split = true
      d.nav.teamSplit = { Alpha: true, Beta: false }
      // Both panes carry a history entry referencing Alpha, so the two-pass
      // history prune actually has something to reverse on undo.
      d.nav.panes = [
        { history: [locB, locA], index: 1 },
        { history: [locA], index: 0 },
      ]
    })

    // Alpha (index 0 of 2) is not the last team — exercises the index
    // restore, rather than trivially appending back to the end.
    const teamsBefore = structuredClone(store.doc.teams)
    const navBefore = structuredClone(store.doc.nav)

    const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement // Alpha
    editBtn.click()
    clickByText('Delete')
    clickByText('Delete')

    expect(store.doc.teams.map((tm) => tm.id)).toEqual(['Beta'])
    expect(renderPanes).toHaveBeenCalledTimes(1) // the forward delete's own resync

    const undoBtn = document.querySelector<HTMLButtonElement>('.tt-toast-action')
    expect(undoBtn?.textContent).toBe('Undo')

    undoBtn!.click()

    expect(store.doc.teams).toEqual(teamsBefore)
    expect(store.doc.nav).toEqual(navBefore)
    // The wrapper's whole reason for existing: undo() must re-run the same
    // pane resync the forward delete did, since restoring nav.panes inside
    // deleteWithUndo's plain store.update() doesn't repaint panes on its own.
    expect(renderPanes).toHaveBeenCalledTimes(2)
  })

  test('deleting the only remaining team, then undo, restores teams and nav exactly (activeTeamId goes null, not to a sibling)', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const locA: Loc = { teamId: 'Alpha', ref: { kind: 'actions' } }
    store.update((d) => {
      d.nav.activeTeamId = 'Alpha'
      d.nav.panes = [
        { history: [locA], index: 0 },
        { history: [], index: -1 },
      ]
    })

    const teamsBefore = structuredClone(store.doc.teams)
    const navBefore = structuredClone(store.doc.nav)

    const editBtn = items()[0]!.querySelector('.tt-team-edit-btn') as HTMLButtonElement
    editBtn.click()
    clickByText('Delete')
    clickByText('Delete')

    expect(store.doc.teams).toEqual([])
    expect(store.doc.nav.activeTeamId).toBeNull()

    const undoBtn = document.querySelector<HTMLButtonElement>('.tt-toast-action')
    expect(undoBtn?.textContent).toBe('Undo')

    undoBtn!.click()

    expect(store.doc.teams).toEqual(teamsBefore)
    expect(store.doc.nav).toEqual(navBefore)
  })
})

test('drag and drop reorders the teams array', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  addTeam(store, 'Gamma')

  const rows = items()
  const src = rows[0]! // Alpha
  const target = rows[2]! // Gamma

  src.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }))
  // drop after Gamma (clientY beyond its zero-size rect => "after" half)
  const dropEvt = new MouseEvent('drop', { bubbles: true, clientY: 1 })
  target.dispatchEvent(dropEvt)

  expect(store.doc.teams.map((tm) => tm.name)).toEqual(['Beta', 'Gamma', 'Alpha'])
})

test('tt-add-team-request event opens the add-team modal (empty-state CTA)', () => {
  // Note: asserts "at least one" modal opened rather than an exact count.
  // afterEach now disposes the last mounted sidebar, but a test that calls
  // setup() more than once still leaves the earlier mounts' document-level
  // ADD_TEAM_REQUEST_EVENT listeners live for the rest of that test.
  setup()
  expect(document.querySelector('.tt-modal-overlay')).toBeNull()

  document.dispatchEvent(new CustomEvent(ADD_TEAM_REQUEST_EVENT))

  expect(document.querySelectorAll('.tt-modal-overlay').length).toBeGreaterThanOrEqual(1)
  const nameInput = document.querySelector('input[name="tt-team-name"]') as HTMLInputElement
  expect(nameInput).not.toBeNull()
})

test('dropping a team back onto its own slot is a no-op (no dirty flag)', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.markSaved()

  const rows = items()
  rows[0]!.dispatchEvent(new MouseEvent('dragstart', { bubbles: true }))
  rows[0]!.dispatchEvent(new MouseEvent('drop', { bubbles: true, clientY: -1 }))

  expect(store.doc.teams.map((tm) => tm.name)).toEqual(['Alpha', 'Beta'])
  expect(store.dirty).toBe(false)
})

function addActionItem(store: Store, teamId: string, overrides: Partial<{ id: string; dueDate: string | null; status: 'todo' | 'wip' | 'done' | 'cancelled' }>): void {
  store.update((d) => {
    const team = d.teams.find((tm) => tm.id === teamId)!
    team.actionItems.push({
      id: overrides.id ?? 'a1', summary: 'Task', status: overrides.status ?? 'todo',
      dueDate: overrides.dueDate ?? null, assignee: '', order: team.actionItems.length, notes: '', color: 'ledger',
    })
  })
}

describe('due badge', () => {
  test('hidden when there are no due items', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    expect(document.querySelector('.tt-due-btn.tt-due-empty')).not.toBeNull()
  })

  test('becomes visible (no count of its own — each team already shows one) once any team has a due item', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    const btn = document.querySelector('.tt-due-btn')!
    expect(btn.classList.contains('tt-due-empty')).toBe(false)
    expect(btn.querySelector('.tt-due-badge')).toBeNull()
  })

  test('is an icon and a label only — the counts live on each team row', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    const btn = document.querySelector('.tt-due-btn')!
    expect(btn.querySelector('.tt-icon-clock')).not.toBeNull()
    expect(btn.textContent).toBe('Due dates')
  })

  describe('calendar day rolling over while the app sits idle', () => {
    afterEach(() => { vi.useRealTimers() })

    function idleOvernight() {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 9, 14, 23, 0)) // 14 Oct, 11pm
      const { store } = setup()
      addTeam(store, 'Alpha')
      // dueSoonDays defaults to 7: due on the 22nd is outside the window tonight, inside it tomorrow.
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2026-10-22' })
      expect(items()[0]!.querySelector('.tt-team-due-badge')).toBeNull()
      vi.setSystemTime(new Date(2026, 9, 15, 8, 0)) // next morning, nothing touched
      return store
    }

    test('the badges follow the new day as soon as the tab becomes visible again', () => {
      idleOvernight()
      document.dispatchEvent(new Event('visibilitychange'))
      expect(items()[0]!.querySelector('.tt-team-due-badge')?.textContent).toBe('1')
    })

    test('and as soon as the window regains focus', () => {
      idleOvernight()
      window.dispatchEvent(new Event('focus'))
      expect(items()[0]!.querySelector('.tt-team-due-badge')?.textContent).toBe('1')
    })

    test('within the same day it does not rebuild the rows (cheap no-op)', () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(2026, 9, 14, 9, 0))
      const { store } = setup()
      addTeam(store, 'Alpha')
      const row = items()[0]!
      vi.setSystemTime(new Date(2026, 9, 14, 17, 0))
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      expect(items()[0]).toBe(row)
      expect(store.dirty).toBe(true) // untouched by the refresh
    })

    test('disposing the sidebar removes both listeners', () => {
      const store = idleOvernight()
      void store
      lastSidebarHandle!.dispose()
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      expect(items()[0]!.querySelector('.tt-team-due-badge')).toBeNull()
    })
  })

  test('per-team badge appears next to a team row only when that team has due items', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    const rows = items()
    expect(rows[0]!.querySelector('.tt-team-due-badge')?.textContent).toBe('1')
    expect(rows[1]!.querySelector('.tt-team-due-badge')).toBeNull()
  })

  test('per-team badge has a tooltip explaining what hovering/clicking it does', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    const badge = items()[0]!.querySelector('.tt-team-due-badge') as HTMLElement
    expect(badge.title).toBe('View the due dates for this team')
  })
})

describe('due list modal', () => {
  test('clicking the due button with no due items shows the empty state', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    expect(document.querySelector('.tt-modal-message')?.textContent).toBe('Nothing overdue or due soon.')
  })

  test('lists overdue and due-soon items in separate sections, and clicking a row navigates to it', () => {
    const { store, pm } = setup()
    addTeam(store, 'Alpha')
    addActionItem(store, 'Alpha', { id: 'overdue-1', dueDate: '2000-01-01' })
    addActionItem(store, 'Alpha', { id: 'soon-1', dueDate: todayIso() })

    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    const headings = Array.from(document.querySelectorAll('.tt-due-section-heading')).map((n) => n.textContent)
    expect(headings).toEqual(['Overdue', 'Due soon'])

    const row = document.querySelector('.tt-due-row') as HTMLElement
    row.click()
    expect(pm.openInFocused).toHaveBeenCalledWith({ teamId: 'Alpha', ref: { kind: 'actions', itemId: 'overdue-1' } })
    expect(document.querySelector('.tt-modal-overlay')).toBeNull() // closed after navigating
  })

  test('clicking a row for a non-active team switches team first', () => {
    const { store, selectTeam } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Beta', { id: 'b1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })

    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    const row = document.querySelector('.tt-due-row') as HTMLElement
    row.click()
    expect(selectTeam).toHaveBeenCalledWith('Beta')
  })
})

test('clicking a due row while a card refuses to close opens nothing and switches no team', () => {
  const { store, pm, selectTeam } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  addActionItem(store, 'Beta', { id: 'b1', dueDate: '2000-01-01' })
  store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
  let refuse = true
  const card = showModal({ title: 'card', body: document.createElement('div'), buttons: [], modeless: true, beforeClose: () => !refuse })
  try {
    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    ;(document.querySelector('.tt-due-row') as HTMLElement).click()
    expect(selectTeam).not.toHaveBeenCalled()
    expect(pm.openInFocused).not.toHaveBeenCalled()
  } finally {
    refuse = false
    card.close()
  }
})

describe('per-team due badge (sidebar list)', () => {
  test('clicking it opens a panel scoped to just that team, without selecting the team', () => {
    const { store, selectTeam } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Beta' })

    const badge = items()[0]!.querySelector('.tt-team-due-badge') as HTMLElement
    badge.click()

    expect(selectTeam).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.tt-due-row')).toHaveLength(1)
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('Due · Alpha')
  })

  test('clicking a due row inside the filtered panel still jumps to it (switches team + opens the item)', () => {
    const { store, pm, selectTeam } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Beta' })

    ;(items()[0]!.querySelector('.tt-team-due-badge') as HTMLElement).click()
    ;(document.querySelector('.tt-due-row') as HTMLElement).click()

    expect(selectTeam).toHaveBeenCalledWith('Alpha')
    expect(pm.openInFocused).toHaveBeenCalledWith({ teamId: 'Alpha', ref: { kind: 'actions', itemId: 'a1' } })
  })
})

test('the team switcher\'s Enter/Arrow keys do not act while a modal is open (e.g. an async save-conflict error appearing over it)', () => {
  const { store, selectTeam } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })

  ;(document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement).click()
  ;(document.querySelector('.tt-header-team-indicator') as HTMLElement).click()
  expect(document.querySelector('.tt-team-switcher-dropdown')).not.toBeNull()

  document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tt-modal-overlay' }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

  expect(selectTeam).not.toHaveBeenCalled()
  expect(document.querySelector('.tt-team-switcher-dropdown')).not.toBeNull() // still open, untouched
})

test('the team switcher marks only the active team current, and shows each Alt shortcut at the right', () => {
  const { store } = setup()
  addTeam(store, 'Alpha')
  addTeam(store, 'Beta')
  store.updateNav((d) => { d.nav.activeTeamId = 'Beta' })

  ;(document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement).click()
  const trigger = document.querySelector('.tt-header-team-indicator') as HTMLElement
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  trigger.click()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')

  const rows = [...document.querySelectorAll('.tt-team-switcher-item')]
  expect(rows.map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true'])
  expect(rows.map((row) => row.lastElementChild?.className)).toEqual(['tt-switcher-key', 'tt-switcher-key'])
  expect(rows.map((row) => row.lastElementChild?.textContent)).toEqual(['Alt+1', 'Alt+2'])

  trigger.click()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

describe('team switcher dropdown due badge', () => {
  function toggleBtn(): HTMLButtonElement {
    return document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement
  }
  function openSwitcher(): void {
    toggleBtn().click() // collapse the sidebar so the header pill appears
    ;(document.querySelector('.tt-header-team-indicator') as HTMLElement).click()
  }

  test('clicking a team\'s badge opens its filtered panel, closes the dropdown, and does not switch teams', () => {
    const { store, selectTeam } = setup()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Beta' })

    openSwitcher()
    const badge = document.querySelector('.tt-team-switcher-item .tt-team-due-badge') as HTMLElement
    badge.click()

    expect(selectTeam).not.toHaveBeenCalled()
    expect(document.querySelector('.tt-team-switcher-dropdown')).toBeNull()
    expect(document.querySelectorAll('.tt-due-row')).toHaveLength(1)
    expect(document.querySelector('.tt-modal-title')?.textContent).toBe('Due · Alpha')
  })
})

describe('sidebar collapse', () => {
  function toggleBtn(): HTMLButtonElement {
    return document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement
  }

  test('lives in the header (not the sidebar), as the first element before the app name', () => {
    const { shell } = setup()
    const btn = toggleBtn()
    expect(shell.headerLeft.contains(btn)).toBe(true)
    expect(shell.sidebar.contains(btn)).toBe(false)
    expect(shell.headerLeft.firstElementChild).toBe(btn)
  })

  test('starts expanded by default and persists nav.sidebarCollapsed on click', () => {
    const { store, shell } = setup()
    expect(shell.sidebar.dataset.collapsed).toBe('false')

    toggleBtn().click()

    expect(store.doc.nav.sidebarCollapsed).toBe(true)
    expect(shell.sidebar.dataset.collapsed).toBe('true')

    toggleBtn().click()
    expect(store.doc.nav.sidebarCollapsed).toBe(false)
    expect(shell.sidebar.dataset.collapsed).toBe('false')
  })

  test('icon is a panel glyph distinct from the pane bar\'s ◀/▶ history buttons', () => {
    const { store } = setup()
    const btn = toggleBtn()
    expect(btn.textContent).not.toBe('◀')
    expect(btn.textContent).not.toBe('▶')
    expect(btn.querySelector('svg')).not.toBeNull()

    btn.click() // collapse
    expect(store.doc.nav.sidebarCollapsed).toBe(true)
    expect(btn.querySelector('svg')).not.toBeNull() // still an svg glyph, just the collapsed variant
  })

  test('setSpaceConstrained hides the sidebar without touching the persisted preference', () => {
    const { store, shell, sidebar } = setup()

    sidebar.setSpaceConstrained(true)
    expect(shell.sidebar.dataset.collapsed).toBe('true')
    expect(store.doc.nav.sidebarCollapsed).toBe(false) // not persisted — purely visual

    sidebar.setSpaceConstrained(false)
    expect(shell.sidebar.dataset.collapsed).toBe('false')
  })

  test('manual expand click wins over an active space-constrained hide', () => {
    const { store, shell, sidebar } = setup()
    sidebar.setSpaceConstrained(true)
    expect(shell.sidebar.dataset.collapsed).toBe('true')

    toggleBtn().click() // user forces it back open even though still "narrow"

    expect(shell.sidebar.dataset.collapsed).toBe('false')
    expect(store.doc.nav.sidebarCollapsed).toBe(false)
  })

  test('manual collapse click persists even after a later setSpaceConstrained(false)', () => {
    const { store, shell, sidebar } = setup()
    toggleBtn().click() // manual collapse
    expect(store.doc.nav.sidebarCollapsed).toBe(true)

    sidebar.setSpaceConstrained(true)
    sidebar.setSpaceConstrained(false) // window widens back out
    expect(shell.sidebar.dataset.collapsed).toBe('true') // stays collapsed — that was a manual choice
  })
})

describe('header team indicator (shown only while the sidebar is collapsed)', () => {
  function indicator(): HTMLElement {
    return document.querySelector('.tt-header-team-indicator') as HTMLElement
  }

  test('lives in headerCenter and stays hidden while the sidebar is expanded', () => {
    const { shell, store } = setup()
    addTeam(store, 'Team One', '🚀')
    store.updateNav((d) => { d.nav.activeTeamId = 'Team One' })

    expect(shell.headerCenter.contains(indicator())).toBe(true)
    expect(indicator().classList.contains('visible')).toBe(false)
  })

  test('shows the active team\'s emoji + name once the sidebar collapses', () => {
    const { store } = setup()
    addTeam(store, 'Team One', '🚀')
    store.updateNav((d) => { d.nav.activeTeamId = 'Team One' })

    toggleBtn().click() // manual collapse

    expect(indicator().classList.contains('visible')).toBe(true)
    expect(indicator().textContent).toBe('🚀 Team One')
  })

  test('also shows on a space-constrained (responsive) hide, and hides again once expanded', () => {
    const { store, sidebar } = setup()
    addTeam(store, 'Team One', '🚀')
    store.updateNav((d) => { d.nav.activeTeamId = 'Team One' })

    sidebar.setSpaceConstrained(true)
    expect(indicator().classList.contains('visible')).toBe(true)

    sidebar.setSpaceConstrained(false)
    expect(indicator().classList.contains('visible')).toBe(false)
  })

  test('updates when the active team changes while collapsed', () => {
    const { store } = setup()
    addTeam(store, 'Team One', '🚀')
    addTeam(store, 'Team Two', '🎯')
    store.updateNav((d) => { d.nav.activeTeamId = 'Team One' })
    toggleBtn().click() // manual collapse

    expect(indicator().textContent).toBe('🚀 Team One')

    store.updateNav((d) => { d.nav.activeTeamId = 'Team Two' })

    expect(indicator().textContent).toBe('🎯 Team Two')
  })

  function toggleBtn(): HTMLButtonElement {
    return document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement
  }

  describe('due counters', () => {
    function summary(): HTMLElement {
      return document.querySelector('.tt-header-due-summary') as HTMLElement
    }

    test('shows the active team\'s own due count inside the pill', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(indicator().querySelector('.tt-team-due-badge')?.textContent).toBe('1')
    })

    test('the global summary is hidden when only the active team has due items', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(summary().classList.contains('visible')).toBe(false)
    })

    test('the global summary shows the total from OTHER teams and opens the unfiltered panel', () => {
      const { store, selectTeam } = setup()
      addTeam(store, 'Alpha')
      addTeam(store, 'Beta')
      addActionItem(store, 'Beta', { id: 'b1', dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(summary().classList.contains('visible')).toBe(true)

      summary().click()
      expect(selectTeam).not.toHaveBeenCalled()
      expect(document.querySelectorAll('.tt-due-row')).toHaveLength(1)
      expect(document.querySelector('.tt-modal-title')?.textContent).toBe('Due')
    })

    test('clicking the pill\'s own due badge opens the filtered panel for the active team, not the switcher', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      ;(indicator().querySelector('.tt-team-due-badge') as HTMLElement).click()

      expect(document.querySelector('.tt-team-switcher-dropdown')).toBeNull()
      expect(document.querySelector('.tt-modal-title')?.textContent).toBe('Due · Alpha')
    })

    test('the pill\'s own badge shows only the active team\'s count, and the global summary\'s click still reaches every team\'s items', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addTeam(store, 'Beta')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
      addActionItem(store, 'Alpha', { id: 'a2', dueDate: '2000-01-02' })
      addActionItem(store, 'Beta', { id: 'b1', dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(indicator().querySelector('.tt-team-due-badge')?.textContent).toBe('2')
      expect(summary().classList.contains('visible')).toBe(true)

      summary().click()
      expect(document.querySelectorAll('.tt-due-row')).toHaveLength(3)
      expect(document.querySelector('.tt-modal-title')?.textContent).toBe('Due')
    })

    test('the clock\'s corner dot counts the other teams and is red while any of them is overdue', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addTeam(store, 'Beta')
      addTeam(store, 'Gamma')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' }) // own team: not in the dot
      addActionItem(store, 'Beta', { id: 'b1', dueDate: '2000-01-01' })
      addActionItem(store, 'Gamma', { id: 'g1', dueDate: todayIso() })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      const dot = summary().querySelector('.tt-header-due-dot') as HTMLElement
      expect(dot.textContent).toBe('2')
      expect(dot.classList.contains('soon')).toBe(false)
      expect(summary().getAttribute('aria-label')).toBe('Due items in other teams: 2')
    })

    test('the dot and every badge turn brass when nothing in their scope is overdue', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addTeam(store, 'Beta')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: todayIso() })
      addActionItem(store, 'Beta', { id: 'b1', dueDate: todayIso() })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(summary().querySelector('.tt-header-due-dot')!.classList.contains('soon')).toBe(true)
      expect(indicator().querySelector('.tt-team-due-badge')!.classList.contains('soon')).toBe(true)
      expect(document.querySelectorAll('.tt-team-item .tt-team-due-badge.soon')).toHaveLength(2)
    })

    test('a team with an overdue and a due-soon item keeps the red badge', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addActionItem(store, 'Alpha', { id: 'a1', dueDate: '2000-01-01' })
      addActionItem(store, 'Alpha', { id: 'a2', dueDate: todayIso() })

      const badge = document.querySelector('.tt-team-item .tt-team-due-badge') as HTMLElement
      expect(badge.textContent).toBe('2')
      expect(badge.classList.contains('soon')).toBe(false)
    })

    test('the dot caps at 99+', () => {
      const { store } = setup()
      addTeam(store, 'Alpha')
      addTeam(store, 'Beta')
      for (let i = 0; i < 100; i++) addActionItem(store, 'Beta', { id: `b${i}`, dueDate: '2000-01-01' })
      store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })
      toggleBtn().click()

      expect(summary().querySelector('.tt-header-due-dot')!.textContent).toBe('99+')
    })
  })
})

describe('due list modal - card highlight (real pane, mirrors search-ui.ts commit())', () => {
  const originalRAF = window.requestAnimationFrame
  const originalScrollIntoView = Element.prototype.scrollIntoView

  afterEach(() => {
    window.requestAnimationFrame = originalRAF
    Element.prototype.scrollIntoView = originalScrollIntoView
  })

  test('clicking a due-list row flashes the target card, same as a search-result click', () => {
    document.body.innerHTML = ''
    stubMatchMedia()
    Element.prototype.scrollIntoView = () => {}
    const doc = createEmptyDocument('en-US')
    const store = createStore(doc)
    const shell = createShell('en-US')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('actions', renderActionItems)
    const selectTeam = vi.fn((id: string) => { store.updateNav((d) => { d.nav.activeTeamId = id }) })
    lastSidebarHandle = mountSidebar(shell, store, pm, { selectTeam, renderPanes: () => {} })

    addTeam(store, 'Alpha')
    addActionItem(store, 'Alpha', { id: 'overdue-1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })

    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    const row = document.querySelector('.tt-due-row') as HTMLElement
    row.click()

    if (!raf) throw new Error('due-row click did not schedule a requestAnimationFrame callback')
    ;(raf as FrameRequestCallback)(0)

    const card = document.querySelector('[data-item-id="overdue-1"]')
    expect(card).not.toBeNull()
    expect(card!.classList.contains('tt-search-target-flash')).toBe(true)
  })

  test('clicking a due-list row from a non-active team switches the active team first, then flashes the target card', () => {
    document.body.innerHTML = ''
    stubMatchMedia()
    Element.prototype.scrollIntoView = () => {}
    const doc = createEmptyDocument('en-US')
    const store = createStore(doc)
    const shell = createShell('en-US')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    pm.registerModule('actions', renderActionItems)
    const selectTeam = vi.fn((id: string) => { store.updateNav((d) => { d.nav.activeTeamId = id }) })
    lastSidebarHandle = mountSidebar(shell, store, pm, { selectTeam, renderPanes: () => {} })

    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    addActionItem(store, 'Beta', { id: 'beta-overdue-1', dueDate: '2000-01-01' })
    store.updateNav((d) => { d.nav.activeTeamId = 'Alpha' })

    let raf: FrameRequestCallback | null = null
    window.requestAnimationFrame = ((cb: FrameRequestCallback): number => { raf = cb; return 0 }) as typeof window.requestAnimationFrame

    ;(document.querySelector('.tt-due-btn') as HTMLElement).click()
    const row = document.querySelector('.tt-due-row') as HTMLElement
    row.click()

    expect(selectTeam).toHaveBeenCalledWith('Beta')
    expect(store.doc.nav.activeTeamId).toBe('Beta')

    if (!raf) throw new Error('due-row click did not schedule a requestAnimationFrame callback')
    ;(raf as FrameRequestCallback)(0)

    const card = document.querySelector('[data-item-id="beta-overdue-1"]')
    expect(card).not.toBeNull()
    expect(card!.classList.contains('tt-search-target-flash')).toBe(true)
  })
})

describe('dispose()', () => {
  // setup() already calls mountSidebar internally, so these tests build
  // their own store/shell/pm and mount once — mirroring what setup() does —
  // rather than mounting a second handle on top of setup()'s.
  function mountFresh(): { store: Store; handle: ReturnType<typeof mountSidebar> } {
    document.body.innerHTML = ''
    stubMatchMedia()
    const doc = createEmptyDocument('en-US')
    const store = createStore(doc)
    const shell = createShell('en-US')
    document.body.appendChild(shell.root)
    const pm = fakePM()
    const handle = mountSidebar(shell, store, pm, { selectTeam: () => {}, renderPanes: () => {} })
    lastSidebarHandle = handle
    return { store, handle }
  }

  test('dispose() stops the sidebar re-rendering and unhooks the add-team event', () => {
    const { store, handle } = mountFresh()
    addTeam(store, 'Alpha')
    expect(items().length).toBe(1)

    handle.dispose()

    // Store mutations no longer repaint the sidebar.
    addTeam(store, 'Beta')
    expect(items().length).toBe(1)

    // The document-level add-team request no longer opens the modal.
    document.dispatchEvent(new CustomEvent(ADD_TEAM_REQUEST_EVENT))
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
  })

  test('before dispose(), the add-team event opens the modal', () => {
    mountFresh()
    document.dispatchEvent(new CustomEvent(ADD_TEAM_REQUEST_EVENT))
    expect(document.querySelector('.tt-modal-overlay')).not.toBeNull()
  })

  test('dispose() while the team switcher is open closes it and drops its document keydown listener', () => {
    // The switcher owns document-level listeners that only openTeamSwitcher /
    // closeTeamSwitcher manage, so they are invisible to the store-subscription
    // teardown above — disposing mid-open used to leak them along with the
    // dropdown element itself.
    const { store, handle } = mountFresh()
    addTeam(store, 'Alpha')
    addTeam(store, 'Beta')
    ;(document.querySelector('.tt-sidebar-toggle') as HTMLButtonElement).click()
    ;(document.querySelector('.tt-header-team-indicator') as HTMLElement).click()
    expect(document.querySelector('.tt-team-switcher-dropdown')).not.toBeNull()

    handle.dispose()

    expect(document.querySelector('.tt-team-switcher-dropdown')).toBeNull()
    // The keydown listener is capture-phase on document; if it survived, this
    // ArrowDown would still run its handler against the now-detached list.
    expect(() => document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
    )).not.toThrow()
    expect(document.querySelector('.tt-team-switcher-dropdown')).toBeNull()
  })
})

// The sidebar shows team rows + due badges only, so it has no business
// rebuilding on a daily-note keystroke — which is the single hottest mutation
// in the app. It used to: the content subscription was unscoped, so every
// debounced keystroke dropped the due cache and re-created every team row.
describe('content subscription is scoped to what the sidebar displays', () => {
  function teamRowIdentities(): HTMLElement[] {
    return items()
  }

  test('a notes-only change does not rebuild the team rows', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const before = teamRowIdentities()[0]!

    store.update((d) => { d.teams[0]!.dailyNotes['2026-08-01'] = 'typing…' }, { teamId: 'Alpha', sections: ['notes'] })

    // Same DOM node, i.e. render() never ran.
    expect(teamRowIdentities()[0]).toBe(before)
  })

  test('a people/risks-only change does not rebuild either', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const before = teamRowIdentities()[0]!

    store.update((d) => { d.teams[0]!.risks.push({ id: 'r1', title: 'R', chance: 1, impact: 1, plan: 'mitigate', followup: '', order: 0, closed: false }) }, { teamId: 'Alpha', sections: ['risks'] })

    expect(teamRowIdentities()[0]).toBe(before)
  })

  test('an actions change DOES rebuild — due badges depend on it', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const before = teamRowIdentities()[0]!

    store.update((d) => {
      d.teams[0]!.actionItems.push({
        id: 'a1', summary: 'Ship', status: 'todo', notes: '', assignee: '',
        dueDate: todayIso(), color: 'ledger', order: 0,
      })
    }, { teamId: 'Alpha', sections: ['actions'] })

    expect(teamRowIdentities()[0]).not.toBe(before)
    expect(teamRowIdentities()[0]!.querySelector('.tt-team-due-badge')?.textContent).toBe('1')
  })

  test('a milestones change DOES rebuild — due badges depend on it too', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const before = teamRowIdentities()[0]!

    store.update((d) => {
      d.teams[0]!.milestones.push({ id: 'm1', date: todayIso(), title: 'GA', done: false, followup: '' })
    }, { teamId: 'Alpha', sections: ['milestones'] })

    expect(teamRowIdentities()[0]).not.toBe(before)
  })

  test('recording a 1:1 (people-scoped update) refreshes the due badge', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    store.update((d) => { d.teams[0]!.members.push({ id: 'p1', name: 'Ana', role: '', parentId: null, order: 0, notes: '' }) }, { teamId: 'Alpha', sections: ['people'] })
    expect(teamRowIdentities()[0]!.querySelector('.tt-team-due-badge')).toBeNull()
    const before = teamRowIdentities()[0]!

    store.update((d) => { d.teams[0]!.members[0]!.lastOneOnOne = '2000-01-01' }, { teamId: 'Alpha', sections: ['people'] })

    expect(teamRowIdentities()[0]).not.toBe(before)
    expect(teamRowIdentities()[0]!.querySelector('.tt-team-due-badge')?.textContent).toBe('1')
  })

  test('an unscoped change (team rename, prefs) still rebuilds', () => {
    const { store } = setup()
    addTeam(store, 'Alpha')
    const before = teamRowIdentities()[0]!

    store.update((d) => { d.teams[0]!.name = 'Renamed' })

    expect(teamRowIdentities()[0]).not.toBe(before)
    expect(teamRowIdentities()[0]!.textContent).toContain('Renamed')
  })
})

describe('keyboard: the team list', () => {
  const press = (target: Element, init: KeyboardEventInit): void => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })) }
  function three(): ReturnType<typeof setup> {
    const s = setup()
    addTeam(s.store, 'A'); addTeam(s.store, 'B'); addTeam(s.store, 'C')
    s.store.updateNav((d) => { d.nav.activeTeamId = 'B' })
    return s
  }
  const row = (name: string): HTMLElement => items().find((i) => i.textContent!.includes(name))!

  test('one Tab stop, on the active team', () => {
    three()
    expect(items().map((i) => i.tabIndex)).toEqual([-1, 0, -1])
  })

  test('the stop follows a team switch', () => {
    const { store } = three()
    store.updateNav((d) => { d.nav.activeTeamId = 'C' })
    expect(items().map((i) => i.tabIndex)).toEqual([-1, -1, 0])
  })

  test('arrows walk the rows, Enter and Space open the team', () => {
    const { selectTeam } = three()
    row('B').focus()
    press(row('B'), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(row('C'))
    press(row('C'), { key: 'ArrowUp' })
    press(row('B'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(row('A'))
    press(row('A'), { key: 'Enter' })
    expect(selectTeam).toHaveBeenCalledWith('A')
    press(row('A'), { key: ' ' })
    expect(selectTeam).toHaveBeenCalledTimes(2)
  })

  test('Ctrl+Up/Down reorder the team and keep focus on it', () => {
    const { store } = three()
    row('B').focus()
    press(row('B'), { key: 'ArrowUp', ctrlKey: true })
    expect(store.doc.teams.map((t) => t.id)).toEqual(['B', 'A', 'C'])
    expect(document.activeElement).toBe(row('B'))
    press(row('B'), { key: 'ArrowDown', ctrlKey: true })
    press(row('B'), { key: 'ArrowDown', ctrlKey: true })
    expect(store.doc.teams.map((t) => t.id)).toEqual(['A', 'C', 'B'])
    press(row('B'), { key: 'ArrowDown', ctrlKey: true })
    expect(store.doc.teams.map((t) => t.id)).toEqual(['A', 'C', 'B'])
  })

  test('keys on the row buttons stay theirs', () => {
    const { selectTeam } = three()
    const btn = row('B').querySelector<HTMLElement>('.tt-team-edit-btn')!
    btn.focus()
    press(btn, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(btn)
    expect(selectTeam).not.toHaveBeenCalled()
  })
})

test('a team\'s row buttons are in the tab order only on the list\'s stop', () => {
  const { store } = setup()
  addTeam(store, 'A'); addTeam(store, 'B')
  store.updateNav((d) => { d.nav.activeTeamId = 'B' })
  const edit = (name: string): HTMLElement => items().find((i) => i.textContent!.includes(name))!.querySelector('.tt-team-edit-btn')!
  expect(edit('A').tabIndex).toBe(-1)
  expect(edit('B').tabIndex).toBe(0)
})

test('the handle exposes what the fast switch needs', () => {
  const { sidebar, store } = setup()
  addTeam(store, 'A')
  const before = store.doc.nav.sidebarCollapsed
  sidebar.toggleCollapsed()
  expect(store.doc.nav.sidebarCollapsed).toBe(!before)
  sidebar.openDuePanel()
  expect(document.querySelector('.tt-modal-dialog')).not.toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
})

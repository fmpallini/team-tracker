import { readFileSync } from 'node:fs'
import { createShell, type Shell } from '../src/ui/shell'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { createPaneManager, focusPaneBar, installArrowFallbackFocus, requestNewItem, NEW_ITEM_EVENT, NEW_NOTE_EVENT, REVEAL_NOTE_FOLDER_EVENT, installMouseHistoryButtons, navigateFocusedHistory, jumpFocusedHistoryToLatest, setFocusedPane, swapPaneSides, openPaneModuleByIndex, invalidateUnsplitStash, teamHasHistory, openTeamDefaultLayout, restoreTeamLayout, type PaneManager, type AppPaneManager } from '../src/ui/panes'
import { t, todayIso } from '../src/core/i18n'
import { addDaysIso } from '../src/core/date'
import { currentLoc } from '../src/core/nav'
import { renderDailyNotes } from '../src/modules/daily-notes'
import type { Loc } from '../src/core/types'
import { collectDueItems } from '../src/core/due'
import { notePath, teamTree } from '../src/core/notes'

// Passed through unchanged, only wrapped so the due-dot tests can count how often the bar recomputes its due state.
vi.mock('../src/core/due', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/core/due')>()
  return { ...real, collectDueItems: vi.fn(real.collectDueItems) }
})

// jsdom does not implement matchMedia; createShell() needs it to watch the
// OS theme preference (same stub as test/sidebar.test.ts).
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

function setup(): { shell: Shell; store: Store; pm: AppPaneManager } {
  document.body.innerHTML = ''
  stubMatchMedia()
  const doc = createEmptyDocument('en-US')
  const store = createStore(doc)
  const shell = createShell('en-US')
  document.body.appendChild(shell.root)
  const pm = createPaneManager(shell, store)
  return { shell, store, pm }
}

function addTeam(store: Store, id: string): void {
  store.update((d) => {
    d.teams.push({
      id, name: id, emoji: '🚀',
      stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
  })
}

function paneBtn(idx: 0 | 1, cls: string): HTMLButtonElement {
  const el = document.querySelector(`[data-pane-idx="${idx}"] .${cls}`)
  if (!el) throw new Error(`${cls} not found for pane ${idx}`)
  return el as HTMLButtonElement
}

afterEach(() => {
  document.body.innerHTML = ''
})

test('first open of a team lands in split: general notes left, members right', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  openTeamDefaultLayout(pm, store, 'T1')
  expect(store.doc.nav.split).toBe(true)
  const left = store.doc.nav.panes[0].history.at(-1)!
  const right = store.doc.nav.panes[1].history.at(-1)!
  expect(left.ref).toEqual({ kind: 'general' })
  expect(right.ref).toEqual({ kind: 'members' })
})

test('openBothPanes writes both panes and the given focusedPane in one shot', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  addTeam(store, 'T2')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  store.updateNav((d) => { d.nav.split = true })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'members' } })

  const target0: Loc = { teamId: 'T2', ref: { kind: 'daily', date: '2026-07-05' } }
  const target1: Loc = { teamId: 'T2', ref: { kind: 'actions' } }
  pm.openBothPanes(target0, target1, 1)

  expect(currentLoc(store.doc.nav.panes[0])).toEqual(target0)
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(target1)
  expect(store.doc.nav.focusedPane).toBe(1)
})

describe('openInSecondaryPane', () => {
  test('turns split on when unsplit, and opens the target in the other pane', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    expect(store.doc.nav.split).toBe(false)

    const target: Loc = { teamId: 'T1', ref: { kind: 'members' } }
    pm.openInSecondaryPane(0, target)

    expect(store.doc.nav.split).toBe(true)
    expect(currentLoc(store.doc.nav.panes[1])).toEqual(target)
    // The pane hosting the click (0) keeps its own content — untouched.
    expect(currentLoc(store.doc.nav.panes[0])).toEqual({ teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
  })

  test('remembers the team as split (teamSplit) when turning split on', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })

    pm.openInSecondaryPane(0, { teamId: 'T1', ref: { kind: 'members' } })

    expect(store.doc.nav.teamSplit['T1']).toBe(true)
  })

  test('leaves split alone when already split', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    store.updateNav((d) => { d.nav.split = true })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'members' } })

    const target: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
    pm.openInSecondaryPane(0, target)

    expect(currentLoc(store.doc.nav.panes[1])).toEqual(target)
  })

  test('clicking from pane 1 opens the target in pane 0', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    store.updateNav((d) => { d.nav.split = true })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'members' } })

    const target: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
    pm.openInSecondaryPane(1, target)

    expect(currentLoc(store.doc.nav.panes[0])).toEqual(target)
    // The pane hosting the click (1) keeps its own content.
    expect(currentLoc(store.doc.nav.panes[1])).toEqual({ teamId: 'T1', ref: { kind: 'members' } })
  })

  test('falls back to same-pane navigation when the target conflicts with the source pane\'s own loc, without touching split state', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })

    const landed = pm.openInSecondaryPane(0, { teamId: 'T1', ref: { kind: 'actions', itemId: 'a1' } })

    expect(landed).toBe(0)
    // Board-kind Locs (actions/milestones/risks) are identity-equal at the
    // module level regardless of itemId — see sameLoc/locsConflict in
    // core/nav.ts, which only special-case 'daily' and 'person'. So the
    // fallback's openInPane(fromIdx, target) call is correctly a same-Loc
    // no-op here: pane 0 stays on the actions board it already had open
    // (itemId-specific scrolling/highlighting is driven separately, from
    // atref.ts's own closure over target.id, not from the persisted nav Loc).
    expect(currentLoc(store.doc.nav.panes[0])).toEqual({ teamId: 'T1', ref: { kind: 'actions' } })
    expect(store.doc.nav.split).toBe(false)
  })

  test('returns the landing pane index (otherPaneIdx) on the normal, non-conflicting path', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })

    const landed = pm.openInSecondaryPane(0, { teamId: 'T1', ref: { kind: 'members' } })

    expect(landed).toBe(1)
  })
})

test('restoreTeamLayout keeps focusedPane on 0 when the team\'s remembered layout is single-pane, so a later openInFocused (e.g. the due-date reminder list) lands on the visible pane', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  addTeam(store, 'T2')

  // T1 gets history and is explicitly remembered as single-pane, with pane 1
  // last focused while it was still visible (split) — mirrors a team that
  // was viewed split, then unsplit (toggleSplit resets focusedPane to 0, but
  // teamSplit[id] stays whatever the user last chose before restoreTeamLayout
  // runs again on a later visit).
  openTeamDefaultLayout(pm, store, 'T1')
  store.updateNav((d) => { d.nav.teamSplit['T1'] = false })

  // Switch away to T2 (also split by default) so focusedPane is free to be
  // anything before we switch back to T1.
  openTeamDefaultLayout(pm, store, 'T2')
  expect(store.doc.nav.focusedPane).toBe(0)
  store.updateNav((d) => { d.nav.focusedPane = 1 })

  restoreTeamLayout(pm, store, 'T1')

  expect(store.doc.nav.split).toBe(false)
  expect(store.doc.nav.focusedPane).toBe(0)
})

test('restoreTeamLayout never restores the same module kind into both panes, even when each pane\'s own independent history says to (regression: search-triggered team switch could open the same module side by side)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  addTeam(store, 'T2')

  openTeamDefaultLayout(pm, store, 'T1') // pane0=daily(T1), pane1=members(T1)
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'milestones' } }) // pane0=milestones(T1)

  // pane0 moves on to T2 entirely — its own history still remembers
  // milestones as the last thing it showed for T1.
  pm.openInPane(0, { teamId: 'T2', ref: { kind: 'daily', date: '2026-03-01' } }, { force: true })

  // pane1 (still on T1) now also navigates to milestones — live conflict
  // guard sees pane0 on a *different team* and lets it through.
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'milestones' } })

  // Switching back to T1 (what search does when a result belongs to a team
  // other than the one currently active) restores each pane's own
  // independently-remembered T1 Loc — both happen to be "milestones".
  restoreTeamLayout(pm, store, 'T1')

  const p0 = currentLoc(store.doc.nav.panes[0])!
  const p1 = currentLoc(store.doc.nav.panes[1])!
  expect(p0.teamId).toBe('T1')
  expect(p1.teamId).toBe('T1')
  expect(p0.ref.kind).toBe('milestones')
  expect(p1.ref.kind).not.toBe('milestones') // resolved to a fallback instead of duplicating
})

test('teamHasHistory reflects whether any pane history contains the team', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  expect(teamHasHistory(store, 'T1')).toBe(false)
  openTeamDefaultLayout(pm, store, 'T1')
  expect(teamHasHistory(store, 'T1')).toBe(true)
})

test('daily-notes calendar click in each split pane sets that pane\'s own day, independently of the other pane', () => {
  const { store, pm } = setup()
  pm.registerModule('daily', renderDailyNotes)
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  store.updateNav((d) => { d.nav.split = true })

  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } })

  function clickDay(paneIdx: 0 | 1, day: string): void {
    // Only the last `.tt-calendar-grid` in the pane is the current month —
    // showPrevMonth stacks a read-and-click-able previous-month grid above it.
    const grids = document.querySelectorAll<HTMLElement>(`[data-pane-idx="${paneIdx}"] .tt-calendar-grid`)
    const currentGrid = grids[grids.length - 1]
    if (!currentGrid) throw new Error(`no calendar grid found in pane ${paneIdx}`)
    const btn = Array.from(currentGrid.querySelectorAll<HTMLButtonElement>('.tt-calendar-day:not(.tt-calendar-day-blank)'))
      .find((b) => b.firstChild?.textContent === day)
    if (!btn) throw new Error(`day "${day}" not found in pane ${paneIdx}`)
    btn.click()
  }

  clickDay(0, '15')
  clickDay(1, '20')

  expect(currentLoc(store.doc.nav.panes[0])).toEqual({ teamId: 'T1', ref: { kind: 'daily', date: '2026-07-15' } })
  expect(currentLoc(store.doc.nav.panes[1])).toEqual({ teamId: 'T1', ref: { kind: 'daily', date: '2026-07-20' } })
})

test('openInPane resolves conflicts by focusing the other pane and shows a toast (split only — see unsplit tests below)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.toggleSplit() // the same-module-in-both-panes conflict only applies while both panes are visible
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.openInPane(0, locA)
  pm.openInPane(1, locB)
  expect(store.doc.nav.focusedPane).toBe(1)

  // Same Loc already open in pane 0 -> pane 1 should refuse and focus pane 0 instead.
  pm.openInPane(1, locA)
  expect(store.doc.nav.focusedPane).toBe(0)
  expect(store.doc.nav.panes[1]).toEqual({ history: [locB], index: 0 }) // untouched
  expect(document.querySelector('.tt-toast')).not.toBeNull()
})

test('openInPane({ force: true }) bypasses the same-module conflict guard entirely', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.toggleSplit()
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }

  pm.openInPane(0, locA)
  // Without force this would silently refuse (focusOther) and leave pane 1 untouched,
  // since both panes would show the same module kind for the same team.
  pm.openInPane(1, locA, { force: true })

  expect(document.querySelector('.tt-toast')).toBeNull()
  expect(store.doc.nav.focusedPane).toBe(1)
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(locA)
})

test('unsplit: opening a module in pane 0 succeeds even if pane 1 (hidden) has that exact module stashed as current', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit()
  pm.openInPane(1, locB) // stash something in pane 1 while it's still visible
  pm.toggleSplit() // back to unsplit — pane 1 is now hidden but still holds locB

  // Previously this would silently refuse (focusOther) and hand focus to the
  // now-invisible pane 1 — the bug was that the conflict check ran at all
  // while pane 1 is hidden.
  pm.openInPane(0, locB)

  expect(document.querySelector('.tt-toast')).toBeNull()
  expect(store.doc.nav.focusedPane).toBe(0)
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
})

test('unsplit: opening a module in pane 0 that matches pane 1\'s stashed current Loc steps pane 1 back to avoid a duplicate on re-split', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit()
  pm.openInPane(1, locA)
  pm.openInPane(1, locB) // pane 1 history: [locA, locB], current = locB
  pm.toggleSplit() // unsplit; pane 1 hidden, still "current" = locB

  pm.openInPane(0, locB) // now pane 0 also shows locB

  // Pane 1 stepped back to its own previous entry (locA) instead of keeping
  // locB, so a later re-split doesn't show the same module in both panes.
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(locA)
})

describe('narrow window (split force-hidden by setSplitSpaceConstrained): the hidden pane 1 must not trap navigation', () => {
  // Same bug class as the manual-unsplit tests above, reached through the
  // transient width-forced hide instead: nav.split stays true there, but pane 1
  // is just as invisible, so the same-module-in-both-panes guard must not run.
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  function splitWithBOnRight(): { store: Store; pm: PaneManager } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.toggleSplit()
    pm.openInPane(0, locA)
    pm.openInPane(1, locB)
    return { store, pm }
  }

  test('opening in pane 0 the module the hidden pane 1 holds shows it in pane 0, with no "already open" toast and no focus hand-off', () => {
    const { store, pm } = splitWithBOnRight()
    pm.setSplitSpaceConstrained(true)
    expect(store.doc.nav.split).toBe(true) // persisted flag untouched — the trap

    pm.openInPane(0, locB)

    expect(document.querySelector('.tt-toast')).toBeNull()
    expect(store.doc.nav.focusedPane).toBe(0)
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
  })

  test('pane 1 steps back so widening the window does not reveal the same module twice', () => {
    const { store, pm } = splitWithBOnRight()
    pm.setSplitSpaceConstrained(true)

    pm.openInPane(0, locB)
    pm.setSplitSpaceConstrained(false) // window widens: both panes visible again

    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
    expect(currentLoc(store.doc.nav.panes[1])).not.toEqual(locB)
  })

  test('while both panes are visible the guard still fires (the fix must not loosen the normal split case)', () => {
    const { store, pm } = splitWithBOnRight()
    pm.setSplitSpaceConstrained(true)
    pm.setSplitSpaceConstrained(false)

    pm.openInPane(0, locB)

    expect(document.querySelector('.tt-toast')).not.toBeNull()
    expect(store.doc.nav.focusedPane).toBe(1)
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locA)
  })
})

describe('narrow window: the pane in use stays in view, and focus never lands on the hidden pane', () => {
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }
  const locC: Loc = { teamId: 'T1', ref: { kind: 'risks' } }
  const kind = (store: Store, i: 0 | 1): string | undefined => currentLoc(store.doc.nav.panes[i])?.ref.kind

  /** Split view, A on the left, B on the right, focus on `focus`. */
  function splitAB(focus: 0 | 1): { store: Store; pm: PaneManager } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.toggleSplit()
    pm.openInPane(0, locA)
    pm.openInPane(1, locB)
    if (focus === 0) setFocusedPane(store, 0)
    return { store, pm }
  }

  test('narrowing while working in pane 2 brings that module into the visible pane and focuses it', () => {
    const { store, pm } = splitAB(1)
    // Distinguishable renderers, so the test can see what each body really shows.
    for (const k of ['actions', 'milestones'] as const) {
      pm.registerModule(k, (container) => { container.textContent = `module:${k}` })
    }
    pm.renderAll()
    const body0 = document.querySelectorAll('.tt-pane-body')[0] as HTMLElement
    expect(body0.textContent).toBe('module:actions')

    pm.setSplitSpaceConstrained(true)

    expect(store.doc.nav.split).toBe(true)
    expect(store.doc.nav.focusedPane).toBe(0)
    expect(kind(store, 0)).toBe('milestones')
    expect(body0.textContent).toBe('module:milestones') // really re-rendered, not just nav state
  })

  test('widening again puts both panes back as they were, with focus back on pane 2', () => {
    const { store, pm } = splitAB(1)
    pm.setSplitSpaceConstrained(true)

    pm.setSplitSpaceConstrained(false)

    expect(kind(store, 0)).toBe('actions')
    expect(kind(store, 1)).toBe('milestones')
    expect(store.doc.nav.focusedPane).toBe(1)
  })

  test('narrowing while working in pane 1 changes nothing', () => {
    const { store, pm } = splitAB(0)
    const before = structuredClone(store.doc.nav)

    pm.setSplitSpaceConstrained(true)

    expect(store.doc.nav).toEqual(before)
  })

  test('after narrowing, a palette-style open into the focused pane lands in the visible pane', () => {
    const { store, pm } = splitAB(1)
    pm.setSplitSpaceConstrained(true)

    pm.openInFocused(locC)

    expect(kind(store, 0)).toBe('risks')
    expect(store.doc.nav.focusedPane).toBe(0)
  })

  test('navigating while narrow wins over the restore: widening keeps what was opened', () => {
    const { store, pm } = splitAB(1)
    pm.setSplitSpaceConstrained(true)
    pm.openInFocused(locC)

    pm.setSplitSpaceConstrained(false)

    expect(kind(store, 0)).toBe('risks')
    expect(kind(store, 1)).toBe('milestones')
  })

  test('Alt+Right (setFocusedPane to pane 2) is refused while pane 2 is hidden', () => {
    const { store, pm } = splitAB(0)
    pm.setSplitSpaceConstrained(true)

    expect(setFocusedPane(store, 1)).toBe(false)
    expect(store.doc.nav.focusedPane).toBe(0)
  })

  test('Alt+Right is refused in a manually un-split view too, and works again once split', () => {
    const { store, pm } = splitAB(0)
    pm.toggleSplit() // unsplit by hand
    expect(setFocusedPane(store, 1)).toBe(false)
    expect(store.doc.nav.focusedPane).toBe(0)

    pm.toggleSplit()
    expect(setFocusedPane(store, 1)).toBe(true)
  })

  test('Alt+Down (swap) is refused while pane 2 is hidden, leaving contents and focus alone', () => {
    const { store, pm } = splitAB(0)
    pm.setSplitSpaceConstrained(true)

    expect(swapPaneSides(store)).toBe(false)

    expect(kind(store, 0)).toBe('actions')
    expect(kind(store, 1)).toBe('milestones')
    expect(store.doc.nav.focusedPane).toBe(0)
  })

  test('switching to a team remembered as split, while narrow, focuses the visible pane', () => {
    const { store, pm } = splitAB(0)
    addTeam(store, 'T2')
    store.updateNav((d) => { d.nav.teamSplit.T2 = true })
    pm.setSplitSpaceConstrained(true)

    restoreTeamLayout(pm, store, 'T2')

    expect(store.doc.nav.activeTeamId).toBe('T2')
    expect(store.doc.nav.focusedPane).toBe(0)
  })

  test('team switch while wide still focuses pane 2 for a team remembered as split (the rule only applies while hidden)', () => {
    const { store, pm } = splitAB(0)
    addTeam(store, 'T2')
    store.updateNav((d) => { d.nav.teamSplit.T2 = true })

    restoreTeamLayout(pm, store, 'T2')

    expect(store.doc.nav.focusedPane).toBe(1)
  })
})

test('toggleSplit resets focusedPane to 0 when un-splitting, so it never points at the now-hidden pane 1', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.toggleSplit()
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'actions' } })
  expect(store.doc.nav.focusedPane).toBe(1)

  pm.toggleSplit() // back to unsplit
  expect(store.doc.nav.focusedPane).toBe(0)
})

test('un-splitting while pane 1 is focused, then re-splitting without navigating, restores pane 0\'s original content instead of leaving both panes on pane 1\'s content', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB) // focuses pane 1

  pm.toggleSplit() // "expand the right pane": unsplit, pane 0 pulls in pane 1's (B) content
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)

  pm.toggleSplit() // back to split — previously this left both panes showing B
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locA)
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(locB)
})

test('clicking the unsplit button in pane 1\'s own bar expands pane 1, even when pane 0 was the last focused pane (regression: click target is the button, not the pane div, so a bubble-phase focus listener used to fire too late)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB)
  // Force focus back onto pane 0 (as if the user last clicked there), then
  // click the unsplit button that lives in pane 1's own bar — expanding
  // pane 1 is exactly what clicking *its* button means, regardless of which
  // pane was focused a moment ago.
  store.updateNav((d) => { d.nav.focusedPane = 0 })

  paneBtn(1, 'tt-pane-split-btn').click()

  expect(store.doc.nav.split).toBe(false)
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
})

test('the split button shows the layout and names what a click opens or closes', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const split = (idx: 0 | 1): HTMLButtonElement => paneBtn(idx, 'tt-pane-split-btn')
  const iconOf = (idx: 0 | 1): string | undefined => Array.from(split(idx).querySelector('.tt-icon')!.classList).find((c) => c.startsWith('tt-icon-') && c !== 'tt-icon-svg')
  const risks = t('en-US', 'module_risks')
  const milestones = t('en-US', 'module_milestones')

  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })
  // Single view, nothing ever opened on the right.
  expect(iconOf(0)).toBe('tt-icon-splitOpen')
  expect(split(0).dataset.split).toBe('false')
  expect(split(0).title).toBe(`${t('en-US', 'pane_split_open_empty_title')} (Alt+↑)`)

  pm.toggleSplit()
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'milestones' } })
  // Split view: each bar fills the other pane's half and names it; no Alt+↑ (it follows focus, not this bar).
  expect(iconOf(0)).toBe('tt-icon-splitShowRight')
  expect(iconOf(1)).toBe('tt-icon-splitShowLeft')
  expect(split(0).dataset.split).toBe('true')
  expect(split(0).title).toBe(t('en-US', 'pane_split_close_right_title', { module: milestones }))
  expect(split(1).title).toBe(t('en-US', 'pane_split_close_left_title', { module: risks }))
  expect(split(0).getAttribute('aria-label')).toBe(split(0).title)

  store.updateNav((d) => { d.nav.focusedPane = 0 })
  pm.toggleSplit()
  // Back to single view: the right pane still holds Milestones, so opening it says so.
  expect(iconOf(0)).toBe('tt-icon-splitOpen')
  expect(split(0).title).toBe(`${t('en-US', 'pane_split_open_title', { module: milestones })} (Alt+↑)`)
})

test('renaming the person the other pane shows updates this bar\'s split tooltip', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => {
    d.nav.activeTeamId = 'T1'
    d.teams[0]!.members.push({ id: 'p1', name: 'Ana', role: '', parentId: null, order: 0, notes: '' })
  })
  pm.toggleSplit()
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })
  pm.openInPane(1, { teamId: 'T1', ref: { kind: 'person', personId: 'p1', group: 'members' } })
  expect(paneBtn(0, 'tt-pane-split-btn').title).toContain('Ana')

  store.update((d) => { d.teams[0]!.members[0]!.name = 'Bia' }, { teamId: 'T1' })

  expect(paneBtn(0, 'tt-pane-split-btn').title).toContain('Bia')
})

test('opening a module already shown in the other pane focuses that pane for real, surviving the click bubbling back up to the pane it started in (regression)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit() // split on
  pm.openInPane(1, locB)
  store.updateNav((d) => { d.nav.focusedPane = 0 })

  // Pick "Milestones" from pane 0's own module menu — a real DOM click whose
  // target is nested inside pane 0's bar, so it bubbles back up through pane
  // 0's wrapper after openInPane's focusOther branch runs.
  paneBtn(0, 'tt-pane-modules-btn').click()
  const milestonesItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pane-idx="0"] .tt-pane-menu-item'))
    .find((b) => b.querySelector('.tt-pane-menu-label')?.textContent === `${t('en-US', 'module_milestones')}`)
  if (!milestonesItem) throw new Error('milestones menu item not found')
  milestonesItem.click()

  expect(document.querySelector('.tt-toast')).not.toBeNull()
  expect(store.doc.nav.focusedPane).toBe(1)
})

test('pane module dropdown is a flat, icon-prefixed list of the 7 whole-board modules, no Person entry', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  const items = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pane-idx="0"] .tt-pane-menu-item'))

  expect(items.map((b) => b.querySelector('.tt-pane-menu-label')?.textContent)).toEqual([
    `${t('en-US', 'module_general_notes')}`,
    `${t('en-US', 'module_daily')}`,
    `${t('en-US', 'module_stakeholders')}`,
    `${t('en-US', 'module_members')}`,
    `${t('en-US', 'module_actions')}`,
    `${t('en-US', 'module_milestones')}`,
    `${t('en-US', 'module_risks')}`,
  ])
})

test('pane module dropdown always shows an F2..F8 hotkey hint per row, in order (F1 is Help)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  const hints = Array.from(document.querySelectorAll<HTMLElement>('[data-pane-idx="0"] .tt-pane-menu-hotkey'))

  expect(hints.map((h) => h.textContent)).toEqual(['F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'])
})

describe('module tabs (CSS picks tabs or the dropdown by pane width; both are always in the bar)', () => {
  const tabs = (idx: 0 | 1): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`[data-pane-idx="${idx}"] .tt-pane-tab`))
  const withTeam = (): { store: Store; pm: PaneManager } => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    return { store, pm }
  }

  test('seven tabs in dropdown order, an F-key hint on each, the current module marked', () => {
    const { pm } = withTeam()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    expect(tabs(0).map((b) => b.getAttribute('aria-label'))).toEqual([
      t('en-US', 'module_general_notes'), t('en-US', 'module_daily'), t('en-US', 'module_stakeholders'), t('en-US', 'module_members'),
      t('en-US', 'module_actions'), t('en-US', 'module_milestones'), t('en-US', 'module_risks'),
    ])
    expect(tabs(0).map((b) => b.title.match(/\(F\d\)$/)?.[0])).toEqual(['(F2)', '(F3)', '(F4)', '(F5)', '(F6)', '(F7)', '(F8)'])
    expect(tabs(0).map((b) => b.getAttribute('aria-current'))).toEqual([null, null, null, null, 'true', null, null])
    expect(tabs(0).map((b) => b.querySelector<HTMLElement>('.tt-pane-tab-key')?.dataset.key)).toEqual(['F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'])
    // Drawn by CSS, so it never joins the tab's visible label text.
    expect(tabs(0).map((b) => b.querySelector('.tt-pane-tab-key')?.textContent)).toEqual(['', '', '', '', '', '', ''])
    expect(tabs(0)[4]!.getAttribute('aria-keyshortcuts')).toBe('F6')
  })

  test('clicking a tab opens that module in its own pane', () => {
    const { store, pm } = withTeam()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    tabs(0)[5]!.click()
    expect(currentLoc(store.doc.nav.panes[0])).toEqual({ teamId: 'T1', ref: { kind: 'milestones' } })
    expect(tabs(0)[5]!.getAttribute('aria-current')).toBe('true')
  })

  test('the current daily tab carries the full title (with the date)', () => {
    const { pm } = withTeam()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    const cur = tabs(0)[1]!
    expect(cur.querySelector('.tt-pane-tab-label')!.textContent).toContain('07/01/2026')
    expect(tabs(0)[0]!.querySelector('.tt-pane-tab-label')!.textContent).toBe(t('en-US', 'module_general_notes'))
  })

  test('a person pane gets its own current tab right after its module, which stays marked as the trail', () => {
    const { store, pm } = withTeam()
    store.update((d) => {
      d.teams[0]!.members.push({ id: 'p1', name: 'Ana', role: '', parentId: null, order: 0, notes: '' })
      d.teams[0]!.stakeholders.push({ id: 's1', name: 'Bia', role: '', parentId: null, order: 0, notes: '' })
    })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1' } })
    expect(tabs(0)).toHaveLength(8)
    expect(tabs(0).map((b) => b.getAttribute('aria-current'))).toEqual([null, null, null, null, 'true', null, null, null])
    expect(tabs(0)[3]!.classList.contains('trail')).toBe(true)
    expect(tabs(0)[4]!.textContent).toBe('Ana')
    expect(tabs(0).filter((b) => b.tagName === 'BUTTON').map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '0', '-1', '-1', '-1'])

    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'stakeholders', personId: 's1' } })
    expect(tabs(0)[2]!.classList.contains('trail')).toBe(true)
    expect(tabs(0)[3]!.textContent).toBe('Bia')
    expect(tabs(0)[4]!.classList.contains('trail')).toBe(false)

    tabs(0)[2]!.click() // the module tab leads back out of the person
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'stakeholders' })
  })

  describe('breadcrumb steps', () => {
    /**
     * Ana (members) with two extra notes; Mei Chen (members) with a folder 1:1 prep › Archive and a top-level note;
     * a team tree Projects › Ingress › Q1 › Kickoff, with siblings.
     */
    const withNotes = (): { store: Store; pm: PaneManager } => {
      const { store, pm } = withTeam()
      store.update((d) => {
        const tm = d.teams[0]!
        tm.members.push({
          id: 'p1', name: 'Ana', role: '', parentId: null, order: 0, notes: '',
          notePages: [{ id: 'pn2', kind: 'note', title: 'Feedback', parentId: null, body: '', order: 1 }, { id: 'pn1', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }],
        }, {
          id: 'p2', name: 'Mei Chen', role: '', parentId: null, order: 1, notes: '',
          notePages: [
            { id: 'pf1', kind: 'folder', title: '1:1 prep', parentId: null, body: '', order: 0 },
            { id: 'ploose', kind: 'note', title: 'Loose page', parentId: null, body: '', order: 1 },
            { id: 'pq1', kind: 'note', title: 'Q1', parentId: 'pf1', body: '', order: 0 },
            { id: 'pf2', kind: 'folder', title: 'Archive', parentId: 'pf1', body: '', order: 1 },
            { id: 'pq2', kind: 'note', title: 'Q2', parentId: 'pf1', body: '', order: 2 },
            { id: 'pold', kind: 'note', title: 'Old', parentId: 'pf2', body: '', order: 0 },
          ],
        })
        tm.noteTree = [
          { id: 'f1', kind: 'folder', title: 'Projects', parentId: null, order: 0, body: '' },
          { id: 'top', kind: 'note', title: 'Loose', parentId: null, order: 1, body: '' },
          { id: 'n0', kind: 'note', title: 'Overview', parentId: 'f1', order: 0, body: '' },
          { id: 'f2', kind: 'folder', title: 'Ingress', parentId: 'f1', order: 1, body: '' },
          { id: 'n2', kind: 'note', title: 'Retro', parentId: 'f2', order: 0, body: '' },
          { id: 'f3', kind: 'folder', title: 'Q1', parentId: 'f2', order: 1, body: '' },
          { id: 'n1', kind: 'note', title: 'Kickoff', parentId: 'f3', order: 0, body: '' },
        ]
      })
      return { store, pm }
    }
    const child = (): HTMLElement => document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-pane-tab.child')!
    // The breadcrumb navigates or creates only: none of a note's own actions (they live in the side list), and no
    // New note in the ▾ (a folder step's New note here is the breadcrumb's one way to create).
    const NOTE_ACTIONS = ['Duplicate', 'Copy to…', 'Move to…', 'Rename', 'Delete', t('en-US', 'notes_new_note'), t('en-US', 'notes_new_note_here')]
    const meiLoc = (noteId?: string): Loc =>
      ({ teamId: 'T1', ref: noteId === undefined ? { kind: 'person', group: 'members', personId: 'p2' } : { kind: 'person', group: 'members', personId: 'p2', noteId } })
    const paneBody0 = (): HTMLElement => document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-pane-body')!
    const menuLabels = (): string[] => Array.from(document.querySelectorAll('.tt-context-menu-item'))
      .map((b) => b.textContent ?? '')
    const currentLabels = (): string[] => Array.from(document.querySelectorAll('.tt-context-menu-item[aria-current="true"]'))
      .map((b) => b.textContent ?? '')
    const pickMenu = (label: string): void => {
      const item = Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item'))
        .find((b) => b.textContent === label)
      if (!item) throw new Error(`menu item ${label} not found`)
      item.click()
    }
    const fullFolderSteps = (): string[] => Array.from(child().querySelectorAll('.tt-pane-crumbs-full .tt-pane-crumb-folder')).map((b) => b.textContent ?? '')

    test('person extra note shows Members trail, name step and note step', () => {
      const { pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1', noteId: 'pn1' } })
      expect(tabs(0)[3]!.classList.contains('trail')).toBe(true)
      expect(tabs(0)[3]!.getAttribute('aria-current')).toBeNull()
      expect(child().getAttribute('aria-current')).toBe('true')
      expect(child().querySelector('.tt-pane-crumb-person')!.textContent).toBe('Ana')
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe('Career plan')
      expect(child().querySelector('.tt-pane-crumb-menu')!.getAttribute('aria-label')).toBe(t('en-US', 'notes_switch_title'))

      // On Main the name is the last step: plain text, carrying the ▾.
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1' } })
      expect(child().querySelector('.tt-pane-crumb-person')).toBeNull()
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe('Ana')
      expect(child().querySelector('.tt-pane-crumb-menu')).not.toBeNull()
    })

    test('name step opens Main', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1', noteId: 'pn1' } })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-person')!.click()
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'person', group: 'members', personId: 'p1' })
    })

    test('▾ menu lists the person\'s notes with the current one checked', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1', noteId: 'pn1' } })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_person_main'), 'Career plan', 'Feedback'])
      expect(currentLabels()).toEqual(['Career plan'])
      pickMenu('Feedback')
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'person', group: 'members', personId: 'p1', noteId: 'pn2' })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(currentLabels()).toEqual(['Feedback'])
    })

    test('a person note in a folder shows Members › Mei Chen › 1:1 prep › Q1 ▾', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, meiLoc('pq1'))
      expect(tabs(0)[3]!.classList.contains('trail')).toBe(true) // Members
      expect(child().querySelector('.tt-pane-crumb-person')!.textContent).toBe('Mei Chen')
      expect(Array.from(child().querySelectorAll('.tt-pane-crumb-folder')).map((b) => b.textContent)).toEqual(['1:1 prep'])
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe('Q1')
      expect(child().querySelector('.tt-pane-crumb-menu')).not.toBeNull()
      expect(child().getAttribute('title')).toBe('Mei Chen › 1:1 prep › Q1')

      // Two folders or more fold their middle into …, as a team path does.
      pm.openInPane(0, meiLoc('pold'))
      expect(fullFolderSteps()).toEqual(['1:1 prep', 'Archive'])
      const folded = child().querySelector<HTMLElement>('.tt-pane-crumbs-folded')!
      expect(Array.from(folded.querySelectorAll('.tt-pane-crumb-folder')).map((b) => b.textContent)).toEqual(['Archive'])
      folded.querySelector<HTMLButtonElement>('.tt-pane-crumb-ellipsis')!.click()
      expect(menuLabels()).toEqual(['1:1 prep'])

      // A folder renamed elsewhere repaints its step.
      store.update((d) => { d.teams[0]!.members[1]!.notePages!.find((n) => n.id === 'pf2')!.title = 'Archive 2025' }, { teamId: 'T1' })
      expect(fullFolderSteps()).toEqual(['1:1 prep', 'Archive 2025'])

      // The person step still opens Main.
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-person')!.click()
      expect(currentLoc(store.doc.nav.panes[0])).toEqual(meiLoc())
    })

    test('team note shows General notes trail and one step per folder', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
      expect(tabs(0)[0]!.classList.contains('trail')).toBe(true)
      expect(tabs(0)[0]!.getAttribute('aria-current')).toBeNull()
      expect(tabs(0)[0]!.getAttribute('tabindex')).toBe('0')
      expect(fullFolderSteps()).toEqual(['Projects', 'Ingress', 'Q1'])
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe('Kickoff')
      expect(child().querySelector('.tt-pane-crumb-menu')).not.toBeNull()

      // A folder renamed elsewhere repaints its step.
      store.update((d) => { d.teams[0]!.noteTree!.find((n) => n.id === 'f2')!.title = 'Ingress v2' }, { teamId: 'T1' })
      expect(fullFolderSteps()).toEqual(['Projects', 'Ingress v2', 'Q1'])

      tabs(0)[0]!.click() // the trail tab leads back to Team notes, which reads as the trail's last step, as a person's Main does
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general' })
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe(t('en-US', 'notes_team_main'))
      expect(tabs(0)[0]!.classList.contains('trail')).toBe(true)
      expect(tabs(0)[0]!.getAttribute('aria-current')).toBeNull()
    })

    test('Team notes shows a last step whose ▾ lists the top-level notes, Team notes checked, no folders', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general' } })
      expect(child().getAttribute('aria-current')).toBe('true')
      expect(child().querySelectorAll('.tt-pane-crumb-folder')).toHaveLength(0)
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe(t('en-US', 'notes_team_main'))
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_team_main'), 'Loose'])
      expect(currentLabels()).toEqual([t('en-US', 'notes_team_main')])
      pickMenu('Loose')
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general', noteId: 'top' })

      // The reserved id reads as Team notes too, as the pane shows it.
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'main' } })
      expect(child().querySelector('.tt-pane-crumb-current')!.textContent).toBe(t('en-US', 'notes_team_main'))

      // The trail tab, pressed from the keyboard while it already leads here, focuses the content instead of remounting it.
      let mounts = 0
      pm.registerModule('general', () => { mounts++ })
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general' } })
      expect(mounts).toBe(1)
      tabs(0)[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      expect(mounts).toBe(1)

      // Reached from another module by the keyboard, the trail tab keeps the focus (the strip's one Tab stop).
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
      tabs(0)[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general' })
      expect(document.activeElement).toBe(tabs(0)[0])
    })

    test('team note ▾ menu lists its sibling notes, Team notes first at the top level', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'top' } })
      expect(child().querySelectorAll('.tt-pane-crumb-folder')).toHaveLength(0)
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_team_main'), 'Loose'])
      expect(currentLabels()).toEqual(['Loose'])
      pickMenu(t('en-US', 'notes_team_main'))
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general' })
    })

    test('the ▾ menu reads the store when opened, not the team the bar was built from (a delete’s Undo swaps in a copy)', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'top' } })
      // As undo-delete.ts's Undo does: the team object is replaced by a copy. Nothing the bar paints changes, so it is not rebuilt.
      store.update((d) => {
        const copy = structuredClone(d.teams[0]!)
        copy.noteTree!.push({ id: 'back', kind: 'note', title: 'Restored', parentId: null, order: 2, body: '' })
        copy.members[0]!.notePages!.push({ id: 'pn3', kind: 'note', title: 'Restored page', parentId: null, body: '', order: 2 })
        d.teams[0] = copy
      }, { teamId: 'T1' })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_team_main'), 'Loose', 'Restored'])

      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1', noteId: 'pn1' } })
      store.update((d) => {
        const copy = structuredClone(d.teams[0]!)
        copy.members[0]!.notePages!.push({ id: 'pn4', kind: 'note', title: 'Another', parentId: null, body: '', order: 3 })
        d.teams[0] = copy
      }, { teamId: 'T1' })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_person_main'), 'Career plan', 'Feedback', 'Restored page', 'Another'])
    })

    test('the last-step ▾ lists only the notes at its level and no actions', () => {
      const { store, pm } = withNotes()
      // In folder 1:1 prep: its notes only (not the sub-folder, not the top level), the open one checked.
      pm.openInPane(0, meiLoc('pq1'))
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual(['Q1', 'Q2'])
      expect(currentLabels()).toEqual(['Q1'])
      expect(menuLabels().filter((l) => NOTE_ACTIONS.includes(l))).toEqual([])
      pickMenu('Q2')
      expect(currentLoc(store.doc.nav.panes[0])).toEqual(meiLoc('pq2'))

      // At a person's top level: Main first, then the top-level notes (folders excluded).
      pm.openInPane(0, meiLoc())
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual([t('en-US', 'notes_person_main'), 'Loose page'])
      expect(currentLabels()).toEqual([t('en-US', 'notes_person_main')])
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) // close the menu

      // A team note in a folder: the same rule.
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n2' } })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!.click()
      expect(menuLabels()).toEqual(['Retro'])
      expect(currentLabels()).toEqual(['Retro'])
    })

    test('the folder steps are the part that gives way when the bar is short: they shrink and clip, the title and ▾ do not', () => {
      const { pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
      // Structure: the steps sit in their own wrappers, apart from the current title and the ▾.
      const kids = Array.from(child().children)
      const title = child().querySelector('.tt-pane-crumb-current')!
      const menu = child().querySelector('.tt-pane-crumb-menu')!
      expect(kids.indexOf(title)).toBeGreaterThan(kids.indexOf(child().querySelector('.tt-pane-crumbs-folded')!))
      expect(title.closest('.tt-pane-crumbs-steps')).toBeNull()
      expect(menu.closest('.tt-pane-crumbs-steps')).toBeNull()
      // The rules (real overflow is for the e2e: jsdom has no layout).
      const css = readFileSync('styles.css', 'utf-8')
      const rule = (selector: string): string => {
        const at = css.indexOf(`${selector} {`)
        expect(at, selector).toBeGreaterThan(-1)
        return css.slice(at, css.indexOf('}', at))
      }
      expect(rule('.tt-pane-tab.child')).toMatch(/min-width: 0/)
      const steps = rule('.tt-pane-crumbs-steps')
      expect(steps).toMatch(/flex: 0 1 auto/)
      expect(steps).toMatch(/min-width: 0/)
      expect(steps).toMatch(/overflow: hidden/)
      expect(rule('.tt-pane-crumb-folder')).toMatch(/flex: 0 1 auto/)
      expect(rule('.tt-pane-tab.child > .tt-pane-crumb-current, .tt-pane-tab.child > .tt-pane-crumb-menu')).toMatch(/flex: none/)
      // The bar's right group (favorite, split) never shrinks: a deep path squeezed it and the split button spilled out.
      expect(rule('.tt-pane-bar-right')).toMatch(/flex: none/)
    })

    test('on a damaged tree the breadcrumb, the hover path and the list placement agree', () => {
      const { store, pm } = withNotes()
      // X → Z → Y → X is a cycle of folders (all three show at top level); W hangs off Z; K sits under a note.
      store.update((d) => {
        d.teams[0]!.noteTree!.push(
          { id: 'x', kind: 'folder', title: 'X', parentId: 'y', order: 5, body: '' },
          { id: 'y', kind: 'folder', title: 'Y', parentId: 'z', order: 6, body: '' },
          { id: 'z', kind: 'folder', title: 'Z', parentId: 'x', order: 7, body: '' },
          { id: 'w', kind: 'note', title: 'W', parentId: 'z', order: 0, body: '' },
          { id: 'k', kind: 'note', title: 'K', parentId: 'top', order: 8, body: '' },
        )
      })
      const tm = store.doc.teams[0]!
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'w' } })
      expect(Array.from(child().querySelectorAll('.tt-pane-crumb-folder')).map((b) => b.textContent)).toEqual(['Z'])
      expect(notePath(tm, { kind: 'team', teamId: tm.id }, 'w')).toBe('Z › W')
      expect(teamTree(tm).children('z').map((n) => n.id)).toEqual(['w'])
      expect(teamTree(tm).children(null).map((n) => n.id)).toContain('z')
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'k' } })
      expect(child().querySelectorAll('.tt-pane-crumb-folder')).toHaveLength(0)
      expect(notePath(tm, { kind: 'team', teamId: tm.id }, 'k')).toBe('K')
      expect(teamTree(tm).children(null).map((n) => n.id)).toContain('k')
    })

    test('a folder step menu lists sub-folders, notes, Show in list, then New note here', () => {
      const { store, pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
      const tail = [t('en-US', 'notes_reveal_in_list'), t('en-US', 'notes_new_note_here')]
      // The same words in both locales: it shows the folder in the list, it does not "reveal" anything else.
      expect(tail[0]).toBe('Show in list')
      expect(t('pt-BR', 'notes_reveal_in_list')).toBe('Mostrar na lista')
      child().querySelector<HTMLButtonElement>('.tt-pane-crumbs-full .tt-pane-crumb-folder')!.click()
      expect(menuLabels()).toEqual(['Ingress', 'Overview', ...tail])
      pickMenu('Ingress') // a sub-folder shows its own contents in the same menu
      expect(menuLabels()).toEqual(['Q1', 'Retro', ...tail])

      // New note here asks the mounted module to create in that folder (its name dialog first).
      const details: unknown[] = []
      paneBody0().addEventListener(NEW_NOTE_EVENT, (e) => { details.push((e as CustomEvent).detail) })
      pickMenu(t('en-US', 'notes_new_note_here'))
      expect(details).toEqual([{ parentId: 'f2' }])

      child().querySelector<HTMLButtonElement>('.tt-pane-crumbs-full .tt-pane-crumb-folder')!.click()
      pickMenu('Ingress')
      pickMenu('Retro')
      expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general', noteId: 'n2' })
    })

    test('the same folder menu serves person and team folders', () => {
      const { store, pm } = withNotes()
      const tail = [t('en-US', 'notes_reveal_in_list'), t('en-US', 'notes_new_note_here')]
      const reveals: string[] = []
      const creates: unknown[] = []
      pm.openInPane(0, meiLoc('pold'))
      paneBody0().addEventListener(REVEAL_NOTE_FOLDER_EVENT, (e) => { reveals.push((e as CustomEvent<{ folderId: string }>).detail.folderId) })
      paneBody0().addEventListener(NEW_NOTE_EVENT, (e) => { creates.push((e as CustomEvent).detail) })
      const firstStep = (): HTMLButtonElement => child().querySelector<HTMLButtonElement>('.tt-pane-crumbs-full .tt-pane-crumb-folder')!
      expect(firstStep().getAttribute('aria-haspopup')).toBe('menu')
      expect(firstStep().title).toBe(`1:1 prep · ${t('en-US', 'notes_folder_menu_title')}`)
      firstStep().click()
      expect(menuLabels()).toEqual(['Archive', 'Q1', 'Q2', ...tail])
      pickMenu('Archive')
      expect(menuLabels()).toEqual(['Old', ...tail])
      pickMenu(t('en-US', 'notes_reveal_in_list'))
      firstStep().click()
      pickMenu(t('en-US', 'notes_new_note_here'))
      expect(reveals).toEqual(['pf2'])
      expect(creates).toEqual([{ parentId: 'pf1' }])
      firstStep().click()
      pickMenu('Q2')
      expect(currentLoc(store.doc.nav.panes[0])).toEqual(meiLoc('pq2'))

      // A team folder's step: the same items, the same events.
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n2' } })
      firstStep().click()
      expect(menuLabels()).toEqual(['Ingress', 'Overview', ...tail])
      pickMenu(t('en-US', 'notes_new_note_here'))
      expect(creates).toEqual([{ parentId: 'pf1' }, { parentId: 'f1' }])
    })

    test('Show in list dispatches REVEAL_NOTE_FOLDER_EVENT with the folder id', () => {
      const { pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
      const body = document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-pane-body')!
      const heard: string[] = []
      body.addEventListener(REVEAL_NOTE_FOLDER_EVENT, (e) => { heard.push((e as CustomEvent<{ folderId: string }>).detail.folderId) })
      child().querySelector<HTMLButtonElement>('.tt-pane-crumbs-full .tt-pane-crumb-folder')!.click()
      pickMenu(t('en-US', 'notes_reveal_in_list'))
      expect(heard).toEqual(['f1'])
      child().querySelector<HTMLButtonElement>('.tt-pane-crumbs-full .tt-pane-crumb-folder')!.click()
      pickMenu('Ingress')
      pickMenu(t('en-US', 'notes_reveal_in_list'))
      expect(heard).toEqual(['f1', 'f2'])
    })

    test('ellipsis step\'s menu lists the middle folders', () => {
      const { pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
      // Both forms are in the bar; CSS shows the folded one when the bar is short on room.
      const folded = child().querySelector<HTMLElement>('.tt-pane-crumbs-folded')!
      expect(Array.from(folded.querySelectorAll('.tt-pane-crumb-folder')).map((b) => b.textContent)).toEqual(['Q1'])
      folded.querySelector<HTMLButtonElement>('.tt-pane-crumb-ellipsis')!.click()
      expect(menuLabels()).toEqual(['Projects', 'Ingress'])
      pickMenu('Projects') // a hidden step does what its own step would: that folder's contents
      expect(menuLabels()).toEqual(['Ingress', 'Overview', t('en-US', 'notes_reveal_in_list'), t('en-US', 'notes_new_note_here')])

      // One folder has nothing to fold: no ellipsis, no second form.
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n0' } })
      expect(child().querySelector('.tt-pane-crumbs-folded')).toBeNull()
      expect(Array.from(child().querySelectorAll('.tt-pane-crumb-folder')).map((b) => b.textContent)).toEqual(['Projects'])
    })

    test('the step buttons join the strip\'s roving arrows', () => {
      const { pm } = withNotes()
      pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', group: 'members', personId: 'p1', noteId: 'pn1' } })
      const name = child().querySelector<HTMLButtonElement>('.tt-pane-crumb-person')!
      const menu = child().querySelector<HTMLButtonElement>('.tt-pane-crumb-menu')!
      expect(name.getAttribute('tabindex')).toBe('-1')
      expect(menu.getAttribute('tabindex')).toBe('-1')
      tabs(0)[3]!.focus()
      tabs(0)[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(document.activeElement).toBe(name)
      name.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(document.activeElement).toBe(menu)
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      expect(document.activeElement).toBe(tabs(0)[5])
    })
  })

  test('one Tab stop: the current tab (the first when none is), arrows and Home/End move focus', () => {
    const { pm } = withTeam()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    expect(tabs(0).map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '-1', '0', '-1', '-1'])
    tabs(0)[4]!.focus()
    tabs(0)[4]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(document.activeElement).toBe(tabs(0)[5])
    tabs(0)[5]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    expect(document.activeElement).toBe(tabs(0)[0])
    tabs(0)[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(document.activeElement).toBe(tabs(0)[0])
    tabs(0)[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    expect(document.activeElement).toBe(tabs(0)[6])
  })

  test('the tabs are disabled while there is no team', () => {
    const { pm } = setup()
    pm.renderAll()
    for (const b of tabs(0)) expect((b as HTMLButtonElement).disabled).toBe(true)
  })

  test('the title flash lands on the current tab too', () => {
    const { pm } = withTeam()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-09' } }, { flashTitle: true })
    expect(tabs(0)[1]!.querySelector('.tt-pane-tab-label')!.classList.contains('tt-pane-title-flash')).toBe(true)
  })
})

test('ArrowDown/ArrowUp move the highlighted pane-menu row, clamped at both ends', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  const selectedLabel = () => document.querySelector('[data-pane-idx="0"] .tt-pane-menu-item.selected .tt-pane-menu-label')?.textContent

  expect(selectedLabel()).toBe(`${t('en-US', 'module_general_notes')}`)

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  expect(selectedLabel()).toBe(`${t('en-US', 'module_daily')}`)

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  expect(selectedLabel()).toBe(`${t('en-US', 'module_general_notes')}`)

  // Clamped at the top: one more ArrowUp does nothing.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  expect(selectedLabel()).toBe(`${t('en-US', 'module_general_notes')}`)

  // Walk to the bottom (6 more ArrowDowns reaches Risks, the 7th row) and confirm clamping there too.
  for (let i = 0; i < 6; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  expect(selectedLabel()).toBe(`${t('en-US', 'module_risks')}`)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  expect(selectedLabel()).toBe(`${t('en-US', 'module_risks')}`)
})

test('opening the menu highlights the row matching the pane\'s current module', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })

  paneBtn(0, 'tt-pane-modules-btn').click()
  const selected = document.querySelector('[data-pane-idx="0"] .tt-pane-menu-item.selected .tt-pane-menu-label')
  expect(selected?.textContent).toBe(`${t('en-US', 'module_risks')}`)
})

test('Enter commits the highlighted pane-menu row and closes the menu', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) // -> Daily notes
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

  expect(document.querySelector('.tt-pane-menu')).toBeNull()
  expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).toBe('daily')
})

test('Enter/Arrow on the pane menu do not act while a modal is open (e.g. an async save-conflict error appearing over it)', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })

  paneBtn(0, 'tt-pane-modules-btn').click()
  document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tt-modal-overlay' }))

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

  expect(document.querySelector('.tt-pane-menu')).not.toBeNull() // still open, untouched
  expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).toBe('daily') // never navigated
})

test('Escape closes the pane menu without picking anything', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })

  paneBtn(0, 'tt-pane-modules-btn').click()
  expect(document.querySelector('.tt-pane-menu')).not.toBeNull()

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

  expect(document.querySelector('.tt-pane-menu')).toBeNull()
  expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).toBe('actions')
})

test('dispose() while a pane menu is open closes it and drops its document keydown listener', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  expect(document.querySelector('.tt-pane-menu')).not.toBeNull()

  pm.dispose()

  expect(document.querySelector('.tt-pane-menu')).toBeNull()
  // The keydown listener is capture-phase on document; if it survived, this
  // would throw trying to paintSelection into the now-detached menu list.
  expect(() => document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
  )).not.toThrow()
})

test('opening one pane\'s module menu closes the other pane\'s if it was open', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.toggleSplit() // split on
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  expect(document.querySelectorAll('.tt-pane-menu').length).toBe(1)

  paneBtn(1, 'tt-pane-modules-btn').click()
  expect(document.querySelectorAll('.tt-pane-menu').length).toBe(1)
  expect(document.querySelector('[data-pane-idx="0"] .tt-pane-menu')).toBeNull()
  expect(document.querySelector('[data-pane-idx="1"] .tt-pane-menu')).not.toBeNull()
})

test('un-splitting while pane 1 is focused, navigating in the now-single pane, then re-splitting keeps the navigation instead of reverting to pane 0\'s pre-expand content', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }
  const locC: Loc = { teamId: 'T1', ref: { kind: 'risks' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB) // focuses pane 1

  pm.toggleSplit() // unsplit: pane 0 pulls in B
  pm.openInPane(0, locC) // user browses elsewhere while single-pane

  pm.toggleSplit() // back to split — should keep C on the left, not resurrect stashed A
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC)
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(locB)
})

test('un-splitting while pane 1 is focused, then stepping history via navigateFocusedHistory (the Alt+Arrow hotkey path, which bypasses openInPane), then re-splitting keeps the stepped-to entry instead of resurrecting the stash', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB1: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }
  const locB2: Loc = { teamId: 'T1', ref: { kind: 'risks' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB1)
  pm.openInPane(1, locB2) // pane 1 history: [locB1, locB2], index 1, current locB2; focuses pane 1

  pm.toggleSplit() // unsplit: pane 0 pulls in pane 1's (locB2) content
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB2)

  // Real navigation via the Alt+Arrow hotkey path — stepPaneHistory is
  // called directly, not through openInPane, so this exercises the one
  // invalidation site that can't reach into createPaneManager's closure
  // directly (see unsplitStashInvalidators in src/ui/panes.ts).
  navigateFocusedHistory(pm, store, -1)
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB1)

  pm.toggleSplit() // back to split — should keep locB1 (the stepped-to entry), not resurrect stashed A
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB1)
  expect(currentLoc(store.doc.nav.panes[1])).toEqual(locB2)
})

test('invalidateUnsplitStash (the hook sidebar.ts\'s deleteTeam uses, since it prunes nav.panes history directly rather than through openInPane/stepPaneHistory) clears the stash so a later re-split does not resurrect it', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB) // focuses pane 1

  pm.toggleSplit() // unsplit: pane 0 pulls in pane 1's (locB) content
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)

  invalidateUnsplitStash(store) // simulates deleteTeam's direct history mutation
  pm.toggleSplit() // back to split — stash was invalidated, so pane 0 keeps locB instead of resurrecting locA

  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
})

test('pane back/forward buttons are disabled exactly when navigateHistory would return null', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.openInPane(0, locA)
  expect(paneBtn(0, 'tt-pane-back-btn').disabled).toBe(true)
  expect(paneBtn(0, 'tt-pane-fwd-btn').disabled).toBe(true)

  pm.openInPane(0, locB)
  expect(paneBtn(0, 'tt-pane-back-btn').disabled).toBe(false)
  expect(paneBtn(0, 'tt-pane-fwd-btn').disabled).toBe(true)

  paneBtn(0, 'tt-pane-back-btn').click()
  expect(store.doc.nav.panes[0]).toEqual({ history: [locA, locB], index: 0 })
  expect(paneBtn(0, 'tt-pane-back-btn').disabled).toBe(true)
  expect(paneBtn(0, 'tt-pane-fwd-btn').disabled).toBe(false)
})

test('toggleSplit flips nav.split and the grid dataset', () => {
  const { store, pm } = setup()
  expect(store.doc.nav.split).toBe(false)

  pm.toggleSplit()
  expect(store.doc.nav.split).toBe(true)
  expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('true')

  pm.toggleSplit()
  expect(store.doc.nav.split).toBe(false)
  expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('false')
})

describe('setSplitSpaceConstrained (responsive auto-hide)', () => {
  test('hides the grid split without touching persisted nav.split', () => {
    const { store, pm } = setup()
    pm.toggleSplit()
    expect(store.doc.nav.split).toBe(true)

    pm.setSplitSpaceConstrained(true)
    expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('false')
    expect(store.doc.nav.split).toBe(true) // preference untouched, purely visual

    pm.setSplitSpaceConstrained(false)
    expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('true')
  })

  test('manual toggleSplit click wins over an active space-constrained hide', () => {
    const { store, pm } = setup()
    pm.toggleSplit() // split on
    pm.setSplitSpaceConstrained(true) // then narrowed — visually hidden again
    expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('false')

    pm.toggleSplit() // user forces it back open even though still "narrow"

    expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('true')
    expect(store.doc.nav.split).toBe(true)
  })

  test('a later widen (setSplitSpaceConstrained(false)) does not fight a manual unsplit made while narrow', () => {
    const { store, pm } = setup()
    pm.toggleSplit() // split on
    pm.setSplitSpaceConstrained(true) // narrowed
    pm.toggleSplit() // user manually re-shows despite being narrow -> split true, spaceHidden cleared
    pm.toggleSplit() // user then manually unsplits again -> split false
    expect(store.doc.nav.split).toBe(false)

    pm.setSplitSpaceConstrained(false) // window widens back out
    expect(document.querySelector('.tt-panes-grid')?.getAttribute('data-split')).toBe('false')
  })
})

test('navigateFocusedHistory steps the currently focused pane and re-renders', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.openInPane(0, locA)
  pm.openInPane(0, locB) // history [locA, locB], index 1, focused 0

  navigateFocusedHistory(pm, store, -1)
  expect(store.doc.nav.panes[0]).toEqual({ history: [locA, locB], index: 0 })
  expect(paneBtn(0, 'tt-pane-back-btn').disabled).toBe(true)

  // No earlier entry exists: a further back-step is a no-op.
  navigateFocusedHistory(pm, store, -1)
  expect(store.doc.nav.panes[0].index).toBe(0)
})

test('jumpFocusedHistoryToLatest jumps the currently focused pane straight to its newest entry and re-renders', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.openInPane(0, locA)
  pm.openInPane(0, locB) // history [locA, locB], index 1, focused 0
  navigateFocusedHistory(pm, store, -1) // back to locA, index 0
  expect(store.doc.nav.panes[0].index).toBe(0)

  jumpFocusedHistoryToLatest(pm, store)
  expect(store.doc.nav.panes[0]).toEqual({ history: [locA, locB], index: 1 })
  expect(paneBtn(0, 'tt-pane-fwd-btn').disabled).toBe(true)

  // Already at the newest entry: a further jump is a no-op.
  jumpFocusedHistoryToLatest(pm, store)
  expect(store.doc.nav.panes[0].index).toBe(1)
})

test('setFocusedPane focuses the given pane index and reports whether focus actually changed', () => {
  const { store } = setup()
  store.updateNav((d) => { d.nav.split = true }) // pane 1 can only take focus while it is visible
  expect(store.doc.nav.focusedPane).toBe(0)

  expect(setFocusedPane(store, 0)).toBe(false) // already focused pane 0
  expect(setFocusedPane(store, 1)).toBe(true)
  expect(store.doc.nav.focusedPane).toBe(1)
  expect(setFocusedPane(store, 1)).toBe(false) // already focused pane 1
})

test('swapPaneSides swaps the two panes\' contents and moves focus with the content that was focused, but only while split', () => {
  const { store } = setup()
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }
  store.updateNav((d) => {
    d.nav.panes[0] = { history: [locA], index: 0 }
    d.nav.panes[1] = { history: [locB], index: 0 }
    d.nav.focusedPane = 0
  })

  // Unsplit: swapping sides makes no sense with only one side visible.
  expect(swapPaneSides(store)).toBe(false)
  expect(store.doc.nav.panes[0]).toEqual({ history: [locA], index: 0 })

  store.updateNav((d) => { d.nav.split = true })
  expect(swapPaneSides(store)).toBe(true)
  expect(store.doc.nav.panes[0]).toEqual({ history: [locB], index: 0 })
  expect(store.doc.nav.panes[1]).toEqual({ history: [locA], index: 0 })
  expect(store.doc.nav.focusedPane).toBe(1) // focus follows locA, now on the right

  swapPaneSides(store) // swap back
  expect(store.doc.nav.panes[0]).toEqual({ history: [locA], index: 0 })
  expect(store.doc.nav.panes[1]).toEqual({ history: [locB], index: 0 })
  expect(store.doc.nav.focusedPane).toBe(0)
})

test('swapPaneSides invalidates the unsplit stash, so a later re-split does not resurrect it', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }

  pm.toggleSplit() // split on
  pm.openInPane(0, locA)
  pm.openInPane(1, locB) // focuses pane 1

  pm.toggleSplit() // unsplit: pane 0 pulls in pane 1's (locB) content, stashes locA
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)

  store.updateNav((d) => { d.nav.split = true }) // swapPaneSides itself requires split
  swapPaneSides(store) // real navigation into pane 0 while its stash is still pending
  store.updateNav((d) => { d.nav.split = false })

  pm.toggleSplit() // back to split — stash was invalidated, so pane 0 keeps locB, not the resurrected locA
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
})

test('openPaneModuleByIndex opens the row at that position (paneMenuItems order) in the focused pane', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.toggleSplit() // split on
  store.updateNav((d) => { d.nav.focusedPane = 1 })

  openPaneModuleByIndex(pm, store, 5) // 0=daily,1=general,2=stakeholders,3=members,4=actions,5=milestones
  expect(currentLoc(store.doc.nav.panes[1])?.ref.kind).toBe('milestones')
  expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).not.toBe('milestones')
})

test('openPaneModuleByIndex is a no-op with no active team or an out-of-range index', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  const before = currentLoc(store.doc.nav.panes[0])

  openPaneModuleByIndex(pm, store, 99)
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(before)

  store.update((d) => { d.nav.activeTeamId = null })
  openPaneModuleByIndex(pm, store, 0)
  expect(currentLoc(store.doc.nav.panes[0])).toEqual(before)
})

test('shows first-team CTA when doc has no teams, with no pane shell (bars/split) visible', () => {
  setup() // doc.teams = [] by default (createEmptyDocument)
  const grid = document.querySelector('.tt-panes-grid') as HTMLElement
  expect(grid.style.display).toBe('none')
  const cta = document.querySelector('.tt-pane-cta button')
  expect(cta).not.toBeNull()
  expect(cta!.closest('.tt-pane-body')).toBeNull()
  let fired = false
  document.addEventListener('tt-add-team-request', () => { fired = true }, { once: true })
  ;(cta as HTMLButtonElement).click()
  expect(fired).toBe(true)
})

test('creating the first team hides the CTA and shows the pane shell', () => {
  const { store, pm } = setup()
  store.update((d) => {
    d.teams.push({ id: 'T1', name: 'T1', emoji: '🚀', stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {} })
  })
  pm.renderAll()
  const grid = document.querySelector('.tt-panes-grid') as HTMLElement
  expect(grid.style.display).not.toBe('none')
  const noTeams = document.querySelector('.tt-no-teams') as HTMLElement
  expect(noTeams.style.display).toBe('none')
})

test('the pane bar has no print button, and printing an empty pane opens no window', () => {
  const { pm } = setup()
  expect(document.querySelector('.tt-pane-bar-right')!.querySelectorAll('button')).toHaveLength(2) // favorite, split
  const openSpy = vi.spyOn(window, 'open')
  pm.printFocused()
  expect(openSpy).not.toHaveBeenCalled()
})

test('module title/modules button are merged into one trigger: shows current module name, no separate title span, tracks disabled/title with team state', () => {
  const { store, pm } = setup()

  // No active team yet: trigger disabled, tooltip explains why, no title span exists separately.
  const before = paneBtn(0, 'tt-pane-modules-btn')
  expect(before.disabled).toBe(true)
  expect(before.title).toBe(t('en-US', 'pane_no_team'))
  expect(document.querySelector('[data-pane-idx="0"] .tt-pane-title')).toBeNull()

  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })

  const after = paneBtn(0, 'tt-pane-modules-btn')
  expect(after.disabled).toBe(false)
  expect(after.title).toBe(`${t('en-US', 'pane_modules_title')} (F2–F8)`)
  expect(after.textContent).toContain(t('en-US', 'module_risks'))
  expect(document.querySelector('[data-pane-idx="0"] .tt-pane-title')).toBeNull()
})

test('printFocused opens a print window with a header (team/module) and a clone of the pane body, via DOM APIs', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })

  const printSpy = vi.fn()
  const headAppend = vi.fn()
  const bodyAppend = vi.fn()
  const fakeDoc = {
    write: vi.fn(),
    close: vi.fn(),
    head: { appendChild: headAppend },
    body: { append: bodyAppend },
    createElement: (tag: string) => document.createElement(tag),
  }
  const fakeWin = { document: fakeDoc, focus: vi.fn(), print: printSpy } as unknown as Window
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWin)

  pm.printFocused()

  expect(openSpy).toHaveBeenCalled()
  expect(headAppend).toHaveBeenCalled() // app stylesheet clone + print override style
  expect(bodyAppend).toHaveBeenCalledOnce()
  const [header, content] = bodyAppend.mock.calls[0]! as HTMLElement[]
  expect(header!.className).toBe('tt-print-header')
  expect(header!.textContent).toContain('T1')
  expect(content!.className).toBe('tt-print-content')
  expect(printSpy).toHaveBeenCalled()
})

test('printing keeps every select at its current choice, not its first option', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.registerModule('risks', (container) => {
    for (const chosen of ['3', '2', '1']) {
      const s = document.createElement('select')
      for (const v of ['1', '2', '3']) s.appendChild(Object.assign(document.createElement('option'), { value: v, textContent: v }))
      s.value = chosen // a property, as the risks module sets it: no `selected` attribute to clone
      container.appendChild(s)
    }
  })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })

  const bodyAppend = vi.fn()
  const fakeDoc = {
    write: vi.fn(), close: vi.fn(),
    head: { appendChild: vi.fn() },
    body: { append: bodyAppend },
    createElement: (tag: string) => document.createElement(tag),
  }
  vi.spyOn(window, 'open').mockReturnValue({ document: fakeDoc, focus: vi.fn(), print: vi.fn() } as unknown as Window)

  pm.printFocused()

  const content = bodyAppend.mock.calls[0]![1] as HTMLElement
  expect(Array.from(content.querySelectorAll('select')).map((s) => s.value)).toEqual(['3', '2', '1'])
})

test('printing always hides the daily-notes calendar column — it\'s a navigation aid, not printable content', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-10' } })

  const printSpy = vi.fn()
  const headAppend = vi.fn()
  const fakeDoc = {
    write: vi.fn(),
    close: vi.fn(),
    head: { appendChild: headAppend },
    body: { append: vi.fn() },
    createElement: (tag: string) => document.createElement(tag),
  }
  const fakeWin = { document: fakeDoc, focus: vi.fn(), print: printSpy } as unknown as Window
  vi.spyOn(window, 'open').mockReturnValue(fakeWin)

  pm.printFocused()

  const styleEls = headAppend.mock.calls.map((c) => c[0] as HTMLStyleElement).filter((n) => n.tagName === 'STYLE')
  const printOverrideStyle = styleEls.find((s) => s.textContent?.includes('tt-daily-calendar-col'))
  expect(printOverrideStyle).toBeDefined()
  expect(printOverrideStyle!.textContent).toMatch(/\.tt-print-content \.tt-daily-calendar-col\s*\{\s*display:\s*none/)
})

test('openTeamDefaultLayout records split=true in nav.teamSplit for that team', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  openTeamDefaultLayout(pm, store, 'T1')
  expect(store.doc.nav.teamSplit['T1']).toBe(true)
})

test('toggleSplit records the current split state under the active team', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  expect(store.doc.nav.split).toBe(false)

  pm.toggleSplit()
  expect(store.doc.nav.split).toBe(true)
  expect(store.doc.nav.teamSplit['T1']).toBe(true)

  pm.toggleSplit()
  expect(store.doc.nav.split).toBe(false)
  expect(store.doc.nav.teamSplit['T1']).toBe(false)
})

test('toggleSplit does not record anything when no team is active', () => {
  const { store, pm } = setup()
  expect(store.doc.nav.activeTeamId).toBeNull()
  pm.toggleSplit()
  expect(store.doc.nav.teamSplit).toEqual({})
})

test('dispose() removes the document click listener that closes the module menu', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  // dispose() itself now proactively closes any open menu (see the
  // dispose()-while-open test below), so this test can no longer observe
  // the click-listener leak by leaving a menu open across dispose() and
  // checking it survives a stray click — it wouldn't even without a leak.
  // Instead: dispose() first (nothing open yet), then re-open the menu via
  // the still-attached button (dispose() only tears down document-level
  // listeners and module instances, not the pane bar itself) and confirm a
  // stray outside click no longer closes it — proving onDocumentClick
  // specifically was never re-registered/was removed.
  pm.dispose()

  paneBtn(0, 'tt-pane-modules-btn').click()
  expect(document.querySelector('.tt-pane-menu')).not.toBeNull()

  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(document.querySelector('.tt-pane-menu')).not.toBeNull()
})

test('before dispose(), an outside click still closes the module menu', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  store.update((d) => { d.nav.activeTeamId = 'T1' })
  pm.renderAll()

  paneBtn(0, 'tt-pane-modules-btn').click()
  expect(document.querySelector('.tt-pane-menu')).not.toBeNull()

  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(document.querySelector('.tt-pane-menu')).toBeNull()
})

test('renderAll skips the hidden pane, and re-renders it when split turns on', () => {
  const { store, pm } = setup()
  addTeam(store, 't1')
  // Ensure single-pane view.
  if (store.doc.nav.split) pm.toggleSplit()
  expect(store.doc.nav.split).toBe(false)

  const body1 = document.querySelectorAll('.tt-pane-body')[1] as HTMLElement
  const marker = document.createElement('span')
  marker.id = 'hidden-pane-marker'
  body1.appendChild(marker)

  pm.renderAll()
  // Pane 1 is hidden — its body must not have been wiped.
  expect(document.getElementById('hidden-pane-marker')).not.toBeNull()

  pm.toggleSplit()
  // Now visible — it gets a real render, which clears the marker.
  expect(store.doc.nav.split).toBe(true)
  expect(document.getElementById('hidden-pane-marker')).toBeNull()
})

test('un-hiding a space-constrained split re-renders pane 1', () => {
  const { store, pm } = setup()
  addTeam(store, 't1')
  if (!store.doc.nav.split) pm.toggleSplit()
  expect(store.doc.nav.split).toBe(true)

  pm.setSplitSpaceConstrained(true) // narrow window — split force-hidden
  const body1 = document.querySelectorAll('.tt-pane-body')[1] as HTMLElement
  const marker = document.createElement('span')
  marker.id = 'constrained-marker'
  body1.appendChild(marker)

  pm.renderAll() // pane 1 hidden by the space constraint — skipped
  expect(document.getElementById('constrained-marker')).not.toBeNull()

  pm.setSplitSpaceConstrained(false) // window widened — pane 1 visible again
  expect(document.getElementById('constrained-marker')).toBeNull()
})

test('divider drag coalesces mousemoves into one style write per animation frame', () => {
  const { store, pm } = setup()
  addTeam(store, 't1')
  if (!store.doc.nav.split) pm.toggleSplit()

  const frames: FrameRequestCallback[] = []
  const realRaf = window.requestAnimationFrame
  window.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
    frames.push(cb)
    return frames.length
  }) as typeof window.requestAnimationFrame

  try {
    const grid = document.querySelector('.tt-panes-grid') as HTMLElement
    // jsdom has no layout: give the grid a non-zero width so the percentage math runs.
    grid.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 500,
      right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

    const divider = document.querySelector('.tt-pane-divider') as HTMLElement
    divider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))

    const before = grid.style.gridTemplateColumns
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 }))
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 400 }))
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 600 }))

    // Three moves, zero frames run yet: the style must not have been touched.
    expect(grid.style.gridTemplateColumns).toBe(before)
    expect(frames.length).toBe(1) // one frame requested, not three

    frames.forEach((cb) => cb(0))
    // The frame applies the LAST position: 600/1000 = 60%.
    expect(grid.style.gridTemplateColumns).toBe('60fr 6px 40fr')

    document.dispatchEvent(new MouseEvent('mouseup'))
  } finally {
    window.requestAnimationFrame = realRaf
  }
})

test('dispose() during an in-flight divider drag tears down its listeners and pending frame', () => {
  const { store, pm } = setup()
  addTeam(store, 't1')
  if (!store.doc.nav.split) pm.toggleSplit()

  const frames: FrameRequestCallback[] = []
  let canceledFrame: number | null = null
  const realRaf = window.requestAnimationFrame
  const realCaf = window.cancelAnimationFrame
  window.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
    frames.push(cb)
    return frames.length
  }) as typeof window.requestAnimationFrame
  window.cancelAnimationFrame = ((id: number): void => {
    canceledFrame = id
  }) as typeof window.cancelAnimationFrame

  try {
    const grid = document.querySelector('.tt-panes-grid') as HTMLElement
    grid.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 500,
      right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

    const divider = document.querySelector('.tt-pane-divider') as HTMLElement
    divider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 }))
    // A frame is now pending (not yet run): confirms the drag is genuinely in flight.
    expect(frames.length).toBe(1)

    const before = grid.style.gridTemplateColumns

    pm.dispose()

    // dispose() canceled the pending frame — same id requestAnimationFrame returned.
    expect(canceledFrame).toBe(1)

    // The document-level mousemove/mouseup listeners were removed too: a
    // mousemove fired anywhere on the page after dispose() must be inert,
    // not a leftover write into a torn-down PaneManager's grid element.
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 999 }))
    expect(grid.style.gridTemplateColumns).toBe(before)

    // A stray mouseup elsewhere on the page (the scenario the leak protects
    // against) must not throw or resurrect any state.
    expect(() => document.dispatchEvent(new MouseEvent('mouseup'))).not.toThrow()
    expect(grid.style.gridTemplateColumns).toBe(before)
  } finally {
    window.requestAnimationFrame = realRaf
    window.cancelAnimationFrame = realCaf
  }
})

describe('title bar flash — only on an opt-in openInPane', () => {
  function titleSpan(idx: 0 | 1): HTMLElement {
    const el = document.querySelector(`[data-pane-idx="${idx}"] .tt-pane-title-text`)
    if (!el) throw new Error(`title span not found for pane ${idx}`)
    return el as HTMLElement
  }

  test('flashes when openInPane is called with { flashTitle: true }, then clears', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')

    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(false)

    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-09' } }, { flashTitle: true })
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(true)

    pm.renderAll() // one-shot — gone on the next render
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(false)
  })

  test('does not flash on a plain date change (calendar pick / Alt+[ ])', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')

    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } })
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(false)
  })

  test('the flag is per pane', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    pm.toggleSplit()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-05' } })

    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-20' } }, { flashTitle: true })
    expect(titleSpan(1).classList.contains('tt-pane-title-flash')).toBe(true)
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(false)
  })

  test('a focusOther conflict (split, same loc) does not arm the flash', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    pm.toggleSplit()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } })

    // Ask pane 1 to open pane 0's exact loc with flashTitle — resolves to
    // focusOther and returns before the real-navigation path that arms it.
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } }, { flashTitle: true })
    expect(titleSpan(0).classList.contains('tt-pane-title-flash')).toBe(false)
    expect(titleSpan(1).classList.contains('tt-pane-title-flash')).toBe(false)
  })
})

describe('pane history: tooltips, list menu, jump-to-latest, mouse buttons', () => {
  const locA: Loc = { teamId: 'T1', ref: { kind: 'actions' } }
  const locB: Loc = { teamId: 'T1', ref: { kind: 'milestones' } }
  const locC: Loc = { teamId: 'T1', ref: { kind: 'risks' } }
  const label = (kind: 'actions' | 'milestones' | 'risks'): string =>
    `${t('en-US', ({ actions: 'module_actions', milestones: 'module_milestones', risks: 'module_risks' } as const)[kind])}`

  function setupHistory(): { store: Store; pm: PaneManager } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, locA)
    pm.openInPane(0, locB)
    pm.openInPane(0, locC)
    return { store, pm }
  }

  function menuLabels(): string[] {
    return Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.textContent ?? '')
  }

  function rightClick(btn: HTMLElement): void {
    btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  }

  afterEach(() => {
    document.querySelector('.tt-context-menu')?.remove()
    vi.useRealTimers()
  })

  test('back/forward tooltips name the destination and the hotkey, and hint at the history list', () => {
    const { store, pm } = setupHistory()
    navigateFocusedHistory(pm, store, -1) // now on B, with A behind and C ahead
    const back = paneBtn(0, 'tt-pane-back-btn').title
    const fwd = paneBtn(0, 'tt-pane-fwd-btn').title
    expect(back).toContain(`Back to ${label('actions')}`)
    expect(back).toContain('(Alt+Shift+←)')
    expect(back).toContain(t('en-US', 'pane_history_hint'))
    expect(fwd).toContain(`Forward to ${label('risks')}`)
    expect(fwd).toContain('(Alt+Shift+→)')
  })

  test('a disabled direction falls back to the plain title', () => {
    setupHistory()
    const fwd = paneBtn(0, 'tt-pane-fwd-btn').title
    expect(fwd).toContain(t('en-US', 'pane_forward_title'))
    expect(fwd).not.toContain('Forward to')
  })

  test('right-click on back opens the history list, newest first, current entry marked', () => {
    setupHistory()
    rightClick(paneBtn(0, 'tt-pane-back-btn'))
    expect(menuLabels()).toEqual([label('risks'), label('milestones'), label('actions')])
    const current = Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.getAttribute('aria-current'))
    expect(current).toEqual(['true', null, null])
  })

  test('each history entry wears its module icon before the label', () => {
    setupHistory()
    rightClick(paneBtn(0, 'tt-pane-back-btn'))
    const kinds = Array.from(document.querySelectorAll('.tt-context-menu-item')).map((b) => b.querySelector('.tt-kind-icon')?.className ?? '')
    expect(kinds).toHaveLength(3)
    expect(kinds[0]).toContain('tt-kind-risks')
    expect(kinds[1]).toContain('tt-kind-milestones')
    expect(kinds[2]).toContain('tt-kind-actions')
  })

  test('picking an entry jumps the pane straight there without touching the history', () => {
    const { store } = setupHistory()
    rightClick(paneBtn(0, 'tt-pane-back-btn'))
    document.querySelectorAll<HTMLButtonElement>('.tt-context-menu-item')[2]!.click()
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locA)
    expect(store.doc.nav.panes[0]!.history).toHaveLength(3)
  })

  test('the history list is not offered when the pane has fewer than two entries', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, locA)
    rightClick(paneBtn(0, 'tt-pane-back-btn'))
    expect(document.querySelector('.tt-context-menu')).toBeNull()
  })

  test('the list only shows entries of the active team', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    addTeam(store, 'T2')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, locA)
    pm.openInPane(0, { teamId: 'T2', ref: { kind: 'actions' } })
    pm.openInPane(0, locB)
    pm.openInPane(0, locC)
    rightClick(paneBtn(0, 'tt-pane-back-btn'))
    expect(menuLabels()).toEqual([label('risks'), label('milestones'), label('actions')])
  })

  test('press-and-hold opens the list and swallows the click that ends the hold', () => {
    vi.useFakeTimers()
    const { store } = setupHistory()
    const btn = paneBtn(0, 'tt-pane-back-btn')
    btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    vi.advanceTimersByTime(600)
    expect(document.querySelector('.tt-context-menu')).not.toBeNull()
    btn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    btn.click()
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC) // the click did not step back
    paneBtn(0, 'tt-pane-back-btn').click()
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB) // ...but the next one does
  })

  test('a short press does not open the list', () => {
    vi.useFakeTimers()
    setupHistory()
    const btn = paneBtn(0, 'tt-pane-back-btn')
    btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    vi.advanceTimersByTime(200)
    btn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
    vi.advanceTimersByTime(600)
    expect(document.querySelector('.tt-context-menu')).toBeNull()
  })

  test('the jump-to-latest button only exists while the pane is behind its newest entry, and jumps there', () => {
    const { store, pm } = setupHistory()
    expect(document.querySelector('[data-pane-idx="0"] .tt-pane-latest-btn')).toBeNull()
    navigateFocusedHistory(pm, store, -1)
    navigateFocusedHistory(pm, store, -1)
    paneBtn(0, 'tt-pane-latest-btn').click()
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC)
    expect(document.querySelector('[data-pane-idx="0"] .tt-pane-latest-btn')).toBeNull()
  })

  test('mouse side buttons step the focused pane back (4) and forward (5), and are consumed', () => {
    const { store, pm } = setupHistory()
    const dispose = installMouseHistoryButtons(pm, store, () => true)
    const up = (button: number): MouseEvent => {
      const e = new MouseEvent('mouseup', { bubbles: true, cancelable: true, button })
      document.dispatchEvent(e)
      return e
    }
    expect(up(3).defaultPrevented).toBe(true)
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locB)
    up(4)
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC)
    expect(up(0).defaultPrevented).toBe(false)
    dispose()
    up(3)
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC)
  })

  test('mouse side buttons do nothing when the gate says no', () => {
    const { store, pm } = setupHistory()
    const dispose = installMouseHistoryButtons(pm, store, () => false)
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 3 }))
    expect(currentLoc(store.doc.nav.panes[0])).toEqual(locC)
    dispose()
  })
})

describe('pane module menu: current-module check, typeahead, quick-pick', () => {
  function openMenuOn(kind: 'daily' | 'risks' | 'actions'): { store: Store } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, kind === 'daily' ? { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } } : { teamId: 'T1', ref: { kind } })
    paneBtn(0, 'tt-pane-modules-btn').click()
    return { store }
  }
  const key = (k: string): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })) }
  const selected = (): string | null | undefined => document.querySelector('[data-pane-idx="0"] .tt-pane-menu-item.selected .tt-pane-menu-label')?.textContent

  const current = (): boolean[] => Array.from(document.querySelectorAll('[data-pane-idx="0"] .tt-pane-menu-item'))
    .map((r) => r.getAttribute('aria-current') === 'true')

  test('only the current module row is marked current', () => {
    openMenuOn('risks')
    expect(current()).toEqual([false, false, false, false, false, false, true])
  })

  test('a daily note on any date marks the Daily row', () => {
    openMenuOn('daily')
    expect(current()).toEqual([false, true, false, false, false, false, false])
  })

  test('the trigger says whether its menu is open', () => {
    openMenuOn('risks')
    expect(paneBtn(0, 'tt-pane-modules-btn').getAttribute('aria-expanded')).toBe('true')
    key('Escape')
    expect(paneBtn(0, 'tt-pane-modules-btn').getAttribute('aria-expanded')).toBe('false')
  })

  test('the other pane\'s module is not marked', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    store.updateNav((d) => { d.nav.split = true })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'members' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'risks' } })
    paneBtn(0, 'tt-pane-modules-btn').click()
    expect(current()).toEqual([false, false, false, true, false, false, false])
  })

  test('Home/End jump to the first/last row', () => {
    openMenuOn('actions')
    key('End')
    expect(selected()).toBe(`${t('en-US', 'module_risks')}`)
    key('Home')
    expect(selected()).toBe(`${t('en-US', 'module_general_notes')}`)
  })

  test('typing a letter jumps to the next row starting with it, cycling on repeats', () => {
    openMenuOn('daily')
    key('m')
    expect(selected()).toBe(`${t('en-US', 'module_members')}`)
    key('m')
    expect(selected()).toBe(`${t('en-US', 'module_milestones')}`)
    key('m')
    expect(selected()).toBe(`${t('en-US', 'module_members')}`)
    key('q') // no match: selection stays
    expect(selected()).toBe(`${t('en-US', 'module_members')}`)
  })

  test('1..7 open that row directly and close the menu', () => {
    const { store } = openMenuOn('daily')
    key('7')
    expect(document.querySelector('.tt-pane-menu')).toBeNull()
    expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).toBe('risks')
  })

  test('digits beyond the row count and ctrl-modified letters are ignored', () => {
    const { store } = openMenuOn('daily')
    key('8')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true }))
    expect(document.querySelector('.tt-pane-menu')).not.toBeNull()
    expect(currentLoc(store.doc.nav.panes[0])?.ref.kind).toBe('daily')
  })
})

describe('title bar follows a rename made from the other pane', () => {
  function titleText(idx: 0 | 1): string {
    return document.querySelector(`[data-pane-idx="${idx}"] .tt-pane-title-text`)!.textContent!
  }

  test('a person pane\'s title updates when that person is renamed while pane 0 shows something else', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => {
      d.teams[0]!.members.push({ id: 'm1', name: 'Ana', role: '', parentId: null, order: 0, notes: '' })
    })
    store.updateNav((d) => { d.nav.split = true })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'members' } })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members' } })
    expect(titleText(1)).toBe('Ana')

    // Same scope people-tree.ts's rename uses: team only, no sections.
    store.update((d) => { d.teams[0]!.members[0]!.name = 'Ana Maria' }, { teamId: 'T1' })

    expect(titleText(1)).toBe('Ana Maria')
  })

  test('an unrelated mutation does not rebuild the bars', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general' } })
    const bar = document.querySelector('[data-pane-idx="0"] .tt-pane-title-text')
    store.update((d) => { d.teams[0]!.name = 'renamed' }, { teamId: 'T1' })
    expect(document.querySelector('[data-pane-idx="0"] .tt-pane-title-text')).toBe(bar)
  })
})

describe('history skips days with no note', () => {
  test('leaving an empty day drops it from history; a day with a note stays', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.teams[0]!.dailyNotes['2026-07-02'] = 'hello' })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-02' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-03' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'risks' } })

    const dates = store.doc.nav.panes[0].history.flatMap((l) => (l.ref.kind === 'daily' ? [l.ref.date] : []))
    expect(dates).toEqual(['2026-07-02'])
    const p = store.doc.nav.panes[0]
    expect(p.history[p.index]!.ref.kind).toBe('risks')
  })

  test('the day being viewed stays even when empty', () => {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: '2026-07-01' } })
    const p = store.doc.nav.panes[0]
    expect(p.history[p.index]!.ref).toEqual({ kind: 'daily', date: '2026-07-01' })
  })
})

describe('pane favorite star', () => {
  function openRisks(store: Store, pm: PaneManager): void {
    addTeam(store, 't1')
    store.update((d) => { d.nav.activeTeamId = 't1' })
    pm.openInPane(0, { teamId: 't1', ref: { kind: 'risks' } })
  }

  test('is disabled on an empty pane', () => {
    const { store } = setup()
    addTeam(store, 't1')
    expect(paneBtn(0, 'tt-pane-fav-btn').disabled).toBe(true)
  })

  test('click stars the pane: ★, aria-pressed, stored in doc.favorites; click again unstars', () => {
    const { store, pm } = setup()
    openRisks(store, pm)
    const btn = (): HTMLButtonElement => paneBtn(0, 'tt-pane-fav-btn')
    expect(btn().querySelector('.tt-icon-star')).not.toBeNull()
    expect(btn().getAttribute('aria-pressed')).toBe('false')

    btn().click()
    expect(store.doc.favorites).toEqual([{ teamId: 't1', ref: { kind: 'risks' } }])
    expect(btn().querySelector('.tt-icon-starFill')).not.toBeNull()
    expect(btn().getAttribute('aria-pressed')).toBe('true')
    expect(store.dirty).toBe(true)

    btn().click()
    expect(store.doc.favorites).toEqual([])
    expect(btn().querySelector('.tt-icon-star')).not.toBeNull()
  })

  test('the star follows the live store: removing the favorite elsewhere repaints it', () => {
    const { store, pm } = setup()
    openRisks(store, pm)
    paneBtn(0, 'tt-pane-fav-btn').click()
    expect(paneBtn(0, 'tt-pane-fav-btn').querySelector('.tt-icon-starFill')).not.toBeNull()

    store.update((d) => { d.favorites = [] })
    expect(paneBtn(0, 'tt-pane-fav-btn').querySelector('.tt-icon-star')).not.toBeNull()
  })

  test("each pane bar reflects its own location: starring pane 1's location leaves pane 0 unlit", () => {
    const { store, pm } = setup()
    addTeam(store, 't1')
    store.update((d) => { d.nav.activeTeamId = 't1' })
    pm.openInPane(0, { teamId: 't1', ref: { kind: 'risks' } })
    pm.toggleSplit()
    pm.openInPane(1, { teamId: 't1', ref: { kind: 'actions' } })
    store.update((d) => { d.favorites.push({ teamId: 't1', ref: { kind: 'actions' } }) })
    expect(paneBtn(1, 'tt-pane-fav-btn').querySelector('.tt-icon-starFill')).not.toBeNull()
    expect(paneBtn(0, 'tt-pane-fav-btn').querySelector('.tt-icon-star')).not.toBeNull()
  })

  test('a favorite of a deleted team does not light any star', () => {
    const { store, pm } = setup()
    openRisks(store, pm)
    store.update((d) => { d.favorites.push({ teamId: 'gone', ref: { kind: 'risks' } }) })
    expect(paneBtn(0, 'tt-pane-fav-btn').querySelector('.tt-icon-star')).not.toBeNull()
  })
})

describe('switchPane and the item a pane remembers', () => {
  function split(): { store: Store; pm: ReturnType<typeof createPaneManager>; mounts: Record<string, number> } {
    document.body.innerHTML = ''
    stubMatchMedia()
    const store = createStore(createEmptyDocument('en-US'))
    const shell = createShell('en-US')
    document.body.appendChild(shell.root)
    const pm = createPaneManager(shell, store)
    addTeam(store, 'T')
    const mounts: Record<string, number> = {}
    for (const kind of ['actions', 'risks', 'milestones'] as const) {
      pm.registerModule(kind, (container, _loc, ctx) => {
        mounts[kind] = (mounts[kind] ?? 0) + 1
        for (const id of ['1', '2', '3']) {
          const row = document.createElement('div')
          row.setAttribute('data-item-id', `${kind}-${id}`)
          row.setAttribute('tabindex', '0')
          container.appendChild(row)
        }
        if (ctx.paneIdx === ctx.store.doc.nav.focusedPane) (container.firstChild as HTMLElement).focus()
      })
    }
    store.updateNav((d) => { d.nav.activeTeamId = 'T' })
    pm.toggleSplit()
    pm.openBothPanes({ teamId: 'T', ref: { kind: 'actions' } }, { teamId: 'T', ref: { kind: 'risks' } }, 0)
    return { store, pm, mounts }
  }
  const item = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!

  test('switching panes remounts nothing, and each pane gets its focus back', () => {
    const { store, pm, mounts } = split()
    item('actions-2').focus()
    const before = { ...mounts }
    pm.switchPane(1)
    expect(store.doc.nav.focusedPane).toBe(1)
    expect(mounts).toEqual(before)
    expect(document.activeElement).toBe(item('risks-1'))
    item('risks-3').focus()
    pm.switchPane(0)
    expect(document.activeElement).toBe(item('actions-2'))
    pm.switchPane(1)
    expect(document.activeElement).toBe(item('risks-3'))
    expect(mounts).toEqual(before)
  })

  test('a switch to a pane that cannot take focus does nothing', () => {
    const { store, pm } = split()
    pm.toggleSplit()
    item('actions-2').focus()
    pm.switchPane(1)
    expect(store.doc.nav.focusedPane).toBe(0)
  })

  test('coming back to a module lands on the item you left', () => {
    const { store, pm } = split()
    pm.toggleSplit()
    item('actions-3').focus()
    pm.openInFocused({ teamId: 'T', ref: { kind: 'milestones' } })
    expect(document.activeElement).toBe(item('milestones-1'))
    navigateFocusedHistory(pm, store, -1)
    expect(document.activeElement).toBe(item('actions-3'))
  })

  // A stand-in org chart (one focusable box per person, the first focused on mount like the real one) and person page.
  function registerPeople(pm: ReturnType<typeof createPaneManager>): void {
    pm.registerModule('members', (container, _loc, ctx) => {
      for (const id of ['p1', 'p2', 'p3']) {
        const box = document.createElement('div')
        box.setAttribute('data-item-id', id)
        box.setAttribute('tabindex', '0')
        container.appendChild(box)
      }
      if (ctx.paneIdx === ctx.store.doc.nav.focusedPane) (container.firstChild as HTMLElement).focus()
    })
    pm.registerModule('person', (container) => { container.appendChild(document.createElement('div')) })
  }
  const person = (personId: string) => ({ teamId: 'T', ref: { kind: 'person' as const, personId, group: 'members' as const } })

  test('a person opened from outside the org chart (fast switch, due list, search) is where the chart lands on Back', () => {
    const { store, pm } = split()
    registerPeople(pm)
    pm.toggleSplit()
    pm.openInFocused({ teamId: 'T', ref: { kind: 'members' } })
    expect(document.activeElement).toBe(item('p1'))
    pm.openInFocused(person('p3'))
    navigateFocusedHistory(pm, store, -1)
    expect(document.activeElement).toBe(item('p3'))
  })

  test('the org chart in the other pane lands on the person just opened beside it', () => {
    const { pm } = split()
    registerPeople(pm)
    pm.openBothPanes({ teamId: 'T', ref: { kind: 'actions' } }, { teamId: 'T', ref: { kind: 'members' } }, 1)
    item('p2').focus()
    pm.switchPane(0)
    pm.openInFocused(person('p3'))
    pm.switchPane(1)
    expect(document.activeElement).toBe(item('p3'))
  })

  test('an item that is gone leaves the module where it put focus', () => {
    const { store, pm } = split()
    pm.toggleSplit()
    item('actions-3').focus()
    pm.openInFocused({ teamId: 'T', ref: { kind: 'milestones' } })
    pm.registerModule('actions', (container) => {
      const row = document.createElement('div')
      row.setAttribute('data-item-id', 'other')
      row.setAttribute('tabindex', '0')
      container.appendChild(row)
      row.focus()
    })
    navigateFocusedHistory(pm, store, -1)
    expect(document.activeElement).toBe(item('other'))
  })
})

test('focusPaneBar lands on the current tab, or the dropdown when the strip is hidden', () => {
  const { store, pm } = setup()
  addTeam(store, 'T')
  store.updateNav((d) => { d.nav.activeTeamId = 'T' })
  pm.registerModule('actions', () => {})
  pm.openInFocused({ teamId: 'T', ref: { kind: 'actions' } })
  const body = document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-pane-body')!
  focusPaneBar(body)
  expect(document.activeElement).toBe(document.querySelector('[data-pane-idx="0"] .tt-pane-tab[tabindex="0"]'))
})

test('requestNewItem reaches the module in that pane', () => {
  const { store, pm } = setup()
  addTeam(store, 'T')
  store.updateNav((d) => { d.nav.activeTeamId = 'T' })
  const heard = vi.fn()
  pm.registerModule('actions', (container) => { container.addEventListener(NEW_ITEM_EVENT, heard) })
  pm.openInFocused({ teamId: 'T', ref: { kind: 'actions' } })
  requestNewItem(0)
  expect(heard).toHaveBeenCalledTimes(1)
})

test('with nothing focused an arrow resumes at the list\'s tab stop, not the first row', () => {
  const { store, pm } = setup()
  addTeam(store, 'T')
  store.updateNav((d) => { d.nav.activeTeamId = 'T' })
  const ctxOf: { ctx?: Parameters<typeof installArrowFallbackFocus>[0]; el?: HTMLElement } = {}
  pm.registerModule('actions', (container, _loc, ctx) => {
    ctxOf.ctx = ctx
    ctxOf.el = container
    for (const stop of ['-1', '0']) {
      const row = container.appendChild(document.createElement('div'))
      row.className = 'row'
      row.setAttribute('tabindex', stop)
    }
  })
  pm.openInFocused({ teamId: 'T', ref: { kind: 'actions' } })
  const stopFallback = installArrowFallbackFocus(ctxOf.ctx!, ctxOf.el!, '.row', ['ArrowDown'])
  ;(document.activeElement as HTMLElement)?.blur?.()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  expect(document.activeElement).toBe(ctxOf.el!.querySelectorAll('.row')[1])
  stopFallback()
})

test('printFocused prints the pane the user is in', () => {
  const { store, pm } = setup()
  addTeam(store, 'T')
  store.updateNav((d) => { d.nav.activeTeamId = 'T' })
  pm.registerModule('actions', () => {})
  pm.openInFocused({ teamId: 'T', ref: { kind: 'actions' } })
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  ;(pm as unknown as { printFocused(): void }).printFocused()
  expect(open).toHaveBeenCalled()
  open.mockRestore()
})

describe('due dots on the module selector', () => {
  const today = (): string => todayIso()
  function setupDue(): { store: Store; pm: PaneManager } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => { d.nav.activeTeamId = 'T1' })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general' } })
    return { store, pm }
  }
  function addAction(store: Store, id: string, dueDate: string): void {
    store.update((d) => {
      d.teams[0]!.actionItems.push({ id, summary: id, status: 'todo', dueDate, assignee: '', order: 0, notes: '', color: 'ledger' })
    }, { teamId: 'T1', sections: ['actions'] })
  }
  function addMilestone(store: Store, date: string): void {
    store.update((d) => {
      d.teams[0]!.milestones.push({ id: 'm', date, title: 'M', done: false, followup: '' })
    }, { teamId: 'T1', sections: ['milestones'] })
  }
  function tab(kind: string): HTMLButtonElement {
    const found = document.querySelector(`[data-pane-idx="0"] .tt-pane-tab .tt-kind-${kind}`)?.closest('button')
    if (!found) throw new Error(`no ${kind} tab`)
    return found
  }
  function menuRow(kind: string): HTMLButtonElement {
    if (!document.querySelector('[data-pane-idx="0"] .tt-pane-menu')) paneBtn(0, 'tt-pane-modules-btn').click()
    const found = document.querySelector(`[data-pane-idx="0"] .tt-pane-menu-item .tt-kind-${kind}`)?.closest('button')
    if (!found) throw new Error(`no ${kind} row`)
    return found
  }
  const dot = (host: Element): Element | null => host.querySelector('.tt-due-dot')
  // The module switcher (closed trigger and menu row) counts; a tab only has room for the dot.
  const count = (host: Element): Element | null => host.querySelector('.tt-due-count')
  const modulesBtn = (): HTMLButtonElement => paneBtn(0, 'tt-pane-modules-btn')

  test('tab shows a red dot and menu row a red count for a module with an overdue item', () => {
    const { store } = setupDue()
    addAction(store, 'a', addDaysIso(today(), -1))
    const tabDot = dot(tab('actions'))
    expect(tabDot).not.toBeNull()
    expect(tabDot!.classList.contains('soon')).toBe(false)
    expect(tabDot!.getAttribute('aria-hidden')).toBe('true')
    // Inside the icon's wrapper, so it sits on the icon, clear of the F-key tag.
    expect(tabDot!.parentElement!.classList.contains('tt-kind-actions')).toBe(true)
    const rowCount = count(menuRow('actions'))
    expect(rowCount?.textContent).toBe('1')
    expect(rowCount!.classList.contains('soon')).toBe(false)
    expect(rowCount!.getAttribute('aria-hidden')).toBe('true')
    expect(dot(menuRow('actions'))).toBeNull()
  })

  test('brass when only due soon; nothing when nothing is due', () => {
    const { store } = setupDue()
    expect(document.querySelectorAll('[data-pane-idx="0"] .tt-due-dot, [data-pane-idx="0"] .tt-due-count')).toHaveLength(0)
    addMilestone(store, today())
    expect(dot(tab('milestones'))!.classList.contains('soon')).toBe(true)
    expect(count(menuRow('milestones'))!.classList.contains('soon')).toBe(true)
    expect(dot(tab('actions'))).toBeNull()
    expect(count(menuRow('actions'))).toBeNull()
  })

  test('members tab dots for an overdue 1:1', () => {
    const { store } = setupDue()
    store.update((d) => {
      d.teams[0]!.members.push({ id: 'p', name: 'Ana', role: '', parentId: null, order: 0, notes: '', oneOnOneEveryDays: 7, lastOneOnOne: addDaysIso(today(), -10) })
    }, { teamId: 'T1', sections: ['people'] })
    expect(dot(tab('members'))!.classList.contains('soon')).toBe(false)
    expect(dot(tab('stakeholders'))).toBeNull()
  })

  test('the closed switcher carries the current module count, as its tab carries the dot', () => {
    const { store, pm } = setupDue()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    addMilestone(store, addDaysIso(today(), -1)) // overdue, but in another module
    expect(dot(tab('milestones'))!.classList.contains('soon')).toBe(false)
    expect(count(modulesBtn())).toBeNull()
    addAction(store, 'a', today()) // due soon, in the current module
    expect(dot(tab('actions'))!.classList.contains('soon')).toBe(true)
    expect(count(modulesBtn())!.classList.contains('soon')).toBe(true)
    expect(count(modulesBtn())!.textContent).toBe('1')
    expect(modulesBtn().title).toContain(` · ${t('en-US', 'pane_due_soon', { soon: '1' })}`)
    addAction(store, 'late', addDaysIso(today(), -2))
    // Overdue and due-soon items together, as the team switcher counts them.
    expect(count(modulesBtn())!.textContent).toBe('2')
    expect(count(modulesBtn())!.classList.contains('soon')).toBe(false)
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'milestones' } })
    expect(count(modulesBtn())!.classList.contains('soon')).toBe(false)
  })

  test('tooltip and aria-label carry the state', () => {
    const { store } = setupDue()
    addAction(store, 'a', addDaysIso(today(), -1))
    addAction(store, 'b', addDaysIso(today(), -3))
    addAction(store, 'c', today())
    const label = t('en-US', 'module_actions')
    const state = t('en-US', 'pane_due_state', { overdue: '2', soon: '1' })
    expect(state).toBe('2 overdue, 1 due soon')
    expect(tab('actions').title).toBe(`${label} (F6) · ${state}`)
    expect(tab('actions').getAttribute('aria-label')).toBe(`${label} · ${state}`)
    const row = menuRow('actions')
    expect(row.title).toBe(`${label} · ${state}`)
    expect(row.getAttribute('aria-label')).toBe(`${label} · ${state}`)
    store.update((d) => { d.teams[0]!.actionItems = d.teams[0]!.actionItems.filter((i) => i.id === 'a') }, { teamId: 'T1', sections: ['actions'] })
    expect(tab('actions').title).toBe(`${label} (F6) · ${t('en-US', 'pane_due_overdue', { overdue: '1' })}`)
    store.update((d) => { d.teams[0]!.actionItems[0]!.dueDate = today() }, { teamId: 'T1', sections: ['actions'] })
    expect(tab('actions').title).toBe(`${label} (F6) · ${t('en-US', 'pane_due_soon', { soon: '1' })}`)
    // Nothing due: today's plain label.
    expect(tab('milestones').title).toBe(`${t('en-US', 'module_milestones')} (F7)`)
    expect(tab('milestones').getAttribute('aria-label')).toBe(t('en-US', 'module_milestones'))
  })

  test('an action-scoped update repaints the dot; a notes-scoped one does not recompute', () => {
    const { store } = setupDue()
    addAction(store, 'a', addDaysIso(today(), 30))
    expect(dot(tab('actions'))).toBeNull()
    const computed = vi.mocked(collectDueItems).mock.calls.length
    store.update((d) => { d.teams[0]!.generalNotes = 'typing' }, { teamId: 'T1', sections: ['notes'] })
    expect(vi.mocked(collectDueItems).mock.calls.length).toBe(computed)
    store.update((d) => { d.teams[0]!.actionItems[0]!.dueDate = addDaysIso(today(), -1) }, { teamId: 'T1', sections: ['actions'] })
    expect(dot(tab('actions'))).not.toBeNull()
    expect(modulesBtn().closest('.tt-pane-bar')!.getAttribute('data-due')).toBe(JSON.stringify([['actions', { overdue: 1, dueSoon: 0 }]]))
  })

  test('dispose unbinds the day-change listener', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 5, 10, 12))
      const { store, pm } = setupDue()
      addAction(store, 'a', '2026-06-10') // due today
      expect(dot(tab('actions'))!.classList.contains('soon')).toBe(true)
      // The day moves while the window sat idle: coming back repaints the dot red.
      vi.setSystemTime(new Date(2026, 5, 11, 12))
      window.dispatchEvent(new Event('focus'))
      expect(dot(tab('actions'))!.classList.contains('soon')).toBe(false)

      pm.dispose()
      // The store subscription is gone too, so this edit repaints nothing; only a live day watcher would pick it up.
      store.update((d) => { d.teams[0]!.actionItems[0]!.dueDate = '2026-06-20' }, { teamId: 'T1', sections: ['actions'] })
      vi.setSystemTime(new Date(2026, 5, 15, 12))
      window.dispatchEvent(new Event('focus'))
      // Still the stale red dot: nothing listened for the day change after dispose.
      expect(dot(tab('actions'))!.classList.contains('soon')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('stale note locations', () => {
  function withNotes(): { store: Store; pm: AppPaneManager; seen: Loc[] } {
    const { store, pm } = setup()
    addTeam(store, 'T1')
    store.update((d) => {
      d.nav.activeTeamId = 'T1'
      const tm = d.teams[0]!
      tm.members.push({ id: 'm1', name: 'Mei', role: '', parentId: null, order: 0, notes: '', notePages: [{ id: 'a', kind: 'note', title: 'Career plan', parentId: null, body: '', order: 0 }] })
      tm.noteTree = [{ id: 'n1', kind: 'note', title: 'Q1 kickoff', parentId: null, order: 0, body: '' }]
    })
    const seen: Loc[] = []
    for (const kind of ['person', 'general'] as const) pm.registerModule(kind, (container, loc) => { seen.push(loc); container.textContent = kind })
    return { store, pm, seen }
  }

  test('a history entry naming a deleted person page opens that person\'s Main, rewritten in place without dirtying', () => {
    const { store, pm, seen } = withNotes()
    const stale: Loc = { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId: 'gone' } }
    store.update(() => {})
    const dirtyBefore = store.dirty
    pm.openInPane(0, stale)
    expect(seen.at(-1)!.ref).toEqual({ kind: 'person', personId: 'm1', group: 'members' })
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'person', personId: 'm1', group: 'members' })
    expect(store.dirty).toBe(dirtyBefore)
  })

  test('a deleted team note opens Team notes; a live one keeps its noteId', () => {
    const { store, pm, seen } = withNotes()
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general', noteId: 'n1' } })
    expect(seen.at(-1)!.ref).toEqual({ kind: 'general', noteId: 'n1' })
    store.update((d) => { d.teams[0]!.noteTree = [] })
    pm.renderAll()
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'general' })
    expect(seen.at(-1)!.ref).toEqual({ kind: 'general' })
  })

  test('two different notes of one person may sit in both panes; the same note is refused', () => {
    const { store, pm } = withNotes()
    store.update((d) => { d.teams[0]!.members[0]!.notePages!.push({ id: 'b', kind: 'note', title: 'Goals', parentId: null, body: '', order: 1 }) })
    pm.toggleSplit()
    const at = (noteId: string): Loc => ({ teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId } })
    pm.openInPane(0, at('a'))
    pm.openInPane(1, at('b'))
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toMatchObject({ noteId: 'a' })
    expect(currentLoc(store.doc.nav.panes[1])!.ref).toMatchObject({ noteId: 'b' })
    pm.openInPane(1, at('a'))
    expect(currentLoc(store.doc.nav.panes[1])!.ref).toMatchObject({ noteId: 'b' })
  })

  test("a stale person page next to that person's Main is blocked like opening Main, and adds no duplicate entry", () => {
    const { store, pm } = withNotes()
    pm.toggleSplit()
    const main: Loc = { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members' } }
    pm.openInPane(1, main)
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
    store.updateNav((d) => { d.nav.focusedPane = 0 })
    const before = store.doc.nav.panes[0].history.length
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId: 'gone' } })
    expect(store.doc.nav.focusedPane).toBe(1)
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual({ kind: 'actions' })
    expect(store.doc.nav.panes[0].history.length).toBe(before)
  })

  /** What each visible pane's body mounted: the fake renderers write their kind, the backstop its placeholder. */
  const bodyText = (idx: 0 | 1): string => document.querySelector(`[data-pane-idx="${idx}"] .tt-pane-body`)!.textContent ?? ''
  const meiMain: Loc = { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members' } }
  const meiPage = (noteId: string): Loc => ({ teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId } })
  const deletePage = (store: Store): void => { store.update((d) => { d.teams[0]!.members[0]!.notePages = [] }, { teamId: 'T1' }) }

  test("a history step onto a deleted page is skipped while the other pane shows that person's Main", () => {
    const { store, pm } = withNotes()
    pm.toggleSplit()
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'stakeholders' } })
    pm.openInPane(1, meiPage('a'))
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'actions' } })
    pm.openInPane(0, meiMain)
    deletePage(store)
    store.updateNav((d) => { d.nav.focusedPane = 1 })
    navigateFocusedHistory(pm, store, -1)
    // Landed past the stale entry (it would show Main, which pane 0 holds), never on a second Main.
    expect(currentLoc(store.doc.nav.panes[1])!.ref).toEqual({ kind: 'stakeholders' })
    expect(bodyText(0)).toBe('person')
    expect(bodyText(1)).not.toBe('person')
  })

  test("switching back to a team whose two panes last held a deleted page and that person's Main lands pane 1 elsewhere", () => {
    const { store, pm } = withNotes()
    addTeam(store, 'T2')
    pm.toggleSplit()
    store.updateNav((d) => { d.nav.teamSplit['T1'] = true })
    pm.openInPane(1, meiPage('a'))
    pm.openInPane(0, meiMain)
    store.updateNav((d) => { d.nav.activeTeamId = 'T2' })
    pm.openBothPanes({ teamId: 'T2', ref: { kind: 'general' } }, { teamId: 'T2', ref: { kind: 'members' } }, 0)
    deletePage(store)
    restoreTeamLayout(pm, store, 'T1')
    expect(currentLoc(store.doc.nav.panes[0])!.ref).toEqual(meiMain.ref)
    expect(currentLoc(store.doc.nav.panes[1])!.ref).toEqual({ kind: 'members' })
    expect(bodyText(1)).not.toBe('person')
  })

  test("backstop: a pane left on a deleted page beside that person's Main shows the gone placeholder, not a second Main", () => {
    const { store, pm } = withNotes()
    pm.toggleSplit()
    pm.openInPane(1, meiPage('a'))
    pm.openInPane(0, meiMain)
    deletePage(store)
    pm.renderAll()
    expect(bodyText(0)).toBe('person')
    expect(bodyText(1)).toBe(t('en-US', 'notes_note_gone'))
    // A deleted team note beside Team notes, likewise.
    store.update((d) => { d.teams[0]!.noteTree!.push({ id: 'n2', kind: 'note', title: 'Retro', parentId: null, order: 1, body: '' }) })
    pm.openInPane(1, { teamId: 'T1', ref: { kind: 'general', noteId: 'n2' } })
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'general' } })
    store.update((d) => { d.teams[0]!.noteTree = [] })
    pm.renderAll()
    expect(bodyText(0)).toBe('general')
    expect(bodyText(1)).toBe(t('en-US', 'notes_note_gone'))
  })

  test("a stale ref equal to the pane's own current entry is a no-op, not a second identical entry", () => {
    const { store, pm } = withNotes()
    const main: Loc = { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members' } }
    pm.openInPane(0, main)
    const before = store.doc.nav.panes[0].history.length
    pm.openInPane(0, { teamId: 'T1', ref: { kind: 'person', personId: 'm1', group: 'members', noteId: 'gone' } })
    expect(store.doc.nav.panes[0].history.length).toBe(before)
  })
})

test('a pane body fades in when it switches module or team, not when it steps within one module', () => {
  const { store, pm } = setup()
  addTeam(store, 'T1')
  addTeam(store, 'T2')
  pm.registerModule('daily', (c) => { c.textContent = 'daily' })
  pm.registerModule('actions', (c) => { c.textContent = 'actions' })
  const body = (): HTMLElement => document.querySelector<HTMLElement>('[data-pane-idx="0"] .tt-pane-body')!
  const today = todayIso()
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: today } })
  expect(body().classList.contains('tt-module-enter')).toBe(false) // the first mount: the app opening is not a switch
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'actions' } })
  expect(body().classList.contains('tt-module-enter')).toBe(true)
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: today } })
  pm.openInPane(0, { teamId: 'T1', ref: { kind: 'daily', date: addDaysIso(today, -1) } })
  expect(body().classList.contains('tt-module-enter')).toBe(false) // a day step stays put
  pm.openInPane(0, { teamId: 'T2', ref: { kind: 'daily', date: today } })
  expect(body().classList.contains('tt-module-enter')).toBe(true)
})

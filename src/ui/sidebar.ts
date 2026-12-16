// src/ui/sidebar.ts
import type { Store } from '../core/store'
import type { Shell } from './shell'
import type { PaneManager } from './panes'
import { invalidateUnsplitStash } from './panes'
import type { Loc, Team } from '../core/types'
import { lastLocForTeam, locsConflict } from '../core/nav'
import { resolveNoteLoc } from '../core/notes'
import { t, todayIso, type Locale } from '../core/i18n'
import { watchDayChange } from './day-change'
import { collectDueItems, teamDueSummary, type DueBuckets, type TeamDue } from '../core/due'
import { updateAppBadge } from '../core/app-badge'
import { scopeTouchesSections, type Section } from '../core/scope'
import { createEmptyTeam, findTeam as docFindTeam, teamLabel } from '../core/document'
import { el, bindOutsideDismiss, clampToViewport, clearClasses, keepRowFocus, rovingRows } from './dom'
import { icon, iconButton } from './icons'
import { showModal, confirmDelete, type ModalButton, type ModalHandle } from './modal'
import { deleteWithUndo, type UndoOffer } from '../core/undo-delete'
import { offerUndoToast } from './undo-toast'
import { blockedByModal, isMoveChord, isPlainKey } from './hotkeys'
import { attachEmojiPicker } from './emoji-picker'
import { paintSelection, clampMove, selectableRowProps } from './select-list'
import { openDuePanel } from './due-panel'
import { revealLoc } from './reveal-loc'
import { fitText } from './fit-text'
import { showContextMenu } from './context-menu'

export interface SidebarActions {
  selectTeam(id: string): void
  /**
   * Re-renders the pane view (main.ts wires this to `pm.renderAll()`).
   * Deleting a team can invalidate what's currently shown — the last team
   * gone means the "no teams" CTA should replace the pane grid entirely —
   * but `store.update()` alone never re-renders panes (that would blow away
   * an in-progress edit's caret on every keystroke elsewhere in the app);
   * `deleteTeam` calls this explicitly right after its nav fixup so the
   * visible pane view actually reflects the new team list.
   */
  renderPanes(): void
}

/**
 * The empty-pane CTA (panes.ts, rendered when `store.doc.teams` is
 * empty) has no reach into sidebar internals like `openAddModal`, so it
 * dispatches this document-level event instead. Exported so panes.ts can
 * reference the same string without either module reaching into the other's
 * implementation.
 */
export const ADD_TEAM_REQUEST_EVENT = 'tt-add-team-request'

export interface SidebarHandle {
  /**
   * Driven by the responsive-layout ResizeObserver (src/ui/responsive.ts):
   * forces the sidebar hidden when the window is too narrow, independent of
   * (and without persisting over) the user's own manual collapse preference
   * (`nav.sidebarCollapsed`). Purely transient — never written to the doc,
   * so a resize alone never marks the file dirty.
   */
  setSpaceConstrained(hidden: boolean): void
  /** The collapse button's action, for the fast switch. */
  toggleCollapsed(): void
  /** The global due button's action, for the fast switch. */
  openDuePanel(): void
  /**
   * Tears down the store subscriptions and the document-level add-team
   * listener. Without this, every close-file → open-file cycle leaked a
   * listener pinning the closed document's store and detached shell DOM.
   */
  dispose(): void
}

export function mountSidebar(shell: Shell, store: Store, pm: PaneManager, actions: SidebarActions): SidebarHandle {
  let dragSrcIndex: number | null = null
  // Transient, in-memory only (see SidebarHandle.setSpaceConstrained) — not
  // part of Doc, so it never persists and never marks the file dirty.
  let spaceHidden = false

  function locale(): Locale {
    return store.doc.prefs.locale
  }

  function effectivelyCollapsed(): boolean {
    return store.doc.nav.sidebarCollapsed || spaceHidden
  }

  /**
   * Manual click always reflects the user's intent immediately: expanding
   * while the sidebar is only hidden because the window is narrow
   * (spaceHidden) clears that transient override too, so it actually
   * reappears — the next auto-hide only re-fires on a fresh downward width
   * crossing (see responsive.ts). Collapsing always sets the persisted
   * preference, regardless of why it was visible.
   */
  function toggleCollapsed(): void {
    const collapsed = effectivelyCollapsed()
    store.updateNav((d) => {
      d.nav.sidebarCollapsed = !collapsed
    })
    if (collapsed) spaceHidden = false
    renderCollapseState()
  }

  // A small panel glyph (outline + a divider, left cell filled when the
  // sidebar is showing) rather than a directional arrow — the pane bar
  // already uses ◀/▶ for history back/forward, and reusing those here read
  // as "navigate", not "show/hide panel".
  const collapseIcon = el('span', { class: 'tt-sidebar-toggle-icon', 'aria-hidden': 'true' })
  const collapseBtn = el(
    'button',
    { class: 'tt-btn tt-sidebar-toggle', type: 'button', onclick: () => toggleCollapsed() },
    collapseIcon
  )

  // Collapsing the sidebar hides the team list's own emoji+name — the only
  // place that showed which team is active — so the header grows a matching
  // indicator (shell's headerCenter slot) that appears exactly when the
  // sidebar is hidden. Driven from renderCollapseState() since that's the
  // one choke point every path that can change "is the sidebar visible"
  // already runs through (manual toggle, responsive auto-hide, and the
  // generic render() below). It doubles as the team switcher's trigger
  // (openTeamSwitcher() below) — with the sidebar's own team list hidden,
  // this pill is the only way left to change teams without a hotkey. Drawn as
  // the shared switcher trigger (styles.css .tt-switcher-trigger), the same
  // control as the pane's module picker (panes.ts).
  const headerTeamIndicatorLabel = el('span', { class: 'tt-header-team-indicator-label tt-switcher-label' })
  const headerTeamIndicatorDueBadge = el('span', {
    class: 'tt-team-due-badge',
    onclick: (e: Event) => {
      e.stopPropagation()
      const team = store.doc.teams.find((tm) => tm.id === store.doc.nav.activeTeamId)
      if (!team) return
      openDuePanel({ locale: locale(), buckets: dueBuckets(), teamId: team.id, teamName: team.name, onOpenItem })
    },
  })
  const headerTeamIndicatorCaret = el('span', { class: 'tt-switcher-chev', 'aria-hidden': 'true' }, icon('chevDown', 12))
  const headerTeamIndicator = el(
    'button',
    {
      class: 'tt-switcher-trigger tt-header-team-indicator', type: 'button',
      'aria-haspopup': 'true', 'aria-expanded': 'false',
      onclick: () => toggleTeamSwitcher(),
    },
    headerTeamIndicatorLabel,
    headerTeamIndicatorDueBadge,
    headerTeamIndicatorCaret
  )
  const headerDueSummaryIcon = el('span', { class: 'tt-header-due-summary-icon', 'aria-hidden': 'true' }, icon('clock', 14))
  const headerDueSummaryDot = el('span', { class: 'tt-header-due-dot', 'aria-hidden': 'true' })
  const headerDueSummary = el(
    'button',
    {
      class: 'tt-header-due-summary', type: 'button',
      onclick: () => openDuePanel({ locale: locale(), buckets: dueBuckets(), onOpenItem }),
    },
    headerDueSummaryIcon,
    headerDueSummaryDot
  )
  const headerTeamIndicatorGroup = el('div', { class: 'tt-header-team-indicator-group' }, headerDueSummary, headerTeamIndicator)

  function renderHeaderTeamIndicator(): void {
    const collapsed = effectivelyCollapsed()
    const team = store.doc.teams.find((tm) => tm.id === store.doc.nav.activeTeamId)
    headerTeamIndicator.classList.toggle('visible', collapsed && !!team)
    headerTeamIndicator.title = t(locale(), 'team_switch_title')
    headerTeamIndicatorDueBadge.title = t(locale(), 'due_team_badge_title')
    // Written only on change: renderCollapseState() runs on every nav mutation,
    // and re-assigning identical text still replaces the node and repaints it.
    if (team) setTextIfChanged(headerTeamIndicatorLabel, teamLabel(team))

    const teamDue = teamDueSummary(dueBuckets())
    const own = team ? teamDue.get(team.id) : undefined
    setTextIfChanged(headerTeamIndicatorDueBadge, own ? String(own.count) : '')
    headerTeamIndicatorDueBadge.classList.toggle('soon', !!own && !own.overdue)

    // The clock stands for every OTHER team (the pill carries this one's own
    // count), so its dot sums them and goes red if any of them is overdue.
    let otherCount = 0
    let otherOverdue = false
    for (const [tid, due] of teamDue) {
      if (tid === team?.id) continue
      otherCount += due.count
      otherOverdue ||= due.overdue
    }
    headerDueSummary.classList.toggle('visible', collapsed && otherCount > 0)
    setTextIfChanged(headerDueSummaryDot, otherCount > 99 ? '99+' : otherCount > 0 ? String(otherCount) : '')
    headerDueSummaryDot.classList.toggle('soon', !otherOverdue)
    const summaryLabel = `${t(locale(), 'due_other_teams_title')}: ${otherCount}`
    headerDueSummary.title = summaryLabel
    headerDueSummary.setAttribute('aria-label', summaryLabel)

    // The pill only exists while the sidebar is hidden — if a resize or the
    // manual toggle just brought the sidebar back, a switcher left open
    // would float over nothing, anchored to a button that's no longer shown.
    if (!collapsed) closeTeamSwitcher()
  }

  let paintedCollapsed: boolean | null = null
  function setTextIfChanged(node: HTMLElement, text: string): void {
    if (node.textContent !== text) node.textContent = text
  }

  function renderCollapseState(): void {
    const collapsed = effectivelyCollapsed()
    shell.setSidebarCollapsed(collapsed)
    // The glyph differs only between the two states; rebuilding its SVG on
    // every nav mutation would repaint an identical icon.
    if (paintedCollapsed !== collapsed) {
      paintedCollapsed = collapsed
      collapseIcon.innerHTML = collapsed
        ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6.25 2.5V13.5"/></svg>'
        : '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6.25 2.5V13.5"/><rect x="1.5" y="2.5" width="4.75" height="11" rx="1" fill="currentColor" opacity=".4" stroke="none"/></svg>'
    }
    collapseBtn.title = t(locale(), collapsed ? 'sidebar_expand_title' : 'sidebar_collapse_title')
    renderHeaderTeamIndicator()
  }

  function setSpaceConstrained(hidden: boolean): void {
    if (spaceHidden === hidden) return
    spaceHidden = hidden
    renderCollapseState()
  }

  // --- header team switcher: a dropdown opened from headerTeamIndicator,
  // letting the collapsed header pick a team the same way the sidebar's own
  // team list would. Rows are the shared switcher row (styles.css
  // .tt-switcher-item, as in the pane's module picker): emoji, name and due
  // badge in the sidebar list's own .tt-team-emoji/-name/-due-badge classes,
  // then the Alt+n shortcut at the right. Structurally modeled on
  // showContextMenu() (context-menu.ts): a fixed-position overlay appended to
  // <body>, dismissed via bindOutsideDismiss (outside click or Escape) —
  // plus arrow-key/Enter navigation via select-list.ts, matching every other
  // dropdown list widget in this app (palette, @ autocomplete, template
  // picker).
  let switcherEl: HTMLElement | null = null
  let switcherListEl: HTMLElement | null = null
  let switcherTeams: Team[] = []
  let switcherSelected = 0
  let unbindSwitcherDismiss: (() => void) | null = null

  function onSwitcherKeydown(e: KeyboardEvent): void {
    // Same reasoning as panes.ts's pane-module dropdown: an async modal
    // (e.g. a save-conflict error) can appear while this popup is still
    // open, and this is a capturing document listener — without this guard
    // Enter here would switch the active team behind the modal.
    if (blockedByModal()) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      switcherSelected = clampMove(switcherSelected, e.key === 'ArrowDown' ? 1 : -1, switcherTeams.length)
      paintSelection(switcherListEl, '.tt-team-switcher-item', switcherSelected)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      pickSwitcherTeam(switcherTeams[switcherSelected])
    }
  }

  function pickSwitcherTeam(team: Team | undefined): void {
    if (!team) return
    closeTeamSwitcher()
    if (team.id !== store.doc.nav.activeTeamId) actions.selectTeam(team.id)
  }

  function closeTeamSwitcher(): void {
    if (!switcherEl) return
    switcherEl.remove()
    switcherEl = null
    switcherListEl = null
    unbindSwitcherDismiss?.()
    unbindSwitcherDismiss = null
    headerTeamIndicator.setAttribute('aria-expanded', 'false')
    document.removeEventListener('keydown', onSwitcherKeydown, true)
  }

  function openTeamSwitcher(): void {
    if (store.doc.teams.length === 0) return
    switcherTeams = store.doc.teams
    const teamDue = teamDueSummary(dueBuckets())
    switcherSelected = Math.max(0, switcherTeams.findIndex((tm) => tm.id === store.doc.nav.activeTeamId))
    switcherListEl = el('div', { class: 'tt-team-switcher-list' })
    switcherTeams.forEach((team, index) => {
      const due = teamDue.get(team.id)
      const isActive = team.id === store.doc.nav.activeTeamId
      const row = el(
        'div',
        {
          ...(isActive ? { 'aria-current': 'true' } : {}),
          ...selectableRowProps({
            class: 'tt-team-switcher-item tt-switcher-item',
            selected: index === switcherSelected,
            onCommit: () => pickSwitcherTeam(team),
            onHover: () => { switcherSelected = index; paintSelection(switcherListEl, '.tt-team-switcher-item', switcherSelected) },
          }),
        },
        el('span', { class: 'tt-team-emoji' }, team.emoji),
        el('span', { class: 'tt-team-name' }, team.name),
        ...(due
          ? [
              el(
                'button',
                {
                  class: dueBadgeClass(due),
                  type: 'button',
                  title: t(locale(), 'due_team_badge_title'),
                  onclick: (e: Event) => {
                    e.stopPropagation()
                    closeTeamSwitcher()
                    openDuePanel({ locale: locale(), buckets: dueBuckets(), teamId: team.id, teamName: team.name, onOpenItem })
                  },
                },
                String(due.count)
              ),
            ]
          : []),
        // Alt+1..9 reach the first nine teams; a later row keeps the empty column so the badges stay aligned.
        el('span', { class: 'tt-switcher-key' }, index < 9 ? `Alt+${index + 1}` : '')
      )
      switcherListEl!.appendChild(row)
    })
    switcherEl = el('div', { class: 'tt-team-switcher-dropdown tt-switcher-menu' }, switcherListEl)
    document.body.appendChild(switcherEl)
    fitText(switcherListEl, '.tt-team-name')
    const rect = headerTeamIndicator.getBoundingClientRect()
    switcherEl.style.left = `${rect.left}px`
    switcherEl.style.top = `${rect.bottom + 4}px`
    // Clamp to the viewport — a long team list can push the dropdown past
    // the bottom edge, and a narrow window can push it past the right edge.
    // Same pattern as ui/context-menu.ts/ui/backlinks-panel.ts's popovers.
    clampToViewport(switcherEl)
    headerTeamIndicator.setAttribute('aria-expanded', 'true')
    unbindSwitcherDismiss = bindOutsideDismiss(
      (target) => !switcherEl!.contains(target) && !headerTeamIndicator.contains(target),
      closeTeamSwitcher
    )
    document.addEventListener('keydown', onSwitcherKeydown, true)
  }

  function toggleTeamSwitcher(): void {
    if (switcherEl) {
      closeTeamSwitcher()
      return
    }
    openTeamSwitcher()
  }

  const contentEl = el('div', { class: 'tt-sidebar-content' })
  const listEl = el('div', { class: 'tt-team-list' })
  // Names shrink before they ellipsize (fit-text.ts). A row built while the
  // sidebar was collapsed or not yet attached measured 0, so the list's own
  // size change — expanding, first layout, a text-size preference — refits it.
  const fitObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fitText(listEl, '.tt-team-name'))
  fitObserver?.observe(listEl)
  const addBtn = el(
    'button',
    {
      class: 'tt-btn tt-team-add-btn',
      type: 'button',
      title: t(locale(), 'team_add_title'),
      onclick: () => openAddModal(),
    },
    icon('plus'),
    el('span', { class: 'tt-team-add-label' }, t(locale(), 'team_add_title'))
  )
  const teamsHeadingEl = el('div', { class: 'tt-sidebar-heading' }, t(locale(), 'sidebar_teams_heading'))

  // Icon and label only: each team row already shows its own due count, this
  // button just opens the all-teams list.
  const dueLabelEl = el('span', { class: 'tt-due-btn-label' })
  const dueBtn = el(
    'button',
    {
      class: 'tt-btn tt-due-btn', type: 'button', title: t(locale(), 'due_badge_title'),
      onclick: () => openDuePanel({ locale: locale(), buckets: dueBuckets(), onOpenItem }),
    },
    icon('clock', 14),
    dueLabelEl
  )

  /**
   * Due buckets are recomputed only when content actually changed (cache
   * cleared in the store.subscribe handler below) or the calendar day rolled
   * over — nav-only re-renders (team switch, active-highlight moves) reuse
   * the cached scan instead of re-walking every team's items.
   */
  let dueCache: { today: string; buckets: DueBuckets } | null = null
  function dueBuckets(): DueBuckets {
    const today = todayIso()
    if (!dueCache || dueCache.today !== today) {
      dueCache = { today, buckets: collectDueItems(store.doc, today) }
    }
    return dueCache.buckets
  }

  // One colour rule for every due badge: red while the team has anything overdue, brass when it is all still ahead.
  function dueBadgeClass(due: TeamDue): string {
    return due.overdue ? 'tt-team-due-badge' : 'tt-team-due-badge soon'
  }

  // A due item always carries an itemId (action or milestone, see core/due.ts),
  // so revealLoc also scrolls to and flashes its card.
  function onOpenItem(loc: Loc): void {
    revealLoc({ store, pm, selectTeam: (id) => actions.selectTeam(id) }, loc)
  }

  // Only toggles visibility — each team's own count already shows next to
  // its name in the list below, so this button doesn't need to repeat it;
  // it's just the way to reach the all-teams panel once any team has items.
  function renderDueBadge(buckets: DueBuckets): void {
    const total = buckets.overdue.length + buckets.dueSoon.length
    dueBtn.classList.toggle('tt-due-empty', total === 0)
    setTextIfChanged(dueLabelEl, t(locale(), 'switcher_due'))
    // OS-level badge (taskbar/dock/launcher icon) only makes sense for an
    // installed PWA — file:// build has no such surface to badge.
    if (__PWA__) updateAppBadge(total)
  }

  shell.sidebar.innerHTML = ''
  contentEl.append(dueBtn, teamsHeadingEl, listEl, addBtn)
  shell.sidebar.append(contentEl)
  // Lives in the header, not the sidebar itself, so collapsing the sidebar
  // frees its full width instead of reserving room for the toggle.
  shell.headerLeft.prepend(collapseBtn)
  shell.headerCenter.appendChild(headerTeamIndicatorGroup)
  renderCollapseState()

  function clearDragOverClasses(): void {
    clearClasses(listEl, '.tt-team-item', 'drag-over-top', 'drag-over-bottom')
  }

  function reorder(srcIndex: number, dropIndex: number, after: boolean): void {
    const targetIndex = dropIndex + (after ? 1 : 0)
    if (targetIndex === srcIndex || targetIndex === srcIndex + 1) return
    store.update((d) => {
      const moved = d.teams.splice(srcIndex, 1)[0]
      if (!moved) return
      let insertAt = targetIndex
      if (srcIndex < targetIndex) insertAt -= 1
      d.teams.splice(insertAt, 0, moved)
    })
  }

  /**
   * Refreshes what a nav-affecting delete/undo can't get from store.update()
   * alone (see SidebarActions.renderPanes's doc comment: store.update() never
   * re-renders panes on its own). Both the forward delete and a later undo
   * rewrite nav.panes[].history/index, so both paths need this — undo's own
   * store.update() call happens inside deleteWithUndo's UndoOffer.undo(),
   * outside this function's control, hence the offer gets wrapped below
   * rather than this being called from a single call site.
   */
  function resyncPanesAfterNavRewrite(): void {
    invalidateUnsplitStash(store) // deleted/restored team's history may be what an unsplit stash is holding onto
    actions.renderPanes()
  }

  function deleteTeam(teamId: string): UndoOffer | null {
    // Unlike every other delete site, this doesn't need structuredClone(team):
    // deleteTeam never calls unlinkRefsInTeam (refs never cross teams — see
    // refs.ts), so the spliced-out Team object is fully detached the moment
    // splice() returns and holding a plain reference to it costs nothing.
    // `nav`, however, is rewritten extensively below (activeTeamId, split,
    // teamSplit, and a two-pass prune of both panes' histories) — that's what
    // gets structuredClone'd and restored.
    const offer = deleteWithUndo(store, (d) => {
      const idx = d.teams.findIndex((tm) => tm.id === teamId)
      if (idx === -1) return null
      const removedTeam = d.teams[idx]!
      const navBefore = structuredClone(d.nav)

      d.teams.splice(idx, 1)
      delete d.nav.teamSplit[teamId]
      // "Next" team: whichever team now sits at the deleted one's old index
      // (i.e. its former next sibling), or the previous one if it was last,
      // or null if the team list is now empty.
      const nextTeamId = d.teams[idx]?.id ?? d.teams[idx - 1]?.id ?? null
      if (d.nav.activeTeamId === teamId) {
        d.nav.activeTeamId = nextTeamId
        if (nextTeamId) d.nav.split = d.nav.teamSplit[nextTeamId] ?? false
      }
      // Two-pass resync: pass 1 prunes the deleted team's entries out of
      // each pane's history and works out what each pane's *current* Loc
      // should become, without committing it yet. Each pane's target is
      // picked from that pane's own independent history — pane 0 and pane 1
      // can coincidentally land on the same module kind for `nextTeamId`
      // even though they never conflicted live (same clash restoreTeamLayout
      // guards against for the ordinary team-switch path, see its own doc
      // comment in panes.ts). Pass 2 resolves that against pane 0's already-
      // decided Loc before either index is actually written.
      type Resolved = { loc: Loc | null; push: Loc | null }
      const resolved: Resolved[] = d.nav.panes.map((pane) => {
        const current = pane.index >= 0 ? pane.history[pane.index] : undefined
        pane.history = pane.history.filter((loc) => loc.teamId !== teamId)
        if (current && current.teamId !== teamId) {
          // Current entry survives the filter (same object reference).
          return { loc: current, push: null }
        }
        // This pane was showing the deleted team (or had nothing open):
        // land it on the newly active team's own most recent Loc in *this*
        // pane's history — i.e. the module it last had open for that team —
        // falling back to the general notes if this pane never had that
        // team open before.
        if (!nextTeamId) return { loc: null, push: null }
        const lastForNext = lastLocForTeam(pane, nextTeamId)
        if (lastForNext) return { loc: lastForNext, push: null }
        const fallback: Loc = { teamId: nextTeamId, ref: { kind: 'general' } }
        return { loc: fallback, push: fallback }
      })

      const loc0 = resolved[0]!.loc
      const loc1 = resolved[1]!.loc
      // Judged as shown: a remembered entry may name a note deleted since, which shows its owner's Main.
      if (nextTeamId && loc1 && locsConflict(resolveNoteLoc(d, loc1), loc0 && resolveNoteLoc(d, loc0))) {
        const membersLoc: Loc = { teamId: nextTeamId, ref: { kind: 'members' } }
        const fallback: Loc = locsConflict(membersLoc, loc0) ? { teamId: nextTeamId, ref: { kind: 'stakeholders' } } : membersLoc
        resolved[1] = { loc: fallback, push: fallback }
      }

      d.nav.panes.forEach((pane, i) => {
        const r = resolved[i]!
        if (r.push) pane.history.push(r.push)
        pane.index = r.loc ? pane.history.indexOf(r.loc) : pane.history.length - 1
      })

      return (d2) => {
        d2.teams.splice(idx, 0, removedTeam)
        d2.nav = navBefore
      }
    })
    resyncPanesAfterNavRewrite()
    if (!offer) return null
    // deleteWithUndo's own store.update() (inside offer.undo()) restores
    // `nav` correctly for anything driven by store.subscribe()/store.onMutate
    // (the sidebar's own team-list render included, since the delete/restore
    // call above passes no scope — "everything changed" per scope.ts, so
    // subscribe() always fires). But pane content is different: per
    // SidebarActions.renderPanes's doc comment, store.update() deliberately
    // never re-renders panes on its own, in either direction — that's why the
    // forward delete above calls resyncPanesAfterNavRewrite() explicitly right
    // after its own store.update(). Undo rewrites nav.panes[].history/index
    // exactly the same way, so it needs the identical follow-up; the offer
    // deleteWithUndo hands back has no hook for that, so it's wrapped here
    // rather than changing how deleteWithUndo itself works.
    return {
      isAvailable: () => offer.isAvailable(),
      undo(): boolean {
        const restored = offer.undo()
        if (restored) resyncPanesAfterNavRewrite()
        return restored
      },
    }
  }

  // One set of handlers on the list instead of five per row: render() rebuilds
  // every row on each content change, and a row's wiring is identical apart
  // from the index it carries in `data-index`. The rows' own buttons (due
  // badge, edit) stopPropagation(), so a click on them never reaches the
  // click handler here. dragover/drop only act when the pointer is over a row,
  // exactly like the per-row listeners they replace (no preventDefault
  // elsewhere, so the gaps in the list are not drop targets).
  const rowStops = rovingRows(listEl, '.tt-team-item')

  function rowOf(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>('.tt-team-item') : null
  }
  function indexOfRow(row: HTMLElement): number {
    return Number(row.dataset.index)
  }
  function isAfterHalf(row: HTMLElement, e: Event): boolean {
    const rect = row.getBoundingClientRect()
    return (e as DragEvent).clientY - rect.top > rect.height / 2
  }

  listEl.addEventListener('click', (e) => {
    const row = rowOf(e.target)
    const team = row ? store.doc.teams[indexOfRow(row)] : undefined
    if (team) actions.selectTeam(team.id)
  })
  // One Tab stop for the list, on the active team (see render): arrows walk it,
  // Enter or Space opens a team, Ctrl+Up/Down is the keyboard's drag. Keys on a
  // row's own buttons stay theirs.
  listEl.addEventListener('keydown', (e) => {
    const ev = e as KeyboardEvent
    const row = rowOf(ev.target)
    if (!row || ev.target !== row) return
    const index = indexOfRow(row)
    const dir = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0
    if (dir !== 0 && isMoveChord(ev)) {
      ev.preventDefault()
      if (store.doc.teams[index + dir]) reorder(index, index + dir, dir > 0)
      return
    }
    if (!isPlainKey(ev)) return
    if (dir !== 0) {
      ev.preventDefault()
      ;(listEl.children[index + dir] as HTMLElement | undefined)?.focus()
      return
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      const team = store.doc.teams[index]
      if (team) actions.selectTeam(team.id)
    }
  })
  listEl.addEventListener('dragstart', (e) => {
    const row = rowOf(e.target)
    if (!row) return
    const index = indexOfRow(row)
    dragSrcIndex = index
    // dragend fires on the source row — which a mid-drag re-render may have
    // detached from the list, so it would never bubble to a listener up here.
    row.addEventListener('dragend', () => {
      dragSrcIndex = null
      clearDragOverClasses()
    }, { once: true })
    const dt = (e as DragEvent).dataTransfer
    if (dt) {
      dt.setData('text/plain', String(index))
      dt.effectAllowed = 'move'
    }
  })
  listEl.addEventListener('dragover', (e) => {
    const row = rowOf(e.target)
    if (!row) return
    e.preventDefault()
    if (dragSrcIndex === null) return
    clearDragOverClasses()
    row.classList.add(isAfterHalf(row, e) ? 'drag-over-bottom' : 'drag-over-top')
  })
  listEl.addEventListener('dragleave', (e) => {
    rowOf(e.target)?.classList.remove('drag-over-top', 'drag-over-bottom')
  })
  listEl.addEventListener('drop', (e) => {
    const row = rowOf(e.target)
    if (!row) return
    e.preventDefault()
    clearDragOverClasses()
    if (dragSrcIndex === null) return
    const srcIndex = dragSrcIndex
    dragSrcIndex = null
    reorder(srcIndex, indexOfRow(row), isAfterHalf(row, e))
  })

  /**
   * Nav-only mutations (pane focus, history steps, team switch, collapse
   * toggle) never change the team list, so rebuilding it is pure churn: only
   * the active highlight and the collapse-dependent header chrome can move.
   * Falls back to a full render() when the rows can't be trusted to mirror the
   * doc (count mismatch) or the calendar day rolled over since the due buckets
   * were computed — the badges (and the OS app badge) must follow the day even
   * if the next change the user makes is only navigation.
   */
  function renderNav(): void {
    const teams = store.doc.teams
    const rowEls = listEl.children
    if (rowEls.length !== teams.length || (dueCache !== null && dueCache.today !== todayIso())) {
      render()
      return
    }
    const activeId = store.doc.nav.activeTeamId
    for (let i = 0; i < teams.length; i++) rowEls[i]!.classList.toggle('active', teams[i]!.id === activeId)
    syncRowStop()
    renderCollapseState()
  }

  /** The active team's row holds the list's one Tab stop, unless the user is walking the list right now. */
  function syncRowStop(): void {
    if (listEl.contains(document.activeElement)) rowStops.refresh()
    else rowStops.setActive(store.doc.nav.activeTeamId)
  }

  function render(): void {
    keepRowFocus(listEl, '.tt-team-item', rebuildList)
    syncRowStop()
  }

  function rebuildList(): void {
    listEl.innerHTML = ''
    // Static chrome tooltips are re-stamped here so a locale change (a store
    // update like any other) refreshes them through the same render path.
    addBtn.title = t(locale(), 'team_add_title')
    addBtn.querySelector('.tt-team-add-label')!.textContent = t(locale(), 'team_add_title')
    teamsHeadingEl.textContent = t(locale(), 'sidebar_teams_heading')
    dueBtn.title = t(locale(), 'due_badge_title')
    renderCollapseState()
    const buckets = dueBuckets()
    renderDueBadge(buckets)
    const teamDue = teamDueSummary(buckets)
    store.doc.teams.forEach((team, index) => {
      const isActive = store.doc.nav.activeTeamId === team.id
      const item = el('div', {
        class: 'tt-team-item' + (isActive ? ' active' : ''),
        draggable: 'true',
        tabindex: '-1',
        'data-index': String(index),
        'data-item-id': team.id,
        ...(index < 9 ? { title: t(locale(), 'team_alt_hint') } : {}),
      })
      const numEl = el('span', { class: 'tt-team-num' }, String(index + 1))
      const emojiEl = el('span', { class: 'tt-team-emoji' }, team.emoji)
      const nameEl = el('span', { class: 'tt-team-name' }, team.name)
      const due = teamDue.get(team.id)
      const teamDueBadgeEl = due
        ? el(
            'button',
            {
              class: dueBadgeClass(due),
              type: 'button',
              title: t(locale(), 'due_team_badge_title'),
              onclick: (e: Event) => {
                e.stopPropagation()
                openDuePanel({ locale: locale(), buckets: dueBuckets(), teamId: team.id, teamName: team.name, onOpenItem })
              },
            },
            String(due.count)
          )
        : null
      const editBtn = iconButton({
        class: 'tt-team-edit-btn',
        title: t(locale(), 'team_edit_title'),
        icon: 'edit',
        size: 12,
        onclick: (e: Event) => {
          e.stopPropagation()
          openEditModal(team)
        },
      })
      item.append(numEl, emojiEl, nameEl, editBtn, ...(teamDueBadgeEl ? [teamDueBadgeEl] : []))

      listEl.appendChild(item)
    })
    fitText(listEl, '.tt-team-name')
  }

  function buildTeamForm(initial?: { name: string; emoji: string }): {
    nameInput: HTMLInputElement
    emojiInput: HTMLInputElement
    errorEl: HTMLElement
    body: HTMLElement
    picker: ReturnType<typeof attachEmojiPicker>
  } {
    const nameInput = el('input', { type: 'text', class: 'tt-input', name: 'tt-team-name', value: initial?.name ?? '' }) as HTMLInputElement
    // No maxlength: it counts UTF-16 code units, which both lets two simple
    // emojis through and blocks single ZWJ emojis — attachEmojiPicker
    // enforces "exactly one grapheme" on input instead.
    const emojiInput = el('input', { type: 'text', class: 'tt-input', name: 'tt-team-emoji', value: initial?.emoji ?? '' }) as HTMLInputElement
    const errorEl = el('div', { class: 'tt-field-error' })
    const body = el(
      'div',
      { class: 'tt-team-form' },
      el('label', { class: 'tt-field' }, t(locale(), 'team_name_label'), nameInput),
      el('label', { class: 'tt-field' }, t(locale(), 'team_emoji_label'), emojiInput),
      errorEl
    )
    const picker = attachEmojiPicker(emojiInput, locale())
    return { nameInput, emojiInput, errorEl, body, picker }
  }

  function openAddModal(): void {
    const { nameInput, emojiInput, errorEl, body, picker } = buildTeamForm()

    const cancelBtn: ModalButton = { label: t(locale(), 'cancel'), icon: 'close', onClick: () => handle.close() }
    const okBtn: ModalButton = {
      label: t(locale(), 'save'),
      primary: true,
      onClick: () => {
        const name = nameInput.value.trim()
        if (!name) {
          errorEl.textContent = t(locale(), 'team_name_required')
          return
        }
        const emoji = emojiInput.value.trim()
        const newTeamId = crypto.randomUUID()
        store.update((d) => {
          d.teams.push(createEmptyTeam(newTeamId, name, emoji, locale()))
        })
        handle.close()
        // A refused write (read-only tab) created nothing: selecting the id
        // would point both panes at a team that doesn't exist.
        if (docFindTeam(store.doc, newTeamId)) actions.selectTeam(newTeamId)
      },
    }
    const handle: ModalHandle = showModal({
      title: t(locale(), 'team_add_title'), body, buttons: [cancelBtn, okBtn],
      onClose: () => picker.dispose(),
    })
    nameInput.focus()
  }

  /** Shared by the edit dialog's Delete button and the row's context menu. */
  function confirmDeleteTeam(team: Team): void {
    confirmDelete(locale(), {
      title: t(locale(), 'team_delete_title'),
      message: t(locale(), 'team_delete_confirm', { name: team.name }),
      confirmLabel: t(locale(), 'team_delete_btn'),
      onConfirm: () => {
        const offer = deleteTeam(team.id)
        offerUndoToast(store, locale(), t(locale(), 'team_deleted_toast', { name: team.name }), offer)
      },
    })
  }

  // Right-click (or the keyboard's menu key / Shift+F10, which fire the same
  // event at the focused row) offers the row's edit and delete.
  listEl.addEventListener('contextmenu', (e) => {
    const row = rowOf(e.target)
    const team = row ? store.doc.teams[indexOfRow(row)] : undefined
    if (!team) return
    e.preventDefault()
    showContextMenu(e.clientX, e.clientY, [
      { label: t(locale(), 'team_edit_title'), icon: icon('edit'), onClick: () => openEditModal(team) },
      { label: t(locale(), 'team_delete_btn'), icon: icon('trash'), danger: true, onClick: () => confirmDeleteTeam(team) },
    ])
  })

  function openEditModal(team: Team): void {
    const { nameInput, emojiInput, errorEl, body, picker } = buildTeamForm({ name: team.name, emoji: team.emoji })

    const cancelBtn: ModalButton = { label: t(locale(), 'cancel'), icon: 'close', onClick: () => handle.close() }
    const deleteBtn: ModalButton = {
      label: t(locale(), 'team_delete_btn'),
      danger: true,
      onClick: () => {
        handle.close()
        confirmDeleteTeam(team)
      },
    }
    const saveBtn: ModalButton = {
      label: t(locale(), 'save'),
      primary: true,
      onClick: () => {
        const name = nameInput.value.trim()
        if (!name) {
          errorEl.textContent = t(locale(), 'team_name_required')
          return
        }
        const emoji = emojiInput.value.trim() || team.emoji
        store.update((d) => {
          const target = docFindTeam(d, team.id)
          if (target) {
            target.name = name
            target.emoji = emoji
          }
        })
        handle.close()
      },
    }
    const handle: ModalHandle = showModal({
      title: t(locale(), 'team_edit_title'), body, buttons: [cancelBtn, deleteBtn, saveBtn],
      onClose: () => picker.dispose(),
    })
    nameInput.focus()
  }

  render()
  /**
   * Everything the sidebar actually displays, as sections. Cross-team by
   * nature (the due badges aggregate over every team), so this filters with
   * `scopeTouchesSections` rather than `scopeAffects` — "only team X changed"
   * still moves X's badge and possibly the global one.
   *
   * - 'teams'      — name, emoji, order, add/delete
   * - 'actions'    — due dates + status feed collectDueItems()
   * - 'milestones' — dates + done feed collectDueItems()
   * - 'people'     — recording a 1:1 or changing a person's cadence moves their
   *                  due date (lastOneOnOne / oneOnOneEveryDays feed collectDueItems())
   * - 'prefs'      — locale (every title string), dueSoonDays (the cutoff) and
   *                  oneOnOneDefaultDays (members' default cadence).
   *                  ui/prefs.ts passes no scope at all today, so this is
   *                  belt-and-braces against it gaining one later.
   *
   * Deliberately absent: 'notes', 'risks', 'templates' — none of
   * them reach the sidebar, and 'notes' is the hot one: every debounced daily-
   * note keystroke used to drop the due cache and rebuild every team row.
   * `nav.sidebarCollapsed` is NOT covered here and must not be — it travels
   * via updateNav(), which bypasses subscribe() entirely and is handled by
   * the onMutate listener below.
   */
  const WATCHED: readonly Section[] = ['teams', 'actions', 'milestones', 'people', 'prefs']
  const unsubscribeContent = store.subscribe((scope) => {
    if (!scopeTouchesSections(scope, WATCHED)) return
    dueCache = null // watched content changed — due data may have too
    render()
  })
  // Nav-only changes (store.updateNav — team switch, Alt+1..9, pane history)
  // don't fire subscribe() above, but do need the active-team highlight to
  // update. Content changes are already fully covered by subscribe(), so this
  // listener filters on kind — registering it unconditionally rebuilt the
  // whole team list twice on every single content edit.
  //
  // store.replaceDoc() (the conflict-modal reload) reaches both registrations,
  // as 'content' here, which this one ignores. The subscribe() render above is
  // what repaints the team list after a reload.
  const unsubscribeMutate = store.onMutate((kind) => {
    if (kind === 'nav') renderNav()
  })
  const onAddTeamRequest = (): void => openAddModal()
  document.addEventListener(ADD_TEAM_REQUEST_EVENT, onAddTeamRequest)
  // A window left open overnight never fires a store change, so the due badges
  // (and the OS app badge) kept showing yesterday's buckets until the user's
  // first click. renderNav() already rebuilds when the calendar day moved and
  // is a plain highlight toggle otherwise, so asking it when the user comes
  // back is cheap.
  const stopDayWatch = watchDayChange(() => renderNav())

  return {
    setSpaceConstrained,
    toggleCollapsed,
    openDuePanel: () => openDuePanel({ locale: locale(), buckets: dueBuckets(), onOpenItem }),
    /**
     * Tears down the store subscriptions and the document-level add-team
     * listener. Without this, every close-file → open-file cycle leaked a
     * listener pinning the closed document's store and detached shell DOM.
     */
    dispose(): void {
      // The team switcher manages its own document-level 'keydown' + dismiss
      // listeners across open/close, so they are invisible to the store
      // teardown below — disposing while it happens to be open would leak
      // them along with the dropdown element. No-op when it's already shut.
      closeTeamSwitcher()
      unsubscribeContent()
      unsubscribeMutate()
      fitObserver?.disconnect()
      document.removeEventListener(ADD_TEAM_REQUEST_EVENT, onAddTeamRequest)
      stopDayWatch()
    },
  }
}

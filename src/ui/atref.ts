// src/ui/atref.ts — `@` mention autocomplete: a dropdown, anchored at the
// caret, for inserting person/day reference chips into the editor; plus the
// app-level ref-click navigation handler every module renderer (Tasks 18/19)
// wires into EditorHooks.onRefClick.
import { AT_TRIGGER_EVENT, type Editor } from './editor'
import { findTeam as docFindTeam } from '../core/document'
import { parseRef, refTooltip, type RefInfo, type LabelResolver } from '../core/markdown'
import { t, todayIso, formatDateWithWeekday, parseLocaleDate, type Locale } from '../core/i18n'
import { normalize, type RefCandidate, type NoteRefCandidate, type TeamRefCandidates } from '../core/search'
import { REF_KINDS } from '../core/refs'
import { TEAM_MAIN_NOTE, notePath, findPersonNote, findTeamNode } from '../core/notes'
import { addDaysIso } from '../core/date'
import { matchRelativeWeekdays } from '../core/relative-date'
import type { Store } from '../core/store'
import type { Loc } from '../core/types'
import type { PaneManager } from './panes'
import { el, clampToViewport } from './dom'
import { kindIcon } from './icons'
import { paintSelection, clampMove, selectableRowProps } from './select-list'
import { focusItemInPane } from './search-highlight'
import { blockAndCaret, caretAfterInline, rangeForTextOffsets, createRefChip } from './editor-dom'
import { dismissModelessModals } from './modal'
import { recordEdit } from './editor-undo'

export type AtItem =
  | { kind: 'person'; id: string; name: string }
  // `relativeWord` is set only for the hoje/ontem/amanhã (today/yesterday/
  // tomorrow) and "next/last <weekday>" matches — lets the dropdown show
  // "@hoje · 19/07/2026" so the trigger word is discoverable, vs. a typed-exact-date match or the
  // format-hint item below, which stay unlabeled and just read as a normal
  // "go to day" result.
  | { kind: 'day'; date: string; relativeWord?: string }
  | { kind: 'action' | 'milestone' | 'risk'; id: string; title: string }
  // A person's extra page / a team note (`path` is shown muted after the title; '' for the fixed Team notes entry, id TEAM_MAIN_NOTE).
  | { kind: 'pnote' | 'tnote'; id: string; title: string; path: string }

const RELATIVE_DAYS: Record<Locale, [string, number][]> = {
  'pt-BR': [['hoje', 0], ['ontem', -1], ['amanhã', 1]],
  'en-US': [['today', 0], ['yesterday', -1], ['tomorrow', 1]],
}

const GROUP_CAP = 5

/**
 * Pure, unit-testable filter over a team's candidates, grouped by type
 * (people, dates, person notes, team notes, action items, milestones, risks — in that order) and
 * capped at GROUP_CAP per group. Substring match (accent/case-insensitive,
 * via core/search's normalize). Relative-day words (hoje/ontem/amanhã,
 * today/yesterday/tomorrow) always show, even on an empty query — that's
 * what makes '@today' discoverable from a bare '@'. Weekday phrases
 * ("next tuesday", "terça passada" — see core/relative-date.ts) show only
 * once something is typed. A "go to day" item is
 * additionally appended when `typed` parses as a *complete* date in the
 * locale's format.
 */
export function filterAtItems(candidates: TeamRefCandidates, typed: string, locale: Locale): AtItem[] {
  const trimmed = typed.trim()
  const q = normalize(trimmed)

  const matches = (list: RefCandidate[]): RefCandidate[] =>
    list.filter((c) => normalize(c.title).includes(q)).slice(0, GROUP_CAP)
  const pickItems = (kind: 'action' | 'milestone' | 'risk', list: RefCandidate[]): AtItem[] =>
    matches(list).map((c): AtItem => ({ kind, id: c.id, title: c.title }))

  // Notes also match on their path, so `@mei` lists Mei's pages and `@projects` the notes of that folder.
  const noteItems = (kind: 'pnote' | 'tnote', list: NoteRefCandidate[]): AtItem[] =>
    list
      .filter((c) => normalize(c.title).includes(q) || normalize(c.path).includes(q))
      .slice(0, GROUP_CAP)
      .map((c): AtItem => ({ kind, id: c.id, title: c.title, path: c.path }))

  const people: AtItem[] = matches(candidates.people).map((p): AtItem => ({ kind: 'person', id: p.id, name: p.title }))

  const days: AtItem[] = []
  const today = todayIso()
  for (const [word, offset] of RELATIVE_DAYS[locale]) {
    if (normalize(word).startsWith(q)) days.push({ kind: 'day', date: addDaysIso(today, offset), relativeWord: word })
  }
  for (const { date, word } of matchRelativeWeekdays(trimmed, today, locale)) {
    days.push({ kind: 'day', date, relativeWord: word })
  }
  const iso = parseLocaleDate(trimmed, locale)
  if (iso) days.push({ kind: 'day', date: iso })
  // Format-hint: on a bare '@' (alongside the 3 relative words), a 4th real,
  // selectable day item using today+2 — its label (a plain "go to day"
  // result showing a dd/mm/yyyy-shaped date) doubles as a worked example of
  // the exact-date format users can type directly, without any new copy.
  if (trimmed === '') days.push({ kind: 'day', date: addDaysIso(today, 2) })

  return [
    ...people,
    ...days,
    ...noteItems('pnote', candidates.personNotes),
    ...noteItems('tnote', candidates.teamNotes),
    ...pickItems('action', candidates.actionItems),
    ...pickItems('milestone', candidates.milestones),
    ...pickItems('risk', candidates.risks),
  ]
}

interface AtLoc { block: HTMLElement; atOffset: number; caretOffset: number; typed: string }

export interface AtAutocompleteHandle {
  /** Closes any open dropdown and removes all document/element listeners this instance attached. Idempotent. */
  dispose(): void
}

export function attachAtAutocomplete(editor: Editor, opts: {
  getRefCandidates(): TeamRefCandidates
  locale: Locale
  onPick(item: AtItem): void
  /**
   * The editor's live label resolver (makeRefLabelResolver). A picked chip's tooltip then carries the target's
   * path (a note's "Person › Note" / "Folder › Note") from the moment it is inserted, as a chip rendered from
   * markdown does; without it the tooltip is the generic hint alone until the note is reopened.
   */
  resolveRef?: LabelResolver
}): AtAutocompleteHandle {
  const editorEl = editor.root.querySelector<HTMLElement>('.editor')
  if (!editorEl) return { dispose() {} }

  let overlay: HTMLElement | null = null
  let listEl: HTMLElement | null = null
  let anchorRange: Range | null = null
  let items: AtItem[] = []
  let selected = 0
  let lastLoc: AtLoc | null = null
  // Captured once per dropdown session (open() → close()): while the
  // dropdown is up the editor holds focus, so the team's candidate set
  // can't change under it — no need to rebuild every id/title array on
  // each keystroke.
  let candidates: TeamRefCandidates | null = null

  // The block-walk and the text-offset→Range mapping are shared with
  // src/ui/editor.ts and src/ui/template-picker.ts — see ./editor-dom.ts.

  /** Finds the `@` nearest before the caret and the text typed since it. Null once the `@` itself has been deleted (or the caret left the block). */
  function locateAt(): AtLoc | null {
    const ctx = blockAndCaret(editorEl!)
    if (!ctx || ctx.caretOffset === 0) return null
    const at = ctx.text.lastIndexOf('@', ctx.caretOffset - 1)
    if (at < 0) return null
    return { block: ctx.block, atOffset: at, caretOffset: ctx.caretOffset, typed: ctx.text.slice(at + 1, ctx.caretOffset) }
  }

  // --- dropdown rendering ---------------------------------------------------

  function renderList(): void {
    if (!listEl) return
    listEl.innerHTML = ''
    let lastKind: AtItem['kind'] | null = null
    items.forEach((item, i) => {
      if (item.kind !== lastKind) {
        // Header icon/label both derive from the REF_KINDS registry (core/refs.ts).
        const spec = REF_KINDS[item.kind]
        listEl!.appendChild(
          el('div', { class: 'tt-atref-group-header' }, kindIcon(spec.moduleKind, 12), t(opts.locale, spec.headerKey))
        )
        lastKind = item.kind
      }
      const label = item.kind === 'person'
        ? item.name
        : item.kind === 'day'
          ? item.relativeWord
            ? `@${item.relativeWord} · ${formatDateWithWeekday(item.date, opts.locale)}`
            : t(opts.locale, 'atref_goto_day', { date: formatDateWithWeekday(item.date, opts.locale) })
          : item.title
      // A note's path trails its title, muted; the fixed Team notes entry has none.
      const path = item.kind === 'pnote' || item.kind === 'tnote' ? item.path : ''
      // Hover/arrow selection repaints in place via paintSelection — see
      // src/ui/select-list.ts for the rebuild-on-hover Chrome loop this
      // avoids. The '.tt-atref-item' selector matters here: group headers
      // are interspersed in the DOM but not in `items`/`selected`.
      const row = el(
        'div',
        selectableRowProps({
          class: 'tt-atref-item',
          selected: i === selected,
          onCommit: () => commit(item),
          onHover: () => { selected = i; paintSelection(listEl, '.tt-atref-item', selected) },
        }),
        label,
        ...(path ? [el('span', { class: 'tt-atref-path' }, path)] : [])
      )
      listEl!.appendChild(row)
    })
  }

  function positionOverlay(): void {
    if (!overlay || !anchorRange) return
    // jsdom's Range does not implement getBoundingClientRect (real browsers
    // always do) — guard so tests can exercise the rest of the dropdown
    // lifecycle without a layout-capable DOM.
    if (typeof anchorRange.getBoundingClientRect !== 'function') return
    const rect = anchorRange.getBoundingClientRect()
    overlay.style.left = `${rect.left}px`
    overlay.style.top = `${rect.bottom}px`
    // Clamp to the viewport — a caret near the right/bottom edge of a pane
    // (the common case in split view, or typing near the bottom of a long
    // note) would otherwise open the dropdown partly or fully off-screen.
    // Same pattern as ui/context-menu.ts/ui/backlinks-panel.ts's popovers.
    clampToViewport(overlay)
  }

  function refresh(): void {
    const loc = locateAt()
    if (!loc) { close(); return }
    lastLoc = loc
    candidates ??= opts.getRefCandidates()
    items = filterAtItems(candidates, loc.typed, opts.locale)
    selected = items.length === 0 ? 0 : Math.min(selected, items.length - 1)
    renderList()
  }

  // --- lifecycle: open on AT_TRIGGER_EVENT, track typing while active ------

  function onDocMousedown(e: MouseEvent): void {
    if (overlay?.contains(e.target as Node)) return
    close()
  }

  function onTypingInput(): void {
    refresh()
  }

  function onTypingKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
    // Nothing to pick (an e-mail address, a word with no match): keys belong to
    // the editor. Enter/Tab also end the session; arrows leave it open, since
    // the list can refill as the user keeps typing or deletes back.
    if (items.length === 0) {
      if (e.key === 'Enter' || e.key === 'Tab') close()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      selected = clampMove(selected, e.key === 'ArrowDown' ? 1 : -1, items.length)
      paintSelection(listEl, '.tt-atref-item', selected)
      return
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      commit(items[selected])
    }
  }

  function commit(item: AtItem | undefined): void {
    // The tab went read-only (ui/editor.ts's setEditorsReadOnly) while this was open.
    if (editorEl!.getAttribute('contenteditable') === 'false') { close(); return }
    if (!item || !lastLoc) return
    const { block, atOffset, caretOffset } = lastLoc
    const range = rangeForTextOffsets(block, atOffset, caretOffset)
    const label = item.kind === 'person'
      ? item.name
      : item.kind === 'day'
        ? formatDateWithWeekday(item.date, opts.locale)
        : item.title
    const safeLabel = label.replace(/[[\]()]/g, '')
    // Chip *text content* stays exactly `@${safeLabel}` — the per-kind icon
    // is CSS-only (styles.css, keyed off this same data-ref prefix), never
    // baked into textContent. inlineMd (core/markdown.ts) derives the
    // persisted markdown label straight from textContent, so an icon inside
    // it would round-trip into storage as part of the label forever.
    const ref = item.kind === 'day' ? `day:${item.date}` : `${item.kind}:${item.id}`
    const target = parseRef(ref)
    const resolved = target && opts.resolveRef ? opts.resolveRef(target) : null
    const chip = createRefChip(ref, safeLabel, refTooltip(resolved, t(opts.locale, 'editor_ref_hint')))
    // Recorded so Ctrl+Z takes the mention back (see ui/editor-undo.ts).
    recordEdit(editorEl!, () => {
      range.deleteContents()
      range.insertNode(chip)
      // 'always': a mention is almost always the last thing on the line, where
      // a plain trailing space is CSS-collapsed to zero width and Chrome then
      // has no real caret slot -- typing continued *inside* the chip.
      // caretAfterInline drops a non-breaking space (htmlToMd normalizes it
      // back to a plain space on save) and parks the caret past it, ready for
      // the user to keep typing. Mirrors Slack/GitHub/Notion mention UX.
      caretAfterInline(chip, 'always')
    })

    close()
    editorEl!.dispatchEvent(new Event('input', { bubbles: true }))
    opts.onPick(item)
  }

  function close(): void {
    if (!overlay) return
    overlay.remove()
    overlay = null
    listEl = null
    anchorRange = null
    lastLoc = null
    candidates = null
    editorEl!.removeEventListener('input', onTypingInput)
    editorEl!.removeEventListener('keydown', onTypingKeydown, true)
    document.removeEventListener('mousedown', onDocMousedown, true)
  }

  function open(range: Range): void {
    close()
    anchorRange = range
    listEl = el('div', { class: 'tt-atref-list' })
    overlay = el('div', { class: 'tt-atref-dropdown' }, listEl)
    document.body.appendChild(overlay)
    positionOverlay()
    editorEl!.addEventListener('input', onTypingInput)
    editorEl!.addEventListener('keydown', onTypingKeydown, true)
    document.addEventListener('mousedown', onDocMousedown, true)
    selected = 0
    refresh()
  }

  const onAtTriggerEvent = ((e: Event) => {
    open((e as CustomEvent<Range>).detail)
  }) as EventListener
  editorEl.addEventListener(AT_TRIGGER_EVENT, onAtTriggerEvent)

  return {
    dispose(): void {
      close()
      editorEl!.removeEventListener(AT_TRIGGER_EVENT, onAtTriggerEvent)
    },
  }
}

/**
 * Navigates to `loc` from pane `paneIdx`, honoring the secondary-pane
 * pref/modifier — `store.doc.prefs.openRefsInSecondaryPane` or
 * `opts.secondary` (Ctrl/Meta/middle-click) routes through
 * `pm.openInSecondaryPane` instead of `pm.openInPane`, splitting the view if
 * needed — and, for an actions/milestones/risks `loc` (or any `loc` when the
 * caller passes an explicit `opts.focusItemId`), scrolling to and
 * flash-highlighting the specific card afterward (search-highlight.ts's
 * focusItemInPane, shared with ui/reveal-loc.ts). `opts.focusItemId` is what
 * the person-notes header's "show in org chart" jump uses: a
 * stakeholders/members ref carries no itemId of its own, so the person id is
 * handed in here to land the flash on that person's org box. Shared by
 * makeRefClickHandler below (forward @ref clicks) and
 * src/ui/backlinks-panel.ts (backlink row clicks), so both share one
 * implementation of "open this Loc, honoring the pref/modifier."
 */
export function navigateToLoc(store: Store, pm: PaneManager, paneIdx: 0 | 1, loc: Loc, opts: { secondary: boolean; focusItemId?: string }): void {
  const openSecondary = store.doc.prefs.openRefsInSecondaryPane || opts.secondary
  let landedIdx: 0 | 1
  if (openSecondary) {
    landedIdx = pm.openInSecondaryPane(paneIdx, loc)
  } else {
    // Same-pane navigation replaces whatever module is in `paneIdx` — if a
    // modeless card modal is open there (an @ref clicked inside its own
    // notes editor), close it first so its editor flushes; abort the jump if
    // its required-name guard vetoes. Routing to the secondary pane (pref or
    // Ctrl/middle-click) leaves the card's pane alone, so it's skipped there.
    if (!dismissModelessModals()) return
    pm.openInPane(paneIdx, loc)
    // Not `paneIdx`: when the other pane already shows this module, openInPane
    // only moves focus there (and toasts), so that is the pane to reveal in.
    landedIdx = store.doc.nav.focusedPane
  }

  const { ref } = loc
  const itemId = opts.focusItemId
    ?? ((ref.kind === 'actions' || ref.kind === 'milestones' || ref.kind === 'risks') ? ref.itemId : undefined)
  focusItemInPane(landedIdx, itemId)
}

/**
 * App-level `EditorHooks.onRefClick` handler shared by every module renderer
 * that mounts an editor (Tasks 18/19): navigates to the referenced person
 * (searched in the owning team's stakeholders/members) or day, in the pane
 * that hosts the editor the click came from (`paneIdx`, taken from that
 * module's `ModuleCtx` at mount time) — *not* whatever pane currently holds
 * focus. This matters because the click bubbles from the `<a class="ref">`
 * chip up through the editor's `onRefClick` hook before it reaches the outer
 * `.tt-pane` div's own click handler (the one that calls `setFocusedPane`),
 * so `store.doc.nav.focusedPane` can still be the *other*, previously
 * focused pane at the moment this handler runs. Using the editor's own
 * `paneIdx` keeps "chip navigates within the same pane" correct regardless
 * of which pane had focus before the click. Duplicate-open handling (focus
 * the other pane instead) is inherited for free from `PaneManager.openInPane`
 * -> `openLoc`. Pref/modifier routing and item-highlight are `navigateToLoc`'s.
 */
export function makeRefClickHandler(store: Store, pm: PaneManager, paneIdx: 0 | 1, locale: Locale, teamId: string): (target: RefInfo['target'], opts: { secondary: boolean }) => void {
  return (target, opts) => {
    if (target.kind === 'day') {
      navigateToLoc(store, pm, paneIdx, { teamId, ref: { kind: 'daily', date: target.date } }, opts)
      return
    }

    if (target.kind === 'action' || target.kind === 'milestone' || target.kind === 'risk') {
      const moduleKind = REF_KINDS[target.kind].moduleKind
      navigateToLoc(store, pm, paneIdx, { teamId, ref: { kind: moduleKind, itemId: target.id } }, opts)
      return
    }

    const team = docFindTeam(store.doc, teamId)
    if (target.kind === 'pnote') {
      // The page's owner, wherever it sits in the team. A dangling id opens nothing, like the other kinds.
      for (const g of ['stakeholders', 'members'] as const) {
        const owner = team?.[g].find((p) => p.notePages?.some((n) => n.id === target.id))
        if (owner) { navigateToLoc(store, pm, paneIdx, { teamId, ref: { kind: 'person', personId: owner.id, group: g, noteId: target.id } }, opts); return }
      }
      return
    }
    if (target.kind === 'tnote') {
      // TEAM_MAIN_NOTE is the fixed "Team notes" note, which is the general ref with no noteId.
      navigateToLoc(store, pm, paneIdx, { teamId, ref: target.id === TEAM_MAIN_NOTE ? { kind: 'general' } : { kind: 'general', noteId: target.id } }, opts)
      return
    }
    const group = team?.stakeholders.some((p) => p.id === target.id)
      ? 'stakeholders'
      : team?.members.some((p) => p.id === target.id)
        ? 'members'
        : null
    // No toast on a dangling person ref either — same reasoning as above,
    // and consistent with the other 3 kinds instead of the other way around.
    if (!group) return
    navigateToLoc(store, pm, paneIdx, { teamId, ref: { kind: 'person', personId: target.id, group } }, opts)
  }
}

/**
 * Live label resolution for core/markdown.ts's mdToHtml: given a ref target,
 * returns the item's *current* name/title (so a chip shows the up-to-date
 * label even if the item was renamed after the mention was typed), or null
 * if resolveLabel has nothing to offer (day is always resolvable; the other
 * 4 fall back to null only if the id genuinely isn't found, which shouldn't
 * normally happen since deletes auto-unlink their mentions).
 */
export function makeRefLabelResolver(store: Store, teamId: string): LabelResolver {
  return (target) => {
    if (target.kind === 'day') return { label: formatDateWithWeekday(target.date, store.doc.prefs.locale) }
    const team = docFindTeam(store.doc, teamId)
    if (!team) return null
    switch (target.kind) {
      case 'person': {
        const p = team.stakeholders.find((pp) => pp.id === target.id) ?? team.members.find((pp) => pp.id === target.id)
        return p ? { label: p.name } : null
      }
      case 'action': {
        const a = team.actionItems.find((i) => i.id === target.id)
        return a ? { label: a.summary } : null
      }
      case 'milestone': {
        const m = team.milestones.find((i) => i.id === target.id)
        return m ? { label: m.title } : null
      }
      case 'risk': {
        const r = team.risks.find((i) => i.id === target.id)
        return r ? { label: r.title } : null
      }
      case 'pnote': {
        // Tooltip path: Person › the folders above, outermost first › Note. A folder is never a mention target.
        for (const group of ['stakeholders', 'members'] as const) {
          for (const owner of team[group]) {
            const page = findPersonNote(owner, target.id)
            if (!page) continue
            if (page.kind === 'folder') return null
            return { label: page.title, path: notePath(team, { kind: 'person', teamId: team.id, personId: owner.id, group }, page.id) }
          }
        }
        return null
      }
      case 'tnote': {
        if (target.id === TEAM_MAIN_NOTE) return { label: t(store.doc.prefs.locale, 'notes_team_main') }
        const node = findTeamNode(team, target.id)
        if (!node || node.kind === 'folder') return null
        // Tooltip path: the folders above, outermost first (cycle-safe: a hand-edited file may loop).
        return { label: node.title, path: notePath(team, { kind: 'team', teamId: team.id }, node.id) }
      }
    }
  }
}

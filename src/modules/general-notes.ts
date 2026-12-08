// src/modules/general-notes.ts — free-text notes for the team as a whole, not tied to any date or person: the
// fixed "Team notes" (`team.generalNotes`) and the team's tree of folders and notes (`team.noteTree`, picked by
// the ref's `noteId`), with that tree as the side list beside the editor (ui/note-tree-panel.ts, the one a
// person's notes mount too). Built like src/modules/person-notes.ts (its reference): switching notes is a
// navigation, the editor's content is never rebuilt from the store, and the open note being deleted out from
// under the pane (the other pane's list, a folder above it going) sends the pane to Team notes. The team itself disappearing is handled upstream by
// navigation away, as action-items.ts / milestones.ts / risks.ts rely on for team deletion.
import type { Loc, Team, TeamNoteNode } from '../core/types'
import { t } from '../core/i18n'
import { focusPaneBar, type ModuleCtx } from '../ui/panes'
import { createModuleEditor } from '../ui/rich-editor'
import { scopeAffects, type Section } from '../core/scope'
import { findTeam as docFindTeam } from '../core/document'
import { el } from '../ui/dom'
import { withDisposal } from './lifecycle'
import { BACKLINK_SECTIONS } from '../core/search'
import { createModuleBacklinksChip } from '../ui/backlinks-panel'
import { findTeamNode, resolveNoteLoc, TEAM_MAIN_NOTE } from '../core/notes'
import { mountNoteTreePanel } from '../ui/note-tree-panel'

const isNote = (n: TeamNoteNode | undefined): n is TeamNoteNode => !!n && n.kind !== 'folder'

export const renderGeneralNotes = withDisposal((container: HTMLElement, loc: Loc, ctx: ModuleCtx) => {
  if (loc.ref.kind !== 'general') return // registered only for 'general'; defensive
  const teamId = loc.teamId
  const lc = ctx.locale

  function findTeam(): Team | undefined {
    return docFindTeam(ctx.store.doc, teamId)
  }

  // undefined = Team notes. ui/panes.ts's renderBody resolves a stale noteId (gone, a folder, the reserved
  // TEAM_MAIN_NOTE) before mounting, so these only come from a caller that skipped it; Team notes is what
  // that loc resolves to anyway.
  const requested = loc.ref.noteId
  const team = findTeam()
  const noteId = requested !== undefined && requested !== TEAM_MAIN_NOTE && team && isNote(findTeamNode(team, requested)) ? requested : undefined
  const isMain = noteId === undefined
  /** This team's note `id` (undefined = Team notes) as a loc. */
  function locFor(id: string | undefined): Loc {
    return { teamId, ref: id === undefined ? { kind: 'general' } : { kind: 'general', noteId: id } }
  }
  function findNote(tm: Team | undefined): TeamNoteNode | undefined {
    const n = tm && noteId !== undefined ? findTeamNode(tm, noteId) : undefined
    return isNote(n) ? n : undefined
  }

  function showPlaceholder(text: string): void {
    container.innerHTML = ''
    container.appendChild(el('div', { class: 'tt-pane-placeholder' }, text))
  }

  const badgeSlot = el('div', { class: 'tt-general-notes-badge-slot' })
  // Mentions of the open note: `tnote:main` on Team notes, `tnote:<id>` on any other.
  function renderBacklinks(): void {
    const chip = createModuleBacklinksChip(ctx, teamId, 'tnote', noteId ?? TEAM_MAIN_NOTE)
    badgeSlot.replaceChildren(...(chip ? [chip] : []))
  }
  renderBacklinks()

  const bundle = createModuleEditor(ctx, teamId, {
    initialMd: (isMain ? team?.generalNotes : findNote(team)?.body) ?? '',
    templateScopes: ['any'],
    onEscape: () => focusPaneBar(container),
    onChange: (md) => {
      // Checked before the update too: the editor's dispose() flushes a pending change, and when that runs
      // because the note is gone, an empty update would still mark the file dirty for nothing.
      const tm = findTeam()
      if (!tm || (!isMain && !findNote(tm))) return
      ctx.store.update((d) => {
        const tm = docFindTeam(d, teamId)
        if (!tm) return
        const note = findNote(tm)
        if (note) note.body = md
        else if (isMain) tm.generalNotes = md
      }, { teamId, sections: ['notes'] })
    },
  })
  const editor = bundle.editor

  // As in person-notes.ts: the editor's *content* is never rebuilt from a store subscription (that would clobber
  // the caret on every unrelated change); only the side list and the backlinks chip re-render. Switching notes
  // is a navigation (openInPane), which remounts this module with a fresh editor and its own undo stack.
  // `torn` is declared ahead of the store subscription that reads it.
  let torn = false

  // The side list: this team's tree, its New / Rename / Delete / drag flows and the pane-body events.
  const panel = mountNoteTreePanel(container, ctx, {
    owner: { kind: 'team', teamId },
    noteId,
    heading: t(lc, 'notes_team_main'),
    mainTitle: t(lc, 'notes_team_main'),
    locFor,
    focusEditor: () => editor.focus(),
    leave: (text) => leave(text),
  })

  /**
   * Releases everything this instance holds outside its own DOM, once: the teardown below, and `leave()` when
   * the pane degrades to a placeholder. `torn` also tells a navigation's caller (the subscription) that it
   * happened; the panel's own release() tells its name dialogs and its delete.
   */
  let released = false
  function release(): void {
    if (released) return
    released = true
    torn = true
    unsubscribe()
    panel.release()
    bundle.dispose()
  }
  function leave(text: string): void {
    release()
    showPlaceholder(text)
  }

  // Mentions here show their target's *current* name, so the chips are patched in place when something they
  // point at is renamed (a note title included: those updates are { teamId }). Not on 'notes' alone: a note
  // body typed anywhere, this one's own keystrokes above all, renames nothing.
  const LABEL_SOURCES: readonly Section[] = ['teams', 'people', 'actions', 'milestones', 'risks']
  // The backlinks chip must follow a mention of the open note appearing or going anywhere BACKLINK_SECTIONS
  // covers, so that whole set is watched (plus 'teams').
  const WATCHED: readonly Section[] = ['teams', ...BACKLINK_SECTIONS]
  const unsubscribe = ctx.store.subscribe((scope) => {
    if (!scopeAffects(scope, teamId, WATCHED) || torn) return
    const tm = findTeam()
    if (!tm) return // the team going: navigation away is handled upstream (see the header)
    // The open note deleted from elsewhere (the other pane's list, a folder above it, an Undo of its
    // creation…), or moved to another team (ui/note-menu.ts; a move within the team keeps it here, same id, so
    // nothing happens but the list and breadcrumb following): this pane goes where a stale link to it would,
    // Team notes (resolveNoteLoc). Safe inside this store notification for the reasons person-notes.ts gives:
    // the store iterates a copy of its subscribers, and the navigation's teardown sets `torn`. When openInPane
    // refuses (the other pane already shows Team notes, and two editors on one note would overwrite each other)
    // this instance degrades to a placeholder.
    if (!isMain && !findNote(tm)) {
      ctx.pm.openInPane(ctx.paneIdx, resolveNoteLoc(ctx.store.doc, locFor(noteId)))
      if (!torn) leave(t(lc, 'notes_note_gone'))
      return
    }
    renderBacklinks()
    // The side list rebuilds unless only a note body changed, following the open note if it moved (the panel).
    panel.onStoreChange(scope)
    if (scopeAffects(scope, teamId, LABEL_SOURCES)) editor.refreshRefLabels()
  })

  container.appendChild(el('div', { class: 'tt-general-notes' },
    panel.root,
    el('div', { class: 'tt-general-notes-editor-col' }, badgeSlot, editor.root)))
  // Only for the pane the user is actually in — a team switch remounts both panes together, and without this
  // guard whichever pane mounts second would silently steal focus from the other (same guard action-items.ts's
  // kanban-card mount focus uses).
  if (ctx.paneIdx === ctx.store.doc.nav.focusedPane) {
    editor.focus()
  }

  return release
})

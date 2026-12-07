// src/ui/note-menu.ts — the actions menu of one note (or team folder): Duplicate, Copy to…, Move to…, Rename,
// Delete. One builder for the three places it shows: a person's side-list row (modules/person-notes.ts), a team
// tree row (modules/general-notes.ts) and the breadcrumb's last-step ▾ menu (ui/panes.ts). Built like the cards'
// context menu (ui/card-context-menu.ts): the transfers are core/note-transfer.ts's, the picker is the cards'
// team + column picker, and a move gets the cards' two-team Undo.
//
// Rename and Delete stay the mounted notes module's own flows (its name dialog; its delete with Undo, which
// first leaves the open note when it goes) — this file never keeps a second copy of them. The module's list
// passes its two functions as `actions`; the breadcrumb, which has no hold on the module, passes
// `askPaneBody(its pane body)`, whose items ask through NOTE_ACTION_EVENT, and the module answers by calling those
// same two functions (the NEW_NOTE_EVENT pattern of ui/panes.ts).
import type { Doc, Team } from '../core/types'
import { findTeam as docFindTeam } from '../core/document'
import { currentLoc } from '../core/nav'
import { t, type Locale } from '../core/i18n'
import { childrenOf, descendantIds, findPersonNote, findTeamNode, TEAM_MAIN_NOTE } from '../core/notes'
import { duplicatePersonNote, duplicateTeamNode, transferPersonNote, transferTeamNode } from '../core/note-transfer'
import { deleteWithUndo } from '../core/undo-delete'
import type { ContextMenuItem } from './context-menu'
import type { ModuleCtx } from './panes'
import { icon } from './icons'
import { toast } from './modal'
import { offerUndoToast } from './undo-toast'
import { openTeamColumnPickerModal } from './team-picker-modal'
import { flushAllEditors } from './editor'

/** Which note the menu acts on. Person `noteId` null = Main; team `id` null (or TEAM_MAIN_NOTE) = Team notes. */
export type NoteMenuTarget =
  | { kind: 'person'; teamId: string; personId: string; group: 'stakeholders' | 'members'; noteId: string | null }
  | { kind: 'team'; teamId: string; id: string | null }

/** The mounted module's own Rename and Delete flows, by note (or folder) id. */
export interface NoteMenuActions { rename(id: string): void; delete(id: string): void }

/**
 * Dispatched on a pane's body by Rename / Delete when the menu was built without `actions` (the breadcrumb's
 * ▾). The notes module mounted there runs its own flow for `detail.id`; nothing else listens.
 */
export const NOTE_ACTION_EVENT = 'tt-note-action'
export interface NoteActionDetail { action: 'rename' | 'delete'; id: string }

/** The `getColumns` id of a team tree's top level (node ids are UUIDs, so no clash; the picker needs a non-empty id). */
const TOP_LEVEL = '@top'

/** Indents a folder label by its depth: a <select> option is plain text, so the tree shape is drawn with spaces. */
const INDENT = '\u00a0\u00a0'

/** The NOTE_ACTION_EVENT route: ask the notes module mounted in pane body `body` (looked up at click time when a function). */
export function askPaneBody(body: HTMLElement | (() => HTMLElement | undefined)): NoteMenuActions {
  const ask = (action: NoteActionDetail['action'], id: string): void => {
    const target = typeof body === 'function' ? body() : body
    target?.dispatchEvent(new CustomEvent<NoteActionDetail>(NOTE_ACTION_EVENT, { detail: { action, id } }))
  }
  return { rename: (id) => ask('rename', id), delete: (id) => ask('delete', id) }
}

interface Option { id: string; label: string }

/** Every team that has a destination, the target's own team first (a team with none is left out). */
function teamsWithOptions(doc: Doc, teamId: string, optionsOf: (team: Team) => Option[]): Team[] {
  const own = doc.teams.filter((tm) => tm.id === teamId)
  return [...own, ...doc.teams.filter((tm) => tm.id !== teamId)].filter((tm) => optionsOf(tm).length > 0)
}

/** A person picker's rows: members then stakeholders, "name · role" (the name alone without a role). */
function personOptions(team: Team, exclude: string | null): Option[] {
  return [...team.members, ...team.stakeholders]
    .filter((p) => p.id !== exclude)
    .map((p) => ({ id: p.id, label: p.role.trim() ? `${p.name} · ${p.role}` : p.name }))
}

/** A folder picker's rows: the top level, then every folder depth-first in display order, indented, minus `exclude`. */
function folderOptions(lc: Locale, team: Team, exclude: ReadonlySet<string>): Option[] {
  const out: Option[] = [{ id: TOP_LEVEL, label: t(lc, 'notes_picker_top_level') }]
  const seen = new Set<string>()
  const walk = (parentId: string | null, depth: number): void => {
    for (const n of childrenOf(team, parentId)) {
      // childrenOf never yields a cycle, but a hand-edited file is cheap to guard against twice.
      if (n.kind !== 'folder' || exclude.has(n.id) || seen.has(n.id)) continue
      seen.add(n.id)
      out.push({ id: n.id, label: `${INDENT.repeat(depth)}${n.title}` })
      walk(n.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/**
 * The menu items for `target`, in the order Duplicate, Copy to…, Move to…, Rename, Delete (the danger item last).
 * The fixed notes (Main, Team notes) get Duplicate and Copy to… only. Copy to… / Move to… are left out when no
 * team has anywhere to put the note. `actions` defaults to asking the module in pane `ctx.paneIdx` through
 * NOTE_ACTION_EVENT, finding its body as requestNewOneOnOne (ui/panes.ts) does.
 */
export function noteMenuItems(
  ctx: ModuleCtx,
  target: NoteMenuTarget,
  actions: NoteMenuActions = askPaneBody(() => document.querySelectorAll<HTMLElement>('.tt-pane-body')[ctx.paneIdx]),
): ContextMenuItem[] {
  const lc = ctx.locale
  const id = target.kind === 'person' ? target.noteId : target.id === TEAM_MAIN_NOTE ? null : target.id
  const fixed = id === null
  const items: ContextMenuItem[] = [
    { label: t(lc, 'context_menu_duplicate'), icon: icon('copy'), onClick: () => duplicate(ctx, target, id) },
  ]
  const transferItem = (mode: 'copy' | 'move'): void => {
    if (teamsWithOptions(ctx.store.doc, target.teamId, optionsFor(ctx, target, id, mode)).length === 0) return
    items.push({
      label: t(lc, mode === 'copy' ? 'notes_copy_to' : 'notes_move_to'),
      icon: icon(mode === 'copy' ? 'download' : 'next'),
      onClick: () => openPicker(ctx, target, id, mode),
    })
  }
  transferItem('copy')
  if (fixed) return items
  transferItem('move')
  items.push(
    { label: t(lc, 'notes_rename'), icon: icon('edit'), onClick: () => actions.rename(id) },
    { label: t(lc, 'notes_delete'), icon: icon('trash'), danger: true, onClick: () => actions.delete(id) },
  )
  return items
}

/**
 * The picker's rows of one team. Read from the store when asked, so the picker is never staler than its opening.
 * A person note: everyone in the team, minus its own person for a move (a copy there is allowed: it is a Duplicate
 * for Main, a second copy otherwise). A team node: the top level and every folder, minus the node and everything
 * under it (copy too: a copy into its own subtree would read as the folder inside itself).
 */
function optionsFor(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null, mode: 'copy' | 'move'): (team: Team) => Option[] {
  if (target.kind === 'person') {
    return (team) => personOptions(team, mode === 'move' && team.id === target.teamId ? target.personId : null)
  }
  const own = docFindTeam(ctx.store.doc, target.teamId)
  const subtree = new Set(id !== null && own ? descendantIds(own, id) : [])
  return (team) => folderOptions(ctx.locale, team, team.id === target.teamId ? subtree : new Set())
}

/**
 * Commits every editor's pending keystrokes before a transfer reads a body: the open note's editor saves on a
 * debounce, and a copy or move taken before it fires would carry (and a move's Undo would capture) stale text.
 */
function flushPending(): void {
  flushAllEditors()
}

function duplicate(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null): void {
  const { store, locale: lc } = ctx
  const suffix = (title: string): string => t(lc, 'notes_copy_suffix', { title })
  flushPending()
  // { teamId }: an add in one team, like a new note.
  store.update((d) => {
    const tm = docFindTeam(d, target.teamId)
    if (!tm) return
    if (target.kind === 'person') {
      const p = tm[target.group].find((pp) => pp.id === target.personId)
      if (p && (id === null || findPersonNote(p, id))) duplicatePersonNote(tm, p, id, suffix, t(lc, 'notes_person_main'))
    } else if (id === null || findTeamNode(tm, id)) {
      duplicateTeamNode(tm, id ?? TEAM_MAIN_NOTE, suffix, t(lc, 'notes_team_main'))
    }
  }, { teamId: target.teamId })
  if (!store.readOnly) toast(t(lc, 'duplicated_toast'))
}

function openPicker(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null, mode: 'copy' | 'move'): void {
  const lc = ctx.locale
  const optionsOf = optionsFor(ctx, target, id, mode)
  const teams = teamsWithOptions(ctx.store.doc, target.teamId, optionsOf)
  if (teams.length === 0) return
  openTeamColumnPickerModal({
    title: t(lc, mode === 'copy' ? 'notes_copy_title' : 'notes_move_title'),
    confirmLabel: t(lc, mode === 'copy' ? 'team_picker_copy_btn' : 'team_picker_move_btn'),
    cancelLabel: t(lc, 'cancel'),
    columnLabel: t(lc, target.kind === 'person' ? 'notes_picker_person_label' : 'notes_picker_folder_label'),
    teams,
    getColumns: optionsOf,
    onConfirm: (teamId, optionId) => transfer(ctx, target, id, mode, teamId, optionId),
  })
}

/** "Bruno" / "Projects" within the team, "Beta › Carla" / "Beta › Inbox" in another, the team's name for its top level. */
function targetName(doc: Doc, fromTeamId: string, toTeamId: string, optionId: string, kind: NoteMenuTarget['kind']): string {
  const tm = docFindTeam(doc, toTeamId)
  if (!tm) return ''
  if (kind === 'team' && optionId === TOP_LEVEL) return tm.name
  const name = kind === 'person'
    ? [...tm.members, ...tm.stakeholders].find((p) => p.id === optionId)?.name ?? ''
    : findTeamNode(tm, optionId)?.title ?? ''
  return toTeamId === fromTeamId ? name : `${tm.name} › ${name}`
}

/**
 * Before a move to another team: the menu's pane, when it shows the note that leaves (or a note inside the folder
 * that does), goes to the owner's Main / Team notes first, as a delete leaves it (person-notes.ts's deleteNote). Its
 * editor then mounts while the mentions of the moved note are still live, so the move flattens them in that open
 * editor through refreshRefLabels, which keeps each one's ref and relinks it when the Undo restores the note.
 * Mounted after the move instead (the module's subscription following the note away), the editor would read the
 * already-flattened text: it would still show struck-out text after the Undo, and its next keystroke would write
 * that over the mentions the Undo had put back. Within one team nothing is flattened and the pane follows the note.
 */
function leaveMovedNote(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null): void {
  const team = docFindTeam(ctx.store.doc, target.teamId)
  const cur = currentLoc(ctx.store.doc.nav.panes[ctx.paneIdx])
  if (!team || id === null || cur?.teamId !== target.teamId) return
  const ref = cur.ref
  if (target.kind === 'person') {
    if (ref.kind === 'person' && ref.personId === target.personId && ref.noteId === id) {
      ctx.pm.openInPane(ctx.paneIdx, { teamId: target.teamId, ref: { kind: 'person', personId: target.personId, group: target.group } })
    }
  } else if (ref.kind === 'general' && ref.noteId !== undefined && descendantIds(team, id).includes(ref.noteId)) {
    ctx.pm.openInPane(ctx.paneIdx, { teamId: target.teamId, ref: { kind: 'general' } })
  }
}

/**
 * Runs a Copy to… / Move to… the picker confirmed. Scope (core/scope.ts): `{ teamId }` within one team; across two
 * the update is unscoped, since one scope names one team and an unscoped update reaches both.
 *
 * A move is put back by the cards' Undo (card-context-menu.ts's move block): deleteWithUndo captures deep copies
 * of both teams before the move, which takes the note out of its source and may flatten mentions there, and
 * restores them whole. A pane showing the moved note follows it on its own: the notes module's store
 * subscription finds its note gone and goes to the note's new place in the same team, or to the old owner's
 * Main / Team notes when it left the team (modules/person-notes.ts, general-notes.ts) — except the menu's own pane,
 * which leaves before a move to another team (leaveMovedNote).
 */
function transfer(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null, mode: 'copy' | 'move', toTeamId: string, optionId: string): void {
  const { store, locale: lc } = ctx
  const fromTeamId = target.teamId
  const run = (d: Doc): void => {
    if (target.kind === 'person') {
      transferPersonNote(d.teams, { teamId: fromTeamId, personId: target.personId, noteId: id },
        { teamId: toTeamId, personId: optionId }, mode, t(lc, 'notes_person_main'))
    } else {
      transferTeamNode(d.teams, { teamId: fromTeamId, id: id ?? TEAM_MAIN_NOTE },
        { teamId: toTeamId, parentId: optionId === TOP_LEVEL ? null : optionId }, mode, t(lc, 'notes_team_main'))
    }
  }
  const scope = toTeamId === fromTeamId ? { teamId: fromTeamId } : undefined
  const name = targetName(store.doc, fromTeamId, toTeamId, optionId, target.kind)
  flushPending()
  if (mode === 'copy') {
    store.update(run, scope)
    if (!store.readOnly) toast(t(lc, 'notes_copied_toast', { target: name }))
    return
  }
  if (toTeamId !== fromTeamId) leaveMovedNote(ctx, target, id)
  const offer = deleteWithUndo(store, (d) => {
    const from = docFindTeam(d, fromTeamId)
    const to = docFindTeam(d, toTeamId)
    if (!from || !to) return null
    const before = [...new Set([from, to])].map((tm) => structuredClone(tm))
    run(d)
    return (d2) => {
      for (const tm of before) {
        const i = d2.teams.findIndex((x) => x.id === tm.id)
        if (i !== -1) d2.teams[i] = tm
      }
    }
  }, scope)
  offerUndoToast(store, lc, t(lc, 'notes_moved_toast', { target: name }), offer)
}

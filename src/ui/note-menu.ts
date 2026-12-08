// src/ui/note-menu.ts — the actions menu of one note or folder, a person's or the team's alike (core/notes.ts's
// NoteOwner): Duplicate, Copy to…, Move to…, Rename, Delete. One builder for the places it shows: a side-list row
// of either owner (ui/note-tree-panel.ts, which a folder's row prefixes with its New note here / New subfolder here)
// and the breadcrumb's last-step ▾ menu (ui/panes.ts). Built like the cards' context menu (ui/card-context-menu.ts): the transfers are
// core/note-transfer.ts's, the picker is the cards' team + column picker, and a move gets the cards' two-team Undo.
//
// Rename and Delete stay the side list's own flows (ui/note-tree-panel.ts: its name dialog; its delete with Undo,
// which first sends every pane showing a leaving note away through leavePanesShowing, below) — this file never keeps
// a second copy of them. The list passes its two functions as `actions`; the breadcrumb, which has no hold on the
// module, passes `askPaneBody(its pane body)`, whose items ask through NOTE_ACTION_EVENT, and the panel mounted
// there answers by calling those same two functions (the NEW_NOTE_EVENT pattern of ui/panes.ts).
import type { Doc, Loc, Team } from '../core/types'
import { findTeam as docFindTeam } from '../core/document'
import { currentLoc, locsConflict } from '../core/nav'
import { t, type Locale } from '../core/i18n'
import { findNode, noteTree, ownerNodes, ownerTree, subtreeIds, TEAM_MAIN_NOTE, type NoteOwner, type NoteTree } from '../core/notes'
import { duplicateNode, transferNode } from '../core/note-transfer'
import { deleteWithUndo } from '../core/undo-delete'
import type { ContextMenuItem } from './context-menu'
import { isSplitVisible, type ModuleCtx } from './panes'
import { icon } from './icons'
import { toast } from './modal'
import { offerUndoToast } from './undo-toast'
import { openTeamColumnPickerModal } from './team-picker-modal'
import { flushAllEditors } from './editor'

/** Which note or folder the menu acts on: `id` null is the owner's fixed note (Main / Team notes; a team's TEAM_MAIN_NOTE too). */
export interface NoteMenuTarget { owner: NoteOwner; id: string | null }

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

/**
 * One tree's folders depth-first in display order, indented from `depth`, minus `exclude` (and so everything under
 * it), each id prefixed with `idPrefix`. The one walk both pickers share, so a person's folders list exactly as a
 * team's do.
 */
function folderRows(tree: NoteTree, exclude: ReadonlySet<string>, depth: number, idPrefix: string): Option[] {
  const out: Option[] = []
  const seen = new Set<string>()
  const walk = (parentId: string | null, d: number): void => {
    for (const n of tree.children(parentId)) {
      // The tree never yields a cycle, but a hand-edited file is cheap to guard against twice.
      if (n.kind !== 'folder' || exclude.has(n.id) || seen.has(n.id)) continue
      seen.add(n.id)
      out.push({ id: `${idPrefix}${n.id}`, label: `${INDENT.repeat(d)}${n.title}` })
      walk(n.id, d + 1)
    }
  }
  walk(null, depth)
  return out
}

/**
 * A person picker's rows: each person (members then stakeholders, "name · role", the name alone without a role) as
 * a top-level row, id `personId`, followed by that person's folders one level in, id `personId/folderId` (UUIDs
 * hold no `/`; parsed back by `destination`). `exclude` applies to person `excludeIn`'s folders only.
 */
function personOptions(team: Team, excludeIn: string | null, exclude: ReadonlySet<string>): Option[] {
  return [...team.members, ...team.stakeholders].flatMap((p) => [
    { id: p.id, label: p.role.trim() ? `${p.name} · ${p.role}` : p.name },
    ...folderRows(noteTree(p.notePages ?? []), p.id === excludeIn ? exclude : new Set(), 1, `${p.id}/`),
  ])
}

/** A team folder picker's rows: the top level, then every folder, minus `exclude`. */
function folderOptions(lc: Locale, team: Team, exclude: ReadonlySet<string>): Option[] {
  // One index for the whole walk, not a scan per folder.
  return [{ id: TOP_LEVEL, label: t(lc, 'notes_picker_top_level') }, ...folderRows(ownerTree(team, { kind: 'team', teamId: team.id }), exclude, 0, '')]
}

/** The picked row as a destination in team `toTeamId`: its owner and folder (null = top level). Undefined when the person is gone. */
function destination(doc: Doc, kind: NoteOwner['kind'], toTeamId: string, optionId: string): { owner: NoteOwner; parentId: string | null } | undefined {
  if (kind === 'team') return { owner: { kind: 'team', teamId: toTeamId }, parentId: optionId === TOP_LEVEL ? null : optionId }
  const slash = optionId.indexOf('/')
  const personId = slash === -1 ? optionId : optionId.slice(0, slash)
  const tm = docFindTeam(doc, toTeamId)
  const group = tm?.members.some((p) => p.id === personId) ? 'members' : tm?.stakeholders.some((p) => p.id === personId) ? 'stakeholders' : undefined
  if (!group) return undefined
  return { owner: { kind: 'person', teamId: toTeamId, personId, group }, parentId: slash === -1 ? null : optionId.slice(slash + 1) }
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
  const id = target.owner.kind === 'team' && target.id === TEAM_MAIN_NOTE ? null : target.id
  const fixed = id === null
  const items: ContextMenuItem[] = [
    { label: t(lc, 'context_menu_duplicate'), icon: icon('copy'), onClick: () => duplicate(ctx, target, id) },
  ]
  const transferItem = (mode: 'copy' | 'move'): void => {
    if (teamsWithOptions(ctx.store.doc, target.owner.teamId, optionsFor(ctx, target, id)).length === 0) return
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
 * A person's note or folder: everyone in the team, each followed by their folders. A team's: the top level and
 * every folder. Either way, minus the node and everything under it in its own owner, for a copy too (a copy into
 * its own subtree would read as the folder inside itself; core/note-transfer.ts refuses both). Its own owner's top
 * level stays: a move there brings a nested node up, and a copy of Main / Team notes there is a Duplicate.
 */
function optionsFor(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null): (team: Team) => Option[] {
  const { owner } = target
  const own = docFindTeam(ctx.store.doc, owner.teamId)
  const subtree: ReadonlySet<string> = new Set(id !== null && own ? subtreeIds(ownerTree(own, owner), id) : [])
  if (owner.kind === 'person') {
    return (team) => personOptions(team, team.id === owner.teamId ? owner.personId : null, subtree)
  }
  return (team) => folderOptions(ctx.locale, team, team.id === owner.teamId ? subtree : new Set())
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
    const tm = docFindTeam(d, target.owner.teamId)
    if (!tm) return
    // A missing person or node: nothing to copy (duplicateNode throws for those).
    const { owner } = target
    const present = owner.kind === 'team' || tm[owner.group].some((p) => p.id === owner.personId)
    if (present && (id === null || findNode(ownerNodes(tm, owner), id))) duplicateNode(tm, owner, id, suffix, mainTitle(lc, owner))
  }, { teamId: target.owner.teamId })
  if (!store.readOnly) toast(t(lc, 'duplicated_toast'))
}

/** The owner's fixed note's name, which a copy of it is titled with. */
function mainTitle(lc: Locale, owner: NoteOwner): string {
  return t(lc, owner.kind === 'person' ? 'notes_person_main' : 'notes_team_main')
}

function openPicker(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null, mode: 'copy' | 'move'): void {
  const lc = ctx.locale
  const optionsOf = optionsFor(ctx, target, id)
  const teams = teamsWithOptions(ctx.store.doc, target.owner.teamId, optionsOf)
  if (teams.length === 0) return
  openTeamColumnPickerModal({
    title: t(lc, mode === 'copy' ? 'notes_copy_title' : 'notes_move_title'),
    confirmLabel: t(lc, mode === 'copy' ? 'team_picker_copy_btn' : 'team_picker_move_btn'),
    cancelLabel: t(lc, 'cancel'),
    columnLabel: t(lc, target.owner.kind === 'person' ? 'notes_picker_person_label' : 'notes_picker_folder_label'),
    teams,
    getColumns: optionsOf,
    onConfirm: (teamId, optionId) => transfer(ctx, target, id, mode, teamId, optionId),
  })
}

/**
 * "Bruno" / "Bruno › 1:1 prep" / "Projects" within the team, prefixed "Beta › " in another; the team's name for
 * its top level.
 */
function targetName(doc: Doc, fromTeamId: string, to: { owner: NoteOwner; parentId: string | null }): string {
  const { owner, parentId } = to
  const tm = docFindTeam(doc, owner.teamId)
  if (!tm) return ''
  if (owner.kind === 'team' && parentId === null) return tm.name
  const steps = [
    ...(owner.kind === 'person' ? [tm[owner.group].find((p) => p.id === owner.personId)?.name ?? ''] : []),
    ...(parentId === null ? [] : [findNode(ownerNodes(tm, owner), parentId)?.title ?? '']),
  ]
  const name = steps.join(' › ')
  return owner.teamId === fromTeamId ? name : `${tm.name} › ${name}`
}

/**
 * Before notes leave their owner — a delete (the note, or a folder with everything in it) or a move to another team —
 * every visible pane showing one of them goes to the owner's Main / Team notes first. Shared by the side lists'
 * deletes (ui/note-tree-panel.ts, for either owner, whichever route asked: row menu, the breadcrumb's ▾ through
 * NOTE_ACTION_EVENT, the Delete key) and Move to… below.
 *
 * Why first: the change flattens every mention of the leaving notes to `~Title~`. A pane that goes to Main / Team
 * notes *after* it (its module's store subscription finding its note gone) mounts a fresh editor on that flattened
 * markdown, whose struck-out spans carry no ref: the Undo restores the store, but that editor keeps showing
 * struck-out text, and its next keystroke writes it back over the mentions the Undo had restored. Mounted *before*,
 * the editor holds live chips; the change then flattens them in place through refreshRefLabels, which keeps each
 * one's ref and relinks it when the Undo brings the note back.
 *
 * - Every editor's pending keystrokes are committed first, so the change (and its Undo capture) sees the last text,
 *   also in a pane that stays.
 * - A pane whose fallback the other visible pane already shows is left alone (one note never opens in both panes):
 *   after the change its module finds its note gone, openInPane refuses again and the module degrades to a
 *   placeholder (`leave()`), which mounts no editor at all. The other pane's editor was mounted before the change,
 *   so it flattens in place like any other.
 * - Pane 1 while hidden (unsplit, or folded by a narrow window) is skipped: ui/panes.ts disposes a hidden pane's
 *   module outright and rebuilds it from the store when the pane is shown again (renderAll, its renderBody note),
 *   resolving a gone note to Main / Team notes then. There is no editor to protect, and navigating it now would
 *   mount nothing either. Shown again before the Undo, it reads the flattened text like any fresh mount; shown
 *   after, the restored one.
 * - A read-only tab changes nothing, so no pane moves.
 */
export function leavePanesShowing(ctx: ModuleCtx, target: NoteMenuTarget, id: string): void {
  const { store } = ctx
  if (store.readOnly) return
  flushAllEditors()
  const { owner } = target
  const team = docFindTeam(store.doc, owner.teamId)
  if (!team) return
  // The node and everything under it, for either owner: a person's folder takes its notes with it, as a team's does.
  const leaving = new Set(subtreeIds(ownerTree(team, owner), id))
  const fallback: Loc = owner.kind === 'person'
    ? { teamId: owner.teamId, ref: { kind: 'person', personId: owner.personId, group: owner.group } }
    : { teamId: owner.teamId, ref: { kind: 'general' } }
  const split = isSplitVisible(store)
  const panes: (0 | 1)[] = split ? [0, 1] : [0]
  for (const idx of panes) {
    const cur = currentLoc(store.doc.nav.panes[idx])
    if (!cur || cur.teamId !== owner.teamId) continue
    const ref = cur.ref
    const shows = owner.kind === 'person'
      ? ref.kind === 'person' && ref.personId === owner.personId && ref.noteId !== undefined && leaving.has(ref.noteId)
      : ref.kind === 'general' && ref.noteId !== undefined && leaving.has(ref.noteId)
    if (!shows) continue
    if (split && locsConflict(fallback, currentLoc(store.doc.nav.panes[idx === 0 ? 1 : 0]))) continue
    // keepFocus: the focused pane stays the one it was before this leave, not the pane sent away. A plain
    // openInPane focuses the pane it navigates (and the module mounted there takes the keyboard), so a Delete
    // pressed in pane 0's list for the note pane 1 showed used to throw the keyboard into pane 1's editor; the
    // next Delete or arrow would then act there. The pane the user acted in keeps it, as if nothing moved.
    ctx.pm.openInPane(idx, fallback, { keepFocus: true })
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
 * Main / Team notes when it left the team (modules/person-notes.ts, general-notes.ts) — except that before a move
 * to another team every visible pane showing it leaves first (leavePanesShowing).
 */
function transfer(ctx: ModuleCtx, target: NoteMenuTarget, id: string | null, mode: 'copy' | 'move', toTeamId: string, optionId: string): void {
  const { store, locale: lc } = ctx
  const fromTeamId = target.owner.teamId
  const to = destination(store.doc, target.owner.kind, toTeamId, optionId)
  if (!to) return
  const run = (d: Doc): void => { transferNode(d.teams, { owner: target.owner, id }, to, mode, mainTitle(lc, target.owner)) }
  const scope = toTeamId === fromTeamId ? { teamId: fromTeamId } : undefined
  const name = targetName(store.doc, fromTeamId, to)
  flushPending()
  if (mode === 'copy') {
    store.update(run, scope)
    if (!store.readOnly) toast(t(lc, 'notes_copied_toast', { target: name }))
    return
  }
  if (toTeamId !== fromTeamId && id !== null) leavePanesShowing(ctx, target, id)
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

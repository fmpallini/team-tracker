// src/modules/general-notes.ts — free-text notes for the team as a whole, not tied to any date or person: the
// fixed "Team notes" (`team.generalNotes`) and the team's tree of folders and notes (`team.noteTree`, picked by
// the ref's `noteId`), with that tree as the side list beside the editor. Built like
// src/modules/person-notes.ts (its reference): switching notes is a navigation, the editor's content is never
// rebuilt from the store, and the open note being deleted out from under the pane (the other pane's list, a
// folder above it going) sends the pane to Team notes. The team itself disappearing is handled upstream by
// navigation away, as action-items.ts / milestones.ts / risks.ts rely on for team deletion.
import type { Doc, Loc, Team, TeamNoteNode } from '../core/types'
import { t } from '../core/i18n'
import { focusPaneBar, NEW_NOTE_EVENT, REVEAL_NOTE_FOLDER_EVENT, type ModuleCtx, type NewNoteDetail } from '../ui/panes'
import { createModuleEditor } from '../ui/rich-editor'
import { scopeAffects, type Section } from '../core/scope'
import { findTeam as docFindTeam } from '../core/document'
import { el } from '../ui/dom'
import { withDisposal } from './lifecycle'
import { BACKLINK_SECTIONS } from '../core/search'
import { createModuleBacklinksChip } from '../ui/backlinks-panel'
import {
  addNode, ensureOwnerNodes, findTeamNode, placeNode, removeNode, resolveNoteLoc, subtreeIds, teamNodes, teamTree, TEAM_MAIN_NOTE, type NoteOwner,
} from '../core/notes'
import { createNotesList, rowsUnchangedBy, type NotesListRow } from '../ui/notes-list'
import { leavePanesShowing, noteMenuItems, NOTE_ACTION_EVENT, type NoteActionDetail } from '../ui/note-menu'
import { openNoteNameModal } from '../ui/note-name-modal'
import { showContextMenu } from '../ui/context-menu'
import { deleteInTeamWithUndo } from '../core/undo-delete'
import { offerUndoToast } from '../ui/undo-toast'

/** The side list's id for the Team notes row (its callbacks speak null for it; node ids are UUIDs, so no clash). */
const MAIN_ROW = 'main'

/** The folders the user closed (folders default to open), read defensively: a hand-edited plain file may hold anything in nav. */
function collapsedFolders(doc: Doc): string[] {
  const v: unknown = doc.nav.collapsedNoteFolders
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

const isNote = (n: TeamNoteNode | undefined): n is TeamNoteNode => !!n && n.kind !== 'folder'

export const renderGeneralNotes = withDisposal((container: HTMLElement, loc: Loc, ctx: ModuleCtx) => {
  if (loc.ref.kind !== 'general') return // registered only for 'general'; defensive
  const teamId = loc.teamId
  const lc = ctx.locale
  /** This team's note tree, as notes.ts names its owner (a team always has one: ensureOwnerNodes never fails for it). */
  const owner: NoteOwner = { kind: 'team', teamId }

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
  // `torn` is declared ahead of everything that reads it (the subscriptions, a name dialog's onSave).
  let torn = false

  // --- side list ---------------------------------------------------------------------------------------

  /** What the rows last showed of nav.collapsedNoteFolders, so the nav listener below rebuilds only on a change. */
  let shownCollapsed = ''

  /** Team notes, then the tree depth-first in its manual order, skipping what is inside a closed folder. */
  function listRows(): NotesListRow[] {
    const tm = findTeam()
    const collapsed = collapsedFolders(ctx.store.doc)
    shownCollapsed = JSON.stringify(collapsed)
    if (!tm) return []
    const closed = new Set(collapsed)
    const rows: NotesListRow[] = [{ id: MAIN_ROW, kind: 'main', title: t(lc, 'notes_team_main'), depth: 0 }]
    // One tree index for the whole walk (not a scan per folder). It already puts orphan and cyclic nodes at the
    // top level, so the walk ends; `seen` only keeps a damaged file's repeated id from listing (and walking) one
    // folder twice.
    const tree = teamTree(tm)
    const seen = new Set<string>()
    const walk = (parentId: string | null, depth: number): void => {
      for (const n of tree.children(parentId)) {
        if (seen.has(n.id)) continue
        seen.add(n.id)
        if (n.kind === 'folder') {
          const open = !closed.has(n.id)
          rows.push({ id: n.id, kind: 'folder', title: n.title, depth, open })
          if (open) walk(n.id, depth + 1)
        } else {
          rows.push({ id: n.id, kind: 'note', title: n.title, depth })
        }
      }
    }
    walk(null, 0)
    return rows
  }

  /** Opens note `id` (undefined = Team notes) in this pane: a navigation, so the editor is remounted, never hot-swapped. */
  function openNote(id: string | undefined): void {
    if (torn) return
    // The open note itself: re-navigating would only remount the editor and drop its caret and undo history.
    if (id === noteId) {
      editor.focus()
      return
    }
    ctx.pm.openInPane(ctx.paneIdx, locFor(id))
  }

  /** Folder open/closed is navigation, not content: updateNav, never dirty. The nav listener rebuilds the lists. */
  function toggleFolder(id: string): void {
    ctx.store.updateNav((d) => {
      const closed = collapsedFolders(d)
      d.nav.collapsedNoteFolders = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]
    })
  }

  /** Opens every folder above node `id` (and `id` itself with `self`, when it is a folder), so its row is in the list. */
  function openAncestors(id: string, self = false): void {
    const tm = findTeam()
    if (!tm) return
    const above = new Set(teamTree(tm).path(id).slice(0, self ? undefined : -1).map((n) => n.id))
    if (!collapsedFolders(ctx.store.doc).some((x) => above.has(x))) return
    ctx.store.updateNav((d) => { d.nav.collapsedNoteFolders = collapsedFolders(d).filter((x) => !above.has(x)) })
  }

  /**
   * Where a new item goes: the selected row when it is a folder, else the open note's folder, else the top level.
   * `besideCurrent` skips the selected row: the open note's folder (the breadcrumb's ▾, which lists its siblings).
   */
  function newItemParent(tm: Team, besideCurrent = false): string | null {
    const selected = besideCurrent ? null : list.selectedId()
    const node = selected !== null ? findTeamNode(tm, selected) : undefined
    if (node?.kind === 'folder') return node.id
    const current = findNote(tm)
    return current ? teamTree(tm).parentOf(current) : null
  }

  /** New note (opened at once) or New folder (revealed and focused, so a New note right after goes inside it). */
  function newItem(kind: 'note' | 'folder', besideCurrent = false): void {
    const tm = findTeam()
    if (!tm || torn) return
    // Taken when the button is pressed, from what the user saw selected; the dialog then takes the focus.
    const parentId = newItemParent(tm, besideCurrent)
    openNoteNameModal(lc, {
      title: t(lc, kind === 'folder' ? 'notes_name_title_folder' : 'notes_name_title_new'),
      onSave: (name) => {
        // The pane may have moved on while the dialog was open: then nothing to open or reveal into.
        if (torn) return
        let created: string | null = null
        ctx.store.update((d) => {
          const tm = docFindTeam(d, teamId)
          if (!tm) return
          // The folder may have gone while the dialog was open: the top level then.
          const parent = parentId !== null && findTeamNode(tm, parentId)?.kind === 'folder' ? parentId : null
          created = addNode(ensureOwnerNodes(tm, owner)!, kind, name, parent).id
        }, { teamId })
        // null when the update was blocked (read-only tab) or the team is gone.
        if (created === null) return
        openAncestors(created)
        if (kind === 'note') ctx.pm.openInPane(ctx.paneIdx, locFor(created))
        else list.reveal(created, { focus: true })
      },
    })
  }

  function renameItem(id: string): void {
    const tm = findTeam()
    const node = tm && findTeamNode(tm, id)
    if (!node) return
    openNoteNameModal(lc, {
      title: t(lc, 'notes_name_title_rename'),
      initial: node.title,
      onSave: (name) => {
        // { teamId }, not 'notes': the title is the label every tnote: mention in this team resolves through.
        ctx.store.update((d) => {
          const tm = docFindTeam(d, teamId)
          const n = tm && findTeamNode(tm, id)
          if (n) n.title = name
        }, { teamId })
      },
    })
  }

  /**
   * Deletes a note, or a folder with everything in it, with an Undo toast (no confirm: a single item; a folder's
   * toast says how many notes went). Every visible pane showing a note that goes, this one or the other, leaves
   * for Team notes first, as person-notes.ts's deleteNote does (ui/note-menu.ts's leavePanesShowing), after every
   * editor's pending text is committed, so Undo brings back what was typed last and relinks the mentions. When
   * this pane could not go (the other pane already shows Team notes) it degrades to a placeholder instead.
   */
  function deleteItem(id: string): void {
    if (ctx.store.readOnly) return
    const tm = findTeam()
    const target = tm && findTeamNode(tm, id)
    if (!tm || !target) return
    const doomed = subtreeIds(teamTree(tm), id)
    leavePanesShowing(ctx, { kind: 'team', teamId, id }, id)
    // Still here on a doomed note: leavePanesShowing skipped this pane (the other one shows Team notes, or the
    // pane's nav did not name this note). Asking again keeps the refusal's own feedback, then the placeholder.
    if (noteId !== undefined && !torn && doomed.includes(noteId)) {
      ctx.pm.openInPane(ctx.paneIdx, locFor(undefined))
      if (!torn) leave(t(lc, 'notes_note_gone'))
    }
    let removed = 0
    // { teamId }: removeNode also flattens the removed notes' tnote: mentions across the team (refs.ts), and
    // the deep team copy deleteInTeamWithUndo captures is what lets Undo put those mentions back.
    const offer = deleteInTeamWithUndo(ctx.store, teamId,
      (tm) => !!findTeamNode(tm, id),
      (tm) => { removed = removeNode(tm, owner, id) },
      { teamId })
    const message = target.kind !== 'folder'
      ? t(lc, 'notes_deleted_toast')
      : removed === 0
        ? t(lc, 'notes_folder_deleted_toast_zero')
        : removed === 1
          ? t(lc, 'notes_folder_deleted_toast_one')
          : t(lc, 'notes_folder_deleted_toast', { count: String(removed) })
    offerUndoToast(ctx.store, lc, message, offer)
  }

  // The open note's row is never mounted hidden: folders closed above it (by hand, or before it was moved in
  // from the other pane) open once, here, before the first rows are built. updateNav, never dirty; the other
  // pane's list follows through its own nav listener.
  if (noteId !== undefined) openAncestors(noteId)

  /** The folders the open note shows under, as ids ('' for Team notes): what the subscription compares to see it moved. */
  const pathKey = (tm: Team): string => (noteId === undefined ? '' : teamTree(tm).path(noteId).slice(0, -1).map((n) => n.id).join('/'))
  let shownPath = team ? pathKey(team) : ''

  const list = createNotesList({
    store: ctx.store,
    locale: lc,
    heading: t(lc, 'notes_team_main'),
    tree: true,
    rows: listRows,
    currentId: () => noteId ?? null,
    onOpen: (id) => openNote(id ?? undefined),
    onNew: newItem,
    onRename: renameItem,
    onDelete: deleteItem,
    onMenu: (id, x, y) => {
      showContextMenu(x, y, noteMenuItems(ctx, { kind: 'team', teamId, id }, { rename: renameItem, delete: deleteItem }))
    },
    // In-list reorder / re-parent: content, but no Undo (put back by hand). placeNode refuses a cycle.
    onPlace: (id, parentId, index) => {
      ctx.store.update((d) => {
        const tm = docFindTeam(d, teamId)
        if (tm) placeNode(teamNodes(tm), id, parentId, index)
      }, { teamId })
    },
    onToggleFolder: toggleFolder,
  })

  // The module bar's breadcrumb (ui/panes.ts) reaches this instance through the pane body, its container:
  // - "+ New note" in the last step's ▾ menu runs newItem('note'), the list's own New note flow, beside the
  //   open note when the detail says `parent: 'current'` (the ▾ lists that note's siblings);
  // - "Reveal in list" in a folder step's menu opens the folder and every folder above it, then reveal()
  //   unfolds a folded list (lifting the narrow-window fold too, as a toggle click does) and scrolls the row
  //   into view, focused. Only the list changes: the pane stays on its note, the editor is untouched.
  // - Rename and Delete in the ▾ (ui/note-menu.ts, built without this instance's functions) run renameItem and
  //   deleteItem, the flows the row menu runs (NOTE_ACTION_EVENT).
  // All are removed by release(), and check `torn` for an event dispatched mid-teardown.
  const onNewNoteEvent = (e: Event): void => {
    if (!torn) newItem('note', (e as CustomEvent<NewNoteDetail | null>).detail?.parent === 'current')
  }
  const onRevealEvent = (e: Event): void => {
    const folderId = (e as CustomEvent<{ folderId?: unknown }>).detail?.folderId
    if (torn || typeof folderId !== 'string') return
    openAncestors(folderId, true)
    list.reveal(folderId, { focus: true })
  }
  const onNoteActionEvent = (e: Event): void => {
    const detail = (e as CustomEvent<NoteActionDetail | null>).detail
    if (torn || typeof detail?.id !== 'string') return
    if (detail.action === 'rename') renameItem(detail.id)
    else if (detail.action === 'delete') deleteItem(detail.id)
  }
  container.addEventListener(NEW_NOTE_EVENT, onNewNoteEvent)
  container.addEventListener(REVEAL_NOTE_FOLDER_EVENT, onRevealEvent)
  container.addEventListener(NOTE_ACTION_EVENT, onNoteActionEvent)

  /**
   * Releases everything this instance holds outside its own DOM, once: the teardown below, and `leave()` when
   * the pane degrades to a placeholder. `torn` also tells a name dialog still open, and a navigation's caller
   * (deleteItem, the subscription), that it happened.
   */
  let released = false
  function release(): void {
    if (released) return
    released = true
    torn = true
    unsubscribe()
    offNav()
    container.removeEventListener(NEW_NOTE_EVENT, onNewNoteEvent)
    container.removeEventListener(REVEAL_NOTE_FOLDER_EVENT, onRevealEvent)
    container.removeEventListener(NOTE_ACTION_EVENT, onNoteActionEvent)
    list.dispose()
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
    // Titles, order, nesting, a node added or deleted elsewhere; a note body typed anywhere changes no row.
    if (!rowsUnchangedBy(scope)) {
      // The open note moved within the team (a drag, Ctrl+Arrow, Move to… here or in the other pane): open the
      // folders above it, as at mount, so its row is not left hidden inside a closed one. Only when its path
      // changed, so a folder the user closes over it afterwards stays closed. Nav only (updateNav, never dirty),
      // and no focus moves: the nav listener below just rebuilds the rows, keeping focus where it was.
      const path = pathKey(tm)
      if (path !== shownPath) {
        shownPath = path
        if (noteId !== undefined) openAncestors(noteId)
      }
      list.refresh()
    }
    if (scopeAffects(scope, teamId, LABEL_SOURCES)) editor.refreshRefLabels()
  })

  // Folder open/closed lives in nav (updateNav), which store.subscribe never hears of by design. onMutate does:
  // this list and one in the other pane (another note of this team) both follow a toggle made in either, and
  // the rows never disagree with nav — notes-list.ts's Ctrl+→ relies on a closed row meaning closed in nav, to
  // open it rather than toggle it shut. Every other nav change (focus, history) leaves `shownCollapsed` as it
  // was, so it costs a string compare. Runs synchronously inside updateNav; `torn` guards a release mid-way.
  const offNav = ctx.store.onMutate((kind) => {
    if (kind !== 'nav' || torn) return
    if (JSON.stringify(collapsedFolders(ctx.store.doc)) !== shownCollapsed) list.refresh()
  })

  container.appendChild(el('div', { class: 'tt-general-notes' },
    list.root,
    el('div', { class: 'tt-general-notes-editor-col' }, badgeSlot, editor.root)))
  // Only for the pane the user is actually in — a team switch remounts both panes together, and without this
  // guard whichever pane mounts second would silently steal focus from the other (same guard action-items.ts's
  // kanban-card mount focus uses).
  if (ctx.paneIdx === ctx.store.doc.nav.focusedPane) {
    editor.focus()
  }

  return release
})

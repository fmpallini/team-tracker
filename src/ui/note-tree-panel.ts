// src/ui/note-tree-panel.ts — the side list of one owner's notes (core/notes.ts's NoteOwner: a person's or the
// team's), as both notes modules mount it beside their editor: modules/person-notes.ts and general-notes.ts. One
// controller, so a person's folders behave exactly as the team's do: the rows (the fixed note pinned first, then
// the tree depth-first, folders open or closed through nav), New note / New folder and where they go, Rename,
// Delete with Undo, drag and Ctrl+Arrow placing, the folder row's New note here / New subfolder here, and the
// pane-body events the module bar and the hotkeys send (Alt+N, the breadcrumb's ▾ and folder steps), and the open
// note's backlinks chip, which the list shows on that note's row (or under its toggle when folded).
//
// The module keeps its header, its editor and its own store subscription, which forwards each change here
// (onStoreChange) after its own checks; the panel never subscribes to the store itself. It only listens to
// nav changes (onMutate), which the store's subscribers never hear of. Switching notes stays a navigation
// (openInPane): the module remounts with a fresh editor, and this panel with it.
import type { Doc, Loc, NoteNode, Team } from '../core/types'
import { t } from '../core/i18n'
import { findTeam as docFindTeam } from '../core/document'
import type { ChangeScope } from '../core/scope'
import {
  TEAM_MAIN_NOTE, addNode, ensureOwnerNodes, findNode, ownerNodes, ownerTree, placeNode, removeNode, subtreeIds, type NoteOwner,
} from '../core/notes'
import { deleteInTeamWithUndo } from '../core/undo-delete'
import { NEW_ITEM_EVENT, NEW_NOTE_EVENT, REVEAL_NOTE_FOLDER_EVENT, type ModuleCtx, type NewNoteDetail } from './panes'
import { createNotesList, rowsUnchangedBy, type NotesListHandle, type NotesListRow } from './notes-list'
import { leavePanesShowing, noteMenuItems, NOTE_ACTION_EVENT, type NoteActionDetail } from './note-menu'
import { openNoteNameModal } from './note-name-modal'
import { showContextMenu, type ContextMenuItem } from './context-menu'
import { offerUndoToast } from './undo-toast'
import { icon } from './icons'
import { createModuleBacklinksChip } from './backlinks-panel'

export interface NoteTreePanelSpec {
  owner: NoteOwner
  /** The open note (undefined = the fixed Main / Team notes). */
  noteId: string | undefined
  heading: string
  mainTitle: string
  /** "1:1s" on a person's Main. */
  mainBadge?: string
  locFor(id: string | undefined): Loc
  /** Opening the open note again: re-navigating would only remount the editor and drop its caret and undo history. */
  focusEditor(): void
  /** Called when the pane must degrade (the open note is doomed and this pane cannot leave). */
  leave(text: string): void
}

export interface NoteTreePanel {
  /** The list's root, for the module to place. */
  root: HTMLElement
  list: NotesListHandle
  /**
   * The module's store subscription forwards each change it watches (BACKLINK_SECTIONS and its own): the backlinks
   * chip follows every one; the rows skip body-only scopes (rowsUnchangedBy).
   */
  onStoreChange(scope: ChangeScope | null): void
  setHeading(text: string): void
  /** Idempotent; removes every listener it added. */
  release(): void
}

/** The side list's id for the fixed note's row (its callbacks speak null for it; node ids are UUIDs, so no clash). */
const MAIN_ROW = 'main'

/** The folders the user closed (folders default to open), read defensively: a hand-edited plain file may hold anything in nav. */
function collapsedFolders(doc: Doc): string[] {
  const v: unknown = doc.nav.collapsedNoteFolders
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/**
 * Where a new item goes: `'list'` the list's rule (the selected row when it is a folder, else the open note's folder,
 * else the top level); `'current'` beside the open note, skipping the selected row (the breadcrumb's ▾, which lists
 * the open note's siblings); a folder outright (its row menu's New note here / New subfolder here).
 */
type NewItemAt = 'list' | 'current' | { folderId: string }

export function mountNoteTreePanel(container: HTMLElement, ctx: ModuleCtx, spec: NoteTreePanelSpec): NoteTreePanel {
  const { owner, noteId } = spec
  const teamId = owner.teamId
  const lc = ctx.locale

  /**
   * Set once by release(). It also tells a name dialog still open, a navigation's caller (deleteItem) and an event
   * dispatched mid-teardown that this instance is gone: a navigation away tears the module down (withDisposal),
   * whose release() calls this one's.
   */
  let released = false

  function findTeam(): Team | undefined {
    return docFindTeam(ctx.store.doc, teamId)
  }
  /** The owner's live nodes in `tm`, or undefined (no tree yet, or the person is gone). */
  function nodesIn(tm: Team | undefined): NoteNode[] | undefined {
    return tm && ownerNodes(tm, owner)
  }
  function ownerPresent(tm: Team): boolean {
    return owner.kind === 'team' || tm[owner.group].some((p) => p.id === owner.personId)
  }

  /** What the rows last showed of nav.collapsedNoteFolders, so the nav listener below rebuilds only on a change. */
  let shownCollapsed = ''

  /** The fixed note, then the tree depth-first in its manual order, skipping what is inside a closed folder. */
  function listRows(): NotesListRow[] {
    const tm = findTeam()
    const collapsed = collapsedFolders(ctx.store.doc)
    shownCollapsed = JSON.stringify(collapsed)
    if (!tm || !ownerPresent(tm)) return []
    const closed = new Set(collapsed)
    const main: NotesListRow = { id: MAIN_ROW, kind: 'main', title: spec.mainTitle, depth: 0 }
    if (spec.mainBadge !== undefined) main.badge = spec.mainBadge
    const rows: NotesListRow[] = [main]
    // One tree index for the whole walk (not a scan per folder). It already puts orphan and cyclic nodes at the
    // top level, so the walk ends; `seen` only keeps a damaged file's repeated id from listing (and walking) one
    // folder twice.
    const tree = ownerTree(tm, owner)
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

  /** Opens note `id` (undefined = the fixed note) in this pane: a navigation, so the editor is remounted, never hot-swapped. */
  function openNote(id: string | undefined): void {
    if (released) return
    if (id === noteId) {
      spec.focusEditor()
      return
    }
    ctx.pm.openInPane(ctx.paneIdx, spec.locFor(id))
  }

  /** Folder open/closed is navigation, not content: updateNav, never dirty. The nav listener rebuilds the lists. */
  function toggleFolder(id: string): void {
    ctx.store.updateNav((d) => {
      const closed = collapsedFolders(d)
      d.nav.collapsedNoteFolders = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]
    })
  }

  /** Opens every folder above node `id` (never `id` itself), so its row is in the list. */
  function openAncestors(id: string): void {
    const tm = findTeam()
    if (!tm) return
    const above = new Set(ownerTree(tm, owner).path(id).slice(0, -1).map((n) => n.id))
    if (!collapsedFolders(ctx.store.doc).some((x) => above.has(x))) return
    ctx.store.updateNav((d) => { d.nav.collapsedNoteFolders = collapsedFolders(d).filter((x) => !above.has(x)) })
  }

  function newItemParent(tm: Team, at: NewItemAt): string | null {
    if (typeof at === 'object') return at.folderId
    const selected = at === 'current' ? null : list.selectedId()
    const nodes = nodesIn(tm)
    const node = selected !== null ? findNode(nodes, selected) : undefined
    if (node?.kind === 'folder') return node.id
    const current = noteId !== undefined ? findNode(nodes, noteId) : undefined
    return current ? ownerTree(tm, owner).parentOf(current) : null
  }

  /** New note (opened at once) or New folder (revealed and focused, so a New note right after goes inside it). */
  function newItem(kind: 'note' | 'folder', at: NewItemAt = 'list'): void {
    const tm = findTeam()
    if (!tm || released) return
    // Taken when the button is pressed, from what the user saw selected; the dialog then takes the focus.
    const parentId = newItemParent(tm, at)
    openNoteNameModal(lc, {
      title: t(lc, kind === 'folder' ? 'notes_name_title_folder' : 'notes_name_title_new'),
      onSave: (name) => {
        // The pane may have moved on (or the person gone) while the dialog was open: then nothing to open or
        // reveal into.
        if (released) return
        let created: string | null = null
        ctx.store.update((d) => {
          const tm = docFindTeam(d, teamId)
          const nodes = tm && ensureOwnerNodes(tm, owner)
          if (!nodes) return
          // The folder may have gone while the dialog was open: the top level then.
          const parent = parentId !== null && findNode(nodes, parentId)?.kind === 'folder' ? parentId : null
          created = addNode(nodes, kind, name, parent).id
        }, { teamId })
        // null when the update was blocked (read-only tab), or the team or person is gone.
        if (created === null) return
        openAncestors(created)
        if (kind === 'note') ctx.pm.openInPane(ctx.paneIdx, spec.locFor(created))
        else list.reveal(created, { focus: true })
      },
    })
  }

  function renameItem(id: string): void {
    const node = findNode(nodesIn(findTeam()), id)
    if (!node) return
    openNoteNameModal(lc, {
      title: t(lc, 'notes_name_title_rename'),
      initial: node.title,
      onSave: (name) => {
        // { teamId }, not 'notes': the title is the label every pnote: / tnote: mention in this team resolves through.
        ctx.store.update((d) => {
          const n = findNode(nodesIn(docFindTeam(d, teamId)), id)
          if (n) n.title = name
        }, { teamId })
      },
    })
  }

  /**
   * Deletes a note, or a folder with everything in it, with an Undo toast (no confirm: a single item; a folder's
   * toast says how many notes went). Every visible pane showing a note that goes, this one or the other, first
   * leaves for the owner's Main / Team notes (ui/note-menu.ts's leavePanesShowing says why: its editor must mount
   * before the mentions flatten, or the Undo cannot relink them), after every editor's pending text is committed,
   * so Undo brings back what was typed last. When this pane could not go (the other pane already shows the fixed
   * note) it degrades to a placeholder instead, as the deleted-elsewhere path in the module does.
   */
  function deleteItem(id: string): void {
    if (ctx.store.readOnly) return
    const tm = findTeam()
    const target = findNode(nodesIn(tm), id)
    if (!tm || !target) return
    // The whole subtree, for either owner: the open note may sit anywhere under a folder that goes.
    const doomed = subtreeIds(ownerTree(tm, owner), id)
    leavePanesShowing(ctx, { owner, id }, id)
    // Still here on a doomed note: leavePanesShowing skipped this pane (the other one shows the fixed note, or the
    // pane's nav did not name this note). Asking again keeps the refusal's own feedback, then the placeholder.
    if (noteId !== undefined && !released && doomed.includes(noteId)) {
      ctx.pm.openInPane(ctx.paneIdx, spec.locFor(undefined))
      if (!released) spec.leave(t(lc, 'notes_note_gone'))
    }
    let removed = 0
    // { teamId }: removeNode also flattens the removed notes' pnote: / tnote: mentions across the team (refs.ts),
    // and the deep team copy deleteInTeamWithUndo captures is what lets Undo put those mentions back.
    const offer = deleteInTeamWithUndo(ctx.store, teamId,
      (tm) => !!findNode(ownerNodes(tm, owner), id),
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

  /** A row's menu: a folder's opens with its two create actions, then every node's actions (ui/note-menu.ts). */
  function rowMenu(id: string | null): ContextMenuItem[] {
    const items = noteMenuItems(ctx, { owner, id }, { rename: renameItem, delete: deleteItem })
    const node = id === null ? undefined : findNode(nodesIn(findTeam()), id)
    if (node?.kind !== 'folder') return items
    return [
      { label: t(lc, 'notes_new_note_here'), icon: icon('fileAdd'), onClick: () => newItem('note', { folderId: node.id }) },
      { label: t(lc, 'notes_new_subfolder_here'), icon: icon('folderAdd'), onClick: () => newItem('folder', { folderId: node.id }) },
      ...items,
    ]
  }

  // The open note's row is never mounted hidden: folders closed above it (by hand, or before it was moved in
  // from the other pane) open once, here, before the first rows are built. updateNav, never dirty; the other
  // pane's list follows through its own nav listener.
  if (noteId !== undefined) openAncestors(noteId)

  /** The folders the open note shows under, as ids ('' for the fixed note): what onStoreChange compares to see it moved. */
  const pathKey = (tm: Team): string => (noteId === undefined ? '' : ownerTree(tm, owner).path(noteId).slice(0, -1).map((n) => n.id).join('/'))
  const team = findTeam()
  let shownPath = team ? pathKey(team) : ''

  /**
   * Mentions of the open note: on a person's Main the person's own chip (mentions of them, as the person header
   * showed before), on another of their notes `pnote:<id>`; on Team notes `tnote:main`, on a team note `tnote:<id>`.
   */
  function backlinksChip(): HTMLElement | null {
    if (owner.kind === 'team') return createModuleBacklinksChip(ctx, teamId, 'tnote', noteId ?? TEAM_MAIN_NOTE)
    return noteId === undefined
      ? createModuleBacklinksChip(ctx, teamId, 'person', owner.personId)
      : createModuleBacklinksChip(ctx, teamId, 'pnote', noteId)
  }

  const list = createNotesList({
    store: ctx.store,
    paneIdx: ctx.paneIdx,
    locale: lc,
    heading: spec.heading,
    rows: listRows,
    currentId: () => noteId ?? null,
    backlinks: backlinksChip,
    onOpen: (id) => openNote(id ?? undefined),
    onNew: (kind) => newItem(kind),
    onRename: renameItem,
    onDelete: deleteItem,
    onMenu: (id, x, y) => { showContextMenu(x, y, rowMenu(id)) },
    // In-list reorder / re-parent: content, but no Undo (put back by hand). placeNode refuses a cycle.
    onPlace: (id, parentId, index) => {
      ctx.store.update((d) => {
        const nodes = nodesIn(docFindTeam(d, teamId))
        if (nodes) placeNode(nodes, id, parentId, index)
      }, { teamId })
    },
    onToggleFolder: toggleFolder,
  })

  // The module bar and the hotkeys reach this instance through the pane body, its container:
  // - "+ New note" in the breadcrumb's last-step ▾ menu (NEW_NOTE_EVENT) runs newItem('note'), the list's own New
  //   note flow, beside the open note when the detail says `parent: 'current'` (the ▾ lists that note's siblings);
  // - Alt+N (NEW_ITEM_EVENT) runs the list's New note as its button does, so a folded list never blocks creating;
  // - "Show in list" in a folder step's menu opens every folder above the folder (not the folder itself), then
  //   reveal() unfolds a folded list (lifting the narrow-pane fold too, as a toggle click does) and scrolls the
  //   row into view, focused (the Tab stop) and picked (the keyboard-selected highlight). Only the list changes:
  //   the pane stays on its note, the open note keeps its current-row styling, the editor is untouched.
  // - Rename and Delete in the ▾ (ui/note-menu.ts, built without this instance's functions) run renameItem and
  //   deleteItem, the flows the row menu runs (NOTE_ACTION_EVENT).
  // All are removed by release(), and check `released` for an event dispatched mid-teardown.
  const onNewNoteEvent = (e: Event): void => {
    if (!released) newItem('note', (e as CustomEvent<NewNoteDetail | null>).detail?.parent === 'current' ? 'current' : 'list')
  }
  const onNewItemEvent = (): void => {
    if (!released) newItem('note')
  }
  const onRevealEvent = (e: Event): void => {
    const folderId = (e as CustomEvent<{ folderId?: unknown }>).detail?.folderId
    if (released || typeof folderId !== 'string') return
    openAncestors(folderId)
    list.reveal(folderId, { focus: true, highlight: true })
  }
  const onNoteActionEvent = (e: Event): void => {
    const detail = (e as CustomEvent<NoteActionDetail | null>).detail
    if (released || typeof detail?.id !== 'string') return
    if (detail.action === 'rename') renameItem(detail.id)
    else if (detail.action === 'delete') deleteItem(detail.id)
  }
  container.addEventListener(NEW_NOTE_EVENT, onNewNoteEvent)
  container.addEventListener(NEW_ITEM_EVENT, onNewItemEvent)
  container.addEventListener(REVEAL_NOTE_FOLDER_EVENT, onRevealEvent)
  container.addEventListener(NOTE_ACTION_EVENT, onNoteActionEvent)

  // Folder open/closed lives in nav (updateNav), which store.subscribe never hears of by design. onMutate does:
  // this list and one in the other pane (another note of the same owner, or any notes list of this document) both
  // follow a toggle made in either, and the rows never disagree with nav — notes-list.ts's Ctrl+→ relies on a
  // closed row meaning closed in nav, to open it rather than toggle it shut. Every other nav change (focus,
  // history) leaves `shownCollapsed` as it was, so it costs a string compare. Runs synchronously inside
  // updateNav; `released` guards a release mid-way.
  const offNav = ctx.store.onMutate((kind) => {
    if (kind !== 'nav' || released) return
    if (JSON.stringify(collapsedFolders(ctx.store.doc)) !== shownCollapsed) list.refresh()
  })

  return {
    root: list.root,
    list,
    onStoreChange(scope) {
      if (released) return
      // Titles, order, nesting, a node added or deleted elsewhere; a note body typed anywhere changes no row, so
      // that, the most frequent update by far, skips the rebuild. It can still add or drop a mention of the open
      // note, so the chip alone follows it (a rebuild renders the chip too).
      if (rowsUnchangedBy(scope)) {
        list.refreshBacklinks()
        return
      }
      const tm = findTeam()
      // The open note moved within its owner's tree (a drag, Ctrl+Arrow, Move to… here or in the other pane):
      // open the folders above it, as at mount, so its row is not left hidden inside a closed one. Only when its
      // path changed, so a folder the user closes over it afterwards stays closed. Nav only (updateNav, never
      // dirty), and no focus moves: the nav listener above just rebuilds the rows, keeping focus where it was.
      if (tm) {
        const path = pathKey(tm)
        if (path !== shownPath) {
          shownPath = path
          if (noteId !== undefined) openAncestors(noteId)
        }
      }
      list.refresh()
    },
    setHeading: (text) => list.setHeading(text),
    release() {
      if (released) return
      released = true
      offNav()
      container.removeEventListener(NEW_NOTE_EVENT, onNewNoteEvent)
      container.removeEventListener(NEW_ITEM_EVENT, onNewItemEvent)
      container.removeEventListener(REVEAL_NOTE_FOLDER_EVENT, onRevealEvent)
      container.removeEventListener(NOTE_ACTION_EVENT, onNoteActionEvent)
      list.dispose()
    },
  }
}

/**
 * Duplicate, copy and move for notes and folders, one implementation for both owners (core/notes.ts's
 * `NoteOwner`): a person's tree (`Person.notePages`) and the team's tree (`Team.noteTree`). Pure, like
 * core/card-transfer.ts (the card precedent these follow): no store, no scope, no undo — ui/note-menu.ts wraps
 * them in `store.update` / `deleteWithUndo`.
 *
 * The fixed notes (a person's Main, `Person.notes`; the team's Team notes, `Team.generalNotes`) are named by a
 * null id (a team's also by notes.ts's reserved `TEAM_MAIN_NOTE`). They can be duplicated or copied — the copy
 * is an ordinary note titled with the fixed name (`mainTitle`, already translated) — but never moved:
 * `transferNode` throws when asked to, since the menu never offers it. Nor does a note ever change owner kind (a
 * person's note never becomes a team's, or back): `transferNode` throws on that too.
 *
 * A folder always travels with everything under it (a copy re-ids every node and rewires `parentId`; a move keeps
 * every id), and never into itself or one of its descendants within its own owner.
 *
 * Mentions follow the card rule:
 * - within one team nothing is rewritten: a moved node keeps its id, so every mention of it still resolves (a
 *   `pnote:` mention names a note id, not its person), and the mentions inside it still point at this team;
 * - into another team every mention inside a moved or copied body becomes plain text (`stripAllRefs`: its ids
 *   mean nothing there), and a move also flattens the source team's mentions of each moved note to `~Title~`
 *   (`pnote:` or `tnote:` by owner kind), as a delete does (`unlinkRefsInTeam`);
 * - a copy always gets fresh ids, so nothing mentions it yet. A move keeps its ids, across teams too: nothing in
 *   the target mentions them, the source's mentions were just flattened, and the folders keep their open/closed
 *   state.
 */
import type { NoteNode, Team } from './types'
import { ensureOwnerNodes, findNode, noteTree, ownerNodes, placeNode, subtreeIds, TEAM_MAIN_NOTE, type NoteOwner } from './notes'
import { stripAllRefs, unlinkRefsInTeam } from './refs'

const isFixed = (owner: NoteOwner, id: string | null): id is null | typeof TEAM_MAIN_NOTE =>
  id === null || (owner.kind === 'team' && id === TEAM_MAIN_NOTE)

/** The next `order` after a list's last one: max+1 keeps "last" true when a damaged file repeats orders. */
const nextOrder = (items: readonly { order: number }[]): number => Math.max(items.length, ...items.map((n) => n.order + 1))

const sameOwner = (a: NoteOwner, b: NoteOwner): boolean =>
  a.teamId === b.teamId && (a.kind === 'team' ? b.kind === 'team' : b.kind === 'person' && a.personId === b.personId)

/** The fixed note's text (Main / Team notes), or undefined when the person is gone. */
function fixedBody(team: Team, owner: NoteOwner): string | undefined {
  if (owner.kind === 'team') return team.generalNotes ?? ''
  return team[owner.group].find((p) => p.id === owner.personId)?.notes
}

/** A note holding the fixed note's text through `body`, titled `mainTitle`, not yet in any tree. */
function fixedCopy(text: string, mainTitle: string, body: (b: string) => string): NoteNode {
  return { id: crypto.randomUUID(), kind: 'note', title: mainTitle, parentId: null, order: 0, body: body(text) }
}

/**
 * Fresh copies of node `id` and everything under it (in tree order), each with a new id; children point at their
 * copied parent, and the root's `parentId` is left for the caller to set. `body` passes each body through.
 */
function cloneSubtree(nodes: readonly NoteNode[], id: string, body: (b: string) => string): NoteNode[] {
  const tree = noteTree(nodes)
  const ids = subtreeIds(tree, id)
  const newId = new Map(ids.map((old) => [old, crypto.randomUUID()]))
  return ids.map((old) => {
    const n = tree.node(old)!
    // subtreeIds walks the tree's children, so every node below the root sits under its raw parentId, which is in the set.
    const parentId = old === id ? n.parentId : newId.get(n.parentId!) ?? null
    return { ...n, id: newId.get(old)!, parentId, body: body(n.body) }
  })
}

/** Appends `sub` (a root first, then what is under it) to `nodes`, the root last under `parentId`. */
function appendSubtree(nodes: NoteNode[], sub: NoteNode[], parentId: string | null): void {
  const root = sub[0]!
  root.parentId = parentId
  root.order = nextOrder(noteTree(nodes).children(parentId))
  nodes.push(...sub)
}

/**
 * A copy of node `id` (a folder with its whole subtree, re-ided) right after the original, under the same shown
 * folder: the root titled "<title> (copy)" through `copySuffix`, the nodes below it keeping their titles. A null
 * id (or a team's TEAM_MAIN_NOTE) copies the fixed note into a top-level note titled `mainTitle`, placed first
 * (right after the pinned Main / Team notes). Throws for an unknown id or a missing person: callers look them up
 * first.
 */
export function duplicateNode(team: Team, owner: NoteOwner, id: string | null, copySuffix: (t: string) => string, mainTitle: string): NoteNode {
  const nodes = ensureOwnerNodes(team, owner)
  const text = fixedBody(team, owner)
  if (!nodes || text === undefined) throw new Error('duplicateNode: no such person')
  if (isFixed(owner, id)) {
    const copy = fixedCopy(text, mainTitle, (b) => b)
    appendSubtree(nodes, [copy], null)
    placeNode(nodes, copy.id, null, 0)
    return copy
  }
  const src = findNode(nodes, id)
  if (!src) throw new Error(`duplicateNode: no node ${id}`)
  const tree = noteTree(nodes)
  const parent = tree.parentOf(src)
  const at = tree.children(parent).indexOf(src)
  const sub = cloneSubtree(nodes, id, (b) => b)
  sub[0]!.title = copySuffix(src.title)
  appendSubtree(nodes, sub, parent)
  placeNode(nodes, sub[0]!.id, parent, at + 1)
  return sub[0]!
}

/**
 * Copies or moves node `from.id` (null / a team's TEAM_MAIN_NOTE = the fixed note, copy only) to the end of
 * `to.parentId` (null = top level) of `to.owner`, in any team. Throws when the owners' kinds differ or when asked
 * to move a fixed note.
 *
 * - Within its own owner a move re-parents in place (placeNode), and a copy lands a re-ided snapshot; both refuse
 *   the node's own subtree as a target (the picker never offers it). Copying the fixed note to its own top level
 *   is a Duplicate (placed first).
 * - To another owner the whole subtree goes: copied (re-ided), or moved out of the source in place and appended
 *   under the target with its ids. Another person of the same team keeps every mention working.
 * - A missing team, person, node or target folder changes nothing.
 */
export function transferNode(
  teams: Team[],
  from: { owner: NoteOwner; id: string | null },
  to: { owner: NoteOwner; parentId: string | null },
  mode: 'copy' | 'move',
  mainTitle: string,
): void {
  if (from.owner.kind !== to.owner.kind) throw new Error('transferNode: a note never changes owner kind (person ↔ team)')
  if (mode === 'move' && isFixed(from.owner, from.id)) throw new Error('transferNode: a fixed note cannot be moved')
  const src = teams.find((t) => t.id === from.owner.teamId)
  const dst = teams.find((t) => t.id === to.owner.teamId)
  if (!src || !dst) return
  const srcText = fixedBody(src, from.owner)
  if (srcText === undefined || fixedBody(dst, to.owner) === undefined) return // a person is gone
  // Read without creating: a refused transfer must leave no empty `notePages` behind.
  const dstNodesNow = ownerNodes(dst, to.owner) ?? []
  if (to.parentId !== null && findNode(dstNodesNow, to.parentId)?.kind !== 'folder') return
  const sameTeam = src === dst
  const own = sameOwner(from.owner, to.owner)
  const body = (b: string): string => (sameTeam ? b : stripAllRefs(b))
  if (isFixed(from.owner, from.id)) {
    // "Copying Main / Team notes to its own owner is the same as Duplicate" (spec) — at the top level, where
    // Duplicate puts it; into a folder it lands last there, like any copy.
    if (own && to.parentId === null) { duplicateNode(src, from.owner, null, (t) => t, mainTitle); return }
    appendSubtree(ensureOwnerNodes(dst, to.owner)!, [fixedCopy(srcText, mainTitle, body)], to.parentId)
    return
  }
  const srcNodes = ownerNodes(src, from.owner)
  const node = findNode(srcNodes, from.id)
  if (!srcNodes || !node) return
  const srcTree = noteTree(srcNodes)
  const ids = subtreeIds(srcTree, from.id)
  if (own && to.parentId !== null && ids.includes(to.parentId)) return // a folder into itself
  if (own && mode === 'move') {
    placeNode(srcNodes, from.id, to.parentId, Number.MAX_SAFE_INTEGER)
    return
  }
  const dstNodes = ensureOwnerNodes(dst, to.owner)!
  if (mode === 'copy') {
    appendSubtree(dstNodes, cloneSubtree(srcNodes, from.id, body), to.parentId)
    return
  }
  const moving = new Set(ids)
  const sub = ids.map((id) => srcTree.node(id)!)
  const parent = srcTree.parentOf(node)
  // In place: callers may hold the array.
  for (let i = srcNodes.length - 1; i >= 0; i--) if (moving.has(srcNodes[i]!.id)) srcNodes.splice(i, 1)
  noteTree(srcNodes).children(parent).forEach((n, i) => { n.order = i })
  for (const n of sub) n.body = body(n.body)
  appendSubtree(dstNodes, sub, to.parentId)
  if (!sameTeam) {
    // Folders are never mentionable, and the fixed team note's reserved target is never unlinked (as removeNode).
    const titles = new Map(sub.filter((n) => n.kind !== 'folder' && (from.owner.kind === 'person' || n.id !== TEAM_MAIN_NOTE)).map((n) => [n.id, n.title]))
    unlinkRefsInTeam(src, from.owner.kind === 'person' ? 'pnote' : 'tnote', titles)
  }
}

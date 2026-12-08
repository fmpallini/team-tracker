/**
 * Duplicate, copy and move for notes: a person's extra notes (`Person.notePages`) and the nodes of a team's note
 * tree (`Team.noteTree`). Pure, like core/card-transfer.ts (the card precedent these follow): no store, no scope,
 * no undo — ui/note-menu.ts wraps them in `store.update` / `deleteWithUndo`.
 *
 * The fixed notes (a person's Main, `Person.notes`; the team's Team notes, `Team.generalNotes`) are named by a
 * null note id, or by notes.ts's reserved `TEAM_MAIN_NOTE`. They can be duplicated or copied — the copy is an
 * ordinary note titled with the fixed name (`mainTitle`, already translated) — but never moved: the transfer
 * functions throw when asked to, since the menu never offers it.
 *
 * Mentions follow the card rule:
 * - within one team nothing is rewritten: a moved note keeps its id, so every mention of it still resolves, and
 *   the mentions inside it still point at this team;
 * - into another team every mention inside a moved or copied body becomes plain text (`stripAllRefs`: its ids
 *   mean nothing there), and a move also flattens the source team's mentions of each moved note to `~Title~`,
 *   as a delete does (`unlinkRefsInTeam`);
 * - a copy always gets fresh ids (a folder copy re-ids every node and rewires `parentId`), so nothing mentions it
 *   yet. A move keeps its ids, across teams too: nothing in the target mentions them, the source's mentions were
 *   just flattened, and the folders keep their open/closed state.
 */
import type { Person, PersonNote, Team, TeamNoteNode } from './types'
import { findPersonNote, findTeamNode, personTree, placeNode, subtreeIds, teamNodes, teamTree, TEAM_MAIN_NOTE } from './notes'
import { stripAllRefs, unlinkRefsInTeam } from './refs'

const isFixed = (id: string | null): id is null | typeof TEAM_MAIN_NOTE => id === null || id === TEAM_MAIN_NOTE

/** The next `order` after a list's last one: max+1 keeps "last" true when a damaged file repeats orders. */
const nextOrder = (items: readonly { order: number }[]): number => Math.max(items.length, ...items.map((n) => n.order + 1))

function findPerson(team: Team, personId: string): Person | undefined {
  return team.members.find((p) => p.id === personId) ?? team.stakeholders.find((p) => p.id === personId)
}

/** A new top-level note with a fresh id, not yet in any list. */
function topLevelNote(title: string, body: string, order: number): PersonNote {
  return { id: crypto.randomUUID(), kind: 'note', title, parentId: null, order, body }
}

// --- person notes -----------------------------------------------------------------------------------------

/**
 * A copy of note `noteId` (null / TEAM_MAIN_NOTE = Main) right after the original, in the same person:
 * "<title> (copy)" through `copySuffix`, or `mainTitle` for Main (placed first, right after Main).
 * Throws for an unknown note id: callers look it up first. `team` goes unused (a copy within the team rewrites
 * nothing); it keeps the two duplicates' signatures alike.
 */
export function duplicatePersonNote(_team: Team, p: Person, noteId: string | null, copySuffix: (t: string) => string, mainTitle: string): PersonNote {
  const pages = (p.notePages ??= [])
  if (isFixed(noteId)) {
    const copy = topLevelNote(mainTitle, p.notes, nextOrder(pages))
    pages.push(copy)
    placeNode(pages, copy.id, null, 0)
    return copy
  }
  const src = findPersonNote(p, noteId)
  if (!src) throw new Error(`duplicatePersonNote: no note ${noteId}`)
  const at = personTree(p).children(null).indexOf(src)
  const copy = topLevelNote(copySuffix(src.title), src.body, nextOrder(pages))
  pages.push(copy)
  placeNode(pages, copy.id, null, at + 1)
  return copy
}

/**
 * Copies or moves note `from.noteId` (null / TEAM_MAIN_NOTE = Main, copy only) to the end of `to.personId`'s
 * notes, in any team. Moving to the same person changes nothing; copying Main to its own person is a Duplicate.
 * A missing team, person or note changes nothing.
 */
export function transferPersonNote(
  teams: Team[],
  from: { teamId: string; personId: string; noteId: string | null },
  to: { teamId: string; personId: string },
  mode: 'copy' | 'move',
  mainTitle: string,
): void {
  if (mode === 'move' && isFixed(from.noteId)) throw new Error('transferPersonNote: the fixed Main note cannot be moved')
  const src = teams.find((t) => t.id === from.teamId)
  const dst = teams.find((t) => t.id === to.teamId)
  const srcPerson = src && findPerson(src, from.personId)
  const dstPerson = dst && findPerson(dst, to.personId)
  if (!src || !dst || !srcPerson || !dstPerson) return
  const sameTeam = src === dst
  if (isFixed(from.noteId)) {
    // "Copying Main from its own person is the same as Duplicate" (spec).
    if (srcPerson === dstPerson) { duplicatePersonNote(src, srcPerson, null, (t) => t, mainTitle); return }
    const pages = (dstPerson.notePages ??= [])
    pages.push(topLevelNote(mainTitle, sameTeam ? srcPerson.notes : stripAllRefs(srcPerson.notes), nextOrder(pages)))
    return
  }
  const note = findPersonNote(srcPerson, from.noteId)
  if (!note) return
  if (mode === 'move') {
    if (srcPerson === dstPerson) return
    srcPerson.notePages!.splice(srcPerson.notePages!.indexOf(note), 1)
    personTree(srcPerson).children(null).forEach((n, i) => { n.order = i })
    const pages = (dstPerson.notePages ??= [])
    // Lands at the top level of the other person's list: a folder id of its old owner means nothing there.
    note.parentId = null
    note.order = nextOrder(pages)
    if (!sameTeam) note.body = stripAllRefs(note.body)
    pages.push(note)
    if (!sameTeam) unlinkRefsInTeam(src, 'pnote', new Map([[note.id, note.title]]))
    return
  }
  const pages = (dstPerson.notePages ??= [])
  pages.push(topLevelNote(note.title, sameTeam ? note.body : stripAllRefs(note.body), nextOrder(pages)))
}

// --- team tree --------------------------------------------------------------------------------------------

/**
 * Fresh copies of node `id` and everything under it (in tree order), each with a new id; children point at their
 * copied parent, and the root's `parentId` is left for the caller to set. `body` passes each body through.
 */
function cloneSubtree(team: Team, id: string, body: (b: string) => string): TeamNoteNode[] {
  const tree = teamTree(team)
  const ids = subtreeIds(tree, id)
  const newId = new Map(ids.map((old) => [old, crypto.randomUUID()]))
  return ids.map((old) => {
    const n = tree.node(old)!
    // subtreeIds walks the tree's children, so every node below the root sits under its raw parentId, which is in the set.
    const parentId = old === id ? n.parentId : newId.get(n.parentId!) ?? null
    return { ...n, id: newId.get(old)!, parentId, body: body(n.body) }
  })
}

/** Appends `nodes` (a root first, then what is under it) to the team's tree, the root last under `parentId`. */
function appendSubtree(team: Team, nodes: TeamNoteNode[], parentId: string | null): void {
  const root = nodes[0]!
  root.parentId = parentId
  root.order = nextOrder(teamTree(team).children(parentId))
  ;(team.noteTree ??= []).push(...nodes)
}

/** A note holding the fixed Team notes' text, titled `mainTitle`, not yet in any tree. */
function teamMainCopy(team: Team, mainTitle: string, body: (b: string) => string): TeamNoteNode {
  return { id: crypto.randomUUID(), kind: 'note', title: mainTitle, parentId: null, order: 0, body: body(team.generalNotes ?? '') }
}

/**
 * A copy of node `id` (a folder with its whole subtree, re-ided) right after the original, under the same folder:
 * the root titled "<title> (copy)" through `copySuffix`, the nodes below it keeping their titles. TEAM_MAIN_NOTE
 * copies Team notes into a top-level note titled `mainTitle`, placed first (right after the pinned Team notes).
 * Throws for an unknown id: callers look it up first.
 */
export function duplicateTeamNode(team: Team, id: string, copySuffix: (t: string) => string, mainTitle: string): TeamNoteNode {
  if (id === TEAM_MAIN_NOTE) {
    const copy = teamMainCopy(team, mainTitle, (b) => b)
    appendSubtree(team, [copy], null)
    placeNode(teamNodes(team), copy.id, null, 0)
    return copy
  }
  const src = findTeamNode(team, id)
  if (!src) throw new Error(`duplicateTeamNode: no node ${id}`)
  const tree = teamTree(team)
  const parent = tree.parentOf(src)
  const at = tree.children(parent).indexOf(src)
  const nodes = cloneSubtree(team, id, (b) => b)
  nodes[0]!.title = copySuffix(src.title)
  appendSubtree(team, nodes, parent)
  placeNode(teamNodes(team), nodes[0]!.id, parent, at + 1)
  return nodes[0]!
}

/**
 * Copies or moves node `from.id` (TEAM_MAIN_NOTE = Team notes, copy only) to the end of `to.parentId` (null = top
 * level) in any team. A move within the team re-parents in place (placeNode), so it refuses the node's own
 * subtree as a target; a copy or a move into another team carries the whole subtree. Copying Team notes to its
 * own team's top level is a Duplicate. A missing team, node or target folder changes nothing.
 */
export function transferTeamNode(
  teams: Team[],
  from: { teamId: string; id: string },
  to: { teamId: string; parentId: string | null },
  mode: 'copy' | 'move',
  mainTitle: string,
): void {
  if (mode === 'move' && from.id === TEAM_MAIN_NOTE) throw new Error('transferTeamNode: the fixed Team notes cannot be moved')
  const src = teams.find((t) => t.id === from.teamId)
  const dst = teams.find((t) => t.id === to.teamId)
  if (!src || !dst) return
  if (to.parentId !== null && findTeamNode(dst, to.parentId)?.kind !== 'folder') return
  const sameTeam = src === dst
  const body = (b: string): string => (sameTeam ? b : stripAllRefs(b))
  if (from.id === TEAM_MAIN_NOTE) {
    // "Copying Team notes within its own team is the same as Duplicate" (spec) — at the top level, where
    // Duplicate puts it; into a folder it lands last there, like any copy.
    if (sameTeam && to.parentId === null) { duplicateTeamNode(src, TEAM_MAIN_NOTE, (t) => t, mainTitle); return }
    appendSubtree(dst, [teamMainCopy(src, mainTitle, body)], to.parentId)
    return
  }
  const node = findTeamNode(src, from.id)
  if (!node) return
  if (mode === 'copy') {
    // Cloned before anything is added, so a copy into the node's own subtree (same team) is a plain snapshot.
    appendSubtree(dst, cloneSubtree(src, from.id, body), to.parentId)
    return
  }
  if (sameTeam) {
    placeNode(teamNodes(src), from.id, to.parentId, Number.MAX_SAFE_INTEGER) // refuses the node's own subtree
    return
  }
  const srcTree = teamTree(src)
  const ids = subtreeIds(srcTree, from.id)
  const moving = new Set(ids)
  const nodes = ids.map((id) => srcTree.node(id)!)
  const titles = new Map(nodes.filter((n) => n.kind !== 'folder').map((n) => [n.id, n.title]))
  const parent = srcTree.parentOf(node)
  // In place: callers may hold the array.
  const all = teamNodes(src)
  for (let i = all.length - 1; i >= 0; i--) if (moving.has(all[i]!.id)) all.splice(i, 1)
  teamTree(src).children(parent).forEach((n, i) => { n.order = i })
  for (const n of nodes) n.body = stripAllRefs(n.body)
  appendSubtree(dst, nodes, to.parentId)
  unlinkRefsInTeam(src, 'tnote', titles)
}

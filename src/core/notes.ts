/**
 * The note model of schema 21: extra note pages per person (`Person.notePages`) and a tree of folders and
 * notes per team (`Team.noteTree`). Pure functions over the objects passed in — no store, no scope, no undo
 * (callers wrap them in `store.update`/`edit()`).
 *
 * The fixed notes are the old fields (`Person.notes` = "Main", `Team.generalNotes` = "Team notes"), so nothing
 * here touches them. A mention of the fixed team note targets the reserved `TEAM_MAIN_NOTE`.
 *
 * One rule every reader of the tree shares: a node whose parent is missing, is not a folder, or which sits in
 * a cycle counts as top level. A hand-edited plain file can hold such nodes (validation checks neither
 * `kind` values nor ids), so none of them may vanish from the UI or loop forever. A `kind` that is neither
 * 'folder' nor 'note' is treated as a note.
 */
import type { Doc, Loc, Person, PersonNote, Team, TeamNoteNode } from './types'
import { findTeam } from './document'
import { unlinkRefsInTeam } from './refs'

/** The `tnote:` mention target of the fixed "Team notes" note (`Team.generalNotes`). */
export const TEAM_MAIN_NOTE = 'main'

const byOrder = <T extends { order: number }>(items: readonly T[]): T[] => [...items].sort((a, b) => a.order - b.order)
const isFolder = (n: TeamNoteNode): boolean => n.kind === 'folder'

// --- person pages ---------------------------------------------------------

/** The person's extra pages in display order ([] when there are none). A copy: the stored array keeps its order. */
export function personNotes(p: Person): PersonNote[] {
  return byOrder(p.notePages ?? [])
}

export function findPersonNote(p: Person, noteId: string): PersonNote | undefined {
  return p.notePages?.find((n) => n.id === noteId)
}

/** Appends a page after the last one. */
export function addPersonNote(p: Person, title: string): PersonNote {
  const pages = (p.notePages ??= [])
  // count equals the next index for a well-formed list; max+1 keeps "last" true when a damaged file repeats orders.
  const order = Math.max(pages.length, ...pages.map((n) => n.order + 1))
  const note: PersonNote = { id: crypto.randomUUID(), title, body: '', order }
  pages.push(note)
  return note
}

/** Moves a page to `index` (clamped) among the person's pages and renumbers them 0..n-1. */
export function placePersonNote(p: Person, noteId: string, index: number): void {
  const note = findPersonNote(p, noteId)
  if (!note) return
  const rest = personNotes(p).filter((n) => n !== note)
  rest.splice(clampIndex(index, rest.length), 0, note)
  rest.forEach((n, i) => { n.order = i })
}

/** Removes a page and flattens every `pnote:` mention of it in the team to `~Title~`. */
export function removePersonNote(team: Team, p: Person, noteId: string): void {
  const note = findPersonNote(p, noteId)
  if (!note || !p.notePages) return
  p.notePages.splice(p.notePages.indexOf(note), 1)
  personNotes(p).forEach((n, i) => { n.order = i })
  unlinkRefsInTeam(team, 'pnote', new Map([[note.id, note.title]]))
}

/** "Mei Chen › Career plan" — the tooltip path of a person page. */
export function personNotePath(p: Person, note: PersonNote): string {
  return `${p.name} › ${note.title}`
}

// --- team tree ------------------------------------------------------------

/** Every node of the team's tree in stored order ([] when there is none). */
export function teamNodes(team: Team): TeamNoteNode[] {
  return team.noteTree ?? []
}

export function findTeamNode(team: Team, id: string): TeamNoteNode | undefined {
  return team.noteTree?.find((n) => n.id === id)
}

/** Whether `node` is reachable from itself through `parentId` (a hand-edited file only). */
function inCycle(nodes: readonly TeamNoteNode[], node: TeamNoteNode): boolean {
  const seen = new Set<string>([node.id])
  for (let p = nodes.find((n) => n.id === node.parentId); p; p = nodes.find((n) => n.id === p!.parentId)) {
    if (p === node) return true
    if (seen.has(p.id)) return false // an ancestor loops, but `node` hangs off it rather than sitting in it
    seen.add(p.id)
  }
  return false
}

/** The node's parent id as every reader sees it: null when top level, or when the parent is missing, a note or a cycle member. */
function effectiveParent(nodes: readonly TeamNoteNode[], node: TeamNoteNode): string | null {
  if (node.parentId === null) return null
  const parent = nodes.find((n) => n.id === node.parentId)
  if (!parent || !isFolder(parent) || inCycle(nodes, node)) return null
  return parent.id
}

function childIndex(team: Team): Map<string | null, TeamNoteNode[]> {
  const nodes = teamNodes(team)
  const index = new Map<string | null, TeamNoteNode[]>()
  for (const n of nodes) {
    const key = effectiveParent(nodes, n)
    const list = index.get(key)
    if (list) list.push(n)
    else index.set(key, [n])
  }
  for (const [key, list] of index) index.set(key, byOrder(list))
  return index
}

/** The nodes directly under `parentId` (null = top level) in display order. */
export function childrenOf(team: Team, parentId: string | null): TeamNoteNode[] {
  return childIndex(team).get(parentId) ?? []
}

/** The chain from the outermost folder down to the node itself; stops at a missing or repeated parent. */
export function nodePath(team: Team, id: string): TeamNoteNode[] {
  const nodes = teamNodes(team)
  const path: TeamNoteNode[] = []
  const seen = new Set<string>()
  for (let n = nodes.find((x) => x.id === id); n && !seen.has(n.id); n = nodes.find((x) => x.id === n!.parentId)) {
    seen.add(n.id)
    path.unshift(n)
  }
  return path
}

/** The node's id followed by the ids of everything under it ([] for an unknown id). */
export function descendantIds(team: Team, id: string): string[] {
  if (!findTeamNode(team, id)) return []
  const index = childIndex(team)
  const out: string[] = []
  const seen = new Set<string>()
  const walk = (cur: string): void => {
    if (seen.has(cur)) return
    seen.add(cur)
    out.push(cur)
    for (const child of index.get(cur) ?? []) walk(child.id)
  }
  walk(id)
  return out
}

/** Appends a folder or note after the last of its siblings. */
export function addTeamNode(team: Team, kind: 'folder' | 'note', title: string, parentId: string | null): TeamNoteNode {
  const nodes = (team.noteTree ??= [])
  const siblings = childrenOf(team, parentId)
  const order = Math.max(siblings.length, ...siblings.map((n) => n.order + 1))
  const node: TeamNoteNode = { id: crypto.randomUUID(), kind, title, parentId, order, body: '' }
  nodes.push(node)
  return node
}

/**
 * Moves a node under `parentId` (null = top level) at `index` (clamped) and renumbers both sibling lists.
 * Returns false and changes nothing when the target would be the node itself or one of its descendants (a
 * cycle), or is missing or not a folder.
 */
export function placeTeamNode(team: Team, id: string, parentId: string | null, index: number): boolean {
  const node = findTeamNode(team, id)
  if (!node) return false
  if (parentId !== null) {
    const target = findTeamNode(team, parentId)
    if (!target || !isFolder(target)) return false
    // Walk up the target's raw parent chain: reaching `node` means the move would close a loop.
    if (nodePath(team, parentId).some((n) => n === node)) return false
  }
  const from = effectiveParent(teamNodes(team), node)
  const rest = childrenOf(team, parentId).filter((n) => n !== node)
  node.parentId = parentId
  rest.splice(clampIndex(index, rest.length), 0, node)
  rest.forEach((n, i) => { n.order = i })
  if (from !== parentId) childrenOf(team, from).forEach((n, i) => { n.order = i })
  return true
}

/**
 * Removes a node and everything under it, flattens the `tnote:` mentions of each removed note to `~Title~`
 * and returns how many notes (folders excluded) went. The fixed team note's reserved target is never unlinked.
 */
export function removeTeamNode(team: Team, id: string): number {
  const ids = new Set(descendantIds(team, id))
  if (ids.size === 0 || !team.noteTree) return 0
  const titles = new Map<string, string>()
  for (const n of team.noteTree) {
    if (ids.has(n.id) && !isFolder(n) && n.id !== TEAM_MAIN_NOTE) titles.set(n.id, n.title)
  }
  let removedNotes = 0
  for (const n of team.noteTree) if (ids.has(n.id) && !isFolder(n)) removedNotes++
  // In place: callers may hold the array.
  for (let i = team.noteTree.length - 1; i >= 0; i--) if (ids.has(team.noteTree[i]!.id)) team.noteTree.splice(i, 1)
  unlinkRefsInTeam(team, 'tnote', titles)
  return removedNotes
}

/** "Projects › Ingress migration › Q1 kickoff" — the folders above a node and its own title ('' for an unknown id). */
export function teamNotePath(team: Team, id: string): string {
  return nodePath(team, id).map((n) => n.title).join(' › ')
}

function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(index, length))
}

/**
 * The loc with a dangling `noteId` dropped, so a stale favorite, history entry or mention opens the owner's
 * Main / Team notes instead of a blank pane. Dangling means the page or node is gone, or (team) is a folder;
 * the reserved `TEAM_MAIN_NOTE` is the fixed note and normalises to no id. Returns `loc` itself when nothing
 * changes. A missing person or team is left alone: the "not found" handling of the module owns that case.
 */
export function resolveNoteLoc(doc: Doc, loc: Loc): Loc {
  const ref = loc.ref
  if (ref.kind === 'person') {
    if (ref.noteId === undefined) return loc
    const person = findTeam(doc, loc.teamId)?.[ref.group]?.find((p) => p.id === ref.personId)
    if (!person || findPersonNote(person, ref.noteId)) return loc
    return { teamId: loc.teamId, ref: { kind: 'person', personId: ref.personId, group: ref.group } }
  }
  if (ref.kind === 'general') {
    if (ref.noteId === undefined) return loc
    const team = findTeam(doc, loc.teamId)
    if (!team) return loc
    const node = ref.noteId === TEAM_MAIN_NOTE ? undefined : findTeamNode(team, ref.noteId)
    if (node && !isFolder(node)) return loc
    return { teamId: loc.teamId, ref: { kind: 'general' } }
  }
  return loc
}

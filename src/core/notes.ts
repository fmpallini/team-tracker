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

/**
 * One team's tree as every reader sees it, built in one O(n) pass so a walk over the whole tree costs O(n) rather
 * than a fresh scan per folder (a 1000-node tree took most of a second per walk when every level re-scanned). A
 * snapshot: build it once per call site and drop it — nodes are mutated in place (order, parentId, title), so
 * keeping one across an edit would serve a stale shape.
 *
 * `parentOf` is the shown parent: null when top level, or when the raw parent is missing, is not a folder, or the
 * node sits in a parentId cycle (a hand-edited file). Everything that places a node — the side list, the
 * breadcrumb, the hover path, search titles, the copy/move pickers — goes through it, so they cannot disagree.
 */
export interface TeamTree {
  /** The node with this id (the first, when a damaged file repeats one — as `findTeamNode`). */
  node(id: string): TeamNoteNode | undefined
  /** The folder `node` shows under (null = top level). */
  parentOf(node: TeamNoteNode): string | null
  /** The nodes shown directly under `parentId` (null = top level), in display order. */
  children(parentId: string | null): readonly TeamNoteNode[]
  /** The shown chain from the outermost folder down to the node itself ([] for an unknown id). */
  path(id: string): TeamNoteNode[]
}

export function teamTree(team: Team): TeamTree {
  const nodes = teamNodes(team)
  const byId = new Map<string, TeamNoteNode>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const rawParent = (n: TeamNoteNode): TeamNoteNode | undefined => (n.parentId === null ? undefined : byId.get(n.parentId))

  // The nodes on a parentId cycle. Following raw parents is a functional graph over the first node of each id (a
  // repeated id's later nodes are never reached, so never on a cycle): walk each unvisited chain, and the first
  // node met again *within this walk* closes a cycle made of the walk's tail from it. One visit per node: O(n).
  const inCycle = new Set<TeamNoteNode>()
  const done = new Set<TeamNoteNode>()
  for (const start of byId.values()) {
    const walk: TeamNoteNode[] = []
    const onWalk = new Map<TeamNoteNode, number>()
    let n: TeamNoteNode | undefined = start
    while (n && !done.has(n) && !onWalk.has(n)) {
      onWalk.set(n, walk.length)
      walk.push(n)
      n = rawParent(n)
    }
    if (n && onWalk.has(n)) for (let i = onWalk.get(n)!; i < walk.length; i++) inCycle.add(walk[i]!)
    for (const w of walk) done.add(w)
  }

  const parentOf = (n: TeamNoteNode): string | null => {
    const parent = rawParent(n)
    return parent && isFolder(parent) && !inCycle.has(n) ? parent.id : null
  }
  const grouped = new Map<string | null, TeamNoteNode[]>()
  for (const n of nodes) {
    const key = parentOf(n)
    const list = grouped.get(key)
    if (list) list.push(n)
    else grouped.set(key, [n])
  }
  for (const [key, list] of grouped) grouped.set(key, byOrder(list))

  return {
    node: (id) => byId.get(id),
    parentOf,
    children: (parentId) => grouped.get(parentId) ?? [],
    path(id) {
      const path: TeamNoteNode[] = []
      // A shown chain cannot loop (a cycle member shows at top level); `seen` guards a repeated id regardless.
      const seen = new Set<TeamNoteNode>()
      for (let n = byId.get(id); n && !seen.has(n);) {
        seen.add(n)
        path.unshift(n)
        const up = parentOf(n)
        n = up === null ? undefined : byId.get(up)
      }
      return path
    },
  }
}

/** The folder `node` shows under (null = top level): `TeamTree.parentOf` for a one-off question. */
export function shownParent(team: Team, node: TeamNoteNode): string | null {
  return teamTree(team).parentOf(node)
}

/** The nodes directly under `parentId` (null = top level) in display order. A walk over many folders builds one `teamTree` instead. */
export function childrenOf(team: Team, parentId: string | null): TeamNoteNode[] {
  return [...teamTree(team).children(parentId)]
}

/** The shown chain from the outermost folder down to the node itself, as the side list nests it ([] for an unknown id). */
export function nodePath(team: Team, id: string): TeamNoteNode[] {
  return teamTree(team).path(id)
}

/** The tree's notes (folders skipped) in the order the side list shows them: depth-first, each level in its manual order. */
export function teamNotesInDisplayOrder(team: Team, tree: TeamTree = teamTree(team)): TeamNoteNode[] {
  const out: TeamNoteNode[] = []
  // The tree never yields a cycle; `seen` keeps a damaged file's repeated id from walking one folder twice.
  const seen = new Set<string>()
  const walk = (parentId: string | null): void => {
    for (const n of tree.children(parentId)) {
      if (seen.has(n.id)) continue
      seen.add(n.id)
      if (isFolder(n)) walk(n.id)
      else out.push(n)
    }
  }
  walk(null)
  return out
}

/** The node's id followed by the ids of everything under it ([] for an unknown id). */
export function descendantIds(team: Team, id: string, tree: TeamTree = teamTree(team)): string[] {
  if (!tree.node(id)) return []
  const out: string[] = []
  const seen = new Set<string>()
  const walk = (cur: string): void => {
    if (seen.has(cur)) return
    seen.add(cur)
    out.push(cur)
    for (const child of tree.children(cur)) walk(child.id)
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
    // Walk up the target's raw parent chain (not the shown one, which stops at a cycle): reaching `node` means the
    // move would close a loop.
    const seen = new Set<string>()
    for (let n: TeamNoteNode | undefined = target; n && !seen.has(n.id); n = n.parentId === null ? undefined : findTeamNode(team, n.parentId)) {
      if (n === node) return false
      seen.add(n.id)
    }
  }
  const before = teamTree(team)
  const from = before.parentOf(node)
  const rest = before.children(parentId).filter((n) => n !== node)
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

/**
 * The note model of schema 21: a tree of folders and notes per person (`Person.notePages`) and per team
 * (`Team.noteTree`), both made of the one `NoteNode` shape and read through the one tree core below, so a rule
 * (damaged nodes, ordering, cycles, deletes) can never differ between the two owners. Pure functions over the
 * objects passed in — no store, no scope, no undo (callers wrap them in `store.update`/`edit()`).
 *
 * The fixed notes are the old fields (`Person.notes` = "Main", `Team.generalNotes` = "Team notes"), so nothing
 * here touches them. A mention of the fixed team note targets the reserved `TEAM_MAIN_NOTE`.
 *
 * One rule every reader of a tree shares: a node whose parent is missing, is not a folder, or which sits in
 * a cycle counts as top level. A hand-edited plain file can hold such nodes (validation checks neither
 * `kind` values nor ids), so none of them may vanish from the UI or loop forever. A `kind` that is neither
 * 'folder' nor 'note' is treated as a note.
 */
import type { Doc, Loc, NoteNode, Person, Team } from './types'
import { findTeam } from './document'
import { unlinkRefsInTeam } from './refs'

/** The `tnote:` mention target of the fixed "Team notes" note (`Team.generalNotes`). */
export const TEAM_MAIN_NOTE = 'main'

/** Whose tree: a team's (`noteTree`) or one person's (`notePages`). `teamId` names the team the person is in. */
export type NoteOwner =
  | { kind: 'team'; teamId: string }
  | { kind: 'person'; teamId: string; personId: string; group: 'stakeholders' | 'members' }

/** A person's notes as an owner. */
export type PersonNoteOwner = Extract<NoteOwner, { kind: 'person' }>

const byOrder = <T extends { order: number }>(items: readonly T[]): T[] => [...items].sort((a, b) => a.order - b.order)
const isFolder = (n: NoteNode): boolean => n.kind === 'folder'

// --- owners ---------------------------------------------------------------

/** The person a person owner names (by group and id in `team`), or undefined when they are gone. */
export function ownerPerson(team: Team, owner: PersonNoteOwner): Person | undefined {
  return team[owner.group].find((p) => p.id === owner.personId)
}

/** Whether the owner is still in `team`: a team always is, a person until they are deleted or moved out. */
export function ownerPresent(team: Team, owner: NoteOwner): boolean {
  return owner.kind === 'team' || ownerPerson(team, owner) !== undefined
}

/** The owner of person `personId`'s notes in `team`, whichever group they are in; undefined when they are not in it. */
export function personOwner(team: Team, personId: string): PersonNoteOwner | undefined {
  for (const group of ['stakeholders', 'members'] as const) {
    if (team[group].some((p) => p.id === personId)) return { kind: 'person', teamId: team.id, personId, group }
  }
  return undefined
}

/**
 * Who in `team` holds person-note node `id` in their own notes, with the node (a folder too: the caller decides
 * what one means). A move between people of a team keeps the id, so this is how a mention or an open pane finds
 * a note after it moved. Undefined when no one in the team holds it.
 */
export function personNoteOwner(team: Team, id: string): { owner: PersonNoteOwner; node: NoteNode } | undefined {
  for (const group of ['stakeholders', 'members'] as const) {
    for (const p of team[group]) {
      const node = findPersonNote(p, id)
      if (node) return { owner: { kind: 'person', teamId: team.id, personId: p.id, group }, node }
    }
  }
  return undefined
}

/** The owner's live node array, or undefined when it has none (or the person is gone). Never creates one. */
export function ownerNodes(team: Team, owner: NoteOwner): NoteNode[] | undefined {
  return owner.kind === 'team' ? team.noteTree : ownerPerson(team, owner)?.notePages
}

/** The owner's live node array, created empty when absent; undefined only when the person is gone. */
export function ensureOwnerNodes(team: Team, owner: NoteOwner): NoteNode[] | undefined {
  if (owner.kind === 'team') return (team.noteTree ??= [])
  const p = ownerPerson(team, owner)
  return p ? (p.notePages ??= []) : undefined
}

/** The owner a person or general loc names (null for any other module). */
export function ownerOfLoc(loc: Loc): NoteOwner | null {
  const ref = loc.ref
  if (ref.kind === 'person') return { kind: 'person', teamId: loc.teamId, personId: ref.personId, group: ref.group }
  if (ref.kind === 'general') return { kind: 'team', teamId: loc.teamId }
  return null
}

/**
 * The loc that opens note `noteId` of `owner`; undefined opens its fixed note (Main / Team notes), whose ref carries
 * no `noteId` key at all. The inverse of ownerOfLoc, and the one place an owner becomes a loc.
 */
export function noteLoc(owner: NoteOwner, noteId?: string): Loc {
  const id = noteId === undefined ? {} : { noteId }
  if (owner.kind === 'team') return { teamId: owner.teamId, ref: { kind: 'general', ...id } }
  return { teamId: owner.teamId, ref: { kind: 'person', personId: owner.personId, group: owner.group, ...id } }
}

/** The node with this id (the first, when a damaged file repeats one). */
export function findNode(nodes: readonly NoteNode[] | undefined, id: string): NoteNode | undefined {
  return nodes?.find((n) => n.id === id)
}

// --- the tree core --------------------------------------------------------

/**
 * One owner's tree as every reader sees it, built in one O(n) pass so a walk over the whole tree costs O(n) rather
 * than a fresh scan per folder (a 1000-node tree took most of a second per walk when every level re-scanned). A
 * snapshot: build it once per call site and drop it — nodes are mutated in place (order, parentId, title), so
 * keeping one across an edit would serve a stale shape.
 *
 * `parentOf` is the shown parent: null when top level, or when the raw parent is missing, is not a folder, or the
 * node sits in a parentId cycle (a hand-edited file). Everything that places a node — the side list, the
 * breadcrumb, the hover path, search titles, the copy/move pickers — goes through it, so they cannot disagree.
 */
export interface NoteTree {
  /** The node with this id (the first, when a damaged file repeats one — as `findNode`). */
  node(id: string): NoteNode | undefined
  /** The folder `node` shows under (null = top level). */
  parentOf(node: NoteNode): string | null
  /** The nodes shown directly under `parentId` (null = top level), in display order. */
  children(parentId: string | null): readonly NoteNode[]
  /** The shown chain from the outermost folder down to the node itself ([] for an unknown id). */
  path(id: string): NoteNode[]
}

export function noteTree(nodes: readonly NoteNode[]): NoteTree {
  const byId = new Map<string, NoteNode>()
  for (const n of nodes) if (!byId.has(n.id)) byId.set(n.id, n)
  const rawParent = (n: NoteNode): NoteNode | undefined => (n.parentId === null ? undefined : byId.get(n.parentId))

  // The nodes on a parentId cycle. Following raw parents is a functional graph over the first node of each id (a
  // repeated id's later nodes are never reached, so never on a cycle): walk each unvisited chain, and the first
  // node met again *within this walk* closes a cycle made of the walk's tail from it. One visit per node: O(n).
  const inCycle = new Set<NoteNode>()
  const done = new Set<NoteNode>()
  for (const start of byId.values()) {
    const walk: NoteNode[] = []
    const onWalk = new Map<NoteNode, number>()
    let n: NoteNode | undefined = start
    while (n && !done.has(n) && !onWalk.has(n)) {
      onWalk.set(n, walk.length)
      walk.push(n)
      n = rawParent(n)
    }
    if (n && onWalk.has(n)) for (let i = onWalk.get(n)!; i < walk.length; i++) inCycle.add(walk[i]!)
    for (const w of walk) done.add(w)
  }

  const parentOf = (n: NoteNode): string | null => {
    const parent = rawParent(n)
    return parent && isFolder(parent) && !inCycle.has(n) ? parent.id : null
  }
  const grouped = new Map<string | null, NoteNode[]>()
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
      const path: NoteNode[] = []
      // A shown chain cannot loop (a cycle member shows at top level); `seen` guards a repeated id regardless.
      const seen = new Set<NoteNode>()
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

/** The owner's tree ([] when it has none, or the person is gone). */
export function ownerTree(team: Team, owner: NoteOwner): NoteTree {
  return noteTree(ownerNodes(team, owner) ?? [])
}

/** The tree's notes (folders skipped) in the order the side list shows them: depth-first, each level in its manual order. */
export function notesInDisplayOrder(tree: NoteTree): NoteNode[] {
  const out: NoteNode[] = []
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
export function subtreeIds(tree: NoteTree, id: string): string[] {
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
export function addNode(nodes: NoteNode[], kind: 'folder' | 'note', title: string, parentId: string | null): NoteNode {
  const siblings = noteTree(nodes).children(parentId)
  // count equals the next index for a well-formed list; max+1 keeps "last" true when a damaged file repeats orders.
  const order = Math.max(siblings.length, ...siblings.map((n) => n.order + 1))
  const node: NoteNode = { id: crypto.randomUUID(), kind, title, parentId, order, body: '' }
  nodes.push(node)
  return node
}

/**
 * Moves a node under `parentId` (null = top level) at `index` (clamped) and renumbers both sibling lists.
 * Returns false and changes nothing when the target would be the node itself or one of its descendants (a
 * cycle), or is missing or not a folder.
 */
export function placeNode(nodes: NoteNode[], id: string, parentId: string | null, index: number): boolean {
  const node = findNode(nodes, id)
  if (!node) return false
  if (parentId !== null) {
    const target = findNode(nodes, parentId)
    if (!target || !isFolder(target)) return false
    // Walk up the target's raw parent chain (not the shown one, which stops at a cycle): reaching `node` means the
    // move would close a loop.
    const seen = new Set<string>()
    for (let n: NoteNode | undefined = target; n && !seen.has(n.id); n = n.parentId === null ? undefined : findNode(nodes, n.parentId)) {
      if (n === node) return false
      seen.add(n.id)
    }
  }
  const before = noteTree(nodes)
  const from = before.parentOf(node)
  const rest = before.children(parentId).filter((n) => n !== node)
  node.parentId = parentId
  rest.splice(clampIndex(index, rest.length), 0, node)
  rest.forEach((n, i) => { n.order = i })
  if (from !== parentId) noteTree(nodes).children(from).forEach((n, i) => { n.order = i })
  return true
}

/**
 * Removes a node and everything under it, flattens the mentions of each removed note to `~Title~` (`pnote:` for a
 * person's, `tnote:` for a team's) and returns how many notes (folders excluded) went. The fixed team note's
 * reserved target is never unlinked.
 */
export function removeNode(team: Team, owner: NoteOwner, id: string): number {
  const nodes = ownerNodes(team, owner)
  if (!nodes) return 0
  const ids = new Set(subtreeIds(noteTree(nodes), id))
  if (ids.size === 0) return 0
  const titles = new Map<string, string>()
  let removedNotes = 0
  for (const n of nodes) {
    if (!ids.has(n.id) || isFolder(n)) continue
    removedNotes++
    if (owner.kind === 'person' || n.id !== TEAM_MAIN_NOTE) titles.set(n.id, n.title)
  }
  // In place: callers may hold the array.
  for (let i = nodes.length - 1; i >= 0; i--) if (ids.has(nodes[i]!.id)) nodes.splice(i, 1)
  unlinkRefsInTeam(team, owner.kind === 'person' ? 'pnote' : 'tnote', titles)
  return removedNotes
}

/**
 * The hover / search path of a node: its folders and its own title, after the person's name for a person's
 * ("Mei Chen › 1:1 prep › Q1"; a team's: "Projects › Q1"). '' for an unknown id or a missing person. A caller
 * naming many nodes of one owner passes the `tree` it built, so the paths cost one index, not one per node.
 */
export function notePath(team: Team, owner: NoteOwner, id: string, tree: NoteTree = ownerTree(team, owner)): string {
  const path = tree.path(id).map((n) => n.title)
  if (path.length === 0) return ''
  if (owner.kind === 'team') return path.join(' › ')
  const p = ownerPerson(team, owner)
  return p ? [p.name, ...path].join(' › ') : ''
}

function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(index, length))
}

// --- per-owner shorthands -------------------------------------------------

/** Every node of the team's tree in stored order ([] when there is none). */
export function teamNodes(team: Team): NoteNode[] {
  return team.noteTree ?? []
}

export function teamTree(team: Team): NoteTree {
  return ownerTree(team, { kind: 'team', teamId: team.id })
}

export function personTree(p: Person): NoteTree {
  return noteTree(p.notePages ?? [])
}

export function findTeamNode(team: Team, id: string): NoteNode | undefined {
  return findNode(team.noteTree, id)
}

export function findPersonNote(p: Person, id: string): NoteNode | undefined {
  return findNode(p.notePages, id)
}

/**
 * The loc with a dangling `noteId` dropped, so a stale favorite, history entry or mention opens the owner's
 * Main / Team notes instead of a blank pane. Dangling means the node is gone or is a folder, for either owner;
 * the reserved `TEAM_MAIN_NOTE` is the fixed team note and normalises to no id. Returns `loc` itself when nothing
 * changes. A missing person or team is left alone: the "not found" handling of the module owns that case.
 */
export function resolveNoteLoc(doc: Doc, loc: Loc): Loc {
  const ref = loc.ref
  if ((ref.kind !== 'person' && ref.kind !== 'general') || ref.noteId === undefined) return loc
  const team = findTeam(doc, loc.teamId)
  const owner = ownerOfLoc(loc)
  if (!team || !owner || !ownerPresent(team, owner)) return loc
  const node = owner.kind === 'team' && ref.noteId === TEAM_MAIN_NOTE ? undefined : findNode(ownerNodes(team, owner), ref.noteId)
  if (node && !isFolder(node)) return loc
  return noteLoc(owner)
}

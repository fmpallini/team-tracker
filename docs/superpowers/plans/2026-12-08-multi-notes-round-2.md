# Multi-notes Round 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make person notes and team notes one behaviour. The work covers:
- a narrow fold measured per pane;
- note mention chips that show their glyph;
- folders for people;
- a breadcrumb that only navigates or creates;
- one collapse state per side, shared with the calendar;
- Alt+C on notes panes;
- backlinks in the side list;
- side-list keyboard and visual fixes;
- row actions hidden until hover, across the app.

**Architecture:**
- **One node shape.** `NoteNode` is used by `Person.notePages` and `Team.noteTree`. One owner-neutral tree core in `core/notes.ts` and one owner-neutral transfer in `core/note-transfer.ts` serve both.
- **One side-list controller.** `ui/note-tree-panel.ts` is extracted from `modules/general-notes.ts` and mounted by both notes modules.
- **One per-side collapse.** `ui/side-column.ts` replaces the calendar's and the notes list's two near-identical collapse mechanisms.

**Tech Stack:** TypeScript, esbuild, vitest + jsdom, Playwright. Zero runtime deps.

**Spec:** `docs/superpowers/specs/2026-12-08-multi-notes-round-2-design.md` (round 2, wins on conflicts). It builds on `docs/superpowers/specs/2026-12-07-multi-notes-design.md` (round 1).

## Global Constraints

- **Dependencies and CSP:** zero runtime dependencies. No inline `on*` handlers, no `eval`.
- **Strings:** every user-visible string goes through `t()`, with keys in both `pt-BR` and `en-US`. The fixed names (Main, Team notes) come from i18n and are never stored.
- **UI rules:** load the `ui-consistency` skill for any UI or CSS change. `test/design-rules.test.ts` must stay green; add an allowlist entry only with a one-line reason.
- **Undo and scopes:**
  - Every document-changing editor action calls `undoStack.checkpoint()` / `edit()` first.
  - Scopes: note-body edits use `{ teamId, sections: ['notes'] }`; create, rename, move and delete use `{ teamId }`; a cross-team transfer is unscoped.
  - Undo exists only for deletes and Move to…. Add, rename, duplicate, copy and in-list drag have none.
- **Lifecycle:**
  - `withDisposal` teardown releases every subscription and listener.
  - The editor is never rebuilt from a store subscription (caret safety). The side list re-renders; the editor does not.
- **Nav-only state** (folder open/closed, side collapse) goes through `store.updateNav`, so it never marks the file dirty.
- **Notes stay owner-bound.** No person ↔ team conversion anywhere. Folders are never mentionable.
- **Tests and comments:**
  - Every changed `src` module keeps a matching `test/*.test.ts`.
  - Concurrency and lifecycle reasoning lives in comments beside the code, not in pointers to docs.
- **Running vitest:** always from `cd 'C:/Users/fmpal/vcup4'` (uppercase C). A lowercase drive letter breaks every suite.
- **Lint:** verify with `rtk bypass npx eslint src test`; the filtered output is unreliable.
- **Commits:** one local commit per task on `dev` (conventional message, e.g. `feat(notes): …`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. **Never push.**
- **No worktrees, no branches.**

## Review Focus

1. **Deleting a person folder while the other pane shows a note inside it.** The other pane leaves for Main *before* the delete, so Undo relinks its mentions. This is round 1's Task 15 rule, now covering person descendants. *(Task 2 test.)*
2. **Moving a person folder to a person in another team.**
   - Every `pnote` mention of the notes inside, in the source team, flattens.
   - The bodies' own mentions are stripped.
   - Undo restores both teams.

   *(Task 2 test.)*
3. **Collapse follows the side, not the module.** Collapsing the calendar on the left, then opening person notes on the left, shows the list collapsed while the right stays open. A narrow-window fold followed by a toggle click shows that side and lifts the fold. *(Task 4 test.)*
4. **Alt+C when the focused pane shows something else** (people, action items) does nothing. In a read-only tab it still toggles, because it is nav-only. *(Task 4 test.)*
5. **A hidden row action is still reachable by keyboard.** Focusing a row reveals its ⋯ (a `:focus-visible` / `:focus` rule exists for each hidden button). *(Task 7 test.)*

---

## File structure

| File | Responsibility | Tasks |
|---|---|---|
| `src/core/types.ts` | `NoteNode`; `PersonNote`/`TeamNoteNode` aliases; `NavState.sideCollapsed` | 1, 4 |
| `src/core/document.ts` | schema-21 amendment: 20→21 step, `normalizeUnreleased21`, validation | 1, 4 |
| `src/core/notes.ts` | owner-neutral tree core, `NoteOwner`, paths, `resolveNoteLoc` | 1 |
| `src/core/note-transfer.ts` | owner-neutral duplicate / copy / move | 2 |
| `src/ui/note-menu.ts` | person-folder picker; leave-first over person descendants | 2 |
| `src/ui/note-tree-panel.ts` (new) | the side-list controller both notes modules mount | 3, 5 |
| `src/modules/person-notes.ts`, `src/modules/general-notes.ts` | thin: editor, header, owner spec for the panel | 3, 5 |
| `src/ui/side-column.ts` (new) | per-side collapse shared by the calendar and the notes list | 4 |
| `src/modules/daily-notes.ts`, `src/ui/notes-list.ts`, `src/ui/app-hotkeys.ts`, `src/main.ts` | adopt the side column; Alt+C | 4 |
| `src/ui/notes-list.ts`, `src/ui/icons.ts`, `styles.css` | backlinks slot, click-to-keyboard, reveal highlight, spacing, icon | 5 |
| `src/ui/panes.ts`, `src/core/module-items.ts` | breadcrumb navigate/create only; person folder steps; switch titles | 6 |
| `styles.css`, `.claude/skills/ui-consistency/SKILL.md`, `test/design-rules.test.ts` | row actions hidden until hover | 7 |
| `src/core/i18n.ts` (help), `README.md`, `src/core/CLAUDE.md`, `e2e/multi-notes.spec.ts` | docs + e2e + full gate | 8 |

---

### Task 1: One node shape and an owner-neutral tree core (schema 21 amended)

**Files:**
- Modify: `src/core/types.ts:34-45,81`, `src/core/document.ts` (step `20`, `migrate()`, `PERSON_NOTE_FIELDS`), `src/core/notes.ts` (whole), `src/core/CLAUDE.md` (schema notes)
- Modify callers so the build stays green: `src/core/search.ts`, `src/core/module-items.ts`, `src/ui/atref.ts`, `src/ui/panes.ts`, `src/ui/note-menu.ts`, `src/core/note-transfer.ts`, `src/modules/person-notes.ts`, `src/modules/general-notes.ts`
- Test: `test/notes.test.ts`, `test/document.test.ts`, `test/search.test.ts`, `test/atref.test.ts`

**Interfaces:**
- Produces (in `core/types.ts`):
  - `export interface NoteNode { id: string; kind: 'folder' | 'note'; title: string; parentId: string | null; order: number; body: string }`
  - `export type PersonNote = NoteNode`, `export type TeamNoteNode = NoteNode`
  - `Person.notePages?: NoteNode[]`, `Team.noteTree?: NoteNode[]`
- Produces (in `core/notes.ts`):
  - `export type NoteOwner = { kind: 'team'; teamId: string } | { kind: 'person'; teamId: string; personId: string; group: 'stakeholders' | 'members' }`
  - `export interface NoteTree { node(id): NoteNode | undefined; parentOf(n): string | null; children(parentId): readonly NoteNode[]; path(id): NoteNode[] }`. This is today's `TeamTree`, renamed, with the same semantics.
  - `export function noteTree(nodes: readonly NoteNode[]): NoteTree`. Today's `teamTree` body over any array.
  - `export function ownerNodes(team: Team, owner: NoteOwner): NoteNode[] | undefined`. The live array or undefined: it never creates one.
  - `export function ensureOwnerNodes(team: Team, owner: NoteOwner): NoteNode[] | undefined`. Does `??= []`; returns undefined only when the person is missing.
  - `export function ownerTree(team: Team, owner: NoteOwner): NoteTree`. `noteTree(ownerNodes(…) ?? [])`.
  - `export function findNode(nodes: readonly NoteNode[] | undefined, id: string): NoteNode | undefined`.
  - `export function notesInDisplayOrder(tree: NoteTree): NoteNode[]` and `export function subtreeIds(tree: NoteTree, id: string): string[]`. Today's `teamNotesInDisplayOrder` / `descendantIds` bodies.
  - `export function addNode(nodes: NoteNode[], kind: 'folder' | 'note', title: string, parentId: string | null): NoteNode`.
  - `export function placeNode(nodes: NoteNode[], id: string, parentId: string | null, index: number): boolean`. Today's `placeTeamNode` rules: it refuses a cycle, a missing target or a target that is not a folder.
  - `export function removeNode(team: Team, owner: NoteOwner, id: string): number`. Removes the subtree, unlinks `pnote` (person) or `tnote` (team, never `TEAM_MAIN_NOTE`) for every removed note, and returns the count of notes.
  - `export function notePath(team: Team, owner: NoteOwner, id: string): string`. Person: `"Mei Chen › 1:1 prep › Q1"`; team: `"Projects › Q1"`; `''` when unknown.
  - `export function ownerOfLoc(loc: Loc): NoteOwner | null`. Person or general refs only.
  - Kept as thin wrappers, which later tasks may still use:
    - `TEAM_MAIN_NOTE`
    - `teamNodes(team)`, `teamTree(team)` (= `ownerTree(team, {kind:'team', teamId: team.id})`)
    - `findTeamNode(team, id)`, `findPersonNote(p, id)`
    - `personTree(p: Person): NoteTree`
    - `resolveNoteLoc(doc, loc)`: a person `noteId` that names a **folder** now falls back to Main, as the team side does.
  - Removed (callers move to the neutral functions): `personNotes`, `addPersonNote`, `placePersonNote`, `removePersonNote`, `personNotePath`, `childrenOf`, `nodePath`, `shownParent`, `descendantIds`, `addTeamNode`, `placeTeamNode`, `removeTeamNode`, `teamNotePath`, `teamNotesInDisplayOrder`, `TeamTree`.
- Produces (in `core/document.ts`): `function normalizeUnreleased21(d: Record<string, unknown>): void`, called at the end of `migrate()` on every load.

- [ ] **Step 1: Write the failing tests**

```ts
// test/notes.test.ts
it('a person tree nests folders like a team tree', () => {
  const p = person() // existing fixture helper in this file
  const f = addNode(p.notePages ??= [], 'folder', '1:1 prep', null)
  const n = addNode(p.notePages, 'note', 'Q1', f.id)
  const tree = personTree(p)
  expect(tree.children(null).map((x) => x.id)).toEqual([f.id])
  expect(tree.children(f.id).map((x) => x.id)).toEqual([n.id])
  expect(notePath(teamOf(p), { kind: 'person', teamId: T, personId: p.id, group: 'members' }, n.id)).toBe(`${p.name} › 1:1 prep › Q1`)
})
it('removeNode on a person folder unlinks every pnote inside it', () => {
  // a team note body mentions [[pnote:<n.id>]]; removing f flattens it to ~Q1~ and returns 1
})
it('placeNode refuses a person folder into its own subtree', () => {
  expect(placeNode(p.notePages!, f.id, n2FolderInsideF.id, 0)).toBe(false)
})
it('resolveNoteLoc sends a person ref naming a folder to Main', () => {
  expect(resolveNoteLoc(doc, { teamId: T, ref: { kind: 'person', personId: p.id, group: 'members', noteId: f.id } }).ref)
    .toEqual({ kind: 'person', personId: p.id, group: 'members' })
})
it('a person tree is O(n): 900 notes in 100 folders walk under 50 ms', () => { /* mirror the team perf guard */ })

// test/document.test.ts
it('a round-1 schema-21 file with flat notePages opens with every page a top-level note, order kept', () => {
  const raw = schema21Doc({ notePages: [{ id: 'a', title: 'A', body: 'x', order: 1 }, { id: 'b', title: 'B', body: '', order: 0 }] })
  const doc = migrate(raw)
  expect(validateDoc(doc)).toBeNull()
  expect(doc.teams[0]!.members[0]!.notePages).toEqual([
    { id: 'a', title: 'A', body: 'x', order: 1, kind: 'note', parentId: null },
    { id: 'b', title: 'B', body: '', order: 0, kind: 'note', parentId: null },
  ])
})
it('validateDoc requires kind and parentId on person notes after migrate', () => { /* a page with parentId: 5 fails at …notePages[0].parentId */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/notes.test.ts test/document.test.ts`
Expected: FAIL (`addNode`, `personTree` and `notePath` are not exported; the normalization is missing).

- [ ] **Step 3: Implement the core**
  - Generalise `teamTree` into `noteTree(nodes)` without changing the algorithm. Every other function in the Interfaces list wraps it.
  - `removeNode` picks the ref kind from `owner.kind`.
  - `normalizeUnreleased21` runs after the ladder. For every person's `notePages` entry it sets `kind ??= 'note'` and `parentId ??= null` (a non-object entry is left for validation to reject).
    - Comment beside it: schema 21 was amended before release, so dev builds wrote flat pages. The function is idempotent and may be deleted once no such file can exist.
  - `PERSON_NOTE_FIELDS` becomes the team field spec. Share one constant (`NOTE_NODE_FIELDS`).
  - Update the module header comment of `notes.ts` and the schema notes in `src/core/CLAUDE.md`.

- [ ] **Step 4: Move every caller to the neutral API**
  - Behaviour must not change for team notes. Person notes still render flat in this task, because the module lists `personTree(p).children(null)`.
  - Search and @-picker candidates for person notes walk `notesInDisplayOrder(personTree(p))`. Their path comes from `notePath`.
  - `atref.ts` hover paths use `notePath`.

- [ ] **Step 5: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test`
Expected: all green. Only expectations that pinned a removed function name may change.

- [ ] **Step 6: Commit** — `refactor(notes): one node shape and tree core for person and team notes`

---

### Task 2: Owner-neutral duplicate, copy and move (person folders included)

**Files:**
- Modify: `src/core/note-transfer.ts`, `src/ui/note-menu.ts`
- Test: `test/note-transfer.test.ts`, `test/note-menu.test.ts`

**Interfaces:**
- Consumes (Task 1): `NoteOwner`, `ownerNodes`, `ensureOwnerNodes`, `ownerTree`, `subtreeIds`, `placeNode`, `findNode`, `TEAM_MAIN_NOTE`.
- Produces (in `core/note-transfer.ts`):
  - `export function duplicateNode(team: Team, owner: NoteOwner, id: string | null, copySuffix: (t: string) => string, mainTitle: string): NoteNode`
    - `id` null means the fixed note (Main / Team notes): the copy is placed first at the top level.
    - Otherwise the node and its subtree are re-ided and placed right after the original.
  - `export function transferNode(teams: Team[], from: { owner: NoteOwner; id: string | null }, to: { owner: NoteOwner; parentId: string | null }, mode: 'copy' | 'move', mainTitle: string): void`
    - Throws if `from.owner.kind !== to.owner.kind` (no conversion), or when asked to move a fixed note.
    - Across teams it strips refs in the moved/copied bodies, and on a move it unlinks every moved note id in the source (`pnote` or `tnote` by kind).
    - It refuses a folder into its own subtree within the same owner.
  - Removed: `duplicatePersonNote`, `duplicateTeamNode`, `transferPersonNote`, `transferTeamNode`.
- Produces (in `ui/note-menu.ts`):
  - `NoteMenuTarget` becomes `{ owner: NoteOwner; id: string | null }`, where `id` null means the fixed note.
  - The person picker's options per team:
    - each person (members, then stakeholders) as a top-level row, id `personId`, label `"name · role"`;
    - followed by that person's folders depth-first, indented by `INDENT`, id `` `${personId}/${folderId}` `` (UUIDs contain no `/`).
    - A move excludes the moving node's own subtree in its own person, as `folderOptions` does for teams.
  - `leavePanesShowing(ctx, target, id)` computes `leaving` with `subtreeIds(ownerTree(...))` for both owners.

- [ ] **Step 1: Write the failing tests**

```ts
// test/note-transfer.test.ts
it('moves a person folder with its notes to a person in another team: bodies stripped, source pnote mentions flattened', () => {
  transferNode(doc.teams, { owner: meiOwner, id: folder.id }, { owner: otherTeamBrunoOwner, parentId: null }, 'move', 'Main')
  expect(ownerNodes(otherTeam, otherTeamBrunoOwner)!.map((n) => n.id)).toEqual(expect.arrayContaining([folder.id, inner.id]))
  expect(teamA.generalNotes).toContain('~Q1~')            // was [[pnote:inner.id]]
  expect(findNode(ownerNodes(otherTeam, otherTeamBrunoOwner), inner.id)!.body).not.toContain('[[')
})
it('refuses person → team and team → person', () => {
  expect(() => transferNode(doc.teams, { owner: meiOwner, id: note.id }, { owner: teamOwner, parentId: null }, 'copy', 'Main')).toThrow()
})
it('duplicates a person folder with its subtree re-ided, right after the original', () => { /* titles: "1:1 prep (copy)", children keep titles */ })

// test/note-menu.test.ts
it('the person picker lists each person then their folders, indented', () => {
  // options for team A: ['Mei Chen · Lead', '  1:1 prep', 'Bruno', …]; ids 'mei' and 'mei/<folderId>'
})
it('deleting a person folder sends the other pane off a note inside it before the delete', () => {
  // pane 1 shows {person mei, noteId: inner}; leavePanesShowing(ctx, {owner: mei, id: folder}, folder.id) → pane 1 on Mei's Main
})
it('Undo of a cross-team person-folder move restores both teams', () => { /* deep-equal before/after */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/note-transfer.test.ts test/note-menu.test.ts`
Expected: FAIL (the new functions are missing).

- [ ] **Step 3: Implement**
  - The menu reads the destination id: `parentId` is null for the bare `personId`, or the part after `/`.
  - `targetName` names `"Bruno"` / `"Bruno › 1:1 prep"`, prefixed `"Beta › "` across teams.
  - Keep `flushPending`, the deep two-team capture and the toast texts.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck`
Expected: green.

- [ ] **Step 5: Commit** — `feat(notes): duplicate, copy and move person folders like team folders`

---

### Task 3: One side-list controller for both notes modules (person folders appear)

**Files:**
- Create: `src/ui/note-tree-panel.ts`, `test/note-tree-panel.test.ts`
- Modify: `src/modules/general-notes.ts` (move the list wiring out), `src/modules/person-notes.ts` (adopt it), `src/ui/notes-list.ts` (the `tree` option goes: both are trees)
- Test: `test/person-notes.test.ts`, `test/general-notes.test.ts`, `test/notes-list.test.ts`

**Interfaces:**
- Consumes: Task 1's core; Task 2's `NoteMenuTarget`, `noteMenuItems`, `leavePanesShowing`; `createNotesList`; `openNoteNameModal`; `deleteInTeamWithUndo`; `offerUndoToast`.
- Produces (in `ui/note-tree-panel.ts`):

```ts
export interface NoteTreePanelSpec {
  owner: NoteOwner
  /** The open note (undefined = the fixed Main / Team notes). */
  noteId: string | undefined
  heading: string
  mainTitle: string
  mainBadge?: string                       // "1:1s" on a person's Main
  locFor(id: string | undefined): Loc
  focusEditor(): void                      // opening the open note again
  /** Called when the pane must degrade (the open note is doomed and this pane cannot leave). */
  leave(text: string): void
}
export interface NoteTreePanel {
  root: HTMLElement                       // the list's root, for the module to place
  list: NotesListHandle
  /** The module's store subscription forwards each change; the panel skips body-only scopes (rowsUnchangedBy). */
  onStoreChange(scope: ChangeScope | null): void
  setHeading(text: string): void
  release(): void                         // idempotent; removes every listener it added
}
export function mountNoteTreePanel(container: HTMLElement, ctx: ModuleCtx, spec: NoteTreePanelSpec): NoteTreePanel
```

- The panel owns everything `general-notes.ts` lines ~100–320 do today, made owner-neutral:
  - `listRows`, `toggleFolder` and `openAncestors` over the one `nav.collapsedNoteFolders` (person folder ids join it);
  - `newItemParent`, `newItem`, `renameItem`, `deleteItem`;
  - `onPlace` (`placeNode`);
  - the T11 open-ancestors on a path change;
  - the pane-body listeners `REVEAL_NOTE_FOLDER_EVENT`, `NEW_NOTE_EVENT`, `NOTE_ACTION_EVENT` and **`NEW_ITEM_EVENT`**. Alt+N creates a note exactly as the list's New note does.
- Rename and delete use `{ teamId }`. Delete runs `leavePanesShowing` first, then `deleteInTeamWithUndo`, with the folder-count toasts (`notes_folder_deleted_toast*`) for person folders too.
- **Folder row menu:** `[New note here, New subfolder here]` first, then `noteMenuItems(...)`. New i18n keys `notes_new_note_here` and `notes_new_subfolder_here` (both locales). Both run `newItem(kind)` with the parent forced to that folder.
- After this task `person-notes.ts` and `general-notes.ts` keep only:
  - their header;
  - the editor bundle;
  - their own subscription, which forwards to `panel.onStoreChange`;
  - the person-specific New 1:1;
  - their `release()` calling `panel.release()`.

- [ ] **Step 1: Write the failing tests**

```ts
// test/person-notes.test.ts
it('person notes show folders: New folder, a note inside it, and the folder opens and closes', () => {
  // mount on Mei; click .tt-notes-list-new-folder → name "1:1 prep"; with it selected, New note → "Q1"
  // rows: ['Main', '1:1 prep', 'Q1'] with Q1 at aria-level 2; Enter on the folder hides Q1; nav.collapsedNoteFolders contains its id
})
it('Space on a person folder offers New note here and New subfolder here first', () => {
  // first two context-menu labels equal t('en-US','notes_new_note_here') and t('en-US','notes_new_subfolder_here')
})
it('deleting a person folder toasts the count and Undo brings it back', () => { /* notes_folder_deleted_toast_one, then Undo */ })
it('Alt+N (NEW_ITEM_EVENT) in a person-notes pane opens the New note dialog', () => {})

// test/general-notes.test.ts
it('the team folder menu offers New note here and New subfolder here first', () => {})
it('Alt+N in a team-notes pane opens the New note dialog', () => {})

// test/note-tree-panel.test.ts
it('release() removes every pane-body listener and disposes the list', () => { /* dispatch each event after release: nothing happens */ })
it('a body-only store change does not rebuild the rows', () => { /* row elements identical after onStoreChange({teamId, sections:["notes"]}) */ })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/person-notes.test.ts test/general-notes.test.ts test/note-tree-panel.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - Extract first: `general-notes` passes on the panel with its existing tests unchanged. Then switch `person-notes` over.
  - Keep every existing comment that explains a lifecycle or concurrency rule, moved to where its code now lives.
  - `test/lifecycle.test.ts` must still count no leaked subscription.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test`
Expected: green.

- [ ] **Step 5: Commit** — `feat(notes): person notes get folders through one side-list controller`

---

### Task 4: One collapse state per side, shared with the calendar; Alt+C on notes

**Files:**
- Create: `src/ui/side-column.ts`, `test/side-column.test.ts`
- Modify:
  - `src/core/types.ts`: `NavState` drops `calendarCollapsed` and `notesListCollapsed` and adds `sideCollapsed: [boolean, boolean]`.
  - `src/core/document.ts`:
    - `createEmptyDocument`: `sideCollapsed: [false, false]`;
    - step `20`: `sideCollapsed = [c, c]` from `calendarCollapsed === true`, then delete `calendarCollapsed`, and stop adding `notesListCollapsed`;
    - `normalizeUnreleased21`: when `sideCollapsed` is missing, use `[b, b]` from `notesListCollapsed === true`, else `[false, false]`, and delete both old keys.
  - `src/modules/daily-notes.ts`: remove `calendarSpaceConstrained`, `mountedCalendarCols`, `toggleDailyCalendar` and `setDailyCalendarSpaceConstrained`.
  - `src/ui/notes-list.ts`: remove `notesListSpaceConstrained`, `mountedLists`, `toggleNotesList` and `setNotesListSpaceConstrained`. `createNotesList` gains `paneIdx: 0 | 1`.
  - `src/ui/app-hotkeys.ts`: action `{ type: 'toggleSideColumn' }` replaces `toggleCalendar`. The context field `focusedPaneHasSideColumn: boolean` replaces the Alt+C use of `focusedPaneShowsDailyNote`, which stays for day keys.
  - `src/main.ts`: Alt+C dispatch; the responsive hook calls `setSideColumnSpaceConstrained`.
  - `src/ui/date-picker.ts`: only if it calls a removed function.
  - `src/ui/responsive.ts`: comments.
  - `src/core/i18n.ts`: the notes toggle titles name Alt+C (`notes_list_show` / `notes_list_hide` read e.g. "Show notes list (Alt+C)").
- Test: `test/document.test.ts`, `test/daily-notes.test.ts`, `test/notes-list.test.ts`, `test/app-hotkeys.test.ts`

**Interfaces:**
- Produces (in `ui/side-column.ts`):

```ts
/** The user's own choice for pane slot `paneIdx`, read defensively (only `true` folds). */
export function sideCollapsedPref(doc: Doc, paneIdx: 0 | 1): boolean
/** Pref, or the narrow-window fold on top of it. */
export function isSideCollapsed(store: Store, paneIdx: 0 | 1): boolean
/** Flips slot `paneIdx` through updateNav; while folded by width it lifts the fold and sets the pref "shown" (today's rule). */
export function toggleSideColumn(store: Store, paneIdx: 0 | 1): void
export function setSideColumnSpaceConstrained(constrained: boolean): void
/** A mounted calendar column or notes list; `apply` gets the collapsed state and whether it just unfolded in place. Returns unregister. */
export function registerSideColumn(entry: { store: Store; paneIdx: 0 | 1; el: HTMLElement; apply(collapsed: boolean, unfoldedInPlace: boolean): void }): () => void
```

- The slot is `ctx.paneIdx` (left = 0, right = 1): swapping sides does not move it, and single view uses the visible pane's index. Document this beside `sideCollapsedPref`.
- **The narrow fold follows each pane's own width (user request, round 2).** The fold is decided per pane, not from the window width:
  - A pane folds its side column when the pane body is narrower than `SIDE_COLUMN_FOLD_BELOW_PX = 560`. That is the calendar's window threshold, which in single view without the sidebar was the pane's width, so single view behaves as before.
  - Split view folds each pane at its own width.
  - Measured with one `ResizeObserver` per registered entry (`registerSideColumn` takes `el: HTMLElement` and observes the pane body it sits in), edge-triggered as `responsive.ts` is today. No `ResizeObserver` (jsdom) → falls back to the window-width flag.
  - A toggle click while folded shows that side anyway and lifts the fold for that slot until it next crosses below the threshold (today's rule, now per slot).
  - `setSideColumnSpaceConstrained` stays as the window fallback. Remove the calendar/notes lines from `responsive.ts` if the pane rule makes them unused, and update its comments.

- [ ] **Step 1: Write the failing tests**

```ts
// test/side-column.test.ts
it('collapsing the left calendar leaves the left notes list collapsed and the right open', () => {
  toggleSideColumn(store, 0)
  expect(store.doc.nav.sideCollapsed).toEqual([true, false])
  // a notes list registered at paneIdx 0 gets apply(true,…); one at paneIdx 1 gets apply(false,…)
})
it('folded by width, a toggle shows that side and lifts the fold', () => {
  setSideColumnSpaceConstrained(true)
  toggleSideColumn(store, 1)
  expect(isSideCollapsed(store, 1)).toBe(false)
  expect(isSideCollapsed(store, 0)).toBe(false)   // pref was open; the fold is lifted globally, as today
})
it('a pane narrower than 560px folds its own side only; a toggle click shows it and lifts that slot's fold', () => {
  // stub ResizeObserver: report pane 1's body at 500px, pane 0's at 900px → pane 1 collapsed, pane 0 open, prefs untouched
  // toggleSideColumn(store, 1) → pane 1 open; a later report at 480px after one at 600px folds it again
})
it('a toggle never marks the document dirty', () => {})
it('works in a read-only tab (nav only)', () => {})

// test/document.test.ts
it('a schema-20 file with calendarCollapsed: true opens with both sides collapsed', () => {
  expect(migrate(schema20({ nav: { calendarCollapsed: true } })).nav.sideCollapsed).toEqual([true, true])
})
it('a round-1 schema-21 file with notesListCollapsed: true opens with sideCollapsed [true, true]', () => {})
it('a new document starts open on both sides', () => { expect(createEmptyDocument('en-US').nav.sideCollapsed).toEqual([false, false]) })

// test/app-hotkeys.test.ts
it('Alt+C toggles the side column when the focused pane has one, and does nothing otherwise', () => {
  expect(match(altC, { ...ctx, focusedPaneHasSideColumn: true })).toEqual({ type: 'toggleSideColumn' })
  expect(match(altC, { ...ctx, focusedPaneHasSideColumn: false })).toBeNull()
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/side-column.test.ts test/document.test.ts test/app-hotkeys.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - `main.ts` computes `focusedPaneHasSideColumn` as: the focused pane's current loc is a daily, person or general module.
  - On `toggleSideColumn` it calls `toggleSideColumn(store, nav.focusedPane)`.
  - The calendar keeps its `tt-daily-collapsed` / `tt-daily-reveal` classes and the list keeps `tt-notes-list-collapsed` / `tt-notes-list-reveal`. Each `apply` sets its own.
  - Every caller of the removed toggles moves to `toggleSideColumn(store, paneIdx)`: the list's toggle button, `reveal()` unfolding a folded list, and the calendar's toggle button.
  - Update the `NavState` doc comments and the nav notes in `src/core/CLAUDE.md`.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test`
Expected: green.

- [ ] **Step 5: Commit** — `feat(layout): one collapse state per side for the calendar and the notes list; Alt+C on notes`

---

### Task 5: Side-list polish (backlinks in the list, click-to-keyboard, Show in list, spacing, icon)

**Files:**
- Modify:
  - `src/ui/notes-list.ts`;
  - `src/ui/note-tree-panel.ts`;
  - `src/modules/person-notes.ts`, `src/modules/general-notes.ts`: remove the header chip slots and `tt-general-notes-badge-slot`;
  - `src/ui/icons.ts` (`fileAdd`, and siblings if misaligned);
  - `styles.css`.
- Test: `test/notes-list.test.ts`, `test/note-tree-panel.test.ts`, `test/person-notes.test.ts`, `test/general-notes.test.ts`, `test/icons.test.ts`

**Interfaces:**
- `NotesListOpts` gains `backlinks(): HTMLElement | null`, which the panel builds:
  - person Main: `createModuleBacklinksChip(ctx, teamId, 'person', personId)`;
  - another person note: `'pnote', id`;
  - Team notes: `'tnote', TEAM_MAIN_NOTE`;
  - a team note: `'tnote', id`.
- `NotesListHandle` gains `refreshBacklinks(): void`. It re-renders only the chip slots and never rebuilds rows (caret and row identity stay). The panel calls it on the triggers the modules use today (`BACKLINK_SECTIONS` / the person-mention rule).
- `NotesListHandle.reveal(id, { focus: true, highlight: true })`. `highlight` adds `tt-notes-list-picked` to that row until it loses focus.
- **Mention chips of notes show a solid square today.** `styles.css` gives each ref kind a `--ref-glyph` mask (`.editor a.ref[data-ref^="<kind>:"]`), and round 1 added none for `pnote:` / `tnote:`, so the `::before` paints a plain block. The fix:
  - add both rules with the `note` icon path from `ui/icons.ts`;
  - tint `pnote` like a person (`--card-plum`) and `tnote` like general notes (`.tt-kind-general`'s `--muted`).

- [ ] **Step 1: Write the failing tests**

```ts
// test/notes-list.test.ts
it('the backlinks chip sits on the open row when the list is open', () => {
  // current row contains .tt-backlinks-chip (whatever class createModuleBacklinksChip returns) before .tt-notes-list-more-btn
})
it('the backlinks chip sits under the toggle when the list is collapsed', () => {
  // with the side collapsed: .tt-notes-list-header > .tt-notes-list-badge-slot contains the chip; no row chip is visible
})
it('refreshBacklinks keeps every row element identical', () => {})
it('a pointerdown on the list header or empty space focuses the Tab-stop row, so arrows work at once', () => {
  // pointerdown on .tt-notes-list-body (not on a row/button) → document.activeElement is the [tabindex="0"] row
  // pointerdown on a header button does NOT steal focus from the button
})
// test/note-tree-panel.test.ts
it('Show in list opens only the folder\'s ancestors, focuses and highlights the folder row', () => {
  // folder F (closed) inside A (closed); dispatch REVEAL_NOTE_FOLDER_EVENT {folderId: F}
  // A open, F still closed (nav.collapsedNoteFolders contains F, not A); activeElement is F's row; it has tt-notes-list-picked and tabindex 0
})
// test/person-notes.test.ts / general-notes.test.ts
it('the header carries no backlinks chip', () => {})
// test/design-rules.test.ts
it('every ref kind has a mention-chip glyph', () => {
  for (const kind of REF_KIND_LIST) expect(css).toContain(`.editor a.ref[data-ref^="${kind}:"] { --ref-glyph:`)
})
// test/icons.test.ts
it('the notes-list header icons sit on the half-pixel grid', () => {
  for (const name of ['fileAdd', 'folderAdd', 'list']) expect(coords(ICONS[name]).every((v) => Number.isInteger(v * 2))).toBe(true)
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/notes-list.test.ts test/note-tree-panel.test.ts test/icons.test.ts test/design-rules.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - **CSS** (tokens only):
    - `.tt-notes-list-header` gets a larger gap after the toggle (`--sp-2`);
    - `.tt-notes-list-picked` uses `background: var(--selected)`;
    - the collapsed strip stacks the toggle and the chip slot vertically, mirroring `.tt-daily-calendar-header`.
  - The REVEAL handler calls `openAncestors(folderId)` without `self`, then `list.reveal(folderId, { focus: true, highlight: true })`.
  - Redraw the icon paths on whole or half coordinates at the existing `viewBox`, keeping the same look.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test`
Expected: green, including `design-rules.test.ts`.

- [ ] **Step 5: Commit** — `feat(notes): backlinks in the side list, click-to-keyboard, Show in list selects the folder`

---

### Task 6: Breadcrumb navigates or creates only; person folder steps; switch titles with paths

**Files:**
- Modify:
  - `src/ui/panes.ts`: `crumbsFor`, `buildCrumbs`, `openFolderMenu`, `lastStepMenu`, `NEW_NOTE_EVENT` detail;
  - `src/ui/note-tree-panel.ts`: the `NEW_NOTE_EVENT` handler;
  - `src/ui/note-menu.ts`: remove `askPaneBody`, `NOTE_ACTION_EVENT` and `NoteActionDetail` if nothing else uses them, and drop `noteMenuItems`' default `actions`;
  - `src/core/module-items.ts` (`titleFor`).
- Test: `test/panes.test.ts`, `test/module-items.test.ts`, `test/switcher.test.ts`, `test/note-menu.test.ts`

**Interfaces:**
- `export interface NewNoteDetail { parentId: string | null }`. It replaces `{ parent: 'current' }`: the folder the new note goes into, null meaning top level. The panel's handler runs `newItem('note')` with that parent forced.
- `Crumbs` for a person gains `folders: NoteNode[]`, the shown folder chain from `ownerTree(...).path(noteId).slice(0, -1)`. Both owners share one folder-step builder and one `openFolderMenu(idx, owner, folderId, x, y)`.
- `titleFor` returns:
  - `"Mei Chen › 1:1 prep › Q1"`;
  - `"General notes › Projects › Q1 kickoff"`.

  This is `notePath`, prefixed with the module title for team notes.

- [ ] **Step 1: Write the failing tests**

```ts
// test/panes.test.ts
it('a person note in a folder shows Members › Mei Chen › 1:1 prep › Q1 ▾', () => {})
it('a folder step menu lists sub-folders, notes, Show in list, then New note here', () => {
  // labels end with [t('notes_reveal_in_list'), t('notes_new_note_here')]; clicking the last dispatches NEW_NOTE_EVENT {parentId: folder.id}
})
it('the last-step ▾ lists only the notes at its level and no actions', () => {
  // in folder F: F's notes only, current checked; no Duplicate/Copy to…/Move to…/Rename/Delete/New note labels
  // at top level of a person: Main first, then top-level notes (folders excluded)
})
it('the same folder menu serves person and team folders', () => {})
// test/module-items.test.ts
it('titleFor includes the folder path for person and team notes', () => {})
// test/switcher.test.ts
it('two same-named notes in different folders get different switch rows', () => {})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/panes.test.ts test/module-items.test.ts test/switcher.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - Remove now-dead code (`askPaneBody`, `NOTE_ACTION_EVENT`, the panel's listener for it) if nothing references it. Grep before removing.
  - Update the doc comments at the top of `note-menu.ts` and above `lastStepMenu`.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test`
Expected: green.

- [ ] **Step 5: Commit** — `feat(notes): the breadcrumb navigates or creates; person folders get steps`

---

### Task 7: Row actions hidden until hover, app-wide

**Files:**
- Modify:
  - `styles.css`:
    - `.tt-notes-list-more-btn`;
    - `.tt-milestone-delete-btn`, which is split from `.tt-milestone-expand-btn`, and the expand button stays .38;
    - `.tt-risk-delete-btn`, which is split from the expand/close rule, and the expand/close buttons keep theirs;
    - `.tt-kanban-col-delete-btn`, `.tt-kanban-zone-trash`, `.tt-risks-clear-closed-btn`.
  - `.claude/skills/ui-consistency/SKILL.md` line 31.
  - `test/design-rules.test.ts`.
- Test: `test/design-rules.test.ts`

**Interfaces:** none (CSS and rule text).

- The new SKILL.md line 31: "**Row actions** (⋯, edit, delete on a row, column or section) are hidden (`opacity: 0`) and appear on hover of the row or container they act on, or on keyboard focus (`:focus` / `:focus-visible`), easing opacity over `--dur-fast`. Indicators that show state (expand ▸) stay visible."
- Hover targets:
  - `.tt-notes-list-row`, `.tt-milestone-row` and `.tt-risk-row`;
  - the kanban column delete on the column header's hover;
  - the zone trash on the zone's hover;
  - Clear closed on the closed section's hover.

  Read the markup to name each container, and add a one-line CSS comment per choice.

- [ ] **Step 1: Write the failing test**

```ts
// test/design-rules.test.ts
const HIDDEN_ROW_ACTIONS = ['.tt-notes-list-more-btn', '.tt-milestone-delete-btn', '.tt-risk-delete-btn',
  '.tt-kanban-col-delete-btn', '.tt-kanban-zone-trash', '.tt-risks-clear-closed-btn', '.tt-team-edit-btn',
  '.tt-people-more-btn', '.tt-kanban-edit-btn']
it.each(HIDDEN_ROW_ACTIONS)('%s rests hidden and has a hover and a focus reveal', (sel) => {
  expect(restingOpacity(css, sel)).toBe('0')
  expect(hasRevealRule(css, sel, ':hover')).toBe(true)
  expect(hasRevealRule(css, sel, ':focus')).toBe(true)   // :focus or :focus-visible
})
it('no row action rests faint at .38', () => { /* no rule for the selectors above sets opacity: .38 */ })
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/design-rules.test.ts`
Expected: FAIL on the six formerly faint selectors.

- [ ] **Step 3: Implement** the CSS changes and the SKILL.md rule. Each hidden button gets `transition: opacity var(--dur-fast) var(--ease)` if it lacks one.

- [ ] **Step 4: Run the suites**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npx playwright test e2e/a11y.spec.ts`
Expected: green. Axe must accept hidden-but-focusable buttons; if not, report it rather than weaken the rule.

- [ ] **Step 5: Commit** — `style(ui): row actions appear on hover or focus across the app`

---

### Task 8: Help, README, e2e and the full gate

**Files:**
- Modify:
  - `src/core/i18n.ts`: the `help_*` keys for the notes list, folders, Alt+C on notes and the navigation-only breadcrumb, in both locales; `help_global_calendar_toggle` covers both columns;
  - `src/ui/help.ts` (if rows change);
  - `README.md`;
  - `src/core/CLAUDE.md` (check the Task 1 and Task 4 notes are complete).
- Modify: `e2e/multi-notes.spec.ts`
- Test: `test/help.test.ts`, `e2e/multi-notes.spec.ts`

- [ ] **Step 1: Write the e2e additions** (with `expect.poll`, no fixed sleeps)
  - a person folder: create it, create a note inside it, drag another note into it, delete the folder and check the toast count, then Undo;
  - per-side collapse: collapse the left on daily notes, then open person notes on the left (collapsed) and team notes on the right (open). The state survives a module switch and a reload;
  - Alt+C on a notes pane and on a daily pane;
  - Show in list from a folder step: the folder row is focused and has `tt-notes-list-picked`;
  - the backlinks chip on the open row with the list open, and in the collapsed strip with it collapsed;
  - a round-1 file with flat `notePages` (no `kind`/`parentId`) opening intact, every page at top level and in order;
  - a schema-20 file with `calendarCollapsed: true` opening with both sides collapsed;
  - the last-step ▾ shows no Delete / Move / Rename.
- [ ] **Step 2: Update help and README; add a `test/help.test.ts` case** asserting the help names Alt+C for the notes list and New subfolder.
  - **Help modal (both locales):**
    - `help_global_calendar_toggle` becomes "Show/hide the side panel: calendar (daily notes) or notes list (person and team notes)";
    - `help_global_new_item` adds notes to its list ("task, risk, milestone, person, note");
    - the notes help rows describe person folders, the folder menu's New note here / New subfolder here, and a breadcrumb that only navigates or creates.
  - **README:** the notes section (near line 245) names Alt+C (show/hide the side panel, per side, shared with the calendar), Alt+N (new note) and person folders. The keyboard-first bullet (near line 71) lists Alt+C if it lists other Alt shortcuts.
  - `test/help.test.ts` also asserts that the Alt+N row's text names notes in both locales.
- [ ] **Step 3: Full gate**

Run: `cd 'C:/Users/fmpal/vcup4' && npm test && npm run typecheck && rtk bypass npx eslint src test && npm run build && npm run test:e2e`
Expected: all green, e2e with 0 failed (the 1 pre-existing skip stays).

- [ ] **Step 4: Commit** — `docs(notes): help, README and e2e for round 2`

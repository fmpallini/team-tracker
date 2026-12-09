# Multiple notes per person, notes and folders per team — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People get several flat notes (fixed *Main* first), teams get a tree of notes and folders (fixed *Team notes* first). This comes with a collapsible side list, `@`-mentions of notes (label = name, path on hover), duplicate/copy/move, and breadcrumb steps in the module bar.

**Architecture:**
- **Data.** Today's `Person.notes` and `Team.generalNotes` stay as the fixed notes. New optional arrays `Person.notePages` and `Team.noteTree` (flat with `parentId`/`order`, like the people hierarchy) hold the rest.
- **Pure model.** All of it lives in a new `src/core/notes.ts`, which every layer calls: refs, search, records, nav and transfer.
- **UI.** One shared side-list renderer, `src/ui/notes-list.ts`, serves the flat person list and the team tree. `ModuleRef` gains an optional `noteId` for `person` and `general`. Two new mention kinds: `pnote` and `tnote` (`tnote:main` = Team notes).

**Tech Stack:** TypeScript, esbuild single-file build, vitest + jsdom, Playwright e2e. Zero runtime deps.

**Spec:** `docs/superpowers/specs/2026-12-07-multi-notes-design.md` (approved). Mockups: https://claude.ai/artifact/VW7p2y6BnU9bjGsauZZq8B. The spec wins where a mockup chip shows a path.

## Global Constraints

- **Commits:** one local commit per task on `dev` (conventional message, e.g. `feat(notes): …`), after its checkpoint passes. **Never push** — the user decides when to push.
- Work directly on `dev`: no worktree, no feature branch (project CLAUDE.md).
- Run vitest from `C:/` with an uppercase drive letter: `cd 'C:/Users/fmpal/vcup4'` (a lowercase `c:\` cwd fails every suite).
- Zero runtime dependencies. CSP: no inline `on*`, no `eval`; DOM through `el()`.
- **Strings.** Every user-visible string goes through `t(locale, key)`, with keys in both `pt` and `en` in `src/core/i18n.ts`.
  - Fixed names: en `Main` / `Team notes`; pt `Principal` / `Notas do time`.
  - Copy suffix: en `{title} (copy)`, pt `{title} (cópia)`.
- **UI rules.** Load the `ui-consistency` skill before any UI task. `test/design-rules.test.ts` must stay green.
  - The new/rename note dialog is a Cancel/**Save** small form ("Name is required").
  - Pickers confirm with their verb (Copy/Move).
  - Deletes: no confirm, Undo toast.
  - Icon-only buttons go through `iconButton()`.
- **Undo.** Every document-changing editor action goes through `undoStack.checkpoint()` / `edit()` / `recordEdit()`. App-level Undo (`core/undo-delete.ts` + `offerUndoToast`) exists only for **delete** and **Move to…**. Add, rename, duplicate, copy and in-list reorder/re-parent have none.
- **Scope.**
  - Note-body edits: `{ teamId, sections: ['notes'] }`.
  - Create/rename/move/delete: `{ teamId }`; a transfer touches both teams, so leave it unscoped.
  - Folder open/closed and list collapse: `store.updateNav` (never dirty).
- **Caret safety.** An editor's content is never rebuilt from a store subscription. Only the side list and the header re-render.
- **Lifecycle.** Every renderer stays wrapped in `withDisposal`; teardown releases each `store.subscribe` (`test/lifecycle.test.ts` counts them).
- **Tests.** Each changed `src` module keeps its `test/*.test.ts`. A new module gets a new test file.
- **Comments.** Non-trivial lifecycle/concurrency reasoning is documented beside the code (project rule).

## Review Focus

1. **Damaged tree:**
   - Input: a `noteTree` node whose `parentId` names a missing node or forms a cycle (hand-edited plain file).
   - Expected: it shows at top level, nothing is dropped, and nothing loops forever.
   - Pinned in Task 2 (`nodePath`/`childrenOf` tests).
2. **Image in a new note:**
   - Input: an image pasted only into a person extra note or a team note.
   - Expected: it survives save and reopen.
   - Pinned in Task 3 (`collectImageRefs` test) and Task 14 (e2e).
3. **Stale location:**
   - Input: a favorite, history entry or mention pointing at a deleted note.
   - Expected: it opens the owner's Main / Team notes, not a blank pane or a "not found".
   - Pinned in Task 5 (`resolveNoteLoc` tests).
4. **Split view on one note:**
   - Input: the same note open in both panes.
   - Expected: blocked like today's module conflict, while two *different* notes of one person or team can sit side by side.
   - Pinned in Task 5 (`locsConflict` tests).
5. **Cross-team move:**
   - Input: a folder with nested notes moved to another team, where some notes are mentioned in the source team.
   - Expected: source mentions become `~Title~`, mentions inside become plain text, and Undo restores both teams exactly.
   - Pinned in Task 11.

---

### Task 1: Schema 21 — types, migration, validation

**Files:**
- Modify: `src/core/types.ts` (Person, Team, ModuleRef, NavState)
- Modify: `src/core/document.ts` (`SCHEMA_VERSION`, `MIGRATIONS[20]`, `createEmptyDocument`, `createEmptyTeam`, `validateDoc`)
- Modify: `src/core/CLAUDE.md` (schema bullet: schema 21 line)
- Test: `test/document.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface PersonNote { id: string; title: string; body: string; order: number }
  export interface TeamNoteNode { id: string; kind: 'folder' | 'note'; title: string; parentId: string | null; order: number; body: string }
  // Person: + notePages?: PersonNote[]          (absent = none; Person.notes stays Main)
  // Team:   + noteTree?: TeamNoteNode[]         (absent = none; generalNotes stays Team notes)
  // ModuleRef: { kind: 'general'; noteId?: string } | { kind: 'person'; personId; group; noteId?: string }
  // NavState: + notesListCollapsed: boolean; + collapsedNoteFolders: string[]
  export const SCHEMA_VERSION = 21
  ```
- Why optional fields: matches `generalNotes?`/`actionColumns?`. Person creation sites (`people-tree.ts`, `team-export.ts` import) need no change.
- Why the bump is still required: an older build would open the file and its `collectImageRefs` would drop images used only by new notes.

- [ ] **Step 1: Write failing tests** in `test/document.test.ts`:
  - `migrate 20→21 adds empty notePages/noteTree and nav defaults`: a v20 doc with one team, one member `{…, notes: 'x'}` and `generalNotes: 'g'` migrates to `members[0].notePages` = `[]`, `noteTree` = `[]`, `nav.notesListCollapsed === false`, `nav.collapsedNoteFolders` = `[]`, `members[0].notes === 'x'`, `generalNotes === 'g'`, `schemaVersion === 21`.
  - `migrateTeams from 20 tolerates export shim` (no nav/prefs): does not throw, and team gains `noteTree: []`.
  - `validateDoc rejects a bad note node`: `teams[0].noteTree = [{ id: 'n', kind: 'note', title: 1 }]` → returns `'teams[0].noteTree[0].title'`.
  - `validateDoc rejects a bad person note`: `members[0].notePages = [{ id: '', … }]` → `'teams[0].members[0].notePages[0].id'`.
  - `validateDoc accepts a favorite with noteId` and rejects `noteId: 3` with `'favorites[0].ref.noteId'`.
- [ ] **Step 2: Run them, expect FAIL.** Run: `cd 'C:/Users/fmpal/vcup4' && npx vitest run test/document.test.ts`.
- [ ] **Step 3: Implement the types, the migration and validation.**
  - Migration 20: guard every key, as the other steps do.
  - Validation:
    - `PERSON_NOTE_FIELDS` = `{ id:'id', title:'string', body:'string', order:'number' }`.
    - `TEAM_NOTE_FIELDS` = `{ id:'id', kind:'string', title:'string', parentId:'string|null', order:'number', body:'string' }`.
    - Both are validated only when present.
    - A favorite's `noteId`, when present, must be `'id'` (for `person` and `general`).
  - Defaults in `createEmptyDocument` and `createEmptyTeam` (`noteTree: []`).
  - Add the schema 21 sentence to `src/core/CLAUDE.md`.
- [ ] **Step 4: Run them, expect PASS.** Then `npm run typecheck`. Fix every exhaustive `switch` it flags by passing `noteId` through; `normalizeRef` and friends are finished properly in Task 5.
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/document.test.ts test/crypto.test.ts`.

### Task 2: `core/notes.ts` — the note model

**Files:**
- Create: `src/core/notes.ts`
- Test: `test/notes.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces (all pure, mutate only the objects passed, no store):
  ```ts
  export const TEAM_MAIN_NOTE = 'main'                      // tnote target of Team notes
  export function personNotes(p: Person): PersonNote[]       // sorted by order; [] when absent
  export function findPersonNote(p: Person, noteId: string): PersonNote | undefined
  export function teamNodes(team: Team): TeamNoteNode[]       // [] when absent
  export function findTeamNode(team: Team, id: string): TeamNoteNode | undefined
  export function childrenOf(team: Team, parentId: string | null): TeamNoteNode[] // sorted by order; a node whose parent is missing, or which sits in a cycle, counts as top level (parentId null)
  export function nodePath(team: Team, id: string): TeamNoteNode[]               // root…node, cycle-safe
  export function descendantIds(team: Team, id: string): string[]                // node + everything under it
  export function addPersonNote(p: Person, title: string): PersonNote             // appended last, fresh uuid
  export function addTeamNode(team: Team, kind: 'folder' | 'note', title: string, parentId: string | null): TeamNoteNode // appended last among siblings
  export function placePersonNote(p: Person, noteId: string, index: number): void // reorder, renumbers 0..n-1
  export function placeTeamNode(team: Team, id: string, parentId: string | null, index: number): boolean // false (no change) if parentId is id or a descendant
  export function removePersonNote(team: Team, p: Person, noteId: string): void   // + unlinks pnote mentions (Task 3's unlinkRefsInTeam)
  export function removeTeamNode(team: Team, id: string): number                  // removes subtree, unlinks tnote for each removed note, returns removed note count (folders excluded)
  export function personNotePath(p: Person, note: PersonNote): string             // "Mei Chen › Career plan"
  export function teamNotePath(team: Team, id: string): string                    // "Projects › Ingress migration › Q1 kickoff"
  ```
- `removePersonNote`/`removeTeamNode` call `unlinkRefsInTeam` with kinds `'pnote'`/`'tnote'`, which Task 3 adds. Build Task 3 first, or stub the call and finish it there; the tests below assume Task 3.

- [ ] **Step 1: Write failing tests** `test/notes.test.ts`:
  - `childrenOf treats orphan and cyclic nodes as top level`: nodes `a(parent 'gone')`, `b(parent 'c')`, `c(parent 'b')` → `childrenOf(team, null).map(n => n.id)` contains `a`, `b`, `c`. `nodePath(team, 'b')` terminates and ends with `b`.
  - `placeTeamNode refuses moving a folder into its own descendant`: `f1 > f2`, `placeTeamNode(team, 'f1', 'f2', 0)` → `false`, tree unchanged.
  - `removeTeamNode removes the subtree and unlinks its notes`: folder `f` holding note `n1` (title `Kickoff`); a daily note containing `@[Kickoff](tnote:n1)` → returns `1`, daily note becomes `~Kickoff~`, `teamNodes(team)` empty.
  - `removePersonNote unlinks pnote mentions in another person's note`.
  - `addPersonNote appends with order = count` and `placePersonNote renumbers 0..n-1`.
  - `teamNotePath` = `'Projects › Ingress migration › Q1 kickoff'`.
- [ ] **Step 2: Run, expect FAIL.** `npx vitest run test/notes.test.ts`.
- [ ] **Step 3: Implement** `src/core/notes.ts`. Header comment: the fixed notes are the old fields, so nothing here touches them. The "missing or cyclic parent = top level" rule is the one rule every reader shares.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/notes.test.ts && npm run typecheck`.

### Task 3: Mentions model, unlink and image keep-alive

**Files:**
- Modify: `src/core/refs.ts` (`REF_KINDS`, `unlinkRefsInTeam`)
- Modify: `src/core/markdown.ts` (`RefInfo['target']`, `parseRef`, `LabelResolver`, chip `title`)
- Modify: `src/ui/editor.ts` (`refreshRefLabels` sets `title` too)
- Modify: `src/core/image-ref.ts` (yield new bodies)
- Tests: `test/refs.test.ts`, `test/markdown.test.ts`, `test/image-ref.test.ts`, `test/card-transfer.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // REF_KINDS += pnote: { targetPattern: '[^)\\s]+', moduleKind: 'person',  headerKey: 'atref_group_person_notes' }
  //              tnote: { targetPattern: '[^)\\s]+', moduleKind: 'general', headerKey: 'atref_group_team_notes' }
  // RefInfo['target'] += { kind: 'pnote'; id: string } | { kind: 'tnote'; id: string }   (tnote id may be TEAM_MAIN_NOTE)
  export interface ResolvedRef { label: string; path?: string }
  export type LabelResolver = (target: RefInfo['target']) => ResolvedRef | null
  ```
- The chip's `title` attribute is `path`, plus `refTitle` on a second line when both are present. Otherwise it is whichever one exists.
- Update every `LabelResolver` producer and consumer the typecheck names: `ui/atref.ts`, `ui/rich-editor.ts`, `modules/people-tree.ts`, `modules/risks.ts`. Those return `{ label }` for the existing kinds.

- [ ] **Step 1: Write failing tests:**
  - `refs.test.ts`:
    - `refPattern matches pnote and tnote`.
    - `unlinkRefsInTeam sweeps notePages and noteTree bodies`: plant `@[X](risk:r1)` in `members[0].notePages[0].body` and in `noteTree[0].body` → both become `~X~`.
  - `markdown.test.ts`: `mdToHtml puts the resolver path in the chip title` → `@[Q1](tnote:n1)` with a resolver returning `{ label: 'Q1 kickoff', path: 'Projects › Q1 kickoff' }` yields `title="Projects › Q1 kickoff"` and text `@Q1 kickoff`. Also `parseRef('tnote:main')` = `{ kind: 'tnote', id: 'main' }`.
  - `image-ref.test.ts`: `collectImageRefs sees images in person extra notes and team notes`.
  - `card-transfer.test.ts`: `cross-team transfer strips pnote/tnote mentions` (already true through `stripAllRefs`; pin it).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Add the i18n keys `atref_group_person_notes` (en "Person notes", pt "Notas de pessoas") and `atref_group_team_notes` (en "Team notes", pt "Notas do time").
- [ ] **Step 4: Run, expect PASS.** Then `npm run typecheck`.
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/refs.test.ts test/markdown.test.ts test/image-ref.test.ts test/card-transfer.test.ts test/notes.test.ts test/editor.test.ts`.

### Task 4: Browser-copy records and search/backlinks

**Files:**
- Modify: `src/core/doc-records.ts` (`COLLECTIONS` += `'noteTree'`; header path list `team/<t>/noteTree/<id>`)
- Modify: `src/core/search.ts` (`collectCandidates`, `candidateKey`, `ownMentionKey`, `teamRefCandidates`)
- Tests: `test/doc-records.test.ts`, `test/search.test.ts`, `test/search-differential.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface NoteRefCandidate { id: string; title: string; path: string; personId?: string; group?: 'stakeholders' | 'members' }
  // TeamRefCandidates += personNotes: NoteRefCandidate[]   (id = note id, title = note title, path = "Person › Note")
  //                      teamNotes: NoteRefCandidate[]     (first entry id TEAM_MAIN_NOTE, title t('notes_team_main'), path ''; then every 'note' node, path = folders only)
  ```
- Search candidates:
  - Person extra note: `ref` = `{ kind:'person', personId, group, noteId }`, `title` = `personNotePath`.
  - Team note: `ref` = `{ kind:'general', noteId }`, `title` = `t('module_general_notes') + ' › ' + teamNotePath`.
  - Folders are not candidates.
- `candidateKey` gains `:noteId`. `ownMentionKey`:
  - person + noteId → `pnote:<id>`;
  - general + noteId → `tnote:<id>`;
  - general without noteId → `tnote:main`.

- [ ] **Step 1: Write failing tests:**
  - `doc-records`: `splitDoc writes one record per noteTree node and joinDoc round-trips it` (deep-equal after split→join, `team/<t>/noteTree/<id>` present).
  - `search`:
    - `finds text in a person extra note and a team note`;
    - `backlinks of tnote:main list a daily note that mentions Team notes`;
    - `a note mentioning itself is not its own backlink`.
  - `search-differential`: add ops "edit person note body", "add/remove team note", "rename team folder". The fuzz must stay equal to `searchDocument`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Add i18n `notes_team_main` (en "Team notes", pt "Notas do time") and `notes_person_main` (en "Main", pt "Principal").
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/search-*.test.ts test/live-*.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck`.

### Task 5: Navigation with `noteId`

**Files:**
- Modify: `src/core/nav.ts` (`sameLoc`, `locsConflict`), `src/core/favorites.ts` (`normalizeRef`, `favoriteKey`), `src/core/module-items.ts` (`titleFor`)
- Modify: `src/core/notes.ts` (add `resolveNoteLoc`)
- Tests: `test/nav.test.ts`, `test/favorites.test.ts`, `test/module-items.test.ts`, `test/notes.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /** The loc with a dangling noteId dropped (deleted note, stale favorite/history) and a folder id treated as dangling; unchanged otherwise. */
  export function resolveNoteLoc(doc: Doc, loc: Loc): Loc
  ```
- `sameLoc`/`locsConflict` compare `noteId ?? null` for `person` and `general`. Two different notes of one owner do not conflict; the same note does.
- `favoriteKey` detail: `personId[:noteId]` / `noteId ?? ''`.
- `titleFor`:
  - person: `name` on Main, else `name › title`;
  - general: `t('module_general_notes')` on Team notes, else `… › title`.

- [ ] **Step 1: Write failing tests:**
  - `locsConflict({person p1 noteId a}, {person p1 noteId b}) === false`; same noteId → `true`; general with/without noteId → `false`.
  - `favoriteKey differs per note`.
  - `titleFor person extra note = 'Mei Chen › Career plan'`.
  - `resolveNoteLoc drops a deleted noteId` and `drops a folder id`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Call `resolveNoteLoc` in `ui/panes.ts` wherever a Loc is about to be rendered, so the history entry is rewritten in place via `updateNav`, the way other dangling refs are normalised there.
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/panes.test.ts test/switcher.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck`.

### Task 6: `@` picker, mention clicks, live labels

**Files:**
- Modify: `src/ui/atref.ts` (`AtItem`, `filterAtItems`, insertion, `makeRefClickHandler`, `makeRefLabelResolver`)
- Test: `test/atref.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // AtItem += { kind: 'pnote'; id: string; title: string; path: string } | { kind: 'tnote'; id: string; title: string; path: string }
  ```
- **Order:** people, days, person notes, team notes, then actions/milestones/risks. Each group is capped at `GROUP_CAP`.
- **Matching:**
  - person notes match on `title` **or** `path` (so `@mei` lists Mei's notes);
  - team notes match on title or path.
- **Rows** show `path`, muted, after the title (Team notes row: title only).
- **Inserted text:** `@[<title>](pnote:<id>)` / `@[<title>](tnote:<id|main>)`.
- **Click:**
  - `pnote` → find the owner across both groups, then `navigateToLoc` with `{ kind:'person', personId, group, noteId }`;
  - `tnote:main` → `{ kind:'general' }`;
  - `tnote:<id>` → `{ kind:'general', noteId }`;
  - a dangling target does nothing (as today).
- **Resolver** returns `{ label: title, path }`:
  - Team notes: label = `t('notes_team_main')`;
  - pnote path: `personNotePath`;
  - tnote path: the folder chain plus the title.

- [ ] **Step 1: Write failing tests:**
  - `filterAtItems('career') lists 'Career plan' notes of two people with their paths`;
  - `filterAtItems('mei') includes Mei's notes via path`;
  - `Team notes is first in the team-notes group on a bare @`;
  - `click on pnote opens the owner with noteId`;
  - `resolver labels tnote:main as Team notes`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/atref.test.ts && npm run typecheck`.

### Task 7: Shared side list (`ui/notes-list.ts`) and the name dialog

**Files:**
- Create: `src/ui/notes-list.ts`, `src/ui/note-name-modal.ts`
- Modify: `src/ui/responsive.ts` (fold the list in narrow windows, alongside the calendar), `src/styles.css` (or the app's CSS file — find where `.tt-daily-collapsed` is styled), `src/core/i18n.ts`
- Tests: `test/notes-list.test.ts`, `test/note-name-modal.test.ts`, `test/design-rules.test.ts` (must stay green)

**Interfaces:**
- Produces:
  ```ts
  export interface NotesListRow { id: string; kind: 'main' | 'note' | 'folder'; title: string; depth: number; open?: boolean; badge?: string }
  export interface NotesListOpts {
    store: Store; locale: Locale; heading: string; tree: boolean          // tree = team (shows New folder, ▸/▾)
    rows(): NotesListRow[]; currentId(): string | null                    // null = the main row
    onOpen(id: string | null): void; onNew(kind: 'note' | 'folder'): void
    onRename(id: string): void; onDelete(id: string): void; onMenu(id: string | null, x: number, y: number): void
    onPlace(id: string, parentId: string | null, index: number): void    // drag or Ctrl+Arrow
    onToggleFolder(id: string): void
  }
  export function createNotesList(opts: NotesListOpts): { root: HTMLElement; refresh(): void; reveal(id: string): void; dispose(): void }
  export function toggleNotesList(store: Store): void                    // nav.notesListCollapsed via updateNav, as toggleDailyCalendar
  export function setNotesListSpaceConstrained(constrained: boolean): void
  export function openNoteNameModal(locale: Locale, opts: { title: string; initial?: string; onSave(name: string): void }): void
  ```
- **Collapse:** the same mechanics as daily-notes' `mountedCalendarCols` (module-level set of mounted lists, an `applyCollapsed` that ORs the narrow-window flag with the pref, and a click while folded lifts the flag). Copy that comment's reasoning beside the new code.
- **Keyboard** (ui-consistency):
  - one Tab stop (`rovingRows`);
  - ↑/↓ move; Enter opens; Space opens the row menu; F2 renames; Delete deletes;
  - Ctrl+↑/↓ (`isMoveChord`) reorder among siblings;
  - in the tree, Ctrl+← moves out to the parent's level and Ctrl+→ moves into the folder just above;
  - rebuilds go through `keepRowFocus`.
- **Drag:** drop on the upper or lower half of a row = before or after; on the middle of a folder = into it. Use `drag-autoscroll.ts`. The main row is not draggable, and nothing can drop above it.
- **Current row:** `--state-bar` + `--selected`. Row actions rest faint.
- **Dialog:** Cancel/Save; an empty trimmed name shows "Name is required" (reuse the existing key). It is used for New note, New folder and Rename.

- [ ] **Step 1: Write failing tests** `test/notes-list.test.ts`:
  - `renders main first and indents tree rows by depth`;
  - `Ctrl+ArrowDown calls onPlace with index+1`;
  - `Ctrl+ArrowRight in a tree moves into the folder above`;
  - `toggleNotesList flips nav.notesListCollapsed without marking the store dirty`;
  - `a constrained window folds the list whatever the pref says, and a toggle click lifts it`;
  - `dispose removes listeners`.

  `test/note-name-modal.test.ts`: `empty name shows Name is required and does not call onSave`; `Save trims`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Hook `setNotesListSpaceConstrained` next to `setDailyCalendarSpaceConstrained` in `ui/responsive.ts` at the same breakpoint. Add i18n keys:
  - `notes_list_hide` / `notes_list_show` (title of the collapse button);
  - `notes_new_note`, `notes_new_folder`, `notes_rename`;
  - `notes_name_title_new`, `notes_name_title_folder`, `notes_name_title_rename`;
  - `notes_list_heading_person` = "{name}'s notes" / "Notas de {name}".
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/design-rules.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck && npm run lint`.

### Task 8: Person notes module — several notes

**Files:**
- Modify: `src/modules/person-notes.ts`, `src/core/i18n.ts`
- Test: `test/person-notes.test.ts`

**Interfaces:**
- Consumes: Task 2 (`personNotes`, `addPersonNote`, `placePersonNote`, `removePersonNote`, `findPersonNote`), Task 5 (`resolveNoteLoc`), Task 7 (`createNotesList`, `openNoteNameModal`), `deleteInTeamWithUndo` + `offerUndoToast`.
- **Layout:** header (unchanged), then a row of the side list and the editor.
- **Editor:**
  - `initialMd` = Main → `person.notes`, else `note.body`;
  - `onChange` writes the same field with scope `{ teamId, sections: ['notes'] }`;
  - templates stay `['personal']`.
- **New 1:1** (button and `NEW_ONE_ON_ONE_EVENT`):
  - on Main: as today;
  - on another note: the button is hidden, and the event navigates the same pane to Main, then dispatches the event again on the remounted container. Use the event, not a direct call: the old closure is torn down by the navigation.
- **Backlinks chip:** the person's on Main; `pnote:<id>` on others.
- **Note deleted while open** (from another pane): the note-level equivalent of today's person-not-found guard. The subscription sees `findPersonNote` return undefined, so it calls `openInPane(paneIdx, resolveNoteLoc(...))` instead of showing a placeholder.
- **Delete:** `deleteInTeamWithUndo(...removePersonNote...)` plus a toast `notes_deleted_toast` ("Note deleted" / "Nota excluída"). Deleting the open note navigates to Main first.
- **New note:** `openNoteNameModal`, then `addPersonNote`, then open it.

- [ ] **Step 1: Write failing tests** (extend `test/person-notes.test.ts`; render with a store fixture like the existing ones):
  - `typing in an extra note writes its body, not person.notes`;
  - `New 1:1 button is absent on an extra note`;
  - `NEW_ONE_ON_ONE_EVENT on an extra note opens Main and runs the 1:1 there` (`person.notes` gains the block, `lastOneOnOne` = today);
  - `deleting the open note lands on Main and Undo restores the note and a mention of it`;
  - `a note deleted from the other pane sends this pane to Main`;
  - `the side list lists Main first with the 1:1s badge`;
  - `teardown leaves no subscriptions` (lifecycle count).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/lifecycle.test.ts test/one-on-one.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck`.

### Task 9: Team notes module — tree of notes and folders

**Files:**
- Modify: `src/modules/general-notes.ts`, `src/core/i18n.ts`
- Test: `test/general-notes.test.ts`

**Interfaces:**
- Consumes: Task 2 (`childrenOf`, `addTeamNode`, `placeTeamNode`, `removeTeamNode`, `nodePath`), Task 5, Task 7.
- **Rows:** a depth-first walk of `childrenOf`, skipping the children of folders listed in `nav.collapsedNoteFolders` (folders default to open). `onToggleFolder` edits that list via `updateNav`.
- **New items:** placed in the current note's folder, else the selected folder row, else top level. A New note opens immediately; a New folder is revealed.
- **Editor:**
  - Team notes → `generalNotes`; other notes → `node.body`;
  - templates stay `['any']`;
  - opening a folder id is impossible (`resolveNoteLoc`).
- **Backlinks chip:** `tnote:main` on Team notes, `tnote:<id>` on others. This is new for this module, so add it to the WATCHED sections as person-notes does.
- **Delete:**
  - a note: Undo toast `notes_deleted_toast`;
  - a folder: Undo toast `notes_folder_deleted_toast` = "Folder deleted with {count} notes" / "Pasta excluída com {count} notas", using the count from `removeTeamNode`;
  - both go through `deleteInTeamWithUndo`;
  - if the open note was inside, navigate to Team notes.
- **Deleted from another pane:** same redirect rule as Task 8.

- [ ] **Step 1: Write failing tests:**
  - `typing in a team note writes node.body`;
  - `collapsing a folder hides its children and does not mark dirty`;
  - `New note inside the current folder`;
  - `deleting a folder with the open note inside lands on Team notes; Undo restores the subtree and a daily-note mention`;
  - `backlinks chip on Team notes counts tnote:main mentions`;
  - `teardown leaves no subscriptions`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/lifecycle.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck`.

### Task 10: Breadcrumb steps and menus in the module bar

**Files:**
- Modify: `src/ui/panes.ts` (`buildTabs`, and the narrow dropdown's title already comes from `titleFor`)
- Modify: `src/core/i18n.ts`
- Test: `test/panes.test.ts`

**Interfaces:**
- Consumes: Task 2 (`personNotes`, `nodePath`, `childrenOf`), Task 5 (`titleFor`), Task 7 (`createNotesList().reveal` is reached through a module event, below).
- Produces:
  ```ts
  export const REVEAL_NOTE_FOLDER_EVENT = 'tt-reveal-note-folder'   // CustomEvent<{ folderId: string }> dispatched on the pane body; general-notes listens and calls list.reveal
  ```
- **Person:** today's child tab becomes a group:
  - `› <name>` as a button that opens Main (plain text when already on Main);
  - then, on an extra note, `› <title>`;
  - the last step carries a ▾ button opening `showContextMenu`:
    - the person's notes, with ✓ on the current one;
    - `+ New note`;
    - when not on Main: Duplicate, Copy to…, Move to…, Rename, Delete (Task 11 supplies them; until then omit them).
- **General with noteId:**
  - the *General notes* tab becomes the trail (as `parentKind` does for people);
  - then a step per folder of `nodePath`, then the note title with ▾;
  - clicking a folder step opens `showContextMenu` with that folder's children (sub-folders first, then notes, each in its manual order). A sub-folder item re-opens the menu at that folder, a note opens it, and the last item `notes_reveal_in_list` dispatches `REVEAL_NOTE_FOLDER_EVENT`.
- **Long paths:** when the strip overflows (CSS container query on the bar, as the tabs/dropdown switch does; no measuring in JS), the middle folder steps hide and a `…` step shows. The `…` step opens a menu of the hidden steps. Render both forms and let CSS pick one, like tabs/dropdown, so jsdom sees both.
- **Keyboard:** the new step buttons join the strip's roving arrows.

- [ ] **Step 1: Write failing tests:**
  - `person extra note shows Members trail, name step and note step`;
  - `name step opens Main`;
  - `▾ menu lists the person's notes with the current one checked`;
  - `team note shows General notes trail and one step per folder`;
  - `folder step menu lists sub-folders before notes and ends with Reveal in list`;
  - `Reveal in list dispatches REVEAL_NOTE_FOLDER_EVENT with the folder id`;
  - `ellipsis step's menu lists the middle folders`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** i18n:
  - `notes_reveal_in_list` = "Reveal in list" / "Mostrar na lista";
  - `notes_switch_title` = "Switch note" / "Trocar de nota";
  - `notes_folder_menu_title` = "Folder contents" / "Conteúdo da pasta".
- [ ] **Step 4: Run, expect PASS**, plus `npx vitest run test/design-rules.test.ts`.
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck && npm run lint`.

### Task 11: Duplicate, copy and move

**Files:**
- Create: `src/core/note-transfer.ts`, `src/ui/note-menu.ts`
- Modify: `src/modules/person-notes.ts`, `src/modules/general-notes.ts` (row menu and ▾ menu use `note-menu.ts`), `src/core/i18n.ts`
- Tests: `test/note-transfer.test.ts`, `test/note-menu.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // core/note-transfer.ts — pure; noteId TEAM_MAIN_NOTE / null = the fixed note (copy only)
  export function duplicatePersonNote(team: Team, p: Person, noteId: string | null, copySuffix: (t: string) => string, mainTitle: string): PersonNote
  export function duplicateTeamNode(team: Team, id: string, copySuffix: (t: string) => string, mainTitle: string): TeamNoteNode   // subtree re-ided, parentIds rewired; placed right after the original
  export function transferPersonNote(teams: Team[], from: { teamId: string; personId: string; noteId: string | null }, to: { teamId: string; personId: string }, mode: 'copy' | 'move', mainTitle: string): void
  export function transferTeamNode(teams: Team[], from: { teamId: string; id: string }, to: { teamId: string; parentId: string | null }, mode: 'copy' | 'move', mainTitle: string): void
  // ui/note-menu.ts
  export function noteMenuItems(ctx: ModuleCtx, target: { kind: 'person'; teamId: string; personId: string; group: 'stakeholders' | 'members'; noteId: string | null } | { kind: 'team'; teamId: string; id: string | null }): ContextMenuItem[]
  ```
- **Mention rules** (spec, Duplicate/copy/move):
  - same team: nothing is rewritten;
  - another team: `stripAllRefs` on each moved or copied body;
  - a *move* to another team also runs `unlinkRefsInTeam(source, kind, titles)` for every moved note id;
  - same-team moves keep ids;
  - copies always get fresh ids.
- **Fixed notes** (`noteId` null / `TEAM_MAIN_NOTE`): Duplicate and Copy create an ordinary note titled `mainTitle`. Move is absent from their menu, and the transfer functions throw if asked to move them.
- **Picker:** reuse `openTeamColumnPickerModal` with `teams` = **all** teams, current first.
  - Person notes: `getColumns` = that team's people (members then stakeholders, `"{name} · {role}"`). Moving to the same person is excluded.
  - Team nodes: `getColumns` = "Top level" plus every folder as an indented path, excluding the node itself and its descendants.
  - A team with no options is left out of the team list.
- **Feedback:**
  - Copy and Duplicate: a toast (`notes_copied_toast` "Copied to {target}" / "Copiado para {target}").
  - Move: `deleteWithUndo` capturing both teams (exactly `card-context-menu.ts`'s move block), then `offerUndoToast` with `notes_moved_toast` "Moved to {target}" / "Movido para {target}".
  - If the open note moved, navigate the pane to its new location (same team) or to its old owner's Main / Team notes (other team).
- **Menu order:** Duplicate, Copy to…, Move to…, Rename, Delete (the danger item last). Main/Team notes get Duplicate and Copy to… only.

- [ ] **Step 1: Write failing tests** `test/note-transfer.test.ts`:
  - `duplicateTeamNode re-ids a folder subtree and keeps structure`;
  - `same-team move of a person note keeps its id, so mentions still resolve`;
  - `cross-team move strips mentions inside and unlinks mentions in the source` (plant both);
  - `cross-team copy leaves the source untouched`;
  - `copying Main creates a note titled Main at the target`;
  - `moving Main throws`.

  `test/note-menu.test.ts`:
  - `Main's menu has no Move/Rename/Delete`;
  - `move offers Undo that restores both teams`;
  - `the picker excludes the node's own subtree`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** i18n:
  - `notes_copy_suffix` = "{title} (copy)" / "{title} (cópia)";
  - `notes_picker_person_label` = "Person" / "Pessoa";
  - `notes_picker_folder_label` = "Folder" / "Pasta";
  - `notes_picker_top_level` = "Top level" / "Nível superior";
  - reuse `context_menu_duplicate`, `team_picker_copy_btn` and `team_picker_move_btn`.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/note-transfer.test.ts test/note-menu.test.ts test/person-notes.test.ts test/general-notes.test.ts test/panes.test.ts && npm run typecheck`.

### Task 12: Fast switch finds notes

**Files:**
- Modify: `src/core/switcher.ts` (and `module-items.ts` only if row building lives there)
- Test: `test/switcher.test.ts`

**Interfaces:**
- Consumes: Task 4 (`teamRefCandidates().personNotes` / `teamNotes`), Task 5 (`titleFor`).
- With a non-empty query, note rows are matched on the note title and its path. They go into the current-team and other-team sections after the module rows, inside `allocateRows`' 20-row cap. An empty query shows no note rows.
- Each row's Loc carries `noteId`; the icon is `kindIcon('person' | 'general')`.

- [ ] **Step 1: Write failing tests:**
  - `query 'career' lists Mei Chen › Career plan in Current team`;
  - `empty query lists no notes`;
  - `notes from another team appear under Other teams`;
  - `cap still 20`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Checkpoint, then commit:** `npm run typecheck`.

### Task 13: Help, README, project notes

**Files:**
- Modify: `src/ui/help.ts` + `src/core/i18n.ts` (help keys: the side list and its keys — F2, Delete, Ctrl+arrows, ▾ menu, note mentions), `README.md` (feature list + FAQ wording for notes), `src/core/CLAUDE.md` (records: `team/<t>/noteTree/<e>`; refs: `pnote`/`tnote`, `tnote:main`)
- Test: `test/help.test.ts`

- [ ] **Step 1: Write a failing test:** `help lists the notes list shortcuts in both locales` (the keys exist in `pt` and `en`, and the People/Editor tab renders them).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Checkpoint, then commit:** `npx vitest run test/help.test.ts`.

### Task 14: End-to-end spec and full gate

**Files:**
- Create: `e2e/multi-notes.spec.ts` (read `e2e/CLAUDE.md` first; reuse `e2e/helpers.ts`; build data inside the page, never big arrays through `evaluate`)
- Create: a schema-20 fixture inside the spec, written as a plain `TMV-PLAIN2` file, the way other specs build fixtures.

- [ ] **Step 1: Write the spec** with these tests:
  - `opens a schema-20 file with person and general notes intact as Main and Team notes`;
  - `person: add, rename, reorder, delete + Undo a note; New 1:1 only on Main`;
  - `team: folders, nested note, collapse folder, delete folder + Undo`;
  - `mention a person note and Team notes, hover shows the path, click opens it`;
  - `breadcrumb: name step returns to Main; folder step menu opens a sibling note; Reveal in list`;
  - `move a person note to another person, then a folder to another team; mentions flattened; Undo restores`;
  - `an image pasted into a team note survives Lock and reopen`;
  - `side list collapse persists across reopen`.
- [ ] **Step 2: Run** `npm run test:e2e -- e2e/multi-notes.spec.ts`. Expect all to pass. Fix the product code, not the spec, when behaviour differs from the design.
- [ ] **Step 3: Full gate:** `npm test && npm run typecheck && npm run lint && npm run build && npm run test:e2e`. Expect everything green, including `a11y.spec.ts`, `content-security-policy.spec.ts` and `leak.spec.ts`.
- [ ] **Step 4: Stop.** Report to the user with the changed-file list. Commit any remaining changes locally; **do not push** (user decides). There is no version bump or changelog until the user asks for a release.

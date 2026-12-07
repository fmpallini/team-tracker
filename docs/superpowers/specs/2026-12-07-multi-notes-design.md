# Multiple notes per person, notes and folders per team — design

Status: draft for approval (2026-12-07). Mockups: https://claude.ai/artifact/VW7p2y6BnU9bjGsauZZq8B. They predate the label decision: where a mockup chip shows a path (e.g. *@Mei Chen › Feedback log*), this document wins, and the label is the note name only.

## Intent

Today each person (member or stakeholder) has exactly one note (`Person.notes`) and each team has exactly one general note (`Team.generalNotes`). The user wants:

- **Several notes per person**, flat (no hierarchy). One note per person is mandatory and fixed: **Main**. It keeps the person's existing note, and it is where the 1:1s live.
- **Several notes and folders per team**, nested to any depth. One fixed note, **Team notes**, keeps today's general note.
- A **side list** beside the editor to add, rename, delete and reorder notes. It can be collapsed, like the daily-notes calendar.
- **@-mentions of any note.** The label shows only the note's name, and the full path appears on hover.
- A **breadcrumb** in the module bar that extends the existing trail (*Members › Mei Chen*) to *Members › Mei Chen › Career plan* and *General notes › Projects › Ingress migration › Q1 kickoff*, so you can jump back up quickly.

## Goals

- Existing documents open with all content intact. Main and Team notes are today's fields, unchanged.
- Every note body is a first-class note field. Search, backlinks, @-mention unlink-on-delete, image keep-alive at save, templates, print and favorites all treat it the way they treat today's person and general notes.
- Breadcrumb and side list follow the app's existing patterns: the trail tab in `ui/panes.ts`'s `buildTabs`, the calendar column's collapse, and the people tree's drag reorder.

## Non-goals

- Hierarchy inside a person's notes (flat list only).
- Mentions or moves across teams (refs stay team-scoped, as today).
- Mentioning a folder. A mention of a person still opens their Main (there is no separate mention of a person's Main).
- Converting between person notes and team notes: a person note only ever goes to a person, a team note or folder only to a team's notes.
- Notes in team export (it stays structure-only).
- `#tags` (still parked).
- Mobile or responsive work.

## Anti-goals (failure even if it "works")

- Any existing note content moved, rewritten or lost by the migration.
- An image pasted into a new note silently dropped at save, because `collectImageRefs` never saw the field.
- A new note's text missing from search or backlinks, or a mention of a deleted note left as a dead link.
- Typing in a note causing the side list or tree to re-render and steal the caret.

## Approaches considered (picked in conversation)

Person notes:
- **A — side list, collapsible (picked).** A column left of the editor, Main pinned first. It matches the calendar column and stays readable with many notes.
- B — tabs under the person header. Lighter, but crowded past ~5 notes, and there is no room for a tree when the same component serves team notes.

Team notes:
- **A — folders nested to any depth (picked).** Folders are pure containers; clicking one opens or closes it, never a page.
- B — notes inside notes, no folders (Notion-like). One node kind and every crumb is a page, but the user asked for folders.
- C — one level of folders. Simplest, no sub-folders.

Mentions:
- **A — one flat picker list (picked).** Typing searches people, person notes and team notes together.
- B — pick a person, then step into their notes (an extra keystroke, harder to find a note by name).

Breadcrumb:
- **Variant 1 + 2 (picked).** The trail as today plus note steps. The last step gets a ▾ menu that switches between sibling notes and offers *+ New note*. Long team paths fold the middle into `…`.

## Decided by the user

- Picks above.
- Fixed names: **Main** (person) and **Team notes** (team). They come from i18n, are never stored, and cannot be renamed or deleted.
- **New 1:1 only on Main.** The cadence/last-1:1 data stays on `Person` and is unchanged.
- The fixed **Team notes** note can be mentioned, like any other team note.
- Notes can be **duplicated, copied and moved** between people of the same team or of another team; team notes and folders between folders of the same team or of another team. No person ↔ team conversion.
- Mention labels show **only the note name**. The path appears on hover: *Mei Chen › Career plan*, *Projects › Ingress migration › Q1 kickoff*.

## Design

### Data (schema 20 → 21)

```ts
interface PersonNote { id: string; title: string; body: string; order: number }
interface Person { …; notes: string /* = Main, unchanged */; notePages: PersonNote[] }

interface TeamNoteNode {
  id: string; kind: 'folder' | 'note'; title: string
  parentId: string | null   // a folder id, or null = top level
  order: number             // among siblings; folders and notes share one manual order
  body: string              // '' for folders
}
interface Team { …; generalNotes?: string /* = Team notes, unchanged */; noteTree: TeamNoteNode[] }
```

- Migration 20→21 adds `notePages: []` to every person and `noteTree: []` to every team, and nothing else. Older builds refuse the file, as for any schema bump. Update the schema notes in `src/core/CLAUDE.md`.
- `noteTree` is a flat list with `parentId`/`order`, the same shape as the people hierarchy. A node whose parent is missing (damaged file) is shown at top level, never dropped.
- `core/doc-records.ts`: `noteTree` becomes a team **collection**, one record per node (`team/<t>/noteTree/<id>`), so typing in one team note rewrites one record. Person notes stay inside the person record, which already holds Main's body.

### Navigation refs

- `{ kind: 'person'; personId; group; noteId?: string }`. A missing `noteId` means Main.
- `{ kind: 'general'; noteId?: string }`. A missing `noteId` means Team notes.
- `favorites.ts` (`normalizeRef`, `favoriteKey`), `search.ts` (`candidateKey`, `ownMentionKey`), `module-items.ts`'s `titleFor` and the history/pane-layout equality all carry `noteId`. `titleFor` returns *Mei Chen › Career plan* and *General notes › Q1 kickoff* (the narrow-pane dropdown title and history menus use it).
- A ref to a note that no longer exists (deleted, or a stale favorite or history entry) falls back to that person's Main, or to Team notes. It is not a "not found" placeholder, because the owner still exists.

### Mentions (`core/refs.ts`)

- Two new kinds in `REF_KINDS`:
  - `pnote` → moduleKind `person`, target is the note id.
  - `tnote` → moduleKind `general`, target is the node id (notes only, never folders), or the reserved target `main` for the fixed *Team notes* note. Node ids are generated UUIDs, so `main` cannot collide. `tnote:main` resolves to the live i18n name *Team notes* and opens `{ kind: 'general' }`; since that note cannot be deleted, it is never unlinked.
  - Two kinds because one kind maps to one pane module.
- Label: the note's live title (`makeRefLabelResolver`). Hover title: the path (*Person › Note*, or the *Folder › … › Note* chain). The chip's `title` attribute goes through `mdToHtml`'s existing `refTitle` path or an equivalent.
- `unlinkRefsInTeam` also sweeps every `notePages[].body` and `noteTree[].body`.
- Deletes that unlink:
  - a person note → its `pnote`;
  - a person → their `pnote`s, in addition to `person`;
  - a team note → its `tnote`;
  - a folder → every `tnote` inside it, recursively.
- Picker (`ui/atref.ts`): one flat list with groups People, Person notes (rows *Mei Chen › Career plan*, matched on note title and person name), Team notes (*Team notes* first, then each note's title with its path muted). A person's Main is not listed as a note: picking the person covers it.

### Every note body is a note field

Each of these must include `notePages[].body` and `noteTree[].body` next to today's `person.notes` / `generalNotes`:
- `image-ref.ts` (`collectImageRefs`, so images survive save);
- `search.ts` candidates (title = the path text);
- backlinks;
- `refs.ts` unlink;
- `undo-delete.ts` captures (whole-team capture already covers them; the tests must plant a mention in a new note body);
- `test/search-differential.test.ts`'s op list.

### Person notes module (`modules/person-notes.ts`)

- The header stays (role/group, cadence, edit, org chart). The **New 1:1** button and its Alt+O shortcut work only on Main. Alt+O on another note of that person opens Main and runs the 1:1 there.
- Side list column (left of the editor):
  - Header: collapse button, *"<name>'s notes"*, *+* (new note).
  - Rows: Main first, pinned, with a *1:1s* badge, then the other notes in manual order.
  - Actions: drag to reorder; rename and delete through the row's menu or context menu.
  - Main has no rename or delete.
- A new note is created with a name the user types first (no "Untitled"), is appended last, and opens.
- Templates: person notes keep scope `personal`, as Main does.
- The backlinks chip shows mentions of the open note (`pnote:<id>`). On Main it stays the person's chip, as today.

### Team notes module (`modules/general-notes.ts`)

- Same column, rendered as a tree.
  - Header: collapse, *Team notes*, *new folder*, *new note*.
  - Rows: *Team notes* pinned first; then folders (▸/▾) and notes, indented.
  - New items go into the selected folder, or the open note's folder, else top level.
- Drag reorders within a parent and drops onto a folder to move into it. A folder cannot be dropped into itself or into its own descendants.
- Deleting a folder deletes its contents. Like every single-item delete in the app (`ui-consistency`), it has no confirm dialog, only an Undo toast that names how many notes went with it.
- Folder open/closed state is navigation, not content: kept through `store.updateNav`, never marking the document dirty.
- Templates: scope `any`, as today. The backlinks chip is added for the open note (`tnote:<id>`, or `tnote:main` on *Team notes*). `search.ts`'s `ownMentionKey` maps `{ kind: 'general' }` with no `noteId` to `tnote:main`.

### Side list collapse

- One global `nav.notesListCollapsed` (like `calendarCollapsed`), shared by person and team panes, toggled through `updateNav`.
- It also folds when the window is too narrow, following the calendar's `responsive.ts` rule (folded on top of the pref, and clicking shows it anyway).

### Breadcrumb (`ui/panes.ts` `buildTabs`)

- **Person:** the group tab stays lit as the trail, then:
  - *› Mei Chen* (a button that opens Main when another note is open);
  - *› Career plan ▾*. On Main the last step is *Mei Chen ▾*.
  - The ▾ menu lists the person's notes (current one checked) plus *+ New note*.
- **Team:** on a note other than Team notes, the *General notes* tab is the trail, then *› folder › … › note ▾*.
  - Clicking a folder step opens a menu of that folder's contents (sub-folders, then notes, in their manual order); picking a note opens it, picking a sub-folder shows its contents in the same menu. The last item, *Reveal in list*, un-collapses the side list, expands the folder's ancestors and scrolls to it. Works with the side list collapsed and moves nothing on screen.
  - Without room, the middle steps fold into a `…` that opens a menu of them.
- The narrow-pane dropdown title uses `titleFor`.

### Duplicate, copy and move

Same pattern as the cards' context menu (`ui/card-context-menu.ts`, `core/card-transfer.ts`), on a side-list row's menu/context menu and the breadcrumb's last-step ▾ menu:

- **Duplicate** — a copy right after the original, named *"<title> (copy)"* (i18n). Folders duplicate with their contents.
- **Copy to… / Move to…** — a picker of destinations grouped by team (current team first):
  - a person note → any person (members and stakeholders) of any team, appended last in their list;
  - a team note or folder → the top level or any folder of any team's tree, appended last there. A folder cannot go into itself or its descendants.
- **Main and Team notes** are fixed: they can be duplicated or copied (the copy is an ordinary note titled with the fixed name), never moved. Copying Main from its own person, or Team notes within its own team, is the same as Duplicate.
- Copies get fresh ids (a folder copy re-ids every node and rewires `parentId`).
- **Mentions** (the card rule):
  - Same team: everything keeps working. Mentions *inside* the note stay live; mentions *of* a moved note follow it (same id; the hover path updates). Copies are new notes nobody mentions yet.
  - Another team: mentions inside the moved/copied body become plain text (`stripAllRefs`). A *move* also unlinks the source team's mentions of it (every moved node id, `unlinkRefsInTeam`), as a delete does.
- Images need nothing: they are document-wide and kept by any body that references them.
- Undo: a **move** gets the same Undo toast as a card move (`card-context-menu.ts`: `deleteWithUndo` capturing both teams, then `offerUndoToast` with the *moved to …* message), since it removes the note from its source and may flatten mentions there. Duplicate and copy add only, so no Undo (delete the copy instead).
- Scope: `{ teamId }` for each team touched.

### Fast switch (Ctrl+Shift+K)

Notes appear in the current-team and other-team sections when the query matches their title (not in the empty-query listing), within the existing 20-row cap.

## Constraints

- Zero runtime dependencies.
- CSP: no inline handlers.
- Every user-visible string goes through `t()` with both `pt-BR` and `en-US` keys, the fixed names included.
- UI rules come from the `ui-consistency` skill and are enforced by `test/design-rules.test.ts`.
- Every document-changing editor action calls `undoStack.checkpoint()` / `edit()` first.
- `withDisposal` teardown releases every subscription.
- Scope rules:
  - note-body edits: `{ teamId, sections: ['notes'] }`;
  - create/rename/move/delete: `{ teamId }` (renames change live mention labels, as person rename does).
- The editor content is never rebuilt from a store subscription (caret safety). The side list re-renders; the editor does not.
- Undo (my call, matching the people tree and cards): only deletes and Move to… get the app's Undo (`core/undo-delete.ts`, whole-team capture). Add, rename, duplicate, copy, and drag reorder/re-parent within the side list have no Undo, as for people today. Note bodies keep the editor's own undo.
- Every changed `src` module keeps a matching `test/*.test.ts`. Add an e2e spec covering:
  - open a schema-20 file;
  - add and rename a person note and a team note and folder, then delete each and Undo the delete;
  - duplicate a note; move a person note to another person and a team folder to another team (mentions flattened as specified), then Undo the move;
  - mention one and follow it;
  - breadcrumb jumps;
  - an image in a new note surviving save and reopen.
- Help text (`help_*` keys) and README describe the side list and note mentions.
- No commits until the user asks (stated for this round).

## Left to the builder

- Exact component split. The person list and the team tree should probably share one list/tree renderer.
- Drag-and-drop mechanics (reuse the people tree's, `drag-autoscroll.ts`).
- Inline rename vs a small modal, per `ui-consistency`.
- Icons, keyboard navigation inside the list (arrows, Enter, F2), i18n wording, CSS.
- Whether the ▾ menu and the `…` menu share the module-menu component.

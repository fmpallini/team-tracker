# Multi-notes, round 2: exploratory-testing feedback — design

Status: draft for approval (2026-12-08). Builds on [2026-12-07-multi-notes-design.md](2026-12-07-multi-notes-design.md) (round 1, implemented on `dev`, unreleased). Where the two disagree, this document wins.

## Intent

The user tested round 1 by hand and returned eleven items. The theme behind them, in the user's words: **"not having different behaviour from similar things."** Person notes and team notes should behave alike. The breadcrumb only navigates or creates; editing actions live in the side list. Collapsing and keyboard work the way they already do elsewhere (the daily-notes calendar). Row actions appear the same way everywhere in the app.

## Goals

1. **Folders in person notes**, nested to any depth, exactly as team notes have them. Main stays fixed and pinned first.
2. **Folder actions** on a side-list folder's context menu (right-click, Space, ⋯): *New note here* and *New subfolder here*.
3. **A sharp New note icon** (today it is blurry).
4. **The breadcrumb only navigates or creates.**
   - A folder step's menu lists the folder's sub-folders and notes, plus *Show in list* and *New note here*.
   - The last step's ▾ lists only the notes at its level.
   - Duplicate, Copy to…, Move to…, Rename and Delete live only in the side list.
5. **Collapse state per side, shared with the calendar.**
   - The left and right panes each keep one collapsed/open state. It covers the notes side list (person and team notes) and the daily-notes calendar alike. The user's reason: "the idea is to have more room or not, on that side."
   - The default is open, as the calendar's is today. Each side then remembers the user's last choice.
6. ***Show in list* selects and highlights the folder itself** in the side list: it gets focus and the tab stop, and it does not open.
7. **The backlinks chip moves out of the header.**
   - With the list open, it sits on the open note's row, next to its name.
   - With the list collapsed, it sits under the expand button, as on the daily-notes calendar.
8. **Alt+C** shows or hides the side list of the focused pane when that pane shows person or team notes, as it does for the calendar on daily notes.
9. **Arrow keys work after a click anywhere in the side list**: on the header, on empty space, or on a row.
10. **More room** between the collapse button and the heading text beside it.
11. **Row actions are hidden until hover or focus, app-wide**, as the team switcher's pencil already is. The ui-consistency rule changes with them.
12. **Mention chips of notes show their icon.** Today `pnote:` / `tnote:` chips render a solid square, because round 1 gave them no glyph (found after the plan).

## Non-goals

- Converting between person notes and team notes: still never. A person note or folder only ever goes to a person's notes, and a team note or folder only to a team's notes.
- Mentioning a folder (person or team).
- Hiding expand/collapse indicators (the milestone and risk ▸ buttons): they show state, they are not actions.
- Mobile or responsive work beyond the existing narrow-window fold.

## Anti-goals (failure even if it "works")

- Any existing person note lost, reordered or moved into a folder when a round-1 file opens.
- Person notes and team notes behaving differently anywhere the user can see: menus, drag, keyboard, Undo, toasts, breadcrumb or hover path.
- A collapsed list leaving no way to see a note's backlinks or to create a note.
- Hiding a row action from keyboard users. Every hover-only button keeps its focus path (`ui-consistency`: "Anything with a hover-only affordance needs a focus path").
- Typing in a note re-rendering the side list and stealing the caret (round 1's anti-goal still holds).

## Approaches considered (picked in conversation)

Folders in person notes:

- **A — give person notes the shape of team notes (picked).** `PersonNote` gains `kind` and `parentId`. One set of tree helpers, one list renderer, one breadcrumb builder and one transfer path serve both. The user: "I want to reuse. The idea is not having different behaviour from similar things."
- B — keep the flat list and add a separate folder list per person. That means two collections to keep in step and a second copy of every tree rule. Rejected.
- C — store person notes inside the team's tree under a hidden folder per person. That mixes owners and needs special cases for person delete, `pnote` mentions and the no-conversion rule. Rejected.

## Decided by the user

- Every interpretation below was confirmed item by item ("I agreed with everything").
- Approach A, for reuse and identical behaviour.
- *Show in list* always selects and highlights the folder.
- The calendar and the notes list share one collapsed state per side. The default is open for both (the user: "for daily notes the initial and default should be open, so let's make notes default as open as well").
- Row actions are hidden until hover, app-wide. Before anything changed, the user asked for the list of affected places (below), and it was agreed.

## Design

### Data: schema 21, amended (no new schema)

```ts
// One node shape for both owners.
interface NoteNode {
  id: string; kind: 'folder' | 'note'; title: string
  parentId: string | null   // a folder id in the same owner's list, or null = top level
  order: number             // among siblings; folders and notes share one manual order
  body: string              // '' for folders
}
type PersonNote = NoteNode     // Person.notePages?: NoteNode[]
type TeamNoteNode = NoteNode   // Team.noteTree?: NoteNode[]
```

- Schema 21 has never shipped: `main` is on 20 and `dev` is not pushed. So this round **amends** schema 21 instead of adding 22 *(my call)*.
  - Migration 20→21 is unchanged in what it adds, an empty `notePages` and `noteTree`.
  - Files that round-1 dev builds wrote during the user's testing have `notePages` entries without `kind`/`parentId`. The validator accepts them, and a load-time normalization sets them to `kind: 'note'`, `parentId: null`, keeping `order`. Nothing moves.
  - Update the schema notes in `src/core/CLAUDE.md`.
- The damaged-tree rules from round 1 (an orphan or cyclic node is shown at top level, never dropped, never looping) apply to person notes too, through the same code.
- `doc-records.ts`: person notes stay inside the person record, as Main's body does. `noteTree` stays a per-node collection. Nothing changes here.

### One tree core (`core/notes.ts`)

- `teamTree`, `childrenOf`, `shownParent`, `nodePath`, `descendantIds`, `addTeamNode`, `placeTeamNode`, `removeTeamNode` and the display-order walk become owner-neutral. They take a `NoteNode[]` (or an owner adapter) and are not tied to `Team`.
- The team- and person-facing names become thin wrappers or are replaced. The builder picks which, but must not keep two implementations of any rule.
- Paths:
  - person: *Mei Chen › Folder › … › Note*;
  - team: *Folder › … › Note* (unchanged).
- `resolveNoteLoc` works the same for both: a ref to a missing note, or to a folder, falls back to Main / Team notes.

### Mentions

- `pnote` is unchanged and targets notes only, never folders. The hover path gains the folder chain (*Mei Chen › 1:1 prep › Q1*).
- Deleting a person folder unlinks every `pnote` inside it recursively, as a team folder does with `tnote`. Deleting a person still unlinks all their `pnote`s.
- @ picker: the Person notes group shows each note's path (person, then folders) muted, as Team notes rows do.

### Side list (`ui/notes-list.ts`): one tree for both

- **Person notes:**
  - Header: the collapse button, then *"<name>'s notes"*, *New folder* and *New note*, the same controls as team notes.
  - Rows: Main pinned first with its *1:1s* badge, then folders (▸/▾) and notes, indented.
  - Drag, keyboard, "New goes into the selected folder, else the open note's folder, else top level", folder delete with an Undo toast naming the count, and folder open/closed state all work exactly as in team notes.
- **Folder open/closed state:** `nav.collapsedNoteFolders` already holds node ids, and node ids are UUIDs. So person folders join the same list *(my call: no second nav field)*.
- **Folder menu** (context menu, Space, ⋯), for team and person folders alike: *New note here* and *New subfolder here* first, then the existing Rename / Duplicate / Copy to… / Move to… / Delete.
- **Backlinks chip:**
  - With the list open, it is rendered on the open note's row, between the title and the row's ⋯. On Main it is the person's chip (mentions of the person), as today. On Team notes it is `tnote:main`.
  - With the list collapsed, it is rendered in the collapsed strip under the expand button, mirroring `tt-daily-calendar-header`.
  - The person header and the team notes header no longer carry it.
  - It refreshes on the same triggers as today.
- **Click-to-keyboard:** a pointer-down anywhere in the list that is not on a button, the editor or a row puts focus on the list's tab-stop row (the open note's, or the last selected). Arrows then work at once. A click on a row already focuses that row.
- **Show in list** (`REVEAL_NOTE_FOLDER_EVENT`):
  - It opens the folder's ancestors only, not the folder itself.
  - It unfolds the list if it is collapsed, and scrolls to the folder.
  - It makes the folder the tab stop and focuses it, with the keyboard-selected highlight (`--selected`).
  - The open note keeps its own `aria-current` styling.
- **Spacing:** a clear gap between the collapse button and the heading (a spacing token, not a literal).
- **New note icon:** redraw `fileAdd` in `ui/icons.ts` on whole/half-pixel-aligned coordinates so it renders sharp at the button's size. The builder checks the sibling icons used in the list header (`folderAdd`, etc.) for the same problem.

### Collapse: one state per side, calendar and notes list (`nav.sideCollapsed`)

- **One nav field replaces two.** `nav.sideCollapsed: [boolean, boolean]`, indexed by pane slot, replaces `nav.calendarCollapsed` (shipped, schema 20) and `nav.notesListCollapsed` (round 1, unshipped). The field name is my call.
  - Migration 20→21 sets it to `[c, c]` from the file's `calendarCollapsed`, so no file's calendar changes on upgrade, and drops the old field.
  - A missing or malformed value reads as `[false, false]` (open).
  - A round-1 dev file carrying `notesListCollapsed: b` and no `sideCollapsed` reads as `[b, b]`.
  - Read defensively (hand-edited plain files). Update the nav notes in `src/core/CLAUDE.md` and the `NavState` doc comments.
- **One toggle.** `toggleSideColumn(store, paneIdx)` (name is my call) flips that slot through `updateNav` (never dirty). It replaces `toggleCalendar` and `toggleNotesList`. Whatever is mounted in that pane follows: the calendar column on daily notes, the side list on person or team notes. Collapsing the calendar on the left also leaves the left notes list collapsed later, and the reverse.
- The state belongs to the pane slot (left = 0, right = 1). It does not travel with the content when the sides swap. In single view, the visible pane's slot applies *(my call)*.
- **The narrow fold is measured per pane** (user, after the plan): a pane narrower than 560 px folds its own side column, so split view folds each side by its own width. Without `ResizeObserver` it falls back to the window rule below.
- **The narrow-window fold** (`responsive.ts`: `setDailyCalendarSpaceConstrained`, `setNotesListSpaceConstrained`) stays on top of the per-side preference, never instead of it, as today. Clicking the toggle while folded shows the column anyway, as today. The builder may merge the two constrained flags if that removes a duplicate.
- Creating while collapsed: the breadcrumb's folder menus offer *New note here*, and Alt+N (`NEW_ITEM_EVENT`) in a notes pane creates a note as the list's *New note* would. If the notes modules don't answer `NEW_ITEM_EVENT` yet, they now do (`ui-consistency`: "a module with items answers NEW_ITEM_EVENT"). So a collapsed list never blocks creation.

### Alt+C (`ui/app-hotkeys.ts`)

- Alt+C toggles the focused pane's side state when that pane shows daily notes (the calendar), person notes or team notes (the side list).
- Elsewhere it does nothing, as today.
- The date-picker's own Alt+C handling (`ui/date-picker.ts`, which closes the calendar from inside it) keeps working against the per-side state.
- The notes list's toggle tooltip names the shortcut, like `calendar_toggle_title`. Update the help text (`help_global_calendar_toggle` covers both).

### Breadcrumb (`ui/panes.ts`): navigate or create only

- **Person:** *Members › Mei Chen › folder › … › note ▾*.
  - The person step opens Main, as today.
  - Folder steps behave exactly like team folder steps.
  - Long paths fold their middle into `…`, as team paths do.
- **Folder step menu** (team and person): sub-folders (each opens its own contents in place), then notes, then *Show in list*, then ***New note here***, which creates in that folder (the name dialog first, as everywhere).
- **Last-step ▾:** only the notes at the open note's level, with the current one checked.
  - At top level this includes Main (person) or Team notes (team).
  - The ▾ shows no actions: no *+ New note*, Duplicate, Copy to…, Move to…, Rename or Delete.
  - *Round-1 change:* drop `noteMenuItems` and the *+ New note* item from `lastStepMenu`. `NEW_NOTE_EVENT`'s `parent: 'current'` path is replaced by a folder id. Remove anything left unused.
- On Main or Team notes (top level) the ▾ lists the top-level notes. There is no folder step, so the breadcrumb offers no *New note* there; the side list and Alt+N do.

### Duplicate, copy and move

The round-1 rules stand, extended to person folders:

- A person note or folder goes to the top level or to any folder of any person's notes, in any team.
- The destination picker groups by team, then person, then folders, mirroring the team picker's folder levels.
- Folders copy with their contents (re-id and rewire), and a folder cannot go into itself or its descendants.
- Mentions follow the card rule:
  - same team: mentions keep working;
  - another team: mentions are flattened, and a move unlinks every moved node id in the source team.
- A move gets the Undo toast, with the whole-team capture of both teams, and with `leavePanesShowing` first.
- No person ↔ team conversion.

### Fast switch and favorites

Person notes keep showing in the fast switch on a title match. The row title includes the folder path, so same-named notes in different folders are told apart. This also covers team notes: round 1 left identical labels there, ledgered as minor. Favorites are unchanged (`noteId` only).

### Row actions hidden until hover, app-wide

The rule in `.claude/skills/ui-consistency/SKILL.md` changes from "row actions rest faint (`opacity: .38`)" to "row actions are hidden (`opacity: 0`) and appear on row hover or focus (`--dur-fast` ease). Expand indicators that show state stay visible." `test/design-rules.test.ts` must enforce the new rule if it enforced the old one.

Changed (each keeps a focus path, `:focus` / `:focus-visible` revealing it):

| Element | Today | After |
|---|---|---|
| Notes list ⋯ (`.tt-notes-list-more-btn`) | faint .38 | hidden |
| Milestone row delete (`.tt-milestone-delete-btn`) | faint .38 | hidden |
| Risk row delete (`.tt-risk-delete-btn`) | faint .38 | hidden |
| Kanban column delete (`.tt-kanban-col-delete-btn`) | faint .38 | hidden; shown on column-header hover |
| Kanban drop-zone trash (`.tt-kanban-zone-trash`) | faint .38 | hidden; shown on zone hover |
| Risks "Clear closed" (`.tt-risks-clear-closed-btn`) | faint .38 | hidden; shown on closed-section hover |

Unchanged:
- Already hidden: team switcher pencil, org-chart ⋯, task card edit.
- State indicators stay visible: milestone and risk expand ▸; closed-risk reopen (.55) and expand (.8).

*Builder caution:* a hidden button inside a row whose hover area is not its parent (the kanban zone trash, Clear closed) needs a hover target chosen so it can still be discovered. Pick the nearest container the user is clearly pointing at, and note the choice in the CSS comment.

## Constraints

- All of round 1's constraints still apply:
  - zero runtime dependencies;
  - CSP;
  - i18n in both locales, fixed names never stored;
  - `ui-consistency` and `design-rules.test.ts`;
  - `undoStack.checkpoint()`;
  - `withDisposal` teardown;
  - scope rules (`{ teamId, sections: ['notes'] }` for body edits, `{ teamId }` for structure);
  - the editor is never rebuilt from a subscription;
  - Undo only for deletes and moves;
  - a matching `test/*.test.ts` per changed module.
- Concurrency and lifecycle reasoning stays in comments beside the code.
- Extend `e2e/multi-notes.spec.ts` to cover:
  - a person folder (create, nest a note, drag a note into it, delete the folder and Undo);
  - per-side collapse: collapsing the calendar on the left leaves the left notes list collapsed and the right one open, surviving a module switch and a reload;
  - Alt+C on a notes pane and on a daily pane;
  - a schema-20 file with `calendarCollapsed: true` opening with both sides collapsed;
  - *Show in list* focusing the folder;
  - the backlinks chip in both list states;
  - a round-1 file (flat `notePages` without `kind`) opening intact.
- The a11y e2e (axe) stays green: hidden row actions must not break it.
- Help (`help_*`) and README describe person folders, Alt+C on notes and the navigation-only breadcrumb.
- Commits: one local commit per task on `dev`, never pushed. The user decides.

## Left to the builder

- Exact shape of the owner-neutral tree API (array parameter vs adapter). It must be one implementation.
- The destination picker's layout for person folders.
- Exact placement and size of the backlinks chip on a row, within the row's existing height.
- Which element is the hover target for the kanban and risks section-level buttons.
- Icon coordinates.

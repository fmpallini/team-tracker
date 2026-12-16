# Changelog

All notable changes to Team Tracker are documented here, written for people using the app — not a commit log. Newest release first. Dates are release dates.

See [CLAUDE.md](CLAUDE.md#changelog) for how and when to update this file.

## [4.1.5] - 2026-12-16

### Changed
- The header's team switcher and the pane's module picker now share one look: the same pill and menu, with due counts and shortcuts on the right of every row.
- The current entry in those menus, the back/forward history and the note switcher is marked with the list's bar instead of a ✓.

### Fixed
- The dropdown arrows on a risk's chance, impact and plan, and on a task's assignee, sat off-centre, most visibly at small text sizes.

## [4.1.4] - 2026-12-12

### Added
- Password-protected files lock themselves after 4 hours without use, as the 🔒 button does. On by default; turn it off in Preferences → Security. Files saved by this version need 4.1.4 or later to open.

### Fixed
- The browser's copy of a password-protected file stored each picture under a name derived from its contents, which could reveal whether the document holds a known picture. Pictures are now filed like the rest of the encrypted copy.

## [4.1.3] - 2026-12-11

### Fixed
- List items copied from a note pasted back fused into one line, losing their numbers and task boxes; they now paste as a list.
- Copying part of a line as plain text broke it at every bold word, link or mention.
- Numbered lists pasted from Outlook came in nested under the first item, without their numbers.

## [4.1.2] - 2026-12-09

### Fixed
- Where the browser's permission prompt had crashed it, "Grant access…" could never restore writing the file. It now opens the save dialog: pick the same file and confirm replacing it.

## [4.1.1] - 2026-12-09

### Changed
- A visual polish pass: one consistent type scale, softer two-layer shadows (deeper in dark themes), selected text in the palette color, and a crossfade when you switch theme, palette, module or team.
- Tooltips follow the theme, show one at a time (the most specific), and also appear when you reach a button with the keyboard.
- The task window opens larger, with the notes taking the extra room, so it no longer has an expand button.
- Search ignores quotes around words and ranks matches at the start of a word first, so "ana" finds Ana before "semana".

### Fixed
- In Windows High Contrast mode, keyboard focus on rows and cards and the current item in lists were invisible.

## [4.1.0] - 2026-12-09

### Added
- Several notes per person and per team, in folders, listed beside the editor. The breadcrumb moves between them and creates new ones; the list renames, moves, duplicates and deletes.
- `@`-mention a note to link it, and see its backlinks in the list. Fast Switch finds notes, and notes and folders can be copied or moved to another person or team.
- `Alt+N` adds a note and `Alt+C` hides the notes list, as it does the calendar. Each side of a split keeps its own choice, and a narrow pane folds it on its own.

### Changed
- Row buttons (⋯, edit, delete) now appear when you hover a row or reach it with the keyboard, instead of resting faint.
- The sample file shows notes in folders and a note mention.

### Fixed
- Hiding the calendar with `Alt+C` while you were in it no longer loses keyboard focus.

## [4.0.2] - 2026-11-29

### Fixed
- The Edge crash detection added in 4.0.1 never kicked in: its record was lost in the crash. It now survives, so one crash switches Reopen last to the file picker.

## [4.0.1] - 2026-11-29

### Fixed
- Edge can crash when you answer its file-permission prompt from Reopen last. The app now notices on the next start and says so.
- After such a crash, Reopen last opens the file picker in the file's folder instead, until the browser's next version.

## [4.0.0] - 2026-11-27

### Changed
- The sample file linked from the README now shows the 1:1 flow: a member overdue for a 1:1 with open items to carry forward, checklists, and the current built-in templates.

### Fixed
- Search results no longer show checklist boxes (`[ ]`) or nested-list markers in their snippets.

## [3.9.9] - 2026-11-27

### Fixed
- Double-clicking a .tmv file opens it again instead of showing "An unexpected error": the app first asks you to confirm, so the browser can ask for access.
- Reopening a file that was moved, renamed or deleted says so instead of showing an unexpected error.

### Changed
- "Reopen this file automatically" now shows whenever Reopen last does, works for password-protected files too (it asks for the password), and says when the browser's "Allow on every visit" is needed.
- The diagnostic log link is gone from the start screen.

## [3.9.8] - 2026-11-27

### Changed
- The diagnostic log follows each step of opening a file onto the screen and tells a reload from a fresh launch.

## [3.9.7] - 2026-11-26

### Changed
- The diagnostic log now records when the app was last running and what was happening just before a crash.

## [3.9.6] - 2026-11-26

### Added
- A "Diagnostic log" link on the start screen saves a text file of the app's recent steps and errors (never your notes) to send when something goes wrong.

### Changed
- Ctrl+mouse wheel on the start screen changes the app's text size instead of zooming the browser, so an open file no longer starts out zoomed.

## [3.9.5] - 2026-11-26

### Changed
- Built-in templates leave a blank line under their title (existing files: Restore defaults), and New 1:1 puts a blank line on each side of its divider.
- Buttons at the top of each module now share one look: solid for the module's main "add" action, outlined for other commands, plain for Expand all.

## [3.9.4] - 2026-11-24

### Fixed
- Opening a file in the installed app could take 15 seconds or more on every open; it is quick again.

## [3.9.3] - 2026-11-24

### Added
- Smoother motion throughout: menus and pickers pop in, toasts fade out, and items slide into place when you reorder, move, delete or undo them.

### Changed
- In a narrow window the header keeps the team picker and due-date counters, with the save status shrinking to an icon to make room.
- A sidebar, split view or calendar hidden for lack of room now always keeps a button to bring it back, and split view hides only when the panes themselves are too narrow.

### Fixed
- Ctrl+F did nothing in a narrow window; search now opens from the header there too.
- The notes boxes in tasks, milestones and risks showed square bottom corners; they are rounded again.

## [3.9.2] - 2026-11-23

### Fixed
- Picking another file while one is still opening now opens the file you picked last; before, the earlier one could finish later and replace it.
- The "Opening …" line on the start screen is larger and easier to read.

## [3.9.1] - 2026-11-23

### Fixed
- Opening a file now shows "Opening …" under the start buttons, so a slow browser no longer looks like a hang.
- When the browser's storage is slow to answer, a file opens in half the time, and is no longer briefly read-only without saying so.

## [3.9.0] - 2026-11-23

### Changed
- The note editor's template, reference and copy buttons are now one More (⋯) menu, which also holds editor help.
- Print and Fullscreen left the toolbars: use Ctrl+P and F11, or run them from the fast switch (">"), which now lists every command with its shortcut.
- The split button shows whether one or two panes are open, and its tooltip says which pane a click opens or closes.
- Buttons now come in three consistent sizes: the header, a pane's toolbars, and the actions inside rows and cards.

### Fixed
- The focus ring on the header's due-dates button was cut off at its sides when the sidebar was collapsed.
- Going back to the org chart after opening a person from the fast switch, the due list, search or an @mention now selects that person instead of the top of the chart.
- The org chart now marks a person whose 1:1 is due soon or today (brass dot), not only overdue ones (red), so it shows who the module tab's dot is about.

## [3.8.1] - 2026-11-20

### Changed
- Person notes and New 1:1 now offer only Personal templates. The "Any" scope is renamed "Shared", and Weekly status is now Shared, so tasks, risks and milestones offer it too.
- Restore defaults now asks first, then replaces every template, your own included, with the default set in its default order, and sets New 1:1 to the 1:1 template.

## [3.8.0] - 2026-11-20

### Added
- New built-in templates: First 1:1, Career conversation and Retro / Incident.
- Meeting and Retro / Incident templates can now be inserted in risk, milestone and action-item notes too.

### Changed
- Built-in templates are lighter: a small title, bold labels over bullet lists, and follow-ups as checkboxes that New 1:1 carries forward. `{date}` now includes the weekday.
- Existing team files keep their templates. To get the new and updated ones, open Preferences → Templates and 1:1 → Restore defaults; templates you edited stay as they are.

## [3.7.4] - 2026-11-19

### Fixed
- Nested lists keep their indentation when you type "- " or press the bullet button on a sub-item, or join a line that has sub-items into the line above.
- Backspace on a new, empty checklist item deletes the line instead of first turning it into a bullet.

## [3.7.3] - 2026-11-19

### Fixed
- Notes now reopen exactly as edited: italic inside bold no longer turns into literal asterisks, and joining a heading into a line no longer makes it bold.
- Numbered lists renumber correctly after adding or deleting items, and typing "3. " starts a list at 3.
- Shift+Enter in a bullet, checklist item or heading starts a new line that stays in place after reopening.
- Typing "- " on a line that looked empty after a template or bold text now starts a bulleted list.

### Changed
- In a numbered list, only the first item's number is kept; the rest count up from it.

## [3.7.2] - 2026-11-18

### Fixed
- After a browser update, opening a file could silently do nothing until site data was cleared; it now carries on or says how to recover.
- The installed app's icons no longer show Content Security Policy errors in the browser console.

## [3.7.1] - 2026-11-16

### Changed
- 1:1 got its own tab in Help, and the "+ New 1:1" button is highlighted.
- The person page shows the last 1:1 and its recurrence on two lines.
- The org chart's overdue 1:1 dot sits inside the card's corner, the decorative corner fold is gone, and the ⋯ button moves to the bottom-right.
- In Preferences, the Templates tab is now "Templates and 1:1" and lists the templates first.

## [3.7.0] - 2026-11-15

### Added
- Checklists in notes: type `- [ ]` or `[]`, press Ctrl+Enter, or use the toolbar; click a box to tick it, and nested items check and uncheck as a tree.
- A "+ New 1:1" button (Alt+O) on each person's page starts a 1:1 note from a template and carries over the unfinished items from the last one.
- Set a 1:1 cadence per person: the page shows when the last 1:1 was, and overdue 1:1s appear in the due panel, on the org chart and in the fast switch.
- Module tabs and the module dropdown show a dot when that module has due items.
- Double-click the blank space below the risks or milestones list to add an item there.

### Changed
- The Editor tab of Help leads with formatting and lists the checklist syntax.

### Fixed
- Empty list items in notes can now be reached with the cursor.
- The page now declares its language (Português or English), so screen readers read it in the right voice and spellcheck uses the right dictionary.

## [3.6.4] - 2026-11-11

### Added
- Double-click the blank space of a task-board column to add a task there; right-click a team in the sidebar to edit or delete it.
- High contrast and Colorblind-safe palettes replace Blueprint and Desert (a saved Blueprint becomes Signal, Desert becomes Field Ledger).

### Changed
- Every palette and theme now has readable text and icons (AA contrast), and more controls have screen-reader names.
- The Editor tab of Help lists the key tables first and the prose sections last.

### Fixed
- Pasting plain text mid-list-item no longer splits the item; a space after bold text or an @-mention is no longer doubled; Alt+C closes date calendars again.
- Pictures added after a failed password change are kept when the file is next opened.

## [3.6.3] - 2026-11-07

### Added
- Alt+C shows or hides the calendar on Daily notes, and also opens the calendar on a date field.

### Changed
- Long team names in the sidebar shrink and wrap onto a third line before they are cut off with an ellipsis, so even longer names show in full.
- When the sidebar is too narrow for "Team Tracker", the header button shows "TT" instead of a cut-off name.
- F1 on General notes or a person's notes opens the Editor tab of Help; the day-navigation keys now live only on a Daily notes tab.

## [3.6.2] - 2026-11-07

### Changed
- The "file could not be written" dialog has shorter buttons in a clearer order, and when the browser has blocked file access it says where to unblock it.
- Phones, tablets and browsers that cannot write the file themselves (Firefox, Safari) are now pointed to Chrome, Edge or Brave on a desktop.

### Fixed
- "Reopen last" and opening a `.tmv` from the system did nothing when the browser had blocked file access; they now explain how to unblock it and to use Open file… instead.

## [3.6.1] - 2026-11-05

### Changed
- Help has a tab per module and opens on F1 (press again to close), on the tab of the focused pane. Module keys moved to F2–F8, with General notes before Daily notes and opening first for a new team.

### Fixed
- Dragging an action card, a risk or a person to the edge of the board, list or org chart now scrolls it, so you can reach items that were off screen.

## [3.6.0] - 2026-11-04

### Added
- Everything you can drag now moves by keyboard (Ctrl+arrows), and Ctrl+Z outside a text field takes back the last delete or move.
- Lists answer to Delete, Home, End and Page Up/Down. Alt+N adds an item, and Enter on a new one (Ctrl+Enter on a task) opens the next.
- The fast switch runs commands such as Settings, Help or Add risk: start with `>` to list them. Ctrl+Enter there and in search opens in the other pane.
- Date fields step with ↑/↓ and take `t` for today; Alt+↓ opens a calendar you can walk with the arrows.

### Changed
- Tab passes a list in one press, with the arrows moving between rows, and Esc leaves a note. The calendar no longer opens on its own.

### Fixed
- You keep your place after saving, deleting, closing a dialog or going back, and switching panes keeps your caret, undo history and open rows.

## [3.5.2] - 2026-11-04

### Added
- Reorder people among their siblings in the org charts: "Move earlier" / "Move later" in the person menu, or Ctrl+←/→.
- Preferences → About offers "Reload now" once an update is found; the editor help now lists undo and redo.

### Fixed
- The installed app (PWA) no longer logs content-security-policy errors for its icons.
- Form fields now carry names, clearing browser console warnings.

## [3.5.1] - 2026-11-04

### Fixed
- Ctrl+Z in the note editor is reliable: pasting a list, Tab indents, auto-formatting, cut and toolbar commands each undo in one step, and Redo brings them back.
- Undo keeps your place: the caret and scroll position no longer jump, and long code blocks stay as you left them.
- Typing `# ` under a line turned the line above into the heading instead of the new one.

## [3.5.0] - 2026-11-01

### Added
- Preferences → About can turn off the daily check for new versions (the app then makes no network request at all), or check right away with "Check now".

### Changed
- The app now refuses to run or load anything it did not ship with, a second line of defense for your decrypted notes.

### Fixed
- Opening a copy of a file (a backup, a sync "conflicted copy") opens it as a separate document, instead of overwriting it or mixing its changes with the original's.
- Undo after a delete is no longer lost by switching panes or modules.
- Closing the tab right after typing could lose the last edit; the browser now asks first.
- A failed password change no longer hides pictures added afterwards, a tab that handed over control can no longer overwrite the file, and Enter in search opens what you typed.

## [3.4.3] - 2026-10-30

### Added
- Daily notes calendar: a day that other notes, people, risks or items mention now shows a small folded corner; hover it for the count.

### Fixed
- Opening a reference whose module is already open in the other pane now selects the item there, and an action item hidden by the colour filter clears the filter first.
- A note that mentions itself no longer counts as one of its own references.

## [3.4.2] - 2026-10-29

### Changed
- Due-date counts: with the sidebar hidden, the clock now shows a count of the other teams' due items. Every due count is red while something is overdue and brass when everything is still ahead.

## [3.4.1] - 2026-10-27

### Fixed
- Preferences: a stray thin line no longer shows above "Interface" at the largest text size.

## [3.4.0] - 2026-10-26

### Added
- Module tabs: a wide pane shows its modules as a tab strip (icon and name, icons only on a medium pane, each with a tiny F-key hint) instead of the dropdown; narrow panes keep the dropdown. A person opens as a tab right after Stakeholders or Members.

### Changed
- Task cards: the due date is always right-aligned and shows a two-digit year, and the edit pencil moved next to the title, appearing only on hover.
- The team list's edit pencil no longer takes room from team names.

## [3.3.1] - 2026-10-25

### Changed
- Risks: the exposure total beside the matrix is labelled "Sum of all open risks exposure" with a count of open risks, the matrix legend has more room, and the chance, impact and plan pills and action columns are more compact so risk titles get more space.

## [3.3.0] - 2026-10-25

### Added
- Moving, copying or duplicating a task, risk or milestone to another team now says what happened, and a move has an Undo.
- People in the org chart can be reached from the keyboard: arrows walk the chart from the root, Enter opens the person's notes.
- The team's emoji shows beside its name in cross-team search and the Deadlines panel, and each entry in the back/forward history list shows its module icon.

### Changed
- Deleting a single person, task, risk or milestone no longer asks first; the Undo notice is the safety net. Bigger deletes still confirm, in red. Dialog buttons read Save instead of OK.
- The calendar, tasks, risks and milestones have a new look: month cards, a label band on tasks, and tinted side strips for risk exposure and milestone state.
- Cards, highlights, motion and spacing are consistent across the app, and reduced-motion stops every animation.
- Org chart cards are smaller: the four action icons moved into a ⋯ menu (also on right-click or Space) with open notes, edit, add report and delete.

### Fixed
- Deleting a task that had notes but no title from its dialog lost the notes with no Undo.

## [3.2.2] - 2026-10-23

### Changed
- The save indicator stays a plain "Saved"; hovering it shows the last and next file write and that your changes are safe in the browser cache.
- Preferences → Saving explains that the file is written at your chosen interval, that closing the file writes it now, and to close the file before clearing the browser cache.
- Closing the file is called "Close file" everywhere.

### Fixed
- The indicator's "next write" time could stay in the past after an automatic save that had nothing to write.

## [3.2.1] - 2026-10-22

### Changed
- The browser-storage note in Preferences now says plainly that changes survive closing the browser or a crash; only clearing site data before the next file write loses them.
- Fast switch headings and the daily notes "Today" button are a little larger.

### Fixed
- Emoji always show in color instead of occasionally appearing as flat black-and-white symbols.

## [3.2.0] - 2026-10-22

### Added
- Pictures in notes: paste a screenshot (also mixed with text), drag image files in, or use the new toolbar button. They are shrunk in your browser and stored encrypted inside the same `.tmv` file, up to 150 MB per file; Preferences → Data shows the usage.
- Data cleanup also removes pictures no note uses any more.

### Changed
- Why saving changed: browsers can only rewrite a file whole, so with pictures inside a `.tmv` every save meant rewriting all of it to disk. Your work now lives in the browser's own database, which stores only the note or item you edited, as you type.
- The `.tmv` file is written when you open it, when you close it with the lock button, and every hour (1–24 h in Settings). There is no manual save any more, and the save indicator's hover shows the last file write, the next one, and that closing the file writes it now.
- The `.bck` backup file is gone: keep the `.tmv` in a cloud-synced folder instead.
- Files saved by this version can't be opened by earlier releases.

## [3.1.1] - 2026-10-20

### Changed
- Search highlights now use your theme's accent color instead of yellow, and long links in search previews wrap instead of adding a horizontal scrollbar.

### Fixed
- The save indicator in the expanded action note is the same size as the main one and shows the backup status when backup is on.
- The help window's markdown examples and key names follow your language setting.
- Keyboard navigation in the action items board no longer leaves the search-result highlight on the previous card.

## [3.1.0] - 2026-10-18

### Changed
- Pasting is more faithful: text from Word, VS Code, Wikipedia, Outlook, Sheets and Slack keeps its lines, lists and tables, and big plain-text pastes no longer freeze the app.
- Literal characters such as `*` or `_` that you paste or type no longer turn into formatting after you save and reopen.

### Fixed
- A tab that can't save (read-only) now truly locks editing, shortcuts, date pickers and export instead of accepting input it can't keep.
- A save no longer loses track of edits made while it was running, and the save indicator and error toasts clear correctly afterwards.
- Due-date pills, the daily calendar and the milestones timeline update when the day changes while the app stays open.
- Search highlights line up for accented and Korean text; general notes show renamed people and items under their new name.

## [3.0.1] - 2026-10-15

### Changed
- Every dialog now closes when you click outside it, like Esc.
- One set of drawn icons everywhere (fast switch, search, menus, start screen), tinted task lanes, due-date pills on cards, and empty panes that offer their add button.
- Risks: chance, impact and plan are colored pills with a matching dropdown, and the exposure numbers are redrawn.
- Milestone timeline labels are larger and no longer cut off, with a Today tag.
- Notes in expanded risks and milestones show their toolbar only while editing; clicking an @mention still opens it.

### Fixed
- The "↩ N" references popover no longer shows a mention's raw internal id when it sits at the edge of the preview.

## [3.0.0] - 2026-10-14

### Added
- Start screen now says plainly that the app is free, open source and auditable, and works 100% offline in the browser, the downloaded HTML or the installed app — with shorter text overall.
- Milestones get a round done toggle with "N of M done" progress, and risks a clearer Close/Reopen with undo. Both now need a title.

### Changed
- Fresh look: icons colored by meaning, tinted buttons with icons, consistent corners and shadows, empty panes with an icon, and dialogs that ease in.
- Template placeholders are now English (`{date}` `{time}` `{person}` `{team}`), documented in Help; existing templates convert automatically. Older versions can't open files saved by this one.

### Fixed
- Text on primary buttons was hard to read in dark themes; "~5 min and ~10 min" or "2 * 3 * 4" no longer turns into formatting, and a `[text](target)` that isn't a link keeps its brackets.
- Safer saving: the "File changed externally" dialog, "Take control" between tabs, deleting untitled items, teams import and backup setup no longer lose edits or fail silently.

## [2.17.0] - 2026-10-13

### Added
- Search now finds people by name and role, not only by what is written in their notes.

### Changed
- Search stays fast while you type notes: an edit no longer makes it re-read the whole team.

### Fixed
- "Save as…" after a failed save no longer lets the new file overwrite the original's backup; automatic backup is turned off for the new file until you pick a new backup file.
- Cancelling the password prompt when creating a file no longer makes "reopen last" report an empty file as corrupt.
- Saving now refuses a document the app could not reopen, keeping your edits in memory instead of writing an unreadable file.

## [2.16.0] - 2026-10-12

### Changed
- Navigating (switching panes, going back/forward, switching teams) is lighter: the sidebar no longer redraws its whole team list and search no longer rebuilds its index each time.

### Fixed
- The installed app could keep showing the previous version after an update when the update was fetched shortly after a previous load.

## [2.15.0] - 2026-10-09

### Added
- In Portuguese, `@` date references now also accept "terça próxima", "terça seguinte" and "seguinte terça" (any weekday) for the next occurrence.

## [2.14.0] - 2026-10-08

### Added
- Three new color palettes: Graphite (neutral grey), Rose (blush pink) and Citrus (pale lemon), 12 in total.
- Two new fonts: Segoe (clean humanist sans) and Legible (wide, easy-to-read Verdana style).

### Changed
- Action-item tag colors are easier to tell apart in every palette, most of all Blueprint, Desert, Forest and Synthwave.
- Long team names in the sidebar wrap to two lines, and the selected team is marked by a stronger highlight instead of bold.

### Fixed
- Preferences showed small grey smudges at the top and bottom of the scrollbar area on tabs that don't scroll.
- Cancelling the delete confirmation on an action item now returns to the open card.

## [2.13.0] - 2026-10-08

### Changed
- Buttons across the app now use drawn icons instead of emoji and text symbols, matching the search magnifier. They follow the button's color and look the same on every system.
- The expand caret on closed risks is easier to see.

## [2.12.1] - 2026-10-07

### Changed
- With the sidebar open, the sidebar toggle, the "Team Tracker ▾" button and the search magnifier now fill exactly the width of the sidebar, with the magnifier at its right edge. The "Team Tracker" button stretches to use the space the two square buttons leave, and its text is slightly smaller so it fits. The search field still opens to the right when you click it.
- With the sidebar closed, the magnifier sits right next to the "Team Tracker" button, which shrinks back to its label.

## [2.12.0] - 2026-10-07

### Changed
- The header's search box now rests as a small magnifier button, like the buttons beside it. Click it, or press / , Ctrl+F or Ctrl+Shift+F, and it opens to the full search field. It folds back to the magnifier when you click away with nothing typed; if there's a query in it, it stays open until you clear it with ×. Hovering the magnifier shows the shortcuts.
- The app-name button ("Team Tracker ▾", which opens the fast switch) is now only as wide as its label. With the sidebar open, the search keeps its place above the edge of the sidebar; with the sidebar closed, the search sits right next to the app name.

## [2.11.1] - 2026-10-07

### Fixed
- Installed app (the window with the system title bar buttons drawn over it): the header no longer overlaps itself when the window is narrowed. The search box, the install button and the save status could run into each other at widths around 840–980 px, because the space taken by the window's minimize/maximize/close buttons wasn't counted. The header now switches to its compact form at the right width.
- Installed app: the "Reload now" button of the update banner could be hard to click — hovering and clicking worked or not depending on the direction the pointer came from. The banner sat partly over the draggable title-bar area; it now sits fully below the header.
- With the sidebar collapsed, the team indicator in the header is no longer squeezed into a sliver showing only an arrow and half a letter. When there isn't room for it to be readable, it is hidden.

## [2.11.0] - 2026-10-07

### Changed
- The fast switch (Ctrl+Shift+K, or click the app name) now searches every team, not only the one you're on. Results come in sections: your favorites, items that are overdue or due soon, the current team's modules, people and cards, and — as soon as you type — everything in your other teams. Picking a row from another team switches to that team first.
- Rows from other teams, favorites and due items show the team's emoji and name. Typing a team's name together with a word (for example "alpha risks") narrows the list to that team.
- The list shows at most 20 rows. Each section keeps its own share, and a section that was cut short shows how many matches it has (for example "10 of 31").
- Overdue and due-soon items now appear as rows in the fast switch itself, instead of one "Due" entry that opened the due list.
- Favorites are used from the fast switch: they are its first section, and a ✕ at the end of a favorite's row removes it. The ☆ in each pane's title bar still adds or removes a favorite.
- The ★ button in the header and its Ctrl+Alt+F shortcut are gone; your saved favorites are untouched — open the fast switch to use them.

## [2.10.0] - 2026-10-06

### Added
- Favorites: every pane now has a ☆ next to the print and split buttons. Click it to star that spot — a team's Daily notes for a given day, a person's notes, the member or stakeholder lists, Tasks, Milestones, Risks or General notes — and click again to remove it.
- A ★ button in the header opens your favorites from any team. Pick one to jump to that team and open it in the pane you're working in. Press Ctrl+Alt+F to open the same list from the keyboard, move with ↑/↓ and Enter, or press 1–9 to jump straight to an entry. The list follows the text-size setting, and long names are cut short with "…" instead of wrapping.
- In a window narrow enough that the header switches to its compact form, the ★ button is hidden, but Ctrl+Alt+F still opens your favorites.
- Typing `@` followed by a phrase like "next tuesday" or "last friday" now offers that day as a reference — the nearest such weekday after (or before) today. In Portuguese, "terça que vem", "próxima terça" and "terça passada" work the same way. A bare `@` behaves as before.

### Changed
- The header's buttons are regrouped: the ★ favorites button now sits right after the search box, next to the other navigation controls, and on the right the save status comes first, then the view and help buttons, then settings and close file. Every header button, the search box and the app name share one height; action buttons are square, and only status chips (save, team, due) stay rounded. The app name also gets a small ▾ to hint that it opens the fast switch.
- In the team switcher, the team you're on is now marked with a ✓ instead of a colored bar along its left edge, matching the pane history menu.
- Person notes: the header above the notes is now a single line showing the person's role and group. Their name is no longer repeated there, since the pane's title bar already shows it. The edit and "show in org chart" buttons stay at the right of that line, and the header no longer has a background panel of its own.
- Clean up data (Preferences → Data) now also removes favorites that no longer lead anywhere: ones for a deleted team or person, and Daily notes favorites for days older than the number of days you choose. The confirmation shows how many.
- The header now switches to its compact form a little sooner: at a window width of 840 px instead of 820 px at the default text size, and proportionally wider at larger text sizes. In a window in that narrow band, the search box and the app name are now hidden.

### Fixed
- In Tasks, the bottom line under the Done/Cancelled column's title sat higher than under the other columns. It now lines up with them.

## [2.9.5] - 2026-10-01

### Fixed
- In a window too narrow for two panes, opening a module that the hidden second pane was showing told you it was "already open in the other pane" and moved focus to a pane you couldn't see, so nothing seemed to happen. It now opens in the pane you can see.
- Narrowing the window while working in the second pane now keeps that pane's module on screen, and widening the window puts both panes back as they were.
- While the second pane is hidden by a narrow window, Alt+→ and Alt+↓ no longer move focus to it or swap it in, and switching teams no longer focuses it. The same goes for Alt+→ when the view is split into a single pane by hand: it no longer focuses the pane you can't see.

## [2.9.4] - 2026-09-30

### Added
- In the org chart (Members and Stakeholders), a chart wider than the pane now scrolls sideways with the plain mouse wheel when there is nothing to scroll vertically, the same way the Tasks board does. Once you reach the end, the wheel carries on as usual.
- The milestone timeline scrolls sideways with the mouse wheel too, and keeps its place when you edit a milestone.

### Changed
- The milestone timeline is no longer shrunk to fit the pane. A timeline with many or closely spaced milestones used to be squeezed until its dates and titles were unreadable; it now keeps a readable size and scrolls instead.
- The text on the milestone timeline and on the Risks chart now follows the text-size setting.
- The due and overdue list and the fast switch (Ctrl+Shift+K) are now as wide as the Preferences window. Each item takes one line, with a long title cut short and its full text shown when you hover it, so the rows line up and have the same height, even at the largest text size.
- In a narrow window, the header's compact form now keeps the save-status pill (shortened with "…" if it has to be) next to the lock and settings buttons, so you can still see whether your work is saved. The install button is hidden there instead.
- With the sidebar collapsed and a long team name, the name in the header is now shortened with "…" a little sooner so that the search box keeps a usable width.

### Fixed
- At the larger text sizes, in a narrow window, the header's buttons and search box overlapped each other. The header now falls back to its compact form (just the lock and settings buttons) at a wider window the larger the text size is, and switches as soon as you change the size.
- At the larger text sizes, the module menu at the top of a pane (Daily notes, General notes, Tasks…) broke some of its entries onto two lines.
- At the larger text sizes, Tasks cards were squashed when a column had many cards, cutting off their date, assignee and tag. The column now scrolls instead.
- At the larger text sizes, with the sidebar collapsed and a long team name, the search box shrank to a bare icon.
- In Risks, at the larger text sizes in a split view, a risk's delete button could be drawn outside the row's border.
- In the org chart, when the chart was wider than the pane, its left part could not be scrolled into view.

## [2.9.3] - 2026-09-29

### Changed
- Pane history no longer lists days that have no note. Once you move on from an empty day, it drops out of that pane's history, so ◀ / ▶ and the history list only take you to days that have something in them. The day you're currently on always stays.
- In the global help window, the command for opening the app in a window without the browser's address bar now already contains the real path of this file and the right launcher for your browser and system (Chrome or Edge on Windows, macOS and Linux), so you can copy and paste it as is. Hover the command to reveal a copy button. The launcher name is a best guess from your browser (a page can't see the real executable), and the window now says so. Before, it showed a placeholder path you had to edit by hand.
- The two help windows (editor help and global help) are now as wide as the Preferences window, so the shortcut tables and the app-window command are easier to read.
- In the editor help window, the descriptions in the keyboard shortcuts table and the Markdown syntax table now line up in one column instead of starting at different places.

### Fixed
- Renaming a member or stakeholder now updates the title of a pane showing that person right away, even when the rename is done from the other pane. Before, the title kept the old name until you navigated somewhere else.
- In Risks, dragging a dot on the chart while you were editing a follow-up note moved the dot but left its label, the risk's exposure and the total out of date until you left the note. They now update immediately, and your note keeps its cursor.
- In the global help window, the "Window without browser UI" command box was squashed into an unreadable sliver. It now shows the full command.

## [2.9.2] - 2026-09-29

### Fixed
- In the installed app, the window's title bar was the exact same color as the app header, so it was hard to see where the title bar ended and the app began. The title bar now has its own slightly different shade in every theme and palette.

## [2.9.1] - 2026-09-29

### Added
- In the installed app, `.tmv` files now show the Team Tracker icon in your file manager instead of a generic one.
- **Pane history list:** right-click, or press and hold, the ◀ / ▶ button of a pane to see that pane's recent history for the current team and jump straight to any entry. The current one is ticked.
- A **⏭ button** appears next to ▶ while a pane is behind its newest entry, to jump back to the latest one in a click (same as Alt+Shift+↑).
- The **mouse side buttons** (back / forward) now step through the focused pane's history, like Alt+Shift+← / →.
- The pane's module menu now ticks the module currently open, and can be driven from the keyboard: **Home** / **End**, a **letter** to jump to the next module starting with it, and **1–7** to open that module directly.

### Changed
- The pane ◀ / ▶ buttons' tooltips now name where they will take you and show their keyboard shortcut, and they are easier to tell apart from an active button when there is nowhere to go. The modules button's tooltip mentions the F1–F7 shortcuts.
- The Preferences window is reorganized. General is now split into **Interface** (language, theme, palette, font, text size) and **Behavior** (open references in the secondary pane, daily-note edge scroll, due-date warning). The **Ctrl+mouse wheel adjusts text size** option now sits right under Text size instead of several settings further down.
- The **Backup** tab is now **Saving & backup** and also holds the auto-save interval, which used to be in General. The **Tags** tab is gone: "Apply tags across teams" now lives in the **Data** tab, above the data cleanup.
- Preferences has a clearer look: settings are grouped under headings, and labels, options and hints use one consistent set of text sizes. The window now also grows with your text size setting, so options no longer wrap in the largest size.
- Preferences tabs work with the keyboard and screen readers: use the arrow keys, Home and End to move between tabs, then Enter to open one.
- Scrolling in Preferences is steadier. The content no longer shifts sideways when you switch between a tab that scrolls and one that doesn't, switching tabs starts at the top, and toggling backup no longer jumps you back to the top of the tab.
- In the installed app, the window's title bar now matches your chosen theme and color palette. Before, it stayed the default light blue even with a dark theme or a different palette.
- The installed app now asks the browser to keep its saved data (the remembered last file and the backup link) even when the disk is nearly full, so "open last file" and automatic backup are less likely to be lost.

### Fixed
- Launching the installed app while offline from a link with extra parts on the end (for example `?something`) failed to load. It now opens the app like any other launch.
- Pane back / forward (◀ / ▶, **Alt+Shift+←** / **→** / **↑**) could step onto a different team's entry left over from switching teams, and stepping could land on the spot you were already on. History now only ever moves within the current team, and skips repeats.
- Going back in a team's pane and then opening something new no longer wipes the other teams' history in that pane, so switching back to another team still reopens the module you last had there.

## [2.9.0] - 2026-09-28

### Changed
- Opening a file is faster, most noticeably for large files. Each open used to decrypt and read the whole file twice.

### Fixed
- Closing a file (🔒 or **Ctrl+Alt+L**) no longer throws away changes whose last save failed. Before, if that save failed (the file was locked by another program, the disk was full, or the file had been changed elsewhere), the app went back to the start screen anyway and the changes were lost, even though a notice still said your data was safe in memory. The file now stays open. If the "file changed externally" prompt is showing, resolve it there; otherwise you're asked whether to keep the file open or close it without saving. Opening another file while one is open works the same way.
- When a file is open read-only because another tab is editing it, notes can no longer be typed into. Before, typing appeared on screen but was never saved. Just looking around a read-only tab also no longer marks the file as unsaved, so closing it no longer asks "Leave site?" about changes it could never save.
- **Take control** in a read-only tab now picks up whatever the other tab saved before handing over. Before, it kept showing its own older copy, and its first save hit the "file changed externally" prompt, where choosing to overwrite erased the other tab's work.
- Two different files with the same name, such as a `team.tmv` in two different folders, can now be open in separate tabs at the same time. Before, whichever you opened second became read-only, as if it were the same file.
- In Risks and Milestones, clicking from one expanded follow-up into another now keeps your cursor where you clicked. Before, the list redrew as you left the first one, so the cursor was lost and what you typed next went nowhere.
- When saving kept failing, a new "Failed to save" notice piled up on every automatic retry, and they stayed on screen even after a later save worked. There is now a single notice, and it goes away once a save succeeds.

## [2.8.3] - 2026-09-25

### Changed
- In Settings → Backup, the backup frequency (daily/hourly) is now greyed out until automatic backup is turned on, instead of looking selectable with no backup set up. It also now looks greyed out when backup isn't available at all (a browser without direct file access, or a file not yet saved to disk). It couldn't be changed there before either, but it looked the same as an active choice.

### Fixed
- A file opened read-only because it's already open in another tab can now be closed with the 🔒 button or **Ctrl+Alt+L**, returning to the start screen. Previously both did nothing, leaving no way out short of closing the tab. Closing a read-only file never saves, so it can't overwrite changes made in the tab that has it open for editing.
- When changing your password also failed to update the backup file, the save indicator showed a generic "backup write failed" notice instead of the "backup password out of date" one. The generic notice has no action for that problem, so the backup kept its old password with no one-click way to update it. It now shows the right notice, and clicking it updates the backup's password.

## [2.8.2] - 2026-09-14

### Added
- **Undo for deletions.** Deleting a task, a milestone, a risk, a person, a board column, or a whole team now shows a notice with an **Undo** button for ten seconds. One click puts the document back exactly as it was — including the `@`-mentions of the deleted item elsewhere in your notes, which a delete flattens to plain text and which used to stay flattened even if you recreated the item by hand. Undoing a person's deletion also returns whoever reported to them to their original place in the org chart, and undoing a team's puts it back in its original position in the sidebar, still selected, with both panes' history intact. The offer disappears the moment you make any other change, and it doesn't survive reloading or closing the file.
- A closed risk can now be deleted (with the same confirmation and undo as an open one) and right-clicked for the same duplicate/copy/move menu, instead of only being reopenable. The closed-risks section also gains a "delete all" button to clear every closed risk in one action, with a single undo covering the whole batch.
- Notices that carry an action now stay on screen for ten seconds instead of four, so there's time to notice a mistake and act on it.
- When your file has been changed by something else while you had it open, the conflict prompt now offers a third option alongside reloading and overwriting: **save your copy as a new file**. It writes what you have in front of you to a new file you pick, leaves the file on disk untouched, and moves you onto the copy — so you no longer have to choose between losing your edits and losing whatever the other change was. Automatic backup is switched off on the copy, so it doesn't start writing over the original's backup.

### Changed
- The daily-notes calendar's milestone and action-item icons now show status, not just names, on hover — and flip to a "done" look (🏁 / ✅) once every item they represent on that day is finished (or cancelled), instead of always showing the same icon regardless of progress.
- Data cleanup (Settings → Data) now states in a highlighted block, right in its confirmation, that it offers no undo. It's deliberately a permanent purge, and that's easy to misread now that individual deletes can be undone.
- Deleting a template (Settings → Templates) likewise warns that it can't be brought back, and its confirm button is now styled as a destructive action like every other delete in the app.

### Fixed
- Deleting a person, task, milestone, or risk that was `@`-mentioned in a daily note or person's notes left the mention looking like a live, clickable link in any other pane that had that note open, until the note was reopened. It now flattens to plain text immediately, matching what already happened in the pane doing the deleting; undoing the delete relinks it back to a live mention there too.
- A `.tmv` file whose contents are structurally broken — a missing or wrong-typed field, whatever the cause — is now refused when you open it, naming the exact field that's wrong, instead of loading into an app that half works and may write the damage back out on the next save.

## [2.8.1] - 2026-09-12

### Added
- Backup problems no longer look identical to primary-file problems: a lapsed backup permission, a failed backup write, or a stale backup password each get their own colored badge and message on the save indicator and in the Backup preferences tab, naming exactly which file needs attention. Clicking the badge grants access again or updates a stale backup password; a failed write can be retried from the Backup preferences tab. Either way, the notice clears itself once the problem's actually fixed.
- The save indicator now shows at a glance whether automatic backup is turned on, as a small marker next to the usual Saved/Unsaved status — tinted to match backup's own health, and naming whether it's set to daily or hourly, so a backup problem stays visible even while your primary file is saving just fine.
- Opening a file saved by an older app version now snapshots the original file to your backup before any edits, in case the update introduces a problem.

## [2.8.0] - 2026-09-10

### Added
- Holding **Ctrl** and turning the mouse wheel now steps the app's text size through its five sizes, instead of the browser's page zoom. A brief on-screen note shows the new size as you go. This can be switched off in Settings → General ("Ctrl+mouse wheel adjusts text size"), which returns the gesture to the browser's normal zoom.
- A new risk's follow-up notes now start with a "Created on …" line linking to that day's daily note. Risks have no date of their own, so this keeps a record of when each one was raised.

### Changed
- The daily-note edge-scroll gesture — pushing a note past its top or bottom edge to jump to the nearest day that has a note — can now be turned off in Settings → General. The **Alt+,** and **Alt+.** shortcuts for the same jump are unaffected.
- On a very narrow window the daily-note calendar now folds away on its own — after the team list and the second pane — and comes back when the window widens. A calendar you collapsed yourself stays collapsed.
- Data cleanup (Settings → Data) now only removes a completed milestone once its date is older than the chosen number of days, matching how it already treats daily notes — a milestone you just finished is no longer swept away. Done/cancelled tasks and closed risks are still removed regardless of age.
- Double-clicking anywhere on a risk or milestone row (open or closed) now opens or closes its follow-up notes, not just the small caret.

### Fixed
- At the larger text sizes, an action-item card's detail line (due date, assignee, tag, reference count) was clipped at the card edge and the tag could break across lines mid-word. Board columns now widen with the chosen text size, and the detail line wraps to a second line instead of being cut off.
- The date-picker calendar could open partly below the screen — and be unreachable — when its field sat low in a tall dialog or at a large text size. It now flips above the field when there isn't room below, and never spills past the window edge.
- A closed risk could be found by search or the command switcher but jumping to it landed on nothing usable — the closed section stayed collapsed and the follow-up text that matched wasn't shown. Jumping now opens the closed section and reveals that risk's follow-up read-only (the risk stays closed until you reopen it).
- On a narrow window the Preferences dialog's tab row could run off the edge, leaving tabs like About unreachable. The tabs now wrap to a second row.
- Risks and milestones could be left without a name, unlike action items. A blank new risk or milestone is now dropped once you click away from it, the same way an unnamed action-item card is; one that already has other content is kept but flagged until you name it, and a risk can't be closed — nor a milestone marked done — while it has no name.

## [2.7.7] - 2026-09-08

### Added
- In a daily note, scrolling past the top or bottom edge now jumps to the nearest earlier or later day that actually has a note. The note rubber-bands against the edge as you push, and an accent border builds up as you go; a light nudge just springs back, so only a deliberate push moves you. Empty days in between are skipped.
- New shortcuts **Alt+,** and **Alt+.** jump to the previous or next day that has a note, skipping empty days — the keyboard equivalent of the edge-scroll gesture. The existing **Alt+[** / **Alt+]** still step one calendar day at a time.
- When you land on a day via the edge-scroll gesture or Alt+, / Alt+. — where the day you end up on isn't obvious — the date in the pane's title bar briefly flashes. Picking a date on the calendar or stepping one day with Alt+[ / Alt+] doesn't flash, since you already know where you're going.

## [2.7.6] - 2026-09-07

### Fixed
- Pasting formatted content copied from Google Docs no longer loses its structure. A paste that included a heading and a bullet list used to collapse into a single run-on line, keeping only links and underlines; headings, lists, nesting, and per-item bold/italic now come through.
- Pasting a bullet or numbered list more than four levels deep (from another app that allows deeper nesting) no longer scrambles the indentation and numbering. Levels beyond the fourth are flattened onto the fourth level with clean, sequential numbers.
- Pasting a multi-part note (heading plus list plus paragraph) onto an empty line no longer collapses everything into one line the next time the file is saved and reopened.
- Copying from a note with Ctrl+C (or Ctrl+X) and pasting into another app such as Word or Google Docs no longer carries the note's background colour along with the text. It now matches what the toolbar's "Copy → formatted" option already produced.

## [2.7.5] - 2026-09-06

### Changed
- Search is faster and uses far less memory on large files. On a file with around 18 MB of notes, what search keeps in memory dropped from 51 MB to 23 MB, and typing in the search box now narrows the results you already have instead of re-reading the whole file on every keystroke. Files written in Portuguese gained the most: accented text used to be stored at twice the size of unaccented text.
- Typing no longer gets slower the more note editors are open on screen. With many risk or milestone follow-ups expanded, every keystroke — even in a completely different pane — was redoing code-block highlighting for every open editor.
- Switching the theme no longer tears down and rebuilds every open pane.
- Scrolling inside a note editor is smoother.

## [2.7.4] - 2026-09-03

### Added
- Fenced code blocks in notes are now lightly syntax-highlighted. Comments, quoted strings, numbers, and common keywords (`if`, `return`, `function`, `const`, and the like) get their own colour, drawn from the current palette. It's language-agnostic — there's no language to pick and none is guessed — so it's a readability aid, not a full highlighter. The colouring steps aside to plain text while your cursor is inside a block and returns when you move out, and it never changes what's saved to the file. The browser's spell-check squiggles and touch-keyboard autocorrect are also turned off inside code blocks.

### Changed
- The "Create file" dialog is clearer about its two options. The "saved as plain text, no encryption" disclaimer used to sit above the password fields, where it read as a warning about the whole dialog, and the "Use without password" button was wedged between Cancel and OK. Now Cancel and OK stand alone as the normal encrypted-file flow, and the password-less option — button plus its disclaimer — sits in its own section below them. The button now reads "Create without password", the disclaimer spells out the trade-off (the file opens with no prompt, but anyone with the file — and cloud-backup scanners — can read it), and its text is smaller and less heavy.

## [2.7.3] - 2026-09-02

### Changed
- Navigation shortcuts now work while an action-item card is open instead of doing nothing: the command palette (Ctrl+Shift+K), team switch (Alt+1‑9 or the sidebar), pane-module jump (F1‑F7), the pane focus/split/swap and history shortcuts (Alt+arrows), and closing the file (Ctrl+Alt+L). The card closes first, keeping everything you'd entered — including notes still being typed. Clicking an `@` reference inside a card's notes does the same when it opens in the same pane (with "open references in the secondary pane" on, the card stays put). A card with notes/assignee/etc. but no name still can't be dismissed this way — you're returned to it to fill in the name, same as pressing Escape.
- Preferences → Backup no longer shows a "Next backup" time. Backups don't run on a background timer — they're written when you save your file, at most once per the interval you pick. After restarting your computer with nothing edited since, that field just showed a time stuck hours in the past for a backup that was never actually scheduled. The tab now says backups happen on save.

### Fixed
- While editing an action-item card (or any dialog), pressing Escape to dismiss something opened on top of it — the editor help window, the `@`-mention list, the emoji or template picker, a right-click menu, or a confirmation prompt — also closed the card dialog underneath. Escape now closes just the topmost thing, one press at a time.

## [2.7.2] - 2026-09-01

### Changed
- Scrollbars across the app — the sidebar, panes, note editors, and dialog bodies — now take on the current color palette's accent tint instead of the plain grey operating-system scrollbar.

### Fixed
- In Preferences → Data, when the tab had enough content to scroll, the "Clear data" button at the bottom was jammed right against the scrollbar with no space around it. It now keeps a small margin from the scrollbar and the panel's bottom edge.

## [2.7.1] - 2026-08-31

### Added
- The link dialog now has a "Remove link" button when you open it on an existing link (Ctrl+K, or the 🔗 button with the cursor inside a link). It strips the link but keeps its text, and leaves the cursor right after it.

### Fixed
- Confirming the link dialog with Enter could split off a stray empty line and leave the cursor sitting on it, instead of just after the link you created.
- Starting a code block inside a blockquote — with Ctrl+Shift+E / Ctrl+Shift+6 or the { } toolbar button — made a code block that turned back into plain quoted text with literal ``` fences the next time the file was opened. Those two now do nothing inside a blockquote, matching what typing ``` already did.
- In a code block collapsed to its preview, the "+N more lines" count and the text copied by its copy button could disagree with the block's actual contents after certain edits.

## [2.7.0] - 2026-08-29

### Fixed
- When only the daily backup file's write permission had lapsed (the primary file was still saving fine), clicking "Grant access…" re-granted it but didn't actually write the backup — the backup stayed out of date until the next scheduled backup, up to a day later. It now writes the backup immediately once you re-grant access.
- After typing `**bold**`, `*italic*`, or `~~strike~~` to auto-format a word, the cursor stayed stuck inside the formatting: whatever you typed next was still bold/italic, and pressing Enter carried the formatting onto the new line. The cursor now lands cleanly after the formatted word.
- Applying a heading (H1/H2/H3, by shortcut, toolbar button, or typing `# `) to a bullet or numbered list item did nothing useful: on a nested item it split the list and jumped the cursor to another line, on a top-level item it flattened the whole list to plain text on the next save, and either way the heading was gone after reopening the file. A list item can't also be a heading, so headings now simply don't apply on a list line — take the line out of the list first (Shift+Tab) if you want it to be a heading.

### Added
- Rich-text notes now support blockquotes (`> text`) and external links (`[text](url)`), each with a toolbar button. The link button (or Ctrl+K) opens a dialog with **Link text** and **Link address** fields: it pre-fills the text from your selection, or — when the cursor is already inside a link — pre-fills both fields so you can edit that link in place. If you type an address with no scheme (`google.com`, `www.google.com`) it's saved as `https://…`. The address is checked when you confirm; a blank or unsupported one (only `http`, `https`, and `mailto` are allowed) shows an error and keeps the dialog open instead of silently doing nothing. Hovering a link shows its destination URL in a tooltip, plus how to open it (Ctrl/Cmd- or middle-click) and edit it (Ctrl+K). To open a link, Ctrl/Cmd-click (or middle-click) it — it opens in a new tab; a plain click just puts the cursor in the link so you can edit it.
- A toolbar button for inserting a horizontal divider line (previously only possible by typing `---`).
- Blockquotes: type `> ` at the start of a line to begin one; pressing Enter keeps the quote going on the next line with the bar unbroken, and Enter on an empty line ends the quote and drops you back into a normal paragraph. The quote shortcut (or the ❝ button) with the cursor already inside a quote now removes it. Headings, lists, and dividers don't apply inside a quote (they can't be saved there).
- Code blocks: at the start of a line, type ```` ``` ```` followed by a space, or ```` ``` ```` then Enter, to begin a fenced code block (or use the new **{ }** toolbar button / Ctrl+Shift+E). Everything inside is kept as literal, monospaced text — Enter adds a plain line break, and Enter on an empty last line ends the block. No other formatting (bold, links, `@` mentions, headings, lists) applies inside a code block, and pasting into one always pastes plain text. A code block longer than 8 lines opens collapsed to a short preview with a "+N more lines" strip; click it to expand. Hovering any code block shows a copy button (copies the whole block) and a collapse/expand toggle in its top-right corner. The collapsed/expanded state is per-view only — it isn't saved to the file and resets to the preview when you reopen the note.
- Keyboard shortcuts: Ctrl+Shift+E for a code block, Ctrl+Shift+9 (or Ctrl+Shift+Q, for keyboards where the browser or a driver swallows the first) for blockquote, Ctrl+K to insert a link.

### Changed
- The command palette shortcut moved from Ctrl+K to Ctrl+Shift+K, so Ctrl+K can insert a link while editing a note.
- Strikethrough now also responds to Ctrl+Shift+X (in addition to Ctrl+Shift+5).
- Editor toolbar: the copy button now sits on the right, next to the help button, instead of mid-toolbar.

## [2.6.2] - 2026-08-28

### Added
- The Backup settings tab now detects when the configured backup file can't be reached from the browser or computer you're on — which happens when backups were set up on a different machine, or the backup was later pointed somewhere else from another browser. Automatic backup is switched off and a "Set up backup…" prompt appears, instead of the tab showing backups as still on with a blank status area.

### Changed
- Start screen: the hosted-version card lists its three benefits (automatic updates; its own window with a taskbar shortcut; works fully offline) on separate lines, and the "Open hosted version" button is reworded and centered. On the installable version, that button now jumps straight to the install card — bringing it back even if you'd dismissed it — and focuses the Install button.

### Fixed
- Saving could fail with a generic error and fall back to a full "Save as…" prompt — most often during an automatic save — when it should have offered the one-click "Grant access…" recovery. The file's write permission is now requested up front when you pick the file.

## [2.6.1] - 2026-08-28

### Changed
- Strikethrough moved from Ctrl+Shift+X to Ctrl+Shift+5. On some Windows setups the browser or a keyboard driver swallowed Ctrl+Shift+X before the editor ever received it, so the shortcut did nothing. The toolbar **S** button and `~~text~~` markdown still work as before.
- "Clear formatting" (the 🧹 button) now also turns any heading in the selection back into a normal paragraph, matching Google Docs and Word — previously it only removed inline styling (bold, italic, strikethrough). List indentation is still left untouched.
- Person notes: the edit (✎) and "show in org chart" (🗺️) buttons in the header now use the same bordered-button look as the printer and split buttons above them, instead of appearing as faint icons.

### Fixed
- Applying a heading (Ctrl+1 / Ctrl+2 / Ctrl+3, or the H1/H2/H3 toolbar buttons) to a selection that spanned several lines, or to a bullet or numbered list, made the text grow larger on every press instead of snapping to a fixed heading size.

## [2.6.0] - 2026-08-28

### Added
- Person notes: the header now shows a second line under the name with the person's role and their classification (team member or stakeholder), and gains two buttons — one edits their name and role in place without leaving the page, the other jumps to their box in the org chart (stakeholders or team members) and flashes it.

### Changed
- Action items: the assignee field's dropdown is now a custom list grouped into "Stakeholders" and "Members" (each with its icon), filters as you type, and is fully keyboard-navigable (arrows / Enter / Escape) — replacing the plain browser autocomplete. The ▾ button always opens the full roster, even when the field already has text.

### Fixed
- Action items: closing a card with no title but with notes, an assignee, a due date, or a color no longer silently discards it. The card stays open with a "name the card" hint instead. A genuinely empty new card still closes and is discarded as before.
- Rich-text fields: Ctrl+Shift+X (strikethrough) and other Ctrl/Alt shortcuts did nothing on many international and non-QWERTY keyboard layouts. Shortcuts now match the physical key, so bold, italic, underline, strikethrough, save, the command palette, team switching, and daily-note navigation all work regardless of layout.
- Rich-text fields: Shift+Tab to outdent a nested bullet or numbered item silently did nothing in some cases once the list had been edited. It now promotes the item as expected, and nested items are no longer dropped when the note is saved.
- Installed app: the "update available" banner could sit under the window-controls overlay strip at the top of the window. It now stays clear of it.

## [2.5.2] - 2026-08-26

### Fixed
- The update-available banner's button ("Reload now" / "View release") became unreadable on hover — the label took on the banner's own background color and vanished. It now stays white with a subtle highlight.

## [2.5.1] - 2026-08-25

### Added
- Daily notes: Alt+[ and Alt+] step to the previous/next day, Alt+T jumps to today — works even while typing in the note, documented in Help.
- Action items: typing or picking an assignee name that matches an existing team member or stakeholder now turns it into a linked reference instead of plain text — it shows up on that person's page and stays correct if they're renamed. A clear (x) button reverts it back to free text.
- Start screen: when the last file is password-less, a "Reopen this file automatically next time" checkbox appears under the Reopen button. Enable it once and the app skips straight past the start screen on future launches — no click needed. Only works while the browser still remembers file access permission for that file; otherwise it falls back to the normal Reopen button.

### Fixed
- Closing a file (🔒 / Ctrl+Alt+L) with auto-reopen enabled no longer immediately reopens the same file, trapping you — it now returns to a normal start screen so you can open or create another file.
- Preferences → Backup: turning backup off then on, or picking a new backup location, could get stuck showing (and writing to) the *previous* backup file instead of the new one, with the status table failing to load. Picking a new target now takes effect immediately.

## [2.5.0] - 2026-08-24

### Added
- Preferences → Backup now shows a status block (filename, size, last/next backup time) that updates live as you toggle backup or change its target file.

### Changed
- Preferences → Backup: "Change backup location" moved below the new status block.
- Risks quadrant chart shows the team's total exposure (sum of chance × impact across open risks) next to the chart, and the chart itself renders bigger by default. Hovering a quadrant label now shows a tooltip too, not just the dot.

### Fixed
- Tabbing out of a rich-text field (a risk's plan, a milestone's concluded checkbox, a task's title) no longer lands on a toolbar button — it goes straight to the text area.
- The date picker's calendar popover now closes when you tab away instead of staying open over whatever you tabbed onto next.
- Action item board column titles now truncate with "…" on one line instead of wrapping or squeezing the add-card/delete buttons onto a second row.

## [2.4.8] - 2026-08-23

### Changed
- Preferences: the "Advanced" tab is now "Backup", holding only backup settings. Auto-save timing moved to the General tab, next to a clearer note that it saves your regular file (not the backup). Spacing throughout the dialog is more consistent and less cramped.
- Preferences → Backup: turning the checkbox on always opens the file picker, so backup never silently reuses an old file reference. "Change backup location" is hidden while backup is off.
- Clicking into a pane showing Daily Notes or General Notes (or opening one of those modules) now puts the cursor straight into the note so you can start typing immediately.

### Fixed
- The daily/hourly backup interval used to reset every time the app was reopened, so the first save of every session wrote a fresh backup regardless of how recently the real one on disk was written. It now checks the backup file's own last-modified time, so the interval is honored across reopens too.

## [2.4.7] - 2026-08-22

### Fixed
- The Window Controls Overlay titlebar area (added in 2.4.6, installed app only) was overlapping and misaligning the header, search bar, and view below it. It now sits correctly alongside the OS window controls without disturbing the rest of the layout.

### Changed
- "Reopen last file" is back on the start screen: confirmed the 2.4.6 titlebar change fixes the crash it was hidden for, so it no longer needs to be.

## [2.4.6] - 2026-08-22

### Changed
- "Reopen last file" is temporarily removed from the start screen: the previous fix traded the crash for an extra confirmation step every time, which wasn't a good trade. The underlying browser crash (installed app only, on a lapsed file permission) still has no clean fix, so the button is hidden until a browser update resolves it.
- The installed app now asks Windows/ChromeOS for a titlebar area when available, as part of investigating that same crash.

## [2.4.5] - 2026-08-22

### Fixed
- "Reopen last file" (installed app) no longer triggers the browser's permission-confirmation dialog that was crashing the app when the previous access had expired. Instead, it now asks you to pick the file again in the normal file-open dialog — the same one used by "Open…", which never crashed.

## [2.4.4] - 2026-08-22

### Fixed
- Attempted fix for a crash on "Reopen last file" in the installed app: it now asks for read-only access up front instead of read-write (write access is still requested normally the moment you save), and pauses briefly after the permission prompt closes before rebuilding the screen.
- The taskbar/dock badge no longer shows a stale count left over from a previous session — it's cleared on launch (before any file is open) and when you close the current file.

## [2.4.3] - 2026-08-22

### Added
- When installed as an app, the icon in the taskbar/dock now shows a badge with your total overdue and due-soon count across all teams, so you can see it without opening the window.
- The toast that appears when daily backup gets disabled because its file wasn't found now has a "Set up backup…" button that jumps straight to the backup settings, instead of just the earlier heads-up notice with no way to act on it.

### Fixed
- Opening a file (reopen-last, "Open…", or double-clicking a .tmv) that fails partway through now shows an error message instead of silently leaving a half-loaded, unresponsive screen with no feedback.

### Changed
- Added internal diagnostics around file-opening to help track down a reported crash on "reopen last file" in the installed app — no visible change in normal use.

## [2.4.2] - 2026-08-21

### Fixed
- Automatic backup no longer fails silently forever when a team file is moved to a different computer: it now turns itself off and shows a notice, instead of leaving the checkbox on while quietly never backing up again.

## [2.4.1] - 2026-08-21

### Fixed
- The "+ Column" button now matches the look of the "Edit tags" button instead of a dashed outline style of its own.
- Pressing Esc while renaming a column now cancels the rename instead of leaving it stuck in edit mode.
- The board can now be scrolled horizontally with the mouse wheel when it has a horizontal scrollbar but the hovered column has nothing to scroll vertically.
- Dragging a column onto the column immediately to its right no longer silently fails to reorder it.

## [2.4.0] - 2026-08-20

### Added
- Kanban boards can now have custom columns between the fixed To Do and Done/Cancelled columns — add, rename, remove, and reorder them per team. Removing a column that still has cards on it asks where those cards should go first.
- Once a board has enough columns to need it, the board scrolls horizontally instead of squeezing columns below a readable width.
- Copying or moving a task card to another team now asks which column it should land in on the destination board, instead of always dropping it in the first one.

### Fixed
- The "+ Column" button now lives in the board's toolbar instead of taking up a full column-width slot of its own.
- A column's delete (trash) button now sits at the far right of its header, after the "+ Card" button, instead of between the column name and "+ Card".
- Reordering a column is now done via a dedicated grip handle, with a clear highlight on the column being dragged and the column it would drop before — dragging used to have no visual indication at all.
- Unselected tag chips (in the board's filter strip and a card's tag picker) are no longer dimmed so much their label becomes unreadable.

## [2.3.4] - 2026-08-19

### Added
- The save-status indicator now shows a distinct amber "Grant needed" state when the browser has revoked write access to the main file or the daily backup file, separate from a real save error. Clicking it re-authorizes whichever file(s) need it and saves — one click covers both the main file and the backup, not just the one that failed.

### Changed
- A lapsed backup-file permission is now caught right after the next successful save, instead of only surfacing whenever the backup itself was next due to run (which could be up to a day later).

## [2.3.3] - 2026-08-19

### Fixed
- A save failure caused by the browser revoking file write access mid-session now shows a clearer "grant access" prompt that re-authorizes the same file, instead of the generic save-failed message that only offered "Save as…".

## [2.3.2] - 2026-08-18

### Added
- Task cards can now be expanded to fill the pane — a button at the top of the edit window — showing a save-status indicator and a manual save button while expanded, for a card you're working on for a while.

### Changed
- Task cards now save each change as you type, the same as risks, milestones, and notes — the edit window's Save/Cancel buttons are now a single Close.

### Fixed
- Search results now get the same selection highlight arrow-key navigation uses, instead of a different-looking outline.
- Landing on a task from a search result now selects it directly (Enter opens it), instead of only highlighting it with no keyboard way to open it.

## [2.3.1] - 2026-08-15

### Added
- Each risk's plan (Mitigate/Transfer/Eliminate/Accept) now shows as a distinct shape on the quadrant chart, with a legend below the chart explaining them.
- Risks can now be dragged directly on the quadrant chart to change their chance/impact, instead of only through the dropdowns — the target cell highlights as you drag.

### Fixed
- The quadrant chart's plan legend sat beside the chart instead of below it, wasting horizontal space.

## [2.3.0] - 2026-08-15

### Added
- Risks now show a chance/impact quadrant chart above the list: each open risk is plotted as a ring, with cell backgrounds lightly tinted red/yellow/green by exposure. Risks sharing a cell are spread apart automatically, with a short title label next to each dot when there's room. Clicking a dot expands (if needed) and jumps to that risk in the list below. The chart grows to use extra space in a larger pane, down to a fixed minimum size.
- Kanban column headings (To Do / WIP / Done+Cancelled) now show each column's item count, e.g. "To Do (3)".

## [2.2.3] - 2026-08-14

### Added
- Dialogs now trap Tab/Shift+Tab within themselves and focus their first field or row on open, instead of letting Tab escape to the page behind them.
- The due-items panel's rows can now be reached and opened by keyboard (Tab to focus, Enter/Space to open, Up/Down to move between rows).

### Fixed
- Opening the due-items panel from the command palette's "⏰ Due" entry with Enter closed it again immediately instead of showing it.

## [2.2.2] - 2026-08-13

### Added
- Keyboard navigation (arrow keys) for rows and cards in Risks, Milestones, and Tasks, plus a Delete option in their right-click menus.
- Alt+Shift+Up jumps pane history straight to its most recent entry.

### Changed
- Pane history is now Alt+Shift+Left/Right (plain Alt+Left/Right stopped reliably reaching the app in some browsers). Alt+Left/Right now select the left/right pane, Alt+Up toggles single/dual pane view, and Alt+Down swaps the two panes' contents.

### Fixed
- Alt+1-9 (team switch), Alt+Arrow/Alt+Shift+Arrow (pane navigation and history), and F1-F7 (module jump) now work reliably while typing in a note or editor, instead of sometimes falling through to the browser's own shortcut (e.g. F5 refreshing the page).
- Right-click and keyboard-opened context menus now support arrow-key navigation and restore keyboard focus to the row or card that opened them after closing.
- Closing a task's edit window with Escape could leave keyboard focus stuck, breaking further arrow-key navigation until you clicked elsewhere.
- Several dropdown menus (search, pane module picker, team switcher, command palette, editor's copy-format menu) could act behind an already-open dialog instead of being blocked by it.

## [2.2.1] - 2026-08-12

### Fixed
- The daily notes calendar now remembers whether you collapsed it, instead of reopening expanded every time.

## [2.2.0] - 2026-08-12

### Changed
- The references chip under the daily notes calendar toggle now centers under the button instead of sitting flush left.

### Fixed
- Renaming a person, action item, milestone, or risk now updates its `@`-mention chips live in every other pane that has a note open showing that mention, instead of leaving them frozen until that note was reopened.
- Typing right after inserting an `@`-mention no longer leaves you with no real cursor position to continue typing into.
- Clicking an `@`-mention inside an expanded milestone or risk follow-up to open its target in the other pane no longer collapses that expanded row.
- Deleting a task (kanban card) could occasionally cause a later card to land in the same position as another card.
- The person notes pane header could keep showing a person's old name after they were renamed from another pane.
- Unchecking daily backup in Preferences (or double-clicking "Change location") while a file picker was still resolving could silently leave the old backup setting active.

## [2.1.8] - 2026-08-11

### Fixed
- Closed a security issue where a maliciously crafted paste from another app could inject unexpected content into a note.
- Pasting a partial selection on Windows no longer leaves stray "StartFragment"/"EndFragment" text in the note.
- Pasting from Google Docs no longer bolds the entire pasted text, and multi-paragraph pastes no longer collapse onto one line.
- Pasted bold/italic/underline/strikethrough text from Google Docs, Gmail, and similar apps is now preserved (previously silently dropped).
- Pasting a table now renders readable rows instead of every cell's text jumbled together.
- Pasting a `<script>`/`<style>` block no longer leaks its raw contents into the note as visible text.

## [2.1.7] - 2026-08-11

### Added
- Two new color palettes: Verdant (green) and Ember (red) — the first green and red options in the picker.

### Changed
- Pasting between two notes now keeps lists, indentation, and bold/italic/underline/strikethrough formatting, instead of flattening everything to plain text.
- The copy-options menu (🗐 in the note toolbar) can now be navigated with the arrow keys and Enter, and no longer opens partly off-screen near a pane's right or bottom edge — same fix applied to the `@`-mention dropdown, the `/` template picker, and the team switcher.
- The "Warn about due dates within" field in Preferences is no longer a full-width input.
- The Muster color palette was removed — it looked nearly identical to Forest. Anyone who had it selected is switched to Forest.

## [2.1.6] - 2026-08-10

### Added
- Typing `---` (three or more dashes) then Space or Enter in any note field now inserts a horizontal divider — documented in the editor's help screen.

### Changed
- The pane's module ▾ menu now shows an icon per row and can be navigated with the arrow keys, Enter, and Escape — same as every other dropdown in the app. Jumping straight to one person's notes is now done via Ctrl+K (renamed "Fast Switch") instead of the pane menu.
- The Ctrl+K picker is now called "Fast Switch" throughout the app.
- The "Action items" module is now called "Tasks" throughout the app.
- The pane's module switcher moved to the left of the toolbar and now shows the current module's name — click the name to switch modules.
- The pane module dropdown's ▾ arrow is bigger, and each row shows its F1–F7 shortcut — press F1 through F7 to jump the focused pane straight to a module. Documented in the global shortcuts help screen.

### Fixed
- Switching the app's language no longer leaves the `/` template picker showing template names in the language you switched away from.
- Arrow-key navigation in dropdown lists (@ mentions, Ctrl+K palette, `/` template picker, search results, team switcher) now scrolls the highlighted item into view instead of leaving it hidden below the visible area.

## [2.1.5] - 2026-08-09

### Changed
- The six action-item tag colors now suggest category names (Process, People, Financial, Technical, Operations, Legal) instead of the old status-flavored Urgent/Blocked/In Review.
- An action item's color tag is optional again: a new card starts uncategorized, and you can clear an existing card's color by clicking its already-selected swatch a second time.
- Stakeholders and members now use different icons (🧑‍💼 vs 👥) instead of sharing one, across the sidebar, search, backlinks, and the command palette.
- Search results are now ranked instead of shown in an arbitrary order: matches where your search terms sit close together, or appear earlier in the text, are listed first.

## [2.1.4] - 2026-08-09

### Fixed
- Deleting a renamed person, action item, milestone, or risk left the *old* pre-rename name behind in every note that mentioned it, instead of its current name.
- The Data tab's cleanup tool (Prefs → Data → Cleanup) removed done/cancelled/closed items without updating notes that mentioned them, leaving broken-looking references behind.
- Right-clicking a card near the right or bottom edge of the screen (most often the right pane in split view) could open its actions menu partly or fully off-screen.

### Changed
- Deleting or purging something that's mentioned elsewhere now leaves a muted, italicized trace of the reference instead of plain, indistinguishable text — a visual cue that it used to link to something.
- A new action-item card no longer starts with a color/tag already picked for you — choose one before saving.

## [2.1.3] - 2026-08-08

### Fixed
- Closing a file (or switching to a different module) with a right-click card menu, a "↩ N" backlinks panel, or a milestone's date popover still open left it floating on screen — sometimes stranded on top of the start screen — and pinned that file's data in memory until you happened to open the same kind of popover again.

## [2.1.2] - 2026-08-08

### Changed
- The header search box no longer keeps its own separate copy of the search cache alongside the one already built for backlink badges — one shared cache instead of two doing the same work.

## [2.1.1] - 2026-08-08

### Changed
- The "↩ N" backlink badges (added in 2.1.0) now load noticeably faster on teams with large boards or lots of notes — they used to be recomputed from scratch for every card on every render.

## [2.1.0] - 2026-08-08

### Added
- People, days, action items, milestones, and risks now show a small "↩ N" badge whenever something else mentions them, so you can see what's pointing at a note or card without hunting for it. Click the badge to see every reference, grouped by where it comes from, and jump straight there.

## [2.0.5] - 2026-08-07

### Fixed
- Job titles in the org chart were shaved off along their right edge and underneath, most visibly when a search highlighted one.
- The org chart's connector lines had a gap between each pair of siblings, so the line joining a set of children read as broken instead of continuous.
- The milestones timeline needed horizontal scrolling whenever dates were closely clustered, and never adjusted when you resized a split pane. It now always scales to fit the pane's width, matching what its print preview already showed.

## [2.0.4] - 2026-08-07

### Fixed
- **Your last few keystrokes could be lost.** Typing into a note and then immediately switching module, team, or pane — within a fraction of a second — discarded whatever you had just typed. It never reached the file, so saving didn't help.
- **The same loss on closing.** Closing the file, closing the browser tab, or switching away from the tab right after typing saved a version of your notes that was missing those last keystrokes. Closing the tab also failed to warn you about unsaved changes in that moment.
- **Memory grew every time you closed and reopened a file.** Each close/reopen left the previous window's interface behind in memory instead of releasing it, so a long session that opened several files kept getting heavier. Closing a file now frees it properly.

### Changed
- Typing is noticeably smoother, especially with several teams: the sidebar no longer rebuilds itself on every keystroke, and searching no longer re-scans teams you haven't touched.
- Editing a risk or milestone title no longer causes a stutter when you click away from the field.

## [2.0.3] - 2026-08-07

### Fixed
- Copying notes as plain text ("Copy plain text") flattened nested bullet lists, losing the indentation. Nested lists now copy with their structure intact.

## [2.0.2] - 2026-08-07

### Added
- The "Copy formatted" and "Copy plain text" buttons are now combined into a single "Copy…" menu (plain / formatted / markdown).
- New toolbar button to quickly insert @ for referencing people, action items, milestones, or risks.

## [2.0.1] - 2026-08-07

### Fixed
- Making a multi-line selection bold or italic could silently drop line breaks — both when saving and when copying as plain text.

## [2.0.0] - 2026-08-05

### Added
- **Optional passwords.** `.tmv` files no longer require a password. Skip it when creating a file, or remove it later from an existing one — your notes stay in a plain, readable file instead. Prefer to keep a password? Nothing changes for you.
- **Password strength meter.** Setting or changing a password now shows live feedback so you know if it's strong enough before you save.
- **Daily backup.** Point Team Tracker at a second file (e.g. on a different drive or cloud folder), and every save now mirrors to it automatically — once every 24h. If your main file ever gets corrupted, your backup has you covered.

## [1.8.2] - 2026-08-03

### Fixed
- Ctrl+K (or the "Team Tracker" header button) no longer opens a command palette full of dead-end options when no team exists yet.
- Your work now also saves when the window loses focus (e.g. minimized, or you switch to another app) — not only when you switch browser tabs.

### Added
- Text size options expanded from 3 to 5 steps (XS–XL) for finer control.

## [1.8.1] - 2026-08-02

Usability and accessibility pass.

### Changed
- Risks are now usable in a split (narrower) pane — long titles no longer get cut off, and the layout adapts to the available width instead of overflowing.
- Every row action (expand, close, delete) is now reachable by keyboard, not just mouse.
- Milestone timeline labels no longer overlap each other.
- An empty people group now shows a proper message instead of a generic "no module open."
- The color palette picker now consistently themes every part of the UI, including the exposure indicator.
- Several smaller polish items: clearer chance/impact labels, cleaner kanban cards, a capped notification stack, clearer save-status text, and a friendlier first-run screen.

## [1.8.0] - 2026-08-02

### Changed
- The app now re-renders only the parts of the screen affected by your edit instead of the whole view — noticeably snappier on larger teams.

### Added
- The active tag filter on the action items board is now clearly highlighted.

## [1.7.3] - 2026-07-30

_No user-facing changes — documentation only._

## [1.7.2] - 2026-07-30

### Added
- Opening a `.tmv` file from your operating system's file browser can now launch Team Tracker directly.
- New filterable Due Dates panel, reachable from the sidebar, header, or command palette.
- Clicking a reference can now open it in the secondary pane instead of always the current one.

### Fixed
- Polish across the sidebar's due-date indicators, the date picker, and scroll behavior.

## [1.7.1] - 2026-07-27

### Fixed
- Some correctly-typed passwords — especially ones with accented characters, common in pt-BR — could be rejected as "wrong password," caused by how different keyboards/operating systems encode accented characters.

### Added
- Team switcher dropdown added to the sidebar's team pill — switch teams without expanding the sidebar.

## [1.7.0] - 2026-07-26

### Added
- **Cross-team cleanup tool** (Preferences → Data): bulk-remove old completed action items, milestones, risks, and daily notes across every team at once, with a preview of what will be deleted before you confirm.
- `Ctrl+Shift+F` now jumps straight into cross-team search.
- The "due soon" alert window default was raised from 3 to 7 days.

## [1.6.2] - 2026-07-24

### Added
- The daily-notes calendar now flags days with a due action item (✅), alongside the existing milestone flag (🚩).
- The save-status pill is now clickable to trigger a save.

### Fixed
- The header no longer overlaps itself on narrow windows.

## [1.6.1] - 2026-07-22

### Fixed
- Un-splitting and then re-splitting the view could show duplicated content in both panes instead of restoring your original two-pane layout.

### Added
- "Today" button added to the daily-notes calendar.
- Command palette rows now show an icon for each module, with clearer placeholder text.

## [1.6.0] - 2026-07-22

### Fixed
- Clicking a due-date reminder, or jumping to a cross-team search result, could silently do nothing if the target team's pane layout was single-pane instead of split.

## [1.5.3] - 2026-07-21

### Added
- Team Tracker now checks for updates and lets you know when a new version is available.
- The sidebar can be collapsed, and the layout adapts better to narrower windows.

## [1.5.2] - 2026-07-21

### Added
- **Nested lists.** Bullet and numbered lists can now be nested up to 4 levels deep. Press **Tab** on a list item to indent it under the item above; **Shift+Tab** to bring it back out. Works on multiple selected items at once too.
- **Right-click actions on cards.** Action items, risks, and milestones now support right-click → Duplicate, Copy to team, or Move to team, with a team picker to choose the destination.
- **Settings → Tags tab.** Rename an action-item tag once and apply it across every team at once, instead of editing each team separately.
- **Expand all / Collapse all** for risks and milestones.
- **Header polish.** The open file's name is now shown in the header, along with the exact save time.
- Custom date picker and locale-aware time formatting throughout the app, plus a clearer save-status indicator.

### Fixed
- Shift+Tab no longer jumps your cursor to the start of the line — it now stays right where you were typing.
- Moving a card to another team no longer leaves behind dangling `@`-references pointing at the old team.
- Switching teams could leave a pane showing stale data from the previous team.

### Changed
- Release downloads are now just the standalone `app.html` (+ checksums). The installable PWA version is still published at https://fmpallini.github.io/team-tracker/ — it's just no longer bundled as a separate zip on the releases page.

## [1.5.1] - 2026-07-20

_No user-facing changes — internal CI/versioning cleanup only._

## [1.5.0] - 2026-07-19

Maintenance and code-quality pass. No new features, no data/file format changes — every `.tmv` file you already have opens and saves exactly as before.

### Fixed
- Search bar no longer leaks memory across file sessions — closing a file and opening another used to leave the old search bar's listeners attached in the background.
- Header buttons no longer show stale text after switching language.
- The kanban board's overdue-date highlighting and the sidebar's "Due" badge now always agree on what counts as overdue.

### Changed
- The kanban board re-renders more efficiently on every edit — noticeable on boards with many cards.
- The sidebar's due-date scan is now cached instead of recomputed on every click.
- The `@`-mention picker and the `Ctrl+K` command palette do less redundant work each time they open.

## [1.4.4] - 2026-07-19

### Fixed
- Found and fixed the real root cause of the "Install" prompt reappearing after install: a bug silently broke the install-detection check under the hood. Confirmed fixed on a live installed copy.

## [1.4.3] - 2026-07-19

### Fixed
- Follow-up fix for the "Install" prompt still appearing after install (v1.4.2) — corrected the app identity used to check install status. _Still not fully resolved for everyone — see v1.4.4._

## [1.4.2] - 2026-07-19

### Fixed
- Attempted fix for the "Install" prompt still appearing after you'd already installed Team Tracker as an app. _Incomplete for some users — see v1.4.3 and v1.4.4._

## [1.4.1] - 2026-07-19

### Added
- **@-mentions now work for action items, milestones, and risks**, not just people. Type @ to link directly to any of them; the label stays in sync automatically, and unlinks itself if you delete the referenced item.
- The command palette (Ctrl+K) now lists individual action items, milestones, and risks by name.

### Fixed
- Command palette rows now respond reliably to clicks in every case.

## [1.4.0] - 2026-07-18

### Added
- **Due-date reminders**: a sidebar badge plus a due-items list, with a configurable "due soon" window.
- **Named action-item tags**, editable per team, with filter chips and labels on the kanban board.
- **Export and import whole teams** (Preferences → Data tab).
- A visual highlight now shows where a dragged card will land on the kanban board.

### Fixed
- Color chips only show a name once you've actually named that color, instead of a generic placeholder.

## [1.3.2] - 2026-07-16

### Added
- **7 new color palettes** to choose from (Signal, Blueprint, Muster, Forest, Desert, Cosmic, 80's Hacker), alongside the original Field Ledger theme.

### Fixed
- Missing favicon.
- A harmless but noisy browser warning shown near the password field.
- The installed app's icon no longer clips at the corners, and relaunching now focuses the existing window instead of opening a new one.

### Changed
- Smaller download size (188KB → 176KB).

## [1.3.1] - 2026-07-16

### Fixed
- Closing the app's browser tab now reliably saves your latest changes first — previously a save could be missed in that exact moment.

### Changed
- Saving is quicker on repeat saves: the encryption key is now cached for your session instead of being recomputed from your password every time.

## [1.3.0] - 2026-07-15

### Added
- The start screen now shows the app version, linked to the GitHub releases page.

### Fixed
- The installed-app entry on Windows was always showing version "1.0" regardless of the actual release.

### Changed
- Auto-save interval increased from 5 to 10 minutes — easier on files synced through Google Drive Desktop, OneDrive, etc.

## [1.2.0] - 2026-07-15

### Added
- **Action items are now a kanban board** (To Do / WIP / Done / Cancelled) instead of a flat checklist — drag and drop cards between columns, with due dates, assignees, and color labels.
- **Install Team Tracker as an app.** The hosted version now offers a one-click "Install" prompt; the downloadable file version points you to the hosted app if you'd rather not manage a file.

### Fixed
- Closing a split pane now keeps the pane you were focused on, instead of jumping back to the first one.
- Header and search box no longer show stale text after switching language.
- The file-open dialog no longer lists unrelated file types.

## [1.1.0] - 2026-07-15

First public release.

Team Tracker is a zero-dependency, single-file app for tracking teams: people and hierarchy, daily notes, per-person notes, action items, milestones, and risks. Everything lives in one password-encrypted `.tmv` file that you open and save yourself — no server, no account, no sync.

### Added
- The core app: people tree, daily notes, action items, milestones, risks.
- A downloadable, installable web app version at https://fmpallini.github.io/team-tracker/.
- Full documentation and an AGPL-3.0 license.

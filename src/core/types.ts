// src/core/types.ts — completo, copiar literalmente
export type PaletteId = 'ledger' | 'signal' | 'forest' | 'cosmic' | 'synthwave' | 'verdant' | 'ember' | 'graphite' | 'rose' | 'citrus' | 'contrast' | 'colorsafe'
export interface Prefs {
  theme: 'light' | 'dark' | 'system'
  locale: 'pt-BR' | 'en-US'
  font: 'system' | 'serif' | 'mono' | 'classic' | 'rounded' | 'segoe' | 'legible'
  // Five evenly-spaced steps, 12px → 18px in 1.5px increments (styles.css
  // html[data-size=…]). No schema bump / migration: the union only widened,
  // so the S/M/L a pre-existing document persisted is still a valid value.
  // Those three do land on new px values (S 14→13.5, M 16→15, L 18→16.5) —
  // an even scale over a range that now starts at 12 can't also keep the old
  // trio pinned. Accepted deliberately: everyone stays within one step of
  // where they were, and re-picking is one click in prefs.
  fontSize: 'XS' | 'S' | 'M' | 'L' | 'XL'
  /** How often the `.tmv` file is rewritten, in minutes: 60..1440 (the Preferences field shows hours). The browser copy is saved continuously regardless. */
  autoSaveMin: number
  palette: PaletteId
  dueSoonDays: number
  openRefsInSecondaryPane: boolean
  // When on, Ctrl+mouse-wheel steps `fontSize` through the five sizes instead
  // of triggering the browser's own page zoom (main.ts's wheel handler). Off
  // hands the gesture back to the browser.
  ctrlWheelFontSize: boolean
  // When on, pushing a daily note past its top/bottom edge rubber-bands and
  // jumps to the nearest day with a note (src/modules/daily-notes.ts). Off
  // leaves the editor's native scroll alone; the Alt+, / Alt+. hotkeys still work.
  dailyEdgeScroll: boolean
  /** Default 1:1 cadence in days for members: 0..365, 0 means no default. */
  oneOnOneDefaultDays: number
  /** The template the 1:1 flow inserts; null when none is set. */
  oneOnOneTemplateId: string | null
  /** Close a password-protected document after 4 hours without input in its tab (main.ts). Ignored for a password-less file. */
  autoLockIdle: boolean
}
/**
 * A node of a note tree (schema 21), one shape for both owners: a person's `notePages` and a team's `noteTree`.
 * A folder holding nodes, or a note. The owner's fixed note (`Person.notes` = "Main", `Team.generalNotes` =
 * "Team notes") is never a node.
 */
export interface NoteNode {
  id: string; kind: 'folder' | 'note'; title: string
  /** A folder id in the same owner's list, or null = top level. A folder only ever holds other nodes; a note's `body` is its text, a folder's stays ''. */
  parentId: string | null
  /** Among siblings: folders and notes share one manual order. */
  order: number; body: string
}
/** A node of a person's note tree (`Person.notePages`). */
export type PersonNote = NoteNode
/** A node of a team's note tree (`Team.noteTree`). */
export type TeamNoteNode = NoteNode
export interface Person {
  id: string; name: string; role: string
  parentId: string | null; order: number; notes: string
  /** Folders and notes beside `notes` (Main), schema 21. Absent means none. */
  notePages?: NoteNode[]
  /** Date of the last 1:1, ISO `YYYY-MM-DD`. */
  lastOneOnOne?: string
  /** This person's own 1:1 cadence in days: absent means the group default, null means none. */
  oneOnOneEveryDays?: number | null
}
export type ActionItemColor = 'slate' | 'brass' | 'sage' | 'rust' | 'plum' | 'ledger'
export interface ActionColumn { id: string; name: string; order: number }
export interface ActionItem {
  id: string; summary: string; notes: string
  // Any column id: the fixed 'todo'/'done'/'cancelled', or a custom middle
  // column's id from the owning team's actionColumns.
  status: string
  dueDate: string | null; assignee: string
  // No default: a new card starts uncategorized until the user explicitly
  // picks a color, and an existing one can be unset back to null (see
  // src/modules/action-items.ts's openEditModal color-chip toggle).
  color: ActionItemColor | null
  order: number
}
export interface Milestone { id: string; date: string; title: string; done: boolean; followup: string }
export type RiskPlan = 'mitigate' | 'transfer' | 'eliminate' | 'accept'
export interface Risk {
  id: string; title: string; chance: 1 | 2 | 3; impact: 1 | 2 | 3
  plan: RiskPlan; followup: string; order: number
  closed: boolean
}
export interface Team {
  id: string; name: string; emoji: string
  stakeholders: Person[]; members: Person[]
  actionItems: ActionItem[]; milestones: Milestone[]; risks: Risk[]
  dailyNotes: Record<string, string>
  actionTagNames?: Partial<Record<ActionItemColor, string>>
  actionColumns?: ActionColumn[]
  generalNotes?: string
  /** Notes and folders beside `generalNotes` (Team notes), schema 21. Absent means none. */
  noteTree?: NoteNode[]
}
export interface Template {
  id: string; name: string
  /**
   * Where the `/` picker offers it, set by each editor's `templateScopes`: 'personal' in person notes (and the only
   * scope New 1:1 accepts), 'daily' in daily notes, 'any' (labelled Shared) in daily and general notes, task notes and risk and
   * milestone follow-ups. Described for users in `help_templates_text` and `prefs_templates_scope_hint` (core/i18n.ts)
   * — keep them in step.
   */
  scope: 'personal' | 'daily' | 'any'; body: string
}
export type ModuleRef =
  | { kind: 'daily'; date: string }
  | { kind: 'general'; noteId?: string }
  | { kind: 'person'; personId: string; group: 'stakeholders' | 'members'; noteId?: string }
  | { kind: 'stakeholders' } | { kind: 'members' }
  | { kind: 'actions'; itemId?: string } | { kind: 'milestones'; itemId?: string } | { kind: 'risks'; itemId?: string }
export interface Loc { teamId: string; ref: ModuleRef }
export interface PaneState { history: Loc[]; index: number } // current = history[index]; index -1 = vazio
export interface NavState {
  activeTeamId: string | null; split: boolean
  panes: [PaneState, PaneState]; focusedPane: 0 | 1
  /** Remembers, per team, whether its last session used split view — restored on switching back to that team. */
  teamSplit: Record<string, boolean>
  /** Manual sidebar collapse — a global layout choice (not per-team), toggled from the sidebar's own collapse button. */
  sidebarCollapsed: boolean
  /**
   * The side column beside a note editor is collapsed, per pane slot (left = 0, right = 1; indexed by
   * `ModuleCtx.paneIdx`, so swapping sides does not move it): the daily-notes calendar and the person/team notes
   * list share their side's state. A global layout choice (not per team), toggled through ui/side-column.ts.
   * Schema 21; replaced `calendarCollapsed` (schema 12–20) and round 1's unreleased `notesListCollapsed`.
   */
  sideCollapsed: [boolean, boolean]
  /** Ids of the team-note folders the user closed (open is the default). Schema 21. */
  collapsedNoteFolders: string[]
}
/** A starred pane location (see core/favorites.ts). `ref` never carries an `itemId`: a favorite opens the module, not one card. */
export interface Favorite { teamId: string; ref: ModuleRef }
export interface ImageMeta { mime: string; w: number; h: number; bytes: number }
export interface Doc {
  /** Random 32-hex identity, created with the document and kept for its life (keys its browser copy). Schema 18. */
  docId: string
  schemaVersion: number; prefs: Prefs; templates: Template[]
  nav: NavState; teams: Team[]
  /** Global across teams, in the order they were starred. Schema 15. */
  favorites: Favorite[]
  /** Metadata for the images embedded in notes, keyed by content id. Bytes live in the ImageStore, never here. Schema 17. */
  images: Record<string, ImageMeta>
}

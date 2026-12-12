import type { ActionItemColor, Doc, Team, Template } from './types'
import { builtinTemplates, upgradeLegacySeedBodies, isOneOnOneCandidate, ONE_ON_ONE_SEED_NAME } from './templates'
import { t, type Locale, type MsgKey } from './i18n'
import { IMAGE_ID_RE } from './image-ref'
import { randomHex } from './file-stamp'

export const SCHEMA_VERSION = 22

export class SchemaTooNewError extends Error {}

export function createEmptyDocument(locale: Locale): Doc {
  const templates = builtinTemplates(locale)
  return {
    docId: randomHex(16),
    schemaVersion: SCHEMA_VERSION,
    prefs: { theme: 'system', locale, font: 'system', fontSize: 'M', autoSaveMin: 60, palette: 'ledger', dueSoonDays: 7, openRefsInSecondaryPane: false, ctrlWheelFontSize: true, dailyEdgeScroll: true,
      oneOnOneDefaultDays: 14, oneOnOneTemplateId: templates.find(isOneOnOneTemplate)?.id ?? null, autoLockIdle: true },
    templates,
    nav: { activeTeamId: null, split: false, focusedPane: 0,
      panes: [{ history: [], index: -1 }, { history: [], index: -1 }], teamSplit: {}, sidebarCollapsed: false,
      sideCollapsed: [false, false], collapsedNoteFolders: [] },
    teams: [],
    favorites: [],
    images: {},
  }
}

/** The 1:1 flow's template: named like the built-in seed and usable from a person's page (a daily-only one cannot be inserted there). */
function isOneOnOneTemplate(tpl: Template): boolean {
  return tpl.name === ONE_ON_ONE_SEED_NAME && isOneOnOneCandidate(tpl)
}

/**
 * All six action-item colors, each carrying a suggested category tag name.
 * Single source for both consumers: `createEmptyTeam` below seeds new
 * teams with these names as real, editable data, and the kanban
 * (src/modules/action-items.ts) shows the same names as placeholder
 * fallbacks for teams that cleared one or predate the seeding.
 */
export const SUGGESTED_TAG_NAME_KEYS: Partial<Record<ActionItemColor, MsgKey>> = {
  rust: 'kanban_suggest_process', brass: 'kanban_suggest_people', slate: 'kanban_suggest_financial',
  sage: 'kanban_suggest_technical', plum: 'kanban_suggest_operations', ledger: 'kanban_suggest_legal',
}

export function createEmptyTeam(id: string, name: string, emoji: string, locale: Locale): Team {
  const actionTagNames: Partial<Record<ActionItemColor, string>> = {}
  for (const [color, key] of Object.entries(SUGGESTED_TAG_NAME_KEYS) as [ActionItemColor, MsgKey][]) {
    actionTagNames[color] = t(locale, key)
  }
  return {
    id, name, emoji,
    stakeholders: [], members: [], actionItems: [], milestones: [], risks: [],
    dailyNotes: {},
    actionTagNames,
    actionColumns: [{ id: 'wip', name: t(locale, 'kanban_wip_default_name'), order: 0 }],
    generalNotes: '',
    noteTree: [],
  }
}

export function findTeam(doc: Doc, teamId: string): Team | undefined {
  return doc.teams.find((tm) => tm.id === teamId)
}

/** "<emoji> <name>" (just the name when there is no emoji) — how a team is named wherever rows from several teams mix. */
export function teamLabel(team: { emoji: string; name: string }): string {
  return team.emoji ? `${team.emoji} ${team.name}` : team.name
}

/**
 * The date in `dailyNotes` nearest to `fromIso` (exclusive) whose note is
 * non-empty, searching forward (`dir` 1) or backward (`dir` -1). Any run of
 * empty or absent days in between is skipped; whitespace-only notes count as
 * empty (same `.trim()` test the calendar's has-note tint uses). Returns
 * null when there is no dated note in that direction.
 *
 * Shared by the daily-notes Alt+Shift+[ / Alt+Shift+] hotkey ("jump to the
 * prev/next day that actually has content", main.ts's `dayNav` case).
 */
export function nearestDatedNote(
  dailyNotes: Record<string, string>,
  fromIso: string,
  dir: -1 | 1,
): string | null {
  const dated = Object.entries(dailyNotes)
    .filter(([, note]) => note.trim() !== '')
    .map(([d]) => d)
    .sort()
  if (dir === 1) return dated.find((d) => d > fromIso) ?? null
  for (let i = dated.length - 1; i >= 0; i--) {
    const d = dated[i]!
    if (d < fromIso) return d
  }
  return null
}

const MIGRATIONS: Record<number, (d: Record<string, unknown>) => void> = {
  1: (d) => {
    for (const team of (d.teams as Record<string, unknown>[]) ?? []) {
      for (const r of (team.risks as Record<string, unknown>[]) ?? []) r.closed = r.closed ?? false
      for (const a of (team.actionItems as Record<string, unknown>[]) ?? []) a.notes = a.notes ?? ''
      for (const m of (team.milestones as Record<string, unknown>[]) ?? []) m.followup = m.followup ?? ''
    }
  },
  2: (d) => {
    const nav = d.nav as Record<string, unknown> | undefined
    if (nav && typeof nav.teamSplit !== 'object') nav.teamSplit = {}
  },
  3: (d) => {
    for (const team of (d.teams as Record<string, unknown>[]) ?? []) {
      const items = (team.actionItems as Record<string, unknown>[]) ?? []
      for (const a of items) {
        a.summary = a.text ?? ''
        delete a.text
        a.status = a.done ? 'done' : 'todo'
        delete a.done
        a.color = a.color ?? 'ledger'
      }
      const byStatus = new Map<string, Record<string, unknown>[]>()
      for (const a of items) {
        const key = a.status as string
        const arr = byStatus.get(key) ?? []
        arr.push(a)
        byStatus.set(key, arr)
      }
      for (const arr of byStatus.values()) {
        arr.sort((x, y) => (x.order as number) - (y.order as number))
        arr.forEach((a, i) => { a.order = i })
      }
    }
  },
  4: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) prefs.palette = prefs.palette ?? 'ledger'
  },
  5: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) prefs.dueSoonDays = prefs.dueSoonDays ?? 7
  },
  6: (d) => {
    const nav = d.nav as Record<string, unknown> | undefined
    if (nav) nav.sidebarCollapsed = nav.sidebarCollapsed ?? false
  },
  7: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) prefs.openRefsInSecondaryPane = prefs.openRefsInSecondaryPane ?? false
  },
  8: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) {
      prefs.dailyBackupEnabled = prefs.dailyBackupEnabled ?? false
      prefs.backupHandleId = prefs.backupHandleId ?? null
    }
  },
  9: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) prefs.backupFrequency = prefs.backupFrequency ?? 'daily'
  },
  // 'muster' was dropped (near-indistinguishable from 'forest' — same
  // brown/orange accent, same pale khaki-green background, in both light
  // and dark) in favor of two more visually distinct palettes, 'verdant'
  // (green) and 'ember' (red) — neither hue previously existed in the set.
  // Remap to 'forest', the closest surviving palette by accent hue, so a
  // document saved under 'muster' keeps roughly the same look instead of
  // silently falling back to the 'ledger' default (which [data-palette]'s
  // CSS does for any unrecognized value).
  10: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs?.palette === 'muster') prefs.palette = 'forest'
  },
  11: (d) => {
    const nav = d.nav as Record<string, unknown> | undefined
    if (nav) nav.calendarCollapsed = nav.calendarCollapsed ?? false
  },
  12: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    const locale: Locale = prefs?.locale === 'pt-BR' ? 'pt-BR' : 'en-US'
    for (const team of (d.teams as Record<string, unknown>[]) ?? []) {
      if (!Array.isArray(team.actionColumns)) {
        team.actionColumns = [{ id: 'wip', name: t(locale, 'kanban_wip_default_name'), order: 0 }]
      }
    }
  },
  13: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) {
      prefs.ctrlWheelFontSize = prefs.ctrlWheelFontSize ?? true
      prefs.dailyEdgeScroll = prefs.dailyEdgeScroll ?? true
    }
  },
  14: (d) => {
    d.favorites = Array.isArray(d.favorites) ? d.favorites : []
  },
  // Template placeholders moved from Portuguese to English words. The old
  // `{time}` meant the TEAM name and the new `{time}` is the clock, so the
  // rename has to be a single pass over each body (not four chained
  // replaces) or a freshly renamed `{time}` would be renamed again.
  15: (d) => {
    const RENAMES: Record<string, string> = { '{data}': '{date}', '{hora}': '{time}', '{pessoa}': '{person}', '{time}': '{team}' }
    if (!Array.isArray(d.templates)) return
    for (const tpl of d.templates as Record<string, unknown>[]) {
      if (typeof tpl?.body === 'string') tpl.body = tpl.body.replace(/{(?:data|hora|pessoa|time)}/g, (m) => RENAMES[m]!)
    }
  },
  16: (d) => {
    d.images = isPlainObject(d.images) ? d.images : {}
  },
  17: (d) => {
    d.docId = randomHex(16)
    // The second backup file was removed (the browser holds the live copy now).
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) {
      delete prefs.dailyBackupEnabled; delete prefs.backupHandleId; delete prefs.backupFrequency
      // The file is now a periodic snapshot (one to 24 hours apart), not what every edit is written to.
      const m = prefs.autoSaveMin
      prefs.autoSaveMin = typeof m === 'number' && Number.isFinite(m) ? Math.min(1440, Math.max(60, Math.round(m))) : 60
    }
  },
  // 'blueprint' and 'desert' gave their places to 'contrast' (high contrast) and 'colorsafe' (status and tag colors
  // that stay apart under color-blind vision): blueprint was the third white-and-blue palette beside signal and
  // synthwave, desert a near-twin of the default. Each maps to its closest survivor, as 'muster' did in schema 10.
  18: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs?.palette === 'blueprint') prefs.palette = 'signal'
    if (prefs?.palette === 'desert') prefs.palette = 'ledger'
  },
  // The 1:1 flow: a default cadence, and the template it inserts — the first one named like the seed and usable on a
  // person's page, or null (the user deleted or renamed it; the flow then starts a note with no template). A seed
  // body that was never edited moves to the version with `{carryover}`; an edited one stays as the user left it.
  19: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (!prefs || !Array.isArray(d.templates)) return
    d.templates = upgradeLegacySeedBodies(d.templates as Template[])
    prefs.oneOnOneDefaultDays ??= 14
    prefs.oneOnOneTemplateId = (d.templates as Template[]).find(isOneOnOneTemplate)?.id ?? null
  },
  // A note tree per person and per team, both of `NoteNode`s. `Person.notes` and `Team.generalNotes` stay the fixed
  // first note; the new collections start empty. Guarded per key because `migrateTeams` feeds this a shim with no nav
  // and teams that may lack their member lists. The calendar's collapse becomes one state per pane side, shared with
  // the notes list: both sides take the file's calendar choice, so no calendar changes on upgrade.
  20: (d) => {
    const nav = d.nav as Record<string, unknown> | undefined
    if (nav) {
      const c = nav.calendarCollapsed === true
      nav.sideCollapsed = [c, c]
      delete nav.calendarCollapsed
      nav.collapsedNoteFolders = Array.isArray(nav.collapsedNoteFolders) ? nav.collapsedNoteFolders : []
    }
    for (const team of (Array.isArray(d.teams) ? d.teams : []) as Record<string, unknown>[]) {
      if (!isPlainObject(team)) continue
      team.noteTree = Array.isArray(team.noteTree) ? team.noteTree : []
      for (const group of ['stakeholders', 'members']) {
        const people = team[group]
        if (!Array.isArray(people)) continue
        for (const person of people as Record<string, unknown>[]) {
          if (isPlainObject(person)) person.notePages = Array.isArray(person.notePages) ? person.notePages : []
        }
      }
    }
  },
  // Auto-lock after 4 hours idle (main.ts, password-protected documents only): on unless the user turns it off.
  21: (d) => {
    const prefs = d.prefs as Record<string, unknown> | undefined
    if (prefs) prefs.autoLockIdle ??= true
  },
}

export function migrate(raw: unknown): Doc {
  const d = raw as { schemaVersion?: unknown } & Record<string, unknown>
  if (typeof d?.schemaVersion !== 'number') throw new Error('invalid document')
  if (d.schemaVersion > SCHEMA_VERSION) throw new SchemaTooNewError()
  for (let v = d.schemaVersion; v < SCHEMA_VERSION; v++) {
    MIGRATIONS[v]?.(d); d.schemaVersion = v + 1
  }
  normalizeUnreleased21(d)
  return d as unknown as Doc
}

/**
 * Schema 21 was amended before it was released: person notes became tree nodes, like the team's. Dev builds of
 * the first round wrote flat pages (`{ id, title, body, order }`, no `kind` / `parentId`), so every person page
 * gets `kind: 'note'` and `parentId: null` when missing: a top-level note, its `order` kept, nothing moved. Runs on
 * every load (after the ladder, so a file of any version passes through it) and is idempotent; a non-object entry
 * is left for `validateDoc` to reject. Guarded per key, like the steps above, for `migrateTeams`'s shim. Delete it
 * once no such dev-build file can exist.
 *
 * Those builds also kept the notes list's collapse in its own `nav.notesListCollapsed` (beside the schema-20
 * `calendarCollapsed`); both became `nav.sideCollapsed`. A file without it takes the list's choice for both sides,
 * else both open, and the old keys go either way.
 */
function normalizeUnreleased21(d: Record<string, unknown>): void {
  const nav = d.nav
  if (isPlainObject(nav)) {
    if (nav.sideCollapsed === undefined) {
      const b = nav.notesListCollapsed === true
      nav.sideCollapsed = [b, b]
    }
    delete nav.notesListCollapsed
    delete nav.calendarCollapsed
  }
  for (const team of (Array.isArray(d.teams) ? d.teams : []) as unknown[]) {
    if (!isPlainObject(team)) continue
    for (const group of ['stakeholders', 'members']) {
      const people = team[group]
      if (!Array.isArray(people)) continue
      for (const person of people as unknown[]) {
        if (!isPlainObject(person) || !Array.isArray(person.notePages)) continue
        for (const page of person.notePages as unknown[]) {
          if (!isPlainObject(page)) continue
          page.kind ??= 'note'
          page.parentId ??= null
        }
      }
    }
  }
}

/**
 * Reused by the team export/import feature (src/core/team-export.ts) to
 * bring an imported file's teams up to the current shape before their IDs
 * get remapped. Feeds `migrate()` a shim doc missing `nav`/`prefs` — every
 * `MIGRATIONS` step already guards on those keys' presence (see steps 2 and
 * 4 above) before touching them, so the doc-scoped steps safely no-op here
 * while the team-scoped ones (1, 3) still apply. Same table, same
 * guarantees `.tmv` opening already has — no separate migration ladder.
 *
 * Generic over `T` rather than fixed to `Team`: an export file's teams are
 * narrower than a full `Team` (no `id`/`dailyNotes` — see team-export.ts's
 * `ExportedTeam`), and the migrations here only ever mutate the nested
 * actionItems/milestones/risks arrays, never those two fields — so the
 * input shape passes through unchanged except for what the migrations
 * actually touch.
 */
export function migrateTeams<T>(teams: T[], fromVersion: number): T[] {
  const result = migrate({ schemaVersion: fromVersion, teams }) as unknown as { teams: T[] }
  return result.teams
}

/**
 * Gap 4: structural validation of a document that has already been through
 * `migrate()`. `migrate()` itself only checks that `schemaVersion` is a
 * number and then casts — so a truncated or hand-edited plain file (the
 * `TMV-PLAIN` format is deliberately human-readable, see crypto.ts) could
 * load as a `Doc` that lies about its own shape. The app would then render
 * against it, and the next auto-save would write that gutted doc straight
 * back over the user's real file. This is the check that stops that.
 *
 * Returns the dotted path of the FIRST violation (`teams[0].members[3].id`)
 * or null when the shape is sound. Callers — crypto.ts's `decryptDocument`
 * and `parsePlain`, the only two Doc-producing load paths — turn a non-null
 * result into a `CorruptFileError` carrying that path, so the user gets an
 * actionable message instead of a crash.
 *
 * Deliberately NOT called from `migrate()`'s tail: `migrateTeams()` feeds
 * `migrate()` a shim doc with no prefs/nav/templates (see its comment), and
 * validating there would break team import.
 *
 * Structure only — never business rules. Enum membership (`status`, `plan`,
 * `color`, `palette`) and referential integrity (`assignee` naming a real
 * person) are NOT checked: thirteen migrations have left real files loose in
 * exactly those places, and refusing on them would reject documents that
 * open fine today. The bar here is "can the app render this without
 * crashing", not "is every value canonical".
 *
 * `prefs`, `nav`, `templates` and `teams` are all required rather than
 * tolerated-when-absent: no `MIGRATIONS` step ever creates one from scratch
 * (they only patch what's already there), so a document missing one has
 * never been openable in any released version — the shell reads all four
 * unguarded. Refusing it by name beats crashing halfway through a render.
 */
type FieldType = 'string' | 'id' | 'number' | 'boolean' | 'string|null' | 'any'

const PERSON_FIELDS: Record<string, FieldType> = {
  id: 'id', name: 'string', role: 'string', parentId: 'string|null', order: 'number', notes: 'string',
}
const ACTION_ITEM_FIELDS: Record<string, FieldType> = {
  id: 'id', summary: 'string', notes: 'string', status: 'string',
  dueDate: 'string|null', assignee: 'string', color: 'string|null', order: 'number',
}
const MILESTONE_FIELDS: Record<string, FieldType> = {
  id: 'id', date: 'string', title: 'string', done: 'boolean', followup: 'string',
}
const RISK_FIELDS: Record<string, FieldType> = {
  id: 'id', title: 'string', chance: 'number', impact: 'number',
  plan: 'string', followup: 'string', order: 'number', closed: 'boolean',
}
const ACTION_COLUMN_FIELDS: Record<string, FieldType> = {
  id: 'id', name: 'string', order: 'number',
}
/** A node of a person's `notePages` or a team's `noteTree`: one shape for both (types.ts's `NoteNode`). */
const NOTE_NODE_FIELDS: Record<string, FieldType> = {
  id: 'id', kind: 'string', title: 'string', parentId: 'string|null', order: 'number', body: 'string',
}
const TEMPLATE_FIELDS: Record<string, FieldType> = {
  id: 'id', name: 'string', scope: 'string', body: 'string',
}

const TEAM_COLLECTIONS: [string, Record<string, FieldType>][] = [
  ['stakeholders', PERSON_FIELDS], ['members', PERSON_FIELDS],
  ['actionItems', ACTION_ITEM_FIELDS], ['milestones', MILESTONE_FIELDS], ['risks', RISK_FIELDS],
]

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function fieldOk(value: unknown, type: FieldType): boolean {
  switch (type) {
    case 'id': return typeof value === 'string' && value !== ''
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'string|null': return value === null || typeof value === 'string'
    case 'any': return true
  }
}

/** Validates one array of same-shaped entities, returning the first bad path. */
function validateEntities(arr: unknown, spec: Record<string, FieldType>, path: string): string | null {
  if (!Array.isArray(arr)) return path
  for (let i = 0; i < arr.length; i++) {
    const entity: unknown = arr[i]
    if (!isPlainObject(entity)) return `${path}[${i}]`
    for (const [field, type] of Object.entries(spec)) {
      if (!fieldOk(entity[field], type)) return `${path}[${i}].${field}`
    }
  }
  return null
}

/** Every `ModuleRef['kind']` a favorite may carry (validateDoc checks it before anything dereferences the ref). */
const FAVORITE_KINDS: readonly string[] = ['daily', 'general', 'person', 'stakeholders', 'members', 'actions', 'milestones', 'risks']

export function validateDoc(raw: unknown): string | null {
  if (!isPlainObject(raw)) return 'document'
  if (!isPlainObject(raw.prefs)) return 'prefs'
  if (!isPlainObject(raw.nav)) return 'nav'
  // Required since schema 18; the browser copy is keyed by it.
  if (typeof raw.docId !== 'string' || !/^[0-9a-f]{32}$/.test(raw.docId)) return 'docId'

  const templatesBad = validateEntities(raw.templates, TEMPLATE_FIELDS, 'templates')
  if (templatesBad) return templatesBad

  // Required since schema 15 (MIGRATIONS[14] always creates it, and validateDoc
  // only ever sees a migrated doc). `ref` is checked structurally (a known
  // `kind` plus the detail that kind needs: a daily `date`, a person's
  // `personId` + `group`) so later code never dereferences a malformed one;
  // whether it still points at something real is deliberately not checked —
  // dead favorites are inert (core/favorites.ts).
  if (!Array.isArray(raw.favorites)) return 'favorites'
  for (let i = 0; i < raw.favorites.length; i++) {
    const fav: unknown = raw.favorites[i]
    const at = `favorites[${i}]`
    if (!isPlainObject(fav)) return at
    if (!fieldOk(fav.teamId, 'id')) return `${at}.teamId`
    if (!isPlainObject(fav.ref)) return `${at}.ref`
    const ref = fav.ref
    if (typeof ref.kind !== 'string' || !FAVORITE_KINDS.includes(ref.kind)) return `${at}.ref.kind`
    if (ref.kind === 'daily' && !fieldOk(ref.date, 'string')) return `${at}.ref.date`
    if (ref.kind === 'person') {
      if (!fieldOk(ref.personId, 'id')) return `${at}.ref.personId`
      if (ref.group !== 'stakeholders' && ref.group !== 'members') return `${at}.ref.group`
    }
    // Schema 21: which note of the person / team the favorite opens. Whether it still exists is not checked (dead = inert).
    if ((ref.kind === 'person' || ref.kind === 'general') && ref.noteId !== undefined && !fieldOk(ref.noteId, 'id')) return `${at}.ref.noteId`
  }

  // Required since schema 17. Dangling references (a note naming an id that is
  // not here) are legal: a damaged file must still open.
  if (!isPlainObject(raw.images)) return 'images'
  for (const [id, meta] of Object.entries(raw.images)) {
    const at = `images["${id}"]`
    if (!IMAGE_ID_RE.test(id) || !isPlainObject(meta)) return at
    if (typeof meta.mime !== 'string') return at
    for (const n of [meta.w, meta.h, meta.bytes]) {
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return at
    }
  }

  if (!Array.isArray(raw.teams)) return 'teams'
  for (let i = 0; i < raw.teams.length; i++) {
    const team: unknown = raw.teams[i]
    const at = `teams[${i}]`
    if (!isPlainObject(team)) return at
    if (!fieldOk(team.id, 'id')) return `${at}.id`
    if (!fieldOk(team.name, 'string')) return `${at}.name`

    for (const [key, spec] of TEAM_COLLECTIONS) {
      const bad = validateEntities(team[key], spec, `${at}.${key}`)
      if (bad) return bad
    }

    // Optional since schema 21 — validated only when present. Dangling or cyclic parentId is legal here: the tree
    // reads surface such a node at top level (a damaged file must still open).
    for (const group of ['stakeholders', 'members'] as const) {
      const people = team[group] as Record<string, unknown>[]
      for (let p = 0; p < people.length; p++) {
        if (people[p]!.notePages === undefined) continue
        const bad = validateEntities(people[p]!.notePages, NOTE_NODE_FIELDS, `${at}.${group}[${p}].notePages`)
        if (bad) return bad
      }
    }
    if (team.noteTree !== undefined) {
      const bad = validateEntities(team.noteTree, NOTE_NODE_FIELDS, `${at}.noteTree`)
      if (bad) return bad
    }

    // Optional since schema 12 — validated only when the team carries it.
    if (team.actionColumns !== undefined) {
      const bad = validateEntities(team.actionColumns, ACTION_COLUMN_FIELDS, `${at}.actionColumns`)
      if (bad) return bad
    }

    if (!isPlainObject(team.dailyNotes)) return `${at}.dailyNotes`
    for (const [date, body] of Object.entries(team.dailyNotes)) {
      if (typeof body !== 'string') return `${at}.dailyNotes["${date}"]`
    }
  }
  return null
}

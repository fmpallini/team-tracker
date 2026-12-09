// src/core/module-items.ts — the "jump to" row list shared by the pane module
// dropdown (ui/panes.ts) and the fast switch (core/switcher.ts), plus the
// title a Loc shows in a pane bar or favorite row. Lives in core/ (not
// ui/panes.ts) so the switcher can build rows for every team without core/
// importing from ui/. No DOM.
import type { Doc, Loc, ModuleRef, Team } from './types'
import { findTeam } from './document'
import { t, todayIso, formatDateWithWeekday, type Locale, type MsgKey } from './i18n'

import { findPersonNote, findTeamNode, notePath } from './notes'

/** Same item list feeds both the pane module dropdown and the Ctrl+Shift+K fast switch. */
export interface ModuleItem {
  label: string
  ref: ModuleRef
}

export const FIXED_MODULE_KEYS: { kind: 'stakeholders' | 'members' | 'actions' | 'milestones' | 'risks'; key: MsgKey }[] = [
  { kind: 'stakeholders', key: 'module_stakeholders' },
  { kind: 'members', key: 'module_members' },
  { kind: 'actions', key: 'module_actions' },
  { kind: 'milestones', key: 'module_milestones' },
  { kind: 'risks', key: 'module_risks' },
]

export function buildModuleItems(team: Team | null, locale: Locale): ModuleItem[] {
  const items: ModuleItem[] = [
    { label: t(locale, 'module_general_notes'), ref: { kind: 'general' } },
    { label: t(locale, 'module_daily'), ref: { kind: 'daily', date: todayIso() } },
  ]
  if (team) {
    for (const group of ['stakeholders', 'members'] as const) {
      for (const person of team[group]) {
        items.push({ label: person.name, ref: { kind: 'person', personId: person.id, group } })
      }
    }
  }
  // The cards are read straight off the team: teamRefCandidates would also build every note candidate (a tree
  // walk), which these rows never show; the fast switch's note rows build those once, and only for a query.
  for (const { kind, key } of FIXED_MODULE_KEYS) {
    items.push({ label: t(locale, key), ref: { kind } })
    if (!team || kind === 'stakeholders' || kind === 'members') continue
    const list = kind === 'actions'
      ? team.actionItems.map((i) => ({ id: i.id, title: i.summary }))
      : (kind === 'milestones' ? team.milestones : team.risks).map((c) => ({ id: c.id, title: c.title }))
    for (const c of list) items.push({ label: c.title, ref: { kind, itemId: c.id } })
  }
  return items
}

export function titleFor(doc: Doc, loc: Loc, locale: Locale): string {
  switch (loc.ref.kind) {
    case 'daily':
      return `${t(locale, 'module_daily')} · ${formatDateWithWeekday(loc.ref.date, locale)}`
    case 'general': {
      const base = t(locale, 'module_general_notes')
      const noteId = loc.ref.noteId
      const team = noteId === undefined ? undefined : findTeam(doc, loc.teamId)
      const node = team && noteId !== undefined ? findTeamNode(team, noteId) : undefined
      // The note's folder path (notePath), so two same-named notes in different folders read apart in the fast
      // switch and the pane title. Team notes itself, the reserved id, a folder or a dangling id: the bare title
      // (panes.ts rewrites the entry).
      return team && node && node.kind !== 'folder' ? `${base} › ${notePath(team, { kind: 'team', teamId: team.id }, node.id)}` : base
    }
    case 'person': {
      // `loc.ref` is narrowed to the 'person' variant here by the switch, but
      // that narrowing does not survive into the .find() callback below (TS
      // can't prove the property access is stable across a closure) — so we
      // capture the narrowed ref in a local const first.
      const ref = loc.ref
      const team = findTeam(doc, loc.teamId)
      const person = team?.[ref.group].find((p) => p.id === ref.personId)
      if (!person) return t(locale, 'module_person')
      const page = ref.noteId === undefined ? undefined : findPersonNote(person, ref.noteId)
      // Main, a folder or a dangling id: the person's name, as the general case gives a folder the bare title.
      return team && page && page.kind !== 'folder'
        ? notePath(team, { kind: 'person', teamId: loc.teamId, personId: person.id, group: ref.group }, page.id)
        : person.name
    }
    case 'stakeholders':
      return t(locale, 'module_stakeholders')
    case 'members':
      return t(locale, 'module_members')
    case 'actions':
      return t(locale, 'module_actions')
    case 'milestones':
      return t(locale, 'module_milestones')
    case 'risks':
      return t(locale, 'module_risks')
  }
}

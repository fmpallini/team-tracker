// e2e/multi-notes.spec.ts — several notes per person, a tree of notes and folders per team, in a real Chromium.
//
// The unit tests cover the pieces (core/notes.ts, the side list, the breadcrumb, the transfers) in jsdom. Here the
// whole path runs where only a browser can: a schema-20 file migrating on open, the side list's dialogs, menus and
// Undo toasts, @-mentions picked from the dropdown and followed, the breadcrumb's menus laid out in a real module bar
// (and still reachable when a deep path crowds it), native drag and drop in the side list, an image in a new note
// going through Lock/Close and back, and the list's collapse kept across a reopen. Round 2 adds: folders in a
// person's notes, one collapse state per pane side shared with the daily calendar (Alt+C, a module switch, a reload),
// Show in list picking the folder, the backlinks chip on the open row or under the toggle, a round-1 file's flat
// person pages, and a breadcrumb whose last-step ▾ only switches notes.
//
// Fixtures are password-less `TMV-PLAIN2` files written to OPFS and opened through the picker shim (e2e/CLAUDE.md).
// The file text goes to the page as one string and is encoded there: no byte arrays through evaluate.
import { test, expect, type Page, type Locator } from '@playwright/test'
import { E2E_BASE_URL } from '../playwright.config'
import { installOpfsPickerShim, readOpfsFile, setNextOpenName } from './opfs-shim'
import { blockUpdateCheck, clearBrowserCopy, liveDatabaseDump, lockClose, openModule, reopenLastPlain, waitForWritable } from './helpers'
import { createEmptyDocument, createEmptyTeam, SCHEMA_VERSION } from '../src/core/document'
import type { Doc, ModuleRef, NoteNode, Person } from '../src/core/types'

const FILE = 'notes.tmv'
const ALPHA = 'team-alpha'
const BETA = 'team-beta'

function person(id: string, name: string, notes = '', notePages?: NoteNode[]): Person {
  return { id, name, role: '', parentId: null, order: 0, notes, ...(notePages ? { notePages } : {}) }
}

// One node shape for a person's notes and a team's (schema 21): every fixture node carries kind and parentId. Only
// the round-1 fixture below builds pages without them, on purpose.
const folder = (id: string, title: string, parentId: string | null, order: number): NoteNode =>
  ({ id, kind: 'folder', title, parentId, order, body: '' })
const note = (id: string, title: string, parentId: string | null, order: number, body = ''): NoteNode =>
  ({ id, kind: 'note', title, parentId, order, body })

/** Two teams: Alpha (Ana, Bruno) and Beta (Carla), Alpha open in one full-width pane at `ref`. Schema 21. */
function buildDoc(ref: ModuleRef, edit: (doc: Doc) => void = () => {}): Doc {
  const doc = createEmptyDocument('en-US')
  const alpha = createEmptyTeam(ALPHA, 'Alpha', '🅰️', 'en-US')
  alpha.members.push(person('p-ana', 'Ana', '', []), { ...person('p-bruno', 'Bruno', '', []), order: 1 })
  const beta = createEmptyTeam(BETA, 'Beta', '🅱️', 'en-US')
  beta.members.push(person('p-carla', 'Carla', '', []))
  doc.teams.push(alpha, beta)
  doc.nav.activeTeamId = ALPHA
  doc.nav.focusedPane = 0
  doc.nav.split = false
  doc.nav.teamSplit = { [ALPHA]: false }
  doc.nav.panes = [{ history: [{ teamId: ALPHA, ref }], index: 0 }, { history: [], index: -1 }]
  edit(doc)
  return doc
}

/**
 * The same document as a schema-20 build wrote it: one note per person (`notes`), one general note per team
 * (`generalNotes`), and none of schema 21's fields (notePages, noteTree, the notes list's nav state). `edit` runs on
 * the schema-21 build first (e.g. a split view).
 */
function buildSchema20Doc(calendarCollapsed = false, edit: (doc: Doc) => void = () => {}): Record<string, unknown> {
  const doc = buildDoc({ kind: 'person', personId: 'p-ana', group: 'members' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notes = 'Ana main text, from before notes had pages'
    alpha.generalNotes = 'Alpha team text, from before the note tree'
    edit(d)
  }) as unknown as Record<string, unknown>
  doc.schemaVersion = 20
  const nav = doc.nav as Record<string, unknown>
  // Schema 20 kept the calendar's collapse alone; schema 21 made it one state per side.
  delete nav.sideCollapsed
  nav.calendarCollapsed = calendarCollapsed
  delete nav.collapsedNoteFolders
  for (const team of doc.teams as Record<string, unknown>[]) {
    delete team.noteTree
    for (const p of team.members as Record<string, unknown>[]) delete p.notePages
  }
  return doc
}

/** `doc` as a password-less v2 file: the tag, the `{doc, index}` envelope on one line, then an (empty) blob area. */
function plainFile(doc: unknown): string {
  return `TMV-PLAIN2\n${JSON.stringify({ doc, index: {} })}\n`
}

/** Writes `doc` to OPFS as FILE (encoded in the page) and opens it from the start screen. */
async function openFixture(page: Page, doc: unknown, viewport?: { width: number; height: number }): Promise<void> {
  await installOpfsPickerShim(page)
  await blockUpdateCheck(page)
  if (viewport) await page.setViewportSize(viewport)
  await page.goto(`${E2E_BASE_URL}/app.html`)
  await page.evaluate(async ({ name, text }) => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle(name, { create: true })
    const writable = await handle.createWritable()
    await writable.write(new TextEncoder().encode(text))
    await writable.close()
  }, { name: FILE, text: plainFile(doc) })
  await setNextOpenName(page, FILE)
  await page.getByRole('button', { name: /Open/ }).first().click()
  await expect(page.locator('.tt-shell')).toBeVisible()
  await waitForWritable(page)
}

const pane0 = (page: Page): Locator => page.locator('.tt-pane[data-pane-idx="0"]')
const list = (pane: Locator): Locator => pane.locator('.tt-notes-list')
const rows = (pane: Locator): Locator => pane.locator('.tt-notes-list-row')
const row = (pane: Locator, title: string): Locator =>
  pane.locator('.tt-notes-list-row', { has: pane.page().locator('.tt-notes-list-title', { hasText: new RegExp(`^${title.replace(/[()]/g, '\\$&')}$`) }) })
const crumbCurrent = (pane: Locator): Locator => pane.locator('.tt-pane-crumb-current')
const undoButton = (page: Page): Locator => page.locator('.tt-toast:not(.tt-toast-leaving) .tt-toast-action')
const menuItem = (page: Page, label: string): Locator => page.locator('.tt-context-menu .tt-context-menu-item', { hasText: label })

/** The rows' titles, top to bottom. */
async function rowTitles(pane: Locator): Promise<string[]> {
  return pane.locator('.tt-notes-list-row .tt-notes-list-title').allTextContents()
}

/** Fills the note name dialog (New note / New folder / Rename) and saves it. */
async function nameDialog(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[name="tt-note-name"]').fill(name)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
}

/** Opens a row's ⋯ menu and picks `label`. */
async function rowMenu(pane: Locator, title: string, label: string): Promise<void> {
  const r = row(pane, title)
  await r.hover()
  await r.locator('.tt-notes-list-more-btn').click()
  await menuItem(pane.page(), label).click()
}

/** Types into the pane's editor after its current content and lets the debounced commit land. */
async function typeAtEnd(pane: Locator, text: string): Promise<void> {
  const editor = pane.locator('.editor')
  await editor.click()
  await pane.page().keyboard.press('Control+End')
  await pane.page().keyboard.type(text)
  await pane.page().waitForTimeout(400)
}

test('opens a schema-20 file with person and general notes intact as Main and Team notes', async ({ page }) => {
  await openFixture(page, buildSchema20Doc())
  const pane = pane0(page)

  // Ana's one note is her Main: the side list pins it first, current, with the 1:1s badge; the breadcrumb ends at her name.
  await expect(pane.locator('.editor')).toContainText('Ana main text, from before notes had pages')
  await expect(pane.locator('.tt-notes-list-heading')).toHaveText("Ana's notes")
  expect(await rowTitles(pane)).toEqual(['Main'])
  await expect(row(pane, 'Main')).toHaveAttribute('aria-current', 'page')
  await expect(row(pane, 'Main').locator('.tt-notes-list-badge')).toHaveText('1:1s')
  await expect(crumbCurrent(pane)).toHaveText('Ana')
  await expect(pane.locator('.tt-person-header-one-on-one-btn')).toBeVisible()

  // The team's one general note is Team notes.
  await openModule(pane, 'General notes')
  await expect(pane.locator('.editor')).toContainText('Alpha team text, from before the note tree')
  expect(await rowTitles(pane)).toEqual(['Team notes'])
  await expect(row(pane, 'Team notes')).toHaveAttribute('aria-current', 'page')

  // Lock/Close writes the migrated document: the current schema, both texts where they were, the new collections empty.
  await lockClose(page)
  const text = new TextDecoder().decode(new Uint8Array(await readOpfsFile(page, FILE)))
  expect(text.startsWith('TMV-PLAIN2\n')).toBe(true)
  const saved = JSON.parse(text.slice('TMV-PLAIN2\n'.length, text.indexOf('\n', 'TMV-PLAIN2\n'.length))).doc as Doc
  expect(saved.schemaVersion).toBe(SCHEMA_VERSION)
  const alpha = saved.teams.find((tm) => tm.id === ALPHA)!
  expect(alpha.members[0]!.notes).toBe('Ana main text, from before notes had pages')
  expect(alpha.members[0]!.notePages).toEqual([])
  expect(alpha.generalNotes).toBe('Alpha team text, from before the note tree')
  expect(alpha.noteTree).toEqual([])
})

test('person: add, rename, reorder, delete + Undo a note; New 1:1 only on Main', async ({ page }) => {
  await openFixture(page, buildSchema20Doc())
  const pane = pane0(page)
  const oneOnOne = pane.locator('.tt-person-header-one-on-one-btn')

  // Add: the name comes first, then the new note opens, last in the list, without the 1:1 button.
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Career plan')
  await expect(crumbCurrent(pane)).toHaveText('Career plan')
  await expect(row(pane, 'Career plan')).toHaveAttribute('aria-current', 'page')
  await expect(oneOnOne).toHaveCount(0)
  await typeAtEnd(pane, 'Grow into tech lead')

  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Feedback')
  expect(await rowTitles(pane)).toEqual(['Main', 'Career plan', 'Feedback'])

  // Rename through the row's menu.
  await rowMenu(pane, 'Feedback', 'Rename')
  await nameDialog(page, 'Feedback log')
  expect(await rowTitles(pane)).toEqual(['Main', 'Career plan', 'Feedback log'])
  await expect(crumbCurrent(pane)).toHaveText('Feedback log')

  // Reorder from the keyboard (Ctrl+↑ on the focused row); Main stays pinned first.
  await row(pane, 'Feedback log').focus()
  await page.keyboard.press('Control+ArrowUp')
  expect(await rowTitles(pane)).toEqual(['Main', 'Feedback log', 'Career plan'])
  await page.keyboard.press('Control+ArrowUp') // already first after Main: nothing moves above it
  expect(await rowTitles(pane)).toEqual(['Main', 'Feedback log', 'Career plan'])

  // Delete: no confirm, an Undo toast; Undo brings the note back with its text.
  await rowMenu(pane, 'Career plan', 'Delete')
  expect(await rowTitles(pane)).toEqual(['Main', 'Feedback log'])
  await expect(undoButton(page)).toHaveText('Undo')
  await undoButton(page).click()
  await expect(row(pane, 'Career plan')).toBeVisible()
  expect(await rowTitles(pane)).toEqual(['Main', 'Feedback log', 'Career plan'])
  await row(pane, 'Career plan').click()
  await expect(pane.locator('.editor')).toContainText('Grow into tech lead')
  await expect(oneOnOne).toHaveCount(0)

  // Main has the 1:1 button; Alt+O on another note goes to Main and starts the 1:1 there.
  await row(pane, 'Main').click()
  await expect(oneOnOne).toBeVisible()
  await expect(row(pane, 'Main').locator('.tt-notes-list-more-btn')).toBeVisible()
  await row(pane, 'Career plan').click()
  await expect(crumbCurrent(pane)).toHaveText('Career plan')
  await pane.locator('.editor').click()
  await page.keyboard.press('Alt+o')
  await expect(crumbCurrent(pane)).toHaveText('Ana')
  await expect(pane.locator('.editor')).toContainText('How are they')
  await expect(pane.locator('.editor')).toContainText('Ana main text, from before notes had pages')
})

test('team: folders, nested note, collapse folder, delete folder + Undo', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'general' }))
  const pane = pane0(page)

  // A new folder is selected in the list, so the next new folder and note go inside it.
  await pane.locator('.tt-notes-list-new-folder').click()
  await nameDialog(page, 'Projects')
  await expect(row(pane, 'Projects')).toBeFocused()
  await pane.locator('.tt-notes-list-new-folder').click()
  await nameDialog(page, 'Ingress')
  await expect(row(pane, 'Ingress')).toBeFocused()
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Kickoff')

  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress', 'Kickoff'])
  await expect(row(pane, 'Projects')).toHaveAttribute('aria-level', '1')
  await expect(row(pane, 'Ingress')).toHaveAttribute('aria-level', '2')
  await expect(row(pane, 'Kickoff')).toHaveAttribute('aria-level', '3')
  await expect(row(pane, 'Kickoff')).toHaveAttribute('aria-current', 'page')
  await expect(crumbCurrent(pane)).toHaveText('Kickoff')
  await typeAtEnd(pane, 'Agenda for the kickoff')

  // A second note beside the open one (the open note's folder, since a note row is selected now).
  await row(pane, 'Kickoff').click()
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Retro')
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress', 'Kickoff', 'Retro'])
  await expect(row(pane, 'Retro')).toHaveAttribute('aria-level', '3')

  // Collapse: a click on a folder closes it (its contents leave the list) and opens it again.
  await row(pane, 'Projects').click()
  await expect(row(pane, 'Projects')).toHaveAttribute('aria-expanded', 'false')
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects'])
  await row(pane, 'Projects').click()
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress', 'Kickoff', 'Retro'])

  // Deleting the folder takes its contents (and the open note: the pane goes to Team notes); Undo restores all.
  await row(pane, 'Kickoff').click()
  await rowMenu(pane, 'Projects', 'Delete')
  expect(await rowTitles(pane)).toEqual(['Team notes'])
  await expect(row(pane, 'Team notes')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.tt-toast:not(.tt-toast-leaving)', { hasText: 'Folder deleted with 2 notes' })).toBeVisible()
  await undoButton(page).click()
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress', 'Kickoff', 'Retro'])
  await row(pane, 'Kickoff').click()
  await expect(pane.locator('.editor')).toContainText('Agenda for the kickoff')
})

test('mention a person note and Team notes, hover shows the path, click opens it', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'general', noteId: 'n-kickoff' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notePages = [note('pn-career', 'Career plan', null, 0, 'Ana wants to lead')]
    alpha.generalNotes = 'The team page'
    alpha.noteTree = [folder('f-projects', 'Projects', null, 0), note('n-kickoff', 'Q1 kickoff', 'f-projects', 0)]
  }))
  const pane = pane0(page)
  const editor = pane.locator('.editor')
  await expect(crumbCurrent(pane)).toHaveText('Q1 kickoff')

  // The picker lists the person note with its path (owner › note) muted; picking it inserts a chip named by the note.
  await editor.click()
  await page.keyboard.type('See @Career')
  const careerItem = page.locator('.tt-atref-item', { hasText: 'Career plan' })
  await expect(careerItem).toBeVisible()
  await expect(careerItem.locator('.tt-atref-path')).toHaveText('Ana › Career plan')
  await careerItem.click()
  const careerChip = editor.locator('a.ref[data-ref="pnote:pn-career"]')
  await expect(careerChip).toHaveText('@Career plan')
  // The hover title: the path first, then the generic Ctrl+click hint on the next line.
  await expect(careerChip).toHaveAttribute('title', /^Ana › Career plan\n/)

  // Team notes, the fixed note, is mentionable too.
  await page.keyboard.type(' and @Team')
  await page.locator('.tt-atref-item', { hasText: 'Team notes' }).first().click()
  const teamChip = editor.locator('a.ref[data-ref="tnote:main"]')
  await expect(teamChip).toHaveText('@Team notes')
  await page.waitForTimeout(400)

  // A team note mentioned elsewhere shows its folder path on hover. Picked from Team notes, so the kickoff chip is live.
  await teamChip.click()
  await expect(row(pane, 'Team notes')).toHaveAttribute('aria-current', 'page')
  await expect(pane.locator('.editor')).toContainText('The team page')
  await typeAtEnd(pane, ' @Q1')
  await page.locator('.tt-atref-item', { hasText: 'Q1 kickoff' }).first().click()
  const kickoffChip = pane.locator('.editor a.ref[data-ref="tnote:n-kickoff"]')
  await expect(kickoffChip).toHaveText('@Q1 kickoff')
  await expect(kickoffChip).toHaveAttribute('title', /^Projects › Q1 kickoff\n/)
  await page.waitForTimeout(400)

  // Following the chips: back to Q1 kickoff, then the person note opens in the person's notes.
  await kickoffChip.click()
  await expect(crumbCurrent(pane)).toHaveText('Q1 kickoff')
  await pane.locator('.editor a.ref[data-ref="pnote:pn-career"]').click()
  await expect(pane.locator('.tt-person-header')).toBeVisible()
  await expect(crumbCurrent(pane)).toHaveText('Career plan')
  await expect(pane.locator('.editor')).toContainText('Ana wants to lead')
  // Its backlinks chip counts the mention just made.
  await expect(pane.locator('.tt-backlinks-chip')).toHaveText(/1/)
})

test('breadcrumb: name step returns to Main; folder step menu opens a sibling note; Show in list', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notes = 'Ana main'
    alpha.members[0]!.notePages = [note('pn-career', 'Career plan', null, 0, 'Career body')]
    alpha.noteTree = [
      folder('f-projects', 'Projects', null, 0),
      folder('f-ingress', 'Ingress', 'f-projects', 0),
      note('n-kickoff', 'Kickoff', 'f-ingress', 0, 'Kickoff body'),
      note('n-retro', 'Retro', 'f-ingress', 1, 'Retro body'),
      note('n-roadmap', 'Roadmap', 'f-projects', 1),
    ]
  }))
  const pane = pane0(page)

  // Person: › Ana › Career plan ▾; the name step opens Main.
  await expect(crumbCurrent(pane)).toHaveText('Career plan')
  await pane.locator('.tt-pane-crumb-person').click()
  await expect(crumbCurrent(pane)).toHaveText('Ana')
  await expect(pane.locator('.editor')).toContainText('Ana main')
  await expect(pane.locator('.tt-pane-crumb-person')).toHaveCount(0)
  // The ▾ switches between her notes (the current one checked) and back.
  await pane.locator('.tt-pane-crumb-menu').click()
  await expect(menuItem(page, 'Main').locator('.tt-context-menu-check')).toHaveText('✓')
  await menuItem(page, 'Career plan').click()
  await expect(crumbCurrent(pane)).toHaveText('Career plan')

  // Team: › Projects › Ingress › Kickoff ▾. A folder step's menu lists its contents; a note there opens.
  await openModule(pane, 'General notes')
  await row(pane, 'Kickoff').click()
  await expect(crumbCurrent(pane)).toHaveText('Kickoff')
  const folderStep = (title: string): Locator => pane.locator('.tt-pane-crumb-folder:visible', { hasText: title })
  await expect(folderStep('Projects')).toBeVisible()
  await folderStep('Ingress').click()
  await expect(menuItem(page, 'Kickoff')).toBeVisible()
  await menuItem(page, 'Retro').click()
  await expect(crumbCurrent(pane)).toHaveText('Retro')
  await expect(pane.locator('.editor')).toContainText('Retro body')

  // A sub-folder in a folder menu shows its contents in the same menu.
  await folderStep('Projects').click()
  await expect(menuItem(page, 'Roadmap')).toBeVisible()
  await menuItem(page, 'Ingress').click()
  await expect(menuItem(page, 'Kickoff')).toBeVisible()
  await page.keyboard.press('Escape')

  // Show in list: with Ingress and Projects both closed and the list folded, it unfolds the list and opens the
  // folder's ancestors (Projects) but not the folder itself, then focuses and picks its row, while the pane stays
  // on its note (hidden inside the still-closed Ingress).
  await row(pane, 'Ingress').click()
  await expect(row(pane, 'Ingress')).toHaveAttribute('aria-expanded', 'false')
  await row(pane, 'Projects').click()
  await expect(row(pane, 'Projects')).toHaveAttribute('aria-expanded', 'false')
  await expect(row(pane, 'Ingress')).toHaveCount(0)
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await folderStep('Ingress').click()
  await menuItem(page, 'Show in list').click()
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  await expect(row(pane, 'Projects')).toHaveAttribute('aria-expanded', 'true')
  await expect(row(pane, 'Ingress')).toHaveAttribute('aria-expanded', 'false')
  await expect(row(pane, 'Ingress')).toBeFocused()
  await expect(row(pane, 'Ingress')).toHaveClass(/tt-notes-list-picked/)
  await expect(row(pane, 'Ingress')).toBeInViewport()
  await expect(row(pane, 'Retro')).toHaveCount(0)
  await expect(crumbCurrent(pane)).toHaveText('Retro')
  await expect(pane.locator('.editor')).toContainText('Retro body')
})

test('move a person note to another person, then a folder to another team; mentions flattened; Undo restores', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notePages = [note('pn-career', 'Career plan', null, 0, 'Talk to @[Bruno](person:p-bruno)')]
    alpha.generalNotes = 'Links: @[Career plan](pnote:pn-career) and @[Ingress](tnote:n-ingress)'
    alpha.noteTree = [folder('f-projects', 'Projects', null, 0), note('n-ingress', 'Ingress', 'f-projects', 0, 'Owner @[Ana](person:p-ana)')]
  }))
  const pane = pane0(page)
  const dialog = page.getByRole('dialog')
  const personStep = pane.locator('.tt-pane-crumb-person')

  // Duplicate (from the side list's row menu; the breadcrumb only navigates or creates): a copy right after the
  // original, "(copy)" in its title, no Undo.
  await rowMenu(pane, 'Career plan', 'Duplicate')
  expect(await rowTitles(pane)).toEqual(['Main', 'Career plan', 'Career plan (copy)'])
  await row(pane, 'Career plan (copy)').click()
  await expect(pane.locator('.editor a.ref[data-ref="person:p-bruno"]')).toHaveText('@Bruno')

  // Move to another person of the team: the pane follows the note; Undo puts it back with Ana.
  const moveCareerToBruno = async (): Promise<void> => {
    await rowMenu(pane, 'Career plan', 'Move to…')
    await dialog.locator('select').nth(1).selectOption({ label: 'Bruno' })
    await dialog.getByRole('button', { name: 'Move' }).click()
    await expect(dialog).toBeHidden()
  }
  await row(pane, 'Career plan').click()
  await moveCareerToBruno()
  await expect(personStep).toHaveText('Bruno')
  await expect(crumbCurrent(pane)).toHaveText('Career plan')
  await expect(pane.locator('.tt-notes-list-heading')).toHaveText("Bruno's notes")
  await expect(page.locator('.tt-toast:not(.tt-toast-leaving)', { hasText: 'Moved to Bruno' })).toBeVisible()
  await undoButton(page).click()
  await expect(personStep).toHaveText('Ana')
  expect(await rowTitles(pane)).toEqual(['Main', 'Career plan', 'Career plan (copy)'])

  // Moved for good this time: within the team, a mention of it stays live and its hover path names the new owner.
  await moveCareerToBruno()
  await expect(personStep).toHaveText('Bruno')
  await openModule(pane, 'General notes')
  const careerChip = pane.locator('.editor a.ref[data-ref="pnote:pn-career"]')
  await expect(careerChip).toHaveText('@Career plan')
  await expect(careerChip).toHaveAttribute('title', /^Bruno › Career plan\n/)
  await expect(pane.locator('.editor a.ref[data-ref="tnote:n-ingress"]')).toHaveText('@Ingress')

  // A folder to another team. The pane was on a note inside it, so it lands on Team notes, where the mention of
  // the moved note is now struck-out text; Undo restores the folder and the mention.
  const moveProjectsToBeta = async (): Promise<void> => {
    await rowMenu(pane, 'Projects', 'Move to…')
    await dialog.locator('select').first().selectOption(BETA)
    await expect(dialog.locator('select').nth(1)).toHaveValue('@top')
    await dialog.getByRole('button', { name: 'Move' }).click()
    await expect(dialog).toBeHidden()
  }
  await row(pane, 'Ingress').click()
  await expect(crumbCurrent(pane)).toHaveText('Ingress')
  await moveProjectsToBeta()
  await expect(row(pane, 'Team notes')).toHaveAttribute('aria-current', 'page')
  expect(await rowTitles(pane)).toEqual(['Team notes'])
  await expect(pane.locator('.editor a.ref[data-ref="tnote:n-ingress"]')).toHaveCount(0)
  await expect(pane.locator('.editor .tt-unlinked-ref')).toHaveText('Ingress')
  await expect(page.locator('.tt-toast:not(.tt-toast-leaving)', { hasText: 'Moved to Beta' })).toBeVisible()
  await undoButton(page).click()
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress'])
  // The open Team notes shows the mention live again at once, and typing there right away keeps it.
  await expect(pane.locator('.editor a.ref[data-ref="tnote:n-ingress"]')).toHaveText('@Ingress')
  await typeAtEnd(pane, ' typed after the Undo')
  await row(pane, 'Ingress').click()
  await expect(pane.locator('.editor a.ref[data-ref="person:p-ana"]')).toHaveText('@Ana')
  await row(pane, 'Team notes').click()
  await expect(pane.locator('.editor a.ref[data-ref="tnote:n-ingress"]')).toHaveText('@Ingress')

  // Moved for good: in Beta the mention inside the note is plain text (Ana is not Beta's).
  await row(pane, 'Ingress').click()
  await moveProjectsToBeta()
  await page.keyboard.press('Alt+2')
  await openModule(pane, 'General notes')
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Projects', 'Ingress'])
  await row(pane, 'Ingress').click()
  await expect(pane.locator('.editor')).toContainText('Owner Ana')
  await expect(pane.locator('.editor a.ref')).toHaveCount(0)
})

/** Defines `window.__ttPicFile(w, h)` in the page: a small gradient PNG made there (no bytes through Playwright). */
async function installPicMaker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __ttPicFile: (w: number, h: number) => Promise<File> }).__ttPicFile = async (w, h) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const g = c.getContext('2d')!
      const grad = g.createLinearGradient(0, 0, w, h)
      grad.addColorStop(0, '#c0392b')
      grad.addColorStop(1, '#2980b9')
      g.fillStyle = grad
      g.fillRect(0, 0, w, h)
      const blob: Blob = await new Promise((resolve) => c.toBlob((b) => resolve(b!), 'image/png'))
      return new File([blob], 'shot.png', { type: 'image/png' })
    }
  })
}

/** Pastes a picture made in the page at the end of the pane's editor. */
async function pastePicture(pane: Locator): Promise<void> {
  await pane.locator('.editor').evaluate(async (ed) => {
    ed.focus()
    const sel = getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(ed.lastElementChild ?? ed)
    r.collapse(false)
    sel.addRange(r)
    const dt = new DataTransfer()
    dt.items.add(await (window as unknown as { __ttPicFile: (w: number, h: number) => Promise<File> }).__ttPicFile(320, 200))
    ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
}

test('an image pasted into a team note survives Lock and reopen', async ({ page }) => {
  await installPicMaker(page)
  await openFixture(page, buildDoc({ kind: 'general' }))
  const pane = pane0(page)
  const pictures = pane.locator('.editor .tt-img img')

  // A person's extra note gets one too (both are note fields the save must keep images for).
  await openModule(pane, 'Members')
  await pane.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Sketches')
  await pastePicture(pane)
  await expect(pictures).toHaveCount(1)

  await openModule(pane, 'General notes')
  await pane.locator('.tt-notes-list-new-folder').click()
  await nameDialog(page, 'Design')
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Diagrams')
  await expect(crumbCurrent(pane)).toHaveText('Diagrams')
  await typeAtEnd(pane, 'The ingress diagram')
  await pastePicture(pane)
  await expect(pictures).toHaveCount(1)
  await page.waitForTimeout(500)

  await lockClose(page)
  await clearBrowserCopy(page) // the pictures must come back from the file, not from the browser's copy
  await reopenLastPlain(page)
  await expect(crumbCurrent(pane)).toHaveText('Diagrams')
  await expect(pictures).toHaveCount(1)
  await expect.poll(() => pictures.first().evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)

  await openModule(pane, 'Members')
  await pane.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  await row(pane, 'Sketches').click()
  await expect(pictures).toHaveCount(1)
  await expect.poll(() => pictures.first().evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
})

test('side list collapse persists across reopen', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'general' }))
  const pane = pane0(page)
  const toggle = pane.locator('.tt-notes-list-toggle')
  // An edit first, so the close writes the file as the app does (the fixture is hand-made, without the app's stamp).
  await typeAtEnd(pane, 'Edited')
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  await toggle.click()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await lockClose(page)
  await reopenLastPlain(page)
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  // One setting for person and team notes alike.
  await openModule(pane, 'Members')
  await pane.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  // Navigation state, like the calendar's fold: never an edit, so a close with nothing else changed skips the file
  // write, and the reopen takes it from the browser's copy of the document.
  await lockClose(page)
  await reopenLastPlain(page)
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
})

/**
 * Asserts `target` is drawn whole inside `bar` and is what a click at its center, and near either end, would hit:
 * nothing covers it and no overflow clips it.
 */
async function expectReachable(target: Locator, bar: Locator): Promise<void> {
  await expect(target).toBeVisible()
  const box = (await target.boundingBox())!
  const barBox = (await bar.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(barBox.x - 0.5)
  expect(box.x + box.width).toBeLessThanOrEqual(barBox.x + barBox.width + 0.5)
  expect(box.y).toBeGreaterThanOrEqual(barBox.y - 0.5)
  expect(box.y + box.height).toBeLessThanOrEqual(barBox.y + barBox.height + 0.5)
  const hits = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const y = r.top + r.height / 2
    return [r.left + 2, r.left + r.width / 2, r.right - 2].map((x) => {
      const hit = document.elementFromPoint(x, y)
      return !!hit && (hit === el || el.contains(hit))
    })
  })
  expect(hits).toEqual([true, true, true])
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test(`breadcrumb: a note 4 folders deep keeps its title and ▾ in reach (${viewport.width}px)`, async ({ page }) => {
    await openFixture(page, buildDoc({ kind: 'general', noteId: 'n-deep' }, (d) => {
      d.teams[0]!.noteTree = [
        folder('f1', 'Engineering organization', null, 0),
        folder('f2', 'Platform and infrastructure', 'f1', 0),
        folder('f3', 'Ingress controller migration', 'f2', 0),
        folder('f4', 'First quarter planning', 'f3', 0),
        note('n-deep', 'Kickoff meeting with every stakeholder', 'f4', 0),
        note('n-other', 'Retro', 'f4', 1),
      ]
    }), viewport)
    const pane = pane0(page)
    const bar = pane.locator('.tt-pane-bar')
    await expect(crumbCurrent(pane)).toHaveText('Kickoff meeting with every stakeholder')
    await expectReachable(crumbCurrent(pane), bar)
    await expectReachable(pane.locator('.tt-pane-crumb-menu'), bar)
    // The crowded path takes no room from the bar's own buttons on the right (favorite, split).
    for (const btn of await pane.locator('.tt-pane-bar-right button').all()) await expectReachable(btn, bar)
    // The visible folder steps are in reach too (the full path, or `…` and the last folder when folded).
    for (const step of await pane.locator('.tt-pane-crumb-folder:visible, .tt-pane-crumb-ellipsis:visible').all()) {
      await expectReachable(step, bar)
    }
    await pane.locator('.tt-pane-crumb-menu').click()
    await expect(menuItem(page, 'Kickoff meeting with every stakeholder').locator('.tt-context-menu-check')).toHaveText('✓')
    await menuItem(page, 'Retro').click()
    await expect(crumbCurrent(pane)).toHaveText('Retro')
  })
}

test('side list drag: a row dropped above another reorders it, dropped on a folder goes inside', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'general' }, (d) => {
    d.teams[0]!.noteTree = [
      note('n-a', 'Alpha note', null, 0),
      note('n-b', 'Beta note', null, 1),
      note('n-c', 'Gamma note', null, 2),
      folder('f-arch', 'Archive', null, 3),
      note('n-old', 'Old', 'f-arch', 0),
    ]
  }))
  const pane = pane0(page)
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Alpha note', 'Beta note', 'Gamma note', 'Archive', 'Old'])

  // Onto the top edge of a note: before it.
  await row(pane, 'Gamma note').dragTo(row(pane, 'Alpha note'), { targetPosition: { x: 40, y: 3 } })
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Gamma note', 'Alpha note', 'Beta note', 'Archive', 'Old'])

  // Onto the middle of a folder: inside it, last.
  const archive = row(pane, 'Archive')
  const h = (await archive.boundingBox())!.height
  await row(pane, 'Beta note').dragTo(archive, { targetPosition: { x: 40, y: h / 2 } })
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Gamma note', 'Alpha note', 'Archive', 'Old', 'Beta note'])
  await expect(row(pane, 'Beta note')).toHaveAttribute('aria-level', '2')

  // Onto the bottom edge of a note: after it (out of the folder again, to the top level).
  await row(pane, 'Beta note').dragTo(row(pane, 'Gamma note'), { targetPosition: { x: 40, y: h - 3 } })
  expect(await rowTitles(pane)).toEqual(['Team notes', 'Gamma note', 'Beta note', 'Alpha note', 'Archive', 'Old'])
  await expect(row(pane, 'Beta note')).toHaveAttribute('aria-level', '1')

  // A person's flat list too.
  await openModule(pane, 'Members')
  await pane.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  for (const name of ['One', 'Two', 'Three']) {
    await pane.locator('.tt-notes-list-new-note').click()
    await nameDialog(page, name)
  }
  expect(await rowTitles(pane)).toEqual(['Main', 'One', 'Two', 'Three'])
  await row(pane, 'Three').dragTo(row(pane, 'One'), { targetPosition: { x: 40, y: 3 } })
  expect(await rowTitles(pane)).toEqual(['Main', 'Three', 'One', 'Two'])
})

test('split view: a note deleted from one pane while the other shows it; Undo relinks the mention there and typing keeps it', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-goals' }, (d) => {
    const ana = d.teams[0]!.members[0]!
    ana.notes = 'See @[Career plan](pnote:pn-career)'
    ana.notePages = [note('pn-career', 'Career plan', null, 0, 'grow'), note('pn-goals', 'Goals', null, 1)]
    d.nav.split = true
    d.nav.teamSplit = { [ALPHA]: true }
    d.nav.panes[1] = { history: [{ teamId: ALPHA, ref: { kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' } }], index: 0 }
  }), { width: 1600, height: 900 })
  const left = pane0(page)
  const right = page.locator('.tt-pane[data-pane-idx="1"]')
  await expect(crumbCurrent(left)).toHaveText('Goals')
  await expect(crumbCurrent(right)).toHaveText('Career plan')

  await rowMenu(left, 'Career plan', 'Delete')
  // The right pane went to Ana's Main before the delete, so its mention is flattened in place, not remounted flat.
  await expect(crumbCurrent(right)).toHaveText('Ana')
  await expect(right.locator('.editor .tt-unlinked-ref')).toHaveText('Career plan')
  await undoButton(page).click()
  const chip = right.locator('.editor a.ref[data-ref="pnote:pn-career"]')
  await expect(chip).toHaveText('@Career plan')
  await typeAtEnd(right, ' and more')
  // Remounted from the store: the mention is still there.
  await openModule(right, 'General notes')
  await expect(right.locator('.tt-person-header')).toHaveCount(0)
  await right.locator('.tt-pane-back-btn').click()
  await expect(crumbCurrent(right)).toHaveText('Ana')
  await expect(chip).toHaveText('@Career plan')
  await expect(right.locator('.editor')).toContainText('and more')
})

// --- Round 2 ---------------------------------------------------------------------------------------------------------

/** Splits the view (Alpha), the right pane at `right`. */
function splitRight(d: Doc, right: ModuleRef): void {
  d.nav.split = true
  d.nav.teamSplit = { [ALPHA]: true }
  d.nav.panes[1] = { history: [{ teamId: ALPHA, ref: right }], index: 0 }
}

const WIDE = { width: 1600, height: 900 } // two panes wide enough for a side column each (side-column.ts folds below 480px)
const pane1 = (page: Page): Locator => page.locator('.tt-pane[data-pane-idx="1"]')
const calendarCol = (pane: Locator): Locator => pane.locator('.tt-daily-calendar-col')
const DAY = '2026-12-09'

/** The open context menu's labels, top to bottom, without the ✓ of the checked one. */
async function menuLabels(page: Page): Promise<string[]> {
  return (await page.locator('.tt-context-menu .tt-context-menu-item').allTextContents()).map((s) => s.replace('✓', '').trim())
}

test('person folders: create one, a note and a subfolder inside, drag a note in, delete + Undo', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members' }, (d) => {
    d.teams[0]!.members[0]!.notePages = [note('pn-career', 'Career plan', null, 0, 'Career body')]
  }))
  const pane = pane0(page)
  await expect(pane.locator('.tt-notes-list-heading')).toHaveText("Ana's notes")

  // A person's list has New folder too; the new folder is selected, so New note goes inside it.
  await pane.locator('.tt-notes-list-new-folder').click()
  await nameDialog(page, 'Reviews')
  await expect(row(pane, 'Reviews')).toBeFocused()
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Q1 review')
  await expect(crumbCurrent(pane)).toHaveText('Q1 review')
  await expect(row(pane, 'Q1 review')).toHaveAttribute('aria-level', '2')
  // The breadcrumb: › Ana › Reviews › Q1 review, the folder a step of its own as on a team note.
  await expect(pane.locator('.tt-pane-crumb-person')).toHaveText('Ana')
  await expect(pane.locator('.tt-pane-crumb-folder:visible', { hasText: 'Reviews' })).toBeVisible()

  // The folder's menu creates inside it: a subfolder, then a note in that.
  await rowMenu(pane, 'Reviews', 'New subfolder here')
  await nameDialog(page, 'Archive')
  await expect(row(pane, 'Archive')).toHaveAttribute('aria-level', '2')
  await rowMenu(pane, 'Archive', 'New note here')
  await nameDialog(page, 'Old review')
  await expect(crumbCurrent(pane)).toHaveText('Old review')
  await expect(row(pane, 'Old review')).toHaveAttribute('aria-level', '3')
  await expect.poll(() => rowTitles(pane)).toEqual(['Main', 'Career plan', 'Reviews', 'Q1 review', 'Archive', 'Old review'])

  // A top-level note dropped onto the middle of the folder goes inside it, last.
  const reviews = row(pane, 'Reviews')
  const h = (await reviews.boundingBox())!.height
  await row(pane, 'Career plan').dragTo(reviews, { targetPosition: { x: 40, y: h / 2 } })
  await expect.poll(() => rowTitles(pane)).toEqual(['Main', 'Reviews', 'Q1 review', 'Archive', 'Old review', 'Career plan'])
  await expect(row(pane, 'Career plan')).toHaveAttribute('aria-level', '2')

  // Deleting the folder takes its whole subtree (the open note too: the pane goes to Main); the toast counts the
  // notes in it at any depth, and Undo brings every one back where it was.
  await rowMenu(pane, 'Reviews', 'Delete')
  await expect.poll(() => rowTitles(pane)).toEqual(['Main'])
  await expect(row(pane, 'Main')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.tt-toast:not(.tt-toast-leaving)', { hasText: 'Folder deleted with 3 notes' })).toBeVisible()
  await undoButton(page).click()
  await expect.poll(() => rowTitles(pane)).toEqual(['Main', 'Reviews', 'Q1 review', 'Archive', 'Old review', 'Career plan'])
  await expect(row(pane, 'Old review')).toHaveAttribute('aria-level', '3')
  await row(pane, 'Career plan').click()
  await expect(pane.locator('.editor')).toContainText('Career body')
})

test('one collapse per side, shared by the calendar and the notes list: Alt+C, a module switch and a reload', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'daily', date: DAY }, (d) => splitRight(d, { kind: 'general' })), WIDE)
  const left = pane0(page)
  const right = pane1(page)
  await expect(calendarCol(left)).not.toHaveClass(/tt-daily-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)

  // Fold the calendar on the left: the left side is folded, the right one stays open.
  await left.locator('.tt-daily-calendar-toggle').click()
  await expect(calendarCol(left)).toHaveClass(/tt-daily-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)

  // A person's notes on the left take that side's state: folded.
  await openModule(left, 'Members')
  await left.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  await expect(left.locator('.tt-notes-list-heading')).toHaveText("Ana's notes")
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)
  // A folded list never blocks creating: Alt+N names and opens a new note.
  await left.locator('.editor').click()
  await page.keyboard.press('Alt+n')
  await nameDialog(page, 'Made while folded')
  await expect(crumbCurrent(left)).toHaveText('Made while folded')
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
  // Lock/Close writes that edit to the file with the app's stamp (the fixture is hand-made, without one), so the
  // reload below opens the browser's copy without asking which side to keep.
  await lockClose(page)
  await reopenLastPlain(page)
  await waitForWritable(page)
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)

  // Alt+C on a notes pane folds and unfolds that pane's side only.
  await right.locator('.editor').click()
  await page.keyboard.press('Alt+c')
  await expect(list(right)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
  await page.keyboard.press('Alt+c')
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)

  // Alt+C on a daily pane: back on the left's daily notes the calendar is still folded (the same side), and Alt+C
  // there unfolds it and folds it again.
  await openModule(left, 'Daily notes')
  await expect(calendarCol(left)).toHaveClass(/tt-daily-collapsed/)
  await left.locator('.editor').click()
  await page.keyboard.press('Alt+c')
  await expect(calendarCol(left)).not.toHaveClass(/tt-daily-collapsed/)
  await page.keyboard.press('Alt+c')
  await expect(calendarCol(left)).toHaveClass(/tt-daily-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)

  // A reload: navigation state lives in the browser's copy (never an edit), so let it land there first.
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => liveDatabaseDump(page), { timeout: 10_000 }).toMatch(/sideCollapsed\W+true\W+false/)
  await page.reload()
  await expect(page.locator('.tt-start-screen')).toBeVisible()
  await reopenLastPlain(page)
  await waitForWritable(page)
  await expect(calendarCol(left)).toHaveClass(/tt-daily-collapsed/)
  await expect(list(right)).not.toHaveClass(/tt-notes-list-collapsed/)
  await openModule(left, 'Members')
  await left.locator('.tt-org-box', { hasText: 'Ana' }).dblclick()
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
})

test('a schema-20 file with the calendar folded opens with both sides folded', async ({ page }) => {
  await openFixture(page, buildSchema20Doc(true, (d) => splitRight(d, { kind: 'daily', date: DAY })), WIDE)
  const left = pane0(page)
  const right = pane1(page)
  await expect(left.locator('.editor')).toContainText('Ana main text, from before notes had pages')
  await expect(list(left)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(calendarCol(right)).toHaveClass(/tt-daily-collapsed/)
  // From then on each side is its own.
  await left.locator('.tt-notes-list-toggle').click()
  await expect(list(left)).not.toHaveClass(/tt-notes-list-collapsed/)
  await expect(calendarCol(right)).toHaveClass(/tt-daily-collapsed/)
})

test('the backlinks chip sits on the open row, or under the toggle when the list is folded', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notes = 'Agenda: @[Kickoff](tnote:n-kickoff)'
    alpha.members[0]!.notePages = [note('pn-career', 'Career plan', null, 0, 'Career body')]
    alpha.generalNotes = 'See @[Career plan](pnote:pn-career)'
    alpha.noteTree = [folder('f-projects', 'Projects', null, 0), note('n-kickoff', 'Kickoff', 'f-projects', 0)]
  }))
  const pane = pane0(page)
  const chips = pane.locator('.tt-backlinks-chip')
  const inStrip = list(pane).locator('.tt-notes-list-badge-slot .tt-backlinks-chip')
  await expect(crumbCurrent(pane)).toHaveText('Career plan')

  // List open: on the open note's row, and nowhere else (not in the person header).
  await expect(row(pane, 'Career plan').locator('.tt-backlinks-chip')).toHaveText(/1/)
  await expect(chips).toHaveCount(1)
  await expect(pane.locator('.tt-person-header .tt-backlinks-chip')).toHaveCount(0)

  // List folded: under the toggle, as on the daily calendar.
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await expect(inStrip).toBeVisible()
  await expect(inStrip).toHaveText(/1/)
  await expect(chips).toHaveCount(1)

  // Open again: back on the row.
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(row(pane, 'Career plan').locator('.tt-backlinks-chip')).toHaveText(/1/)
  await expect(inStrip).toHaveCount(0)

  // A team note the same way.
  await openModule(pane, 'General notes')
  await row(pane, 'Kickoff').click()
  await expect(crumbCurrent(pane)).toHaveText('Kickoff')
  await expect(row(pane, 'Kickoff').locator('.tt-backlinks-chip')).toHaveText(/1/)
  await expect(chips).toHaveCount(1)
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(inStrip).toHaveText(/1/)
  await expect(chips).toHaveCount(1)
})

/**
 * A file a round-1 dev build wrote: schema 21, but person pages flat (no `kind`, no `parentId`) and the list's collapse
 * in its own `notesListCollapsed`, no `sideCollapsed`. The array is out of order on purpose: `order` decides.
 */
function buildRound1Doc(): Record<string, unknown> {
  const doc = buildDoc({ kind: 'person', personId: 'p-ana', group: 'members' }, (d) => {
    d.teams[0]!.generalNotes = 'See @[Goals](pnote:pn-goals)'
  }) as unknown as Record<string, unknown>
  const nav = doc.nav as Record<string, unknown>
  delete nav.sideCollapsed
  nav.notesListCollapsed = false
  const alpha = (doc.teams as Record<string, unknown>[])[0]!
  const ana = (alpha.members as Record<string, unknown>[])[0]!
  ana.notePages = [
    { id: 'pn-goals', title: 'Goals', body: 'Goals body', order: 1 },
    { id: 'pn-career', title: 'Career plan', body: 'Career body', order: 0 },
    { id: 'pn-feedback', title: 'Feedback', body: 'Feedback body', order: 2 },
  ]
  return doc
}

test('a round-1 file with flat person pages opens intact: every page at top level, in order', async ({ page }) => {
  await openFixture(page, buildRound1Doc())
  const pane = pane0(page)
  await expect.poll(() => rowTitles(pane)).toEqual(['Main', 'Career plan', 'Goals', 'Feedback'])
  for (const title of ['Career plan', 'Goals', 'Feedback']) await expect(row(pane, title)).toHaveAttribute('aria-level', '1')
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  await row(pane, 'Goals').click()
  await expect(pane.locator('.editor')).toContainText('Goals body')
  await expect(pane.locator('.tt-pane-crumb-folder')).toHaveCount(0)

  // A mention of a flat page still resolves.
  await openModule(pane, 'General notes')
  await pane.locator('.editor a.ref[data-ref="pnote:pn-goals"]').click()
  await expect(crumbCurrent(pane)).toHaveText('Goals')

  // A structural edit, then Lock/Close: the file's pages are tree nodes now, at the top level, order kept.
  await pane.locator('.tt-notes-list-new-note').click()
  await nameDialog(page, 'Later')
  await lockClose(page)
  const text = new TextDecoder().decode(new Uint8Array(await readOpfsFile(page, FILE)))
  const saved = JSON.parse(text.slice('TMV-PLAIN2\n'.length, text.indexOf('\n', 'TMV-PLAIN2\n'.length))).doc as Doc
  const pages = saved.teams.find((tm) => tm.id === ALPHA)!.members[0]!.notePages!
  const byId = (id: string): NoteNode => pages.find((p) => p.id === id)!
  expect(byId('pn-career')).toMatchObject({ kind: 'note', parentId: null, order: 0, body: 'Career body' })
  expect(byId('pn-goals')).toMatchObject({ kind: 'note', parentId: null, order: 1, body: 'Goals body' })
  expect(byId('pn-feedback')).toMatchObject({ kind: 'note', parentId: null, order: 2, body: 'Feedback body' })
  expect(saved.nav).not.toHaveProperty('notesListCollapsed')
})

test("breadcrumb: the last-step ▾ only switches notes, on a person's notes and a team's; folder steps create and show in list", async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notePages = [
      folder('pf-1on1', 'One-on-ones', null, 0),
      note('pn-q1', 'Q1', 'pf-1on1', 0),
      note('pn-q2', 'Q2', 'pf-1on1', 1),
      note('pn-career', 'Career plan', null, 1),
    ]
    alpha.noteTree = [folder('f-projects', 'Projects', null, 0), note('n-kickoff', 'Kickoff', 'f-projects', 0), note('n-roadmap', 'Roadmap', null, 1)]
  }))
  const pane = pane0(page)
  const lastStep = pane.locator('.tt-pane-crumb-menu')
  const folderStep = (title: string): Locator => pane.locator('.tt-pane-crumb-folder:visible', { hasText: title })
  /** Opens `opener`'s menu, checks its labels are exactly `labels`, and closes it. */
  const expectMenu = async (opener: Locator, labels: string[]): Promise<void> => {
    await opener.click()
    await expect.poll(() => menuLabels(page)).toEqual(labels)
    for (const action of ['Duplicate', 'Copy to…', 'Move to…', 'Rename', 'Delete', 'New note']) {
      await expect(page.locator('.tt-context-menu .tt-context-menu-item', { hasText: new RegExp(`^${action}$`) })).toHaveCount(0)
    }
    await page.keyboard.press('Escape')
    await expect(page.locator('.tt-context-menu')).toHaveCount(0)
  }

  // A person's Main: the top-level notes only (no folder, no action).
  await expect(crumbCurrent(pane)).toHaveText('Ana')
  await expectMenu(lastStep, ['Main', 'Career plan'])
  // A note in a folder: that folder's notes only.
  await row(pane, 'Q1').click()
  await expect(crumbCurrent(pane)).toHaveText('Q1')
  await expectMenu(lastStep, ['Q1', 'Q2'])
  // The folder step: its notes, then Show in list and New note here.
  await expectMenu(folderStep('One-on-ones'), ['Q1', 'Q2', 'Show in list', 'New note here'])

  // New note here creates in that folder.
  await folderStep('One-on-ones').click()
  await menuItem(page, 'New note here').click()
  await nameDialog(page, 'Q3')
  await expect(crumbCurrent(pane)).toHaveText('Q3')
  await expect(row(pane, 'Q3')).toHaveAttribute('aria-level', '2')

  // Show in list on a person folder, with the list folded: it unfolds, and the folder row is focused and picked
  // while the open note keeps its own mark.
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await folderStep('One-on-ones').click()
  await menuItem(page, 'Show in list').click()
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  await expect(row(pane, 'One-on-ones')).toBeFocused()
  await expect(row(pane, 'One-on-ones')).toHaveClass(/tt-notes-list-picked/)
  await expect(row(pane, 'Q3')).toHaveAttribute('aria-current', 'page')
  await expect(crumbCurrent(pane)).toHaveText('Q3')

  // Team notes: the same rules.
  await openModule(pane, 'General notes')
  await expect(row(pane, 'Team notes')).toHaveAttribute('aria-current', 'page')
  await expectMenu(lastStep, ['Team notes', 'Roadmap'])
  await row(pane, 'Kickoff').click()
  await expect(crumbCurrent(pane)).toHaveText('Kickoff')
  await expectMenu(lastStep, ['Kickoff'])
  await expectMenu(folderStep('Projects'), ['Kickoff', 'Show in list', 'New note here'])
})

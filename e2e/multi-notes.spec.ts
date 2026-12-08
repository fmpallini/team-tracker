// e2e/multi-notes.spec.ts — several notes per person, a tree of notes and folders per team, in a real Chromium.
//
// The unit tests cover the pieces (core/notes.ts, the side list, the breadcrumb, the transfers) in jsdom. Here the
// whole path runs where only a browser can: a schema-20 file migrating on open, the side list's dialogs, menus and
// Undo toasts, @-mentions picked from the dropdown and followed, the breadcrumb's menus laid out in a real module bar
// (and still reachable when a deep path crowds it), native drag and drop in the side list, an image in a new note
// going through Lock/Close and back, and the list's collapse kept across a reopen.
//
// Fixtures are password-less `TMV-PLAIN2` files written to OPFS and opened through the picker shim (e2e/CLAUDE.md).
// The file text goes to the page as one string and is encoded there: no byte arrays through evaluate.
import { test, expect, type Page, type Locator } from '@playwright/test'
import { E2E_BASE_URL } from '../playwright.config'
import { installOpfsPickerShim, readOpfsFile, setNextOpenName } from './opfs-shim'
import { blockUpdateCheck, clearBrowserCopy, lockClose, openModule, reopenLastPlain, waitForWritable } from './helpers'
import { createEmptyDocument, createEmptyTeam } from '../src/core/document'
import type { Doc, ModuleRef, Person, PersonNote, TeamNoteNode } from '../src/core/types'

const FILE = 'notes.tmv'
/** Wide enough that each pane keeps its side list open in split view: a pane under 560px folds it (ui/side-column.ts). */
const WIDE_FOR_SPLIT = { width: 1600, height: 900 }
const ALPHA = 'team-alpha'
const BETA = 'team-beta'

function person(id: string, name: string, notes = '', notePages?: PersonNote[]): Person {
  return { id, name, role: '', parentId: null, order: 0, notes, ...(notePages ? { notePages } : {}) }
}

const folder = (id: string, title: string, parentId: string | null, order: number): TeamNoteNode =>
  ({ id, kind: 'folder', title, parentId, order, body: '' })
const note = (id: string, title: string, parentId: string | null, order: number, body = ''): TeamNoteNode =>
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
 * (`generalNotes`), and none of schema 21's fields (notePages, noteTree, the notes list's nav state).
 */
function buildSchema20Doc(): Record<string, unknown> {
  const doc = buildDoc({ kind: 'person', personId: 'p-ana', group: 'members' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notes = 'Ana main text, from before notes had pages'
    alpha.generalNotes = 'Alpha team text, from before the note tree'
  }) as unknown as Record<string, unknown>
  doc.schemaVersion = 20
  const nav = doc.nav as Record<string, unknown>
  // Schema 20 kept the calendar's collapse alone; schema 21 made it one state per side.
  delete nav.sideCollapsed
  nav.calendarCollapsed = false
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

  // Lock/Close writes the migrated document: schema 21, both texts where they were, the new collections empty.
  await lockClose(page)
  const text = new TextDecoder().decode(new Uint8Array(await readOpfsFile(page, FILE)))
  expect(text.startsWith('TMV-PLAIN2\n')).toBe(true)
  const saved = JSON.parse(text.slice('TMV-PLAIN2\n'.length, text.indexOf('\n', 'TMV-PLAIN2\n'.length))).doc as Doc
  expect(saved.schemaVersion).toBe(21)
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
    alpha.members[0]!.notePages = [{ id: 'pn-career', title: 'Career plan', body: 'Ana wants to lead', order: 0 }]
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

test('breadcrumb: name step returns to Main; folder step menu opens a sibling note; Reveal in list', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notes = 'Ana main'
    alpha.members[0]!.notePages = [{ id: 'pn-career', title: 'Career plan', body: 'Career body', order: 0 }]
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

  // Reveal in list: with the list folded and Projects closed, it unfolds the list, opens the folder's ancestors
  // and focuses its row, while the pane stays on its note.
  await pane.locator('.tt-notes-list-toggle').click()
  await expect(list(pane)).toHaveClass(/tt-notes-list-collapsed/)
  await folderStep('Ingress').click()
  await menuItem(page, 'Reveal in list').click()
  await expect(list(pane)).not.toHaveClass(/tt-notes-list-collapsed/)
  await expect(row(pane, 'Ingress')).toBeFocused()
  await expect(row(pane, 'Ingress')).toBeInViewport()
  await expect(crumbCurrent(pane)).toHaveText('Retro')
})

test('move a person note to another person, then a folder to another team; mentions flattened; Undo restores', async ({ page }) => {
  await openFixture(page, buildDoc({ kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-career' }, (d) => {
    const alpha = d.teams[0]!
    alpha.members[0]!.notePages = [{ id: 'pn-career', title: 'Career plan', body: 'Talk to @[Bruno](person:p-bruno)', order: 0 }]
    alpha.generalNotes = 'Links: @[Career plan](pnote:pn-career) and @[Ingress](tnote:n-ingress)'
    alpha.noteTree = [folder('f-projects', 'Projects', null, 0), note('n-ingress', 'Ingress', 'f-projects', 0, 'Owner @[Ana](person:p-ana)')]
  }), WIDE_FOR_SPLIT)
  const pane = pane0(page)
  const dialog = page.getByRole('dialog')
  const personStep = pane.locator('.tt-pane-crumb-person')

  // Duplicate (from the breadcrumb's ▾): a copy right after the original, "(copy)" in its title, no Undo.
  await pane.locator('.tt-pane-crumb-menu').click()
  await menuItem(page, 'Duplicate').click()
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
    ana.notePages = [
      { id: 'pn-career', title: 'Career plan', body: 'grow', order: 0 },
      { id: 'pn-goals', title: 'Goals', body: '', order: 1 },
    ]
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

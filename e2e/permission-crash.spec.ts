// e2e/permission-crash.spec.ts — the browser's own file-permission prompt can crash it (Edge's Persistent Permissions
// prompt, src/core/permission-probe.ts). The real crash can't be had here, but its effect can: CDP's `Page.crash` kills
// the renderer mid-prompt with no pagehide, which releases the probe's Web Lock exactly as a dying browser does and
// leaves its localStorage key behind. The next page of the same profile must learn from it and open the picker instead.
import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { E2E_BASE_URL } from '../playwright.config'
import { installOpfsPickerShim, installPermissionControl } from './opfs-shim'
import { blockUpdateCheck, createPlainDoc, lockClose } from './helpers'

declare global {
  interface Window {
    /** Every showOpenFilePicker call: whether it was pointed at a file's folder. */
    __e2ePickerCalls?: string[]
    /** How many times the app called requestPermission. */
    __e2ePrompts?: number
  }
}

/** Every page of the context: OPFS pickers, a lapsed grant from the start, and the picker's and prompt's calls counted. */
async function prepare(context: BrowserContext, { promptHangs }: { promptHangs: boolean }): Promise<void> {
  await installOpfsPickerShim(context)
  await installPermissionControl(context)
  await blockUpdateCheck(context)
  await context.addInitScript((hangs: boolean) => {
    const pick = window.showOpenFilePicker
    window.__e2ePickerCalls = []
    window.showOpenFilePicker = ((options?: { startIn?: unknown }) => {
      window.__e2ePickerCalls!.push(options?.startIn ? 'startIn' : 'none')
      return pick(options as never)
    }) as typeof window.showOpenFilePicker
    window.__e2ePrompts = 0
    const ask = FileSystemFileHandle.prototype.requestPermission
    FileSystemFileHandle.prototype.requestPermission = function (this: FileSystemFileHandle, ...args) {
      window.__e2ePrompts = (window.__e2ePrompts ?? 0) + 1
      // Hanging: the prompt is up and the browser is about to die with it.
      return hangs ? new Promise<PermissionState>(() => {}) : ask.apply(this, args)
    }
  }, promptHangs)
}

const probeKeys = (page: Page): Promise<string[]> =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tt-perm-probe:')))

/** A password-less file created and closed, so Reopen last has it; then a lapsed grant, as on a new visit. */
async function rememberFile(page: Page): Promise<void> {
  await page.goto(`${E2E_BASE_URL}/app.html`)
  await createPlainDoc(page)
  await lockClose(page)
  await page.evaluate(() => { window.__e2ePermission = 'prompt' })
}

test('a crash while the prompt is up: the next launch says so and Reopen last opens the picker in the file\'s folder', async ({ browser }) => {
  const context = await browser.newContext()
  await prepare(context, { promptHangs: true })
  const page = await context.newPage()
  await rememberFile(page)

  await page.getByRole('button', { name: /Reopen last/ }).click()
  await expect.poll(() => probeKeys(page)).toHaveLength(1)
  const cdp = await context.newCDPSession(page)
  const crashed = page.waitForEvent('crash')
  void cdp.send('Page.crash').catch(() => {}) // never answers: the session dies with the page
  await crashed
  await page.close()

  // The next launch: same profile (localStorage, IndexedDB), the grant still lapsed, the prompt now answering.
  await context.addInitScript(() => { window.__e2ePermission = 'prompt' })
  const next = await context.newPage()
  await next.goto(`${E2E_BASE_URL}/app.html`)
  const note = next.locator('.tt-start-crash-note')
  await expect(note).toBeVisible()
  await expect(note).toContainText('the browser closed by itself')
  expect(await probeKeys(next)).toEqual([]) // turned into the record
  expect(await next.evaluate(() => JSON.parse(localStorage.getItem('tt-perm-prompt-crash') ?? 'null'))).toMatchObject({ count: 1 })

  await next.getByRole('button', { name: /Reopen last/ }).click()
  await expect(next.locator('.tt-shell')).toBeVisible()
  expect(await next.evaluate(() => window.__e2ePickerCalls)).toEqual(['startIn'])
  expect(await next.evaluate(() => window.__e2ePrompts)).toBe(0)
  await context.close()
})

test('a prompt answered and a page closed normally teach nothing: the next launch asks the usual way', async ({ browser }) => {
  const context = await browser.newContext()
  await prepare(context, { promptHangs: false })
  const page = await context.newPage()
  await rememberFile(page)

  await page.getByRole('button', { name: /Reopen last/ }).click()
  await expect(page.locator('.tt-shell')).toBeVisible()
  expect(await probeKeys(page)).toHaveLength(1) // still armed: the crash comes after the answer, while it mounts
  await page.close() // pagehide: a normal close

  await context.addInitScript(() => { window.__e2ePermission = 'prompt' })
  const next = await context.newPage()
  await next.goto(`${E2E_BASE_URL}/app.html`)
  await expect(next.getByRole('button', { name: /Reopen last/ })).toBeVisible()
  expect(await probeKeys(next)).toEqual([])
  await expect(next.locator('.tt-start-crash-note')).toBeHidden()
  await next.getByRole('button', { name: /Reopen last/ }).click()
  await expect(next.locator('.tt-shell')).toBeVisible()
  expect(await next.evaluate(() => window.__e2ePrompts)).toBe(1)
  expect(await next.evaluate(() => window.__e2ePickerCalls)).toEqual([])
  await context.close()
})

// e2e/permission-crash.spec.ts — the browser's own file-permission prompt can crash it (Edge's Persistent Permissions
// prompt, src/core/permission-probe.ts). The real crash can't be had here, but its effect can: CDP's `Browser.crash`
// takes the WHOLE browser down mid-prompt — no pagehide, every Web Lock released, and whatever the storage layer had
// not committed yet lost (localStorage, written back seconds later, is: 4.0.1 kept its probe there and learned
// nothing). The same profile is then launched again, as the user does, and must learn from the probe left behind.
// Crashing only the page (`Page.crash`) is not enough: the browser survives and commits everything, as 4.0.1's spec did.
import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

/** Every page of the context: OPFS pickers, the grant as given, and the picker's and prompt's calls counted. */
async function prepare(context: BrowserContext, { promptHangs, permission }: { promptHangs: boolean; permission: 'granted' | 'prompt' }): Promise<void> {
  await installOpfsPickerShim(context)
  await installPermissionControl(context)
  await blockUpdateCheck(context)
  await context.addInitScript(({ hangs, permission }: { hangs: boolean; permission: 'granted' | 'prompt' }) => {
    window.__e2ePermission = permission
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
  }, { hangs: promptHangs, permission })
}

/** A profile of its own on disk, so the browser can be crashed and launched again on it, as the user does. */
function profile(): { launch: (opts: { promptHangs: boolean; permission: 'granted' | 'prompt' }) => Promise<{ context: BrowserContext; page: Page }>; dispose: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'tt-e2e-crash-'))
  return {
    async launch(opts) {
      const context = await chromium.launchPersistentContext(dir)
      await prepare(context, opts)
      const page = context.pages()[0] ?? await context.newPage()
      await page.goto(`${E2E_BASE_URL}/app.html`)
      return { context, page }
    },
    // Best effort: on Windows a crashed browser's helper processes hold the profile for a moment, and a leftover temp
    // folder is harmless — it must never mask the test's own result.
    dispose: () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the OS */ } },
  }
}

/** The whole browser dies at once: no pagehide, every lock released, uncommitted storage lost. */
async function crashBrowser(context: BrowserContext, page: Page): Promise<void> {
  const closed = new Promise<void>((resolve) => context.once('close', () => resolve()))
  const cdp = await context.newCDPSession(page)
  void cdp.send('Browser.crash').catch(() => {}) // never answers: the browser is gone
  await closed
}

test('a browser crash while the prompt is up: the next launch says so, and Reopen last opens the picker in the file\'s folder', async () => {
  const p = profile()
  try {
    const first = await p.launch({ promptHangs: true, permission: 'granted' })
    await createPlainDoc(first.page)
    await lockClose(first.page)
    await first.page.evaluate(() => { window.__e2ePermission = 'prompt' }) // the grant lapsed, as on a new visit
    await first.page.getByRole('button', { name: /Reopen last/ }).click()
    await expect.poll(() => first.page.evaluate(() => window.__e2ePrompts)).toBe(1) // the prompt is up
    await crashBrowser(first.context, first.page)

    const next = await p.launch({ promptHangs: false, permission: 'prompt' })
    const note = next.page.locator('.tt-start-crash-note')
    await expect(note).toBeVisible()
    await expect(note).toContainText('the browser closed by itself')
    await next.page.getByRole('button', { name: /Reopen last/ }).click()
    await expect(next.page.locator('.tt-shell')).toBeVisible()
    expect(await next.page.evaluate(() => window.__e2ePickerCalls)).toEqual(['startIn'])
    expect(await next.page.evaluate(() => window.__e2ePrompts)).toBe(0)
    await next.context.close()
  } finally {
    p.dispose()
  }
})

test('a prompt answered, then the window closed normally right away: the next launch asks the usual way', async () => {
  const p = profile()
  try {
    const first = await p.launch({ promptHangs: false, permission: 'granted' })
    await createPlainDoc(first.page)
    await lockClose(first.page)
    await first.page.evaluate(() => { window.__e2ePermission = 'prompt' })
    await first.page.getByRole('button', { name: /Reopen last/ }).click()
    await expect(first.page.locator('.tt-shell')).toBeVisible()
    expect(await first.page.evaluate(() => window.__e2ePrompts)).toBe(1)
    // Still inside the probe's settle window, the user closes the window (pagehide runs, and a storage write started
    // there may be cut off by the unload), then the browser goes. A normal close must not read as a crash.
    await first.page.close()
    await first.context.close()

    const next = await p.launch({ promptHangs: false, permission: 'prompt' })
    await expect(next.page.getByRole('button', { name: /Reopen last/ })).toBeVisible()
    await next.page.getByRole('button', { name: /Reopen last/ }).click()
    await expect(next.page.locator('.tt-shell')).toBeVisible()
    // Asked through the prompt, not the picker: nothing was recorded as a crash.
    expect(await next.page.evaluate(() => window.__e2ePrompts)).toBe(1)
    expect(await next.page.evaluate(() => window.__e2ePickerCalls)).toEqual([])
    await next.context.close()
  } finally {
    p.dispose()
  }
})

// e2e/auto-lock.spec.ts — the idle auto-lock (core/idle-lock.ts, wired in main.ts) in a real Chromium, with the page
// clock jumped forward instead of waiting 4 hours: a protected document closes as the 🔒 button would (file written,
// dialogs gone, the start screen saying why); input restarts the period; a password-less document, or the box
// unchecked in Preferences → Security, never locks.
import { test, expect, type Page } from '@playwright/test'
import { E2E_BASE_URL } from '../playwright.config'
import { installOpfsPickerShim } from './opfs-shim'
import { blockUpdateCheck, createEncryptedDoc, createPlainDoc, reopenLast, waitForWritable } from './helpers'

const PASSWORD = 'e2e-auto-lock-password'
const LOCKED = 'The file was locked after 4 hours idle'

async function start(page: Page, password: string | null): Promise<void> {
  await page.clock.install({ time: new Date('2026-10-21T10:00:00') })
  await installOpfsPickerShim(page)
  await blockUpdateCheck(page)
  await page.goto(`${E2E_BASE_URL}/app.html`)
  if (password === null) await createPlainDoc(page)
  else await createEncryptedDoc(page, password)
  await waitForWritable(page)
}

async function addTeam(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /Create first team/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('input[name="tt-team-name"]').fill(name)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
}

async function openSecurityTab(page: Page): Promise<void> {
  await page.click('.tt-btn-settings')
  await page.getByRole('tab', { name: 'Security' }).click()
}

test('a protected document locks after 4 hours idle: dialogs closed, file written, the start screen says why', async ({ page }) => {
  await start(page, PASSWORD)
  await addTeam(page, 'Idle Team')
  await openSecurityTab(page) // a dialog left open must not stay on screen
  await expect(page.locator('.tt-prefs-auto-lock-checkbox')).toBeChecked()

  await page.clock.fastForward('03:58:00')
  await expect(page.locator('.tt-shell')).toBeVisible()
  await page.clock.fastForward('03:00')

  await expect(page.locator('.tt-start-screen')).toBeVisible()
  await expect(page.locator('.tt-shell')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Security' })).toHaveCount(0)
  await expect(page.locator('.tt-toast').filter({ hasText: LOCKED })).toBeVisible()

  await reopenLast(page, PASSWORD)
  await expect(page.locator('.tt-team-item .tt-team-name')).toHaveText(['Idle Team'])
})

test('input restarts the period', async ({ page }) => {
  await start(page, PASSWORD)
  await page.clock.fastForward('03:00:00')
  await page.mouse.move(200, 200)
  await page.mouse.move(220, 240)
  await page.clock.fastForward('03:00:00')
  await expect(page.locator('.tt-shell')).toBeVisible()
  await page.clock.fastForward('01:02:00')
  await expect(page.locator('.tt-start-screen')).toBeVisible()
})

test('a password-less document has nothing to lock and stays open, with no auto-lock box', async ({ page }) => {
  await start(page, null)
  await page.clock.fastForward('05:00:00')
  await expect(page.locator('.tt-shell')).toBeVisible()
  await openSecurityTab(page)
  await expect(page.locator('.tt-prefs-auto-lock-checkbox')).toHaveCount(0)
})

test('with the box unchecked a protected document stays open', async ({ page }) => {
  await start(page, PASSWORD)
  await openSecurityTab(page)
  await page.locator('.tt-prefs-auto-lock-checkbox').uncheck()
  await page.keyboard.press('Escape')
  await page.clock.fastForward('05:00:00')
  await expect(page.locator('.tt-shell')).toBeVisible()
})

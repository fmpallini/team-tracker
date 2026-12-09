// e2e/visual-polish.spec.ts — the parts of the visual finish jsdom cannot see: Windows High Contrast (forced colors),
// where the browser drops box-shadow, and the themed tooltip replacing the browser's own `title` popup.
import { test, expect, type Page } from '@playwright/test'
import { buildDoc, openDoc } from './layout-fixtures'

const outline = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const s = getComputedStyle(el)
    return `${s.outlineStyle} ${s.outlineWidth}`
  })

/** A keyboard focus: Chrome only treats a programmatic focus as :focus-visible after a key press. */
async function keyboardFocus(page: Page, selector: string): Promise<void> {
  await page.keyboard.press('Shift')
  await page.locator(selector).first().focus()
}

test.describe('forced colors (Windows High Contrast)', () => {
  test.use({ forcedColors: 'active' })

  test('a focused card and the current team keep a visible outline once box-shadow is gone', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'actions' }))
    await keyboardFocus(page, '.tt-kanban-card')
    expect(await outline(page, '.tt-kanban-card:focus-visible')).toBe('solid 2px')
    expect(await outline(page, '.tt-team-item.active')).toBe('solid 1px')
  })
})

test.describe('without forced colors', () => {
  test('the same card shows its inset ring instead, so the outline above comes from the forced-colors block', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'actions' }))
    await keyboardFocus(page, '.tt-kanban-card')
    expect(await outline(page, '.tt-kanban-card:focus-visible')).toMatch(/^none/)
  })
})

test.describe('tooltips', () => {
  test('hovering an icon button shows the themed tooltip in place of the browser popup, and leaving gives the title back', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'actions' }))
    const settings = page.locator('.tt-btn-settings')
    const title = await settings.getAttribute('title')
    expect(title).toBeTruthy()
    await settings.hover()
    const tip = page.locator('.tt-tooltip')
    await expect(tip).toBeVisible()
    await expect(tip).toHaveText(title!)
    await expect(settings).not.toHaveAttribute('title')
    // Inside the window, under (or over) the button.
    const [b, t] = [await settings.boundingBox(), await tip.boundingBox()]
    expect(t!.x).toBeGreaterThanOrEqual(0)
    expect(Math.abs(t!.x + t!.width / 2 - (b!.x + b!.width / 2))).toBeLessThan(b!.width + t!.width / 2)
    await page.mouse.move(700, 450)
    await expect(tip).toBeHidden()
    await expect(settings).toHaveAttribute('title', title!)
  })

  test('a keyboard focus on an icon button shows its tooltip too', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'actions' }))
    await keyboardFocus(page, '.tt-btn-settings')
    await expect(page.locator('.tt-tooltip')).toBeVisible()
    await page.keyboard.press('Shift')
    await expect(page.locator('.tt-tooltip')).toBeHidden()
  })
})

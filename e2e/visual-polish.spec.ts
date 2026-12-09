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

test.describe('nested titles: one tooltip, the most specific, never the browser\'s', () => {
  /** No element left with a title from `selector` up: nothing for the browser's own popup to fall back to. */
  const titledAncestor = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => el.closest('[title]')?.className ?? null)

  test('the sidebar team row\'s due badge', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'actions' }, { dueToday: true }))
    const badge = page.locator('.tt-team-item .tt-team-due-badge').first()
    const badgeTitle = await badge.getAttribute('title')
    await badge.hover()
    await expect(page.locator('.tt-tooltip')).toHaveText(badgeTitle!)
    expect(await titledAncestor(page, '.tt-team-item .tt-team-due-badge')).toBeNull()
  })

  test('a risk row\'s Close button, then the row itself', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'risks' }))
    const row = page.locator('.tt-risk-row').first()
    const rowTitle = await row.getAttribute('title')
    await row.hover()
    const close = row.locator('.tt-risk-close-btn')
    const closeTitle = await close.getAttribute('title')
    await close.hover()
    await expect(page.locator('.tt-tooltip')).toHaveText(closeTitle!)
    expect(await titledAncestor(page, '.tt-risk-row .tt-risk-close-btn')).toBeNull()
    // Past the browser's own delay, still only ours.
    await page.waitForTimeout(1500)
    expect(await titledAncestor(page, '.tt-risk-row .tt-risk-close-btn')).toBeNull()
    // Onto the row's own surface: its tooltip takes over.
    const box = (await row.boundingBox())!
    await page.mouse.move(box.x + 8, box.y + box.height - 8)
    await expect(page.locator('.tt-tooltip')).toHaveText(rowTitle!)
  })
})

test.describe('SVG charts: their <title> tooltips are ours too', () => {
  test('a risk chart dot and a milestone timeline dot', async ({ page }) => {
    await openDoc(page, buildDoc('M', { kind: 'risks' }, { milestones: 'spread', splitRight: { kind: 'milestones' } }))
    const tip = page.locator('.tt-tooltip')
    for (const selector of ['.tt-risk-quadrant-dot', '.tt-milestone-timeline svg circle']) {
      const dot = page.locator(selector).first()
      const text = await dot.evaluate((el) => el.querySelector(':scope > title')?.textContent ?? '')
      expect(text, selector).not.toBe('')
      // Above the centre: a timeline dot sits on its axis line, which takes the pointer at the very centre.
      const box = (await dot.boundingBox())!
      await dot.hover({ position: { x: box.width / 2, y: 2 } })
      await expect(tip).toHaveText(text)
      // The browser has no <title> left to pop up its own over ours.
      expect(await dot.evaluate((el) => el.querySelector(':scope > title'))).toBeNull()
      await page.mouse.move(5, 890)
      await expect(tip).toBeHidden()
      expect(await dot.evaluate((el) => el.querySelector(':scope > title')?.textContent)).toBe(text)
    }
  })
})

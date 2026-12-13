// e2e/scroll-and-overflow.spec.ts — wheel scrolling, truncation and overflow
// guards that need real layout (jsdom has none). Shares the awkward fixture in
// layout-fixtures.ts with font-size-layout.spec.ts.
import { test, expect, type Page } from '@playwright/test'
import { buildDoc, openDoc } from './layout-fixtures'

/**
 * The themed tooltip (src/ui/tooltip.ts) takes the `title` off whatever sits under the pointer while it is the anchor.
 * A dialog that opens under the pointer's last position can put a row there, and Chromium fires the hover on its own
 * once layout settles, so that one row reads `title=""` some of the time. Park the pointer on the empty top-left corner
 * (no titled owner there: the tooltip lets go) before reading titles.
 */
async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move(0, 0)
}

test('org chart: the plain wheel scrolls a wide chart sideways when it has no vertical scroll', async ({ page }) => {
  await openDoc(page, buildDoc('M', { kind: 'stakeholders' }, { stakeholderRoots: 14 }))
  const tree = page.locator('.tt-people-tree')
  await expect(tree.locator('.tt-org-box').first()).toBeVisible()
  const geo = await tree.evaluate((e) => ({ wide: e.scrollWidth > e.clientWidth, tall: e.scrollHeight > e.clientHeight }))
  expect(geo).toEqual({ wide: true, tall: false })
  // `safe center`: the leftmost box must be reachable, not pushed past the scroll origin
  expect(await tree.evaluate((e) => e.querySelector('.tt-org-box')!.getBoundingClientRect().left >= e.getBoundingClientRect().left)).toBe(true)

  await tree.hover()
  await page.mouse.wheel(0, 400)
  await expect.poll(() => tree.evaluate((e) => e.scrollLeft)).toBeGreaterThan(100)
})

test('due panel: as wide as Preferences, one aligned row per item, full title on hover', async ({ page }) => {
  await openDoc(page, buildDoc('XL', { kind: 'general' }, { dueToday: true }))
  await page.locator('.tt-due-btn').click()
  const dialog = page.locator('.tt-modal-dialog')
  await expect(dialog.locator('.tt-due-row').first()).toBeVisible()
  const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
  const width = await dialog.evaluate((e) => e.getBoundingClientRect().width)
  expect(width).toBeGreaterThan(40 * rem) // Preferences/help are min(42rem, 92vw)

  await parkPointer(page)
  const rows = await dialog.locator('.tt-due-row').evaluateAll((els) =>
    els.map((e) => {
      const title = e.querySelector<HTMLElement>('.tt-due-row-title')!
      return { h: e.getBoundingClientRect().height, clipped: title.scrollWidth > title.clientWidth, tip: title.title, text: title.textContent }
    })
  )
  expect(rows.length).toBeGreaterThanOrEqual(5)
  expect(new Set(rows.map((r) => Math.round(r.h))).size).toBe(1) // every row the same height
  expect(rows.some((r) => r.clipped)).toBe(true) // the long summary is ellipsized…
  for (const r of rows) expect(r.tip).toBe(r.text) // …and every title carries its full text as a tooltip
})

test('fast switch (Ctrl+Shift+K): as wide as Preferences, one ellipsized line per entry, full text on hover', async ({ page }) => {
  await openDoc(page, buildDoc('XL', { kind: 'general' }))
  await page.keyboard.press('Control+Shift+K')
  const dialog = page.locator('.tt-palette-dialog')
  await expect(dialog.locator('.tt-palette-item').first()).toBeVisible()
  const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
  expect(await dialog.evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThan(40 * rem)

  await page.locator('.tt-palette-input').fill('legado') // the long summary would otherwise sit past the 20-row cap
  await expect(dialog.locator('.tt-palette-item', { hasText: 'legado' }).first()).toBeVisible()
  await parkPointer(page)
  const rows = await dialog.locator('.tt-palette-item').evaluateAll((els) =>
    els.map((e) => {
      const label = e.querySelector<HTMLElement>('.tt-palette-label')!
      return { h: e.getBoundingClientRect().height, clipped: label.scrollWidth > label.clientWidth, tip: label.title, text: label.textContent }
    })
  )
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.length).toBeLessThanOrEqual(20)
  expect(new Set(rows.map((r) => Math.round(r.h))).size).toBe(1) // one line each
  expect(rows.some((r) => r.clipped)).toBe(true) // the long summary is ellipsized…
  for (const r of rows) expect(r.tip).toBe(r.text) // …and each label carries its full text as a tooltip
})

test('milestone timeline: drawn at natural size, scrolls sideways under the wheel', async ({ page }) => {
  await openDoc(page, buildDoc('XL', { kind: 'milestones' }, { milestones: 'dense' }))
  const tl = page.locator('.tt-milestone-timeline')
  await expect(tl.locator('.tt-milestone-svg')).toBeVisible()
  const m = await tl.evaluate((e) => {
    const svg = e.querySelector('.tt-milestone-svg')!
    const label = e.querySelector('.tt-milestone-date-label')!
    return {
      scrolls: e.scrollWidth > e.clientWidth,
      drawn: svg.getBoundingClientRect().width,
      natural: Number(svg.getAttribute('width')),
      labelPx: label.getBoundingClientRect().height,
    }
  })
  expect(m.scrolls).toBe(true)
  expect(m.drawn).toBeCloseTo(m.natural, 0) // not scaled down to fit
  expect(m.labelPx).toBeGreaterThan(8) // text stays legible

  await tl.hover()
  await page.mouse.wheel(0, 500)
  await expect.poll(() => tl.evaluate((e) => e.scrollLeft)).toBeGreaterThan(200)
})

test('risk rows keep every control inside the row border, at XL in split view, at any window width', async ({ page }) => {
  // The one-line row needs ~52rem of pane; the old 50rem wrap breakpoint let a
  // pane between 50 and 52rem hang the delete button off the row's border.
  await openDoc(page, buildDoc('XL', { kind: 'risks' }, { splitRight: { kind: 'risks' } }))
  for (let w = 1300; w <= 2600; w += 50) {
    await page.setViewportSize({ width: w, height: 900 })
    await expect(page.locator('.tt-pane[data-pane-idx="1"]')).toBeVisible()
    const out = await page.evaluate(() => {
      const bad: string[] = []
      for (const row of document.querySelectorAll('.tt-risk-row')) {
        const rr = row.getBoundingClientRect()
        for (const c of row.querySelectorAll('*')) {
          const r = c.getBoundingClientRect()
          if (r.width > 0 && r.right > rr.right + 0.5) { bad.push(`${c.className} +${Math.round(r.right - rr.right)}`); break }
        }
      }
      return bad
    })
    expect(out, `window ${w}px`).toEqual([])
  }
})

// The Exposure header must read whole beside its sort arrow in every font stack, text size and language: a fixed
// column width clipped the arrow first, then "Exposure" itself under a wider font. The column now sizes itself from
// the header text, and the rows' exposure cells and gutters must follow it.
const FONTS = ['system', 'serif', 'mono', 'classic', 'rounded', 'segoe', 'legible'] as const
for (const locale of ['en-US', 'pt-BR'] as const) {
  test(`risk header (${locale}): Exposure and its sort arrow read whole in every font and size, and the rows line up`, async ({ page }) => {
    const doc = buildDoc('M', { kind: 'risks' }, { locale })
    await openDoc(page, doc)
    for (const font of FONTS) {
      for (const size of ['XS', 'M', 'XL'] as const) {
        // Applied the way Preferences does: on <html>, with no re-render of the module.
        await page.evaluate(([f, z]) => { document.documentElement.dataset.font = f; document.documentElement.dataset.size = z }, [font, size])
        await expect.poll(() => page.locator('.tt-risk-header-exposure').evaluate((b) => {
          const label = b.querySelector<HTMLElement>('.tt-risk-header-exposure-label')!
          const arrow = b.querySelector('svg')!.getBoundingClientRect()
          const box = b.getBoundingClientRect()
          const cell = document.querySelector('.tt-risk-exposure-cell')!.getBoundingClientRect()
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
          return {
            labelWhole: label.scrollWidth <= label.clientWidth,
            arrowInside: arrow.left >= box.left - 0.5 && arrow.right <= box.right + 0.5,
            // styles.css: the header is .3rem - 1px narrower than the column it heads
            rowsLineUp: Math.abs(cell.width - (box.width + 0.3 * rem - 1)) <= 1,
          }
        }), `${font} ${size}`).toEqual({ labelWhole: true, arrowInside: true, rowsLineUp: true })
      }
    }
  })
}

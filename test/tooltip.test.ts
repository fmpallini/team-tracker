import { installTooltips, SHOW_DELAY_MS, WARM_MS, WARM_DELAY_MS } from '../src/ui/tooltip'

let uninstall: () => void

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  uninstall = installTooltips()
})

afterEach(() => {
  uninstall()
  vi.useRealTimers()
})

const tip = (): HTMLElement => document.querySelector<HTMLElement>('.tt-tooltip')!
const over = (target: Element): void => { target.dispatchEvent(new Event('pointerover', { bubbles: true })) }
const down = (target: Element): void => { target.dispatchEvent(new Event('pointerdown', { bubbles: true })) }

function button(title: string, label?: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.title = title
  if (label) b.setAttribute('aria-label', label)
  b.appendChild(document.createElement('span'))
  document.body.appendChild(b)
  return b
}

test('hovering takes the title off at once (no browser popup) and shows it themed after the delay', () => {
  const b = button('Delete row')
  over(b)
  expect(b.hasAttribute('title')).toBe(false)
  expect(tip().hidden).toBe(true)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(tip().hidden).toBe(false)
  expect(tip().textContent).toBe('Delete row')
  expect(tip().getAttribute('role')).toBe('tooltip')
})

test('leaving puts the title back exactly as written', () => {
  const b = button('Delete row')
  over(b)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  over(document.body)
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Delete row')
})

test('moving onto a child of the anchor keeps the same tooltip', () => {
  const b = button('Delete row')
  over(b)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  over(b.firstElementChild!)
  expect(tip().hidden).toBe(false)
  expect(b.hasAttribute('title')).toBe(false)
})

test('once one is up, the next one shows quicker, but not instantly; after a pause the full delay is back', () => {
  const a = button('First')
  const b = button('Second')
  over(a)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  over(b)
  vi.advanceTimersByTime(WARM_DELAY_MS - 1)
  expect(tip().hidden).toBe(true) // sweeping past b would not have flashed it
  vi.advanceTimersByTime(WARM_DELAY_MS)
  expect(tip().textContent).toBe('Second')
  expect(tip().hidden).toBe(false)
  over(document.body)
  vi.advanceTimersByTime(WARM_MS + 1)
  over(a)
  vi.advanceTimersByTime(WARM_DELAY_MS)
  expect(tip().hidden).toBe(true)
})

test('a press hides it, restores the title, and the pressed button does not tooltip again while hovered', () => {
  const b = button('Save')
  over(b)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  down(b)
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Save')
  over(b.firstElementChild!)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Save')
})

test('any key hides it and gives the title back', () => {
  const b = button('Save')
  over(b)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Save')
})

test('a title the code rewrites while it is off becomes the text shown and the one put back', async () => {
  const b = button('Português')
  over(b)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  b.title = 'English'
  await vi.waitFor(() => expect(tip().textContent).toBe('English'))
  expect(b.hasAttribute('title')).toBe(false)
  over(document.body)
  expect(b.title).toBe('English')
})

test('keyboard focus on a button shows it; leaving focus hides it', () => {
  const b = button('Settings')
  b.focus()
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(tip().hidden).toBe(false)
  b.blur()
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Settings')
})

test('a field with a title tooltips on hover only, not on focus', () => {
  const input = document.createElement('input')
  input.title = 'YYYY-MM-DD'
  document.body.appendChild(input)
  input.focus()
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(tip().hidden).toBe(true)
  expect(input.title).toBe('YYYY-MM-DD')
})

test('it describes its anchor for a screen reader, unless it only repeats the accessible name', () => {
  const same = button('Close', 'Close')
  over(same)
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(same.hasAttribute('aria-describedby')).toBe(false)
  const more = button('Last written 2 min ago', 'Saved')
  more.setAttribute('aria-describedby', 'hint')
  over(more)
  vi.advanceTimersByTime(WARM_DELAY_MS)
  expect(more.getAttribute('aria-describedby')).toBe('hint tt-tooltip')
  over(document.body)
  expect(more.getAttribute('aria-describedby')).toBe('hint')
})

test('an anchor removed before the delay runs out shows nothing and is not held', () => {
  const b = button('Gone')
  over(b)
  b.remove()
  vi.advanceTimersByTime(SHOW_DELAY_MS)
  expect(tip().hidden).toBe(true)
  expect(b.title).toBe('Gone')
})

test('uninstalling removes the tooltip and gives any held title back', () => {
  const b = button('Held')
  over(b)
  uninstall()
  expect(document.querySelector('.tt-tooltip')).toBeNull()
  expect(b.title).toBe('Held')
  uninstall = () => {}
})

describe('nested titles: one tooltip, the most specific', () => {
  /** A team row with a title holding a due badge with its own; the badge holds an icon. */
  function nested(): { row: HTMLElement; badge: HTMLElement; icon: HTMLElement; list: HTMLElement } {
    const list = document.createElement('div')
    list.title = 'Teams'
    const row = document.createElement('div')
    row.title = 'Platform team'
    const badge = document.createElement('span')
    badge.title = '3 overdue'
    const icon = document.createElement('span')
    badge.appendChild(icon)
    row.appendChild(badge)
    list.appendChild(row)
    document.body.appendChild(list)
    return { row, badge, icon, list }
  }

  test('hovering the inner element takes every ancestor title off too, so the browser has none to fall back to', () => {
    const { row, badge, icon, list } = nested()
    over(icon)
    expect(badge.hasAttribute('title')).toBe(false)
    expect(row.hasAttribute('title')).toBe(false)
    expect(list.hasAttribute('title')).toBe(false)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    expect(tip().textContent).toBe('3 overdue')
  })

  test('moving from the inner element onto its row shows the row\'s own tooltip, still with no title left on', () => {
    const { row, badge, icon, list } = nested()
    over(icon)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    over(row)
    vi.advanceTimersByTime(WARM_DELAY_MS)
    expect(tip().textContent).toBe('Platform team')
    expect(row.hasAttribute('title')).toBe(false)
    expect(list.hasAttribute('title')).toBe(false)
    expect(badge.title).toBe('3 overdue')
    over(badge)
    vi.advanceTimersByTime(WARM_DELAY_MS)
    expect(tip().textContent).toBe('3 overdue')
  })

  test('leaving gives every held title back', () => {
    const { row, badge, list } = nested()
    over(badge)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    over(document.body)
    expect([badge.title, row.title, list.title]).toEqual(['3 overdue', 'Platform team', 'Teams'])
  })

  test('an ancestor title the code rewrites meanwhile stays off, and the new one is what comes back', async () => {
    const { row, badge } = nested()
    over(badge)
    row.title = 'Platform team (renamed)'
    await vi.waitFor(() => expect(row.hasAttribute('title')).toBe(false))
    expect(tip().textContent).not.toBe('Platform team (renamed)')
    over(document.body)
    expect(row.title).toBe('Platform team (renamed)')
  })

  test('a row button pressed and held under the pointer does not hand off to the row\'s tooltip', () => {
    const row = document.createElement('div')
    row.title = 'Risk 1'
    const close = button('Close the risk')
    row.appendChild(close)
    document.body.appendChild(row)
    over(close)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    down(close)
    over(close.firstElementChild!)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    expect(tip().hidden).toBe(true)
  })
})

describe('SVG <title> children', () => {
  const NS = 'http://www.w3.org/2000/svg'
  function dot(text: string): { g: SVGGElement; shape: SVGCircleElement; title: SVGTitleElement } {
    const svg = document.createElementNS(NS, 'svg')
    const g = document.createElementNS(NS, 'g') as SVGGElement
    const shape = document.createElementNS(NS, 'circle') as SVGCircleElement
    const title = document.createElementNS(NS, 'title') as SVGTitleElement
    title.textContent = text
    g.append(shape, title)
    svg.appendChild(g)
    document.body.appendChild(svg)
    return { g, shape, title }
  }

  test('hovering a shape takes its group\'s <title> out (no browser popup) and shows the themed tooltip', () => {
    const { g, shape } = dot('Vendor delay\nTwo lines')
    over(shape)
    expect(g.querySelector('title')).toBeNull()
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    expect(tip().hidden).toBe(false)
    expect(tip().textContent).toBe('Vendor delay\nTwo lines')
  })

  test('leaving puts the same <title> node back where it was', () => {
    const { g, shape, title } = dot('Vendor delay')
    over(shape)
    vi.advanceTimersByTime(SHOW_DELAY_MS)
    over(document.body)
    expect(tip().hidden).toBe(true)
    expect(g.lastElementChild).toBe(title)
    expect(shape.nextSibling).toBe(title)
  })
})

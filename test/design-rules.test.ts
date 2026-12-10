import css from '../styles.css?raw'
import { readdirSync, readFileSync } from 'node:fs'
import { REF_KIND_LIST } from '../src/core/refs'

// The design rules the app's screens agree on, as failing tests, so a new rule
// or screen that drifts is caught in pre-push and CI instead of in a review.
// The rules themselves are written down in the ui-consistency skill
// (.claude/skills/ui-consistency/SKILL.md); this file is their executable half. Each allowlist
// entry below says why it is allowed — extend one only with a reason.

// --- a small stylesheet reader --------------------------------------------

interface Rule { selector: string; decls: Map<string, string> }

const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
const rules: Rule[] = []
for (const m of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const decls = new Map<string, string>()
  for (const d of m[2]!.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) decls.set(d[1]!, d[2]!.trim())
  rules.push({ selector: m[1]!.trim(), decls })
}

/** `:root`, `[data-theme=…]` and `[data-palette=…]` blocks: where colors are defined, so literals belong there. */
const isTokenBlock = (selector: string): boolean =>
  /^(:root,\s*)?(\[data-(theme|palette)[^\]]*\])+$/.test(selector) || selector === ':root'

const offenders = (found: string[]): string[] => found.sort()

// --- stylesheet rules -----------------------------------------------------

describe('stylesheet: motion', () => {
  /** One-off attention flashes with their own lengths (pane title, promo, milestone done, the landing ring, the save spinner). */
  const OWN_TIMING = ['tt-save-pill-spin', 'tt-promo-flash', 'tt-pane-title-flash', 'tt-done-flash', 'tt-done-pop', 'tt-land-pulse']

  test('transitions take their duration and easing from the motion tokens', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      const v = decls.get('transition')
      if (!v || v.startsWith('none')) continue
      for (const part of v.split(/,(?![^(]*\))/)) if (!part.includes('var(--dur-')) bad.push(`${selector} { transition: ${v} }`)
    }
    expect(offenders(bad)).toEqual([])
  })

  test('animations use the motion tokens, except the named one-off flashes', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      const v = decls.get('animation')
      if (!v || v.startsWith('none')) continue
      if (v.includes('var(--dur-') || OWN_TIMING.some((n) => v.startsWith(n))) continue
      bad.push(`${selector} { animation: ${v} }`)
    }
    expect(offenders(bad)).toEqual([])
  })

  test('no transition-duration or animation-duration literals', () => {
    const bad = rules.filter((r) => ['transition-duration', 'animation-duration'].some((p) => r.decls.has(p) && !r.decls.get(p)!.includes('var(--dur-')))
    expect(bad.map((r) => r.selector)).toEqual([])
  })

  test('reduced motion is one block at the end, and no later rule adds motion', () => {
    expect([...css.matchAll(/@media \(prefers-reduced-motion/g)]).toHaveLength(1)
    const tail = css.slice(css.indexOf('@media (prefers-reduced-motion'))
    expect(tail).toContain('transition: none !important')
    expect(tail).toContain('animation: none !important')
    // Its own two declarations are the only motion after it.
    expect(tail.match(/transition:/g)).toHaveLength(1)
    expect(tail.match(/animation:/g)).toHaveLength(1)
  })
})

describe('stylesheet: highlights', () => {
  test('hover, selected and active washes use the highlight tokens, not raw accent mixes', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      if (!/:hover|\.selected|\.active/.test(selector)) continue
      if (selector.includes('scrollbar')) continue // the scrollbar thumb is chrome, not a surface
      for (const p of ['background', 'background-color']) {
        const v = decls.get(p)
        if (v && /rgba\(var\(--accent-rgb\)|color-mix\([^)]*var\(--accent\)/.test(v)) bad.push(`${selector} { ${p}: ${v} }`)
      }
    }
    expect(offenders(bad)).toEqual([])
  })

  test('a keyboard-selected entry reads stronger than a hovered one', () => {
    const bad = rules
      .filter(({ selector, decls }) => /\.selected(?![\w-])/.test(selector) && ['var(--hover)', 'var(--hover-soft)'].includes(decls.get('background') ?? ''))
      .map((r) => r.selector)
    expect(offenders(bad)).toEqual([])
  })
})

describe('stylesheet: surfaces', () => {
  const CARD_CLASSES = ['.tt-kanban-card', '.tt-org-box', '.tt-risk-row', '.tt-milestone-row']

  test('card-like items get fill, shadow and radius from the shared card recipe, not their own rule', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      if (!CARD_CLASSES.includes(selector)) continue
      for (const p of ['background', 'border-radius', 'box-shadow']) if (decls.has(p)) bad.push(`${selector} { ${p} }`)
    }
    expect(bad).toEqual([])
  })

  test('the shared card recipe covers every card class and the .tt-card helper', () => {
    const recipe = rules.find((r) => r.selector.startsWith('.tt-card,'))
    expect(recipe).toBeDefined()
    for (const c of ['.tt-card', ...CARD_CLASSES]) expect(recipe!.selector).toContain(c)
    expect(rules.some((r) => r.selector.includes('.tt-card:hover') && r.decls.get('background') === 'var(--card-hover)')).toBe(true)
  })

  test('corner radii are tokens, pills, circles, or a hairline of 3px or less', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      const v = decls.get('border-radius')
      if (!v || selector.includes('::picker')) continue // the native select dropdown, drawn by the browser
      for (const part of v.split(/\s+/)) {
        const ok = part === '0' || part === '50%' || part === '999px' || part.startsWith('var(--r-') || (/^\d+(\.\d+)?px$/.test(part) && parseFloat(part) <= 3)
        if (!ok) bad.push(`${selector} { border-radius: ${v} }`)
      }
    }
    expect(offenders(bad)).toEqual([])
  })

  test('colors are defined in the palette blocks; components use tokens (white, black and the read-only banner excepted)', () => {
    // The read-only banner is a fixed dark orange with white text on every palette, so it is not a token.
    const ALLOWED = new Set(['#fff', '#ffffff', '#000', '#000000', '#7c2d12'])
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      if (isTokenBlock(selector)) continue
      for (const [p, v] of decls) for (const hex of v.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []) if (!ALLOWED.has(hex.toLowerCase())) bad.push(`${selector} { ${p}: ${v} }`)
    }
    expect(offenders(bad)).toEqual([])
  })

  test('the Milestones, Risks and Tasks panes pad with the same step', () => {
    for (const sel of ['.tt-milestones', '.tt-risks', '.tt-kanban']) {
      const rule = rules.find((r) => r.selector === sel)
      expect(rule?.decls.get('padding'), sel).toBe('var(--sp-2)')
    }
  })
})

describe('stylesheet: type', () => {
  test('font sizes come from the type scale, or are em sizes relative to the surrounding text', () => {
    // The root sizes ARE the text-size setting; SVG labels are sized in the drawing's own units, scaled by --tt-fs-k.
    const OWN_SIZE = /^html\[data-size=|^\.tt-(milestone|risk-quadrant)-/
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      const v = decls.get('font-size')
      if (!v || OWN_SIZE.test(selector) || v === 'inherit' || /^var\(--fs-[\w-]+\)$/.test(v) || /^\d*\.?\d+em$/.test(v)) continue
      bad.push(`${selector} { font-size: ${v} }`)
    }
    expect(offenders(bad)).toEqual([])
  })

  test('line heights come from the scale, are 1 or 0, or are a length that centres a fixed-height control', () => {
    // The app name sits in a fixed-height header pill and its display face needs the line box pulled in to centre.
    const ALLOWED = new Set(['.tt-app-name'])
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      const v = decls.get('line-height')
      if (!v || ALLOWED.has(selector) || ['0', '1', 'normal', 'inherit'].includes(v) || /^var\(--(lh|ctl)-[\w-]+\)$/.test(v) || /^\d*\.?\d+(rem|px)$/.test(v)) continue
      bad.push(`${selector} { line-height: ${v} }`)
    }
    expect(offenders(bad)).toEqual([])
  })

  test('selected text takes the palette accent, not the browser blue', () => {
    expect(rules.find((r) => r.selector === '::selection')?.decls.get('background')).toBe('var(--text-selection)')
  })
})

describe('stylesheet: forced colors', () => {
  // High Contrast drops box-shadow, which is all the inset focus ring and several current-item marks are made of.
  test('one forced-colors block restores focus and current state as outlines', () => {
    const blocks = [...css.matchAll(/@media \(forced-colors: active\)/g)]
    expect(blocks).toHaveLength(1)
    const block = css.slice(blocks[0]!.index)
    expect(block).toMatch(/:focus-visible \{ outline: 2px solid Highlight !important/)
    expect(block).toMatch(/\.selected, \.active,[^{]*\{\s*outline: 1px solid Highlight/)
  })
})

describe('stylesheet: mention chips', () => {
  // A ref kind without a glyph rule paints its ::before as a plain block (round 1's pnote:/tnote: did).
  test('every ref kind has a mention-chip glyph', () => {
    for (const kind of REF_KIND_LIST) expect(css).toContain(`.editor a.ref[data-ref^="${kind}:"] { --ref-glyph:`)
  })
})

describe('stylesheet: focus', () => {
  test('removing the outline on :focus-visible comes with an inset ring', () => {
    const bad: string[] = []
    for (const { selector, decls } of rules) {
      if (!selector.includes(':focus-visible') || decls.get('outline') !== 'none') continue
      if (!/inset/.test(decls.get('box-shadow') ?? '')) bad.push(selector)
    }
    expect(offenders(bad)).toEqual([])
  })
})

describe('stylesheet: row actions', () => {
  // Actions on a row, column or section (⋯, edit, delete) rest hidden and come up on hover of what they act on, or on keyboard focus.
  // Indicators that show state (the expand chevron) are not here: they stay visible.
  const HIDDEN_ROW_ACTIONS = ['.tt-notes-list-more-btn', '.tt-milestone-delete-btn', '.tt-risk-delete-btn',
    '.tt-kanban-col-delete-btn', '.tt-kanban-zone-trash', '.tt-risks-clear-closed-btn', '.tt-team-edit-btn',
    '.tt-people-more-btn', '.tt-kanban-edit-btn']

  const parts = (selector: string): string[] => selector.split(/,(?![^(]*\))/).map((p) => p.trim())
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /** The opacity the button rests at: the last rule (cascade order) naming exactly this selector. */
  const restingOpacity = (sel: string): string | undefined =>
    rules.filter((r) => parts(r.selector).includes(sel) && r.decls.has('opacity')).map((r) => r.decls.get('opacity')).pop()

  /** Hover must sit on a container ahead of the button (an ancestor, or a `:has` sibling), never on the button itself: a button revealed only by its own hover is invisible until the pointer happens to land on it. */
  const hoveredByContainer = (p: string, sel: string): boolean => {
    const at = p.lastIndexOf(sel)
    return at > 0 && /^(:[\w-]+)*$/.test(p.slice(at + sel.length)) && !p.slice(at + sel.length).includes(':hover') && p.slice(0, at).includes(':hover')
  }

  /** A rule that sets opacity: 1 with the selector as its subject, under a container's `:hover` or `:focus` / `:focus-visible` on the button itself. */
  const hasRevealRule = (sel: string, kind: ':hover' | ':focus'): boolean =>
    rules.some((r) => r.decls.get('opacity') === '1' && parts(r.selector).some((p) =>
      kind === ':hover' ? hoveredByContainer(p, sel) : new RegExp(`${esc(sel)}:focus(-visible)?$`).test(p)))

  test.each(HIDDEN_ROW_ACTIONS)('%s rests hidden and has a hover and a focus reveal', (sel) => {
    expect(restingOpacity(sel)).toBe('0')
    expect(hasRevealRule(sel, ':hover')).toBe(true)
    expect(hasRevealRule(sel, ':focus')).toBe(true)
  })

  // The row actions the markup takes out of the tab order (`tabindex: '-1'`): the keyboard lands on their row or card
  // (rovingRows), never on the button, so the button's own :focus cannot fire and the row's focus must reveal it.
  // The stylesheet cannot know tabindex, so this list is kept by hand; the source check below keeps it honest.
  // The others (column delete, zone trash, Delete all closed, the team pencil) are Tab stops and reveal on their own :focus.
  const ROW_FOCUS_REVEALED = ['.tt-notes-list-more-btn', '.tt-milestone-delete-btn', '.tt-risk-delete-btn',
    '.tt-people-more-btn', '.tt-kanban-edit-btn']

  /** `:focus-visible` / `:focus-within` on a container ahead of the button, the button itself the subject: `.row:focus-visible .btn`. */
  const focusedByContainer = (p: string, sel: string): boolean => {
    const at = p.lastIndexOf(sel)
    const after = p.slice(at + sel.length)
    return at > 0 && /^(:[\w-]+)*$/.test(after) && !after.includes(':focus') && /:focus-(visible|within)/.test(p.slice(0, at))
  }

  test.each(ROW_FOCUS_REVEALED)('%s, out of the tab order, also reveals on its row\'s or card\'s keyboard focus', (sel) => {
    expect(rules.some((r) => r.decls.get('opacity') === '1' && parts(r.selector).some((p) => focusedByContainer(p, sel)))).toBe(true)
  })

  test('the row-focus list is exactly the row actions the markup gives tabindex -1', () => {
    const found = new Set<string>()
    for (const { text } of sources) {
      for (const line of text.split('\n')) {
        if (!/tabindex:\s*'-1'/.test(line)) continue
        for (const sel of HIDDEN_ROW_ACTIONS) if (line.includes(`'${sel.slice(1)}'`)) found.add(sel)
      }
    }
    expect([...found].sort()).toEqual([...ROW_FOCUS_REVEALED].sort())
  })

  test('no row action rests faint at .38', () => {
    const faint = rules.filter((r) => r.decls.get('opacity') === '.38' && parts(r.selector).some((p) => HIDDEN_ROW_ACTIONS.includes(p)))
    expect(faint.map((r) => r.selector)).toEqual([])
  })

  test('the state indicators beside them stay visible', () => {
    for (const sel of ['.tt-milestone-expand-btn', '.tt-risk-expand-btn']) expect(restingOpacity(sel)).toBe('.38')
  })
})

// --- source rules ---------------------------------------------------------

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...sourceFiles(path))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(path)
  }
  return out
}
const sources = sourceFiles('src').map((path) => ({ path, text: readFileSync(path, 'utf-8') }))

describe('source: dialogs, deletes and icon buttons', () => {
  test('nothing calls the browser confirm(): destructive actions use confirmDelete or an Undo toast', () => {
    const bad = sources.filter((s) => /\b(?:window\.)?confirm\s*\(/.test(s.text)).map((s) => s.path)
    expect(bad).toEqual([])
  })

  test('a dialog with a Cancel button confirms with Save (or its verb), not OK', () => {
    // The password prompt keeps OK: it unlocks or creates a file rather than saving a form.
    const ALLOWED = new Set(['src/ui/modal.ts'])
    const bad: string[] = []
    for (const { path, text } of sources) {
      if (ALLOWED.has(path)) continue
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        if (!/label:\s*t\([^)]*,\s*'ok'\)/.test(line)) return
        if (lines.slice(Math.max(0, i - 12), i + 12).some((l) => /'cancel'/.test(l))) bad.push(`${path}:${i + 1}`)
      })
    }
    expect(bad).toEqual([])
  })

  test('a module action is .tt-action with exactly one role: primary, secondary or quiet', () => {
    const ROLES = ['tt-btn-primary', 'tt-btn-secondary', 'tt-btn-quiet']
    const bad: string[] = []
    for (const { path, text } of sources) {
      for (const m of text.matchAll(/class:\s*'([^']*\btt-action\b[^']*)'/g)) {
        const classes = m[1]!.split(/\s+/)
        if (ROLES.filter((r) => classes.includes(r)).length !== 1) bad.push(`${path}:${text.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(bad).toEqual([])
  })

  test('a labelled button in a module is a .tt-action', () => {
    // The Tasks columns' "+ Task" (and its invisible spacer twin) is a column action, row tier, dashed: not a toolbar one.
    const ALLOWED = /\btt-kanban-add-btn\b/
    const labelled = /el\(\s*'button',\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}\s*,\s*(?:icon\([^()]*\)\s*,\s*)?t\(/g
    const bad: string[] = []
    let seen = 0
    for (const { path, text } of sources) {
      if (!path.startsWith('src/modules/')) continue
      for (const m of text.matchAll(labelled)) {
        seen++
        if (!/\btt-action\b/.test(m[1]!) && !ALLOWED.test(m[1]!)) bad.push(`${path}:${text.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(seen).toBeGreaterThan(5) // the pattern still finds the module buttons
    expect(bad).toEqual([])
  })

  test('an icon-only button carries its accessible name: it goes through iconButton() or sets aria-label', () => {
    const iconOnly = /el\(\s*'button',\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*,\s*icon\(([^()]*)\)\s*\)/g
    const bad: string[] = []
    for (const { path, text } of sources) {
      if (path.endsWith('ui/icons.ts')) continue // the helper itself
      for (const m of text.matchAll(iconOnly)) {
        if (!m[1]!.includes('aria-label')) bad.push(`${path}:${text.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(bad).toEqual([])
  })
})

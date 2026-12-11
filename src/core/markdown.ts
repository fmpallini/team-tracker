import { REF_KINDS, refPattern, type IdRefKind } from './refs'
import { highlightCode } from './highlight'
import { IMAGE_ID_RE, imageRefLine, parseImageLine } from './image-ref'
import { t, type Locale } from './i18n'

// Strip the Private-Use-Area code points inline() uses for its own
// LINK/REF/ESC placeholder tokens (U+E000–U+E007) BEFORE anything else, so
// a token spliced into the text — via a crafted link URL, ref target or
// @[label] — is unforgeable rather than merely unlikely. esc() runs on
// every string inline() feeds downstream (the body, and thus the href /
// ref target content, plus the resolver label and refTitle),
// so this one strip closes every direction at once. The REAL tokens are
// emitted by inline() AFTER esc() using the *_OPEN/*_CLOSE consts, so they
// are untouched.
const esc = (s: string) =>
  s.replace(/[\uE000-\uE007]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const ALLOWED_SCHEMES = ['http:', 'https:', 'mailto:']

/**
 * Returns `raw` (trimmed) when it is a safe external URL to put in an
 * `href`, else `null`. Safe = an explicit `http:` / `https:` / `mailto:`
 * scheme and no ASCII control or whitespace character anywhere (the latter
 * blocks `java	script:` / `java
script:` smuggling, which browsers
 * tolerate in an href). Relative, scheme-relative and fragment-only URLs
 * are rejected: this app has no server, so an in-doc relative link is
 * always a mistake, and rejecting them keeps the allowlist total.
 */
export function safeHref(raw: string): string | null {
  const url = raw.trim()
  // eslint-disable-next-line no-control-regex
  if (!url || /[\u0000-\u0020\u007f]/.test(url)) return null
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(url)
  if (!m) return null
  return ALLOWED_SCHEMES.includes(m[1]!.toLowerCase()) ? url : null
}

/** What a mention resolves to: the live label, and optionally where the target sits (the chip's tooltip). */
export interface ResolvedRef { label: string; path?: string }
/** A chip's tooltip: the target's path, then the generic hint on a second line; whichever exists when only one does. */
export function refTooltip(resolved: ResolvedRef | null, hint?: string): string {
  return [resolved?.path, hint].filter((x): x is string => !!x).join('\n')
}
export type LabelResolver = (target: RefInfo['target']) => ResolvedRef | null

const REF_PATTERN = refPattern()
const DAY_TARGET = new RegExp(`^${REF_KINDS.day.targetPattern}$`)

/** Max list nesting depth (0-indexed) — depths 0-3 = 4 levels. Shared with src/ui/editor.ts's Tab/Shift+Tab nest/promote logic so both sides agree on the cap. */
export const MAX_LIST_DEPTH = 3

// Delimiters for inline()'s ref-chip placeholder tokens — two Private Use
// Area code points (U+E000/U+E001) no markdown/HTML syntax below ever
// matches, and that esc() strips out of its input (U+E000–U+E005) before
// any pass runs — so these tokens are UNFORGEABLE from text, not merely
// unlikely, and none of the bold/italic/strike/tilde/underline passes
// below can ever match into, or split, a token.
const REF_OPEN = ''
const REF_CLOSE = ''
const REF_PLACEHOLDER = /(\d+)/g

// Same PUA rationale again (U+E004/U+E005). A link is FULLY frozen: the
// mark passes (bold/italic/strike/tilde/underline) run on the link TEXT
// alone inside the link callback, the whole `<a …>…</a>` is assembled
// there, and the entire thing is placeholder-frozen — so no later pass can
// pair a marker inside the link text with one after the closing tag (which
// used to silently rewrite saved markdown on every open/save cycle — spec
// §2.1). esc(s) already ran, so the href carries no raw quote AND no
// forged LINK/REF placeholder code point (esc() strips U+E000–U+E005)
// — so the terminal REF pass that runs AFTER this link splice cannot
// find a token to resolve inside the frozen href.
const LINK_OPEN = ''
const LINK_CLOSE = ''
const LINK_PLACEHOLDER = new RegExp(`${LINK_OPEN}(\\d+)${LINK_CLOSE}`, 'g')

// A backslash-escaped literal (\*, \[, \#, …) is frozen in a placeholder the
// moment inline() has esc()'d the line — before any link, ref or mark pass can
// see the character — and put back as plain text in the terminal splice, after
// every other pass. Same PUA rationale again (U+E006/U+E007, stripped from the
// input by esc()), so a token can't be forged from text.
//
// The escapable set is exactly what htmlToMd's escapeInline/escapeLineStart
// write. A backslash before anything else is a literal backslash, so Windows
// paths and regexes in prose are untouched. `<` and `>` appear as their esc()'d
// forms because inline() sees escaped text.
const ESC_OPEN = String.fromCharCode(0xe006)
const ESC_CLOSE = String.fromCharCode(0xe007)
const ESC_PLACEHOLDER = new RegExp(`${ESC_OPEN}(\\d+)${ESC_CLOSE}`, 'g')
const ESCAPED_CHAR = /\\(&lt;|&gt;|[\\*~[\]#.`-])/g

/**
 * Longest single line that still gets inline parsing. The link, ref and
 * underline passes below are quadratic on an "opener with no closer" line
 * (100k `@[` took ~23s on the UI thread), and no real note line is anywhere near
 * this long — a pasted log dump or minified blob is. Past it the line is shown
 * as plain escaped text, which htmlToMd reads back unchanged, so nothing is lost.
 */
const INLINE_PARSE_LIMIT = 10_000

const NBSP = String.fromCharCode(0xa0)

interface Delim { count: number; orig: number; canOpen: boolean; canClose: boolean; open: string[]; close: string[]; active: boolean }

// The other inline markers, as applyEmphasis sees them: strike / unlinked-ref
// tildes and the esc()'d underline tags. A literal `~` or `<u>` in text is
// always written escaped (frozen into a placeholder by now), so these are
// markers. A `*` run is judged by the character beyond them: in `a ~~**b**~~`
// the first `**` follows an OPENING `~~` (whitespace before it), so it opens.
const U_OPEN = '&lt;u&gt;'
const U_CLOSE = '&lt;/u&gt;'

/** Index where the run of other markers ending at `i` starts. */
function markersBefore(str: string, i: number): number {
  for (;;) {
    if (str[i - 1] === '~') i--
    else if (str.endsWith(U_OPEN, i)) i -= U_OPEN.length
    else if (str.endsWith(U_CLOSE, i)) i -= U_CLOSE.length
    else return i
  }
}

/** Index just past the run of other markers starting at `i`. */
function markersAfter(str: string, i: number): number {
  for (;;) {
    if (str[i] === '~') i++
    else if (str.startsWith(U_OPEN, i)) i += U_OPEN.length
    else if (str.startsWith(U_CLOSE, i)) i += U_CLOSE.length
    else return i
  }
}

/**
 * Bold and italic: every run of `*` is a delimiter, paired with CommonMark's
 * delimiter-stack algorithm ("process emphasis") — the one rule set that reads
 * nested and adjacent runs (`**one *two***`, `***one* two**`, `**X**a b**Y**`,
 * `*a***b**`) the way htmlToMd writes them. The regex pairs it replaced could
 * not nest a `*` inside bold, so italic inside bold reopened as literal
 * asterisks, and the next save escaped them for good.
 *
 * Flanking is this app's hugging rule, not CommonMark's punctuation-aware one:
 * a run can open when the next character is not whitespace and close when the
 * previous one is not (so "2 * 3 * 4" and "a ** b" stay text). The rest is
 * CommonMark's: a closer pairs with the nearest usable opener, two stars each
 * side make <strong> and otherwise one makes <em>, the "rule of 3" keeps
 * `*a**b*` from pairing its inner run, delimiters left inside a pair become
 * text, and unpaired stars stay literal. `bottom` is CommonMark's
 * openers_bottom, so a line of unpaired runs stays linear.
 *
 * Runs on esc()'d text with links, refs and escapes already frozen into
 * Private-Use-Area placeholder tokens, which count as ordinary characters.
 *
 * One shape stays ambiguous, as in CommonMark: italic touching the edge of a
 * bold run and followed, with no space, by more italic inside it
 * (`***a*b*c***`) — the middle `*` reads as closing the outer run. Everything
 * else htmlToMd writes reads back as written (test/markdown-fuzz.test.ts).
 */
function applyEmphasis(str: string): string {
  const parts: (string | Delim)[] = []
  const re = /\*+/g
  let last = 0
  for (let m = re.exec(str); m; m = re.exec(str)) {
    if (m.index > last) parts.push(str.slice(last, m.index))
    const n = m[0].length
    const prev = str[markersBefore(str, m.index) - 1]
    const next = str[markersAfter(str, m.index + n)]
    parts.push({
      count: n, orig: n, open: [], close: [], active: true,
      canOpen: next !== undefined && !/\s/.test(next),
      canClose: prev !== undefined && !/\s/.test(prev),
    })
    last = m.index + n
  }
  if (last === 0 && parts.length === 0) return str
  if (last < str.length) parts.push(str.slice(last))

  const delims = parts.filter((p): p is Delim => typeof p !== 'string')
  const bottom = new Map<string, number>()
  for (let c = 0; c < delims.length; c++) {
    const closer = delims[c]!
    while (closer.canClose && closer.count > 0) {
      const key = `${closer.canOpen}|${closer.orig % 3}`
      let o = c - 1
      const floor = bottom.get(key) ?? -1
      for (; o > floor; o--) {
        const opener = delims[o]!
        if (!opener.active || !opener.canOpen || opener.count === 0) continue
        const odd = (opener.canClose || closer.canOpen) && (opener.orig + closer.orig) % 3 === 0 && !(opener.orig % 3 === 0 && closer.orig % 3 === 0)
        if (!odd) break
      }
      if (o <= floor) {
        bottom.set(key, c - 1)
        break
      }
      const opener = delims[o]!
      const use = opener.count >= 2 && closer.count >= 2 ? 2 : 1
      const tag = use === 2 ? 'strong' : 'em'
      opener.count -= use
      closer.count -= use
      opener.open.unshift(`<${tag}>`)
      closer.close.push(`</${tag}>`)
      for (let k = o + 1; k < c; k++) delims[k]!.active = false
    }
    if (!closer.canOpen && closer.count > 0) closer.active = false
  }
  return parts.map((p) => (typeof p === 'string' ? p : p.close.join('') + '*'.repeat(p.count) + p.open.join(''))).join('')
}

function inline(s: string, resolveLabel?: LabelResolver, refTitle?: string, linkHint?: string): string {
  if (s.length > INLINE_PARSE_LIMIT) return esc(s).replace(ESCAPED_CHAR, '$1')
  // A run of spaces would collapse to one on screen (the editor's
  // white-space: normal), so a typed "a    b" reopened as "a b". Keep one
  // breaking space and make the rest non-breaking; htmlToMd's inlineMd turns
  // them back into plain spaces, so the markdown keeps exactly what was typed.
  let out = esc(s).replace(/ {2,}/g, (run) => ' ' + NBSP.repeat(run.length - 1))
  const escapes: string[] = []
  out = out.replace(ESCAPED_CHAR, (_, c: string) => {
    escapes.push(c)
    return `${ESC_OPEN}${escapes.length - 1}${ESC_CLOSE}`
  })
  // refs primeiro (labels não contêm ]): @[label](person:ID) | @[label](day:date) | @[label](action:ID) | @[label](milestone:ID) | @[label](risk:ID)
  //
  // Each match is extracted into a placeholder token here; the actual
  // <a data-ref="${ref}"> markup is spliced back in only as the LAST step
  // below, after every other substitution in this function has already run.
  // Building the <a> tag directly at this point (as this used to do) isn't
  // safe: the substitutions further down re-scan the *entire* string,
  // including whatever this pass already emitted — and the single-tilde
  // marker's own template (`class="tt-unlinked-ref"`) contains a literal,
  // unescaped `"`. A ref value containing `~x~` — reachable through
  // ui/editor.ts's clipboard paste, either via a crafted `data-ref`
  // attribute or, since this function has no way to tell the two apart,
  // via plain `@[label](kind:x~y~z)`-shaped *text* in the pasted HTML —
  // would let that injected `"` land inside the still-open
  // `data-ref="..."` attribute and break out of it, even though `esc(s)`
  // above already neutralizes any quote that was in the *original* text.
  // Deferring the real HTML to the last step handles the mark passes (they
  // all run before the terminal splice). The terminal REF splice DOES
  // run after this chip is spliced back, so a forged LINK placeholder
  // token smuggled into `ref` could otherwise be resolved inside the
  // rebuilt `data-ref="..."` — that direction is closed at the source by
  // esc() stripping U+E000–U+E005 from the input.
  const refChips: string[] = []
  out = out.replace(REF_PATTERN, (_, label: string, ref: string) => {
    const target = resolveLabel ? parseRef(ref) : null
    const resolved = target ? resolveLabel!(target) : null
    const shown = resolved !== null ? esc(resolved.label) : label
    const tip = refTooltip(resolved, refTitle)
    const titleAttr = tip ? ` title="${esc(tip)}"` : ''
    refChips.push(`<a class="ref" data-ref="${ref}" contenteditable="false"${titleAttr}>@${shown}</a>`)
    return `${REF_OPEN}${refChips.length - 1}${REF_CLOSE}`
  })
  // The five inline mark passes (bold / italic / strike / former-@-mention
  // single-tilde / escaped <u>). Run on the link TEXT alone inside the link
  // callback below, then on the body after links are
  // extracted — so a marker inside link text is never paired with one that
  // sits after the link. The single-tilde pass is distinct from the
  // double-tilde strike rule right above it: strike has already consumed
  // every `~~...~~` pair by the time single-tilde runs, so only genuine
  // single-tilde spans remain.
  //
  // Every pair must HUG its text (no whitespace just inside either marker),
  // the same flanking rule CommonMark uses. Without it ordinary prose turned
  // into formatting: "~5 min and ~10 min" lost its tildes to a muted span,
  // "2 * 3 * 4" italicised the 3, "2 ** 3 ** 4" bolded it. htmlToMd keeps
  // the other half of the contract — see `mark()` below, which moves edge
  // whitespace outside the markers on the way out.
  const applyMarks = (str: string): string => {
    str = applyEmphasis(str)
    str = str.replace(/~~(?=[^~\s])([^~]*[^~\s])~~/g, '<s>$1</s>')
    str = str.replace(/~(?=[^~\s])([^~]*[^~\s])~/g, '<span class="tt-unlinked-ref">$1</span>')
    str = str.replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/g, '<u>$1</u>')
    return str
  }
  // Links: format the link text, assemble the whole <a>…</a>, and freeze all
  // of it in one placeholder — no later pass can reach inside or straddle it.
  // esc(s) at the top already turned any `"` in the URL into `&quot;` AND
  // stripped every U+E000–U+E005 code point, so a URL can neither break out
  // of the href attribute nor smuggle a forged REF placeholder token
  // that the terminal REF pass below (which runs AFTER this splice) would
  // resolve inside the frozen href; safeHref gates the scheme, and a
  // rejected URL drops the <a> and keeps only the visible text (its marks
  // then get applied by the body pass below).
  //
  // Link text is `[^\]]+` (no `]`); the URL is a run of non-paren chars with
  // at most one level of *balanced* `(...)` — so a rejected scheme like
  // `javascript:alert(1)` is consumed whole and degrades to just its text
  // with no orphan `)` left behind. A URL still cannot contain an unbalanced
  // `)` (that closes the link) — a documented boundary.
  const linkTags: string[] = []
  out = out.replace(/\[([^\]]+)\]\(((?:[^()]|\([^()]*\))+)\)/g, (m, text: string, rawUrl: string) => {
    const href = safeHref(rawUrl)
    // Not a safe link: keep the WHOLE `[text](target)` as literal text. It used
    // to return just `text`, so "see [1](page 2)" displayed "see 1" and the
    // next edit of that note saved it back without the brackets and parens.
    // Still inert: `m` is already esc()'d, so nothing here can become markup.
    if (!href) return m
    // `title` shows the destination on hover (the visible link text is often
    // a label, not the URL). `linkHint`, when supplied by the editor, adds a
    // second line spelling out the Ctrl/middle-click-to-open gesture — a
    // plain click only places the caret so the link text stays editable.
    // href is already safeHref-validated (no control chars, no `"`); esc()
    // covers the hint. htmlToMd ignores `title`, so nothing persists.
    // `href` is already escaped (it is a slice of esc(s)); escaping it again
    // turned a URL's `&` into a visible `&amp;` in the tooltip.
    const titleAttr = ` title="${href}${linkHint ? `\n${esc(linkHint)}` : ''}"`
    linkTags.push(`<a href="${href}"${titleAttr} target="_blank" rel="noopener noreferrer nofollow">${applyMarks(text)}</a>`)
    return `${LINK_OPEN}${linkTags.length - 1}${LINK_CLOSE}`
  })
  out = applyMarks(out)
  // Terminal splice order: LINK first, then REF. Link text can contain a
  // REF placeholder token (refs are extracted before links), so the
  // <a>…</a> HTML must be spliced back in before those tokens are
  // resolved. Ref-chip HTML never contains a LINK token, so LINK-first is
  // safe.
  //
  // Each pass falls back to the literal match (not e.g. an empty string) on
  // an index with no corresponding entry. esc() strips U+E000–U+E005 from
  // the input up front, so a well-formed token here is always one this
  // function itself just produced and always has a matching entry; the
  // fallback is a belt-and-braces inert default, not a reachable path.
  out = out.replace(LINK_PLACEHOLDER, (m, i: string) => linkTags[Number(i)] ?? m)
  out = out.replace(REF_PLACEHOLDER, (m, i: string) => refChips[Number(i)] ?? m)
  out = out.replace(ESC_PLACEHOLDER, (m, i: string) => escapes[Number(i)] ?? m)
  return out
}

// A plain space at the very end of a block is CSS-collapsed to zero width,
// so after a line like "**Label:** " Chrome resolves an end-of-line click to
// a caret INSIDE the <strong> and typing sticks to bold (every template line
// shaped "**Label:** " hit this). A trailing &nbsp; keeps a real, visible
// caret slot after the formatting; htmlToMd normalizes it back to a regular
// space so documents never accumulate U+00A0.
const blockInline = (s: string, resolveLabel?: LabelResolver, refTitle?: string, linkHint?: string) =>
  inline(s, resolveLabel, refTitle, linkHint).replace(/ $/, '&nbsp;')

/**
 * A line's leading run of plain spaces (Tab-inserted indent — see
 * ui/editor.ts) is rendered as non-breaking spaces so it survives the
 * editor's default `white-space: normal` instead of collapsing to one space
 * on re-render. htmlToMd's inlineMd normalizes '\u00a0' straight back to
 * plain spaces on the way out (existing behavior), so storage always stays
 * plain-space text — human-readable, and stable across repeated round trips.
 */
function preserveIndent(s: string): string {
  const m = /^( +)/.exec(s)
  if (!m) return s
  return '\u00a0'.repeat(m[1]!.length) + s.slice(m[1]!.length)
}

/** Length of the run of backticks a line starts with — a run of 3+ is a code fence. */
function leadingBackticks(line: string): number {
  let n = 0
  while (line[n] === '`') n++
  return n
}

/** The fence for a code block holding `lines`: ``` unless a line would close it early, then one backtick longer than the longest such line's run. */
function fenceFor(lines: readonly string[]): string {
  let len = 3
  for (const l of lines) {
    const run = leadingBackticks(l)
    if (run >= len) len = run + 1
  }
  return '`'.repeat(len)
}

/**
 * The closing backtick run a fence opened at `lines[i]` (a line starting with
 * `run` backticks, run >= 3) needs. Shared by `mdToHtml` and `fencedLines`;
 * the rule itself is explained above `mdToHtml`'s `preBuf`.
 */
function openerFence(lines: readonly string[], i: number, run: number): number {
  return run > 3 && lines.slice(i + 1).some((l) => leadingBackticks(l) >= run) ? run : 3
}

/**
 * Which of `lines` sit in a fenced code block, the fence lines included, by
 * the rule `mdToHtml`'s fence branch applies (both open a fence through
 * `openerFence`). For readers that work on markdown lines instead of
 * rendering them. `unclosed` is true when the last block runs to the end of
 * input. Appending a ``` line as the new last line then closes it, whatever
 * its opener's length: with no closer that long after it, a longer opener
 * closes on any ``` line. Lines appended after that closer can change this,
 * because a longer opener counts as long once any later line is that long.
 */
export function fencedLines(lines: readonly string[]): { fenced: boolean[]; unclosed: boolean } {
  const fenced: boolean[] = []
  let fence = 0 // the closing run the open block needs; 0 = outside a block
  for (const [i, line] of lines.entries()) {
    const run = leadingBackticks(line)
    if (fence) {
      fenced.push(true)
      if (run >= fence) fence = 0
      continue
    }
    if (run >= 3) {
      fenced.push(true)
      fence = openerFence(lines, i, run)
      continue
    }
    fenced.push(false)
  }
  return { fenced, unclosed: fence !== 0 }
}

/** A markdown task item's state: `- [ ]` open, `- [x]` done, `- [>]` carried over to a later note. */
export type TaskState = 'open' | 'done' | 'carried'

/** What follows a bullet's `- ` when the item is a task: `[ ]`, `[x]`, `[X]` or `[>]`, then optionally a space and the text. Group 1 is the state marker, group 2 the item text. */
export const TASK_PREFIX = /^\[( |x|X|>)\](?: (.*))?$/

const TASK_BY_MARK: Readonly<Record<string, TaskState>> = { ' ': 'open', x: 'done', X: 'done', '>': 'carried' }
const MD_MARK_OF_TASK: Readonly<Record<TaskState, string>> = { open: '[ ]', done: '[x]', carried: '[>]' }
const TEXT_MARK_OF_TASK: Readonly<Record<TaskState, string>> = { open: '☐', done: '☑', carried: '↪' }

/**
 * The task state an `<li>` carries, or `null`. Only a bullet (`ul`) item can be
 * a task: `1. [ ] a` is never parsed as one, so an `<ol>` item's `data-task`
 * (a stale attribute after the editor converts the list) is ignored and the
 * item serializes as a plain numbered one. An unknown attribute value is
 * ignored too, so a hand-built or pasted `data-task="x"` never writes a marker.
 */
function taskOf(li: HTMLElement, listTag: string): TaskState | null {
  if (listTag !== 'ul') return null
  const v = li.getAttribute('data-task')
  return v === 'open' || v === 'done' || v === 'carried' ? v : null
}

export function mdToHtml(md: string, resolveLabel?: LabelResolver, refTitle?: string, linkHint?: string): string {
  const lines = md.split('\n'); const out: string[] = []
  interface ListFrame { type: 'ul' | 'ol'; depth: number; hasOpenLi: boolean }
  const stack: ListFrame[] = []
  const closeFrame = (f: ListFrame) => { if (f.hasOpenLi) out.push('</li>'); out.push(`</${f.type}>`) }
  const closeList = () => { while (stack.length) closeFrame(stack.pop()!) }
  // Adds one list item at `rawDepth` (parsed from the line's leading-space
  // run, pre-clamp). Depth is capped at both the current nesting context
  // (stack.length — you can only ever nest one level deeper than whatever
  // is currently open) and MAX_LIST_DEPTH, so a malformed/hand-typed indent
  // jump never produces an orphaned list structure.
  //
  // `task` is a bullet's `[ ]` / `[x]` / `[>]` state (`null` for a plain item or
  // an ordered one — `1. [ ] a` keeps its brackets as text).
  //
  // `parsedVal` is the item's own written number (`null` for bullets). Only
  // the first item's number counts, as the list's `start` (standard markdown):
  // the rest count up from it. Items carry no number of their own — a per-item
  // `value` is copied by the browser when Enter splits an item and kept when
  // one is deleted, so the editor showed 5, 5, 6 or a gap, and saved it.
  const addListItem = (rawDepth: number, type: 'ul' | 'ol', itemHtml: string, parsedVal: number | null, task: TaskState | null = null) => {
    const depth = Math.min(rawDepth, stack.length, MAX_LIST_DEPTH)
    while (stack.length && stack[stack.length - 1]!.depth > depth) closeFrame(stack.pop()!)
    let top = stack[stack.length - 1]
    if (top && top.depth === depth && top.type !== type) { closeFrame(stack.pop()!); top = stack[stack.length - 1] }
    if (top && top.depth === depth && top.type === type) {
      if (top.hasOpenLi) out.push('</li>')
    } else {
      out.push(type === 'ol' && parsedVal !== null && parsedVal !== 1 ? `<ol start="${parsedVal}">` : `<${type}>`)
      stack.push({ type, depth, hasOpenLi: false })
      top = stack[stack.length - 1]!
    }
    // An empty item gets the <br> Chromium itself puts in a fresh <li>: without a
    // line box the caret cannot land in it, and the arrow keys skip a task item
    // (its marker is CSS-drawn, so nothing else gives it height). htmlToMd reads
    // a lone <br> as empty, so the markdown is unchanged.
    out.push(`<li${task ? ` data-task="${task}"` : ''}>`, itemHtml || '<br>')
    top!.hasOpenLi = true
  }
  // Flat blockquote (no nesting — like H1–H3): consecutive `> ` lines buffer
  // here and flush as one <blockquote>, inner lines joined by <br>; a bare
  // `>` line contributes an empty inner line, so `> a` / `>` / `> b` becomes
  // `a<br><br>b`. Every non-`>` branch flushes the buffer first, and the
  // blockquote branch itself calls closeList() before buffering, exactly as
  // the heading/hr branches do.
  let bqBuf: string[] | null = null
  const flushBq = () => {
    if (bqBuf === null) return
    const inner = bqBuf
      .map(l => blockInline(preserveIndent(l), resolveLabel, refTitle, linkHint))
      .join('<br>')
    out.push(`<blockquote>${inner}</blockquote>`)
    bqBuf = null
  }
  // Fenced code block: a ``` line opens a literal-text region that runs to
  // the next ``` line (or end of input). Inner lines are NOT inline-parsed
  // and NOT block-parsed — `> `, `- `, `**x**` inside a fence all stay
  // verbatim, matching every mainstream markdown flavor. Any text after the
  // opening ``` (a language tag like ```js) is discarded: the highlighter is
  // language-agnostic (colours by token shape, not by a declared grammar),
  // so it has no use for the tag. htmlToMd emits the same bare fences.
  //
  // highlightCode() does the same esc()-equivalent escaping this used to do
  // inline, then wraps token runs in `<span class="hl-…">`. The spans are
  // decoration only — preLines() reads straight through them, so htmlToMd
  // and htmlToPlainText still serialise the literal text — and ui/editor.ts
  // strips them from whichever block the caret is in so editing stays on
  // plain text.
  //
  // The fence that closes a block must be at least as long as the one that
  // opened it (CommonMark's rule), so a block holding a ``` line is written
  // with a longer fence (see fenceFor) and survives the round trip. A ```
  // opener (every block written before long fences existed) still closes on
  // any line starting with ``` — unchanged. A longer opener counts as long
  // only when a closer of its length follows: older notes can hold a literal
  // "````" text line (pasted, or typed and left without Enter), which used to
  // close on the next ``` line and must keep doing so.
  let preBuf: string[] | null = null
  let preFence = 0
  const flushPre = () => {
    if (preBuf === null) return
    const body = preBuf.join('\n')
    // The HTML parser drops one newline straight after <pre>, so a block that
    // starts with blank lines gets a sacrificial one — otherwise each save and
    // reopen would eat a leading blank line.
    const html = body === '' ? '<br>' : highlightCode(body)
    out.push(`<pre>${html.startsWith('\n') ? '\n' : ''}${html}</pre>`)
    preBuf = null
  }
  for (const [i, line] of lines.entries()) {
    if (preBuf !== null) {
      if (leadingBackticks(line) >= preFence) { flushPre(); continue }
      preBuf.push(line); continue
    }
    const run = leadingBackticks(line)
    if (run >= 3) {
      flushBq(); closeList(); preBuf = []
      preFence = openerFence(lines, i, run)
      continue
    }
    const bq = /^> ?(.*)$/.exec(line)
    if (bq) { closeList(); (bqBuf ??= []).push(bq[1]!); continue }
    flushBq()
    const h = /^(#{1,3}) (.*)$/.exec(line)
    const ul = /^( *)- (.*)$/.exec(line)
    const ol = /^( *)(\d+)\. (.*)$/.exec(line)
    const hr = /^-{3,}$/.test(line)
    const img = parseImageLine(line.trimEnd())
    // An image is an atomic block with no children: the editor fills in the <img> from the image store (ui/image-host.ts).
    if (img) { closeList(); out.push(`<div class="tt-img" contenteditable="false" data-img-id="${img.id}" data-alt="${esc(img.alt)}"></div>`) }
    else if (h) { closeList(); out.push(`<h${h[1]!.length}>${blockInline(preserveIndent(h[2]!), resolveLabel, refTitle, linkHint)}</h${h[1]!.length}>`) }
    else if (ul) {
      // Only reached outside a fence (the fence branch above `continue`s), so fenced `- [ ] a` stays literal.
      const m = TASK_PREFIX.exec(ul[2]!)
      const text = m ? (m[2] ?? '') : ul[2]!
      addListItem(Math.floor(ul[1]!.length / 2), 'ul', blockInline(preserveIndent(text), resolveLabel, refTitle, linkHint), null, m ? TASK_BY_MARK[m[1]!]! : null)
    }
    else if (ol) addListItem(Math.floor(ol[1]!.length / 2), 'ol', blockInline(preserveIndent(ol[3]!), resolveLabel, refTitle, linkHint), Number(ol[2]))
    else if (hr) { closeList(); out.push('<hr>') }
    else { closeList(); out.push(`<div>${line ? blockInline(preserveIndent(line), resolveLabel, refTitle, linkHint) : '<br>'}</div>`) }
  }
  flushBq(); flushPre(); closeList(); return out.join('')
}

export interface RefInfo {
  label: string
  target:
    | { kind: 'person'; id: string }
    | { kind: 'day'; date: string }
    | { kind: 'action'; id: string }
    | { kind: 'milestone'; id: string }
    | { kind: 'risk'; id: string }
    | { kind: 'pnote'; id: string }
    | { kind: 'tnote'; id: string }
}
export function parseRef(href: string): RefInfo['target'] | null {
  const sep = href.indexOf(':')
  if (sep < 0) return null
  const kind = href.slice(0, sep)
  if (!(kind in REF_KINDS)) return null
  const target = href.slice(sep + 1)
  if (kind === 'day') return DAY_TARGET.test(target) ? { kind: 'day', date: target } : null
  return { kind: kind as IdRefKind, id: target }
}

/**
 * Reads a CSS `font-weight` and reports whether it means bold — `null` when
 * the element has no `font-weight` set at all (i.e. defer to the tag), as
 * opposed to `false` for an *explicit* non-bold value, which must override
 * the tag (see inlineMd's doc comment for why that distinction matters).
 */
function styleBold(el: HTMLElement): boolean | null {
  const fw = el.style.fontWeight
  if (fw === '') return null
  if (fw === 'bold' || fw === 'bolder') return true
  if (fw === 'normal' || fw === 'lighter') return false
  const n = Number(fw)
  return Number.isNaN(n) ? null : n >= 600
}

/** Same null-means-"no opinion" contract as styleBold, for `font-style`. */
function styleItalic(el: HTMLElement): boolean | null {
  const fs = el.style.fontStyle
  if (fs === '') return null
  return fs === 'italic' || fs === 'oblique'
}

/** Same null-means-"no opinion" contract as styleBold, for one `text-decoration-line` keyword (`underline` or `line-through`). */
function styleHasDecoration(el: HTMLElement, line: 'underline' | 'line-through'): boolean | null {
  const td = el.style.textDecorationLine || el.style.textDecoration
  if (!td) return null
  if (td === 'none') return false
  return td.includes(line)
}

/**
 * Escapes literal text so that mdToHtml reading it back yields exactly the same
 * characters: every marker character gets a backslash, `<` only where it would
 * open an underline tag, and a backslash that would otherwise pair with what
 * follows it (an escapable character, or the next node's first character when
 * only whitespace is left — mark() moves edge whitespace outside a marker pair,
 * which would put the backslash right before the closing marker) is doubled.
 */
function escapeInline(text: string): string {
  return text.replace(/\\(?=[\\*~[\]<>#.`-]|\s*$)|[*~[\]]|<(?=\/?u>)/g, (m) => `\\${m}`)
}

/**
 * A plain line's leading characters that mdToHtml would parse as a block
 * (heading, quote, fence, rule, bullet, numbered item) get one backslash, so a
 * pasted "# x" or "1. step" stays the text it was.
 */
function escapeLineStart(line: string): string {
  if (/^#{1,3} /.test(line) || line.startsWith('>') || line.startsWith('```') || /^-{3,}$/.test(line)) return `\\${line}`
  return line.replace(/^( *)- /, '$1\\- ').replace(/^( *)(\d+)\. /, '$1$2\\. ')
}

/** escapeLineStart for every line of a multi-line string (a <br>-split block). */
const escapeLines = (s: string): string => s.split('\n').map(escapeLineStart).join('\n')

/**
 * One inline leaf (see collectLeaves) as markdown: text, a link, a ref chip or
 * the unlinked-ref marker. `active` is the formatting already open around it,
 * which a link's or marker's own text is written relative to.
 */
function inlineMd(node: Node, active: InlineFormat): string {
  // U+00A0 → ' ': undo mdToHtml's caret-slot &nbsp; (and the nbsp Chrome
  // itself inserts while editing) so markdown only ever stores plain spaces.
  if (node.nodeType === Node.TEXT_NODE) return escapeInline((node.textContent ?? '').replace(/\u00a0/g, ' '))
  if (!(node instanceof HTMLElement)) return ''
  const kids = () => inlineNodesMd(Array.from(node.childNodes), active)
  const tag = node.tagName.toLowerCase()
  if (tag === 'a' && node.dataset.ref) {
    const label = (node.textContent ?? '').replace(/^@/, '')
    const safeLabel = label.replace(/[[\]()\\]/g, '')
    return `@[${safeLabel}](${node.dataset.ref})`
  }
  // External link (no data-ref). Re-validate the href through safeHref on the
  // way out — a disallowed scheme drops the <a> and keeps only its text.
  // Brackets typed in the link text are already escaped (`\[`), and inline()
  // freezes escapes before its link pass, so they stay text and can't reopen
  // the [text](url) grammar. A raw bracket (a ref chip's `@[label]` inside the
  // link) can, so only those are dropped.
  if (tag === 'a' && !node.dataset.ref) {
    const href = safeHref(node.getAttribute('href') ?? '')
    const text = kids().replace(/\\[[\]]|[[\]]/g, (m) => (m.length === 2 ? m : ''))
    return href ? `[${text}](${href})` : text
  }
  if (tag === 'br') return ''
  // Without this case, the generic handling below would unwrap the span and
  // drop the marker entirely — re-rendering a note through the rich editor
  // (even untouched) would silently flatten it back to bare text.
  if (tag === 'span' && node.classList.contains('tt-unlinked-ref')) return mark(kids(), '~')
  return kids()
}

/** Elements written as one unit (inlineMd), never descended for formatting. */
const isLeafElement = (el: HTMLElement): boolean => {
  const tag = el.tagName.toLowerCase()
  return tag === 'a' || tag === 'br' || (tag === 'span' && el.classList.contains('tt-unlinked-ref'))
}

interface Leaf { node: Node; fmt: InlineFormat }

/**
 * Flattens inline nodes into leaves, each with the full set of formats it is
 * under. The DOM's own nesting is dropped on purpose: `<b><i>x</i></b>` next to
 * `<i><b>y</b></i>`, `<i>a</i><i>b</i>` and `<em>…<em>x</em>…</em>` all look
 * like one run, and runsMd writes each shape the same way.
 */
function collectLeaves(nodes: readonly Node[], fmt: InlineFormat, out: Leaf[]): Leaf[] {
  for (const n of nodes) {
    if (n.nodeType === Node.TEXT_NODE) { out.push({ node: n, fmt }); continue }
    if (!(n instanceof HTMLElement)) continue
    const tag = n.tagName.toLowerCase()
    // Inert on the page (never executes here — see ui/editor.ts's paste doc
    // comment on DOMParser) but its text would otherwise leak into the note.
    if (tag === 'script' || tag === 'style') continue
    if (isLeafElement(n)) { out.push({ node: n, fmt }); continue }
    const f = formatOf(n)
    collectLeaves(Array.from(n.childNodes), f ? union(fmt, f) : fmt, out)
  }
  return out
}

/** Outermost first when two formats start together and run equally far. */
const FORMAT_KEYS = ['strike', 'underline', 'bold', 'italic'] as const

/**
 * Leaves as markdown with a canonical nesting: at each point, the format that
 * is not open yet and runs furthest is opened first, around everything it
 * covers. Equal-looking DOM therefore always writes the same markdown, and
 * adjacent runs of one format are one pair of markers (`*a**b*` — two italic
 * siblings written apart — reads back as bold).
 */
function runsMd(leaves: readonly Leaf[], active: InlineFormat): string {
  let out = ''
  for (let i = 0; i < leaves.length;) {
    let best: (typeof FORMAT_KEYS)[number] | null = null
    let end = i + 1
    for (const k of FORMAT_KEYS) {
      if (!leaves[i]!.fmt[k] || active[k]) continue
      let j = i + 1
      while (j < leaves.length && leaves[j]!.fmt[k]) j++
      if (best === null || j > end) { best = k; end = j }
    }
    if (best === null) { out += inlineMd(leaves[i]!.node, active); i++; continue }
    const f = { ...NO_FORMAT, [best]: true }
    out += withFormat(runsMd(leaves.slice(i, end), union(active, f)), f, active)
    i = end
  }
  return out
}

/** Inline nodes as markdown, inside formatting `active` already applies. */
function inlineNodesMd(nodes: readonly Node[], active: InlineFormat = NO_FORMAT): string {
  return runsMd(collectLeaves(nodes, active, []), active)
}

interface InlineFormat { bold: boolean; italic: boolean; underline: boolean; strike: boolean }

const NO_FORMAT: InlineFormat = { bold: false, italic: false, underline: false, strike: false }

const union = (a: InlineFormat, b: InlineFormat): InlineFormat => ({
  bold: a.bold || b.bold, italic: a.italic || b.italic, underline: a.underline || b.underline, strike: a.strike || b.strike,
})

/**
 * The plain formatting an element applies, or null for anything that is not
 * a plain formatting run (a link, a ref chip, the unlinked-ref marker, a
 * <br>, or an element that formats nothing).
 *
 * Formatting is tag-based by default (b/strong => bold, etc.) but an
 * *explicit* inline style always overrides the tag — needed for clipboard
 * HTML from apps that represent real inline formatting via `style=`
 * rather than semantic tags (Google Docs' inline bold is
 * `<span style="font-weight:700">`, not `<strong>`), and for apps that
 * reuse a formatting tag as a plain, non-formatting wrapper (Docs wraps
 * its *entire* clipboard export in `<b style="font-weight:normal">`,
 * which would otherwise bold the whole paste). `??`, not `||`: an
 * explicit `false` (the override case) must not fall through to the tag
 * default the way `false || tagDefault` would.
 */
function formatOf(node: Node): InlineFormat | null {
  if (!(node instanceof HTMLElement)) return null
  const tag = node.tagName.toLowerCase()
  if (tag === 'a' || tag === 'br' || tag === 'script' || tag === 'style') return null
  if (tag === 'span' && node.classList.contains('tt-unlinked-ref')) return null
  const f: InlineFormat = {
    bold: styleBold(node) ?? (tag === 'strong' || tag === 'b'),
    italic: styleItalic(node) ?? (tag === 'em' || tag === 'i'),
    underline: styleHasDecoration(node, 'underline') ?? tag === 'u',
    strike: styleHasDecoration(node, 'line-through') ?? (tag === 's' || tag === 'strike' || tag === 'del'),
  }
  return f.bold || f.italic || f.underline || f.strike ? f : null
}

/** `out` wrapped in the markers of every format in `f` that `active` does not already apply. */
function withFormat(out: string, f: InlineFormat, active: InlineFormat): string {
  if (f.bold && !active.bold) out = mark(out, '**')
  if (f.italic && !active.italic) out = mark(out, '*')
  // Underline keeps edge whitespace outside its tags too: applyEmphasis judges
  // a `*` run by the character beyond an adjacent <u>/</u>, which must be the
  // text itself (`**<u>x</u>**`), not a space inside the tag.
  if (f.underline && !active.underline) out = mark(out, '<u>', '</u>')
  if (f.strike && !active.strike) out = mark(out, '~~')
  return out
}

/**
 * Wraps `text` in a markdown marker pair with any whitespace at its edges kept
 * OUTSIDE the pair. A selection like "hello " (word plus its trailing space)
 * is bold in the editor's DOM, but `**hello **` no longer parses as bold
 * (mdToHtml's markers must hug their text), so it would re-open as literal
 * asterisks. Whitespace-only text gets no marker at all.
 */
function mark(text: string, marker: string, closer = marker): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!
  return m[2] === '' ? text : `${m[1]}${marker}${m[2]}${closer}${m[3]}`
}

// Splits `nodes` at <br> boundaries into per-line node arrays. A <br>
// doesn't have to be a direct child of `nodes` to mark a line boundary —
// bolding/italicizing a multi-line selection makes the browser wrap the
// whole run (including the <br>) in a single <b>/<i> etc. — so this recurses
// into any child that still contains a <br>, splitting it into per-line
// clones of that same wrapper (an empty resulting line is dropped, matching
// a trailing top-level <br> producing no extra empty segment). Deep-clones
// `nodes` up front so moving pieces into new per-line wrappers never
// detaches anything from the live editor DOM.
//
// The overwhelmingly common case is a block with no <br> at all (a single
// line): nothing is ever moved into a wrapper, so the deep-clone is pure
// waste on every getMd()/htmlToPlainText() call. Detect that up front and
// hand the original nodes straight back — every caller only *reads* them
// (inlineMd/inlineText), never mutates.
function nodeRunHasBr(nodes: Node[]): boolean {
  return nodes.some(
    (n) => n instanceof HTMLElement && (n.tagName.toLowerCase() === 'br' || n.querySelector('br') !== null)
  )
}

function segmentsToLineNodes(nodes: Node[]): Node[][] {
  if (!nodeRunHasBr(nodes)) return [nodes]
  const segments: Node[][] = [[]]
  nodes.map(n => n.cloneNode(true)).forEach(node => {
    if (node instanceof HTMLElement && node.tagName.toLowerCase() === 'br') {
      segments.push([])
    } else if (node instanceof HTMLElement && node.querySelector('br')) {
      segmentsToLineNodes(Array.from(node.childNodes)).forEach((sub, i) => {
        if (i > 0) segments.push([])
        if (sub.length > 0) {
          const wrapper = node.cloneNode(false) as HTMLElement
          sub.forEach(n => wrapper.appendChild(n))
          segments[segments.length - 1]!.push(wrapper)
        }
      })
    } else {
      segments[segments.length - 1]!.push(node)
    }
  })
  if (segments.length > 1 && segments[segments.length - 1]!.length === 0) segments.pop()
  return segments
}

// Renders each <br>-split line with `render` and joins with '\n' — shared by
// blockToMdNodes (markdown output) and blockToTextNodes (plain-text output),
// which differ only in which renderer they pass.
function segmentsToLines(nodes: Node[], render: (line: Node[]) => string): string {
  return segmentsToLineNodes(nodes).map(render).join('\n')
}

// Splits a run of nodes at <br> boundaries and joins each segment's rendered
// markdown with '\n', so soft line breaks survive the html -> markdown
// conversion. A trailing <br> produces no extra empty line.
function blockToMdNodes(nodes: Node[]): string {
  return segmentsToLines(nodes, inlineNodesMd)
}

// An <li>'s nested <ul>/<ol> sub-list(s), rendered separately from the
// item's own text by both renderListMd and renderListText. Not necessarily a
// *direct* child — real contenteditable editing at deep nesting (Chrome
// restructuring on Enter/Backspace merges inside a multi-level list) can
// land the sub-list a level or two down, wrapped in a stray <div>/<p>. This
// walks through any such wrapper, stopping (without descending further) as
// soon as it finds a ul/ol, so a sub-list one wrapper deep is still found as
// this item's own nested list rather than silently flattened into its text.
function nestedListsOf(li: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = []
  const search = (node: Element) => {
    Array.from(node.children).forEach(child => {
      if (child.tagName.toLowerCase() === 'ul' || child.tagName.toLowerCase() === 'ol') found.push(child as HTMLElement)
      else search(child)
    })
  }
  search(li)
  return found
}

// An <li>'s own content nodes with every nested <ul>/<ol> (however deep,
// however wrapped) stripped out — what's left is exactly what belongs on
// this item's own line. Works on a deep clone so stripping never touches
// the live editor DOM the nodes came from.
function liOwnContentNodes(li: HTMLElement): Node[] {
  const clone = li.cloneNode(true) as HTMLElement
  clone.querySelectorAll('ul, ol').forEach(list => list.remove())
  return Array.from(clone.childNodes)
}


// Block-level tags htmlToMd's top-level walker recognizes as direct
// children of its root. Also used by unwrapBlockContainers below to
// detect a non-block wrapper that needs splitting.
export const BLOCK_TAGS = new Set(['div', 'p', 'ul', 'ol', 'h1', 'h2', 'h3', 'hr', 'table', 'blockquote', 'pre'])

function isBlockTag(el: Element): boolean {
  return BLOCK_TAGS.has(el.tagName.toLowerCase())
}

/**
 * Some real-world clipboard sources wrap an entire multi-paragraph paste in
 * a single non-block "container" element — most notably Google Docs, whose
 * whole export is `<b style="font-weight:normal" id="docs-internal-guid-
 * ...">` around every paragraph. htmlToMd's top-level walker only
 * recognizes block tags (BLOCK_TAGS) as *direct* children of its root, so a
 * block buried one level inside such a wrapper is invisible to it: its
 * paragraphs collapse into one run-on inline blob instead of separate
 * lines, and whatever formatting the wrapper carries (bold, in Docs' case
 * reliably cancelled via `font-weight:normal`, but potentially real for
 * other sources) ends up applied — or, worse, incorrectly applied — to
 * that whole blob at once instead of scoped per-paragraph.
 *
 * Called on ui/editor.ts's parsed clipboard fragment before htmlToMd runs.
 * Repeatedly replaces any element whose children are *entirely* block-level
 * (deliberately narrow — a wrapper mixing inline and block content is left
 * alone, since there's no single sane way to split it without more
 * context) with clones of those block children, each one's own content
 * re-wrapped in a shallow clone of the removed wrapper — so real
 * formatting the wrapper carried is preserved and correctly scoped to each
 * block individually, while a wrapper that (like Docs') carries none
 * simply disappears.
 */
// Elements that already have their own correct, structure-aware handling
// elsewhere in this file (a <ul>/<ol>'s <li> nesting another <ul>/<ol>;
// a <table>'s <td>/<th> wrapping a <p>) and must never be treated as a
// generic wrapper to dissolve, even though their children happen to all
// be block-level tags too.
const STRUCTURAL_CONTAINERS = new Set(['li', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot'])

// Block children of an unwrapped container that hold inline content, so
// pushing a shallow clone of the container (an `<i>`/`<b>` carrying real
// formatting) inside them keeps that formatting scoped per-block. `<ul>`,
// `<ol>`, `<table>`, `<hr>`, `<pre>` are deliberately excluded — see the
// call site.
const REWRAPPABLE_BLOCKS = new Set(['div', 'p', 'h1', 'h2', 'h3', 'blockquote'])

export function unwrapBlockContainers(root: HTMLElement): void {
  for (;;) {
    const wrapper = Array.from(root.querySelectorAll<HTMLElement>('*')).find((el) => {
      if (isBlockTag(el) || STRUCTURAL_CONTAINERS.has(el.tagName.toLowerCase())) return false
      const kids = Array.from(el.children)
      // A bare <br> among the block children — Google Docs appends one at the
      // end of its `<b id="docs-internal-guid">` wrapper — must not disqualify
      // the wrapper: it carries no content and blocks already break lines, so
      // it is dropped on unwrap. Everything else must be block-level.
      const blockKids = kids.filter(isBlockTag)
      return blockKids.length > 0 && kids.every((c) => isBlockTag(c) || c.tagName === 'BR')
    })
    if (!wrapper) return
    const blocks = Array.from(wrapper.children).filter(isBlockTag) as HTMLElement[]
    for (const block of blocks) {
      // Push the wrapper's own formatting down into each block that holds
      // inline content, so an `<i>`/`<b>` container's meaning survives
      // per-block. A `<ul>`/`<ol>`/`<table>` child must be hoisted intact —
      // wrapping its `<li>`/`<tr>` in the shell would break the structure
      // renderListMd/renderTableMd walk, dropping every row. (`<hr>`/`<pre>`
      // carry nothing an inline wrapper could style.)
      if (!REWRAPPABLE_BLOCKS.has(block.tagName.toLowerCase())) continue
      const shell = wrapper.cloneNode(false) as HTMLElement
      while (block.firstChild) shell.appendChild(block.firstChild)
      block.appendChild(shell)
    }
    wrapper.replaceWith(...blocks)
  }
}

/**
 * Other apps put a checklist item on the clipboard as an `<li>` led by an
 * `<input type="checkbox">` (GitHub, Confluence, most rendered markdown) or
 * as an ARIA checkbox `<li role="checkbox" aria-checked>` (Google Docs).
 * htmlToMd reads neither, so the boxes and their states were lost on paste.
 * Each such item gets the `data-task` htmlToMd writes as `[ ]` / `[x]`, and
 * the box is dropped with the space after it. Only a box with no text before
 * it in its own item counts, so "Agree [box]" stays text; a numbered item's
 * state is ignored by htmlToMd anyway (`1. [ ] a` is not a task).
 */
export function convertCheckboxItems(root: HTMLElement): void {
  root.querySelectorAll('li').forEach((li) => {
    if (li.getAttribute('role') === 'checkbox') {
      li.setAttribute('data-task', li.getAttribute('aria-checked') === 'true' ? 'done' : 'open')
      return
    }
    const box = Array.from(li.querySelectorAll('input')).find((i) => i.type === 'checkbox' && i.closest('li') === li)
    if (!box) return
    const before = li.ownerDocument.createRange()
    before.setStart(li, 0)
    before.setEndBefore(box)
    if (before.toString().trim() !== '') return
    li.setAttribute('data-task', box.hasAttribute('checked') ? 'done' : 'open')
    const next = box.nextSibling
    box.remove()
    if (next?.nodeType === Node.TEXT_NODE) next.textContent = (next.textContent ?? '').replace(/^\s+/, '')
  })
}

const WORD_LIST_LEVEL = /mso-list:\s*[^;"]*\blevel(\d+)/i
const WORD_LIST_GLYPH = /^[0-9a-z]+[.)]$/i

/**
 * Word does not put lists on the clipboard as <ul>/<ol>: each item is a <p>
 * whose style says `mso-list:l0 level2 lfo1`, led by a glyph span
 * (`mso-list:Ignore`) holding the bullet or "1." — so a pasted list arrived as
 * "· Item" text lines. Rebuilds real nested lists from each run of such
 * paragraphs, in place, dropping the glyph. A glyph shaped like "1." or "a)"
 * makes the list ordered (a numeric one keeps its number on the first item);
 * anything else is a bullet. Input without those paragraphs is left alone,
 * and so is an `<li>` that carries mso-list: Outlook writes real `<ul>`/`<ol>`
 * items with that style, and rebuilding those nested each run in its own list.
 */
export function convertWordLists(root: HTMLElement): void {
  const doc = root.ownerDocument
  const levelOf = (el: Element): number | null => {
    if (el.tagName === 'LI') return null
    const m = WORD_LIST_LEVEL.exec(el.getAttribute('style') ?? '')
    return m ? Math.min(Number(m[1]), MAX_LIST_DEPTH + 1) : null
  }
  const seen = new Set<Element>()
  root.querySelectorAll('[style]').forEach((first) => {
    if (seen.has(first) || levelOf(first) === null) return
    const run: Element[] = []
    for (let el: Element | null = first; el && levelOf(el) !== null; el = el.nextElementSibling) {
      run.push(el)
      seen.add(el)
    }
    const frag = doc.createDocumentFragment()
    const stack: { list: HTMLElement; level: number; lastLi: HTMLElement | null }[] = []
    for (const item of run) {
      const level = levelOf(item)!
      const glyph = Array.from(item.querySelectorAll('[style]')).find((s) => /mso-list:\s*ignore/i.test(s.getAttribute('style') ?? ''))
      const glyphText = (glyph?.textContent ?? '').replace(/\s/g, '')
      const kind = WORD_LIST_GLYPH.test(glyphText) ? 'ol' : 'ul'
      glyph?.remove()
      const li = doc.createElement('li')
      while (item.firstChild) li.appendChild(item.firstChild)
      while (stack.length && stack[stack.length - 1]!.level > level) stack.pop()
      let top = stack[stack.length - 1]
      if (top && top.level === level && top.list.tagName.toLowerCase() !== kind) { stack.pop(); top = stack[stack.length - 1] }
      if (!top || top.level < level) {
        const list = doc.createElement(kind)
        if (top?.lastLi) top.lastLi.appendChild(list)
        else frag.appendChild(list)
        top = { list, level, lastLi: null }
        stack.push(top)
        if (kind === 'ol' && /^\d+[.)]$/.test(glyphText)) li.setAttribute('value', String(parseInt(glyphText, 10)))
      }
      top.list.appendChild(li)
      top.lastLi = li
    }
    run[0]!.before(frag)
    run.forEach((el) => el.remove())
  })
}

/**
 * `document.execCommand('formatBlock', '<h1>')` on a selection spanning
 * multiple lines, or on a list, makes Chromium NEST a fresh <hN> inside the
 * existing heading instead of replacing it — and every repeat of the same
 * Ctrl+1/2/3 shortcut stacks another wrapper (<h1><h1><h1>…). Because the
 * UA stylesheet sizes headings with a *relative* `2em`, each extra level
 * multiplies the rendered size (32 -> 64 -> 128px…), so the heading appears
 * to grow without bound. The editor calls this right after every
 * formatBlock: any heading nested inside another heading is unwrapped, so
 * repeated presses collapse back to a single heading (the outer one wins).
 *
 * Also dissolves any heading that sits INSIDE an `<li>`: on a list item
 * Chromium wraps the new <hN> inside the item (often nested in a previous
 * <hN>, so `<li><h1><h2>…</h2></h1></li>` after Ctrl+1 then Ctrl+2), and the
 * "outer heading wins" rule above then trapped the item — a level change
 * kept the stale outer heading, and the ¶ button (a <p>/<div> nested in the
 * <h1>) couldn't dislodge it either. A heading on a list item never
 * round-trips anyway (renderListMd flattens it), so it's purely a visual
 * artifact; removing it lets re-formatting and ¶ work on nested list items.
 *
 * Deliberately does NOT touch a top-level heading that wraps a whole
 * list/block — that heading is outside every `<li>`, it's the browser's own
 * (if imperfect) answer to "make this list a heading", and dissolving it
 * would make Ctrl+1 a no-op on a flat list. The companion fixed-rem
 * `.editor h1/h2/h3` sizing keeps even that shape from compounding.
 *
 * Idempotent: a well-formed heading tree is left untouched.
 */
/**
 * Chromium's `execCommand('formatBlock', '<hN>' | '<blockquote>')` can NEST a
 * fresh element inside an existing one of the same kind on a repeat press or
 * a multi-line selection (`<h1><h1>…`, `<blockquote><blockquote>…`). Both are
 * flat in this app, so unwrap any nested one; repeated presses then collapse
 * to a single wrapper. With `alsoInLi`, also dissolve one that landed inside
 * an `<li>` — a heading can't be a list item (renderListMd flattens it) and
 * Chromium wraps the `<hN>` in the item. Bounded loop (each pass removes one
 * element, so it terminates; the cap guards an unforeseen shape). Idempotent.
 */
function flattenNested(root: HTMLElement, selector: string, alsoInLi = false): void {
  for (let pass = 0; pass < 100; pass++) {
    const doomed = Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
      (el) => el.parentElement?.closest(selector) || (alsoInLi && el.closest('li'))
    )
    if (!doomed) return
    doomed.replaceWith(...doomed.childNodes)
  }
}

/** Undoes Chromium formatBlock heading-nesting (the "heading grows per keypress" bug); also dissolves any heading stuck inside an `<li>`. */
export function flattenNestedHeadings(root: HTMLElement): void {
  flattenNested(root, 'h1,h2,h3', true)
}

/** Undoes Chromium formatBlock blockquote-nesting — this app's blockquote is flat. */
export function flattenNestedBlockquotes(root: HTMLElement): void {
  flattenNested(root, 'blockquote')
}

/** Standard `Range.intersectsNode` polyfill (jsdom's Range has no such
 * method): true when `range` overlaps any part of `node`. */
function rangeHitsNode(range: Range, node: Node): boolean {
  const nr = (node.ownerDocument ?? document).createRange()
  nr.selectNode(node)
  return (
    range.compareBoundaryPoints(Range.END_TO_START, nr) < 0 &&
    range.compareBoundaryPoints(Range.START_TO_END, nr) > 0
  )
}

/**
 * "Clear formatting" (the editor's 🧹 button) drops the block styling the
 * selection touches — headings and blockquotes alike — back to a plain
 * `<div>`, matching Google Docs / Word (`execCommand('removeFormat')` only
 * touches inline formatting, so an `<h1>`/`<blockquote>` survives the broom
 * without this). The children are re-wrapped in a `<div>` rather than dumped
 * bare so the editor's "top-level children are blocks" invariant holds
 * (`blockAndCaret` needs a block ancestor; htmlToMd would otherwise emit a
 * spurious blank line between the freed lines). List nesting is left alone —
 * not what "clear formatting" means in those products either.
 */
function demoteBlocks(root: HTMLElement, range: Range, selector: string): void {
  for (const b of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
    if (!rangeHitsNode(range, b)) continue
    const div = (root.ownerDocument ?? document).createElement('div')
    while (b.firstChild) div.appendChild(b.firstChild)
    b.replaceWith(div)
  }
}

/** "Clear formatting": revert every heading the range touches to a plain `<div>`. */
export function demoteHeadings(root: HTMLElement, range: Range): void {
  demoteBlocks(root, range, 'h1,h2,h3')
}

/** "Clear formatting": unwrap every blockquote the range touches into a plain `<div>`. */
export function demoteBlockquotes(root: HTMLElement, range: Range): void {
  demoteBlocks(root, range, 'blockquote')
}

/**
 * Renders one <tr>'s <td>/<th> cells, joined with " | " — this app's
 * markdown dialect has no native table syntax, so a pasted table becomes
 * readable delimited text rather than a real (re-parseable) table. Each
 * cell's own block content (a table cell can itself contain <p>/<div>/
 * <br>) is flattened to one line so a multi-line cell can't split its row
 * into extra lines.
 */
function renderTableRowMd(tr: HTMLElement): string {
  return Array.from(tr.children)
    .filter((c): c is HTMLElement => c.tagName === 'TD' || c.tagName === 'TH')
    .map((c) => blockToMdNodes(Array.from(c.childNodes)).replace(/\n/g, ' '))
    .join(' | ')
}

/** Renders every row of a <table> (regardless of <thead>/<tbody>/<tfoot> nesting) as one line each. */
function renderTableMd(table: HTMLElement, out: string[]): void {
  table.querySelectorAll(':scope > tr, :scope > thead > tr, :scope > tbody > tr, :scope > tfoot > tr')
    .forEach((tr) => out.push(renderTableRowMd(tr as HTMLElement)))
}

// Renders a <ul>/<ol> element (and any nested <ul>/<ol> inside its <li>
// children) as indented markdown lines, 2 spaces per depth level. Each
// <li>'s own text excludes its nested sub-list (rendered separately, right
// after that item's own line, at depth + 1).
//
// Indent is capped at MAX_LIST_DEPTH: this app's lists (and its Tab-nest) go
// four levels, and mdToHtml clamps the same way when reading markdown back.
// Pasted content from an app with deeper lists (Google Docs) would otherwise
// emit indent mdToHtml can't honour, collapsing levels 5+ into level 4 with
// every ordered item stuck at "1." — clamping here instead flattens them to
// level 4 cleanly, and mdToHtml's per-frame renumber makes the run sequential.
/**
 * An item's own content as one entry per line. Blocks pasted into an item
 * (Chromium drops a multi-block fragment inside the caret's <li>; Docs, Word
 * and ChatGPT wrap an item's text in <p>) become sibling items rather than
 * one run-on line. An item with no block-level content is returned exactly
 * as before, <br>s and all.
 */
function liLines(li: HTMLElement, text = false): string[] {
  const nodes = liOwnContentNodes(li)
  if (!nodes.some((n) => n instanceof HTMLElement && isBlockish(n))) {
    if (text) return [blockToTextNodes(nodes)]
    // A <br> in a bullet puts the rest on a plain line below it.
    const [first = '', ...rest] = blockToMdNodes(nodes).split('\n')
    return [[first, ...rest.map(escapeLineStart)].join('\n')]
  }
  const holder = li.ownerDocument.createElement('div')
  nodes.forEach((n) => holder.appendChild(n))
  const lines: string[] = []
  walkBlocks(holder, lines, true, text)
  const own = lines.flatMap((l) => l.split('\n')).filter((l) => l.trim() !== '')
  return own.length > 0 ? own : ['']
}

/**
 * The number an `<ol>`'s first item shows: its `start`, else a `value` on its
 * first item (how Word and web pages number a pasted list), else 1. A `value`
 * on any later item is ignored — the browser copies it when Enter splits an
 * item, and items always count up from the start.
 */
function listStart(list: HTMLElement): number {
  const start = list.getAttribute('start')
  if (start !== null && /^\d+$/.test(start)) return Number(start)
  const first = Array.from(list.children).find((c) => c.tagName.toLowerCase() === 'li')
  const value = first?.getAttribute('value') ?? null
  return value !== null && /^\d+$/.test(value) ? Number(value) : 1
}

function renderListMd(list: HTMLElement, depth: number, out: string[]): void {
  const tag = list.tagName.toLowerCase()
  const prefix = '  '.repeat(Math.min(depth, MAX_LIST_DEPTH))
  let i = tag === 'ol' ? listStart(list) - 1 : 0
  Array.from(list.children).forEach(child => {
    if (!(child instanceof HTMLElement)) return
    const childTag = child.tagName.toLowerCase()
    // A sub-list left as a direct child of this list (sibling to the <li>s
    // rather than inside one) — a shape contenteditable editing can produce,
    // same family as nestedListsOf's wrapper cases. Render it one level
    // deeper instead of skipping it, so its items aren't silently dropped.
    if (childTag === 'ul' || childTag === 'ol') { renderListMd(child, depth + 1, out); return }
    if (childTag !== 'li') return
    const nestedLists = nestedListsOf(child)
    const task = taskOf(child, tag)
    liLines(child).forEach((text, n) => {
      if (tag === 'ol') {
        i++
        out.push(`${prefix}${i}. ${text}`)
      } else {
        out.push(`${prefix}- ${task && n === 0 ? `${MD_MARK_OF_TASK[task]} ` : ''}${text}`)
      }
    })
    nestedLists.forEach(nested => renderListMd(nested, depth + 1, out))
  })
}

function inlineText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u00a0/g, ' ')
  if (!(node instanceof HTMLElement)) return ''
  if (node.tagName.toLowerCase() === 'br') return ''
  return Array.from(node.childNodes).map(inlineText).join('')
}

function blockToTextNodes(nodes: Node[]): string {
  return segmentsToLines(nodes, (seg) => seg.map(inlineText).join(''))
}

// Same <br>-segment-splitting shape as blockToMd, but renders visual text
// (no markdown syntax markers) — used for "copy without formatting".
function blockToText(node: HTMLElement): string {
  return blockToTextNodes(Array.from(node.childNodes))
}

// Flattens a <pre> fenced code block to its literal lines. The mdToHtml
// shape is a single text node with embedded '\n's; an edited one adds
// <br>s (Enter inside the block) and, transiently, <div> line wrappers
// from Chromium's formatBlock (ui/editor.ts's normalizeFlatBlockChildren
// fixes those before getMd, but stay defensive). nbsp normalises to a
// plain space and a stray '\r' (from a CRLF paste) is dropped, same as
// everywhere else. A lone trailing empty line (from a final <br>) is
// dropped; a single empty line is kept so an empty code block round-trips.
// Shared with src/ui/editor.ts (collapse threshold, copy button, unwrap).
export function preLines(node: HTMLElement): string[] {
  const lines: string[] = ['']
  const last = () => lines[lines.length - 1] ?? ''
  const appendLast = (s: string) => { lines[lines.length - 1] = last() + s }
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const parts = (n.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\r/g, '').split('\n')
      appendLast(parts[0]!)
      for (let i = 1; i < parts.length; i++) lines.push(parts[i]!)
      return
    }
    if (!(n instanceof HTMLElement)) return
    if (n.tagName.toLowerCase() === 'br') { lines.push(''); return }
    const block = isBlockTag(n)
    if (block && last() !== '') lines.push('')
    Array.from(n.childNodes).forEach(walk)
    if (block) lines.push('')
  }
  Array.from(node.childNodes).forEach(walk)
  if (lines.length > 1 && last() === '') lines.pop()
  // A <pre> holding only a caret-slot <br> (an empty code block) has no
  // lines at all — serialize it as a bare ```/``` pair, not ```/blank/```.
  if (lines.length === 1 && lines[0] === '') return []
  return lines
}

// Text-only counterpart to renderListMd: walks nested <ul>/<ol> recursively
// so copy-as-plain-text doesn't run sub-bullet text together with its
// parent's, indenting 2 spaces per depth level (same convention as
// renderListMd's markdown indent) so nesting survives the copy instead of
// flattening every level to the same column.
function renderListText(list: HTMLElement, out: string[], depth = 0): void {
  const prefix = '  '.repeat(depth)
  const listTag = list.tagName.toLowerCase()
  Array.from(list.children).forEach(child => {
    if (!(child instanceof HTMLElement)) return
    const childTag = child.tagName.toLowerCase()
    if (childTag === 'ul' || childTag === 'ol') { renderListText(child, out, depth + 1); return }
    if (childTag !== 'li') return
    const nestedLists = nestedListsOf(child)
    const task = taskOf(child, listTag)
    out.push(liLines(child, true).flatMap(l => l.split('\n')).map((line, n) => prefix + (task && n === 0 ? `${TEXT_MARK_OF_TASK[task]} ` : '') + line).join('\n'))
    nestedLists.forEach(nested => renderListText(nested, out, depth + 1))
  })
}

/** Renders the editor's rendered text with block/list-item/<br> boundaries preserved as '\n' — unlike Element.textContent, which flattens all block structure. Used for "copy without formatting" so paragraphs and list items don't run together on one line. */
export function htmlToPlainText(root: HTMLElement, locale: Locale = 'en-US'): string {
  const out: string[] = []
  // A picture is one marker line (`[image: ALT]`), always set off by a blank line each side, as in the note.
  const markerAt = new Set<number>()
  // Consecutive text and inline elements are one line (split only at <br>): a
  // copied part of a line arrives as loose inline nodes, not inside its block.
  let run: Node[] = []
  const flushRun = () => {
    const nodes = run
    run = []
    if (nodes.some((n) => (n.textContent ?? '') !== '' || (n instanceof HTMLElement && n.tagName.toLowerCase() === 'br'))) out.push(blockToTextNodes(nodes))
  }
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { run.push(node); return }
    // Non-text, non-element nodes — chiefly the <!--StartFragment-->/
    // <!--EndFragment--> comment markers Windows' clipboard HTML format
    // (CF_HTML) wraps around a partial selection — carry no real content.
    // Comment.textContent is the comment's own string, so without this
    // guard "StartFragment" would leak into the output as if it were text.
    if (!(node instanceof HTMLElement)) return
    const tag = node.tagName.toLowerCase()
    if (!isBlockTag(node)) { run.push(node); return }
    flushRun()
    if (node.classList.contains('tt-img')) {
      const alt = node.dataset.alt ?? ''
      markerAt.add(out.length)
      out.push(alt ? t(locale, 'img_plain_marker_alt', { alt }) : t(locale, 'img_plain_marker'))
    }
    else if (tag === 'ul' || tag === 'ol') renderListText(node, out)
    else if (tag === 'hr') out.push('---')
    else if (tag === 'blockquote') {
      // A quote pasted off a web page / email arrives with block children
      // (<blockquote><p>a</p><p>b</p></blockquote>), which blockToText would
      // merge onto one line. Recurse through htmlToPlainText for that shape;
      // the mdToHtml <br>-joined shape (no block child) keeps the flat path.
      const inner = Array.from(node.children).some(isBlockTag) ? htmlToPlainText(node, locale) : blockToText(node)
      for (const l of inner.split('\n')) out.push(l ? `> ${l}` : '>')
    }
    else if (tag === 'pre') for (const l of preLines(node)) out.push(l)
    else if (/^h[1-3]$/.test(tag) || tag === 'div' || tag === 'p') out.push(blockToText(node))
    else if (tag === 'table') out.push(inlineText(node))
  }
  root.childNodes.forEach(walk)
  flushRun()
  if (markerAt.size === 0) return out.join('\n')
  const lines: string[] = []
  out.forEach((line, i) => {
    const near = markerAt.has(i) || markerAt.has(i - 1)
    if (near && lines.length > 0 && lines[lines.length - 1] !== '' && line !== '') lines.push('')
    lines.push(line)
  })
  return lines.join('\n')
}

// Elements whose content is never note text, wherever they sit in a paste.
const NON_CONTENT_TAGS = new Set(['head', 'title', 'style', 'script', 'template', 'noscript', 'meta', 'link'])

// Wrappers real clipboard HTML puts around (or between) blocks. They carry no
// line break of their own, but whatever they hold must keep its own lines —
// treating one as "a line" mashed a whole VS Code / Wikipedia / Sheets paste
// into one run-on blob.
const CONTAINER_TAGS = new Set([
  'html', 'body', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'figcaption',
  'details', 'summary', 'address', 'center', 'dl', 'dt', 'dd', 'fieldset', 'form',
])

const BLOCKISH_SELECTOR = [...BLOCK_TAGS, ...CONTAINER_TAGS, 'h4', 'h5', 'h6'].join(',')

/**
 * True for a block, a known container, or any element that holds one. A link
 * is the exception: `<a><div>card</div></a>` stays one inline link, as before.
 */
function isBlockish(el: Element): boolean {
  const tag = el.tagName.toLowerCase()
  if (BLOCK_TAGS.has(tag) || CONTAINER_TAGS.has(tag) || /^h[1-6]$/.test(tag)) return true
  return tag !== 'a' && el.firstElementChild !== null && el.querySelector(BLOCKISH_SELECTOR) !== null
}

/**
 * Appends one markdown line per output line for everything under `parent`.
 * Consecutive inline children form one run (so `<br>` still splits it); a
 * block-ish child flushes the run and is rendered on its own; a container or
 * unknown wrapper holding blocks is walked, not read as a single line.
 *
 * `flat` is for a list item's own content: it is already a bullet, so a
 * heading, quote or code block contributes its text only, without `#`, `> `
 * or a fence, and a rule contributes nothing. `text` renders lines as visible
 * text (no markdown markers) for the plain-text copy.
 */
function walkBlocks(parent: Node, out: string[], flat: boolean, text = false): void {
  const lineOf = text ? blockToTextNodes : blockToMdNodes
  // A plain line (not a heading, quote, bullet or fence body) is parsed for
  // block syntax when it is read back, so its first characters are escaped. A
  // list item's own lines become bullets and plain-text copy has no syntax.
  const plain = (s: string): string => (flat || text ? s : escapeLines(s))
  let run: Node[] = []
  const flushRun = (): void => {
    const nodes = run
    run = []
    // A run of nothing but source-formatting whitespace (the newlines between
    // blocks) emits no line; a <br> or any text does.
    const meaningful = nodes.some((n) =>
      (n.textContent ?? '').trim() !== '' || (n instanceof HTMLElement && n.tagName.toLowerCase() === 'br'))
    if (!meaningful) return
    out.push(plain(lineOf(nodes).trim()))
  }
  const block = (node: HTMLElement, tag: string): void => {
    const imgId = node.getAttribute('data-img-id')
    if (imgId !== null) {
      // An image block: its id and alt are the whole content (a hydrated <img> child is only display).
      // List items and quotes have no image syntax, so the block is dropped there.
      if (!flat && !text && IMAGE_ID_RE.test(imgId)) {
        imageLineIndexes(out).add(out.length)
        out.push(imageRefLine(imgId, node.getAttribute('data-alt') ?? ''))
      }
    } else if (/^h[1-6]$/.test(tag)) {
      // A <br> inside a heading puts the rest on a plain line below it.
      const [first = '', ...rest] = lineOf(Array.from(node.childNodes)).split('\n')
      out.push(flat ? first : '#'.repeat(Math.min(Number(tag[1]), 3)) + ' ' + first)
      for (const l of rest) out.push(plain(l))
    } else if (tag === 'blockquote') {
      // A quote copied off a web page / email reaches here whole as
      // <blockquote><p>a</p><p>b</p></blockquote> (or <div>-built) — its
      // block children would otherwise be merged onto one run-on line by
      // blockToMd. Walk it for that shape so each child block keeps its own
      // line. The mdToHtml <br>-joined shape (<blockquote>a<br>b</blockquote>
      // — 'br' is NOT in BLOCK_TAGS) has no block child, so it still takes the
      // blockToMd path and idempotency is preserved.
      const inner: string[] = []
      if (Array.from(node.children).some(isBlockish)) walkBlocks(node, inner, flat, text)
      else inner.push(lineOf(Array.from(node.childNodes)))
      for (const l of inner.join('\n').split('\n')) out.push(flat ? l : l ? `> ${l}` : '>')
    } else if (tag === 'ul' || tag === 'ol') {
      if (!flat) renderListMd(node, 0, out)
    } else if (tag === 'pre') {
      const lines = preLines(node)
      if (flat) out.push(...lines)
      else { const fence = fenceFor(lines); out.push(fence, ...lines, fence) }
    } else if (tag === 'hr') {
      if (!flat) out.push('---')
    } else if (tag === 'table') {
      const rows: string[] = []
      renderTableMd(node, rows)
      for (const r of rows) out.push(plain(r))
    } else if ((tag === 'div' || tag === 'p') && !Array.from(node.children).some(isBlockish)) {
      out.push(plain(lineOf(Array.from(node.childNodes))))
    } else {
      walkBlocks(node, out, flat, text)
    }
  }
  parent.childNodes.forEach((node) => {
    // Comment nodes (notably CF_HTML's StartFragment/EndFragment markers) carry
    // no content and must not split a run.
    if (node.nodeType === Node.TEXT_NODE) { run.push(node); return }
    if (!(node instanceof HTMLElement)) return
    const tag = node.tagName.toLowerCase()
    if (NON_CONTENT_TAGS.has(tag)) return
    if (!isBlockish(node)) { run.push(node); return }
    flushRun()
    block(node, tag)
  })
  flushRun()
}

// Which entries of a walkBlocks output array are image reference lines, so the spacing pass below
// never mistakes a code-block line that merely looks like one for an image.
const IMAGE_LINES = new WeakMap<string[], Set<number>>()
function imageLineIndexes(out: string[]): Set<number> {
  let set = IMAGE_LINES.get(out)
  if (!set) { set = new Set(); IMAGE_LINES.set(out, set) }
  return set
}

/** An image always has one blank line above and below it, and none dangling at the ends of the note. */
function spaceImageLines(out: string[]): string[] {
  const images = IMAGE_LINES.get(out)
  if (!images) return out
  const result: string[] = []
  let blankDue = false
  out.forEach((line, i) => {
    if (images.has(i)) {
      if (result.length > 0 && result[result.length - 1] !== '') result.push('')
      result.push(line)
      blankDue = true
      return
    }
    if (blankDue && line !== '') result.push('')
    blankDue = false
    result.push(line)
  })
  return result
}

export function htmlToMd(root: HTMLElement): string {
  const out: string[] = []
  walkBlocks(root, out, false)
  return spaceImageLines(out).join('\n')
}

// src/ui/editor.ts — WYSIWYG contenteditable editor: markdown-backed rich
// text with keyboard shortcuts, auto-format-as-you-type, plain-text paste,
// @ref chip clicks, and @/  triggers for Tasks 16/17.
import type { Locale } from '../core/i18n'
import { t } from '../core/i18n'
import { el, clampToViewport, copyText } from './dom'
import { mdToHtml, htmlToMd, htmlToPlainText, parseRef, refTooltip, safeHref, unwrapBlockContainers, convertWordLists, convertCheckboxItems, flattenNestedHeadings, flattenNestedBlockquotes, demoteHeadings, demoteBlockquotes, preLines, BLOCK_TAGS, MAX_LIST_DEPTH, type RefInfo, type LabelResolver, type TaskState } from '../core/markdown'
import { highlightCode } from '../core/highlight'
import { showHelp } from './help'
import { showModal, toast } from './modal'
import { paintSelection, clampMove, selectableRowProps } from './select-list'
import { blockedByModal, matchKey } from './hotkeys'
import { absorbGapSpace, blockAndCaret, caretAfterInline, rangeForTextOffsets, createRefChip, normalizeImageSpacing, type BlockCtx } from './editor-dom'
import { createUndoStack, registerUndo, unregisterUndo } from './editor-undo'
import { icon, iconButton } from './icons'
import type { ImageHost } from './image-host'
import { imageRefLine } from '../core/image-ref'
import { IMAGE_ACCEPT, IMAGE_LIMITS } from '../core/image-import'

export interface Editor {
  root: HTMLElement
  getMd(): string
  setMd(md: string): void
  /**
   * Swaps the whole note for `md` as ONE undo step of the same note — unlike
   * setMd(), which loads a different document and clears the history. The
   * caret goes to the start of the node `caretTarget` picks out of the new
   * content, else to the end, scrolled into view either way. No-op while read-only.
   */
  replaceMd(md: string, caretTarget?: (root: HTMLElement) => Node | null): void
  /**
   * Patches every `a.ref[data-ref]` chip's visible text in place via
   * `hooks.resolveRefLabel`, without touching anything else in the DOM —
   * unlike setMd(), safe to call while the user is actively typing elsewhere
   * in this same editor. Chips are `contenteditable="false"` leaves, so a
   * live caret/selection can never sit inside one; patching their
   * `textContent` cannot perturb it. No-op if `hooks.resolveRefLabel` was
   * never supplied. A chip whose target no longer resolves (the mentioned
   * item was just deleted, in another pane that isn't due for a full
   * rebuild) is flattened in place to the same plain-text marker a fresh
   * parse would show; a later undo that makes the id resolvable again
   * relinks it back to a live chip. See the function body for why both
   * directions are needed.
   */
  refreshRefLabels(): void
  focus(): void
  destroy(): void
}

/** An image found in pasted HTML as a `data:` URI, decoded and waiting to be imported. */
interface PastedImage { bytes: Uint8Array; mime: string; name: string }

// Stands in for a pasted image while the HTML is turned into markdown; the real reference replaces it once the import answers.
const IMAGE_TOKEN = /\u27e6tt-img:(\d+)\u27e7/
const IMAGE_TOKEN_G = /\u27e6tt-img:\d+\u27e7/g

/** The bytes of a base64 `data:image/…` <img>, or null for anything else (remote, blob:, file:, malformed, or too big to bother with). */
function dataUriImage(img: Element): PastedImage | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(img.getAttribute('src') ?? '')
  if (!m || m[2]!.length > IMAGE_LIMITS.maxSourceBytes * 1.4) return null
  try {
    const binary = atob(m[2]!.replace(/\s/g, ''))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return { bytes, mime: m[1]!.toLowerCase(), name: (img.getAttribute('alt') ?? '').trim() }
  } catch {
    return null
  }
}

/** Puts every image token on a line of its own, with a blank line each side, so it can become an image block. */
function isolateImageTokens(md: string): string {
  return md.split('\n').flatMap((line) => {
    if (!IMAGE_TOKEN.test(line)) return [line]
    const parts = line.split(new RegExp(`(${IMAGE_TOKEN.source})`)).filter((p) => p.trim() !== '' && !/^\d+$/.test(p))
    return parts.flatMap((p, i) => (i === 0 ? [p] : ['', p]))
  }).join('\n')
}

/** Swaps each token line for the reference of the image the host stored (null = refused: the token and one blank line go). */
function fillImageTokens(md: string, items: ({ id: string; alt: string } | null)[]): string {
  const lines = md.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = new RegExp(`^${IMAGE_TOKEN.source}$`).exec(lines[i]!)
    if (!m) { out.push(lines[i]!); continue }
    const item = items[Number(m[1])]
    if (item) out.push(imageRefLine(item.id, item.alt))
    else if (lines[i + 1] === '') i++
  }
  return out.join('\n').replace(IMAGE_TOKEN_G, '')
}

export interface EditorHooks {
  onChange(): void
  onRefClick(target: RefInfo['target'], opts: { secondary: boolean }): void
  onAtTrigger(anchor: Range): void
  onSlashTrigger(anchor: Range): void
  /** Optional: resolves a ref chip's *current* label from live team data instead of trusting the frozen text baked into stored markdown. Omitted by callers (e.g. template-picker.ts's preview) that have no team-scoped data to resolve against. */
  resolveRefLabel?: LabelResolver
  /** Optional: supplies the pixels for image blocks. Without it every image shows the "unavailable" placeholder. */
  images?: ImageHost
  /**
   * Optional: Escape leaves the editor. Tab is taken (indent), so this is the
   * way out by keyboard; the host decides where to. A popup's own Escape never
   * reaches it. Without a host the key bubbles on: the card dialog closes on it.
   */
  onEscape?(): void
}

/**
 * Dispatched on the editor's contenteditable element (`.editor`) whenever
 * `hooks.onAtTrigger` fires, carrying the same Range as `event.detail`. This
 * lets modules that only hold the `Editor` handle (not the `EditorHooks`
 * object passed at construction time, e.g. src/ui/atref.ts) plug into the
 * `@` trigger without the caller having to wire it through manually.
 */
export const AT_TRIGGER_EVENT = 'tt-at-trigger'

/**
 * Dispatched on `.editor` whenever `hooks.onSlashTrigger` fires (typing `/`
 * on an empty line) *and* when "Template…" is picked in the toolbar's More menu, carrying a
 * collapsed Range at the insertion point as `event.detail`. Mirrors
 * AT_TRIGGER_EVENT so src/ui/template-picker.ts can plug into both trigger
 * sources through one decoupled entry point.
 */
export const SLASH_TRIGGER_EVENT = 'tt-slash-trigger'

const CHANGE_DEBOUNCE_MS = 300
const TAB_INDENT = '\u00a0\u00a0\u00a0\u00a0'

// Code-block collapse chrome (view-only, never persisted -- see the
// "code-block collapse + copy chrome" section in createEditor).
const CB_AUTO_COLLAPSE_OVER = 8 // blocks longer than this auto-collapse on load
const CB_PEEK_LINES = 3 // lines still shown while collapsed

// --- pure, unit-testable auto-format detection -----------------------------

export interface InlineMatch {
  start: number
  end: number
  marker: '**' | '*' | '~~'
  content: string
}

/**
 * Looks for a *closed* inline markdown span ending exactly at `caretOffset`
 * in `text` (the current block's plain text). Checked longest-marker-first
 * so `**bold**` doesn't get misread as a `*` pair.
 */
export function detectInlinePattern(text: string, caretOffset: number): InlineMatch | null {
  const before = text.slice(0, caretOffset)

  let m = /\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/.exec(before)
  if (m) return { start: m.index, end: caretOffset, marker: '**', content: m[1]! }

  m = /~~([^~\s](?:[^~]*[^~\s])?)~~$/.exec(before)
  if (m) return { start: m.index, end: caretOffset, marker: '~~', content: m[1]! }

  m = /(?:^|[^*])(\*([^*\s](?:[^*]*[^*\s])?)\*)$/.exec(before)
  if (m) {
    const whole = m[1]!
    const start = m.index + (m[0]!.length - whole.length)
    return { start, end: caretOffset, marker: '*', content: m[2]! }
  }

  return null
}

export interface BlockPrefixMatch {
  type: 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'hr' | 'blockquote' | 'codeblock' | 'task'
  prefixLen: number
}

/* eslint-disable no-irregular-whitespace -- the character classes below intentionally contain a literal U+00A0 non-breaking space alongside the regular space; see the doc comment for why. */
/**
 * Detects a markdown block-prefix (`# `, `- `, `1. `, `> `, ...) that makes up the
 * ENTIRE current block text. The trailing space is matched as `[  ]`,
 * not a literal space: real Chrome substitutes a non-breaking space for
 * whitespace at the edge of a text node (to stop HTML's normal whitespace
 * collapsing from eating it) — exactly the position a space lands in right
 * after typing "- "/"1. " at the start of an empty line, so the literal-space
 * regex never actually matched real typed input.
 */
export function detectBlockPrefix(text: string): BlockPrefixMatch | null {
  let m = /^(#{1,3})[  ]$/.exec(text)
  if (m) return { type: (`h${m[1]!.length}` as 'h1' | 'h2' | 'h3'), prefixLen: m[0]!.length }

  if (/^-[  ]$/.test(text)) return { type: 'ul', prefixLen: 2 }

  m = /^\d+\.[  ]$/.exec(text)
  if (m) return { type: 'ol', prefixLen: m[0]!.length }

  m = /^(-{3,})[  ]$/.exec(text)
  if (m) return { type: 'hr', prefixLen: m[0]!.length }

  if (/^>[  ]$/.test(text)) return { type: 'blockquote', prefixLen: 2 }

  if (/^```[ \u00a0]$/.test(text)) return { type: 'codeblock', prefixLen: 4 }

  // `[] ` or `[ ] `: an open checklist item (see handleAutoFormat).
  m = /^\[ ?\][ \u00a0]$/.exec(text)
  if (m) return { type: 'task', prefixLen: m[0]!.length }

  return null
}
/* eslint-enable no-irregular-whitespace */

/** Leading run of indent chars (space or the non-breaking space Tab inserts), capped at 4 — how much Shift+Tab removes in one press. */
export function leadingIndentLen(text: string): number {
  let n = 0
  while (n < text.length && n < 4 && (text[n] === ' ' || text[n] === '\u00a0')) n++
  return n
}

/**
 * `document.execCommand('insertHTML', …)` with a collapsed caret inside an
 * empty block nests the WHOLE inserted fragment inside that one block rather
 * than splitting it into siblings — a multi-block paste into a fresh line
 * lands as `<div><h1>H</h1><ul>…</ul><div>tail</div></div>`, one child of the
 * editor root. Every other editor path keeps the root's children flat,
 * block-level elements (`setMd` = `mdToHtml` output), and both `htmlToMd`
 * (`getMd`) and the caret guards scattered through this file
 * (`block.parentElement === editorEl`) depend on that: `htmlToMd` reads a
 * `<div>`/`<p>` child via `blockToMd`, which flattens any nested blocks onto
 * one run-on line, so on the next save/reopen the pasted headings and lists
 * collapse to `Headingtail`.
 *
 * Called right after the paste `insertHTML` to put the root back in canonical
 * shape: any direct child that is a `<div>`/`<p>` whose own children are ALL
 * block-level (and which carries no loose non-whitespace text) is replaced by
 * those children, hoisted to the root. Iterates so a doubly-wrapped fragment
 * flattens fully. A `<ul>`/`<ol>`/`<blockquote>`/`<pre>` child is never a
 * wrapper here — its block descendants are structural and have their own
 * handling in core/markdown.ts.
 */
export function flattenTopLevelBlockWrappers(root: HTMLElement): void {
  for (;;) {
    const wrapper = Array.from(root.children).find((el): el is HTMLElement => {
      if (!(el instanceof HTMLElement) || (el.tagName !== 'DIV' && el.tagName !== 'P')) return false
      if (el.children.length === 0 || !Array.from(el.children).every((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()))) return false
      // Loose text alongside the blocks would become an orphan text-node child
      // of the root — leave that shape for ensureBlock / normal editing to sort out.
      return Array.from(el.childNodes).every((n) => n.nodeType === Node.ELEMENT_NODE || !n.textContent?.trim())
    })
    if (!wrapper) return
    wrapper.replaceWith(...Array.from(wrapper.childNodes))
  }
}

interface EditorRegistryEntry {
  flush(): void
  /** This editor's contenteditable root — used to find which editor owns the current selection. */
  root: HTMLElement
  /** Re-runs this editor's caret-aware code-block highlighting (`syncPreHighlight`). */
  syncHighlight(): void
  /** Tells this editor's undo stack the caret moved (it ends a typing run unless the typing moved it). */
  noteSelectionChange(): void
}

/**
 * Every editor currently alive, so `flushAllEditors()` and the shared
 * `selectionchange` dispatcher below can reach them. Entries are added at
 * construction and removed by `destroy()`.
 *
 * A registry rather than a walk of the pane tree because editors also live
 * outside it — action-items.ts mounts one inside its card modal — and those
 * hold exactly the same unsaved keystrokes. Module-level state is safe here
 * because membership is tied to construct/destroy, and closing a file destroys
 * every module (and so every editor) it mounted.
 */
const liveEditors = new Set<EditorRegistryEntry>()

/**
 * ONE document-level `selectionchange` listener shared by every live editor,
 * rather than one registered per editor.
 *
 * Why this is load-bearing and not tidiness: `selectionchange` fires on the
 * *document*, for every caret move and every keystroke anywhere on the page.
 * With a listener per editor, a document holding N mounted editors ran N full
 * re-highlight passes per keystroke — each one a `preLines()` DOM walk plus a
 * `highlightCode()` re-tokenisation plus an `innerHTML` read — on editors the
 * user was not typing in and whose blocks could not possibly have changed.
 * N is not small: risks.ts and milestones.ts mount one rich-editor bundle per
 * expanded follow-up row and their toolbars have an expand-all button, and
 * both panes count. e2e/hotpath.spec.ts measured 30 expanded risks at 305
 * block re-highlights per 5 typed characters, and typing in the *other*
 * pane's daily note still paid 150 of them.
 *
 * Only two editors can ever need work on a selection change: the one that now
 * owns the caret (its caret block is stripped to plain text so the caret stays
 * put, its other blocks re-highlighted) and the one that owned it a moment ago
 * (all of its blocks go back to highlighted, since the caret has left them).
 * Every other editor's blocks are already in their correct state. `onEditorBlur`
 * remains a second, independent safety net for the losing editor.
 */
let caretOwner: EditorRegistryEntry | null = null

function onDocumentSelectionChange(): void {
  const sel = document.getSelection()
  const anchor = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null
  let owner: EditorRegistryEntry | null = null
  if (anchor) {
    for (const ed of liveEditors) {
      if (ed.root.contains(anchor)) {
        owner = ed
        break
      }
    }
  }
  const previous = caretOwner
  caretOwner = owner
  // The editor losing the caret re-highlights the block the caret was in.
  // Ordering matters only in that both run; each reads the live selection,
  // which is already the new one.
  if (previous && previous !== owner) previous.syncHighlight()
  // Before the owner's re-highlight, so the undo stack compares the caret the
  // user (or the typing) put there, not one a highlight pass re-homed.
  owner?.noteSelectionChange()
  owner?.syncHighlight()
}

/**
 * Installed with the first editor and removed with the last, so a document
 * with no editor mounted (the start screen, a file closed) holds no
 * `selectionchange` listener at all.
 */
function registerEditor(entry: EditorRegistryEntry): void {
  if (liveEditors.size === 0) document.addEventListener('selectionchange', onDocumentSelectionChange)
  liveEditors.add(entry)
}

function unregisterEditor(entry: EditorRegistryEntry): void {
  liveEditors.delete(entry)
  // A destroyed editor must never stay the caret owner: it would be handed a
  // `syncHighlight()` call after teardown on the next selection change.
  if (caretOwner === entry) caretOwner = null
  if (liveEditors.size === 0) document.removeEventListener('selectionchange', onDocumentSelectionChange)
}

/**
 * Commits every live editor's pending debounced change into the store *now*.
 *
 * For callers about to persist the document from outside the editing flow —
 * saving on tab-hide/unload, or saving right before tearing the document down.
 * Without it, a save firing within CHANGE_DEBOUNCE_MS of a keystroke writes a
 * document that does not yet contain it, and on the teardown paths that
 * document is the last one written.
 *
 * Non-destructive: editors keep working afterwards, so it is safe on paths
 * (tab-hide) where the user comes back to a live session.
 */
export function flushAllEditors(): void {
  for (const ed of Array.from(liveEditors)) {
    try {
      ed.flush()
    } catch (e) {
      console.error(e)
    }
  }
}

/**
 * Whether editors are currently read-only (the tab lost the cross-tab write
 * lock — see core/tab-lock.ts). Module-level like `liveEditors`: an editor
 * mounted while it's set (a pane switch in a read-only tab) must come up
 * non-editable too.
 */
let editorsReadOnly = false

/**
 * Turns every live editor — and every one created until lifted — non-editable.
 * A read-only tab's `store.update()` is blocked, so without this the editor
 * still took keystrokes that were shown but never reached the document.
 */
export function setEditorsReadOnly(readOnly: boolean): void {
  editorsReadOnly = readOnly
  for (const ed of liveEditors) ed.root.setAttribute('contenteditable', readOnly ? 'false' : 'true')
}

/**
 * Spoken names of the checklist states, on any element whose task boxes
 * styles.css draws (the editor, and read-only `mdToHtml` previews): it reads
 * them as the alt text of each box's generated content (`content: "" /
 * var(...)`). Set through the CSSOM, which the CSP allows.
 */
export function setTaskBoxNames(host: HTMLElement, locale: Locale): void {
  host.style.setProperty('--tt-task-open', JSON.stringify(t(locale, 'editor_task_open_sr')))
  host.style.setProperty('--tt-task-done', JSON.stringify(t(locale, 'editor_task_done_sr')))
  host.style.setProperty('--tt-task-carried', JSON.stringify(t(locale, 'editor_task_carried_sr')))
}

export function createEditor(hooks: EditorHooks, locale: Locale): Editor {
  const editorEl = el('div', { class: 'editor', contenteditable: editorsReadOnly ? 'false' : 'true' })
  setTaskBoxNames(editorEl, locale)

  let changeTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleChange(): void {
    if (changeTimer !== null) clearTimeout(changeTimer)
    changeTimer = setTimeout(() => {
      changeTimer = null
      hooks.onChange()
    }, CHANGE_DEBOUNCE_MS)
  }

  /**
   * Cancels a pending debounced change WITHOUT running it — for `setMd()`,
   * where the pending change belongs to a document that is being replaced (see
   * its own comment). Every other teardown path wants `flushChange()` instead:
   * dropping there loses the user's last keystrokes outright.
   */
  function cancelChange(): void {
    if (changeTimer === null) return
    clearTimeout(changeTimer)
    changeTimer = null
  }

  /**
   * Runs a pending debounced change NOW instead of waiting out the remaining
   * debounce. `destroy()` calls this because teardown is not a reason to
   * discard an edit: ui/panes.ts tears a module down on every pane/module/team
   * switch, so a switch landing inside the CHANGE_DEBOUNCE_MS window after a
   * keystroke used to drop those characters silently — they never reached the
   * store, so they were never saved either.
   *
   * Safe to call after ui/panes.ts's `container.innerHTML = ''`: that detaches
   * `editorEl` but leaves its subtree intact, and `hooks.onChange()` reads the
   * markdown back off `editorEl` itself (see rich-editor.ts), not off the DOM
   * it used to be mounted in.
   */
  function flushChange(): void {
    if (changeTimer === null) return
    clearTimeout(changeTimer)
    changeTimer = null
    hooks.onChange()
  }

  function exec(cmd: string, value?: string): void {
    undoStack.checkpoint()
    document.execCommand(cmd, false, value)
    scheduleChange()
  }

  // Undo/redo is this editor's own snapshot stack (./editor-undo.ts); the browser's native history is never
  // used (a native step execCommand('undo') runs anyway is taken back in onInput). Every edit stores a
  // before-snapshot with checkpoint() ahead of its first change; `edit()` is that checkpoint plus the
  // change. A restore swaps in parsed blocks, so they are made live again here.
  const undoStack = createUndoStack({
    root: editorEl,
    afterRestore: (replaced, removed) => {
      decorateRestoredCodeBlocks(replaced, removed)
      syncPreHighlight()
      hydrateImages()
      refreshRefLabels()
    },
    onChange: scheduleChange,
    isReadOnly: () => editorsReadOnly,
  })
  registerUndo(editorEl, undoStack)
  const edit = <T>(fn: () => T): T => {
    undoStack.checkpoint()
    return fn()
  }

  /** This editor's markdown → HTML: live ref labels plus the chip and link hover hints. */
  function renderMd(md: string): string {
    return mdToHtml(md, hooks.resolveRefLabel, t(locale, 'editor_ref_hint'), t(locale, 'editor_link_open_hint'))
  }

  /** `md` (one line) rendered as inline nodes, ready to splice into a block: mdToHtml wraps a bare line in a <div>, whose children are lifted out. */
  function inlineFragment(md: string): DocumentFragment {
    const tmp = document.createElement('div')
    tmp.innerHTML = renderMd(md)
    const wrapper = tmp.firstElementChild ?? tmp
    const frag = document.createDocumentFragment()
    while (wrapper.firstChild) frag.appendChild(wrapper.firstChild)
    return frag
  }

  /** Collapses the live selection to the start of `node`'s contents — where a freshly built or converted block takes the caret. */
  function placeCaretAtStart(node: Node): void {
    const sel = window.getSelection()
    if (!sel) return
    const r = document.createRange()
    r.selectNodeContents(node)
    r.collapse(true)
    sel.removeAllRanges()
    sel.addRange(r)
  }

  // --- caret/block helpers --------------------------------------------------
  // The block-walk and the text-offset→Range mapping now live in
  // ./editor-dom.ts, shared with atref.ts / template-picker.ts. This wrapper
  // just binds the editor's own root so the ~9 call sites stay unchanged.

  const currentBlockAndOffset = (): BlockCtx | null => blockAndCaret(editorEl)

  function closestLi(node: Node): HTMLElement | null {
    let n: Node | null = node
    while (n && n !== editorEl) {
      if (n instanceof HTMLElement && n.tagName === 'LI') return n
      n = n.parentElement
    }
    return null
  }

  /**
   * The `<blockquote>` the caret currently sits in, or null. Block-level
   * formatting (headings, lists, rules, a nested quote) is suppressed inside
   * one: a flat blockquote serializes as `> ` + inline content only
   * (core/markdown.ts), so anything block-level applied in there is silently
   * lost on the next reload. Same rationale as flattenNestedHeadings dropping
   * a heading inside an `<li>`.
   */
  function blockquoteAtCaret(): HTMLElement | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const start = sel.getRangeAt(0).startContainer
    const host = start instanceof HTMLElement ? start : start.parentElement
    const bq = host?.closest('blockquote') as HTMLElement | null
    return bq && editorEl.contains(bq) ? bq : null
  }

  /**
   * The `<pre>` fenced code block the caret sits in, or null. Everything
   * formatting-related is suppressed inside one: a fenced code block is
   * literal text only (core/markdown.ts serializes it as bare ``` fences
   * with no inline parsing), so bold / links / @refs / headings / lists / a
   * quote applied in there would be silently dropped on the next reload.
   * Same rationale — and same shape — as blockquoteAtCaret.
   */
  function preAtCaret(): HTMLElement | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const start = sel.getRangeAt(0).startContainer
    const host = start instanceof HTMLElement ? start : start.parentElement
    const pre = host?.closest('pre') as HTMLElement | null
    return pre && editorEl.contains(pre) ? pre : null
  }

  /** The editor `<pre>` a node sits in, or null. */
  function preOf(n: Node | null): HTMLElement | null {
    const host = n instanceof HTMLElement ? n : n?.parentElement ?? null
    const pre = host?.closest('pre') as HTMLElement | null
    return pre && editorEl.contains(pre) ? pre : null
  }

  /**
   * True when the current selection has an endpoint inside a fenced code
   * block — even one that also reaches outside it. Paste uses this (not
   * preAtCaret, which only looks at the selection's start) so a snippet
   * dropped over a mixed selection still lands as literal text and can't
   * splice block markup into the `<pre>`.
   */
  function selectionTouchesPre(): boolean {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return false
    const r = sel.getRangeAt(0)
    return !!(preOf(r.startContainer) || preOf(r.endContainer) || preOf(r.commonAncestorContainer))
  }

  /**
   * The node immediately before a collapsed caret, or null when the caret is
   * at the very start of its container. A text node with characters before
   * the caret returns itself — there IS content on this line, so callers
   * testing "is the current line empty" see a non-`<br>`, non-null result.
   */
  function nodeBeforeCaret(range: Range): Node | null {
    const { startContainer, startOffset } = range
    if (startContainer.nodeType === Node.TEXT_NODE) {
      return startOffset > 0 ? startContainer : startContainer.previousSibling
    }
    return startContainer.childNodes[startOffset - 1] ?? null
  }

  /**
   * True when a plain Enter in the flat block `block` (a `<blockquote>` or a
   * `<pre>` code block) should mean "leave the block": the caret sits on an
   * empty line (nothing before it on that line but a `<br>` or the block's
   * own edge) AND that line is the block's last (nothing but blank / `<br>`
   * follows). Slack behaves the same for both. An empty line in the MIDDLE
   * just takes a `<br>` like any other Enter.
   */
  function caretAtFlatBlockEnd(block: HTMLElement): boolean {
    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return false
    const caret = sel.getRangeAt(0)
    if (caret.startContainer !== block && !block.contains(caret.startContainer)) return false
    const toEnd = document.createRange()
    toEnd.setStart(caret.startContainer, caret.startOffset)
    toEnd.setEnd(block, block.childNodes.length)
    if (toEnd.toString().replace(/\u00a0/g, ' ').trim() !== '') return false
    const before = nodeBeforeCaret(caret)
    return before === null || (before instanceof HTMLElement && before.tagName === 'BR')
  }

  /**
   * Drops the empty trailing line the caret is on and moves the caret out of
   * the flat block `block` (a `<blockquote>` or `<pre>`) into a fresh empty
   * `<div>` right after it — or in place of it when the block would be left
   * with no content at all.
   */
  function exitFlatBlock(block: HTMLElement): void {
    edit(() => exitFlatBlockNow(block))
  }

  function exitFlatBlockNow(block: HTMLElement): void {
    const sel = window.getSelection()
    const caret = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    const opener = caret ? nodeBeforeCaret(caret) : null
    const cut = document.createRange()
    // `opener` is the trailing empty line's leading `<br>` (caretAtFlatBlockEnd
    // guaranteed it's a `<br>` or null). It may be nested inside an inline
    // wrapper rather than a direct child of `block` — e.g. `insertLineBreak`
    // at the end of a bold run leaves `<strong>text<br></strong>`. setStartBefore
    // still cuts from that `<br>` regardless of depth; only a null opener (the
    // whole block is the empty line) starts the cut at the block's own edge.
    // (An earlier `opener.parentNode === block` guard here fell through to
    // setStart(block, 0) for the nested case and deleteContents wiped the
    // entire block.)
    if (opener) cut.setStartBefore(opener)
    else cut.setStart(block, 0)
    cut.setEnd(block, block.childNodes.length)
    cut.deleteContents()

    const div = document.createElement('div')
    div.appendChild(document.createElement('br'))
    if ((block.textContent ?? '').trim() === '') block.replaceWith(div)
    else block.after(div)

    placeCaretAtStart(div)
  }

  function listItemDepth(li: HTMLElement): number {
    let depth = 0
    let n: HTMLElement | null = li.parentElement
    while (n && n !== editorEl) {
      if (n.tagName === 'LI') depth++
      n = n.parentElement
    }
    return depth
  }

  /** Nests `items` (sibling <li>s, in document order) under the previous
   * sibling of the first one, as that sibling's nested sub-list (reusing one
   * if it already has one). No-op if there's no previous sibling to nest
   * under, or the batch is already at MAX_LIST_DEPTH. Returns whether it
   * actually moved anything (callers use this to decide whether the caret
   * needs restoring afterward — see restoreCaret). */
  function indentListItems(items: HTMLElement[]): boolean {
    const first = items[0]
    if (!first || listItemDepth(first) >= MAX_LIST_DEPTH) return false
    const prev = first.previousElementSibling as HTMLElement | null
    if (!prev || prev.tagName !== 'LI') return false
    const parentList = first.parentElement as HTMLElement
    edit(() => {
      let sub = prev.querySelector(':scope > ul, :scope > ol') as HTMLElement | null
      if (!sub) {
        sub = document.createElement(parentList.tagName.toLowerCase())
        prev.appendChild(sub)
      }
      items.forEach(li => sub!.appendChild(li))
    })
    scheduleChange()
    return true
  }

  /** The <li> a nested <ul>/<ol> is logically nested under. Usually just
   * `list.parentElement`, but contenteditable editing at depth can leave the
   * sub-list one step off from that: wrapped in a stray <div>/<p> inside the
   * <li> (walk up past non-<li> element wrappers), or as a direct child of
   * the ancestor list, sibling to the <li> it followed (take that previous
   * <li> sibling). Mirrors core/markdown.ts's nestedListsOf() tolerance so
   * Tab/Shift+Tab and htmlToMd agree on what counts as nested. null when the
   * list is genuinely top-level. */
  function listContainerLi(list: HTMLElement): HTMLElement | null {
    let n: HTMLElement | null = list.parentElement
    while (n && n !== editorEl && n.tagName !== 'LI') {
      if (n.tagName === 'UL' || n.tagName === 'OL') {
        let prev = list.previousElementSibling as HTMLElement | null
        while (prev && prev.tagName !== 'LI') prev = prev.previousElementSibling as HTMLElement | null
        return prev
      }
      n = n.parentElement
    }
    return n && n.tagName === 'LI' ? n : null
  }

  /** Promotes `items` (sibling <li>s, in document order) out one level, into
   * the list they're nested under as new siblings right after the item they
   * were nested under. Any items after `items` in the same nested list move
   * with them, becoming children of the last promoted item (preserves
   * hierarchy). No-op at depth 0. Returns whether it actually moved
   * anything (callers use this to decide whether the caret needs restoring
   * afterward — see restoreCaret). */
  function outdentListItems(items: HTMLElement[]): boolean {
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) return false
    const list = first.parentElement as HTMLElement
    const parentLi = listContainerLi(list)
    if (!parentLi) return false
    const grandList = parentLi.parentElement as HTMLElement

    edit(() => {
      const trailing: HTMLElement[] = []
      let sib = last.nextElementSibling
      while (sib) { trailing.push(sib as HTMLElement); sib = sib.nextElementSibling }
      if (trailing.length > 0) {
        let sub = last.querySelector(':scope > ul, :scope > ol') as HTMLElement | null
        if (!sub) {
          sub = document.createElement(list.tagName.toLowerCase())
          last.appendChild(sub)
        }
        trailing.forEach(li => sub!.appendChild(li))
      }

      const insertBefore = parentLi.nextElementSibling
      items.forEach(li => grandList.insertBefore(li, insertBefore))
      if (list.children.length === 0) list.remove()
    })
    scheduleChange()
    return true
  }

  /* Resolves the list item(s) a Tab/Shift+Tab keypress should act
   * on. A collapsed caret or a selection within a single item resolves to
   * that one item. A selection spanning multiple sibling `<li>`s (same
   * parent `<ul>/<ol>`) resolves to the whole ordered batch. A selection
   * whose start/end land in list items that aren't siblings (mixed-depth
   * selection) falls back to just the item containing the selection's
   * start point. */
  function selectedListItems(): HTMLElement[] {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return []
    const range = sel.getRangeAt(0)
    const startLi = closestLi(range.startContainer)
    if (!startLi) return []
    const endLi = closestLi(range.endContainer)
    if (!endLi || endLi === startLi) return [startLi]
    if (startLi.parentElement !== endLi.parentElement) return [startLi]
    const siblings = Array.from(startLi.parentElement!.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && c.tagName === 'LI'
    )
    const startIdx = siblings.indexOf(startLi)
    const endIdx = siblings.indexOf(endLi)
    return siblings.slice(Math.min(startIdx, endIdx), Math.max(startIdx, endIdx) + 1)
  }

  /**
   * Tab / Shift+Tab (and Enter on an empty sub-item) on `items`, as one undo
   * step, keeping the caret at `caretOffset` in `caretBlock`. An open task
   * may end up under a done one (Tab under a done item; Shift+Tab handing
   * the following siblings to a done item), which reopens it.
   */
  function shiftListItems(items: HTMLElement[], outdent: boolean, caretBlock: HTMLElement, caretOffset: number): void {
    edit(() => {
      const moved = outdent ? outdentListItems(items) : indentListItems(items)
      if (!moved) return
      items.forEach(settleOpenWork)
      restoreCaret(caretBlock, caretOffset)
    })
  }

  // caret-after-inline placement (bare, auto-NBSP, always-NBSP) lives in
  // ./editor-dom.ts as caretAfterInline — shared with atref.ts.

  /** Collapses the caret to a text offset within `block` (typically an `<li>`
   * just moved by indentListItems/outdentListItems). Moving list nodes via
   * insertBefore/appendChild invalidates the browser's live selection, which
   * Chrome then "recovers" by dropping the caret onto the nearest surviving
   * node — usually the line above the item that was just indented/outdented.
   * Called right after the move so the caret visibly stays put. */
  function restoreCaret(block: HTMLElement, offset: number): void {
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(rangeForTextOffsets(block, offset, offset))
  }

  /**
   * Ctrl+1/2/3 (and the toolbar H1/H2/H3/¶ buttons) route through here rather
   * than a bare `exec('formatBlock', ...)`: on a multi-line selection or a
   * list block, Chromium's formatBlock *nests* a fresh <hN> inside the block
   * instead of replacing it, and every repeat stacks another wrapper whose
   * relative `2em` size compounds — the heading visibly doubles on each
   * keypress. On a list item it wraps the <hN> inside the <li>, where a
   * second press (or the ¶ button) then couldn't change or clear it.
   * flattenNestedHeadings() undoes both right after — it also dissolves any
   * heading left inside an <li>.
   */
  function formatBlockTag(tag: 'h1' | 'h2' | 'h3' | 'div' | 'p'): void {
    // Block formatting is inert inside a blockquote or a fenced code block —
    // it can't round-trip through `> ` / ``` (see blockquoteAtCaret,
    // preAtCaret).
    if (blockquoteAtCaret() || preAtCaret()) return
    // Also a no-op on ANY list item. A bullet and a heading are different
    // block types: no representation of "heading on a list item" survives a
    // save (renderListMd flattens any <hN> in an <li> to plain text), and
    // Chromium's formatBlock either splits a nested sub-list around the item
    // or wraps the whole list in the heading. Take the line out of the list
    // first (Shift+Tab) to make it a heading.
    const sel = window.getSelection()
    const caretNode = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null
    if (caretNode && closestLi(caretNode)) return
    editorEl.focus()
    const ctx = tag === 'h1' || tag === 'h2' || tag === 'h3' ? currentBlockAndOffset() : null
    if (ctx && ctx.block.parentElement === editorEl && (ctx.block.textContent ?? '') === '') {
      convertBlockToHeading(ctx.block, tag as 'h1' | 'h2' | 'h3')
      scheduleChange()
      return
    }
    undoStack.checkpoint()
    document.execCommand('formatBlock', false, `<${tag}>`)
    edit(() => flattenNestedHeadings(editorEl))
    scheduleChange()
  }

  /**
   * Ctrl+Shift+7/8 and the toolbar •/1. buttons. Also a no-op inside a
   * blockquote or a fenced code block, for the same reason headings are.
   * Also a no-op when it would take a sub-item out of the list it is in (•
   * on a bullet sub-item, 1. on a numbered one): a sub-item can't be an
   * unbulleted line, and Chromium's toggle there leaves an <li> directly
   * inside an <li>, un-nesting the item. The other kind is left to
   * Chromium, which converts just the selected sub-items.
   */
  function insertList(kind: 'ul' | 'ol'): void {
    if (blockquoteAtCaret() || preAtCaret()) return
    const sel = window.getSelection()
    const items = sel && sel.rangeCount > 0 && editorEl.contains(sel.getRangeAt(0).startContainer) ? touchedListItems(sel.getRangeAt(0)) : []
    if (items.some((li) => parentItem(li) && li.parentElement!.tagName.toLowerCase() === kind)) return
    exec(kind === 'ul' ? 'insertUnorderedList' : 'insertOrderedList')
  }

  // --- checklists -----------------------------------------------------------
  // A checklist item is a bullet `<li data-task="open|done|carried">` (the
  // shape core/markdown.ts reads and writes as `- [ ] ` / `- [x] ` / `- [>] `).
  // A numbered item never carries a state: `1. [ ] x` is not a task.

  // Nested checklists keep one rule: a done item never holds open work below
  // it. Checking or unchecking an item moves its whole subtree with it, and
  // anything that puts an open task under a done one (unchecking a child,
  // Tab, Shift+Tab handing over siblings, Enter, typing "[] ") reopens the
  // done items above it. The other way round, checking the last open
  // sub-task checks its parent, and so on up while each level is complete.
  // Carried items are never touched by any of this — that state belongs to
  // the New 1:1 — and, like plain bullets under a task (notes, not tasks),
  // never hold a parent open.

  /** The task state of `li` when it is a bullet task, else null. */
  function taskStateOf(li: HTMLElement): TaskState | null {
    if (li.parentElement?.tagName !== 'UL') return null
    const v = li.getAttribute('data-task')
    return v === 'open' || v === 'done' || v === 'carried' ? v : null
  }

  /**
   * Every bullet task nested under `li`, at any depth. Includes a sub-list
   * contenteditable left as the item's next sibling instead of inside it,
   * the shape listContainerLi (and htmlToMd) still read as nested under it.
   */
  function taskItemsBelow(li: HTMLElement): HTMLElement[] {
    const roots: Element[] = [li]
    for (let s = li.nextElementSibling; s && s.tagName !== 'LI'; s = s.nextElementSibling) {
      if (s.tagName === 'UL' || s.tagName === 'OL') roots.push(s)
    }
    return roots.flatMap((r) => Array.from(r.querySelectorAll<HTMLElement>('li[data-task]'))).filter((d) => taskStateOf(d) !== null)
  }

  /** The `<li>` the list holding `li` is nested under, or null at the top level. */
  function parentItem(li: HTMLElement): HTMLElement | null {
    const list = li.parentElement
    return list && (list.tagName === 'UL' || list.tagName === 'OL') ? listContainerLi(list) : null
  }

  /** Reopens every done task above `li`. */
  function reopenDoneAbove(li: HTMLElement): void {
    for (let p = parentItem(li); p; p = parentItem(p)) {
      if (taskStateOf(p) === 'done') p.setAttribute('data-task', 'open')
    }
  }

  /**
   * Checks each open task above `li` that has no open task left below it,
   * walking up until one still has open work (every level above it holds
   * that same open work). Plain items on the way are passed through.
   */
  function completeDoneAbove(li: HTMLElement): void {
    for (let p = parentItem(li); p; p = parentItem(p)) {
      if (taskStateOf(p) !== 'open') continue
      if (taskItemsBelow(p).some((d) => taskStateOf(d) === 'open')) return
      p.setAttribute('data-task', 'done')
    }
  }

  /** Reopens the done tasks above every open task in `li`'s subtree, `li` included. */
  function settleOpenWork(li: HTMLElement): void {
    for (const t of [li, ...taskItemsBelow(li)]) {
      if (taskStateOf(t) === 'open') reopenDoneAbove(t)
    }
  }

  /**
   * Sets `li` and every open or done task below it to `state`; then the
   * tasks above follow: reopened when it opens, checked when it closed
   * their last open work.
   */
  function setTaskTree(li: HTMLElement, state: 'open' | 'done'): void {
    li.setAttribute('data-task', state)
    for (const d of taskItemsBelow(li)) {
      const cur = taskStateOf(d)
      if ((cur === 'open' || cur === 'done') && cur !== state) d.setAttribute('data-task', state)
    }
    if (state === 'open') reopenDoneAbove(li)
    else completeDoneAbove(li)
  }

  /** The box click: swaps an open or done bullet's state, with its subtree, as its own undo step. */
  function toggleTask(li: HTMLElement): void {
    if (editorsReadOnly) return
    const cur = taskStateOf(li)
    if (cur !== 'open' && cur !== 'done') return
    edit(() => setTaskTree(li, cur === 'open' ? 'done' : 'open'))
    scheduleChange()
  }

  /** True when the selection's end sits in a list item or heading, where a soft line break can't be saved. */
  function softBreakUnsaved(): boolean {
    const node = window.getSelection()?.focusNode
    const el = node instanceof Element ? node : node?.parentElement
    return !!el && editorEl.contains(el) && el.closest('li, h1, h2, h3') !== null && el.closest('pre') === null
  }

  /** The `<li>` holding a collapsed caret, else null. */
  function caretListItem(): HTMLElement | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
    const node = sel.getRangeAt(0).startContainer
    return editorEl.contains(node) ? closestLi(node) : null
  }

  /** True when no text of `li` comes before the (collapsed) caret. */
  function caretAtItemStart(li: HTMLElement): boolean {
    const caret = window.getSelection()!.getRangeAt(0)
    const before = document.createRange()
    before.setStart(li, 0)
    before.setEnd(caret.startContainer, caret.startOffset)
    return before.toString() === ''
  }

  /** `li`'s own sub-list when the (collapsed) caret sits at the end of `li`'s own text, else null. */
  function caretAtOwnTextEnd(li: HTMLElement): HTMLElement | null {
    const sub = li.querySelector<HTMLElement>(':scope > ul, :scope > ol')
    if (!sub) return null
    const caret = window.getSelection()!.getRangeAt(0)
    if (sub.contains(caret.startContainer)) return null
    const after = document.createRange()
    after.setStart(caret.startContainer, caret.startOffset)
    after.setEndBefore(sub)
    return after.toString() === '' ? sub : null
  }

  const isList = (n: Node | null): n is HTMLElement => n instanceof HTMLElement && (n.tagName === 'UL' || n.tagName === 'OL')

  /** `li`'s own content: every child but its sub-lists. */
  const ownNodes = (li: HTMLElement): ChildNode[] => Array.from(li.childNodes).filter((n) => !isList(n))

  /** `li`'s last sub-item, or null when it has none. */
  function lastSubItem(li: HTMLElement): HTMLElement | null {
    const lists = Array.from(li.children).filter(isList)
    const last = lists[lists.length - 1]?.lastElementChild
    return last instanceof HTMLElement && last.tagName === 'LI' ? last : null
  }

  /** A plain top-level line that a list item can be joined into. */
  const isJoinableLine = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLElement && el.parentElement === editorEl && /^(DIV|P|H[1-3])$/.test(el.tagName)

  /**
   * The line just above `li` on screen: the deepest last item under its
   * previous sibling, else the item its list is nested under, else (first
   * item of a top-level list) a plain line right above the list. Null when
   * none of those, for the browser to handle.
   */
  function lineAbove(li: HTMLElement): HTMLElement | null {
    const prev = li.previousElementSibling
    if (prev instanceof HTMLElement && prev.tagName === 'LI') {
      let line = prev
      for (let next = lastSubItem(line); next; next = lastSubItem(line)) line = next
      return line
    }
    if (prev) return null
    const list = li.parentElement!
    const parent = listContainerLi(list)
    if (parent) return parent
    return isJoinableLine(list.previousElementSibling) ? list.previousElementSibling : null
  }

  /** The item just below `line` (a list item or a plain top-level line) on screen, or null when none. */
  function itemBelow(line: HTMLElement): HTMLElement | null {
    if (line.tagName !== 'LI') {
      const next = line.nextElementSibling
      return isList(next) && next.firstElementChild instanceof HTMLElement && next.firstElementChild.tagName === 'LI' ? next.firstElementChild : null
    }
    const sub = Array.from(line.children).find(isList)?.firstElementChild
    if (sub instanceof HTMLElement && sub.tagName === 'LI') return sub
    for (let n: HTMLElement | null = line; n; n = parentItem(n)) {
      const next = n.nextElementSibling
      if (next instanceof HTMLElement && next.tagName === 'LI') return next
      if (next) return null
    }
    return null
  }

  /** True when no text of `line`'s own content follows the (collapsed) caret. */
  function caretAtLineEnd(line: HTMLElement): boolean {
    const caret = window.getSelection()!.getRangeAt(0)
    const after = document.createRange()
    after.setStart(caret.startContainer, caret.startOffset)
    const sub = Array.from(line.children).find(isList)
    if (sub) after.setEndBefore(sub)
    else after.setEnd(line, line.childNodes.length)
    return after.toString() === ''
  }

  /**
   * Backspace at the start of `lower` (or Delete at the end of `upper`, the
   * line above it) when `lower` has sub-items. Chromium moves the text up
   * but leaves an empty `<li>` behind holding the sub-items, which saves as
   * a blank bullet. Here the text joins `upper` and the sub-items go with
   * it: under `upper` when it is a separate item, else (`upper` is the item
   * `lower` was nested under, or a plain line, neither of which can take
   * them below its text) in `lower`'s place. The caret stays at the join.
   */
  function joinIntoLineAbove(upper: HTMLElement, lower: HTMLElement): void {
    edit(() => {
      const dropTrailingBr = (nodes: ChildNode[]): ChildNode[] => {
        const last = nodes[nodes.length - 1]
        if (last instanceof HTMLElement && last.tagName === 'BR') { last.remove(); return nodes.slice(0, -1) }
        return nodes
      }
      const moving = dropTrailingBr(ownNodes(lower))
      if (moving.length > 0) dropTrailingBr(ownNodes(upper))
      const offset = ownNodes(upper).reduce((n, c) => n + (c.textContent ?? '').length, 0)
      const before = Array.from(upper.children).find(isList) ?? null
      for (const n of moving) upper.insertBefore(n, before)
      const subs = Array.from(lower.children).filter(isList)
      const moved = subs.flatMap((s) => Array.from(s.children)).filter((c): c is HTMLElement => c instanceof HTMLElement)
      const list = lower.parentElement!
      if (upper.tagName === 'LI' && !upper.contains(lower)) subs.forEach((s) => upper.appendChild(s))
      else moved.forEach((c) => list.insertBefore(c, lower))
      lower.remove()
      if (list.children.length === 0) list.remove()
      moved.forEach(settleOpenWork)
      restoreCaret(upper, offset)
    })
    scheduleChange()
  }

  /**
   * A new empty first item of `sub`, holding the caret: a task when the item
   * it goes above is one (reopening done tasks above it), else plain.
   */
  function startFirstSubItem(sub: HTMLElement): void {
    edit(() => {
      const li = document.createElement('li')
      li.appendChild(document.createElement('br'))
      const first = sub.firstElementChild
      sub.insertBefore(li, first)
      if (first instanceof HTMLElement && taskStateOf(first) !== null) {
        li.setAttribute('data-task', 'open')
        reopenDoneAbove(li)
      }
      placeCaretAtStart(li)
    })
  }

  /**
   * After a delete (Backspace, cut, select-all + Delete): a done item left
   * empty is reopened. Chromium keeps the emptied `<li>` with its state, so
   * whatever is typed next would come out struck through.
   */
  function reopenEmptiedDone(): void {
    const li = caretListItem()
    if (li && taskStateOf(li) === 'done' && (li.textContent ?? '') === '') li.setAttribute('data-task', 'open')
  }

  /**
   * Every `<li>` the selection touches: the one its start sits in, plus each
   * later one whose own start lies inside the range. An item the range only
   * grazes at its very start (a triple-click ends at the next line's offset 0)
   * holds no selected text and is left out.
   */
  function touchedListItems(range: Range): HTMLElement[] {
    const startLi = closestLi(range.startContainer)
    const items = startLi ? [startLi] : []
    if (range.collapsed) return items
    for (const li of Array.from(editorEl.querySelectorAll<HTMLElement>('li'))) {
      if (li === startLi || range.comparePoint(li, 0) !== 0) continue
      const own = range.cloneRange()
      own.setStart(li, 0)
      if (li.contains(range.endContainer) && own.toString() === '') continue
      items.push(li)
    }
    return items
  }

  /**
   * Ctrl+Enter (`toggle`) and the Checklist toolbar button. With the
   * selection in list items it acts on the bullets it touches (numbered
   * items are skipped) as one group, never flipping each on its own: when
   * any is a plain bullet, the plain ones become open tasks and the tasks
   * stay as they are; otherwise (Ctrl+Enter only) all of them are checked
   * when any is open, else all unchecked — each with its subtree, so a
   * selected child under a selected parent simply follows. Carried items
   * are left alone. Outside any list, the
   * top-level line holding the selection's start becomes an open task item,
   * keeping its inline content and the caret's place. Nothing inside a
   * quote or a code block. One undo step either way.
   */
  function makeTask(toggle = false): void {
    if (editorsReadOnly || blockquoteAtCaret() || preAtCaret()) return
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    if (!editorEl.contains(range.startContainer)) return
    const items = touchedListItems(range)
    if (items.length > 0) {
      const bullets = items.filter((li) => li.parentElement?.tagName === 'UL')
      const plain = bullets.filter((li) => taskStateOf(li) === null)
      const tasks = bullets.filter((li) => taskStateOf(li) === 'open' || taskStateOf(li) === 'done')
      if (plain.length > 0) {
        edit(() => { for (const li of plain) { li.setAttribute('data-task', 'open'); reopenDoneAbove(li) } })
      } else if (toggle && tasks.length > 0) {
        const target = tasks.some((li) => taskStateOf(li) === 'open') ? 'done' : 'open'
        edit(() => { for (const li of tasks) setTaskTree(li, target) })
      } else {
        return
      }
      scheduleChange()
      return
    }
    let block: Node | null = range.startContainer
    while (block && block.parentNode !== editorEl) block = block.parentNode
    if (!(block instanceof HTMLElement) || !/^(DIV|P|H[1-3])$/.test(block.tagName) || block.classList.contains('tt-img')) return
    const before = document.createRange()
    before.selectNodeContents(block)
    before.setEnd(range.startContainer, range.startOffset)
    const offset = before.toString().length
    const line = block
    edit(() => {
      const li = document.createElement('li')
      li.setAttribute('data-task', 'open')
      li.append(...Array.from(line.childNodes))
      if (!li.firstChild) li.appendChild(document.createElement('br'))
      const ul = document.createElement('ul')
      ul.appendChild(li)
      line.replaceWith(ul)
      restoreCaret(li, offset)
    })
    scheduleChange()
  }

  /**
   * After a native Enter (`insertParagraph`) inside a task item: Chromium
   * clones the item's attributes onto the new one, so splitting a done item
   * would make another done item. The new item is set open, and so are the
   * done items above it (it is open work under them). It is the one
   * holding the caret, except for an Enter at the very start of an item:
   * there Chromium leaves the caret (and the text) in the lower item and puts
   * the new, empty one above it. Enter on an empty item leaves the list
   * natively, so the caret is in no `<li>` and nothing runs.
   */
  function openSplitTask(): void {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return
    const li = closestLi(sel.getRangeAt(0).startContainer)
    if (!li || li.parentElement?.tagName !== 'UL' || !li.hasAttribute('data-task')) return
    const prev = li.previousElementSibling
    const fresh = prev instanceof HTMLElement && prev.tagName === 'LI' && prev.hasAttribute('data-task') &&
      (prev.textContent ?? '') === '' && (li.textContent ?? '') !== '' ? prev : li
    if (fresh.getAttribute('data-task') !== 'open') fresh.setAttribute('data-task', 'open')
    reopenDoneAbove(fresh)
  }

  /**
   * A click on a task item's box toggles it. The box is the item's
   * `::before`, drawn in its left padding (styles.css), so a click on it
   * targets the `<li>` itself with an `offsetX` inside that padding; a click
   * on the text targets the text's own box and never toggles. Only the first
   * line's gutter counts: further down it runs alongside a nested sub-list.
   */
  function handleTaskBoxClick(e: MouseEvent): void {
    const li = e.target
    if (editorsReadOnly || !(li instanceof HTMLElement) || li.tagName !== 'LI' || !li.hasAttribute('data-task') || !editorEl.contains(li)) return
    const cs = getComputedStyle(li)
    if (!(e.offsetX < parseFloat(cs.paddingLeft))) return
    const lineHeight = parseFloat(cs.lineHeight)
    if (Number.isFinite(lineHeight) && e.offsetY > (parseFloat(cs.paddingTop) || 0) + lineHeight) return
    toggleTask(li)
  }

  /**
   * Normalizes every flat block of `selector` (`<blockquote>` or `<pre>`)
   * under `root` so it holds only `<br>`-separated lines — the shape
   * `mdToHtml` emits and `htmlToMd` reads. Chromium's
   * `execCommand('formatBlock', ...)` on a MULTI-LINE selection instead
   * leaves `<…><div>l1</div><div>l2</div></…>`, which `htmlToMd` would merge
   * onto one line, losing the breaks. Each child `<div>`/`<p>` becomes its
   * own content + a `<br>`; a trailing `<br>` is dropped. `content: 'inline'`
   * moves the child's nodes (a blockquote keeps its inline formatting);
   * `'text'` flattens to a text node (a code block is literal). No-op when
   * the block has no block-level child (the common single-line /
   * already-`<br>`-joined case).
   */
  function normalizeFlatBlockChildren(root: HTMLElement, selector: 'blockquote' | 'pre', content: 'inline' | 'text'): void {
    const doc = root.ownerDocument ?? document
    root.querySelectorAll(selector).forEach((host) => {
      const kids = Array.from(host.childNodes)
      const hasBlockChild = kids.some(
        (n) => n instanceof HTMLElement && (n.tagName === 'DIV' || n.tagName === 'P')
      )
      if (!hasBlockChild) return
      const frag = doc.createDocumentFragment()
      kids.forEach((n) => {
        if (n instanceof HTMLElement && (n.tagName === 'DIV' || n.tagName === 'P')) {
          if (content === 'text') frag.appendChild(doc.createTextNode(n.textContent ?? ''))
          else while (n.firstChild) frag.appendChild(n.firstChild)
          frag.appendChild(doc.createElement('br'))
        } else {
          frag.appendChild(n)
        }
      })
      if (frag.lastChild instanceof HTMLElement && frag.lastChild.tagName === 'BR') {
        frag.removeChild(frag.lastChild)
      }
      host.replaceChildren()
      host.appendChild(frag)
    })
  }

  /**
   * The ❝ button / Ctrl+Shift+9 / typed `> `. Toggles: when the caret is
   * already inside a blockquote it unwraps it (same primitive the 🧹 button
   * uses), matching Slack's Ctrl+Shift+9. Otherwise it wraps the block —
   * Chromium's formatBlock can nest a fresh <blockquote> inside an existing
   * one on a repeat press or multi-line selection; this app's blockquote is
   * flat, so flattenNestedBlockquotes collapses that right after (same
   * pattern as formatBlockTag + headings). normalizeBlockquoteChildren then
   * flattens any inner <div>/<p> lines (also a multi-line-selection
   * artefact) to <br>-separated inline content so htmlToMd keeps the breaks.
   *
   * The selection is snapshotted before editorEl.focus() because jsdom
   * collapses the live selection on the focus transition (see clearFormatting).
   */
  function toggleBlockquote(): void {
    // A quote can't live inside a fenced code block (literal text only).
    if (preAtCaret()) return
    const sel = window.getSelection()
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    const bq = blockquoteAtCaret()
    editorEl.focus()
    if (bq && range) {
      edit(() => demoteBlockquotes(editorEl, range))
      scheduleChange()
      return
    }
    undoStack.checkpoint()
    document.execCommand('formatBlock', false, '<blockquote>')
    edit(() => {
      flattenNestedBlockquotes(editorEl)
      normalizeFlatBlockChildren(editorEl, 'blockquote', 'inline')
    })
    scheduleChange()
  }

  /**
   * Replaces an emptied-out top-level block with an empty `<blockquote>` and
   * drops the caret inside it. The typed "> " autoformat path — mirrors
   * convertBlockToPre / convertBlockToList / convertBlockToHr, and for the
   * same reason: `execCommand('formatBlock', '<blockquote>')` against a
   * collapsed caret in an empty block skips that block and wraps the NEXT
   * one instead, pulling the following line into the quote and leaving a
   * stray empty `<div>` behind. detectBlockPrefix has already checked the
   * whole line is exactly "> ", so the block holds nothing else to keep.
   */
  function convertBlockToBlockquote(block: HTMLElement): void {
    editorEl.focus()
    edit(() => {
      const bq = document.createElement('blockquote')
      bq.appendChild(document.createElement('br'))
      block.replaceWith(bq)
      placeCaretAtStart(bq)
    })
  }

  // A <pre>'s literal text lines — collapse threshold, the copy button and
  // unwrapPre all use core/markdown.ts's preLines, the same extraction
  // htmlToMd serialises with, so the "+N more lines" count can't drift from
  // what actually round-trips.

  /**
   * Replaces an emptied-out top-level block with an empty `<pre>` fenced
   * code block and drops the caret inside it. The "type ``` + space"
   * autoformat path — mirrors convertBlockToList / convertBlockToHr.
   */
  function convertBlockToPre(block: HTMLElement): void {
    editorEl.focus()
    edit(() => {
      const pre = document.createElement('pre')
      pre.appendChild(document.createElement('br'))
      block.replaceWith(pre)
      placeCaretAtStart(pre)
    })
  }

  /**
   * Unwraps `pre` into one plain `<div>` per line (a `<br>` for a blank
   * line), caret into the first. Inverse of convertBlockToPre / the ```
   * autoformat — the "toggle off" half of toggleCodeBlock.
   */
  function unwrapPre(pre: HTMLElement): void {
    edit(() => {
      const lines = preLines(pre)
      const frag = document.createDocumentFragment()
      const divs: HTMLElement[] = []
      for (const line of lines.length ? lines : ['']) {
        const div = document.createElement('div')
        if (line === '') div.appendChild(document.createElement('br'))
        else div.appendChild(document.createTextNode(line))
        frag.appendChild(div)
        divs.push(div)
      }
      pre.replaceWith(frag)
      const first = divs[0]
      if (first) placeCaretAtStart(first)
    })
  }

  /**
   * The { } button / Ctrl+Shift+E / Ctrl+Shift+6 / typed "``` ". Toggles a fenced code
   * block: caret already inside one → unwrap it (one `<div>` per line);
   * an empty top-level line → convert it directly; otherwise wrap the
   * line / selection via formatBlock('<pre>') and flatten any inner
   * `<div>` lines (normalizePreChildren) so htmlToMd's ``` serialization
   * keeps every break. Selection snapshot before focus() for the same
   * jsdom reason as toggleBlockquote.
   *
   * Inert inside a blockquote (when not already in a `<pre>` — an existing
   * one is still unwrapped, so the old-bug shape can be cleaned up): a flat
   * `> ` serializes inline content only, so a `<pre>` wrapped in there
   * degrades to quoted text with literal ``` fences on the next reload.
   * Mirrors toggleBlockquote's `if (preAtCaret()) return` guard; the typed
   * "``` " path (handleAutoFormat) already stays literal inside a quote.
   */
  function toggleCodeBlock(): void {
    const pre = preAtCaret()
    if (!pre && blockquoteAtCaret()) return
    const ctx = pre ? null : currentBlockAndOffset()
    editorEl.focus()
    if (pre) {
      unwrapPre(pre)
      scheduleChange()
      return
    }
    if (ctx && ctx.block.parentElement === editorEl && (ctx.block.textContent ?? '') === '') {
      convertBlockToPre(ctx.block)
      scheduleChange()
      return
    }
    undoStack.checkpoint()
    document.execCommand('formatBlock', false, '<pre>')
    edit(() => normalizeFlatBlockChildren(editorEl, 'pre', 'text'))
    scheduleChange()
  }

  /**
   * The 🧹 button. `removeFormat` alone (per spec) only strips inline
   * formatting — bold/italic/underline/strike/colour — and leaves block
   * styling untouched, so a heading would survive the broom. Google Docs and
   * Word both also drop the heading style on "clear formatting", so
   * demoteHeadings() reverts any heading the selection touches to a plain
   * paragraph. List nesting is left as-is (neither product strips it either).
   */
  function clearFormatting(): void {
    // Snapshot the selection before focus()/removeFormat can move or drop it.
    const sel = window.getSelection()
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    editorEl.focus()
    undoStack.checkpoint()
    document.execCommand('removeFormat', false, undefined)
    edit(() => {
      if (range) demoteHeadings(editorEl, range)
      if (range) demoteBlockquotes(editorEl, range)
    })
    scheduleChange()
  }

  /**
   * Replaces an emptied-out top-level block with an empty `<h1>`–`<h3>` and
   * drops the caret inside it. The typed "# " autoformat path, and Ctrl+1..3 on
   * a blank line — same reason as convertBlockToBlockquote: formatBlock against
   * a collapsed caret in an empty block acts on the NEIGHBOURING line instead
   * (typing "# " under a line turned that line into the heading, then the title
   * landed inside it and a blank line was left behind).
   */
  function convertBlockToHeading(block: HTMLElement, tag: 'h1' | 'h2' | 'h3'): void {
    editorEl.focus()
    edit(() => {
      const h = document.createElement(tag)
      h.appendChild(document.createElement('br'))
      block.replaceWith(h)
      placeCaretAtStart(h)
    })
  }

  /**
   * Replaces an emptied-out top-level block with a one-item `<ul>`/`<ol>`,
   * built directly rather than via document.execCommand('insertUnorderedList'
   * /'insertOrderedList'). Unlike formatBlock (used for headings, which
   * tolerates this fine), the list insertUnorderedList/insertOrderedList
   * commands are notoriously unreliable across real browser engines when run
   * against a *collapsed selection in an empty block* — exactly the state
   * left right after typing "- " or "1. " and stripping the prefix — and can
   * silently no-op instead of creating the list.
   */
  function convertBlockToList(block: HTMLElement, type: 'ul' | 'ol', task?: TaskState, start = 1): void {
    editorEl.focus()
    edit(() => {
      const li = document.createElement('li')
      if (task) li.setAttribute('data-task', task)
      li.appendChild(document.createElement('br'))
      const list = document.createElement(type)
      // "3. " starts the list at 3; the items after it count up (core/markdown.ts's listStart).
      if (start !== 1) list.setAttribute('start', String(start))
      list.appendChild(li)
      block.replaceWith(list)
      placeCaretAtStart(li)
    })
  }

  /**
   * Replaces an emptied-out top-level block with `<hr>` followed by a fresh
   * empty block for the caret — unlike convertBlockToList's <li>, an <hr> is
   * a void element and can never hold a caret itself.
   */
  function convertBlockToHr(block: HTMLElement): void {
    editorEl.focus()
    edit(() => {
      const hr = document.createElement('hr')
      const next = document.createElement('div')
      next.appendChild(document.createElement('br'))
      block.replaceWith(hr, next)
      placeCaretAtStart(next)
    })
  }

  /**
   * The — toolbar button. Inserts an <hr> right after the caret's current
   * top-level block (or after the last block if the caret isn't inside one),
   * and moves the caret to the block that follows the rule — reusing the
   * next existing block when there is one, or a fresh empty <div> when the
   * rule lands at the end of the document (an <hr> is a void element and
   * can't hold a caret itself). Does not split a block mid-line — the typed
   * "---" autoformat already handles "turn THIS line into a rule", and
   * end-of-line is where the button is actually used.
   *
   * Only synthesizes the trailing empty <div> when nothing follows: an
   * empty block between the rule and real content would serialize back as a
   * stray blank markdown line (`---\n\ntext`).
   */
  function insertHr(): void {
    if (blockquoteAtCaret() || preAtCaret()) return
    editorEl.focus()
    const ctx = currentBlockAndOffset()
    const ref = ctx && ctx.block.parentElement === editorEl ? ctx.block : editorEl.lastElementChild
    const hr = document.createElement('hr')
    edit(() => {
      let caretTarget: HTMLElement
      const following = ref?.nextElementSibling as HTMLElement | null
      if (ref && following) {
        ref.after(hr)
        caretTarget = following
      } else {
        const next = document.createElement('div')
        next.appendChild(document.createElement('br'))
        if (ref) ref.after(hr, next)
        else editorEl.append(hr, next)
        caretTarget = next
      }
      placeCaretAtStart(caretTarget)
    })
    scheduleChange()
  }

  function replaceInlineMatch(block: HTMLElement, match: InlineMatch): void {
    const range = rangeForTextOffsets(block, match.start, match.end)
    // If the matched span crosses an element boundary (e.g. a ref chip or
    // nested formatting inserted by autocomplete), rebuilding it from plain
    // textContent would silently destroy those elements. Bail out and leave
    // the raw markdown characters as typed; only text-only spans get
    // auto-formatted.
    if (range.cloneContents().querySelector('*')) return
    edit(() => {
      range.deleteContents()
      const tag = match.marker === '**' ? 'strong' : match.marker === '~~' ? 's' : 'em'
      const node = document.createElement(tag)
      node.textContent = match.content
      range.insertNode(node)
      caretAfterInline(node)
    })
  }

  function handleAutoFormat(): void {
    // Nothing auto-formats inside a fenced code block — it's literal text.
    // (Typing "``` " to OPEN one fires while the caret is still in the plain
    // <div>, so that path is unaffected by this guard.)
    if (preAtCaret()) return
    const ctx = currentBlockAndOffset()
    if (!ctx) return
    const { block, text, caretOffset } = ctx

    // Block prefixes act only on a line that ends at the caret. Whitespace
    // after the caret counts as the end: Enter just before a line's trailing
    // nbsp (templates write "Label:&nbsp;", bold autoformat parks the caret
    // in one) carries that nbsp down to a line that looks empty, and "- "
    // typed there would otherwise stay literal. The convertBlockTo* paths
    // replace the whole block, so the leftover space goes with it.
    if (/^[ \u00a0]*$/.test(text.slice(caretOffset))) {
      const blockMatch = detectBlockPrefix(text.slice(0, caretOffset))
      if (blockMatch) {
        const inQuote = blockquoteAtCaret() !== null
        if (blockMatch.type === 'blockquote') {
          // `> ` only ever OPENS a quote — typed inside one it stays literal
          // (a nested blockquote can't round-trip through `> `). Build the
          // <blockquote> directly, same as the "``` "/"- "/"--- " paths
          // below (convertBlockToBlockquote's header explains why not
          // formatBlock here).
          if (!inQuote && block.parentElement === editorEl) convertBlockToBlockquote(block)
          return
        }
        if (blockMatch.type === 'codeblock') {
          // "``` " only ever OPENS a code block from a plain top-level line;
          // typed inside a quote it stays literal (detectBlockPrefix has
          // already checked the whole line is exactly the prefix, so the
          // block holds nothing else to preserve).
          if (!inQuote && block.parentElement === editorEl) convertBlockToPre(block)
          return
        }
        // Headings / lists / rules don't survive a `> ` round trip, so a
        // block prefix typed inside a quote is left as literal text.
        if (inQuote) return
        if (blockMatch.type === 'task') {
          // "[] " / "[ ] " as the whole text of a bullet makes it an open task;
          // as the whole text of a top-level line, a new task list. In a
          // numbered item it stays literal: `1. [ ] x` is not a task (see
          // core/markdown.ts's renderListMd).
          if (block.tagName === 'LI' && block.parentElement?.tagName === 'UL') {
            edit(() => {
              block.setAttribute('data-task', 'open')
              reopenDoneAbove(block)
              block.replaceChildren(document.createElement('br'))
              placeCaretAtStart(block)
            })
          } else if (block.parentElement === editorEl) {
            convertBlockToList(block, 'ul', 'open')
          }
          return
        }
        if (blockMatch.type === 'hr') {
          // '---' inside a list item has no valid representation (htmlToMd
          // only reads a list's direct <li> children), so it converts only
          // when top-level and otherwise stays literal text.
          if (block.parentElement === editorEl) convertBlockToHr(block)
          return
        }
        if (blockMatch.type === 'ul' || blockMatch.type === 'ol') {
          if (block.parentElement === editorEl) {
            convertBlockToList(block, blockMatch.type, undefined, blockMatch.type === 'ol' ? parseInt(text, 10) : 1)
            return
          }
          // Inside a list item: "- " in a bullet or "1. " in a numbered item
          // names what the line already is, so the prefix is just consumed
          // and the item stays at its level. The other kind stays literal
          // (it round-trips escaped). Never Chromium's insertUnorderedList
          // here: on an item it toggles the list off, leaving an <li>
          // directly inside an <li> and the items above it un-nested.
          const li = closestLi(block)
          if (li && li.parentElement?.tagName.toLowerCase() === blockMatch.type) {
            edit(() => {
              li.replaceChildren(document.createElement('br'), ...li.querySelectorAll(':scope > ul, :scope > ol'))
              placeCaretAtStart(li)
            })
          }
          return
        }
        // A heading can't coexist with a list bullet — no representation
        // survives the save (renderListMd flattens any <hN> in an <li> to
        // plain text). Leave the typed "# " as literal text inside a list
        // item; formatBlockTag guards the buttons / Ctrl+1..3 the same way.
        if (block.parentElement === editorEl) convertBlockToHeading(block, blockMatch.type)
        return
      }
    }

    // Typed link: [text](url) completed right at the caret. Built through
    // mdToHtml so target/rel and any inner formatting match a loaded doc
    // exactly. The URL sub-pattern is the CommonMark link-destination rule
    // (one level of balanced parens) — kept identical to core/markdown.ts's
    // inline() so this matches exactly what mdToHtml will accept, and a
    // rejected scheme like javascript:alert(1) is consumed whole with no
    // orphan ')' left behind. Text-only spans only (bail if the range holds
    // elements), same rule replaceInlineMatch uses.
    //
    // The destination runs through normalizeLinkUrl first — the same
    // scheme-prepend the link dialog uses — so a bare host like
    // `[docs](example.com)` converts to `https://example.com` instead of
    // failing safeHref and staying as literal text.
    const linkM = /\[([^\]]+)\]\(((?:[^()]|\([^()]*\))+)\)$/.exec(text.slice(0, caretOffset))
    const linkUrl = linkM ? normalizeLinkUrl(linkM[2]!) : ''
    if (linkM && safeHref(linkUrl)) {
      const start = caretOffset - linkM[0]!.length
      const range = rangeForTextOffsets(block, start, caretOffset)
      if (!range.cloneContents().querySelector('*')) {
        edit(() => {
          range.deleteContents()
          const frag = inlineFragment(`[${linkM[1]!}](${linkUrl})`)
          const lastNode = frag.lastChild
          range.insertNode(frag)
          if (lastNode) caretAfterInline(lastNode, 'none')
        })
        scheduleChange()
        return
      }
    }

    const inlineMatch = detectInlinePattern(text, caretOffset)
    if (inlineMatch) replaceInlineMatch(block, inlineMatch)
  }

  /**
   * contenteditable's native "select all + delete" (Ctrl+A, Backspace) can
   * leave editorEl with no wrapping block at all — unlike setMd(), which
   * (via core/markdown.ts's mdToHtml) always leaves at least one <div>,
   * even for an empty string. currentBlockAndOffset()'s block-walk needs a
   * real block ancestor of the caret to compute a text offset from; with
   * none, it silently returns null, so handleAutoFormat()/checkTriggers()
   * (bold/italic auto-format, @ and / triggers) all no-op on whatever gets
   * typed right into that bare state — until the user creates a block some
   * other way, e.g. pressing Enter. Re-wrap any content already typed
   * directly into editorEl (a bare text node from this same keystroke, a
   * stray <br>, ...) into a real block before those checks run, restoring
   * the invariant setMd() normally guarantees. Explicitly re-homes the
   * caret afterwards rather than trusting the moved Range/Selection to
   * still track it across the reparent.
   */
  function ensureBlock(): void {
    if (editorEl.children.length > 0) return
    const sel = window.getSelection()
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    const caretNode = liveRange?.startContainer ?? null
    const caretOffset = liveRange?.startOffset ?? 0

    const div = document.createElement('div')
    while (editorEl.firstChild) div.appendChild(editorEl.firstChild)
    if (div.childNodes.length === 0) div.appendChild(document.createElement('br'))
    editorEl.appendChild(div)

    // Re-home the caret explicitly rather than relying on the moved Range
    // to still track it — restores the exact same node/offset, just now
    // reachable through `div`.
    if (sel && caretNode && div.contains(caretNode)) {
      const r = document.createRange()
      r.setStart(caretNode, caretOffset)
      r.collapse(true)
      sel.removeAllRanges()
      sel.addRange(r)
    }
  }

  function checkTriggers(): void {
    // A fenced code block is literal text only — neither the @ reference
    // picker nor the / template picker may open inside one (same rule that
    // makes every formatting chord inert there; see preAtCaret).
    if (preAtCaret()) return
    const ctx = currentBlockAndOffset()
    if (!ctx) return
    const { text, caretOffset } = ctx
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return

    if (caretOffset > 0 && text[caretOffset - 1] === '@') {
      const range = sel.getRangeAt(0).cloneRange()
      hooks.onAtTrigger(range)
      editorEl.dispatchEvent(new CustomEvent(AT_TRIGGER_EVENT, { detail: range, bubbles: true }))
    } else if (text === '/' && caretOffset === 1) {
      const range = sel.getRangeAt(0).cloneRange()
      hooks.onSlashTrigger(range)
      editorEl.dispatchEvent(new CustomEvent(SLASH_TRIGGER_EVENT, { detail: range, bubbles: true }))
    }
  }

  /**
   * Resolves a Range at the current caret if one lives inside the editor,
   * else falls back to the end of the last block (or the editor itself if
   * empty) and moves the live selection there. Shared by toolbar actions
   * that need an insertion point when the editor may not have focus yet —
   * every toolbar-button click calls editorEl.focus() right before its
   * action runs, which some engines resolve to a collapsed selection
   * anchored on editorEl itself rather than a descendant block; that
   * container can never be resolved to a block by the caret/block-walk
   * helpers, so it's treated the same as "no usable selection".
   */
  function caretOrEndRange(): Range {
    const sel = window.getSelection()
    const live = sel && sel.rangeCount > 0 && sel.isCollapsed ? sel.getRangeAt(0) : null
    if (live && editorEl.contains(live.startContainer) && live.startContainer !== editorEl) {
      return live.cloneRange()
    }
    const range = document.createRange()
    const lastBlock = editorEl.lastElementChild
    range.selectNodeContents(lastBlock ?? editorEl)
    range.collapse(false)
    if (sel) { sel.removeAllRanges(); sel.addRange(range) }
    return range
  }

  /**
   * More menu "Template…": opens the template picker at the current caret (or at
   * the end of the document if the editor has no live selection yet) rather
   * than only on a typed "/" — same SLASH_TRIGGER_EVENT entry point
   * src/ui/template-picker.ts already listens on for the keyboard trigger.
   */
  function openTemplatePicker(): void {
    const range = caretOrEndRange()
    editorEl.dispatchEvent(new CustomEvent(SLASH_TRIGGER_EVENT, { detail: range, bubbles: true }))
  }

  /**
   * More menu "Reference…": inserts "@" at the current caret (or at the end of the
   * document if the editor has no live selection yet) via the same
   * execCommand('insertText', ...) path real typing takes, so the native
   * 'input' event this fires drives checkTriggers() to open the @
   * autocomplete exactly as if the user had typed it themselves.
   *
   * Inert with the caret in a fenced code block — literal text only, so a
   * ref chip can't live there (checkTriggers bails the same way, but this
   * also skips inserting a stray bare "@").
   */
  function insertAtTrigger(): void {
    if (preAtCaret()) return
    caretOrEndRange()
    exec('insertText', '@')
  }

  /**
   * Opens the link modal — two fields, **Link text** and **Link address**,
   * both pre-filled from `init`. Resolves `{ text, url }` on OK (or Enter in
   * a field), null on Cancel/Escape/overlay close. The URL is validated
   * through `safeHref` on OK: a blank or disallowed-scheme address shows an
   * inline error and keeps the modal open with the fields intact, rather
   * than silently discarding the input. `init.editing` only swaps the title
   * ("Edit link" vs "Insert link"). Kept as a plain promise-returning helper
   * (not wired through EditorHooks) so tests drive it through the real modal
   * DOM, same as showHelp.
   */
  // A URL typed without a scheme (`google.com`, `www.google.com`) gets
  // `https://` prepended so it resolves as a real link instead of a
  // same-page relative path. Anything already carrying a scheme is left
  // exactly as typed — `http:`/`https:`/`mailto:` pass safeHref, a
  // `javascript:` or other disallowed scheme still gets rejected by it. An
  // empty string stays empty (and fails validation with the same error).
  function normalizeLinkUrl(raw: string): string {
    const url = raw.trim()
    if (!url) return url
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url}`
  }

  // The link modal's handle while it's open, so destroy() (tab-lock handoff,
  // external-change reload, update relaunch) can close it instead of leaving
  // the overlay attached over a torn-down editor.
  let pendingLinkModal: { close: () => void } | null = null

  // promptLink resolves to a link spec on OK, `{ remove: true }` when the
  // edit-mode "Remove link" button is pressed, or null on Cancel/Escape.
  type LinkResult = { text: string; url: string } | { remove: true }

  function promptLink(init: { text: string; url: string; editing: boolean }): Promise<LinkResult | null> {
    return new Promise((resolve) => {
      let done = false
      const finish = (v: LinkResult | null): void => {
        if (done) return
        done = true
        pendingLinkModal = null
        handle.close()
        resolve(v)
      }
      const textInput = el('input', { type: 'text', class: 'tt-input', name: 'tt-link-text' }) as HTMLInputElement
      textInput.value = init.text
      const urlInput = el('input', { type: 'url', class: 'tt-input', name: 'tt-link-url', placeholder: 'https://' }) as HTMLInputElement
      urlInput.value = init.url
      const errorEl = el('div', { class: 'tt-field-error' })
      const submit = (): void => {
        const url = normalizeLinkUrl(urlInput.value)
        if (!safeHref(url)) {
          errorEl.textContent = t(locale, 'editor_link_invalid_url')
          urlInput.focus()
          urlInput.select()
          return
        }
        // Reflect the scheme we filled in, so the user sees exactly what got
        // inserted rather than the bare host they typed.
        urlInput.value = url
        finish({ text: textInput.value, url })
      }
      const handle = showModal({
        title: t(locale, init.editing ? 'editor_link_edit_title' : 'editor_link_title'),
        body: el(
          'div',
          { class: 'tt-editor-link-form' },
          el('label', { class: 'tt-field' }, t(locale, 'editor_link_text_label'), textInput),
          el('label', { class: 'tt-field' }, t(locale, 'editor_link_prompt'), urlInput),
          errorEl
        ),
        buttons: [
          { label: t(locale, 'cancel'), icon: 'close', onClick: () => finish(null) },
          // Only offered when editing an existing link: unwrap the <a>, keep
          // its text (handled in insertLink).
          ...(init.editing
            ? [{ label: t(locale, 'editor_link_remove'), danger: true, onClick: () => finish({ remove: true }) }]
            : []),
          { label: t(locale, 'save'), primary: true, onClick: submit },
        ],
        // Escape / backdrop close routes here too, so the promise never hangs.
        onClose: () => finish(null),
      })
      pendingLinkModal = handle
      // Land on the field the user still needs to fill: the URL when the text
      // is already known (a selection, or an existing link being edited),
      // the text otherwise.
      if (init.text) { urlInput.focus(); urlInput.select() } else { textInput.focus() }
    })
  }

  // The external link (`<a href>`, not a ref chip) the selection sits in, or
  // null. Used so 🔗 / Ctrl+K over an existing link opens the modal
  // pre-filled to edit it rather than nesting a new link inside.
  function linkAtSelection(sel: Selection | null): HTMLAnchorElement | null {
    if (!sel || sel.rangeCount === 0) return null
    const node = sel.getRangeAt(0).commonAncestorContainer
    const host = node instanceof HTMLElement ? node : node.parentElement
    const a = host?.closest('a[href]:not(.ref)') as HTMLAnchorElement | null
    return a && editorEl.contains(a) ? a : null
  }

  /**
   * The 🔗 button / Ctrl+K. Opens the link modal and splices `[text](url)`
   * markdown into the document:
   *
   * - caret inside an existing link  → modal pre-filled with that link's
   *   text and href; OK swaps the whole `<a>` node for a freshly rendered
   *   one. (Selecting the node + `insertText` can't be used here: Chromium
   *   keeps the old `<a>` wrapper and drops the literal `[text](url)` string
   *   inside it, which then serializes as `[[text](url)](url)`.)
   * - text selected                  → text field pre-filled with it; OK
   *   replaces the selection.
   * - nothing selected               → both fields empty; OK inserts at the
   *   caret. Empty text falls back to the URL string.
   *
   * The anchor, the selection text AND its Range are all captured BEFORE the
   * await: the modal steals focus into its own <input> and restores nothing
   * on close, so afterwards neither the live selection nor
   * `caretOrEndRange()`'s reuse-a-collapsed-editor-range check still holds,
   * and the link would land appended to the last block. Restore the saved
   * target if it still points inside the editor, else fall back to
   * end-of-document. Link text is collapsed to a single line — the saved
   * range is restored before `insertText`, so a newline would splice a
   * literal `[a\nb](url)` that inline() won't match as a link.
   */
  async function insertLink(): Promise<void> {
    const sel = window.getSelection()
    const anchor = linkAtSelection(sel)
    const savedRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    const initText = anchor
      ? (anchor.textContent ?? '').replace(/\s+/g, ' ').trim()
      : (sel && !sel.isCollapsed ? sel.toString() : '').replace(/\s+/g, ' ').trim()
    const initUrl = anchor ? anchor.getAttribute('href') ?? '' : ''

    const res = await promptLink({ text: initText, url: initUrl, editing: anchor !== null })
    // The tab may have gone read-only while the dialog was open.
    if (res === null || editorsReadOnly) return
    if ('remove' in res) {
      // "Remove link": replace the <a> with its own children (its text, plus
      // any inner formatting), drop the caret after them, and merge adjacent
      // text nodes so htmlToMd sees one clean run.
      editorEl.focus()
      if (anchor && editorEl.contains(anchor)) {
        edit(() => {
          const parent = anchor.parentNode
          const frag = document.createDocumentFragment()
          while (anchor.firstChild) frag.appendChild(anchor.firstChild)
          const lastNode = frag.lastChild
          anchor.replaceWith(frag)
          if (lastNode) caretAfterInline(lastNode, 'none')
          if (parent instanceof HTMLElement) parent.normalize()
        })
        scheduleChange()
      }
      return
    }
    const url = res.url.trim()
    if (!safeHref(url)) return // defensive — the modal already gates this
    const text = res.text.replace(/\s+/g, ' ').trim()

    const md = `[${text || url}](${url})`

    editorEl.focus()
    const sel2 = window.getSelection()
    if (anchor && editorEl.contains(anchor)) {
      // Swap the <a> node directly — see the doc comment for why insertText
      // over a selectNode(anchor) selection can't do this cleanly.
      edit(() => {
        const frag = inlineFragment(md)
        const lastNode = frag.lastChild
        anchor.replaceWith(frag)
        if (lastNode) caretAfterInline(lastNode, 'none')
      })
      scheduleChange()
      return
    }
    if (sel2 && savedRange && editorEl.contains(savedRange.commonAncestorContainer)) {
      sel2.removeAllRanges()
      sel2.addRange(savedRange)
    } else {
      caretOrEndRange()
    }
    exec('insertText', md)
  }

  /**
   * Copies the editor's current content to the clipboard as rich (formatted)
   * content. Writes a raw `text/html` string we build ourselves via the
   * async Clipboard API rather than selecting DOM + execCommand('copy') —
   * the browser's own copy serializer computes an "effective" background for
   * the copied fragment by walking up through transparent ancestors to the
   * first opaque paint it finds, which lands on `<body>`'s `background:
   * var(--bg)` even when the immediate wrapper is explicitly transparent.
   * Writing the HTML string directly sidesteps that ambient-style capture
   * entirely — nothing here ever specifies a background.
   */
  function copyFormatted(): void {
    const ids = Array.from(editorEl.querySelectorAll<HTMLElement>('.tt-img')).map((b) => b.dataset.imgId ?? '')
    if (ids.length === 0) {
      writeFormatted(formattedClone(new Map()))
      return
    }
    // The pixels are fetched before anything is written: a slow one must not be missing from what lands.
    const host = hooks.images
    void Promise.all(ids.map(async (id) => [id, host ? await host.getDataUri(id) : null] as const))
      .then((entries) => writeFormatted(formattedClone(new Map(entries))))
      .catch((e) => console.error(e))
  }

  /**
   * A detached copy of the note for the clipboard: every picture block becomes a centered
   * `<p><img src=data:…></p>` (what Word, Docs or a mail client understand, none of the editor's
   * `data-*` or `contenteditable`); a block whose bytes are unavailable is dropped.
   */
  function formattedClone(uris: Map<string, string | null>): HTMLElement {
    const holder = document.createElement('div')
    editorEl.childNodes.forEach((child) => holder.appendChild(child.cloneNode(true)))
    for (const block of Array.from(holder.querySelectorAll<HTMLElement>('.tt-img'))) {
      const id = block.dataset.imgId ?? ''
      const uri = uris.get(id)
      if (!uri) { block.remove(); continue }
      const meta = hooks.images?.getMeta(id)
      const img = el('img', { src: uri, alt: block.dataset.alt ?? '', ...(meta ? { width: String(meta.w), height: String(meta.h) } : {}) })
      const p = el('p', { style: 'text-align:center' }, img)
      block.replaceWith(p)
    }
    stripEditorChrome(holder)
    return holder
  }

  function writeFormatted(holder: HTMLElement): void {
    const html = holder.innerHTML
    const text = htmlToPlainText(editorEl, locale)
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      navigator.clipboard
        .write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
          }),
        ])
        .catch(() => copyFormattedViaSelection(holder))
      return
    }
    copyFormattedViaSelection(holder)
  }

  /** Fallback for browsers/contexts without the async Clipboard API's write() (or where it's denied at runtime) — selects the background-free clone of the editor's *children* (not editorEl itself, whose `.editor` class carries the ruled-paper background texture) and uses the classic execCommand('copy'). */
  function copyFormattedViaSelection(holder: HTMLElement): void {
    const wrapper = document.createElement('div')
    wrapper.style.position = 'fixed'
    wrapper.style.left = '-9999px'
    wrapper.style.top = '0'
    wrapper.style.background = '#fff'
    wrapper.append(...Array.from(holder.childNodes))
    document.body.appendChild(wrapper)
    const range = document.createRange()
    range.selectNodeContents(wrapper)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    document.execCommand('copy', false, undefined)
    sel?.removeAllRanges()
    document.body.removeChild(wrapper)
  }

  /** Copies the editor's current content to the clipboard as plain text (no markdown syntax, no HTML — just the readable text a screen would show, with line breaks preserved; a picture shows as `[image: ALT]`). */
  function copyPlain(): void {
    copyText(htmlToPlainText(editorEl, locale))
  }

  /** Copies the editor's current content to the clipboard as its raw markdown source (the same text the field is stored as). */
  function copyMarkdown(): void {
    copyText(htmlToMd(editorEl))
    // The references mean nothing outside this file, so say where the pictures went.
    if (editorEl.querySelector('.tt-img')) toast(t(locale, 'img_copy_md_toast'), { key: 'image-copy-md' })
  }

  // --- "More" menu (⋯ toolbar button) -------------------------------------
  // One dropdown for the toolbar's less-used actions, so they take one button
  // instead of three: Insert (template, reference) and Copy (plain /
  // formatted / markdown), each under a group header. Anchored to the
  // toolbar button rather than the caret; reuses the atref/template-picker
  // dropdown's styling (.tt-atref-dropdown/-list/-item/-group-header) and
  // row mechanics (select-list.ts's paintSelection/clampMove/
  // selectableRowProps, keyboard nav Up/Down + Enter), clamped to the
  // viewport like ui/context-menu.ts's popovers.
  //
  // The button is read-only safe (ui/readonly-lock.ts lets it through) since
  // copying only reads. The Insert group is left out of a read-only editor
  // instead of being shown and refused, so the menu then holds Copy and Help.
  // Help lives here rather than as its own toolbar button so the toolbar fits
  // one row in half of a split window (F1 opens Help on the pane's tab).

  type MoreMenuOption = { label: string; hint?: string; run(): void }

  let moreMenuEl: HTMLElement | null = null
  let moreMenuListEl: HTMLElement | null = null
  let moreMenuOptions: MoreMenuOption[] = []
  let moreMenuSelected = 0

  function closeMoreMenu(): void {
    if (!moreMenuEl) return
    moreMenuEl.remove()
    moreMenuEl = null
    moreMenuListEl = null
    moreMenuOptions = []
    document.removeEventListener('mousedown', onMoreMenuDocMousedown, true)
    document.removeEventListener('keydown', onMoreMenuKeydown, true)
  }

  // Close first, then run: an Insert action opens the template or @ picker,
  // which must not find this menu (or its capturing listeners) still live.
  function commitMoreMenu(option: MoreMenuOption | undefined): void {
    closeMoreMenu()
    option?.run()
  }

  function onMoreMenuDocMousedown(e: MouseEvent): void {
    if (moreMenuEl?.contains(e.target as Node)) return
    closeMoreMenu()
  }

  function onMoreMenuKeydown(e: KeyboardEvent): void {
    // Same reasoning as panes.ts's pane-module dropdown: an async modal can
    // appear while this menu is still open, and this is a capturing document
    // listener — without this guard Enter here would act behind the modal.
    if (blockedByModal()) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMoreMenu(); return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      moreMenuSelected = clampMove(moreMenuSelected, e.key === 'ArrowDown' ? 1 : -1, moreMenuOptions.length)
      paintSelection(moreMenuListEl, '.tt-atref-item', moreMenuSelected)
      return
    }
    if (e.key === 'Enter') {
      // stopPropagation: focus is still in the editor, and "Template…" opens
      // the template picker synchronously — this same Enter must not reach
      // the editor (or the picker) and commit its first row too.
      e.preventDefault()
      e.stopPropagation()
      commitMoreMenu(moreMenuOptions[moreMenuSelected])
    }
  }

  function openMoreMenu(anchor: HTMLElement): void {
    closeMoreMenu()
    const insert: MoreMenuOption[] = editorsReadOnly ? [] : [
      { label: t(locale, 'editor_more_template'), hint: '/', run: openTemplatePicker },
      { label: t(locale, 'editor_more_reference'), hint: '@', run: insertAtTrigger },
    ]
    const copy: MoreMenuOption[] = [
      { label: t(locale, 'editor_copy_option_plain'), run: copyPlain },
      { label: t(locale, 'editor_copy_option_formatted'), run: copyFormatted },
      { label: t(locale, 'editor_copy_option_markdown'), run: copyMarkdown },
    ]
    const help: MoreMenuOption[] = [{ label: t(locale, 'editor_help_title'), run: () => showHelp(locale, { tab: 'editor' }) }]
    moreMenuOptions = [...insert, ...copy, ...help]
    moreMenuSelected = 0
    const row = (option: MoreMenuOption): HTMLElement => {
      const i = moreMenuOptions.indexOf(option)
      return el(
        'div',
        selectableRowProps({
          class: option.hint ? 'tt-atref-item tt-more-menu-item' : 'tt-atref-item',
          selected: i === moreMenuSelected,
          onCommit: () => commitMoreMenu(option),
          onHover: () => { moreMenuSelected = i; paintSelection(moreMenuListEl, '.tt-atref-item', moreMenuSelected) },
        }),
        ...(option.hint
          ? [el('span', {}, option.label), el('kbd', { class: 'tt-more-menu-hint' }, option.hint)]
          : [option.label])
      )
    }
    const group = (title: string, options: MoreMenuOption[]): HTMLElement[] =>
      options.length ? [el('div', { class: 'tt-atref-group-header' }, title), ...options.map(row)] : []
    const listEl = el(
      'div',
      { class: 'tt-atref-list' },
      ...group(t(locale, 'editor_more_group_insert'), insert),
      ...group(t(locale, 'editor_more_group_copy'), copy),
      ...group(t(locale, 'editor_more_group_help'), help)
    )
    moreMenuListEl = listEl
    moreMenuEl = el('div', { class: 'tt-atref-dropdown' }, listEl)
    document.body.appendChild(moreMenuEl)
    const rect = anchor.getBoundingClientRect()
    moreMenuEl.style.left = `${rect.left}px`
    moreMenuEl.style.top = `${rect.bottom}px`

    // Clamp to the viewport — a toolbar button near the right/bottom edge of
    // a pane (the common case for the right pane in split view) would
    // otherwise open partly or fully off-screen. Same pattern as
    // ui/context-menu.ts/ui/backlinks-panel.ts's popovers.
    clampToViewport(moreMenuEl)

    document.addEventListener('mousedown', onMoreMenuDocMousedown, true)
    document.addEventListener('keydown', onMoreMenuKeydown, true)
  }

  // --- event handlers --------------------------------------------------------

  // The browser's own caret-follow scroll only moves the minimum distance
  // needed to bring the caret flush to the bottom edge — the `.editor`
  // bottom padding gives room to scroll into manually, but typing at the
  // bottom never reaches it on its own, so the caret still hugs the edge.
  // This tops that up: whenever the caret ends up within
  // CARET_SCROLL_MARGIN_PX of the bottom, scroll further so that margin of
  // room stays visible below it as you keep typing.
  const CARET_SCROLL_MARGIN_PX = 56

  /**
   * A collapsed Range's `getBoundingClientRect()` comes back an all-zero
   * rect at exactly the position that matters here — the caret sitting
   * right at the end of a line/block, which is where typing happens — so
   * relying on it alone silently no-ops on every real keystroke. Falls back
   * to the caret's containing block (always has real layout) when that
   * happens.
   */
  function caretRect(): DOMRect | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!editorEl.contains(range.startContainer)) return null
    if (typeof range.getBoundingClientRect !== 'function') return null // jsdom has no layout engine
    const rect = range.getBoundingClientRect()
    if (rect.height > 0) return rect
    const ctx = currentBlockAndOffset()
    return ctx ? ctx.block.getBoundingClientRect() : null
  }

  function keepCaretVisible(): void {
    const rect = caretRect()
    if (!rect) return
    const editorRect = editorEl.getBoundingClientRect()
    const overflow = rect.bottom + CARET_SCROLL_MARGIN_PX - editorRect.bottom
    if (overflow > 0) editorEl.scrollTop += overflow
  }

  function onBeforeInput(e: InputEvent): void {
    // Undo/redo from the Edit or context menu. The browser's own history never acts, not even with our
    // stack empty: a stale native step would undo something our stack does not know about.
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault()
      if (editorsReadOnly) return
      if (e.inputType === 'historyUndo') undoStack.undo()
      else undoStack.redo()
      return
    }
    if (e.defaultPrevented) return
    // The space right after an autoformat/@-chip gap is already there (editor-dom.ts's absorbGapSpace).
    if (e.inputType === 'insertText' && e.data === ' ' && absorbGapSpace()) {
      e.preventDefault()
      return
    }
    undoStack.handleBeforeInput(e)
  }

  function onCompositionStart(): void {
    undoStack.setComposing(true)
  }

  function onCompositionEnd(): void {
    undoStack.setComposing(false)
  }

  /** True while onInput takes a native history step back; the opposite command's own `input` is ignored. */
  let revertingNativeHistory = false

  function onInput(e?: Event): void {
    if (e instanceof InputEvent && (e.inputType === 'historyUndo' || e.inputType === 'historyRedo')) {
      // The browser's own history acted without a cancelable beforeinput first: Chromium fires none for
      // document.execCommand('undo' | 'redo'), which the Edit-menu path and extensions use. Take its step
      // back with the opposite native command, then run this editor's stack instead. In a microtask: during
      // this event the browser is still inside its command and a nested one does nothing. Nothing here
      // re-formats or opens a picker: an undo restores text the user already saw.
      if (revertingNativeHistory) return
      const undo = e.inputType === 'historyUndo'
      queueMicrotask(() => {
        if (destroyed) return
        revertingNativeHistory = true
        try {
          document.execCommand(undo ? 'redo' : 'undo')
        } finally {
          revertingNativeHistory = false
        }
        // The browser keeps one history per document, so its step can land on an editor the user is not
        // in: only the focused editor's stack runs. The store hears about the result either way, in case
        // the take-back did not bring the document all the way back.
        ensureBlock()
        if (editorEl.contains(document.activeElement)) {
          if (undo) undoStack.undo()
          else undoStack.redo()
        }
        scheduleChange()
      })
      return
    }
    ensureBlock()
    stripInlineStyles()
    if (e instanceof InputEvent && e.inputType === 'insertParagraph') openSplitTask()
    if (e instanceof InputEvent && e.inputType.startsWith('delete')) reopenEmptiedDone()
    handleAutoFormat()
    checkTriggers()
    syncPreHighlight()
    scheduleChange()
    keepCaretVisible()
    // Last, once autoformat and the highlight pass have settled the caret: where this edit left it.
    undoStack.noteInput()
  }

  /**
   * Every Ctrl / Ctrl+Shift editor shortcut in one table: the match
   * predicate (layout-independent — `matchKey` folds in `e.code`, digit
   * chords key off `e.code`/`e.key` for AZERTY & driver quirks), the action,
   * and `runsInsidePre` — true only for the code-block toggle, which still
   * fires with the caret in a fenced block so it can leave it. Everything
   * else is swallowed there so a chord can't splice formatting into literal
   * text. `onKeydown` walks this in order: first match wins, gets
   * `preventDefault()`, then runs — or, inside a `<pre>`, is silently
   * dropped. This replaced a hand-written `if` chain plus two separate
   * `e.code` allow-lists that every new shortcut had to be added to by hand
   * (and one of which had already drifted).
   *
   * Cross-app chord rationale — X vs 5 for strike, 9 vs Q for blockquote,
   * E vs 6 for code block: the letter chord is the convention (Slack /
   * Docs / Discord / Typora), the digit / alt-letter is the fallback for
   * Windows browsers & vendor keyboard drivers that swallow the letter
   * chord before it reaches the page. Toolbar buttons and the typed
   * markdown (`~~x~~`, `> `, ```` ``` ````) are the mouse/typing routes.
   */
  interface EditorShortcut {
    match: (e: KeyboardEvent) => boolean
    run: () => void
    runsInsidePre?: boolean
  }
  const SHORTCUTS: readonly EditorShortcut[] = [
    { match: (e) => !e.shiftKey && matchKey(e, 'b'), run: () => exec('bold') },
    { match: (e) => !e.shiftKey && matchKey(e, 'i'), run: () => exec('italic') },
    { match: (e) => !e.shiftKey && matchKey(e, 'u'), run: () => exec('underline') },
    { match: (e) => !e.shiftKey && matchKey(e, 'k'), run: () => void insertLink() },
    { match: (e) => !e.shiftKey && e.code === 'Digit1', run: () => formatBlockTag('h1') },
    { match: (e) => !e.shiftKey && e.code === 'Digit2', run: () => formatBlockTag('h2') },
    { match: (e) => !e.shiftKey && e.code === 'Digit3', run: () => formatBlockTag('h3') },
    { match: (e) => !e.shiftKey && e.code === 'Digit0', run: () => formatBlockTag('div') },
    // Ahead of the in-pre swallow below: this one still runs inside a <pre>.
    {
      match: (e) => e.shiftKey && (matchKey(e, 'e') || e.code === 'Digit6' || e.key === '6'),
      run: () => toggleCodeBlock(),
      runsInsidePre: true,
    },
    { match: (e) => e.shiftKey && (e.code === 'KeyX' || e.code === 'Digit5'), run: () => exec('strikeThrough') },
    { match: (e) => e.shiftKey && e.code === 'Digit8', run: () => insertList('ul') },
    { match: (e) => e.shiftKey && e.code === 'Digit7', run: () => insertList('ol') },
    // Ctrl+Enter: make a checklist item / toggle it (makeTask). The plain-Enter
    // branch in onKeydown skips any Ctrl chord, so it lands here.
    { match: (e) => !e.shiftKey && e.key === 'Enter', run: () => makeTask(true) },
    {
      match: (e) => e.shiftKey && (e.code === 'Digit9' || e.code === 'KeyQ' || e.key === '9' || e.key === '('),
      run: () => toggleBlockquote(),
    },
  ]

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && hooks.onEscape && !e.defaultPrevented) {
      e.preventDefault()
      hooks.onEscape()
      return
    }
    // Every branch below edits the DOM directly, which contenteditable="false"
    // does not stop; a read-only editor runs none of them. A chord the table
    // owns is still swallowed, as when writable: focus can sit on a link in a
    // read-only note, and Ctrl+U / Ctrl+1..9 there are the browser's
    // view-source and tab switch.
    if (editorsReadOnly) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && SHORTCUTS.some((sc) => sc.match(e))) e.preventDefault()
      return
    }
    // Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y: always this editor's own stack (it preventDefaults), never the
    // browser's. Needed on keydown, not only on beforeinput: the browser fires no history input while its own
    // stack is empty.
    if (undoStack.handleKeydown(e)) return
    if ((e.key === 'Backspace' || e.key === 'Delete') && removeSelectedImage()) {
      e.preventDefault()
      return
    }
    // A clicked picture stays "selected" only until the next key: moving the caret on or typing must not leave
    // a later Backspace aimed at a picture that is no longer the thing being edited.
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) selectImageBlock(null)
    // Shift+Enter is a soft line break, which markdown holds in a plain line, a
    // quote or a code block but not in a list item or heading: the rest of the
    // line came back outside the item or heading on reopen. There it takes the
    // Enter path below, ending in the browser's own Enter.
    const shiftEnterAsEnter = e.key === 'Enter' && e.shiftKey && !e.isComposing && softBreakUnsaved()
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && (!e.shiftKey || shiftEnterAsEnter)) {
      // Inside a blockquote, take Enter over from the browser: its native
      // insertParagraph splits the <blockquote> into two siblings, so the
      // left border visibly breaks (it re-merges on reload, but looks broken
      // while editing). Insert a <br> instead — one element, unbroken bar,
      // same as Shift+Enter. Exception: a second Enter on an empty final line
      // leaves the quote entirely (Slack does this too).
      const bq = blockquoteAtCaret()
      if (bq) {
        e.preventDefault()
        if (caretAtFlatBlockEnd(bq)) { exitFlatBlock(bq); scheduleChange() }
        else exec('insertLineBreak')
        return
      }
      // Same handling for a fenced code block: Enter inserts a literal line
      // break; Enter on an empty final line leaves the block (Slack-style).
      const pre = preAtCaret()
      if (pre) {
        e.preventDefault()
        if (caretAtFlatBlockEnd(pre)) { exitFlatBlock(pre); scheduleChange() }
        else exec('insertLineBreak')
        return
      }
      const ctx = currentBlockAndOffset()
      if (ctx && ctx.block.parentElement === editorEl && ctx.caretOffset === ctx.text.length && /^-{3,}$/.test(ctx.text)) {
        e.preventDefault()
        convertBlockToHr(ctx.block)
        scheduleChange()
        return
      }
      // ``` on its own line + Enter opens a code block too — the
      // GitHub/Slack/Discord gesture, alongside the "``` " prefix. Also with
      // a language tag ("```js"), dropped exactly as mdToHtml drops it on
      // load: left as text, that line would reopen as a fence swallowing the
      // rest of the note. Only on a plain top-level block.
      if (ctx && ctx.block.parentElement === editorEl && !blockquoteAtCaret() && /^`{3,}[^`]*$/.test(ctx.text.trim())) {
        e.preventDefault()
        convertBlockToPre(ctx.block)
        scheduleChange()
        return
      }
      // Enter on an empty sub-item steps it out one level, exactly as
      // Shift+Tab does. Chromium's own outdent here drops the item's checkbox
      // and leaves the sub-list it came from beside its parent item instead
      // of inside it. An empty top-level item still leaves the list natively.
      // Not while an IME composition is open: that Enter confirms the composition.
      const caretLi = e.isComposing ? null : caretListItem()
      if (caretLi && (caretLi.textContent ?? '') === '' && parentItem(caretLi)) {
        e.preventDefault()
        shiftListItems([caretLi], true, caretLi, 0)
        return
      }
      // Enter at the end of an item that has sub-items starts its first
      // sub-item, as outliners do. Natively the new item takes the whole
      // sub-list with it, so the children silently change parent (and a
      // check on the parent no longer reaches them).
      const subList = caretLi && caretAtOwnTextEnd(caretLi)
      if (subList) {
        e.preventDefault()
        startFirstSubItem(subList)
        scheduleChange()
        return
      }
      if (shiftEnterAsEnter) {
        e.preventDefault()
        exec('insertParagraph')
        return
      }
    }
    // Backspace at the very start of a task item removes only its box (the
    // checklist convention of Docs and Notion); the next Backspace is the
    // browser's. Natively it would merge the item into the line above — a
    // sub-task's text joins its parent's line and its box is gone. An empty
    // item (the fresh line Enter just made) has no text to keep, so the
    // browser deletes the line straight away rather than leaving a bare bullet.
    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing) {
      const li = caretListItem()
      if (li && taskStateOf(li) !== null && (li.textContent ?? '') !== '' && caretAtItemStart(li)) {
        e.preventDefault()
        edit(() => li.removeAttribute('data-task'))
        scheduleChange()
        return
      }
      const upper = li && li.querySelector(':scope > ul, :scope > ol') && caretAtItemStart(li) ? lineAbove(li) : null
      if (li && upper) {
        e.preventDefault()
        joinIntoLineAbove(upper, li)
        return
      }
    }
    // Delete at the end of a line whose next item has sub-items: the same join
    // as Backspace at the start of that item.
    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing) {
      const ctx = currentBlockAndOffset()
      const line = ctx && (ctx.block.tagName === 'LI' || isJoinableLine(ctx.block)) && caretAtLineEnd(ctx.block) ? ctx.block : null
      const lower = line && itemBelow(line)
      if (line && lower && lower.querySelector(':scope > ul, :scope > ol')) {
        e.preventDefault()
        joinIntoLineAbove(line, lower)
        return
      }
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      const listItems = selectedListItems()
      if (listItems.length > 0) {
        const ctx = currentBlockAndOffset() // collapsed-caret case only; null for multi-item selections
        shiftListItems(listItems, e.shiftKey, ctx ? ctx.block : listItems[0]!, ctx ? ctx.caretOffset : 0)
        return
      }
      if (e.shiftKey) {
        const ctx = currentBlockAndOffset()
        if (ctx) {
          const n = leadingIndentLen(ctx.text)
          if (n > 0) {
            edit(() => {
              const range = rangeForTextOffsets(ctx.block, 0, n)
              range.deleteContents()
              const sel = window.getSelection()
              if (sel) {
                sel.removeAllRanges()
                const newOffset = Math.max(0, ctx.caretOffset - n)
                sel.addRange(rangeForTextOffsets(ctx.block, newOffset, newOffset))
              }
            })
            scheduleChange()
          }
        }
      } else {
        exec('insertText', TAB_INDENT)
      }
      return
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return

    for (const sc of SHORTCUTS) {
      if (!sc.match(e)) continue
      // A chord this table owns never reaches the browser's own binding for
      // it, in or out of a code block.
      e.preventDefault()
      // Inside a fenced code block every chord is inert except the ones
      // flagged runsInsidePre (just the code-block toggle, to leave the
      // block) — literal text can't carry formatting/blocks.
      if (preAtCaret() && !sc.runsInsidePre) return
      sc.run()
      return
    }
  }

  /**
   * Converts pasted `text/html` into this editor's markdown dialect via the
   * same htmlToMd() used to read the editor's own DOM — so paste round-trips
   * through the identical block/list/inline rules setMd/getMd already rely
   * on, instead of a bespoke parser. htmlToMd expects block-level children
   * (div/p/ul/ol/h1-3/hr) at the root, which is always true of the editor's
   * own markup but not of arbitrary clipboard HTML — a fragment with no
   * block-level top node (e.g. copying just a bolded word out of another
   * app) is wrapped in one synthetic <div> first so it reads as a single
   * line instead of losing its wrapping context.
   *
   * Parsed via DOMParser rather than an innerHTML-assigned <div>: an
   * innerHTML'd element still belongs to the live document, so a malicious
   * clipboard payload like `<img src=x onerror=...>` starts loading (and can
   * fire its handler) the instant it's parsed, before htmlToMd ever reads it
   * back out. DOMParser's result is a separate, inert document — same
   * script realm (so `instanceof HTMLElement` still holds for its nodes),
   * but never a fully active document, so it doesn't fetch resources or run
   * handlers. Most of the parsed tree's attributes are discarded anyway —
   * htmlToMd/inlineMd only reads a small allow-listed tag set and never
   * copies attributes across, EXCEPT for `<a data-ref>` ref chips, whose
   * data-ref core/markdown.ts's inlineMd re-embeds verbatim into the
   * rebuilt markdown, and mdToHtml's inline() later splices back into a
   * literal `data-ref="${ref}"` attribute. sanitizeRefAttrs() below closes
   * off that one path: without it, a crafted data-ref can break out of that
   * attribute once inline()'s *later* bold/italic/tilde regexes run over
   * the already-substituted markup (confirmed with an actual injection
   * test, not just inspection — see test/editor.test.ts).
   */
  const SAFE_REF_ID = /^[A-Za-z0-9-]+$/

  /**
   * Strips `data-ref` from any parsed `<a>` whose value isn't a genuine,
   * safely-shaped ref (a recognized kind — see core/markdown.ts's parseRef —
   * followed only by the letters/digits/hyphens this app's own ref ids
   * (`crypto.randomUUID()`) and dates ever use). A ref chip copied out of
   * this app's own "Copy formatted" always has an id in exactly that shape,
   * so this never affects a legitimate paste — it only disarms a
   * maliciously crafted data-ref, which falls back to its plain visible
   * text (inlineMd's default case) instead of becoming a ref chip.
   */
  function sanitizeRefAttrs(wrapper: HTMLElement): void {
    wrapper.querySelectorAll<HTMLElement>('a[data-ref]').forEach((a) => {
      const ref = a.dataset.ref ?? ''
      const idPart = ref.slice(ref.indexOf(':') + 1)
      if (!parseRef(ref) || !SAFE_REF_ID.test(idPart)) a.removeAttribute('data-ref')
    })
  }

  function htmlClipboardToMd(html: string, pastedImages?: PastedImage[]): string {
    // Untrusted clipboard HTML parsed here only ever reaches execCommand('insertHTML', ...)
    // in onPaste after inline() (markdown.ts) escapes all text and reinserts it via
    // Private-Use-Area placeholders, so attribute/tag breakout isn't possible — see the
    // PUA placeholder tests in test/markdown.test.ts. CodeQL's js/xss model can't see that
    // custom sanitization, so it flags this DOMParser->insertHTML flow as a false positive
    // (alerts #1-#3); dismiss it in the Security tab. CodeQL ignores `// codeql[...]`
    // comments under our workflow, and query-filters can't be scoped to one file.
    const wrapper = new DOMParser().parseFromString(html, 'text/html').body
    sanitizeRefAttrs(wrapper)
    // Pictures never travel as markup: a data: image is set aside to be imported (its place kept by a token); any other
    // <img> (remote, blob:, file:) is dropped and never fetched.
    wrapper.querySelectorAll('img').forEach((img) => {
      const pic = pastedImages ? dataUriImage(img) : null
      if (pic && pastedImages) {
        pastedImages.push(pic)
        img.replaceWith(wrapper.ownerDocument.createTextNode(`\u27e6tt-img:${pastedImages.length - 1}\u27e7`))
      } else {
        img.remove()
      }
    })
    // Word sends list items as <p style="mso-list:…"> paragraphs; make them real lists first.
    convertWordLists(wrapper)
    // A checklist copied from GitHub or Google Docs keeps its boxes and their states.
    convertCheckboxItems(wrapper)
    // Splits a Google-Docs-style "whole paste wrapped in one non-block
    // container" fragment into real, separately-rendered blocks before the
    // block-child check below — see unwrapBlockContainers' own doc comment.
    unwrapBlockContainers(wrapper)
    const hasBlockChild = Array.from(wrapper.children).some((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()))
    if (!hasBlockChild) {
      const line = wrapper.ownerDocument.createElement('div')
      while (wrapper.firstChild) line.appendChild(wrapper.firstChild)
      wrapper.appendChild(line)
    }
    const md = htmlToMd(wrapper)
    return pastedImages && pastedImages.length > 0 ? isolateImageTokens(md) : md
  }

  // --- adding images: shared by the toolbar button, paste and drop ------------

  /** The caret as a Range, when it is inside this editor. */
  function rememberCaret(): Range | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    return editorEl.contains(range.commonAncestorContainer) ? range.cloneRange() : null
  }

  /**
   * Puts the caret back where the user had it (or at the end of the note) before inserting after an async import.
   * Images are top-level blocks, so a caret inside a list, quote, code block, table or heading continues after that block.
   */
  function restoreInsertCaret(saved: Range | null): void {
    editorEl.focus()
    const sel = window.getSelection()
    if (!sel) return
    let range = saved && editorEl.contains(saved.commonAncestorContainer) ? saved : null
    if (!range) {
      range = document.createRange()
      range.selectNodeContents(editorEl)
      range.collapse(false)
    }
    let top: Node | null = range.startContainer
    while (top && top.parentNode !== editorEl) top = top.parentNode
    if (top instanceof HTMLElement && /^(UL|OL|PRE|BLOCKQUOTE|TABLE|H[1-6])$/.test(top.tagName)) {
      range = document.createRange()
      range.setStartAfter(top)
      range.collapse(true)
    }
    sel.removeAllRanges()
    sel.addRange(range)
  }

  /** Inserts markdown at the caret the way a paste does, then settles the DOM (flat blocks, image spacing, highlighting, pictures). */
  function insertMarkdown(md: string): void {
    // Here, not before an await in a caller: a pending snapshot only lives until the next task.
    undoStack.checkpoint()
    document.execCommand('insertHTML', false, renderMd(md))
    // insertHTML nests a multi-block fragment inside the caret's block when
    // that block was empty — restore the editor's flat-block-children shape
    // before anything reads it back as markdown (see the fn's own comment).
    flattenTopLevelBlockWrappers(editorEl)
    stripInlineStyles()
    normalizeImageSpacing(editorEl)
    decorateCodeBlocks()
    syncPreHighlight()
    hydrateImages()
    scheduleChange()
  }

  /** Imports the files and inserts the ones the host accepted as image blocks at `caret`. */
  async function addImages(files: File[], caret: Range | null): Promise<void> {
    const host = hooks.images
    if (!host || editorsReadOnly || files.length === 0) return
    const items = (await host.importFiles(files)).filter((i): i is { id: string; alt: string } => i !== null)
    if (destroyed || editorsReadOnly || items.length === 0) return
    restoreInsertCaret(caret)
    // A blank line before and after the run; normalizeImageSpacing settles the edges against the neighbours.
    // insertMarkdown checkpoints the undo step (after the await, with the insert caret in place).
    insertMarkdown('\n' + items.map((i) => imageRefLine(i.id, i.alt)).join('\n\n') + '\n')
  }

  /** Pasted HTML that carried pictures: import them, then insert the whole paste at once (text and pictures in their original order). */
  async function pasteWithImages(md: string, pics: PastedImage[]): Promise<void> {
    const caret = rememberCaret()
    const files = pics.map((p) => new File([p.bytes as BlobPart], p.name, { type: p.mime }))
    const items = hooks.images ? await hooks.images.importFiles(files) : files.map(() => null)
    if (destroyed || editorsReadOnly) return
    const filled = fillImageTokens(md, items)
    if (!filled.trim()) return
    restoreInsertCaret(caret)
    // insertMarkdown checkpoints the undo step (after the await, with the insert caret in place).
    insertMarkdown(filled)
  }

  /** The image files on a clipboard or drag (from `files`, else from file `items`). */
  function imageFilesOf(dt: DataTransfer | null | undefined): File[] {
    if (!dt) return []
    const out = Array.from(dt.files ?? []).filter((f) => f.type.startsWith('image/'))
    if (out.length === 0) {
      for (const item of Array.from(dt.items ?? [])) {
        const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null
        if (file) out.push(file)
      }
    }
    return out
  }

  const dragHasFiles = (dt: DataTransfer | null): boolean => !!dt && Array.from(dt.types ?? []).includes('Files')

  // Without this a dropped file would be opened by the browser, replacing the whole app with the picture.
  function onDragOver(e: DragEvent): void {
    if (!dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = editorsReadOnly ? 'none' : 'copy'
  }

  function onDrop(e: DragEvent): void {
    if (!dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    if (editorsReadOnly) return
    // Drop where the pointer is (caretRangeFromPoint is Chromium's; elsewhere the last caret does).
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY) ?? null
    const caret = at && editorEl.contains(at.commonAncestorContainer) ? at : rememberCaret()
    void addImages(Array.from(e.dataTransfer!.files), caret)
  }

  function onPaste(e: ClipboardEvent): void {
    e.preventDefault()
    if (editorsReadOnly) return
    // A paste that touches a fenced code block is always literal text —
    // never markdown / HTML — so a copied snippet keeps its own punctuation
    // and no block markup gets spliced into the `<pre>`.
    if (selectionTouchesPre()) {
      undoStack.checkpoint()
      document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '')
      scheduleChange()
      return
    }
    const html = e.clipboardData?.getData('text/html')
    const pastedImages: PastedImage[] = []
    const md = html ? htmlClipboardToMd(html, pastedImages) : ''
    if (pastedImages.length > 0) { void pasteWithImages(md, pastedImages); return }
    // A screenshot: an image file and no text worth keeping. (HTML that has text wins over a preview image sent with it.)
    if (!md.trim()) {
      const files = imageFilesOf(e.clipboardData)
      if (files.length > 0) { void addImages(files, rememberCaret()); return }
    }
    if (md.trim()) {
      undoStack.checkpoint()
      document.execCommand('insertHTML', false, renderMd(md))
      // insertHTML nests a multi-block fragment inside the caret's block when
      // that block was empty — restore the editor's flat-block-children shape
      // before anything reads it back as markdown (see the fn's own comment).
      flattenTopLevelBlockWrappers(editorEl)
      stripInlineStyles()
      decorateCodeBlocks()
      syncPreHighlight()
      scheduleChange()
      return
    }
    const text = e.clipboardData?.getData('text/plain') ?? ''
    // Chromium's insertText of many lines is quadratic (4–9 s for a 1,500-line
    // log), while one insertHTML of escaped <div> lines takes ~100 ms. Inside a
    // list item the native insertText is kept: it splits the text into items.
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    if (lines.length > 1 && !selectionInListItem()) {
      const nbsp = String.fromCharCode(0xa0)
      const html = lines
        .map((l) => `<div>${l === '' ? '<br>' : l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/^ +/, (sp) => nbsp.repeat(sp.length))}</div>`)
        .join('')
      undoStack.checkpoint()
      document.execCommand('insertHTML', false, html)
      flattenTopLevelBlockWrappers(editorEl)
      stripInlineStyles()
      decorateCodeBlocks()
      syncPreHighlight()
      scheduleChange()
      return
    }
    undoStack.checkpoint()
    // Mid-item, a leading or trailing line break (a copied line usually ends in one) makes
    // Chromium split the item, so the paste lands alone between two new items.
    document.execCommand('insertText', false, selectionInListItem() ? text.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, '') : text)
    scheduleChange()
  }

  /**
   * Chromium writes computed style onto text as inline `style="…"` when it
   * moves it: insertHTML copies the surrounding block's font and colour onto
   * pasted spans, and joining two blocks (Backspace at a heading's start,
   * Delete before a code block) wraps the moved text in
   * `<span style="font-size:…; font-weight:600">` or a monospace span. That text
   * looked unlike its neighbours, and htmlToMd read a merged heading's weight as
   * bold. Ctrl+B in a heading likewise only adds `font-weight:normal`, which no
   * markdown can hold. Nothing the editor or mdToHtml writes inside `editorEl`
   * carries an inline style (the code-block controls and copy menu live on
   * `root`), so every style here is the browser's: all of them go. Removing an
   * attribute moves no node, so the caret stays put.
   */
  function stripInlineStyles(): void {
    editorEl.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'))
  }

  /** True when the selection's start sits inside a list item of this editor. */
  function selectionInListItem(): boolean {
    const node = window.getSelection()?.anchorNode
    const el = node instanceof Element ? node : node?.parentElement
    return !!el && editorEl.contains(el) && el.closest('li') !== null
  }

  /**
   * The current selection Range when it lies entirely inside this editor and
   * is not collapsed; otherwise null (let the browser's own copy/cut run).
   */
  function editorSelectionRange(): Range | null {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    return editorEl.contains(range.commonAncestorContainer) ? range : null
  }

  /**
   * Ctrl+C / Ctrl+X. The browser's native copy serializer inlines an
   * "effective" background onto the copied fragment — it walks up through
   * transparent ancestors to the first opaque paint, which is `<body>`'s
   * themed `background: var(--bg)` — so a plain Ctrl+C out of the editor
   * pasted the ruled-paper/theme colour into Word, Google Docs, etc. The
   * toolbar "Copy → formatted" button already sidesteps this by writing a
   * hand-built `text/html` string; this routes Ctrl+C/Ctrl+X through the same
   * treatment, scoped to the selected fragment. `clipboardData` is writable
   * inside a real `copy`/`cut` event, so no detached-selection dance is
   * needed (unlike copyFormattedViaSelection's execCommand fallback).
   */
  function writeSelectionToClipboard(e: ClipboardEvent): boolean {
    const range = editorSelectionRange()
    if (!range || !e.clipboardData) return false
    const holder = document.createElement('div')
    holder.appendChild(withListContext(range))
    stripEditorChrome(holder)
    e.clipboardData.setData('text/html', holder.innerHTML)
    e.clipboardData.setData('text/plain', htmlToPlainText(holder, locale))
    e.preventDefault()
    return true
  }

  /**
   * The range's contents, back in the list they were selected from.
   * cloneContents() keeps only what lies under the range's common ancestor, so
   * items selected in one list came without their <ul>/<ol> and a paste read
   * them as one run-on line ("a" and "b" became "ab", tasks lost their boxes).
   * A selection across items gets a shallow copy of its list (keeping an
   * <ol>'s start); one that reaches from an item's own text into its sub-items
   * gets that item and its list too — the shape the browser's own copy writes.
   * Words inside one item stay inline text.
   */
  function withListContext(range: Range): Node {
    const content = range.cloneContents()
    const common = range.commonAncestorContainer
    if (!(common instanceof HTMLElement)) return content
    const item = common.tagName === 'LI' && content.querySelector('ul, ol') ? common : null
    const list = /^(UL|OL)$/.test(common.tagName) ? common : item?.parentElement
    let out: Node = content
    for (const ancestor of [item, list]) {
      if (!ancestor) continue
      const wrap = ancestor.cloneNode(false)
      wrap.appendChild(out)
      out = wrap
    }
    return out
  }

  /** Hover hints and non-editable marks only mean something inside the editor: they stay out of the clipboard. */
  function stripEditorChrome(holder: HTMLElement): void {
    holder.querySelectorAll('[title]').forEach((e) => e.removeAttribute('title'))
    holder.querySelectorAll('[contenteditable]').forEach((e) => e.removeAttribute('contenteditable'))
  }

  function onCopy(e: ClipboardEvent): void {
    writeSelectionToClipboard(e)
  }

  function onCut(e: ClipboardEvent): void {
    // A read-only editor still lets the selection be copied; it just can't lose it.
    if (editorsReadOnly) { writeSelectionToClipboard(e); return }
    if (!writeSelectionToClipboard(e)) return
    // One undo step; the browser's own delete keeps its caret and block-merge behaviour.
    // (Where there is no such command — jsdom — the range is emptied by hand.)
    undoStack.checkpoint()
    if (!document.execCommand('delete')) {
      window.getSelection()?.getRangeAt(0).deleteContents()
      ensureBlock()
      syncPreHighlight()
    }
    scheduleChange()
  }

  function refElFromEvent(e: MouseEvent): HTMLAnchorElement | null {
    const target = e.target as HTMLElement | null
    return target?.closest?.('a.ref') as HTMLAnchorElement | null
  }

  function activateRef(refEl: HTMLElement, secondary: boolean): void {
    const href = refEl.dataset.ref
    if (!href) return
    const parsed = parseRef(href)
    if (parsed) hooks.onRefClick(parsed, { secondary })
  }

  function handleRefActivate(e: MouseEvent): void {
    const refEl = refElFromEvent(e)
    if (!refEl) return
    e.preventDefault()
    activateRef(refEl, e.ctrlKey || e.metaKey || e.button === 1)
  }

  // A rendered external link (`<a href>` with no `.ref` class). Chromium
  // does not activate an anchor inside a contenteditable on a plain click,
  // and there's no default middle-click-opens behavior there either — so
  // without this a link in a note is unreachable from the editing surface.
  function linkElFromEvent(e: MouseEvent): HTMLAnchorElement | null {
    const target = e.target as HTMLElement | null
    return (target?.closest?.('a[href]:not(.ref)') as HTMLAnchorElement | null) ?? null
  }

  // Ctrl/Cmd+click or middle-click opens the link in a new tab (its href is
  // already safeHref-gated at render + export). A plain click is left alone
  // so the caret can still be placed inside the link text to edit it.
  // `noopener,noreferrer` matches the anchor's own rel: `noopener` alone
  // still sends the Referer header, which in the https PWA build would leak
  // the app URL to the destination.
  function openExternalLink(linkEl: HTMLAnchorElement): void {
    window.open(linkEl.href, '_blank', 'noopener,noreferrer')
  }

  function handleExternalLinkActivate(e: MouseEvent): void {
    const linkEl = linkElFromEvent(e)
    if (!linkEl) return
    if (!(e.ctrlKey || e.metaKey || e.button === 1)) return
    e.preventDefault()
    openExternalLink(linkEl)
  }

  // A press on a ref chip or link in an editor that was not focused yet can
  // lose its click. Focusing the editor may reveal its toolbar (the follow-up
  // rows in styles.css show it only while focused), which moves the text
  // before the button is released; the release then lands on something else
  // and the browser clicks the common ancestor instead of the chip. So the
  // press is remembered, and a release that lands off the chip without the
  // pointer having moved is turned into the activation it was meant to be.
  const PRESS_SLOP_PX = 4
  let press: { el: HTMLElement; x: number; y: number; secondary: boolean; delivered: boolean } | null = null

  function onPressRelease(e: MouseEvent): void {
    document.removeEventListener('mouseup', onPressRelease, true)
    const p = press
    if (!p || e.button !== 0) return
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) { press = null; return }
    // The browser's own click, when it is going to be delivered, fires right after mouseup and sets `delivered`.
    setTimeout(() => {
      if (press === p && !p.delivered && p.el.isConnected) {
        if (p.el.classList.contains('ref')) activateRef(p.el, p.secondary)
        else if (p.secondary) openExternalLink(p.el as HTMLAnchorElement)
      }
      if (press === p) press = null
    }, 0)
  }

  function onPressStart(e: MouseEvent): void {
    document.removeEventListener('mouseup', onPressRelease, true)
    press = null
    if (e.button !== 0) return
    const el = refElFromEvent(e) ?? linkElFromEvent(e)
    if (!el) return
    press = { el, x: e.clientX, y: e.clientY, secondary: e.ctrlKey || e.metaKey, delivered: false }
    document.addEventListener('mouseup', onPressRelease, true)
  }

  function onClick(e: MouseEvent): void {
    // Only a click that really reached the pressed element counts as delivered: after a layout shift the click goes to a common ancestor.
    if (press && press.el.contains(e.target as Node)) press.delivered = true
    // Clicking anywhere in a collapsed code block (to read it or to place
    // the caret and edit) expands it for the rest of the session. The
    // hover ⌃ control re-collapses; a fresh file load re-auto-collapses.
    const collapsed = (e.target as HTMLElement).closest?.('pre[data-collapsed]') as HTMLElement | null
    if (collapsed && editorEl.contains(collapsed)) {
      expandPre(collapsed)
      if (cbActivePre === collapsed) { syncCbGlyphs(); positionCbControls() }
    }
    selectImageBlock((e.target as HTMLElement).closest?.('.tt-img') as HTMLElement | null)
    handleTaskBoxClick(e)
    handleRefActivate(e)
    handleExternalLinkActivate(e)
  }

  function onAuxClick(e: MouseEvent): void {
    if (e.button !== 1) return
    handleRefActivate(e)
    handleExternalLinkActivate(e)
  }

  // Middle-mousedown on a ref chip or an external link would otherwise
  // trigger the browser's autoscroll-pan cursor. (A ref chip has no real
  // `href`; an external link's new-tab open is handled on auxclick above.)
  function onMouseDownForRef(e: MouseEvent): void {
    onPressStart(e)
    if (e.button !== 1) return
    if (refElFromEvent(e) || linkElFromEvent(e)) e.preventDefault()
  }

  editorEl.addEventListener('beforeinput', onBeforeInput)
  editorEl.addEventListener('compositionstart', onCompositionStart)
  editorEl.addEventListener('compositionend', onCompositionEnd)
  editorEl.addEventListener('input', onInput)
  editorEl.addEventListener('keydown', onKeydown)
  editorEl.addEventListener('paste', onPaste)
  editorEl.addEventListener('dragover', onDragOver)
  editorEl.addEventListener('drop', onDrop)
  editorEl.addEventListener('copy', onCopy)
  editorEl.addEventListener('cut', onCut)
  // `selectionchange` only fires on `document`, never on an element — it is
  // served by the ONE shared dispatcher above (see onDocumentSelectionChange),
  // not by a listener per editor.
  editorEl.addEventListener('blur', onEditorBlur)
  editorEl.addEventListener('click', onClick)
  editorEl.addEventListener('auxclick', onAuxClick)
  editorEl.addEventListener('mousedown', onMouseDownForRef)

  // --- toolbar -----------------------------------------------------------

  function toolbarButton(glyph: string | Node, title: string, action: (btn: HTMLButtonElement) => void, extraClass?: string): HTMLButtonElement {
    const btn: HTMLButtonElement = el(
      'button',
      {
        class: extraClass ? `tt-btn tt-editor-btn ${extraClass}` : 'tt-btn tt-editor-btn',
        type: 'button',
        title,
        tabindex: '-1',
        onmousedown: (e: Event) => e.preventDefault(),
        onclick: () => {
          // `onmousedown` preventDefault keeps focus (and thus the live
          // selection) in the editor when a real pointer clicks a toolbar
          // button, so the `editorEl.focus()` below is a no-op there. But a
          // synthetic `.click()` (jsdom, and any programmatic caller) skips
          // mousedown, and jsdom's `focus()` COLLAPSES the current selection
          // on the focus transition — which breaks selection-driven actions
          // like `toggleBlockquote` or the link button. Snapshot the
          // selection first and restore it after focus when it still points
          // inside the editor.
          const sel = window.getSelection()
          const saved = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
          editorEl.focus()
          if (sel && saved && editorEl.contains(saved.commonAncestorContainer)) {
            sel.removeAllRanges()
            sel.addRange(saved)
          }
          action(btn)
        },
      },
      glyph
    )
    return btn
  }

  /** A hairline between button groups (text style | lists | headings | blocks and inserts); decorative, so it stays out of the accessibility tree. */
  function toolbarSeparator(): HTMLElement {
    return el('span', { class: 'tt-editor-toolbar-sep', 'aria-hidden': 'true' })
  }

  // The picker behind the image button. Kept in the DOM (hidden) so one input serves every click; its caret is remembered at click time because the dialog takes focus.
  const imageInput = el('input', { type: 'file', accept: IMAGE_ACCEPT, tabindex: '-1', 'aria-hidden': 'true' }) as HTMLInputElement
  imageInput.multiple = true
  imageInput.hidden = true
  let imageCaret: Range | null = null
  imageInput.addEventListener('change', () => {
    const files = Array.from(imageInput.files ?? [])
    imageInput.value = ''
    void addImages(files, imageCaret)
  })
  function openImagePicker(): void {
    if (editorsReadOnly) return
    imageCaret = rememberCaret()
    imageInput.click()
  }

  const toolbar = el(
    'div',
    { class: 'tt-editor-toolbar' },
    toolbarButton('B', t(locale, 'editor_bold_title'), () => exec('bold'), 'tt-editor-btn-bold'),
    toolbarButton('I', t(locale, 'editor_italic_title'), () => exec('italic'), 'tt-editor-btn-italic'),
    toolbarButton('U', t(locale, 'editor_underline_title'), () => exec('underline'), 'tt-editor-btn-underline'),
    toolbarButton('S', t(locale, 'editor_strike_title'), () => exec('strikeThrough'), 'tt-editor-btn-strike'),
    toolbarSeparator(),
    toolbarButton(icon('list'), t(locale, 'editor_ul_title'), () => insertList('ul')),
    toolbarButton(icon('olist'), t(locale, 'editor_ol_title'), () => insertList('ol')),
    toolbarButton(icon('checklist'), t(locale, 'editor_checklist_title'), () => makeTask()),
    toolbarSeparator(),
    toolbarButton('H1', t(locale, 'editor_h1_title'), () => formatBlockTag('h1')),
    toolbarButton('H2', t(locale, 'editor_h2_title'), () => formatBlockTag('h2')),
    toolbarButton('H3', t(locale, 'editor_h3_title'), () => formatBlockTag('h3')),
    toolbarButton(icon('paragraph'), t(locale, 'editor_paragraph_title'), () => formatBlockTag('p')),
    toolbarSeparator(),
    toolbarButton(icon('quote'), t(locale, 'editor_quote_title'), () => toggleBlockquote()),
    toolbarButton(icon('codeBlock'), t(locale, 'editor_codeblock_title'), () => toggleCodeBlock()),
    toolbarButton(icon('hr'), t(locale, 'editor_hr_title'), () => insertHr()),
    toolbarButton(icon('link'), t(locale, 'editor_link_title'), () => { void insertLink() }),
    toolbarButton(icon('image'), t(locale, 'editor_image_title'), () => openImagePicker()),
    toolbarButton(icon('clearFmt'), t(locale, 'editor_clear_format_title'), () => clearFormatting()),
    el('span', { class: 'tt-editor-toolbar-spacer' }),
    // Read-only safe: ui/readonly-lock.ts refuses every other toolbar button in a read-only tab
    // (the menu itself drops its Insert group there, so only Copy stays reachable).
    toolbarButton(icon('more'), t(locale, 'editor_more_title'), (btn) => openMoreMenu(btn), 'tt-editor-btn-readonly-safe')
  )

  const root = el('div', { class: 'tt-editor' }, toolbar, editorEl, imageInput)

  // --- code-block collapse + copy chrome --------------------------------
  // A bare <pre> stays a direct editor child (keeps htmlToMd and every
  // block-walking assumption untouched). "Collapsed" is a view-only
  // `data-collapsed` attribute; auto-applied on load to blocks over
  // CB_AUTO_COLLAPSE_OVER lines and freely toggled after that, but never
  // written to markdown — getMd() is byte-identical with or without it.
  // The copy / collapse buttons are ONE shared element floated over the
  // hovered block from the .tt-editor chrome, never inside the editable
  // surface.
  const cbCopyBtn = iconButton({
    class: 'tt-cb-btn',
    title: t(locale, 'editor_cb_copy'),
    icon: 'copy',
    bare: true,
    tabindex: '-1',
    onmousedown: (e: Event) => e.preventDefault(),
    onclick: onCbCopy,
  })
  const cbToggleBtn = iconButton({
    class: 'tt-cb-btn',
    title: t(locale, 'editor_cb_collapse'),
    icon: 'chevUp',
    bare: true,
    tabindex: '-1',
    onmousedown: (e: Event) => e.preventDefault(),
    onclick: onCbToggle,
  })
  const cbControls = el('div', { class: 'tt-cb-controls', contenteditable: 'false' }, cbCopyBtn, cbToggleBtn)
  cbControls.hidden = true
  root.appendChild(cbControls)

  let cbActivePre: HTMLElement | null = null
  let cbHideTimer: ReturnType<typeof setTimeout> | null = null
  let cbCopyResetTimer: ReturnType<typeof setTimeout> | null = null

  function preLineCount(pre: HTMLElement): number {
    return preLines(pre).length
  }

  /** Sets `data-lines` on every <pre> and auto-collapses the long ones.
   * `all` re-runs it over blocks already seen this session (setMd, a fresh
   * document); the default only touches blocks with no `data-lines` yet, so
   * a mid-session paste can't re-collapse a block the user just expanded. */
  function decorateCodeBlocks(all = false): void {
    editorEl.querySelectorAll<HTMLElement>('pre').forEach((pre) => {
      markPre(pre)
      if (!all && pre.dataset.lines !== undefined) return
      const n = preLineCount(pre)
      pre.dataset.lines = String(n)
      if (n > CB_AUTO_COLLAPSE_OVER) collapsePre(pre)
      else expandPre(pre)
    })
  }

  const presIn = (blocks: readonly HTMLElement[]): HTMLElement[] =>
    blocks.flatMap((b) => [...(b.matches('pre') ? [b] : []), ...Array.from(b.querySelectorAll<HTMLElement>('pre'))])

  /** An undo/redo put `replaced` where `removed` were. A snapshot holds no view state, so each restored
   * `<pre>` gets its line count again but is never auto-collapsed on its own account: the restored
   * blocks are matched to the removed code blocks from the end, and one is collapsed only if its match
   * was collapsed (and it is still long), and never when it holds the caret or selection end, which a
   * collapse would hide. Blocks outside the replaced range keep their nodes and so their state. */
  function decorateRestoredCodeBlocks(replaced: readonly HTMLElement[], removed: readonly HTMLElement[]): void {
    const wasCollapsed = presIn(removed).map((pre) => pre.hasAttribute('data-collapsed'))
    const sel = editorEl.ownerDocument.getSelection()
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    const holdsSelection = (pre: HTMLElement): boolean =>
      !!range && (pre.contains(range.startContainer) || pre.contains(range.endContainer))
    // Aligned from the end: the blocks a step adds or drops are usually the leading ones, and the
    // one nearest the unchanged tail is the one the user most likely meant to keep as it was.
    const shift = wasCollapsed.length - presIn(replaced).length
    presIn(replaced).forEach((pre, i) => {
      markPre(pre)
      const n = preLineCount(pre)
      pre.dataset.lines = String(n)
      if (wasCollapsed[i + shift] && n > CB_AUTO_COLLAPSE_OVER && !holdsSelection(pre)) collapsePre(pre)
      else expandPre(pre)
    })
  }

  function collapsePre(pre: HTMLElement): void {
    pre.setAttribute('data-collapsed', '')
    const hidden = Math.max(1, preLineCount(pre) - CB_PEEK_LINES)
    pre.dataset.moreLabel = t(locale, 'editor_cb_more', { n: String(hidden) })
  }

  function expandPre(pre: HTMLElement): void {
    pre.removeAttribute('data-collapsed')
  }

  // --- code-block syntax highlighting ----------------------------------
  // View-only, exactly like the collapse chrome: `mdToHtml` (core/markdown.ts)
  // emits `<pre>` bodies already wrapped in `hl-*` token spans, and
  // `preLines()` reads straight through them, so `getMd()` is byte-identical
  // with or without the spans. The one thing they'd break is editing —
  // typing inside re-tokenised DOM fights the caret — so the block the
  // caret is in is stripped back to a plain text node while it's being
  // edited and re-highlighted once the caret leaves.
  const HL_SEL = '.hl-kw, .hl-str, .hl-num, .hl-com'

  /** Turns off the browser's spell-check squiggle and touch-keyboard
   * autocorrect/autocapitalize for a `<pre>` — code is not prose. Plain
   * attributes, so `htmlToMd` / `preLines` ignore them and nothing reaches
   * storage. Idempotent; runs from every path that renders or mutates a
   * block (decorateCodeBlocks, syncPreHighlight). */
  function markPre(pre: HTMLElement): void {
    if (pre.getAttribute('spellcheck') === 'false') return
    pre.setAttribute('spellcheck', 'false')
    pre.setAttribute('autocorrect', 'off')
    pre.setAttribute('autocapitalize', 'off')
  }

  /** Strips a highlighted `<pre>` back to one plain text node (or a
   * caret-slot `<br>` when empty), keeping the caret's character offset
   * within the block. No-op when the block carries no token spans. */
  function stripPreHighlight(pre: HTMLElement): void {
    if (!pre.querySelector(HL_SEL)) return
    const doc = pre.ownerDocument
    const sel = doc.getSelection()
    const hasCaret =
      !!sel && sel.rangeCount > 0 && preOf(sel.getRangeAt(0).startContainer) === pre
    let offset = 0
    if (hasCaret) {
      const probe = doc.createRange()
      probe.selectNodeContents(pre)
      probe.setEnd(sel!.getRangeAt(0).startContainer, sel!.getRangeAt(0).startOffset)
      offset = probe.toString().length
    }
    const lines = preLines(pre)
    pre.replaceChildren(
      lines.length === 0 ? doc.createElement('br') : doc.createTextNode(lines.join('\n')),
    )
    if (hasCaret && sel) {
      const tn = pre.firstChild
      const r = doc.createRange()
      if (tn && tn.nodeType === Node.TEXT_NODE) {
        r.setStart(tn, Math.min(offset, tn.textContent!.length))
        r.collapse(true)
      } else {
        r.selectNodeContents(pre)
        r.collapse(true)
      }
      sel.removeAllRanges()
      sel.addRange(r)
    }
  }

  /** (Re)builds a `<pre>`'s token spans from its literal lines. Skips an
   * empty block (keeps its caret slot) and a no-op rewrite. The input to
   * highlightCode is text already in the DOM, re-escaped there — no
   * sanitisation concern.
   * codeql[js/xss] */
  function highlightPre(pre: HTMLElement): void {
    const lines = preLines(pre)
    if (lines.length === 0) return
    const html = highlightCode(lines.join('\n'))
    if (pre.innerHTML !== html) pre.innerHTML = html
  }

  /** Caret-in block → plain text; every other block → highlighted. Runs on
   * every `selectionchange`; a non-collapsed selection (a drag-select that
   * may span a block) is left entirely alone. */
  function syncPreHighlight(): void {
    const sel = editorEl.ownerDocument.getSelection()
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) return
    const caretPre = sel && sel.rangeCount > 0 ? preOf(sel.getRangeAt(0).startContainer) : null
    editorEl.querySelectorAll<HTMLElement>('pre').forEach((pre) => {
      markPre(pre)
      if (pre === caretPre) stripPreHighlight(pre)
      else highlightPre(pre)
    })
  }

  /** Focus left the editor entirely. `selectionchange` does not fire in that
   * case in every browser (a contenteditable keeps its selection while
   * blurred), so re-highlight every block unconditionally — none holds the
   * caret now. */
  function onEditorBlur(): void {
    undoStack.closeRun()
    selectImageBlock(null)
    editorEl.querySelectorAll<HTMLElement>('pre').forEach(highlightPre)
  }

  function syncCbGlyphs(): void {
    const collapsed = !!cbActivePre?.hasAttribute('data-collapsed')
    cbToggleBtn.replaceChildren(icon(collapsed ? 'chevDown' : 'chevUp'))
    cbToggleBtn.title = t(locale, collapsed ? 'editor_cb_expand' : 'editor_cb_collapse')
  }

  function positionCbControls(): void {
    if (!cbActivePre) return
    const pr = cbActivePre.getBoundingClientRect()
    const rr = root.getBoundingClientRect()
    cbControls.style.top = `${pr.top - rr.top + 4}px`
    cbControls.style.left = `${pr.right - rr.left - cbControls.offsetWidth - 6}px`
  }

  function showCbControls(pre: HTMLElement): void {
    if (cbHideTimer) { clearTimeout(cbHideTimer); cbHideTimer = null }
    cbActivePre = pre
    syncCbGlyphs()
    cbControls.hidden = false
    positionCbControls()
  }

  function hideCbControlsNow(): void {
    if (cbHideTimer) { clearTimeout(cbHideTimer); cbHideTimer = null }
    cbControls.hidden = true
    cbActivePre = null
  }

  function hideCbControlsSoon(): void {
    if (cbHideTimer) clearTimeout(cbHideTimer)
    cbHideTimer = setTimeout(hideCbControlsNow, 140)
  }

  function onCbMouseOver(e: MouseEvent): void {
    const pre = (e.target as HTMLElement).closest?.('pre') as HTMLElement | null
    if (pre && editorEl.contains(pre)) showCbControls(pre)
    else hideCbControlsSoon()
  }

  function onCbCopy(): void {
    if (!cbActivePre) return
    copyText(preLines(cbActivePre).join('\n'))
    cbCopyBtn.replaceChildren(icon('check'))
    cbCopyBtn.title = t(locale, 'editor_cb_copied')
    if (cbCopyResetTimer) clearTimeout(cbCopyResetTimer)
    cbCopyResetTimer = setTimeout(() => {
      cbCopyBtn.replaceChildren(icon('copy'))
      cbCopyBtn.title = t(locale, 'editor_cb_copy')
    }, 900)
  }

  function onCbToggle(): void {
    if (!cbActivePre) return
    if (cbActivePre.hasAttribute('data-collapsed')) expandPre(cbActivePre)
    else collapsePre(cbActivePre)
    syncCbGlyphs()
    positionCbControls()
  }

  editorEl.addEventListener('mouseover', onCbMouseOver)
  editorEl.addEventListener('mouseleave', hideCbControlsSoon)
  // Passive: `scroll` is one of the event types a non-passive listener makes
  // the browser wait on before it can commit the scroll. This handler only
  // hides a floating overlay and never calls preventDefault (which is not
  // even meaningful on `scroll`), so declaring that up front lets scrolling a
  // long note stay on the fast path. The matching removeEventListener needs no
  // option: removal matches on type, listener and capture, not passivity.
  editorEl.addEventListener('scroll', hideCbControlsNow, { passive: true })
  cbControls.addEventListener('mouseenter', () => {
    if (cbHideTimer) { clearTimeout(cbHideTimer); cbHideTimer = null }
  })
  cbControls.addEventListener('mouseleave', hideCbControlsSoon)

  // --- image blocks ----------------------------------------------------
  // mdToHtml renders an image line as an empty `.tt-img` block carrying its
  // id and alt (core/markdown.ts); the pixels are filled in here, from the
  // host, so a markdown load never waits on decoding. The `<img>` is display
  // only: htmlToMd reads the block's attributes, never its children.
  let destroyed = false

  function markImageMissing(block: HTMLElement): void {
    block.classList.add('tt-img-missing')
    block.textContent = t(locale, 'img_missing')
  }

  /** Fills every empty image block with its picture. Blocks already filled or marked missing are skipped. */
  function hydrateImages(): void {
    editorEl.querySelectorAll<HTMLElement>('.tt-img').forEach((block) => {
      if (block.firstChild || block.dataset.imgLoading) return
      const id = block.dataset.imgId ?? ''
      const host = hooks.images
      if (!host) { markImageMissing(block); return }
      const meta = host.getMeta(id)
      // Claim the block now so a second pass (another setMd, a paste) does not start a second load for it.
      block.dataset.imgLoading = '1'
      void host.getDataUri(id).then((uri) => {
        delete block.dataset.imgLoading
        // The block was replaced (a later setMd), or the editor torn down, while the bytes were loading.
        if (destroyed || !editorEl.contains(block) || block.firstChild) return
        if (!uri) { markImageMissing(block); return }
        const img = document.createElement('img')
        img.src = uri
        img.alt = block.dataset.alt ?? ''
        img.draggable = false
        if (meta) { img.width = meta.w; img.height = meta.h }
        block.appendChild(img)
      })
    })
  }

  function selectImageBlock(block: HTMLElement | null): void {
    editorEl.querySelectorAll('.tt-img.is-selected').forEach((b) => { if (b !== block) b.classList.remove('is-selected') })
    if (block && editorEl.contains(block)) block.classList.add('is-selected')
  }

  /** Deletes the selected image block, if any. Returns whether it did (the caller then swallows the key). */
  function removeSelectedImage(): boolean {
    const block = editorEl.querySelector<HTMLElement>('.tt-img.is-selected')
    if (!block) return false
    // One undo step (Ctrl+Z brings the picture back), through the browser's own delete command. Without that
    // command (or if it leaves the block), drop the node directly.
    undoStack.checkpoint()
    const sel = window.getSelection()
    if (sel) {
      const range = document.createRange()
      range.selectNode(block)
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('delete')
    }
    if (editorEl.contains(block)) block.remove()
    // An editor with no block left has nowhere to put the caret.
    if (!editorEl.firstChild) editorEl.innerHTML = '<div><br></div>'
    scheduleChange()
    return true
  }

  function getMd(): string {
    return htmlToMd(editorEl)
  }

  function setMd(md: string): void {
    // A programmatic load can land within the debounce window of a prior
    // keystroke; without cancelling, the stale timer would fire onChange
    // against the newly-loaded document and falsely mark it dirty. Cancel,
    // not flush — unlike destroy(), the pending change here belongs to
    // content that is being replaced outright.
    cancelChange()
    // A new document: older steps would restore a note that is no longer here (and lose the newer text).
    undoStack.clear()
    editorEl.innerHTML = renderMd(md)
    decorateCodeBlocks(true)
    // Paint the freshly-loaded blocks now. This used to happen by accident:
    // with a `selectionchange` listener per editor, the very next caret move
    // anywhere on the page ran every editor's pass, so a newly-mounted one got
    // highlighted whether or not it had the caret. The shared dispatcher only
    // visits the editor that owns the caret, so an editor that never receives
    // it (any pane the user isn't in) has to paint itself. `syncPreHighlight`
    // rather than a blanket highlight because setMd() can also run while this
    // editor *does* hold the caret — it leaves the caret's own block as plain
    // text, which is what keeps the caret placeable inside it.
    syncPreHighlight()
    hydrateImages()
  }

  function replaceMd(md: string, caretTarget?: (root: HTMLElement) => Node | null): void {
    if (editorsReadOnly) return
    // One step: the checkpoint stores the note as it is now, and every DOM
    // change below — the swap and the settle passes after it — lands inside
    // that same open step (presentation-only work nets out of the entry).
    // The stack is kept, not cleared: this is an edit of the same note, so
    // the steps before it must stay reachable.
    undoStack.checkpoint()
    editorEl.innerHTML = renderMd(md)
    // The same settle passes setMd() runs (see its comments), plus the chip
    // labels an undo restore refreshes too.
    decorateCodeBlocks(true)
    syncPreHighlight()
    hydrateImages()
    refreshRefLabels()
    scheduleChange()
    editorEl.focus()
    const target = caretTarget?.(editorEl) ?? null
    if (target) {
      placeCaretAtStart(target)
      const scrollEl = target instanceof Element ? target : target.parentElement
      scrollEl?.scrollIntoView({ block: 'center' })
    } else {
      const last = editorEl.lastElementChild ?? editorEl
      const sel = window.getSelection()
      if (sel) {
        const r = document.createRange()
        r.selectNodeContents(last)
        r.collapse(false)
        sel.removeAllRanges()
        sel.addRange(r)
      }
      // A long note's end can sit below the fold, where the new content is. jsdom has no scrollIntoView.
      last.scrollIntoView?.({ block: 'end' })
    }
  }

  function refreshRefLabels(): void {
    const resolve = hooks.resolveRefLabel
    if (!resolve) return
    editorEl.querySelectorAll<HTMLAnchorElement>('a.ref[data-ref]').forEach((chip) => {
      const target = parseRef(chip.dataset.ref ?? '')
      if (!target) return
      const resolved = resolve(target)
      if (resolved === null) {
        // The mentioned item was just deleted elsewhere. The store's own
        // markdown already got flattened to a plain `~Title~` marker (see
        // core/refs.ts's unlinkRefsInTeam) the moment that delete ran, but
        // *this* editor's live DOM is never reparsed from it — only a fresh
        // setMd() would show that, and nothing here triggers one (that would
        // blow away whatever the user is doing in this editor right now).
        // Mirror the same flatten directly on the chip instead of leaving it
        // a dead, still-clickable link: swap it for the exact span
        // mdToHtml's own single-tilde marker produces (markdown.ts's
        // applyMarks/`tt-unlinked-ref`). `data-ref` is kept on the span —
        // mdToHtml never writes that attribute there, so it changes nothing
        // about how the note serializes/reparses — purely so the relink pass
        // below can find its way back to a live chip if a delete's undo (or
        // any other change) makes the id resolvable again; without it, an
        // undo would restore the document but leave this DOM stuck flattened
        // forever, since nothing else ever revisits a plain span.
        const span = document.createElement('span')
        span.className = 'tt-unlinked-ref'
        span.dataset.ref = chip.dataset.ref!
        span.textContent = chip.textContent!.replace(/^@/, '')
        chip.replaceWith(span)
        return
      }
      const label = `@${resolved.label}`
      if (chip.textContent !== label) chip.textContent = label
      // The path (where the target sits) can change on a rename or move even when the label does not.
      const tip = refTooltip(resolved, t(locale, 'editor_ref_hint'))
      if (chip.title !== tip) chip.title = tip
    })
    // Reverse of the above: a span this same function flattened earlier,
    // whose target is resolvable again (the delete that caused it was just
    // undone), gets relinked back into a real chip. Only spans carrying
    // `data-ref` are ours to touch — a genuine, permanently-unlinked marker
    // (or literal `~text~` the user typed) never has one and is left alone.
    editorEl.querySelectorAll<HTMLElement>('span.tt-unlinked-ref[data-ref]').forEach((span) => {
      const target = parseRef(span.dataset.ref ?? '')
      if (!target) return
      const resolved = resolve(target)
      if (resolved === null) return
      span.replaceWith(createRefChip(span.dataset.ref!, resolved.label, refTooltip(resolved, t(locale, 'editor_ref_hint'))))
    })
  }

  function focus(): void {
    editorEl.focus()
  }

  function destroy(): void {
    destroyed = true
    unregisterEditor(registryEntry)
    // Flush, don't drop — see flushChange(). Runs before the listeners come
    // off so ordering matches a normal debounce firing.
    flushChange()
    closeMoreMenu()
    pendingLinkModal?.close()
    undoStack.destroy()
    unregisterUndo(editorEl)
    editorEl.removeEventListener('beforeinput', onBeforeInput)
    editorEl.removeEventListener('compositionstart', onCompositionStart)
    editorEl.removeEventListener('compositionend', onCompositionEnd)
    editorEl.removeEventListener('input', onInput)
    editorEl.removeEventListener('keydown', onKeydown)
    editorEl.removeEventListener('paste', onPaste)
    editorEl.removeEventListener('dragover', onDragOver)
    editorEl.removeEventListener('drop', onDrop)
    editorEl.removeEventListener('copy', onCopy)
    editorEl.removeEventListener('cut', onCut)
    editorEl.removeEventListener('blur', onEditorBlur)
    editorEl.removeEventListener('click', onClick)
    editorEl.removeEventListener('auxclick', onAuxClick)
    editorEl.removeEventListener('mousedown', onMouseDownForRef)
    document.removeEventListener('mouseup', onPressRelease, true)
    editorEl.removeEventListener('mouseover', onCbMouseOver)
    editorEl.removeEventListener('mouseleave', hideCbControlsSoon)
    editorEl.removeEventListener('scroll', hideCbControlsNow)
    if (cbHideTimer) clearTimeout(cbHideTimer)
    if (cbCopyResetTimer) clearTimeout(cbCopyResetTimer)
  }

  const registryEntry: EditorRegistryEntry = {
    flush: flushChange,
    root: editorEl,
    syncHighlight: syncPreHighlight,
    noteSelectionChange: () => undoStack.noteSelectionChange(),
  }
  registerEditor(registryEntry)

  return { root, getMd, setMd, replaceMd, refreshRefLabels, focus, destroy }
}

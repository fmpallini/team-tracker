// src/ui/app-hotkeys.ts — the pure routing half of main.ts's document-level
// keydown handler. main.ts wires the *effects* (save, open palette, drive the
// pane manager, switch team); this decides, from the event plus the two facts
// the decision depends on, WHICH of those effects a key maps to — or null to
// leave the key to the browser.
//
// Extracted so the routing table is unit-testable: main.ts is wiring-only and
// has no test, and the inline handler grew ~15 branches (layout chords,
// F-keys, Alt+Arrow layout vs Alt+Shift+Arrow history, Alt+bracket day-nav,
// Alt+digit team switch) whose only coverage was a couple of e2e smoke
// checks. ui/hotkeys.ts already split out the reusable predicates the same
// way (matchKey/matchDigit/comboHotkeyAllowed/navHotkeyAllowed); this is the
// app-specific table that composes them.
import { comboHotkeyAllowed, navHotkeyAllowed, outsideFieldsAndModals, inEditableField, matchKey, matchDigit } from './hotkeys'

export type AppHotkeyAction =
  | { type: 'palette' }
  | { type: 'closeFile' }
  /** Ctrl+P → print the focused pane (claimed even with a modal open; the caller decides whether it prints). */
  | { type: 'print' }
  /** Ctrl+Z outside a field, while a delete or move can still be taken back. */
  | { type: 'undoDelete' }
  /** F1 → open Help, or close it when it is already open (the caller knows which). */
  | { type: 'help' }
  /** F2..F8 → pane module index 0..6. */
  | { type: 'paneModule'; index: number }
  /** Alt+Shift+Left / Alt+Shift+Right → step the focused pane's history. */
  | { type: 'historyStep'; dir: -1 | 1 }
  /** Alt+Shift+Up → jump the focused pane's history to its latest entry. */
  | { type: 'historyLatest' }
  /**
   * Alt+[ / Alt+] / Alt+T step by one calendar day (or to today); Alt+, /
   * Alt+. (`*WithContent`) skip straight to the prev/next day that actually
   * has a note. All only when the focused pane is showing a daily note.
   *
   * `,` / `.` rather than Alt+Shift+[ / ]: a shifted bracket produces
   * `{` / `}` for `e.key`, and the physical `]` key is `code` "Backslash"
   * (not "BracketRight") on a Brazilian ABNT2 keyboard, so neither the
   * character nor the code match reliably. Comma/period are unshifted with a
   * stable `e.code` on every layout.
   */
  | { type: 'dayNav'; to: 'prev' | 'next' | 'today' | 'prevWithContent' | 'nextWithContent' }
  /**
   * Alt+C → show/hide the focused pane's side column: the calendar on daily notes, the notes list on person or team
   * notes (only while the focused pane shows one of them; see ui/side-column.ts).
   */
  | { type: 'toggleSideColumn' }
  /** Alt+Left / Alt+Right → focus pane 0 / pane 1. */
  | { type: 'selectPane'; index: 0 | 1 }
  /** Alt+Up → toggle single/dual pane. */
  | { type: 'toggleSplit' }
  /** Alt+Down → swap the two panes' sides. */
  | { type: 'swapPanes' }
  /** Alt+N → add an item to whatever module the focused pane shows. */
  | { type: 'newItem' }
  /** Alt+O → start a new 1:1 in the person's notes the focused pane shows. */
  | { type: 'newOneOnOne' }
  /** Alt+1..9 → switch to team index 0..8 (only when that team exists). */
  | { type: 'selectTeam'; index: number }

/** F1 is Help; the pane modules take the next keys in pane-menu order, so the first is F2 and the last F8. */
export const MODULE_FKEY_FIRST = 2
export const MODULE_FKEY_COUNT = 7

export interface AppHotkeyContext {
  /** `store.doc.teams.length` — bounds Alt+1..9. */
  teamCount: number
  /** Whether the currently focused pane is showing a daily note — gates Alt+[ / Alt+] / Alt+T. */
  focusedPaneShowsDailyNote: boolean
  /** Whether the focused pane shows a module with a side column (daily, person or team notes) — gates Alt+C. */
  focusedPaneHasSideColumn: boolean
  /** Whether the currently focused pane is showing a person's notes — gates Alt+O. */
  focusedPaneShowsPerson: boolean
  /** ui/undo-toast.ts's isUndoOfferLive() — gates Ctrl+Z, which otherwise stays the browser's. */
  undoOfferLive: boolean
}

/**
 * Ctrl/Cmd+S. The app has no manual save (the browser holds the live copy and the file is written at open, close and
 * on a timer), but the chord must still be swallowed, even inside an editor field or with a modal open, or the
 * browser's own "save page" dialog appears over the app. No allow-check, and not an action: the caller just preventDefaults.
 */
export function isBrowserSaveChord(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchKey(e, 's')
}

/**
 * Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y outside a field. A field and the
 * editor keep their own undo, and a live delete undo is an action of its own;
 * anywhere else the chord would run the browser's page-level undo, which acts
 * on something the user cannot see, so the caller swallows it.
 */
export function isBrowserUndoChord(e: KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || inEditableField(e)) return false
  return matchKey(e, 'z') || (!e.shiftKey && matchKey(e, 'y'))
}

/**
 * Resolve a document keydown to the app action it triggers, or null to let
 * the browser keep the key. A non-null result always means "consume the
 * event": every branch here mirrors one that called `e.preventDefault()`
 * before acting, so the caller preventDefault()s unconditionally on a hit.
 *
 * `comboHotkeyAllowed` / `navHotkeyAllowed` read live DOM + modal state and
 * are consulted at exactly the points the inline handler consulted them —
 * when they say no, the key falls through to the browser (no action, no
 * preventDefault), same as before.
 *
 * The modeless-card dismissal (`dismissModelessModals()`) that several of
 * these branches ran *after* preventDefault stays in the caller: it is an
 * effect, not part of the routing decision, and whether a branch performs it
 * is preserved there.
 */
export function resolveAppHotkey(e: KeyboardEvent, ctx: AppHotkeyContext): AppHotkeyAction | null {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && matchKey(e, 'k')) {
    return comboHotkeyAllowed(e) ? { type: 'palette' } : null
  }

  // Ctrl+Alt+L (not plain Ctrl+L, reserved by browser chrome; not
  // Ctrl+Shift+L, a common password-manager binding).
  if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && matchKey(e, 'l')) {
    return comboHotkeyAllowed(e) ? { type: 'closeFile' } : null
  }

  // Ctrl+P prints the focused pane. Claimed everywhere, like Ctrl+S: the
  // browser's own print of the whole app shell is never what anyone wants
  // (the app has no print stylesheet), so even under a blocking modal the
  // chord is swallowed and the caller simply does nothing.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchKey(e, 'p')) return { type: 'print' }

  if (ctx.undoOfferLive && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchKey(e, 'z')) {
    return outsideFieldsAndModals(e) ? { type: 'undoDelete' } : null
  }

  const fKeyMatch = /^F(\d)$/.exec(e.key)
  const fKey = fKeyMatch ? Number(fKeyMatch[1]) : 0
  if (fKey >= 1 && fKey < MODULE_FKEY_FIRST + MODULE_FKEY_COUNT) {
    // Bare F-keys only: Alt+F4, Shift+F5 and the like are the OS's and the browser's.
    if (e.altKey || e.shiftKey) return null
    // F1 is claimed even with a modal open, so Help can close itself and the
    // browser's own help page never opens over the app; the caller decides
    // whether it opens, closes or does nothing.
    if (fKey === 1) return e.ctrlKey || e.metaKey ? null : { type: 'help' }
    // navHotkeyAllowed, not hotkeyAllowed: must still fire while editing, or
    // F5/F6/F7 fall through to the browser's refresh / address-bar / caret
    // browsing default.
    if (!navHotkeyAllowed(e)) return null
    return { type: 'paneModule', index: fKey - MODULE_FKEY_FIRST }
  }

  if (!e.altKey) return null
  // Every Alt branch below needs the caret reachable while typing in a
  // rich-text field, and none inserts a character — checked once here since
  // it doesn't vary by branch.
  if (!navHotkeyAllowed(e)) return null

  if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    return { type: 'historyStep', dir: e.key === 'ArrowLeft' ? -1 : 1 }
  }
  if (e.shiftKey && e.key === 'ArrowUp') return { type: 'historyLatest' }
  if (e.shiftKey) return null
  if (matchKey(e, 'n')) return { type: 'newItem' }
  // Elsewhere Alt+O is left to the browser, like the day-nav keys off a daily note.
  if (matchKey(e, 'o')) return ctx.focusedPaneShowsPerson ? { type: 'newOneOnOne' } : null

  // Alt+[ / Alt+] / Alt+T: daily-notes day nav. Match the physical key as
  // well as the produced character, for layouts where '['/']' sit behind
  // AltGr/dead keys (or Dvorak's 't'). Only acts when the focused pane is
  // currently showing a daily note; otherwise the key is left alone.
  const dayPrev = e.key === '[' || e.code === 'BracketLeft'
  const dayNext = e.key === ']' || e.code === 'BracketRight'
  const dayToday = matchKey(e, 't')
  if (dayPrev || dayNext || dayToday) {
    if (!ctx.focusedPaneShowsDailyNote) return null
    return { type: 'dayNav', to: dayPrev ? 'prev' : dayNext ? 'next' : 'today' }
  }

  // Alt+, / Alt+. — jump to the prev/next day that has a note (skip empties).
  const dayPrevContent = e.key === ',' || e.code === 'Comma'
  const dayNextContent = e.key === '.' || e.code === 'Period'
  if (dayPrevContent || dayNextContent) {
    if (!ctx.focusedPaneShowsDailyNote) return null
    return { type: 'dayNav', to: dayPrevContent ? 'prevWithContent' : 'nextWithContent' }
  }

  if (matchKey(e, 'c')) return ctx.focusedPaneHasSideColumn ? { type: 'toggleSideColumn' } : null

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    return { type: 'selectPane', index: e.key === 'ArrowLeft' ? 0 : 1 }
  }
  if (e.key === 'ArrowUp') return { type: 'toggleSplit' }
  if (e.key === 'ArrowDown') return { type: 'swapPanes' }

  for (let n = 1; n <= 9; n++) {
    // matchDigit, not Number(e.key): AZERTY's top row types symbols unless
    // Shift is held, so e.key is '&'/'é'/… where a digit is expected —
    // e.code stays 'Digit<n>'.
    if (!matchDigit(e, n)) continue
    // Digit with no matching team: the inline handler returned WITHOUT
    // preventDefault, i.e. the key was left to the browser. Same here.
    if (n > ctx.teamCount) return null
    return { type: 'selectTeam', index: n - 1 }
  }
  return null
}

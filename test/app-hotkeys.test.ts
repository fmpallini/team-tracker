import { resolveAppHotkey, isBrowserSaveChord, isBrowserUndoChord, type AppHotkeyAction, type AppHotkeyContext } from '../src/ui/app-hotkeys'

const CTX: AppHotkeyContext = { teamCount: 3, focusedPaneShowsDailyNote: false, focusedPaneHasSideColumn: false, focusedPaneShowsPerson: false, undoOfferLive: false }
const ctx = (over: Partial<AppHotkeyContext> = {}): AppHotkeyContext => ({ ...CTX, ...over })

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', init)
}
const resolve = (init: KeyboardEventInit, over?: Partial<AppHotkeyContext>): AppHotkeyAction | null =>
  resolveAppHotkey(key(init), ctx(over))

afterEach(() => {
  document.body.innerHTML = ''
})

describe('global Ctrl chords', () => {
  test('Ctrl+S is no app action any more (there is no manual save)', () => {
    expect(resolve({ key: 's', code: 'KeyS', ctrlKey: true })).toBeNull()
    expect(resolve({ key: 's', code: 'KeyS', metaKey: true })).toBeNull()
  })

  test('but it is still recognised as the browser save-page chord, so the caller can swallow it, even with a modal open', () => {
    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(isBrowserSaveChord(key({ key: 's', code: 'KeyS', ctrlKey: true }))).toBe(true)
    expect(isBrowserSaveChord(key({ key: 's', code: 'KeyS', metaKey: true }))).toBe(true)
    // by physical key on a layout where e.key is not "s"
    expect(isBrowserSaveChord(key({ key: 'ß', code: 'KeyS', ctrlKey: true }))).toBe(true)
  })

  test('plain S, Ctrl+Shift+S and Ctrl+Alt+S are not the save chord', () => {
    expect(isBrowserSaveChord(key({ key: 's', code: 'KeyS' }))).toBe(false)
    expect(isBrowserSaveChord(key({ key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(isBrowserSaveChord(key({ key: 's', code: 'KeyS', ctrlKey: true, altKey: true }))).toBe(false)
  })

  test('Ctrl+Shift+K → palette, unless a blocking modal is open', () => {
    expect(resolve({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true })).toEqual({ type: 'palette' })

    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(resolve({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBeNull()
  })

  test('a modeless card modal does NOT block Ctrl+Shift+K', () => {
    document.body.innerHTML = '<div class="tt-modal-overlay tt-modal-modeless"></div>'
    expect(resolve({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true })).toEqual({ type: 'palette' })
  })

  test('Ctrl+Alt+L → closeFile; Ctrl+Shift+L and plain Ctrl+L do not', () => {
    expect(resolve({ key: 'l', code: 'KeyL', ctrlKey: true, altKey: true })).toEqual({ type: 'closeFile' })
    expect(resolve({ key: 'l', code: 'KeyL', ctrlKey: true, shiftKey: true })).toBeNull()
    expect(resolve({ key: 'l', code: 'KeyL', ctrlKey: true })).toBeNull()
  })

  test('Ctrl+Alt+L is blocked by a blocking modal', () => {
    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(resolve({ key: 'l', code: 'KeyL', ctrlKey: true, altKey: true })).toBeNull()
  })

  test('Ctrl+P / Cmd+P → print, claimed even under a blocking modal; Ctrl+Shift+P and Ctrl+Alt+P are not', () => {
    expect(resolve({ key: 'p', code: 'KeyP', ctrlKey: true })).toEqual({ type: 'print' })
    expect(resolve({ key: 'p', code: 'KeyP', metaKey: true })).toEqual({ type: 'print' })
    expect(resolve({ key: 'p', code: 'KeyP', ctrlKey: true, shiftKey: true })).toBeNull()
    expect(resolve({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true })).toBeNull()
    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(resolve({ key: 'p', code: 'KeyP', ctrlKey: true })).toEqual({ type: 'print' })
  })
})

describe('Ctrl+Alt+F (retired favorites hotkey)', () => {
  test('is no longer claimed', () => {
    expect(resolve({ key: 'f', code: 'KeyF', ctrlKey: true, altKey: true })).toBeNull()
    expect(resolve({ key: 'f', code: 'KeyF', metaKey: true, altKey: true })).toBeNull()
  })

  test('Ctrl+Shift+F (search all teams), plain Ctrl+F and Alt+F are not claimed either', () => {
    expect(resolve({ key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true })).toBeNull()
    expect(resolve({ key: 'f', code: 'KeyF', ctrlKey: true })).toBeNull()
    expect(resolve({ key: 'f', code: 'KeyF', altKey: true })).toBeNull()
  })
})

describe('F1 → Help', () => {
  test('a bare F1 is Help', () => {
    expect(resolve({ key: 'F1' })).toEqual({ type: 'help' })
  })

  test('it is claimed behind a modal too, so Help can close itself and the browser\'s own help never opens', () => {
    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(resolve({ key: 'F1' })).toEqual({ type: 'help' })
  })

  test('with a modifier it is left alone', () => {
    expect(resolve({ key: 'F1', altKey: true })).toBeNull()
    expect(resolve({ key: 'F1', shiftKey: true })).toBeNull()
    expect(resolve({ key: 'F1', ctrlKey: true })).toBeNull()
    expect(resolve({ key: 'F1', metaKey: true })).toBeNull()
  })
})

describe('F2..F8 → pane module jump', () => {
  test.each([
    ['F2', 0],
    ['F3', 1],
    ['F8', 6],
  ])('%s → paneModule %i', (k, index) => {
    expect(resolve({ key: k })).toEqual({ type: 'paneModule', index })
  })

  test('F9 and above are not claimed', () => {
    expect(resolve({ key: 'F9' })).toBeNull()
    expect(resolve({ key: 'F11' })).toBeNull()
  })

  test('F-keys fire even with focus in an editor field (navHotkeyAllowed), but not behind a blocking modal', () => {
    // jsdom: navHotkeyAllowed only consults ctrl/meta + blocking modal, not
    // the focused element — the "still fires while editing" property.
    expect(resolve({ key: 'F4' })).toEqual({ type: 'paneModule', index: 2 })
    document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
    expect(resolve({ key: 'F4' })).toBeNull()
  })
})

describe('Alt+Arrow — pane layout', () => {
  test('Alt+Left / Alt+Right select a pane', () => {
    expect(resolve({ key: 'ArrowLeft', altKey: true })).toEqual({ type: 'selectPane', index: 0 })
    expect(resolve({ key: 'ArrowRight', altKey: true })).toEqual({ type: 'selectPane', index: 1 })
  })

  test('Alt+Up toggles split, Alt+Down swaps sides', () => {
    expect(resolve({ key: 'ArrowUp', altKey: true })).toEqual({ type: 'toggleSplit' })
    expect(resolve({ key: 'ArrowDown', altKey: true })).toEqual({ type: 'swapPanes' })
  })

  test('without Alt, arrows are not claimed', () => {
    expect(resolve({ key: 'ArrowLeft' })).toBeNull()
    expect(resolve({ key: 'ArrowUp' })).toBeNull()
  })

  test('Ctrl+Alt+Arrow is not claimed (navHotkeyAllowed rejects ctrl)', () => {
    expect(resolve({ key: 'ArrowLeft', altKey: true, ctrlKey: true })).toBeNull()
  })
})

describe('Alt+Shift+Arrow — pane history', () => {
  test('Alt+Shift+Left / Right step history', () => {
    expect(resolve({ key: 'ArrowLeft', altKey: true, shiftKey: true })).toEqual({ type: 'historyStep', dir: -1 })
    expect(resolve({ key: 'ArrowRight', altKey: true, shiftKey: true })).toEqual({ type: 'historyStep', dir: 1 })
  })

  test('Alt+Shift+Up jumps history to latest', () => {
    expect(resolve({ key: 'ArrowUp', altKey: true, shiftKey: true })).toEqual({ type: 'historyLatest' })
  })

  test('Alt+Shift+Down is not a history action (falls through, unclaimed)', () => {
    expect(resolve({ key: 'ArrowDown', altKey: true, shiftKey: true })).toBeNull()
  })
})

describe('Alt+[ / Alt+] / Alt+T — daily-note day nav', () => {
  test('claimed only when the focused pane shows a daily note', () => {
    expect(resolve({ key: '[', code: 'BracketLeft', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'prev' })
    expect(resolve({ key: ']', code: 'BracketRight', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'next' })
    expect(resolve({ key: 't', code: 'KeyT', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'today' })
  })

  test('left alone when the focused pane is not a daily note', () => {
    expect(resolve({ key: '[', code: 'BracketLeft', altKey: true }, { focusedPaneShowsDailyNote: false })).toBeNull()
    expect(resolve({ key: 't', code: 'KeyT', altKey: true }, { focusedPaneShowsDailyNote: false })).toBeNull()
  })

  test('matches the physical key when e.key is a dead/AltGr char', () => {
    expect(resolve({ key: 'Dead', code: 'BracketRight', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'next' })
  })

  test('Alt+Shift+T is not day-nav (shift already handled/rejected above)', () => {
    expect(resolve({ key: 't', code: 'KeyT', altKey: true, shiftKey: true }, { focusedPaneShowsDailyNote: true })).toBeNull()
  })
})

describe('Alt+C — show/hide the focused pane\'s side column (the calendar, the notes list)', () => {
  test('Alt+C toggles the side column when the focused pane has one, and does nothing otherwise', () => {
    expect(resolve({ key: 'c', code: 'KeyC', altKey: true }, { focusedPaneHasSideColumn: true })).toEqual({ type: 'toggleSideColumn' })
    expect(resolve({ key: 'c', code: 'KeyC', altKey: true }, { focusedPaneHasSideColumn: false })).toBeNull()
  })

  test('a daily note alone no longer gates it: the side-column flag does', () => {
    expect(resolve({ key: 'c', code: 'KeyC', altKey: true }, { focusedPaneShowsDailyNote: true, focusedPaneHasSideColumn: false })).toBeNull()
  })
})

describe('Alt+, / Alt+. — jump to prev/next day that has a note', () => {
  test('claimed only when the focused pane shows a daily note', () => {
    expect(resolve({ key: ',', code: 'Comma', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'prevWithContent' })
    expect(resolve({ key: '.', code: 'Period', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'nextWithContent' })
  })

  test('left alone when the focused pane is not a daily note', () => {
    expect(resolve({ key: ',', code: 'Comma', altKey: true }, { focusedPaneShowsDailyNote: false })).toBeNull()
    expect(resolve({ key: '.', code: 'Period', altKey: true }, { focusedPaneShowsDailyNote: false })).toBeNull()
  })

  test('matches the physical key when e.key is a shifted char (< / >)', () => {
    expect(resolve({ key: '<', code: 'Comma', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'prevWithContent' })
    expect(resolve({ key: '>', code: 'Period', altKey: true }, { focusedPaneShowsDailyNote: true }))
      .toEqual({ type: 'dayNav', to: 'nextWithContent' })
  })

  test('Alt+Shift+[ / Alt+Shift+] no longer route anywhere (the ABNT2 bug)', () => {
    // '}' from a shifted bracket, physical `]` reports code "Backslash" on ABNT2
    expect(resolve({ key: '}', code: 'Backslash', altKey: true, shiftKey: true }, { focusedPaneShowsDailyNote: true })).toBeNull()
    expect(resolve({ key: '{', code: 'BracketRight', altKey: true, shiftKey: true }, { focusedPaneShowsDailyNote: true })).toBeNull()
  })
})

describe('Alt+1..9 — team switch', () => {
  test('switches to the team at that index when it exists', () => {
    expect(resolve({ key: '1', code: 'Digit1', altKey: true })).toEqual({ type: 'selectTeam', index: 0 })
    expect(resolve({ key: '3', code: 'Digit3', altKey: true })).toEqual({ type: 'selectTeam', index: 2 })
  })

  test('digit past the last team is left to the browser (not claimed)', () => {
    expect(resolve({ key: '4', code: 'Digit4', altKey: true }, { teamCount: 3 })).toBeNull()
    expect(resolve({ key: '9', code: 'Digit9', altKey: true }, { teamCount: 3 })).toBeNull()
  })

  test('teamCount 0 → no Alt+digit is claimed', () => {
    expect(resolve({ key: '1', code: 'Digit1', altKey: true }, { teamCount: 0 })).toBeNull()
  })

  test('matches the physical Digit key when e.key is an AZERTY symbol', () => {
    expect(resolve({ key: '&', code: 'Digit1', altKey: true })).toEqual({ type: 'selectTeam', index: 0 })
  })

  test('Alt+0 is not claimed', () => {
    expect(resolve({ key: '0', code: 'Digit0', altKey: true })).toBeNull()
  })
})

describe('non-hotkey keys', () => {
  test.each(['a', 'Enter', 'Escape', 'ArrowLeft', ' ', 'Tab'])('%j alone → null', (k) => {
    expect(resolve({ key: k })).toBeNull()
  })

  test('a plain (Alt-less, Ctrl-less) letter with a code is null', () => {
    expect(resolve({ key: 'k', code: 'KeyK' })).toBeNull()
  })
})

describe('F-keys never swallow a modified chord', () => {
  test.each([
    ['Alt+F4', { key: 'F4', altKey: true }],
    ['Shift+F5', { key: 'F5', shiftKey: true }],
    ['Alt+F5', { key: 'F5', altKey: true }],
    ['Shift+F3', { key: 'F3', shiftKey: true }],
  ])('%s is left to the browser', (_name, init) => {
    expect(resolve(init)).toBeNull()
  })
})

describe('Ctrl+Z outside a field runs the live delete undo', () => {
  const z = { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }

  function fromBody(init: KeyboardEventInit, over?: Partial<AppHotkeyContext>): AppHotkeyAction | null {
    let out: AppHotkeyAction | null = null
    const e = key(init)
    document.addEventListener('keydown', () => { out = resolveAppHotkey(e, ctx(over)) }, { once: true })
    document.body.dispatchEvent(e)
    return out
  }

  test('fires while an offer is live', () => {
    expect(fromBody(z, { undoOfferLive: true })).toEqual({ type: 'undoDelete' })
  })

  test('stays out of the way with nothing to undo', () => {
    expect(fromBody(z, { undoOfferLive: false })).toBeNull()
  })

  test('Ctrl+Shift+Z and Ctrl+Alt+Z are not it', () => {
    expect(fromBody({ ...z, shiftKey: true }, { undoOfferLive: true })).toBeNull()
    expect(fromBody({ ...z, altKey: true }, { undoOfferLive: true })).toBeNull()
  })

  test('leaves a field its own undo', () => {
    document.body.innerHTML = '<input id="f">'
    let out: AppHotkeyAction | null = null
    const e = key(z)
    document.addEventListener('keydown', () => { out = resolveAppHotkey(e, ctx({ undoOfferLive: true })) }, { once: true })
    document.getElementById('f')!.dispatchEvent(e)
    expect(out).toBeNull()
  })
})

test('Alt+N asks for a new item, unless a blocking modal is up', () => {
  expect(resolve({ key: 'n', code: 'KeyN', altKey: true })).toEqual({ type: 'newItem' })
  expect(resolve({ key: 'n', code: 'KeyN', altKey: true, shiftKey: true })).toBeNull()
  document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
  expect(resolve({ key: 'n', code: 'KeyN', altKey: true })).toBeNull()
})

test('Alt+O → newOneOnOne only when the focused pane shows a person', () => {
  expect(resolve({ key: 'o', code: 'KeyO', altKey: true }, { focusedPaneShowsPerson: true })).toEqual({ type: 'newOneOnOne' })
  // by physical key on a layout where e.key is not "o"
  expect(resolve({ key: 'ø', code: 'KeyO', altKey: true }, { focusedPaneShowsPerson: true })).toEqual({ type: 'newOneOnOne' })
  expect(resolve({ key: 'o', code: 'KeyO', altKey: true })).toBeNull()
  expect(resolve({ key: 'O', code: 'KeyO', altKey: true, shiftKey: true }, { focusedPaneShowsPerson: true })).toBeNull()
  document.body.innerHTML = '<div class="tt-modal-overlay"></div>'
  expect(resolve({ key: 'o', code: 'KeyO', altKey: true }, { focusedPaneShowsPerson: true })).toBeNull()
})

describe('the browser undo chords, swallowed outside a field', () => {
  function fromTarget(html: string, init: KeyboardEventInit): boolean {
    document.body.innerHTML = html
    const e = key({ bubbles: true, ...init })
    let hit = false
    document.addEventListener('keydown', () => { hit = isBrowserUndoChord(e) }, { once: true })
    document.getElementById('t')!.dispatchEvent(e)
    return hit
  }
  const z = { key: 'z', code: 'KeyZ', ctrlKey: true }

  test.each([
    ['Ctrl+Z', z],
    ['Cmd+Z', { key: 'z', code: 'KeyZ', metaKey: true }],
    ['Ctrl+Shift+Z', { ...z, key: 'Z', shiftKey: true }],
    ['Ctrl+Y', { key: 'y', code: 'KeyY', ctrlKey: true }],
  ])('%s on a row', (_name, init) => {
    expect(fromTarget('<div id="t" tabindex="0"></div>', init)).toBe(true)
  })

  test('with a dialog open too: focus on its button is still no field', () => {
    expect(fromTarget('<div class="tt-modal-overlay"><button id="t"></button></div>', z)).toBe(true)
  })

  test('a field and the editor keep their own undo', () => {
    expect(fromTarget('<input id="t">', z)).toBe(false)
    expect(fromTarget('<textarea id="t"></textarea>', z)).toBe(false)
    expect(fromTarget('<div id="t" contenteditable="true"></div>', z)).toBe(false)
  })

  test('other chords are not it', () => {
    expect(fromTarget('<div id="t"></div>', { key: 'z', code: 'KeyZ' })).toBe(false)
    expect(fromTarget('<div id="t"></div>', { ...z, altKey: true })).toBe(false)
    expect(fromTarget('<div id="t"></div>', { key: 'Y', code: 'KeyY', ctrlKey: true, shiftKey: true })).toBe(false)
  })
})

import {
  isSideCollapsed, registerSideColumn, setSideColumnSpaceConstrained, sideCollapsedPref, toggleSideColumn, SIDE_COLUMN_FOLD_BELOW_PX,
} from '../src/ui/side-column'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'

/** A registered side column that records every `apply` it gets. */
function column(store: Store, paneIdx: 0 | 1, parent: HTMLElement = document.body) {
  const el = document.createElement('div')
  parent.appendChild(el)
  const calls: [boolean, boolean][] = []
  const unregister = registerSideColumn({ store, paneIdx, el, apply: (c, u) => { calls.push([c, u]) } })
  return { el, calls, last: () => calls[calls.length - 1], unregister }
}

let store: Store
const cleanups: (() => void)[] = []

beforeEach(() => {
  store = createStore(createEmptyDocument('en-US'))
})

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  setSideColumnSpaceConstrained(false)
  document.body.innerHTML = ''
})

describe('one collapse state per side', () => {
  it('collapsing the left calendar leaves the left notes list collapsed and the right open', () => {
    const left = column(store, 0)
    const right = column(store, 1)
    cleanups.push(left.unregister, right.unregister)
    expect(left.last()).toEqual([false, false])
    expect(right.last()).toEqual([false, false])

    toggleSideColumn(store, 0)

    expect(store.doc.nav.sideCollapsed).toEqual([true, false])
    expect(left.last()).toEqual([true, false])
    expect(right.last()).toEqual([false, false])
    // A notes list mounted later on the left (the module switched) comes up collapsed; one on the right open.
    const leftList = column(store, 0)
    const rightList = column(store, 1)
    cleanups.push(leftList.unregister, rightList.unregister)
    expect(leftList.calls).toEqual([[true, false]])
    expect(rightList.calls).toEqual([[false, false]])
  })

  it('an unfold in place says so; a mount never does', () => {
    const left = column(store, 0)
    cleanups.push(left.unregister)
    toggleSideColumn(store, 0)
    toggleSideColumn(store, 0)
    expect(left.calls).toEqual([[false, false], [true, false], [false, true]])
  })

  it('folded by width, a toggle shows that side and lifts the fold', () => {
    const left = column(store, 0)
    const right = column(store, 1)
    cleanups.push(left.unregister, right.unregister)
    setSideColumnSpaceConstrained(true)
    expect(isSideCollapsed(store, 0)).toBe(true)
    expect(right.last()).toEqual([true, false])

    toggleSideColumn(store, 1)

    expect(isSideCollapsed(store, 1)).toBe(false)
    expect(isSideCollapsed(store, 0)).toBe(false) // pref was open; the fold is lifted globally, as today
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
    expect(right.last()).toEqual([false, true])
    expect(left.last()).toEqual([false, true])
  })

  it('a toggle while folded also clears that side\'s own collapse, and a manual collapse survives the fold coming and going', () => {
    store.updateNav((d) => { d.nav.sideCollapsed = [true, false] })
    setSideColumnSpaceConstrained(true)
    toggleSideColumn(store, 0)
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
    expect(isSideCollapsed(store, 0)).toBe(false)

    toggleSideColumn(store, 0) // an ordinary toggle again: the user's own choice
    setSideColumnSpaceConstrained(true)
    setSideColumnSpaceConstrained(false)
    expect(isSideCollapsed(store, 0)).toBe(true)
  })

  it('an unregistered column is left alone', () => {
    const left = column(store, 0)
    left.unregister()
    toggleSideColumn(store, 0)
    setSideColumnSpaceConstrained(true)
    expect(left.calls).toEqual([[false, false]])
  })

  it('a toggle never marks the document dirty', () => {
    toggleSideColumn(store, 1)
    expect(store.doc.nav.sideCollapsed).toEqual([false, true])
    expect(store.dirty).toBe(false)
  })

  it('works in a read-only tab (nav only)', () => {
    store.setReadOnly(true, { silent: true })
    toggleSideColumn(store, 0)
    expect(store.doc.nav.sideCollapsed).toEqual([true, false])
    expect(isSideCollapsed(store, 0)).toBe(true)
  })

  it('reads a damaged pref defensively: only true folds', () => {
    const nav = store.doc.nav as unknown as Record<string, unknown>
    nav.sideCollapsed = 'yes'
    expect(sideCollapsedPref(store.doc, 0)).toBe(false)
    nav.sideCollapsed = [1, 'true']
    expect(sideCollapsedPref(store.doc, 1)).toBe(false)
    delete nav.sideCollapsed
    toggleSideColumn(store, 1)
    expect(store.doc.nav.sideCollapsed).toEqual([false, true])
  })
})

describe('the narrow fold follows each pane\'s own width', () => {
  /** A stand-in ResizeObserver: the test reports a width to every observer watching `target`. */
  const observers: { target: Element; cb: ResizeObserverCallback; live: boolean }[] = []
  class FakeResizeObserver {
    private readonly rec: { target: Element; cb: ResizeObserverCallback; live: boolean }
    constructor(cb: ResizeObserverCallback) { this.rec = { target: document.body, cb, live: false } }
    observe(target: Element): void { this.rec.target = target; this.rec.live = true; observers.push(this.rec) }
    unobserve(): void { this.rec.live = false }
    disconnect(): void { this.rec.live = false }
  }
  function report(target: Element, width: number): void {
    for (const o of observers) {
      if (o.live && o.target === target) o.cb([{ contentRect: { width } } as ResizeObserverEntry], o as unknown as ResizeObserver)
    }
  }
  function paneBody(): HTMLElement {
    const body = document.createElement('div')
    body.className = 'tt-pane-body'
    document.body.appendChild(body)
    return body
  }

  beforeEach(() => { vi.stubGlobal('ResizeObserver', FakeResizeObserver) })
  afterEach(() => {
    observers.length = 0
    vi.unstubAllGlobals()
  })

  it('a pane narrower than 560px folds its own side only; a toggle click shows it and lifts that slot\'s fold', () => {
    expect(SIDE_COLUMN_FOLD_BELOW_PX).toBe(560)
    const body0 = paneBody()
    const body1 = paneBody()
    const left = column(store, 0, body0)
    const right = column(store, 1, body1)
    cleanups.push(left.unregister, right.unregister)

    report(body1, 500)
    report(body0, 900)
    expect(isSideCollapsed(store, 1)).toBe(true)
    expect(isSideCollapsed(store, 0)).toBe(false)
    expect(right.last()).toEqual([true, false])
    expect(left.last()).toEqual([false, false])
    expect(store.doc.nav.sideCollapsed).toEqual([false, false]) // prefs untouched

    toggleSideColumn(store, 1)
    expect(isSideCollapsed(store, 1)).toBe(false)
    expect(right.last()).toEqual([false, true])
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])

    report(body1, 520) // still narrow, no crossing: stays shown
    expect(isSideCollapsed(store, 1)).toBe(false)
    // The column remounts (a note switch) in the same narrow pane: the lift holds.
    right.unregister()
    const right2 = column(store, 1, body1)
    cleanups.push(right2.unregister)
    report(body1, 520)
    expect(right2.calls).toEqual([[false, false]])

    report(body1, 600)
    report(body1, 480)
    expect(isSideCollapsed(store, 1)).toBe(true)
    expect(right2.last()).toEqual([true, false])
    expect(isSideCollapsed(store, 0)).toBe(false)
  })

  it('the window flag does not fold a pane measured wide', () => {
    const body0 = paneBody()
    const left = column(store, 0, body0)
    cleanups.push(left.unregister)
    report(body0, 900)
    setSideColumnSpaceConstrained(true)
    expect(isSideCollapsed(store, 0)).toBe(false)
  })

  it('a column built before it is placed watches its pane body once placed', async () => {
    const body1 = paneBody()
    const el = document.createElement('div')
    const calls: boolean[] = []
    const unregister = registerSideColumn({ store, paneIdx: 1, el, apply: (c) => { calls.push(c) } })
    cleanups.push(unregister)
    body1.appendChild(el) // the module appends its layout after building it
    await Promise.resolve()
    report(body1, 400)
    expect(calls[calls.length - 1]).toBe(true)
    unregister()
    expect(observers.every((o) => !o.live)).toBe(true)
  })
})

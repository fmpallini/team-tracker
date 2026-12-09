import {
  isSideCollapsed, registerSideColumn, sideCollapsedPref, toggleSideColumn, SIDE_COLUMN_FOLD_BELOW_PX,
} from '../src/ui/side-column'
import { createStore, type Store } from '../src/core/store'
import { createEmptyDocument } from '../src/core/document'
import { paneBody, placed, stubResizeObserver, type ResizeObserverStub } from './resize-observer-stub'

/** A registered side column that records every `apply` it gets. */
function column(store: Store, paneIdx: 0 | 1, parent: HTMLElement = document.body) {
  const el = document.createElement('div')
  const toggle = el.appendChild(document.createElement('button'))
  const content = el.appendChild(document.createElement('button'))
  parent.appendChild(el)
  const calls: [boolean, boolean][] = []
  const unregister = registerSideColumn({ store, paneIdx, el, toggle, apply: (c, u) => { calls.push([c, u]) } })
  cleanups.push(unregister)
  return { el, toggle, content, calls, last: () => calls[calls.length - 1], unregister }
}

let store: Store
const cleanups: (() => void)[] = []

beforeEach(() => {
  store = createStore(createEmptyDocument('en-US'))
})

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('one collapse state per side', () => {
  it('collapsing the left calendar leaves the left notes list collapsed and the right open', () => {
    const left = column(store, 0)
    const right = column(store, 1)
    expect(left.last()).toEqual([false, false])
    expect(right.last()).toEqual([false, false])

    toggleSideColumn(store, 0)

    expect(store.doc.nav.sideCollapsed).toEqual([true, false])
    expect(left.last()).toEqual([true, false])
    expect(right.last()).toEqual([false, false])
    // A notes list mounted later on the left (the module switched) comes up collapsed; one on the right open.
    expect(column(store, 0).calls).toEqual([[true, false]])
    expect(column(store, 1).calls).toEqual([[false, false]])
  })

  it('an unfold in place says so; a mount never does', () => {
    const left = column(store, 0)
    toggleSideColumn(store, 0)
    toggleSideColumn(store, 0)
    expect(left.calls).toEqual([[false, false], [true, false], [false, true]])
  })

  it('a fold with focus inside the column moves it to the column toggle, which stays visible; focus elsewhere stays', () => {
    const left = column(store, 0)
    left.content.focus()
    toggleSideColumn(store, 0)
    expect(document.activeElement).toBe(left.toggle)
    toggleSideColumn(store, 0)
    expect(document.activeElement).toBe(left.toggle) // an unfold moves nothing
    left.content.focus()
    toggleSideColumn(store, 1) // the other side: not this column's fold
    expect(document.activeElement).toBe(left.content)
    const outside = document.body.appendChild(document.createElement('button'))
    outside.focus()
    toggleSideColumn(store, 0)
    expect(document.activeElement).toBe(outside)
  })

  it('an unregistered column is left alone', () => {
    const left = column(store, 0)
    left.unregister()
    toggleSideColumn(store, 0)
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

  it('without ResizeObserver nothing folds by width', async () => {
    const body = paneBody()
    const left = column(store, 0, body)
    await placed()
    expect(isSideCollapsed(store, 0)).toBe(false)
    expect(left.calls).toEqual([[false, false]])
  })
})

describe('the narrow fold follows each pane\'s own width', () => {
  let ro: ResizeObserverStub
  beforeEach(() => { ro = stubResizeObserver() })

  it('a pane narrower than 480px folds its own side only; a toggle click shows it and lifts that slot\'s fold', () => {
    expect(SIDE_COLUMN_FOLD_BELOW_PX).toBe(480)
    const body0 = paneBody()
    const body1 = paneBody()
    const left = column(store, 0, body0)
    const right = column(store, 1, body1)

    ro.report(body1, 470)
    ro.report(body0, 900)
    expect(isSideCollapsed(store, 1)).toBe(true)
    expect(isSideCollapsed(store, 0)).toBe(false)
    expect(right.last()).toEqual([true, false])
    expect(left.last()).toEqual([false, false])
    expect(store.doc.nav.sideCollapsed).toEqual([false, false]) // prefs untouched

    const leftCalls = left.calls.length
    toggleSideColumn(store, 1)
    expect(isSideCollapsed(store, 1)).toBe(false)
    expect(right.last()).toEqual([false, true])
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
    expect(left.calls).toHaveLength(leftCalls) // the other side is not re-applied

    ro.report(body1, 460) // still narrow, no crossing: stays shown
    expect(isSideCollapsed(store, 1)).toBe(false)
    // The column remounts (a note switch) in the same narrow pane: the lift holds.
    right.unregister()
    const right2 = column(store, 1, body1)
    ro.report(body1, 460)
    expect(right2.calls).toEqual([[false, false]])

    ro.report(body1, 600)
    ro.report(body1, 470)
    expect(isSideCollapsed(store, 1)).toBe(true)
    expect(right2.last()).toEqual([true, false])
    expect(isSideCollapsed(store, 0)).toBe(false)
  })

  it('a split pane of a 1280px window (~530px) keeps its column', () => {
    const body = paneBody()
    const left = column(store, 0, body)
    ro.report(body, 530)
    expect(left.last()).toEqual([false, false])
  })

  it('a toggle while folded also clears that side\'s own collapse, and a manual collapse survives the fold coming and going', () => {
    store.updateNav((d) => { d.nav.sideCollapsed = [true, false] })
    const body = paneBody()
    const left = column(store, 0, body)
    ro.report(body, 400)
    toggleSideColumn(store, 0)
    expect(store.doc.nav.sideCollapsed).toEqual([false, false])
    expect(left.last()).toEqual([false, true])

    toggleSideColumn(store, 0) // an ordinary toggle again: the user's own choice
    ro.report(body, 900)
    ro.report(body, 400)
    ro.report(body, 900)
    expect(isSideCollapsed(store, 0)).toBe(true)
    expect(left.last()).toEqual([true, false])
  })

  it('an unregistered column stops observing and is left alone', () => {
    const body = paneBody()
    const left = column(store, 0, body)
    expect(ro.liveCount()).toBe(1)
    left.unregister()
    expect(ro.liveCount()).toBe(0)
    ro.report(body, 400)
    expect(left.calls).toEqual([[false, false]])
  })

  it('a column built before it is placed watches its pane body once placed, and takes a fold already measured', async () => {
    const body = paneBody()
    const first = column(store, 1, body)
    ro.report(body, 400)
    expect(first.last()).toEqual([true, false])
    first.unregister()

    // The next mount (a day switch) registers before its module appends it to the pane body.
    const el = document.createElement('div')
    const calls: boolean[] = []
    cleanups.push(registerSideColumn({ store, paneIdx: 1, el, toggle: el.appendChild(document.createElement('button')), apply: (c) => { calls.push(c) } }))
    body.appendChild(el)
    await placed()
    expect(calls[calls.length - 1]).toBe(true)
    ro.report(body, 900)
    expect(calls[calls.length - 1]).toBe(false)
  })
})

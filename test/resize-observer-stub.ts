// test/resize-observer-stub.ts — a stand-in ResizeObserver for jsdom (which has none), shared by the tests of the
// side column's narrow fold (ui/side-column.ts): side-column, daily-notes, notes-list, general-notes. It never fires
// on its own; a test reports a width to every live observer of an element with `report`.

interface Watch { target: Element; cb: ResizeObserverCallback; live: boolean; observer: ResizeObserver }

export interface ResizeObserverStub {
  /** Reports `width` (the content box) to every live observer watching `target`. */
  report(target: Element, width: number): void
  /** How many observers are watching anything right now. */
  liveCount(): number
}

/**
 * Installs the stub as the global ResizeObserver until `vi.unstubAllGlobals()` (call it in afterEach). A side column
 * registered before its module appends it to the pane body starts observing in a microtask: await `placed()` first.
 */
export function stubResizeObserver(): ResizeObserverStub {
  const watches: Watch[] = []
  class StubResizeObserver {
    private readonly mine: Watch[] = []
    constructor(private readonly cb: ResizeObserverCallback) {}
    observe(target: Element): void {
      const w: Watch = { target, cb: this.cb, live: true, observer: this as unknown as ResizeObserver }
      this.mine.push(w)
      watches.push(w)
    }
    unobserve(target: Element): void {
      for (const w of this.mine) if (w.target === target) w.live = false
    }
    disconnect(): void {
      for (const w of this.mine) w.live = false
    }
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
  return {
    report(target, width) {
      for (const w of watches.slice()) {
        if (w.live && w.target === target) w.cb([{ target, contentRect: { width } } as unknown as ResizeObserverEntry], w.observer)
      }
    },
    liveCount: () => watches.filter((w) => w.live).length,
  }
}

/** Lets a column registered before it was placed start observing its pane body (see stubResizeObserver). */
export async function placed(): Promise<void> {
  await Promise.resolve()
}

/** A pane body as ui/panes.ts makes one (`.tt-pane-body`), attached to the document. */
export function paneBody(): HTMLElement {
  const body = document.createElement('div')
  body.className = 'tt-pane-body'
  document.body.appendChild(body)
  return body
}

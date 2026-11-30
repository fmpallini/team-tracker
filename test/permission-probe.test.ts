import { browserKey, createPromptProbe, CRASH_KEY, PROBE_PREFIX, SETTLE_MS, type ProbeEnv, type PromptProbe } from '../src/core/permission-probe'

/** A Storage over a Map, shared by every "launch" of a test like a browser profile's localStorage. */
function fakeStorage(): Storage & { failWrites: boolean } {
  const m = new Map<string, string>()
  return {
    failWrites: false,
    get length() { return m.size },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem(k: string, v: string) {
      if (this.failWrites) throw new DOMException('quota', 'QuotaExceededError')
      m.set(k, v)
    },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
  }
}

/** Exclusive locks only, as the probe uses them. `crash()` drops every lock it holds without settling anything — what a browser crash does. */
function fakeLocks() {
  const held = new Map<string, () => void>()
  let grant = true
  let queryHangs = false
  const locks = {
    request: vi.fn((name: string, _opts: LockOptions, cb: (l: Lock | null) => unknown) => {
      if (!grant) return new Promise(() => {}) // never granted (a wedged lock manager)
      if (held.has(name)) return Promise.resolve(cb(null))
      const result = cb({ name, mode: 'exclusive' } as Lock)
      if (result instanceof Promise) {
        held.set(name, () => held.delete(name))
        return result.then((v) => { held.delete(name); return v })
      }
      return Promise.resolve(result)
    }),
    query: vi.fn(async () => {
      if (queryHangs) return new Promise<LockManagerSnapshot>(() => {})
      return { held: [...held.keys()].map((name) => ({ name, mode: 'exclusive' as const })), pending: [] }
    }),
  }
  return {
    locks: locks as unknown as LockManager,
    held,
    crash: () => held.clear(),
    neverGrant: () => { grant = false },
    hangQuery: () => { queryHangs = true },
  }
}

function fakeTimers() {
  let now = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let next = 1
  return {
    set: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id },
    clear: (id: unknown) => { timers.delete(id as number) },
    advance(ms: number) {
      now += ms
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(id)) { timers.delete(id); t.fn() }
      }
    },
    now: () => now,
  }
}

const EDGE_158 = { userAgent: 'x', userAgentData: { brands: [{ brand: 'Not?A_Brand', version: '99' }, { brand: 'Chromium', version: '158' }, { brand: 'Microsoft Edge', version: '158' }] } } as unknown as Navigator
const EDGE_159 = { userAgent: 'x', userAgentData: { brands: [{ brand: 'Microsoft Edge', version: '159' }, { brand: 'Chromium', version: '159' }] } } as unknown as Navigator
const CHROME_158 = { userAgent: 'x', userAgentData: { brands: [{ brand: 'Google Chrome', version: '158' }, { brand: 'Chromium', version: '158' }] } } as unknown as Navigator

/** One "browser profile": storage and locks outlive a launch; each `launch()` is a fresh page load. */
function profile() {
  const storage = fakeStorage()
  const lockMgr = fakeLocks()
  const timers = fakeTimers()
  let nav: Navigator = EDGE_158
  let ids = 0
  const pageHides: (() => void)[] = []
  const launch = (overrides: Partial<ProbeEnv> = {}): PromptProbe => createPromptProbe({
    storage: () => storage,
    locks: () => lockMgr.locks,
    nav: () => nav,
    now: timers.now,
    setTimer: timers.set,
    clearTimer: timers.clear,
    onPageHide: (fn) => { pageHides.push(fn) },
    newId: () => `p${++ids}`,
    ...overrides,
  })
  return {
    storage, lockMgr, timers, launch,
    setNav: (n: Navigator) => { nav = n },
    pageHide: () => { for (const fn of pageHides.splice(0)) fn() },
    probeKeys: () => Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith(PROBE_PREFIX)),
  }
}

describe('browserKey: brand and major version, nothing finer', () => {
  test('the real brand wins over Chromium and the fake placeholder brand', () => {
    expect(browserKey(EDGE_158)).toBe('Microsoft Edge 158')
    expect(browserKey(CHROME_158)).toBe('Google Chrome 158')
  })

  test('a full version is cut to its major', () => {
    expect(browserKey({ userAgent: '', userAgentData: { brands: [{ brand: 'Brave', version: '158.1.2.3' }] } } as unknown as Navigator)).toBe('Brave 158')
  })

  test('only Chromium listed: Chromium', () => {
    expect(browserKey({ userAgent: '', userAgentData: { brands: [{ brand: 'Not.A/Brand', version: '8' }, { brand: 'Chromium', version: '158' }] } } as unknown as Navigator)).toBe('Chromium 158')
  })

  test('without userAgentData the UA string gives it, Edge and Opera before the Chrome they also name', () => {
    const ua = (userAgent: string) => ({ userAgent }) as Navigator
    expect(browserKey(ua('Mozilla/5.0 Chrome/158.0.1.2 Safari/537.36 Edg/158.0.3.4'))).toBe('Microsoft Edge 158')
    expect(browserKey(ua('Mozilla/5.0 Chrome/158.0.1.2 Safari/537.36 OPR/112.0.0.0'))).toBe('Opera 112')
    expect(browserKey(ua('Mozilla/5.0 Chrome/158.0.1.2 Safari/537.36'))).toBe('Google Chrome 158')
    expect(browserKey(ua('Mozilla/5.0 Gecko/20100101 Firefox/140.0'))).toBe('Firefox 140')
    expect(browserKey(ua('something else'))).toBe('unknown')
  })
})

describe('arming a probe', () => {
  test('takes the lock, then writes the key naming the browser', async () => {
    const p = profile()
    const probe = p.launch()
    expect(await probe.arm()).not.toBeNull()
    const [key] = p.probeKeys()
    expect(key).toBe(`${PROBE_PREFIX}p1`)
    expect(p.lockMgr.held.has(key!)).toBe(true)
    expect(JSON.parse(p.storage.getItem(key!)!)).toEqual({ browser: 'Microsoft Edge 158', at: 0 })
  })

  test('no Web Locks or no storage: null, nothing written (the prompt goes ahead unwatched)', async () => {
    const p = profile()
    expect(await p.launch({ locks: () => null }).arm()).toBeNull()
    expect(await p.launch({ storage: () => null }).arm()).toBeNull()
    expect(p.probeKeys()).toEqual([])
  })

  test('storage refusing the write: null, and the lock is handed back', async () => {
    const p = profile()
    p.storage.failWrites = true
    expect(await p.launch().arm()).toBeNull()
    await Promise.resolve()
    expect(p.lockMgr.held.size).toBe(0)
  })

  test('a lock that is never granted: null after the deadline, no key written', async () => {
    const p = profile()
    p.lockMgr.neverGrant()
    const armed = p.launch().arm()
    p.timers.advance(1_000)
    expect(await armed).toBeNull()
    expect(p.probeKeys()).toEqual([])
  })
})

describe('a probe stays armed through the open and goes once it settles', () => {
  test('answered and no open holding it: removed SETTLE_MS later, lock released', async () => {
    const p = profile()
    const answered = (await p.launch().arm())!
    answered(true)
    p.timers.advance(SETTLE_MS - 1)
    expect(p.probeKeys()).toHaveLength(1)
    p.timers.advance(1)
    expect(p.probeKeys()).toEqual([])
    await Promise.resolve()
    expect(p.lockMgr.held.size).toBe(0)
  })

  test('not answered yet: never settles, however long the prompt stays up', async () => {
    const p = profile()
    await p.launch().arm()
    p.timers.advance(10 * SETTLE_MS)
    expect(p.probeKeys()).toHaveLength(1)
  })

  test('an open flow holding it (read, password, mount): the countdown starts only when it lets go', async () => {
    const p = profile()
    const probe = p.launch()
    const release = probe.hold()
    const answered = (await probe.arm())!
    answered(true)
    p.timers.advance(10 * SETTLE_MS) // a long password prompt
    expect(p.probeKeys()).toHaveLength(1)
    release()
    p.timers.advance(SETTLE_MS)
    expect(p.probeKeys()).toEqual([])
  })

  test('a prompt that never showed (it threw): removed at once', async () => {
    const p = profile()
    const answered = (await p.launch().arm())!
    answered(false)
    expect(p.probeKeys()).toEqual([])
  })

  test('pagehide (the page went away normally): every probe removed at once, armed or settling', async () => {
    const p = profile()
    const probe = p.launch()
    await probe.arm()
    ;(await probe.arm())!(true)
    p.pageHide()
    expect(p.probeKeys()).toEqual([])
  })

  test('settling twice or releasing a hold twice changes nothing', async () => {
    const p = profile()
    const probe = p.launch()
    const release = probe.hold()
    release()
    release()
    const answered = (await probe.arm())!
    answered(true)
    answered(true)
    p.timers.advance(SETTLE_MS)
    expect(p.probeKeys()).toEqual([])
  })
})

describe('the next launch learns from a probe a crash left behind', () => {
  async function crashMidPrompt(p: ReturnType<typeof profile>): Promise<void> {
    await p.launch().arm()
    p.lockMgr.crash() // the browser died: no pagehide, no settle, every lock gone
  }

  test('a leftover probe with its lock free is a crash: recorded for that browser version, probe removed', async () => {
    const p = profile()
    p.timers.advance(5_000)
    await crashMidPrompt(p)
    const next = p.launch()
    expect(await next.crashHere()).toEqual({ browser: 'Microsoft Edge 158', count: 1, lastAt: 5_000 })
    expect(p.probeKeys()).toEqual([])
  })

  test('a crash after the answer, while the document mounted, is caught the same way', async () => {
    const p = profile()
    const probe = p.launch()
    probe.hold() // the open never lets go: the browser dies while it mounts
    ;(await probe.arm())!(true)
    p.lockMgr.crash()
    expect(await p.launch().crashHere()).toMatchObject({ browser: 'Microsoft Edge 158' })
  })

  test('a probe whose lock another tab still holds (mid-prompt there) is left alone', async () => {
    const p = profile()
    await p.launch().arm() // tab A, prompt up
    const tabB = p.launch()
    expect(await tabB.crashHere()).toBeNull()
    expect(p.probeKeys()).toHaveLength(1)
  })

  test('a probe settled normally leaves nothing to learn', async () => {
    const p = profile()
    ;(await p.launch().arm())!(true)
    p.timers.advance(SETTLE_MS)
    expect(await p.launch().crashHere()).toBeNull()
    expect(p.storage.getItem(CRASH_KEY)).toBeNull()
  })

  test('minor updates keep it in force; the next major version tries the prompt again', async () => {
    const p = profile()
    await crashMidPrompt(p)
    expect(await p.launch().crashHere()).not.toBeNull()
    p.setNav({ userAgent: '', userAgentData: { brands: [{ brand: 'Microsoft Edge', version: '158.0.9.9' }] } } as unknown as Navigator)
    expect(await p.launch().crashHere()).not.toBeNull()
    p.setNav(EDGE_159)
    expect(await p.launch().crashHere()).toBeNull()
  })

  test('another browser sharing nothing but the record format is not affected by it', async () => {
    const p = profile()
    await crashMidPrompt(p)
    p.setNav(CHROME_158)
    expect(await p.launch().crashHere()).toBeNull()
  })

  test('the record keeps the version that crashed, and counts repeats of that same version', async () => {
    const p = profile()
    await crashMidPrompt(p)
    await crashMidPrompt(p) // a later page load of the same browser arms and crashes again (e.g. a double-clicked file)
    p.setNav(EDGE_159)
    expect(await p.launch().crashHere()).toBeNull()
    expect(JSON.parse(p.storage.getItem(CRASH_KEY)!)).toMatchObject({ browser: 'Microsoft Edge 158', count: 2 })
    await crashMidPrompt(p) // 159 crashes too
    expect(await p.launch().crashHere()).toEqual(expect.objectContaining({ browser: 'Microsoft Edge 159', count: 1 }))
  })

  test('a lock query that never answers leaves the probe for the next launch, and nothing is recorded', async () => {
    const p = profile()
    await crashMidPrompt(p)
    p.lockMgr.hangQuery()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stuck = p.launch()
    const answer = stuck.crashHere()
    await new Promise((r) => setTimeout(r, 2_100)) // stall.ts's real deadline
    expect(await answer).toBeNull()
    expect(p.probeKeys()).toHaveLength(1)
    error.mockRestore()
  })

  test('the check runs once per page load: this page\'s own probes are never judged by it', async () => {
    const p = profile()
    const probe = p.launch()
    await probe.check()
    await probe.arm()
    p.lockMgr.crash() // as if the lock were gone; a second check would misread it
    expect(await probe.crashHere()).toBeNull()
    expect(p.lockMgr.locks.query).toHaveBeenCalledTimes(0) // nothing to judge at the first check
  })

  test('an unreadable leftover probe is removed without recording anything', async () => {
    const p = profile()
    p.storage.setItem(`${PROBE_PREFIX}junk`, '{not json')
    expect(await p.launch().crashHere()).toBeNull()
    expect(p.probeKeys()).toEqual([])
    expect(p.storage.getItem(CRASH_KEY)).toBeNull()
  })
})

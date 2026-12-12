import { watchIdle, IDLE_LOCK_MS } from '../src/core/idle-lock'

const HOUR = 60 * 60 * 1000

let target: EventTarget
beforeEach(() => {
  vi.useFakeTimers()
  target = new EventTarget()
})
afterEach(() => { vi.useRealTimers() })

const press = () => target.dispatchEvent(new Event('keydown'))

test('the lock is 4 hours', () => {
  expect(IDLE_LOCK_MS).toBe(4 * HOUR)
})

test('fires once the tab has had no input for the whole period', () => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => true, onIdle })
  vi.advanceTimersByTime(IDLE_LOCK_MS - 60_000)
  expect(onIdle).not.toHaveBeenCalled()
  vi.advanceTimersByTime(60_000)
  expect(onIdle).toHaveBeenCalledTimes(1)
  stop()
})

test.each(['keydown', 'pointerdown', 'pointermove', 'wheel'])('%s counts as use and restarts the period', (type) => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => true, onIdle })
  vi.advanceTimersByTime(3 * HOUR)
  target.dispatchEvent(new Event(type))
  vi.advanceTimersByTime(3 * HOUR)
  expect(onIdle).not.toHaveBeenCalled()
  vi.advanceTimersByTime(HOUR)
  expect(onIdle).toHaveBeenCalledTimes(1)
  stop()
})

test('not armed (password-less, or the pref is off): never fires', () => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => false, onIdle })
  vi.advanceTimersByTime(10 * HOUR)
  expect(onIdle).not.toHaveBeenCalled()
  stop()
})

test('the first input after the period ran out (the machine slept, its timers did not run) locks instead of counting as use', () => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => true, onIdle })
  // Wall-clock time passes with no timer firing, as across a sleep.
  vi.setSystemTime(Date.now() + 5 * HOUR)
  press()
  expect(onIdle).toHaveBeenCalledTimes(1)
  stop()
})

test('the tab coming back into view checks at once', () => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => true, onIdle })
  vi.setSystemTime(Date.now() + 5 * HOUR)
  target.dispatchEvent(new Event('visibilitychange'))
  expect(onIdle).toHaveBeenCalledTimes(1)
  stop()
})

test('after firing (say the close was kept open) it waits a whole new period before firing again', () => {
  const onIdle = vi.fn()
  const stop = watchIdle({ target, armed: () => true, onIdle })
  vi.advanceTimersByTime(IDLE_LOCK_MS)
  vi.advanceTimersByTime(IDLE_LOCK_MS - 60_000)
  expect(onIdle).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(60_000)
  expect(onIdle).toHaveBeenCalledTimes(2)
  stop()
})

test('stopping removes the timer and every listener', () => {
  const onIdle = vi.fn()
  const remove = vi.spyOn(target, 'removeEventListener')
  const stop = watchIdle({ target, armed: () => true, onIdle })
  stop()
  expect(remove).toHaveBeenCalledTimes(5)
  vi.setSystemTime(Date.now() + 5 * HOUR)
  press()
  vi.advanceTimersByTime(5 * HOUR)
  expect(onIdle).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

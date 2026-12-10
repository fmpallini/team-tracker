import { writeFile, forceWrite, openFromHandle, reopenLast, hasReadWriteAccess, requestWriteAccess, sameEntry, pickCreate, pickOpen, readCurrent, downloadFallback, ExternalChangeError, FilePermissionError, FileMissingError, PermissionNeedsClickError, type FileSession } from '../src/core/fs'

function mockHandle(initialMtime: number, permission?: PermissionState) {
  let mtime = initialMtime
  let written: Uint8Array | null = null
  const createWritable = vi.fn(async () => ({
    async write(b: Uint8Array) { written = b },
    async close() { mtime += 1000 },
  }))
  const handle = {
    name: 'x.tmv',
    async getFile() { return { lastModified: mtime, async arrayBuffer() { return (written ?? new Uint8Array()).buffer } } },
    createWritable,
    // Omitted entirely when no permission is given, so the pre-write
    // `assertWritable()` check is skipped for the pre-existing tests.
    ...(permission ? { queryPermission: vi.fn(async () => permission) } : {}),
  } as unknown as FileSystemFileHandle
  return { handle, createWritable, bump: () => { mtime += 5000 }, getWritten: () => written, setDisk: (b: Uint8Array) => { written = b } }
}

// idb é chamado dentro de writeFile — stub global mínimo p/ jsdom.
// `idbSet` is a spy (not a bare stub) so the pickCreate tests below can
// assert it never touches the 'lastHandle' key.
const idbMocks = vi.hoisted(() => ({
  idbSet: vi.fn(async (_key: string, _value: unknown) => {}),
  idbGet: vi.fn(async (_key: string) => undefined as unknown),
  idbDel: vi.fn(async (_key: string) => {}),
}))
vi.mock('../src/core/idb', () => idbMocks)

// The probe's own logic is permission-probe.test.ts's; here only whether fs.ts asks it, and what it does with the answer.
const probeMocks = vi.hoisted(() => ({
  answered: vi.fn((_shown: boolean) => {}),
  armPromptProbe: vi.fn(async () => null as ((shown: boolean) => void) | null),
  promptCrashHere: vi.fn(async () => null as unknown),
}))
vi.mock('../src/core/permission-probe', () => probeMocks)

beforeEach(() => {
  probeMocks.answered.mockReset()
  probeMocks.armPromptProbe.mockReset().mockResolvedValue(probeMocks.answered)
  probeMocks.promptCrashHere.mockReset().mockResolvedValue(null)
})

test('writeFile ok updates lastModified', async () => {
  const { handle, getWritten } = mockHandle(1000)
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await writeFile(s, new Uint8Array([1, 2]))
  expect(getWritten()).toEqual(new Uint8Array([1, 2]))
  expect(s.lastModified).toBeGreaterThan(1000)
})

test('writeFile detects external change', async () => {
  const { handle, bump } = mockHandle(1000)
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  bump()
  await expect(writeFile(s, new Uint8Array([1]))).rejects.toBeInstanceOf(ExternalChangeError)
})

test('writeFile: an mtime bump over the very bytes it last wrote is not a change', async () => {
  const { handle, bump, getWritten } = mockHandle(1000)
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await writeFile(s, new Uint8Array([1, 2]))
  bump() // a sync client re-touching the file
  await writeFile(s, new Uint8Array([3]))
  expect(getWritten()).toEqual(new Uint8Array([3]))
})

test('writeFile: other bytes of the same length behind a moved mtime are a change', async () => {
  const { handle, bump, setDisk } = mockHandle(1000)
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await writeFile(s, new Uint8Array([1, 2]))
  setDisk(new Uint8Array([2, 1]))
  bump()
  await expect(writeFile(s, new Uint8Array([3]))).rejects.toBeInstanceOf(ExternalChangeError)
})

test('forceWrite ignores external change', async () => {
  const { handle, bump, getWritten } = mockHandle(1000)
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  bump()
  await forceWrite(s, new Uint8Array([9]))
  expect(getWritten()).toEqual(new Uint8Array([9]))
})

test('writeFile rejects with NotAllowedError before touching createWritable when the readwrite grant is missing', async () => {
  const { handle, createWritable } = mockHandle(1000, 'prompt')
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await expect(writeFile(s, new Uint8Array([1]))).rejects.toMatchObject({ name: 'NotAllowedError' })
  expect(createWritable).not.toHaveBeenCalled()
})

test('writeFile proceeds normally when queryPermission reports the grant is live', async () => {
  const { handle, getWritten } = mockHandle(1000, 'granted')
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await writeFile(s, new Uint8Array([5]))
  expect(getWritten()).toEqual(new Uint8Array([5]))
})

test('forceWrite also refuses, with NotAllowedError, when the readwrite grant is missing', async () => {
  const { handle, createWritable } = mockHandle(1000, 'denied')
  const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
  await expect(forceWrite(s, new Uint8Array([1]))).rejects.toMatchObject({ name: 'NotAllowedError' })
  expect(createWritable).not.toHaveBeenCalled()
})

function mockLaunchHandle(permission: 'granted' | 'prompt' | 'denied') {
  const handle = {
    name: 'launched.tmv',
    async getFile() { return { lastModified: 42, async arrayBuffer() { return new Uint8Array([7]).buffer } } },
    async queryPermission() { return permission },
    requestPermission: vi.fn(async () => (permission === 'prompt' ? 'granted' : permission)),
  } as unknown as FileSystemFileHandle
  return handle
}

test('openFromHandle reads the file when permission is already granted', async () => {
  const handle = mockLaunchHandle('granted')
  const result = await openFromHandle(handle)
  expect(result).not.toBeNull()
  expect(result!.session).toEqual({ handle, name: 'launched.tmv', lastModified: 42 })
  expect(result!.bytes).toEqual(new Uint8Array([7]))
})

test('openFromHandle requests permission when not yet granted, then reads', async () => {
  const handle = mockLaunchHandle('prompt')
  const result = await openFromHandle(handle)
  expect(result).not.toBeNull()
  expect(result!.bytes).toEqual(new Uint8Array([7]))
})

test('openFromHandle throws FilePermissionError when permission is denied, without reading the file', async () => {
  const handle = mockLaunchHandle('denied')
  const getFile = vi.spyOn(handle, 'getFile')
  await expect(openFromHandle(handle)).rejects.toBeInstanceOf(FilePermissionError)
  expect(getFile).not.toHaveBeenCalled()
})

test('openFromHandle throws FilePermissionError when the prompt is dismissed without a grant', async () => {
  const handle = mockLaunchHandle('prompt')
  ;(handle.requestPermission as ReturnType<typeof vi.fn>).mockResolvedValueOnce('prompt')
  await expect(openFromHandle(handle)).rejects.toBeInstanceOf(FilePermissionError)
})

test('openFromHandle persists the handle to lastHandle by default (the File Handling API launch path)', async () => {
  idbMocks.idbSet.mockClear()
  const handle = mockLaunchHandle('granted')
  await openFromHandle(handle)
  expect(idbMocks.idbSet).toHaveBeenCalledWith('lastHandle', handle)
})

test('reopenLast opens via openFromHandle without re-persisting lastHandle (persist:false — it already came from that IDB entry)', async () => {
  idbMocks.idbSet.mockClear()
  const handle = mockLaunchHandle('granted')
  idbMocks.idbGet.mockResolvedValueOnce(handle)
  const result = await reopenLast()
  expect(result).not.toBeNull()
  expect(result!.session).toEqual({ handle, name: 'launched.tmv', lastModified: 42 })
  expect(idbMocks.idbSet).not.toHaveBeenCalled()
})

test('reopenLast returns null when there is no stored handle', async () => {
  idbMocks.idbGet.mockResolvedValueOnce(undefined)
  expect(await reopenLast()).toBeNull()
})

test('hasReadWriteAccess only queries: granted is true, anything else false, never a prompt and never a read', async () => {
  for (const [state, expected] of [['granted', true], ['prompt', false], ['denied', false]] as const) {
    const handle = mockLaunchHandle(state)
    const getFile = vi.spyOn(handle, 'getFile')
    expect(await hasReadWriteAccess(handle)).toBe(expected)
    expect(handle.requestPermission).not.toHaveBeenCalled()
    expect(getFile).not.toHaveBeenCalled()
  }
})

test('openFromHandle with prompt off (auto-reopen, no click) reads an already granted file', async () => {
  const handle = mockLaunchHandle('granted')
  const result = await openFromHandle(handle, false, false)
  expect(result!.bytes).toEqual(new Uint8Array([7]))
})

test('openFromHandle with prompt off never asks: a grant not already there is a FilePermissionError', async () => {
  const handle = mockLaunchHandle('prompt')
  await expect(openFromHandle(handle, false, false)).rejects.toBeInstanceOf(FilePermissionError)
  expect(handle.requestPermission).not.toHaveBeenCalled()
})

test('openFromHandle: a prompt refused for want of a click (an OS-launched file) is PermissionNeedsClickError, naming the file', async () => {
  const handle = mockLaunchHandle('prompt')
  ;(handle.requestPermission as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
    Object.assign(new Error("Failed to execute 'requestPermission' on 'FileSystemHandle': User activation is required to request permissions."), { name: 'SecurityError' })
  )
  const failure = await openFromHandle(handle).catch((e: unknown) => e)
  expect(failure).toBeInstanceOf(PermissionNeedsClickError)
  expect((failure as PermissionNeedsClickError).fileName).toBe('launched.tmv')
})

test('openFromHandle reports a file moved, renamed or deleted since as FileMissingError', async () => {
  const handle = mockLaunchHandle('granted')
  vi.spyOn(handle, 'getFile').mockRejectedValue(Object.assign(new Error('gone'), { name: 'NotFoundError' }))
  await expect(openFromHandle(handle)).rejects.toBeInstanceOf(FileMissingError)
})

test('openFromHandle passes any other read failure through unchanged', async () => {
  const handle = mockLaunchHandle('granted')
  const failure = Object.assign(new Error('busy'), { name: 'NotReadableError' })
  vi.spyOn(handle, 'getFile').mockRejectedValue(failure)
  await expect(openFromHandle(handle)).rejects.toBe(failure)
})

test('sameEntry delegates to handle.isSameEntry', async () => {
  const isSameEntry = vi.fn(async () => true)
  const handleA = { isSameEntry } as unknown as FileSystemFileHandle
  const handleB = {} as unknown as FileSystemFileHandle
  const s1: FileSession = { handle: handleA, name: 'x.tmv', lastModified: 1 }
  const s2: FileSession = { handle: handleB, name: 'x.tmv', lastModified: 1 }
  expect(await sameEntry(s1, s2)).toBe(true)
  expect(isSameEntry).toHaveBeenCalledWith(handleB)
})

test('sameEntry false when either session has no handle (fallback mode)', async () => {
  const withHandle: FileSession = { handle: mockLaunchHandle('granted'), name: 'x.tmv', lastModified: 1 }
  const fallback: FileSession = { handle: null, name: 'x.tmv', lastModified: 1 }
  expect(await sameEntry(withHandle, fallback)).toBe(false)
  expect(await sameEntry(fallback, fallback)).toBe(false)
})

// --- pickCreate -------------------------------------------------------------
function stubSaveFilePicker(result: FileSystemFileHandle | Error) {
  const picker = vi.fn(async (_options?: SaveFilePickerOptions): Promise<FileSystemFileHandle> => {
    if (result instanceof Error) throw result
    return result
  })
  window.showSaveFilePicker = picker
  return picker
}

beforeEach(() => {
  idbMocks.idbSet.mockClear()
  idbMocks.idbGet.mockClear()
})

test('pickCreate does not repoint lastHandle: the picked file is still empty until its first write', async () => {
  // Cancelling the create flow's password prompt used to leave lastHandle on a
  // 0-byte file, which "reopen last" then reported as corrupt. writeFile /
  // forceWrite set the pointer once real bytes are on disk.
  const { handle } = mockHandle(1000)
  stubSaveFilePicker(handle)
  const session = await pickCreate('team-tracker.tmv')
  expect(session!.handle).toBe(handle)
  expect(idbMocks.idbSet).not.toHaveBeenCalled()
})

test('writeFile repoints lastHandle once the bytes are written', async () => {
  const { handle } = mockHandle(1000)
  await writeFile({ handle, name: 'x.tmv', lastModified: 1000 }, new Uint8Array([1]))
  expect(idbMocks.idbSet).toHaveBeenCalledWith('lastHandle', handle)
})

describe('the lastHandle pointer is best-effort', () => {
  beforeEach(() => {
    idbMocks.idbSet.mockReset()
    idbMocks.idbSet.mockRejectedValue(new DOMException('quota', 'QuotaExceededError'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    idbMocks.idbSet.mockReset()
    idbMocks.idbSet.mockResolvedValue(undefined)
    vi.restoreAllMocks()
  })

  test('writeFile still succeeds (bytes on disk, lastModified advanced) when IndexedDB rejects', async () => {
    const { handle, getWritten } = mockHandle(1000)
    const s: FileSession = { handle, name: 'x.tmv', lastModified: 1000 }
    await expect(writeFile(s, new Uint8Array([4]))).resolves.toBeUndefined()
    expect(getWritten()).toEqual(new Uint8Array([4]))
    expect(s.lastModified).toBeGreaterThan(1000)
    expect(console.error).toHaveBeenCalled()
  })

  test('forceWrite still succeeds when IndexedDB rejects', async () => {
    const { handle, getWritten } = mockHandle(1000)
    await expect(forceWrite({ handle, name: 'x.tmv', lastModified: 1 }, new Uint8Array([6]))).resolves.toBeUndefined()
    expect(getWritten()).toEqual(new Uint8Array([6]))
  })

  test('openFromHandle still returns the file when IndexedDB rejects', async () => {
    const result = await openFromHandle(mockLaunchHandle('granted'))
    expect(result!.bytes).toEqual(new Uint8Array([7]))
  })

  test('pickOpen still returns the file when IndexedDB rejects', async () => {
    const handle = mockLaunchHandle('granted')
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: vi.fn(async () => [handle]) })
    try {
      const result = await pickOpen()
      expect(result!.session.handle).toBe(handle)
      expect(result!.bytes).toEqual(new Uint8Array([7]))
    } finally {
      delete (window as unknown as Record<string, unknown>).showOpenFilePicker
    }
  })
})

describe('external-change detection compares content when only the mtime differs', () => {
  /** A handle whose on-disk bytes and mtime the test controls independently. */
  function diskHandle(initial: Uint8Array, mtime: number) {
    let bytes = initial
    let m = mtime
    const handle = {
      name: 'x.tmv',
      async getFile() { const b = bytes; return { lastModified: m, size: b.length, async arrayBuffer() { return b.slice().buffer } } },
      async createWritable() { return { async write(b: Uint8Array) { bytes = b }, async close() { m += 1000 } } },
    } as unknown as FileSystemFileHandle
    return { handle, touch: () => { m += 5000 }, replace: (b: Uint8Array) => { bytes = b; m += 5000 }, current: () => bytes }
  }

  test('a touched-but-identical file (cloud sync, antivirus) is not a conflict', async () => {
    const disk = diskHandle(new Uint8Array([1, 2, 3]), 1000)
    const s: FileSession = { handle: disk.handle, name: 'x.tmv', lastModified: 1000 }
    await writeFile(s, new Uint8Array([1, 2, 3])) // records what is on disk
    disk.touch()
    await expect(writeFile(s, new Uint8Array([9, 9]))).resolves.toBeUndefined()
    expect(disk.current()).toEqual(new Uint8Array([9, 9]))
  })

  test('a file whose content really changed still conflicts', async () => {
    const disk = diskHandle(new Uint8Array([1, 2, 3]), 1000)
    const s: FileSession = { handle: disk.handle, name: 'x.tmv', lastModified: 1000 }
    await writeFile(s, new Uint8Array([1, 2, 3]))
    disk.replace(new Uint8Array([1, 2, 4])) // same length, different byte
    await expect(writeFile(s, new Uint8Array([9]))).rejects.toBeInstanceOf(ExternalChangeError)
    expect(disk.current()).toEqual(new Uint8Array([1, 2, 4]))
  })

  test('a changed length conflicts without needing a byte compare', async () => {
    const disk = diskHandle(new Uint8Array([1, 2, 3]), 1000)
    const s: FileSession = { handle: disk.handle, name: 'x.tmv', lastModified: 1000 }
    await writeFile(s, new Uint8Array([1, 2, 3]))
    disk.replace(new Uint8Array([1, 2, 3, 4]))
    await expect(writeFile(s, new Uint8Array([9]))).rejects.toBeInstanceOf(ExternalChangeError)
  })

  test('with no known baseline (nothing read or written yet) an mtime change still conflicts', async () => {
    const disk = diskHandle(new Uint8Array([1]), 1000)
    const s: FileSession = { handle: disk.handle, name: 'x.tmv', lastModified: 1000 }
    disk.touch()
    await expect(writeFile(s, new Uint8Array([2]))).rejects.toBeInstanceOf(ExternalChangeError)
  })

  test('the baseline follows readCurrent (a reload), so the next touch-only change is also tolerated', async () => {
    const disk = diskHandle(new Uint8Array([5, 5]), 1000)
    const s: FileSession = { handle: disk.handle, name: 'x.tmv', lastModified: 1 }
    await readCurrent(s)
    disk.touch()
    await expect(writeFile(s, new Uint8Array([6]))).resolves.toBeUndefined()
  })
})

describe('downloadFallback', () => {
  test('keeps the blob URL alive long enough for Firefox/Safari to start the download', () => {
    vi.useFakeTimers()
    const create = vi.fn(() => 'blob:x')
    const revoke = vi.fn()
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke })
    try {
      downloadFallback('a.tmv', new Uint8Array([1]))
      vi.advanceTimersByTime(1000)
      expect(revoke).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60_000)
      expect(revoke).toHaveBeenCalledWith('blob:x')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the permission prompt, watched, and the picker where it crashed the browser', () => {
  const crashed = { browser: 'Microsoft Edge 158', count: 1, lastAt: 1 }
  let picker: ReturnType<typeof vi.fn>
  beforeEach(() => {
    picker = vi.fn()
    ;(window as unknown as { showOpenFilePicker: unknown }).showOpenFilePicker = picker
  })
  afterEach(() => {
    delete (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker
  })

  test('a prompt shown is armed first and reported answered', async () => {
    const handle = mockLaunchHandle('prompt')
    await openFromHandle(handle)
    expect(probeMocks.armPromptProbe).toHaveBeenCalledTimes(1)
    expect(probeMocks.answered).toHaveBeenCalledWith(true)
  })

  test('a prompt that threw (never shown) is reported as such, so its probe goes at once', async () => {
    const handle = mockLaunchHandle('prompt')
    ;(handle.requestPermission as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('no click'), { name: 'SecurityError' }))
    await openFromHandle(handle).catch(() => {})
    expect(probeMocks.answered).toHaveBeenCalledWith(false)
  })

  test('access already there: no prompt, no probe, no picker — even where the prompt crashed', async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    const handle = mockLaunchHandle('granted')
    expect((await openFromHandle(handle))!.bytes).toEqual(new Uint8Array([7]))
    expect(probeMocks.armPromptProbe).not.toHaveBeenCalled()
    expect(picker).not.toHaveBeenCalled()
  })

  test("where the prompt crashed: the picker opens in the file's folder instead, and the file picked there opens", async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    const handle = mockLaunchHandle('prompt')
    const picked = mockLaunchHandle('granted')
    picker.mockResolvedValue([picked])
    const result = await openFromHandle(handle)
    expect(handle.requestPermission).not.toHaveBeenCalled()
    expect(probeMocks.armPromptProbe).not.toHaveBeenCalled()
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ startIn: handle, mode: 'readwrite' }))
    expect(result!.session.handle).toBe(picked)
  })

  test('where the prompt crashed: cancelling the picker opens nothing', async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    picker.mockRejectedValue(new DOMException('cancelled', 'AbortError'))
    expect(await openFromHandle(mockLaunchHandle('prompt'))).toBeNull()
  })

  test('where the prompt crashed, with no click to open the picker from (an OS launch): a click is asked for, saying the picker will open', async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    picker.mockRejectedValue(Object.assign(new Error('no click'), { name: 'SecurityError' }))
    const failure = await openFromHandle(mockLaunchHandle('prompt')).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(PermissionNeedsClickError)
    expect((failure as PermissionNeedsClickError).repick).toBe(true)
  })

  test('where the prompt crashed, a folder or file that is gone reads as FileMissingError', async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    picker.mockRejectedValue(Object.assign(new Error('gone'), { name: 'NotFoundError' }))
    await expect(openFromHandle(mockLaunchHandle('prompt'))).rejects.toBeInstanceOf(FileMissingError)
  })

  test('the auto-reopen (prompt off) never opens the picker either', async () => {
    probeMocks.promptCrashHere.mockResolvedValue(crashed)
    await expect(openFromHandle(mockLaunchHandle('prompt'), false, false)).rejects.toBeInstanceOf(FilePermissionError)
    expect(picker).not.toHaveBeenCalled()
  })

  describe('requestWriteAccess ("Grant access…" mid-session)', () => {
    const copyBytes = vi.fn(async () => new Uint8Array([5, 5]))
    beforeEach(() => { copyBytes.mockClear() })

    type WriteHandle = FileSystemFileHandle & { queryPermission: ReturnType<typeof vi.fn>; requestPermission: ReturnType<typeof vi.fn> }
    const writeHandle = (state: PermissionState, request: PermissionState = 'granted'): WriteHandle => ({
      name: 'x.tmv',
      queryPermission: vi.fn(async () => state),
      requestPermission: vi.fn(async () => request),
      isSameEntry: vi.fn(async () => false),
    }) as unknown as WriteHandle
    const sessionOf = (handle: FileSystemFileHandle): FileSession => ({ handle, name: 'x.tmv', lastModified: 1 })

    test('already granted: granted without asking', async () => {
      const handle = writeHandle('granted')
      expect(await requestWriteAccess(sessionOf(handle), { copyBytes })).toBe('granted')
      expect(handle.requestPermission).not.toHaveBeenCalled()
    })

    test('otherwise the watched prompt decides', async () => {
      expect(await requestWriteAccess(sessionOf(writeHandle('prompt', 'granted')), { copyBytes })).toBe('granted')
      expect(await requestWriteAccess(sessionOf(writeHandle('prompt', 'denied')), { copyBytes })).toBe('denied')
      expect(probeMocks.armPromptProbe).toHaveBeenCalledTimes(2)
    })

    describe('where the prompt crashed: the save picker, the only picker that grants writing a file', () => {
      /**
       * Chromium's rules, as its permission context has them: one grant per path, shared by every handle to it; a
       * file the open picker hands back gets no write grant (only directory pickers ask for one); the save picker
       * grants writing and empties the file it was pointed at.
       */
      function disk(initial: Uint8Array) {
        const files = new Map<string, { bytes: Uint8Array; mtime: number; write: PermissionState }>()
        files.set('x.tmv', { bytes: initial, mtime: 1000, write: 'prompt' })
        const handleTo = (path: string): FileSystemFileHandle => ({
          name: path,
          async getFile() { const f = files.get(path)!; return { lastModified: f.mtime, size: f.bytes.length, async arrayBuffer() { return f.bytes.slice().buffer } } },
          async createWritable() {
            const f = files.get(path)!
            if (f.write !== 'granted') throw new DOMException('no', 'NotAllowedError')
            return { async write(b: Uint8Array) { f.bytes = b }, async close() { f.mtime += 1000 } }
          },
          async queryPermission(d?: { mode?: string }) { return d?.mode === 'readwrite' ? files.get(path)!.write : 'granted' },
          requestPermission: vi.fn(),
          async isSameEntry(other: FileSystemFileHandle) { return other.name === path },
        }) as unknown as FileSystemFileHandle
        let pickName: string | undefined
        const savePicker = vi.fn(async (o?: SaveFilePickerOptions) => {
          const path = pickName ?? o!.suggestedName!
          const f = files.get(path)
          if (f) { f.bytes = new Uint8Array(); f.mtime += 1; f.write = 'granted' } else files.set(path, { bytes: new Uint8Array(), mtime: 1, write: 'granted' })
          return handleTo(path)
        })
        window.showSaveFilePicker = savePicker
        return {
          handle: handleTo('x.tmv'),
          savePicker,
          file: (path = 'x.tmv') => files.get(path),
          pick: (name: string) => { pickName = name },
          addFile: (path: string, bytes: Uint8Array) => files.set(path, { bytes, mtime: 1, write: 'prompt' }),
          changeExternally: (b: Uint8Array) => { const f = files.get('x.tmv')!; f.bytes = b; f.mtime += 5000 },
        }
      }
      /** A session that last read `bytes` from the file. */
      async function opened(d: ReturnType<typeof disk>): Promise<FileSession> {
        const s: FileSession = { handle: d.handle, name: 'x.tmv', lastModified: 0 }
        await readCurrent(s)
        return s
      }
      beforeEach(() => { probeMocks.promptCrashHere.mockResolvedValue(crashed) })

      test('picking the same file grants writing it; the file left empty must be written whole', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        expect(await requestWriteAccess(s, { copyBytes })).toBe('rewrite')
        expect(d.savePicker).toHaveBeenCalledWith(expect.objectContaining({ startIn: d.handle, suggestedName: 'x.tmv' }))
        expect(picker).not.toHaveBeenCalled()
        expect(d.handle.requestPermission).not.toHaveBeenCalled()
        // The emptied file is what the session now knows: the write that follows is not taken for an external change.
        await writeFile(s, new Uint8Array([9]))
        expect(d.file()!.bytes).toEqual(new Uint8Array([9]))
        expect(copyBytes).not.toHaveBeenCalled()
      })

      test('a file changed outside since it was read is not emptied: the conflict comes first', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        d.changeExternally(new Uint8Array([4, 4]))
        await expect(requestWriteAccess(s, { copyBytes })).rejects.toBeInstanceOf(ExternalChangeError)
        expect(d.savePicker).not.toHaveBeenCalled()
        expect(d.file()!.bytes).toEqual(new Uint8Array([4, 4]))
      })

      test('a file only touched (same content, newer mtime) is not a conflict', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        d.changeExternally(new Uint8Array([1, 2, 3]))
        expect(await requestWriteAccess(s, { copyBytes })).toBe('rewrite')
      })

      test('discardExternal (the conflict modal\'s Overwrite) goes ahead over an external change', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        d.changeExternally(new Uint8Array([4, 4]))
        expect(await requestWriteAccess(s, { copyBytes, discardExternal: true })).toBe('rewrite')
      })

      test('another file picked gets a copy of the document instead of staying empty; the open file is not granted', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        d.addFile('other.tmv', new Uint8Array([8]))
        const s = await opened(d)
        d.pick('other.tmv')
        expect(await requestWriteAccess(s, { copyBytes })).toBe('denied')
        expect(d.file('other.tmv')!.bytes).toEqual(new Uint8Array([5, 5]))
        expect(d.file()!.bytes).toEqual(new Uint8Array([1, 2, 3]))
        expect(s.handle).toBe(d.handle)
      })

      test('the picker cancelled grants nothing and empties nothing', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        d.savePicker.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'))
        expect(await requestWriteAccess(s, { copyBytes })).toBe('denied')
        expect(d.file()!.bytes).toEqual(new Uint8Array([1, 2, 3]))
      })

      test('without read access the file cannot be checked first, so the picker is not opened', async () => {
        const d = disk(new Uint8Array([1, 2, 3]))
        const s = await opened(d)
        ;(d.handle as unknown as { queryPermission: unknown }).queryPermission = async () => 'prompt'
        expect(await requestWriteAccess(s, { copyBytes })).toBe('denied')
        expect(d.savePicker).not.toHaveBeenCalled()
      })
    })
  })
})

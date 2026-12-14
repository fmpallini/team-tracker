import { encryptDocument, decryptDocument, resetSessionKey, WrongPasswordError, CorruptFileError, serializePlain, parsePlain, looksLikeTmv, parsePlainWithVersion, decryptDocumentWithVersion } from '../src/core/crypto'
import { createEmptyDocument, SCHEMA_VERSION, SchemaTooNewError } from '../src/core/document'

test('round-trip', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytes = await encryptDocument(doc, 's3cret')
  expect(await decryptDocument(bytes, 's3cret')).toEqual(doc)
}, 20000)

test('wrong password', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'right')
  await expect(decryptDocument(bytes, 'wrong')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('same password typed with different Unicode normalization still opens the file', async () => {
  // pt-BR passwords routinely carry accents. The same visible password can
  // arrive as a different JS string depending on OS/keyboard/IME composition
  // (NFC vs NFD) even though the user typed identically-looking characters.
  const nfc = 'café'.normalize('NFC')
  const nfd = 'café'.normalize('NFD')
  expect(nfc).not.toBe(nfd) // sanity: these really are distinct JS strings
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), nfc)
  await expect(decryptDocument(bytes, nfd)).resolves.toBeTruthy()
}, 20000)

test('corrupted body', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  const last = bytes.length - 1
  bytes[last] = bytes[last]! ^ 0xff
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
}, 20000)

test('bad magic', async () => {
  await expect(decryptDocument(new Uint8Array(100), 'pw')).rejects.toBeInstanceOf(CorruptFileError)
})

test('same-password saves reuse the derived key (only one PBKDF2 derivation)', async () => {
  const spy = vi.spyOn(crypto.subtle, 'deriveKey')
  const doc = createEmptyDocument('pt-BR')
  await encryptDocument(doc, 'cache-me')
  const callsAfterFirst = spy.mock.calls.length
  await encryptDocument(doc, 'cache-me')
  await encryptDocument(doc, 'cache-me')
  expect(spy.mock.calls.length).toBe(callsAfterFirst)
  spy.mockRestore()
}, 20000)

test('a password change invalidates the cached key (fresh PBKDF2 derivation)', async () => {
  const doc = createEmptyDocument('pt-BR')
  await encryptDocument(doc, 'first-pw')
  const spy = vi.spyOn(crypto.subtle, 'deriveKey')
  await encryptDocument(doc, 'second-pw')
  expect(spy).toHaveBeenCalledTimes(1)
  spy.mockRestore()
}, 20000)

test('decrypting with the same password+salt just used to encrypt reuses the cached key', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytes = await encryptDocument(doc, 'round-trip-cache')
  const spy = vi.spyOn(crypto.subtle, 'deriveKey')
  expect(await decryptDocument(bytes, 'round-trip-cache')).toEqual(doc)
  expect(spy).not.toHaveBeenCalled()
  spy.mockRestore()
}, 20000)

test('resetSessionKey forces a fresh salt for a new document under the same password (closeFile -> create new)', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytesA = await encryptDocument(doc, 'shared-pw')
  const saltA = bytesA.slice(5, 21)

  resetSessionKey()

  const bytesB = await encryptDocument(doc, 'shared-pw')
  const saltB = bytesB.slice(5, 21)
  expect(saltB).not.toEqual(saltA)
}, 20000)

test('without resetSessionKey, a new document under the same password would wrongly inherit the old salt', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytesA = await encryptDocument(doc, 'no-reset-pw')
  const saltA = bytesA.slice(5, 21)

  // No resetSessionKey() call here — demonstrates the bug resetSessionKey
  // exists to prevent: without it, two unrelated documents under the same
  // password would silently share a salt (and thus a key).
  const bytesB = await encryptDocument(doc, 'no-reset-pw')
  const saltB = bytesB.slice(5, 21)
  expect(saltB).toEqual(saltA)

  resetSessionKey() // don't leak this test's cache into whichever runs next
}, 20000)

// --- Field-by-field tamper matrix ---------------------------------------
// Layout: magic(0-3) version(4) salt(5-20) ivKcv(21-32) kcv(33-64) ivData(65-76) data(77+)

test('tampering the salt makes the key-check block fail authentication (reported as wrong password)', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[10] = bytes[10]! ^ 0xff // inside salt range
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('tampering the key-check IV fails GCM auth on the key-check block (reported as wrong password)', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[25] = bytes[25]! ^ 0xff // inside ivKcv range
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('tampering the key-check ciphertext fails GCM auth on the key-check block (reported as wrong password)', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[40] = bytes[40]! ^ 0xff // inside kcv range
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('tampering the data IV passes the key-check but fails the body decrypt (reported as corrupt)', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[70] = bytes[70]! ^ 0xff // inside ivData range, past the key-check block
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
}, 20000)

test('format version mismatch is reported as corrupt, not wrong password', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[4] = 99
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
}, 20000)

test('single-byte magic corruption is reported as corrupt', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  bytes[0] = bytes[0]! ^ 0xff
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
}, 20000)

test('truncated file (header cut short) is reported as corrupt, not a crash', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  for (const cut of [0, 1, 5, 21, 33, 65, 77]) {
    await expect(decryptDocument(bytes.slice(0, cut), 'pw')).rejects.toBeInstanceOf(CorruptFileError)
  }
}, 20000)

test('empty file is reported as corrupt, not a crash', async () => {
  await expect(decryptDocument(new Uint8Array(0), 'pw')).rejects.toBeInstanceOf(CorruptFileError)
})

test('decryptDocument rejects a password-less (TMV-PLAIN) file as corrupt — the two format sniffers are mutually exclusive', async () => {
  // The reverse of "parsePlain returns null for encrypted-file bytes": a
  // plain file starts "TMV-PLAIN\n", so bytes[3] is '-' (0x2d) not '1'
  // (0x31) — magic check fails before any password work.
  const plain = await serializePlain(createEmptyDocument('pt-BR'))
  await expect(decryptDocument(plain, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
})

test('a newer-schema payload inside an ENCRYPTED file surfaces as SchemaTooNewError, not CorruptFileError', async () => {
  // decryptDocument's catch only maps SyntaxError to corrupt; migrate()'s
  // SchemaTooNewError must pass straight through so the user is told to
  // upgrade rather than that their file is broken. The plain path already
  // has this test — this is the encrypted path.
  const future = { ...createEmptyDocument('en-US'), schemaVersion: SCHEMA_VERSION + 1 }
  const bytes = await encryptDocument(future as ReturnType<typeof createEmptyDocument>, 'pw')
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(SchemaTooNewError)
}, 20000)

test('parsePlain throws CorruptFileError when only the tag is present and the body is empty', () => {
  expect(() => parsePlain(new TextEncoder().encode('TMV-PLAIN\n'))).toThrow(CorruptFileError)
})

test('parsePlain returns null when the buffer is shorter than the tag itself', () => {
  expect(parsePlain(new TextEncoder().encode('TMV-P'))).toBeNull()
})

// --- Password edge cases -------------------------------------------------

test('empty-string password round-trips and is distinguishable from a non-empty one', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytes = await encryptDocument(doc, '')
  await expect(decryptDocument(bytes, '')).resolves.toEqual(doc)
  await expect(decryptDocument(bytes, 'x')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('very long password round-trips', async () => {
  const doc = createEmptyDocument('pt-BR')
  const longPw = 'p'.repeat(10_000)
  const bytes = await encryptDocument(doc, longPw)
  await expect(decryptDocument(bytes, longPw)).resolves.toEqual(doc)
}, 20000)

test('leading/trailing whitespace is significant — not trimmed away', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  await expect(decryptDocument(bytes, ' pw')).rejects.toBeInstanceOf(WrongPasswordError)
  await expect(decryptDocument(bytes, 'pw ')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('password is case-sensitive', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'Password')
  await expect(decryptDocument(bytes, 'password')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('emoji/surrogate-pair passwords round-trip', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytes = await encryptDocument(doc, '🔒🚀pw')
  await expect(decryptDocument(bytes, '🔒🚀pw')).resolves.toEqual(doc)
}, 20000)

// --- Concurrency ----------------------------------------------------------

test('concurrent decrypts of two different files under different passwords do not cross-contaminate the session key cache', async () => {
  resetSessionKey()
  const docA = createEmptyDocument('pt-BR')
  const docB = createEmptyDocument('en-US')
  const bytesA = await encryptDocument(docA, 'password-a')
  resetSessionKey()
  const bytesB = await encryptDocument(docB, 'password-b')

  const [resA, resB] = await Promise.all([
    decryptDocument(bytesA, 'password-a'),
    decryptDocument(bytesB, 'password-b'),
  ])
  expect(resA).toEqual(docA)
  expect(resB).toEqual(docB)
  resetSessionKey()
}, 20000)

test('a wrong-password attempt racing a correct one does not poison the cache for the correct attempt', async () => {
  resetSessionKey()
  const doc = createEmptyDocument('pt-BR')
  const bytes = await encryptDocument(doc, 'right-pw')
  resetSessionKey()

  const results = await Promise.allSettled([
    decryptDocument(bytes, 'wrong-pw'),
    decryptDocument(bytes, 'right-pw'),
  ])
  expect(results[0]!.status).toBe('rejected')
  expect(results[1]).toEqual({ status: 'fulfilled', value: doc })
  resetSessionKey()
}, 20000)

/**
 * A v2 file built byte by byte, not by encryptDocument, so a test can reach the failures past the key check that
 * encryptDocument never writes. The right password passes the key check; the body is `plain` sealed under the same
 * key, with the IV the header names (`authentic`) or with another one, which fails GCM auth.
 */
async function handBuiltV2(password: string, plain: string, authentic: boolean): Promise<{ bytes: Uint8Array; salt: Uint8Array }> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const ivKcv = crypto.getRandomValues(new Uint8Array(12)), ivData = crypto.getRandomValues(new Uint8Array(12))
  const kcv = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivKcv }, key, new Uint8Array(16)))
  const sealIv = authentic ? ivData : crypto.getRandomValues(new Uint8Array(12))
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: sealIv }, key, new TextEncoder().encode(plain)))
  const out = new Uint8Array(77 + 4 + data.length)
  out.set([0x54, 0x4d, 0x56, 0x31, 2], 0); out.set(salt, 5); out.set(ivKcv, 21); out.set(kcv, 33); out.set(ivData, 65)
  new DataView(out.buffer).setUint32(77, data.length, false)
  out.set(data, 81)
  return { bytes: out, salt }
}

// Past the key check the session cache holds the failed file's {password, salt}. If a corrupt body left it there, the
// next new document under the same password would be written with that unrelated file's salt (see resetSessionKey).
test.each([
  ['fails GCM auth', '{"doc":{}}', false],
  ['decrypts but is not JSON', 'not json {', true],
] as const)('a body that %s past a passing key check is corrupt, and the session key cache is restored', async (_label, plain, authentic) => {
  resetSessionKey()
  const { bytes, salt } = await handBuiltV2('pw', plain, authentic)
  await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
  const fresh = await encryptDocument(createEmptyDocument('en-US'), 'pw')
  expect(Array.from(fresh.slice(5, 21))).not.toEqual(Array.from(salt))
  resetSessionKey()
}, 30000)

// --- Plain (password-less) file format ---

test('serializePlain/parsePlain round-trip', async () => {
  const doc = createEmptyDocument('pt-BR')
  const bytes = await serializePlain(doc)
  expect(parsePlain(bytes)).toEqual(doc)
})

test('serializePlain output starts with the ASCII TMV-PLAIN2 tag and a readable one-line envelope', async () => {
  const doc = createEmptyDocument('en-US')
  const bytes = await serializePlain(doc)
  const text = new TextDecoder().decode(bytes)
  expect(text.startsWith('TMV-PLAIN2\n')).toBe(true)
  const line = text.slice('TMV-PLAIN2\n'.length).split('\n')[0]!
  expect(JSON.parse(line)).toEqual({ doc, index: {} })
})

test('parsePlain returns null for encrypted-file bytes (no tag match)', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  expect(parsePlain(bytes)).toBeNull()
})

test('parsePlain returns null for garbage/empty bytes', () => {
  expect(parsePlain(new Uint8Array(0))).toBeNull()
  expect(parsePlain(new TextEncoder().encode('not a tmv file'))).toBeNull()
})

test('parsePlain throws CorruptFileError when the tag matches but the JSON body is broken', () => {
  const bytes = new TextEncoder().encode('TMV-PLAIN\n{not valid json')
  expect(() => parsePlain(bytes)).toThrow(CorruptFileError)
})

test('parsePlain runs migrate() on an old-schema plain payload', () => {
  const oldDoc = { ...createEmptyDocument('en-US'), schemaVersion: 1 }
  delete (oldDoc.nav as any).teamSplit
  const bytes = new TextEncoder().encode('TMV-PLAIN\n' + JSON.stringify(oldDoc))
  const parsed = parsePlain(bytes)
  expect(parsed?.schemaVersion).toBe(SCHEMA_VERSION)
  expect(parsed?.nav.teamSplit).toEqual({})
})

test('parsePlain rejects a plain file claiming a newer schema than this build supports', () => {
  const futureDoc = { ...createEmptyDocument('en-US'), schemaVersion: SCHEMA_VERSION + 1 }
  const bytes = new TextEncoder().encode('TMV-PLAIN\n' + JSON.stringify(futureDoc))
  expect(() => parsePlain(bytes)).toThrow(SchemaTooNewError)
})

// Open-time variants that also report the file's pre-migration schema
// version. They decrypt/parse exactly once — the separate "peek"
// helpers they replaced repeated the whole AES decrypt and JSON.parse of the
// document on every open.
test('decryptDocumentWithVersion returns the migrated doc and the pre-migration schema version', async () => {
  const oldDoc = { ...createEmptyDocument('pt-BR'), schemaVersion: SCHEMA_VERSION - 1 }
  const bytes = await encryptDocument(oldDoc, 'pw')
  const { doc, preSchemaVersion } = await decryptDocumentWithVersion(bytes, 'pw')
  expect(preSchemaVersion).toBe(SCHEMA_VERSION - 1)
  expect(doc.schemaVersion).toBe(SCHEMA_VERSION)
}, 20000)

test('decryptDocumentWithVersion decrypts the payload only once', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'pw')
  const spy = vi.spyOn(crypto.subtle, 'decrypt')
  try {
    const { preSchemaVersion } = await decryptDocumentWithVersion(bytes, 'pw')
    expect(preSchemaVersion).toBe(SCHEMA_VERSION)
    // One key-check block + one payload.
    expect(spy).toHaveBeenCalledTimes(2)
  } finally {
    spy.mockRestore()
  }
}, 20000)

test('decryptDocumentWithVersion rejects with WrongPasswordError, same as decryptDocument', async () => {
  const bytes = await encryptDocument(createEmptyDocument('pt-BR'), 'right')
  await expect(decryptDocumentWithVersion(bytes, 'wrong')).rejects.toBeInstanceOf(WrongPasswordError)
}, 20000)

test('parsePlainWithVersion returns the migrated doc and the pre-migration schema version', async () => {
  const oldDoc = { ...createEmptyDocument('en-US'), schemaVersion: SCHEMA_VERSION - 1 }
  const result = parsePlainWithVersion(await serializePlain(oldDoc))
  expect(result?.preSchemaVersion).toBe(SCHEMA_VERSION - 1)
  expect(result?.doc.schemaVersion).toBe(SCHEMA_VERSION)
})

test('parsePlainWithVersion returns null for a non-plain (encrypted) file', async () => {
  const bytes = await encryptDocument(createEmptyDocument('en-US'), 'pw')
  expect(parsePlainWithVersion(bytes)).toBeNull()
}, 20000)

test('parsePlainWithVersion throws CorruptFileError for a plain file with corrupt JSON, same as parsePlain', () => {
  const bytes = new TextEncoder().encode('TMV-PLAIN\n{not json')
  expect(() => parsePlainWithVersion(bytes)).toThrow(CorruptFileError)
})

describe('shape validation on load (gap 4)', () => {
  /** A doc whose teams array holds a member with a non-string id. */
  function gutted(): Record<string, unknown> {
    const d = createEmptyDocument('en-US') as unknown as Record<string, unknown>
    ;(d.teams as unknown[]).push({
      id: 't1', name: 'Alpha', emoji: '🙂',
      stakeholders: [], members: [{ id: null, name: 'Ann', role: '', parentId: null, order: 0, notes: '' }],
      actionItems: [], milestones: [], risks: [], dailyNotes: {},
    })
    return d
  }

  it('parsePlain refuses a structurally invalid plain file, naming the path', () => {
    const bytes = new TextEncoder().encode('TMV-PLAIN\n' + JSON.stringify(gutted()))
    let caught: unknown
    try { parsePlain(bytes) } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(CorruptFileError)
    expect((caught as CorruptFileError).path).toBe('teams[0].members[0].id')
  })

  it('decryptDocument refuses a structurally invalid encrypted file', async () => {
    resetSessionKey()
    const bytes = await encryptDocument(gutted() as never, 'pw')
    resetSessionKey()
    await expect(decryptDocument(bytes, 'pw')).rejects.toBeInstanceOf(CorruptFileError)
  })

  it('still round-trips a valid document unchanged', async () => {
    resetSessionKey()
    const doc = createEmptyDocument('en-US')
    const bytes = await encryptDocument(doc, 'pw')
    resetSessionKey()
    await expect(decryptDocument(bytes, 'pw')).resolves.toEqual(doc)
  })

  it('leaves path undefined on a genuinely unreadable file', async () => {
    let caught: unknown
    try { await decryptDocument(new Uint8Array(100), 'pw') } catch (e) { caught = e }
    expect(caught).toBeInstanceOf(CorruptFileError)
    expect((caught as CorruptFileError).path).toBeUndefined()
  })
})

test('a failed open attempt does not leak its file\'s salt into a later new file', async () => {
  // File A is encrypted under a password the user then gets wrong. Typing the
  // wrong password "x" must not leave {x, A's salt} cached, or a brand-new
  // file B created under "x" would be written with A's salt.
  const a = await encryptDocument(createEmptyDocument('pt-BR'), 'right')
  resetSessionKey()
  await expect(decryptDocument(a, 'x')).rejects.toBeInstanceOf(WrongPasswordError)
  const b = await encryptDocument(createEmptyDocument('pt-BR'), 'x')
  expect(Array.from(b.slice(5, 21))).not.toEqual(Array.from(a.slice(5, 21)))
}, 30000)

describe('looksLikeTmv', () => {
  test('true for real encrypted output', async () => {
    expect(looksLikeTmv(await encryptDocument(createEmptyDocument('en-US'), 'pw'))).toBe(true)
  }, 20000)

  test.each([
    ['an empty file', new Uint8Array(0)],
    ['a few bytes', new Uint8Array([0x54, 0x4d, 0x56])],
    ['a long file with the wrong magic', new Uint8Array(200).fill(7)],
    ['a plain-text file', new TextEncoder().encode('hello world, this is not a team file'.repeat(5))],
  ])('false for %s', (_label, bytes) => {
    expect(looksLikeTmv(bytes)).toBe(false)
  })

  test('false for the right magic but an unknown format version', async () => {
    const bytes = await encryptDocument(createEmptyDocument('en-US'), 'pw')
    bytes[4] = 99
    expect(looksLikeTmv(bytes)).toBe(false)
  }, 20000)
})

describe('file stamp', () => {
  const stamp = { writeId: 'ab'.repeat(16), savedAt: 1234 }

  test('round-trips through an encrypted file', async () => {
    const doc = createEmptyDocument('en-US')
    const bytes = await encryptDocument(doc, 'pw', undefined, undefined, stamp)
    expect((await decryptDocumentWithVersion(bytes, 'pw')).stamp).toEqual(stamp)
  }, 20000)

  test('round-trips through a plain file', async () => {
    const bytes = await serializePlain(createEmptyDocument('en-US'), undefined, undefined, stamp)
    expect(parsePlainWithVersion(bytes)!.stamp).toEqual(stamp)
  })

  test('a file written without a stamp opens with stamp null', async () => {
    const doc = createEmptyDocument('en-US')
    expect(parsePlainWithVersion(await serializePlain(doc))!.stamp).toBeNull()
    expect((await decryptDocumentWithVersion(await encryptDocument(doc, 'pw'), 'pw')).stamp).toBeNull()
  }, 20000)

  test('a malformed stamp is treated as absent', async () => {
    const doc = createEmptyDocument('en-US')
    for (const bad of [{ writeId: 7, savedAt: 1 }, { writeId: 'short', savedAt: 1 }, { writeId: stamp.writeId, savedAt: 'x' }, { writeId: stamp.writeId, savedAt: Infinity }]) {
      const plain = await serializePlain(doc, undefined, undefined, bad as never)
      expect(parsePlainWithVersion(plain)!.stamp).toBeNull()
    }
  })
})

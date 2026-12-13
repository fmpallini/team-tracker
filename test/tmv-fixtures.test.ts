// test/tmv-fixtures.test.ts — .tmv files a released build wrote, opened by today's code.
//
// Every other format test writes a file with today's encryptDocument/serializePlain and reads it back with today's
// decrypt/parse, so a change made on both sides at once (a header offset, the length field's byte order, the KDF, the
// envelope's shape) keeps them green while every file users already hold stops opening. These files are frozen bytes:
// only a reader that still understands what that release wrote passes.
//
// Adding one: when a release changes the file format or the schema, run, on that release's version,
//   WRITE_FORMAT_FIXTURES=1 npx vitest run test/tmv-fixtures.test.ts test/browser-copy-fixtures.test.ts
// which writes test/fixtures/tmv/<version>-encrypted.tmv and -plain.tmv (from test/fixtures/tmv/content.ts, migrated
// to the current schema), then add the version to FIXTURES. It refuses to overwrite: a fixture is what its release
// wrote, forever. When a migration renames or drops a field the content below names, this test fails on purpose:
// change the expectation for that field here, never the fixture.
import { readFileSync, writeFileSync } from 'node:fs'
import {
  decryptDocumentWithVersion, parsePlainWithVersion, encryptDocument, serializePlain, blobCodec, resetSessionKey,
  WrongPasswordError, type OpenedDoc,
} from '../src/core/crypto'
import { migrate } from '../src/core/document'
import { createImageStore } from '../src/core/image-store'
import { imageId } from '../src/core/image-import'
import { GOLDEN_IMAGES, GOLDEN_PASSWORD, GOLDEN_STAMP, goldenDoc } from './fixtures/tmv/content'

/** The releases whose files are frozen here, with the schema version each one wrote. */
const FIXTURES = [{ release: '4.1.4', schema: 22 }]

// Relative to the repo root, where vitest runs (jsdom's import.meta.url is not a file: URL).
const fixturePath = (name: string): string => `test/fixtures/tmv/${name}`
const ids = GOLDEN_IMAGES.map((img) => img.id)

/** What the user put in the file, as today's open path must still hand it back (schemaVersion is the migrated one). */
function expectGoldenContent(opened: OpenedDoc): void {
  expect(opened.doc).toMatchObject({ ...goldenDoc(), schemaVersion: expect.any(Number) as number })
  expect(opened.stamp).toEqual(GOLDEN_STAMP)
}

async function expectGoldenImages(opened: OpenedDoc): Promise<void> {
  for (const img of GOLDEN_IMAGES) {
    const bytes = await opened.images.getPlain(img.id)
    expect(bytes && Array.from(bytes)).toEqual(Array.from(img.bytes))
  }
}

test('the frozen content is self-consistent: each picture id is the content id of its bytes', async () => {
  for (const img of GOLDEN_IMAGES) expect(await imageId(img.bytes)).toBe(img.id)
})

describe.each(FIXTURES)('the $release files (schema $schema)', ({ release, schema }) => {
  afterEach(() => resetSessionKey())

  test('the encrypted file opens with its password and holds everything it was written with', async () => {
    const opened = await decryptDocumentWithVersion(readFileSync(fixturePath(`${release}-encrypted.tmv`)), GOLDEN_PASSWORD)
    expect(opened.preSchemaVersion).toBe(schema)
    expectGoldenContent(opened)
    await expectGoldenImages(opened)
  }, 30_000)

  test('the encrypted file takes the password typed in either Unicode form, and refuses a wrong one', async () => {
    const bytes = readFileSync(fixturePath(`${release}-encrypted.tmv`))
    const nfd = GOLDEN_PASSWORD.normalize('NFD')
    expect(nfd).not.toBe(GOLDEN_PASSWORD)
    expectGoldenContent(await decryptDocumentWithVersion(bytes, nfd))
    resetSessionKey()
    await expect(decryptDocumentWithVersion(bytes, GOLDEN_PASSWORD + 'x')).rejects.toBeInstanceOf(WrongPasswordError)
  }, 30_000)

  test('the plain file opens and holds everything it was written with', async () => {
    const opened = parsePlainWithVersion(readFileSync(fixturePath(`${release}-plain.tmv`)))
    expect(opened).not.toBeNull()
    expect(opened!.preSchemaVersion).toBe(schema)
    expectGoldenContent(opened!)
    await expectGoldenImages(opened!)
  })

  // What the app does with an old file: open it, then write it back (at open, Lock/Close, the timer).
  test('both files, rewritten by today\'s code, reopen with the same content and pictures', async () => {
    const enc = await decryptDocumentWithVersion(readFileSync(fixturePath(`${release}-encrypted.tmv`)), GOLDEN_PASSWORD)
    const encAgain = await decryptDocumentWithVersion(await encryptDocument(enc.doc, GOLDEN_PASSWORD, enc.images, ids, enc.stamp!), GOLDEN_PASSWORD)
    expectGoldenContent(encAgain)
    await expectGoldenImages(encAgain)

    const plain = parsePlainWithVersion(readFileSync(fixturePath(`${release}-plain.tmv`)))!
    const plainAgain = parsePlainWithVersion(await serializePlain(plain.doc, plain.images, ids, plain.stamp!))!
    expectGoldenContent(plainAgain)
    await expectGoldenImages(plainAgain)
  }, 30_000)
})

describe.skipIf(!process.env.WRITE_FORMAT_FIXTURES)('writing this release\'s fixtures (WRITE_FORMAT_FIXTURES=1)', () => {
  test('writes <version>-encrypted.tmv and <version>-plain.tmv, and never over an existing file', async () => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf-8')) as { version: string }
    const doc = migrate(goldenDoc())

    const sealed = createImageStore(await blobCodec(GOLDEN_PASSWORD))
    const plain = createImageStore(null)
    for (const img of GOLDEN_IMAGES) { sealed.putPlain(img.id, img.bytes); plain.putPlain(img.id, img.bytes) }

    resetSessionKey()
    writeFileSync(fixturePath(`${version}-encrypted.tmv`), await encryptDocument(doc, GOLDEN_PASSWORD, sealed, ids, GOLDEN_STAMP), { flag: 'wx' })
    writeFileSync(fixturePath(`${version}-plain.tmv`), await serializePlain(doc, plain, ids, GOLDEN_STAMP), { flag: 'wx' })
    resetSessionKey()
  }, 30_000)
})

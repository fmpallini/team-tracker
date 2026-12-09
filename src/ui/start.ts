// src/ui/start.ts
import { t, type Locale } from '../core/i18n'
import { el } from './dom'
import { icon, iconLine } from './icons'
import { promoStartCard } from './promo'
import {
  supportsFsApi,
  pickOpen,
  pickCreate,
  reopenLast,
  writeFile,
  downloadFallback,
  openFromHandle,
  hasReadWriteAccess,
  FilePermissionError,
  FileMissingError,
  PermissionNeedsClickError,
  type FileSession,
} from '../core/fs'
import { idbGet, idbSet } from '../core/idb'
import { checkPromptCrash, holdPromptProbes, promptCrashHere, type PromptCrash } from '../core/permission-probe'
import { decryptDocumentWithVersion, parsePlainWithVersion, looksLikeTmv, blobCodec, WrongPasswordError, CorruptFileError, type OpenedDoc } from '../core/crypto'
import { createImageStore } from '../core/image-store'
import { createEmptyDocument, SchemaTooNewError, SCHEMA_VERSION } from '../core/document'
import { docToBytes } from '../core/doc-bytes'
import { newStamp } from '../core/file-stamp'
import { sharedLiveDb, type LiveDb } from '../core/live-db'
import { StallError } from '../core/stall'
import { promptPassword, showErrorModal, showModal, toast, type ModalHandle } from './modal'
import { reconcileOpen, type OpenedDocument } from './open-document'
import { installStartCtrlWheelSize } from './ctrl-wheel-font'

const SUGGESTED_NAME = 'team-tracker.tmv'

// Every external link on the start screen. Single source for the markup below
// and for test/start-links.live.test.ts, the scheduled check that they still resolve.
export const START_LINKS = {
  releases: 'https://github.com/fmpallini/team-tracker/releases',
  googleDrive: 'https://workspace.google.com/products/drive/#download',
  oneDrive: 'https://www.microsoft.com/microsoft-365/onedrive/download',
  dropbox: 'https://www.dropbox.com/install',
} as const

// File Handling API (Chromium, PWA-installed only): OS-level "open with" /
// double-click on a .tmv file launches the app and hands it the file's
// FileSystemFileHandle here instead of the picker flow. Declared locally
// since it's not yet in lib.dom.d.ts. See pwa/manifest.json's file_handlers.
interface FileHandlingLaunchParams {
  files: FileSystemFileHandle[]
}
declare global {
  interface Window {
    launchQueue?: {
      setConsumer(consumer: (launchParams: FileHandlingLaunchParams) => void): void
    }
  }
}

/**
 * Mobile browsers get a blocking notice instead of the start screen: they
 * lack the File System Access API (every save would degrade to a fresh
 * download) and the UI is keyboard/large-screen-only by design. Detection is
 * best-effort UA sniffing — `userAgentData.mobile` where available, plus the
 * iPadOS 13+ case where Safari masquerades as macOS but exposes multi-touch.
 * Exported for tests (jsdom's default UA is desktop-like).
 */
export function isMobileDevice(nav: Navigator = navigator): boolean {
  const uaData = (nav as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData
  if (uaData?.mobile === true) return true
  const ua = nav.userAgent
  if (/Android|iPhone|iPod|iPad|IEMobile|Opera Mini|Mobile Safari/i.test(ua)) return true
  return /Macintosh/i.test(ua) && nav.maxTouchPoints > 1
}

function showMobileBlockScreen(container: HTMLElement, locale: Locale): void {
  container.appendChild(
    el(
      'div',
      { class: 'tt-start-screen' },
      el(
        'div',
        { class: 'tt-start-content' },
        el('h1', { class: 'tt-start-title' }, t(locale, 'app_name')),
        el('h2', { class: 'tt-mobile-block-title' }, t(locale, 'mobile_block_title')),
        el('p', { class: 'tt-start-tagline' }, t(locale, 'mobile_block_intro')),
        el(
          'ul',
          { class: 'tt-start-advantages' },
          iconLine('folder', t(locale, 'mobile_block_reason_fs')),
          iconLine('window', t(locale, 'mobile_block_reason_ux'))
        ),
        el('p', { class: 'tt-start-tagline' }, t(locale, 'mobile_block_hint'))
      )
    )
  )
}

/** The previous start screen's Ctrl+wheel text-size gesture, if it has not retired itself yet. */
let disposeStartWheel: (() => void) | null = null

export function showStartScreen(
  locale: Locale,
  onOpen: (opened: OpenedDocument) => void,
  opts?: { skipAutoLoad?: boolean; /** Test seam: where the browser database comes from. */ liveDb?: () => Promise<LiveDb | null> }
): void {
  const container = document.getElementById('app') ?? document.body
  container.innerHTML = ''
  // No document is open here, so nothing else marks the page's language (shell.ts's applyPrefs does once one is).
  document.documentElement.lang = locale

  if (isMobileDevice()) {
    showMobileBlockScreen(container, locale)
    return
  }
  // A permission prompt that crashed the browser last time is judged now, before anything can ask again (runs once).
  if (supportsFsApi) void checkPromptCrash()

  function reportUnexpected(e: unknown): void {
    console.error(e)
    // Browser storage that stopped answering (core/stall.ts): nothing the file or the user did, so say what clears it.
    showErrorModal(locale, t(locale, e instanceof StallError ? 'err_browser_stalled' : 'err_unexpected'))
  }

  /**
   * Every route into the app ends here: reconcile the decoded file with the browser's copy of the document
   * (asking whatever that needs), then hand the result to main.ts. Backing out of a question leaves the start screen as it is.
   *
   * Opens can overlap: the auto-open, the buttons and an OS launch each run on their own, and a stalled browser storage
   * (core/stall.ts) keeps one waiting long enough for the user to pick another file. The file chosen last is the one
   * that opens: each open takes a turn here, and one overtaken by a later turn mounts nothing. Turns are taken only
   * once the file is in hand, so a picker the user cancels takes nothing from an open already under way. The
   * reconciles themselves run one at a time, in turn order, so two never read the same browser copy or ask their
   * questions at once; one overtaken while it waits never starts. `superseded` lets the auto-open also give way to an
   * open the user has started but not yet finished choosing.
   */
  async function finishOpen(session: FileSession, opened: OpenedDoc, password: string | null, superseded?: () => boolean): Promise<void> {
    const turn = ++latestTurn
    const overtaken = (): boolean => turn !== latestTurn || superseded?.() === true
    // The file is read by now, but the browser's storage still has to answer: a large browser copy takes a moment, and
    // a stalled one up to core/stall.ts's deadline. Say what the app is doing until it mounts or the user backs out.
    openingStatus.textContent = t(locale, 'start_opening', { name: session.name })
    const before = reconciling
    let done!: () => void
    reconciling = new Promise<void>((r) => { done = r })
    try {
      await before
      if (overtaken()) return
      const db = await (opts?.liveDb ?? sharedLiveDb)()
      const result = await reconcileOpen({ locale, db, session, opened, password })
      if (!result) return
      // Never mounted, so never given the write lock: its persister has nothing to write, but still watches the store.
      if (overtaken()) {
        result.handle?.persister.dispose()
        return
      }
      onOpen(result)
    } finally {
      done()
      // A later turn has put its own file on the line.
      if (turn === latestTurn) openingStatus.textContent = ''
    }
  }

  /** `superseded`: the auto-reopen's way out — once the user has started another open, it asks for no password. */
  async function decryptLoop(bytes: Uint8Array, superseded?: () => boolean): Promise<{ opened: OpenedDoc; password: string } | null> {
    // An empty file (a create flow that was cancelled before its first write)
    // or any non-.tmv file can never be opened by any password: say so now
    // instead of after the user has typed one.
    if (!looksLikeTmv(bytes)) {
      showErrorModal(locale, corruptMessage(new CorruptFileError()))
      return null
    }
    for (;;) {
      if (superseded?.()) return null
      const result = await promptPassword(locale, { title: t(locale, 'open_file') })
      if (result === null) return null
      // allowPlain is never set for this prompt, so result is always {password}.
      const password = (result as { password: string }).password
      try {
        return { opened: await decryptDocumentWithVersion(bytes, password), password }
      } catch (e) {
        if (e instanceof WrongPasswordError) {
          toast(t(locale, 'err_wrong_password'), { kind: 'error' })
          continue
        }
        if (e instanceof CorruptFileError) {
          showErrorModal(locale, corruptMessage(e))
          return null
        }
        if (e instanceof SchemaTooNewError) {
          showErrorModal(locale, t(locale, 'err_schema_too_new'))
          return null
        }
        throw e
      }
    }
  }

  /**
   * Gap 4: a `CorruptFileError` now covers two different situations. Bad
   * magic / a failed GCM tag / unparseable JSON carry no `path` — the bytes
   * are simply unreadable, and 'err_corrupt_file' is all that can be said.
   * A structurally invalid document (document.ts's `validateDoc`) carries
   * the offending field, which is worth showing verbatim: the plain
   * `TMV-PLAIN` format is meant to be hand-editable, so naming the field
   * turns "corrupt file" into something the user can actually go and fix.
   */
  function corruptMessage(e: CorruptFileError): string {
    return e.path ? t(locale, 'err_invalid_shape', { path: e.path }) : t(locale, 'err_corrupt_file')
  }

  // A live region, so it is announced, and in the DOM from the start (a region added along with its text often is not).
  const openingStatus = el('p', { class: 'tt-start-opening', role: 'status' })
  // finishOpen's turns, and the reconcile of the latest one to have started (settles however it ends).
  let latestTurn = 0
  let reconciling: Promise<void> = Promise.resolve()

  // Set the moment any explicit open starts (picker, reopen-last, OS launch,
  // fallback file, create). Auto-open-last checks it before acting: it runs
  // concurrently from mount, and whichever onOpen landed last would otherwise
  // win — replacing the file the user just chose or double-clicked.
  let openStarted = false

  // Shared by every "get a {session, bytes} pair, then decrypt it" open
  // route (picker, reopen-last, File Handling API launch, fallback file) —
  // they differ only in how the pair is obtained. A plain (password-less)
  // file is sniffed first so it can open directly, without ever prompting
  // for a password.
  async function openAndDecrypt(fetchResult: () => Promise<{ session: FileSession; bytes: Uint8Array } | null>): Promise<void> {
    openStarted = true
    // A permission prompt this open shows can crash the browser after it is answered, while the document mounts
    // (core/permission-probe.ts): its probe stays armed until this whole open has settled.
    const release = holdPromptProbes()
    try {
      await fetchAndDecode(fetchResult)
    } finally {
      release()
    }
  }

  async function fetchAndDecode(fetchResult: () => Promise<{ session: FileSession; bytes: Uint8Array } | null>): Promise<void> {
    let result: { session: FileSession; bytes: Uint8Array } | null
    try {
      result = await fetchWithClick(fetchResult)
    } catch (e) {
      // A refused grant on a remembered / OS-launched file: say so and point at
      // the manual open, which always works (its picker is its own gesture).
      if (e instanceof FilePermissionError) {
        showErrorModal(locale, t(locale, 'err_file_permission'))
        return
      }
      // The handle outlived its file (moved, renamed, deleted): the picker finds it wherever it went.
      if (e instanceof FileMissingError) {
        showErrorModal(locale, t(locale, 'err_file_missing'))
        return
      }
      throw e
    }
    if (!result) return
    await decodeAndFinish(result.session, result.bytes)
  }

  /**
   * `fetchResult`, given the click Chromium needs before it asks for a file's read-write access. A file the OS
   * launched the app with (double-click) arrives with no click in the page, so asking straight away fails
   * (PermissionNeedsClickError): a dialog names the file, and its Open button runs the fetch again from inside the
   * click, where the browser's prompt is allowed. Cancel opens nothing.
   */
  async function fetchWithClick(
    fetchResult: () => Promise<{ session: FileSession; bytes: Uint8Array } | null>
  ): Promise<{ session: FileSession; bytes: Uint8Array } | null> {
    try {
      return await fetchResult()
    } catch (e) {
      if (!(e instanceof PermissionNeedsClickError)) throw e
      return new Promise((resolve, reject) => {
        let answered = false
        const handle: ModalHandle = showModal({
          title: t(locale, 'open_file'),
          body: el('p', { class: 'tt-modal-message' }, t(locale, e.repick ? 'start_open_launched_repick' : 'start_open_launched', { name: e.fileName })),
          buttons: [
            { label: t(locale, 'cancel'), icon: 'close', onClick: () => handle.close() },
            {
              label: t(locale, 'start_open_launched_confirm'),
              primary: true,
              icon: 'folder',
              onClick: () => {
                answered = true
                handle.close()
                // Still inside the click: the permission prompt (or the picker standing in for it) may show.
                fetchResult().then(resolve, reject)
              },
            },
          ],
          onClose: () => { if (!answered) resolve(null) },
        })
      })
    }
  }

  /**
   * The read file to an open document: a plain file opens directly, an encrypted one asks for its password. Shared by
   * every open route and the auto-reopen, which passes `superseded` so an open the user starts meanwhile wins.
   */
  async function decodeAndFinish(session: FileSession, bytes: Uint8Array, superseded?: () => boolean): Promise<void> {
    let plain: OpenedDoc | null
    try {
      plain = parsePlainWithVersion(bytes)
    } catch (e) {
      if (e instanceof CorruptFileError) {
        showErrorModal(locale, corruptMessage(e))
        return
      }
      if (e instanceof SchemaTooNewError) {
        showErrorModal(locale, t(locale, 'err_schema_too_new'))
        return
      }
      throw e
    }
    if (plain) {
      await finishOpen(session, plain, null, superseded)
      return
    }
    const outcome = await decryptLoop(bytes, superseded)
    if (outcome) await finishOpen(session, outcome.opened, outcome.password, superseded)
  }

  const handleOpenViaPicker = (): Promise<void> => openAndDecrypt(() => pickOpen())
  const handleReopenLast = (): Promise<void> => openAndDecrypt(reopenLast)
  const handleLaunchFile = (handle: FileSystemFileHandle): Promise<void> => openAndDecrypt(() => openFromHandle(handle))

  const handleOpenFallbackFile = (file: File): Promise<void> => openAndDecrypt(async () => ({
    session: { handle: null, name: file.name, lastModified: file.lastModified },
    bytes: new Uint8Array(await file.arrayBuffer()),
  }))

  async function handleCreate(): Promise<void> {
    openStarted = true
    if (supportsFsApi) {
      const session = await pickCreate(SUGGESTED_NAME)
      if (!session) return
      const result = await promptPassword(locale, { confirm: true, allowPlain: true, title: t(locale, 'create_file') })
      if (result === null) return
      const doc = createEmptyDocument(locale)
      const password = 'plain' in result ? null : result.password
      const images = createImageStore(password === null ? null : await blobCodec(password))
      const stamp = newStamp()
      await writeFile(session, await docToBytes(doc, password, images, stamp))
      await finishOpen(session, { doc, preSchemaVersion: SCHEMA_VERSION, images, stamp }, password)
    } else {
      const result = await promptPassword(locale, { confirm: true, allowPlain: true, title: t(locale, 'create_file') })
      if (result === null) return
      const doc = createEmptyDocument(locale)
      const password = 'plain' in result ? null : result.password
      const images = createImageStore(password === null ? null : await blobCodec(password))
      const stamp = newStamp()
      downloadFallback(SUGGESTED_NAME, await docToBytes(doc, password, images, stamp))
      // Not sticky: this announces the download that just happened. The
      // *ongoing* fact that this browser has no direct file access is a mode,
      // not an event, and lives on the save pill (shell.setFallbackHint) —
      // a sticky toast here outlived the start screen and sat over the app.
      toast(t(locale, 'fallback_notice'), { kind: 'warn' })
      const session: FileSession = { handle: null, name: SUGGESTED_NAME, lastModified: Date.now() }
      await finishOpen(session, { doc, preSchemaVersion: SCHEMA_VERSION, images, stamp }, password)
    }
  }

  const fileInput = el('input', {
    type: 'file',
    accept: '.tmv',
    class: 'tt-hidden-input',
    onchange: () => {
      const file = fileInput.files?.[0]
      if (!file) return
      // Not sticky: this announces the download that just happened. The
      // *ongoing* fact that this browser has no direct file access is a mode,
      // not an event, and lives on the save pill (shell.setFallbackHint) —
      // a sticky toast here outlived the start screen and sat over the app.
      toast(t(locale, 'fallback_notice'), { kind: 'warn' })
      handleOpenFallbackFile(file)
        .catch(reportUnexpected)
        .finally(() => {
          fileInput.value = ''
        })
    },
  })

  const openBtn = el(
    'button',
    {
      class: 'tt-btn tt-btn-primary tt-start-btn',
      type: 'button',
      onclick: () => {
        if (supportsFsApi) {
          handleOpenViaPicker().catch(reportUnexpected)
        } else {
          fileInput.click()
        }
      },
    },
    icon('folder', 14), t(locale, 'start_open_ellipsis')
  )

  const createBtn = el(
    'button',
    {
      class: 'tt-btn tt-start-btn',
      type: 'button',
      onclick: () => {
        handleCreate().catch(reportUnexpected)
      },
    },
    icon('plus', 14), t(locale, 'start_create_ellipsis')
  )

  const reopenBtn = el(
    'button',
    {
      class: 'tt-btn tt-start-btn',
      type: 'button',
      onclick: () => {
        handleReopenLast().catch(reportUnexpected)
      },
    },
    icon('reopen', 14), t(locale, 'start_reopen_ellipsis')
  )

  const title = el('h1', { class: 'tt-start-title' }, t(locale, 'app_name'))
  const versionTag = el(
    'p',
    { class: 'tt-start-version' },
    el(
      'a',
      {
        href: START_LINKS.releases,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      `v${__APP_VERSION__}`
    )
  )
  const tagline = el('p', { class: 'tt-start-tagline' }, t(locale, 'start_tagline'))
  const advantages = el(
    'ul',
    { class: 'tt-start-advantages' },
    iconLine('offline', t(locale, 'start_adv_offline')),
    iconLine('code', t(locale, 'start_adv_open')),
    iconLine('note', t(locale, 'start_adv_ownership')),
    iconLine('lock', t(locale, 'start_adv_crypto'))
  )
  const cloudLink = (href: string, label: string): HTMLAnchorElement =>
    el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label)
  const backupTip = el(
    'p',
    { class: 'tt-start-backup-tip' },
    icon('tip', 14),
    t(locale, 'start_backup_tip_prefix'),
    cloudLink(START_LINKS.googleDrive, t(locale, 'start_backup_tip_link_drive')),
    ', ',
    cloudLink(START_LINKS.oneDrive, t(locale, 'start_backup_tip_link_onedrive')),
    ', ',
    cloudLink(START_LINKS.dropbox, t(locale, 'start_backup_tip_link_dropbox')),
    t(locale, 'start_backup_tip_suffix')
  )
  const autoLoadCheckbox = el('input', {
    type: 'checkbox',
    class: 'tt-start-autoload-checkbox',
    onchange: () => {
      idbSet('autoLoadLast', autoLoadCheckbox.checked).catch((e: unknown) => console.error(e))
    },
  }) as HTMLInputElement
  const autoLoadRow = el('label', { class: 'tt-start-autoload' }, autoLoadCheckbox, ' ' + t(locale, 'start_auto_load_last'))
  // Ticked, but the browser did not keep this page's access to the file since last time, so it cannot open by itself.
  const autoLoadHint = el('p', { class: 'tt-start-autoload-hint' }, icon('tip', 14), el('span', {}, t(locale, 'start_auto_load_needs_grant')))
  /** Whether the browser still lets this page read and write the last file; null until the check answers. */
  let accessKept: boolean | null = null
  /**
   * The browser's permission prompt crashed it at this version (core/permission-probe.ts), so Reopen last opens the
   * picker instead: the note says so whenever reopening would need that, and replaces the hint, whose "Allow on every
   * visit" lives in the prompt no longer shown.
   */
  let promptCrash: PromptCrash | null = null
  const crashText = el('span')
  const crashNote = el('p', { class: 'tt-start-crash-note' }, icon('alert', 14), crashText)
  const syncAutoLoadHint = (): void => {
    autoLoadHint.style.display = autoLoadCheckbox.checked && accessKept === false && !promptCrash ? '' : 'none'
    crashNote.style.display = promptCrash && accessKept === false ? '' : 'none'
  }
  autoLoadCheckbox.addEventListener('change', syncAutoLoadHint)
  syncAutoLoadHint()

  const reopenRow = el('div', { class: 'tt-start-reopen-row' }, reopenBtn, autoLoadRow, autoLoadHint, crashNote)
  const buttonsCol = el('div', { class: 'tt-start-buttons' }, reopenRow, openBtn, createBtn, openingStatus)
  reopenBtn.style.display = 'none'
  reopenRow.style.display = 'none'

  const children: (Node | string | null)[] = [title, versionTag, tagline, advantages, backupTip, buttonsCol]
  if (!supportsFsApi) {
    children.push(el('p', { class: 'tt-start-fallback-notice' }, t(locale, 'fallback_notice')))
  }
  children.push(promoStartCard(locale))
  const root = el('div', { class: 'tt-start-screen' }, el('div', { class: 'tt-start-content' }, ...children))

  container.append(root, fileInput)
  disposeStartWheel?.()
  disposeStartWheel = installStartCtrlWheelSize(root, locale)
  // Enter opens something straight away. Reopen last takes over below once
  // the handle turns up, unless the user has moved on by then.
  openBtn.focus()

  /**
   * The remembered file: Reopen last and its auto-reopen checkbox appear as soon as it is known, before any permission
   * check (a handle can be slow to answer, and the button must not wait on it). Then a silent check — a query, never a
   * prompt, and no file read — says whether the browser kept this page's access since last time. Only with that access,
   * the box ticked, and no other open started does the file open by itself: a password-less one directly, an encrypted
   * one by asking for its password. Without it, a ticked box says what would let it work.
   */
  async function initRememberedFile(): Promise<void> {
    const handle = await idbGet<FileSystemFileHandle>('lastHandle')
    if (handle === undefined) return
    autoLoadCheckbox.checked = (await idbGet<boolean>('autoLoadLast')) === true
    reopenBtn.style.display = ''
    reopenRow.style.display = ''
    if (document.activeElement === openBtn) reopenBtn.focus()
    ;[accessKept, promptCrash] = await Promise.all([hasReadWriteAccess(handle), promptCrashHere()])
    if (promptCrash) crashText.textContent = t(locale, 'start_prompt_crash_note', { browser: promptCrash.browser })
    syncAutoLoadHint()
    // skipAutoLoad: this render came from closeFile() (main.ts) — the user just chose to leave this exact file, so
    // re-opening it right back would trap them. And an open the user (or the OS launch) already started wins outright.
    if (!accessKept || !autoLoadCheckbox.checked || opts?.skipAutoLoad || openStarted) return
    let result: { session: FileSession; bytes: Uint8Array } | null
    try {
      result = await openFromHandle(handle, false, false)
    } catch (e) {
      // Gone or no longer granted: nothing opens by itself, and clicking Reopen last says why.
      if (e instanceof FileMissingError || e instanceof FilePermissionError) return
      throw e
    }
    if (!result) return // never without a prompt; kept for the type
    // Checked again by finishOpen (and before any password prompt): a slow read or a stalled browser storage can keep
    // this open waiting long enough for the user to open a file themselves, and that one wins.
    const superseded = (): boolean => openStarted
    if (superseded()) return
    await decodeAndFinish(result.session, result.bytes, superseded)
  }
  initRememberedFile().catch(reportUnexpected)

  // Absent outside Chromium and in jsdom (tests) — feature-detected, no-op
  // everywhere else.
  window.launchQueue?.setConsumer((launchParams) => {
    const handle = launchParams.files[0]
    if (handle) handleLaunchFile(handle).catch(reportUnexpected)
  })
}

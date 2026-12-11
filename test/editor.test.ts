import { normalizeImageSpacing } from '../src/ui/editor-dom'
import { createEditor, flushAllEditors, setEditorsReadOnly, SLASH_TRIGGER_EVENT, detectInlinePattern, detectBlockPrefix, leadingIndentLen, flattenTopLevelBlockWrappers, type Editor, type EditorHooks } from '../src/ui/editor'
import { recordEdit } from '../src/ui/editor-undo'
import { htmlToMd, type RefInfo } from '../src/core/markdown'
import { t } from '../src/core/i18n'
import { IMAGE_ACCEPT } from '../src/core/image-import'

function makeHooks(): EditorHooks & { changes: number; refs: RefInfo['target'][]; atRanges: Range[]; slashRanges: Range[] } {
  return {
    changes: 0,
    refs: [],
    atRanges: [],
    slashRanges: [],
    onChange() { this.changes++ },
    onRefClick(target) { this.refs.push(target) },
    onAtTrigger(range) { this.atRanges.push(range) },
    onSlashTrigger(range) { this.slashRanges.push(range) },
  }
}

function dispatchKey(el: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(e)
  return e
}

// jsdom does not implement document.execCommand at all (not even as a no-op),
// so vi.spyOn(document, 'execCommand') would fail with "does not exist" —
// install a stub once so shortcut/paste tests can spy on and assert calls.
beforeAll(() => {
  if (!('execCommand' in document)) {
    ;(document as unknown as { execCommand: (...args: unknown[]) => boolean }).execCommand = () => false
  }
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('setMd/getMd round-trip', () => {
  let editor: Editor

  afterEach(() => editor?.destroy())

  test.each([
    ['plain text', 'hello world'],
    ['bold', 'a **b** fim'],
    ['italic', 'a *i* fim'],
    ['underline', 'a <u>u</u> fim'],
    ['strike', 'a ~~s~~ fim'],
    ['headers', '# T1\n## T2\n### T3'],
    ['lists', '- um\n- dois'],
    ['ordered list', '1. a\n2. b'],
    ['refs', 'ver @[Ana](person:abc-1) e @[02/07/2026](day:2026-07-02)'],
  ])('%s', (_name, md) => {
    editor = createEditor(makeHooks(), 'en-US')
    editor.setMd(md)
    expect(editor.getMd()).toBe(md)
  })
})

describe('paste', () => {
  // jsdom has no ClipboardEvent constructor; a plain Event with a
  // clipboardData property is enough since the handler only reads that.
  function dispatchPaste(editor: Editor, data: Record<string, string>): { preventDefault: ReturnType<typeof vi.spyOn> } {
    const clipboardData = { getData: (fmt: string) => data[fmt] ?? '' } as unknown as DataTransfer
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    const preventDefault = vi.spyOn(event, 'preventDefault')
    editor.root.querySelector('.editor')!.dispatchEvent(event)
    return { preventDefault }
  }

  test('falls back to plain text when the clipboard has no HTML', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    const { preventDefault } = dispatchPaste(editor, { 'text/plain': 'plain text' })

    expect(preventDefault).toHaveBeenCalled()
    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'plain text')
    editor.destroy()
  })

  test('preserves list structure from HTML clipboard data instead of flattening it to plain text', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/plain': 'um\ndois',
      'text/html': '<ul><li>um</li><li>dois</li></ul>',
    })

    expect(execSpy).toHaveBeenCalledWith('insertHTML', false, expect.stringContaining('<li>'))
    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).toContain('<ul>')
    editor.destroy()
  })

  test('preserves nested list indentation from HTML clipboard data', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': '<ul><li>um<ul><li>dois</li></ul></li></ul>',
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    // The pasted HTML is round-tripped through the same md<->html conversion
    // as setMd/getMd, so a nested list survives as a nested <ul>, not a
    // second top-level bullet at the same depth as its parent.
    expect(inserted).toMatch(/<li>um<ul><li>dois<\/li><\/ul><\/li>/)
    editor.destroy()
  })

  test('does not leak "StartFragment"/"EndFragment" from a partial-selection paste (Windows CF_HTML fragment markers)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': '<div><!--StartFragment-->pasted text<!--EndFragment--></div>',
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).not.toContain('StartFragment')
    expect(inserted).not.toContain('EndFragment')
    expect(inserted).toContain('pasted text')
    editor.destroy()
  })

  test('pasting a Google-Docs-shaped multi-paragraph export does not bold everything or mash the paragraphs together', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': '<b style="font-weight:normal" id="docs-internal-guid-x"><p>line1</p><p>line2</p></b>',
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).not.toContain('<strong>')
    expect(inserted).toBe('<div>line1</div><div>line2</div>')
    editor.destroy()
  })

  test('pasting a table renders readable pipe-separated rows instead of mashed text', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': '<table><tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr></table>',
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).toContain('A1 | B1')
    expect(inserted).toContain('A2 | B2')
    editor.destroy()
  })

  test('preserves inline formatting from HTML clipboard data', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, { 'text/html': '<b>rich</b> text' })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).toContain('<strong>rich</strong>')
    editor.destroy()
  })

  test('pasting multi-block HTML while the caret is in a list item serializes every block as its own item', () => {
    // Chromium's insertHTML drops a multi-block fragment inside the caret's <li>.
    vi.spyOn(document, 'execCommand').mockImplementation((cmd, _s, val) => {
      if (cmd === 'insertHTML' && typeof val === 'string') document.querySelector('.editor li')!.insertAdjacentHTML('beforeend', val)
      return true
    })
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- item')

    dispatchPaste(editor, { 'text/html': '<h2>Title</h2><p>one</p><p>two</p>' })

    const md = editor.getMd()
    expect(md).toContain('- Title')
    expect(md).toContain('- one')
    expect(md).toContain('- two')
    expect(md).not.toContain('Titleone')
    editor.destroy()
  })

  test('multi-line plain text is inserted as one insertHTML of literal lines', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, { 'text/plain': 'a\r\n<b>\r\n\r\n  - x' })

    const inserts = execSpy.mock.calls.filter((c) => c[0] === 'insertHTML' || c[0] === 'insertText')
    const nbsp = String.fromCharCode(0xa0)
    expect(inserts).toEqual([['insertHTML', false, `<div>a</div><div>&lt;b&gt;</div><div><br></div><div>${nbsp}${nbsp}- x</div>`]])
    editor.destroy()
  })

  test('multi-line plain text inside a list item still uses insertText (the browser splits it into items)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- item')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const li = editor.root.querySelector('.editor li')!
    const range = document.createRange()
    range.setStart(li.firstChild!, 2)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchPaste(editor, { 'text/plain': 'a\nb' })

    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'a\nb')
    expect(execSpy).not.toHaveBeenCalledWith('insertHTML', expect.anything(), expect.anything())
    editor.destroy()
  })

  test('plain text pasted mid-list-item drops its leading/trailing line breaks (they would split the item around it)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- item')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const li = editor.root.querySelector('.editor li')!
    const range = document.createRange()
    range.setStart(li.firstChild!, 2)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchPaste(editor, { 'text/plain': '\r\nPASTED\r\n' })
    dispatchPaste(editor, { 'text/plain': '\na\nb\n\n' })

    const inserts = execSpy.mock.calls.filter((c) => c[0] === 'insertText')
    expect(inserts).toEqual([['insertText', false, 'PASTED'], ['insertText', false, 'a\nb']])
    editor.destroy()
  })

  test('inline styles the browser adds while inserting a paste are removed', () => {
    // Chromium puts the surrounding block's font on the inserted spans.
    vi.spyOn(document, 'execCommand').mockImplementation((cmd, _s, val) => {
      if (cmd === 'insertHTML' && typeof val === 'string') {
        const ed = document.querySelector('.editor') as HTMLElement
        ed.insertAdjacentHTML('beforeend', val.replace('<strong>', '<strong style="font-size: 32px">').replace('<div>', '<div style="color: red">'))
      }
      return true
    })
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)

    dispatchPaste(editor, { 'text/html': '<p>x <b>bold</b></p>' })
    dispatchPaste(editor, { 'text/plain': 'a\nb' })

    expect(editor.root.querySelectorAll('.editor [style]')).toHaveLength(0)
    expect(editor.root.querySelector('.editor strong')?.textContent).toBe('bold')
    editor.destroy()
  })

  test('a paste also clears a style the browser left elsewhere (a merge span is not formatting the user made)', () => {
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('first line')
    const line = editor.root.querySelector('.editor div')!
    line.innerHTML = '<span style="font-weight: 700">joined heading</span>'

    dispatchPaste(editor, { 'text/html': '<p>pasted</p>' })

    expect(line.querySelector('span')!.hasAttribute('style')).toBe(false)
    expect(editor.getMd()).toContain('joined heading')
    expect(editor.getMd()).not.toContain('**')
    editor.destroy()
  })

  test('a Word list paste inserts list markup, not "·" text lines', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    const item = (text: string): string =>
      `<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span>&nbsp;&nbsp;</span></span>${text}</p>`
    dispatchPaste(editor, { 'text/html': `<html><body><!--StartFragment-->${item('um')}${item('dois')}<!--EndFragment--></body></html>` })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    expect(inserted).toContain('<li>')
    expect(inserted).not.toContain('·')
    editor.destroy()
  })

  test('a legitimate ref chip (this app\'s own uuid-shaped id) survives paste as a real chip', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': `<a class="ref" data-ref="person:3f2504e0-4f89-11d3-9a0c-0305e82c3301" contenteditable="false">@Ana</a>`,
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    const probe = document.createElement('div')
    probe.innerHTML = inserted
    expect(probe.querySelector('a.ref')!.getAttribute('data-ref')).toBe('person:3f2504e0-4f89-11d3-9a0c-0305e82c3301')
    editor.destroy()
  })

  // Regression tests for a CodeQL alert flagged on this paste path: clipboard
  // HTML is untrusted, and a malicious <a data-ref="..."> could try to break
  // out of the data-ref="${ref}" attribute mdToHtml (core/markdown.ts's
  // inline()) rebuilds when re-rendering the pasted content.
  //
  // A same-pass quote in data-ref alone can't do it — inline() runs esc()
  // over the whole line before its ref regex captures ref/label, so a bare
  // `"` in data-ref is already `&quot;` by the time it's re-embedded. But
  // inline() runs MORE regexes after that one (bold/italic/strike/the
  // single-tilde unlinked-ref marker), over the *already-substituted*
  // string — and the tilde marker's own template (`class="tt-unlinked-ref"`)
  // contains a literal, unescaped `"`. A data-ref containing `~x~` reaches
  // that regex and DOES break out of the attribute (confirmed empirically
  // before this fix landed — the escaping-order argument alone was not
  // sufficient). sanitizeRefAttrs() (src/ui/editor.ts) closes this off at
  // the paste boundary instead: any data-ref whose id/date portion isn't
  // restricted to [A-Za-z0-9-] — the only characters this app's own ref ids
  // (crypto.randomUUID()) and dates ever contain — gets stripped before it
  // ever reaches the markdown pipeline, so neither attack has anything to
  // work with.
  test('a data-ref with a bare quote is stripped, not left as an inert-but-intact chip', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': `<a data-ref='person:x"onmouseover="window.__xss=1'>evil</a>`,
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    const probe = document.createElement('div')
    probe.innerHTML = inserted
    expect(probe.querySelector('[onmouseover]')).toBeNull()
    expect(probe.querySelector('a.ref')).toBeNull() // not a safe ref shape -> not turned into a chip at all
    expect(probe.textContent).toContain('evil') // visible text still survives
    editor.destroy()
  })

  test('a data-ref chained through the single-tilde unlinked-ref marker cannot break attribute quoting', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    dispatchPaste(editor, {
      'text/html': `<a data-ref='person:x~y~contenteditable="true"~z~'>evil</a>`,
    })

    const inserted = execSpy.mock.calls.find((c) => c[0] === 'insertHTML')![2] as string
    const probe = document.createElement('div')
    probe.innerHTML = inserted
    expect(probe.querySelector('a.ref')).toBeNull()
    expect(probe.querySelector('[contenteditable="true"]')).toBeNull()
    expect(probe.querySelectorAll('a').length).toBeLessThanOrEqual(1) // no tag-splitting from a broken-out attribute
    editor.destroy()
  })
})

describe('copy / cut (Ctrl+C / Ctrl+X routed through the same background-free path as the toolbar button)', () => {
  function mount(md: string): Editor {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    return editor
  }
  function selectAll(editor: Editor): void {
    const ed = editor.root.querySelector('.editor') as HTMLElement
    const r = document.createRange()
    r.selectNodeContents(ed)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
  }
  function dispatch(editor: Editor, type: 'copy' | 'cut'): { preventDefault: ReturnType<typeof vi.spyOn>; data: Record<string, string> } {
    const data: Record<string, string> = {}
    const clipboardData = {
      setData: (fmt: string, val: string) => { data[fmt] = val },
      getData: (fmt: string) => data[fmt] ?? '',
    } as unknown as DataTransfer
    const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    const preventDefault = vi.spyOn(event, 'preventDefault')
    ;(editor.root.querySelector('.editor') as HTMLElement).dispatchEvent(event)
    return { preventDefault, data }
  }

  test('copy writes the selected formatted HTML with no background style, plus plain text', () => {
    const editor = mount('# Head\n\nplain **bold** and <u>u</u>')
    selectAll(editor)
    const { preventDefault, data } = dispatch(editor, 'copy')

    expect(preventDefault).toHaveBeenCalled()
    expect(data['text/html']).toContain('<h1>')
    expect(data['text/html']).toContain('<strong>bold</strong>')
    expect(data['text/html']).toContain('<u>u</u>')
    expect(data['text/html']!.toLowerCase()).not.toContain('background')
    expect(data['text/plain']).toContain('Head')
    expect(data['text/plain']).toContain('bold')
    editor.destroy()
  })

  test('a collapsed selection is left to the browser (no preventDefault, nothing written)', () => {
    const editor = mount('hello')
    const ed = editor.root.querySelector('.editor') as HTMLElement
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.setStart(ed, 0)
    r.collapse(true)
    sel.addRange(r)

    const { preventDefault, data } = dispatch(editor, 'copy')
    expect(preventDefault).not.toHaveBeenCalled()
    expect(data).toEqual({})
    editor.destroy()
  })

  test('a selection outside this editor is left to the browser', () => {
    const editor = mount('inside')
    const outside = document.createElement('p')
    outside.textContent = 'outside text'
    document.body.appendChild(outside)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(outside)
    sel.addRange(r)

    const { preventDefault, data } = dispatch(editor, 'copy')
    expect(preventDefault).not.toHaveBeenCalled()
    expect(data).toEqual({})
    outside.remove()
    editor.destroy()
  })

  /** Selects from `from` (at offset a) to `to` (at offset b): the text nodes whose data they are. */
  function selectText(editor: Editor, from: string, a: number, to: string, b: number): void {
    const ed = editor.root.querySelector('.editor') as HTMLElement
    const nodes: Text[] = []
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    const r = document.createRange()
    r.setStart(nodes.find((n) => n.data === from)!, a)
    r.setEnd(nodes.find((n) => n.data === to)!, b)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
  }
  /** What a paste of `html` would read it as. */
  const asMd = (html: string): string => {
    const holder = document.createElement('div')
    holder.innerHTML = html
    return htmlToMd(holder)
  }

  // A selection inside one list keeps only the items; without their <ul>/<ol> a paste read them as one run-on line.
  test.each([
    ['bullets', '- aa\n- bb\n- c', 'aa', 1, 'bb', 1, '- a\n- b'],
    ['numbers', '1. aa\n2. bb', 'aa', 0, 'bb', 2, '1. aa\n2. bb'],
    ['tasks', '- [x] dd\n- [ ] oo', 'dd', 0, 'oo', 2, '- [x] dd\n- [ ] oo'],
    ['an item and its sub-item', '- pp\n  - cc\n- z', 'pp', 0, 'cc', 2, '- pp\n  - cc'],
    ['two sub-items', '- p\n  - aa\n  - bb\n- z', 'aa', 0, 'bb', 2, '- aa\n- bb'],
  ])('copying across %s keeps them a list', (_, md, from, a, to, b, expected) => {
    const editor = mount(md)
    selectText(editor, from, a, to, b)
    const { data } = dispatch(editor, 'copy')
    expect(asMd(data['text/html']!)).toBe(expected)
    editor.destroy()
  })

  test('words copied from inside one item stay inline text', () => {
    const editor = mount('- hello world\n- z')
    selectText(editor, 'hello world', 3, 'hello world', 8)
    const { data } = dispatch(editor, 'copy')
    expect(data['text/html']).toBe('lo wo')
    editor.destroy()
  })

  test('a copied line with formatting stays one line of plain text', () => {
    const editor = mount('the **new** build to [staging](https://e.com) today')
    selectText(editor, 'the ', 1, ' today', 3)
    const { data } = dispatch(editor, 'copy')
    expect(data['text/plain']).toBe('he new build to staging to')
    editor.destroy()
  })

  test('the editor\'s own hover hints and non-editable marks are not copied', () => {
    const editor = mount('see [site](https://e.com) and @[Ana](person:p1)')
    selectAll(editor)
    const { data } = dispatch(editor, 'copy')
    expect(data['text/html']).toContain('href="https://e.com')
    expect(data['text/html']).toContain('data-ref="person:p1"')
    expect(data['text/html']).not.toContain('title=')
    expect(data['text/html']).not.toContain('contenteditable')
    editor.destroy()
  })

  test('cut writes the same clipboard payload and removes the selected content', () => {
    vi.useFakeTimers()
    try {
      const hooks = makeHooks()
      const editor = createEditor(hooks, 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd('cut **me** out')
      selectAll(editor)

      const { preventDefault, data } = dispatch(editor, 'cut')
      expect(preventDefault).toHaveBeenCalled()
      expect(data['text/html']).toContain('<strong>me</strong>')

      const ed = editor.root.querySelector('.editor') as HTMLElement
      expect(ed.textContent).toBe('') // content gone, ensureBlock left an empty block
      expect(ed.children.length).toBeGreaterThan(0)

      vi.advanceTimersByTime(400)
      expect(hooks.changes).toBeGreaterThan(0)
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ref click', () => {
  test('clicking a ref chip calls onRefClick with the parsed target', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    expect(refEl).toBeTruthy()
    refEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(hooks.refs).toEqual([{ kind: 'person', id: 'abc-1' }])
    editor.destroy()
  })

  describe('a press on a chip whose click is lost to a layout shift', () => {
    // Pressing a chip in an unfocused editor can reveal the toolbar and move the
    // text before release; the browser then clicks the common ancestor instead.
    function pressOnChip() {
      vi.useFakeTimers()
      const hooks = makeHooks()
      const editor = createEditor(hooks, 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd('ver @[Ana](person:abc-1)')
      const chip = editor.root.querySelector('a.ref') as HTMLAnchorElement
      chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 50, clientY: 40 }))
      return { hooks, editor, chip }
    }
    afterEach(() => { vi.useRealTimers() })

    test('a release off the chip without moving still opens it, once', () => {
      const { hooks, editor } = pressOnChip()
      const elsewhere = document.createElement('div')
      document.body.appendChild(elsewhere)
      elsewhere.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 51, clientY: 41 }))
      // the browser's substitute click goes to a common ancestor, not the chip
      editor.root.querySelector('.editor')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      vi.runAllTimers()
      expect(hooks.refs).toEqual([{ kind: 'person', id: 'abc-1' }])
      editor.destroy()
    })

    test('a normal click on the chip is not activated twice', () => {
      const { hooks, editor, chip } = pressOnChip()
      chip.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 50, clientY: 40 }))
      chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      vi.runAllTimers()
      expect(hooks.refs).toHaveLength(1)
      editor.destroy()
    })

    test('a release far from the press (a drag) opens nothing', () => {
      const { hooks, editor } = pressOnChip()
      document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 90 }))
      vi.runAllTimers()
      expect(hooks.refs).toEqual([])
      editor.destroy()
    })
  })

  test('plain click passes secondary: false', () => {
    const secondaryFlags: boolean[] = []
    const editor = createEditor({
      onChange() {}, onAtTrigger() {}, onSlashTrigger() {},
      onRefClick(_target, opts) { secondaryFlags.push(opts.secondary) },
    }, 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    refEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(secondaryFlags).toEqual([false])
    editor.destroy()
  })

  test('ctrl-click and meta-click pass secondary: true', () => {
    const secondaryFlags: boolean[] = []
    const editor = createEditor({
      onChange() {}, onAtTrigger() {}, onSlashTrigger() {},
      onRefClick(_target, opts) { secondaryFlags.push(opts.secondary) },
    }, 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    refEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))
    refEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))

    expect(secondaryFlags).toEqual([true, true])
    editor.destroy()
  })

  test('middle-click (auxclick, button 1) passes secondary: true and is prevented', () => {
    const secondaryFlags: boolean[] = []
    const editor = createEditor({
      onChange() {}, onAtTrigger() {}, onSlashTrigger() {},
      onRefClick(_target, opts) { secondaryFlags.push(opts.secondary) },
    }, 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    const auxEvent = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    const prevented = !refEl.dispatchEvent(auxEvent)

    expect(secondaryFlags).toEqual([true])
    expect(prevented).toBe(true)
    editor.destroy()
  })

  test('middle-mousedown on a ref chip is prevented (suppresses browser autoscroll)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    const downEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 })
    const prevented = !refEl.dispatchEvent(downEvent)

    expect(prevented).toBe(true)
    editor.destroy()
  })

  test('auxclick with a non-middle button does not fire onRefClick', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('ver @[Ana](person:abc-1)')

    const refEl = editor.root.querySelector('a.ref') as HTMLAnchorElement
    refEl.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }))

    expect(hooks.refs).toEqual([])
    editor.destroy()
  })
})

describe('@ trigger', () => {
  test('typing @ fires onAtTrigger with the current range', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<div>hi @</div>'
    const textNode = editorEl.firstChild!.firstChild!
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(hooks.atRanges.length).toBe(1)
    editor.destroy()
  })

  test('typing @ inside a fenced code block does NOT fire onAtTrigger', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<pre>hi @</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild!
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(hooks.atRanges.length).toBe(0)
    editor.destroy()
  })

  test('the toolbar puts a hairline between its button groups, hidden from assistive tech', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    const bar = editor.root.querySelector('.tt-editor-toolbar')!
    const seps = Array.from(bar.querySelectorAll('.tt-editor-toolbar-sep'))
    expect(seps).toHaveLength(3)
    expect(seps.every((sep) => sep.getAttribute('aria-hidden') === 'true')).toBe(true)
    // Groups: text style (4) | lists and checklist (3) | headings and paragraph (4) | blocks and inserts.
    const sizes: number[] = []
    let run = 0
    for (const child of Array.from(bar.children)) {
      if (child.classList.contains('tt-editor-toolbar-sep')) { sizes.push(run); run = 0 } else if (child.classList.contains('tt-editor-btn')) run++
    }
    expect(sizes).toEqual([4, 3, 4])
    editor.destroy()
  })

  test('the @ toolbar button with the caret in a fenced code block inserts nothing', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<pre>code</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, textNode.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const moreBtn = Array.from(editor.root.querySelectorAll<HTMLButtonElement>('.tt-editor-toolbar button'))
      .find((b) => b.title === t('en-US', 'editor_more_title'))!
    moreBtn.click()
    Array.from(document.querySelectorAll<HTMLElement>('.tt-atref-item'))
      .find((el) => el.querySelector('span')?.textContent === t('en-US', 'editor_more_reference'))!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(editorEl.querySelector('pre')!.textContent).toBe('code')
    expect(hooks.atRanges.length).toBe(0)
    editor.destroy()
  })

  // Regression: contenteditable's native "select all + delete" can leave
  // editorEl with zero element children — no wrapping <div>/<p> at all,
  // unlike a freshly loaded note (setMd always leaves at least one block,
  // even for an empty string — see core/markdown.ts's mdToHtml). Typing "@"
  // right into that bare state lands the character as a direct text-node
  // child of editorEl, which the block-walk in currentBlockAndOffset()
  // can't resolve to a block, so the trigger silently didn't fire — until
  // the user pressed Enter first, which creates a real block as a side effect.
  test('typing @ into an editor emptied by select-all+delete (no wrapping block left) still fires onAtTrigger', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '' // simulates the post-"select all + Backspace" state
    editorEl.appendChild(document.createTextNode('@')) // simulates the browser's default action for the keystroke
    const textNode = editorEl.firstChild!
    const range = document.createRange()
    range.setStart(textNode, 1)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(hooks.atRanges.length).toBe(1)
    editor.destroy()
  })
})

describe('/ trigger', () => {
  // Same root cause as the @ regression above, for the slash-template trigger.
  test('typing / into an editor emptied by select-all+delete (no wrapping block left) still fires onSlashTrigger', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = ''
    editorEl.appendChild(document.createTextNode('/'))
    const textNode = editorEl.firstChild!
    const range = document.createRange()
    range.setStart(textNode, 1)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(hooks.slashRanges.length).toBe(1)
    editor.destroy()
  })
})

describe('keyboard shortcuts', () => {
  test.each([
    [{ key: 'b', ctrlKey: true }, 'bold'],
    [{ key: 'i', ctrlKey: true }, 'italic'],
    [{ key: 'u', ctrlKey: true }, 'underline'],
    // Strikethrough takes Ctrl+Shift+X (cross-app convention) and Ctrl+Shift+5
    // (fallback for Windows browsers/drivers that eat the X chord); both
    // matched by physical key (e.code) so the produced e.key across layouts
    // ('%' / '(' / a non-Latin X position) doesn't matter.
    [{ key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true }, 'strikeThrough'],
    [{ key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true }, 'strikeThrough'],
    [{ key: '5', code: 'Digit5', ctrlKey: true, shiftKey: true }, 'strikeThrough'],
    // Layout-independence: e.key for the physical position isn't the letter
    // (Dvorak/Colemak, or a dead-key/AltGr layout under Ctrl), so the match
    // must fall back to e.code — same as the digit-row shortcuts already do.
    [{ key: 'ñ', code: 'KeyB', ctrlKey: true }, 'bold'],
    [{ key: 'ç', code: 'KeyI', ctrlKey: true }, 'italic'],
    [{ key: 'º', code: 'KeyU', ctrlKey: true }, 'underline'],
  ])('%o -> execCommand(%s)', (init, cmd) => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    const e = dispatchKey(editorEl, init)
    expect(execSpy).toHaveBeenCalledWith(cmd, false, undefined)
    expect(e.defaultPrevented).toBe(true)
    editor.destroy()
  })

  test('Ctrl+1 formats block as h1', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    dispatchKey(editorEl, { key: '1', ctrlKey: true, code: 'Digit1' })
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<h1>')
    editor.destroy()
  })

  test('Ctrl+Shift+8 inserts unordered list', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    dispatchKey(editorEl, { key: '*', ctrlKey: true, shiftKey: true, code: 'Digit8' })
    expect(execSpy).toHaveBeenCalledWith('insertUnorderedList', false, undefined)
    editor.destroy()
  })

  // Chromium's toggle on a sub-item of the same kind leaves an <li> directly inside an <li>, un-nesting it.
  test.each([
    ['bullet', '- a\n  - b\n- c', 'Digit8', 'insertUnorderedList', false],
    ['numbered', '1. a\n   1. b', 'Digit7', 'insertOrderedList', false],
    ['bullet', '- a\n  - b\n- c', 'Digit7', 'insertOrderedList', true],
  ])('Ctrl+Shift+7/8 on a %s sub-item (%#): only switching it to the other kind reaches the browser', (_, md, code, cmd, runs) => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd(md)
    const sub = editorEl.querySelectorAll('li')[1]!
    const r = document.createRange(); r.setStart(sub.firstChild!, 1); r.collapse(true)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
    dispatchKey(editorEl, { key: '*', ctrlKey: true, shiftKey: true, code })
    if (runs) expect(execSpy).toHaveBeenCalledWith(cmd, false, undefined)
    else expect(execSpy).not.toHaveBeenCalledWith(cmd, false, undefined)
    // A top-level item still toggles natively.
    const top = editorEl.querySelector('li')!
    r.setStart(top.firstChild!, 1); r.collapse(true)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
    dispatchKey(editorEl, { key: '*', ctrlKey: true, shiftKey: true, code })
    expect(execSpy).toHaveBeenCalledWith(cmd, false, undefined)
    editor.destroy()
  })

  test('Ctrl+Shift+9 runs formatBlock <blockquote>', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('a line')
    const e = dispatchKey(editorEl, { key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true })
    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<blockquote>')
    editor.destroy()
  })

  test('Ctrl+K in the editor opens the link prompt and is consumed', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('x')

    const e = dispatchKey(editorEl, { key: 'k', code: 'KeyK', ctrlKey: true })
    expect(e.defaultPrevented).toBe(true)
    await Promise.resolve()
    expect(document.querySelector('.tt-modal-dialog')).not.toBeNull()

    // clean up the open modal
    const cancel = Array.from(document.querySelectorAll('.tt-modal-dialog button')).find(b => b.textContent === t('en-US', 'cancel')) as HTMLButtonElement
    cancel.click()
    editor.destroy()
  })
})

// Locks the full Ctrl/Ctrl+Shift shortcut set — every combo, its action, and
// its behaviour with the caret inside a fenced code block — before the
// dispatch ladder is refactored into a declarative table. Each row asserts
// the exact execCommand / DOM effect the current hand-written `if` chain
// produces, so the table version has to reproduce it byte for byte.
describe('keyboard shortcuts — full combo matrix', () => {
  function mount() {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const exec = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editor, editorEl, exec }
  }
  function caretIn(node: Node, offset: number): void {
    const r = document.createRange()
    r.setStart(node, offset); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)
  }

  test.each([
    ['Ctrl+2', { key: '2', code: 'Digit2', ctrlKey: true }, 'formatBlock', '<h2>'],
    ['Ctrl+3', { key: '3', code: 'Digit3', ctrlKey: true }, 'formatBlock', '<h3>'],
    ['Ctrl+0', { key: '0', code: 'Digit0', ctrlKey: true }, 'formatBlock', '<div>'],
    ['Ctrl+Shift+7', { key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true }, 'insertOrderedList', undefined],
  ])('%s -> execCommand', (_label, init, cmd, arg) => {
    const { editor, editorEl, exec } = mount()
    editor.setMd('a line')
    const e = dispatchKey(editorEl, init)
    expect(e.defaultPrevented).toBe(true)
    expect(exec).toHaveBeenCalledWith(cmd, false, arg)
    editor.destroy()
  })

  test.each([
    ['Ctrl+Shift+Q (blockquote fallback)', { key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true }],
    ['Ctrl+Shift+9 via e.key "9"', { key: '9', code: 'Digit9', ctrlKey: true, shiftKey: true }],
  ])('%s runs formatBlock <blockquote>', (_label, init) => {
    const { editor, editorEl, exec } = mount()
    editor.setMd('a line')
    const e = dispatchKey(editorEl, init)
    expect(e.defaultPrevented).toBe(true)
    expect(exec).toHaveBeenCalledWith('formatBlock', false, '<blockquote>')
    editor.destroy()
  })

  test('Ctrl+E without Shift is not a shortcut — not consumed, no execCommand', () => {
    const { editor, editorEl, exec } = mount()
    editor.setMd('a line')
    const e = dispatchKey(editorEl, { key: 'e', code: 'KeyE', ctrlKey: true })
    expect(e.defaultPrevented).toBe(false)
    expect(exec).not.toHaveBeenCalled()
    editor.destroy()
  })

  test('an unbound Ctrl+Shift chord (Ctrl+Shift+B) is left alone outside a code block', () => {
    const { editor, editorEl } = mount()
    editor.setMd('a line')
    const e = dispatchKey(editorEl, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true })
    expect(e.defaultPrevented).toBe(false)
    editor.destroy()
  })

  // Inside a <pre>: every formatting chord is swallowed (defaultPrevented) but
  // does nothing — except the code-block chord itself, which still fires to
  // leave the block (covered in 'code block editing').
  test.each([
    ['Ctrl+B', { key: 'b', code: 'KeyB', ctrlKey: true }, 'bold'],
    ['Ctrl+I', { key: 'i', code: 'KeyI', ctrlKey: true }, 'italic'],
    ['Ctrl+U', { key: 'u', code: 'KeyU', ctrlKey: true }, 'underline'],
    ['Ctrl+Shift+X', { key: 'X', code: 'KeyX', ctrlKey: true, shiftKey: true }, 'strikeThrough'],
    ['Ctrl+Shift+5', { key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true }, 'strikeThrough'],
    ['Ctrl+Shift+8', { key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true }, 'insertUnorderedList'],
    ['Ctrl+Shift+7', { key: '&', code: 'Digit7', ctrlKey: true, shiftKey: true }, 'insertOrderedList'],
    ['Ctrl+Shift+9', { key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true }, 'formatBlock'],
    ['Ctrl+Shift+Q', { key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true }, 'formatBlock'],
  ])('%s inside a <pre> is swallowed and inert', (_label, init, forbiddenCmd) => {
    const { editor, editorEl, exec } = mount()
    editorEl.innerHTML = '<pre>code</pre>'
    caretIn(editorEl.querySelector('pre')!.firstChild as Text, 2)
    const e = dispatchKey(editorEl, init)
    expect(e.defaultPrevented).toBe(true)
    expect(exec.mock.calls.some(c => c[0] === forbiddenCmd)).toBe(false)
    editor.destroy()
  })

  test('Ctrl+1/2/3/0 inside a <pre> are swallowed and apply no heading', () => {
    const { editor, editorEl, exec } = mount()
    editorEl.innerHTML = '<pre>code</pre>'
    caretIn(editorEl.querySelector('pre')!.firstChild as Text, 2)
    for (const code of ['Digit1', 'Digit2', 'Digit3', 'Digit0']) {
      const e = dispatchKey(editorEl, { key: code.slice(-1), code, ctrlKey: true })
      expect(e.defaultPrevented).toBe(true)
    }
    expect(exec.mock.calls.some(c => c[0] === 'formatBlock')).toBe(false)
    editor.destroy()
  })

  test('Ctrl+K inside a <pre> is swallowed and opens no link modal', async () => {
    const { editor, editorEl } = mount()
    editorEl.innerHTML = '<pre>code</pre>'
    caretIn(editorEl.querySelector('pre')!.firstChild as Text, 2)
    const e = dispatchKey(editorEl, { key: 'k', code: 'KeyK', ctrlKey: true })
    expect(e.defaultPrevented).toBe(true)
    await Promise.resolve()
    expect(document.querySelector('.tt-modal-dialog')).toBeNull()
    editor.destroy()
  })
})

describe('undo/redo (the editor\'s own snapshot stack)', () => {
  function setup(md: string): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const text = editorEl.firstElementChild!.firstChild!
    const range = document.createRange()
    range.setStart(text, text.textContent!.length)
    range.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    return { editor, editorEl }
  }

  test('Ctrl+Z takes a hand-made edit back and Ctrl+Shift+Z / Ctrl+Y put it in again', () => {
    const { editor, editorEl } = setup('    hello')
    const before = editor.getMd()
    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
    expect(editor.getMd()).toBe('hello')
    expect(dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(true)
    expect(editor.getMd()).toBe(before)
    dispatchKey(editorEl, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })
    expect(editor.getMd()).toBe('hello')
    dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true })
    dispatchKey(editorEl, { key: 'y', code: 'KeyY', ctrlKey: true })
    expect(editor.getMd()).toBe('hello')
    editor.destroy()
  })

  test('the browser\'s own history never runs, even with nothing to undo', () => {
    const { editor, editorEl } = setup('hello')
    expect(dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(true)
    for (const inputType of ['historyUndo', 'historyRedo']) {
      const e = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      editorEl.dispatchEvent(e)
      expect(e.defaultPrevented).toBe(true)
    }
    expect(editor.getMd()).toBe('hello')
    editor.destroy()
  })

  test('the Edit-menu historyUndo goes through the same stack', () => {
    const { editor, editorEl } = setup('    hello')
    const before = editor.getMd()
    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
    editorEl.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }))
    expect(editor.getMd()).toBe(before)
    editor.destroy()
  })

  // Chromium runs document.execCommand('undo') on its own history with no beforeinput to cancel; only the
  // input event says it happened. The editor takes that native step back and runs its own stack instead.
  test('a native history step (execCommand undo, no beforeinput) is taken back and replaced by the stack', async () => {
    const { editor, editorEl } = setup('    hello')
    const before = editor.getMd()
    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
    expect(editor.getMd()).toBe('hello')
    editorEl.tabIndex = 0
    editorEl.focus()
    // The opposite native command fires its own history input, which must not run the stack again.
    const exec = vi.spyOn(document, 'execCommand').mockImplementation((cmd) => {
      editorEl.dispatchEvent(new InputEvent('input', { inputType: cmd === 'redo' ? 'historyRedo' : 'historyUndo', bubbles: true }))
      return true
    })
    editorEl.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo', bubbles: true }))
    await Promise.resolve()
    expect(exec).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledWith('redo')
    expect(editor.getMd()).toBe(before)
    editorEl.dispatchEvent(new InputEvent('input', { inputType: 'historyRedo', bubbles: true }))
    await Promise.resolve()
    expect(exec).toHaveBeenLastCalledWith('undo')
    expect(editor.getMd()).toBe('hello')
    exec.mockRestore()
    editor.destroy()
  })

  // One native history per document: execCommand('undo') can land on an editor the user is not in. Its
  // native step is still taken back, but only the focused editor's stack runs; the store is told either way.
  test('a native history step on an unfocused editor is taken back without running its stack', async () => {
    vi.useFakeTimers()
    try {
      const hooksA = makeHooks()
      const a = createEditor(hooksA, 'en-US')
      document.body.appendChild(a.root)
      a.setMd('other')
      const { editor, editorEl } = setup('    hello')
      dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
      expect(editor.getMd()).toBe('hello')
      const aEl = a.root.querySelector('.editor') as HTMLElement
      aEl.tabIndex = 0
      aEl.focus()
      expect(document.activeElement).toBe(aEl)
      const exec = vi.spyOn(document, 'execCommand').mockReturnValue(true)
      editorEl.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo', bubbles: true }))
      await Promise.resolve()
      expect(exec).toHaveBeenCalledWith('redo')
      expect(editor.getMd()).toBe('hello') // its stack did not run
      expect(a.getMd()).toBe('other')
      exec.mockRestore()
      a.destroy()
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  test('the native take-back always tells the store, even with nothing on the stack', async () => {
    vi.useFakeTimers()
    try {
      const hooks = makeHooks()
      const editor = createEditor(hooks, 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd('hello')
      const editorEl = editor.root.querySelector('.editor') as HTMLElement
      editorEl.tabIndex = 0
      editorEl.focus()
      vi.advanceTimersByTime(1000)
      const before = hooks.changes
      const exec = vi.spyOn(document, 'execCommand').mockReturnValue(true)
      editorEl.dispatchEvent(new InputEvent('input', { inputType: 'historyUndo', bubbles: true }))
      await Promise.resolve()
      vi.advanceTimersByTime(1000)
      expect(hooks.changes).toBe(before + 1)
      exec.mockRestore()
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  // The collapse state of restored code blocks is matched to the removed ones from the end: a step that
  // pasted a collapsed block before an expanded one must not hand its state to the expanded one on undo.
  test('undo keeps an expanded code block expanded when the step also added a collapsed one before it', () => {
    const { editor, editorEl } = setup('x')
    const long = '```\n' + Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n```'
    editor.setMd(long)
    const e = editorEl.querySelector('pre')!
    e.removeAttribute('data-collapsed') // the user expanded it
    window.getSelection()!.removeAllRanges()
    recordEdit(editorEl, () => {
      const n = e.cloneNode(true) as HTMLElement
      n.append('?') // distinct, so the diff does not keep it as the original block
      n.setAttribute('data-collapsed', '')
      e.before(n)
      e.append('!')
    })
    expect(editorEl.querySelectorAll('pre')).toHaveLength(2)
    dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true })
    const pres = editorEl.querySelectorAll('pre')
    expect(pres).toHaveLength(1)
    expect(pres[0]!.hasAttribute('data-collapsed')).toBe(false)
    editor.destroy()
  })

  test('setMd starts a fresh history: Ctrl+Z cannot bring back the previous note', () => {
    const { editor, editorEl } = setup('    hello')
    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
    editor.setMd('other note')
    dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(editor.getMd()).toBe('other note')
    editor.destroy()
  })

  // Unlike setMd, a whole-note replace is an edit of the same note (the New 1:1 flow): one step, and the
  // history before it stays reachable.
  test('replaceMd swaps content as one undo step and keeps earlier history', async () => {
    const { editor, editorEl } = setup('    hello')
    const original = editor.getMd()
    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })
    const mdBefore = editor.getMd()
    expect(mdBefore).toBe('hello')
    await Promise.resolve() // the Tab's step closes at the end of its task; the replace is a later action
    editor.replaceMd('# New\n\n```\ncode\n```\n\nb')
    expect(editor.getMd()).toBe('# New\n\n```\ncode\n```\n\nb')
    dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(editor.getMd()).toBe(mdBefore)
    dispatchKey(editorEl, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(editor.getMd()).toBe(original)
    dispatchKey(editorEl, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })
    dispatchKey(editorEl, { key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true })
    expect(editor.getMd()).toBe('# New\n\n```\ncode\n```\n\nb')
    editor.destroy()
  })

  test('replaceMd tells the store about the new content', () => {
    vi.useFakeTimers()
    try {
      const hooks = makeHooks()
      const editor = createEditor(hooks, 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd('a')
      vi.advanceTimersByTime(1000)
      const before = hooks.changes
      editor.replaceMd('b')
      vi.advanceTimersByTime(1000)
      expect(hooks.changes).toBe(before + 1)
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  test('replaceMd places the caret on the target node and scrolls it into view', () => {
    const scroll = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    try {
      const { editor, editorEl } = setup('x')
      editor.replaceMd('# A\n\nfirst\n\nsecond\n\nlast', (root) =>
        [...root.children].find((c) => c.textContent === 'second') ?? null)
      const target = [...editorEl.children].find((c) => c.textContent === 'second')!
      const sel = window.getSelection()!
      expect(sel.isCollapsed).toBe(true)
      const r = sel.getRangeAt(0)
      expect(target.contains(r.startContainer)).toBe(true)
      const before = document.createRange()
      before.setStart(target, 0)
      before.setEnd(r.startContainer, r.startOffset)
      expect(before.toString()).toBe('')
      expect(scroll).toHaveBeenCalledTimes(1)
      expect(scroll.mock.contexts[0]).toBe(target)
      expect(scroll).toHaveBeenCalledWith({ block: 'center' })
      editor.destroy()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  test('replaceMd puts the caret at the end when there is no target', () => {
    const { editor, editorEl } = setup('x')
    editor.replaceMd('first\n\nlast', () => null)
    const r = window.getSelection()!.getRangeAt(0)
    expect(r.collapsed).toBe(true)
    const after = document.createRange()
    after.setStart(r.startContainer, r.startOffset)
    after.setEnd(editorEl, editorEl.childNodes.length)
    expect(after.toString()).toBe('')
    expect(editorEl.lastElementChild!.contains(r.startContainer) || r.startContainer === editorEl).toBe(true)
    editor.destroy()
  })

  test('replaceMd scrolls the end into view when there is no target', () => {
    const scroll = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    try {
      const { editor, editorEl } = setup('x')
      editor.replaceMd('first\n\nlast', () => null)
      expect(scroll).toHaveBeenCalledTimes(1)
      expect(scroll.mock.contexts[0]).toBe(editorEl.lastElementChild)
      expect(scroll).toHaveBeenCalledWith({ block: 'end' })
      editor.destroy()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  test('replaceMd is a no-op when read-only', () => {
    const { editor } = setup('a')
    try {
      setEditorsReadOnly(true)
      editor.replaceMd('b')
      expect(editor.getMd()).toBe('a')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })
})

describe('Tab indent', () => {
  test('leadingIndentLen counts leading space/nbsp chars, capped at 4', () => {
    expect(leadingIndentLen('')).toBe(0)
    expect(leadingIndentLen('abc')).toBe(0)
    expect(leadingIndentLen(' abc')).toBe(1)
    expect(leadingIndentLen('    abc')).toBe(4)
    expect(leadingIndentLen('      abc')).toBe(4)
    expect(leadingIndentLen('\u00a0\u00a0abc')).toBe(2)
    expect(leadingIndentLen(' \u00a0 \u00a0abc')).toBe(4)
  })

  test('Tab inserts a 4-char non-breaking indent at the caret', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    dispatchKey(editorEl, { key: 'Tab' })

    expect(execSpy).toHaveBeenCalledWith('insertText', false, '\u00a0\u00a0\u00a0\u00a0')
    editor.destroy()
  })

  test('Shift+Tab removes up to 4 leading indent chars from the current line', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('    hello')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const block = editorEl.firstElementChild as HTMLElement
    const textNode = block.firstChild!
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('hello')
    editor.destroy()
  })

  test('Shift+Tab on a line with no leading indent is a no-op', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('hello')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const block = editorEl.firstElementChild as HTMLElement
    const textNode = block.firstChild!
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('hello')
    editor.destroy()
  })

  test('Shift+Tab keeps the caret near its position, not jumped to line start', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('    hello world')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const block = editorEl.firstElementChild as HTMLElement
    const textNode = block.firstChild!
    // Caret right after "hello" (4 indent chars + "hello".length = 9).
    const range = document.createRange()
    range.setStart(textNode, 9)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('hello world')
    const newRange = window.getSelection()!.getRangeAt(0)
    const pre = document.createRange()
    pre.selectNodeContents(block)
    pre.setEnd(newRange.startContainer, newRange.startOffset)
    // 4 indent chars removed from an offset-9 caret -> offset 5, right after "hello".
    expect(pre.toString().length).toBe(5)
    editor.destroy()
  })
})

describe('list nesting via Tab/Shift+Tab', () => {
  function collapseInto(li: Element): void {
    const range = document.createRange()
    range.selectNodeContents(li)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test('Tab nests a list item under its previous sibling', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n- b')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    collapseInto(editorEl.querySelectorAll('li')[1]!)

    dispatchKey(editorEl, { key: 'Tab' })

    expect(editor.getMd()).toBe('- a\n  - b')
    editor.destroy()
  })

  test('Tab on the first item of a list is a no-op (nothing to nest under)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const md = '- a\n- b'
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    collapseInto(editorEl.querySelectorAll('li')[0]!)

    dispatchKey(editorEl, { key: 'Tab' })

    expect(editor.getMd()).toBe(md)
    editor.destroy()
  })

  test('Tab at max nesting depth (4 levels) is a no-op', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const md = '- a\n  - b\n    - c\n      - d\n      - e'
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const items = editorEl.querySelectorAll('li')
    collapseInto(items[items.length - 1]!) // "e", already at depth 3 alongside "d"

    dispatchKey(editorEl, { key: 'Tab' })

    expect(editor.getMd()).toBe(md)
    editor.destroy()
  })

  test('Shift+Tab promotes a nested item out one level, carrying its trailing siblings as its own children', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n  - b\n  - c\n- d')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    collapseInto(editorEl.querySelectorAll('li')[1]!) // "b"

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n- b\n  - c\n- d')
    editor.destroy()
  })

  // Contenteditable editing at depth can leave a sub-list one level off from
  // the direct-<li>-child shape setMd produces: wrapped in a stray <div>
  // inside the <li>, or as a direct child of the ancestor list (sibling to
  // the <li> it followed). htmlToMd's nestedListsOf already tolerates these;
  // Shift+Tab's outdent must too, or it silently no-ops on a visibly nested
  // item.
  test('Shift+Tab promotes a nested item whose sub-list is wrapped in a stray <div>', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<ul><li>a<div><ul><li>b</li><li>c</li></ul></div></li></ul>'
    expect(editor.getMd()).toBe('- a\n  - b\n  - c') // precondition
    collapseInto(editorEl.querySelectorAll('li')[1]!) // "b"

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n- b\n  - c')
    editor.destroy()
  })

  test('Shift+Tab promotes a nested item whose sub-list is a direct child of the parent list', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<ul><li>a</li><ul><li>b</li><li>c</li></ul></ul>'
    expect(editor.getMd()).toBe('- a\n  - b\n  - c') // precondition
    collapseInto(editorEl.querySelectorAll('li')[1]!) // "b"

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n- b\n  - c')
    editor.destroy()
  })

  test('Shift+Tab on a top-level list item is a no-op', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const md = '- a\n- b'
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    collapseInto(editorEl.querySelectorAll('li')[0]!)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe(md)
    editor.destroy()
  })

  function selectAcross(startLi: Element, endLi: Element): void {
    const range = document.createRange()
    range.setStart(startLi.firstChild!, 0)
    range.setEnd(endLi.firstChild!, endLi.firstChild!.textContent!.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test('Tab with multiple sibling list items selected nests the whole batch together', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n- b\n- c')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const [, liB, liC] = Array.from(editorEl.querySelectorAll('li'))
    selectAcross(liB!, liC!)

    dispatchKey(editorEl, { key: 'Tab' })

    expect(editor.getMd()).toBe('- a\n  - b\n  - c')
    editor.destroy()
  })

  test('Shift+Tab with multiple sibling nested items selected promotes the whole batch together', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n  - b\n  - c\n- d')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const items = editorEl.querySelectorAll('li')
    selectAcross(items[1]!, items[2]!) // "b", "c"

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n- b\n- c\n- d')
    editor.destroy()
  })

  test('Tab keeps the caret in the item just nested, not jumped elsewhere', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n- bb')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const liB = editorEl.querySelectorAll('li')[1]!
    const range = document.createRange()
    range.setStart(liB.firstChild!, 1) // caret between "b" and "b"
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab' })

    expect(editor.getMd()).toBe('- a\n  - bb')
    const newRange = window.getSelection()!.getRangeAt(0)
    expect(closestLiOf(newRange.startContainer)?.textContent).toBe('bb')
    const pre = document.createRange()
    pre.selectNodeContents(closestLiOf(newRange.startContainer)!)
    pre.setEnd(newRange.startContainer, newRange.startOffset)
    expect(pre.toString().length).toBe(1)
    editor.destroy()
  })

  test('Shift+Tab keeps the caret in the item just promoted, not jumped to the line above (regression)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n  - bb')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const liB = editorEl.querySelectorAll('li')[1]!
    const range = document.createRange()
    range.setStart(liB.firstChild!, 1) // caret between "b" and "b"
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n- bb')
    const newRange = window.getSelection()!.getRangeAt(0)
    expect(closestLiOf(newRange.startContainer)?.textContent).toBe('bb')
    const pre = document.createRange()
    pre.selectNodeContents(closestLiOf(newRange.startContainer)!)
    pre.setEnd(newRange.startContainer, newRange.startOffset)
    expect(pre.toString().length).toBe(1)
    editor.destroy()
  })

  test('Shift+Tab at deeper nesting (3rd level) also keeps the caret in place (regression)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- a\n  - b\n    - cc')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const liC = editorEl.querySelectorAll('li')[2]!
    const range = document.createRange()
    range.setStart(liC.firstChild!, 1) // caret between "c" and "c"
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Tab', shiftKey: true })

    expect(editor.getMd()).toBe('- a\n  - b\n  - cc')
    const newRange = window.getSelection()!.getRangeAt(0)
    expect(closestLiOf(newRange.startContainer)?.textContent).toBe('cc')
    const pre = document.createRange()
    pre.selectNodeContents(closestLiOf(newRange.startContainer)!)
    pre.setEnd(newRange.startContainer, newRange.startOffset)
    expect(pre.toString().length).toBe(1)
    editor.destroy()
  })
})

describe('headings do not apply to list items', () => {
  function caretInto(node: Node): void {
    const range = document.createRange()
    range.selectNodeContents(node)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test.each([
    ['a nested', '- parent\n  - child', 1],
    ['a top-level', '- only', 0],
  ])('Ctrl+1 on %s list item is a no-op — no formatBlock, structure intact', (_label, md, liIndex) => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    caretInto(editorEl.querySelectorAll('li')[liIndex]!)

    dispatchKey(editorEl, { key: '1', code: 'Digit1', ctrlKey: true })

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<h1>')
    expect(editor.getMd()).toBe(md)
    editor.destroy()
  })

  test('the H1 toolbar button on a list item is a no-op too', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('- parent\n  - child')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    caretInto(editorEl.querySelectorAll('li')[1]!)

    const btn = Array.from(editor.root.querySelectorAll('.tt-editor-toolbar button')).find(
      (b) => b.getAttribute('title') === t('en-US', 'editor_h1_title')
    ) as HTMLButtonElement
    btn.click()

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<h1>')
    expect(editor.getMd()).toBe('- parent\n  - child')
    editor.destroy()
  })

  test('typing "# " inside a list item leaves the literal text, no heading', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<ul><li># </li></ul>'
    const li = editorEl.querySelector('li')!
    caretInto(li)
    // place caret at end of the "# " text
    const tn = li.firstChild as Text
    const r = document.createRange(); r.setStart(tn, tn.textContent!.length); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('h1')).toBeNull()
    expect(editorEl.querySelector('li')!.textContent).toBe('# ')
    editor.destroy()
  })

  // Chromium's insertUnorderedList on an item toggles the list off, leaving an <li> inside an <li> and the
  // items above it un-nested — so a list prefix inside an item never reaches execCommand.
  test.each([
    ['ul', '- '],
    ['ol', '1. '],
  ])('typing its own list prefix in a %s sub-item is consumed: the item stays where it was', (tag, prefix) => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = `<${tag}><li>a<${tag}><li>b</li><li>${prefix}</li></${tag}></li></${tag}>`
    const li = editorEl.querySelectorAll('li')[2]!
    const tn = li.firstChild as Text
    const r = document.createRange(); r.setStart(tn, tn.textContent!.length); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(execSpy).not.toHaveBeenCalledWith('insertUnorderedList', false, undefined)
    expect(execSpy).not.toHaveBeenCalledWith('insertOrderedList', false, undefined)
    expect(editorEl.innerHTML).toBe(`<${tag}><li>a<${tag}><li>b</li><li><br></li></${tag}></li></${tag}>`)
    expect(li.contains(window.getSelection()!.anchorNode)).toBe(true)
    editor.destroy()
  })

  test('typing "- " in a numbered sub-item stays literal text, the structure untouched', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<ol><li>a<ol><li>- </li></ol></li></ol>'
    const tn = editorEl.querySelectorAll('li')[1]!.firstChild as Text
    const r = document.createRange(); r.setStart(tn, tn.textContent!.length); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(execSpy).not.toHaveBeenCalledWith('insertUnorderedList', false, undefined)
    expect(editorEl.innerHTML).toBe('<ol><li>a<ol><li>- </li></ol></li></ol>')
    editor.destroy()
  })

  test('Ctrl+1 on a plain (non-list) line still applies a heading', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('just text')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    caretInto(editorEl.firstChild!)

    dispatchKey(editorEl, { key: '1', code: 'Digit1', ctrlKey: true })

    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<h1>')
    editor.destroy()
  })
})

function closestLiOf(node: Node): HTMLElement | null {
  let n: Node | null = node
  while (n) {
    if (n instanceof HTMLElement && n.tagName === 'LI') return n
    n = n.parentElement
  }
  return null
}

describe('toolbar', () => {
  test('More > Editor help opens the help modal on its Editor tab', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    expect(editor.root.querySelector('button[title="Editor help"]')).toBeNull()
    editor.root.querySelector<HTMLButtonElement>(`button[title="${t('en-US', 'editor_more_title')}"]`)!.click()
    const item = Array.from(document.querySelectorAll<HTMLElement>('.tt-atref-item')).find((el) => el.textContent === t('en-US', 'editor_help_title'))!
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    expect(document.querySelector('.tt-modal-overlay')).not.toBeNull()
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(t('en-US', 'help_tab_editor'))
    // Close it for real: wiping document.body would leave the modal's
    // document-level keydown listener live, trapping Tab in later tests.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
    editor.destroy()
  })

  test('has paragraph and clear-formatting buttons', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const buttons = Array.from(editor.root.querySelectorAll('button'))
    expect(buttons.find((b) => b.title === t('en-US', 'editor_paragraph_title'))).not.toBeUndefined()
    expect(buttons.find((b) => b.title === t('en-US', 'editor_clear_format_title'))).not.toBeUndefined()
    editor.destroy()
  })

  function toolbarButton(editor: Editor, title: string): HTMLButtonElement {
    return Array.from(editor.root.querySelectorAll('button')).find((b) => b.title === title) as HTMLButtonElement
  }

  // The More menu holds the Insert group (template, reference) and the Copy group.
  function openCopyMenu(editor: Editor): void {
    toolbarButton(editor, t('en-US', 'editor_more_title')).click()
  }

  /** A More-menu row's label, without the shortcut hint an Insert row carries. */
  const menuItemLabel = (el: Element): string | null => el.querySelector('span')?.textContent ?? el.textContent

  function pickCopyOption(label: string): void {
    const item = Array.from(document.querySelectorAll('.tt-atref-item')).find((el) => menuItemLabel(el) === label) as HTMLElement
    item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  test('More button opens Insert (template, reference), Copy (plain/formatted/markdown) and Help groups, closed on Escape', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)

    openCopyMenu(editor)

    const headers = Array.from(document.querySelectorAll('.tt-atref-dropdown .tt-atref-group-header')).map((el) => el.textContent)
    expect(headers).toEqual([t('en-US', 'editor_more_group_insert'), t('en-US', 'editor_more_group_copy'), t('en-US', 'editor_more_group_help')])
    const labels = Array.from(document.querySelectorAll('.tt-atref-item')).map(menuItemLabel)
    expect(labels).toEqual([
      t('en-US', 'editor_more_template'),
      t('en-US', 'editor_more_reference'),
      t('en-US', 'editor_copy_option_plain'),
      t('en-US', 'editor_copy_option_formatted'),
      t('en-US', 'editor_copy_option_markdown'),
      t('en-US', 'editor_help_title'),
    ])
    const hints = Array.from(document.querySelectorAll('.tt-more-menu-hint')).map((el) => el.textContent)
    expect(hints).toEqual(['/', '@'])

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    editor.destroy()
  })

  test('More menu in a read-only editor leaves out the Insert group', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    try {
      setEditorsReadOnly(true)
      openCopyMenu(editor)
      const headers = Array.from(document.querySelectorAll('.tt-atref-dropdown .tt-atref-group-header')).map((el) => el.textContent)
      expect(headers).toEqual([t('en-US', 'editor_more_group_copy'), t('en-US', 'editor_more_group_help')])
      expect(Array.from(document.querySelectorAll('.tt-atref-item')).map(menuItemLabel)).toEqual([
        t('en-US', 'editor_copy_option_plain'),
        t('en-US', 'editor_copy_option_formatted'),
        t('en-US', 'editor_copy_option_markdown'),
        t('en-US', 'editor_help_title'),
      ])
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  test('More menu Template… fires the slash trigger and closes the menu', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('hello')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const fired = vi.fn()
    editorEl.addEventListener(SLASH_TRIGGER_EVENT, fired)

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_more_template'))

    expect(fired).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    editor.destroy()
  })

  test('More menu Enter does not reach the editor (a picker it opens must not see the same Enter)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('hello')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const fired = vi.fn()
    editorEl.addEventListener(SLASH_TRIGGER_EVENT, fired)
    const seen = vi.fn()
    editorEl.addEventListener('keydown', seen)

    openCopyMenu(editor)
    editorEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(fired).toHaveBeenCalledTimes(1) // Template... is the first row, selected on open
    expect(seen).not.toHaveBeenCalled()
    editor.destroy()
  })

  test('copy button opens a menu closed by an outside click', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)

    openCopyMenu(editor)
    expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull()

    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull()
    editor.destroy()
  })

  test('copy menu supports Up/Down + Enter keyboard navigation', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    openCopyMenu(editor)
    const items = () => Array.from(document.querySelectorAll('.tt-atref-item'))
    expect(items()[0]!.classList.contains('selected')).toBe(true) // opens with the first option selected

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(items()[0]!.classList.contains('selected')).toBe(false)
    expect(items()[1]!.classList.contains('selected')).toBe(true)
    for (let i = 0; i < 3; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(items()[4]!.classList.contains('selected')).toBe(true) // last option = Copy > Markdown

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(writeText).toHaveBeenCalledWith('**bold** text')
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull() // menu closes after commit

    editor.destroy()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  test('copy menu does not act while a modal is open (e.g. an async save-conflict error appearing over it)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    openCopyMenu(editor)
    document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tt-modal-overlay' }))

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    expect(writeText).not.toHaveBeenCalled()
    expect(document.querySelector('.tt-atref-dropdown')).not.toBeNull() // still open, untouched

    editor.destroy()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  test('copy menu clamps to the viewport when the toolbar button sits near the right/bottom edge', () => {
    const originalGetRect = Element.prototype.getBoundingClientRect
    const originalInnerWidth = window.innerWidth
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    Element.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      const base = { x: 0, y: 0, toJSON: () => ({}) }
      if (this.classList.contains('tt-atref-dropdown')) {
        return { ...base, left: 780, right: 980, top: 580, bottom: 780, width: 200, height: 200 } as DOMRect
      }
      return originalGetRect.call(this)
    }

    try {
      const editor = createEditor(makeHooks(), 'en-US')
      document.body.appendChild(editor.root)

      openCopyMenu(editor)
      const menu = document.querySelector<HTMLElement>('.tt-atref-dropdown')!
      expect(parseFloat(menu.style.left)).toBeLessThanOrEqual(800 - 8 - 200)
      expect(parseFloat(menu.style.top)).toBeLessThanOrEqual(600 - 8 - 200)

      editor.destroy()
    } finally {
      Element.prototype.getBoundingClientRect = originalGetRect
      Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
      Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true })
    }
  })

  test('"Copy formatted" falls back to selection + execCommand when the async Clipboard API is unavailable (e.g. jsdom, older browsers)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_copy_option_formatted'))

    expect(execSpy).toHaveBeenCalledWith('copy', false, undefined)
    const sel = window.getSelection()!
    expect(sel.rangeCount).toBe(0) // selection cleared after copying, so it doesn't visually linger
    expect(document.querySelector('.tt-atref-dropdown')).toBeNull() // menu closes after picking
    editor.destroy()
  })

  test('"Copy formatted" writes plain HTML via the async Clipboard API when available, with no background styling anywhere in it', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text [site](https://e.com) @[Ana](person:p1)')

    const write = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { write } })
    class FakeClipboardItem {
      constructor(public items: Record<string, Blob>) {}
    }
    ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem
    // jsdom's bundled Blob has no .text() to read content back out of — spy
    // on the Blob constructor instead to capture the raw string it was built
    // from, which is all this test needs to verify.
    const blobParts: string[] = []
    const RealBlob = Blob
    class SpyBlob extends RealBlob {
      constructor(parts: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts)
        blobParts.push(String(parts[0]))
      }
    }
    vi.stubGlobal('Blob', SpyBlob)

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_copy_option_formatted'))
    await Promise.resolve() // let the write() promise settle

    expect(write).toHaveBeenCalledOnce()
    const html = blobParts[0]!
    expect(html).toContain('<strong>bold</strong>')
    expect(html).not.toMatch(/background/i)
    // The editor's hover hints and non-editable marks are display only.
    expect(html).toContain('data-ref="person:p1"')
    expect(html).not.toContain('title=')
    expect(html).not.toContain('contenteditable')

    editor.destroy()
    Reflect.deleteProperty(navigator, 'clipboard')
    Reflect.deleteProperty(globalThis as object, 'ClipboardItem')
    vi.unstubAllGlobals()
  })

  test('"Copy plain text" copies textContent via the Clipboard API when available', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_copy_option_plain'))

    expect(writeText).toHaveBeenCalledWith('bold text')
    editor.destroy()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  test('"Copy plain text" falls back to a hidden textarea + execCommand when the Clipboard API is unavailable', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('plain content')
    Reflect.deleteProperty(navigator, 'clipboard')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_copy_option_plain'))

    expect(execSpy).toHaveBeenCalledWith('copy', false, undefined)
    editor.destroy()
  })

  test('"Copy as markdown" copies the raw markdown source via the Clipboard API when available', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('**bold** text')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_copy_option_markdown'))

    expect(writeText).toHaveBeenCalledWith('**bold** text')
    editor.destroy()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  describe('copy menu with pictures', () => {
    const ID = 'a'.repeat(32)
    const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

    function pictureEditor(uris: Record<string, string | null> = { [ID]: 'data:image/webp;base64,AAAA' }, lateFor?: Promise<void>) {
      const images = {
        getDataUri: vi.fn(async (id: string) => { if (lateFor) await lateFor; return uris[id] ?? null }),
        getMeta: vi.fn(() => ({ mime: 'image/webp', w: 40, h: 30, bytes: 4 })),
        importFiles: vi.fn(async () => []),
        dispose: vi.fn(),
      }
      const editor = createEditor({ ...makeHooks(), images }, 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd(`before\n\n![shot](img:${ID})\n\nafter`)
      return { editor, images }
    }

    /** Captures what the async Clipboard API receives, flavor by flavor. */
    function captureClipboard() {
      const write = vi.fn().mockResolvedValue(undefined)
      Object.assign(navigator, { clipboard: { write, writeText: vi.fn().mockResolvedValue(undefined) } })
      class FakeClipboardItem { constructor(public items: Record<string, Blob>) {} }
      ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem
      const parts: string[] = []
      const RealBlob = Blob
      class SpyBlob extends RealBlob {
        constructor(p: BlobPart[], o?: BlobPropertyBag) { super(p, o); parts.push(`${o?.type}|${String(p[0])}`) }
      }
      vi.stubGlobal('Blob', SpyBlob)
      return { write, flavor: (type: string) => parts.find((x) => x.startsWith(`${type}|`))?.slice(type.length + 1) }
    }
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard')
      Reflect.deleteProperty(globalThis as object, 'ClipboardItem')
      vi.unstubAllGlobals()
      document.querySelectorAll('.tt-toast').forEach((n) => n.remove())
    })

    test('copy formatted carries real, centered picture markup and none of the editor internals', async () => {
      const { editor } = pictureEditor()
      const cb = captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_formatted'))
      await flush()
      const html = cb.flavor('text/html')!
      expect(html).toContain('<img src="data:image/webp')
      expect(html).toContain('text-align:center')
      expect(html).not.toContain('data-img-id')
      expect(html).not.toContain('contenteditable')
      expect(html).not.toContain('tt-img')
      expect(cb.flavor('text/plain')).toBe('before\n\n[image: shot]\n\nafter')
      editor.destroy()
    })

    test('waits for a picture that is slow to load instead of leaving it out', async () => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      const { editor } = pictureEditor(undefined, gate)
      const cb = captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_formatted'))
      await flush()
      expect(cb.write).not.toHaveBeenCalled()
      release()
      await flush()
      expect(cb.write).toHaveBeenCalledOnce()
      expect(cb.flavor('text/html')).toContain('data:image/webp')
      editor.destroy()
    })

    test('a picture whose bytes are gone is left out of the formatted copy', async () => {
      const { editor } = pictureEditor({ [ID]: null })
      const cb = captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_formatted'))
      await flush()
      const html = cb.flavor('text/html')!
      expect(html).not.toContain('<img')
      expect(html).toContain('before')
      expect(html).toContain('after')
      editor.destroy()
    })

    test('the selection fallback also receives the cleaned, centered clone', async () => {
      const { editor } = pictureEditor()
      let wrapperHtml = ''
      vi.spyOn(document, 'execCommand').mockImplementation((cmd: string) => {
        if (cmd === 'copy') wrapperHtml = (document.querySelector('div[style*="-9999px"]') as HTMLElement).innerHTML
        return true
      })
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_formatted'))
      await flush()
      expect(wrapperHtml).toContain('data:image/webp')
      expect(wrapperHtml).toContain('text-align:center')
      expect(wrapperHtml).not.toContain('contenteditable')
      expect(wrapperHtml).not.toContain('data-img-id')
      editor.destroy()
    })

    test('copy plain text shows [image: ALT] markers', () => {
      const { editor } = pictureEditor()
      const cb = captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_plain'))
      expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('before\n\n[image: shot]\n\nafter')
      expect(cb.write).not.toHaveBeenCalled()
      editor.destroy()
    })

    test('copy markdown keeps the references and says so exactly once', async () => {
      const { editor } = pictureEditor()
      captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_markdown'))
      expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(expect.stringContaining(`![shot](img:${ID})`))
      const toasts = Array.from(document.querySelectorAll('.tt-toast[data-toast-key="image-copy-md"]'))
      expect(toasts).toHaveLength(1)
      expect(toasts[0]!.textContent).toBe(t('en-US', 'img_copy_md_toast'))
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_markdown'))
      expect(document.querySelectorAll('.tt-toast[data-toast-key="image-copy-md"]')).toHaveLength(1) // replaced, not stacked
      editor.destroy()
    })

    test('copy markdown of a note without pictures shows no toast', () => {
      const editor = createEditor(makeHooks(), 'en-US')
      document.body.appendChild(editor.root)
      editor.setMd('just text')
      captureClipboard()
      openCopyMenu(editor)
      pickCopyOption(t('en-US', 'editor_copy_option_markdown'))
      expect(document.querySelectorAll('.tt-toast')).toHaveLength(0)
      editor.destroy()
    })
  })

  test('More menu Reference… inserts "@" at the caret via execCommand, same path real typing takes', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('hello')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)

    openCopyMenu(editor)
    pickCopyOption(t('en-US', 'editor_more_reference'))

    expect(execSpy).toHaveBeenCalledWith('insertText', false, '@')
    editor.destroy()
  })

  test('❝ button runs formatBlock <blockquote> then flattens nesting', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('a line')
    toolbarButton(editor, t('en-US', 'editor_quote_title')).click()
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<blockquote>')
    editor.destroy()
  })

  test('❝ button collapses a nested blockquote to one level', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<blockquote>outer<blockquote>inner</blockquote></blockquote>'
    toolbarButton(editor, t('en-US', 'editor_quote_title')).click()
    expect(editorEl.querySelectorAll('blockquote').length).toBe(1)
    editor.destroy()
  })

  test('❝ button normalizes a <div>-built multi-line blockquote to <br>-separated lines (getMd keeps the breaks)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<blockquote><div>a</div><div>b</div></blockquote>'
    toolbarButton(editor, t('en-US', 'editor_quote_title')).click()
    expect(editor.getMd()).toBe('> a\n> b')
    editor.destroy()
  })

  test('🧹 clear-formatting also drops blockquote styling', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('blockquote')!)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range)

    toolbarButton(editor, t('en-US', 'editor_clear_format_title')).click()

    expect(editorEl.querySelector('blockquote')).toBeNull()
    editor.destroy()
  })

  test('— button inserts an <hr> after the current block and round-trips', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('first line\nsecond line')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const firstDiv = editorEl.querySelector('div')!
    const range = document.createRange()
    range.selectNodeContents(firstDiv); range.collapse(false)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range)

    toolbarButton(editor, t('en-US', 'editor_hr_title')).click()

    expect(editorEl.querySelector('hr')).not.toBeNull()
    expect(editor.getMd()).toBe('first line\n---\nsecond line')
    editor.destroy()
  })

  const linkInput = (name: 'tt-link-text' | 'tt-link-url'): HTMLInputElement =>
    document.querySelector(`.tt-modal-dialog input[name="${name}"]`) as HTMLInputElement
  const linkModalButton = (key: 'save' | 'cancel'): HTMLButtonElement =>
    Array.from(document.querySelectorAll('.tt-modal-dialog button')).find(b => b.textContent === t('en-US', key)) as HTMLButtonElement

  // Drive the two-field link modal. `text: undefined` leaves the text field
  // at whatever it was pre-filled with; `text: ''` clears it.
  async function answerLink(res: { text?: string; url: string } | null): Promise<void> {
    // one microtask for the modal to mount
    await Promise.resolve()
    if (res === null) { linkModalButton('cancel').click(); return }
    if (res.text !== undefined) linkInput('tt-link-text').value = res.text
    linkInput('tt-link-url').value = res.url
    linkModalButton('save').click()
  }

  test('🔗 button wraps the selection as a markdown link', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('see docs here')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const textNode = editorEl.querySelector('div')!.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, 4); range.setEnd(textNode, 8) // "docs"
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    // The selected text pre-fills the text field.
    expect(linkInput('tt-link-text').value).toBe('docs')
    await answerLink({ url: 'https://example.com' })

    const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
    expect(inserted).toBe('[docs](https://example.com)')
    editor.destroy()
  })

  test('🔗 button collapses whitespace in a multi-line selection so the link text stays a single line', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const div = editorEl.querySelector('div')!
    div.textContent = 'a\nb'
    const textNode = div.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, 0); range.setEnd(textNode, 3) // "a\nb"
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ url: 'https://example.com' })

    const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
    expect(inserted).toBe('[a b](https://example.com)')
    editor.destroy()
  })

  test('🔗 button with no selection and no text entered uses the URL as the link text', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    // Both fields start empty when nothing is selected.
    expect(linkInput('tt-link-text').value).toBe('')
    expect(linkInput('tt-link-url').value).toBe('')
    await answerLink({ url: 'https://example.com' })
    const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
    expect(inserted).toBe('[https://example.com](https://example.com)')
    editor.destroy()
  })

  test('🔗 button with no selection: both fields filled in insert [text](url)', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ text: 'the site', url: 'https://example.com' })
    const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
    expect(inserted).toBe('[the site](https://example.com)')
    editor.destroy()
  })

  test('🔗 button: a scheme-less address gets https:// prepended before validation', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    for (const [typed, expected] of [
      ['google.com', 'https://google.com'],
      ['www.google.com', 'https://www.google.com'],
    ] as const) {
      execSpy.mockClear()
      toolbarButton(editor, t('en-US', 'editor_link_title')).click()
      await answerLink({ text: 'g', url: typed })
      const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
      expect(inserted).toBe(`[g](${expected})`)
    }
    editor.destroy()
  })

  test('🔗 button: an explicit scheme is left untouched (mailto:, and javascript: still rejected)', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ text: 'mail', url: 'mailto:a@b.com' })
    expect(execSpy.mock.calls.find(c => c[0] === 'insertText')![2]).toBe('[mail](mailto:a@b.com)')

    execSpy.mockClear()
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ url: 'javascript:alert(1)' })
    expect(execSpy.mock.calls.some(c => c[0] === 'insertText')).toBe(false)
    expect(document.querySelector('.tt-modal-dialog .tt-field-error')!.textContent)
      .toBe(t('en-US', 'editor_link_invalid_url'))
    linkModalButton('cancel').click()
    editor.destroy()
  })

  test('🔗 button: cancelling the prompt inserts nothing', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink(null)
    expect(execSpy.mock.calls.some(c => c[0] === 'insertText')).toBe(false)
    editor.destroy()
  })

  test('🔗 button inserts the link at the saved selection, not appended, after the modal steals focus', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    // jsdom's execCommand is inert; emulate just enough of insertText
    // (replace the current selection with a text node) to observe WHERE the
    // link lands — the spy-arg-only tests can't see the misplacement bug.
    vi.spyOn(document, 'execCommand').mockImplementation((cmd: string, _ui?: boolean, value?: string) => {
      if (cmd === 'insertText' && typeof value === 'string') {
        const s = window.getSelection()
        if (s && s.rangeCount > 0) {
          const r = s.getRangeAt(0)
          r.deleteContents()
          r.insertNode(document.createTextNode(value))
        }
      }
      return true
    })
    editor.setMd('see docs here')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const textNode = editorEl.querySelector('div')!.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, 4); range.setEnd(textNode, 8) // "docs"
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ url: 'https://example.com' })

    // Landed in place, replacing "docs" — NOT appended to the end.
    // (Compared as text: in a browser insertText's input event then turns the
    // literal into a real link — e2e/link-insert.spec.ts — which this inert stand-in doesn't fire.)
    expect(editor.root.querySelector('.editor')!.textContent).toBe('see [docs](https://example.com) here')
    // Every other test in this file destroys its editor; skipping it here left
    // this one in editor.ts's module-level `liveEditors` for the rest of the
    // run, which the shared-selectionchange-listener test downstream can see.
    editor.destroy()
  })

  test('🔗 button: a javascript: URL is rejected in-place — modal stays open with an error, nothing inserted', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ url: 'javascript:alert(1)' })

    expect(execSpy.mock.calls.some(c => c[0] === 'insertText')).toBe(false)
    // Modal still open, input intact, error shown.
    expect(document.querySelector('.tt-modal-overlay')).not.toBeNull()
    expect(linkInput('tt-link-url').value).toBe('javascript:alert(1)')
    expect(document.querySelector('.tt-modal-dialog .tt-field-error')!.textContent)
      .toBe(t('en-US', 'editor_link_invalid_url'))
    editor.destroy()
  })

  test('🔗 button: correcting a rejected URL then confirming inserts the link', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ text: 'site', url: 'not a url' })
    expect(execSpy.mock.calls.some(c => c[0] === 'insertText')).toBe(false)
    // Fix it and confirm again — same still-open modal.
    await answerLink({ url: 'https://example.com' })
    const inserted = execSpy.mock.calls.find(c => c[0] === 'insertText')![2]
    expect(inserted).toBe('[site](https://example.com)')
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
    editor.destroy()
  })

  test('🔗 button: caret inside an existing link opens the modal pre-filled to edit it', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('see [the docs](https://example.com/x)')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    const caret = document.createRange()
    caret.setStart(a.firstChild!, 3); caret.collapse(true)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(caret)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    expect(document.querySelector('.tt-modal-title')!.textContent).toBe(t('en-US', 'editor_link_edit_title'))
    expect(linkInput('tt-link-text').value).toBe('the docs')
    expect(linkInput('tt-link-url').value).toBe('https://example.com/x')

    await answerLink({ url: 'https://example.com/y' })
    // The whole <a> node was swapped, text kept — no nested [[…](…)](…).
    expect(editor.getMd()).toBe('see [the docs](https://example.com/y)')
    expect(editorEl.querySelectorAll('a[href]')).toHaveLength(1)
    editor.destroy()
  })

  test('🔗 button: "Remove link" in edit mode unwraps the <a>, keeping its text', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('see [the docs](https://example.com/x) now')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    const caret = document.createRange()
    caret.setStart(a.firstChild!, 3); caret.collapse(true)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(caret)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    const removeBtn = Array.from(document.querySelectorAll('.tt-modal-dialog button'))
      .find(b => b.textContent === t('en-US', 'editor_link_remove')) as HTMLButtonElement
    expect(removeBtn).toBeTruthy()
    removeBtn.click()
    await Promise.resolve() // let insertLink's post-await continuation run
    await Promise.resolve()

    expect(editorEl.querySelector('a[href]')).toBeNull()
    expect(editor.getMd()).toBe('see the docs now')
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
    editor.destroy()
  })

  test('🔗 button: no "Remove link" button when inserting a new link', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('plain text')

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    const removeBtn = Array.from(document.querySelectorAll('.tt-modal-dialog button'))
      .find(b => b.textContent === t('en-US', 'editor_link_remove'))
    expect(removeBtn).toBeUndefined()
    editor.destroy()
  })

  test('🔗 button: editing an existing link can change its text', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('see [the docs](https://example.com/x)')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    const caret = document.createRange()
    caret.setStart(a.firstChild!, 3); caret.collapse(true)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(caret)

    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ text: 'the manual', url: 'https://example.com/x' })
    expect(editor.getMd()).toBe('see [the manual](https://example.com/x)')
    editor.destroy()
  })

  test('🔗 button: re-editing a link built by typed markdown does not double-wrap it', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('')
    // build the link the way the user did — by typing the markdown pattern
    const div = editorEl.querySelector('div')!
    div.textContent = 'go [site](https://example.com)'
    const r = document.createRange(); r.selectNodeContents(div); r.collapse(false)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    expect(a).not.toBeNull()

    // caret inside it, Ctrl+K, change only the URL
    const caret = document.createRange()
    caret.setStart(a.firstChild!, 2); caret.collapse(true)
    s.removeAllRanges(); s.addRange(caret)
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await answerLink({ url: 'https://example.com/next' })

    expect(editor.getMd()).toBe('go [site](https://example.com/next)')
    expect(editorEl.querySelectorAll('a[href]')).toHaveLength(1)
    editor.destroy()
  })

  test('Ctrl+click on an external link opens it in a new tab; a plain click does not', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('see [the docs](https://example.com/x)')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)

    a.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(openSpy).not.toHaveBeenCalled()

    a.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(openSpy).toHaveBeenCalledWith('https://example.com/x', '_blank', 'noopener,noreferrer')

    editor.destroy()
    // listeners are gone: a re-dispatched ctrl+click does nothing more
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  test('middle-click on an external link opens it in a new tab', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('see [the docs](https://example.com/x)')
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)

    a.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(openSpy).toHaveBeenCalledWith('https://example.com/x', '_blank', 'noopener,noreferrer')

    editor.destroy()
    // listeners are gone: a re-dispatched middle-click does nothing more
    a.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  test('destroy() closes a still-open link-URL modal', async () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd('x')
    toolbarButton(editor, t('en-US', 'editor_link_title')).click()
    await Promise.resolve()
    expect(document.querySelector('.tt-modal-overlay')).not.toBeNull()
    editor.destroy()
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
  })

  test('toolbar button order is locked', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const titles = Array.from(editor.root.querySelectorAll<HTMLButtonElement>('.tt-editor-toolbar button')).map(b => b.title)
    expect(titles).toEqual([
      t('en-US', 'editor_bold_title'),
      t('en-US', 'editor_italic_title'),
      t('en-US', 'editor_underline_title'),
      t('en-US', 'editor_strike_title'),
      t('en-US', 'editor_ul_title'),
      t('en-US', 'editor_ol_title'),
      t('en-US', 'editor_checklist_title'),
      t('en-US', 'editor_h1_title'),
      t('en-US', 'editor_h2_title'),
      t('en-US', 'editor_h3_title'),
      t('en-US', 'editor_paragraph_title'),
      t('en-US', 'editor_quote_title'),
      t('en-US', 'editor_codeblock_title'),
      t('en-US', 'editor_hr_title'),
      t('en-US', 'editor_link_title'),
      t('en-US', 'editor_image_title'),
      t('en-US', 'editor_clear_format_title'),
      t('en-US', 'editor_more_title'),
    ])
    editor.destroy()
  })

})

describe('block-prefix auto-format on typing', () => {
  function setBlockText(editorEl: HTMLElement, text: string): void {
    editorEl.innerHTML = `<div>${text}</div>`
    const textNode = editorEl.firstChild!.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test('typing "# " auto-converts the block to h1 (built directly: formatBlock on an empty line acts on the line above)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    setBlockText(editorEl, '# ')
    editorEl.insertBefore(Object.assign(document.createElement('div'), { textContent: 'above' }), editorEl.firstChild)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<h1>')
    expect(editorEl.innerHTML).toBe('<div>above</div><h1><br></h1>')
    editor.destroy()
  })

  test('typing "- " auto-converts the block to an unordered list (built directly, not via the unreliable execCommand path)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, '- ')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const ul = editorEl.querySelector('ul')
    expect(ul).not.toBeNull()
    expect(ul!.parentElement).toBe(editorEl)
    expect(ul!.querySelectorAll('li')).toHaveLength(1)
    const sel = window.getSelection()!
    expect(sel.rangeCount).toBe(1)
    expect(sel.getRangeAt(0).collapsed).toBe(true)
    expect(ul!.querySelector('li')!.contains(sel.anchorNode)).toBe(true)
    editor.destroy()
  })

  // Chrome copies a merged block's computed style onto the joined text (Backspace at the start of a heading leaves
  // <span style="font-size:1.6rem;font-weight:600">), which showed big and saved as bold. Nothing the editor or the
  // markdown writes carries an inline style, so every edit clears them.
  test('an edit clears inline styles the browser left on the text (a heading joined into a line saves plain)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<div>above<span style="font-size: 1.6rem; font-weight: 600;">Title</span></div><h1>a <span style="font-weight: normal;">b</span></h1>'
    const text = editorEl.querySelector('span')!.firstChild!
    window.getSelection()!.collapse(text, 2)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelectorAll('[style]')).toHaveLength(0)
    expect(editor.getMd()).toBe('aboveTitle\n# a b')
    // the caret stays where it was
    expect(window.getSelection()!.anchorNode).toBe(text)
    expect(window.getSelection()!.anchorOffset).toBe(2)
    editor.destroy()
  })

  test.each([
    ['1. ', '<ol><li><br></li></ol>'],
    ['3. ', '<ol start="3"><li><br></li></ol>'],
    ['12. ', '<ol start="12"><li><br></li></ol>'],
  ])('typing "%s" starts a numbered list at that number', (typed, html) => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    setBlockText(editorEl, typed)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
    expect(editorEl.innerHTML).toBe(html)
    expect(editor.getMd()).toBe(`${typed === '1. ' ? '1' : typed.trim().slice(0, -1)}. `)
    editor.destroy()
  })

  // Enter just before a line's trailing nbsp (templates end lines "Label:&nbsp;", bold autoformat parks one after
  // the run) carries it down: the new line looks empty but holds an nbsp, and "- " typed there stayed literal.
  test('"- " typed on a line holding only a leftover space after the caret still converts it to a list', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<div>above</div><div>- \u00a0</div>'
    const textNode = editorEl.lastChild!.firstChild as Text
    window.getSelection()!.collapse(textNode, 2)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.innerHTML).toBe('<div>above</div><ul><li><br></li></ul>')
    editor.destroy()
  })

  test('"- " typed in front of visible text on the line stays literal', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<div>- cd</div>'
    window.getSelection()!.collapse(editorEl.firstChild!.firstChild!, 2)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.innerHTML).toBe('<div>- cd</div>')
    editor.destroy()
  })

  test('typing "--- " auto-converts the block to a horizontal rule, with an empty block after it for the caret', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, '--- ')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const hr = editorEl.querySelector('hr')
    expect(hr).not.toBeNull()
    expect(hr!.parentElement).toBe(editorEl)
    const next = hr!.nextElementSibling as HTMLElement
    expect(next).not.toBeNull()
    expect(next.tagName).toBe('DIV')
    const sel = window.getSelection()!
    expect(sel.rangeCount).toBe(1)
    expect(sel.getRangeAt(0).collapsed).toBe(true)
    expect(next.contains(sel.anchorNode)).toBe(true)
    editor.destroy()
  })

  test('editor.getMd() serializes the inserted rule back to "---"', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, '--- ')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editor.getMd()).toBe('---\n')
    editor.destroy()
  })

  test('typing "--- " inside a list item is not intercepted (converting would produce unrepresentable markup) and the typed text is preserved', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<ul><li>--- </li></ul>'
    const li = editorEl.querySelector('li')!
    const textNode = li.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('hr')).toBeNull()
    expect(li.textContent).toBe('--- ')
    editor.destroy()
  })

  test('typing "1. " auto-converts the block to an ordered list (built directly, not via the unreliable execCommand path)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, '1. ')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const ol = editorEl.querySelector('ol')
    expect(ol).not.toBeNull()
    expect(ol!.parentElement).toBe(editorEl)
    expect(ol!.querySelectorAll('li')).toHaveLength(1)
    editor.destroy()
  })

  test('pressing Enter on a block containing only "---" converts it to an hr (no trailing space needed)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, '---')
    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    const hr = editorEl.querySelector('hr')
    expect(hr).not.toBeNull()
    const next = hr!.nextElementSibling as HTMLElement
    expect(next.tagName).toBe('DIV')
    const sel = window.getSelection()!
    expect(next.contains(sel.anchorNode)).toBe(true)
    editor.destroy()
  })

  test('Enter on a block that is not exactly "---" behaves normally (not intercepted)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    setBlockText(editorEl, 'some text --')
    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(false)
    expect(editorEl.querySelector('hr')).toBeNull()
    editor.destroy()
  })

  test('Enter on "---" inside a list item is not intercepted (converting would produce unrepresentable markup)', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = '<ul><li>---</li></ul>'
    const li = editorEl.querySelector('li')!
    const textNode = li.firstChild as Text
    const range = document.createRange()
    range.setStart(textNode, textNode.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(false)
    expect(editorEl.querySelector('hr')).toBeNull()
    editor.destroy()
  })
})

describe('blockquote editing', () => {
  function mount(): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editor, editorEl }
  }
  function caretIn(node: Node, offset: number): void {
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test('typing "> " at the start of a top-level line turns it into a blockquote', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>> </div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const bq = editorEl.querySelector('blockquote')!
    expect(bq).not.toBeNull()
    expect(bq.textContent).toBe('') // "> " prefix consumed, empty line ready for typing
    expect(bq.innerHTML).toBe('<br>')
    editor.destroy()
  })

  // Regression: "> " autoformat used to strip the prefix and then call
  // execCommand('formatBlock', '<blockquote>') against a collapsed caret in
  // the now-empty <div>. Chromium's formatBlock skips an empty block and
  // wraps the NEXT one instead — so the following line got pulled into the
  // quote and a stray empty <div> was left where the caret was.
  test('typing "> " does not swallow the following line into the blockquote', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>> </div><div>next line</div><div>third line</div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const bq = editorEl.querySelector('blockquote')!
    expect(bq.textContent).toBe('')
    expect(bq.nextElementSibling!.textContent).toBe('next line')
    expect(bq.nextElementSibling!.nextElementSibling!.textContent).toBe('third line')
    expect(editorEl.querySelectorAll('div')).toHaveLength(2) // no stray empty <div>
    editor.destroy()
  })

  test('typing "> " inside a list item is left as literal text (a nested quote cannot round-trip)', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<ul><li>> </li></ul>'
    const li = editorEl.querySelector('li')!
    caretIn(li.firstChild as Text, (li.firstChild as Text).textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('blockquote')).toBeNull()
    expect(li.textContent).toBe('> ')
    editor.destroy()
  })

  test.each([
    ['# ', 'h1'],
    ['- ', 'ul'],
    ['--- ', 'hr'],
  ])('typing %o inside a blockquote is a no-op (block formatting cannot round-trip through "> ")', (prefix, tag) => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = `<blockquote>${prefix}</blockquote>`
    const bq = editorEl.querySelector('blockquote')!
    caretIn(bq.firstChild as Text, (bq.firstChild as Text).textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector(tag)).toBeNull()
    expect(editorEl.querySelector('blockquote')!.textContent).toBe(prefix)
    editor.destroy()
  })

  // A soft line break inside a list item or heading can't be saved: the rest of the line fell out of the block on
  // reopen. There Shift+Enter does what Enter does; elsewhere it stays the browser's line break.
  test.each([
    ['a bullet', '<ul><li>alpha</li></ul>', 'li'],
    ['a task', '<ul><li data-task="open">alpha</li></ul>', 'li'],
    ['a numbered item', '<ol><li>alpha</li></ol>', 'li'],
    ['a heading', '<h2>alpha</h2>', 'h2'],
  ])('Shift+Enter in %s acts as Enter', (_name, html, sel) => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = html
    const textNode = editorEl.querySelector(sel)!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter', shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('insertParagraph', false, undefined)
    expect(execSpy).not.toHaveBeenCalledWith('insertLineBreak', expect.anything(), expect.anything())
    editor.destroy()
  })

  test.each([
    ['a plain line', '<div>alpha</div>', 'div'],
    ['a quote', '<blockquote>alpha</blockquote>', 'blockquote'],
  ])('Shift+Enter in %s is left to the browser (a line break the markdown holds)', (_name, html, sel) => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = html
    const textNode = editorEl.querySelector(sel)!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter', shiftKey: true })

    expect(e.defaultPrevented).toBe(false)
    expect(execSpy).not.toHaveBeenCalledWith('insertParagraph', expect.anything(), expect.anything())
    editor.destroy()
  })

  test('plain Enter inside a blockquote inserts a line break, not a paragraph split', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>alpha</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('insertLineBreak', false, undefined)
    expect(execSpy).not.toHaveBeenCalledWith('insertParagraph', expect.anything(), expect.anything())
    expect(editorEl.querySelectorAll('blockquote')).toHaveLength(1)
    editor.destroy()
  })

  test('Enter on an empty final line leaves the blockquote for a fresh paragraph', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>alpha<br><br></blockquote>'
    const bq = editorEl.querySelector('blockquote')!
    caretIn(bq, 2) // after "alpha" and the first <br>, on the empty last line

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    const quote = editorEl.querySelector('blockquote')!
    expect(quote.textContent).toBe('alpha')
    const after = quote.nextElementSibling as HTMLElement
    expect(after.tagName).toBe('DIV')
    expect(window.getSelection()!.getRangeAt(0).startContainer === after || after.contains(window.getSelection()!.getRangeAt(0).startContainer)).toBe(true)
    expect(editor.getMd()).toBe('> alpha\n')
    editor.destroy()
  })

  test('Enter on an otherwise-empty blockquote replaces it with a paragraph', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote><br></blockquote>'
    const bq = editorEl.querySelector('blockquote')!
    caretIn(bq, 0)

    dispatchKey(editorEl, { key: 'Enter' })

    expect(editorEl.querySelector('blockquote')).toBeNull()
    expect(editorEl.firstElementChild!.tagName).toBe('DIV')
    editor.destroy()
  })

  // Regression: exit-Enter on a blockquote whose last line carried inline
  // formatting used to delete the whole quote. `insertLineBreak` at the end
  // of a bold run leaves the trailing <br> INSIDE the <strong>, so its
  // parentNode is the <strong>, not the blockquote — exitFlatBlock's old
  // `opener.parentNode === block` guard failed and the cut fell back to
  // deleting from the block's start.
  test('Enter to leave a blockquote whose last line is bold keeps the quote content', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    // DOM as it stands after one insertLineBreak past "bold": <br> nested in <strong>
    editorEl.innerHTML = '<blockquote>a<br>b<br><strong>bold<br></strong></blockquote>'
    const strong = editorEl.querySelector('strong')!
    caretIn(strong, 2) // after "bold" text and the nested <br>, on the empty last line

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    const quote = editorEl.querySelector('blockquote')!
    expect(quote).not.toBeNull()
    expect(quote.textContent).toBe('abbold') // nothing wiped
    expect(quote.querySelector('strong')!.textContent).toBe('bold')
    const after = quote.nextElementSibling as HTMLElement
    expect(after.tagName).toBe('DIV')
    expect(editor.getMd()).toBe('> a\n> b\n> **bold**\n')
    editor.destroy()
  })

  test('Ctrl+Shift+9 with the caret already in a blockquote unwraps it', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('blockquote')!)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = dispatchKey(editorEl, { key: '(', code: 'Digit9', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('blockquote')).toBeNull()
    expect(editor.getMd()).toBe('quoted')
    editor.destroy()
  })

  test('Ctrl+1 with the caret in a blockquote does not apply a heading', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, 3)

    dispatchKey(editorEl, { key: '1', code: 'Digit1', ctrlKey: true })

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<h1>')
    editor.destroy()
  })

  test('Ctrl+Shift+8 with the caret in a blockquote does not start a list', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, 3)

    dispatchKey(editorEl, { key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true })

    expect(execSpy).not.toHaveBeenCalledWith('insertUnorderedList', false, undefined)
    editor.destroy()
  })

  test('the — toolbar button with the caret in a blockquote inserts no rule', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, 3)

    const hrBtn = Array.from(editor.root.querySelectorAll('.tt-editor-toolbar button')).find(
      (b) => b.getAttribute('title') === t('en-US', 'editor_hr_title')
    ) as HTMLButtonElement
    hrBtn.click()

    expect(editorEl.querySelector('hr')).toBeNull()
    editor.destroy()
  })

  test('Ctrl+Shift+Q is an alternate blockquote chord (for drivers that eat Ctrl+Shift+9)', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('a line')

    const e = dispatchKey(editorEl, { key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<blockquote>')
    editor.destroy()
  })

  test('Ctrl+Shift+Q with the caret already in a blockquote unwraps it too', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted</blockquote>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('blockquote')!)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    dispatchKey(editorEl, { key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true })

    expect(editorEl.querySelector('blockquote')).toBeNull()
    editor.destroy()
  })
})

describe('code block editing', () => {
  function mount(): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editor, editorEl }
  }
  function caretIn(node: Node, offset: number): void {
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
  }

  test('typing "``` " at the start of a top-level line turns it into a <pre>', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>``` </div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('pre')).not.toBeNull()
    expect(editorEl.querySelector('div')).toBeNull()
    editor.destroy()
  })

  test('typing "```" then Enter also opens a code block (GitHub/Slack gesture)', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>```</div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('pre')).not.toBeNull()
    expect(editorEl.querySelector('div')).toBeNull()
    editor.destroy()
  })

  // Left as text, "```js" would reopen as a fence swallowing the rest of the
  // note (core/markdown.ts), so it converts here — the tag dropped, as on load.
  test('typing "```js" then Enter opens a code block too (language tag dropped, as on load)', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>```js</div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('pre')).not.toBeNull()
    expect(editorEl.querySelector('div')).toBeNull()
    editor.destroy()
  })

  test('a line with backticks after the fence ("```a```") is not a code-block gesture', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>```a```</div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    dispatchKey(editorEl, { key: 'Enter' })

    expect(editorEl.querySelector('pre')).toBeNull()
    editor.destroy()
  })

  test('"```js" + Enter inside a blockquote stays literal', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>```js</blockquote>'
    const bq = editorEl.querySelector('blockquote')!
    caretIn(bq.firstChild as Text, 5)

    dispatchKey(editorEl, { key: 'Enter' })

    expect(editorEl.querySelector('pre')).toBeNull()
    editor.destroy()
  })

  test('the ❝ quote button title lists Ctrl+Shift+Q as the alternate chord', () => {
    for (const loc of ['en-US', 'pt-BR'] as const) {
      expect(t(loc, 'editor_quote_title')).toMatch(/Ctrl\+Shift\+Q/)
    }
  })

  test('typing "``` " inside a blockquote is left as literal text', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>``` </blockquote>'
    const bq = editorEl.querySelector('blockquote')!
    caretIn(bq.firstChild as Text, (bq.firstChild as Text).textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('pre')).toBeNull()
    expect(editorEl.querySelector('blockquote')!.textContent).toBe('``` ')
    editor.destroy()
  })

  test.each([
    ['# ', 'h1'],
    ['- ', 'ul'],
    ['--- ', 'hr'],
    ['> ', 'blockquote'],
  ])('typing %o inside a <pre> is a no-op (a code block is literal text)', (prefix, tag) => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = `<pre>${prefix}</pre>`
    const pre = editorEl.querySelector('pre')!
    caretIn(pre.firstChild as Text, (pre.firstChild as Text).textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector(tag)).toBeNull()
    expect(editorEl.querySelector('pre')!.textContent).toBe(prefix)
    editor.destroy()
  })

  test('typed `x` inside a <pre> stays literal — no <code> wrap', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>run `x`</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('code')).toBeNull()
    editor.destroy()
  })

  test('plain Enter inside a <pre> inserts a line break, not a paragraph split', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>alpha</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('insertLineBreak', false, undefined)
    expect(execSpy).not.toHaveBeenCalledWith('insertParagraph', expect.anything(), expect.anything())
    expect(editorEl.querySelectorAll('pre')).toHaveLength(1)
    editor.destroy()
  })

  test('Enter on an empty final line leaves the <pre> for a fresh paragraph', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>code<br><br></pre>'
    const pre = editorEl.querySelector('pre')!
    caretIn(pre, 2) // after "code" and the first <br>, on the empty last line

    const e = dispatchKey(editorEl, { key: 'Enter' })

    expect(e.defaultPrevented).toBe(true)
    const block = editorEl.querySelector('pre')!
    expect(block.textContent).toBe('code')
    expect((block.nextElementSibling as HTMLElement).tagName).toBe('DIV')
    expect(editor.getMd()).toBe('```\ncode\n```\n')
    editor.destroy()
  })

  test('Enter on an otherwise-empty <pre> replaces it with a paragraph', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre><br></pre>'
    caretIn(editorEl.querySelector('pre')!, 0)

    dispatchKey(editorEl, { key: 'Enter' })

    expect(editorEl.querySelector('pre')).toBeNull()
    expect(editorEl.firstElementChild!.tagName).toBe('DIV')
    editor.destroy()
  })

  test('Ctrl+Shift+E with the caret already in a <pre> unwraps it', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>quoted</pre>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('pre')!)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = dispatchKey(editorEl, { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('pre')).toBeNull()
    expect(editor.getMd()).toBe('quoted')
    editor.destroy()
  })

  test('Ctrl+Shift+E on an empty line creates a <pre>', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div><br></div>'
    caretIn(editorEl.querySelector('div')!, 0)

    dispatchKey(editorEl, { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true })

    expect(editorEl.querySelector('pre')).not.toBeNull()
    editor.destroy()
  })

  test('Ctrl+Shift+E on a non-empty line runs formatBlock <pre>', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('a line')

    const e = dispatchKey(editorEl, { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<pre>')
    editor.destroy()
  })

  test('Ctrl+Shift+6 is the digit-row backup for the code-block chord', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('a line')

    const e = dispatchKey(editorEl, { key: '6', code: 'Digit6', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<pre>')
    editor.destroy()
  })

  test('Ctrl+Shift+6 with the caret already in a <pre> unwraps it', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>quoted</pre>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('pre')!)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = dispatchKey(editorEl, { key: '6', code: 'Digit6', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('pre')).toBeNull()
    editor.destroy()
  })

  test('Ctrl+Shift+E with the caret in a blockquote makes no code block', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted line</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, 3)

    const e = dispatchKey(editorEl, { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true) // chord still swallowed, like the other blocked block chords
    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<pre>')
    expect(editorEl.querySelector('pre')).toBeNull()
    expect(editorEl.querySelector('blockquote')!.textContent).toBe('quoted line')
    editor.destroy()
  })

  test('the { } toolbar button with the caret in a blockquote makes no code block', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote>quoted line</blockquote>'
    const textNode = editorEl.querySelector('blockquote')!.firstChild as Text
    caretIn(textNode, 3)

    const btn = Array.from(editor.root.querySelectorAll('.tt-editor-toolbar button')).find(
      (b) => b.getAttribute('title') === t('en-US', 'editor_codeblock_title')
    ) as HTMLButtonElement
    btn.click()

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<pre>')
    expect(editorEl.querySelector('pre')).toBeNull()
    expect(editorEl.querySelector('blockquote')!.textContent).toBe('quoted line')
    editor.destroy()
  })

  test('Ctrl+Shift+E with the caret in a <pre> nested in a blockquote still unwraps it (old-bug cleanup)', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<blockquote><pre>trapped</pre></blockquote>'
    const range = document.createRange()
    range.selectNodeContents(editorEl.querySelector('pre')!)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = dispatchKey(editorEl, { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(editorEl.querySelector('pre')).toBeNull()
    editor.destroy()
  })

  test('Ctrl+B with the caret in a <pre> applies no bold', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>plain</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild as Text
    caretIn(textNode, 3)

    const e = dispatchKey(editorEl, { key: 'b', code: 'KeyB', ctrlKey: true })

    expect(e.defaultPrevented).toBe(true)
    expect(execSpy).not.toHaveBeenCalledWith('bold', false, undefined)
    editor.destroy()
  })

  test('Ctrl+1 with the caret in a <pre> applies no heading', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>plain</pre>'
    const textNode = editorEl.querySelector('pre')!.firstChild as Text
    caretIn(textNode, 3)

    dispatchKey(editorEl, { key: '1', code: 'Digit1', ctrlKey: true })

    expect(execSpy).not.toHaveBeenCalledWith('formatBlock', false, '<h1>')
    editor.destroy()
  })

  test('the { } toolbar button runs formatBlock <pre> on a plain line', () => {
    const { editor } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editor.setMd('a line')

    const btn = Array.from(editor.root.querySelectorAll('.tt-editor-toolbar button')).find(
      (b) => b.getAttribute('title') === t('en-US', 'editor_codeblock_title')
    ) as HTMLButtonElement
    btn.click()

    expect(execSpy).toHaveBeenCalledWith('formatBlock', false, '<pre>')
    editor.destroy()
  })

  test('the { } button normalizes a <div>-built multi-line <pre> to <br>-separated literal lines', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre><div>l1</div><div>l2</div></pre>'
    const btn = Array.from(editor.root.querySelectorAll('.tt-editor-toolbar button')).find(
      (b) => b.getAttribute('title') === t('en-US', 'editor_codeblock_title')
    ) as HTMLButtonElement
    btn.click()
    expect(editorEl.querySelector('pre')!.innerHTML).toBe('l1<br>l2')
    expect(editor.getMd()).toBe('```\nl1\nl2\n```')
    editor.destroy()
  })

  test('paste inside a <pre> inserts plain text only, never markdown/HTML', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<pre>x</pre>'
    caretIn(editorEl.querySelector('pre')!.firstChild as Text, 1)

    const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(e, 'clipboardData', {
      value: {
        getData: (type: string) =>
          type === 'text/html' ? '<strong>**bold**</strong>' : '**bold**',
      },
    })
    editorEl.dispatchEvent(e)

    expect(execSpy).toHaveBeenCalledWith('insertText', false, '**bold**')
    expect(execSpy).not.toHaveBeenCalledWith('insertHTML', expect.anything(), expect.anything())
    editor.destroy()
  })

  test('paste over a selection that spans from a normal line into a <pre> is plain text too', () => {
    const { editor, editorEl } = mount()
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>intro</div><pre>code</pre>'
    const range = document.createRange()
    range.setStart(editorEl.querySelector('div')!.firstChild as Text, 2)
    range.setEnd(editorEl.querySelector('pre')!.firstChild as Text, 2)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(e, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/html' ? '<b>x</b>' : 'x') },
    })
    editorEl.dispatchEvent(e)

    expect(execSpy).toHaveBeenCalledWith('insertText', false, 'x')
    expect(execSpy).not.toHaveBeenCalledWith('insertHTML', expect.anything(), expect.anything())
    editor.destroy()
  })

  test('typing `x` on a normal line does NOT auto-format — no inline code syntax', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>run `x`</div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('code')).toBeNull()
    expect(editorEl.textContent).toBe('run `x`')
    editor.destroy()
  })
})

describe('code block syntax highlighting', () => {
  function mount(): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editor, editorEl }
  }
  function caretIn(node: Node, offset: number): void {
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  }
  function caretCharOffset(pre: HTMLElement): number {
    const r = window.getSelection()!.getRangeAt(0)
    const probe = document.createRange()
    probe.selectNodeContents(pre)
    probe.setEnd(r.startContainer, r.startOffset)
    return probe.toString().length
  }

  test('setMd colours a loaded code block with token spans', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nconst x = 10\n```')
    const pre = editorEl.querySelector('pre')!
    expect(pre.querySelector('.hl-kw')!.textContent).toBe('const')
    expect(pre.querySelector('.hl-num')!.textContent).toBe('10')
    editor.destroy()
  })

  test('placing the caret in the block strips the spans and preserves the caret offset', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nconst x = 10\n```')
    const pre = editorEl.querySelector('pre')!
    caretIn(pre.querySelector('.hl-kw')!.firstChild!, 5) // just after "const"

    expect(pre.querySelector('.hl-kw')).toBeNull()
    expect(pre.textContent).toBe('const x = 10')
    expect(caretCharOffset(pre)).toBe(5)
    editor.destroy()
  })

  test('moving the caret out of the block re-applies highlighting', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nreturn 1\n```\nprose')
    const pre = editorEl.querySelector('pre')!
    caretIn(pre.querySelector('.hl-kw')!.firstChild!, 0)
    expect(pre.querySelector('.hl-kw')).toBeNull()

    const prose = editorEl.querySelector('div')!
    caretIn(prose.firstChild ?? prose, 0)
    expect(pre.querySelector('.hl-kw')!.textContent).toBe('return')
    editor.destroy()
  })

  test('a loaded code block has browser spellcheck / autocorrect turned off', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nteh recieve\n```')
    const pre = editorEl.querySelector('pre')!
    expect(pre.getAttribute('spellcheck')).toBe('false')
    expect(pre.getAttribute('autocorrect')).toBe('off')
    expect(pre.getAttribute('autocapitalize')).toBe('off')
    editor.destroy()
  })

  test('a code block created by the ``` autoformat also gets spellcheck off', () => {
    const { editor, editorEl } = mount()
    vi.spyOn(document, 'execCommand').mockReturnValue(true)
    editorEl.innerHTML = '<div>``` </div>'
    const textNode = editorEl.firstChild!.firstChild as Text
    caretIn(textNode, textNode.textContent!.length)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('pre')!.getAttribute('spellcheck')).toBe('false')
    editor.destroy()
  })

  test('blurring the editor re-highlights a block that had the caret (selectionchange may not fire on blur)', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nreturn 1\n```')
    const pre = editorEl.querySelector('pre')!
    caretIn(pre.querySelector('.hl-kw')!.firstChild!, 0)
    expect(pre.querySelector('.hl-kw')).toBeNull()

    editorEl.dispatchEvent(new Event('blur'))
    expect(pre.querySelector('.hl-kw')!.textContent).toBe('return')
    editor.destroy()
  })

  test('an edit made while the caret is in the block still round-trips through getMd', () => {
    const { editor, editorEl } = mount()
    editor.setMd('```\nconst x = 1\n```')
    const pre = editorEl.querySelector('pre')!
    caretIn(pre.querySelector('.hl-kw')!.firstChild!, 5)

    pre.firstChild!.textContent = 'const x = 1 + 2' // simulate typing into the now-plain text node
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editor.getMd()).toBe('```\nconst x = 1 + 2\n```')
    editor.destroy()
  })
})

/**
 * `selectionchange` fires on the document, so with a listener per editor every
 * mounted editor re-tokenised all of its code blocks on every caret move
 * anywhere on the page — see editor.ts's onDocumentSelectionChange. These pin
 * the shared-dispatcher contract: exactly one listener, and only the editors
 * gaining/losing the caret do any work.
 */
describe('code block highlighting across several mounted editors', () => {
  function mount(md: string): { editor: Editor; editorEl: HTMLElement; pre: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    return { editor, editorEl, pre: editorEl.querySelector('pre')! }
  }
  function caretIn(node: Node, offset: number): void {
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  }

  test('every mounted editor registers ONE shared document selectionchange listener', () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const a = mount('```\nreturn 1\n```')
    const b = mount('```\nreturn 2\n```')
    const registrations = add.mock.calls.filter(([type]) => type === 'selectionchange')
    expect(registrations).toHaveLength(1)

    // ...and it comes off only once the LAST editor is destroyed.
    a.editor.destroy()
    expect(remove.mock.calls.filter(([type]) => type === 'selectionchange')).toHaveLength(0)
    b.editor.destroy()
    expect(remove.mock.calls.filter(([type]) => type === 'selectionchange')).toHaveLength(1)
  })

  test('an editor mounted while another holds the caret still highlights its own blocks', () => {
    const a = mount('```\nreturn 1\n```')
    caretIn(a.pre.querySelector('.hl-kw')!.firstChild!, 0)
    expect(a.pre.querySelector('.hl-kw')).toBeNull() // caret block is plain

    // b never receives the caret, and no selection change happens after it
    // mounts — it has to paint itself.
    const b = mount('```\nreturn 2\n```')
    expect(b.pre.querySelector('.hl-kw')!.textContent).toBe('return')
    a.editor.destroy()
    b.editor.destroy()
  })

  test('a caret move inside one editor does not rebuild another editor’s blocks', () => {
    const a = mount('```\nreturn 1\n```\nprose')
    const b = mount('```\nreturn 2\n```')
    const untouched = b.pre.querySelector('.hl-kw')!

    // Move the caret around entirely within `a`.
    caretIn(a.pre.querySelector('.hl-kw')!.firstChild!, 0)
    caretIn(a.editorEl.querySelector('div')!, 0)

    // highlightPre replaces the block's children, so surviving node identity
    // is proof no re-highlight ran here.
    expect(b.pre.querySelector('.hl-kw')).toBe(untouched)
    a.editor.destroy()
    b.editor.destroy()
  })

  test('moving the caret between editors strips the receiving block and restores the losing one', () => {
    const a = mount('```\nreturn 1\n```')
    const b = mount('```\nreturn 2\n```')

    caretIn(a.pre.querySelector('.hl-kw')!.firstChild!, 0)
    expect(a.pre.querySelector('.hl-kw')).toBeNull()
    expect(b.pre.querySelector('.hl-kw')).not.toBeNull()

    caretIn(b.pre.querySelector('.hl-kw')!.firstChild!, 0)
    expect(b.pre.querySelector('.hl-kw')).toBeNull()
    expect(a.pre.querySelector('.hl-kw')!.textContent).toBe('return')
    a.editor.destroy()
    b.editor.destroy()
  })

  test('destroying the editor that holds the caret leaves no stale owner to call back into', () => {
    const a = mount('```\nreturn 1\n```')
    const b = mount('```\nreturn 2\n```')
    caretIn(a.pre.querySelector('.hl-kw')!.firstChild!, 0)
    a.editor.destroy()

    // The next selection change must not reach the destroyed editor.
    expect(() => caretIn(b.pre.querySelector('.hl-kw')!.firstChild!, 0)).not.toThrow()
    expect(b.pre.querySelector('.hl-kw')).toBeNull()
    b.editor.destroy()
  })
})

/**
 * `scroll` is one of the event types a non-passive listener makes the browser
 * wait on before committing the scroll. This handler only hides the code-block
 * overlay, so it must stay declared passive — see editor.ts.
 */
test('the editor scroll listener is registered as passive', () => {
  const spy = vi.spyOn(HTMLElement.prototype, 'addEventListener')
  const editor = createEditor(makeHooks(), 'en-US')
  const scrolls = spy.mock.calls.filter(([type]) => type === 'scroll')
  expect(scrolls).toHaveLength(1)
  expect(scrolls[0]![2]).toEqual({ passive: true })
  spy.mockRestore()
  editor.destroy()
})

describe('code block collapse + copy', () => {
  function mount(): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    return { editor, editorEl: editor.root.querySelector('.editor') as HTMLElement }
  }
  const longFence = '```\n' + Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n```'
  const shortFence = '```\na\nb\nc\n```'

  test('setMd auto-collapses a code block over 8 lines and tags it', () => {
    const { editor, editorEl } = mount()
    editor.setMd(longFence)
    const pre = editorEl.querySelector('pre')!
    expect(pre.hasAttribute('data-collapsed')).toBe(true)
    expect(pre.dataset.lines).toBe('12')
    expect(pre.dataset.moreLabel).toBe('+9 more lines')
    editor.destroy()
  })

  test('setMd leaves a short code block expanded', () => {
    const { editor, editorEl } = mount()
    editor.setMd(shortFence)
    const pre = editorEl.querySelector('pre')!
    expect(pre.hasAttribute('data-collapsed')).toBe(false)
    expect(pre.dataset.lines).toBe('3')
    editor.destroy()
  })

  test('collapse is view-only — getMd is byte-identical', () => {
    const { editor } = mount()
    editor.setMd(longFence)
    expect(editor.getMd()).toBe(longFence)
    editor.destroy()
  })

  test('clicking a collapsed block expands it', () => {
    const { editor, editorEl } = mount()
    editor.setMd(longFence)
    const pre = editorEl.querySelector('pre')!
    pre.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(pre.hasAttribute('data-collapsed')).toBe(false)
    editor.destroy()
  })

  test('the hover copy button writes the raw block text to the clipboard', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const orig = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    try {
      const { editor, editorEl } = mount()
      editor.setMd(shortFence)
      const pre = editorEl.querySelector('pre')!
      pre.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      const controls = editor.root.querySelector('.tt-cb-controls') as HTMLElement
      expect(controls.hidden).toBe(false)
      const copyBtn = controls.querySelectorAll('button')[0] as HTMLButtonElement
      copyBtn.click()
      expect(writeText).toHaveBeenCalledWith('a\nb\nc')
      editor.destroy()
    } finally {
      if (orig) Object.defineProperty(navigator, 'clipboard', orig)
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard
    }
  })

  test('the copy button and line count read a <br>-edited block the same way htmlToMd serialises it', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const orig = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    try {
      const { editor, editorEl } = mount()
      // the shape Enter-inside-a-block produces: <br> line breaks, not \n
      editorEl.innerHTML = '<pre>one<br>two<br>three</pre>'
      const pre = editorEl.querySelector('pre')!
      pre.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      ;(editor.root.querySelector('.tt-cb-controls button') as HTMLButtonElement).click()
      expect(writeText).toHaveBeenCalledWith('one\ntwo\nthree')
      expect(editor.getMd()).toBe('```\none\ntwo\nthree\n```')
      editor.destroy()
    } finally {
      if (orig) Object.defineProperty(navigator, 'clipboard', orig)
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard
    }
  })

  test('the collapse threshold counts a transient <div>-wrapped block by real lines (not folded to one)', () => {
    const { editor, editorEl } = mount()
    // Chromium formatBlock on a multi-line selection can leave this shape
    // briefly; the count must still see 10 lines, not 1.
    editorEl.innerHTML = '<pre>' + Array.from({ length: 10 }, (_, i) => `<div>l${i}</div>`).join('') + '</pre>'
    editor.setMd(editor.getMd()) // re-render through the normal path
    const pre = editorEl.querySelector('pre')!
    expect(pre.dataset.lines).toBe('10')
    editor.destroy()
  })

  test('the hover toggle button collapses and re-expands the block', () => {
    const { editor, editorEl } = mount()
    editor.setMd(shortFence)
    const pre = editorEl.querySelector('pre')!
    pre.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    const toggleBtn = (editor.root.querySelector('.tt-cb-controls') as HTMLElement)
      .querySelectorAll('button')[1] as HTMLButtonElement

    toggleBtn.click()
    expect(pre.hasAttribute('data-collapsed')).toBe(true)
    toggleBtn.click()
    expect(pre.hasAttribute('data-collapsed')).toBe(false)
    editor.destroy()
  })

  test('a mid-session paste decorates only the new block, not one the user expanded', () => {
    vi.spyOn(document, 'execCommand').mockImplementation((cmd, _s, val) => {
      if (cmd === 'insertHTML' && typeof val === 'string') {
        const editorEl = document.querySelector('.editor') as HTMLElement
        editorEl.insertAdjacentHTML('beforeend', val)
      }
      return true
    })
    const { editor, editorEl } = mount()
    editor.setMd(longFence)
    const first = editorEl.querySelector('pre')!
    first.removeAttribute('data-collapsed') // user expanded it

    const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(e, 'clipboardData', {
      value: { getData: (tp: string) => (tp === 'text/html' ? `<pre>${Array.from({ length: 10 }, (_, i) => `x${i}`).join('\n')}</pre>` : '') },
    })
    editorEl.dispatchEvent(e)

    const pres = editorEl.querySelectorAll('pre')
    expect(first.hasAttribute('data-collapsed')).toBe(false) // untouched
    expect(pres[pres.length - 1]!.hasAttribute('data-collapsed')).toBe(true) // new one collapsed
    editor.destroy()
  })
})

describe('inline auto-format caret exit', () => {
  function mountAt(hooksLoc: 'en-US' | 'pt-BR', html: string, caretOffsetFromEnd = 0): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), hooksLoc)
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editorEl.innerHTML = html
    const tn = editorEl.firstChild!.firstChild as Text
    const at = tn.textContent!.length - caretOffsetFromEnd
    const r = document.createRange(); r.setStart(tn, at); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)
    return { editor, editorEl }
  }

  test.each([
    ['**x**', 'strong'],
    ['*x*', 'em'],
    ['~~x~~', 's'],
  ])('typing %s at end of line parks the caret OUTSIDE the new <%s>, in a trailing gap', (typed, tag) => {
    const { editor, editorEl } = mountAt('en-US', `<div>a ${typed}</div>`)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const mark = editorEl.querySelector(tag)!
    expect(mark).not.toBeNull()
    // a trailing text node (the caret's home) now follows the mark
    expect(mark.nextSibling?.nodeType).toBe(Node.TEXT_NODE)
    const sel = window.getSelection()!
    expect(sel.anchorNode).toBe(mark.nextSibling)
    // and it round-trips: the gap is a plain trailing space, nothing more
    expect(editor.getMd()).toBe(`a ${typed} `)
    editor.destroy()
  })

  test('the space typed right after the gap is the gap: it is absorbed once, and the next space is real', () => {
    const { editor, editorEl } = mountAt('en-US', '<div>a **b**</div>')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
    const space = (): InputEvent => {
      const e = new InputEvent('beforeinput', { inputType: 'insertText', data: ' ', bubbles: true, cancelable: true })
      editorEl.dispatchEvent(e)
      return e
    }
    expect(space().defaultPrevented).toBe(true)
    expect(space().defaultPrevented).toBe(false)
    editor.destroy()
  })

  test('a gap the user already typed past absorbs nothing', () => {
    const { editor, editorEl } = mountAt('en-US', '<div>a **b**</div>')
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
    const slot = editorEl.querySelector('strong')!.nextSibling as Text
    slot.data = ' c'
    const r = document.createRange(); r.setStart(slot, 2); r.collapse(true)
    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r)
    const e = new InputEvent('beforeinput', { inputType: 'insertText', data: ' ', bubbles: true, cancelable: true })
    editorEl.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
    editor.destroy()
  })

  test('typing **b** with text still after the caret adds no gap (would be a spurious space)', () => {
    const { editor, editorEl } = mountAt('en-US', '<div>a **b** tail</div>', 5) // caret right after the closing **
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    const strong = editorEl.querySelector('strong')!
    expect(strong.textContent).toBe('b')
    expect(editor.getMd()).toBe('a **b** tail')
    editor.destroy()
  })
})

describe('inline auto-format guards', () => {
  test('skips auto-format when the matched span contains an embedded element (e.g. ref chip)', () => {
    const hooks = makeHooks()
    const editor = createEditor(hooks, 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement

    // textContent of the block reads as closed bold ("**@Ana**"), but the
    // span contains a ref chip <a> inserted by autocomplete, not plain text.
    editorEl.innerHTML =
      '<div>**<a class="ref" data-ref="person:abc-1" contenteditable="false">@Ana</a>**</div>'
    const block = editorEl.firstChild as HTMLElement
    const trailingText = block.lastChild as Text
    const range = document.createRange()
    range.setStart(trailingText, trailingText.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    editorEl.dispatchEvent(new Event('input', { bubbles: true }))

    expect(editorEl.querySelector('a.ref')).not.toBeNull()
    expect(editorEl.querySelector('strong')).toBeNull()
    editor.destroy()
  })

  test('setMd cancels a pending onChange debounce so a stale keystroke cannot fire against the new document', () => {
    vi.useFakeTimers()
    try {
      const hooks = makeHooks()
      const editor = createEditor(hooks, 'en-US')
      document.body.appendChild(editor.root)
      const editorEl = editor.root.querySelector('.editor') as HTMLElement

      editorEl.innerHTML = '<div>hi</div>'
      editorEl.dispatchEvent(new Event('input', { bubbles: true }))

      editor.setMd('new content')
      vi.advanceTimersByTime(400) // > CHANGE_DEBOUNCE_MS (300)

      expect(hooks.changes).toBe(0)
      editor.destroy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('typed link autoformat', () => {
  function typeInto(editorEl: HTMLElement, text: string): void {
    const div = editorEl.querySelector('div')!
    div.textContent = text
    const r = document.createRange()
    r.selectNodeContents(div); r.collapse(false)
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(r)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
  }

  test('a completed [text](https://…) becomes a live anchor', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('')
    typeInto(editorEl, 'see [docs](https://example.com)')
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    expect(a).not.toBeNull()
    expect(a.getAttribute('href')).toBe('https://example.com')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow')
    expect(a.textContent).toBe('docs')
    expect(editor.getMd()).toBe('see [docs](https://example.com)')
    editor.destroy()
  })

  test('a javascript: URL is left as literal text', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('')
    typeInto(editorEl, 'x [bad](javascript:alert(1))')
    expect(editorEl.querySelector('a[href]')).toBeNull()
    expect(editorEl.textContent).toBe('x [bad](javascript:alert(1))')
    editor.destroy()
  })

  test('a scheme-less destination gets https:// prepended, same as the link dialog', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('')
    typeInto(editorEl, 'see [docs](example.com)')
    const a = editorEl.querySelector('a[href]') as HTMLAnchorElement
    expect(a).not.toBeNull()
    expect(a.getAttribute('href')).toBe('https://example.com')
    expect(a.textContent).toBe('docs')
    expect(editor.getMd()).toBe('see [docs](https://example.com)')
    editor.destroy()
  })

  test('a www. destination converts too', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    editor.setMd('')
    typeInto(editorEl, '[home](www.example.com)')
    expect((editorEl.querySelector('a[href]') as HTMLAnchorElement).getAttribute('href')).toBe('https://www.example.com')
    editor.destroy()
  })

  test('the matched span containing an embedded element is left untouched', () => {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    const editorEl = editor.root.querySelector('.editor') as HTMLElement
    // "[x](" + <strong>bold</strong> + ")" reads as a closed [text](url) in
    // textContent, but the span holds an element — must not be rebuilt.
    editorEl.innerHTML = '<div>[x](https://ex.com/<strong>b</strong>)</div>'
    const block = editorEl.firstChild as HTMLElement
    const trailing = block.lastChild as Text
    const range = document.createRange()
    range.setStart(trailing, trailing.textContent!.length)
    range.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges(); sel.addRange(range)
    editorEl.dispatchEvent(new Event('input', { bubbles: true }))
    expect(editorEl.querySelector('a[href]')).toBeNull()
    expect(editorEl.querySelector('strong')).not.toBeNull()
    editor.destroy()
  })
})

describe('detectInlinePattern', () => {
  test('detects closed bold at caret', () => {
    expect(detectInlinePattern('a **b** ', 7)).toEqual({ start: 2, end: 7, marker: '**', content: 'b' })
  })
  test('detects closed italic at caret', () => {
    expect(detectInlinePattern('a *b* ', 5)).toEqual({ start: 2, end: 5, marker: '*', content: 'b' })
  })
  test('detects closed strike at caret', () => {
    expect(detectInlinePattern('a ~~b~~ ', 7)).toEqual({ start: 2, end: 7, marker: '~~', content: 'b' })
  })
  test('returns null when unclosed', () => {
    expect(detectInlinePattern('a **b', 5)).toBeNull()
  })
  test('prefers ** over * for bold', () => {
    expect(detectInlinePattern('**b**', 5)?.marker).toBe('**')
  })
})

describe('detectBlockPrefix', () => {
  test('detects heading prefixes', () => {
    expect(detectBlockPrefix('# ')).toEqual({ type: 'h1', prefixLen: 2 })
    expect(detectBlockPrefix('## ')).toEqual({ type: 'h2', prefixLen: 3 })
    expect(detectBlockPrefix('### ')).toEqual({ type: 'h3', prefixLen: 4 })
  })
  test('detects list prefixes', () => {
    expect(detectBlockPrefix('- ')).toEqual({ type: 'ul', prefixLen: 2 })
    expect(detectBlockPrefix('1. ')).toEqual({ type: 'ol', prefixLen: 3 })
    expect(detectBlockPrefix('12. ')).toEqual({ type: 'ol', prefixLen: 4 })
  })
  test('detects --- (3+ dashes) with a trailing space as hr', () => {
    expect(detectBlockPrefix('--- ')).toEqual({ type: 'hr', prefixLen: 4 })
    expect(detectBlockPrefix('---- ')).toEqual({ type: 'hr', prefixLen: 5 })
    expect(detectBlockPrefix('----------- ')).toEqual({ type: 'hr', prefixLen: 12 })
  })
  test('does not detect hr with fewer than 3 dashes', () => {
    expect(detectBlockPrefix('-- ')).toBeNull()
    expect(detectBlockPrefix('- ')).toEqual({ type: 'ul', prefixLen: 2 }) // still a list bullet, unaffected
  })
  test('does not match mid-block text', () => {
    expect(detectBlockPrefix('# hello')).toBeNull()
    expect(detectBlockPrefix('hello')).toBeNull()
  })
  test('matches when the trailing space is a non-breaking space (\\u00A0) — real Chrome inserts nbsp instead of a regular space for whitespace at the edge of a text node, which is exactly the position typing "- " at the start of an empty line lands in', () => {
    const nbsp = ' '
    expect(detectBlockPrefix('-' + nbsp)).toEqual({ type: 'ul', prefixLen: 2 })
    expect(detectBlockPrefix('1.' + nbsp)).toEqual({ type: 'ol', prefixLen: 3 })
    expect(detectBlockPrefix('#' + nbsp)).toEqual({ type: 'h1', prefixLen: 2 })
  })
  test('detects hr prefix with trailing NBSP too', () => {
    const nbsp = ' '
    expect(detectBlockPrefix('---' + nbsp)).toEqual({ type: 'hr', prefixLen: 4 })
  })
  test('detects a "> " blockquote prefix, plain and NBSP variant', () => {
    const nbsp = String.fromCharCode(0xa0)
    expect(detectBlockPrefix('> ')).toEqual({ type: 'blockquote', prefixLen: 2 })
    expect(detectBlockPrefix('>' + nbsp)).toEqual({ type: 'blockquote', prefixLen: 2 })
    expect(detectBlockPrefix('> quoted')).toBeNull()
  })
  test('detects a "``` " code-block prefix, plain and NBSP variant', () => {
    const nbsp = String.fromCharCode(0xa0)
    expect(detectBlockPrefix('``` ')).toEqual({ type: 'codeblock', prefixLen: 4 })
    expect(detectBlockPrefix('```' + nbsp)).toEqual({ type: 'codeblock', prefixLen: 4 })
    expect(detectBlockPrefix('```js')).toBeNull()
    expect(detectBlockPrefix('``')).toBeNull()
  })
})

describe('flattenTopLevelBlockWrappers', () => {
  const html = (s: string): HTMLElement => {
    const d = document.createElement('div')
    d.innerHTML = s
    return d
  }

  test('hoists a <div> wrapping block children up to the root (the insertHTML paste shape)', () => {
    const root = html('<div><h1>Heading</h1><ul><li>one</li><li>two</li></ul><div>tail</div></div>')
    flattenTopLevelBlockWrappers(root)
    expect(Array.from(root.children).map((c) => c.tagName)).toEqual(['H1', 'UL', 'DIV'])
    expect(root.querySelector('h1')!.textContent).toBe('Heading')
    expect(root.querySelector('div')!.textContent).toBe('tail')
  })

  test('reads back as structured markdown after flattening, not a run-on line', () => {
    const root = html('<div><h1>Heading</h1><ul><li>one</li><li>two</li></ul><div>tail</div></div>')
    flattenTopLevelBlockWrappers(root)
    // htmlToMd (getMd) walks the root's DIRECT children as blocks — that's
    // exactly why the un-flattened wrapper collapsed to "Headingonetwotail".
    expect(htmlToMd(root)).toBe('# Heading\n- one\n- two\ntail')
  })

  test('fully unwraps a doubly-nested wrapper', () => {
    const root = html('<div><div><h1>H</h1><div>x</div></div></div>')
    flattenTopLevelBlockWrappers(root)
    expect(Array.from(root.children).map((c) => c.tagName)).toEqual(['H1', 'DIV'])
  })

  test('leaves a normal flat editor untouched', () => {
    const root = html('<div>line one</div><h2>head</h2><div><br></div>')
    const before = root.innerHTML
    flattenTopLevelBlockWrappers(root)
    expect(root.innerHTML).toBe(before)
  })

  test('never dissolves a <ul> whose <li> nests another list', () => {
    const root = html('<ul><li>a<ul><li>b</li></ul></li></ul>')
    const before = root.innerHTML
    flattenTopLevelBlockWrappers(root)
    expect(root.innerHTML).toBe(before)
  })

  test('leaves a <div> that also holds loose text alongside blocks (would orphan the text)', () => {
    const root = html('<div>loose<h1>H</h1></div>')
    const before = root.innerHTML
    flattenTopLevelBlockWrappers(root)
    expect(root.innerHTML).toBe(before)
  })

  test('a plain paragraph <div> (no block children) is not a wrapper', () => {
    const root = html('<div>just a line</div>')
    flattenTopLevelBlockWrappers(root)
    expect(root.innerHTML).toBe('<div>just a line</div>')
  })

  test('works in place and returns nothing (undo is the snapshot stack, not a re-wrap)', () => {
    const root = html('<div>before</div><div><div><h1>H</h1><div>x</div></div></div>')
    expect(flattenTopLevelBlockWrappers(root)).toBeUndefined()
    expect(root.innerHTML).toBe('<div>before</div><h1>H</h1><div>x</div>')
  })
})

describe('resolveRefLabel hook', () => {
  test('setMd uses hooks.resolveRefLabel to show the live label when provided', () => {
    const hooks = makeHooks()
    const editorWithResolver = createEditor(
      { ...hooks, resolveRefLabel: (target) => (target.kind === 'action' ? { label: 'Live Title' } : null) },
      'pt-BR'
    )
    editorWithResolver.setMd('see @[Stale Title](action:a1)')
    const chip = editorWithResolver.root.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.textContent).toBe('@Live Title')
    editorWithResolver.destroy()
  })

  test('setMd falls back to the stored label when resolveRefLabel is not provided', () => {
    const editor = createEditor(makeHooks(), 'pt-BR')
    editor.setMd('see @[Stale Title](action:a1)')
    const chip = editor.root.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.textContent).toBe('@Stale Title')
    editor.destroy()
  })
})

describe('refreshRefLabels', () => {
  test('patches an existing chip textContent to the resolver current value, in place', () => {
    let live = 'Old Title'
    const editor = createEditor(
      { ...makeHooks(), resolveRefLabel: (target) => (target.kind === 'action' ? { label: live } : null) },
      'pt-BR'
    )
    editor.setMd('see @[Old Title](action:a1)')
    const chip = editor.root.querySelector('a.ref') as HTMLAnchorElement
    expect(chip.textContent).toBe('@Old Title')

    live = 'New Title' // simulates a rename that happened elsewhere in the doc
    editor.refreshRefLabels()

    expect(chip.textContent).toBe('@New Title')
    // The very same DOM node was patched, not swapped for a new one — a live
    // caret elsewhere in the editor was never at risk of being disturbed.
    expect(editor.root.querySelector('a.ref')).toBe(chip)
    editor.destroy()
  })

  test('updates each chip independently by its own data-ref', () => {
    const titles: Record<string, string> = { a1: 'Action A', m1: 'Milestone M' }
    const editor = createEditor(
      {
        ...makeHooks(),
        resolveRefLabel: (target) => (target.kind === 'action' || target.kind === 'milestone' ? { label: titles[target.id]! } : null),
      },
      'pt-BR'
    )
    editor.setMd('@[stale](action:a1) and @[stale](milestone:m1)')
    titles.a1 = 'Renamed Action'
    editor.refreshRefLabels()
    const chips = editor.root.querySelectorAll('a.ref')
    expect(chips[0]!.textContent).toBe('@Renamed Action')
    expect(chips[1]!.textContent).toBe('@Milestone M') // untouched — its resolved value hasn't changed
    editor.destroy()
  })

  test('flattens the chip to the same plain unlinked-ref marker a fresh parse would show, when the resolver returns null (target deleted elsewhere)', () => {
    const editor = createEditor({ ...makeHooks(), resolveRefLabel: () => null }, 'pt-BR')
    editor.setMd('see @[Frozen Label](action:gone)')
    editor.refreshRefLabels()
    expect(editor.root.querySelector('a.ref')).toBeNull()
    const span = editor.root.querySelector('span.tt-unlinked-ref') as HTMLElement
    expect(span.textContent).toBe('Frozen Label')
    editor.destroy()
  })

  test('relinks a flattened chip back into a live one once its target resolves again (e.g. an undo)', () => {
    let deleted = true
    const editor = createEditor(
      { ...makeHooks(), resolveRefLabel: (target) => (deleted ? null : (target.kind === 'action' ? { label: 'Restored Title' } : null)) },
      'pt-BR'
    )
    editor.setMd('see @[Frozen Label](action:a1)')
    editor.refreshRefLabels() // flattens it, same as the delete-elsewhere case above
    expect(editor.root.querySelector('a.ref')).toBeNull()

    deleted = false // simulates undoing the delete
    editor.refreshRefLabels()

    const chip = editor.root.querySelector('a.ref') as HTMLAnchorElement
    expect(chip).not.toBeNull()
    expect(chip.textContent).toBe('@Restored Title')
    expect(chip.dataset.ref).toBe('action:a1')
    expect(editor.root.querySelector('span.tt-unlinked-ref')).toBeNull()
    editor.destroy()
  })

  test('leaves a genuine markdown-authored ~marker~ (no data-ref) alone — never mistakes it for one of its own flattened chips', () => {
    const editor = createEditor({ ...makeHooks(), resolveRefLabel: () => ({ label: 'Whatever' }) }, 'pt-BR')
    editor.setMd('this ~was never a ref~ just text')
    const span = editor.root.querySelector('span.tt-unlinked-ref') as HTMLElement
    expect(span.dataset.ref).toBeUndefined()
    editor.refreshRefLabels()
    expect(editor.root.querySelector('span.tt-unlinked-ref')!.textContent).toBe('was never a ref')
    expect(editor.root.querySelector('a.ref')).toBeNull()
    editor.destroy()
  })

  test('is a no-op (does not throw) when resolveRefLabel was never supplied', () => {
    const editor = createEditor(makeHooks(), 'pt-BR')
    editor.setMd('see @[Stale Title](action:a1)')
    expect(() => editor.refreshRefLabels()).not.toThrow()
    expect(editor.root.querySelector('a.ref')!.textContent).toBe('@Stale Title')
    editor.destroy()
  })

  test('does not disturb a live caret positioned elsewhere in the editor', () => {
    let live = 'Old Title'
    const editor = createEditor(
      { ...makeHooks(), resolveRefLabel: (target) => (target.kind === 'action' ? { label: live } : null) },
      'pt-BR'
    )
    editor.setMd('see @[Old Title](action:a1)')
    document.body.appendChild(editor.root)

    const editorEl = editor.root.querySelector('.editor')!
    const lastBlock = editorEl.lastElementChild!
    const range = document.createRange()
    range.selectNodeContents(lastBlock)
    range.collapse(false)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    const before = { node: sel.getRangeAt(0).startContainer, offset: sel.getRangeAt(0).startOffset }

    live = 'New Title'
    editor.refreshRefLabels()

    const after = sel.getRangeAt(0)
    expect(after.startContainer).toBe(before.node)
    expect(after.startOffset).toBe(before.offset)
    editor.destroy()
  })
})

// flushAllEditors() backs main.ts's save-then-teardown paths (close-file,
// tab-hide, beforeunload). Those save the document from outside the editing
// flow, so without it a save firing within CHANGE_DEBOUNCE_MS of a keystroke
// persists a document that doesn't contain it yet — and on close-file that is
// the last write the document ever gets.
describe('flushAllEditors', () => {
  test('commits a pending change on every live editor', () => {
    vi.useFakeTimers()
    try {
      const hooksA = makeHooks()
      const hooksB = makeHooks()
      const a = createEditor(hooksA, 'en-US')
      const b = createEditor(hooksB, 'en-US')

      a.root.querySelector('.editor')!.dispatchEvent(new Event('input', { bubbles: true }))
      b.root.querySelector('.editor')!.dispatchEvent(new Event('input', { bubbles: true }))
      expect(hooksA.changes).toBe(0) // still inside the debounce

      flushAllEditors()
      expect(hooksA.changes).toBe(1)
      expect(hooksB.changes).toBe(1)

      // The timer was consumed, not left to fire a second time.
      vi.advanceTimersByTime(1000)
      expect(hooksA.changes).toBe(1)
      expect(hooksB.changes).toBe(1)

      a.destroy()
      b.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  test('a destroyed editor is no longer flushed', () => {
    vi.useFakeTimers()
    try {
      const hooks = makeHooks()
      const ed = createEditor(hooks, 'en-US')
      ed.root.querySelector('.editor')!.dispatchEvent(new Event('input', { bubbles: true }))

      ed.destroy() // flushes once on the way out
      expect(hooks.changes).toBe(1)

      flushAllEditors()
      expect(hooks.changes).toBe(1) // not flushed again
    } finally {
      vi.useRealTimers()
    }
  })

  test('flushing with nothing pending is a no-op', () => {
    const hooks = makeHooks()
    const ed = createEditor(hooks, 'en-US')
    flushAllEditors()
    expect(hooks.changes).toBe(0)
    ed.destroy()
  })
})

// A tab without the cross-tab write lock can't commit anything to the store,
// so an editable surface there only collects keystrokes that silently vanish.
describe('setEditorsReadOnly', () => {
  test('makes every live editor, and every one created while read-only, non-editable until lifted', () => {
    const a = createEditor(makeHooks(), 'en-US')
    const surface = (ed: Editor): HTMLElement => ed.root.querySelector<HTMLElement>('.editor')!
    try {
      setEditorsReadOnly(true)
      expect(surface(a).getAttribute('contenteditable')).toBe('false')

      const b = createEditor(makeHooks(), 'en-US')
      try {
        expect(surface(b).getAttribute('contenteditable')).toBe('false')

        setEditorsReadOnly(false)
        expect(surface(a).getAttribute('contenteditable')).toBe('true')
        expect(surface(b).getAttribute('contenteditable')).toBe('true')
      } finally {
        b.destroy()
      }
    } finally {
      setEditorsReadOnly(false)
      a.destroy()
    }
  })

  // The toolbar is refused by ui/readonly-lock.ts's click guard (see
  // test/readonly-lock.test.ts); these are the editor's own entry points.
  function mountRo(md: string): { editor: Editor; editorEl: HTMLElement } {
    const editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    return { editor, editorEl: editor.root.querySelector('.editor') as HTMLElement }
  }
  function clipboardEvent(type: 'cut' | 'paste', data: Record<string, string>): ClipboardEvent {
    const clipboardData = {
      setData: (fmt: string, val: string) => { data[fmt] = val },
      getData: (fmt: string) => data[fmt] ?? '',
    } as unknown as DataTransfer
    const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    return event
  }
  function placeCaret(node: Node, offset: number): void {
    const r = document.createRange()
    r.setStart(node, offset)
    r.collapse(true)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(r)
  }

  test('read-only: cut copies the selection but removes nothing', () => {
    const { editor, editorEl } = mountRo('cut **me** out')
    try {
      const r = document.createRange()
      r.selectNodeContents(editorEl)
      const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(r)
      setEditorsReadOnly(true)
      const data: Record<string, string> = {}
      editorEl.dispatchEvent(clipboardEvent('cut', data))
      expect(data['text/html']).toContain('<strong>me</strong>')
      expect(editor.getMd()).toBe('cut **me** out')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  test('read-only: paste inserts nothing', () => {
    const { editor, editorEl } = mountRo('a')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    try {
      placeCaret(editorEl.querySelector('div')!.firstChild!, 1)
      setEditorsReadOnly(true)
      const event = clipboardEvent('paste', { 'text/plain': 'pasted', 'text/html': '<b>pasted</b>' })
      editorEl.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(execSpy).not.toHaveBeenCalled()
      expect(editor.getMd()).toBe('a')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  test('read-only: Tab in a list item moves nothing and is left to the browser', () => {
    const { editor, editorEl } = mountRo('- a\n- b')
    try {
      placeCaret(editorEl.querySelectorAll('li')[1]!.firstChild!, 1)
      setEditorsReadOnly(true)
      const e = dispatchKey(editorEl, { key: 'Tab' })
      expect(e.defaultPrevented).toBe(false)
      expect(editor.getMd()).toBe('- a\n- b')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  // Focus can sit inside a read-only note (on a link). Its formatting chords
  // must still not fall through to the browser: Ctrl+U is view-source and
  // Ctrl+1..9 switch browser tabs in Chrome.
  test('read-only: a formatting chord is swallowed, not run and not left to the browser', () => {
    const { editor, editorEl } = mountRo('# Head')
    try {
      placeCaret(editorEl.querySelector('h1')!.firstChild!, 1)
      setEditorsReadOnly(true)
      const exec = vi.spyOn(document, 'execCommand')
      const u = dispatchKey(editorEl, { key: 'u', code: 'KeyU', ctrlKey: true })
      const two = dispatchKey(editorEl, { key: '2', code: 'Digit2', ctrlKey: true })
      expect(u.defaultPrevented).toBe(true)
      expect(two.defaultPrevented).toBe(true)
      expect(exec).not.toHaveBeenCalled()
      expect(editor.getMd()).toBe('# Head')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  test('read-only: Enter on a "---" line converts nothing', () => {
    const { editor, editorEl } = mountRo('a')
    try {
      editorEl.innerHTML = '<div>---</div>'
      placeCaret(editorEl.firstChild!.firstChild!, 3)
      setEditorsReadOnly(true)
      dispatchKey(editorEl, { key: 'Enter' })
      expect(editorEl.querySelector('hr')).toBeNull()
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })

  test('read-only: a link dialog left open when the lock arms inserts nothing on Save', async () => {
    const { editor, editorEl } = mountRo('a')
    const execSpy = vi.spyOn(document, 'execCommand').mockReturnValue(true)
    try {
      placeCaret(editorEl.querySelector('div')!.firstChild!, 1)
      dispatchKey(editorEl, { key: 'k', ctrlKey: true })
      await Promise.resolve()
      setEditorsReadOnly(true)
      const url = document.querySelector('.tt-modal-dialog input[name="tt-link-url"]') as HTMLInputElement
      url.value = 'https://example.com'
      const ok = Array.from(document.querySelectorAll('.tt-modal-dialog button')).find((b) => b.textContent === t('en-US', 'save')) as HTMLButtonElement
      ok.click()
      await Promise.resolve()
      await Promise.resolve()
      expect(execSpy.mock.calls.some((c) => c[0] === 'insertText')).toBe(false)
      expect(editor.getMd()).toBe('a')
    } finally {
      setEditorsReadOnly(false)
      editor.destroy()
    }
  })
})

describe('image blocks', () => {
  const ID = 'a'.repeat(32)
  const created: Editor[] = []
  afterEach(() => { created.forEach((e) => e.destroy()); created.length = 0; document.body.innerHTML = '' })
  const flushAsync = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

  function host(known: Record<string, { mime: string; w: number; h: number }> = { [ID]: { mime: 'image/png', w: 40, h: 30 } }) {
    return {
      getDataUri: vi.fn(async (id: string) => (known[id] ? `data:${known[id]!.mime};base64,AAAA` : null)),
      getMeta: vi.fn((id: string) => (known[id] ? { ...known[id]!, bytes: 1 } : undefined)),
      importFiles: vi.fn(async (files: File[]) => files.map(() => null as { id: string; alt: string } | null)),
      dispose: vi.fn(),
    }
  }
  function mount(images?: ReturnType<typeof host>) {
    const hooks = { ...makeHooks(), ...(images ? { images } : {}) }
    const editor = createEditor(hooks, 'en-US')
    created.push(editor)
    document.body.appendChild(editor.root)
    return { editor, hooks }
  }
  const ref = (id = ID) => `![shot](img:${id})`

  test('an image line becomes a block whose <img> gets its data URI and recorded size', async () => {
    const { editor } = mount(host())
    editor.setMd(`a\n\n${ref()}\n\nb`)
    await flushAsync()
    const img = editor.root.querySelector('.tt-img img') as HTMLImageElement
    expect(img.getAttribute('src')!.startsWith('data:image/')).toBe(true)
    expect(img.getAttribute('width')).toBe('40')
    expect(img.getAttribute('height')).toBe('30')
    expect(img.getAttribute('alt')).toBe('shot')
    expect(img.draggable).toBe(false)
  })

  test('the markdown survives hydration and a reload unchanged', async () => {
    const { editor } = mount(host())
    const md = `a\n\n${ref()}\n\nb`
    editor.setMd(md)
    await flushAsync()
    expect(editor.getMd()).toBe(md)
    editor.setMd(editor.getMd())
    await flushAsync()
    expect(editor.getMd()).toBe(md)
  })

  test('an image the host cannot supply shows the placeholder and still keeps its reference', async () => {
    const { editor } = mount(host({}))
    editor.setMd(ref())
    await flushAsync()
    const block = editor.root.querySelector('.tt-img') as HTMLElement
    expect(block.classList.contains('tt-img-missing')).toBe(true)
    expect(block.textContent).toBe(t('en-US', 'img_missing'))
    expect(editor.getMd()).toBe(ref())
  })

  test('an editor without an image host renders the placeholder and does not throw', async () => {
    const { editor } = mount()
    expect(() => editor.setMd(ref())).not.toThrow()
    await flushAsync()
    expect(editor.root.querySelector('.tt-img')!.classList.contains('tt-img-missing')).toBe(true)
  })

  test('clicking a block selects it, and clicking another selects only that one', async () => {
    const other = 'b'.repeat(32)
    const { editor } = mount(host({ [ID]: { mime: 'image/png', w: 1, h: 1 }, [other]: { mime: 'image/png', w: 1, h: 1 } }))
    editor.setMd(`${ref()}\n\n${ref(other)}`)
    await flushAsync()
    const [first, second] = Array.from(editor.root.querySelectorAll<HTMLElement>('.tt-img'))
    first!.click()
    expect(first!.classList.contains('is-selected')).toBe(true)
    second!.click()
    expect(first!.classList.contains('is-selected')).toBe(false)
    expect(second!.classList.contains('is-selected')).toBe(true)
  })

  test.each(['Backspace', 'Delete'])('%s removes the selected block and its reference', async (key) => {
    const { editor } = mount(host())
    editor.setMd(`a\n\n${ref()}\n\nb`)
    await flushAsync()
    const block = editor.root.querySelector<HTMLElement>('.tt-img')!
    block.click()
    const e = dispatchKey(editor.root.querySelector('.editor') as HTMLElement, { key })
    expect(e.defaultPrevented).toBe(true)
    expect(editor.root.querySelector('.tt-img')).toBeNull()
    expect(editor.getMd()).not.toContain('img:')
    expect(editor.getMd()).toContain('a')
    expect(editor.getMd()).toContain('b')
  })

  test('the selection does not outlive the click: any other key clears it, so Backspace then edits text', async () => {
    const { editor } = mount(host())
    editor.setMd(`a

${ref()}

b`)
    await flushAsync()
    const surface = editor.root.querySelector('.editor') as HTMLElement
    const block = editor.root.querySelector<HTMLElement>('.tt-img')!
    block.click()
    dispatchKey(surface, { key: 'ArrowUp' })
    expect(block.classList.contains('is-selected')).toBe(false)
    const e = dispatchKey(surface, { key: 'Backspace' })
    expect(e.defaultPrevented).toBe(false)
    expect(editor.root.querySelector('.tt-img')).not.toBeNull()
  })

  test('leaving the editor clears the selected block', async () => {
    const { editor } = mount(host())
    editor.setMd(ref())
    await flushAsync()
    const block = editor.root.querySelector<HTMLElement>('.tt-img')!
    block.click()
    ;(editor.root.querySelector('.editor') as HTMLElement).dispatchEvent(new Event('blur'))
    expect(block.classList.contains('is-selected')).toBe(false)
  })

  test('removal goes through the browser delete command on the selected block, so Ctrl+Z can bring it back', async () => {
    const { editor } = mount(host())
    editor.setMd(`a

${ref()}

b`)
    await flushAsync()
    document.body.appendChild(editor.root)
    const block = editor.root.querySelector<HTMLElement>('.tt-img')!
    block.click()
    let selected: Node | null = null
    const exec = vi.spyOn(document, 'execCommand').mockImplementation((cmd: string) => {
      if (cmd !== 'delete') return false
      const r = window.getSelection()!.getRangeAt(0)
      selected = r.startContainer === r.endContainer && r.endOffset - r.startOffset === 1 ? r.startContainer.childNodes[r.startOffset]! : null
      block.remove() // what the browser's command does to the selected node
      return true
    })
    dispatchKey(editor.root.querySelector('.editor') as HTMLElement, { key: 'Backspace' })
    expect(exec).toHaveBeenCalledWith('delete')
    expect(selected).toBe(block)
    expect(editor.root.querySelector('.tt-img')).toBeNull()
    editor.destroy()
  })

  test('typing keys without a selected block are left alone', async () => {
    const { editor } = mount(host())
    editor.setMd(`a\n\n${ref()}\n\nb`)
    await flushAsync()
    const e = dispatchKey(editor.root.querySelector('.editor') as HTMLElement, { key: 'Backspace' })
    expect(e.defaultPrevented).toBe(false)
    expect(editor.root.querySelector('.tt-img')).not.toBeNull()
  })

  test('a block replaced by a second setMd before the host answers is not hydrated twice', async () => {
    const { editor } = mount(host())
    editor.setMd(ref())
    editor.setMd(ref())
    await flushAsync()
    expect(editor.root.querySelectorAll('.tt-img img')).toHaveLength(1)
  })
})

describe('adding images: button, paste, drop', () => {
  const ID = 'a'.repeat(32)
  const created: Editor[] = []
  afterEach(() => { created.forEach((e) => e.destroy()); created.length = 0; document.body.innerHTML = '' })
  const ID2 = 'b'.repeat(32)
  const flushAsync = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  const pngFile = (name = 'shot.png') => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])], name, { type: 'image/png' })
  const PNG_B64 = 'iVBORw0KGgo='

  function host(answer: ({ id: string; alt: string } | null)[] = [{ id: ID, alt: 'shot' }]) {
    return {
      getDataUri: vi.fn(async () => 'data:image/png;base64,AAAA'),
      getMeta: vi.fn(() => ({ mime: 'image/png', w: 10, h: 10, bytes: 1 })),
      importFiles: vi.fn(async (_files: File[]) => answer),
      dispose: vi.fn(),
    }
  }
  function mount(images?: ReturnType<typeof host>) {
    const hooks = { ...makeHooks(), ...(images ? { images } : {}) }
    const editor = createEditor(hooks, 'en-US')
    created.push(editor)
    document.body.appendChild(editor.root)
    const surface = editor.root.querySelector('.editor') as HTMLElement
    // jsdom has no execCommand editing: land the HTML where insertHTML would.
    const exec = vi.spyOn(document, 'execCommand').mockImplementation((cmd: string, _ui?: boolean, value?: string) => {
      if (cmd === 'insertHTML') surface.insertAdjacentHTML('beforeend', value ?? '')
      return true
    })
    return { editor, surface, exec }
  }
  function paste(surface: HTMLElement, data: { html?: string; text?: string; files?: File[] }) {
    const clipboardData = {
      getData: (fmt: string) => (fmt === 'text/html' ? data.html ?? '' : fmt === 'text/plain' ? data.text ?? '' : ''),
      files: data.files ?? [],
      items: (data.files ?? []).map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
      types: [...(data.html ? ['text/html'] : []), ...(data.files?.length ? ['Files'] : [])],
    } as unknown as DataTransfer
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    surface.dispatchEvent(event)
    return event
  }
  function dropEvent(type: 'dragover' | 'drop', files: File[]) {
    const dataTransfer = { files, types: files.length ? ['Files'] : [], dropEffect: 'none' } as unknown as DataTransfer
    const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    return event
  }
  const insertedHtml = (exec: ReturnType<typeof mount>['exec']) => exec.mock.calls.filter((c) => c[0] === 'insertHTML').map((c) => String(c[2])).join('')

  describe('toolbar button', () => {
    test('sits between the link and clear-formatting buttons and carries the translated title', () => {
      const { editor } = mount(host())
      const titles = Array.from(editor.root.querySelectorAll<HTMLElement>('.tt-editor-toolbar > button')).map((b) => b.title)
      const link = titles.indexOf(t('en-US', 'editor_link_title'))
      expect(titles[link + 1]).toBe(t('en-US', 'editor_image_title'))
      expect(titles[link + 2]).toBe(t('en-US', 'editor_clear_format_title'))
    })

    test('clicking it opens the file picker, which takes several images', () => {
      const { editor } = mount(host())
      const input = editor.root.querySelector<HTMLInputElement>('input[type="file"]')!
      expect(input.accept).toBe(IMAGE_ACCEPT)
      expect(input.multiple).toBe(true)
      const click = vi.spyOn(input, 'click').mockImplementation(() => {})
      editor.root.querySelector<HTMLElement>(`button[title="${t('en-US', 'editor_image_title')}"]`)!.click()
      expect(click).toHaveBeenCalledTimes(1)
    })

    test('picked files are imported and land as an image block with a blank line on each side', async () => {
      const images = host()
      const { editor, surface, exec } = mount(images)
      const input = editor.root.querySelector<HTMLInputElement>('input[type="file"]')!
      const file = pngFile()
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change'))
      await flushAsync()
      expect(images.importFiles).toHaveBeenCalledWith([file])
      expect(insertedHtml(exec)).toBe(`<div><br></div><div class="tt-img" contenteditable="false" data-img-id="${ID}" data-alt="shot"></div><div><br></div>`)
      expect(surface.querySelector('.tt-img img')).not.toBeNull()
    })

    test('does nothing in a read-only editor', async () => {
      const images = host()
      const { editor } = mount(images)
      setEditorsReadOnly(true)
      try {
        const input = editor.root.querySelector<HTMLInputElement>('input[type="file"]')!
        Object.defineProperty(input, 'files', { value: [pngFile()], configurable: true })
        input.dispatchEvent(new Event('change'))
        await flushAsync()
        expect(images.importFiles).not.toHaveBeenCalled()
      } finally { setEditorsReadOnly(false) }
    })
  })

  describe('paste', () => {
    test('an image file on the clipboard becomes one image block', async () => {
      const images = host()
      const { surface, exec } = mount(images)
      const e = paste(surface, { files: [pngFile()] })
      await flushAsync()
      expect(e.defaultPrevented).toBe(true)
      expect(images.importFiles).toHaveBeenCalledTimes(1)
      expect(insertedHtml(exec)).toContain(`data-img-id="${ID}"`)
    })

    test('pasted HTML with text around a data-URI image keeps the order: text, image, text', async () => {
      const images = host()
      const { surface, exec } = mount(images)
      paste(surface, { html: `<p>alpha</p><img src="data:image/png;base64,${PNG_B64}" alt="pic"><p>omega</p>` })
      await flushAsync()
      const html = insertedHtml(exec)
      expect(html.indexOf('alpha')).toBeGreaterThanOrEqual(0)
      expect(html.indexOf('alpha')).toBeLessThan(html.indexOf('tt-img'))
      expect(html.indexOf('tt-img')).toBeLessThan(html.indexOf('omega'))
      const [files] = images.importFiles.mock.calls[0]!
      expect(files).toHaveLength(1)
      expect(files![0]!.name).toBe('pic')
      expect(files![0]!.type).toBe('image/png')
    })

    test('when one image is refused the text and the surviving images still land, with no token text left', async () => {
      const images = host([{ id: ID, alt: 'one' }, null, { id: ID2, alt: 'three' }])
      const { surface, exec } = mount(images)
      const img = (n: number) => `<img src="data:image/png;base64,${PNG_B64}" alt="i${n}">`
      paste(surface, { html: `<p>head</p>${img(1)}<p>mid ${img(2)} tail</p>${img(3)}` })
      await flushAsync()
      const html = insertedHtml(exec)
      expect(html).not.toContain('⟦')
      expect(html).not.toContain('tt-img:')
      expect(html).toContain('head')
      expect(html).toContain('mid')
      expect(html).toContain('tail')
      expect(html).toContain(`data-img-id="${ID}"`)
      expect(html).toContain(`data-img-id="${ID2}"`)
      expect(html.indexOf('head')).toBeLessThan(html.indexOf(ID))
      expect(html.indexOf(ID)).toBeLessThan(html.indexOf('mid'))
      expect(html.indexOf('tail')).toBeLessThan(html.indexOf(ID2))
    })

    test('remote images in pasted HTML are dropped and never fetched', async () => {
      const images = host()
      const fetchSpy = vi.fn()
      vi.stubGlobal('fetch', fetchSpy)
      try {
        const { surface, exec } = mount(images)
        paste(surface, { html: '<p>just text</p><img src="https://example.com/a.png">' })
        await flushAsync()
        expect(fetchSpy).not.toHaveBeenCalled()
        expect(images.importFiles).not.toHaveBeenCalled()
        const html = insertedHtml(exec)
        expect(html).toContain('just text')
        expect(html).not.toContain('example.com')
        expect(html).not.toContain('<img')
      } finally { vi.unstubAllGlobals() }
    })

    test('HTML with real text wins over a preview image file that came with it', async () => {
      const images = host()
      const { surface, exec } = mount(images)
      paste(surface, { html: '<p>from word</p>', files: [pngFile('preview.png')] })
      await flushAsync()
      expect(images.importFiles).not.toHaveBeenCalled()
      expect(insertedHtml(exec)).toContain('from word')
    })

    test('without an image host, pasting an image file does nothing and does not throw', async () => {
      const { surface, exec } = mount()
      expect(() => paste(surface, { files: [pngFile()] })).not.toThrow()
      await flushAsync()
      expect(insertedHtml(exec)).toBe('')
    })

    test('a read-only editor ignores a pasted image', async () => {
      const images = host()
      const { surface } = mount(images)
      setEditorsReadOnly(true)
      try {
        paste(surface, { files: [pngFile()] })
        await flushAsync()
        expect(images.importFiles).not.toHaveBeenCalled()
      } finally { setEditorsReadOnly(false) }
    })
  })

  describe('drop', () => {
    test('dragging files over the editor allows the drop', () => {
      const { surface } = mount(host())
      const over = dropEvent('dragover', [pngFile()])
      surface.dispatchEvent(over)
      expect(over.defaultPrevented).toBe(true)
    })

    test('dragging plain text over the editor is left to the browser', () => {
      const { surface } = mount(host())
      const over = dropEvent('dragover', [])
      surface.dispatchEvent(over)
      expect(over.defaultPrevented).toBe(false)
    })

    test('two images and a text file: all three go to the host, the two it accepted are inserted', async () => {
      const images = host([{ id: ID, alt: 'a' }, { id: ID2, alt: 'b' }, null])
      const { surface, exec } = mount(images)
      const files = [pngFile('a.png'), pngFile('b.png'), new File(['hi'], 'c.txt', { type: 'text/plain' })]
      const drop = dropEvent('drop', files)
      surface.dispatchEvent(drop)
      await flushAsync()
      expect(drop.defaultPrevented).toBe(true)
      expect(images.importFiles).toHaveBeenCalledWith(files)
      const html = insertedHtml(exec)
      expect(html).toContain(ID)
      expect(html).toContain(ID2)
    })

    test('a read-only editor refuses a drop', async () => {
      const images = host()
      const { surface } = mount(images)
      setEditorsReadOnly(true)
      try {
        const drop = dropEvent('drop', [pngFile()])
        surface.dispatchEvent(drop)
        await flushAsync()
        expect(images.importFiles).not.toHaveBeenCalled()
      } finally { setEditorsReadOnly(false) }
    })
  })
})

describe('normalizeImageSpacing', () => {
  const block = (id = 'a'.repeat(32)) => `<div class="tt-img" data-img-id="${id}" data-alt=""></div>`
  const blank = '<div><br></div>'
  const run = (html: string): string => {
    const root = document.createElement('div')
    root.innerHTML = html
    normalizeImageSpacing(root)
    return root.innerHTML
  }

  test('adds the missing blank line above and below', () => {
    expect(run(`<div>a</div>${block()}<div>b</div>`)).toBe(`<div>a</div>${blank}${block()}${blank}<div>b</div>`)
  })

  test('leaves a blank line that is already there, and collapses extra ones to one', () => {
    expect(run(`<div>a</div>${blank}${block()}${blank}<div>b</div>`)).toBe(`<div>a</div>${blank}${block()}${blank}<div>b</div>`)
    expect(run(`<div>a</div>${blank}${blank}${blank}${block()}${blank}${blank}<div>b</div>`)).toBe(`<div>a</div>${blank}${block()}${blank}<div>b</div>`)
  })

  test('adds nothing before a first image or after a last one', () => {
    expect(run(block())).toBe(block())
  })

  test('puts exactly one blank line between two adjacent images', () => {
    expect(run(block('a'.repeat(32)) + block('b'.repeat(32)))).toBe(block('a'.repeat(32)) + blank + block('b'.repeat(32)))
  })
})

describe('Escape leaves the editor', () => {
  let editor: Editor
  test('a host with onEscape takes it', () => {
    const hooks = makeHooks()
    const onEscape = vi.fn()
    editor = createEditor({ ...hooks, onEscape }, 'en-US')
    const e = dispatchKey(editor.root.querySelector<HTMLElement>('.editor')!, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
    expect(e.defaultPrevented).toBe(true)
  })

  test('a popup that already used the Escape keeps it', () => {
    const onEscape = vi.fn()
    editor = createEditor({ ...makeHooks(), onEscape }, 'en-US')
    const ed = editor.root.querySelector<HTMLElement>('.editor')!
    ed.addEventListener('keydown', (e) => e.preventDefault(), { capture: true, once: true })
    dispatchKey(ed, { key: 'Escape' })
    expect(onEscape).not.toHaveBeenCalled()
  })

  test('without a host it bubbles on, for the card dialog to close', () => {
    editor = createEditor(makeHooks(), 'en-US')
    const e = dispatchKey(editor.root.querySelector<HTMLElement>('.editor')!, { key: 'Escape' })
    expect(e.defaultPrevented).toBe(false)
  })
})

describe('checklists', () => {
  let editor: Editor | null = null
  afterEach(() => {
    setEditorsReadOnly(false)
    editor?.destroy()
    editor = null
  })

  function mount(md: string): HTMLElement {
    editor = createEditor(makeHooks(), 'en-US')
    document.body.appendChild(editor.root)
    editor.setMd(md)
    return editor.root.querySelector('.editor') as HTMLElement
  }
  /** Collapses the caret at the end of the first text node reading `text`. */
  function caretIn(editorEl: HTMLElement, text: string): void {
    const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode()) && node.textContent !== text) { /* walk */ }
    if (!node) throw new Error(`no text node "${text}"`)
    const r = document.createRange()
    r.setStart(node, text.length)
    r.collapse(true)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(r)
  }
  const ctrlEnter = (editorEl: HTMLElement): KeyboardEvent => dispatchKey(editorEl, { key: 'Enter', code: 'Enter', ctrlKey: true })
  function clickAt(target: HTMLElement, offsetX: number): void {
    const e = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'offsetX', { value: offsetX })
    Object.defineProperty(e, 'offsetY', { value: 2 })
    target.dispatchEvent(e)
  }

  test('Ctrl+Enter on a plain bullet makes it an open task, then toggles done/open', () => {
    const ed = mount('- a'); caretIn(ed, 'a')
    expect(ctrlEnter(ed).defaultPrevented).toBe(true)
    expect(editor!.getMd()).toBe('- [ ] a')
    ctrlEnter(ed); expect(editor!.getMd()).toBe('- [x] a')
    ctrlEnter(ed); expect(editor!.getMd()).toBe('- [ ] a')
  })

  test('Ctrl+Enter leaves a carried item alone', () => {
    const ed = mount('- [>] a'); caretIn(ed, 'a')
    ctrlEnter(ed)
    expect(editor!.getMd()).toBe('- [>] a')
  })

  test('Ctrl+Enter on a plain top-level line makes an open task item', () => {
    const ed = mount('a'); caretIn(ed, 'a')
    ctrlEnter(ed)
    expect(editor!.getMd()).toBe('- [ ] a')
    expect(ed.querySelector('li')!.contains(window.getSelection()!.anchorNode)).toBe(true)
  })

  test('Ctrl+Enter on a selection with plain bullets makes them tasks and leaves the tasks as they are', () => {
    const ed = mount('- a\n- [x] b\n- c')
    const lis = ed.querySelectorAll('li')
    const r = document.createRange()
    r.setStart(lis[0]!.firstChild!, 0)
    r.setEnd(lis[1]!.firstChild!, 1)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
    ctrlEnter(ed)
    expect(editor!.getMd()).toBe('- [ ] a\n- [x] b\n- c')
  })

  test('Ctrl+Enter does nothing in a numbered list, a quote or a code block', () => {
    for (const [md, text] of [['1. a', 'a'], ['> a', 'a'], ['```\na\n```', 'a']] as const) {
      const ed = mount(md); caretIn(ed, text)
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe(md)
      editor!.destroy(); editor = null
    }
  })

  test('a toggle is one undo step', () => {
    const ed = mount('- [ ] a'); caretIn(ed, 'a')
    ctrlEnter(ed)
    expect(editor!.getMd()).toBe('- [x] a')
    dispatchKey(ed, { key: 'z', code: 'KeyZ', ctrlKey: true })
    expect(editor!.getMd()).toBe('- [ ] a')
  })

  test('click in the box gutter toggles; click on the text does not', () => {
    const ed = mount('- [ ] a')
    const li = ed.querySelector('li')!
    li.style.paddingLeft = '24px'
    clickAt(li, 40)
    expect(editor!.getMd()).toBe('- [ ] a')
    clickAt(li, 6)
    expect(editor!.getMd()).toBe('- [x] a')
    clickAt(li, 6)
    expect(editor!.getMd()).toBe('- [ ] a')
  })

  test('read-only editor ignores the toggle', () => {
    const ed = mount('- [ ] a'); caretIn(ed, 'a')
    setEditorsReadOnly(true)
    ctrlEnter(ed)
    const li = ed.querySelector('li')!
    li.style.paddingLeft = '24px'
    clickAt(li, 6)
    expect(editor!.getMd()).toBe('- [ ] a')
  })

  test('detectBlockPrefix matches "[] " and "[ ] " as task', () => {
    expect(detectBlockPrefix('[]\u00a0')).toEqual({ type: 'task', prefixLen: 3 })
    expect(detectBlockPrefix('[ ] ')).toEqual({ type: 'task', prefixLen: 4 })
    expect(detectBlockPrefix('[x] ')).toBeNull()
  })

  test('typing "[] " as a whole bullet or an empty line makes an open task', () => {
    const ed = mount('- x')
    const li = ed.querySelector('li')!
    li.textContent = '[]\u00a0'
    caretIn(ed, '[]\u00a0')
    ed.dispatchEvent(new Event('input', { bubbles: true }))
    expect(li.getAttribute('data-task')).toBe('open')
    expect(li.textContent).toBe('')

    const ed2 = mount('')
    const div = ed2.querySelector('div')!
    div.textContent = '[ ] '
    caretIn(ed2, '[ ] ')
    ed2.dispatchEvent(new Event('input', { bubbles: true }))
    expect(ed2.querySelector('ul > li[data-task="open"]')).not.toBeNull()
  })

  test('"[] " typed in a numbered item stays text', () => {
    const ed = mount('1. x')
    const li = ed.querySelector('li')!
    li.textContent = '[] '
    caretIn(ed, '[] ')
    ed.dispatchEvent(new Event('input', { bubbles: true }))
    expect(li.hasAttribute('data-task')).toBe(false)
  })

  test('Enter after a done item starts an open one', () => {
    const ed = mount('- [x] a\n- [x] b')
    caretIn(ed, 'b')
    ed.dispatchEvent(new InputEvent('input', { inputType: 'insertParagraph', bubbles: true }))
    expect(ed.querySelectorAll('li')[1]!.getAttribute('data-task')).toBe('open')
    expect(ed.querySelectorAll('li')[0]!.getAttribute('data-task')).toBe('done')
  })

  test('toolbar has a Checklist button that makes items but never toggles them', () => {
    const ed = mount('- [ ] a\n- b')
    const btn = editor!.root.querySelector<HTMLButtonElement>(`button[title="${t('en-US', 'editor_checklist_title')}"]`)!
    expect(btn).not.toBeNull()
    expect(btn.previousElementSibling!.getAttribute('title')).toBe(t('en-US', 'editor_ol_title'))
    caretIn(ed, 'a'); btn.click()
    expect(editor!.getMd()).toBe('- [ ] a\n- b')
    caretIn(ed, 'b'); btn.click()
    expect(editor!.getMd()).toBe('- [ ] a\n- [ ] b')
  })

  test('task states carry screen-reader labels on the editor', () => {
    const ed = mount('')
    expect(ed.style.getPropertyValue('--tt-task-open')).toBe(JSON.stringify(t('en-US', 'editor_task_open_sr')))
    expect(ed.style.getPropertyValue('--tt-task-done')).toBe(JSON.stringify(t('en-US', 'editor_task_done_sr')))
    expect(ed.style.getPropertyValue('--tt-task-carried')).toBe(JSON.stringify(t('en-US', 'editor_task_carried_sr')))
  })

  describe('nested checklists', () => {
    const TREE = '- [ ] a\n  - [ ] b\n    - [ ] c\n  - [x] d\n  - plain\n  - [>] e\n- [ ] f'

    test('checking a parent checks every task below it; carried and plain items stay', () => {
      const ed = mount(TREE); caretIn(ed, 'a')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b\n    - [x] c\n  - [x] d\n  - plain\n  - [>] e\n- [ ] f')
    })

    test('unchecking a parent unchecks every task below it', () => {
      const ed = mount('- [x] a\n  - [x] b\n    - [x] c\n  - [>] e')
      caretIn(ed, 'a')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b\n    - [ ] c\n  - [>] e')
    })

    test('a box click on a parent cascades too, as one undo step', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n    - [ ] c')
      const li = ed.querySelector('li')!
      li.style.paddingLeft = '24px'
      clickAt(li, 6)
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b\n    - [x] c')
      dispatchKey(ed, { key: 'z', code: 'KeyZ', ctrlKey: true })
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b\n    - [ ] c')
    })

    test('checking a child leaves its parent open while another sub-task is open', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n  - [ ] c')
      caretIn(ed, 'c')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b\n  - [x] c')
    })

    test('checking the last open sub-task checks its parent, and up the chain while each level is complete', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n    - [x] c\n    - [ ] d\n  - [x] e\n- [ ] f')
      caretIn(ed, 'd')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b\n    - [x] c\n    - [x] d\n  - [x] e\n- [ ] f')
    })

    test('the chain stops at the first parent that still has open work', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n    - [ ] c\n  - [ ] e')
      caretIn(ed, 'c')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [x] b\n    - [x] c\n  - [ ] e')
    })

    test('carried sub-items and plain notes do not hold a parent open; a carried parent is never checked', () => {
      const ed = mount('- [ ] a\n  - [>] b\n  - note\n  - [ ] c\n- [>] d\n  - [ ] e')
      caretIn(ed, 'c')
      ctrlEnter(ed)
      caretIn(ed, 'e')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  - [>] b\n  - note\n  - [x] c\n- [>] d\n  - [x] e')
    })

    test('a plain bullet between a task and its sub-tasks does not stop the chain', () => {
      const ed = mount('- [ ] a\n  - group\n    - [ ] b')
      caretIn(ed, 'b')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  - group\n    - [x] b')
    })

    test('the auto-check is part of the same undo step', () => {
      const ed = mount('- [ ] a\n  - [ ] b')
      const li = ed.querySelectorAll('li')[1]!
      li.style.paddingLeft = '24px'
      clickAt(li, 6)
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b')
      dispatchKey(ed, { key: 'z', code: 'KeyZ', ctrlKey: true })
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b')
    })

    test('unchecking a child reopens every done task above it, never its siblings', () => {
      const ed = mount('- [x] a\n  - [x] b\n    - [x] c\n    - [x] d\n  - [x] e')
      caretIn(ed, 'c')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b\n    - [ ] c\n    - [x] d\n  - [x] e')
    })

    test('a selection over a parent and its child toggles the subtree once', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n- [ ] c')
      const r = document.createRange()
      r.setStart(ed.querySelectorAll('li')[0]!.firstChild!, 0)
      r.setEnd(ed.querySelectorAll('li')[1]!.firstChild!, 1)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b\n- [ ] c')
    })

    test('a mixed selection checks everything; an all-done one unchecks everything', () => {
      const ed = mount('- [x] a\n- [ ] b\n- [x] c')
      const lis = ed.querySelectorAll('li')
      const r = document.createRange()
      r.setStart(lis[0]!.firstChild!, 0)
      r.setEnd(lis[2]!.firstChild!, 1)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n- [x] b\n- [x] c')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [ ] a\n- [ ] b\n- [ ] c')
    })

    test('Tab moving an open task under a done one reopens it', () => {
      const ed = mount('- [x] a\n- [ ] b')
      caretIn(ed, 'b')
      dispatchKey(ed, { key: 'Tab' })
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b')
    })

    test('Tab moving a done task (or a plain bullet) under a done one keeps it done', () => {
      const ed = mount('- [x] a\n- [x] b\n- note')
      caretIn(ed, 'b')
      dispatchKey(ed, { key: 'Tab' })
      caretIn(ed, 'note')
      dispatchKey(ed, { key: 'Tab' })
      expect(editor!.getMd()).toBe('- [x] a\n  - [x] b\n  - note')
    })

    test('Shift+Tab that hands open siblings to a done item reopens it', () => {
      const ed = mount('- [ ] a\n  - [x] b\n  - [ ] c')
      caretIn(ed, 'b')
      dispatchKey(ed, { key: 'Tab', shiftKey: true })
      expect(editor!.getMd()).toBe('- [ ] a\n- [ ] b\n  - [ ] c')
    })

    test('Enter at the end of a nested done item starts an open one and reopens the done parents', () => {
      const ed = mount('- [x] a\n  - [x] b')
      caretIn(ed, 'b')
      // What Chromium leaves after the native split: a clone of the done item.
      const fresh = document.createElement('li')
      fresh.setAttribute('data-task', 'done')
      fresh.appendChild(document.createElement('br'))
      ed.querySelectorAll('li')[1]!.after(fresh)
      const r = document.createRange(); r.setStart(fresh, 0); r.collapse(true)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
      ed.dispatchEvent(new InputEvent('input', { inputType: 'insertParagraph', bubbles: true }))
      expect(editor!.getMd()).toBe('- [ ] a\n  - [x] b\n  - [ ] ')
    })

    test('"[] " typed in a bullet under a done task reopens it', () => {
      const ed = mount('- [x] a\n  - x')
      const li = ed.querySelectorAll('li')[1]!
      li.textContent = '[] '
      caretIn(ed, '[] ')
      ed.dispatchEvent(new Event('input', { bubbles: true }))
      expect(li.getAttribute('data-task')).toBe('open')
      expect(ed.querySelector('li')!.getAttribute('data-task')).toBe('open')
    })

    test('typing in a plain item under a done task leaves the task done', () => {
      const ed = mount('- [x] a\n  - note')
      caretIn(ed, 'note')
      ed.dispatchEvent(new Event('input', { bubbles: true }))
      expect(editor!.getMd()).toBe('- [x] a\n  - note')
    })

    test('a carried parent is never toggled, and neither is its subtree', () => {
      const ed = mount('- [>] a\n  - [ ] b')
      caretIn(ed, 'a')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [>] a\n  - [ ] b')
    })

    /** Collapses the caret at the start of the `index`th `<li>`. */
    function caretAtItemStart(ed: HTMLElement, index: number): void {
      const r = document.createRange()
      r.setStart(ed.querySelectorAll('li')[index]!, 0); r.collapse(true)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
    }

    test('Enter on an empty sub-item outdents it and keeps its box', () => {
      const ed = mount('- [ ] a\n  - [ ] b\n  - [ ] \n  - [ ] c')
      caretAtItemStart(ed, 2)
      expect(dispatchKey(ed, { key: 'Enter', code: 'Enter' }).defaultPrevented).toBe(true)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] b\n- [ ] \n  - [ ] c')
      const li = window.getSelection()!.anchorNode
      expect(ed.querySelectorAll(':scope > ul > li')[1]!.contains(li)).toBe(true)
    })

    test('Enter at the end of a parent starts its first child instead of taking its children away', () => {
      const ed = mount('- [x] a\n  - [x] b\n- c\n  - d')
      caretIn(ed, 'a')
      expect(dispatchKey(ed, { key: 'Enter', code: 'Enter' }).defaultPrevented).toBe(true)
      // A new open sub-task under a done one reopens it.
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] \n  - [x] b\n- c\n  - d')
      expect(ed.querySelectorAll('li')[1]!.contains(window.getSelection()!.anchorNode)).toBe(true)
      caretIn(ed, 'c')
      dispatchKey(ed, { key: 'Enter', code: 'Enter' })
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] \n  - [x] b\n- c\n  - \n  - d')
    })

    test('Enter in the middle of a parent\'s text is left to the browser', () => {
      const ed = mount('- [ ] ab\n  - [ ] c')
      const r = document.createRange(); r.setStart(ed.querySelector('li')!.firstChild!, 1); r.collapse(true)
      window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
      expect(dispatchKey(ed, { key: 'Enter', code: 'Enter' }).defaultPrevented).toBe(false)
    })

    test('an Enter or Backspace that belongs to an IME composition is left to the browser', () => {
      const ed = mount('- [ ] a\n  - [ ] ')
      caretAtItemStart(ed, 1)
      expect(dispatchKey(ed, { key: 'Enter', code: 'Enter', isComposing: true }).defaultPrevented).toBe(false)
      expect(dispatchKey(ed, { key: 'Backspace', code: 'Backspace', isComposing: true }).defaultPrevented).toBe(false)
      expect(editor!.getMd()).toBe('- [ ] a\n  - [ ] ')
    })

    test('Enter on an empty top-level item is left to the browser', () => {
      const ed = mount('- [ ] a\n- [ ] ')
      caretAtItemStart(ed, 1)
      expect(dispatchKey(ed, { key: 'Enter', code: 'Enter' }).defaultPrevented).toBe(false)
    })

    test('Backspace at the start of a task removes only its box, as one undo step', () => {
      const ed = mount('- [ ] a\n  - [x] b')
      caretAtItemStart(ed, 1)
      expect(dispatchKey(ed, { key: 'Backspace', code: 'Backspace' }).defaultPrevented).toBe(true)
      expect(editor!.getMd()).toBe('- [ ] a\n  - b')
      // The next Backspace is the browser's own.
      expect(dispatchKey(ed, { key: 'Backspace', code: 'Backspace' }).defaultPrevented).toBe(false)
      dispatchKey(ed, { key: 'z', code: 'KeyZ', ctrlKey: true })
      expect(editor!.getMd()).toBe('- [ ] a\n  - [x] b')
    })

    test('Backspace on an empty task is left to the browser, which deletes the line instead of leaving a bare bullet', () => {
      const ed = mount('- [ ] a\n- [ ] ')
      caretAtItemStart(ed, 1)
      expect(dispatchKey(ed, { key: 'Backspace', code: 'Backspace' }).defaultPrevented).toBe(false)
      expect(editor!.getMd()).toBe('- [ ] a\n- [ ] ')
    })

    // Natively the joined item stays behind as an empty <li> holding its sub-items, saved as a blank bullet.
    describe('joining a line that has sub-items into the line above takes the sub-items along', () => {
      const del = (ed: HTMLElement): KeyboardEvent => dispatchKey(ed, { key: 'Delete', code: 'Delete' })
      const bs = (ed: HTMLElement): KeyboardEvent => dispatchKey(ed, { key: 'Backspace', code: 'Backspace' })

      test('Backspace at the start of an item: its text joins the item above, which takes the sub-items', () => {
        const ed = mount('- a\n- c\n  - x')
        caretAtItemStart(ed, 1)
        expect(bs(ed).defaultPrevented).toBe(true)
        expect(editor!.getMd()).toBe('- ac\n  - x')
        expect(window.getSelection()!.anchorNode!.textContent).toBe('a') // caret at the join
        expect(window.getSelection()!.anchorOffset).toBe(1)
        dispatchKey(ed, { key: 'z', code: 'KeyZ', ctrlKey: true })
        expect(editor!.getMd()).toBe('- a\n- c\n  - x')
      })

      test('into the deepest last line above, when the item above has sub-items of its own', () => {
        const ed = mount('- p\n  - q\n- c\n  - x')
        caretAtItemStart(ed, 2)
        bs(ed)
        expect(editor!.getMd()).toBe('- p\n  - qc\n    - x')
      })

      test('a first sub-item joins its parent; its sub-items take its place, ahead of its siblings', () => {
        const ed = mount('- a\n  - b\n    - x\n  - y')
        caretAtItemStart(ed, 1)
        bs(ed)
        expect(editor!.getMd()).toBe('- ab\n  - x\n  - y')
      })

      test('an emptied item: only its sub-items move', () => {
        const ed = mount('- a\n- \n  - x')
        caretAtItemStart(ed, 1)
        bs(ed)
        expect(editor!.getMd()).toBe('- a\n  - x')
      })

      test('a done task taking open sub-items reopens', () => {
        const ed = mount('- [x] a\n- c\n  - [ ] x')
        caretAtItemStart(ed, 1)
        bs(ed)
        expect(editor!.getMd()).toBe('- [ ] ac\n  - [ ] x')
      })

      test('the first item of a list joins the plain line above; its sub-items step out to the list', () => {
        const ed = mount('p\n- c\n  - x\n- d')
        caretAtItemStart(ed, 0)
        bs(ed)
        expect(editor!.getMd()).toBe('pc\n- x\n- d')
      })

      test('Delete at the end of the line above does the same join', () => {
        const ed = mount('- p\n  - a\n- c\n  - x')
        caretIn(ed, 'a')
        expect(del(ed).defaultPrevented).toBe(true)
        expect(editor!.getMd()).toBe('- p\n  - ac\n    - x')
        const ed2 = mount('p\n- c\n  - x')
        caretIn(ed2, 'p')
        del(ed2)
        expect(editor!.getMd()).toBe('pc\n- x')
      })

      test('an item without sub-items, or a caret away from the join, is left to the browser', () => {
        const ed = mount('- a\n- cc\n  - x\n- d')
        caretAtItemStart(ed, 3)
        expect(bs(ed).defaultPrevented).toBe(false)
        const r = document.createRange(); r.setStart(ed.querySelectorAll('li')[1]!.firstChild!, 1); r.collapse(true)
        window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
        expect(bs(ed).defaultPrevented).toBe(false)
        expect(del(ed).defaultPrevented).toBe(false)
        caretAtItemStart(ed, 0)
        expect(bs(ed).defaultPrevented).toBe(false) // nothing above the list
      })
    })

    test('Backspace inside a task\'s text is left to the browser', () => {
      const ed = mount('- [ ] ab')
      caretIn(ed, 'ab')
      expect(dispatchKey(ed, { key: 'Backspace', code: 'Backspace' }).defaultPrevented).toBe(false)
    })

    test('a done item emptied by a delete reopens, so new text is not struck through', () => {
      const ed = mount('- [x] a')
      const li = ed.querySelector('li')!
      li.replaceChildren(document.createElement('br'))
      caretAtItemStart(ed, 0)
      ed.dispatchEvent(new InputEvent('input', { inputType: 'deleteByCut', bubbles: true }))
      expect(li.getAttribute('data-task')).toBe('open')
    })

    test('a task under a numbered item still cascades from a task parent', () => {
      const ed = mount('- [ ] a\n  1. step\n    - [ ] b')
      caretIn(ed, 'a')
      ctrlEnter(ed)
      expect(editor!.getMd()).toBe('- [x] a\n  1. step\n    - [x] b')
    })
  })
})

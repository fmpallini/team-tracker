import { openNoteNameModal } from '../src/ui/note-name-modal'

afterEach(() => {
  document.body.innerHTML = ''
})

function fields() {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-modal-buttons button'))
  return {
    title: document.querySelector<HTMLElement>('.tt-modal-title')!,
    name: document.querySelector<HTMLInputElement>('input[name="tt-note-name"]')!,
    error: document.querySelector<HTMLElement>('.tt-field-error')!,
    save: buttons.find((b) => b.textContent === 'Save')!,
    cancel: buttons.find((b) => b.textContent === 'Cancel')!,
  }
}

describe('openNoteNameModal', () => {
  test('empty name shows Name is required and does not call onSave', () => {
    const onSave = vi.fn()
    openNoteNameModal('en-US', { title: 'New note', onSave })
    const f = fields()
    expect(f.title.textContent).toBe('New note')
    f.name.value = '   '
    f.save.click()
    expect(f.error.textContent).toBe('Name is required')
    expect(onSave).not.toHaveBeenCalled()
    expect(document.querySelector('.tt-modal-overlay')).not.toBeNull()
  })

  test('Save trims', () => {
    const onSave = vi.fn()
    openNoteNameModal('en-US', { title: 'Rename', initial: 'Plan', onSave })
    const f = fields()
    expect(f.name.value).toBe('Plan')
    f.name.value = '  Career plan  '
    f.save.click()
    expect(onSave).toHaveBeenCalledWith('Career plan')
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
  })

  test('Cancel discards', () => {
    const onSave = vi.fn()
    openNoteNameModal('pt-BR', { title: 'Nova nota', onSave })
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tt-modal-buttons button'))
    buttons.find((b) => b.textContent === 'Cancelar')!.click()
    expect(onSave).not.toHaveBeenCalled()
    expect(document.querySelector('.tt-modal-overlay')).toBeNull()
  })
})

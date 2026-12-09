// src/ui/note-name-modal.ts — the one name field behind New note, New folder and Rename in the notes side
// list (ui/notes-list.ts). A small Cancel/Save form like the team and person dialogs: Cancel discards,
// Save hands the trimmed name to `onSave` and closes, and an empty name keeps the dialog open with
// "Name is required". Persisting the name (and its store scope) is the caller's job.
import { t, type Locale } from '../core/i18n'
import { showModal, type ModalButton, type ModalHandle } from './modal'
import { el } from './dom'

export function openNoteNameModal(locale: Locale, opts: { title: string; initial?: string; onSave(name: string): void }): void {
  const nameInput = el('input', { type: 'text', class: 'tt-input', name: 'tt-note-name' })
  nameInput.value = opts.initial ?? ''
  const errorEl = el('div', { class: 'tt-field-error' })
  // The same "Name" label and "Name is required" message as the team form: one wording for every name field.
  const body = el('div', { class: 'tt-note-name-form' },
    el('label', { class: 'tt-field' }, t(locale, 'team_name_label'), nameInput),
    errorEl)

  const cancelBtn: ModalButton = { label: t(locale, 'cancel'), icon: 'close', onClick: () => handle.close() }
  const saveBtn: ModalButton = {
    label: t(locale, 'save'),
    primary: true,
    onClick: () => {
      const name = nameInput.value.trim()
      if (!name) {
        errorEl.textContent = t(locale, 'team_name_required')
        nameInput.focus()
        return
      }
      handle.close()
      opts.onSave(name)
    },
  }
  const handle: ModalHandle = showModal({ title: opts.title, body, buttons: [cancelBtn, saveBtn] })
  nameInput.focus()
  nameInput.select()
}

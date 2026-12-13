// test/fixtures/tmv/content.ts — what the frozen .tmv fixtures beside this file hold, for test/tmv-fixtures.test.ts.
//
// FROZEN. Every value is a literal at schema 22 (the 4.1.4 file), not built from createEmptyDocument/createEmptyTeam:
// those change with the app, and the files on disk do not. Do not edit this to follow a schema change; a fixture is
// what a released build wrote, and its expectations are what a user's file of that release holds.
import type { Doc, ImageMeta } from '../../../src/core/types'

/** Non-ASCII on purpose: pins the NFC normalization of the password before PBKDF2 (core/crypto.ts). */
export const GOLDEN_PASSWORD = 'Senha-ção 🔑 golden'

/** Picture bytes, opaque to the file format: newlines, NUL and 0xFF included, which the plain format's blob area must carry as is. */
export const GOLDEN_IMAGES: { id: string; bytes: Uint8Array; meta: ImageMeta }[] = [
  {
    id: '87edf7b703b298e5a9428f44813b689c',
    bytes: new Uint8Array(Array.from({ length: 96 }, (_, i) => (i % 17 === 0 ? 0x0a : (i * 37 + 11) & 0xff))),
    meta: { mime: 'image/webp', w: 12, h: 8, bytes: 96 },
  },
  {
    id: 'eb8bedaa0584478d55f04a7905a08412',
    bytes: new Uint8Array(Array.from({ length: 41 }, (_, i) => [0x00, 0xff, 0x0a, 0x7b][i % 4]!)),
    meta: { mime: 'image/png', w: 3, h: 2, bytes: 41 },
  },
]

export const GOLDEN_STAMP = { writeId: '5f0c2a9e1b7d4c3a8e6f0b1d2c3e4f5a', savedAt: 1_765_500_000_000 }

export function goldenDoc(): Doc {
  const [picA, picB] = GOLDEN_IMAGES as [typeof GOLDEN_IMAGES[0], typeof GOLDEN_IMAGES[0]]
  return {
    docId: '0123456789abcdef0123456789abcdef',
    schemaVersion: 22,
    prefs: {
      theme: 'dark', locale: 'pt-BR', font: 'serif', fontSize: 'L', autoSaveMin: 120, palette: 'forest', dueSoonDays: 5,
      openRefsInSecondaryPane: true, ctrlWheelFontSize: false, dailyEdgeScroll: false,
      oneOnOneDefaultDays: 21, oneOnOneTemplateId: 'tpl-1on1', autoLockIdle: false,
    },
    templates: [
      { id: 'tpl-1on1', name: '1:1', scope: 'personal', body: '## Como você está?\n\n- [ ] Pendências\n- [ ] Feedback' },
      { id: 'tpl-daily', name: 'Daily', scope: 'daily', body: '### Ontem\n\n### Hoje\n\n### Bloqueios' },
    ],
    nav: {
      activeTeamId: 'team-a', split: true, focusedPane: 1,
      panes: [
        { history: [{ teamId: 'team-a', ref: { kind: 'daily', date: '2026-12-01' } }], index: 0 },
        { history: [{ teamId: 'team-a', ref: { kind: 'person', personId: 'p-ana', group: 'members', noteId: 'pn-2' } }], index: 0 },
      ],
      teamSplit: { 'team-a': true }, sidebarCollapsed: true, sideCollapsed: [true, false], collapsedNoteFolders: ['tn-folder'],
    },
    teams: [
      {
        id: 'team-a', name: 'Plataforma Núcleo', emoji: '🚀',
        stakeholders: [{ id: 's-ceo', name: 'Beatriz Lima', role: 'CEO', parentId: null, order: 0, notes: 'Prefere resumos curtos.' }],
        members: [
          {
            id: 'p-ana', name: 'Ana Souza', role: 'Tech lead', parentId: null, order: 0, notes: '**Main** note of Ana',
            notePages: [
              { id: 'pn-1', kind: 'folder', title: '1:1s', parentId: null, order: 0, body: '' },
              { id: 'pn-2', kind: 'note', title: '1:1 de dezembro', parentId: 'pn-1', order: 0, body: `- [x] Plano de carreira\n\n![quadro](img:${picA.id})\n` },
            ],
            lastOneOnOne: '2026-12-01', oneOnOneEveryDays: 7,
          },
          { id: 'p-joao', name: 'João Pereira', role: 'Dev', parentId: 'p-ana', order: 0, notes: '', oneOnOneEveryDays: null },
        ],
        actionItems: [
          { id: 'a-1', summary: 'Migrar o pipeline de CI', notes: 'Ver `ci.yml`', status: 'wip', dueDate: '2026-12-20', assignee: 'Ana Souza', color: 'sage', order: 0 },
          { id: 'a-2', summary: 'Revisar orçamento', notes: '', status: 'done', dueDate: null, assignee: '', color: null, order: 1 },
          { id: 'a-3', summary: 'Contratar SRE', notes: '', status: 'col-review', dueDate: '2027-01-15', assignee: 'Beatriz Lima', color: 'brass', order: 0 },
        ],
        milestones: [{ id: 'm-1', date: '2027-03-31', title: 'GA da plataforma', done: false, followup: '> Depende do a-1' }],
        risks: [{ id: 'r-1', title: 'Saída de pessoa-chave', chance: 2, impact: 3, plan: 'mitigate', followup: '1. Documentar\n2. Pareamento', order: 0, closed: false }],
        dailyNotes: {
          '2026-12-01': `# Daily\n\nTudo certo — sem bloqueios. ✅\n\n![diagrama](img:${picB.id})\n`,
          '2026-12-02': '```ts\nconst x = 1\n```',
        },
        actionTagNames: { sage: 'Técnico', brass: 'Pessoas' },
        actionColumns: [{ id: 'wip', name: 'Em andamento', order: 0 }, { id: 'col-review', name: 'Revisão', order: 1 }],
        generalNotes: 'Notas gerais do time.',
        noteTree: [
          { id: 'tn-folder', kind: 'folder', title: 'Arquitetura', parentId: null, order: 0, body: '' },
          { id: 'tn-note', kind: 'note', title: 'ADR 001', parentId: 'tn-folder', order: 0, body: 'Decisão: usar IndexedDB.' },
        ],
      },
      {
        id: 'team-b', name: 'Empty team', emoji: '🧪',
        stakeholders: [], members: [], actionItems: [], milestones: [], risks: [], dailyNotes: {},
      },
    ],
    favorites: [{ teamId: 'team-a', ref: { kind: 'risks' } }, { teamId: 'team-b', ref: { kind: 'general' } }],
    images: { [picA.id]: picA.meta, [picB.id]: picB.meta },
  }
}

import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'md-lens',
  component: 'Pane',
  requestId: 'md-lens',
  props: { title: 'Markdown', isFocused: true, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const VIEW = {
  mode: 'page', root: '/w', trail: ['/w/b.md'], filter: '', isSearching: false, row: 0, now: 7_200_000,
  files: [{ path: '/w/docs/a.md', at: 0 }, { path: '/w/b.md', at: 0 }],
  page: {
    path: '/w/docs/a.md', words: 1200, at: 1, isCut: false,
    blocks: [
      { kind: 'heading', text: 'Top', level: 1 }, { kind: 'text', text: 'See [b](file:///w/b.md).' }, { kind: 'rule' },
      { kind: 'code', text: '```\nx\n```' }, { kind: 'table', align: ['left'], head: ['Key'], rows: [['`a`'], ['plain']] },
    ],
  },
}

test('a page, its contents and the files draw on every surface', async ($, on) => {
  let view: typeof VIEW = VIEW
  mock.store(on)
  on('state.get', () => ({ value: { value: { shape: 'view-2', value: view }, version: 1 } }))
  const shows = {
    page: [/^Top$/, /1,200 words · 6 min/, /‹ Back/, /^Key$/, /^plain$/],
    contents: [/Top/, /to find/],
    files: [/a\.md\s+docs/, /^2h$/],
  }
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    for (const [mode, texts] of Object.entries(shows)) {
      view = { ...VIEW, mode }
      const ui = await $.ui.mount({ ...PANE, surface })
      for (const text of texts) expect(await ui.find({ type: 'Text', text })).toBeDefined()
      await ui.unmount()
    }
  }
})

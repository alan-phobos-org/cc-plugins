import { expect, test } from 'claude-code/testing'

import { blocksOf, fitColumns, matching, prepare } from './page'

test('what the renderer would leave raw is put in words, and code is left alone', () => {
  const made = (text: string) => prepare(text, '/w/docs')
  expect(made('- [ ] one\n- [x] two')).toBe('- ☐ one\n- ☑ two')
  expect(made('![logo](a/logo.png) ![ci](https://img.shields.io/x)')).toBe('🖼 logo ')
  expect(made('[![ci](https://img.shields.io/x)](https://ci.io) ok')).toBe('ok')
  expect(made('> [!NOTE]\n> Mind it')).toBe('> **ⓘ Note**\n> Mind it')
  expect(made('<p align="center"><b>Hi</b><br>there</p><!-- no\nnot this -->')).toBe('**Hi** there')
  expect(made('`<b>x</b>` and\n```html\n<p>- [ ] raw</p>\n```\n')).toBe('`<b>x</b>` and\n```html\n<p>- [ ] raw</p>\n```\n')
})

test('an HTML table reads as lines, and entities as signs', () => {
  expect(prepare('<table>\n<tr><th>a</th><th>b</th></tr>\n<tr><td><tt>x</tt></td><td>1&nbsp;&lt; 2</td></tr>\n</table>', '/w')).toBe('\na · b\n`x` · 1 < 2\n')
})

test('links between files become ones the pane can follow', () => {
  const made = (text: string) => prepare(text, '/w/docs')
  expect(made('[a](../my%20file.md#top) [b](x/y.md "Y")')).toBe('[a](file:///w/my%20file.md) [b](file:///w/docs/x/y.md "Y")')
  expect(made('[web](https://a.io/b.md) [here](#top)')).toBe('[web](https://a.io/b.md) [here](#top)')
})

test('a page splits at its headings, not at what looks like one', () => {
  const text = '---\ntitle: x\n---\nTop `it`\n===\nbody\n\n```sh\n# not one\n```\n\n## **Two** [link](u) ##\n- a\n---\nend'
  expect(blocksOf(text)).toEqual([
    { kind: 'heading', text: 'Top it', level: 1 },
    { kind: 'text', text: 'body' },
    { kind: 'code', text: '```sh\n# not one\n```' },
    { kind: 'heading', text: 'Two link', level: 2 },
    { kind: 'text', text: '- a' },
    { kind: 'rule' },
    { kind: 'text', text: 'end' },
  ])
})

test('a link defined at the foot reaches the parts that use it', () => {
  const [first] = blocksOf('See [docs][d].\n\n## More\ntext\n\n[d]: https://a.io')
  expect(first).toEqual({ kind: 'text', text: 'See [docs][d].\n\n[d]: https://a.io' })
})

test('the filter wants every word, and puts matching names first', () => {
  const files = ['/notes/guide/a.md', '/guide.md', '/other.md']
  expect(matching(files, 'GUI', one => one)).toEqual(['/guide.md', '/notes/guide/a.md'])
  expect(matching(files, 'a.md notes', one => one)).toEqual(['/notes/guide/a.md'])
})

test('a table is read apart and its widest column gives way', () => {
  const [before, table, after] = blocksOf('Look:\n\n| a | b \\| c |\n|---|--:|\n| `x|y` | 1 |\n| only |\n| | z |\n\nafter')
  expect(table).toEqual({ kind: 'table', align: ['left', 'right'], head: ['a', 'b | c'], rows: [['`x|y`', '1'], ['only', ''], ['', 'z']] })
  expect([before, after]).toEqual([{ kind: 'text', text: 'Look:' }, { kind: 'text', text: 'after' }])
  const wide = { kind: 'table', align: ['left', 'left'], head: ['id', 'what'], rows: [['one', 'x'.repeat(90)]] } as const
  expect(fitColumns({ ...wide, align: [...wide.align], head: [...wide.head], rows: wide.rows.map(row => [...row]) }, 40)).toEqual([3, 35])
})

// Readies markdown for the engine's renderer: what it would leave raw is put in words it draws.
import type { Block, Table } from '../types'

const CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?\n)?(?: {0,3}\1[`~]*[ \t]*$|(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/gm

/** Rewrites a text, leaving fenced and inline code alone. */
const outsideCode = (text: string, rewrite: (part: string) => string) => {
  let out = ''
  let from = 0
  for (const match of text.matchAll(CODE)) {
    out += rewrite(text.slice(from, match.index)) + match[0]
    from = match.index + match[0].length
  }
  return out + rewrite(text.slice(from))
}

/** A link's target as a path, or undefined where it leads elsewhere. */
const pathOf = (target: string, dir: string) => {
  if (/^([a-z][\w+.-]*:|#|\/\/)/i.test(target)) return undefined
  const parts = target.startsWith('/') ? [] : dir.split('/')
  for (const part of target.replace(/[#?].*$/, '').split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return `/${parts.filter(Boolean).join('/')}`
}
const urlOf = (path: string) => `file://${path.split('/').map(part => encodeURIComponent(decode(part))).join('/')}`
const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
const picture = (alt: string, source: string) => (/shields\.io|badge/i.test(source) ? '' : `🖼 ${alt || source.split('/').at(-1)}`)

const ALERTS: Record<string, string> = { note: 'ⓘ Note', tip: '✦ Tip', important: '❗Important', warning: '⚠ Warning', caution: '⛔ Caution' }

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', copy: '©', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←',
}

const withoutHtml = (text: string) => text
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<img\b[^>]*>/gi, tag => picture(attribute(tag, 'alt') ?? '', attribute(tag, 'src') ?? ''))
  .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, title) => `\n${'#'.repeat(Number(level))} ${title.replace(/\s+/g, ' ').trim()}\n`)
  .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, tag, label) => {
    const href = attribute(tag, 'href')
    return href === undefined || label.trim() === '' ? label : `[${label.trim()}](${href})`
  })
  .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, '**$2**')
  .replace(/<(i|em)>([\s\S]*?)<\/\1>/gi, '*$2*')
  .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, '\n**▸ $1**\n')
  .replace(/<(tt|code|kbd|samp)>([^<`\n]+)<\/\1>/gi, '`$2`')
  .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, ' · ')
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/^[ \t]*(?=<\/?(p|div|picture|source|details|center|table|thead|tbody|tr|td|th)\b)/gim, '')
  .replace(/<\/?(p|div|span|picture|source|details|center|sub|sup|u|table|thead|tbody|tr|td|th)\b[^>]*>/gi, '')
  .replace(/&(nbsp|amp|lt|gt|quot|copy|mdash|ndash|hellip|rarr|larr);/g, (_, name) => ENTITIES[name]!)

/** The text with pictures, HTML, tasks, callouts and links to other files made drawable. */
export const prepare = (text: string, dir: string) =>
  outsideCode(text.replace(/\r\n?/g, '\n').replace(/[^\P{C}\n\t\u200d]/gu, ''), part =>
    withoutHtml(part)
      .replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]*)>?[^)]*\)([ \t]*)/g, (_, alt, source, space) => {
        const made = picture(alt, source)
        return made === '' ? '' : made + space
      })
      .replace(/\[\s*\]\([^)]*\)[ \t]*/g, '')
      .replace(/^(\s*(?:[-*+]|\d+[.)])) \[([ xX])\] /gm, (_, bullet, mark) => `${bullet} ${mark === ' ' ? '☐' : '☑'} `)
      .replace(/^(\s*>\s*)\[!(\w+)\]\s*$/gm, (all, quote, kind) => {
        const name = ALERTS[kind.toLowerCase()]
        return name === undefined ? all : `${quote}**${name}**`
      })
      .replace(/\]\(\s*<?([^)\s>]+)>?((?:\s+"[^"]*")?)\s*\)/g, (all, target, title) => {
        const path = pathOf(target, dir)
        return path === undefined ? all : `](${urlOf(path)}${title})`
      }))

export const plain = (text: string) => text
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(\*\*|__|\*|`)(.+?)\1/g, '$2')
  .replace(/\\([\\`*_{}[\]()#+.!-])/g, '$1')
  .trim()

const DIVIDER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
/** A row's cells: split at the bars that are neither escaped nor in code. */
const cellsOf = (line: string) => {
  const row = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1')
  return (row.match(/(?:\\[\s\S]|`[^`]*`|[^|])+|(?<=\|)(?=\||$)|^(?=\|)/g) ?? ['']).map(cell => cell.replace(/\\\|/g, '|').trim())
}

/** The table that starts at a line, and how many lines it takes. */
const tableAt = (lines: string[], at: number): { table: Table; length: number } | undefined => {
  const [first = '', divider = ''] = lines.slice(at, at + 2)
  if (!first.includes('|') || !divider.includes('-') || !DIVIDER.test(divider) || /^( {4}|\s*>)/.test(first)) return undefined
  const head = cellsOf(first)
  const align = cellsOf(divider).map(mark => (/^:.*:$/.test(mark) ? 'center' : mark.endsWith(':') ? 'right' : 'left') as Table['align'][number])
  if (head.length !== align.length) return undefined
  let end = at + 2
  while (end < lines.length && lines[end]!.trim() !== '' && lines[end]!.includes('|')) end++
  const rows = lines.slice(at + 2, end).map(cellsOf).map(cells => head.map((_, i) => cells[i] ?? ''))
  return { table: { kind: 'table', align, head, rows }, length: end - at }
}

/** Widths for a table's columns that fit `room`, two cells apart: short ones whole, long ones wrapped. */
export const fitColumns = ({ head, rows }: Table, room: number): number[] => {
  const cells = head.map((_, i) => [head, ...rows].map(row => plain(row[i]!)))
  const whole = cells.map(column => Math.max(1, ...column.map(cell => cell.length)))
  const left = Math.max(head.length, room - 2 * (head.length - 1))
  // The widest column gives way until all fit, so that short ones are never broken.
  const widths = [...whole]
  let over = widths.reduce((sum, one) => sum + one, 0) - left
  for (; over > 0; over--) {
    const widest = widths.indexOf(Math.max(...widths))
    widths[widest] = widths[widest]! - 1
  }
  return widths.map(width => Math.max(1, width))
}

/** Splits at the headings, so that each can be drawn large, listed and scrolled to. */
export const blocksOf = (text: string): Block[] => {
  const body = text.replace(/^---\n[\s\S]*?\n(---|\.\.\.)[ \t]*(\n|$)/, '')
  // A link defined at the foot has to be known to every part that uses it.
  const links = outsideCode(body, part => part).match(/^ {0,3}\[[^\]^]+\]:\s+\S.*$/gm)?.join('\n') ?? ''
  const blocks: Block[] = []
  let lines: string[] = []
  let fence = ''
  const endText = () => {
    const part = lines.join('\n').replace(/^\s*\n|\s+$/g, '')
    if (part.trim() !== '') blocks.push({ kind: 'text', text: links === '' || !/\]\[|\]/.test(part) ? part : `${part}\n\n${links}` })
    lines = []
  }
  const heading = (title: string, level: number) => {
    endText()
    if (plain(title) !== '') blocks.push({ kind: 'heading', text: plain(title), level })
  }
  const all = body.split('\n')
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    if (fence === '' && mark !== '') {
      endText()
      fence = mark
    } else if (fence !== '' && mark.startsWith(fence) && /^\s*[`~]+\s*$/.test(line)) {
      blocks.push({ kind: 'code', text: [...lines, line].join('\n') })
      lines = []
      fence = ''
      continue
    }
    const isFenced = fence !== '' || mark !== ''
    const [, hashes, title] = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line) ?? []
    const above = lines.at(-1) ?? ''
    const isUnderline = /^ {0,3}(=+|-+)[ \t]*$/.test(line) && /^ {0,3}[^\s>|#*+-]/.test(above) && (lines.at(-2) ?? '').trim() === ''
    if (!isFenced && hashes !== undefined) heading(title!, hashes.length)
    else if (!isFenced && isUnderline) {
      lines.pop()
      heading(above, line.includes('=') ? 1 : 2)
    } else if (!isFenced && /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/.test(line)) {
      endText()
      blocks.push({ kind: 'rule' })
    } else {
      const found = isFenced ? undefined : tableAt(all, i)
      if (found === undefined) lines.push(line)
      else {
        endText()
        blocks.push(found.table)
        i += found.length - 1
      }
    }
  }
  if (fence !== '') blocks.push({ kind: 'code', text: [...lines, fence].join('\n') })
  else endText()
  return blocks
}

export const wordsIn = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0

/** Those holding every word typed, with matches in the name itself first. */
export const matching = <T>(items: T[], filter: string, nameOf: (item: T) => string): T[] => {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return items
  const isIn = (text: string) => words.every(word => text.includes(word))
  const found = items.filter(item => isIn(nameOf(item).toLowerCase()))
  const isNamed = (item: T) => isIn(nameOf(item).toLowerCase().split('/').at(-1)!)
  return [...found.filter(isNamed), ...found.filter(item => !isNamed(item))]
}

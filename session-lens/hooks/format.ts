// Turns figures into the few cells the pane has for them.
import type { Limit } from '../types'

export const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return `${Math.round(ms / 1000)}s`
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const WINDOWS: Record<string, { name: string; ms: number }> = {
  five_hour: { name: '5h', ms: 5 * 3_600_000 },
  seven_day: { name: '7d', ms: 7 * 86_400_000 },
}

/** A limit with how long until it resets and, at this pace, until it runs out before then. */
export const paceOf = ({ kind, percent, resetsAt }: Limit, now: number) => {
  const { name, ms } = WINDOWS[kind] ?? { name: kind.replace(/_/g, ' '), ms: 0 }
  const left = resetsAt === undefined ? undefined : resetsAt - now
  const spent = left === undefined ? 0 : ms - left
  // Too early in a window, a pace says nothing.
  const full = spent > ms * 0.15 && percent > 0 ? ((100 - percent) * spent) / percent : Infinity
  return { name, percent, left, full: left !== undefined && full < left ? full : undefined }
}

const middleCut = (text: string, room: number) => {
  if (text.length <= room) return text
  const tail = Math.floor(room / 2)
  return `${text.slice(0, room - tail - 1)}…${text.slice(-tail)}`
}

/** An address without its scheme, its middle cut to fit. */
export const shortUrl = (url: string, room: number) =>
  middleCut(url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), room)

/** A path as its name, and as many of the nearest folders as `room` cells hold. */
export const splitPath = (path: string, root: string, room: number) => {
  const isInside = path.startsWith(`${root}/`)
  const parts = (isInside ? path.slice(root.length + 1) : path.replace(/^\/(Users|home)\/[^/]+/, '~')).split('/')
  const name = parts.pop()!
  const left = room - name.length - 2
  let folder = parts.join('/')
  while (folder.length > left && parts.length > 1) {
    parts.shift()
    folder = `…/${parts.join('/')}`
  }
  // One row whatever the length: the folder goes first, then the middle of the name.
  if (folder.length > left) folder = ''
  return { name: middleCut(name, room), folder }
}

/** `mcp__server__tool` as its tool, and the server as a note. */
export const splitTool = (tool: string) => {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? []
  return { name: name ?? tool, note: server }
}

export const tokens = (count: number) => (count < 1000 ? String(count) : `${Math.round(count / 1000)}k`)

/** Shares `width` cells out by size, so that the parts add up and none vanishes. */
export const shares = (sizes: number[], width: number) => {
  const total = sizes.reduce((sum, size) => sum + size, 0)
  const cells = sizes.map(size => (size === 0 ? 0 : Math.max(1, Math.round((size / total) * width))))
  const most = cells.indexOf(Math.max(...cells))
  return cells.map((cell, i) => (i === most ? cell + width - cells.reduce((sum, one) => sum + one, 0) : cell))
}

export const bar = (count: number, max: number, width = 8) => {
  const eighths = Math.max(1, Math.round((count / max) * width * 8))
  return ('█'.repeat(eighths >> 3) + ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'][eighths & 7]).padEnd(width)
}

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`

export const facts = (...all: (string | false | undefined)[]) => all.filter(Boolean).join(' · ')

export const times = (rows: { name: string; count: number }[]) => rows.map(one => `${one.name} ×${one.count}`).join(' · ')

// Feeds the pane: counts from the session log, the engine's figures, and Haiku's digest.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Digest, Git, View } from '../types'
import { parseDigest, promptFor, SCHEMA, SYSTEM } from './digest'
import { addRow, newTally, statsOf } from './tally'

// `$` is followed across files only into function declarations, hence no arrow functions here.
const CHUNK = 2 * 1024 * 1024
const LOOK_MS = 30_000
const GIT_MS = 10_000
const EMPTY: View = { stats: null, figures: null, digest: null, phase: 'idle' }
const view = atom({ plugin: 'session-lens', key: 'view' } as const, EMPTY, { shape: 'view-7' })

/** What the pane draws; read while drawing, it redraws the pane at each change. */
export function readView($: EngineInterface): Promise<View> {
  return read($, view)
}

let log = ''
let lookedAt = 0
let bornAt: number | undefined
let git: Git | null = null
let gitAt = 0
let tally = newTally()
let offsets = new Map<string, number>()
let scanning: Promise<void> | undefined
let isDigesting = false

/** When this process began: background work older than that died with an earlier one. */
async function processStart($: EngineInterface, now: number) {
  const { CLAUDE_PID: pid } = await $.process.hookEnv()
  const { exitCode, stdout } = await $.process.run(['ps', '-o', 'etime=', '-p', pid ?? ''])
  if (exitCode !== 0) return 0
  const [seconds = 0, minutes = 0, hours = 0, days = 0] = stdout.trim().split(/[:-]/).reverse().map(Number)
  return now - (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
}

async function gitState($: EngineInterface): Promise<Git | null> {
  const root = await $.session.root()
  const { exitCode, stdout } = await $.process.run(['git', '--no-optional-locks', '-C', root, 'status', '--porcelain', '--branch'])
  if (exitCode !== 0) return null
  const [head = '', ...dirty] = stdout.trimEnd().split('\n')
  return { branch: head.replace(/^## (No commits yet on )?/, '').replace(/\.\.\..*/, ''), count: dirty.length, dirty: dirty.slice(0, 8) }
}

/** Reads whatever the main log and its subagents' logs gained since last time. */
async function scan($: EngineInterface) {
  const { transcriptPath } = await $.session.info()
  if (transcriptPath === '') return
  if (transcriptPath !== log) {
    // First look, or /clear and /resume moved the session to another log.
    if (log !== '') await update($, view, () => EMPTY)
    log = transcriptPath
    tally = newTally()
    offsets = new Map()
  }
  const agents = `${log.replace(/\.jsonl$/, '')}/subagents`
  const entries = await $.fs.list(agents).catch(() => [])
  const files = [log, ...entries.filter(one => one.name.endsWith('.jsonl')).map(one => `${agents}/${one.name}`)]
  let hasNew = (await read($, view)).stats === null

  for (const file of files) {
    const size = await $.fs.stat(file).then(stat => stat.size, () => 0)
    let offset = offsets.get(file) ?? 0
    if (size < offset) {
      log = '' // rewritten shorter: count it afresh at the next look
      return
    }
    while (offset < size) {
      const text = await $.fs.read(file, { offset, length: CHUNK })
      const end = text.lastIndexOf('\n') + 1
      if (end === 0 && size - offset < CHUNK) break // a row still being written
      for (const line of text.slice(0, end).split('\n')) {
        try {
          addRow(tally, JSON.parse(line), file === log)
        } catch {
          // blank, malformed, or the tail of a row longer than a chunk
        }
      }
      offset += end === 0 ? CHUNK : new TextEncoder().encode(text.slice(0, end)).length
      hasNew = true
    }
    offsets.set(file, offset)
  }
  const now = await $.clock.now()
  if (!hasNew && now - lookedAt < LOOK_MS) return
  lookedAt = now
  bornAt ??= await processStart($, now).catch(() => 0)
  const all = statsOf(tally)
  const stats = { ...all, running: all.running.filter(task => task.at >= bornAt!) }
  if (now - gitAt >= GIT_MS) {
    gitAt = now
    git = await gitState($).catch(() => null)
  }
  const { startedAt, context, cost, rateLimits, promptCache } = await $.session.usage()
  const limits = rateLimits
    .map(one => ({ kind: one.kind, percent: one.percentUsed, resetsAt: one.resetsAt === undefined ? undefined : Date.parse(one.resetsAt) }))
    .filter(one => one.resetsAt === undefined || one.resetsAt > now)
  const cache = promptCache?.expiresAt === undefined ? undefined : { expiresAt: promptCache.expiresAt, tokens: promptCache.recacheTokens }
  const figures = { ms: now - startedAt, usd: cost?.usd, percent: context.percent, at: now, git, limits, cache }
  await update($, view, (was): View => ({ ...was, stats, figures }))
}

/** Looks at the log, joining a look already under way. */
export function refresh($: EngineInterface): Promise<void> {
  scanning ??= scan($).finally(() => (scanning = undefined))
  return scanning
}

/** Has Haiku fold the unread part of the log into the digest. */
export async function digest($: EngineInterface) {
  await refresh($)
  if (isDigesting || tally.unread.length === 0) return
  isDigesting = true
  const from = tally
  const lines = from.unread
  from.unread = []
  let next: Digest | null = null
  try {
    await update($, view, (now): View => ({ ...now, phase: 'reading' }))
    const { digest: previous } = await read($, view)
    const prompt = await $.session.redact(promptFor(previous, statsOf(from).hosts.map(one => one.name), lines))
    const reply = await $.model.complete({
      model: 'haiku', system: SYSTEM, prompt, schema: SCHEMA, maxTokens: 2000, timeoutMs: 60_000,
    })
    next = reply.isAnswered ? parseDigest(reply.text) : null
  } finally {
    // However it failed, the lines wait for the next try.
    if (next === null) from.unread = [...lines, ...from.unread]
    isDigesting = false
    if (from === tally) {
      await update($, view, (now): View => ({ ...now, digest: next ?? now.digest, phase: next === null ? 'failed' : 'idle' }))
    }
  }
}

// Feeds the pane: counts from the session log, the engine's figures, and Haiku's digest.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Agent, Digest, Git, Stats, View } from '../types'
import { parseDigest, promptFor, SCHEMA, SYSTEM } from './digest'
import { addRow, newTally, statsOf, workOf } from './tally'
import type { Row, Tally } from './tally'

// `$` is followed across files only into function declarations, hence no arrow functions here.
const CHUNK = 2 * 1024 * 1024
const LOOK_MS = 30_000
const GIT_MS = 10_000
const COMMITS = 10
const EMPTY: View = { scope: 'all', agents: [], stats: null, figures: null, digest: null, phase: 'idle', model: 'haiku' }
const view = atom({ plugin: 'session-lens', key: 'view' } as const, EMPTY, { shape: 'view-8' })

/** What the pane draws; read while drawing, it redraws the pane at each change. */
export function readView($: EngineInterface): Promise<View> {
  return read($, view)
}

let log = ''
let lookedAt = 0
let bornAt: number | undefined
let git: Git | null = null
let gitAt = 0
/** Everyone's counts, and each agent's own: 'main', or a subagent's id. */
let tally = newTally()
let tallies = new Map<string, Tally>()
let spawned = new Map<string, { type: string; what: string }>()
/** Agents seen to fail or be stopped; the engine forgets them in time. */
const broken = new Set<string>()
let runningBefore = 0
let offsets = new Map<string, number>()
let scanning: Promise<void> | undefined
let isDigesting = false
/** Whether a turn ended while a digest was being written, so that one more is due. */
let isBehind = false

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
  const [status, history] = await Promise.all([
    $.process.run(['git', '--no-optional-locks', '-C', root, 'status', '--porcelain', '--branch']),
    $.process.run(['git', '-C', root, 'log', `-${COMMITS}`, '--format=%h%x09%ct%x09%s']),
  ])
  if (status.exitCode !== 0) return null
  const [head = '', ...dirty] = status.stdout.trimEnd().split('\n')
  const commits = history.stdout.split('\n').filter(Boolean).map(line => {
    const [hash = '', seconds, ...subject] = line.split('\t')
    return { hash, at: Number(seconds) * 1000, subject: subject.join(' ') }
  })
  return { branch: head.replace(/^## (No commits yet on )?/, '').replace(/\.\.\..*/, ''), count: dirty.length, dirty: dirty.slice(0, 8), commits }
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
    tallies = new Map()
    spawned = new Map()
    offsets = new Map()
  }
  const folder = `${log.replace(/\.jsonl$/, '')}/subagents`
  const entries = await $.fs.list(folder).catch(() => [])
  let hasNew = (await read($, view)).stats === null
  for (const { name } of [{ name: '' }, ...entries.filter(one => one.name.endsWith('.jsonl'))]) {
    const id = name.replace(/^agent-|\.jsonl$/g, '') || 'main'
    const path = id === 'main' ? log : `${folder}/${name}`
    const own = tallies.get(id) ?? newTally()
    tallies.set(id, own)
    const got = await readRows($, path, row => {
      addRow(tally, row, id === 'main')
      addRow(own, row)
      own.unread = [] // Haiku reads the count of everything
    })
    if (got === 'shrunk') {
      log = '' // rewritten shorter: count it afresh at the next look
      return
    }
    hasNew ||= got === 'grown'
    if (id !== 'main' && !spawned.has(id)) spawned.set(id, await metaOf($, path))
  }

  const now = await $.clock.now()
  const listed = new Map((await $.agent.list()).map(one => [one.id, one.taskStatus]))
  const agents = [...spawned].map(([id, { type, what }]): Agent => {
    const own = tallies.get(id)!
    const status = listed.get(id)
    if (status === 'failed' || status === 'killed') broken.add(id)
    else if (status !== undefined) broken.delete(id) // resumed
    return {
      id, type, what, ...workOf(own), began: own.began ?? now, at: own.last?.at ?? now,
      status: status !== undefined && /^(pending|running|paused)$/.test(status) ? 'running' : broken.has(id) ? 'failed' : 'done',
    }
  })
  const running = agents.filter(one => one.status === 'running').length
  if (!hasNew && running === runningBefore && now - lookedAt < LOOK_MS) return
  runningBefore = running
  lookedAt = now
  bornAt ??= await processStart($, now).catch(() => 0)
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
  await update($, view, (was): View => ({ ...was, stats: statsFor(was.scope), agents, figures }))
}

/** Hands on the rows a log gained since last time. */
async function readRows($: EngineInterface, path: string, add: (row: Row) => void): Promise<'grown' | 'same' | 'shrunk'> {
  const size = await $.fs.stat(path).then(stat => stat.size, () => 0)
  const start = offsets.get(path) ?? 0
  if (size < start) return 'shrunk'
  let offset = start
  while (offset < size) {
    const text = await $.fs.read(path, { offset, length: CHUNK })
    const end = text.lastIndexOf('\n') + 1
    if (end === 0 && size - offset < CHUNK) break // a row still being written
    for (const line of text.slice(0, end).split('\n')) {
      try {
        add(JSON.parse(line))
      } catch {
        // blank, malformed, or the tail of a row longer than a chunk
      }
    }
    offset += end === 0 ? CHUNK : new TextEncoder().encode(text.slice(0, end)).length
    offsets.set(path, offset)
  }
  return offset > start ? 'grown' : 'same'
}

/** What an agent was spawned as, from the file beside its log. */
async function metaOf($: EngineInterface, path: string) {
  const meta = await $.fs.read(path.replace(/\.jsonl$/, '.meta.json')).then(JSON.parse).catch(() => ({}))
  return { type: String(meta.agentType ?? 'agent'), what: String(meta.description ?? '') }
}

/** The counts of one scope; everyone's time adds up, though agents work side by side. */
const statsFor = (scope: string): Stats => {
  const stats = statsOf(tallies.get(scope) ?? tally)
  const all = [...tallies.values()]
  const time = tallies.has(scope) ? stats.time : {
    thinking: all.reduce((sum, one) => sum + one.time.thinking, 0),
    tools: all.reduce((sum, one) => sum + one.time.tools, 0),
  }
  return { ...stats, time, running: stats.running.filter(task => task.at >= (bornAt ?? 0)) }
}

/** Turns the pane to everyone's counts, the main agent's, or one agent's. */
export async function setScope($: EngineInterface, scope: string) {
  await update($, view, (was): View => ({ ...was, scope, stats: statsFor(scope) }))
}

/** Looks at the log, joining a look already under way. */
export function refresh($: EngineInterface): Promise<void> {
  scanning ??= scan($).finally(() => (scanning = undefined))
  return scanning
}

/** Has Haiku fold the unread part of the log into the digest. */
export async function digest($: EngineInterface) {
  await refresh($)
  isBehind = isDigesting
  if (isDigesting || tally.unread.length === 0) return
  isDigesting = true
  const from = tally
  const lines = from.unread
  from.unread = []
  let next: Digest | null = null
  try {
    const model = (await $.env.get('SL_MODEL'))?.trim() || 'haiku'
    await update($, view, (now): View => ({ ...now, phase: 'reading', model }))
    const { digest: previous } = await read($, view)
    const prompt = await $.session.redact(promptFor(previous, statsOf(from).hosts.map(one => one.name), lines))
    const reply = await $.model.complete({
      model, system: SYSTEM, prompt, schema: SCHEMA, maxTokens: 2000, timeoutMs: 60_000,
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
  if (isBehind) await digest($)
}

/** Opens a file for the person: pictures and PDFs in their viewer, all else as text, so that a script is never run. */
export async function openFile($: EngineInterface, path: string) {
  const { stdout } = await $.process.run(['uname'])
  const isViewed = /\.(png|jpe?g|gif|webp|heic|pdf)$/i.test(path)
  const opener = stdout.trim() !== 'Darwin' ? ['xdg-open'] : isViewed ? ['open'] : ['open', '-t']
  const full = path.replace(/^~(?=\/)/, (await $.env.get('HOME')) ?? '~')
  const isOpened = await $.process.run([...opener, full]).then(done => done.exitCode === 0, () => false)
  if (!isOpened) $.ui.toast(`Could not open ${path}`)
}

// Folds session log rows into exact counts, and a condensed script for Haiku.
import type { FileCount, Risk, SlowCall, Stats, Task, TestRun, Time, ToolCount, Turn } from '../types'
import { mainCommand, readShell, urlHosts, urlsIn } from './shell'

type Block = {
  type: string
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}
export type Row = {
  type?: string
  subtype?: string
  content?: unknown
  isMeta?: boolean
  cwd?: string
  timestamp?: string
  /** On the row that carries a skill's text; a typed /skill has no tool use behind it. */
  invokedSkill?: { name?: string }
  sourceToolUseID?: string
  toolUseResult?: unknown
  isCompactSummary?: boolean
  origin?: { kind?: string }
  message?: { id?: string; model?: string; usage?: { output_tokens?: number; output_tokens_details?: { thinking_tokens?: number } }; content?: string | Block[] }
}

type Call = { brief: string; name: string; main: string; what: string; subject: string; at: number; test?: string }

export type Tally = {
  calls: Map<string, Call>
  failed: number
  denied: number
  added: number
  removed: number
  tools: Map<string, ToolCount>
  errors: Map<string, number>
  skills: Map<string, number>
  slow: SlowCall[]
  time: Time
  began: number | undefined
  /** When the conversation last moved, and whether that ended Claude's turn. */
  last: { at: number; isIdle: boolean } | undefined
  hogs: Map<string, number>
  running: Map<string, Task>
  risks: (Risk & { id: string })[]
  tests: TestRun | null
  testedAt: number
  commits: number
  turns: Turn[]
  /** Work in all, whether or not a prompt of the person's set it off. */
  worked: { ms: number; tokens: number }
  /** The reply being counted: its rows repeat one usage. */
  reply: { id: string; tokens: number; thinking: number }
  urls: Map<string, number>
  streaks: Map<string, number>
  hosts: Map<string, number>
  commands: Map<string, number>
  files: Map<string, FileCount>
  failures: string[]
  said: string
  /** Condensed lines Haiku has not read yet. */
  unread: string[]
}

export const newTally = (): Tally => ({
  calls: new Map(),
  failed: 0,
  denied: 0,
  added: 0,
  removed: 0,
  tools: new Map(),
  errors: new Map(),
  skills: new Map(),
  slow: [],
  time: { thinking: 0, tools: 0 },
  began: undefined,
  last: undefined,
  hogs: new Map(),
  running: new Map(),
  risks: [],
  tests: null,
  testedAt: 0,
  commits: 0,
  turns: [],
  worked: { ms: 0, tokens: 0 },
  reply: { id: '', tokens: 0, thinking: 0 },
  urls: new Map(),
  streaks: new Map(),
  hosts: new Map(),
  commands: new Map(),
  files: new Map(),
  failures: [],
  said: '',
  unread: [],
})

const READS = new Set(['Read'])
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
/** The harness's own words for a call that was never let run; a script's "permission denied" is an error. */
const DENIED = /^(Permission (for this|to use)|The user doesn't want|Claude requested permissions|\[Request interrupted)/

/** Sorts an error into a kind, most telling first. */
const KINDS: [RegExp, string][] = [
  [/command not found|Exit code 127/i, 'command not found'],
  [/timed? ?out/i, 'timed out'],
  [/InputValidationError/, 'invalid tool input'],
  [/String to replace not found|has not been read|modified since/i, 'edit out of step'],
  [/no such file|ENOENT|does not exist/i, 'file not found'],
  [/permission denied|EACCES/i, 'permission denied'],
]
const kindOf = (text: string) =>
  KINDS.find(([pattern]) => pattern.test(text))?.[1] ?? /^Exit code \d+/.exec(text)?.[0].toLowerCase() ?? 'other'

/** Their time is a person's or another agent's, not the tool's. */
const UNTIMED = new Set(['AskUserQuestion', 'ExitPlanMode', 'Agent', 'Task'])

/** Characters to a token, roughly. */
const CHARS = 4
const IMAGE_CHARS = 6000

const squash = (text: string, max: number) => {
  const line = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  // Errors tend to say why at the end, so keep both ends.
  return `${line.slice(0, max * 0.6)} … ${line.slice(-max * 0.4)}`
}

const bump = (counts: Map<string, number>, names: Iterable<string>) => {
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
}

const touch = (tally: Tally, path: string, kind: 'reads' | 'writes') => {
  const file = tally.files.get(path) ?? { path, reads: 0, writes: 0 }
  tally.files.set(path, { ...file, [kind]: file[kind] + 1 })
}

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => (part as Block).text ?? '').join('\n')
      : ''

const weigh = (tally: Tally, subject: string, chars: number) =>
  tally.hogs.set(subject, (tally.hogs.get(subject) ?? 0) + chars / CHARS)

const sizeOf = (content: unknown) =>
  textOf(content).length +
  (Array.isArray(content) ? content.filter(part => (part as Block).type === 'image').length * IMAGE_CHARS : 0)

/** Notes a URL, the latest last; `uses` is 0 for one merely found. */
const addUrls = (tally: Tally, urls: Iterable<string>, uses: number) => {
  for (const url of urls) {
    const before = tally.urls.get(url) ?? 0
    if (uses > 0) tally.urls.delete(url)
    tally.urls.set(url, before + uses)
  }
}

type Searched = { results?: (string | { content?: { url?: string }[] })[] }

const addFound = (tally: Tally, result: unknown) => {
  const { results } = (result ?? {}) as Searched
  if (!Array.isArray(results)) return
  for (const one of results) {
    if (typeof one !== 'object' || !Array.isArray(one?.content)) continue
    addUrls(tally, one.content.flatMap(hit => urlsIn(hit.url ?? '')), 0)
  }
}

const addEdit = (tally: Tally, paths: string[]) => {
  if (tally.tests !== null && paths.some(path => !/\.md$|^\/(private\/)?tmp\//.test(path))) {
    tally.tests = { ...tally.tests, editsSince: tally.tests.editsSince + 1 }
  }
}

const addWork = (tally: Tally, work: Partial<Turn>) => {
  tally.worked.ms += work.ms ?? 0
  tally.worked.tokens += work.tokens ?? 0
  const turn = tally.turns.at(-1)
  if (turn === undefined) return
  turn.ms += work.ms ?? 0
  turn.calls += work.calls ?? 0
  turn.tokens += work.tokens ?? 0
}

/** Opens a turn at a prompt the person typed, whether words or a /command. */
const addPrompt = (tally: Tally, row: Row, blocks: Block[]) => {
  if (row.type !== 'user' || row.isCompactSummary || (row.origin?.kind ?? 'human') !== 'human') return
  const text = blocks.filter(block => block.type === 'text').map(block => block.text ?? '').join(' ').trim()
  const command = /<command-name>(.*?)<\/command-name>/.exec(text)?.[1]
  if (text === '' || (command === undefined && /^(<|\[Request interrupted)/.test(text))) return
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''
  tally.turns.push({ prompt: squash(command === undefined ? text : `${command} ${args}`, 100), ms: 0, calls: 0, tokens: 0 })
  tally.streaks.clear()
}

/** Models whose earlier thinking is dropped from the context; later ones keep it. */
const FORGETS = /claude-3|haiku-4|sonnet-4-(20|[05]\b)|opus-4-(20|[01]\b)/

const addTokens = (tally: Tally, row: Row) => {
  const { id, usage, model = '' } = row.message ?? {}
  if (id === undefined || usage?.output_tokens === undefined) return
  const counted = id === tally.reply.id ? tally.reply : { tokens: 0, thinking: 0 }
  const thinking = usage.output_tokens_details?.thinking_tokens ?? 0
  addWork(tally, { tokens: usage.output_tokens - counted.tokens })
  if (thinking > counted.thinking && !FORGETS.test(model)) weigh(tally, 'thinking', (thinking - counted.thinking) * CHARS)
  tally.reply = { id, tokens: usage.output_tokens, thinking }
}

const addCall = (tally: Tally, block: Block, cwd: string, at: number, isMain: boolean) => {
  const { id = '', name = '', input = {} } = block
  if (tally.calls.has(id)) return
  const json = JSON.stringify(input)
  const path = input.file_path ?? input.notebook_path
  const script = name === 'Bash' && typeof input.command === 'string' ? input.command : undefined
  const brief = `${name}: ${squash(script ?? (typeof path === 'string' ? path : json), 200)}`
  const use = script === undefined ? undefined : readShell(script, cwd)
  const main = script === undefined ? undefined : mainCommand(script)
  const what = squash(main?.rest ?? String(path ?? input.url ?? input.query ?? input.skill ?? json), 80)
  const subject = main?.name ?? (typeof path === 'string' ? path.split('/').at(-1)! : name.replace(/^mcp__.+?__/, ''))
  if (isMain) weigh(tally, subject, json.length)
  tally.calls.set(id, { brief, name, main: main?.name ?? name, what, subject, at, test: use?.test })
  const tool = tally.tools.get(name) ?? { name, count: 0, failed: 0 }
  tally.tools.set(name, { ...tool, count: tool.count + 1 })
  if (name === 'Skill' && typeof input.skill === 'string') bump(tally.skills, [input.skill])
  tally.unread.push(brief)
  if (isMain) addWork(tally, { calls: 1 })

  // A subagent's last word, when it reports by tool.
  if (name === 'SubagentHandback' && typeof input.message === 'string') tally.said = squash(input.message.replace(/\*\*|^#+ /gm, ''), 400)
  if (name === 'TaskStop') tally.running.delete(String(input.task_id ?? input.shell_id))
  if (use !== undefined) {
    tally.risks.push(...use.risks.map(risk => ({ ...risk, id })))
    tally.commits += use.commits
    if (use.test !== undefined && !(at < tally.testedAt)) { // logs are read one after another, not in order of time
      tally.tests = { what: use.test, isFailed: false, editsSince: 0 }
      tally.testedAt = at || 0
    }
    addEdit(tally, use.writes)
    addUrls(tally, new Set(use.urls), 1)
    bump(tally.commands, use.commands)
    bump(tally.hosts, new Set(use.hosts))
    for (const one of new Set(use.reads)) touch(tally, one, 'reads')
    for (const one of new Set(use.writes)) touch(tally, one, 'writes')
  } else if (typeof path === 'string') {
    if (READS.has(name)) touch(tally, path, 'reads')
    if (WRITES.has(name)) {
      touch(tally, path, 'writes')
      addEdit(tally, [path])
    }
  } else if (name === 'WebFetch' || name.startsWith('mcp__')) {
    bump(tally.hosts, new Set(urlHosts(json)))
    addUrls(tally, new Set(Object.values(input).flatMap(value => urlsIn(typeof value === 'string' ? value : JSON.stringify(value) ?? ''))), 1)
  }
}

const addFailure = (tally: Tally, block: Block) => {
  const made = tally.calls.get(block.tool_use_id ?? '')
  const call = made?.brief ?? 'Tool'
  const text = squash(textOf(block.content), 500)
  const isDenied = DENIED.test(text)
  tally[isDenied ? 'denied' : 'failed']++
  tally.unread.push(`${isDenied ? 'DENIED' : 'ERROR'} from [${call.slice(0, 80)}]: ${text}`)
  if (isDenied) {
    tally.risks = tally.risks.filter(risk => risk.id !== block.tool_use_id) // it never ran
    return
  }
  if (made?.test !== undefined && tally.tests?.what === made.test) tally.tests = { ...tally.tests, isFailed: true }
  bump(tally.errors, [kindOf(text)])
  if (made !== undefined) bump(tally.streaks, [made.subject])
  const tool = tally.tools.get(made?.name ?? '')
  if (tool !== undefined) tally.tools.set(tool.name, { ...tool, failed: tool.failed + 1 })
  tally.failures = [...tally.failures, text.slice(0, 160)].slice(-5)
}

const addSlow = (tally: Tally, call: SlowCall) => {
  if (call.ms >= 10_000) tally.slow = [...tally.slow, call].sort((a, b) => b.ms - a.ms).slice(0, 3)
}

const addTiming = (tally: Tally, block: Block, at: number) => {
  const call = tally.calls.get(block.tool_use_id ?? '')
  if (call !== undefined && !UNTIMED.has(call.name)) addSlow(tally, { name: call.main, what: call.what, ms: at - call.at })
}

/** Rows of the person's that Claude does not answer: local commands, and Esc. */
const UNANSWERED = /^\s*(<(local-command|command-name|command-message|bash-)|\[Request interrupted)/

/** Gives the time since the last row to the model or its tools, whichever this row shows was busy. */
const addTime = (tally: Tally, row: Row, blocks: Block[], at: number) => {
  const { last } = tally
  if (Number.isNaN(at) || (last !== undefined && at < last.at)) return
  tally.began ??= at
  const result = blocks.find(block => block.type === 'tool_result')
  const waited = tally.calls.get(result?.tool_use_id ?? '')?.name ?? ''
  const isIdle = waited === 'SubagentHandback' || (row.type === 'assistant' ? !blocks.some(block => block.type === 'tool_use') : UNANSWERED.test(textOf(blocks)))
  tally.last = { at, isIdle }
  if (last === undefined) return
  if (/^(AskUserQuestion|ExitPlanMode)$/.test(waited)) return
  if (row.type !== 'assistant' && result === undefined && last.isIdle) return
  const ms = at - last.at
  addWork(tally, { ms })
  // An agent's work is counted in its own log.
  if (!UNTIMED.has(waited)) tally.time[result === undefined ? 'thinking' : 'tools'] += ms
}

/** Background commands: begun by a call's result, ended by a notification. */
const addTasks = (tally: Tally, row: Row, blocks: Block[]) => {
  const { backgroundTaskId: id } = (row.toolUseResult ?? {}) as Record<string, unknown>
  const call = tally.calls.get(blocks.find(block => block.type === 'tool_result')?.tool_use_id ?? '')
  if (typeof id === 'string' && call !== undefined) tally.running.set(id, { name: call.main, what: call.what, at: call.at })
}
const endTasks = (tally: Tally, row: Row) => {
  if (tally.running.size === 0 || row.toolUseResult !== undefined) return
  const text = JSON.stringify(row)
  for (const [, id = ''] of text.matchAll(/<task-id>([\w-]+)<\/task-id>/g)) {
    const task = tally.running.get(id)
    // One that was stopped, such as a server, ran as long as it was let.
    if (task !== undefined && /<status>(completed|failed)</.test(text)) {
      addSlow(tally, { name: task.name, what: task.what, ms: Date.parse(row.timestamp ?? '') - task.at })
    }
    tally.running.delete(id)
  }
}

type Edited = { type?: string; content?: string; structuredPatch?: { lines?: string[] }[] }

const addLines = (tally: Tally, result: unknown) => {
  const { type, content, structuredPatch } = (result ?? {}) as Edited
  if (!Array.isArray(structuredPatch)) return
  if (type === 'create') tally.added += content?.replace(/\n$/, '').split('\n').length ?? 0
  for (const line of structuredPatch.flatMap(hunk => hunk.lines ?? [])) {
    if (line.startsWith('+')) tally.added++
    else if (line.startsWith('-')) tally.removed++
  }
}

/** Adds one row; `isMain` is false for a subagent's row in the count of everything, where time, turns and context are the main agent's. */
export const addRow = (tally: Tally, row: Row, isMain = true) => {
  if (row.type === 'user' || row.type === 'queue-operation' || row.type === 'attachment') endTasks(tally, row)
  if (isMain && row.subtype === 'compact_boundary') tally.hogs.clear()
  if (isMain && row.invokedSkill?.name !== undefined) weigh(tally, row.invokedSkill.name, sizeOf(row.message?.content))
  if (row.invokedSkill?.name !== undefined && row.sourceToolUseID === undefined) bump(tally.skills, [row.invokedSkill.name])
  if (row.type !== 'user' && row.type !== 'assistant') return
  const content = row.message?.content
  const at = Date.parse(row.timestamp ?? '')
  const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])
  if (isMain) addTime(tally, row, blocks, at) // a notification, though meta, ends an absence too
  if (row.isMeta) return
  addLines(tally, row.toolUseResult)
  if (isMain) {
    addPrompt(tally, row, blocks)
    addTokens(tally, row)
  }
  addFound(tally, row.toolUseResult)
  addTasks(tally, row, blocks)
  for (const block of blocks) {
    if (block.type === 'tool_use') addCall(tally, block, row.cwd ?? '', at, isMain)
    else if (block.type === 'tool_result') {
      if ((row.toolUseResult as { backgroundTaskId?: string } | undefined)?.backgroundTaskId === undefined) addTiming(tally, block, at)
      const call = tally.calls.get(block.tool_use_id ?? '')
      if (isMain && call !== undefined) weigh(tally, call.subject, sizeOf(block.content))
      if (block.is_error) addFailure(tally, block)
      else if (call !== undefined) tally.streaks.delete(call.subject)
    } else if (block.type === 'text') {
      if (isMain) weigh(tally, row.type === 'user' ? 'prompts' : 'replies', block.text?.length ?? 0)
      const text = squash(block.text ?? '', 400)
      if (text !== '' && isMain && row.type === 'assistant') tally.said = text
      if (text !== '') tally.unread.push(`${row.type === 'user' ? 'USER' : 'CLAUDE'}: ${text}`)
    }
  }
}

const top = (counts: Map<string, number>, max: number) =>
  [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, max)

/** The latest opened, then the latest only found. */
const latestUrls = (tally: Tally) => {
  const all = [...tally.urls].map(([url, uses]) => ({ url, uses })).reverse()
  const used = all.filter(one => one.uses > 0)
  const found = all.filter(one => one.uses === 0)
  return { urls: [...used.slice(0, 15), ...found.slice(0, 10)], urlsUsed: used.length, urlsFound: found.length }
}

/** A subagent's own figures, for its row. */
export const workOf = (tally: Tally) => ({
  calls: tally.calls.size,
  failed: tally.failed,
  ...tally.worked,
})

/** A prompt that set nothing off (/clear, /model) is no turn. */
const realTurns = (tally: Tally) => tally.turns.filter(turn => turn.calls + turn.tokens > 0)

export const statsOf = (tally: Tally): Stats => ({
  calls: tally.calls.size,
  failed: tally.failed,
  denied: tally.denied,
  added: tally.added,
  removed: tally.removed,
  tools: [...tally.tools.values()].sort((a, b) => b.count - a.count).slice(0, 6),
  errors: top(tally.errors, 4),
  skills: top(tally.skills, 5),
  slow: tally.slow,
  time: { ...tally.time },
  hogs: top(tally.hogs, 8).map(one => ({ ...one, count: Math.round(one.count) })),
  running: [...tally.running.values()].sort((a, b) => a.at - b.at),
  risks: tally.risks.slice(-8).reverse().map(({ name, command }) => ({ name, command: command.slice(0, 80) })),
  riskCount: tally.risks.length,
  tests: tally.tests,
  commits: tally.commits,
  turns: realTurns(tally).slice(-8).reverse().map(turn => ({ ...turn })),
  turnCount: realTurns(tally).length,
  ...latestUrls(tally),
  loops: top(tally.streaks, 3).filter(one => one.count >= 3),
  hosts: top(tally.hosts, 12),
  commands: top(tally.commands, 15),
  files: [...tally.files.values()].sort((a, b) => b.reads + b.writes - a.reads - a.writes).slice(0, 15),
  failures: tally.failures,
  said: tally.said,
})

export type Count = { name: string; count: number }
export type FileCount = { path: string; reads: number; writes: number }
export type ToolCount = Count & { failed: number }
export type SlowCall = { name: string; what: string; ms: number }
/** Milliseconds the model and its tools were busy; waits for a person or an agent are left out. */
export type Time = { thinking: number; tools: number }
export type Task = { name: string; what: string; at: number }
export type Risk = { name: string; command: string }
export type TestRun = { what: string; isFailed: boolean; editsSince: number }
/** One prompt of the person's, and the work it set off. */
export type Turn = { prompt: string; ms: number; calls: number; tokens: number }
/** `uses` is 0 for one that only turned up in a web search. */
export type Url = { url: string; uses: number }

/** Counted from the log by script. */
export type Stats = {
  calls: number
  failed: number
  denied: number
  added: number
  removed: number
  tools: ToolCount[]
  errors: Count[]
  skills: Count[]
  slow: SlowCall[]
  time: Time
  /** Rough tokens each subject has put in the context since the last compaction. */
  hogs: Count[]
  running: Task[]
  risks: Risk[]
  riskCount: number
  tests: TestRun | null
  commits: number
  turns: Turn[]
  turnCount: number
  urls: Url[]
  urlsUsed: number
  urlsFound: number
  /** Subjects that have failed several times running, with no success since. */
  loops: Count[]
  hosts: Count[]
  commands: Count[]
  files: FileCount[]
  /** The last few errors, as they read. */
  failures: string[]
  /** The last thing the model said. */
  said: string
}

/** A subagent, as a row that opens to its own counts. */
export type Agent = {
  id: string
  type: string
  what: string
  status: 'running' | 'done' | 'failed'
  /** When it began, and when its log last grew. */
  began: number
  at: number
  ms: number
  calls: number
  failed: number
  tokens: number
}

export type Problem = { title: string; detail: string; status: 'fixed' | 'open' }

/** Written by Haiku from a condensed log. */
export type Digest = {
  title: string
  summary: string
  problems: Problem[]
  hosts: { host: string; note: string }[]
}

export type Tab = 'Problems' | 'URLs' | 'Hosts' | 'Files' | 'Commands' | 'Agents'

/** The engine's own figures, as of the last look. */
export type Figures = { ms: number; usd?: number; percent?: number; at: number; git: Git | null; limits: Limit[]; cache?: Cache }
export type Limit = { kind: string; percent: number; resetsAt?: number }
export type Cache = { expiresAt: number; tokens?: number }
export type Commit = { hash: string; at: number; subject: string }
/** `dirty` holds the first few of `count` changed files; `commits` the latest, newest first. */
export type Git = { branch: string; count: number; dirty: string[]; commits: Commit[] }

export type View = {
  /** Whose counts `stats` holds: everyone's, the main agent's, or those of the agent with this id. */
  scope: 'all' | 'main' | (string & {})
  agents: Agent[]
  figures: Figures | null
  stats: Stats | null
  digest: Digest | null
  phase: 'idle' | 'reading' | 'failed'
  /** Which model writes the digest. */
  model: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-lens': { view: Shaped<View>; expanded: string; tab: Tab; every: boolean }
  }
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Agent, Tab } from '../types'
import { digest, openFile, readView, refresh, setScope } from './feed'
import { bar, duration, facts, paceOf, plural, shares, shortUrl, splitPath, splitTool, times, tokens } from './format'

const PANE = 'session-lens'
/** The markdown pane, which gives way to this one and the reverse. */
const OTHER = 'md-lens'
const POLL_MS = 3000
/** The glance line that is open, or none. */
const expanded = atom({ plugin: 'session-lens', key: 'expanded' } as const, '')
const TABS: readonly Tab[] = ['Problems', 'URLs', 'Hosts', 'Files', 'Commands', 'Agents']
const tab = atom({ plugin: 'session-lens', key: 'tab' } as const, 'Problems')
/** Whether the Agents tab lists every finished agent, or the latest. */
const every = atom({ plugin: 'session-lens', key: 'every' } as const, false)
const FINISHED = 8

/** Running agents as they began, then failures, then the rest, latest first. */
const inOrder = (agents: Agent[]) => {
  const rank = { running: 0, failed: 1, done: 2 }
  return [...agents].sort((a, b) =>
    rank[a.status] - rank[b.status] || (a.status === 'running' ? a.began - b.began : b.at - a.at))
}
const STATUS = {
  running: { mark: '●', color: 'success' },
  failed: { mark: '✗', color: 'error' },
  done: { mark: '✓', color: undefined },
} as const

let timer: { cancel: () => void } | undefined

const report = ($: EngineInterface) => (error: unknown) => $.ui.log(`session-lens: ${error}`, { to: 'debug' })

const watch = ($: EngineInterface) => {
  timer ??= $.clock.every(POLL_MS, () => refresh($).catch(report($)))
  void digest($).catch(report($))
}
const unwatch = () => {
  timer?.cancel()
  timer = undefined
}

const toggle = async ($: EngineInterface) => {
  const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
  if (isOpen) return $.ui.close({ id: PANE })
  const opened = $.ui.open({ id: PANE, title: 'Session lens', columns: 52 })
  watch($)
  await opened
}

/** Shows a tab, and keeps the choice for later sessions. */
const pick = async ($: EngineInterface, name: Tab) => {
  await update($, tab, () => name)
  await $.store.set('tab', name)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'lens', description: 'Toggle the session summary pane (ctrl+p)' })
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) watch($) // open across a reload
    const kept = await $.store.get('tab').catch(() => undefined)
    const last = TABS.find(name => name === kept)
    if (last !== undefined) await update($, tab, () => last)
    return next(e)
  })

  on('ui.key', { key: 'p', ctrl: true, plugin: '*' }, async $ => {
    await toggle($)
    return {}
  })

  on('command.run', { command: 'lens' }, async $ => {
    await toggle($)
    return {}
  })

  on('ui.open', { id: OTHER }, async ($, e, next) => {
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) await $.ui.close({ id: PANE })
    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    unwatch()
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (timer !== undefined && e.agentId === undefined) void digest($).catch(report($))
    return done
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const { scope, agents, stats, figures, digest: told, phase, model } = await readView($)
    const shown = await read($, expanded)
    const current = await read($, tab)
    const isFull = await read($, every)
    if (stats === null || figures === null) return <Text dimColor>Reading the session log…</Text>

    const root = await $.session.root()
    const notes = new Map(told?.hosts.map(one => [one.host, one.note]))
    const hosts = stats.hosts.filter(one => notes.get(one.name) !== '')
    const open = told?.problems.filter(one => one.status === 'open').length ?? 0

    const columns = e.props.bodyColumns
    type Part = { text: string; color?: string }
    const section = (title: string, aside: string | Part[], rows: JSX.Element[]) => {
      const parts: Part[] = typeof aside === 'string' ? [{ text: aside }] : aside
      const taken = parts.reduce((sum, part) => sum + part.text.length, title.length + 2)
      const rule = e.surface === 'terminal' ? Math.max(0, columns - taken) : 0
      return (
        <Box flexDirection="column">
          <Box gap={1} justifyContent="space-between">
            <Text bold color="claude" wrap="truncate">{title}</Text>
            {rule > 0 && <Text color="subtle">{'─'.repeat(rule)}</Text>}
            <Text>{parts.map(part => <Text color={part.color} dimColor={part.color === undefined}>{part.text}</Text>)}</Text>
          </Box>
          {rows}
        </Box>
      )
    }
    /** A name that gives way, then columns that line up down the pane. */
    const row = (name: string, note: string | undefined, cells: JSX.Element[], mark?: string, color?: string) => (
      <Box gap={1}>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate">{mark ? <Text color={color} dimColor={color === undefined}>{mark} </Text> : ''}{name}{note ? <Text dimColor>  {note}</Text> : ''}</Text>
        </Box>
        {cells}
      </Box>
    )
    const cell = (text: string, width: number, color?: string) => (
      <Box flexShrink={0} width={width} justifyContent="flex-end"><Text color={color} dimColor={text === '·'}>{text}</Text></Box>
    )
    const ranked = (rows: { name: string; count: number; note?: string; failed?: number }[], color = 'suggestion', show: (count: number) => string = String) =>
      rows.map(one => row(one.name, one.note, [
        ...(one.failed ? [cell(`${one.failed} failed`, 10, 'error')] : []),
        <Box flexShrink={0} width={8} mono><Text color={color}>{bar(one.count, rows[0]!.count)}</Text></Box>,
        cell(show(one.count), 4),
      ]))

    const agent = agents.find(one => one.id === scope)
    const count = (status: Agent['status']) => agents.filter(one => one.status === status).length
    const tallied = facts(
      count('running') > 0 && `${count('running')} running`,
      count('failed') > 0 && `${count('failed')} failed`,
      count('done') > 0 && `${count('done')} done`,
    )
    const ordered = inOrder(agents)
    const fixed = count('running') + count('failed')
    const listed = isFull ? ordered : ordered.slice(0, fixed + FINISHED)

    const { thinking, tools } = stats.time
    const spans = [
      { name: 'thinking', ms: thinking, color: 'claude' },
      { name: 'tools', ms: tools, color: 'suggestion' },
    ]
    const widths = shares(spans.map(span => span.ms), columns)

    const age = (at: number) => duration(Math.max(0, figures.at - at))
    const { git, cache } = figures
    const limits = figures.limits.map(one => paceOf(one, figures.at))
    const isShort = limits.some(one => one.full !== undefined)
    const tightest = [...limits].sort((a, b) => b.percent - a.percent)[0]
    const highest = Math.round(tightest?.percent ?? 0)
    const cacheNote = cache === undefined || agent !== undefined
      ? ''
      : cache.expiresAt > figures.at
        ? `cache ${duration(cache.expiresAt - figures.at)}`
        : `cache cold${cache.tokens === undefined ? '' : `, ${tokens(cache.tokens)} to reload`}`
    const [turn] = stats.turns
    const { tests } = stats
    const glances: { name: string; value: string; detail: string; color?: string; more?: JSX.Element[] }[] = [
      {
        name: 'context',
        value: figures.percent === undefined || agent !== undefined ? '' : `${figures.percent}%`,
        detail: facts(cacheNote, ...stats.hogs.map(one => `${one.name} ${tokens(one.count)}`)),
        color: agent === undefined && (figures.percent ?? 0) >= 80 ? 'warning' : undefined,
        more: ranked(stats.hogs, 'suggestion', tokens),
      },
      {
        name: 'limits',
        value: limits.length === 0 ? '' : `${highest}%`,
        detail: facts(
          ...limits.map(one => (one.full === undefined ? `${one.name} ${Math.round(one.percent)}%` : `${one.name} full in ${duration(one.full)}`)),
          !isShort && tightest?.left !== undefined && `resets ${duration(tightest.left)}`,
        ),
        color: highest >= 95 ? 'error' : isShort ? 'warning' : 'success',
        more: limits.map(one => row(one.name, one.left === undefined ? undefined : `resets in ${duration(one.left)}`, [
          <Box flexShrink={0} width={8} mono><Text color={one.full === undefined ? 'suggestion' : 'warning'}>{one.percent > 0 ? bar(Math.min(100, one.percent), 100) : ''}</Text></Box>,
          cell(`${Math.round(one.percent)}%`, 4),
        ])),
      },
      {
        name: 'running',
        value: String(stats.running.length || ''),
        detail: stats.running.map(one => `${splitTool(one.name).name} ${age(one.at)}`).join(' · '),
        color: 'success',
        more: stats.running.map(one => row(splitTool(one.name).name, one.what, [cell(age(one.at), 7)])),
      },
      {
        name: 'turns',
        value: String(stats.turnCount || ''),
        detail: turn === undefined ? '' : facts(`latest ${duration(turn.ms)}`, plural(turn.calls, 'call'), `${tokens(turn.tokens)} tokens`),
        more: stats.turns.map(one => row(one.prompt, undefined, [
          cell(plural(one.calls, 'call'), 9), cell(tokens(one.tokens), 4), cell(duration(one.ms), 7),
        ])),
      },
      {
        name: 'risky',
        value: String(stats.riskCount || ''),
        detail: [...new Set(stats.risks.map(one => one.name))].join(' · '),
        color: 'warning',
        more: stats.risks.map(one => row(one.command, undefined, [])),
      },
      {
        name: 'errors',
        value: String(stats.failed || ''),
        detail: facts(stats.loops.length > 0 && `stuck: ${times(stats.loops)}`, times(stats.errors)),
        color: 'error',
        more: [
          ...stats.loops.map(one => <Text color="warning" wrap="truncate">{one.name} failed {one.count} times in a row</Text>),
          ...ranked(stats.errors, 'error'),
          ...stats.failures.map(one => <Text wrap="truncate" dimColor>{one}</Text>),
        ],
      },
      {
        name: 'tests',
        value: tests === null ? '' : tests.isFailed ? 'fail' : 'ran',
        detail: tests === null ? '' : facts(tests.editsSince > 0 && `${plural(tests.editsSince, 'edit')} since`, tests.what),
        color: tests?.isFailed ? 'error' : tests?.editsSince ? 'warning' : 'success',
      },
      {
        name: 'git',
        value: git === null ? '' : git.count > 0 ? String(git.count) : '✓',
        detail: git === null ? 'not a repository' : facts(
          git.count > 0 ? `uncommitted on ${git.branch}` : `clean on ${git.branch}`,
          stats.commits > 0 && plural(stats.commits, 'commit'),
        ),
        more: [
          ...(git?.dirty ?? []).map(line => <Text wrap="truncate-start" dimColor>{line}</Text>),
          ...(git?.commits ?? []).map(one => row(one.subject, undefined, [cell(age(one.at), 8)], one.hash)),
        ],
      },
      {
        name: 'tools',
        value: String(stats.calls || ''),
        detail: times(stats.tools.map(one => ({ ...one, ...splitTool(one.name) }))),
        more: ranked(stats.tools.map(one => ({ ...one, ...splitTool(one.name) }))),
      },
      {
        name: 'skills',
        value: String(stats.skills.reduce((sum, one) => sum + one.count, 0) || ''),
        detail: stats.skills.map(one => one.name).join(' · '),
        more: ranked(stats.skills),
      },
    ]
    /** Always one line each, so nothing below moves unless the person opens one. */
    const glance = ({ name, value, detail, color, more = [] }: (typeof glances)[number]) => {
      const isOpen = shown === name && more.length > 0
      const room = Math.max(0, columns - 17)
      const line = detail.length > room ? `${detail.slice(0, room - 1)}…` : detail
      const mark = more.length === 0 ? ' ' : isOpen ? '▾' : '▸'
      const parts = [
        <Text dimColor>{mark} </Text>,
        <Text dimColor={value === ''}>{name.padEnd(8)}</Text>,
        <Text color={value === '' ? undefined : color} dimColor={value === ''}>{(value || '·').padStart(5)}</Text>,
        <Text dimColor>  {line}</Text>,
      ]
      if (more.length === 0) return <Text>{parts}</Text>
      return (
        <Box flexDirection="column">
          <Button key={name} plain onPress={() => update($, expanded, was => (was === name ? '' : name))}>{parts}</Button>
          {isOpen && <Box flexDirection="column" paddingLeft={2}>{more}</Box>}
        </Box>
      )
    }

    const tabs: Record<Tab, { aside: string; list: () => JSX.Element[] }> = {
      URLs: {
        aside: facts(stats.urlsUsed > 0 && `${stats.urlsUsed} opened`, stats.urlsFound > 0 && `${stats.urlsFound} from searches`),
        list: () => stats.urls.map(one => (
          <Box gap={1}>
            <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden">
              <Link href={one.url} label={shortUrl(one.url, columns - 10)} />
            </Box>
            <Button key={`copy-${one.url}`} plain onPress={press => $.ui.copy({ text: one.url, surface: press.surface })}><Text dimColor>⧉</Text></Button>
            {cell(one.uses === 0 ? 'search' : one.uses === 1 ? '' : `×${one.uses}`, 6)}
          </Box>
        )),
      },
      Files: {
        aside: 'read edit',
        list: () => stats.files.map(file => {
          const { name, folder } = splitPath(file.path, root, columns - 10)
          return (
            <Box gap={1}>
              <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden">
                <Button key={`file-${file.path}`} plain onPress={() => openFile($, file.path)}>
                  <Text wrap="truncate">{name}<Text dimColor>  {folder}</Text></Text>
                </Button>
              </Box>
              {cell(String(file.reads || '·'), 4)}
              {cell(String(file.writes || '·'), 4)}
            </Box>
          )
        }),
      },
      Commands: { aside: 'runs', list: () => ranked(stats.commands) },
      Hosts: { aside: 'calls', list: () => ranked(hosts.map(one => ({ ...one, note: notes.get(one.name) }))) },
      Problems: {
        aside: agent !== undefined ? 'its latest errors' : told === null || told.problems.length === 0 ? '' : open > 0 ? `${open} open` : 'all fixed',
        list: () => agent !== undefined ? stats.failures.map(one => <Text>{one}</Text>) : (told?.problems ?? []).map(one => (
          <Box gap={1}>
            <Text color={one.status === 'fixed' ? 'success' : 'warning'}>{one.status === 'fixed' ? '✓' : '●'}</Text>
            <Box flexDirection="column" flexShrink={1}>
              <Text>{one.title}</Text>
              <Text dimColor>{one.detail}</Text>
            </Box>
          </Box>
        )),
      },
      Agents: {
        aside: tallied,
        list: () => [
          ...listed.map(one => (
            <Button key={`agent-${one.id}`} plain onPress={() => setScope($, one.id === scope ? 'all' : one.id)}>
              {row(one.what || one.type, undefined, [cell(duration(one.ms), 7), cell(tokens(one.tokens), 5)],
                one.id === scope ? '▸' : STATUS[one.status].mark, STATUS[one.status].color)}
            </Button>
          )),
          ...(listed.length < agents.length || isFull ? [
            <Button key="every" plain onPress={() => update($, every, was => !was)}>
              <Text dimColor>{isFull ? '  show fewer' : `  ${agents.length - listed.length} more`}</Text>
            </Button>,
          ] : []),
        ],
      },
    }
    const { aside } = tabs[current]
    const list = tabs[current].list()

    return (
      <Box flexDirection="column" gap={1}>
        {section(
          agent !== undefined ? agent.what || agent.type : told?.title || 'Session',
          phase === 'reading' ? `${model} is reading…` : phase === 'failed' ? `${model} unavailable` : '',
          [
            <Box height={3}><Text maxLines={3}>{agent === undefined ? told?.summary ?? '' : stats.said || stats.turns[0]?.prompt}</Text></Box>,
            <Text dimColor wrap="truncate">
              {facts(
                agent !== undefined && `${agent.type} ${agent.status}`,
                duration(agent?.ms ?? figures.ms),
                agent !== undefined && `${tokens(agent.tokens)} tokens`,
                agent === undefined && figures.usd !== undefined && `$${figures.usd.toFixed(2)}`,
                plural(stats.calls, 'call'),
                stats.denied > 0 && `${stats.denied} denied`,
                stats.added + stats.removed > 0 && `+${stats.added} −${stats.removed}`,
              )}
            </Text>,
            <Box gap={2}>
              {[['all', 'All'], ['main', 'Main'], ...(agent === undefined ? [] : [[agent.id, agent.type.slice(0, 20)]])].map(([id, name]) => (
                <Button key={`scope-${id}`} plain onPress={() => setScope($, id!)}>
                  <Text bold={id === scope} underline={id === scope} color={id === scope ? 'claude' : undefined} dimColor={id !== scope}>{name}</Text>
                </Button>
              ))}
              <Button key="agents" plain onPress={() => pick($, 'Agents')}>
                <Text color={count('running') > 0 ? 'success' : undefined} dimColor={count('running') === 0}>{agent === undefined ? tallied || 'no agents' : plural(agents.length, 'agent')}</Text>
              </Button>
            </Box>,
          ],
        )}

        {thinking + tools > 0 && section(
          scope === 'all' && agents.length > 0 ? 'Time, all agents' : 'Time',
          spans.flatMap((span, i) => [{ text: i > 0 ? ' · ' : '' }, { text: `${span.name} ${duration(span.ms)}`, color: span.color }]),
          [
            <Text>{spans.map((span, i) => <Text color={span.color}>{'█'.repeat(widths[i]!)}</Text>)}</Text>,
            <Box flexDirection="column" paddingTop={1}>
              {stats.slow.map(one => row(splitTool(one.name).name, one.what, [cell(duration(one.ms), 7)]))}
            </Box>,
          ],
        )}

        <Box flexDirection="column" mono>{glances.map(glance)}</Box>

        <Box flexDirection="column">
          <Box gap={columns < 50 ? 1 : 2}>
            {TABS.map(name => (
              <Button key={`tab-${name}`} plain onPress={() => pick($, name)}>
                <Text bold={name === current} underline={name === current} color={name === current ? 'claude' : undefined} dimColor={name !== current}>{name}</Text>
                {name === 'Problems' && open > 0 ? <Text color="warning"> {open}</Text> : ''}
              </Button>
            ))}
          </Box>
          <Text dimColor>{e.surface === 'terminal' ? `${'─'.repeat(Math.max(0, columns - aside.length - 1))} ` : ''}{aside}</Text>
          {list.length > 0 ? list : <Text dimColor>None yet</Text>}
        </Box>
      </Box>
    )
  })
}

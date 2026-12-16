import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Block, File, Table, View } from '../types'
import { blocksOf, fitColumns, matching, plain, prepare, wordsIn } from './page'

const PANE = 'md-lens'
/** The other pane, which gives way to this one and the reverse. */
const OTHER = 'session-lens'
const MARKDOWN = /\.(md|markdown|mdx)$/i
/** What one drawing may hold, with room for the headings and the header. */
const MAX_CHARS = 90_000
const MAX_FILES = 3000
const WATCH_MS = 2000
/** Cells kept free at the right of a page, where its scrollbar shows. */
const MARGIN = 3
const JUSTIFY = { left: 'flex-start', right: 'flex-end', center: 'center' } as const

const EMPTY: View = { mode: 'files', root: '', files: null, page: null, trail: [], filter: '', isSearching: false, row: 0, now: 0 }
const view = atom({ plugin: 'md-lens', key: 'view' } as const, EMPTY, { shape: 'view-2' })

let timer: { cancel: () => void } | undefined

const change = ($: EngineInterface, made: Partial<View>) => update($, view, (was): View => ({ ...was, ...made }))
const report = ($: EngineInterface) => (error: unknown) => $.ui.log(`md-lens: ${error}`, { to: 'debug' })

type Heading = { text: string; level: number; at: number }
const headingsOf = (blocks: Block[]): Heading[] =>
  blocks.flatMap((block, at) => (block.kind === 'heading' ? [{ text: block.text, level: block.level, at }] : []))

/** The list on show, as the filter leaves it. */
const listed = ({ mode, files, page, filter, root }: View): (File | Heading)[] =>
  mode === 'contents'
    ? matching(headingsOf(page?.blocks ?? []), filter, one => one.text)
    : matching(files ?? [], filter, one => one.path.slice(root.length))

/** Finds the markdown under the project: what git knows of, or all but hidden and installed folders. */
const findFiles = async ($: EngineInterface) => {
  const root = await $.session.root()
  const patterns = ['*.md', '*.markdown', '*.mdx']
  const git = await $.process.run(['git', '-C', root, 'ls-files', '-co', '--exclude-standard', '-z', '--', ...patterns])
  const found = git.exitCode === 0 ? git : await $.process.run([
    'find', root, '-maxdepth', '5', '(', '-name', 'node_modules', '-o', '-name', '.?*', ')', '-prune',
    '-o', '-type', 'f', '(', '-name', patterns[0]!, '-o', '-name', patterns[1]!, '-o', '-name', patterns[2]!, ')', '-print0',
  ])
  const paths = found.stdout.split('\0').filter(Boolean).slice(0, MAX_FILES).map(path => (path.startsWith('/') ? path : `${root}/${path}`))
  const files = await Promise.all(paths.map(path => $.fs.stat(path).then(stat => ({ path, at: stat.mtimeMs }), () => undefined)))
  await change($, {
    root, now: await $.clock.now(),
    files: files.filter(one => one !== undefined).sort((a, b) => b.at - a.at),
  })
}

const readPage = async ($: EngineInterface, path: string) => {
  const { mtimeMs } = await $.fs.stat(path)
  const text = await $.fs.read(path)
  const whole = prepare(text, path.slice(0, path.lastIndexOf('/')))
  const isCut = whole.length > MAX_CHARS
  return { path, blocks: blocksOf(isCut ? whole.slice(0, whole.lastIndexOf('\n', MAX_CHARS)) : whole), words: wordsIn(text), at: mtimeMs, isCut }
}

/** Shows a file from its top; `trail` is what Back returns to. */
const show = async ($: EngineInterface, path: string, trail: string[] = []) => {
  try {
    await change($, { page: await readPage($, path), mode: 'page', trail, filter: '', isSearching: false, row: 0 })
    await $.ui.scroll({ to: 'start', in: PANE })
  } catch (error) {
    $.ui.toast(`Could not read ${path}`)
    report($)(error)
  }
}

/** Turns to a list: the files, found afresh, or the page's headings. */
const list = async ($: EngineInterface, mode: 'files' | 'contents') => {
  await change($, { mode, filter: '', isSearching: false, row: 0 })
  if (mode === 'files') await findFiles($)
}

const back = async ($: EngineInterface) => {
  const { mode, page, trail } = await read($, view)
  const [last, ...rest] = trail
  if (mode === 'contents') await change($, { mode: 'page', filter: '', isSearching: false })
  else if (mode === 'files' && page !== null) await change($, { mode: 'page', filter: '', isSearching: false })
  else if (last !== undefined) await show($, last, rest)
  else if (mode === 'page') await list($, 'files')
}

/** Opens what a row of the list stands for. */
const choose = async ($: EngineInterface, item: File | Heading | undefined) => {
  if (item === undefined) return
  if ('path' in item) return show($, item.path)
  await change($, { mode: 'page', filter: '', isSearching: false })
  await $.ui.scroll({ to: { key: `block-${item.at}` }, in: PANE, block: 'start' })
}

const search = async ($: EngineInterface) => {
  if ((await read($, view)).mode === 'page') await list($, 'files')
  await change($, { isSearching: true, row: 0 })
  await $.ui.focus({ requestId: PANE, key: 'filter' })
}

const edit = async ($: EngineInterface) => {
  const { page } = await read($, view)
  if (page === null) return
  const { stdout } = await $.process.run(['uname'])
  const opener = stdout.trim() === 'Darwin' ? ['open', '-t'] : ['xdg-open']
  const isOpened = await $.process.run([...opener, page.path]).then(done => done.exitCode === 0, () => false)
  if (!isOpened) $.ui.toast(`Could not open ${page.path}`)
}

/** Follows a link to another markdown file here; any other opens as it would in a reply. */
const follow = async ($: EngineInterface, href: string) => {
  const { page, trail } = await read($, view)
  const path = decodeURIComponent(href.replace(/^file:\/\//, ''))
  await show($, path, page === null ? trail : [page.path, ...trail])
}

/** Redraws the page when its file changes, where it stands. */
const look = async ($: EngineInterface) => {
  const { page } = await read($, view)
  if (page === null) return
  const stat = await $.fs.stat(page.path).catch(() => undefined)
  if (stat === undefined || stat.mtimeMs === page.at) return
  const fresh = await readPage($, page.path)
  await update($, view, (was): View => (was.page?.path === fresh.path ? { ...was, page: fresh } : was))
}
const watch = ($: EngineInterface) => {
  timer ??= $.clock.every(WATCH_MS, () => look($).catch(report($)))
}

const fromHome = async ($: EngineInterface, path: string) => path.replace(/^~(?=\/)/, (await $.env.get('HOME')) ?? '~')

const isOpen = async ($: EngineInterface) => (await $.ui.panes()).some(pane => pane.id === PANE)

const open = ($: EngineInterface) => {
  watch($)
  return $.ui.open({ id: PANE, title: 'Markdown', columns: 76, focus: true })
}

const toggle = async ($: EngineInterface) => {
  if (await isOpen($)) return $.ui.close({ id: PANE })
  const opened = open($)
  const { page } = await read($, view)
  if (page === null) void findFiles($).catch(report($))
  else void look($).catch(report($))
  await opened
}

/** The pane's keys; those it has no use for go on. */
const press = async ($: EngineInterface, key: string, isShifted: boolean): Promise<boolean> => {
  const now = await read($, view)
  const rows = listed(now)
  const isList = now.mode !== 'page'
  if (isList && (key === 'up' || key === 'down' || (!now.isSearching && (key === 'j' || key === 'k')))) {
    const by = key === 'down' || key === 'j' ? 1 : -1
    await change($, { row: Math.min(Math.max(0, now.row + by), Math.max(0, rows.length - 1)) })
    return true
  }
  if (now.isSearching) {
    if (key !== 'escape') return false
    await change($, { isSearching: false, filter: '', row: 0 })
    return true
  }
  if (isList && key === 'return') void choose($, rows[now.row]).catch(report($))
  else if (key === '/') void search($).catch(report($))
  else if (key === 'left' || key === 'backspace' || key === 'b') void back($).catch(report($))
  else if (key === 'f') void list($, 'files').catch(report($))
  else if (key === 'c' && now.page !== null) void list($, now.mode === 'contents' ? 'files' : 'contents').catch(report($))
  else if (key === 'e' && !isList) void edit($).catch(report($))
  else if (key === 'g' && !isList) void $.ui.scroll({ to: isShifted ? 'end' : 'start', in: PANE })
  else if (key === 'G' && !isList) void $.ui.scroll({ to: 'end', in: PANE })
  else return false
  return true
}

const ago = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`
  const days = Math.floor(minutes / 60 / 24)
  return days < 365 ? `${days}d` : `${Math.floor(days / 365)}y`
}

const splitPath = (path: string, root: string) => {
  const parts = (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\/(Users|home)\/[^/]+/, '~')).split('/')
  return { name: parts.pop()!, folder: parts.join('/') }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'md', description: 'Toggle the markdown pane (ctrl+l), or open a file in it', argumentHint: '[file]' })
    if (await isOpen($)) watch($) // open across a reload
    return next(e)
  })

  on('ui.key', { key: 'l', ctrl: true, plugin: '*' }, async $ => {
    await toggle($)
    return {}
  })

  on('command.run', { command: 'md' }, async ($, e) => {
    const path = e.args.trim()
    if (path === '') await toggle($)
    else {
      await open($)
      const full = await fromHome($, path)
      await show($, full.startsWith('/') ? full : `${await $.session.root()}/${full}`)
    }
    return {}
  })

  // A markdown file clicked in the other pane opens here, not in an editor.
  on('ui.press', { plugin: OTHER }, async ($, e, next) => {
    const path = e.element.replace(/^file-/, '')
    if (path === e.element || !MARKDOWN.test(path)) return next(e)
    await open($)
    await show($, await fromHome($, path))
    return { element: e.element }
  })

  on('ui.open', { id: OTHER }, async ($, e, next) => {
    if (await isOpen($)) await $.ui.close({ id: PANE })
    return next(e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    timer?.cancel()
    timer = undefined
    return next(e)
  })

  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.ctrl || e.meta) return next(e)
    return (await press($, e.key, e.shift === true)) ? {} : next(e)
  })

  // A list shows a window of its own, so the wheel moves the row picked out.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const now = await read($, view)
    if (now.mode === 'page') return next(e)
    await change($, { row: Math.min(Math.max(0, now.row + e.by), Math.max(0, listed(now).length - 1)) })
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Markdown, Text } = $.ui.resolve(e)
    const now = await read($, view)
    const { mode, page, root } = now
    const columns = e.props.bodyColumns
    const rule = (mark: string, width = columns) => (e.surface === 'terminal' ? <Text color="subtle">{mark.repeat(Math.max(0, width))}</Text> : '')
    const tab = (key: string, name: string, isOn: boolean, onPress: () => Promise<unknown>) => (
      <Button key={key} plain onPress={onPress}>
        <Text bold={isOn} underline={isOn} color={isOn ? 'claude' : undefined} dimColor={!isOn}>{name}</Text>
      </Button>
    )
    const tabs = (aside: string) => (
      <Box justifyContent="space-between">
        <Box gap={2}>
          {now.trail.length > 0 && tab('back', '‹ Back', false, () => back($))}
          {tab('files', 'Files', mode === 'files', () => list($, 'files'))}
          {page !== null && tab('page', splitPath(page.path, root).name.slice(0, 30), mode === 'page', () => change($, { mode: 'page', isSearching: false, filter: '' }))}
          {page !== null && tab('contents', 'Contents', mode === 'contents', () => list($, 'contents'))}
        </Box>
        <Text dimColor>{aside}</Text>
      </Box>
    )

    if (mode === 'page' && page !== null) {
      const room = columns - MARGIN
      const heading = (text: string, level: number) => (
        <Box flexDirection="column">
          <Text bold color={level <= 2 ? 'claude' : level === 3 ? 'suggestion' : undefined} dimColor={level > 4}>{text}</Text>
          {level === 1 ? rule('━', room) : level === 2 ? rule('─', room) : ''}
        </Box>
      )
      const table = (one: Table) => {
        const widths = fitColumns(one, room)
        const isWrapped = one.rows.some(row => row.some((cell, i) => plain(cell).length > widths[i]!))
        const line = (cells: string[], isHead: boolean) => (
          <Box gap={2}>
            {cells.map((cell, i) => (
              <Box width={widths[i]!} flexShrink={0} justifyContent={JUSTIFY[one.align[i]!]}>
                {/[`*_[~]/.test(cell) && !isHead ? <Markdown text={cell} /> : <Text bold={isHead}>{plain(cell)}</Text>}
              </Box>
            ))}
          </Box>
        )
        return (
          <Box flexDirection="column">
            {line(one.head, true)}
            {rule('─', widths.reduce((sum, width) => sum + width + 2, -2))}
            <Box flexDirection="column" gap={isWrapped ? 1 : 0}>{one.rows.map(row => line(row, false))}</Box>
          </Box>
        )
      }
      const draw = (block: Block, i: number) =>
        block.kind === 'heading' ? heading(block.text, block.level)
          : block.kind === 'rule' ? rule('─', room)
            : block.kind === 'table' ? table(block)
              : block.kind === 'code' ? <Box paddingLeft={2}><Markdown text={block.text} /></Box>
              : <Markdown key={`text-${i}`} text={block.text} pressableLinks={[...new Set(pages)].slice(0, 256)} onLinkPress={link => follow($, link.href)} />
      const pages = page.blocks.flatMap(block => [...(block.kind === 'text' ? block.text.matchAll(/\]\((file:\/\/[^)\s]+)/g) : [])])
        .map(([, href]) => href!).filter(href => MARKDOWN.test(href))
      return (
        <Box flexDirection="column">
          {tabs(`${page.words.toLocaleString('en')} words · ${Math.ceil(page.words / 230)} min`)}
          {rule('─')}
          <Box flexDirection="column" overflowY="scroll" gap={1} paddingRight={MARGIN}>
            {page.blocks.map((block, i) => (
              <Box key={`block-${i}`} flexDirection="column">{draw(block, i)}</Box>
            ))}
            {page.blocks.length === 0 && <Text dimColor>Nothing in it yet</Text>}
            {page.isCut && <Text color="warning">Too long to draw whole: press e to open the rest in an editor</Text>}
          </Box>
          <Text dimColor wrap="truncate">/ find · c contents · g G top, end · e edit · b back</Text>
        </Box>
      )
    }

    const rows = listed(now)
    const room = Math.max(5, e.props.scroll.bodyRows - 6)
    const first = Math.min(Math.max(0, now.row - Math.floor(room / 2)), Math.max(0, rows.length - room))
    return (
      <Box flexDirection="column">
        {tabs(now.files === null && mode === 'files' ? 'looking…' : String(rows.length))}
        {rule('─')}
        {now.isSearching
          ? <Input key="filter" label="/" placeholder="type to filter" value={now.filter} submitLabel="open" autoFocus
              onInput={filter => change($, { filter, row: 0 })} onSubmit={() => choose($, rows[now.row])} />
          : <Button key="search" plain onPress={() => search($)}><Text dimColor>/ to find</Text></Button>}
        <Box flexDirection="column" paddingTop={1}>
          {rows.slice(first, first + room).map((item, i) => {
            const isPicked = first + i === now.row
            const { name, folder } = 'path' in item ? splitPath(item.path, root) : { name: `${'  '.repeat(item.level - 1)}${item.text}`, folder: '' }
            return (
              <Box gap={1}>
                <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden">
                  <Button key={`row-${first + i}`} plain onPress={() => choose($, item)}>
                    <Text wrap="truncate"><Text color="claude">{isPicked ? '▌' : ' '}</Text><Text bold={isPicked}>{name}</Text><Text dimColor>  {folder}</Text></Text>
                  </Button>
                </Box>
                {'path' in item && <Text dimColor>{ago(now.now - item.at)}</Text>}
              </Box>
            )
          })}
          {rows.length === 0 && now.files !== null && <Text dimColor>{now.filter === '' ? 'No markdown here' : 'Nothing matches'}</Text>}
        </Box>
        <Text dimColor wrap="truncate">{now.isSearching ? '↑↓ pick · enter open · esc stop' : '↑↓ pick · enter open · / find'}{page === null ? '' : ' · b back'}</Text>
      </Box>
    )
  })
}

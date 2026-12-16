// Just enough shell to say which commands ran, on which hosts and files.
import type { Risk } from '../types'

export type ShellUse = {
  commands: string[]
  hosts: string[]
  reads: string[]
  writes: string[]
  risks: Risk[]
  commits: number
  test?: string
  urls: string[]
}

type Segment = { words: string[]; writes: string[] }

const KEYWORDS = new Set('if then elif else fi while until do done { } ! time sudo env nohup exec command builtin xargs'.split(' '))
const NOISE = new Set('cd echo printf export set unset true false exit return read test [ [[ ]] wait local sleep source . eval shift break continue trap declare typeset function for case esac in select'.split(' '))
const READERS = new Set('cat bat head tail less nl jq wc'.split(' '))
const REMOTE = new Set('ssh sftp mosh ping nc telnet nmap dig host nslookup traceroute'.split(' '))
const SSH_VALUE_FLAG = /^-[bcDEeFIiJLlmOopQRSWw]$/

const INSTALLERS = new Set('brew pip cargo apt apt-get gem'.split(' '))
const RUNNERS = new Set('npm pnpm yarn bun go cargo make swift xcodebuild gradle gradlew mvn python claude dotnet just'.split(' '))
const TESTERS = /^(pytest|jest|vitest|rspec|tsc|[\w.-]*tests?\.(sh|py))$/

/** Flags of sudo, xargs and the like that take the next word as their value. */
const WRAPPER_VALUE_FLAG = /^-[ugnIPLsk]$/

/** Where the command itself starts, past assignments, keywords and wrappers with their flags. */
const commandStart = (words: string[]) => {
  let at = 0
  let isWrapped = false
  for (; at < words.length; at++) {
    const word = words[at]!
    if (KEYWORDS.has(word) || word === 'timeout') isWrapped = true
    else if (isWrapped && word.startsWith('-')) at += WRAPPER_VALUE_FLAG.test(word) ? 1 : 0
    else if (!/^\w+=/.test(word) && !(isWrapped && /^\d+[smhd]?$/.test(word))) break
  }
  return at
}

/** `git -C dir push` as `push`, then its arguments. */
const gitArgs = (args: string[]) => {
  const at = args.findIndex((arg, i) => !arg.startsWith('-') && !/^-[Cc]$/.test(args[i - 1] ?? ''))
  return at < 0 ? [] : args.slice(at)
}

/** Names what a command puts at risk: data, history, the machine or another host. */
const riskOf = (name: string, args: string[], host: string | undefined, isSudo: boolean): string | undefined => {
  const has = (pattern: RegExp) => args.some(arg => pattern.test(arg))
  if (isSudo) return `sudo ${name}`
  if (name === 'ssh' && host !== undefined) return `ssh ${host}`
  if (name === 'rm' && has(/^(-\w*[rR]|--recursive)/)) return 'rm -r'
  if (name === 'rm' && has(/^(-\w*f|--force)/)) return 'rm -f'
  if (/^(kill|pkill|killall|dd|diskutil|shutdown|reboot)$/.test(name)) return name
  if (/^(chmod|chown)$/.test(name) && has(/^-\w*R/)) return `${name} -R`
  if (INSTALLERS.has(name) && args[0] === 'install') return `${name} install`
  if (name === 'npm' && has(/^(-g|--global)$/) && /^(i|install|uninstall|rm|update)$/.test(args[0] ?? '')) return 'npm -g'
  if (name !== 'git') return undefined
  const [verb = '', ...rest] = gitArgs(args)
  const isRisky = verb === 'push' || verb === 'clean' || (verb === 'reset' && rest.includes('--hard')) ||
    (verb === 'checkout' && rest.includes('--')) || (verb === 'branch' && rest.includes('-D'))
  const isForced = rest.some(arg => /^(-f|--force)/.test(arg))
  return isRisky ? `git ${verb}${isForced ? ' -f' : ''}` : undefined
}

const testOf = (name: string, args: string[]): string | undefined =>
  TESTERS.test(name) || (RUNNERS.has(name) && args.slice(0, 3).some(arg => /^(unit)?tests?\b|^pytest$|^(build|check)$/.test(arg)))
    ? [name, ...args.filter(arg => !/^[-/~]/.test(arg)).slice(0, 2)].join(' ')
    : undefined

const isPath = (word: string) => /^[~\w./@+-]+$/.test(word) && /[./]/.test(word) && !/^[-\d]/.test(word)

const withoutHeredocs = (script: string) =>
  script.replace(/(<<-?\s*(['"]?)([\w-]+)\2[^\n]*\n)[\s\S]*?(?:\n\s*\3(?=\s|$)|$)/g, '$1')

/** Splits a script into simple commands, respecting quotes and comments. */
export const segments = (script: string): Segment[] => {
  const out: Segment[] = []
  let words: string[] = []
  let writes: string[] = []
  let word = ''
  let isWord = false
  let quote = ''
  let redirect = ''

  const endWord = () => {
    if (!isWord) return
    if (redirect === '') words.push(word)
    else if (redirect === '>') writes.push(word)
    redirect = ''
    word = ''
    isWord = false
  }
  const endSegment = () => {
    endWord()
    redirect = ''
    if (words.length + writes.length > 0) out.push({ words, writes })
    words = []
    writes = []
  }

  const text = withoutHeredocs(script).replace(/\\\n/g, '')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote !== '') {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && /[$`"\\]/.test(text[i + 1] ?? '')) word += text[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      isWord = true
    } else if (c === '\\') {
      word += text[++i] ?? ''
      isWord = true
    } else if (c === '#' && !isWord) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === '>' || c === '<') {
      if (/^\d*$/.test(word)) {
        word = '' // the 2 of 2>
        isWord = false
      } else endWord()
      while (text[i + 1] === c) i++
      redirect = c
      if (text[i + 1] === '&') {
        redirect = '&'
        i++
      }
    } else if (c === '&' && text[i + 1] === '>') {
      endWord()
    } else if (';&|()`\n'.includes(c)) {
      if (c === '(' && word.endsWith('$')) word = word.slice(0, -1)
      isWord = word !== ''
      endSegment()
    } else if (/\s/.test(c)) {
      endWord()
    } else {
      word += c
      isWord = true
    }
  }
  endSegment()
  return out
}

/** Steps that only set the scene: a leading cd, variable or comment. */
const PREAMBLE = /^(?:\s*(?:cd\s+[^\s;&]+|\w+=(?:\$\([^)]*\)|"[^"]*"|'[^']*'|[^\s;&])*|#[^\n]*)\s*(?:&&|;|\n))+/
const MINOR = new Set('cat ls mkdir rm cp mv touch which'.split(' '))

/** The command a script is mostly about, and what follows it. */
export const mainCommand = (script: string) => {
  const body = script.replace(PREAMBLE, '')
  const { commands } = readShell(body, '')
  const name = commands.find(one => !MINOR.has(one)) ?? commands[0]
  if (name === undefined) return { name: 'shell', rest: body }
  const word = name.replace(/[.+]/g, '\\$&')
  const found = new RegExp(`(?:^|[\\s/;|&(])${word}[\\d.]*(?=[\\s;|&)]|$)`).exec(body)
  return { name, rest: found === null ? body : body.slice(found.index + found[0].length) }
}

/** Commands whose arguments only mention a URL. */
const MENTIONS = new Set('rg grep sed awk jq'.split(' '))

/** The web addresses in a text, without credentials, fragments or unfilled templates. */
export const urlsIn = (text: string): string[] =>
  [...text.replace(/\\[nrt]/g, ' ').matchAll(/\bhttps?:\/\/[^\s"'`<>|\\()]+/gi)]
    .map(([url]) => url.replace(/\/\/[^/?#@]*@/, '//').replace(/#.*$/, '').replace(/[.,;:\]}]+$/, ''))
    .filter(url => !/[${}*]/.test(url) && /^https?:\/\/[\w[]/i.test(url))

export const urlHosts = (text: string): string[] =>
  [...text.matchAll(/\b(?:https?|wss?|ssh|sftp|ftp|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/(?:[^\s/@"']*@)?([a-z0-9][\w.-]*\w|\w)/gi)].map(m => m[1]!.toLowerCase())

const remoteHost = (command: string, args: string[]): string | undefined => {
  if (command === 'scp' || command === 'rsync') {
    return args.map(arg => /^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)/.exec(arg)?.[1]).find(Boolean)
  }
  if (command === 'curl' || command === 'wget') {
    return args.map(arg => /^(localhost|\d+\.\d+\.\d+\.\d+)(?=[:/]|$)/.exec(arg)?.[1]).find(Boolean)
  }
  if (!REMOTE.has(command)) return undefined
  const target = args.find(
    (arg, i) => !/^[-+@]|^\d+(\.\d+)?$/.test(arg) && !(command === 'ssh' && SSH_VALUE_FLAG.test(args[i - 1] ?? '')),
  )
  return /^(?:[\w.-]+@)?([\w.-]+)$/.exec(target ?? '')?.[1]
}

const join = (dir: string, path: string) => {
  if (/^[/~]/.test(path)) return path
  const parts = dir.split('/')
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }
  return parts.join('/')
}

export const readShell = (script: string, cwd: string): ShellUse => {
  const use: ShellUse = { commands: [], hosts: urlHosts(withoutHeredocs(script)), reads: [], writes: [], risks: [], commits: 0, urls: [] }
  let dir = cwd
  const vars = new Map<string, string>()
  const expand = (word: string) => word.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, a, b) => vars.get(a ?? b) ?? all)

  for (const segment of segments(script)) {
    const words = segment.words.map(expand)
    const writes = segment.writes.map(expand)
    for (const word of words) {
      const [, name, value] = /^(\w+)=(.*)$/s.exec(word) ?? []
      if (name === undefined) break
      vars.set(name, value!)
    }
    use.writes.push(...writes.filter(path => isPath(path) && !path.startsWith('/dev/')).map(path => join(dir, path)))
    const at = commandStart(words)
    const name = (words[at] ?? '').split('/').at(-1)!.replace(/^(python|pip)[\d.]+$/, '$1')
    const args = words.slice(at + 1)

    if (name === 'cd' && args[0] !== undefined) dir = join(dir, args[0])
    if (NOISE.has(name) || !/^[a-z_][\w.+-]*$/i.test(name)) continue
    use.commands.push(name)

    const host = remoteHost(name, args)
    if (host !== undefined) use.hosts.push(host.toLowerCase())
    if (!MENTIONS.has(name) && !(name === 'git' && gitArgs(args)[0] === 'commit')) use.urls.push(...args.flatMap(urlsIn))
    const risk = riskOf(name, args, host, words.slice(0, at).includes('sudo'))
    if (risk !== undefined) use.risks.push({ name: risk, command: [name, ...args].join(' ') })
    if (name === 'git' && gitArgs(args)[0] === 'commit') use.commits++
    use.test = testOf(name, args) ?? use.test

    const paths = args.filter(isPath).map(path => join(dir, path))
    if (READERS.has(name)) use.reads.push(...paths.filter(path => name !== 'jq' || /\.\w+$/.test(path)))
    else if (name === 'tee') use.writes.push(...paths)
    else if (name === 'sed' && isPath(args.at(-1) ?? '')) {
      use[args.some(arg => /^-i/.test(arg)) ? 'writes' : 'reads'].push(paths.at(-1)!)
    }
  }
  const isKnown = (path: string) => !/[$*?[]/.test(path)
  return { ...use, reads: use.reads.filter(isKnown), writes: use.writes.filter(isKnown) }
}

import { expect, test } from 'claude-code/testing'

import { parseDigest } from './digest'
import { splitPath } from './format'
import { mainCommand, readShell } from './shell'
import { addRow, newTally, statsOf, workOf } from './tally'

test('commands: pipes, heredocs, quotes, env and loops', () => {
  const use = readShell(
    `cd /w && FOO=1 rg "a | b; c" src | head -5 # sort\nfor f in a b; do jq . "$f"; done\ncat > out.txt <<'E'\ncurl https://no.example\nE\nls`,
    '/',
  )
  expect(use.commands).toEqual(['rg', 'head', 'jq', 'cat', 'ls'])
  expect(use.writes).toEqual(['/w/out.txt'])
  expect(use.hosts).toEqual([])
})

test('hosts: urls without credentials, ssh, scp', () => {
  const hosts = (script: string) => readShell(script, '/').hosts
  expect(hosts('curl -s https://me:pw@API.example.com:8443/x 2>/dev/null')).toEqual(['api.example.com'])
  expect(hosts('ssh -i ~/.ssh/k -o BatchMode=yes root@web1 "uptime"')).toEqual(['web1'])
  expect(hosts('ping -c 3 -i 0.2 192.168.1.1')).toEqual(['192.168.1.1'])
  expect(hosts('scp a.txt nas:/tmp/')).toEqual(['nas'])
  expect(hosts('curl https://$HOST/x -o file.json')).toEqual([])
})

test('files: shell reads and writes resolve against cd', () => {
  const use = readShell("cd sub; cat a.ts ../b.ts; sed -i '' s/x/y/ c.ts; sed -n 1,5p d.ts 2>&1 >/dev/null", '/w')
  expect(use.reads).toEqual(['/w/sub/a.ts', '/w/b.ts', '/w/sub/d.ts'])
  expect(use.writes).toEqual(['/w/sub/c.ts'])
})

test('main command: past set-up, assignments and minor steps', () => {
  expect(mainCommand('cd /w; N=$(uuidgen | tr A-Z a-z)\nsed s/a/b/ x')).toEqual({ name: 'sed', rest: ' s/a/b/ x' })
  expect(mainCommand('mkdir -p a && .venv/bin/python3 -m x').name).toBe('python')
  expect(mainCommand('rm -r big')).toEqual({ name: 'rm', rest: ' -r big' })
})

test('variables: known ones expand, paths under unknown ones are dropped', () => {
  const use = readShell('D=/x; cd $D; cat a.ts ${D}/b.ts; cd $(mktemp -d); cat c.ts; cd $NOPE; cat d.ts; H=web1; ssh $H ls', '/w')
  expect(use.reads.slice(0, 2)).toEqual(['/x/a.ts', '/x/b.ts'])
  expect(use.reads.includes('/x/$NOPE/d.ts')).toBe(false)
  expect(use.hosts).toEqual(['web1'])
})

test('rows: counts calls once, splits failures from denials', () => {
  const tally = newTally()
  const call = { type: 'assistant', cwd: '/w', message: { content: [{ type: 'tool_use', id: '1', name: 'Read', input: { file_path: '/w/a' } }] } }
  const result = (content: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: '1', is_error: true, content }] } })
  for (const row of [call, call, result('Exit code 1\nboom'), result("The user doesn't want to proceed")]) addRow(tally, row)
  const stats = statsOf(tally)
  expect([stats.calls, stats.failed, stats.denied]).toEqual([1, 1, 1])
  expect(stats.files).toEqual([{ path: '/w/a', reads: 1, writes: 0 }])
})

test('rows: skills, error kinds, slow calls and edited lines', () => {
  const tally = newTally()
  const use = (id: string, name: string, input: Record<string, unknown>) => ({
    type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id, name, input }] },
  })
  const done = (id: string, content: string, is_error: boolean, toolUseResult?: unknown) => ({
    type: 'user', timestamp: '2026-01-01T00:00:30Z', toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content }] },
  })
  addRow(tally, use('1', 'Skill', { skill: 'rex' }))
  addRow(tally, { type: 'user', isMeta: true, invokedSkill: { name: 'rex' }, sourceToolUseID: '1' })
  addRow(tally, { type: 'user', isMeta: true, invokedSkill: { name: 'rex' } }) // typed as /rex
  addRow(tally, use('2', 'Bash', { command: 'cd /w && X=1\nnope --now', description: 'Try it' }))
  addRow(tally, done('2', 'Exit code 127 command not found: nope', true))
  addRow(tally, use('4', 'Agent', { prompt: 'Look around' }))
  addRow(tally, done('4', 'ok', false))
  addRow(tally, done('3', 'ok', false, { structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }] }))
  const stats = statsOf(tally)
  expect(stats.skills).toEqual([{ name: 'rex', count: 2 }])
  expect(stats.errors).toEqual([{ name: 'command not found', count: 1 }])
  expect(stats.tools.find(one => one.name === 'Bash')?.failed).toBe(1)
  expect(stats.slow).toEqual([{ name: 'nope', what: '--now', ms: 30_000 }])
  expect([stats.added, stats.removed]).toEqual([2, 1])
})

test('time goes to the model or its tools, and waits for a person or an agent to neither', () => {
  const tally = newTally()
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`
  const say = (type: string, minute: number, content: string | { type: string; id?: string; name?: string; tool_use_id?: string }[]) =>
    addRow(tally, { type, timestamp: at(minute), message: { content } })
  say('user', 0, 'go')
  say('assistant', 2, [{ type: 'tool_use', id: '1', name: 'Read' }])
  say('user', 5, [{ type: 'tool_result', tool_use_id: '1' }])
  say('assistant', 6, 'done')
  say('user', 10, 'more')
  say('assistant', 11, 'ok')
  addRow(tally, { type: 'user', isMeta: true, timestamp: at(50), message: { content: 'a notification' } })
  say('assistant', 51, [{ type: 'tool_use', id: '2', name: 'Agent' }, { type: 'tool_use', id: '3', name: 'AskUserQuestion' }])
  say('user', 55, [{ type: 'tool_result', tool_use_id: '2' }])
  say('user', 58, [{ type: 'tool_result', tool_use_id: '3' }])
  expect(tally.time).toEqual({ thinking: 5 * 60_000, tools: 3 * 60_000 })
})

test('background work runs until its notification', () => {
  const tally = newTally()
  const start = (id: string) => {
    addRow(tally, { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm run dev' } }] } })
    addRow(tally, { type: 'user', toolUseResult: { backgroundTaskId: `b${id}` }, message: { content: [{ type: 'tool_result', tool_use_id: id }] } })
  }
  start('1')
  start('2')
  addRow(tally, { type: 'queue-operation', content: '<task-id>b1</task-id><status>completed</status>' })
  expect(statsOf(tally).running.map(one => one.what)).toEqual(['run dev'])
})

test('risks, commits and tests', () => {
  const names = (script: string) => readShell(script, '/').risks.map(risk => risk.name)
  expect(names('rm -rf x; rm y; git -C /r push --force; git reset --hard; sudo ls; ssh a@web1 ls; git status')).toEqual([
    'rm -r', 'git push -f', 'git reset', 'sudo ls', 'ssh web1',
  ])
  expect(readShell('git -C /r commit -m x && git commit -m y', '/').commits).toBe(2)
  expect(readShell('.venv/bin/python -m unittest discover tests | tail', '/').test).toBe('python unittest discover')
  expect(readShell('npm run test; npm run dev', '/').test).toBe('npm run test')
  expect(readShell('cat tests.md', '/').test).toBe(undefined)
})

test('urls: opened by tools, or found by searches', () => {
  const tally = newTally()
  const call = (id: string, name: string, input: Record<string, unknown>) =>
    addRow(tally, { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
  call('1', 'Bash', { command: 'B=https://u:pw@a.io; curl -s "$B/x?y=1#z"; curl $NOPE/q; rg https://no.io; curl https://$H/x' })
  call('2', 'WebFetch', { url: 'https://b.io/docs', prompt: 'p' })
  call('3', 'mcp__chrome__browser_batch', { actions: [{ url: 'https://b.io/docs' }] })
  addRow(tally, { type: 'user', toolUseResult: { results: ['text', { content: [{ url: 'https://c.io/' }, { url: 'https://b.io/docs' }] }] }, message: { content: [] } })
  const { urls, urlsUsed, urlsFound } = statsOf(tally)
  expect(urls).toEqual([{ url: 'https://b.io/docs', uses: 2 }, { url: 'https://a.io/x?y=1', uses: 1 }, { url: 'https://c.io/', uses: 0 }])
  expect([urlsUsed, urlsFound]).toEqual([2, 1])
})

test('turns: work belongs to the prompt before it, and repeated usage counts once', () => {
  const tally = newTally()
  const time = (s: number) => `2026-01-01T00:00:${String(s).padStart(2, '0')}Z`
  const say = (s: number, content: string, kind?: string) =>
    addRow(tally, { type: 'user', timestamp: time(s), origin: kind === undefined ? undefined : { kind }, message: { content } })
  const reply = (s: number, id: string, output_tokens: number, content: { type: string; id?: string; name?: string; text?: string }[]) =>
    addRow(tally, { type: 'assistant', timestamp: time(s), message: { id, usage: { output_tokens }, content } })
  say(0, '<command-name>/clear</command-name>')
  say(1, 'build it', 'human')
  reply(5, 'a', 50, [{ type: 'text', text: 'ok' }])
  reply(6, 'a', 50, [{ type: 'tool_use', id: '1', name: 'Read' }])
  say(7, '<task-notification>x</task-notification>', 'task-notification')
  reply(9, 'b', 10, [{ type: 'text', text: 'done' }])
  expect(statsOf(tally).turns).toEqual([{ prompt: 'build it', ms: 8000, calls: 1, tokens: 60 }])
})

test('a loop is three failures running, and one success ends it', () => {
  const tally = newTally()
  const run = (id: string, is_error: boolean) => {
    addRow(tally, { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `npm test ${id}` } }] } })
    addRow(tally, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: 'Exit code 1' }] } })
  }
  for (const id of ['1', '2', '3']) run(id, true)
  expect(statsOf(tally).loops).toEqual([{ name: 'npm', count: 3 }])
  run('4', false)
  expect(statsOf(tally).loops).toEqual([])
})

test('wrappers with flags still show the command they run', () => {
  const names = (script: string) => readShell(script, '/').commands
  expect(names('sudo -u bob rm -rf x; xargs -n 1 -0 wc; timeout 5s curl x; env -i A=1 node y; time -p make')).toEqual(['rm', 'wc', 'curl', 'node', 'make'])
  expect(readShell('sudo -u bob rm -rf x', '/').risks).toEqual([{ name: 'sudo rm', command: 'rm -rf x' }])
  expect(readShell('curl "https://a.io?q=b@c.io"', '/').urls).toEqual(['https://a.io?q=b@c.io'])
})

test("a script's permission error is a failure, not a denial", () => {
  const tally = newTally()
  const fail = (content: string) => addRow(tally, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', is_error: true, content }] } })
  fail('Exit code 126 (eval):1: permission denied: ./run.sh')
  fail('Permission to use Bash has been denied.')
  expect([tally.failed, tally.denied, [...tally.errors.keys()]]).toEqual([1, 1, ['permission denied']])
})

test('time after Esc or a local command is nobody\'s', () => {
  for (const text of ['[Request interrupted by user]', '<command-name>/model</command-name>']) {
    const tally = newTally()
    const say = (minute: string, content: string) => addRow(tally, { type: 'user', timestamp: `2026-01-01T00:${minute}:00Z`, message: { content } })
    say('00', 'go')
    say('01', text)
    say('31', 'go on')
    expect(tally.time).toEqual({ thinking: 60_000, tools: 0 })
  }
})

test('a digest survives fences and rejects junk', () => {
  expect(parseDigest('```json\n{"summary":"s","problems":[],"hosts":[]}\n```')?.summary).toBe('s')
  expect(parseDigest('sorry')).toBe(null)
})

test('an agent that reports by tool says so in plain text', () => {
  const tally = newTally()
  const content = [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: '1', name: 'SubagentHandback', input: { message: '## Result\n**Found** it.' } }]
  addRow(tally, { type: 'assistant', message: { content } })
  expect(statsOf(tally).said).toBe('Result Found it.')
})

test('thinking fills the context, once a reply, on models that keep it', () => {
  const tally = newTally()
  const say = (id: string, model: string, thinking_tokens: number) => addRow(tally, {
    type: 'assistant', message: { id, model, usage: { output_tokens: 900, output_tokens_details: { thinking_tokens } }, content: [] },
  })
  say('a', 'claude-opus-5-5', 300)
  say('a', 'claude-opus-5-5', 500)
  say('b', 'claude-haiku-4-5', 700)
  expect(statsOf(tally).hogs).toEqual([{ name: 'thinking', count: 500 }])
})

test('an agent resumed hours after reporting was not thinking meanwhile, and <tagged> prompts still count', () => {
  const tally = newTally()
  const row = (type: string, time: string, message: object) => addRow(tally, { type, timestamp: `2026-01-01T${time}:00Z`, message })
  row('user', '00:00', { content: '<task>look</task>' })
  row('assistant', '00:01', { id: 'a', usage: { output_tokens: 500 }, content: [{ type: 'tool_use', id: '1', name: 'SubagentHandback', input: { message: 'Done' } }] })
  row('user', '00:01', { content: [{ type: 'tool_result', tool_use_id: '1' }] })
  row('user', '03:00', { content: 'and again' })
  expect(tally.time).toEqual({ thinking: 60_000, tools: 0 })
  expect(workOf(tally)).toEqual({ calls: 1, failed: 0, ms: 60_000, tokens: 500 })
})

test('a URL continued on the next line stays whole, and escapes in quotes part two', () => {
  expect(readShell('curl https://a.io/first/part\\\n/second?x=1 \\\n  -o x', '/').urls).toEqual(['https://a.io/first/part/second?x=1'])
  expect(readShell('printf "x"; python3 -c "see https://a.io/one\\nhttps://b.io/two\\n"', '/').urls).toEqual(['https://a.io/one', 'https://b.io/two'])
})

test('a call moved to the background is timed to its end, and one that was stopped is not timed', () => {
  const tally = newTally()
  const row = (type: string, time: string, rest: object) => addRow(tally, { type, timestamp: `2026-01-01T00:${time}Z`, ...rest })
  for (const [id, command] of [['1', 'make all'], ['2', 'npm run dev']]) {
    row('assistant', '00:00', { message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
    row('user', '00:15', { toolUseResult: { backgroundTaskId: `b${id}` }, message: { content: [{ type: 'tool_result', tool_use_id: id }] } })
  }
  expect(tally.slow).toEqual([])
  row('queue-operation', '03:00', { content: '<task-id>b1</task-id><status>completed</status>' })
  row('queue-operation', '09:00', { content: '<task-id>b2</task-id><status>killed</status>' })
  expect(statsOf(tally).slow).toEqual([{ name: 'make', what: 'all', ms: 180_000 }])
  expect(statsOf(tally).running).toEqual([])
})

test('a path takes one row, and one with a wildcard is no file', () => {
  const long = splitPath(`/w/some/folder/${'x'.repeat(80)}.ts`, '/w', 40)
  expect([long.name.length, long.folder]).toEqual([40, ''])
  expect(splitPath('/w/src/deep/a.ts', '/w', 40)).toEqual({ name: 'a.ts', folder: 'src/deep' })
  expect(readShell('D=/x/*/y; cat $D/a.md /x/b.md', '/').reads).toEqual(['/x/b.md'])
})

import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-lens',
  component: 'Pane',
  requestId: 'session-lens',
  props: { title: 'Session lens', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const VIEW = {
  stats: {
    calls: 3, failed: 1, denied: 0, added: 9, removed: 2,
    tools: [{ name: 'mcp__chrome__navigate', count: 2, failed: 1 }],
    errors: [{ name: 'timed out', count: 1 }],
    skills: [{ name: 'rex', count: 1 }],
    time: { claude: 120_000, tools: 60_000, you: 60_000 },
    hogs: [{ name: 'big.md', count: 22_000 }],
    running: [{ name: 'npm', what: 'run dev', at: 1_000 }],
    risks: [{ name: 'git push', command: 'git push origin' }], riskCount: 1,
    tests: { what: 'go test', isFailed: false, editsSince: 3 }, commits: 2,
    turns: [{ prompt: 'fix the proxy', ms: 120_000, calls: 7, tokens: 5_400 }], turnCount: 1,
    urls: [{ url: 'https://docs.example.com/proxy', uses: 2 }, { url: 'https://found.example.com', uses: 0 }], urlsUsed: 1, urlsFound: 1,
    loops: [{ name: 'npm', count: 3 }],
    slow: [{ name: 'make', what: 'all', ms: 95_000 }],
    hosts: [{ name: 'web1', count: 4 }, { name: 'file.json', count: 1 }],
    commands: [{ name: 'rg', count: 2 }],
    files: [{ path: '/w/src/a.ts', reads: 2, writes: 1 }],
    failures: [],
  },
  figures: { ms: 3_900_000, usd: 1.5, percent: 34, at: 841_000, git: { branch: 'main', count: 1, dirty: [' M a.ts'] }, cache: { expiresAt: 841_000 + 42 * 60_000 },
    limits: [
      { kind: 'five_hour', percent: 80, resetsAt: 841_000 + 2.5 * 3_600_000 },
      { kind: 'seven_day', percent: 10, resetsAt: 841_000 + 3.5 * 86_400_000 },
    ] },
  digest: {
    title: 'proxy-fix',
    summary: 'Fixing the proxy.',
    problems: [{ title: 'Port in use', detail: 'killed the old server', status: 'fixed' }],
    hosts: [{ host: 'web1', note: 'web server' }, { host: 'file.json', note: '' }],
  },
  phase: 'idle',
}

test('the pane draws counts and digest, and hides hosts Haiku rejected', async ($, on) => {
  let opened = ''
  let tab = 'URLs'
  mock.store(on)
  on('state.set', (_, e) => {
    if (e.key === 'tab') tab = String(e.value)
    else opened = String(e.value)
    return { value: { isSet: true, version: 2 } }
  })
  on('state.get', (_, e) => ({
    value: e.key === 'view' ? { value: { shape: 'view-7', value: VIEW }, version: 1 } : { value: e.key === 'tab' ? tab : opened, version: 1 },
  }))
  on('session.root', () => ({ value: '/w' }))
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    opened = ''
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const text of [/Fixing the proxy/, /^proxy-fix$/, /1h 5m · \$1\.50 · 3 calls · \+9 −2/, /^claude 2m$/, /cache 42m · big\.md 22k/, /5h full in 37m · 7d 10%/, /latest 2m · 7 calls · 5k tokens/,
      /stuck: npm ×3 · timed out ×1/, /npm 14m/, /3 edits since · go test/, /uncommitted on main · 2 commits/, /timed out ×1/, /^make\s+all$/]) {
      expect(await ui.find({ type: 'Text', text })).toBeDefined()
    }
    expect(await ui.find({ type: 'Text', text: /1 failed/ })).toBe(undefined)
    await ui.press({ key: 'tools' })
    expect(opened).toBe('tools')
    await ui.unmount()

    const lists = { URLs: /1 opened · 1 from searches/, Files: /^a\.ts\s+src$/, Commands: /^rg$/, Hosts: /web server/, Problems: /Port in use/ }
    for (const [name, text] of Object.entries(lists)) {
      const before = await $.ui.mount({ ...PANE, surface })
      await before.press({ key: `tab-${name}` })
      await before.unmount()
      const after = await $.ui.mount({ ...PANE, surface })
      expect(await after.find({ type: 'Text', text })).toBeDefined()
      expect(await after.find({ type: 'Text', text: /file\.json/ })).toBe(undefined)
      await after.unmount()
    }
  }
})

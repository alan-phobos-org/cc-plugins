# session-lens

Press **Ctrl+P** (or run `/lens`) to open or close a side pane that summarises the current Claude Code session.

```
proxy-fix ─────────────────────────────────────────
Tracing the timeout to a stale upstream; the fix is
in, tests still to run.
1h 5m · $1.50 · 42 calls · +90 −12

Time ───────────── claude 22m · tools 9m · you 14m
███████████████████████████████████████████████████
npm  test -- --watch=false                       2m

▸ context   34%  cache 42m · server.log 22k · rg 9k
▸ limits    61%  5h 18% · 7d 61% · resets 2d 4h
  running     ·
▸ errors      3  stuck: npm ×3
  tests    fail  2 edits since · npm test

URLs  Files  Commands  Hosts  Problems 1
──────────────────────────── 3 opened · 8 from searches
docs.example.com/proxy/timeouts
```

Install it at the prompt of a terminal session:

```
/plugin install session-lens --marketplace alan-phobos-org/cc-plugins
```

## Reading it

- **Time** is split between Claude, tools and you, with the slowest calls below. Tool time includes waits for approval.
  Gaps of over five minutes before you reply count for nobody.
- **One line each** for context, limits, running, turns, risky, errors, tests, git, tools and skills. Click a ▸ line to
  open or close it. The lines never come or go, so nothing below them jumps.
- **Tabs** for URLs, files, commands, hosts and problems (● open, ✓ fixed). The choice is kept for later sessions.

| Line | Worth knowing |
| --- | --- |
| context | What filled the window since the last compaction, at about four characters a token, and how long the prompt cache has left |
| limits | Says when a limit will run out, if that comes before its reset, once 15% of its window has passed |
| errors | "Stuck" means three failures running, with no success since your last prompt |
| tests | Says "ran", not "passed": a piped command hides its exit code. Edits by inline scripts are not counted |

## How it works

A script reads the session log, subagents included, and parses the shell commands; that gives the counts. Haiku writes
the title, summary and problems, and labels the hosts, from a condensed log with credentials masked (best effort). It
reads only what is new, when the pane opens and after each turn while it is open. The only thing sent anywhere is that
condensed log, to Claude, over the session's own connection. Closed, the mod does nothing.

Ctrl+P replaces the prompt's "previous history" key; the up arrow still does that. The pane docks on the right in the
fullscreen layout (`"tui": "fullscreen"`) from 110 columns, and sits above the prompt otherwise.

# session-lens

Press **Ctrl+P** (or run `/lens`) to open or close a side pane that summarises the current Claude Code session.

```
proxy-fix ─────────────────────────────────────────
Tracing the timeout to a stale upstream; the fix is
in, tests still to run.
1h 5m · $1.50 · 42 calls · +90 −12
All  Main  1 running · 6 done

Time, all agents ────────── thinking 22m · tools 9m
███████████████████████████████████████████████████
npm  test -- --watch=false                       2m

▸ context   34%  cache 42m · thinking 24k · rg 9k
▸ limits    61%  5h 18% · 7d 61% · resets 2d 4h
  running     ·
▸ errors      3  stuck: npm ×3
  tests    fail  2 edits since · npm test

Problems 1  URLs  Hosts  Files  Commands  Agents
───────────────────────────────────────────── 1 open
● Proxy times out after 30 s
  Stale upstream address; config fixed, not retested
```

Install it at the prompt of a terminal session:

```
/plugin install session-lens --marketplace alan-phobos-org/cc-plugins
```

## Reading it

- **All, Main** and one agent: the row under the summary turns the whole pane to everyone's figures, the main agent's, or
  those of the agent picked in the Agents tab. Limits and git stay the session's.
- **Time** is split between thinking and tools, with the slowest calls below. Tool time includes waits for approval; waits
  for you, or for an agent, count for neither. Agents work side by side, so their sum can exceed the clock.
- **One line each** for context, limits, running, turns, risky, errors, tests, git, tools and skills. Click a ▸ line to
  open or close it. The lines never come or go, so nothing below them jumps.
- **Tabs** for problems (● open, ✓ fixed), URLs, hosts, files, commands and agents. The choice is kept for later sessions.
  Agents lists those running, then any that failed, then the latest eight done; "more" shows the rest. ⧉ beside a URL copies all of it.
  Click a file to open it: pictures and PDFs in their viewer, anything else in the default text editor.
  With [md-lens](../md-lens), markdown opens in its pane, which takes this one's place.

| Line | Worth knowing |
| --- | --- |
| context | What filled the window since the last compaction, and how long the prompt cache has left. Thinking is the exact count; the rest is at about four characters a token, and leaves out the system prompt and tool definitions |
| limits | Says when a limit will run out, if that comes before its reset, once 15% of its window has passed |
| errors | "Stuck" means three failures running, with no success since your last prompt |
| git | Opens to the files not committed and the last 10 commits |
| tests | Says "ran", not "passed": a piped command hides its exit code. Edits by inline scripts are not counted |

## How it works

A script reads the session log, subagents included, and parses the shell commands; that gives the counts. Haiku writes
the title, summary and problems, and labels the hosts, from a condensed log with credentials masked (best effort). It
reads only what is new, when the pane opens and after each turn while it is open. The only thing sent anywhere is that
condensed log, to Claude, over the session's own connection. Closed, the mod does nothing.

To have another model write the summary, set `SL_MODEL` to an alias or a full model id: `SL_MODEL=sonnet claude` for one
session, or `"env": { "SL_MODEL": "sonnet" }` in `~/.claude/settings.json` for all.

Ctrl+P replaces the prompt's "previous history" key; the up arrow still does that. The pane docks on the right in the
fullscreen layout (`"tui": "fullscreen"`) from 110 columns, and sits above the prompt otherwise.

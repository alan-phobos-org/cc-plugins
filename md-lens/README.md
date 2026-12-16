# md-lens

Press **Ctrl+L** (or run `/md`) to open or close a side pane that finds markdown files and draws them. `/md docs/guide.md`
opens one.

```
Files  guide.md  Contents          561 words · 3 min
────────────────────────────────────────────────────
Proxy guide
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Restart the proxy after each change.

Option   Default  What it does
─────────────────────────────────────────────────
port        8080  Where it listens
timeout       30  Seconds to wait before giving up
                  on the upstream
```

Install it at the prompt of a terminal session:

```
/plugin install md-lens --marketplace alan-phobos-org/cc-plugins
```

- **Files** lists the project's markdown, latest change first: what git knows of, or else five folders deep. Type `/` and
  some words to narrow it.
- **Pages** are redrawn when their file changes. A link to another markdown file opens in the pane, and `b` goes back.
- **Contents** lists the headings; pick one to jump to it.
- With [session-lens](../session-lens), a markdown file clicked in its Files tab opens here. Only one of the two panes is
  open at a time.

| Key | Does |
| --- | --- |
| `/` | find a file, or a heading in Contents |
| `↑` `↓` `enter` | pick and open; in a page, the arrows scroll |
| `c`, `f` | contents, files |
| `g`, `G` | top, end |
| `b` | back |
| `e` | open in the default text editor |

The keys work while the pane has the keyboard: it takes it on opening if the prompt is empty, or at a click. Esc gives it
back. Ctrl+L replaces the prompt's own use of that key.

Claude Code draws the text itself, so it has your theme and highlighting; the pane adds the headings, tables and rules,
which have to fit its width. Pictures appear as their names, and pages stop at 90,000 characters. Nothing leaves your
machine.

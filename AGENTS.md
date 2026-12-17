# Working on these plugins

Each folder is a Claude Code mod. Before committing, run `claude plugin validate <folder>` and `claude plugin test <folder>`,
then look at it: `claude --plugin-dir <folder>`.

To release, bump the `version` of each plugin that changed, then tag `main`: `git tag v1.2.3 && git push origin v1.2.3`. CI
tests the plugins and attaches one zip holding them all to a GitHub release. `.gitattributes` lists what the zip leaves out.

Learned the hard way:

- The engine follows `$` across files only into `function` declarations, and `read`/`update` only take an atom declared
  in the same file.
- A `ui.key` hook has 50 ms to answer; start slow work without awaiting it.
- Bump the atom's `shape` when the stored view changes.
- Session logs repeat a reply's usage on each of its rows, and end an absence with `isMeta` rows.
- Where a terminal does not announce hyperlinks, a `Link` draws its whole address after the label: hold it to one row.
- A subagent's log ends on a `SubagentHandback` result, not on a reply.
- The engine's markdown tables do not fit a pane: draw them. Set no `paddingRight` without taking it off what is drawn.
- A pane is its own plugin's to close, so two that take turns each close on the other's `ui.open`.
- Hooks on `ui.key`, `ui.press` and the like hear another plugin's only with `plugin` in the matcher.
- Never commit `.claude-plugin/types/`, real session logs, or real hosts and paths in tests.

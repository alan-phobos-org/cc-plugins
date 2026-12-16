# Working on these plugins

Each folder is a Claude Code mod. Before committing, run `claude plugin validate <folder>` and `claude plugin test <folder>`,
then look at it: `claude --plugin-dir <folder>`.

Learned the hard way:

- The engine follows `$` across files only into `function` declarations, and `read`/`update` only take an atom declared
  in the same file.
- A `ui.key` hook has 50 ms to answer; start slow work without awaiting it.
- Bump the atom's `shape` when the stored view changes.
- Session logs repeat a reply's usage on each of its rows, and end an absence with `isMeta` rows.
- Never commit `.claude-plugin/types/`, real session logs, or real hosts and paths in tests.

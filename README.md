# cc-plugins

Plugins for [Claude Code](https://code.claude.com/docs/en/plugins/mods/overview).

| Plugin | What it does |
| --- | --- |
| [session-lens](session-lens) | Ctrl+P toggles a side pane summarising the session: time, context, limits, URLs, files, commands and problems |
| [md-lens](md-lens) | Ctrl+L toggles a side pane that finds markdown files and draws them |

Install either at the prompt of a terminal session:

```
/plugin install session-lens --marketplace alan-phobos-org/cc-plugins
/plugin install md-lens --marketplace alan-phobos-org/cc-plugins
```

Without access to GitHub, use the zip from a [release](https://github.com/alan-phobos-org/cc-plugins/releases). Unzip it
somewhere permanent, as the plugins are read from that folder, then run in a shell:

```
claude plugin marketplace add ./cc-plugins
claude plugin install session-lens@cc-plugins
claude plugin install md-lens@cc-plugins
```

# Claude Sessions

A VS Code sidebar for running many Claude Code sessions at once. It replaces a row of terminal tabs with a list you can sort, name and park, and it brings your sessions back after a reboot.

## What it does

- **One-click sessions**: start a session in the current folder, a folder you pick, a new git worktree, or with a first prompt.
- **Live state**: each row shows whether Claude is working, needs you (a permission prompt or question), or is done. The activity bar badge counts the sessions that need you.
- **Status groups**: Active, On hold, Winding down and Done. A Winding down session closes on its own after a quiet period.
- **Auto names and types**: Haiku names each new session and tags it Issue, Bug or Misc. You can rename (F2) or retype it at any time.
- **Briefs**: when you come back to a session after a few hours, a short "since you left" brief shows what happened.
- **Survives reloads and reboots**: sessions run in a private tmux server, so reloading the window keeps them running. After a reboot, Active sessions are offered back with `claude --resume`.
- **Private notes and micro to-dos**: notes stay in VS Code and are never sent to Claude.
- **Token usage view**: cost and cache use per session, model and day.

## Requirements

- **macOS** (the only platform it has been tested on)
- **VS Code** 1.95 or later
- **Claude Code** (`claude` on your PATH, logged in)
- **tmux**: `brew install tmux`
- **python3**: the hooks that report session state run on it (the macOS system Python works)

## Install

1. Download `claude-sessions.vsix` from the [latest release](https://github.com/MichelleCamerlynck/claude-sessions/releases/latest).
2. Install it: `code --install-extension claude-sessions.vsix`
3. Run **Developer: Reload Window**.
4. Open **Claude Sessions** in the activity bar and click **+**.

To update, install the new `.vsix` the same way and reload.

## How live state works

Sessions start with `claude --settings <file>`. That file adds hooks that write each session's state to `~/.claude/vscode-sessions/live/<session-id>.json`. The hooks only apply to sessions this extension starts. Your own Claude Code settings and hooks are not changed.

If your own hooks already write those files, turn the bundled ones off with `claudeSessions.liveStateHooks: false`.

## Costs

Naming, briefs and summaries call `claude -p --model haiku` in the background. These calls are small, but they count against your own Claude usage.

## Settings

Search for `claudeSessions` in VS Code settings. The useful ones:

- `claudeSessions.defaultFolder`: where new sessions start (defaults to the workspace folder)
- `claudeSessions.restoreOnStartup`: `prompt`, `auto` or `never`
- `claudeSessions.windDownHours`, `claudeSessions.staleHours`, `claudeSessions.briefAfterHours`
- `claudeSessions.usagePrices`: prices used by the Token usage view

## Shortcuts

When the sidebar has focus:

- `F2`: rename
- `Ctrl+Alt+N`: new session
- `Ctrl+Alt+A` / `H` / `W` / `D`: set status to Active / On hold / Winding down / Done
- `Ctrl+Alt+T`: change type

Anywhere: `Ctrl+Alt+J` jumps to the next session that needs you, and `Ctrl+Alt+B` toggles the list.

## Optional integrations

These are my own tools. The extension works without them, and their buttons and menu items stay hidden when they aren't there.

- **orcha**: work-item folders under `.claude/orcha.local`. Shows the item's next step, PRs and docs above the terminal.
- **Day Planner** and **Review Desk**: separate VS Code extensions that are not published.
- **Micro to-do MCP server**: lets Claude add to the sidebar's to-do list. Register it with `claude mcp add -s user claude-sessions-todos -- node <extension folder>/out/mcp.js`.

## Build from source

```bash
npm install
npm test               # unit tests plus tmux integration tests
npm run install-local  # build, package and install the .vsix
```

## Feedback

Issues and pull requests are welcome. I review everything before it lands on `main`.

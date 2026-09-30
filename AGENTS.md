# Claude Sessions VS Code extension

Personal VS Code extension that manages Claude Code terminal sessions. Design and milestones: `plans.local/design.md` (gitignored, local only). Visual source of truth: https://claude.ai/artifact/9t1PNaTx2viW2GzHt9GD8e (when code and mockup disagree on anything visual, the mockup wins).

## Layout

- `src/extension.ts`: activation, commands, new-session flows
- `src/sessionStore.ts`: session records, one JSON per session under the extension's `globalStorageUri/records/`
- `src/terminalManager.ts`: creates terminals, maps session id to terminal, builds the `claude` command
- `src/sessionsView.ts`: the webview view provider and its message protocol
- `media/sessions.js`, `media/sessions.css`: the webview UI (plain JS, no build step)

## Commands

```bash
npm install           # once
npm run compile       # type-check and build to out/
npm run install-local # compile, package claude-sessions.vsix, install into VS Code
```

After `install-local`, run "Developer: Reload Window" in VS Code.

## Rules

- Records have one writer: the extension. Hook-written live state lives in separate files (milestone 3).
- Keep unknown record fields when rewriting a record.
- Notes are private: never send them to a terminal or write them under `~/.claude`.
- Webview colours come from VS Code theme variables; only state dots and type badges use fixed colours from the mockups.

## Outside this repo

- **Live state comes from a Claude Code hook.** `~/.claude/claude-tab-state.sh` writes `~/.claude/vscode-sessions/live/<session-id>.json` (`state`, `title`, `updatedAt`) for sessions whose env has `CLAUDE_SESSIONS_ID`. Without it every row stays idle.
- **tmux** must be on the PATH. Sessions run on a private server: `tmux -L claude-sessions`.

# Claude Sessions VS Code extension

Personal VS Code extension that manages Claude Code terminal sessions. Design and milestones: `plans.local/design.md` (gitignored, local only). Visual source of truth: https://claude.ai/artifact/9t1PNaTx2viW2GzHt9GD8e (when code and mockup disagree on anything visual, the mockup wins).

## Layout

- `src/extension.ts`: activation, commands, new-session flows
- `src/sessionStore.ts`: session records, one JSON per session under the extension's `globalStorageUri/records/`
- `src/terminalManager.ts`: creates terminals, maps session id to terminal, builds the `claude` command
- `src/sessionsView.ts`: the webview view provider and its message protocol
- `media/sessions.js`, `media/sessions.css`: the webview UI (plain JS, no build step)
- `src/tmux.ts`, `src/ptyBridge.ts`: the private tmux server and the pty that attaches the selected session to the xterm pane
- `src/actions.ts`: status, type, rename and delete operations
- Pure logic, unit tested: `claudeCommand.ts`, `naming.ts`, `lifecycle.ts`, `ordering.ts`, `restore.ts`, `fileLinks.ts`, `transcripts.ts`, `liveState.ts`

## Commands

```bash
npm install           # once
npm run compile       # type-check and build to out/
npm test              # unit tests plus tmux integration tests on a throwaway tmux server
npm run install-local # compile, package claude-sessions.vsix, install into VS Code
```

After `install-local`, run "Developer: Reload Window" in VS Code.

- Externally callable: `claudeSessions.sendToSession({ sessionId, text })` pastes one line into a session's tmux pane once it is not busy, and resolves `'sent' | 'closed' | 'unknown'`.

## Rules

- Records have one writer: the extension. Hook-written live state lives in separate files (milestone 3).
- Keep unknown record fields when rewriting a record.
- Webview colours come from VS Code theme variables; only state dots and type badges use fixed colours from the mockups.

## Outside this repo

- **Live state comes from Claude Code hooks.** `media/hooks/live-state.py` writes `~/.claude/vscode-sessions/live/<session-id>.json` (`state`, `title`, `updatedAt`, `transcriptPath`) for sessions whose env has `CLAUDE_SESSIONS_ID`. Sessions start with `claude --settings <globalStorage>/hook-settings.json`, built by `src/hookSettings.ts`. `claudeSessions.liveStateHooks: false` turns them off for setups whose own hooks write these files. Without either, every row stays idle.
- **tmux** must be on the PATH. Sessions run on a private server: `tmux -L claude-sessions`.

## Tests

- `node:test`, no framework. Pure logic lives in modules without a `vscode` import (`claudeCommand.ts`, `naming.ts`, `lifecycle.ts`, `liveState.ts`, `sessionStore.ts`) so it runs under plain Node.
- The store and tmux wrapper are tested against a real temp folder and a real tmux server on a throwaway socket. Don't replace those with mocks.

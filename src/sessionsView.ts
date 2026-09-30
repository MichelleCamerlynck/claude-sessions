import * as crypto from 'crypto';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { SessionActions } from './actions';
import { AttentionInput, isStale, needsAttention, nextNeedingAttention } from './attention';
import { resolveFileRef } from './fileLinks';
import { effectiveState, interruptsTurn, windDownAction } from './lifecycle';
import { Live, readLive } from './liveState';
import { newestTitle, pickDisplayName } from './naming';
import { sessionsToRestore } from './restore';
import { containsInterrupt, lastCustomTitle, readRange } from './transcripts';
import { PtyBridge } from './ptyBridge';
import { SessionStatus, SessionStore, SessionType } from './sessionStore';
import { Tmux } from './tmux';

type ViewMessage =
  | { type: 'ready' }
  | { type: 'newSession' }
  | { type: 'newSessionMenu' }
  | { type: 'select'; id: string }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'openLink'; url: string }
  | { type: 'setStatus'; id: string; status: SessionStatus }
  | { type: 'setType'; id: string; value: SessionType | null }
  | { type: 'saveNotes'; id: string; notes: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'delete'; id: string }
  | { type: 'clearDone' }
  | { type: 'move'; id: string; beforeId: string | null; status: SessionStatus }
  | { type: 'checkLinks'; requestId: number; candidates: string[] }
  | { type: 'openFile'; text: string };

function pathExists(candidate: string): boolean {
  return fs.existsSync(candidate);
}

const POLL_MS = 2000;

export class SessionsView implements vscode.WebviewViewProvider {
  static readonly id = 'claudeSessions.sessions';
  readonly actions: SessionActions;
  private view?: vscode.WebviewView;
  private readonly bridge: PtyBridge;
  private live = new Map<string, Live>();
  private running = new Set<string>();
  private readonly transcriptOffsets = new Map<string, number>();
  private readonly renamedInClaude = new Map<string, Live>();
  private readonly interruptedAt = new Map<string, string>();
  private refreshQueued?: NodeJS.Timeout;
  private readonly pendingRenames = new Map<string, string>();
  private selected?: string;
  private readonly poll: NodeJS.Timeout;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: SessionStore,
    private readonly tmux: Tmux,
    private readonly resume: (id: string) => Promise<void>,
  ) {
    this.actions = new SessionActions(store, tmux, (id) => this.displayName(id));
    this.bridge = new PtyBridge(
      tmux,
      (data) => this.view?.webview.postMessage({ type: 'output', data }),
      () => this.refresh(),
    );
    store.onDidChange(() => {
      if (this.selected && !store.get(this.selected)) this.deselect();
      this.scheduleRefresh();
    });
    this.poll = setInterval(() => this.refresh(), POLL_MS);
  }

  get selectedId(): string | undefined {
    return this.selected;
  }

  dispose(): void {
    clearInterval(this.poll);
    this.bridge.detach();
  }

  async select(id: string): Promise<void> {
    this.selected = id;
    this.store.update(id, { seenAt: new Date().toISOString() });
    await this.refresh();
    if (!this.running.has(id)) {
      await this.resume(id);
      await this.refresh();
    }
    if (this.running.has(id) && this.bridge.attached !== id) {
      this.view?.webview.postMessage({ type: 'reset' });
      this.bridge.attach(id);
    }
    this.view?.webview.postMessage({ type: 'focusTerminal' });
  }

  async refresh(): Promise<void> {
    const previous = new Map([...this.running].map((id) => [id, this.stateOf(id)]));
    this.running = await this.tmux.running();
    this.live = new Map(this.store.all().map((record) => [record.id, readLive(record.id)]));
    this.watchTranscripts();
    this.markSelectedSeen();
    await this.applyLifecycle(previous);
    this.flushRenames();
    this.render();
  }

  private noteInterrupt(keystroke: string): void {
    const id = this.bridge.attached;
    if (!id || !interruptsTurn(keystroke, this.stateOf(id))) return;
    this.interruptedAt.set(id, new Date().toISOString());
    this.render();
  }

  private activityAt(id: string): string | undefined {
    const times = [this.live.get(id)?.updatedAt, this.interruptedAt.get(id)].filter((time): time is string => Boolean(time));
    return times.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  }

  private markSelectedSeen(): void {
    const id = this.selected;
    if (!id || !this.view?.visible) return;
    const activity = this.activityAt(id);
    const seen = this.store.get(id)?.seenAt;
    if (activity && (!seen || Date.parse(activity) > Date.parse(seen))) this.store.update(id, { seenAt: new Date().toISOString() });
  }

  private attentionInputs(): AttentionInput[] {
    return this.store.all().map((record) => ({
      id: record.id,
      status: record.status,
      running: this.running.has(record.id),
      state: this.stateOf(record.id),
      activityAt: this.activityAt(record.id),
      seenAt: record.seenAt,
    }));
  }

  findOpenSession(slug: string, sessionName: string | undefined): string | undefined {
    const open = this.store.all().filter((record) => record.status !== 'done');
    return (
      open.find((record) => record.orchaSlug === slug)?.id ??
      (sessionName ? open.find((record) => this.displayName(record.id) === sessionName)?.id : undefined)
    );
  }

  async jumpToNextNeedingYou(): Promise<void> {
    const next = nextNeedingAttention(this.attentionInputs(), this.selected);
    if (!next) {
      vscode.window.setStatusBarMessage('No Claude session needs you right now', 2500);
      return;
    }
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await this.select(next);
  }

  private scheduleRefresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = setTimeout(() => {
      this.refreshQueued = undefined;
      this.refresh();
    }, 50);
  }

  private stateOf(id: string) {
    if (!this.running.has(id)) return undefined;
    const live = this.live.get(id);
    return effectiveState(live?.state, live?.updatedAt, this.interruptedAt.get(id));
  }

  private watchTranscripts(): void {
    for (const id of this.running) {
      const file = this.live.get(id)?.transcriptPath;
      if (!file) continue;
      let size: number;
      try {
        size = fs.statSync(file).size;
      } catch {
        continue;
      }
      const offset = this.transcriptOffsets.get(id);
      this.transcriptOffsets.set(id, size);
      if (offset === undefined || size <= offset) continue;
      const chunk = readRange(file, offset, size);
      const now = new Date().toISOString();
      const title = lastCustomTitle(chunk);
      if (title) this.renamedInClaude.set(id, { state: 'idle', title, updatedAt: now });
      if (containsInterrupt(chunk)) this.interruptedAt.set(id, now);
    }
  }

  async offerRestore(memory: vscode.Memento): Promise<void> {
    const mode = vscode.workspace.getConfiguration('claudeSessions').get<string>('restoreOnStartup') ?? 'prompt';
    if (mode === 'never') return;
    await this.refresh();
    const dormant = sessionsToRestore(this.store.all(), this.running);
    const dismissed = new Set(memory.get<string[]>('dismissedRestore', []));
    if (!dormant.length || dormant.every((record) => dismissed.has(record.id))) return;
    let chosen = dormant;
    if (mode === 'prompt') {
      const plural = dormant.length === 1 ? ' was' : 's were';
      const choice = await vscode.window.showInformationMessage(
        `${dormant.length} Claude session${plural} open before the restart.`,
        'Restore all',
        'Pick…',
      );
      if (!choice) {
        await memory.update('dismissedRestore', dormant.map((record) => record.id));
        return;
      }
      if (choice === 'Pick…') {
        const picked = await vscode.window.showQuickPick(
          dormant.map((record) => ({
            label: this.displayName(record.id) ?? 'New session',
            description: record.status === 'waiting' ? `Waiting${record.statusReason ? `: ${record.statusReason}` : ''}` : 'Active',
            id: record.id,
          })),
          { canPickMany: true, placeHolder: 'Sessions to restore' },
        );
        if (!picked?.length) return;
        const ids = new Set(picked.map((item) => item.id));
        chosen = dormant.filter((record) => ids.has(record.id));
      }
    }
    for (const record of chosen) await this.resume(record.id);
    await this.refresh();
  }

  private async applyLifecycle(previous: Map<string, Live['state'] | undefined>): Promise<void> {
    const now = Date.now();
    for (const record of this.store.all()) {
      const action = windDownAction(record, previous.get(record.id), this.stateOf(record.id), now);
      if (action === 'reactivate') {
        await this.actions.setStatus(record.id, 'active', false);
      } else if (action === 'close') {
        await this.actions.setStatus(record.id, 'done', false);
        this.running.delete(record.id);
      }
    }
  }


  startRename(id: string): void {
    this.view?.show(true);
    this.view?.webview.postMessage({ type: 'startRename', id });
  }

  rename(id: string, rawName: string): void {
    const name = rawName.trim().replace(/\s+/g, ' ') || undefined;
    this.actions.setName(id, name);
    if (name) this.pendingRenames.set(id, name);
    else this.pendingRenames.delete(id);
    this.flushRenames();
  }

  private flushRenames(): void {
    for (const [id, name] of this.pendingRenames) {
      const state = this.stateOf(id);
      if (state !== 'done' && state !== 'idle') continue;
      this.pendingRenames.delete(id);
      this.tmux.sendLine(id, `/rename ${name}`).catch(() => undefined);
    }
  }

  private displayName(id: string): string | undefined {
    return pickDisplayName(this.store.get(id), newestTitle(this.live.get(id), this.renamedInClaude.get(id)));
  }


  openNotes(id: string): void {
    this.view?.webview.postMessage({ type: 'openNotes', id });
  }

  private deselect(): void {
    this.selected = undefined;
    this.bridge.detach();
    this.view?.webview.postMessage({ type: 'reset' });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((message: ViewMessage) => this.handle(message));
    view.onDidDispose(() => this.bridge.detach());
  }

  private handle(message: ViewMessage): void {
    switch (message.type) {
      case 'ready':
        this.bridge.detach();
        this.refresh().then(() => {
          if (this.selected) this.select(this.selected);
        });
        break;
      case 'newSession':
        vscode.commands.executeCommand('claudeSessions.newSession');
        break;
      case 'newSessionMenu':
        this.showNewSessionMenu();
        break;
      case 'select':
        this.select(message.id);
        break;
      case 'input':
        this.noteInterrupt(message.data);
        this.bridge.write(message.data);
        break;
      case 'resize':
        this.bridge.resize(message.cols, message.rows);
        break;
      case 'openLink':
        vscode.env.openExternal(vscode.Uri.parse(message.url));
        break;
      case 'setStatus':
        this.actions.setStatus(message.id, message.status);
        break;
      case 'setType':
        this.actions.setType(message.id, message.value);
        break;
      case 'saveNotes':
        this.actions.saveNotes(message.id, message.notes);
        break;
      case 'rename':
        this.rename(message.id, message.name);
        break;
      case 'delete':
        this.actions.delete(message.id);
        break;
      case 'move':
        this.move(message.id, message.beforeId, message.status);
        break;
      case 'checkLinks':
        this.checkLinks(message.requestId, message.candidates);
        break;
      case 'openFile':
        this.openFile(message.text);
        break;
      case 'clearDone':
        this.actions.deleteMany(this.store.all().filter((record) => record.status === 'done').map((record) => record.id));
        break;
    }
  }

  private move(id: string, beforeId: string | null, status: SessionStatus): void {
    this.store.move(id, beforeId);
    if (this.store.get(id)?.status !== status) this.actions.setStatus(id, status);
  }

  private async linkFolder(): Promise<string | undefined> {
    if (!this.selected) return undefined;
    return (await this.tmux.currentPath(this.selected)) ?? this.store.get(this.selected)?.cwd;
  }

  private async checkLinks(requestId: number, candidates: string[]): Promise<void> {
    const cwd = await this.linkFolder();
    const valid = cwd ? candidates.filter((candidate) => resolveFileRef(candidate, cwd, pathExists)) : [];
    this.view?.webview.postMessage({ type: 'linkResults', requestId, valid });
  }

  private async openFile(text: string): Promise<void> {
    const cwd = await this.linkFolder();
    const ref = cwd ? resolveFileRef(text, cwd, pathExists) : undefined;
    if (!ref) {
      vscode.window.setStatusBarMessage(`File not found: ${text}`, 3000);
      return;
    }
    if (fs.statSync(ref.file).isDirectory()) {
      await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(ref.file));
      return;
    }
    const position = new vscode.Position(Math.max(0, (ref.line ?? 1) - 1), Math.max(0, (ref.column ?? 1) - 1));
    await vscode.window.showTextDocument(vscode.Uri.file(ref.file), {
      selection: new vscode.Range(position, position),
      preview: false,
    });
  }

  pickType(id: string): void {
    this.view?.show(true);
    this.view?.webview.postMessage({ type: 'openTypeMenu', id });
  }

  private async showNewSessionMenu(): Promise<void> {
    const choices = [
      { label: 'New session in folder…', command: 'claudeSessions.newSessionInFolder' },
      { label: 'New session in a new worktree…', command: 'claudeSessions.newSessionInWorktree' },
      { label: 'New session with a first prompt…', command: 'claudeSessions.newSessionWithPrompt' },
      { label: 'Session for an orcha item…', command: 'claudeSessions.newSessionForOrcha' },
      { label: 'Resume a Claude session…', command: 'claudeSessions.resumeExisting' },
    ];
    const picked = await vscode.window.showQuickPick(choices, { placeHolder: 'Start a session' });
    if (picked) vscode.commands.executeCommand(picked.command);
  }

  private render(): void {
    if (!this.view) return;
    const staleHours = vscode.workspace.getConfiguration('claudeSessions').get<number>('staleHours') ?? 24;
    const now = Date.now();
    const attention = new Map(this.attentionInputs().map((input) => [input.id, input]));
    const rows = this.store.all().map((record) => {
      const name = this.displayName(record.id);
      const input = attention.get(record.id)!;
      return {
        activityAt: input.activityAt,
        needsYou: needsAttention(input, this.selected),
        stale: record.status === 'active' && input.running && isStale(input.activityAt, now, staleHours),
        id: record.id,
        name: name ?? 'New session',
        named: name !== undefined,
        type: record.type,
        status: record.status,
        statusReason: record.statusReason,
        windDownUntil: record.windDownUntil,
        statusChangedAt: record.statusChangedAt,
        notes: record.notes ?? '',
        running: this.running.has(record.id),
        state: this.stateOf(record.id),
        selected: record.id === this.selected,
      };
    });
    const count = rows.filter((row) => row.needsYou).length;
    this.view.badge = count ? { value: count, tooltip: `${count} Claude session${count === 1 ? ' needs' : 's need'} you` } : undefined;
    this.view.webview.postMessage({ type: 'state', rows, terminal: this.terminalSettings() });
  }

  private terminalSettings() {
    const config = vscode.workspace.getConfiguration('terminal.integrated');
    const editor = vscode.workspace.getConfiguration('editor');
    return {
      fontFamily: config.get<string>('fontFamily') || editor.get<string>('fontFamily') || 'Menlo, monospace',
      fontSize: config.get<number>('fontSize') || editor.get<number>('fontSize') || 12,
      lineHeight: config.get<number>('lineHeight') || 1,
    };
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(media, ...parts));
    const scripts = ['vendor/xterm.js', 'vendor/addon-fit.js', 'vendor/addon-web-links.js', 'vendor/addon-clipboard.js', 'sessions.js'];
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri('vendor', 'xterm.css')}">
<link rel="stylesheet" href="${uri('sessions.css')}">
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
<div class="layout">
  <aside class="list">
    <div class="top">
      <div class="split">
        <button id="new" class="split-main"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3v10M3 8h10"/></svg>New session</button>
        <button id="more" class="split-more" aria-label="More ways to start"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 3.5l3 3 3-3"/></svg></button>
      </div>
    </div>
    <div id="chips" class="chips"></div>
    <div id="groups"></div>
    <section id="notes" class="notes" hidden>
      <div class="notes-head">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 2.5h6l3 3v8h-9z"/><path d="M9.5 2.5v3h3M5.5 8.5h5M5.5 11h3.5"/></svg>
        <span id="notes-title"></span>
        <button id="notes-toggle" class="icon-button" aria-label="Collapse notes"><svg class="chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 6l4 4 4-4"/></svg></button>
      </div>
      <div class="notes-body">
      <textarea id="notes-text" aria-label="Notes" placeholder="Anything you want to remember about this session"></textarea>
      <div class="notes-foot">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>
        Never sent to Claude. Doesn’t change status or type.
      </div>
      </div>
    </section>
    <footer>
      <div class="legend">
        <span><i class="dot working"></i>working</span>
        <span><i class="dot blocked"></i>blocked</span>
        <span><i class="dot done"></i>turn done</span>
        <span><i class="dot interrupted"></i>interrupted</span>
        <span><i class="dot background"></i>background</span>
        <span><i class="dot idle"></i>idle</span>
      </div>
    </footer>
  </aside>
  <main class="pane">
    <div id="terminal" class="terminal"></div>
    <div id="placeholder" class="placeholder">Pick a session, or start a new one.</div>
  </main>
</div>
<div id="type-menu" class="popover" hidden></div>
${scripts.map((script) => `<script nonce="${nonce}" src="${uri(...script.split('/'))}"></script>`).join('\n')}
</body>
</html>`;
  }
}

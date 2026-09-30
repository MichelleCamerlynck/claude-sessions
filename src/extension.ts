import * as crypto from 'crypto';
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { claudeCommand, LaunchOptions } from './claudeCommand';
import { SessionStatus, SessionStore, SessionType } from './sessionStore';
import { SessionsView } from './sessionsView';
import { Tmux } from './tmux';
import { recentTranscripts } from './transcripts';

function defaultFolder(): string {
  const configured = vscode.workspace.getConfiguration('claudeSessions').get<string>('defaultFolder');
  if (configured) return configured.replace(/^~(?=$|\/)/, os.homedir());
  const activeDocument = vscode.window.activeTextEditor?.document.uri;
  const activeFolder = activeDocument && vscode.workspace.getWorkspaceFolder(activeDocument);
  return (activeFolder ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath ?? os.homedir();
}

function listWorktrees(cwd: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('git', ['worktree', 'list', '--porcelain'], { cwd }, (error, stdout) => {
      if (error) return resolve([]);
      resolve(stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9)));
    });
  });
}

function timeAgo(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

async function pickFolder(): Promise<string | undefined> {
  const workspace = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const worktrees = workspace.length ? await listWorktrees(workspace[0]) : [];
  const folders = [...new Set([...workspace, ...worktrees])];
  const items = [
    ...folders.map((folder) => ({ label: path.basename(folder), description: folder, folder })),
    { label: 'Browse…', description: '', folder: '' },
  ];
  const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Where should the session run?' });
  if (!picked) return undefined;
  if (picked.folder) return picked.folder;
  const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false });
  return chosen?.[0]?.fsPath;
}

export function activate(context: vscode.ExtensionContext): void {
  const store = new SessionStore(path.join(context.globalStorageUri.fsPath, 'records'));
  const tmux = new Tmux(vscode.Uri.joinPath(context.extensionUri, 'media', 'tmux.conf').fsPath);

  const resume = async (id: string) => {
    const record = store.get(id);
    if (!record) return;
    try {
      await tmux.start(id, record.cwd, claudeCommand(id, { resume: true }));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not resume the session: ${(error as Error).message}`);
    }
  };

  const view = new SessionsView(context.extensionUri, store, tmux, resume);

  const start = async (cwd: string, options: LaunchOptions = {}) => {
    const id = crypto.randomUUID();
    try {
      await tmux.start(id, cwd, claudeCommand(id, options));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not start a session: ${(error as Error).message}`);
      return;
    }
    store.create(id, cwd);
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await view.select(id);
  };

  const log = vscode.window.createOutputChannel('Claude Sessions', { log: true });
  context.subscriptions.push(log);
  const target = (context?: { sessionId?: string }) => context?.sessionId ?? view.selectedId;
  const onSession = (command: string, run: (id: string) => unknown) =>
    vscode.commands.registerCommand(command, async (context?: { sessionId?: string }) => {
      const id = target(context);
      log.info(`${command} for ${id ?? 'no session'}`);
      if (!id) return;
      try {
        await run(id);
      } catch (error) {
        log.error(`${command} failed: ${(error as Error).stack ?? error}`);
        vscode.window.showErrorMessage(`Claude Sessions: ${(error as Error).message}`);
      }
    });
  const statuses: SessionStatus[] = ['active', 'waiting', 'hold', 'windingDown', 'done'];
  const types: [string, SessionType | null][] = [['issue', 'issue'], ['bug', 'bug'], ['misc', 'misc'], ['none', null]];

  context.subscriptions.push(
    onSession('claudeSessions.rename', (id) => view.startRename(id)),
    onSession('claudeSessions.editNotes', (id) => view.openNotes(id)),
    onSession('claudeSessions.copyId', (id) => view.actions.copyId(id)),
    onSession('claudeSessions.stop', (id) => view.actions.stop(id)),
    onSession('claudeSessions.delete', (id) => view.actions.delete(id)),
    onSession('claudeSessions.pickType', (id) => view.pickType(id)),
    ...statuses.map((status) => onSession(`claudeSessions.status.${status}`, (id) => view.actions.setStatus(id, status))),
    ...types.map(([key, type]) => onSession(`claudeSessions.type.${key}`, (id) => view.actions.setType(id, type))),
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsView.id, view, { webviewOptions: { retainContextWhenHidden: true } }),
    { dispose: () => view.dispose() },
    vscode.commands.registerCommand('claudeSessions.newSession', () => start(defaultFolder())),
    vscode.commands.registerCommand('claudeSessions.newSessionInFolder', async () => {
      const folder = await pickFolder();
      if (folder) await start(folder);
    }),
    vscode.commands.registerCommand('claudeSessions.newSessionInWorktree', () =>
      start(defaultFolder(), { worktree: true }),
    ),
    vscode.commands.registerCommand('claudeSessions.newSessionWithPrompt', async () => {
      const prompt = await vscode.window.showInputBox({ prompt: 'First prompt for Claude' });
      if (prompt) await start(defaultFolder(), { prompt });
    }),
    vscode.commands.registerCommand('claudeSessions.resumeExisting', () => resumeExisting()),
  );

  const resumeExisting = async () => {
    const known = new Set(store.all().map((record) => record.id));
    const items = recentTranscripts(50)
      .filter((transcript) => !known.has(transcript.id) && transcript.title && transcript.cwd)
      .slice(0, 40)
      .map((transcript) => ({
        label: transcript.title!,
        description: `${path.basename(transcript.cwd!)} · ${timeAgo(transcript.modifiedAt)}`,
        detail: transcript.cwd,
        transcript,
      }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Resume a Claude session here. Close it in any other terminal first.',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return;
    const { id, cwd } = picked.transcript;
    try {
      await tmux.start(id, cwd!, claudeCommand(id, { resume: true }));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not resume the session: ${(error as Error).message}`);
      return;
    }
    store.create(id, cwd!);
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await view.select(id);
  };

  view.offerRestore(context.globalState);
}

export function deactivate(): void {}

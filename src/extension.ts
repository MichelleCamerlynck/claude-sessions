import * as crypto from 'crypto';
import { execFile } from 'child_process';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { EventLog } from './eventLog';
import { claudeCommand, LaunchOptions, resumeId } from './claudeCommand';
import { writeHookSettings } from './hookSettings';
import { findOrchaRoots, listOrchaItems } from './orcha';
import { SessionRecord, SessionStatus, SessionStore, SessionType } from './sessionStore';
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

function gitRoot(cwd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim().replace(/\/\.git$/, ''));
    });
  });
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

const CLAUDE_NAMING_SINCE_KEY = 'claudeNamingSince';

export function activate(context: vscode.ExtensionContext): void {
  const store = new SessionStore(path.join(context.globalStorageUri.fsPath, 'records'));
  const events = new EventLog(path.join(context.globalStorageUri.fsPath, 'events.jsonl'));
  const tmux = new Tmux(vscode.Uri.joinPath(context.extensionUri, 'media', 'tmux.conf').fsPath);
  tmux.clientVersion().then((version) => {
    if (!version) vscode.window.showWarningMessage('Claude Sessions needs tmux. Install it with `brew install tmux`, then reload the window.');
  });
  const claudeSettings = vscode.workspace.getConfiguration('claudeSessions').get<boolean>('liveStateHooks', true)
    ? writeHookSettings(
        path.join(context.globalStorageUri.fsPath, 'hook-settings.json'),
        vscode.Uri.joinPath(context.extensionUri, 'media', 'hooks', 'live-state.py').fsPath,
      )
    : undefined;

  const resume = async (id: string, autoReason?: string) => {
    const record = store.get(id);
    if (!record) return;
    try {
      await tmux.start(id, record.cwd, claudeCommand(resumeId(record), { resume: true, settings: claudeSettings }));
      events.log('resume', { id, ...(autoReason && { auto: true, reason: autoReason }) });
    } catch (error) {
      vscode.window.showErrorMessage(`Could not resume the session: ${(error as Error).message}`);
    }
  };

  const orchaRoots = async (): Promise<string[]> => {
    const configured = vscode.workspace.getConfiguration('claudeSessions').get<string[]>('orchaRoots') ?? [];
    if (configured.length) return configured.map((root) => root.replace(/^~(?=$|\/)/, os.homedir()));
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    const repoRoots = await Promise.all(folders.map((folder) => gitRoot(folder)));
    return [...new Set(repoRoots.filter((root): root is string => Boolean(root)).flatMap(findOrchaRoots))];
  };

  let claudeNamingSince = context.globalState.get<string>(CLAUDE_NAMING_SINCE_KEY);
  if (!claudeNamingSince) {
    claudeNamingSince = new Date().toISOString();
    context.globalState.update(CLAUDE_NAMING_SINCE_KEY, claudeNamingSince);
  }
  const view = new SessionsView(context.extensionUri, store, tmux, resume, orchaRoots, claudeNamingSince, events, claudeSettings);

  const updateHasOrcha = async () =>
    vscode.commands.executeCommand('setContext', 'claudeSessions.hasOrcha', (await orchaRoots()).length > 0);
  void updateHasOrcha();
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => void updateHasOrcha()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('claudeSessions.orchaRoots')) void updateHasOrcha();
    }),
  );

  const start = async (cwd: string, options: LaunchOptions = {}, extras: Partial<SessionRecord> = {}, source = 'new') => {
    const id = crypto.randomUUID();
    try {
      await tmux.start(id, cwd, claudeCommand(id, { ...options, settings: claudeSettings }));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not start a session: ${(error as Error).message}`);
      return;
    }
    store.create(id, cwd);
    events.log('created', { id, source });
    if (Object.keys(extras).length) store.update(id, extras);
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await view.select(id, 'created');
    return id;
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
  const onGroup = (command: string, run: (group: string) => unknown) =>
    vscode.commands.registerCommand(command, async (context?: { groupName?: string }) => {
      const group = context?.groupName;
      log.info(`${command} for ${group ?? 'no group'}`);
      if (!group) return;
      try {
        await run(group);
      } catch (error) {
        log.error(`${command} failed: ${(error as Error).stack ?? error}`);
        vscode.window.showErrorMessage(`Claude Sessions: ${(error as Error).message}`);
      }
    });
  const statuses: SessionStatus[] = ['active', 'hold', 'windingDown', 'done'];
  const types: [string, SessionType | null][] = [['issue', 'issue'], ['bug', 'bug'], ['misc', 'misc'], ['none', null]];

  context.subscriptions.push(
    onSession('claudeSessions.rename', (id) => view.startRename(id)),
    onSession('claudeSessions.copyId', (id) => view.actions.copyId(id)),
    onSession('claudeSessions.reloadClaude', (id) => view.reloadClaude(id)),
    onSession('claudeSessions.freshOrcha', (id) => freshOrcha(id)),
    onSession('claudeSessions.stop', (id) => view.actions.stop(id)),
    onSession('claudeSessions.delete', (id) => view.actions.delete(id)),
    onSession('claudeSessions.pickType', (id) => view.pickType(id)),
    onSession('claudeSessions.linkTopic', (id) => view.pickTopic(id, 'picker')),
    onSession('claudeSessions.unlinkTopic', (id) => view.unlinkTopic(id)),
    onSession('claudeSessions.addToGroup', (id) => view.pickGroup(id)),
    onSession('claudeSessions.removeFromGroup', (id) => view.removeFromGroup(id)),
    onGroup('claudeSessions.renameGroup', (group) => view.renameGroup(group)),
    onGroup('claudeSessions.ungroupAll', (group) => view.ungroupAll(group)),
    ...statuses.map((status) => onSession(`claudeSessions.status.${status}`, (id) => view.setStatus(id, status))),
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
    vscode.commands.registerCommand('claudeSessions.newSessionWithPrompt', async (args?: { prompt?: string; name?: string; topicId?: string }) => {
      const prompt = args?.prompt ?? (await vscode.window.showInputBox({ prompt: 'First prompt for Claude' }));
      if (!prompt) return undefined;
      const topicId = typeof args?.topicId === 'string' && args.topicId ? args.topicId : undefined;
      const extras = {
        ...(args?.name ? { name: args.name, nameSetAt: new Date().toISOString() } : {}),
        ...(topicId ? { topicId } : {}),
      };
      const id = await start(defaultFolder(), { prompt }, extras, 'planner-prompt');
      if (id && topicId) events.log('topicLink', { id, topicId, via: 'planner' });
      return id;
    }),
    vscode.commands.registerCommand('claudeSessions.sessionsForTopic', (args?: { topicId?: string }) =>
      args?.topicId ? view.sessionsForTopic(args.topicId) : [],
    ),
    vscode.commands.registerCommand('claudeSessions.open', async (args?: { sessionId?: string }) => {
      if (!args?.sessionId || !store.get(args.sessionId)) return false;
      await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
      await view.select(args.sessionId, 'open-command');
      return true;
    }),
    vscode.commands.registerCommand('claudeSessions.sendToSession', (args?: { sessionId?: string; text?: string }) =>
      args?.sessionId && args.text ? view.sendToSession(args.sessionId, args.text) : 'unknown',
    ),
    vscode.commands.registerCommand('claudeSessions.resumeExisting', () => resumeExisting()),
    vscode.commands.registerCommand('claudeSessions.newSessionForOrcha', () => sessionForOrcha()),
    vscode.commands.registerCommand('claudeSessions.nextNeedingYou', () => view.jumpToNextNeedingYou()),
    vscode.commands.registerCommand('claudeSessions.toggleList', () => view.toggleList()),
    vscode.commands.registerCommand('claudeSessions.previousSession', () => view.cycleSession(-1)),
    vscode.commands.registerCommand('claudeSessions.nextSession', () => view.cycleSession(1)),
  );

  const resumeExisting = async () => {
    const known = new Set(store.all().flatMap((record) => (record.claudeSessionId ? [record.id, record.claudeSessionId] : [record.id])));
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
      await tmux.start(id, cwd!, claudeCommand(id, { resume: true, settings: claudeSettings }));
    } catch (error) {
      vscode.window.showErrorMessage(`Could not resume the session: ${(error as Error).message}`);
      return;
    }
    store.create(id, cwd!);
    events.log('created', { id, source: 'adopted-resume' });
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await view.select(id, 'created');
  };

  const sessionForOrcha = async () => {
    const roots = await orchaRoots();
    const items = roots.flatMap((root) => listOrchaItems(root).map((item) => ({ ...item, root })));
    if (!items.length) {
      vscode.window.showInformationMessage('No orcha items found. Set claudeSessions.orchaRoots to your orcha.local folders.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      items.map((item) => ({
        label: item.slug,
        description: [item.stage, item.updated].filter(Boolean).join(' · '),
        detail: item.current,
        item,
      })),
      { placeHolder: 'Start a session on an orcha item', matchOnDetail: true },
    );
    if (!picked) return;
    const { slug, session, root } = picked.item;
    const name = session || slug;
    await startOrcha(path.resolve(root, '..', '..'), slug, name, {
      type: 'issue',
      orchaSlug: slug,
      orchaVia: 'created',
      name,
      nameSetAt: new Date().toISOString(),
    }, 'orcha');
  };

  const startOrcha = (cwd: string, slug: string, name: string, extras: Partial<SessionRecord>, source: string) =>
    start(cwd, { name, prompt: `/orcha ${slug}` }, extras, source);

  const freshOrcha = async (id: string) => {
    const record = store.get(id);
    const slug = record?.orchaSlug;
    if (!record || !slug) return;
    if (!(await view.confirmIfBusy(id, 'Restart', 'Ends this conversation and starts a fresh Claude session on the same orcha item.'))) return;
    const extras: Partial<SessionRecord> = {
      name: record.name ?? slug,
      nameSetAt: new Date().toISOString(),
      nameAuto: undefined,
      type: record.type,
      typeInferred: record.typeInferred,
      orchaSlug: slug,
      orchaVia: record.orchaVia,
      group: record.group,
      topicId: record.topicId,
      topicUnlinked: record.topicUnlinked,
      topicViaOrchaSlug: record.topicViaOrchaSlug,
      notes: record.notes,
      status: record.status,
      statusChangedAt: record.statusChangedAt,
      statusReason: record.statusReason,
      windDownUntil: record.windDownUntil,
      pausedUntil: record.pausedUntil,
      order: record.order,
      sourceUrl: record.sourceUrl,
    };
    const newId = await startOrcha(record.cwd, slug, record.name ?? slug, extras, 'fresh-orcha');
    if (newId) await view.actions.remove(id, 'fresh-orcha');
  };

  view.repairFolderLinks(context.globalState).catch(() => undefined);
  view.offerRestore(context.globalState);
}

export function deactivate(): void {}

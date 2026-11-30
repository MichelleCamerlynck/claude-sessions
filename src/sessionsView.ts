import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SessionActions } from './actions';
import { EventLog } from './eventLog';
import { AttentionInput, isStale, needsAttention, nextNeedingAttention } from './attention';
import { resolveFileRef } from './fileLinks';
import { isWebUrl, linkKind, linkLabel, linksOf, mergeLinks } from './links';
import { effectiveState, pauseDue, interruptsTurn, windDownAction } from './lifecycle';
import { claudeSessionChange, Live, LIVE_DIR, readLive } from './liveState';
import { availability, freshSinceStart, SendQueue, SendResult } from './sendQueue';
import { claudeCommand, resumeId } from './claudeCommand';
import { autoName, autoNameChange, newestTitle, pickDisplayName } from './naming';
import { typeChange, wantsInferredType } from './autoType';
import { buildNamingPrompt, createdSinceNaming, NamingReply, parseNamingReply, recentManualNames } from './claudeNamer';
import { runHaiku } from './haiku';
import { BRIEF_PROMPTS, briefIsCurrent, buildBriefPrompt, parseBriefReply, shouldBrief } from './brief';
import { buildSummaryPrompt, parseSummaryReply, settledSinceLastPoll, SUMMARY_PROMPTS, summaryDecision } from './summarizer';
import { Planner } from './planner';
import {
  buildGapFillPrompt,
  explicitOrchaSlug,
  gapFillStart,
  orchaTopic,
  orchaTopicLinkStale,
  parseGapFillReply,
  suggestTopic,
  Topic,
  topicDetailStale,
  TopicSummary,
  Turn,
} from './topics';
import {
  collectOrchaMentions,
  emptyOrchaMentions,
  linkedOrchaItem,
  listOrchaItems,
  mentionedOrchaSlug,
  ORCHA_FILES,
  OrchaItem,
  OrchaMentions,
  OrchaPr,
  readOrchaItem,
  supportsOrchaLink,
} from './orcha';
import { collectCreatedPrs, CreatedPrs, emptyCreatedPrs } from './createdPrs';
import { sessionsToRestore } from './restore';
import {
  containsInterrupt,
  findTranscript,
  firstExchange,
  firstTaskPrompt,
  hasConversation,
  firstUrl,
  lastConversationAt,
  lastCustomTitle,
  promptLinks,
  readLinesFrom,
  readRange,
  recentTurns,
  titleSources,
  trailingKeepalives,
  transcriptView,
  KEEPALIVE_PROMPT,
} from './transcripts';
import { PtyBridge } from './ptyBridge';
import { SessionRecord, SessionStatus, SessionStore, SessionType } from './sessionStore';
import { Tmux, versionMismatch } from './tmux';
import { TodoStore } from './todos';
import { buildReport, Prices, SessionInfo } from './usage/aggregate';
import { CacheWarmth, cacheWarmth, MAX_PINGS, pingDue, promptIsEmpty, willPing, worthWarning } from './cacheWarmth';
import { mergePrices, UsageService } from './usage/usageService';
import { emptyFileScan, Request, scanLine } from './usage/scan';

type ViewMessage =
  | { type: 'ready' }
  | { type: 'newSession' }
  | { type: 'newSessionMenu' }
  | { type: 'select'; id: string; via?: string }
  | { type: 'resume'; id: string }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'openLink'; url: string }
  | { type: 'openLinks'; id: string }
  | { type: 'setStatus'; id: string; status: SessionStatus }
  | { type: 'pause'; id: string; at: string }
  | { type: 'setType'; id: string; value: SessionType | null }
  | { type: 'saveNotes'; id: string; notes: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'move'; id: string; beforeId: string | null; status: SessionStatus; group?: string; sessionType?: SessionType }
  | { type: 'checkLinks'; requestId: number; candidates: string[] }
  | { type: 'openFile'; text: string }
  | { type: 'openOrchaFile'; file: string }
  | { type: 'reviewPr'; url: string }
  | { type: 'dismissBrief'; id: string }
  | { type: 'linkTopic'; id: string; topicId: string }
  | { type: 'pickTopic'; id: string }
  | { type: 'dismissTopicSuggestion'; id: string; topicId: string }
  | { type: 'openTopic' }
  | { type: 'todoAdd'; text: string }
  | { type: 'todoDone'; id: string }
  | { type: 'todoMove'; id: string; beforeId?: string; afterId?: string }
  | { type: 'loadUsage'; rangeDays: number; offset: number }
  | { type: 'closeUsage' }
  | { type: 'freshOrcha'; id: string };

function isTyped(record: SessionRecord): boolean {
  return record.type !== null || record.typeInferred !== undefined;
}

function wantsLabels(record: SessionRecord): boolean {
  const named = Boolean(record.name && record.nameSetAt) || record.nameAuto === 'title' || record.nameAuto === 'claude';
  return !named || !isTyped(record);
}

function wantsClaudeName(record: SessionRecord): boolean {
  return !(record.name && record.nameSetAt) && record.nameAuto !== 'claude';
}

function isSettled(record: SessionRecord, running: boolean): boolean {
  return record.status === 'done' && !running;
}

function sizeOf(file: string): number | undefined {
  try {
    return fs.statSync(file).size;
  } catch {
    return undefined;
  }
}

function pathExists(candidate: string): boolean {
  return fs.existsSync(candidate);
}

function modifiedAt(file: string): number | undefined {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

function itemStamps(root: string): string {
  try {
    return fs
      .readdirSync(root)
      .filter((name) => name !== 'archive')
      .map((name) => `${name}:${modifiedAt(path.join(root, name, 'STATUS.md'))}`)
      .join(',');
  } catch {
    return '';
  }
}

const POLL_MS = 2000;
const USAGE_POLL_MS = 5 * 60 * 1000;
const KEEPALIVE_TAIL_BYTES = 256 * 1024;
const PING_HIDE_MS = 3 * 60 * 1000;
const TMUX_VERSION_CHECK_MS = 60_000;
const FAILED_ATTACH_MS = 2000;
const EMPTY_ROOTS_TTL_MS = 30_000;
const LABEL_HEAD_BYTES = 128 * 1024;
const REACTIVATED_BY_INPUT = new Set<SessionStatus>(['done', 'hold', 'windingDown', 'paused']);
const LABEL_TAIL_BYTES = 256 * 1024;
const DORMANT_LABELS_PER_POLL = 5;
const LINKS_HEAD_BYTES = 3 * 1024 * 1024;
const LINKS_TAIL_BYTES = 1024 * 1024;
const NAMING_MAX_BYTES = 4 * 1024 * 1024;
const SUMMARY_TAIL_BYTES = 512 * 1024;
const MAX_SUMMARIES = 2;
const MAX_HAIKU = 3;
const BRIEF_ACTIVITY_BYTES = 256 * 1024;
const BRIEF_HEAD_BYTES = 256 * 1024;
const BRIEF_TAIL_BYTES = 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;
const TRANSCRIPT_MESSAGES = 300;
const FOLDER_LINK_REPAIR_KEY = 'orchaFolderLinksRepaired';
const TOPICS_TTL_MS = 60_000;
const GAP_FILL_MAX_BYTES = 1024 * 1024;
const GAP_FILL_MESSAGES = 200;
const HEADER_ENTRIES = 2;

function groupNameError(text: string): string | undefined {
  if (!text.trim()) return 'Enter a name';
  return text.trim().startsWith('type:') ? 'Names starting with type: are reserved' : undefined;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function describeTopic(topic: TopicSummary): string {
  const days = topic.days.length ? `${plural(topic.days.length, 'day', 'days')}, last ${topic.days.at(-1)}` : 'not planned';
  return `${days} · ${plural(topic.entryCount, 'entry', 'entries')}`;
}

export class SessionsView implements vscode.WebviewViewProvider {
  static readonly id = 'claudeSessions.sessions';
  readonly actions: SessionActions;
  private view?: vscode.WebviewView;
  private readonly bridge: PtyBridge;
  private live = new Map<string, Live>();
  private frozenLive = new Set<string>();
  private running = new Set<string>();
  private readonly opening = new Set<string>();
  private readonly transcriptOffsets = new Map<string, number>();
  private readonly renamedInClaude = new Map<string, Live>();
  private readonly interruptedAt = new Map<string, string>();
  private readonly labelled = new Set<string>();
  private readonly linkedFiles = new Map<string, string | undefined>();
  private backfillingLinks = false;
  private readonly claudeNamed = new Set<string>();
  private readonly namingSizes = new Map<string, number>();
  private naming = false;
  private readonly namingAbort = new AbortController();
  private readonly summaryDue = new Set<string>();
  private readonly summarizing = new Set<string>();
  private readonly summaryAttempts = new Map<string, string>();
  private readonly briefing = new Map<string, { file: string; activityAt: number }>();
  private readonly briefGenerating = new Set<string>();
  private readonly briefFailures = new Map<string, string>();
  private readonly cacheWarned = new Map<string, number>();
  private readonly pinging = new Map<string, { at: number; wasSeen: boolean }>();
  private readonly apiCalls = new Map<string, { size: number; request?: Request }>();
  private readonly planner = new Planner();
  private topics?: TopicSummary[];
  private topicsFetchedAt = 0;
  private topicsLoading = false;
  private topicDetail?: { topicId: string; topic?: Topic };
  private readonly gapFillDue = new Set<string>();
  private readonly gapFilling = new Map<string, string>();
  private readonly gapFillAttempts = new Map<string, string>();
  private readonly gapFillFailures = new Map<string, string>();
  private shownTranscript?: { id: string; file?: string; size?: number };
  private refreshQueued?: NodeJS.Timeout;
  private readonly pendingRenames = new Map<string, string>();
  private selected?: string;
  private readonly poll: NodeJS.Timeout;
  private orchaRootsCache?: Promise<string[]>;
  private orchaRootsResolvedAt = 0;
  private orchaRootsStamp = '';
  private orchaItems: OrchaItem[] = [];
  private orcha?: { item: OrchaItem; statusModifiedAt?: number };
  private readonly orchaScans = new Map<string, { offset: number; mentions: OrchaMentions; created: CreatedPrs }>();
  private orchaScanning = false;
  private readonly disposables: vscode.Disposable[];
  private tmuxVersionCheckedAt = 0;
  private tmuxVersionChecking = false;
  private restarting = false;
  private tmuxMismatchWarned?: string;
  private readonly todos = new TodoStore();
  private readonly usage = new UsageService(() => this.usageChanged(), () => this.usageProgressed());
  private readonly usagePoll: NodeJS.Timeout;
  private usageOpen = false;
  private usageRange = 30;
  private usageOffset = 0;
  private readonly sendQueue = new SendQueue();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: SessionStore,
    private readonly tmux: Tmux,
    private readonly resume: (id: string, autoReason?: string) => Promise<void>,
    private readonly orchaRoots: () => Promise<string[]>,
    private readonly claudeNamingSince: string,
    private readonly events: EventLog,
  ) {
    this.actions = new SessionActions(store, tmux, (id) => this.displayName(id), (id) => this.hasActivity(id), events);
    this.bridge = new PtyBridge(
      tmux,
      (data) => this.view?.webview.postMessage({ type: 'output', data }),
      (_id, attachedMs) => {
        if (attachedMs < FAILED_ATTACH_MS) this.checkTmuxVersion(true);
        this.refresh();
      },
    );
    store.onDidChange(() => {
      if (this.selected && !store.get(this.selected)) this.deselect();
      this.scheduleRefresh();
    });
    this.poll = setInterval(() => this.refresh(), POLL_MS);
    this.usage.refresh();
    this.usagePoll = setInterval(() => this.usage.refresh(), USAGE_POLL_MS);
    const forgetRoots = () => {
      this.orchaRootsCache = undefined;
      this.scheduleRefresh();
    };
    this.disposables = [
      this.watchTodos(),
      vscode.workspace.onDidChangeWorkspaceFolders(forgetRoots),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('claudeSessions.orchaRoots')) forgetRoots();
      }),
    ];
  }

  private watchTodos(): vscode.Disposable {
    const dir = path.dirname(this.todos.file);
    fs.mkdirSync(dir, { recursive: true });
    const watcher = fs.watch(dir, (_event, name) => {
      if (name === path.basename(this.todos.file)) this.render();
    });
    watcher.on('error', () => undefined);
    return { dispose: () => watcher.close() };
  }

  private todoRows() {
    return this.todos.list().map(({ id, text, sessionId }) => {
      const linked = sessionId && this.store.get(sessionId) ? sessionId : undefined;
      return { id, text, sessionId: linked, sessionName: linked && (this.displayName(linked) ?? 'New session') };
    });
  }

  private editTodos(edit: () => unknown): void {
    try {
      edit();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith('No to-do with id')) {
        vscode.window.showErrorMessage(`To-do update failed: ${message}`);
      }
    }
    this.render();
  }

  get selectedId(): string | undefined {
    return this.selected;
  }

  dispose(): void {
    clearInterval(this.poll);
    clearInterval(this.usagePoll);
    this.usage.dispose();
    this.namingAbort.abort();
    this.bridge.detach();
    for (const disposable of this.disposables) disposable.dispose();
  }

  async select(id: string, via = 'other'): Promise<void> {
    this.selected = id;
    this.events.log('select', { id, via });
    this.store.update(id, { seenAt: new Date().toISOString() });
    this.summaryDue.add(id);
    this.topicDetail = undefined;
    await this.refresh();
    this.considerBrief(id);
    this.render();
    if (this.running.has(id) || this.store.get(id)?.status !== 'done') {
      await this.open(id);
      return;
    }
    if (this.bridge.attached) {
      this.bridge.detach();
      this.view?.webview.postMessage({ type: 'reset' });
    }
  }

  private async open(id: string): Promise<void> {
    if (this.opening.has(id)) return;
    this.opening.add(id);
    try {
      if (!this.running.has(id) && !this.restarting) {
        await this.resume(id);
        await this.refresh();
      }
      if (this.running.has(id) && this.bridge.attached !== id) {
        this.view?.webview.postMessage({ type: 'reset' });
        this.bridge.attach(id);
      }
      this.view?.webview.postMessage({ type: 'focusTerminal' });
    } finally {
      this.opening.delete(id);
    }
  }

  async reloadClaude(id: string): Promise<void> {
    const record = this.store.get(id);
    if (!record) return;
    if (!this.running.has(id)) {
      await this.select(id);
      return;
    }
    if (!(await this.confirmIfBusy(id, 'Reload', 'Restarts Claude on the same conversation. The turn in progress is cut off.'))) return;
    await this.tmux.respawn(id, record.cwd, claudeCommand(resumeId(record), { resume: true }));
    if (this.selected === id) this.view?.webview.postMessage({ type: 'focusTerminal' });
  }

  sendToSession(id: string, text: string): Promise<SendResult> {
    if (!this.store.get(id)) return Promise.resolve('unknown');
    const result = this.sendQueue.enqueue(id, text.replace(/\s*[\r\n]+\s*/g, ' '));
    this.flushSendQueue();
    return result;
  }

  private flushSendQueue(): void {
    const now = Date.now();
    const availabilityOf = (id: string) => {
      const updatedAt = Date.parse(this.live.get(id)?.updatedAt ?? '');
      const fresh = freshSinceStart(this.tmux.startedAt.get(id), Number.isNaN(updatedAt) ? modifiedAt(path.join(LIVE_DIR, `${id}.json`)) : updatedAt, now);
      return availability(this.running.has(id), this.store.get(id)?.status ?? 'done', this.stateOf(id), fresh);
    };
    this.sendQueue.flush(availabilityOf, (id, text) => this.tmux.typeLineAfterSettle(id, text)).catch(() => undefined);
  }

  async confirmIfBusy(id: string, action: string, detail: string): Promise<boolean> {
    const state = this.stateOf(id);
    if (state !== 'working' && state !== 'background' && state !== 'blocked') return true;
    const choice = await vscode.window.showWarningMessage(
      `${action} "${this.displayName(id) ?? 'this session'}" while Claude is busy?`,
      { modal: true, detail },
      action,
    );
    return choice === action;
  }

  async refresh(): Promise<void> {
    const previous = new Map([...this.running].map((id) => [id, this.stateOf(id)]));
    this.running = await this.tmux.running();
    this.checkTmuxVersion();
    const previousLive = this.live;
    const previouslyFrozen = this.frozenLive;
    this.frozenLive = new Set();
    this.live = new Map(
      this.store.all().map((record) => {
        const settled = isSettled(record, this.running.has(record.id));
        if (settled) this.frozenLive.add(record.id);
        const kept = settled && previouslyFrozen.has(record.id) ? previousLive.get(record.id) : undefined;
        return [record.id, kept ?? readLive(record.id)];
      }),
    );
    this.hidePings(previous);
    this.flushSendQueue();
    this.trackClaudeSessions();
    if ([...previous].some(([id, state]) => state === 'working' && this.stateOf(id) !== 'working')) this.usage.refresh();
    this.watchTranscripts();
    this.autoLabel();
    this.backfillLinks().catch(() => undefined);
    if (this.selected && this.briefing.has(this.selected)) this.considerBrief(this.selected);
    this.nameWithClaude();
    this.summarize(previous);
    this.loadTopics();
    this.dropStaleOrchaTopics();
    this.gapFill(previous);
    this.markSelectedSeen();
    await this.applyLifecycle(previous);
    this.flushRenames();
    await this.refreshOrcha();
    this.syncTranscript();
    this.syncTopicDetail();
    this.keepCachesWarm();
    this.render();
  }

  private async checkTmuxVersion(force = false): Promise<void> {
    if (this.tmuxVersionChecking || (!force && Date.now() - this.tmuxVersionCheckedAt < TMUX_VERSION_CHECK_MS)) return;
    this.tmuxVersionChecking = true;
    this.tmuxVersionCheckedAt = Date.now();
    let mismatch: ReturnType<typeof versionMismatch>;
    try {
      mismatch = versionMismatch(await this.tmux.serverVersion(), await this.tmux.clientVersion());
      const key = mismatch && `${mismatch.server}->${mismatch.client}`;
      if (!mismatch || (key === this.tmuxMismatchWarned && !force)) {
        this.tmuxMismatchWarned = key;
        return;
      }
      this.tmuxMismatchWarned = key;
    } finally {
      this.tmuxVersionChecking = false;
    }
    const { server, client } = mismatch;
    this.events.log('tmux-mismatch', { ...mismatch });
    void vscode.window
      .showWarningMessage(
        `tmux was upgraded (server ${server}, installed ${client}). Sessions can't be opened until the tmux server restarts. Running Claude turns will be cut off.`,
        'Restart sessions',
      )
      .then((choice) => (choice === 'Restart sessions' ? this.restartTmux(server, client) : undefined))
      .then(undefined, (error) => vscode.window.showErrorMessage(`tmux restart failed: ${(error as Error).message}`));
  }

  private async restartTmux(server: string, client: string): Promise<void> {
    if (this.restarting) return;
    this.restarting = true;
    try {
      const selected = this.selected;
      const wasRunning = new Set(this.running);
      this.bridge.detach();
      await this.tmux.killServer();
      this.running = new Set();
      if (!(await this.serverStopped())) {
        vscode.window.showErrorMessage('tmux restart failed: the old tmux server is still running.');
        return;
      }
      const active = this.store.all().filter((record) => wasRunning.has(record.id));
      this.events.log('tmux-restart', { server, client, sessions: active.length });
      for (const record of active) await this.resume(record.id, 'tmux-restart');
      this.tmuxMismatchWarned = undefined;
      await this.refresh();
      if (selected && this.selected === selected) {
        this.view?.webview.postMessage({ type: 'reset' });
        await this.open(selected);
      }
    } finally {
      this.restarting = false;
    }
  }

  private async serverStopped(): Promise<boolean> {
    for (let attempt = 0; attempt < 10; attempt++) {
      if ((await this.tmux.serverVersion()) === undefined) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  private haikuFull(): boolean {
    return Number(this.naming) + this.summarizing.size + this.briefGenerating.size + this.gapFilling.size >= MAX_HAIKU;
  }

  private syncTranscript(): void {
    const record = this.selected ? this.store.get(this.selected) : undefined;
    if (!this.view || !record || !isSettled(record, this.running.has(record.id))) {
      this.shownTranscript = undefined;
      return;
    }
    const shown = this.shownTranscript?.id === record.id && this.shownTranscript.file ? this.shownTranscript : undefined;
    const file = shown ? shown.file : this.live.get(record.id)?.transcriptPath ?? findTranscript(resumeId(record));
    const size = file ? sizeOf(file) : undefined;
    if (shown && shown.size === size) return;
    if (this.shownTranscript?.id !== record.id) this.events.log('doneView', { id: record.id });
    this.shownTranscript = { id: record.id, file, size };
    const view =
      file && size
        ? transcriptView(readRange(file, Math.max(0, size - TRANSCRIPT_TAIL_BYTES), size), size > TRANSCRIPT_TAIL_BYTES, TRANSCRIPT_MESSAGES)
        : { messages: [], omitted: false };
    this.view.webview.postMessage({ type: 'transcript', id: record.id, ...view });
  }

  private async refreshOrcha(): Promise<void> {
    if (!this.orchaRootsCache) this.orchaRootsResolvedAt = Date.now();
    const cached = (this.orchaRootsCache ??= this.orchaRoots().catch(() => []));
    const roots = await cached;
    if (!roots.length && Date.now() - this.orchaRootsResolvedAt > EMPTY_ROOTS_TTL_MS) this.orchaRootsCache = undefined;
    const stamp = roots.map((root) => `${root}@${modifiedAt(root)}${itemStamps(root)}`).join('|');
    if (stamp !== this.orchaRootsStamp) {
      this.orchaRootsStamp = stamp;
      this.orchaItems = roots.flatMap((root) => {
        try {
          return listOrchaItems(root);
        } catch {
          return [];
        }
      });
    }
    this.linksFromOrcha();
    const record = this.selected ? this.store.get(this.selected) : undefined;
    if (record) this.scanForOrcha(record.id);
    const match = record && linkedOrchaItem(this.orchaItems, record.orchaSlug, this.displayName(record.id));
    if (!match) {
      this.orcha = undefined;
      return;
    }
    if (record.typeInferred === true && !record.orchaSlug) this.actions.linkOrcha(record.id, match.slug);
    const statusModifiedAt = modifiedAt(path.join(match.folder, 'STATUS.md'));
    if (this.orcha?.item.folder === match.folder && this.orcha.statusModifiedAt === statusModifiedAt) return;
    const item = readOrchaItem(match.folder);
    this.orcha = item && { item, statusModifiedAt };
  }

  private scanForOrcha(id: string): void {
    const file = this.live.get(id)?.transcriptPath;
    if (!file || this.orchaScanning) return;
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    const previous = this.orchaScans.get(file);
    const scan = previous && previous.offset <= size ? previous : { offset: 0, mentions: emptyOrchaMentions(), created: emptyCreatedPrs() };
    this.orchaScans.set(file, scan);
    const link = () => {
      const mention = mentionedOrchaSlug(scan.mentions, this.orchaItems);
      const record = this.store.get(id);
      const command = mention?.source === 'command';
      if (mention && !command && record?.orchaVia) return;
      if (!mention || !record || (mention.slug === record.orchaSlug && (!command || record.orchaVia))) return;
      const write =
        command ||
        (!linkedOrchaItem(this.orchaItems, record.orchaSlug, undefined) && !linkedOrchaItem(this.orchaItems, undefined, this.displayName(id)));
      if (write) this.actions.linkOrcha(id, mention.slug, command ? 'command' : undefined);
    };
    if (scan.offset === size) return link();
    this.orchaScanning = true;
    readLinesFrom(file, scan.offset, size, (line) => {
      collectOrchaMentions(line, scan.mentions);
      collectCreatedPrs(line, scan.created);
    })
      .then((offset) => {
        scan.offset = offset;
        link();
      })
      .catch(() => this.orchaScans.delete(file))
      .finally(() => {
        this.orchaScanning = false;
      });
  }

  async repairFolderLinks(memory: vscode.Memento): Promise<void> {
    if (memory.get<boolean>(FOLDER_LINK_REPAIR_KEY)) return;
    await this.refreshOrcha();
    if (!this.orchaItems.length) return;
    for (const record of this.store.all()) {
      const slug = record.orchaSlug;
      if (!slug || record.typeInferred === undefined) continue;
      const file = this.live.get(record.id)?.transcriptPath ?? findTranscript(resumeId(record));
      const size = file ? sizeOf(file) : undefined;
      if (!file || size === undefined) continue;
      const mentions = emptyOrchaMentions();
      await readLinesFrom(file, 0, size, (line) => collectOrchaMentions(line, mentions));
      const original = findTranscript(record.id);
      const originalSize = original && original !== file ? sizeOf(original) : undefined;
      if (original && originalSize !== undefined) await readLinesFrom(original, 0, originalSize, (line) => collectOrchaMentions(line, mentions));
      const named = linkedOrchaItem(this.orchaItems, undefined, this.displayName(record.id))?.slug === slug;
      const latest = this.store.get(record.id);
      if (named || supportsOrchaLink(mentions, slug, this.orchaItems) || latest?.orchaSlug !== slug) continue;
      this.events.log('repairUnlink', { id: record.id, slug, typeReset: Boolean(latest.typeInferred) });
      this.store.update(record.id, { orchaSlug: undefined, orchaVia: undefined, ...(latest.typeInferred ? { type: null, typeInferred: undefined } : {}) });
      this.labelled.delete(record.id);
    }
    await memory.update(FOLDER_LINK_REPAIR_KEY, true);
  }

  private createdPrs(): OrchaPr[] {
    const file = this.selected ? this.live.get(this.selected)?.transcriptPath : undefined;
    return (file && this.orchaScans.get(file)?.created.prs) || [];
  }

  private orchaPanel() {
    if (!this.orcha) {
      const prs = this.createdPrs();
      return prs.length ? { slug: '', blockers: [], prs, files: [] } : null;
    }
    const { folder, slug, stage, current, nextStep, blockers, prs } = this.orcha.item;
    const files = ORCHA_FILES.filter((file) => fs.existsSync(path.join(folder, file)));
    return { slug, stage, current, nextStep, blockers, prs, files };
  }

  private async openOrchaFile(file: string): Promise<void> {
    if (!this.orcha || !ORCHA_FILES.includes(file)) return;
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(this.orcha.item.folder, file)), { preview: false });
  }

  private async reviewPr(url: string): Promise<void> {
    const prs = this.orcha ? this.orcha.item.prs : this.createdPrs();
    if (!this.selected || !prs.some((pr) => pr.url === url)) return;
    const commands = await vscode.commands.getCommands(true);
    if (!commands.includes('reviewDesk.reviewOwnPr')) {
      void vscode.window.showInformationMessage('Review Desk not installed');
      return;
    }
    await vscode.commands.executeCommand('reviewDesk.reviewOwnPr', { prUrl: url, sessionId: this.selected, orchaFolder: this.orcha?.item.folder });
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
    const record = this.store.get(id);
    if (!record) return;
    const activity = this.activityAt(id);
    const seen = record.seenAt;
    const newActivity = activity && (!seen || Date.parse(activity) > Date.parse(seen));
    if (newActivity) this.store.update(id, { seenAt: new Date().toISOString() });
  }

  private attentionInputs(): AttentionInput[] {
    return this.store.all().map((record) => ({
      id: record.id,
      status: record.status,
      running: this.running.has(record.id),
      state: this.stateOf(record.id),
      activityAt: this.activityAt(record.id),
      seenAt: record.seenAt,
      statusChangedAt: record.statusChangedAt,
    }));
  }

  async jumpToNextNeedingYou(): Promise<void> {
    const next = nextNeedingAttention(this.attentionInputs(), this.selected);
    if (!next) {
      vscode.window.setStatusBarMessage('No Claude session needs you right now', 2500);
      return;
    }
    await vscode.commands.executeCommand(`${SessionsView.id}.focus`);
    await this.select(next, 'jump');
  }

  async setStatus(id: string, requested: SessionStatus): Promise<void> {
    const current = this.store.get(id)?.status;
    const status = requested === 'done' && current !== 'windingDown' ? 'windingDown' : requested;
    if (status === current) return;
    const leaving = status === 'done' || status === 'windingDown';
    if (leaving && id === this.selected) this.view?.webview.postMessage({ type: 'advanceFrom', id });
    if (leaving && !this.hasActivity(id)) await this.actions.remove(id, 'empty');
    else await this.actions.setStatus(id, status);
  }

  private async pause(id: string, at: string): Promise<void> {
    const resumeAt = new Date(Date.parse(at));
    if (!(resumeAt.getTime() > Date.now())) return;
    await this.actions.setStatus(id, 'paused', resumeAt.toISOString());
  }

  private hasActivity(id: string): boolean {
    const record = this.store.get(id);
    // A switched Claude session (/clear, resume) means an earlier conversation exists.
    if (record?.claudeSessionId) return true;
    if (!record) return false;
    if (record.notes || (record.nameSetAt && !record.nameAuto)) return true;
    if (this.stateOf(id) === 'working') return true;
    const file = this.live.get(id)?.transcriptPath ?? findTranscript(resumeId(record));
    const size = file ? sizeOf(file) : undefined;
    if (!file || size === undefined) return false;
    return size > LABEL_HEAD_BYTES || hasConversation(readRange(file, 0, size));
  }

  private reactivateOnSubmit(data: string): void {
    const id = this.bridge.attached;
    const status = id && this.store.get(id)?.status;
    if (!id || data !== '\r' || !status || !REACTIVATED_BY_INPUT.has(status)) return;
    this.actions.setStatus(id, 'active', undefined, 'input');
  }

  toggleList(): void {
    this.view?.webview.postMessage({ type: 'toggleList' });
  }

  cycleSession(step: number): void {
    this.view?.webview.postMessage({ type: 'cycleSession', step });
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

  private trackClaudeSessions(): void {
    for (const record of this.store.all()) {
      const change = claudeSessionChange(record, this.live.get(record.id)?.transcriptPath);
      if (change) this.store.update(record.id, change);
    }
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
      const offsetKey = `${id}\0${file}`;
      const offset = this.transcriptOffsets.get(offsetKey);
      if (offset === undefined || size < offset) {
        this.transcriptOffsets.set(offsetKey, size);
        continue;
      }
      if (size === offset) continue;
      const raw = readRange(file, offset, size);
      const complete = raw.lastIndexOf('\n') + 1;
      if (!complete) continue;
      const chunk = raw.slice(0, complete);
      this.transcriptOffsets.set(offsetKey, offset + Buffer.byteLength(chunk));
      const now = new Date().toISOString();
      const title = lastCustomTitle(chunk);
      if (title) {
        this.renamedInClaude.set(id, { state: 'idle', title, updatedAt: now });
        const record = this.store.get(id);
        if (record?.nameAuto === 'claude' && record.name !== title) this.store.update(id, { name: title, nameAuto: 'title' });
      }
      if (containsInterrupt(chunk)) this.interruptedAt.set(id, now);
      if (this.labelled.has(id)) this.applyLabels(id, chunk, chunk);
      if (this.linkedFiles.get(id) === file) this.addLinks(id, promptLinks(chunk));
    }
  }

  private autoLabel(): void {
    let dormantBudget = DORMANT_LABELS_PER_POLL;
    for (const record of this.store.all()) {
      if (this.labelled.has(record.id)) continue;
      const running = this.running.has(record.id);
      const labels = wantsLabels(record) && !(record.name && isSettled(record, running) && isTyped(record));
      if (!labels) {
        this.labelled.add(record.id);
        continue;
      }
      if (!running && dormantBudget-- <= 0) continue;
      const file = this.live.get(record.id)?.transcriptPath ?? (running ? undefined : findTranscript(resumeId(record)));
      const size = file ? sizeOf(file) : undefined;
      if (file && size !== undefined) {
        const head = record.type === null ? readRange(file, 0, Math.min(size, LABEL_HEAD_BYTES)) : '';
        this.applyLabels(record.id, head, readRange(file, Math.max(0, size - LABEL_TAIL_BYTES), size));
      } else if (running) {
        continue;
      }
      this.labelled.add(record.id);
    }
  }

  private applyLabels(id: string, head: string, tail: string): void {
    const record = this.store.get(id);
    if (!record) return;
    const changes = {
      ...autoNameChange(record, autoName(titleSources(tail))),
      ...typeChange(record, record.type === null ? firstTaskPrompt(head) : undefined),
    };
    if (Object.keys(changes).length) this.store.update(id, changes);
  }

  private async backfillLinks(): Promise<void> {
    if (this.backfillingLinks) return;
    this.backfillingLinks = true;
    try {
      for (const record of this.store.all()) {
        const running = this.running.has(record.id);
        if (!running && this.linkedFiles.has(record.id)) continue;
        const file = this.live.get(record.id)?.transcriptPath ?? (running ? undefined : findTranscript(resumeId(record)));
        if (running && (!file || this.linkedFiles.get(record.id) === file)) continue;
        this.linkedFiles.set(record.id, file);
        const size = file ? sizeOf(file) : undefined;
        if (!file || size === undefined || record.linksSize === size) continue;
        const before = linksOf(record);
        const found = promptLinks(await this.linkWindow(file, size));
        const latest = this.store.get(record.id);
        if (latest) this.store.update(record.id, { links: mergeLinks(before, [...found, ...linksOf(latest)]), sourceUrl: undefined, linksSize: size });
      }
    } finally {
      this.backfillingLinks = false;
    }
  }

  private async linkWindow(file: string, size: number): Promise<string> {
    const lines: string[] = [];
    await readLinesFrom(file, 0, Math.min(size, LINKS_HEAD_BYTES), (line) => lines.push(line));
    if (size > LINKS_HEAD_BYTES) await readLinesFrom(file, Math.max(LINKS_HEAD_BYTES, size - LINKS_TAIL_BYTES), size, (line) => lines.push(line));
    return lines.join('\n');
  }

  private addLinks(id: string, found: string[]): void {
    const record = this.store.get(id);
    if (!record || !found.length) return;
    const current = linksOf(record);
    const links = mergeLinks(current, found);
    if (links.length !== current.length) this.store.update(id, { links, sourceUrl: undefined });
  }

  private linksFromOrcha(): void {
    for (const record of this.store.all()) {
      if (!record.orchaSlug || !this.linkedFiles.has(record.id)) continue;
      const url = firstUrl(this.orchaItems.find((item) => item.slug === record.orchaSlug)?.source);
      if (url) this.addLinks(record.id, [url]);
    }
  }

  private nameWithClaude(): void {
    if (this.naming || this.haikuFull()) return;
    for (const id of this.running) {
      const record = this.store.get(id);
      if (this.claudeNamed.has(id) || !record || !wantsClaudeName(record) || this.renamedInClaude.has(id)) continue;
      if (!createdSinceNaming(record, this.claudeNamingSince)) {
        this.claudeNamed.add(id);
        continue;
      }
      const state = this.stateOf(id);
      if (state !== 'done' && state !== 'idle') continue;
      const file = this.live.get(id)?.transcriptPath;
      const size = file ? sizeOf(file) : undefined;
      if (!file || size === undefined || this.namingSizes.get(id) === size) continue;
      this.namingSizes.set(id, size);
      if (size > NAMING_MAX_BYTES) {
        this.claudeNamed.add(id);
        continue;
      }
      this.naming = true;
      this.nameFromTranscript(id, file, size, record.nameSetAt)
        .catch(() => undefined)
        .finally(() => {
          this.naming = false;
        });
      return;
    }
  }

  private async nameFromTranscript(id: string, file: string, size: number, nameSetAt: string | undefined): Promise<void> {
    const lines: string[] = [];
    await readLinesFrom(file, 0, size, (line) => lines.push(line));
    const text = lines.join('\n');
    if (lastCustomTitle(text)) {
      this.claudeNamed.add(id);
      return;
    }
    const exchange = firstExchange(text);
    if (!exchange) return;
    this.claudeNamed.add(id);
    if (/^\/orcha\b/.test(exchange.prompt)) return;
    const stdout = await runHaiku(buildNamingPrompt(exchange.prompt, exchange.reply, recentManualNames(this.store.all())), this.namingAbort.signal);
    const named = stdout ? parseNamingReply(stdout) : undefined;
    if (named) this.applyClaudeName(id, named, nameSetAt);
  }

  private applyClaudeName(id: string, named: NamingReply, nameSetAt: string | undefined): void {
    const record = this.store.get(id);
    if (!record || record.nameSetAt !== nameSetAt || !wantsClaudeName(record) || this.renamedInClaude.has(id)) return;
    this.store.update(id, {
      name: named.name,
      nameAuto: 'claude',
      nameSetAt: undefined,
      ...(wantsInferredType(record) ? { type: named.type, typeInferred: true } : {}),
    });
  }

  private summarize(previous: Map<string, Live['state'] | undefined>): void {
    for (const id of this.running) {
      if (settledSinceLastPoll(previous.has(id), previous.get(id), this.stateOf(id))) this.summaryDue.add(id);
    }
    for (const id of this.summaryDue) {
      if (this.summarizing.size >= MAX_SUMMARIES || this.haikuFull()) return;
      const state = this.stateOf(id);
      if (this.summarizing.has(id) || state === 'working' || state === 'background' || state === 'blocked') continue;
      const record = this.store.get(id);
      const file = record && (this.live.get(id)?.transcriptPath ?? (this.running.has(id) ? undefined : findTranscript(resumeId(record))));
      const size = file ? sizeOf(file) : undefined;
      if (!record || !file || size === undefined) {
        this.summaryDue.delete(id);
        continue;
      }
      const lastAttemptAt = this.summaryAttempts.get(id) ?? record.summaryAt;
      const decision = summaryDecision({ file, size, summaryTranscript: record.summaryTranscript, summarySize: record.summarySize, lastAttemptAt }, Date.now());
      if (decision === 'wait') continue;
      this.summaryDue.delete(id);
      if (decision === 'skip') continue;
      this.summaryAttempts.set(id, new Date().toISOString());
      this.summarizing.add(id);
      this.summarizeTranscript(id, file, size)
        .catch(() => undefined)
        .finally(() => this.summarizing.delete(id));
    }
  }

  private async summarizeTranscript(id: string, file: string, size: number): Promise<void> {
    const turns = recentTurns(readRange(file, Math.max(0, size - SUMMARY_TAIL_BYTES), size), SUMMARY_PROMPTS);
    if (!turns.prompts.length && !turns.reply) return;
    const stdout = await runHaiku(buildSummaryPrompt(turns), this.namingAbort.signal);
    const summary = stdout ? parseSummaryReply(stdout) : undefined;
    if (summary && this.store.get(id)) {
      this.store.update(id, { summary, summaryAt: new Date().toISOString(), summaryTranscript: file, summarySize: size });
    }
  }

  private considerBrief(id: string): void {
    const record = this.store.get(id);
    if (!record || record.status === 'done') return;
    let target = this.briefing.get(id);
    if (!target) {
      const file = this.live.get(id)?.transcriptPath ?? findTranscript(resumeId(record));
      const size = file ? sizeOf(file) : undefined;
      if (!file || !size) return;
      const activityAt = lastConversationAt(readRange(file, Math.max(0, size - BRIEF_ACTIVITY_BYTES), size));
      const afterHours = vscode.workspace.getConfiguration('claudeSessions').get<number>('briefAfterHours') ?? 4;
      const input = { status: record.status, lastActivityAt: activityAt, briefDismissedAt: record.briefDismissedAt };
      if (activityAt === undefined || !shouldBrief(input, Date.now(), afterHours)) return;
      target = { file, activityAt };
      this.briefing.set(id, target);
      this.events.log('brief', { id, action: 'shown' });
    }
    const key = `${target.file}|${target.activityAt}`;
    if (briefIsCurrent(record, target.file, target.activityAt) || this.briefGenerating.has(id) || this.briefFailures.get(id) === key) return;
    if (this.briefGenerating.size >= MAX_SUMMARIES || this.haikuFull()) return;
    this.briefGenerating.add(id);
    this.writeBrief(id, target.file, target.activityAt)
      .catch(() => false)
      .then((written) => {
        if (!written) this.briefFailures.set(id, key);
      })
      .finally(() => {
        this.briefGenerating.delete(id);
        this.scheduleRefresh();
      });
  }

  private async writeBrief(id: string, file: string, activityAt: number): Promise<boolean> {
    const size = sizeOf(file);
    if (!size) return false;
    const opening = firstTaskPrompt(readRange(file, 0, Math.min(size, BRIEF_HEAD_BYTES)));
    const turns = recentTurns(readRange(file, Math.max(0, size - BRIEF_TAIL_BYTES), size), BRIEF_PROMPTS);
    if (!opening && !turns.prompts.length && !turns.reply) return false;
    const stdout = await runHaiku(buildBriefPrompt({ ...turns, opening }), this.namingAbort.signal);
    const brief = stdout ? parseBriefReply(stdout) : undefined;
    if (!brief || !this.store.get(id)) return false;
    this.store.update(id, { brief, briefAt: new Date().toISOString(), briefTranscript: file, briefActivityAt: new Date(activityAt).toISOString() });
    return true;
  }

  private briefPanel() {
    const id = this.selected;
    const target = id ? this.briefing.get(id) : undefined;
    const record = id ? this.store.get(id) : undefined;
    if (!id || !target || !record || record.status === 'done') return null;
    if (briefIsCurrent(record, target.file, target.activityAt)) return { id, text: record.brief };
    return this.briefGenerating.has(id) ? { id, pending: true } : null;
  }

  private dismissBrief(id: string): void {
    if (!this.briefing.delete(id)) return;
    this.events.log('brief', { id, action: 'dismissed', via: 'close' });
    this.store.update(id, { briefDismissedAt: new Date().toISOString() });
  }

  private endBriefOnSubmit(data: string): void {
    const id = this.bridge.attached;
    if (!id || data !== '\r' || !this.briefing.delete(id)) return;
    this.events.log('brief', { id, action: 'dismissed', via: 'input' });
    this.store.update(id, { briefDismissedAt: new Date().toISOString() });
    this.render();
  }

  private loadTopics(force = false): void {
    if (this.topicsLoading || (!force && Date.now() - this.topicsFetchedAt < TOPICS_TTL_MS)) return;
    this.topicsLoading = true;
    this.topicsFetchedAt = Date.now();
    this.planner
      .topics()
      .then((topics) => {
        this.topics = topics;
        this.linkOrchaTopics();
        this.refreshStaleTopicDetail();
        this.render();
      })
      .catch(() => undefined)
      .finally(() => {
        this.topicsLoading = false;
      });
  }

  private refreshStaleTopicDetail(): void {
    const topic = this.topicDetail?.topic;
    const summary = topic && this.topics?.find((candidate) => candidate.id === topic.id);
    if (summary && topicDetailStale(summary, topic)) this.syncTopicDetail(true);
  }

  private linkOrchaTopics(): void {
    if (!this.topics) return;
    for (const record of this.store.all()) {
      if (record.topicId || record.topicUnlinked) continue;
      const slug = explicitOrchaSlug(record);
      const topic = orchaTopic(slug, this.topics);
      if (topic) this.linkTopic(record.id, topic.id, 'orcha', slug);
    }
  }

  private dropStaleOrchaTopics(): void {
    for (const record of this.store.all()) {
      if (!orchaTopicLinkStale(record)) continue;
      this.store.update(record.id, { topicId: undefined, topicViaOrchaSlug: undefined });
      this.events.log('topicUnlink', { id: record.id, topicId: record.topicId, via: 'orchaChange' });
      if (record.id === this.selected) this.topicDetail = undefined;
    }
  }

  private linkTopic(id: string, topicId: string, via: string, viaOrchaSlug?: string): void {
    if (!this.store.get(id)) return;
    this.store.update(id, {
      topicId,
      topicViaOrchaSlug: viaOrchaSlug,
      topicUnlinked: undefined,
      topicSuggestDismissed: undefined,
      topicGapFillTranscript: undefined,
      topicGapFillOffset: undefined,
    });
    this.events.log('topicLink', { id, topicId, via });
    if (id === this.selected) this.topicDetail = undefined;
  }

  private async linkTopicByHand(id: string, topicId: string, via: string, topics = this.topics): Promise<void> {
    const record = this.store.get(id);
    const slug = record && explicitOrchaSlug(record);
    const summary = topics?.find((topic) => topic.id === topicId);
    this.linkTopic(id, topicId, via);
    if (slug && summary && !summary.orchaSlug && !topics?.some((topic) => topic.orchaSlug === slug)) await this.planner.updateTopic(topicId, { orchaSlug: slug });
    this.loadTopics(true);
  }

  async pickTopic(id: string, via: string): Promise<void> {
    const record = this.store.get(id);
    const topics = record && (await this.planner.topics());
    if (!record || !topics) return;
    const newName = record.orchaSlug ?? this.displayName(id);
    const items = [
      ...(newName ? [{ label: '$(add) New topic from this session’s name', description: newName, topicId: undefined }] : []),
      ...topics.map((topic) => ({
        label: topic.id === record.topicId ? `$(check) ${topic.name}` : topic.name,
        description: describeTopic(topic),
        topicId: topic.id,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Link this session to a planner topic', matchOnDescription: true });
    if (!picked || picked.topicId === record.topicId) return;
    if (picked.topicId) return this.linkTopicByHand(id, picked.topicId, via, topics);
    const topicId = newName && (await this.planner.createTopic(newName));
    if (!topicId) return;
    const slug = explicitOrchaSlug(record);
    if (slug && !topics.some((topic) => topic.orchaSlug === slug)) await this.planner.updateTopic(topicId, { orchaSlug: slug });
    this.linkTopic(id, topicId, via);
    this.loadTopics(true);
  }

  unlinkTopic(id: string): void {
    const topicId = this.store.get(id)?.topicId;
    if (!topicId) return;
    this.store.update(id, { topicId: undefined, topicViaOrchaSlug: undefined, topicUnlinked: true });
    this.events.log('topicUnlink', { id, topicId });
  }

  private dismissTopicSuggestion(id: string, topicId: string): void {
    if (!this.store.get(id)) return;
    this.store.update(id, { topicSuggestDismissed: topicId });
    this.events.log('topicSuggestDismiss', { id, topicId });
  }

  async pickGroup(id: string): Promise<void> {
    const record = this.store.get(id);
    if (!record) return;
    const names = [...new Set(this.store.all().filter((other) => other.status !== 'done' && other.group).map((other) => other.group!))];
    const items = [
      { label: '$(add) New group…', group: undefined },
      ...names.sort((a, b) => a.localeCompare(b)).map((name) => ({ label: name === record.group ? `$(check) ${name}` : name, group: name })),
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: record.group ? 'Move this session to a group' : 'Add this session to a group' });
    if (!picked) return;
    const group = picked.group ?? (await this.askGroupName('New group name'));
    if (group) this.setGroup(id, group, 'picker');
  }

  removeFromGroup(id: string): void {
    const group = this.store.get(id)?.group;
    if (!group) return;
    this.store.update(id, { group: undefined });
    this.events.log('groupLeave', { id, group });
  }

  async renameGroup(from: string): Promise<void> {
    const to = await this.askGroupName('Rename group', from);
    if (!to || to === from) return;
    if (this.store.all().some((record) => record.group === to)) {
      const answer = await vscode.window.showWarningMessage(
        `Group "${to}" already exists. The sessions will be merged into it.`,
        { modal: true },
        'Merge',
      );
      if (answer !== 'Merge') return;
    }
    const members = this.groupMembers(from);
    for (const record of members) this.store.update(record.id, { group: to });
    this.events.log('groupRename', { from, to, count: members.length });
  }

  ungroupAll(group: string): void {
    const members = this.groupMembers(group);
    for (const record of members) this.store.update(record.id, { group: undefined });
    this.events.log('groupUngroup', { group, count: members.length });
  }

  private setGroup(id: string, group: string, via: string): void {
    const from = this.store.get(id)?.group;
    if (from === group) return;
    this.store.update(id, { group });
    this.events.log('groupJoin', { id, group, ...(from && { from }), via });
  }

  private groupMembers(group: string): SessionRecord[] {
    return this.store.all().filter((record) => record.group === group);
  }

  private async askGroupName(prompt: string, value?: string): Promise<string | undefined> {
    const raw = await vscode.window.showInputBox({ prompt, value, validateInput: groupNameError });
    return raw?.trim().replace(/\s+/g, ' ') || undefined;
  }

  sessionsForTopic(topicId: string): { id: string; name: string; status: SessionStatus }[] {
    return this.store
      .all()
      .filter((record) => record.topicId === topicId)
      .map((record) => ({ id: record.id, name: this.displayName(record.id) ?? 'New session', status: record.status }));
  }

  private topicSuggestion(record: SessionRecord, name: string | undefined, links: string[]): { topicId: string; name: string } | undefined {
    if (!this.topics || record.topicId || record.status === 'done') return undefined;
    const guessed = explicitOrchaSlug(record) ? undefined : orchaTopic(record.orchaSlug, this.topics);
    const topic = guessed ?? suggestTopic({ name, links }, this.topics);
    return topic && topic.id !== record.topicSuggestDismissed ? { topicId: topic.id, name: topic.name } : undefined;
  }

  private syncTopicDetail(force = false): void {
    const topicId = this.selected ? this.store.get(this.selected)?.topicId : undefined;
    if (!topicId) {
      this.topicDetail = undefined;
      return;
    }
    if (!force && this.topicDetail?.topicId === topicId) return;
    const detail: { topicId: string; topic?: Topic } = { topicId, topic: this.topicDetail?.topicId === topicId ? this.topicDetail.topic : undefined };
    this.topicDetail = detail;
    this.planner.topic(topicId).then((topic) => {
      if (this.topicDetail !== detail) return;
      detail.topic = topic;
      this.render();
    });
  }

  private topicPanel() {
    const topic = this.topicDetail?.topic;
    const record = this.selected ? this.store.get(this.selected) : undefined;
    if (!topic || !this.topics || record?.topicId !== topic.id) return null;
    const entries = [...topic.entries]
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-HEADER_ENTRIES)
      .map((entry) => ({ kind: entry.kind, text: entry.text, link: entry.link }));
    return { name: topic.name, entries };
  }

  private gapFill(previous: Map<string, Live['state'] | undefined>): void {
    for (const id of this.running) {
      if (this.store.get(id)?.topicId && settledSinceLastPoll(previous.has(id), previous.get(id), this.stateOf(id))) this.gapFillDue.add(id);
    }
    if (!this.topics) return;
    for (const id of this.gapFillDue) {
      if (this.gapFilling.size >= MAX_SUMMARIES || this.haikuFull()) return;
      const state = this.stateOf(id);
      if (this.gapFilling.has(id) || state === 'working' || state === 'background' || state === 'blocked') continue;
      const record = this.store.get(id);
      const topicId = record?.topicId;
      const file = this.live.get(id)?.transcriptPath;
      const size = file ? sizeOf(file) : undefined;
      if (!record || !topicId || !file || size === undefined) {
        this.gapFillDue.delete(id);
        continue;
      }
      if ([...this.gapFilling.values()].includes(topicId)) continue;
      const start = gapFillStart(record, file, size, GAP_FILL_MAX_BYTES);
      const key = `${topicId}|${file}|${start}|${size}`;
      const decision =
        this.gapFillFailures.get(id) === key
          ? 'skip'
          : summaryDecision(
              { file, size, summaryTranscript: record.topicGapFillTranscript, summarySize: record.topicGapFillOffset, lastAttemptAt: this.gapFillAttempts.get(id) },
              Date.now(),
            );
      if (decision === 'wait') continue;
      this.gapFillDue.delete(id);
      if (decision === 'skip') continue;
      this.gapFillAttempts.set(id, new Date().toISOString());
      this.gapFilling.set(id, topicId);
      this.fillTopicGaps(id, topicId, file, start, size)
        .catch(() => false)
        .then((filled) => {
          if (!filled) this.gapFillFailures.set(id, key);
        })
        .finally(() => this.gapFilling.delete(id));
    }
  }

  private async fillTopicGaps(id: string, topicId: string, file: string, start: number, size: number): Promise<boolean> {
    const raw = readRange(file, start, size);
    const complete = raw.slice(0, raw.lastIndexOf('\n') + 1);
    const end = start + Buffer.byteLength(complete);
    const turns = transcriptView(complete, false, GAP_FILL_MESSAGES).messages.filter((message): message is Turn => message.kind !== 'tool');
    const done = () => this.store.update(id, { topicGapFillTranscript: file, topicGapFillOffset: end });
    if (!turns.length) {
      done();
      return true;
    }
    const topic = await this.planner.topic(topicId);
    if (!topic) return false;
    const stdout = await runHaiku(buildGapFillPrompt(topic.name, topic.entries, turns), this.namingAbort.signal);
    const milestones = stdout ? parseGapFillReply(stdout) : undefined;
    if (!milestones) return false;
    if (this.store.get(id)?.topicId !== topicId) return true;
    const added = milestones.length ? await this.planner.addEntries(topicId, id, milestones) : 0;
    if (added === undefined) return false;
    this.events.log('topicGapFill', { id, topicId, count: added });
    done();
    if (id === this.selected) this.syncTopicDetail(true);
    this.loadTopics(true);
    return true;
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
            description: 'Active',
            id: record.id,
          })),
          { canPickMany: true, placeHolder: 'Sessions to restore' },
        );
        if (!picked?.length) return;
        const ids = new Set(picked.map((item) => item.id));
        chosen = dormant.filter((record) => ids.has(record.id));
      }
    }
    for (const record of chosen) await this.resume(record.id, 'restore');
    await this.refresh();
  }

  private async applyLifecycle(previous: Map<string, Live['state'] | undefined>): Promise<void> {
    const now = Date.now();
    for (const record of this.store.all()) {
      const action = windDownAction(record, previous.get(record.id), this.stateOf(record.id), now);
      const due = pauseDue(record, now);
      if (action === 'reactivate') {
        await this.actions.setStatus(record.id, 'active', undefined, 'activity');
      } else if (due) {
        await this.actions.setStatus(record.id, 'active', undefined, 'pauseDue');
        if (!this.running.has(record.id) && !this.restarting) await this.resume(record.id, 'pauseDue');
      } else if (action === 'close') {
        await this.actions.setStatus(record.id, 'done', undefined, 'windDown');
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
    this.events.log('rename', { id });
    this.actions.setName(id, name);
    this.labelled.delete(id);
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
    view.onDidChangeVisibility(() => {
      if (view.visible) view.webview.postMessage({ type: 'repaint' });
    });
  }

  private handle(message: ViewMessage): void {
    switch (message.type) {
      case 'ready':
        this.bridge.detach();
        this.shownTranscript = undefined;
        this.refresh().then(() => {
          if (this.selected) this.select(this.selected, 'restore');
        });
        break;
      case 'newSession':
        vscode.commands.executeCommand('claudeSessions.newSession');
        break;
      case 'newSessionMenu':
        this.showNewSessionMenu();
        break;
      case 'select':
        this.select(message.id, message.via);
        break;
      case 'resume':
        if (message.id !== this.selected) break;
        this.events.log('doneResume', { id: message.id });
        this.open(message.id);
        break;
      case 'input':
        this.noteInterrupt(message.data);
        this.reactivateOnSubmit(message.data);
        this.endBriefOnSubmit(message.data);
        this.bridge.write(message.data);
        break;
      case 'resize':
        this.bridge.resize(message.cols, message.rows);
        break;
      case 'openLink':
        this.events.log('linkOpen', { via: 'link' });
        this.openWeb(message.url);
        break;
      case 'reviewPr':
        void this.reviewPr(message.url);
        break;
      case 'openLinks':
        this.openLinks(message.id);
        break;
      case 'setStatus':
        this.setStatus(message.id, message.status);
        break;
      case 'pause':
        this.pause(message.id, message.at);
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
      case 'move':
        this.move(message.id, message.beforeId, message.status, message.group, message.sessionType);
        break;
      case 'checkLinks':
        this.checkLinks(message.requestId, message.candidates);
        break;
      case 'openFile':
        this.openFile(message.text);
        break;
      case 'openOrchaFile':
        this.openOrchaFile(message.file);
        break;
      case 'dismissBrief':
        this.dismissBrief(message.id);
        break;
      case 'linkTopic':
        this.linkTopicByHand(message.id, message.topicId, 'chip');
        break;
      case 'pickTopic':
        this.pickTopic(message.id, 'picker');
        break;
      case 'dismissTopicSuggestion':
        this.dismissTopicSuggestion(message.id, message.topicId);
        break;
      case 'openTopic':
        this.planner.reveal();
        break;
      case 'todoAdd':
        this.editTodos(() => this.todos.add(message.text));
        break;
      case 'todoDone':
        this.editTodos(() => this.todos.remove(message.id));
        break;
      case 'todoMove':
        this.editTodos(() => this.todos.move(message.id, { beforeId: message.beforeId, afterId: message.afterId }));
        break;
      case 'loadUsage':
        this.usageOpen = true;
        this.usageRange = message.rangeDays;
        this.usageOffset = message.offset;
        this.postUsage();
        this.usage.refresh();
        break;
      case 'closeUsage':
        this.usageOpen = false;
        break;
      case 'freshOrcha':
        Promise.resolve(vscode.commands.executeCommand('claudeSessions.freshOrcha', { sessionId: message.id })).then(() => {
          if (this.usageOpen) this.postUsage();
        });
        break;
    }
  }

  private usageChanged(): void {
    if (this.usageOpen) this.postUsage();
    this.scheduleRefresh();
  }

  private usageProgressed(): void {
    if (this.usageOpen) this.postUsage();
  }

  private usageSettings() {
    const config = vscode.workspace.getConfiguration('claudeSessions');
    return {
      prices: mergePrices(config.get('usagePrices')),
      fableReset: { day: config.get<string>('fableResetDay') ?? 'monday', time: config.get<string>('fableResetTime') ?? '09:00' },
    };
  }

  private turnRunning(id: string): boolean {
    return this.running.has(id) && this.stateOf(id) === 'working';
  }

  // Claude Code also appends bookkeeping entries to idle transcripts, so only an API call proves the cache was refreshed.
  private lastApiCall(record: SessionRecord): Request | undefined {
    const file = this.live.get(record.id)?.transcriptPath;
    if (!file) return this.usage.lastRequest(resumeId(record));
    try {
      const size = fs.statSync(file).size;
      const cached = this.apiCalls.get(file);
      if (cached?.size === size) return cached.request;
      const scan = emptyFileScan(resumeId(record), null, null);
      for (const line of readRange(file, Math.max(0, size - KEEPALIVE_TAIL_BYTES), size).split('\n')) scanLine(line, scan);
      const request = scan.requests.at(-1) ?? this.usage.lastRequest(resumeId(record));
      this.apiCalls.set(file, { size, request });
      return request;
    } catch {
      return this.usage.lastRequest(resumeId(record));
    }
  }

  private warmth(record: SessionRecord, prices = this.usageSettings().prices, now = Date.now()): CacheWarmth | undefined {
    if (record.status === 'done' || this.turnRunning(record.id)) return undefined;
    return cacheWarmth(this.lastApiCall(record), prices, now);
  }

  private cacheRow(record: SessionRecord, prices: Prices, now: number) {
    const warmth = this.warmth(record, prices, now);
    if (!warmth) return undefined;
    if (warmth.state === 'cold') return { state: warmth.state, amount: warmth.amount };
    return { state: warmth.state, amount: warmth.amount, minutesLeft: Math.max(1, Math.ceil((warmth.expiresAt - now) / 60_000)) };
  }

  private trailingPings(id: string): number {
    const file = this.live.get(id)?.transcriptPath;
    if (!file) return MAX_PINGS;
    try {
      const size = fs.statSync(file).size;
      return trailingKeepalives(readRange(file, Math.max(0, size - KEEPALIVE_TAIL_BYTES), size));
    } catch {
      return MAX_PINGS;
    }
  }

  // The ping's own turn would otherwise look like new activity: summaries, gap fills and the "needs you" flag.
  private hidePings(previous: Map<string, ReturnType<SessionsView['stateOf']>>): void {
    const now = Date.now();
    for (const [id, ping] of this.pinging) {
      if (now - ping.at > PING_HIDE_MS) {
        this.pinging.delete(id);
        continue;
      }
      if (previous.has(id)) previous.set(id, this.stateOf(id));
      const record = this.store.get(id);
      const activity = this.activityAt(id);
      if (ping.wasSeen && record && activity && (!record.seenAt || Date.parse(activity) > Date.parse(record.seenAt))) {
        this.store.update(id, { seenAt: new Date().toISOString() });
      }
    }
  }

  private async ping(record: SessionRecord, pingsSoFar: number): Promise<void> {
    const id = record.id;
    const input = this.attentionInputs().find((candidate) => candidate.id === id);
    this.pinging.set(id, { at: Date.now(), wasSeen: Boolean(input && !needsAttention(input)) });
    const screen = await this.tmux.screen(id).catch(() => '');
    if (!promptIsEmpty(screen)) {
      this.pinging.delete(id);
      return;
    }
    await this.tmux.sendLine(id, KEEPALIVE_PROMPT);
    this.events.log('keepalive', { id, ping: pingsSoFar + 1 });
  }

  private keepCachesWarm(): void {
    const { prices } = this.usageSettings();
    const now = Date.now();
    for (const record of this.store.all()) {
      if (record.status !== 'active' || !this.running.has(record.id) || this.pinging.has(record.id)) continue;
      const state = this.stateOf(record.id);
      if (state !== 'idle' && state !== 'done' && state !== 'interrupted') continue;
      const warmth = this.warmth(record, prices, now);
      if (!worthWarning(warmth)) continue;
      const pings = this.trailingPings(record.id);
      if (pingDue(warmth, pings, now)) {
        void this.ping(record, pings).catch((error) => this.events.log('keepalive-failed', { id: record.id, error: String(error) }));
        continue;
      }
      if (willPing(warmth, pings) || this.cacheWarned.get(record.id) === warmth.expiresAt) continue;
      this.cacheWarned.set(record.id, warmth.expiresAt);
      const minutes = Math.max(1, Math.round((warmth.expiresAt - now) / 60_000));
      const name = this.displayName(record.id) ?? 'A Claude session';
      execFile(
        'terminal-notifier',
        ['-title', 'Claude cache expiring', '-subtitle', name, '-message', `Cache expires in ${minutes} min. After that, the next message re-sends ${Math.round(warmth.amount.tokens / 1000)}k tokens.`, '-group', `claude-cache-${record.id}`, '-activate', 'com.microsoft.VSCode'],
        (error) => {
          if (error) this.events.log('cache-warning-failed', { id: record.id, error: error.message });
        },
      );
    }
  }

  private postUsage(): void {
    const data = this.usage.data;
    if (!data) {
      this.view?.webview.postMessage({ type: 'usage', scanning: this.usage.progress ?? { done: 0, total: 0 }, error: this.usage.error });
      return;
    }
    const sessions: SessionInfo[] = this.store.all().map((record) => ({
      id: record.id,
      claudeSessionId: resumeId(record),
      name: this.displayName(record.id) ?? 'New session',
      orchaSlug: record.orchaSlug,
      group: record.group,
      status: record.status,
      busy: this.turnRunning(record.id),
    }));
    const report = buildReport(data.rows, { now: Date.now(), rangeDays: this.usageRange, offset: this.usageOffset, sessions, titles: data.titles, ...this.usageSettings() });
    this.view?.webview.postMessage({ type: 'usage', report, scanning: this.usage.progress });
  }

  private openWeb(url: string): void {
    if (isWebUrl(url)) vscode.env.openExternal(vscode.Uri.parse(url));
  }

  private async openLinks(id: string): Promise<void> {
    const record = this.store.get(id);
    const links = record ? linksOf(record).filter(isWebUrl) : [];
    if (links.length) this.events.log('linkOpen', { id, via: 'source' });
    if (links.length <= 1) {
      if (links[0]) this.openWeb(links[0]);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      links.map((url) => ({ label: linkLabel(url), detail: url, url })),
      { placeHolder: 'Open a link from this session', matchOnDetail: true },
    );
    if (picked) this.openWeb(picked.url);
  }

  private move(id: string, beforeId: string | null, status: SessionStatus, group?: string, sessionType?: SessionType): void {
    this.store.move(id, beforeId);
    if (group) this.setGroup(id, group, 'drag');
    if (sessionType) {
      if (this.store.get(id)?.type !== sessionType) this.actions.setType(id, sessionType);
      this.removeFromGroup(id);
    }
    if (this.store.get(id)?.status !== status) this.setStatus(id, status);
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
    const { prices } = this.usageSettings();
    const rows = this.store.all().map((record) => {
      const name = this.displayName(record.id);
      const input = attention.get(record.id)!;
      const links = linksOf(record);
      return {
        activityAt: input.activityAt,
        needsYou: needsAttention(input, this.selected),
        stale: record.status === 'active' && input.running && isStale(input.activityAt, now, staleHours),
        id: record.id,
        name: name ?? 'New session',
        named: name !== undefined,
        type: record.type,
        status: record.status,
        windDownUntil: record.windDownUntil,
        pausedUntil: record.pausedUntil,
        statusChangedAt: record.statusChangedAt,
        notes: record.notes ?? '',
        links,
        linkKind: links[0] && linkKind(links[0]),
        summary: record.summary,
        summaryAt: record.summaryAt,
        topicLinked: Boolean(record.topicId),
        orcha: Boolean(record.orchaSlug),
        group: record.group,
        topicSuggestion: this.topicSuggestion(record, name, links),
        running: this.running.has(record.id),
        state: this.stateOf(record.id),
        selected: record.id === this.selected,
        cache: this.cacheRow(record, prices, now),
      };
    });
    const count = rows.filter((row) => row.needsYou).length;
    this.view.badge = count ? { value: count, tooltip: `${count} Claude session${count === 1 ? ' needs' : 's need'} you` } : undefined;
    this.view.webview.postMessage({
      type: 'state',
      rows,
      orcha: this.orchaPanel(),
      brief: this.briefPanel(),
      topic: this.topicPanel(),
      topicsAvailable: Boolean(this.topics),
      todos: this.todoRows(),
      terminal: this.terminalSettings(),
    });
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
    const scripts = ['vendor/xterm.js', 'vendor/addon-fit.js', 'vendor/addon-clipboard.js', 'search.js', 'webLinks.js', 'names.js', 'usage.js', 'sessions.js'];
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri('vendor', 'xterm.css')}">
<link rel="stylesheet" href="${uri('sessions.css')}">
<link rel="stylesheet" href="${uri('usage.css')}">
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
<div class="layout">
  <aside class="list">
    <div class="top">
      <div class="split">
        <button id="new" class="split-main"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3v10M3 8h10"/></svg>New session</button>
        <button id="more" class="split-more" aria-label="More ways to start"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 3.5l3 3 3-3"/></svg></button>
      </div>
      <button id="usage-open" class="icon-button" title="Token usage" aria-label="Token usage"><svg width="13" height="13" viewBox="0 0 14 14" fill="currentColor"><rect x="1" y="8" width="3" height="5"/><rect x="5.5" y="4" width="3" height="9"/><rect x="10" y="1" width="3" height="12"/></svg></button>
      <button id="list-hide" class="icon-button" title="Hide the session list" aria-label="Hide the session list"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M10 4l-4 4 4 4"/></svg></button>
    </div>
    <div class="search-wrap"><input id="search" class="search" type="search" placeholder="Search names and notes" aria-label="Search sessions" spellcheck="false"></div>
    <div id="groups"></div>
    <section id="notes" class="notes" hidden>
      <div class="notes-head">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3.5 2.5h6l3 3v8h-9z"/><path d="M9.5 2.5v3h3M5.5 8.5h5M5.5 11h3.5"/></svg>
        <span id="notes-title"></span>
        <button id="notes-source" class="source-link" hidden></button>
        <button id="notes-toggle" class="icon-button" aria-label="Collapse notes"><svg class="chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 6l4 4 4-4"/></svg></button>
      </div>
      <div id="notes-summary" class="notes-summary" hidden></div>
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
  <div id="splitter" class="splitter" title="Drag to resize, double-click to hide"></div>
  <button id="list-show" class="list-show" title="Show the session list" aria-label="Show the session list"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6 4l4 4-4 4"/></svg></button>
  <main class="pane">
    <header id="orcha" class="orcha" hidden>
      <div class="orcha-line">
        <svg class="orcha-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="4" cy="4" r="1.5"/><circle cx="12" cy="12" r="1.5"/><path d="M5.5 4h3a2 2 0 0 1 2 2v4.5"/></svg>
        <i id="orcha-stage" class="stage-chip"></i>
        <span id="orcha-slug" class="orcha-slug"></span>
        <i id="orcha-blocked" class="orcha-blocked" title="Blocked" hidden></i>
        <span id="orcha-now" class="orcha-now"></span>
        <span id="orcha-links" class="orcha-links"></span>
        <button id="orcha-toggle" class="icon-button" aria-label="Expand orcha item"><svg class="chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 6l4 4 4-4"/></svg></button>
      </div>
      <div id="orcha-body" class="orcha-body"></div>
    </header>
    <header id="topic" class="brief topic" hidden>
      <svg class="brief-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M3 2.5h10v11l-5-3-5 3z"/></svg>
      <div class="topic-main">
        <button id="topic-chip" class="topic-chip" title="Show in the planner"></button>
        <div id="topic-entries" class="brief-body"></div>
      </div>
    </header>
    <header id="brief" class="brief" hidden>
      <svg class="brief-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/></svg>
      <div id="brief-body" class="brief-body"></div>
      <button id="brief-close" class="icon-button" title="Dismiss" aria-label="Dismiss the brief"><svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 2l6 6M8 2l-6 6"/></svg></button>
    </header>
    <header id="cache" class="cache-banner" hidden>
      <span id="cache-body"></span>
    </header>
    <div class="terminal-wrap">
      <div id="terminal" class="terminal"></div>
      <div id="placeholder" class="placeholder">Pick a session, or start a new one.</div>
    </div>
  </main>
</div>
<div id="type-menu" class="popover" hidden></div>
<section id="usage" class="usage" hidden></section>
${scripts.map((script) => `<script nonce="${nonce}" src="${uri(...script.split('/'))}"></script>`).join('\n')}
</body>
</html>`;
  }
}

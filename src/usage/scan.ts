import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readLinesFrom } from '../transcripts';

export const USAGE_CACHE_FILE = path.join(os.homedir(), '.claude', 'vscode-sessions', 'usage-cache.json');
const CACHE_VERSION = 1;
const REWRITE_MIN_WRITE = 20_000;
export const HOUR_MS = 3_600_000;
const FIVE_MIN_MS = 300_000;
export const MAX_AGE_DAYS = 90;
const MAX_AGE_MS = MAX_AGE_DAYS * 24 * HOUR_MS;

export type RewriteCause = 'start' | 'idle' | 'modelSwitch' | 'compaction' | 'other';

export interface Request {
  key: string;
  t: number;
  model: string;
  fast: boolean;
  input: number;
  write5m: number;
  write1h: number;
  read: number;
  output: number;
  ctx: number;
  ttlMs: number;
  fresh: boolean;
  rewrite: RewriteCause | null;
}

export interface UsageRow extends Request {
  session: string;
  agent: string | null;
  agentType: string | null;
}

interface Carry {
  prevCtx?: number;
  prevT?: number;
  prevModel?: string;
  ttlMs: number;
  compacted: boolean;
  sawAssistant: boolean;
}

export interface FileScan {
  offset: number;
  mtimeMs: number;
  session: string;
  agent: string | null;
  agentType: string | null;
  customTitle?: string;
  aiTitle?: string;
  requests: Request[];
  carry: Carry;
}

export interface UsageCache {
  version: number;
  files: Record<string, FileScan>;
}

export interface TranscriptFile {
  file: string;
  session: string;
  agent: string | null;
}

export interface ScanResult {
  rows: UsageRow[];
  titles: Record<string, string>;
}

export function emptyFileScan(session: string, agent: string | null, agentType: string | null): FileScan {
  return { offset: 0, mtimeMs: 0, session, agent, agentType, requests: [], carry: { ttlMs: HOUR_MS, compacted: false, sawAssistant: false } };
}

function rewriteCause(carry: Carry, t: number, model: string): RewriteCause {
  if (carry.prevT === undefined) return 'start';
  if (t - carry.prevT > carry.ttlMs) return 'idle';
  if (carry.prevModel !== model) return 'modelSwitch';
  if (carry.compacted) return 'compaction';
  return 'other';
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function recentRequest(requests: Request[], key: string): Request | undefined {
  for (let i = requests.length - 1; i >= Math.max(0, requests.length - 64); i--) if (requests[i].key === key) return requests[i];
  return undefined;
}

export function scanLine(line: string, scan: FileScan): void {
  if (!line.includes('"usage"') && !line.includes('compact_boundary') && !line.includes('-title"')) return;
  let entry: Record<string, any>;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    scan.carry.compacted = true;
    return;
  }
  if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') scan.customTitle = entry.customTitle;
  if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') scan.aiTitle = entry.aiTitle;
  if (entry.type !== 'assistant') return;
  const message = entry.message;
  const usage = message?.usage;
  if (!usage || typeof message.model !== 'string' || message.model === '<synthetic>') return;
  const t = Date.parse(entry.timestamp);
  if (!Number.isFinite(t)) return;

  const key = `${message.id}:${entry.requestId}`;
  const seen = recentRequest(scan.requests, key);
  if (seen) {
    seen.output = Math.max(seen.output, num(usage.output_tokens));
    return;
  }

  const breakdown = usage.cache_creation;
  const write = num(usage.cache_creation_input_tokens);
  const fiveMinuteDefault = entry.promptCacheRequested === '5m';
  const write5m = breakdown ? num(breakdown.ephemeral_5m_input_tokens) : fiveMinuteDefault ? write : 0;
  const write1h = breakdown ? num(breakdown.ephemeral_1h_input_tokens) : fiveMinuteDefault ? 0 : write;
  const input = num(usage.input_tokens);
  const read = num(usage.cache_read_input_tokens);
  const ctx = input + read + write5m + write1h;
  const carry = scan.carry;

  if (!entry.forkedFrom) {
    const rewrites = write5m + write1h > REWRITE_MIN_WRITE && (carry.prevCtx === undefined || read < carry.prevCtx / 2);
    const ttlMs = write1h > 0 ? HOUR_MS : write5m > 0 ? FIVE_MIN_MS : carry.ttlMs;
    scan.requests.push({
      key,
      t,
      model: message.model,
      fast: usage.speed === 'fast',
      input,
      write5m,
      write1h,
      read,
      output: num(usage.output_tokens),
      ctx,
      ttlMs,
      fresh: !carry.sawAssistant,
      rewrite: rewrites ? rewriteCause(carry, t, message.model) : null,
    });
  }
  if (write1h > 0) carry.ttlMs = HOUR_MS;
  else if (write5m > 0) carry.ttlMs = FIVE_MIN_MS;
  carry.prevCtx = ctx;
  carry.prevT = t;
  carry.prevModel = message.model;
  carry.compacted = false;
  carry.sawAssistant = true;
}

function readDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function listTranscripts(dir: string): TranscriptFile[] {
  const files: TranscriptFile[] = [];
  for (const project of readDir(dir)) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(dir, project.name);
    for (const entry of readDir(projectDir)) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        files.push({ file: path.join(projectDir, entry.name), session: entry.name.slice(0, -'.jsonl'.length), agent: null });
        continue;
      }
      if (!entry.isDirectory()) continue;
      const subagents = path.join(projectDir, entry.name, 'subagents');
      for (const agent of readDir(subagents)) {
        const match = /^agent-(.+)\.jsonl$/.exec(agent.name);
        if (agent.isFile() && match) files.push({ file: path.join(subagents, agent.name), session: entry.name, agent: match[1] });
      }
    }
  }
  return files;
}

function agentType(file: string): string | null {
  try {
    const meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return typeof meta.agentType === 'string' ? meta.agentType : null;
  } catch {
    return null;
  }
}

export function loadCache(file = USAGE_CACHE_FILE): UsageCache {
  try {
    const cache = JSON.parse(fs.readFileSync(file, 'utf8')) as UsageCache;
    if (cache.version === CACHE_VERSION && cache.files) return cache;
  } catch {
    // A missing or corrupt cache only costs a full rescan.
  }
  return { version: CACHE_VERSION, files: {} };
}

export function saveCache(cache: UsageCache, file = USAGE_CACHE_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(cache));
  fs.renameSync(temp, file);
}

export async function scanTranscripts(
  cache: UsageCache,
  dir: string,
  now: number,
  onProgress: (done: number, total: number) => void = () => undefined,
): Promise<UsageCache> {
  const files: Record<string, FileScan> = {};
  const work: { transcript: TranscriptFile; size: number; mtimeMs: number; scan: FileScan }[] = [];
  for (const transcript of listTranscripts(dir)) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(transcript.file);
    } catch {
      continue;
    }
    const cached = cache.files[transcript.file];
    if (!cached && stat.mtimeMs < now - MAX_AGE_MS) continue;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.offset <= stat.size) {
      files[transcript.file] = cached;
      continue;
    }
    const resumable = cached && cached.offset <= stat.size;
    const scan = resumable ? cached : emptyFileScan(transcript.session, transcript.agent, null);
    if (transcript.agent && !scan.agentType) scan.agentType = agentType(transcript.file);
    files[transcript.file] = scan;
    work.push({ transcript, size: stat.size, mtimeMs: stat.mtimeMs, scan });
  }
  const total = work.reduce((sum, item) => sum + item.size - item.scan.offset, 0);
  let done = 0;
  onProgress(0, total);
  for (const { transcript, size, mtimeMs, scan } of work) {
    const start = scan.offset;
    try {
      scan.offset = await readLinesFrom(transcript.file, start, size, (line) => scanLine(line, scan));
      scan.mtimeMs = mtimeMs;
    } catch {
      delete files[transcript.file];
    }
    done += size - start;
    onProgress(done, total);
  }
  return { version: CACHE_VERSION, files };
}

export function scanResult(cache: UsageCache): ScanResult {
  const rows = new Map<string, UsageRow>();
  const titles: Record<string, string> = {};
  const earliestFirst = Object.values(cache.files).sort((a, b) => (a.requests[0]?.t ?? Infinity) - (b.requests[0]?.t ?? Infinity));
  for (const scan of earliestFirst) {
    const { session, agent, agentType: type } = scan;
    for (const request of scan.requests) {
      const copy = rows.get(request.key);
      if (copy) copy.output = Math.max(copy.output, request.output);
      else rows.set(request.key, { ...request, session, agent, agentType: type });
    }
    const title = scan.customTitle ?? scan.aiTitle;
    if (!agent && title) titles[session] = title;
  }
  return { rows: [...rows.values()], titles };
}

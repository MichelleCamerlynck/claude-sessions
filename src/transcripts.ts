import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mergeLinks } from './links';

export const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
export const KEEPALIVE_PROMPT = '[keepalive] Claude Sessions is keeping the prompt cache warm. Do nothing and reply with just: ok';
const isKeepalive = (text: string) => text.startsWith('[keepalive]');

export interface TranscriptSummary {
  title?: string;
  cwd?: string;
}

function parseLines(text: string): Record<string, unknown>[] {
  const entries: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return entries;
}

export interface TitleSources {
  customTitle?: string;
  aiTitle?: string;
  lastPrompt?: string;
}

function collectTitles(entries: Record<string, unknown>[]): TitleSources {
  const sources: TitleSources = {};
  for (const entry of entries) {
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') sources.customTitle = entry.customTitle;
    if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') sources.aiTitle = entry.aiTitle;
    if (entry.type === 'last-prompt' && typeof entry.lastPrompt === 'string' && !isKeepalive(entry.lastPrompt)) sources.lastPrompt = entry.lastPrompt;
  }
  return sources;
}

export function titleSources(text: string): TitleSources {
  return collectTitles(parseLines(text));
}

export function summarizeTranscript(text: string): TranscriptSummary {
  const entries = parseLines(text);
  const { customTitle, aiTitle, lastPrompt } = collectTitles(entries);
  let cwd: string | undefined;
  for (const entry of entries) if (typeof entry.cwd === 'string') cwd = entry.cwd;
  const title = (customTitle ?? aiTitle ?? lastPrompt)?.replace(/\s+/g, ' ').trim();
  return { title: title || undefined, cwd };
}

function promptText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const text = content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text);
  return text.length ? text.join('\n') : undefined;
}

function userPrompt(entry: Record<string, unknown>): string | undefined {
  if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) return undefined;
  const content = promptText((entry.message as { content?: unknown } | undefined)?.content)?.trim();
  if (!content || content.startsWith('<local-command') || content.startsWith('[Request interrupted') || isKeepalive(content)) return undefined;
  const command = /<command-name>([^<]*)<\/command-name>/.exec(content)?.[1];
  if (command) return `${command} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(content)?.[1] ?? ''}`.trim();
  return content.startsWith('<') && !content.startsWith('<pasted_content') ? undefined : content;
}

export function hasConversation(text: string): boolean {
  return parseLines(text).some((entry) => {
    if (entry.type === 'assistant') return true;
    if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) return false;
    const raw = (entry.message as { content?: unknown } | undefined)?.content;
    const content = promptText(raw)?.trim();
    if (content) return !content.startsWith('<local-command');
    return Array.isArray(raw) && raw.length > 0;
  });
}

const LOCAL_COMMANDS = new Set([
  '/clear',
  '/compact',
  '/model',
  '/mcp',
  '/rename',
  '/permissions',
  '/resume',
  '/login',
  '/config',
  '/context',
  '/status',
  '/cost',
  '/help',
]);

export function firstTaskPrompt(text: string): string | undefined {
  for (const entry of parseLines(text)) {
    const prompt = userPrompt(entry);
    if (prompt && !LOCAL_COMMANDS.has(prompt.split(/\s/, 1)[0])) return prompt;
  }
  return undefined;
}

export function urlsIn(text: string | undefined): string[] {
  if (!text) return [];
  return [...text.matchAll(/https?:\/\/[^\s<>"'`|)\]]+/g)]
    .map((match) => match[0].replace(/[.,;:!?*_]+$/, ''))
    .filter((url) => /^https?:\/\/\S/.test(url));
}

export function firstUrl(text: string | undefined): string | undefined {
  return urlsIn(text)[0];
}

export function promptLinks(text: string): string[] {
  const found: string[] = [];
  for (const entry of parseLines(text)) {
    const prompt = userPrompt(entry);
    if (prompt && !LOCAL_COMMANDS.has(prompt.split(/\s/, 1)[0])) found.push(...urlsIn(prompt));
  }
  return mergeLinks([], found);
}

export interface Exchange {
  prompt: string;
  reply: string;
}

export function firstExchange(text: string): Exchange | undefined {
  let prompt: string | undefined;
  let parts: string[] = [];
  for (const entry of parseLines(text)) {
    const next = userPrompt(entry);
    if (next) {
      if (parts.length) break;
      prompt = next;
      continue;
    }
    if (!prompt || entry.type !== 'assistant' || entry.isSidechain) continue;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    const reply = Array.isArray(content) ? promptText(content)?.trim() : undefined;
    if (reply) parts.push(reply);
  }
  return prompt && parts.length ? { prompt, reply: parts.join('\n\n') } : undefined;
}

export interface RecentTurns {
  prompts: string[];
  reply?: string;
}

export function recentTurns(text: string, promptCount: number): RecentTurns {
  const prompts: string[] = [];
  let reply: string | undefined;
  for (const entry of parseLines(text)) {
    const prompt = userPrompt(entry);
    if (prompt) {
      if (!LOCAL_COMMANDS.has(prompt.split(/\s/, 1)[0])) prompts.push(prompt);
      continue;
    }
    if (entry.type !== 'assistant' || entry.isSidechain) continue;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    const said = Array.isArray(content) ? promptText(content)?.trim() : undefined;
    if (said) reply = said;
  }
  return { prompts: prompts.slice(-promptCount), reply };
}

export function lastConversationAt(text: string): number | undefined {
  let latest: number | undefined;
  for (const entry of parseLines(text)) {
    if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || typeof entry.timestamp !== 'string') continue;
    const at = Date.parse(entry.timestamp);
    if (!Number.isNaN(at) && (latest === undefined || at > latest)) latest = at;
  }
  return latest;
}

export interface TranscriptMessage {
  kind: 'user' | 'assistant' | 'tool';
  text: string;
}

export interface TranscriptView {
  messages: TranscriptMessage[];
  omitted: boolean;
}

const TOOL_DETAIL_KEYS = ['description', 'file_path', 'command', 'pattern', 'url', 'query', 'skill', 'path', 'prompt'];
const MAX_TOOL_LINE = 160;

function toolLine(part: { name?: unknown; input?: unknown }): string {
  const name = typeof part.name === 'string' ? part.name : 'Tool';
  const input = (part.input ?? {}) as Record<string, unknown>;
  const detail = TOOL_DETAIL_KEYS.map((key) => input[key]).find((value): value is string => typeof value === 'string' && value.trim() !== '');
  const line = detail ? `${name}: ${detail.replace(/\s+/g, ' ').trim()}` : name;
  return line.length > MAX_TOOL_LINE ? `${line.slice(0, MAX_TOOL_LINE)}…` : line;
}

export function transcriptView(text: string, truncated: boolean, maxMessages: number): TranscriptView {
  const messages: TranscriptMessage[] = [];
  for (const entry of parseLines(text)) {
    if (entry.isSidechain || entry.isMeta) continue;
    const prompt = userPrompt(entry);
    if (prompt) {
      if (!LOCAL_COMMANDS.has(prompt.split(/\s/, 1)[0])) messages.push({ kind: 'user', text: prompt });
      continue;
    }
    if (entry.type !== 'assistant') continue;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) messages.push({ kind: 'assistant', text: part.text.trim() });
      if (part?.type === 'tool_use') messages.push({ kind: 'tool', text: toolLine(part) });
    }
  }
  return { messages: messages.slice(-maxMessages), omitted: truncated || messages.length > maxMessages };
}

export function findTranscript(id: string, dir = PROJECTS_DIR): string | undefined {
  try {
    return fs
      .readdirSync(dir)
      .map((project) => path.join(dir, project, `${id}.jsonl`))
      .find((file) => fs.existsSync(file));
  } catch {
    return undefined;
  }
}

export function lastCustomTitle(text: string): string | undefined {
  let title: string | undefined;
  for (const entry of parseLines(text)) {
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') title = entry.customTitle;
  }
  return title;
}

export function readRange(file: string, start: number, end: number): string {
  const length = Math.max(0, end - start);
  if (!length) return '';
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, start);
    return buffer.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export interface RecentTranscript extends TranscriptSummary {
  id: string;
  modifiedAt: number;
}

export function recentTranscripts(limit: number, dir = PROJECTS_DIR): RecentTranscript[] {
  const files: { id: string; file: string; modifiedAt: number; size: number }[] = [];
  for (const project of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const projectDir = path.join(dir, project);
    let names: string[];
    try {
      names = fs.readdirSync(projectDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(projectDir, name);
      const stat = fs.statSync(file);
      files.push({ id: name.slice(0, -'.jsonl'.length), file, modifiedAt: stat.mtimeMs, size: stat.size });
    }
  }
  files.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return files.slice(0, limit).map(({ id, file, modifiedAt, size }) => ({
    id,
    modifiedAt,
    ...summarizeTranscript(readRange(file, Math.max(0, size - 256 * 1024), size)),
  }));
}

export function containsInterrupt(text: string): boolean {
  return parseLines(text).some((entry) => {
    if (entry.type !== 'user') return false;
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((part) => part?.text) : [];
    return parts.some((part) => typeof part === 'string' && part.startsWith('[Request interrupted by user'));
  });
}

export async function readLinesFrom(file: string, start: number, end: number, onLine: (line: string) => void): Promise<number> {
  if (end <= start) return start;
  let offset = start;
  let pending: Buffer[] = [];
  for await (const chunk of fs.createReadStream(file, { start, end: end - 1 })) {
    const piece = chunk as Buffer;
    if (piece.lastIndexOf(10) < 0) {
      pending.push(piece);
      continue;
    }
    const buffer = pending.length ? Buffer.concat([...pending, piece]) : piece;
    const last = buffer.lastIndexOf(10);
    for (const line of buffer.subarray(0, last).toString('utf8').split('\n')) onLine(line);
    offset += last + 1;
    const tail = buffer.subarray(last + 1);
    pending = tail.length ? [tail] : [];
  }
  return offset;
}

export function trailingKeepalives(text: string): number {
  let count = 0;
  for (const entry of parseLines(text).reverse()) {
    if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) continue;
    const content = promptText((entry.message as { content?: unknown } | undefined)?.content)?.trim();
    if (!content || content.startsWith('<')) continue;
    if (!isKeepalive(content)) break;
    count++;
  }
  return count;
}

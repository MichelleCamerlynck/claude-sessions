import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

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

export function summarizeTranscript(text: string): TranscriptSummary {
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let lastPrompt: string | undefined;
  let cwd: string | undefined;
  for (const entry of parseLines(text)) {
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') customTitle = entry.customTitle;
    if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string') aiTitle = entry.aiTitle;
    if (entry.type === 'last-prompt' && typeof entry.lastPrompt === 'string') lastPrompt = entry.lastPrompt;
    if (typeof entry.cwd === 'string') cwd = entry.cwd;
  }
  const title = (customTitle ?? aiTitle ?? lastPrompt)?.replace(/\s+/g, ' ').trim();
  return { title: title || undefined, cwd };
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

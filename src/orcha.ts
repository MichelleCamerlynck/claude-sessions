import * as fs from 'fs';
import * as path from 'path';

export type PrState = 'draft' | 'ready' | 'merged';

export interface OrchaPr {
  url: string;
  state?: PrState;
}

export interface OrchaItem {
  folder: string;
  slug: string;
  stage?: string;
  session?: string;
  updated?: string;
  source?: string;
  current?: string;
  nextStep?: string;
  blockers: string[];
  prs: OrchaPr[];
}

export const ORCHA_FILES = ['STATUS.md', 'plan.md', 'design.md', 'intake.md'];

function section(text: string, heading: string): string {
  const pattern = new RegExp(`^## ${heading}[ \\t]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'im');
  return (pattern.exec(text)?.[1] ?? '').replace(/<!--[\s\S]*?-->/g, '');
}

function entries(body: string): string[] {
  const items: string[] = [];
  let open = false;
  for (const line of body.split('\n')) {
    if (!line.trim()) {
      open = false;
      continue;
    }
    const bullet = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet || !open) items.push((bullet?.[1] ?? line).trim());
    else items[items.length - 1] += ` ${line.trim()}`;
    open = true;
  }
  return items;
}

const plain = (line: string) => line.replace(/\*\*/g, '').trim();

function isResolved(line: string): boolean {
  const lead = line.replace(/^[\s*]+/, '');
  return lead.startsWith('✅') || /^(?:~~|(?:CLOSED|RESOLVED)\b)/.test(lead.replace(/^[✅⏳⚠\uFE0F\s*]+/u, ''));
}

function parsePr(line: string): OrchaPr | undefined {
  const url = /https?:\/\/[^\s)>\]]+/.exec(line)?.[0];
  if (!url) return undefined;
  const rest = line.replace(url, '');
  const state = (/\((?:\*\*)?(draft|ready|merged)\b/i.exec(rest) ?? /\b(draft|ready|merged)\b/i.exec(rest))?.[1].toLowerCase() as
    | PrState
    | undefined;
  return state ? { url, state } : { url };
}

export function parseOrchaStatus(text: string): Omit<OrchaItem, 'folder' | 'slug'> & { slug?: string } {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const fields: Record<string, string> = {};
  for (const line of front.split('\n')) {
    const match = /^(\w+):\s*(.*?)(?:\s+#.*)?\s*$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }
  const current = section(text, 'Current status')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
    .find(Boolean);
  const nextStep = entries(section(text, 'Next step'))[0];
  const blockers = entries(section(text, 'Blockers')).filter((line) => !isResolved(line)).map(plain);
  const prs = entries(section(text, 'PRs')).map(parsePr).filter((pr): pr is OrchaPr => Boolean(pr));
  return {
    slug: fields.slug,
    stage: fields.stage,
    session: fields.session,
    updated: fields.updated,
    source: fields.source,
    current,
    nextStep: nextStep && plain(nextStep),
    blockers: blockers.length === 1 && /^none\b/i.test(blockers[0]) ? [] : blockers,
    prs,
  };
}

export function readOrchaItem(folder: string): OrchaItem | undefined {
  const statusFile = path.join(folder, 'STATUS.md');
  if (!fs.existsSync(statusFile)) return undefined;
  const parsed = parseOrchaStatus(fs.readFileSync(statusFile, 'utf8'));
  return { ...parsed, folder, slug: parsed.slug || path.basename(folder).replace(/^\d{4}-\d{2}-\d{2}-/, '') };
}

export function listOrchaItems(root: string): OrchaItem[] {
  if (!fs.existsSync(root)) return [];
  const items: OrchaItem[] = [];
  for (const name of fs.readdirSync(root)) {
    if (name === 'archive') continue;
    const item = readOrchaItem(path.join(root, name));
    if (item) items.push(item);
  }
  return items.sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
}

export function findOrchaRoots(repoRoot: string): string[] {
  const candidates = [path.join(repoRoot, '.claude', 'orcha.local')];
  const projects = path.join(repoRoot, 'projects');
  if (fs.existsSync(projects)) {
    for (const project of fs.readdirSync(projects)) candidates.push(path.join(projects, project, '.claude', 'orcha.local'));
  }
  return candidates.filter((candidate) => fs.existsSync(candidate));
}

export function linkedOrchaItem<T extends Pick<OrchaItem, 'slug' | 'session'>>(
  items: T[],
  orchaSlug: string | undefined,
  name: string | undefined,
): T | undefined {
  return (
    (orchaSlug ? items.find((item) => item.slug === orchaSlug) : undefined) ??
    (name ? items.find((item) => item.session === name) ?? items.find((item) => item.slug === name) : undefined)
  );
}

export interface OrchaMentions {
  commands: string[];
  folders: Map<string, number>;
}

export const ORCHA_COMMAND_MARKER = '<command-name>/orcha</command-name>';
export const ORCHA_FOLDER_MARKER = 'orcha.local/';

export function emptyOrchaMentions(): OrchaMentions {
  return { commands: [], folders: new Map() };
}

function userText(line: string): string[] {
  try {
    const entry = JSON.parse(line);
    if (entry?.type !== 'user') return [];
    const content = entry.message?.content;
    if (typeof content === 'string') return [content];
    return Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => String(part.text ?? '')) : [];
  } catch {
    return [];
  }
}

function commandSlug(token: string | undefined): string | undefined {
  const name = token && path.basename(token.replace(/\/[^/]+\.md$/, '').replace(/\/+$/, ''));
  return name ? name.replace(/^\d{4}-\d{2}-\d{2}-/, '') : undefined;
}

export function collectOrchaMentions(line: string, mentions: OrchaMentions): void {
  if (line.includes(ORCHA_COMMAND_MARKER)) {
    for (const text of userText(line)) {
      const args = /<command-name>\/orcha<\/command-name>\s*<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1];
      const slug = commandSlug(args?.trim().split(/\s+/)[0]);
      if (slug) mentions.commands.push(slug);
    }
  }
  if (line.includes(ORCHA_FOLDER_MARKER)) {
    for (const match of line.matchAll(/orcha\.local\/(\d{4}-\d{2}-\d{2}-[\w-]+)/g)) {
      mentions.folders.set(match[1], (mentions.folders.get(match[1]) ?? 0) + 1);
    }
  }
}

const MIN_FOLDER_MENTIONS = 3;
const FOLDER_DOMINANCE = 2;

export interface OrchaMention {
  slug: string;
  source: 'command' | 'folder';
}

export function mentionedOrchaSlug(mentions: OrchaMentions, items: Pick<OrchaItem, 'slug' | 'folder'>[]): OrchaMention | undefined {
  const folderName = (item: Pick<OrchaItem, 'folder'>) => path.basename(item.folder).replace(/^\d{4}-\d{2}-\d{2}-/, '');
  for (const token of [...mentions.commands].reverse()) {
    const item = items.find((candidate) => candidate.slug === token) ?? items.find((candidate) => folderName(candidate) === token);
    if (item) return { slug: item.slug, source: 'command' };
  }
  const [top, runnerUp] = [...mentions.folders].sort((a, b) => b[1] - a[1]);
  if (!top || top[1] < MIN_FOLDER_MENTIONS || top[1] < FOLDER_DOMINANCE * (runnerUp?.[1] ?? 0)) return undefined;
  const slug = items.find((item) => path.basename(item.folder) === top[0])?.slug;
  return slug ? { slug, source: 'folder' } : undefined;
}

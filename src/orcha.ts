import * as fs from 'fs';
import * as path from 'path';

export type PrState = 'draft' | 'ready' | 'merged';

export type WaitingOn = 'user' | 'claude' | 'other';

export interface OrchaPr {
  url: string;
  state?: PrState;
  title?: string;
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
  next?: string;
  waitingOn?: WaitingOn;
  worktrees: string[];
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
  const title = prTitle(rest);
  return { url, ...(state ? { state } : {}), ...(title ? { title } : {}) };
}

function prTitle(rest: string): string | undefined {
  const title = plain(rest.replace(/\([^)]*\)/g, ''))
    .replace(/^[\s—–:,-]+|[\s—–:,-]+$/g, '')
    .trim();
  return title && !/^(?:draft|ready|merged)$/i.test(title) ? title : undefined;
}

function frontMatterList(value: string | undefined): string[] {
  return (value ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const WAITING_ON: WaitingOn[] = ['user', 'claude', 'other'];

export function parseOrchaStatus(text: string): Omit<OrchaItem, 'folder' | 'slug'> & { slug?: string } {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const fields: Record<string, string> = {};
  for (const line of front.split('\n')) {
    const match = /^(\w+):\s*(.*?)(?:\s+#\s.*)?\s*$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }
  const current = section(text, 'Current status')
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
    .find(Boolean);
  const nextStep = entries(section(text, 'Next step'))[0];
  const blockers = entries(section(text, 'Blockers')).filter((line) => !isResolved(line)).map(plain);
  const prs = entries(section(text, 'PRs')).map(parsePr).filter((pr): pr is OrchaPr => Boolean(pr));
  const waitingOn = WAITING_ON.find((value) => value === fields.waiting_on);
  return {
    slug: fields.slug,
    stage: fields.stage,
    session: fields.session,
    updated: fields.updated,
    source: fields.source,
    current,
    nextStep: nextStep && plain(nextStep),
    next: fields.next && !fields.next.startsWith('<') ? fields.next : undefined,
    waitingOn,
    worktrees: frontMatterList(fields.worktrees),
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
  pendingSkillAt?: number;
}

export const ORCHA_COMMAND_MARKER = '<command-name>/orcha</command-name>';
export const ORCHA_FOLDER_MARKER = 'orcha.local/';
const SKILL_MARKER = '"Skill"';

export function emptyOrchaMentions(): OrchaMentions {
  return { commands: [], folders: new Map() };
}

function parseEntry(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function userText(entry: ReturnType<typeof parseEntry>): string[] {
  if (entry?.type !== 'user') return [];
  const content = entry.message?.content;
  if (typeof content === 'string') return [content];
  return Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => String(part.text ?? '')) : [];
}

function conversationText(entry: ReturnType<typeof parseEntry>): string[] {
  if (entry?.isSidechain || entry?.isMeta) return [];
  if (entry?.type === 'user') return userText(entry);
  const content = entry?.type === 'assistant' ? entry.message?.content : undefined;
  if (!Array.isArray(content)) return [];
  return content.map((part) =>
    part?.type === 'text' ? String(part.text ?? '') : part?.type === 'tool_use' ? JSON.stringify(part.input ?? {}) : '',
  );
}

function orchaSkillArgs(entry: ReturnType<typeof parseEntry>): string[] {
  const content = entry?.type === 'assistant' && !entry.isSidechain && !entry.isMeta ? entry.message?.content : undefined;
  if (!Array.isArray(content)) return [];
  return content
    .filter((part) => part?.type === 'tool_use' && part.name === 'Skill' && /^(?:[\w-]+:)?orcha$/.test(String(part.input?.skill ?? '')))
    .map((part) => String(part.input?.args ?? ''));
}

const undated = (folder: string) => folder.replace(/^\d{4}-\d{2}-\d{2}-/, '');

function commandSlug(token: string | undefined): string | undefined {
  const name = token && path.basename(token.replace(/\/[^/]+\.md$/, '').replace(/\/+$/, ''));
  return name ? undated(name) : undefined;
}

export function collectOrchaMentions(line: string, mentions: OrchaMentions): void {
  if (line.includes(ORCHA_COMMAND_MARKER)) {
    for (const text of userText(parseEntry(line))) {
      const args = /<command-name>\/orcha<\/command-name>\s*<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1];
      const slug = commandSlug(args?.trim().split(/\s+/)[0]);
      if (slug) mentions.commands.push(slug);
    }
  }
  if (line.includes(SKILL_MARKER) && line.includes('orcha')) {
    for (const args of orchaSkillArgs(parseEntry(line))) {
      // The next folder mention is spliced in before the args token, so a known slug in the args still wins.
      mentions.pendingSkillAt = mentions.commands.length;
      const slug = commandSlug(args.trim().split(/\s+/)[0]);
      if (slug) mentions.commands.push(slug);
    }
  }
  if (line.includes(ORCHA_FOLDER_MARKER)) {
    for (const text of conversationText(parseEntry(line))) {
      for (const match of text.matchAll(/orcha\.local\/(\d{4}-\d{2}-\d{2}-[\w-]+)/g)) {
        mentions.folders.set(match[1], (mentions.folders.get(match[1]) ?? 0) + 1);
        if (mentions.pendingSkillAt !== undefined) {
          mentions.commands.splice(mentions.pendingSkillAt, 0, undated(match[1]));
          mentions.pendingSkillAt = undefined;
        }
      }
    }
  }
}

const MIN_FOLDER_MENTIONS = 3;
const FOLDER_DOMINANCE = 2;

export interface OrchaMention {
  slug: string;
  source: 'command' | 'folder';
}

export function supportsOrchaLink(mentions: OrchaMentions, slug: string, items: Pick<OrchaItem, 'slug' | 'folder'>[]): boolean {
  const folder = items.find((item) => item.slug === slug)?.folder;
  const folderName = folder ? path.basename(folder) : undefined;
  if (mentions.commands.some((token) => token === slug || (folderName && token === undated(folderName)))) return true;
  return [...mentions.folders].some(([name, count]) => count >= MIN_FOLDER_MENTIONS && (name === folderName || undated(name) === slug));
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

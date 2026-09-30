import * as fs from 'fs';
import * as path from 'path';

export interface OrchaItem {
  folder: string;
  slug: string;
  stage?: string;
  session?: string;
  updated?: string;
  current?: string;
}

export function parseOrchaStatus(text: string): Omit<OrchaItem, 'folder' | 'slug'> & { slug?: string } {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  const fields: Record<string, string> = {};
  for (const line of front.split('\n')) {
    const match = /^(\w+):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (match) fields[match[1]] = match[2];
  }
  const section = /## Current status\n([\s\S]*?)(?:\n## |$)/.exec(text)?.[1] ?? '';
  const current = section
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
    .find(Boolean);
  return { slug: fields.slug, stage: fields.stage, session: fields.session, updated: fields.updated, current };
}

export function listOrchaItems(root: string): OrchaItem[] {
  if (!fs.existsSync(root)) return [];
  const items: OrchaItem[] = [];
  for (const name of fs.readdirSync(root)) {
    const statusFile = path.join(root, name, 'STATUS.md');
    if (name === 'archive' || !fs.existsSync(statusFile)) continue;
    const parsed = parseOrchaStatus(fs.readFileSync(statusFile, 'utf8'));
    items.push({ ...parsed, folder: path.join(root, name), slug: parsed.slug || name.replace(/^\d{4}-\d{2}-\d{2}-/, '') });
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

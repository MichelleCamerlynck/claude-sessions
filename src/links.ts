export const MAX_LINKS = 20;
const MAX_LABEL_PATH = 48;

export type LinkKind = 'slack' | 'github' | 'notion' | 'link';

const KIND_NAMES: Record<Exclude<LinkKind, 'link'>, string> = { slack: 'Slack', github: 'GitHub', notion: 'Notion' };

export function mergeLinks(existing: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...existing, ...added])].slice(0, MAX_LINKS);
}

export function linksOf(record: { links?: string[]; sourceUrl?: string }): string[] {
  return record.links ?? (record.sourceUrl ? [record.sourceUrl] : []);
}

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

export function isWebUrl(url: string): boolean {
  const protocol = parse(url)?.protocol;
  return protocol === 'http:' || protocol === 'https:';
}

export function linkKind(url: string): LinkKind {
  const host = parse(url)?.hostname ?? '';
  if (/(^|\.)slack\.com$/.test(host)) return 'slack';
  if (/(^|\.)github\.com$/.test(host)) return 'github';
  if (/(^|\.)notion\.(so|com|site)$/.test(host)) return 'notion';
  return 'link';
}

function trimmed(text: string): string {
  return text.length > MAX_LABEL_PATH ? `${text.slice(0, MAX_LABEL_PATH - 1)}…` : text;
}

function joined(name: string, detail: string): string {
  return detail ? `${name} · ${trimmed(detail)}` : name;
}

export function linkLabel(url: string): string {
  const parsed = parse(url);
  if (!parsed) return trimmed(url);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const kind = linkKind(url);
  if (kind === 'github') {
    const [owner, repo, section, number] = segments;
    const item = section === 'pull' ? 'PR' : section === 'issues' ? 'issue' : undefined;
    if (item && /^\d+$/.test(number ?? '')) return joined(`GitHub ${item} #${number}`, `${owner}/${repo}`);
  }
  if (kind === 'notion') {
    const title = (segments.at(-1) ?? '').replace(/-?[0-9a-f]{32}$/, '').replace(/-/g, ' ').trim();
    if (title) return joined('Notion', title);
  }
  const name = kind === 'link' ? parsed.hostname.replace(/^www\./, '') : KIND_NAMES[kind];
  return joined(name, segments.join('/'));
}

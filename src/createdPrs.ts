import { OrchaPr } from './orcha';

export interface CreatedPrs {
  prs: OrchaPr[];
  pending: Map<string, boolean>;
}

const PR_CREATE = /\bgh\s+pr\s+create\b/;
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

export function emptyCreatedPrs(): CreatedPrs {
  return { prs: [], pending: new Map() };
}

function parseEntry(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n') : '';
}

export function collectCreatedPrs(line: string, created: CreatedPrs): void {
  if (!line.includes('gh pr create') && !(created.pending.size && line.includes('tool_result'))) return;
  const entry = parseEntry(line);
  const content = entry?.isSidechain ? undefined : entry?.message?.content;
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === 'tool_use' && part.name === 'Bash' && PR_CREATE.test(String(part.input?.command ?? ''))) {
      created.pending.set(String(part.id), /--draft\b/.test(String(part.input.command)));
    }
    if (part?.type !== 'tool_result' || !created.pending.has(String(part.tool_use_id))) continue;
    const draft = created.pending.get(String(part.tool_use_id));
    created.pending.delete(String(part.tool_use_id));
    const url = PR_URL.exec(resultText(part.content))?.[0];
    if (url && !created.prs.some((pr) => pr.url === url)) created.prs.push({ url, state: draft ? 'draft' : 'ready' });
  }
}

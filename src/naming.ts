import type { TitleSources } from './transcripts';

interface Named {
  name?: string;
  nameSetAt?: string;
  nameAuto?: 'title' | 'prompt' | 'claude';
}

interface Titled {
  title?: string;
  updatedAt?: string;
}

export function pickDisplayName(record: Named | undefined, live: Titled | undefined): string | undefined {
  const renamedHere = record?.name && record.nameSetAt;
  if (renamedHere && (!live?.updatedAt || Date.parse(record.nameSetAt!) > Date.parse(live.updatedAt))) {
    return record.name;
  }
  if (record?.nameAuto === 'claude' && record.name) return record.name;
  return live?.title ?? record?.name;
}

export function newestTitle<T extends Titled>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a?.title) return b?.title ? b : a;
  if (!b?.title) return a;
  return Date.parse(b.updatedAt ?? '') > Date.parse(a.updatedAt ?? '') ? b : a;
}

export interface AutoName {
  name: string;
  source: 'title' | 'prompt';
}

function asTitle(text: string | undefined): string | undefined {
  const title = text?.replace(/\s+/g, ' ').trim();
  if (!title) return undefined;
  return title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title;
}

export function autoName(sources: TitleSources): AutoName | undefined {
  const title = asTitle(sources.customTitle) ?? asTitle(sources.aiTitle);
  if (title) return { name: title, source: 'title' };
  const prompt = asTitle(sources.lastPrompt);
  return prompt ? { name: prompt, source: 'prompt' } : undefined;
}

export function autoNameChange(
  record: Named,
  candidate: AutoName | undefined,
): { name: string; nameAuto: AutoName['source']; nameSetAt: undefined } | undefined {
  if (!candidate || (record.name && record.nameSetAt) || record.nameAuto === 'claude') return undefined;
  if (record.nameAuto === 'title' && candidate.source === 'prompt') return undefined;
  if (record.name === candidate.name && record.nameAuto === candidate.source) return undefined;
  return { name: candidate.name, nameAuto: candidate.source, nameSetAt: undefined };
}

import type { SessionType } from './sessionStore';

const BUG_PROMPT = /\b(bug|fix|fixes|fixing|error|exception|sentry|firefight\w*|app_questions_bugs|C023CJ9G6LR)\b/i;

interface Typed {
  type: SessionType | null;
  typeInferred?: boolean;
  orchaSlug?: string;
}

export function inferType(orchaSlug: string | undefined, firstPrompt: string | undefined): SessionType | undefined {
  if (orchaSlug) return 'issue';
  if (firstPrompt === undefined) return undefined;
  return BUG_PROMPT.test(firstPrompt) || /^\/ff\b/.test(firstPrompt) ? 'bug' : 'misc';
}

export function wantsInferredType(record: Typed): boolean {
  return record.typeInferred === true ? record.type !== 'issue' : record.type === null && record.typeInferred === undefined;
}

export function typeChange(record: Typed, firstPrompt: string | undefined): { type: SessionType; typeInferred: true } | undefined {
  if (!wantsInferredType(record)) return undefined;
  const type = inferType(record.orchaSlug, record.type === null ? firstPrompt : undefined);
  return type && type !== record.type ? { type, typeInferred: true } : undefined;
}

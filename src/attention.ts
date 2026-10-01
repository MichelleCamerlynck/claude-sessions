import { LiveState } from './liveState';

export interface AttentionInput {
  id: string;
  status: string;
  running: boolean;
  state?: LiveState;
  activityAt?: string;
  seenAt?: string;
  statusChangedAt?: string;
}

const PRIORITY: Partial<Record<LiveState, number>> = { blocked: 0, interrupted: 1, done: 2 };
const WAITING_PRIORITY = 3;
const WAITING_RESURFACE_MS = 24 * 3600_000;

export function waitingDue(session: Pick<AttentionInput, 'status' | 'statusChangedAt' | 'seenAt'>, now: number): boolean {
  if (session.status !== 'waiting') return false;
  const times = [session.statusChangedAt, session.seenAt].map((time) => Date.parse(time ?? '')).filter((time) => !Number.isNaN(time));
  const since = Math.max(0, ...times);
  return now - since >= WAITING_RESURFACE_MS;
}

export function needsAttention(session: AttentionInput, selectedId?: string, now = Date.now()): boolean {
  if (session.id === selectedId) return false;
  if (session.status === 'waiting') return waitingDue(session, now);
  if (session.status !== 'active' || !session.running) return false;
  if (!session.state || PRIORITY[session.state] === undefined) return false;
  if (!session.seenAt || !session.activityAt) return true;
  return Date.parse(session.activityAt) > Date.parse(session.seenAt);
}

function priority(session: AttentionInput): number {
  return session.status === 'waiting' ? WAITING_PRIORITY : PRIORITY[session.state!]!;
}

export function nextNeedingAttention(sessions: AttentionInput[], selectedId?: string, now = Date.now()): string | undefined {
  const waiting = sessions.filter((session) => needsAttention(session, selectedId, now));
  waiting.sort((a, b) => priority(a) - priority(b));
  return waiting[0]?.id;
}

export function isStale(activityAt: string | undefined, now: number, staleHours: number): boolean {
  return activityAt !== undefined && now - Date.parse(activityAt) >= staleHours * 3600_000;
}

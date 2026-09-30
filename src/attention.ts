import { LiveState } from './liveState';

export interface AttentionInput {
  id: string;
  status: string;
  running: boolean;
  state?: LiveState;
  activityAt?: string;
  seenAt?: string;
}

const PRIORITY: Partial<Record<LiveState, number>> = { blocked: 0, interrupted: 1, done: 2 };

export function needsAttention(session: AttentionInput, selectedId?: string): boolean {
  if (session.id === selectedId || session.status !== 'active' || !session.running) return false;
  if (!session.state || PRIORITY[session.state] === undefined) return false;
  if (!session.seenAt || !session.activityAt) return true;
  return Date.parse(session.activityAt) > Date.parse(session.seenAt);
}

export function nextNeedingAttention(sessions: AttentionInput[], selectedId?: string): string | undefined {
  const waiting = sessions.filter((session) => needsAttention(session, selectedId));
  waiting.sort((a, b) => PRIORITY[a.state!]! - PRIORITY[b.state!]!);
  return waiting[0]?.id;
}

export function isStale(activityAt: string | undefined, now: number, staleHours: number): boolean {
  return activityAt !== undefined && now - Date.parse(activityAt) >= staleHours * 3600_000;
}

import { LiveState } from './liveState';

interface WindingDown {
  status: string;
  windDownUntil?: string;
}

export type WindDownAction = 'reactivate' | 'close';

export function windDownAction(
  record: WindingDown,
  before: LiveState | undefined,
  after: LiveState | undefined,
  now: number,
): WindDownAction | undefined {
  if (record.status !== 'windingDown') return undefined;
  if (after === 'working' && before !== undefined && before !== 'working') return 'reactivate';
  if (record.windDownUntil && Date.parse(record.windDownUntil) <= now) return 'close';
  return undefined;
}

export function effectiveState(
  hookState: LiveState | undefined,
  hookUpdatedAt: string | undefined,
  interruptedAt: string | undefined,
): LiveState | undefined {
  if (!hookState || !interruptedAt) return hookState;
  if (hookUpdatedAt && Date.parse(hookUpdatedAt) >= Date.parse(interruptedAt)) return hookState;
  return hookState === 'working' || hookState === 'blocked' ? 'interrupted' : hookState;
}

const INTERRUPT_KEYS = new Set(['\x1b', '\x03']);

export function interruptsTurn(keystroke: string, state: LiveState | undefined): boolean {
  return INTERRUPT_KEYS.has(keystroke) && (state === 'working' || state === 'blocked');
}

export type PauseChoice = '1h' | '1d' | '1w' | 'monday';

export function nextMondayMorning(now: Date): Date {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((8 - now.getDay()) % 7), 8, 30);
  if (monday.getTime() <= now.getTime()) monday.setDate(monday.getDate() + 7);
  return monday;
}

export function pauseUntil(choice: PauseChoice, now: Date): Date {
  if (choice === 'monday') return nextMondayMorning(now);
  if (choice === '1h') return new Date(now.getTime() + 3600_000);
  const until = new Date(now);
  until.setDate(until.getDate() + (choice === '1d' ? 1 : 7));
  return until;
}

export function pauseDue(record: { status: string; pausedUntil?: string }, now: number): boolean {
  return record.status === 'paused' && record.pausedUntil !== undefined && Date.parse(record.pausedUntil) <= now;
}

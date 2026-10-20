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

export function pauseDue(record: { status: string; pausedUntil?: string }, now: number): boolean {
  return record.status === 'paused' && record.pausedUntil !== undefined && Date.parse(record.pausedUntil) <= now;
}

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

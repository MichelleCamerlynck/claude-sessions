import { Amount, Prices, rewarmCost } from './usage/aggregate';
import { Request } from './usage/scan';

export const WARN_BEFORE_MS = 10 * 60_000;
export const PING_BEFORE_MS = 2 * 60_000;
export const WARN_MIN_CONTEXT = 100_000;
export const MAX_PINGS = 6;
const WORK_DAYS = new Set([1, 2, 3, 4, 5]);
const WORK_START_HOUR = 8;
const WORK_END_HOUR = 19;

export type CacheWarmth = { state: 'cold'; amount: Amount } | { state: 'expiring'; expiresAt: number; amount: Amount };
type Expiring = Extract<CacheWarmth, { state: 'expiring' }>;

export function cacheWarmth(last: Request | undefined, prices: Prices, now: number): CacheWarmth | undefined {
  if (!last) return undefined;
  const expiresAt = last.t + last.ttlMs;
  const amount = rewarmCost(last, prices);
  if (now >= expiresAt) return { state: 'cold', amount };
  // A 5 minute cache would warn after every turn.
  if (last.ttlMs > WARN_BEFORE_MS && expiresAt - now <= WARN_BEFORE_MS) return { state: 'expiring', expiresAt, amount };
  return undefined;
}

export function worthWarning(warmth: CacheWarmth | undefined): warmth is Expiring {
  return warmth?.state === 'expiring' && warmth.amount.tokens >= WARN_MIN_CONTEXT;
}

export function isWorkHours(at: Date): boolean {
  const hour = at.getHours();
  return WORK_DAYS.has(at.getDay()) && hour >= WORK_START_HOUR && hour < WORK_END_HOUR;
}

export function willPing(warmth: Expiring, pingsSoFar: number): boolean {
  return pingsSoFar < MAX_PINGS && isWorkHours(new Date(warmth.expiresAt - PING_BEFORE_MS));
}

export function pingDue(warmth: Expiring, pingsSoFar: number, now: number): boolean {
  return willPing(warmth, pingsSoFar) && warmth.expiresAt - now <= PING_BEFORE_MS;
}

export function promptIsEmpty(screen: string): boolean {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  let prompt = lines.length - 1;
  while (prompt >= 0 && !lines[prompt].startsWith('❯')) prompt--;
  return prompt >= 0 && lines[prompt] === '❯' && /^─/.test(lines[prompt + 1] ?? '');
}

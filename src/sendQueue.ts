import type { LiveState } from './liveState';

export type SendResult = 'sent' | 'closed' | 'unknown';
export type Availability = 'ready' | 'busy' | 'closed';

const BUSY_STATES = new Set<LiveState>(['working', 'background', 'blocked', 'auth']);
const NEXT_SEND_FALLBACK_MS = 10_000;

export const START_GRACE_MS = 60_000;

export function freshSinceStart(startedAt: number | undefined, stateUpdatedAt: number | undefined, now: number): boolean {
  if (startedAt === undefined || now - startedAt >= START_GRACE_MS) return true;
  return stateUpdatedAt !== undefined && stateUpdatedAt >= startedAt;
}

export function availability(running: boolean, status: string, state: LiveState | undefined, fresh = true): Availability {
  if (!running || status === 'done') return 'closed';
  if (!fresh) return 'busy';
  return state && BUSY_STATES.has(state) ? 'busy' : 'ready';
}

interface Waiting {
  text: string;
  resolve: (result: SendResult) => void;
}

export class SendQueue {
  private readonly waiting = new Map<string, Waiting[]>();
  private readonly awaitingBusy = new Map<string, number>();
  private readonly delivering = new Set<string>();

  constructor(private readonly now: () => number = Date.now) {}

  enqueue(sessionId: string, text: string): Promise<SendResult> {
    return new Promise((resolve) => {
      const queue = this.waiting.get(sessionId) ?? [];
      queue.push({ text, resolve });
      this.waiting.set(sessionId, queue);
    });
  }

  async flush(availabilityOf: (sessionId: string) => Availability, deliver: (sessionId: string, text: string) => Promise<void>): Promise<void> {
    for (const [sessionId, queue] of [...this.waiting]) {
      const current = availabilityOf(sessionId);
      if (current === 'closed') {
        this.waiting.delete(sessionId);
        this.awaitingBusy.delete(sessionId);
        queue.forEach((waiting) => waiting.resolve('closed'));
        continue;
      }
      if (current === 'busy') {
        this.awaitingBusy.delete(sessionId);
        continue;
      }
      const sentAt = this.awaitingBusy.get(sessionId);
      if (this.delivering.has(sessionId) || (sentAt !== undefined && this.now() - sentAt < NEXT_SEND_FALLBACK_MS)) continue;
      const next = queue.shift();
      if (!next) continue;
      if (!queue.length) this.waiting.delete(sessionId);
      this.delivering.add(sessionId);
      try {
        await deliver(sessionId, next.text);
        this.awaitingBusy.set(sessionId, this.now());
        next.resolve('sent');
      } catch {
        next.resolve('closed');
      } finally {
        this.delivering.delete(sessionId);
      }
    }
  }
}

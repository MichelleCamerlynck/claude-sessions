import { execFile } from 'child_process';
import * as path from 'path';

const REFRESH_AFTER_MS = 10 * 60_000;
const GH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

export type GithubPrState = 'draft' | 'ready' | 'merged' | 'closed';

export interface PrDetail {
  title: string;
  state: GithubPrState;
}

export function githubPrState(state: string, isDraft: boolean): GithubPrState {
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';
  return isDraft ? 'draft' : 'ready';
}

export function parsePrDetail(stdout: string): PrDetail | undefined {
  try {
    const { title, state, isDraft } = JSON.parse(stdout);
    return typeof title === 'string' && title ? { title, state: githubPrState(String(state), Boolean(isDraft)) } : undefined;
  } catch {
    return undefined;
  }
}

export class PrDetails {
  private readonly details = new Map<string, PrDetail>();
  private readonly triedAt = new Map<string, number>();

  constructor(private readonly onChange: () => void) {}

  get(url: string): PrDetail | undefined {
    this.fetch(url);
    return this.details.get(url);
  }

  private fetch(url: string): void {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url)) return;
    const now = Date.now();
    if (now - (this.triedAt.get(url) ?? 0) < REFRESH_AFTER_MS) return;
    this.triedAt.set(url, now);
    const env = { ...process.env, PATH: [process.env.PATH, ...GH_DIRS].filter(Boolean).join(path.delimiter) };
    execFile('gh', ['pr', 'view', url, '--json', 'title,state,isDraft'], { env, timeout: 15_000 }, (error, stdout) => {
      const detail = error ? undefined : parsePrDetail(stdout);
      if (!detail) return;
      const previous = this.details.get(url);
      this.details.set(url, detail);
      if (previous?.title !== detail.title || previous?.state !== detail.state) this.onChange();
    });
  }
}

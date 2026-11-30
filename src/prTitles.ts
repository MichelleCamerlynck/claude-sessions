import { execFile } from 'child_process';
import * as path from 'path';

const RETRY_AFTER_MS = 10 * 60_000;
const GH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];

export class PrTitles {
  private readonly titles = new Map<string, string>();
  private readonly triedAt = new Map<string, number>();

  constructor(private readonly onChange: () => void) {}

  get(url: string): string | undefined {
    const title = this.titles.get(url);
    if (!title) this.fetch(url);
    return title;
  }

  private fetch(url: string): void {
    if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(url)) return;
    const now = Date.now();
    if (now - (this.triedAt.get(url) ?? 0) < RETRY_AFTER_MS) return;
    this.triedAt.set(url, now);
    const env = { ...process.env, PATH: [process.env.PATH, ...GH_DIRS].filter(Boolean).join(path.delimiter) };
    execFile('gh', ['pr', 'view', url, '--json', 'title', '--jq', '.title'], { env, timeout: 15_000 }, (error, stdout) => {
      const title = error ? '' : stdout.trim();
      if (!title) return;
      this.titles.set(url, title);
      this.onChange();
    });
  }
}

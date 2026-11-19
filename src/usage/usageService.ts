import * as path from 'path';
import { Worker } from 'worker_threads';
import { PROJECTS_DIR } from '../transcripts';
import { DEFAULT_PRICES, lastMainRequests, Prices } from './aggregate';
import { Request, ScanResult, USAGE_CACHE_FILE } from './scan';

const SCAN_TIMEOUT_MS = 10 * 60 * 1000;

export interface ScanProgress {
  done: number;
  total: number;
}

export function mergePrices(configured: unknown): Prices {
  const prices: Prices = { ...DEFAULT_PRICES };
  if (!configured || typeof configured !== 'object') return prices;
  for (const [family, price] of Object.entries(configured as Record<string, Partial<Prices[string]>>)) {
    if (price && typeof price === 'object') prices[family.toLowerCase()] = { ...(prices[family.toLowerCase()] ?? { input: 0, output: 0, cacheRead: 0 }), ...price };
  }
  return prices;
}

export class UsageService {
  private result?: ScanResult;
  private lastRequests = new Map<string, Request>();
  private running?: Promise<void>;
  private worker?: Worker;
  progress?: ScanProgress;
  error?: string;
  private disposed = false;

  constructor(
    private readonly onChange: () => void,
    private readonly onProgress: () => void,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  get data(): ScanResult | undefined {
    return this.result;
  }

  lastRequest(claudeSessionId: string): Request | undefined {
    return this.lastRequests.get(claudeSessionId);
  }

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.running ??= this.scan().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  dispose(): void {
    this.disposed = true;
    void this.worker?.terminate();
  }

  private scan(): Promise<void> {
    return new Promise((resolve) => {
      const worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { dir: PROJECTS_DIR, cacheFile: USAGE_CACHE_FILE } });
      this.worker = worker;
      let settled = false;
      const timeout = setTimeout(() => {
        this.error = 'Usage scan timed out';
        this.log(this.error);
        void worker.terminate();
        finish();
      }, SCAN_TIMEOUT_MS);
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (this.worker === worker) this.worker = undefined;
        this.progress = undefined;
        if (!this.disposed) this.onChange();
        resolve();
      };
      worker.on('message', (message: { type: 'progress'; done: number; total: number } | ({ type: 'done' } & ScanResult) | { type: 'error'; message: string }) => {
        if (message.type === 'progress') {
          this.progress = { done: message.done, total: message.total };
          if (!this.result && !this.disposed) this.onProgress();
          return;
        }
        if (message.type === 'done') {
          this.result = { rows: message.rows, titles: message.titles };
          this.lastRequests = lastMainRequests(message.rows);
          this.error = undefined;
        } else {
          this.error = message.message;
          this.log(`Usage scan failed: ${message.message}`);
        }
        worker.terminate();
        finish();
      });
      worker.on('error', (error) => {
        this.error = error.message;
        this.log(`Usage scan worker failed: ${error.stack ?? error}`);
        finish();
      });
      worker.on('exit', finish);
    });
  }
}

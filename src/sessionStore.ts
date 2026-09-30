import * as fs from 'fs';
import * as path from 'path';

export type SessionType = 'issue' | 'bug' | 'misc';
export type SessionStatus = 'active' | 'waiting' | 'hold' | 'windingDown' | 'done';

export interface SessionRecord {
  version: 1;
  id: string;
  name?: string;
  type: SessionType | null;
  status: SessionStatus;
  statusReason?: string;
  notes?: string;
  cwd: string;
  createdAt: string;
  statusChangedAt: string;
  windDownUntil?: string;
  nameSetAt?: string;
  [unknownField: string]: unknown;
}

export class SessionStore {
  private readonly records = new Map<string, SessionRecord>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as SessionRecord;
        this.records.set(record.id, record);
      } catch {
        // A half-written or hand-edited file must not take the whole view down.
      }
    }
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  all(): SessionRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): SessionRecord | undefined {
    return this.records.get(id);
  }

  create(id: string, cwd: string): SessionRecord {
    const now = new Date().toISOString();
    const record: SessionRecord = {
      version: 1,
      id,
      type: null,
      status: 'active',
      cwd,
      createdAt: now,
      statusChangedAt: now,
    };
    this.write(record);
    return record;
  }

  update(id: string, changes: Partial<SessionRecord>): void {
    const existing = this.records.get(id);
    if (!existing) return;
    this.write({ ...existing, ...changes });
  }

  delete(id: string): void {
    if (!this.records.delete(id)) return;
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.notify();
  }

  private write(record: SessionRecord): void {
    this.records.set(record.id, record);
    const file = path.join(this.dir, `${record.id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(record, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

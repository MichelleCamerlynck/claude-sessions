import * as fs from 'fs';
import * as path from 'path';
import { reorder } from './ordering';

export type SessionType = 'issue' | 'bug' | 'misc';
export type SessionStatus = 'active' | 'hold' | 'windingDown' | 'paused' | 'done';
export type OrchaVia = 'created' | 'command';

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
  pausedUntil?: string;
  nameSetAt?: string;
  nameAuto?: 'title' | 'prompt' | 'claude';
  typeInferred?: boolean;
  order?: number;
  seenAt?: string;
  orchaSlug?: string;
  orchaVia?: OrchaVia;
  claudeSessionId?: string;
  sourceUrl?: string;
  links?: string[];
  linksSize?: number;
  summary?: string;
  summaryAt?: string;
  summaryTranscript?: string;
  summarySize?: number;
  brief?: string;
  briefAt?: string;
  briefTranscript?: string;
  briefActivityAt?: string;
  briefDismissedAt?: string;
  topicId?: string;
  topicUnlinked?: boolean;
  topicViaOrchaSlug?: string;
  topicSuggestDismissed?: string;
  topicGapFillTranscript?: string;
  topicGapFillOffset?: number;
  group?: string;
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
        const record = migrate(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as SessionRecord);
        this.records.set(record.id, record);
      } catch {
        // A half-written or hand-edited file must not take the whole view down.
      }
    }
    this.assignMissingOrder();
  }

  private assignMissingOrder(): void {
    const missing = [...this.records.values()]
      .filter((record) => record.order === undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    let next = Math.max(-1, ...[...this.records.values()].map((record) => record.order ?? -1)) + 1;
    for (const record of missing) this.write({ ...record, order: next++ });
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  all(): SessionRecord[] {
    return [...this.records.values()].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0) || b.createdAt.localeCompare(a.createdAt),
    );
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
      order: Math.min(1, ...[...this.records.values()].map((existing) => existing.order ?? 0)) - 1,
    };
    this.write(record);
    return record;
  }

  update(id: string, changes: Partial<SessionRecord>): void {
    const existing = this.records.get(id);
    if (!existing) return;
    this.write({ ...existing, ...changes });
  }

  move(id: string, beforeId: string | null): void {
    const ids = reorder(this.all().map((record) => record.id), id, beforeId);
    ids.forEach((recordId, index) => {
      const record = this.records.get(recordId);
      if (record && record.order !== index) this.write({ ...record, order: index });
    });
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

function migrate(record: SessionRecord): SessionRecord {
  const { holdUntil, ...rest } = record;
  if (holdUntil !== undefined) return { ...rest, status: 'paused', pausedUntil: holdUntil as string };
  return (record.status as string) === 'waiting' ? { ...record, status: 'hold' } : record;
}

import * as vscode from 'vscode';
import { typeChange } from './autoType';
import { resumeId } from './claudeCommand';
import { OrchaVia, SessionRecord, SessionStatus, SessionStore, SessionType } from './sessionStore';
import { EventLog } from './eventLog';
import { removeLive } from './liveState';
import { Tmux } from './tmux';

function windDownHours(): number {
  return vscode.workspace.getConfiguration('claudeSessions').get<number>('windDownHours') ?? 12;
}

export class SessionActions {
  constructor(
    private readonly store: SessionStore,
    private readonly tmux: Tmux,
    private readonly displayName: (id: string) => string | undefined,
    private readonly hasActivity: (id: string) => boolean,
    private readonly events: EventLog,
  ) {}

  async setStatus(id: string, status: SessionStatus, pausedUntil?: string, autoReason?: string): Promise<void> {
    const record = this.store.get(id);
    if (!record) return;
    const now = new Date();
    const changes: Partial<SessionRecord> = {
      status,
      statusChangedAt: now.toISOString(),
      statusReason: undefined,
      windDownUntil: undefined,
      pausedUntil: status === 'paused' ? pausedUntil : undefined,
    };
    if (status === 'windingDown') {
      changes.windDownUntil = new Date(now.getTime() + windDownHours() * 3600_000).toISOString();
    }
    this.store.update(id, changes);
    this.events.log('status', { id, from: record.status, to: status, pausedUntil: changes.pausedUntil, ...(autoReason && { auto: true, reason: autoReason }) });
    if (status === 'done') await this.tmux.kill(id);
  }

  setType(id: string, type: SessionType | null): void {
    this.store.update(id, { type, typeInferred: false });
  }

  linkOrcha(id: string, slug: string, via?: OrchaVia): void {
    const record = this.store.get(id);
    if (!record) return;
    this.store.update(id, { orchaSlug: slug, orchaVia: via, ...typeChange({ ...record, orchaSlug: slug }, undefined) });
  }

  saveNotes(id: string, notes: string): void {
    this.store.update(id, { notes: notes || undefined });
  }

  setName(id: string, name: string | undefined): void {
    this.store.update(id, { name, nameSetAt: new Date().toISOString(), nameAuto: undefined });
  }

  async stop(id: string): Promise<void> {
    await this.tmux.kill(id);
  }

  async delete(id: string): Promise<void> {
    const record = this.store.get(id);
    if (!record) return;
    if (record.status !== 'done' && this.hasActivity(id) && !(await this.confirmDelete(id))) return;
    await this.remove(id);
  }

  async remove(id: string, reason?: string): Promise<void> {
    await this.tmux.kill(id);
    this.store.delete(id);
    this.events.log('deleted', { id, ...(reason && { auto: true, reason }) });
    removeLive(id);
  }

  private async confirmDelete(id: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(
      `Delete "${this.displayName(id) ?? 'this session'}"?`,
      { modal: true, detail: 'Stops Claude if it is running and removes it from the list for good. The conversation stays in Claude Code’s own history.' },
      'Delete',
    );
    return choice === 'Delete';
  }

  copyId(id: string): void {
    const record = this.store.get(id);
    if (!record) return;
    vscode.env.clipboard.writeText(resumeId(record));
    vscode.window.setStatusBarMessage('Session ID copied', 2000);
  }
}

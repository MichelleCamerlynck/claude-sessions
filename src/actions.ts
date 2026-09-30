import * as vscode from 'vscode';
import { SessionRecord, SessionStatus, SessionStore, SessionType } from './sessionStore';
import { removeLive } from './liveState';
import { Tmux } from './tmux';

function windDownHours(): number {
  return vscode.workspace.getConfiguration('claudeSessions').get<number>('windDownHours') ?? 3;
}

export class SessionActions {
  constructor(
    private readonly store: SessionStore,
    private readonly tmux: Tmux,
    private readonly displayName: (id: string) => string | undefined,
  ) {}

  async setStatus(id: string, status: SessionStatus, askReason = true): Promise<void> {
    const record = this.store.get(id);
    if (!record) return;
    const now = new Date();
    const changes: Partial<SessionRecord> = {
      status,
      statusChangedAt: now.toISOString(),
      statusReason: undefined,
      windDownUntil: undefined,
    };
    if (status === 'waiting' && askReason) {
      const reason = await vscode.window.showInputBox({
        prompt: 'What are you waiting on?',
        placeHolder: 'PR #15846 review, Mark',
        value: record.statusReason,
      });
      if (reason === undefined) return;
      changes.statusReason = reason.trim() || undefined;
    }
    if (status === 'windingDown') {
      changes.windDownUntil = new Date(now.getTime() + windDownHours() * 3600_000).toISOString();
    }
    this.store.update(id, changes);
    if (status === 'done') await this.tmux.kill(id);
  }

  setType(id: string, type: SessionType | null): void {
    this.store.update(id, { type });
  }

  saveNotes(id: string, notes: string): void {
    this.store.update(id, { notes: notes || undefined });
  }

  setName(id: string, name: string | undefined): void {
    this.store.update(id, { name, nameSetAt: new Date().toISOString() });
  }

  async stop(id: string): Promise<void> {
    await this.tmux.kill(id);
  }

  async delete(id: string): Promise<void> {
    await this.deleteMany([id]);
  }

  async deleteMany(ids: string[]): Promise<void> {
    const existing = ids.filter((id) => this.store.get(id));
    if (!existing.length) return;
    const allDone = existing.every((id) => this.store.get(id)?.status === 'done');
    if (!allDone && !(await this.confirmDelete(existing))) return;
    for (const id of existing) {
      await this.tmux.kill(id);
      this.store.delete(id);
      removeLive(id);
    }
  }

  private async confirmDelete(existing: string[]): Promise<boolean> {
    const title = existing.length === 1
      ? `Delete "${this.displayName(existing[0]) ?? 'this session'}"?`
      : `Delete ${existing.length} sessions?`;
    const choice = await vscode.window.showWarningMessage(
      title,
      { modal: true, detail: 'Stops Claude if it is running and removes it from the list for good. The conversation stays in Claude Code’s own history.' },
      'Delete',
    );
    return choice === 'Delete';
  }

  copyId(id: string): void {
    vscode.env.clipboard.writeText(id);
    vscode.window.setStatusBarMessage('Session ID copied', 2000);
  }
}

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type LiveState = 'working' | 'background' | 'blocked' | 'auth' | 'done' | 'idle' | 'interrupted';

export interface Live {
  state: LiveState;
  title?: string;
  updatedAt?: string;
  transcriptPath?: string;
}

export const LIVE_DIR = path.join(os.homedir(), '.claude', 'vscode-sessions', 'live');
const STATES = new Set<LiveState>(['working', 'background', 'blocked', 'auth', 'done', 'idle']);

export function readLive(sessionId: string, dir = LIVE_DIR): Live {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, `${sessionId}.json`), 'utf8'));
    return { state: STATES.has(data.state) ? data.state : 'idle', title: data.title || undefined, updatedAt: data.updatedAt, transcriptPath: data.transcriptPath };
  } catch {
    return { state: 'idle' };
  }
}

export function claudeSessionChange(
  record: { id: string; claudeSessionId?: string },
  transcriptPath: string | undefined,
): { claudeSessionId: string | undefined } | undefined {
  if (!transcriptPath) return undefined;
  const current = path.basename(transcriptPath, '.jsonl');
  const claudeSessionId = current === record.id ? undefined : current;
  return claudeSessionId === record.claudeSessionId ? undefined : { claudeSessionId };
}

export function removeLive(sessionId: string, dir = LIVE_DIR): void {
  fs.rmSync(path.join(dir, `${sessionId}.json`), { force: true });
}

import { execFile } from 'child_process';
import * as os from 'os';

export const SOCKET = 'claude-sessions';
export const SESSION_ENV = 'CLAUDE_SESSIONS_ID';

export function tmuxEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LANG: process.env.LANG || 'en_US.UTF-8', TERM: 'xterm-256color' };
}

function shellRunning(claudeCommand: string): string[] {
  const shell = process.env.SHELL || '/bin/zsh';
  return [shell, '-l', '-i', '-c', `${claudeCommand}; exec ${shell} -l`];
}

export class Tmux {
  constructor(
    private readonly configPath: string,
    private readonly socket = SOCKET,
  ) {}

  baseArgs(): string[] {
    return ['-u', '-L', this.socket, '-f', this.configPath];
  }

  private run(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('tmux', [...this.baseArgs(), ...args], { env: tmuxEnv() }, (error, stdout, stderr) => {
        if (error) reject(new Error(stderr || error.message));
        else resolve(stdout);
      });
    });
  }

  async running(): Promise<Set<string>> {
    try {
      const out = await this.run(['list-sessions', '-F', '#{session_name}']);
      return new Set(out.split('\n').filter(Boolean));
    } catch {
      return new Set();
    }
  }

  async start(sessionId: string, cwd: string, claudeCommand: string): Promise<void> {
    await this.run([
      'new-session', '-d',
      '-s', sessionId,
      '-c', cwd || os.homedir(),
      '-x', '200', '-y', '50',
      '-e', `${SESSION_ENV}=${sessionId}`,
      '-e', 'FORCE_HYPERLINK=1',
      ...shellRunning(claudeCommand),
    ]);
  }

  async respawn(sessionId: string, cwd: string, claudeCommand: string): Promise<void> {
    await this.run([
      'respawn-pane', '-k',
      '-t', sessionId,
      '-c', cwd || os.homedir(),
      '-e', `${SESSION_ENV}=${sessionId}`,
      '-e', 'FORCE_HYPERLINK=1',
      ...shellRunning(claudeCommand),
    ]);
  }

  async sendLine(sessionId: string, text: string): Promise<void> {
    await this.run(['send-keys', '-t', sessionId, '-l', text]);
    await this.run(['send-keys', '-t', sessionId, 'Enter']);
  }

  async currentPath(sessionId: string): Promise<string | undefined> {
    try {
      return (await this.run(['display-message', '-p', '-t', sessionId, '#{pane_current_path}'])).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  async kill(sessionId: string): Promise<void> {
    await this.run(['kill-session', '-t', sessionId]).catch(() => undefined);
  }
}

import { execFile } from 'child_process';
import * as os from 'os';

export const SOCKET = 'claude-sessions';
const TYPE_SETTLE_MS = 300;
export const SESSION_ENV = 'CLAUDE_SESSIONS_ID';

export function tmuxEnv(): NodeJS.ProcessEnv {
  const path = ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH].filter(Boolean).join(':');
  return { ...process.env, PATH: path, LANG: process.env.LANG || 'en_US.UTF-8', TERM: 'xterm-256color' };
}

function shellRunning(claudeCommand: string): string[] {
  const shell = process.env.SHELL || '/bin/zsh';
  return [shell, '-l', '-i', '-c', `${claudeCommand}; exec ${shell} -l`];
}

export function parseTmuxVersion(output: string): string | undefined {
  return output.trim().replace(/^tmux\s+/, '') || undefined;
}

export interface VersionMismatch {
  server: string;
  client: string;
}

export function versionMismatch(server: string | undefined, client: string | undefined): VersionMismatch | undefined {
  return server && client && server !== client ? { server, client } : undefined;
}

export class Tmux {
  readonly startedAt = new Map<string, number>();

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
    this.startedAt.set(sessionId, Date.now());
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
    this.startedAt.set(sessionId, Date.now());
  }

  async sendLine(sessionId: string, text: string): Promise<void> {
    await this.run(['send-keys', '-t', sessionId, '-l', text]);
    await this.run(['send-keys', '-t', sessionId, 'Enter']);
  }

  async typeLineAfterSettle(sessionId: string, text: string): Promise<void> {
    await this.run(['send-keys', '-t', sessionId, '-l', '--', text]);
    try {
      await new Promise((resolve) => setTimeout(resolve, TYPE_SETTLE_MS));
      await this.run(['send-keys', '-t', sessionId, 'Enter']);
    } catch (error) {
      await this.run(['send-keys', '-t', sessionId, 'C-u']).catch(() => undefined);
      throw error;
    }
  }

  screen(sessionId: string): Promise<string> {
    return this.run(['capture-pane', '-p', '-t', sessionId]);
  }

  async currentPath(sessionId: string): Promise<string | undefined> {
    try {
      return (await this.run(['display-message', '-p', '-t', sessionId, '#{pane_current_path}'])).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  async serverVersion(): Promise<string | undefined> {
    try {
      return parseTmuxVersion(await this.run(['display-message', '-p', '#{version}']));
    } catch {
      return undefined;
    }
  }

  clientVersion(): Promise<string | undefined> {
    return new Promise((resolve) => {
      execFile('tmux', ['-V'], { env: tmuxEnv() }, (error, stdout) => resolve(error ? undefined : parseTmuxVersion(stdout)));
    });
  }

  async killServer(): Promise<void> {
    await this.run(['kill-server']).catch(() => undefined);
  }

  async kill(sessionId: string): Promise<void> {
    await this.run(['kill-session', '-t', sessionId]).catch(() => undefined);
  }
}

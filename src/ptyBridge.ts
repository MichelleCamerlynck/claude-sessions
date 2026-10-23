import * as path from 'path';
import * as vscode from 'vscode';
import { Tmux, tmuxEnv } from './tmux';

interface Pty {
  onData(listener: (data: string) => void): void;
  onExit(listener: () => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface NodePty {
  spawn(file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv }): Pty;
}

function loadNodePty(): NodePty {
  const candidates = ['node_modules.asar', 'node_modules'].map((dir) => path.join(vscode.env.appRoot, dir, 'node-pty'));
  for (const candidate of candidates) {
    try {
      return require(candidate) as NodePty;
    } catch {
      continue;
    }
  }
  throw new Error(`node-pty not found under ${vscode.env.appRoot}`);
}

export class PtyBridge {
  private readonly nodePty = loadNodePty();
  private pty?: Pty;
  private attachedId?: string;
  private size = { cols: 100, rows: 30 };

  constructor(
    private readonly tmux: Tmux,
    private readonly onOutput: (data: string) => void,
    private readonly onDetached: (sessionId: string, attachedMs: number) => void,
  ) {}

  get attached(): string | undefined {
    return this.attachedId;
  }

  attach(sessionId: string): void {
    this.detach();
    const pty = this.nodePty.spawn('tmux', [...this.tmux.baseArgs(), 'attach-session', '-t', sessionId], {
      name: 'xterm-256color',
      cols: this.size.cols,
      rows: this.size.rows,
      cwd: process.env.HOME || '/',
      env: tmuxEnv(),
    });
    const attachedAt = Date.now();
    this.pty = pty;
    this.attachedId = sessionId;
    pty.onData((data) => {
      if (this.pty === pty) this.onOutput(data);
    });
    pty.onExit(() => {
      if (this.pty !== pty) return;
      this.pty = undefined;
      this.attachedId = undefined;
      this.onDetached(sessionId, Date.now() - attachedAt);
    });
  }

  detach(): void {
    const pty = this.pty;
    this.pty = undefined;
    this.attachedId = undefined;
    pty?.kill();
  }

  write(data: string): void {
    this.pty?.write(data);
  }

  resize(cols: number, rows: number): void {
    if (cols < 2 || rows < 2) return;
    this.size = { cols, rows };
    this.pty?.resize(cols, rows);
  }
}

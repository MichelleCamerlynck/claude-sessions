import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const TIMEOUT_MS = 60_000;

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function findClaude(): string | undefined {
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return dirs.map((dir) => path.join(dir, 'claude')).find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

export function runHaiku(prompt: string, signal?: AbortSignal): Promise<string | undefined> {
  const claude = findClaude();
  if (!claude || signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn(
      claude,
      ['-p', '--model', 'haiku', '--no-session-persistence', '--setting-sources', '', '--tools', '', '--strict-mcp-config'],
      { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'], timeout: TIMEOUT_MS, signal },
    );
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.on('error', () => resolve(undefined));
    child.on('close', (code) => resolve(code === 0 ? stdout : undefined));
    child.stdin.on('error', () => undefined);
    child.stdin.end(prompt);
  });
}

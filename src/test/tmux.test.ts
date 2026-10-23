import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, test } from 'node:test';
import { parseTmuxVersion, Tmux, versionMismatch } from '../tmux';

const config = path.join(__dirname, '..', '..', 'media', 'tmux.conf');
const socket = `claude-sessions-test-${process.pid}`;
const tmux = new Tmux(config, socket);
const hasTmux = (() => {
  try {
    execFileSync('tmux', ['-V']);
    return true;
  } catch {
    return false;
  }
})();

after(() => {
  try {
    execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' });
  } catch {
    // No server left to kill.
  }
});

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('a started session is listed as running until killed', { skip: !hasTmux }, async () => {
  await tmux.start('s-run', os.tmpdir(), 'sleep 30');
  assert.ok((await tmux.running()).has('s-run'));
  await tmux.kill('s-run');
  assert.equal((await tmux.running()).has('s-run'), false);
});

test('the session id is exported to the process', { skip: !hasTmux }, async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-tmux-')), 'env.txt');
  await tmux.start('s-env', os.tmpdir(), `printf %s "$CLAUDE_SESSIONS_ID" > ${out}`);
  await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').length > 0);
  assert.equal(fs.readFileSync(out, 'utf8'), 's-env');
  await tmux.kill('s-env');
});

test('sendLine types a line and presses Enter', { skip: !hasTmux }, async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-tmux-')), 'line.txt');
  await tmux.start('s-send', os.tmpdir(), `read line; printf %s "$line" > ${out}`);
  await tmux.sendLine('s-send', '/rename pw route');
  await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8').length > 0);
  assert.equal(fs.readFileSync(out, 'utf8'), '/rename pw route');
  await tmux.kill('s-send');
});

test('killing an unknown session does not throw', { skip: !hasTmux }, async () => {
  await tmux.kill('never-existed');
});

test('respawning a session restarts its command and keeps the session id in the env', { skip: !hasTmux }, async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-tmux-')), 'env.txt');
  await tmux.start('s-respawn', os.tmpdir(), 'sleep 30');
  await tmux.respawn('s-respawn', os.tmpdir(), `printf %s "$CLAUDE_SESSIONS_ID" > ${out}; sleep 30`);
  await waitFor(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8') === 's-respawn');
  assert.ok((await tmux.running()).has('s-respawn'));
  await tmux.kill('s-respawn');
});

test('tmux versions are normalised to the bare version string', () => {
  assert.equal(parseTmuxVersion('tmux 3.8\n'), '3.8');
  assert.equal(parseTmuxVersion('3.4\n'), '3.4');
  assert.equal(parseTmuxVersion('tmux next-3.9'), 'next-3.9');
  assert.equal(parseTmuxVersion('\n'), undefined);
});

test('a version mismatch is reported only when both versions are known and differ', () => {
  assert.deepEqual(versionMismatch('3.4', '3.8'), { server: '3.4', client: '3.8' });
  assert.equal(versionMismatch('3.8', '3.8'), undefined);
  assert.equal(versionMismatch(undefined, '3.8'), undefined);
  assert.equal(versionMismatch('3.4', undefined), undefined);
});

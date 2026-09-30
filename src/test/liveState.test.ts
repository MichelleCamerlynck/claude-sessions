import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { readLive, removeLive } from '../liveState';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-live-'));
const write = (id: string, content: string) => fs.writeFileSync(path.join(dir, `${id}.json`), content);

test('reads the state and title the hook wrote', () => {
  write('a', JSON.stringify({ state: 'blocked', title: 'pw-route', updatedAt: '2026-09-30T10:00:00Z' }));
  assert.deepEqual(readLive('a', dir), { state: 'blocked', title: 'pw-route', updatedAt: '2026-09-30T10:00:00Z' });
});

test('a missing file means idle', () => {
  assert.deepEqual(readLive('missing', dir), { state: 'idle' });
});

test('an unknown state falls back to idle', () => {
  write('b', JSON.stringify({ state: 'exploding', title: 't' }));
  assert.equal(readLive('b', dir).state, 'idle');
});

test('a half-written file means idle', () => {
  write('c', '{"state": "work');
  assert.deepEqual(readLive('c', dir), { state: 'idle' });
});

test('remove deletes the file and tolerates a missing one', () => {
  write('d', '{}');
  removeLive('d', dir);
  removeLive('d', dir);
  assert.equal(fs.existsSync(path.join(dir, 'd.json')), false);
});

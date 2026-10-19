import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { SessionStore } from '../sessionStore';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-store-'));
}

test('create persists a record with defaults', () => {
  const dir = tempDir();
  const store = new SessionStore(dir);
  store.create('s1', '/work');
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 's1.json'), 'utf8'));
  assert.equal(onDisk.status, 'active');
  assert.equal(onDisk.type, null);
  assert.equal(onDisk.cwd, '/work');
  assert.equal(onDisk.version, 1);
});

test('records reload from disk', () => {
  const dir = tempDir();
  new SessionStore(dir).create('s1', '/work');
  const reloaded = new SessionStore(dir);
  assert.equal(reloaded.get('s1')?.cwd, '/work');
});

test('update keeps fields this version does not know about', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 's1.json'),
    JSON.stringify({ version: 1, id: 's1', type: null, status: 'active', cwd: '/w', createdAt: 'x', statusChangedAt: 'x', futureField: 42 }),
  );
  const store = new SessionStore(dir);
  store.update('s1', { status: 'hold' });
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 's1.json'), 'utf8'));
  assert.equal(onDisk.status, 'hold');
  assert.equal(onDisk.futureField, 42);
});

test('a timed hold from before the paused status loads as paused', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 's1.json'),
    JSON.stringify({ version: 1, id: 's1', type: null, status: 'hold', cwd: '/w', createdAt: 'x', statusChangedAt: 'x', holdUntil: '2026-10-14T08:30:00Z' }),
  );
  const record = new SessionStore(dir).get('s1');
  assert.equal(record?.status, 'paused');
  assert.equal(record?.pausedUntil, '2026-10-14T08:30:00Z');
  assert.equal('holdUntil' in record!, false);
});

test('a waiting record from before the status was removed loads as on hold', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 's1.json'),
    JSON.stringify({ version: 1, id: 's1', type: null, status: 'waiting', statusReason: 'PR review', cwd: '/w', createdAt: 'x', statusChangedAt: 'x' }),
  );
  const record = new SessionStore(dir).get('s1');
  assert.equal(record?.status, 'hold');
  assert.equal(record?.statusReason, 'PR review');
});

test('clearing a field removes it from disk', () => {
  const dir = tempDir();
  const store = new SessionStore(dir);
  store.create('s1', '/w');
  store.update('s1', { notes: 'remember this' });
  store.update('s1', { notes: undefined });
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 's1.json'), 'utf8'));
  assert.equal('notes' in onDisk, false);
});

test('delete removes the file', () => {
  const dir = tempDir();
  const store = new SessionStore(dir);
  store.create('s1', '/w');
  store.delete('s1');
  assert.equal(fs.existsSync(path.join(dir, 's1.json')), false);
  assert.equal(new SessionStore(dir).get('s1'), undefined);
});

test('a corrupt record file does not break loading the others', () => {
  const dir = tempDir();
  new SessionStore(dir).create('good', '/w');
  fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
  const store = new SessionStore(dir);
  assert.deepEqual(store.all().map((record) => record.id), ['good']);
});

test('listeners hear every change', () => {
  const store = new SessionStore(tempDir());
  let calls = 0;
  store.onDidChange(() => calls++);
  store.create('s1', '/w');
  store.update('s1', { type: 'bug' });
  store.delete('s1');
  assert.equal(calls, 3);
});

test('new sessions go to the top of the list', () => {
  const store = new SessionStore(tempDir());
  store.create('first', '/w');
  store.create('second', '/w');
  assert.deepEqual(store.all().map((record) => record.id), ['second', 'first']);
});

test('a manual order survives a reload', () => {
  const dir = tempDir();
  const store = new SessionStore(dir);
  store.create('a', '/w');
  store.create('b', '/w');
  store.create('c', '/w');
  store.move('c', null);
  assert.deepEqual(store.all().map((record) => record.id), ['b', 'a', 'c']);
  assert.deepEqual(new SessionStore(dir).all().map((record) => record.id), ['b', 'a', 'c']);
});

test('records from before ordering keep their newest-first order', () => {
  const dir = tempDir();
  const legacy = (id: string, createdAt: string) =>
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      JSON.stringify({ version: 1, id, type: null, status: 'active', cwd: '/w', createdAt, statusChangedAt: createdAt }),
    );
  legacy('old', '2026-09-01T00:00:00Z');
  legacy('new', '2026-09-02T00:00:00Z');
  const store = new SessionStore(dir);
  assert.deepEqual(store.all().map((record) => record.id), ['new', 'old']);
  assert.equal(typeof JSON.parse(fs.readFileSync(path.join(dir, 'old.json'), 'utf8')).order, 'number');
});

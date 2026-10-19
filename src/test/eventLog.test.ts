import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { EventLog } from '../eventLog';

test('each event is appended as one parsable JSON line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'));
  const file = path.join(dir, 'events.jsonl');
  const log = new EventLog(file);
  log.log('created', { id: 'a', source: 'new' });
  log.log('select', { id: 'a', via: 'click' });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual({ ...lines[0], at: undefined }, { at: undefined, event: 'created', id: 'a', source: 'new' });
  assert.ok(!Number.isNaN(Date.parse(lines[1].at)));
});

test('a failing write does not throw', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'));
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, '');
  assert.doesNotThrow(() => new EventLog(path.join(blocker, 'events.jsonl')).log('created'));
});

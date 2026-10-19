import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionsToRestore } from '../restore';

test('only active sessions that are not running are offered', () => {
  const records = [
    { id: 'active-dead', status: 'active' },
    { id: 'active-alive', status: 'active' },
    { id: 'hold-dead', status: 'hold' },
    { id: 'done-dead', status: 'done' },
    { id: 'winding-dead', status: 'windingDown' },
  ];
  const offered = sessionsToRestore(records, new Set(['active-alive']));
  assert.deepEqual(offered.map((record) => record.id), ['active-dead']);
});

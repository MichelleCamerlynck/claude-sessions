import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStale, needsAttention, nextNeedingAttention } from '../attention';

const base = { id: 's', status: 'active', running: true, activityAt: '2026-09-30T10:00:00Z' };

test('a finished turn you have not looked at needs you', () => {
  assert.equal(needsAttention({ ...base, state: 'done' }), true);
  assert.equal(needsAttention({ ...base, state: 'done', seenAt: '2026-09-30T09:59:00Z' }), true);
});

test('looking at it after the activity clears it', () => {
  assert.equal(needsAttention({ ...base, state: 'done', seenAt: '2026-09-30T10:00:30Z' }), false);
});

test('busy, waiting, parked, dormant or selected sessions never count', () => {
  assert.equal(needsAttention({ ...base, state: 'working' }), false);
  assert.equal(needsAttention({ ...base, state: 'background' }), false);
  assert.equal(needsAttention({ ...base, state: 'done', status: 'waiting' }), false);
  assert.equal(needsAttention({ ...base, state: 'done', status: 'hold' }), false);
  assert.equal(needsAttention({ ...base, state: 'done', running: false }), false);
  assert.equal(needsAttention({ ...base, state: 'done' }, 's'), false);
});

test('the jump goes to blocked first, then interrupted, then done, in list order', () => {
  const sessions = [
    { ...base, id: 'done-1', state: 'done' as const },
    { ...base, id: 'interrupted-1', state: 'interrupted' as const },
    { ...base, id: 'blocked-1', state: 'blocked' as const },
    { ...base, id: 'blocked-2', state: 'blocked' as const },
  ];
  assert.equal(nextNeedingAttention(sessions), 'blocked-1');
  assert.equal(nextNeedingAttention(sessions, 'blocked-1'), 'blocked-2');
  assert.equal(nextNeedingAttention(sessions.slice(0, 2)), 'interrupted-1');
  assert.equal(nextNeedingAttention([]), undefined);
});

test('stale after the configured hours', () => {
  const now = Date.parse('2026-10-01T10:00:00Z');
  assert.equal(isStale('2026-09-30T10:00:00Z', now, 24), true);
  assert.equal(isStale('2026-09-30T11:00:00Z', now, 24), false);
  assert.equal(isStale(undefined, now, 24), false);
});

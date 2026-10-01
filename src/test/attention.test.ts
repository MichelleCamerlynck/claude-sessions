import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStale, needsAttention, nextNeedingAttention, waitingDue } from '../attention';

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
  assert.equal(needsAttention({ ...base, state: 'done', status: 'waiting', statusChangedAt: '2026-09-30T10:00:00Z' }, undefined, Date.parse('2026-09-30T12:00:00Z')), false);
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

const waiting = { id: 'w', status: 'waiting', running: false, statusChangedAt: '2026-09-29T10:00:00Z' };

test('a waiting session resurfaces 24 hours after it started waiting', () => {
  assert.equal(needsAttention(waiting, undefined, Date.parse('2026-09-30T09:59:00Z')), false);
  assert.equal(needsAttention(waiting, undefined, Date.parse('2026-09-30T10:00:00Z')), true);
  assert.equal(needsAttention(waiting, 'w', Date.parse('2026-09-30T10:00:00Z')), false);
});

test('looking at a waiting session pushes it back another 24 hours', () => {
  const seen = { ...waiting, seenAt: '2026-09-30T11:00:00Z' };
  assert.equal(waitingDue(seen, Date.parse('2026-10-01T10:59:00Z')), false);
  assert.equal(waitingDue(seen, Date.parse('2026-10-01T11:00:00Z')), true);
});

test('only waiting sessions resurface by age', () => {
  assert.equal(waitingDue({ ...waiting, status: 'hold' }, Date.parse('2026-10-05T00:00:00Z')), false);
  assert.equal(needsAttention({ ...waiting, status: 'hold' }, undefined, Date.parse('2026-10-05T00:00:00Z')), false);
});

test('the jump takes resurfaced waiting sessions after live ones', () => {
  const now = Date.parse('2026-10-01T10:00:00Z');
  const sessions = [waiting, { ...base, id: 'done-1', state: 'done' as const }];
  assert.equal(nextNeedingAttention(sessions, undefined, now), 'done-1');
  assert.equal(nextNeedingAttention([waiting], undefined, now), 'w');
});

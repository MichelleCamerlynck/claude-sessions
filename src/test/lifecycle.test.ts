import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveState, windDownAction } from '../lifecycle';

const now = Date.parse('2026-09-30T12:00:00Z');
const windingDown = { status: 'windingDown', windDownUntil: '2026-09-30T14:00:00Z' };

test('only winding-down sessions are touched', () => {
  assert.equal(windDownAction({ status: 'active', windDownUntil: '2026-09-30T10:00:00Z' }, 'idle', 'working', now), undefined);
});

test('new activity brings the session back to active', () => {
  assert.equal(windDownAction(windingDown, 'done', 'working', now), 'reactivate');
});

test('staying busy is not new activity', () => {
  assert.equal(windDownAction(windingDown, 'working', 'working', now), undefined);
});

test('the first poll after a reload is not new activity', () => {
  assert.equal(windDownAction(windingDown, undefined, 'working', now), undefined);
});

test('the session closes once the deadline passes', () => {
  const expired = { status: 'windingDown', windDownUntil: '2026-09-30T11:59:59Z' };
  assert.equal(windDownAction(expired, 'idle', 'idle', now), 'close');
});

test('before the deadline nothing happens', () => {
  assert.equal(windDownAction(windingDown, 'idle', 'idle', now), undefined);
});

test('an interrupt after the last hook update shows as interrupted', () => {
  assert.equal(effectiveState('working', '2026-09-30T10:00:00Z', '2026-09-30T10:00:05Z'), 'interrupted');
  assert.equal(effectiveState('blocked', '2026-09-30T10:00:00Z', '2026-09-30T10:00:05Z'), 'interrupted');
});

test('a hook update after the interrupt wins', () => {
  assert.equal(effectiveState('working', '2026-09-30T10:01:00Z', '2026-09-30T10:00:05Z'), 'working');
});

test('without an interrupt the hook state stands', () => {
  assert.equal(effectiveState('working', '2026-09-30T10:00:00Z', undefined), 'working');
  assert.equal(effectiveState('background', '2026-09-30T10:00:00Z', '2026-09-30T10:00:05Z'), 'background');
});

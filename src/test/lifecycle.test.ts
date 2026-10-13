import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveState, pauseDue, interruptsTurn, nextMondayMorning, pauseUntil, windDownAction } from '../lifecycle';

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

test('Esc or Ctrl+C interrupt a working or blocked turn', () => {
  assert.equal(interruptsTurn('\x1b', 'working'), true);
  assert.equal(interruptsTurn('\x03', 'blocked'), true);
});

test('other keys, or keys while Claude is not busy, are not interrupts', () => {
  assert.equal(interruptsTurn('a', 'working'), false);
  assert.equal(interruptsTurn('\x1b[A', 'working'), false);
  assert.equal(interruptsTurn('\x1b', 'done'), false);
  assert.equal(interruptsTurn('\x03', undefined), false);
});

const local = (day: number, hours: number, minutes = 0) => new Date(2026, 9, day, hours, minutes);

test('next Monday morning from midweek is the coming Monday at 08:30', () => {
  assert.deepEqual(nextMondayMorning(local(14, 15)), local(19, 8, 30));
});

test('next Monday morning from Sunday is the following day', () => {
  assert.deepEqual(nextMondayMorning(local(18, 23)), local(19, 8, 30));
});

test('on Monday before 08:30 it is today', () => {
  assert.deepEqual(nextMondayMorning(local(12, 7)), local(12, 8, 30));
});

test('on Monday from 08:30 it is a week later', () => {
  assert.deepEqual(nextMondayMorning(local(12, 8, 30)), local(19, 8, 30));
});

test('pausing for a fixed time adds it to now', () => {
  assert.equal(pauseUntil('1d', new Date(now)).getTime(), now + 24 * 3600_000);
});

test('a paused session is due once its return time passes', () => {
  assert.equal(pauseDue({ status: 'paused', pausedUntil: '2026-09-30T12:00:00Z' }, now), true);
  assert.equal(pauseDue({ status: 'paused', pausedUntil: '2026-09-30T12:00:01Z' }, now), false);
});

test('a paused session without a return time never comes back by itself', () => {
  assert.equal(pauseDue({ status: 'paused' }, now), false);
});

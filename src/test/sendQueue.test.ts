import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { availability, freshSinceStart, SendQueue } from '../sendQueue';

test('availability treats stopped and done sessions as closed and busy states as busy', () => {
  assert.equal(availability(false, 'active', 'idle'), 'closed');
  assert.equal(availability(true, 'done', 'idle'), 'closed');
  assert.equal(availability(true, 'active', 'auth'), 'busy');
  assert.equal(availability(true, 'active', 'interrupted'), 'ready');
});

test('availability is busy while the live state predates the start', () => {
  assert.equal(availability(true, 'active', 'idle', false), 'busy');
  assert.equal(availability(true, 'active', 'idle', true), 'ready');
  assert.equal(availability(false, 'active', 'idle', false), 'closed');
});

test('freshSinceStart needs a state update after the start, within a 60 second grace', () => {
  assert.equal(freshSinceStart(undefined, undefined, 1_000_000), true);
  assert.equal(freshSinceStart(1_000, 500, 5_000), false);
  assert.equal(freshSinceStart(1_000, undefined, 5_000), false);
  assert.equal(freshSinceStart(1_000, 1_000, 5_000), true);
  assert.equal(freshSinceStart(1_000, 2_000, 5_000), true);
  assert.equal(freshSinceStart(1_000, 500, 60_999), false);
  assert.equal(freshSinceStart(1_000, 500, 61_000), true);
});

test('delivers one message per idle moment, in order', async () => {
  let clock = 0;
  const queue = new SendQueue(() => clock);
  const delivered: string[] = [];
  const deliver = async (_id: string, text: string) => void delivered.push(text);
  const first = queue.enqueue('a', 'one');
  const second = queue.enqueue('a', 'two');

  await queue.flush(() => 'busy', deliver);
  assert.deepEqual(delivered, []);

  await queue.flush(() => 'ready', deliver);
  assert.equal(await first, 'sent');
  assert.deepEqual(delivered, ['one']);

  await queue.flush(() => 'ready', deliver);
  assert.deepEqual(delivered, ['one']);

  await queue.flush(() => 'busy', deliver);
  await queue.flush(() => 'ready', deliver);
  assert.equal(await second, 'sent');
  assert.deepEqual(delivered, ['one', 'two']);
});

test('resolves waiting messages as closed when the session stops running', async () => {
  const queue = new SendQueue();
  const waiting = queue.enqueue('a', 'one');
  await queue.flush(() => 'closed', async () => assert.fail('must not deliver'));
  assert.equal(await waiting, 'closed');
});

test('resolves a message as closed when delivery throws', async () => {
  const queue = new SendQueue();
  const waiting = queue.enqueue('a', 'one');
  await queue.flush(() => 'ready', async () => {
    throw new Error('tmux gone');
  });
  assert.equal(await waiting, 'closed');
});

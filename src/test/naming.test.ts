import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoName, autoNameChange, newestTitle, pickDisplayName } from '../naming';

test('a rename from the list wins until the hook catches up', () => {
  const record = { name: 'new name', nameSetAt: '2026-09-30T10:00:05Z' };
  const live = { title: 'old title', updatedAt: '2026-09-30T10:00:00Z' };
  assert.equal(pickDisplayName(record, live), 'new name');
});

test('a newer hook title wins over an older rename', () => {
  const record = { name: 'list name', nameSetAt: '2026-09-30T10:00:00Z' };
  const live = { title: 'renamed in claude', updatedAt: '2026-09-30T10:05:00Z' };
  assert.equal(pickDisplayName(record, live), 'renamed in claude');
});

test('without live state the stored name is used', () => {
  assert.equal(pickDisplayName({ name: 'stored', nameSetAt: '2026-09-30T10:00:00Z' }, undefined), 'stored');
});

test('without a rename the hook title is used', () => {
  assert.equal(pickDisplayName({}, { title: 'from hook', updatedAt: '2026-09-30T10:00:00Z' }), 'from hook');
});

test('nothing known means no name', () => {
  assert.equal(pickDisplayName({}, { updatedAt: '2026-09-30T10:00:00Z' }), undefined);
});

test('newestTitle prefers the more recent title', () => {
  const hook = { title: 'from hook', updatedAt: '2026-09-30T10:00:00Z' };
  const transcript = { title: 'renamed', updatedAt: '2026-09-30T10:01:00Z' };
  assert.equal(newestTitle(hook, transcript), transcript);
  assert.equal(newestTitle(transcript, hook), transcript);
});

test('newestTitle ignores entries without a title', () => {
  const hook = { title: 'from hook', updatedAt: '2026-09-30T10:00:00Z' };
  assert.equal(newestTitle<{ title?: string; updatedAt: string }>(hook, { updatedAt: '2026-09-30T11:00:00Z' }), hook);
  assert.equal(newestTitle(undefined, hook), hook);
});

test('autoName prefers a custom title, then the AI title, then the last prompt', () => {
  assert.deepEqual(autoName({ customTitle: 'mine', aiTitle: 'ai', lastPrompt: 'prompt' }), { name: 'mine', source: 'title' });
  assert.deepEqual(autoName({ aiTitle: 'ai', lastPrompt: 'prompt' }), { name: 'ai', source: 'title' });
  assert.deepEqual(autoName({ lastPrompt: 'look  at\nthis' }), { name: 'look at this', source: 'prompt' });
  assert.equal(autoName({}), undefined);
});

test('autoName shortens long names like the hook does', () => {
  const name = autoName({ lastPrompt: 'x'.repeat(80) })!.name;
  assert.equal(name.length, 60);
  assert.ok(name.endsWith('…'));
});

test('an auto name is stored without marking it as a rename', () => {
  assert.deepEqual(autoNameChange({}, { name: 'ai', source: 'title' }), { name: 'ai', nameAuto: 'title', nameSetAt: undefined });
});

test('a manual rename is never overwritten by an auto name', () => {
  assert.equal(autoNameChange({ name: 'mine', nameSetAt: '2026-09-30T10:00:00Z' }, { name: 'ai', source: 'title' }), undefined);
});

test('a prompt name is upgraded to a title but a title is never downgraded to a prompt', () => {
  assert.deepEqual(autoNameChange({ name: 'fix it', nameAuto: 'prompt' }, { name: 'Fixing it', source: 'title' }), {
    name: 'Fixing it',
    nameAuto: 'title',
    nameSetAt: undefined,
  });
  assert.equal(autoNameChange({ name: 'Fixing it', nameAuto: 'title' }, { name: 'next prompt', source: 'prompt' }), undefined);
});

test('an unchanged auto name means no write', () => {
  assert.equal(autoNameChange({ name: 'ai', nameAuto: 'title' }, { name: 'ai', source: 'title' }), undefined);
});

test('a cleared rename lets the auto name back in', () => {
  assert.deepEqual(autoNameChange({ nameSetAt: '2026-09-30T10:00:00Z' }, { name: 'ai', source: 'title' }), {
    name: 'ai',
    nameAuto: 'title',
    nameSetAt: undefined,
  });
});

test('a stored auto name does not beat the live title', () => {
  const live = { title: 'newer title', updatedAt: '2026-09-30T10:00:00Z' };
  assert.equal(pickDisplayName({ name: 'stored auto' }, live), 'newer title');
  assert.equal(pickDisplayName({ name: 'stored auto' }, undefined), 'stored auto');
});

test('a Claude-chosen name is never overwritten by a title or prompt auto name', () => {
  assert.equal(autoNameChange({ name: 'b-pw-dedup', nameAuto: 'claude' }, { name: 'Fixing dedup', source: 'title' }), undefined);
});

test('a Claude-chosen name beats the live title', () => {
  const live = { title: 'Fixing dedup', updatedAt: '2026-09-30T10:00:00Z' };
  assert.equal(pickDisplayName({ name: 'b-pw-dedup', nameAuto: 'claude' }, live), 'b-pw-dedup');
});

test('a manual rename still beats a Claude-chosen name', () => {
  assert.equal(autoNameChange({ name: 'mine', nameSetAt: '2026-09-30T10:00:00Z' }, { name: 'ai', source: 'title' }), undefined);
  assert.equal(pickDisplayName({ name: 'mine', nameSetAt: '2026-09-30T10:00:05Z' }, { title: 'x', updatedAt: '2026-09-30T10:00:00Z' }), 'mine');
});

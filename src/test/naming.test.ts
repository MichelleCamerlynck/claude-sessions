import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { newestTitle, pickDisplayName } from '../naming';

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

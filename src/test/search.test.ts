import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';

const { matchesQuery } = require(path.join(__dirname, '..', '..', 'media', 'search.js')) as {
  matchesQuery: (row: { name: string; notes?: string }, query: string) => boolean;
};

test('search matches the name or the notes, ignoring case', () => {
  const row = { name: 'PF barcode shuffle', notes: 'Ask Mark about the Re-dispatch' };
  assert.equal(matchesQuery(row, 'barcode'), true);
  assert.equal(matchesQuery(row, 'RE-DISPATCH'), true);
  assert.equal(matchesQuery(row, 'palletways'), false);
});

test('an empty query matches everything', () => {
  assert.equal(matchesQuery({ name: 'anything' }, '  '), true);
});

test('a query does not match across the name and the notes', () => {
  assert.equal(matchesQuery({ name: 'shuffle', notes: 'barcode' }, 'shuffle barcode'), false);
});

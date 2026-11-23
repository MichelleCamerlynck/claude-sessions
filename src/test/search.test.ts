import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';

const { matchesQuery } = require(path.join(__dirname, '..', '..', 'media', 'search.js')) as {
  matchesQuery: (row: { name: string }, query: string) => boolean;
};

test('search matches the name, ignoring case', () => {
  const row = { name: 'PF barcode shuffle' };
  assert.equal(matchesQuery(row, 'barcode'), true);
  assert.equal(matchesQuery(row, 'SHUFFLE'), true);
  assert.equal(matchesQuery(row, 'palletways'), false);
});

test('an empty query matches everything', () => {
  assert.equal(matchesQuery({ name: 'anything' }, '  '), true);
});

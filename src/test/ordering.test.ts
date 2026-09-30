import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { reorder } from '../ordering';

test('moves an item before another', () => {
  assert.deepEqual(reorder(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c']);
});

test('moves an item down', () => {
  assert.deepEqual(reorder(['a', 'b', 'c', 'd'], 'a', 'd'), ['b', 'c', 'a', 'd']);
});

test('null means the end', () => {
  assert.deepEqual(reorder(['a', 'b', 'c'], 'a', null), ['b', 'c', 'a']);
});

test('an unknown target also means the end', () => {
  assert.deepEqual(reorder(['a', 'b', 'c'], 'a', 'zzz'), ['b', 'c', 'a']);
});

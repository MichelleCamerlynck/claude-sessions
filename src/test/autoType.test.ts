import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferType, typeChange } from '../autoType';

test('an orcha link means an issue', () => {
  assert.equal(inferType('pf-barcodes', 'fix the bug'), 'issue');
});

test('bug words or /ff in the first prompt mean a bug', () => {
  assert.equal(inferType(undefined, 'Sentry keeps raising this Exception'), 'bug');
  assert.equal(inferType(undefined, 'can you look at app_questions_bugs'), 'bug');
  assert.equal(inferType(undefined, 'firefighting today'), 'bug');
  assert.equal(inferType(undefined, '/ff mine'), 'bug');
  assert.equal(inferType(undefined, 'https://qargotms.slack.com/archives/C023CJ9G6LR/p17908067100'), 'bug');
});

test('other first prompts mean misc, and no prompt means no guess yet', () => {
  assert.equal(inferType(undefined, 'prefix the route names'), 'misc');
  assert.equal(inferType(undefined, '/orcha pf-barcodes'), 'misc');
  assert.equal(inferType(undefined, undefined), undefined);
});

test('an untyped session gets an inferred type', () => {
  assert.deepEqual(typeChange({ type: null }, 'fix the importer'), { type: 'bug', typeInferred: true });
  assert.equal(typeChange({ type: null }, undefined), undefined);
});

test('an inferred type upgrades to issue on an orcha link but not otherwise', () => {
  assert.deepEqual(typeChange({ type: 'misc', typeInferred: true, orchaSlug: 'item' }, undefined), { type: 'issue', typeInferred: true });
  assert.equal(typeChange({ type: 'misc', typeInferred: true }, 'fix the bug'), undefined);
});

test('a type set by hand is never overridden', () => {
  assert.equal(typeChange({ type: 'misc', orchaSlug: 'item' }, undefined), undefined);
  assert.equal(typeChange({ type: 'bug', typeInferred: false, orchaSlug: 'item' }, undefined), undefined);
  assert.equal(typeChange({ type: null, typeInferred: false }, 'fix the bug'), undefined);
});

import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';

const { shownName } = require(path.join(__dirname, '..', '..', 'media', 'names.js')) as {
  shownName: (name: string, type: string | null) => string;
};

test('a prefix that matches the type icon is hidden', () => {
  assert.equal(shownName('i-pw-route', 'issue'), 'pw-route');
  assert.equal(shownName('b-hazchem-loc', 'bug'), 'hazchem-loc');
  assert.equal(shownName('m-incident-prep', 'misc'), 'incident-prep');
});

test('a mismatched, pr- or missing prefix stays visible', () => {
  assert.equal(shownName('b-pw-dedup', 'issue'), 'b-pw-dedup');
  assert.equal(shownName('pr-pallex-doc', 'misc'), 'pr-pallex-doc');
  assert.equal(shownName('i-pw-route', null), 'i-pw-route');
  assert.equal(shownName('PF barcode shuffle', 'issue'), 'PF barcode shuffle');
  assert.equal(shownName('i-', 'issue'), 'i-');
});

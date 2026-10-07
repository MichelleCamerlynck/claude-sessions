import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';

interface Row { text: string; reachesEdge: boolean }
interface Link { url: string; segments: { row: number; start: number; end: number }[] }

const { findWebLinks } = require(path.join(__dirname, '..', '..', 'media', 'webLinks.js')) as {
  findWebLinks: (rows: Row[]) => Link[];
};

const row = (text: string, reachesEdge = false): Row => ({ text, reachesEdge });

test('a url broken across rows by Claude is joined into one link', () => {
  const links = findWebLinks([
    row('  see https://claude.ai/code/artifact/fbfe0b50', true),
    row('  -1234-abcd for the doc'),
  ]);
  assert.deepEqual(links, [{
    url: 'https://claude.ai/code/artifact/fbfe0b50-1234-abcd',
    segments: [{ row: 0, start: 6, end: 46 }, { row: 1, start: 2, end: 12 }],
  }]);
});

test('a url ending a short row is not joined with the next row', () => {
  const links = findWebLinks([row('  PR: https://github.com/QargoTMS/backend/pull/16029'), row('  - Context: Optima')]);
  assert.deepEqual(links.map((link) => link.url), ['https://github.com/QargoTMS/backend/pull/16029']);
});

test('closing punctuation is left out unless the url opened it', () => {
  const links = findWebLinks([row('Artifact(open https://claude.ai/artifact/Y7ntr4).'), row('https://en.wikipedia.org/wiki/Foo_(bar)')]);
  assert.deepEqual(links.map((link) => link.url), ['https://claude.ai/artifact/Y7ntr4', 'https://en.wikipedia.org/wiki/Foo_(bar)']);
});

test('a url after a wrapped one on the continuation row is still found', () => {
  const links = findWebLinks([row('https://a.example/one', true), row('/two and https://b.example')]);
  assert.deepEqual(links.map((link) => link.url), ['https://a.example/one/two', 'https://b.example']);
});

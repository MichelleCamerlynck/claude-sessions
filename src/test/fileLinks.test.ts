import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import { test } from 'node:test';
import { parseFileRef, resolveFileRef } from '../fileLinks';

test('parses line and column', () => {
  assert.deepEqual(parseFileRef('src/foo.py:42:7'), { file: 'src/foo.py', line: 42, column: 7 });
});

test('parses a bare path', () => {
  assert.deepEqual(parseFileRef('src/foo.py'), { file: 'src/foo.py', line: undefined, column: undefined });
});

test('drops trailing punctuation from prose', () => {
  assert.deepEqual(parseFileRef('src/foo.py:42),'), { file: 'src/foo.py', line: 42, column: undefined });
});

test('resolves relative paths against the session folder', () => {
  const seen: string[] = [];
  const ref = resolveFileRef('src/foo.py:3', '/work/repo', (candidate) => {
    seen.push(candidate);
    return true;
  });
  assert.deepEqual(ref, { file: '/work/repo/src/foo.py', line: 3, column: undefined });
  assert.deepEqual(seen, ['/work/repo/src/foo.py']);
});

test('expands the home folder', () => {
  const ref = resolveFileRef('~/notes.md', '/work', () => true);
  assert.equal(ref?.file, `${os.homedir()}/notes.md`);
});

test('keeps absolute paths', () => {
  assert.equal(resolveFileRef('/etc/hosts', '/work', () => true)?.file, '/etc/hosts');
});

test('missing files are not links', () => {
  assert.equal(resolveFileRef('src/nope.py', '/work', () => false), undefined);
});

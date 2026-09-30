import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { findOrchaRoots, listOrchaItems, parseOrchaStatus } from '../orcha';

const status = (slug: string, updated: string, current = '- Doing the thing.') => `---
slug: ${slug}
session: ${slug}-session   # the Claude session name
stage: implementing  # intake | design
updated: ${updated}
---

## Current status
${current}
- second line

## Next step
Something.
`;

test('reads front matter without the trailing comments, and the first status line', () => {
  assert.deepEqual(parseOrchaStatus(status('pw-route', '2026-09-30')), {
    slug: 'pw-route',
    stage: 'implementing',
    session: 'pw-route-session',
    updated: '2026-09-30',
    current: 'Doing the thing.',
  });
});

test('lists items newest first and skips the archive', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-orcha-'));
  const item = (folder: string, text: string) => {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    fs.writeFileSync(path.join(root, folder, 'STATUS.md'), text);
  };
  item('2026-09-01-old', status('old', '2026-09-01'));
  item('2026-09-20-new', status('new', '2026-09-20'));
  item('archive/2026-08-01-gone', status('gone', '2026-09-25'));
  fs.mkdirSync(path.join(root, 'not-an-item'));
  assert.deepEqual(listOrchaItems(root).map((entry) => entry.slug), ['new', 'old']);
});

test('finds orcha folders at the repo root and under projects', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-repo-'));
  fs.mkdirSync(path.join(repo, 'projects', 'tms', '.claude', 'orcha.local'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'projects', 'other'), { recursive: true });
  assert.deepEqual(findOrchaRoots(repo), [path.join(repo, 'projects', 'tms', '.claude', 'orcha.local')]);
});

test('a missing root lists nothing', () => {
  assert.deepEqual(listOrchaItems(path.join(os.tmpdir(), 'no-orcha-here')), []);
});

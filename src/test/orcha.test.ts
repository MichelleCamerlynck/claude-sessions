import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  collectOrchaMentions,
  emptyOrchaMentions,
  findOrchaRoots,
  linkedOrchaItem,
  listOrchaItems,
  mentionedOrchaSlug,
  parseOrchaStatus,
  supportsOrchaLink,
} from '../orcha';

const status = (slug: string, updated: string, current = '- Doing the thing.') => `---
slug: ${slug}
session: ${slug}-session   # the Claude session name
stage: implementing  # intake | design
updated: ${updated}
source: https://qargotms.slack.com/archives/C1/p2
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
    source: 'https://qargotms.slack.com/archives/C1/p2',
    current: 'Doing the thing.',
    nextStep: 'Something.',
    next: undefined,
    waitingOn: undefined,
    worktrees: [],
    blockers: [],
    prs: [],
  });
});

test('keeps a # anchor inside a front matter URL', () => {
  const parsed = parseOrchaStatus(`---
slug: pw
source: https://github.com/x/y/pull/1#discussion_r9  # the thread
---
`);
  assert.equal(parsed.source, 'https://github.com/x/y/pull/1#discussion_r9');
});

test('reads the next step, blockers and PRs, joining wrapped lines and skipping template comments', () => {
  const parsed = parseOrchaStatus(`---
slug: pw
---

## Next step
1. **Merge #12** once approved,
   then retarget #13.
2. Later work.

## PRs
<!-- one line per PR; note (draft) / (ready) / (merged) -->
- https://github.com/QargoTMS/backend/pull/12 — the fix (**ready for review** since 07/08)
- https://github.com/QargoTMS/backend/pull/13 — cleanup (draft; after #12)
- https://github.com/QargoTMS/backend/pull/11 (merged)
- https://github.com/QargoTMS/backend/pull/10 no state noted
- #9 mentioned without a link

## Blockers
- ~~Manual repro~~ done 07/08.
- **#12 waiting on a reviewer** since 07/08,
  21 days.
- Waiting on Paul.
`);
  assert.equal(parsed.nextStep, 'Merge #12 once approved, then retarget #13.');
  assert.deepEqual(parsed.blockers, ['#12 waiting on a reviewer since 07/08, 21 days.', 'Waiting on Paul.']);
  assert.deepEqual(parsed.prs, [
    { url: 'https://github.com/QargoTMS/backend/pull/12', state: 'ready', title: 'the fix' },
    { url: 'https://github.com/QargoTMS/backend/pull/13', state: 'draft', title: 'cleanup' },
    { url: 'https://github.com/QargoTMS/backend/pull/11', state: 'merged' },
    { url: 'https://github.com/QargoTMS/backend/pull/10', title: 'no state noted' },
  ]);
});

test('a lone "none" blocker means no blockers, and missing sections are empty', () => {
  assert.deepEqual(parseOrchaStatus('## Blockers\n- none\n').blockers, []);
  assert.deepEqual(parseOrchaStatus('## Blockers\n- None yet.\n').blockers, []);
  assert.deepEqual(parseOrchaStatus('## Blockers\n- none open (all verified 2026-09-01)\n').blockers, []);
  assert.deepEqual(parseOrchaStatus('## Blockers\n- Nonetheless waiting on Paul\n').blockers, ['Nonetheless waiting on Paul']);
  assert.deepEqual(parseOrchaStatus('## PRs\n## Blockers\n- none\n').prs, []);
  const bare = parseOrchaStatus('just text');
  assert.equal(bare.nextStep, undefined);
  assert.deepEqual(bare.blockers, []);
  assert.deepEqual(bare.prs, []);
});

test('drops resolved blockers whatever glyph or emphasis precedes them, keeps open ones', () => {
  const parsed = parseOrchaStatus(`## Blockers
- ✅ Repro done
- **~~Old~~** gone
- ✅ **RESOLVED** by Paul
- **CLOSED** 07/08
- RESOLVED earlier
- ⏳ Waiting on Paul
- ⚠️ **Flaky CI**
- Closed beta access pending
- **✅ Repro** done
`);
  assert.deepEqual(parsed.blockers, ['⏳ Waiting on Paul', '⚠️ Flaky CI', 'Closed beta access pending']);
});

test('prefers a parenthesised PR state over a bare state word', () => {
  const parsed = parseOrchaStatus(`## PRs
- https://github.com/QargoTMS/backend/pull/1 — ready to rebase after #2 (draft)
- https://github.com/QargoTMS/backend/pull/2 — draft notes, (**merged** 07/08)
- https://github.com/QargoTMS/backend/pull/3 — merged upstream cherry-pick
`);
  assert.deepEqual(parsed.prs, [
    { url: 'https://github.com/QargoTMS/backend/pull/1', state: 'draft', title: 'ready to rebase after #2' },
    { url: 'https://github.com/QargoTMS/backend/pull/2', state: 'merged', title: 'draft notes' },
    { url: 'https://github.com/QargoTMS/backend/pull/3', state: 'merged', title: 'merged upstream cherry-pick' },
  ]);
});

test('links a session to its item by orcha slug, then session name, then slug', () => {
  const items = [
    { slug: 'pw-route', session: 'pw route' },
    { slug: 'optima', session: undefined },
  ];
  assert.equal(linkedOrchaItem(items, 'optima', 'pw route')?.slug, 'optima');
  assert.equal(linkedOrchaItem(items, 'archived-slug', 'pw route')?.slug, 'pw-route');
  assert.equal(linkedOrchaItem(items, undefined, 'pw route')?.slug, 'pw-route');
  assert.equal(linkedOrchaItem(items, undefined, 'optima')?.slug, 'optima');
  assert.equal(linkedOrchaItem(items, undefined, 'something else'), undefined);
  assert.equal(linkedOrchaItem(items, undefined, undefined), undefined);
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

const orchaItems = [
  { slug: 'optima-migration', folder: '/orcha.local/2026-09-20-optima-migration' },
  { slug: 'pw-ids', folder: '/orcha.local/2026-09-14-pw-ids' },
];

const userLine = (content: unknown) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
const orchaCommand = (args: string) =>
  userLine(`<command-message>orcha</command-message>\n<command-name>/orcha</command-name>\n<command-args>${args}</command-args>`);
const assistantLine = (content: unknown) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } });
const mentioning = (folder: string, times: number) =>
  assistantLine(Array(times).fill({ type: 'tool_use', name: 'Read', input: { file_path: `/repo/.claude/orcha.local/${folder}/STATUS.md` } }));
const listing = (folder: string) => `.claude/orcha.local/${folder}/STATUS.md\n.claude/orcha.local/${folder}/plan.md`;

const slugFrom = (lines: string[]) => {
  const mentions = emptyOrchaMentions();
  for (const line of lines) collectOrchaMentions(line, mentions);
  return mentionedOrchaSlug(mentions, orchaItems);
};

test('links a transcript to the last /orcha invocation of a known item', () => {
  assert.deepEqual(slugFrom([orchaCommand('pw-ids'), orchaCommand('optima-migration\n\nplease resume'), orchaCommand('unknown-item')]), {
    slug: 'optima-migration',
    source: 'command',
  });
  assert.deepEqual(slugFrom([orchaCommand('pw-ids'), mentioning('2026-09-20-optima-migration', 50)]), { slug: 'pw-ids', source: 'command' });
});

test('reads the slug from an /orcha invocation given the item folder path', () => {
  assert.deepEqual(slugFrom([orchaCommand('/Users/me/repo/.claude/orcha.local/2026-09-14-pw-ids/ continue the review')]), {
    slug: 'pw-ids',
    source: 'command',
  });
  assert.deepEqual(slugFrom([orchaCommand('.claude/orcha.local/2026-09-20-optima-migration')]), { slug: 'optima-migration', source: 'command' });
});

test('reads the slug from an /orcha invocation given a file inside the item folder', () => {
  assert.deepEqual(slugFrom([orchaCommand('.claude/orcha.local/2026-09-14-pw-ids/STATUS.md')]), { slug: 'pw-ids', source: 'command' });
});

test('matches an /orcha invocation by folder name when the front-matter slug differs', () => {
  const items = [{ slug: 'om', folder: '/orcha.local/2026-09-20-optima-migration' }];
  const mentions = emptyOrchaMentions();
  collectOrchaMentions(orchaCommand('optima-migration'), mentions);
  assert.deepEqual(mentionedOrchaSlug(mentions, items), { slug: 'om', source: 'command' });
});

test('ignores /orcha text that only appears inside tool output', () => {
  assert.equal(slugFrom([userLine([{ type: 'tool_result', content: '<command-name>/orcha</command-name><command-args>pw-ids</command-args>' }])]), undefined);
});

test('falls back to the item folder the transcript clearly keeps referencing', () => {
  assert.deepEqual(slugFrom([mentioning('2026-09-14-pw-ids', 30), mentioning('2026-09-20-optima-migration', 2)]), { slug: 'pw-ids', source: 'folder' });
});

test('does not link when folder references are few or ambiguous', () => {
  assert.equal(slugFrom([mentioning('2026-09-14-pw-ids', 2)]), undefined);
  assert.equal(slugFrom([mentioning('2026-09-14-pw-ids', 10), mentioning('2026-09-20-optima-migration', 6)]), undefined);
  assert.equal(slugFrom([mentioning('2026-08-01-archived-item', 30), mentioning('2026-09-14-pw-ids', 3)]), undefined);
});

test('counts folder mentions only in the conversation, not in request metadata or tool output', () => {
  const folder = '2026-09-14-pw-ids';
  const apiRequest = JSON.stringify({ type: 'api-request', params: { system: [{ type: 'text', text: listing(folder) }] } });
  const toolOutput = userLine([{ type: 'tool_result', content: listing(folder) }]);
  const injected = JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: listing(folder) }] } });
  assert.equal(slugFrom(Array(20).fill([apiRequest, toolOutput, injected]).flat()), undefined);
  assert.deepEqual(slugFrom([userLine(`look at orcha.local/${folder}`), assistantLine([{ type: 'text', text: `reading orcha.local/${folder}/plan.md` }]), mentioning(folder, 1)]), {
    slug: 'pw-ids',
    source: 'folder',
  });
});

test('a link is supported by an /orcha command or enough folder mentions of its item', () => {
  const mentions = (lines: string[]) => {
    const collected = emptyOrchaMentions();
    for (const line of lines) collectOrchaMentions(line, collected);
    return collected;
  };
  assert.equal(supportsOrchaLink(mentions([orchaCommand('pw-ids')]), 'pw-ids', orchaItems), true);
  assert.equal(supportsOrchaLink(mentions([mentioning('2026-09-14-pw-ids', 3)]), 'pw-ids', orchaItems), true);
  assert.equal(supportsOrchaLink(mentions([mentioning('2026-09-14-pw-ids', 2), mentioning('2026-09-20-optima-migration', 30)]), 'pw-ids', orchaItems), false);
});

const orchaSkill = (args: string, extra: object = {}) =>
  JSON.stringify({ type: 'assistant', ...extra, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'orcha', args } }] } });

test('an assistant orcha Skill call without a slug links to the first item folder mentioned after it', () => {
  assert.deepEqual(slugFrom([orchaSkill('start tracked work for https://notion.so/x'), mentioning('2026-09-14-pw-ids', 1), mentioning('2026-09-20-optima-migration', 1)]), {
    slug: 'pw-ids',
    source: 'command',
  });
});

test('an assistant orcha Skill call whose args start with a known slug links to it', () => {
  assert.deepEqual(slugFrom([orchaSkill('optima-migration resume the review'), mentioning('2026-09-14-pw-ids', 1)]), { slug: 'optima-migration', source: 'command' });
});

test('a folder mentioned before the orcha Skill call is not taken as its item', () => {
  assert.equal(slugFrom([mentioning('2026-09-14-pw-ids', 1), orchaSkill('start tracked work')]), undefined);
});

test('ignores an orcha Skill call from a sidechain', () => {
  assert.equal(slugFrom([orchaSkill('start tracked work', { isSidechain: true }), mentioning('2026-09-14-pw-ids', 1)]), undefined);
});

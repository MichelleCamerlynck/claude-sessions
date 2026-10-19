import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { containsInterrupt, firstExchange, firstTaskPrompt, firstUrl, hasConversation, lastConversationAt, lastCustomTitle, promptLinks, readRange, recentTranscripts, recentTurns, summarizeTranscript, transcriptView } from '../transcripts';

const lines = (...entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';

test('a custom title beats the AI title and the last prompt', () => {
  const text = lines(
    { type: 'last-prompt', lastPrompt: 'fix the thing' },
    { type: 'ai-title', aiTitle: 'Fixing the thing' },
    { type: 'custom-title', customTitle: 'pw-route' },
    { type: 'user', cwd: '/work/repo' },
  );
  assert.deepEqual(summarizeTranscript(text), { title: 'pw-route', cwd: '/work/repo' });
});

test('falls back to the last prompt, whitespace collapsed', () => {
  assert.equal(summarizeTranscript(lines({ type: 'last-prompt', lastPrompt: 'look  at\nthis' })).title, 'look at this');
});

test('a partial first line from a tail read is ignored', () => {
  const text = 'tle":"cut off"}\n' + lines({ type: 'ai-title', aiTitle: 'Whole' });
  assert.equal(summarizeTranscript(text).title, 'Whole');
});

test('lastCustomTitle finds the newest rename only', () => {
  const text = lines({ type: 'custom-title', customTitle: 'one' }, { type: 'user' }, { type: 'custom-title', customTitle: 'two' });
  assert.equal(lastCustomTitle(text), 'two');
  assert.equal(lastCustomTitle(lines({ type: 'ai-title', aiTitle: 'x' })), undefined);
});

test('readRange reads exactly the bytes asked for', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-range-')), 'f.txt');
  fs.writeFileSync(file, 'hello world');
  assert.equal(readRange(file, 6, 11), 'world');
  assert.equal(readRange(file, 5, 5), '');
});

test('recentTranscripts lists sessions newest first with their summaries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-projects-'));
  fs.mkdirSync(path.join(dir, '-work-repo'));
  fs.mkdirSync(path.join(dir, '-work-repo', 'old-id'));
  const older = path.join(dir, '-work-repo', 'old-id.jsonl');
  const newer = path.join(dir, '-work-repo', 'new-id.jsonl');
  fs.writeFileSync(older, lines({ type: 'ai-title', aiTitle: 'Older', cwd: '/work/repo' }));
  fs.writeFileSync(newer, lines({ type: 'ai-title', aiTitle: 'Newer', cwd: '/work/repo' }));
  fs.utimesSync(older, new Date('2026-09-01'), new Date('2026-09-01'));
  const found = recentTranscripts(10, dir);
  assert.deepEqual(found.map((item) => [item.id, item.title, item.cwd]), [
    ['new-id', 'Newer', '/work/repo'],
    ['old-id', 'Older', '/work/repo'],
  ]);
  assert.equal(recentTranscripts(1, dir).length, 1);
});

test('a missing projects folder means no sessions', () => {
  assert.deepEqual(recentTranscripts(10, path.join(os.tmpdir(), 'does-not-exist-claude-sessions')), []);
});

test('detects an interrupt entry, with or without a tool', () => {
  const interrupt = (text: string) => lines({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  assert.equal(containsInterrupt(interrupt('[Request interrupted by user]')), true);
  assert.equal(containsInterrupt(interrupt('[Request interrupted by user for tool use]')), true);
});

test('a prompt that merely mentions an interrupt is not one', () => {
  const quoted = lines({ type: 'user', message: { role: 'user', content: 'why does [Request interrupted by user] show up?' } });
  const assistant = lines({ type: 'assistant', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
  assert.equal(containsInterrupt(quoted), false);
  assert.equal(containsInterrupt(assistant), false);
});

const answer = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

test('firstExchange skips meta entries and reminders and reads slash commands with their args', () => {
  const text = lines(
    { type: 'user', isMeta: true, message: { content: 'meta' } },
    { type: 'user', message: { content: '<system-reminder>\nnamed</system-reminder>' } },
    { type: 'user', message: { content: '<command-message>orcha</command-message>\n<command-name>/orcha</command-name>\n<command-args>x</command-args>' } },
    answer('Starting.'),
    { type: 'user', message: { content: 'second prompt' } },
  );
  assert.deepEqual(firstExchange(text), { prompt: '/orcha x', reply: 'Starting.' });
});

test('firstExchange joins the text of the first turn, skipping tool use, sidechains and later turns', () => {
  const text = lines(
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'user', message: { content: [{ type: 'text', text: 'fix the importer' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    answer('Found it.'),
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent' }] } },
    answer('Fixed.'),
    { type: 'user', message: { content: 'thanks' } },
    answer('later'),
  );
  assert.deepEqual(firstExchange(text), { prompt: 'fix the importer', reply: 'Found it.\n\nFixed.' });
});

test('firstExchange is undefined until a prompt has an assistant reply', () => {
  assert.equal(firstExchange(lines({ type: 'ai-title', aiTitle: 'x' })), undefined);
  assert.equal(firstExchange(lines({ type: 'user', message: { content: 'hi' } })), undefined);
});

test('local commands without a reply do not count as the first exchange', () => {
  const text = lines(
    { type: 'user', message: { content: '<command-name>/clear</command-name>\n<command-args></command-args>' } },
    { type: 'user', message: { content: '<local-command-stdout></local-command-stdout>' } },
    { type: 'user', message: { content: '<command-name>/model</command-name>\n<command-args>opus</command-args>' } },
    { type: 'user', message: { content: '<local-command-stdout>Set model to opus</local-command-stdout>' } },
    { type: 'user', message: { content: 'fix the importer' } },
    answer('On it.'),
  );
  assert.deepEqual(firstExchange(text), { prompt: 'fix the importer', reply: 'On it.' });
});

test('an interrupted first prompt is skipped for the first answered one', () => {
  const text = lines(
    { type: 'user', message: { content: 'refactor everything' } },
    { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
    { type: 'user', message: { content: 'fix the importer' } },
    answer('On it.'),
  );
  assert.deepEqual(firstExchange(text), { prompt: 'fix the importer', reply: 'On it.' });
});

test('firstTaskPrompt skips built-in local commands but keeps other slash commands', () => {
  const text = lines(
    { type: 'user', message: { content: '<command-name>/clear</command-name>\n<command-args></command-args>' } },
    { type: 'user', message: { content: '<command-name>/model</command-name>\n<command-args>opus</command-args>' } },
    { type: 'user', message: { content: '<local-command-stdout>Set model to opus</local-command-stdout>' } },
    { type: 'user', message: { content: '<command-name>/ff</command-name>\n<command-args>mine</command-args>' } },
    { type: 'user', message: { content: 'second prompt' } },
  );
  assert.equal(firstTaskPrompt(text), '/ff mine');
});

test('a prompt opening with pasted content is a prompt, a reminder-only entry is not', () => {
  const pasted = '\n\n<pasted_content id="ae0b">\nx = 1\n</pasted_content id="ae0b">\n\nwhy does this fail?';
  const text = lines(
    { type: 'user', message: { content: '<system-reminder>\nnamed</system-reminder>' } },
    { type: 'user', message: { content: pasted } },
    answer('Because.'),
  );
  assert.equal(firstTaskPrompt(text), pasted.trim());
  assert.deepEqual(firstExchange(text), { prompt: pasted.trim(), reply: 'Because.' });
  assert.equal(firstTaskPrompt(lines({ type: 'user', message: { content: '<system-reminder>x</system-reminder>' } })), undefined);
});

test('firstTaskPrompt needs no reply', () => {
  assert.equal(firstTaskPrompt(lines({ type: 'user', message: { content: [{ type: 'text', text: 'fix the importer' }] } })), 'fix the importer');
  assert.equal(firstTaskPrompt(lines({ type: 'user', message: { content: '<command-name>/rename</command-name>\n<command-args>x</command-args>' } })), undefined);
});

test('firstUrl takes the first http(s) link in the prompt', () => {
  assert.equal(
    firstUrl('help debug this https://qargotms.slack.com/archives/C023CJ9G6LR/p1785424150074009 and https://github.com/x/y/pull/1'),
    'https://qargotms.slack.com/archives/C023CJ9G6LR/p1785424150074009',
  );
  assert.equal(firstUrl('see http://example.com/a?b=1#c'), 'http://example.com/a?b=1#c');
});

test('firstUrl drops trailing punctuation and wrapping brackets', () => {
  assert.equal(firstUrl('look at https://github.com/x/y/pull/1.'), 'https://github.com/x/y/pull/1');
  assert.equal(firstUrl('(https://www.notion.so/qargo/abc), then'), 'https://www.notion.so/qargo/abc');
  assert.equal(firstUrl('<https://qargotms.slack.com/archives/C1/p2|thread>'), 'https://qargotms.slack.com/archives/C1/p2');
  assert.equal(firstUrl('[PR](https://github.com/x/y/pull/2)'), 'https://github.com/x/y/pull/2');
  assert.equal(firstUrl('**https://x.com/a**'), 'https://x.com/a');
});

test('firstUrl finds nothing without a link', () => {
  assert.equal(firstUrl('/orcha pw-route'), undefined);
  assert.equal(firstUrl('ftp://host/file'), undefined);
  assert.equal(firstUrl(undefined), undefined);
});

test('recentTurns keeps the last task prompts and the last assistant text', () => {
  const user = (content: string) => ({ type: 'user', message: { content } });
  const said = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const text = lines(
    user('one'),
    said('first reply'),
    user('two'),
    user('<command-name>/clear</command-name>'),
    user('three'),
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent' }] } },
    user('four'),
    said('last reply'),
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } },
  );
  assert.deepEqual(recentTurns(text, 3), { prompts: ['two', 'three', 'four'], reply: 'last reply' });
});

test('transcriptView lists prompts, replies and one line per tool call, in order', () => {
  const text = lines(
    { type: 'user', message: { content: 'fix the bug' } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'hmm' },
          { type: 'text', text: 'Looking.' },
          { type: 'tool_use', name: 'Bash', input: { command: 'ls -la', description: 'List  files\nhere' } },
        ],
      },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'out' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/src/a.ts' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos: [] } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed.' }] } },
  );
  assert.deepEqual(transcriptView(text, false, 300), {
    messages: [
      { kind: 'user', text: 'fix the bug' },
      { kind: 'assistant', text: 'Looking.' },
      { kind: 'tool', text: 'Bash: List files here' },
      { kind: 'tool', text: 'Read: /src/a.ts' },
      { kind: 'tool', text: 'TodoWrite' },
      { kind: 'assistant', text: 'Fixed.' },
    ],
    omitted: false,
  });
});

test('transcriptView skips sidechains, meta entries, reminders and local commands', () => {
  const text = lines(
    { type: 'user', isMeta: true, message: { content: 'Caveat: local commands' } },
    { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', message: { content: '<local-command-stdout>cleared</local-command-stdout>' } },
    { type: 'user', message: { content: '<system-reminder>x</system-reminder>' } },
    { type: 'user', message: { content: '<command-name>/orcha</command-name><command-args>pw-route</command-args>' } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent' }] } },
    { type: 'user', isSidechain: true, message: { content: 'subagent prompt' } },
  );
  assert.deepEqual(transcriptView(text, false, 300).messages, [{ kind: 'user', text: '/orcha pw-route' }]);
});

test('transcriptView keeps the newest messages and flags what was left out', () => {
  const text = lines(...['one', 'two', 'three'].map((content) => ({ type: 'user', message: { content } })));
  assert.deepEqual(transcriptView(text, false, 2), {
    messages: [
      { kind: 'user', text: 'two' },
      { kind: 'user', text: 'three' },
    ],
    omitted: true,
  });
  assert.equal(transcriptView(text, false, 3).omitted, false);
  assert.equal(transcriptView('tial line"}\n' + text, true, 3).omitted, true);
});

test('transcriptView clips long tool lines', () => {
  const text = lines({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x'.repeat(500) } }] } });
  assert.equal(transcriptView(text, false, 300).messages[0].text.length, 161);
});

test('promptLinks collects every distinct link from task prompts, in order', () => {
  const user = (content: unknown) => ({ type: 'user', message: { content } });
  const text = lines(
    user('see https://qargotms.slack.com/archives/C1/p2 and https://github.com/x/y/pull/1.'),
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'https://tool.example.com/a' }] } },
    user('<system-reminder>https://reminder.example.com</system-reminder>'),
    user('<local-command-stdout>https://local.example.com</local-command-stdout>'),
    { type: 'user', isSidechain: true, message: { content: 'https://sidechain.example.com' } },
    user('<command-name>/model</command-name>\n<command-args>https://model.example.com</command-args>'),
    answer('https://assistant.example.com'),
    user([{ type: 'text', text: 'again https://github.com/x/y/pull/1, then (https://www.notion.so/qargo/abc)' }]),
    user('<command-name>/review-pr</command-name>\n<command-args>https://github.com/x/y/pull/2</command-args>'),
  );
  assert.deepEqual(promptLinks(text), [
    'https://qargotms.slack.com/archives/C1/p2',
    'https://github.com/x/y/pull/1',
    'https://www.notion.so/qargo/abc',
    'https://github.com/x/y/pull/2',
  ]);
});

test('promptLinks stops at the cap and ignores bare schemes', () => {
  const many = Array.from({ length: 30 }, (_, index) => `https://example.com/${index}`).join(' ');
  const found = promptLinks(lines({ type: 'user', message: { content: `${many} https://.` } }));
  assert.equal(found.length, 20);
  assert.equal(found[0], 'https://example.com/0');
  assert.equal(found[19], 'https://example.com/19');
  assert.deepEqual(promptLinks(lines({ type: 'user', message: { content: 'just https://.' } })), []);
});

test('an assistant line counts as a conversation', () => {
  assert.equal(hasConversation(lines({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } })), true);
});

test('meta and local-command lines alone are not a conversation', () => {
  const text = lines(
    { type: 'user', isMeta: true, message: { content: 'caveat' } },
    { type: 'user', message: { content: '<local-command-stdout>ok</local-command-stdout>' } },
  );
  assert.equal(hasConversation(text), false);
});

test('an image-only user prompt counts as a conversation', () => {
  const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }];
  assert.equal(hasConversation(lines({ type: 'user', message: { content } })), true);
});

test('a user prompt starting with < still counts as a conversation', () => {
  assert.equal(hasConversation(lines({ type: 'user', message: { content: '<div>why is this broken</div>' } })), true);
});

test('lastConversationAt ignores bookkeeping lines written on resume or exit', () => {
  const text = lines(
    { type: 'user', timestamp: '2026-10-01T10:00:00.000Z', message: { content: 'go' } },
    { type: 'assistant', timestamp: '2026-10-01T11:51:20.000Z', message: { content: [] } },
    { type: 'user', isMeta: true, timestamp: '2026-10-05T06:32:36.000Z' },
    { type: 'system', timestamp: '2026-10-05T06:32:36.000Z' },
    { type: 'last-prompt', lastPrompt: 'go' },
    { type: 'cost-state' },
  );
  assert.equal(lastConversationAt(text), Date.parse('2026-10-01T11:51:20.000Z'));
  assert.equal(lastConversationAt(lines({ type: 'cost-state' })), undefined);
});

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { containsInterrupt, firstExchange, firstTaskPrompt, lastCustomTitle, readRange, recentTranscripts, summarizeTranscript } from '../transcripts';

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

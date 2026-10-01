import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { containsInterrupt, firstPrompt, lastCustomTitle, readRange, recentTranscripts, summarizeTranscript } from '../transcripts';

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

test('firstPrompt skips meta entries and reminders and reads slash commands with their args', () => {
  const text = lines(
    { type: 'user', isMeta: true, message: { content: 'meta' } },
    { type: 'user', message: { content: '<system-reminder>\nnamed</system-reminder>' } },
    { type: 'user', message: { content: '<command-message>ff</command-message>\n<command-name>/ff</command-name>\n<command-args>mine</command-args>' } },
    { type: 'user', message: { content: 'second prompt' } },
  );
  assert.equal(firstPrompt(text), '/ff mine');
});

test('firstPrompt reads text parts and ignores tool results', () => {
  const text = lines(
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'user', message: { content: [{ type: 'text', text: 'fix the importer' }] } },
  );
  assert.equal(firstPrompt(text), 'fix the importer');
  assert.equal(firstPrompt(lines({ type: 'ai-title', aiTitle: 'x' })), undefined);
});

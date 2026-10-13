import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSummaryPrompt, parseSummaryReply, settledSinceLastPoll, SUMMARY_INTERVAL_MS, summaryDecision } from '../summarizer';

const now = Date.parse('2026-10-02T12:00:00Z');
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const base = { file: '/t/a.jsonl', size: 2000, summaryTranscript: '/t/a.jsonl', summarySize: 1000 };

test('a grown transcript past the throttle is summarised', () => {
  assert.equal(summaryDecision({ ...base, lastAttemptAt: minutesAgo(11) }, now), 'run');
  assert.equal(summaryDecision({ file: '/t/a.jsonl', size: 10 }, now), 'run');
});

test('a grown transcript inside ten minutes waits', () => {
  assert.equal(summaryDecision({ ...base, lastAttemptAt: minutesAgo(9) }, now), 'wait');
  assert.equal(summaryDecision({ ...base, lastAttemptAt: new Date(now - SUMMARY_INTERVAL_MS).toISOString() }, now), 'run');
});

test('an unchanged or empty transcript is skipped', () => {
  assert.equal(summaryDecision({ ...base, size: 1000, lastAttemptAt: minutesAgo(60) }, now), 'skip');
  assert.equal(summaryDecision({ file: '/t/a.jsonl', size: 0 }, now), 'skip');
});

test('a new transcript file counts as grown even when smaller', () => {
  assert.equal(summaryDecision({ ...base, file: '/t/b.jsonl', size: 300 }, now), 'run');
});

test('the summary prompt keeps the start of prompts and the end of the reply, capped near 10 KB', () => {
  const prompt = buildSummaryPrompt({ prompts: ['A'.repeat(5000), 'B'.repeat(5000), 'C'.repeat(5000)], reply: `${'x'.repeat(9000)}THE END` });
  assert.ok(prompt.length < 12_000);
  assert.ok(prompt.includes('THE END'));
  assert.ok(!prompt.includes('A'.repeat(2001)));
  assert.ok(prompt.includes('C'.repeat(2000)));
});

test('the summary prompt omits the reply tag without a reply', () => {
  assert.ok(!buildSummaryPrompt({ prompts: ['fix it'] }).includes('<last_reply>'));
});

test('the reply parses to its first line, without labels or quotes', () => {
  assert.equal(parseSummaryReply('\n"PF barcode shuffle: fix pushed, waiting on review."\nmore'), 'PF barcode shuffle: fix pushed, waiting on review.');
  assert.equal(parseSummaryReply('Summary: Hazchem bug: writing fix'), 'Hazchem bug: writing fix');
  assert.equal(parseSummaryReply('  \n '), undefined);
  assert.equal(parseSummaryReply('y'.repeat(300))?.length, 121);
});

test('a turn that just finished is due a summary', () => {
  assert.equal(settledSinceLastPoll(true, 'working', 'done'), true);
  assert.equal(settledSinceLastPoll(true, 'background', 'idle'), true);
  assert.equal(settledSinceLastPoll(true, 'blocked', 'done'), true);
  assert.equal(settledSinceLastPoll(true, 'interrupted', 'idle'), true);
});

test('a session first seen already settled is due a summary', () => {
  assert.equal(settledSinceLastPoll(false, undefined, 'done'), true);
  assert.equal(settledSinceLastPoll(false, undefined, 'idle'), true);
});

test('a session that stays settled or is still busy is not due', () => {
  assert.equal(settledSinceLastPoll(true, 'done', 'done'), false);
  assert.equal(settledSinceLastPoll(true, 'done', 'idle'), false);
  assert.equal(settledSinceLastPoll(true, 'idle', 'working'), false);
  assert.equal(settledSinceLastPoll(false, undefined, 'working'), false);
});

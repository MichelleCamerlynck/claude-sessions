import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { briefIsCurrent, buildBriefPrompt, parseBriefReply, shouldBrief } from '../brief';

const now = Date.parse('2026-10-19T09:00:00Z');
const hoursAgo = (hours: number) => now - hours * 3600_000;

test('a session idle past the threshold is briefed', () => {
  assert.equal(shouldBrief({ status: 'active', lastActivityAt: hoursAgo(5) }, now, 4), true);
  assert.equal(shouldBrief({ status: 'hold', lastActivityAt: hoursAgo(24 * 6) }, now, 4), true);
});

test('a recently active, done or empty session is not briefed', () => {
  assert.equal(shouldBrief({ status: 'active', lastActivityAt: hoursAgo(3) }, now, 4), false);
  assert.equal(shouldBrief({ status: 'active', lastActivityAt: hoursAgo(4) }, now, 4), false);
  assert.equal(shouldBrief({ status: 'done', lastActivityAt: hoursAgo(48) }, now, 4), false);
  assert.equal(shouldBrief({ status: 'active' }, now, 4), false);
});

test('a dismissed brief stays dismissed until the session moves on', () => {
  const dismissed = new Date(hoursAgo(1)).toISOString();
  assert.equal(shouldBrief({ status: 'active', lastActivityAt: hoursAgo(10), briefDismissedAt: dismissed }, now, 4), false);
  assert.equal(shouldBrief({ status: 'active', lastActivityAt: hoursAgo(5), briefDismissedAt: new Date(hoursAgo(6)).toISOString() }, now, 4), true);
});

test('a cached brief is reused until the conversation moves on or the transcript changes', () => {
  const activityAt = hoursAgo(5);
  const cache = { brief: 'About: x', briefTranscript: '/t/a.jsonl', briefActivityAt: new Date(activityAt).toISOString() };
  assert.equal(briefIsCurrent(cache, '/t/a.jsonl', activityAt), true);
  assert.equal(briefIsCurrent(cache, '/t/a.jsonl', activityAt + 1000), false);
  assert.equal(briefIsCurrent(cache, '/t/b.jsonl', activityAt), false);
  assert.equal(briefIsCurrent({}, '/t/a.jsonl', activityAt), false);
});

test('the brief prompt carries the opening ask, the latest prompts and the end of the reply, capped', () => {
  const prompt = buildBriefPrompt({
    opening: 'O'.repeat(5000),
    prompts: Array.from({ length: 8 }, (_, index) => String(index).repeat(5000)),
    reply: `${'x'.repeat(9000)}THE END`,
  });
  assert.ok(prompt.length < 16_000);
  assert.ok(prompt.includes('<opening_prompt>'));
  assert.ok(prompt.includes('THE END'));
  assert.ok(!prompt.includes('7'.repeat(801)));
});

test('the brief prompt skips the opening tag when it is already among the latest prompts', () => {
  assert.ok(!buildBriefPrompt({ opening: 'fix it', prompts: ['fix it'] }).includes('<opening_prompt>'));
});

test('the reply parses to at most four clean lines', () => {
  const reply = "Here's the brief:\n\n- **About:** PF barcode shuffle\n* Done: fix pushed\nStopped: waiting on review\nNext: answer Jan\nextra";
  assert.equal(parseBriefReply(reply), 'About: PF barcode shuffle\nDone: fix pushed\nStopped: waiting on review\nNext: answer Jan');
  assert.equal(parseBriefReply(' \n '), undefined);
});

test('a reply with a preamble line keeps only the labelled lines', () => {
  assert.equal(parseBriefReply('Sure, here you go\nAbout: a\nDone: b\nStopped: c\nNext: d'), 'About: a\nDone: b\nStopped: c\nNext: d');
});

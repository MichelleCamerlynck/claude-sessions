import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildGapFillPrompt,
  explicitOrchaSlug,
  gapFillStart,
  orchaTopic,
  orchaTopicLinkStale,
  parseGapFillReply,
  suggestTopic,
  Topic,
  topicDetailStale,
  TopicSummary,
} from '../topics';

const topic = (id: string, name: string, links: string[] = [], orchaSlug?: string): TopicSummary => ({ id, name, days: [], links, entryCount: 0, orchaSlug });
const topics = [
  topic('t1', 'Palletforce barcode shuffle', ['https://github.com/QargoTMS/backend/pull/1']),
  topic('t2', 'Hazchem location bug', [], '2026-10-01-hazchem'),
  topic('t3', 'Optima signatures', ['https://qargo.slack.com/archives/C1/p1']),
];

test('a session sharing a captured link with a topic is suggested that topic', () => {
  assert.equal(suggestTopic({ name: 'Something else', links: ['https://github.com/QargoTMS/backend/pull/1'] }, topics)?.id, 't1');
});

test('a session named like a topic is suggested it, ignoring case and punctuation', () => {
  assert.equal(suggestTopic({ name: 'hazchem location bug', links: [] }, topics)?.id, 't2');
  assert.equal(suggestTopic({ name: 'Hazchem: location bug!', links: [] }, topics)?.id, 't2');
});

test('a partial name or a near link is not a match', () => {
  assert.equal(suggestTopic({ name: 'Hazchem location', links: [] }, topics), undefined);
  assert.equal(suggestTopic({ name: 'Hazchem location bug fix', links: [] }, topics), undefined);
  assert.equal(suggestTopic({ links: ['https://github.com/QargoTMS/backend/pull/12'] }, topics), undefined);
  assert.equal(suggestTopic({ name: '', links: [] }, topics), undefined);
});

test('an ambiguous match suggests nothing', () => {
  const twins = [topic('a', 'Same name'), topic('b', 'same name')];
  assert.equal(suggestTopic({ name: 'Same name', links: [] }, twins), undefined);
  const shared = [topic('a', 'One', ['https://x.test/1']), topic('b', 'Two', ['https://x.test/1'])];
  assert.equal(suggestTopic({ name: 'Two', links: ['https://x.test/1'] }, shared)?.id, 'b');
});

test('an orcha session joins only the topic carrying exactly its slug', () => {
  assert.equal(orchaTopic('2026-10-01-hazchem', topics)?.id, 't2');
  assert.equal(orchaTopic('2026-10-01-hazchem-2', topics), undefined);
  assert.equal(orchaTopic(undefined, topics), undefined);
});

test('a well-formed milestone array is parsed, fenced or not', () => {
  const reply = '[{"kind":"pr","text":"Draft PR opened","link":"https://github.com/QargoTMS/backend/pull/9"},{"kind":"waiting","text":"Waiting on Pavlos for review"}]';
  assert.deepEqual(parseGapFillReply(reply), [
    { kind: 'pr', text: 'Draft PR opened', link: 'https://github.com/QargoTMS/backend/pull/9' },
    { kind: 'waiting', text: 'Waiting on Pavlos for review' },
  ]);
  assert.equal(parseGapFillReply(`\`\`\`json\n${reply}\n\`\`\``)?.length, 2);
  assert.deepEqual(parseGapFillReply('[]'), []);
});

test('any malformed milestone rejects the whole reply', () => {
  assert.equal(parseGapFillReply('Here you go: []'), undefined);
  assert.equal(parseGapFillReply('{"kind":"pr","text":"x"}'), undefined);
  assert.equal(parseGapFillReply('[{"kind":"milestone","text":"x"}]'), undefined);
  assert.equal(parseGapFillReply('[{"kind":"pr","text":""}]'), undefined);
  assert.equal(parseGapFillReply('[{"kind":"pr","text":"two\\nlines"}]'), undefined);
  assert.equal(parseGapFillReply('[{"kind":"pr","text":"ok","link":"javascript:alert(1)"}]'), undefined);
  assert.equal(parseGapFillReply('[{"kind":"pr","text":"ok"}, "note"]'), undefined);
  assert.equal(parseGapFillReply(JSON.stringify(Array.from({ length: 6 }, () => ({ kind: 'note', text: 'x' })))), undefined);
});

test('the gap-fill prompt carries the existing entries and the newest turns, capped', () => {
  const prompt = buildGapFillPrompt(
    'Optima signatures',
    [{ at: '2026-10-18T10:00:00Z', kind: 'scoped', text: 'Scoped: route signature metadata' }],
    [
      { kind: 'user', text: 'OLD'.repeat(10_000) },
      ...Array.from({ length: 20 }, (_, index) => ({ kind: 'assistant' as const, text: `${index}`.repeat(1400) })),
      { kind: 'assistant', text: 'Opened https://github.com/QargoTMS/backend/pull/9 THE END' },
    ],
  );
  assert.ok(prompt.includes('[scoped] Scoped: route signature metadata'));
  assert.ok(prompt.includes('THE END'));
  assert.ok(!prompt.includes('OLDOLD'));
  assert.ok(prompt.length < 18_000);
});

test('gap-fill resumes at the stored offset, restarts on a new transcript, and reads at most the tail', () => {
  assert.equal(gapFillStart({ topicGapFillTranscript: '/t/a.jsonl', topicGapFillOffset: 500 }, '/t/a.jsonl', 900, 1000), 500);
  assert.equal(gapFillStart({ topicGapFillTranscript: '/t/a.jsonl', topicGapFillOffset: 500 }, '/t/b.jsonl', 900, 1000), 0);
  assert.equal(gapFillStart({}, '/t/a.jsonl', 5000, 1000), 4000);
  assert.equal(gapFillStart({ topicGapFillTranscript: '/t/a.jsonl', topicGapFillOffset: 9000 }, '/t/a.jsonl', 900, 1000), 0);
});

test('only a slug set from an orcha item or an /orcha command counts as explicit', () => {
  assert.equal(explicitOrchaSlug({ orchaSlug: 'a', orchaVia: 'created' }), 'a');
  assert.equal(explicitOrchaSlug({ orchaSlug: 'a', orchaVia: 'command' }), 'a');
  assert.equal(explicitOrchaSlug({ orchaSlug: 'a' }), undefined);
});

test('an auto-made topic link goes stale when the explicit slug it used changes or goes', () => {
  const linked = { orchaSlug: 'a', orchaVia: 'command' as const, topicId: 't', topicViaOrchaSlug: 'a' };
  assert.equal(orchaTopicLinkStale(linked), false);
  assert.equal(orchaTopicLinkStale({ ...linked, orchaSlug: 'b' }), true);
  assert.equal(orchaTopicLinkStale({ ...linked, orchaSlug: undefined }), true);
  assert.equal(orchaTopicLinkStale({ ...linked, orchaVia: undefined }), true);
  assert.equal(orchaTopicLinkStale({ ...linked, orchaSlug: 'b', topicViaOrchaSlug: undefined }), false);
});

test('topic detail is stale when the summary has a different entry count or latest entry', () => {
  const detail: Topic = { id: 't', name: 'T', entries: [{ at: '2026-10-19T10:00:00Z', text: 'x', kind: 'note' }, { at: '2026-10-18T10:00:00Z', text: 'y', kind: 'note' }] };
  const summary = { ...topic('t', 'T'), entryCount: 2, lastEntry: detail.entries[0] };
  assert.equal(topicDetailStale(summary, detail), false);
  assert.equal(topicDetailStale({ ...summary, entryCount: 3 }, detail), true);
  assert.equal(topicDetailStale({ ...summary, lastEntry: { ...detail.entries[0], at: '2026-10-19T11:00:00Z' } }, detail), true);
  assert.equal(topicDetailStale({ ...topic('t', 'T') }, { ...detail, entries: [] }), false);
});

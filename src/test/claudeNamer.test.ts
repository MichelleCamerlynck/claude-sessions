import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNamingPrompt, createdSinceNaming, parseNamingReply, recentManualNames } from '../claudeNamer';

test('the naming prompt carries the seeds, the owner names and both inputs', () => {
  const prompt = buildNamingPrompt('fix the pw dedup', 'Looking at the importer', ['i-tpn-labels', 'i-pw-route']);
  assert.ok(prompt.includes('fix the pw dedup'));
  assert.ok(prompt.includes('Looking at the importer'));
  assert.ok(prompt.includes('i-tpn-labels'));
  assert.equal(prompt.split('i-pw-route').length, 2);
});

test('the naming prompt caps long inputs', () => {
  const prompt = buildNamingPrompt('p'.repeat(10_000), 'r'.repeat(10_000), []);
  assert.ok(prompt.length < 5000);
  assert.ok(!prompt.includes('r'.repeat(1501)));
});

test('recentManualNames lists distinct manual renames newest first, capped at twenty', () => {
  const records = [
    { name: 'old', nameSetAt: '2026-09-01T00:00:00Z' },
    { name: 'auto title' },
    { name: 'new', nameSetAt: '2026-09-30T00:00:00Z' },
    { nameSetAt: '2026-09-29T00:00:00Z' },
    { name: 'new', nameSetAt: '2026-09-20T00:00:00Z' },
  ];
  assert.deepEqual(recentManualNames(records), ['new', 'old']);
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `n-${i}`, nameSetAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));
  assert.equal(recentManualNames(many).length, 20);
  assert.equal(recentManualNames(many)[0], 'n-29');
});

test('a fenced JSON reply parses', () => {
  assert.deepEqual(parseNamingReply('```json\n{"name": "b-pw-dedup", "type": "bug"}\n```\n'), { name: 'b-pw-dedup', type: 'bug' });
});

test('the type follows the name prefix, and the JSON type only counts without one', () => {
  assert.equal(parseNamingReply('{"name":"i-pw-route","type":"bug"}')?.type, 'issue');
  assert.equal(parseNamingReply('{"name":"b-pw-route","type":"misc"}')?.type, 'bug');
  assert.equal(parseNamingReply('{"name":"m-vs-code","type":"issue"}')?.type, 'misc');
  assert.equal(parseNamingReply('{"name":"pr-pallex-doc","type":"issue"}')?.type, 'misc');
  assert.equal(parseNamingReply('{"name":"pw-route","type":"bug"}')?.type, 'bug');
});

test('junk, a bad type or a bad name is rejected', () => {
  assert.equal(parseNamingReply('I cannot name this'), undefined);
  assert.equal(parseNamingReply('{"name": "b-pw-dedup", "type": oops}'), undefined);
  assert.equal(parseNamingReply('{"name": "pw-dedup", "type": "feature"}'), undefined);
  assert.equal(parseNamingReply('{"name": "B PW Dedup", "type": "bug"}'), undefined);
  assert.equal(parseNamingReply('{"name": "dedup", "type": "bug"}'), undefined);
  assert.equal(parseNamingReply(`{"name": "i-${'x'.repeat(40)}", "type": "issue"}`), undefined);
});

test('only sessions created since the naming marker are eligible', () => {
  const since = '2026-10-01T10:00:00.000Z';
  assert.equal(createdSinceNaming({ createdAt: '2026-10-01T09:59:59.999Z' }, since), false);
  assert.equal(createdSinceNaming({ createdAt: since }, since), true);
  assert.equal(createdSinceNaming({ createdAt: '2026-10-02T08:00:00.000Z' }, since), true);
});

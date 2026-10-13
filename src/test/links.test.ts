import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWebUrl, linkLabel, linksOf, mergeLinks } from '../links';

test('mergeLinks keeps the existing order, appends new links once and caps the list', () => {
  assert.deepEqual(mergeLinks(['https://a.com', 'https://b.com'], ['https://b.com', 'https://c.com']), ['https://a.com', 'https://b.com', 'https://c.com']);
  const many = Array.from({ length: 25 }, (_, index) => `https://x.com/${index}`);
  assert.equal(mergeLinks([], many).length, 20);
});

test('linksOf falls back to the legacy sourceUrl', () => {
  assert.deepEqual(linksOf({ sourceUrl: 'https://a.com' }), ['https://a.com']);
  assert.deepEqual(linksOf({ links: ['https://b.com'], sourceUrl: 'https://a.com' }), ['https://b.com']);
  assert.deepEqual(linksOf({}), []);
});

test('only http(s) counts as a web link', () => {
  assert.equal(isWebUrl('https://a.com/x'), true);
  assert.equal(isWebUrl('http://a.com'), true);
  assert.equal(isWebUrl('file:///etc/passwd'), false);
  assert.equal(isWebUrl('command:workbench.action.terminal.new'), false);
  assert.equal(isWebUrl('javascript:alert(1)'), false);
  assert.equal(isWebUrl('not a url'), false);
});

test('GitHub pull requests and issues read as their number and repo', () => {
  assert.equal(linkLabel('https://github.com/QargoTMS/backend/pull/16030/files'), 'GitHub PR #16030 · QargoTMS/backend');
  assert.equal(linkLabel('https://github.com/QargoTMS/backend/issues/12'), 'GitHub issue #12 · QargoTMS/backend');
  assert.equal(linkLabel('https://github.com/QargoTMS/backend'), 'GitHub · QargoTMS/backend');
});

test('Notion links read as the page title without its id', () => {
  assert.equal(
    linkLabel('https://app.notion.com/p/qargo/Palletways-export-routes-372e32e8f8c881e18c6fe5298625eb1f'),
    'Notion · Palletways export routes',
  );
  assert.equal(linkLabel('https://www.notion.so/372e32e8f8c881e18c6fe5298625eb1f'), 'Notion · 372e32e8f8c881e18c6fe5298625eb1f');
});

test('Slack and other links show the host name and a trimmed path', () => {
  assert.equal(linkLabel('https://qargotms.slack.com/archives/C023CJ9G6LR/p1790924666979419'), 'Slack · archives/C023CJ9G6LR/p1790924666979419');
  assert.equal(linkLabel('https://www.example.com/'), 'example.com');
  const long = linkLabel(`https://example.com/${'a'.repeat(80)}`);
  assert.equal(long, `example.com · ${'a'.repeat(47)}…`);
});

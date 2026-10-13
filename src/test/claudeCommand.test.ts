import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { claudeCommand, resumeId } from '../claudeCommand';

test('new session pins the session id', () => {
  assert.equal(claudeCommand('abc'), 'claude --session-id abc');
});

test('worktree flag is added', () => {
  assert.equal(claudeCommand('abc', { worktree: true }), 'claude --session-id abc -w');
});

test('resume ignores the other options', () => {
  assert.equal(claudeCommand('abc', { resume: true, worktree: true, prompt: 'hi' }), 'claude --resume abc');
});

test('first prompt survives the shell unchanged, quotes and all', () => {
  const prompt = `it's "quoted" $HOME \`date\``;
  const command = claudeCommand('abc', { prompt });
  const echoed = execFileSync('/bin/sh', ['-c', command.replace(/^claude --session-id abc /, 'printf %s ')]).toString();
  assert.equal(echoed, prompt);
});

test('a session name is passed quoted', () => {
  assert.equal(claudeCommand('abc', { name: "pw's route", prompt: '/orcha pw-route' }), `claude --session-id abc -n 'pw'\\''s route' '/orcha pw-route'`);
});

test('resume prefers the Claude session id over the row id', () => {
  assert.equal(resumeId({ id: 'row', claudeSessionId: 'claude' }), 'claude');
  assert.equal(resumeId({ id: 'row' }), 'row');
});

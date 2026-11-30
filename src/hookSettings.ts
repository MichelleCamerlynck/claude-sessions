import * as fs from 'fs';
import * as path from 'path';
import { shellQuote } from './claudeCommand';

const EVENTS: [event: string, state: string, matcher?: string][] = [
  ['SessionStart', 'idle'],
  ['UserPromptSubmit', 'working'],
  ['PostToolUse', 'working'],
  ['Notification', 'blocked', 'permission_prompt|elicitation_dialog'],
  ['Notification', 'stop', 'idle_prompt'],
  ['Stop', 'stop'],
  ['SubagentStop', 'subagent_stop'],
];

export function liveStateHooks(scriptPath: string) {
  const hooks: Record<string, { matcher?: string; hooks: { type: 'command'; command: string }[] }[]> = {};
  for (const [event, state, matcher] of EVENTS) {
    const command = `python3 ${shellQuote(scriptPath)} ${state}`;
    (hooks[event] ??= []).push({ ...(matcher && { matcher }), hooks: [{ type: 'command', command }] });
  }
  return { hooks };
}

export function writeHookSettings(file: string, scriptPath: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(liveStateHooks(scriptPath), null, 2));
  return file;
}

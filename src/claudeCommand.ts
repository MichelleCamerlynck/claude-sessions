export interface LaunchOptions {
  resume?: boolean;
  worktree?: boolean;
  prompt?: string;
  name?: string;
  settings?: string;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function resumeId(record: { id: string; claudeSessionId?: string }): string {
  return record.claudeSessionId ?? record.id;
}

export function claudeCommand(sessionId: string, options: LaunchOptions = {}): string {
  const settings = options.settings ? ['--settings', shellQuote(options.settings)] : [];
  if (options.resume) return ['claude', ...settings, '--resume', sessionId].join(' ');
  const parts = ['claude', ...settings, '--session-id', sessionId];
  if (options.worktree) parts.push('-w');
  if (options.name) parts.push('-n', shellQuote(options.name));
  if (options.prompt) parts.push(shellQuote(options.prompt));
  return parts.join(' ');
}

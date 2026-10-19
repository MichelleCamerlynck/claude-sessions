import * as fs from 'fs';
import * as path from 'path';

export class EventLog {
  constructor(private readonly file: string) {}

  log(event: string, fields: Record<string, unknown> = {}): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`);
    } catch {}
  }
}

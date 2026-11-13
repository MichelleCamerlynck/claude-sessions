import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface Todo {
  id: string;
  text: string;
  sessionId?: string;
  createdAt: string;
}

export interface Anchor {
  beforeId?: string;
  afterId?: string;
}

export interface TodoChange {
  item: Todo;
  note?: string;
}

export const TODOS_FILE = path.join(os.homedir(), '.claude', 'vscode-sessions', 'todos.json');

export class TodoStore {
  constructor(readonly file = TODOS_FILE) {}

  list(): Todo[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const items = parseItems(raw);
    if (items) return items;
    try {
      fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
    } catch {
      return [];
    }
    return [];
  }

  add(text: string, options: Anchor & { sessionId?: string } = {}): TodoChange {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('A to-do needs text.');
    const items = this.list();
    const item: Todo = { id: newId(items), text: trimmed, createdAt: new Date().toISOString() };
    if (options.sessionId) item.sessionId = options.sessionId;
    const note = insert(items, item, options);
    this.write(items);
    return { item, note };
  }

  move(id: string, anchor: Anchor): TodoChange {
    const items = this.list();
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) throw new Error(`No to-do with id ${id}.`);
    const [item] = items.splice(index, 1);
    const note = insert(items, item, anchor);
    this.write(items);
    return { item, note };
  }

  remove(id: string): Todo {
    const items = this.list();
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) throw new Error(`No to-do with id ${id}.`);
    const [item] = items.splice(index, 1);
    this.write(items);
    return item;
  }

  private write(items: Todo[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, items }, null, 2));
    fs.renameSync(temp, this.file);
  }
}

function parseItems(raw: string): Todo[] | undefined {
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data?.items) ? data.items : undefined;
  } catch {
    return undefined;
  }
}

function newId(items: Todo[]): string {
  const taken = new Set(items.map((item) => item.id));
  let id: string;
  do id = `t-${crypto.randomBytes(2).toString('hex')}`;
  while (taken.has(id));
  return id;
}

function insert(items: Todo[], item: Todo, { beforeId, afterId }: Anchor): string | undefined {
  const anchorId = beforeId ?? afterId;
  if (anchorId === undefined) {
    items.push(item);
    return undefined;
  }
  const index = items.findIndex((candidate) => candidate.id === anchorId);
  if (index === -1) {
    items.push(item);
    return `No to-do with id ${anchorId}, so it went to the end.`;
  }
  items.splice(beforeId !== undefined ? index : index + 1, 0, item);
  return undefined;
}

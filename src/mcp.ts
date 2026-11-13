import * as os from 'os';
import * as readline from 'readline';
import { TodoStore } from './todos';

const fileArg = process.argv.indexOf('--file');
const store = fileArg > 0 ? new TodoStore(process.argv[fileArg + 1].replace(/^~(?=$|\/)/, os.homedir())) : new TodoStore();

type Args = Record<string, unknown>;

const anchorParams = {
  before: { type: 'string', description: 'Id of the to-do to place it before' },
  after: { type: 'string', description: 'Id of the to-do to place it after' },
};
const TOOLS = [
  {
    name: 'todo_list',
    description: "Chelle's micro-todo list in order: id, text and the Claude Sessions id it was added from (sessionId).",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'todo_add',
    description: 'Add a micro-todo. Without before or after it goes to the end. Call todo_list first to find an anchor id.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, ...anchorParams }, required: ['text'] },
  },
  {
    name: 'todo_move',
    description: 'Move a micro-todo before or after another one.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, ...anchorParams }, required: ['id'] },
  },
  {
    name: 'todo_done',
    description: 'Tick a micro-todo off, which removes it from the list.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
];

function anchor(args: Args) {
  return {
    beforeId: args.before === undefined ? undefined : String(args.before),
    afterId: args.after === undefined ? undefined : String(args.after),
  };
}

function call(name: string, args: Args): unknown {
  const id = String(args.id ?? '');
  switch (name) {
    case 'todo_list':
      return store.list();
    case 'todo_add':
      return store.add(String(args.text ?? ''), { ...anchor(args), sessionId: process.env.CLAUDE_SESSIONS_ID || undefined });
    case 'todo_move':
      if (args.before === undefined && args.after === undefined) throw new Error('Give before or after.');
      return store.move(id, anchor(args));
    case 'todo_done':
      return store.remove(id);
    default:
      throw new Error(`Unknown tool ${name}.`);
  }
}

function reply(id: unknown, result: unknown): void {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function fail(id: unknown, code: number, message: string): void {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message: { id?: unknown; method?: string; params?: Args } | null;
  try {
    message = JSON.parse(line);
  } catch {
    return fail(null, -32700, 'Parse error');
  }
  if (!message || typeof message !== 'object') return fail(null, -32600, 'Invalid Request');
  const { id, method } = message;
  const params = message.params ?? {};
  if (id === undefined) return;
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: (params.protocolVersion as string) ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'claude-sessions-todos', version: '0.1.0' },
      instructions: "Chelle's micro-todo list in the Claude Sessions sidebar: small ordered 'check this next' items, separate from the day planner.",
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    try {
      const result = call(String(params.name), (params.arguments as Args) ?? {});
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
    } catch (error) {
      return reply(id, { content: [{ type: 'text', text: (error as Error).message }], isError: true });
    }
  }
  fail(id, -32601, `Method not found: ${method}`);
});

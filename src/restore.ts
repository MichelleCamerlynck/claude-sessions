interface Restorable {
  id: string;
  status: string;
}

const RESTORED_STATUSES = new Set(['active', 'waiting']);

export function sessionsToRestore<T extends Restorable>(records: T[], running: Set<string>): T[] {
  return records.filter((record) => RESTORED_STATUSES.has(record.status) && !running.has(record.id));
}

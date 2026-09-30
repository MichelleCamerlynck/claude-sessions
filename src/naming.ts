interface Named {
  name?: string;
  nameSetAt?: string;
}

interface Titled {
  title?: string;
  updatedAt?: string;
}

export function pickDisplayName(record: Named | undefined, live: Titled | undefined): string | undefined {
  const renamedHere = record?.name && record.nameSetAt;
  if (renamedHere && (!live?.updatedAt || Date.parse(record.nameSetAt!) > Date.parse(live.updatedAt))) {
    return record.name;
  }
  return live?.title ?? record?.name;
}

export function newestTitle<T extends Titled>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a?.title) return b?.title ? b : a;
  if (!b?.title) return a;
  return Date.parse(b.updatedAt ?? '') > Date.parse(a.updatedAt ?? '') ? b : a;
}

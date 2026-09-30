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

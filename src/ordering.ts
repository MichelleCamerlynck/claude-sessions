export function reorder(ids: string[], moving: string, beforeId: string | null): string[] {
  const rest = ids.filter((id) => id !== moving);
  const index = beforeId === null ? -1 : rest.indexOf(beforeId);
  if (index === -1) return [...rest, moving];
  return [...rest.slice(0, index), moving, ...rest.slice(index)];
}

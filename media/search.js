function matchesQuery(row, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return row.name.toLowerCase().includes(needle);
}

if (typeof module !== 'undefined') module.exports = { matchesQuery };

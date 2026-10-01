const TYPE_PREFIXES = { issue: 'i-', bug: 'b-', misc: 'm-' };

function shownName(name, type) {
  const prefix = TYPE_PREFIXES[type];
  return prefix && name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
}

if (typeof module !== 'undefined') module.exports = { shownName };

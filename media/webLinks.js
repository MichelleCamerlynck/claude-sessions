const URL_START = /https?:\/\/[^\s<>"'`]+/g;
const CONTINUATION = /^(\s*)([^\s<>"'`]+)/;

function trimTrailing(url) {
  let end = url.length;
  for (;;) {
    const last = url[end - 1];
    if ('.,;:!?\'"'.includes(last)) end--;
    else if (last === ')' && count(url.slice(0, end), '(') < count(url.slice(0, end), ')')) end--;
    else if (last === ']' && count(url.slice(0, end), '[') < count(url.slice(0, end), ']')) end--;
    else return url.slice(0, end);
  }
}

function count(text, char) {
  return text.split(char).length - 1;
}

function findWebLinks(rows) {
  return findWrappedMatches(rows, URL_START);
}

function findWrappedMatches(rows, start) {
  const links = [];
  let resumeAt = 0;
  for (let row = 0; row < rows.length; row++) {
    const pattern = new RegExp(start);
    pattern.lastIndex = resumeAt;
    resumeAt = 0;
    for (let match = pattern.exec(rows[row].text); match; match = pattern.exec(rows[row].text)) {
      const segments = [{ row, start: match.index, end: match.index + match[0].length }];
      let raw = match[0];
      let current = row;
      while (
        segments[segments.length - 1].end === rows[current].text.trimEnd().length &&
        rows[current].reachesEdge &&
        current + 1 < rows.length
      ) {
        const next = CONTINUATION.exec(rows[current + 1].text);
        if (!next) break;
        current++;
        segments.push({ row: current, start: next[1].length, end: next[1].length + next[2].length });
        raw += next[2];
      }
      const continuedTo = segments[segments.length - 1].end;
      const url = trimTrailing(raw);
      let excess = raw.length - url.length;
      while (excess > 0) {
        const last = segments[segments.length - 1];
        const cut = Math.min(excess, last.end - last.start);
        last.end -= cut;
        excess -= cut;
        if (last.end === last.start) segments.pop();
      }
      links.push({ url, segments });
      if (current !== row) {
        row = current - 1;
        resumeAt = continuedTo;
        break;
      }
    }
  }
  return links;
}

if (typeof module !== 'undefined') module.exports = { findWebLinks, findWrappedMatches };

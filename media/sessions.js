const vscode = acquireVsCodeApi();

const GROUPS = [
  { status: 'active', label: 'Active' },
  { status: 'hold', label: 'On hold', collapsed: true },
  { status: 'waiting', label: 'Waiting' },
  { status: 'windingDown', label: 'Winding down' },
  { status: 'done', label: 'Done', collapsed: true },
];
const TYPES = [
  { key: 'issue', label: 'Issue', letter: 'I' },
  { key: 'bug', label: 'Bug', letter: 'B' },
  { key: 'misc', label: 'Misc', letter: 'M' },
];
const STATE_TEXT = {
  working: 'Working',
  background: 'Background agent running',
  blocked: 'Needs your input',
  done: 'Turn done',
  interrupted: 'Interrupted',
  idle: 'Idle',
};
const ICONS = {
  notes: 'M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3 M5.5 8.5h5 M5.5 11h3.5',
  hold: 'M6 4v8 M10 4v8',
  waiting: 'M3 3.5h10v7H7.5l-3 2.5v-2.5H3z M6 7h.01 M8 7h.01 M10 7h.01',
  windingDown: 'M4.5 2.5h7 M4.5 13.5h7 M5 2.5c0 3 6 3 6 5.5s-6 2.5-6 5.5 M11 2.5c0 3-6 3-6 5.5',
  done: 'M3 8.5l3.2 3L13 4.5',
  active: 'M5 3.5l7 4.5-7 4.5z',
};
const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

const saved = vscode.getState() || {};
let filter = saved.filter ?? null;
let query = saved.query ?? '';
let collapsed = saved.collapsed ?? Object.fromEntries(GROUPS.map((g) => [g.status, Boolean(g.collapsed)]));
let rows = [];
let lastRowsJson = '';
let notesFor = null;
let focusNotesFor = null;
let notesCollapsed = saved.notesCollapsed ?? false;
let orcha = null;
let orchaCollapsed = saved.orchaCollapsed ?? true;
let listWidth = saved.listWidth ?? 260;
let listHidden = saved.listHidden ?? false;
let renaming = null;
let dragging = null;
let linkRequest = 0;
let hoveredLink = null;
const linkCallbacks = new Map();
const SHORTCUT_CODES = new Set(['KeyN', 'KeyH', 'KeyW', 'KeyD', 'KeyA', 'KeyT', 'KeyJ', 'KeyB']);
const MAC_EDITING_KEYS = [
  { meta: true, key: 'Backspace', send: '\x15' },
  { alt: true, key: 'Backspace', send: '\x17' },
  { meta: true, key: 'ArrowLeft', send: '\x01' },
  { meta: true, key: 'ArrowRight', send: '\x05' },
  { alt: true, key: 'ArrowLeft', send: '\x1bb' },
  { alt: true, key: 'ArrowRight', send: '\x1bf' },
  { meta: true, key: 'Enter', send: '\x1b\r' },
  { shift: true, key: 'Enter', send: '\x1b\r' },
];

function macEditingSequence(event) {
  const match = MAC_EDITING_KEYS.find(
    (binding) =>
      binding.key === event.key &&
      Boolean(binding.meta) === event.metaKey &&
      Boolean(binding.alt) === event.altKey &&
      Boolean(binding.shift) === event.shiftKey &&
      !event.ctrlKey,
  );
  return match?.send;
}
// Claude breaks long words a column or two short of the right edge.
const WRAP_EDGE_SLACK = 3;
const FILE_PATTERN = /(?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)+(?:[\w@+-][\w.@+-]*)?(?::\d+){0,2}|[\w@+-][\w.@+-]*\.[A-Za-z0-9]{1,10}(?::\d+){0,2}/g;
let notesTimer;
let term;
let fit;
let fontKey = '';

const persist = () => vscode.setState({ filter, query, collapsed, notesCollapsed, orchaCollapsed, listWidth, listHidden });
const post = (message) => vscode.postMessage(message);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgIcon(d, size = 15, extraClass) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  if (extraClass) svg.setAttribute('class', extraClass);
  const pathNode = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  pathNode.setAttribute('d', d);
  pathNode.setAttribute('fill', 'none');
  pathNode.setAttribute('stroke', 'currentColor');
  pathNode.setAttribute('stroke-width', '1.4');
  pathNode.setAttribute('stroke-linecap', 'round');
  svg.appendChild(pathNode);
  return svg;
}

function cssVar(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function terminalTheme() {
  const theme = {
    background: cssVar('--vscode-terminal-background', cssVar('--vscode-panel-background', '#fdf6e3')),
    foreground: cssVar('--vscode-terminal-foreground', cssVar('--vscode-foreground', '#073642')),
    cursor: cssVar('--vscode-terminalCursor-foreground', cssVar('--vscode-terminal-foreground', '#073642')),
    selectionBackground: cssVar('--vscode-terminal-selectionBackground', 'rgba(38, 139, 210, 0.3)'),
  };
  for (const color of ANSI) {
    theme[color.toLowerCase()] = cssVar(`--vscode-terminal-ansi${color}`, undefined);
    theme[`bright${color}`] = cssVar(`--vscode-terminal-ansiBright${color}`, undefined);
  }
  return theme;
}

function sendSize() {
  if (!term || !fit) return;
  fit.fit();
  post({ type: 'resize', cols: term.cols, rows: term.rows });
}

function ensureTerminal(settings) {
  const key = JSON.stringify(settings);
  if (term) {
    if (key !== fontKey) {
      fontKey = key;
      Object.assign(term.options, settings);
      sendSize();
    }
    return;
  }
  fontKey = key;
  term = new Terminal({
    ...settings,
    theme: terminalTheme(),
    allowProposedApi: true,
    scrollback: 0,
    linkHandler: {
      allowNonHttpProtocols: true,
      activate: (_event, uri) => openHyperlink(uri),
      hover: (_event, uri) => (hoveredLink = { uri, open: () => openHyperlink(uri) }),
      leave: (_event, uri) => {
        if (hoveredLink?.uri === uri) hoveredLink = null;
      },
    },
  });
  fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new ClipboardAddon.ClipboardAddon());
  term.open(document.getElementById('terminal'));
  // tmux and Claude redraw on the click itself, which cancels xterm's own press-and-release activation.
  document.getElementById('terminal').addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 0 || !hoveredLink) return;
      event.preventDefault();
      event.stopPropagation();
      hoveredLink.open();
    },
    true,
  );
  term.onData((data) => post({ type: 'input', data }));
  term.attachCustomKeyEventHandler((event) => {
    const sequence = macEditingSequence(event);
    if (sequence) {
      if (event.type === 'keydown') {
        event.preventDefault();
        post({ type: 'input', data: sequence });
      }
      return false;
    }
    const shortcut = event.key === 'F2' || (event.ctrlKey && event.altKey && SHORTCUT_CODES.has(event.code));
    return !shortcut;
  });
  term.registerLinkProvider({ provideLinks: provideWebLinks });
  term.registerLinkProvider({ provideLinks: provideFileLinks });
  new ResizeObserver(() => sendSize()).observe(document.getElementById('terminal'));
  new MutationObserver(() => {
    term.options.theme = terminalTheme();
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  sendSize();
}

function formatRemaining(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function formatIdle(since) {
  const minutes = Math.floor((Date.now() - Date.parse(since)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function doneAgo(since) {
  const ago = formatIdle(since);
  return ago === 'just now' ? 'Done just now' : `Done ${ago} ago`;
}

function meta(row) {
  if (row.status === 'done' && !row.running) return `${doneAgo(row.statusChangedAt)} · click to resume`;
  if (!row.running) return 'Dormant · click to resume';
  if (row.stale && row.activityAt) return `Idle ${formatIdle(row.activityAt)} · wind down?`;
  if (row.status === 'waiting') {
    const waited = row.statusChangedAt ? ` · ${formatIdle(row.statusChangedAt)}` : '';
    return row.statusReason ? [`On: ${row.statusReason}`, waited] : ['Waiting', waited];
  }
  if (row.status === 'windingDown' && row.windDownUntil) {
    return `Closes in ${formatRemaining(Date.parse(row.windDownUntil) - Date.now())} if untouched`;
  }
  const state = STATE_TEXT[row.state] ?? 'Running';
  const idle = row.state !== 'working' && row.state !== 'background' && row.activityAt ? ` · idle ${formatIdle(row.activityAt)}` : '';
  return row.type ? `${state}${idle}` : `${state}${idle} · no type yet`;
}

function metaElement(content) {
  if (typeof content === 'string') return el('span', 'meta', content);
  const [main, tail] = content;
  const node = el('span', 'meta meta-split');
  node.appendChild(el('span', 'meta-main', main));
  node.appendChild(el('span', 'meta-tail', tail));
  return node;
}

function dotClass(row) {
  if (!row.running) return 'dormant';
  return row.state ?? 'idle';
}

function hoverActions(row) {
  const bar = el('div', 'actions');
  const buttons = row.status === 'done' ? [
    ['active', 'Back to active', () => post({ type: 'setStatus', id: row.id, status: 'active' })],
  ] : [
    row.status === 'hold'
      ? ['active', 'Back to active', () => post({ type: 'setStatus', id: row.id, status: 'active' })]
      : ['hold', 'Put on hold: park it for later', () => post({ type: 'setStatus', id: row.id, status: 'hold' })],
    row.status === 'waiting'
      ? ['active', 'Back to active', () => post({ type: 'setStatus', id: row.id, status: 'active' })]
      : ['waiting', 'Waiting on someone or something', () => post({ type: 'setStatus', id: row.id, status: 'waiting' })],
    ['windingDown', 'Wind down: closes after a few hours without activity', () => post({ type: 'setStatus', id: row.id, status: 'windingDown' })],
    ['done', 'Mark done and stop Claude', () => post({ type: 'setStatus', id: row.id, status: 'done' })],
  ];
  for (const [icon, label, run] of buttons) {
    const button = el('button', 'icon-button');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.appendChild(svgIcon(ICONS[icon]));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      run();
    });
    bar.appendChild(button);
  }
  return bar;
}

function openTypeMenu(row, anchor) {
  const menu = document.getElementById('type-menu');
  const options = [...TYPES, { key: null, label: 'No type', letter: '' }];
  menu.replaceChildren(
    ...options.map((option) => {
      const item = el('button', `menu-item${row.type === option.key ? ' current' : ''}`);
      item.appendChild(el('span', `badge ${option.key ?? 'none'}`, option.letter));
      item.appendChild(el('span', 'menu-label', option.label));
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTypeMenu();
        post({ type: 'setType', id: row.id, value: option.key });
      });
      return item;
    }),
  );
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${rect.left}px`;
  menu.style.top = `${rect.bottom + 4}px`;
  menu.hidden = false;
  menu.querySelector('button')?.focus();
}

function closeTypeMenu() {
  document.getElementById('type-menu').hidden = true;
}

function openNotes(id) {
  notesCollapsed = false;
  persist();
  focusNotesFor = id;
  const row = rows.find((candidate) => candidate.id === id);
  if (row?.selected) syncNotes(true);
  else post({ type: 'select', id });
}

function flushNotes() {
  clearTimeout(notesTimer);
  if (notesFor) post({ type: 'saveNotes', id: notesFor, notes: document.getElementById('notes-text').value });
}

function syncNotes(forceFocus = false) {
  const selected = rows.find((row) => row.selected);
  const panel = document.getElementById('notes');
  const text = document.getElementById('notes-text');
  if (!selected) {
    if (notesFor) flushNotes();
    notesFor = null;
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  panel.classList.toggle('collapsed', notesCollapsed);
  document.getElementById('notes-title').textContent = `Notes · ${selected.name}`;
  if (notesFor !== selected.id) {
    if (notesFor) flushNotes();
    notesFor = selected.id;
    text.value = selected.notes;
  }
  if (forceFocus || focusNotesFor === selected.id) {
    focusNotesFor = null;
    if (!notesCollapsed) text.focus();
  }
}

function orchaField(label, value, className) {
  const row = el('div', `orcha-field${className ? ` ${className}` : ''}`);
  row.appendChild(el('span', 'orcha-label', label));
  row.appendChild(el('span', 'orcha-value', value));
  return row;
}

function orchaLink(text, title, open) {
  const link = el('button', 'orcha-link', text);
  link.title = title;
  link.addEventListener('mousedown', (event) => event.preventDefault());
  link.addEventListener('click', open);
  return link;
}

function prLabel(pr) {
  const number = /\/pull\/(\d+)/.exec(pr.url)?.[1];
  const name = number ? `#${number}` : pr.url.replace(/^https?:\/\//, '');
  return pr.state ? `${name} ${pr.state}` : name;
}

function syncOrcha() {
  const panel = document.getElementById('orcha');
  if (!orcha || !rows.some((row) => row.selected)) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  panel.classList.toggle('collapsed', orchaCollapsed);
  const toggle = document.getElementById('orcha-toggle');
  toggle.setAttribute('aria-label', orchaCollapsed ? 'Expand orcha item' : 'Collapse orcha item');
  toggle.setAttribute('aria-expanded', String(!orchaCollapsed));
  document.getElementById('orcha-slug').textContent = orcha.slug;
  const stage = document.getElementById('orcha-stage');
  stage.textContent = orcha.stage ?? '';
  stage.hidden = !orcha.stage;
  const blocked = orcha.blockers.join(' · ');
  const marker = document.getElementById('orcha-blocked');
  marker.hidden = !blocked;
  marker.title = blocked ? `Blocked: ${blocked}` : '';
  const now = document.getElementById('orcha-now');
  now.textContent = orcha.current ?? '';
  now.title = orcha.current ?? '';
  const files = orcha.files.map((file) => orchaLink(file.replace(/\.md$/, ''), `Open ${file}`, () => post({ type: 'openOrchaFile', file })));
  const prs = orcha.prs.map((pr) => orchaLink(prLabel(pr), pr.url, () => post({ type: 'openLink', url: pr.url })));
  const links = [];
  for (const group of [files, prs].filter((items) => items.length)) {
    if (links.length) links.push(el('span', 'orcha-divider'));
    group.forEach((link, index) => {
      if (index) links.push(el('span', 'orcha-sep', '·'));
      links.push(link);
    });
  }
  document.getElementById('orcha-links').replaceChildren(...links);
  const body = [];
  if (orcha.current) body.push(orchaField('Now', orcha.current));
  if (orcha.nextStep) body.push(orchaField('Next', orcha.nextStep));
  if (blocked) body.push(orchaField('Blocked', blocked, 'blocked'));
  document.getElementById('orcha-body').replaceChildren(...body);
  panel.classList.toggle('empty-body', !body.length);
}

function startRename(id) {
  const row = rows.find((candidate) => candidate.id === id);
  const nameNode = document.querySelector(`.row[data-id="${id}"] .name`);
  if (!row || !nameNode) return;
  renaming = id;
  const input = el('input', 'rename-input');
  input.value = row.named ? row.name : '';
  input.placeholder = 'Name, or empty for Claude’s title';
  input.setAttribute('aria-label', 'Session name');
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    renaming = null;
    if (save) post({ type: 'rename', id, name: input.value });
    render();
  };
  input.addEventListener('click', (event) => event.stopPropagation());
  input.addEventListener('dblclick', (event) => event.stopPropagation());
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') finish(true);
    if (event.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  nameNode.replaceWith(input);
  input.focus();
  input.select();
}

function renderChips() {
  const chips = document.getElementById('chips');
  const options = [{ key: null, label: 'All' }, ...TYPES];
  chips.replaceChildren(
    ...options.map((type) => {
      const chip = el('button', `chip${filter === type.key ? ' on' : ''}`, type.label);
      chip.addEventListener('click', () => {
        filter = type.key;
        persist();
        render();
      });
      return chip;
    }),
  );
}

function openHyperlink(uri) {
  if (uri.startsWith('file://')) post({ type: 'openFile', text: decodeURIComponent(new URL(uri).pathname) });
  else post({ type: 'openLink', url: uri });
}

function screenRows() {
  const buffer = term.buffer.active;
  const rows = [];
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    let text = '';
    const cells = [];
    let lastFilled = -1;
    for (let x = 0; x < term.cols; x++) {
      const cell = line?.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars() || ' ';
      if (chars !== ' ') lastFilled = x + cell.getWidth() - 1;
      for (let i = 0; i < chars.length; i++) cells.push(x);
      text += chars;
    }
    rows.push({ text, cells, reachesEdge: lastFilled >= term.cols - WRAP_EDGE_SLACK });
  }
  return rows;
}

function onLine(links, lineNumber) {
  return links.filter((link) => link.segments.some((segment) => segment.row === lineNumber - 1));
}

function xtermLink(rows, link, open) {
  const first = link.segments[0];
  const last = link.segments[link.segments.length - 1];
  const target = { open };
  return {
    text: link.url,
    range: {
      start: { x: rows[first.row].cells[first.start] + 1, y: first.row + 1 },
      end: { x: rows[last.row].cells[last.end - 1] + 1, y: last.row + 1 },
    },
    activate: open,
    hover: () => (hoveredLink = target),
    leave: () => {
      if (hoveredLink === target) hoveredLink = null;
    },
  };
}

function provideWebLinks(lineNumber, callback) {
  const rows = screenRows();
  const links = onLine(findWebLinks(rows), lineNumber).map((link) =>
    xtermLink(rows, link, () => post({ type: 'openLink', url: link.url })),
  );
  callback(links.length ? links : undefined);
}

function provideFileLinks(lineNumber, callback) {
  const rows = screenRows();
  const matches = onLine(findWrappedMatches(rows, FILE_PATTERN), lineNumber).filter(
    (link) => link.url.includes('/') || link.url.includes(':'),
  );
  if (!matches.length) return callback(undefined);
  const requestId = ++linkRequest;
  linkCallbacks.set(requestId, (valid) => {
    const links = matches
      .filter((link) => valid.includes(link.url))
      .map((link) => xtermLink(rows, link, () => post({ type: 'openFile', text: link.url })));
    callback(links.length ? links : undefined);
  });
  post({ type: 'checkLinks', requestId, candidates: [...new Set(matches.map((link) => link.url))] });
}

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((node) => {
    node.classList.remove('drop-before', 'drop-after', 'drop-into');
  });
}

function dropTarget(event, row) {
  const rect = event.currentTarget.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  const index = rows.findIndex((candidate) => candidate.id === row.id);
  return { after, beforeId: after ? rows[index + 1]?.id ?? null : row.id };
}

function reordersWithinDone(status) {
  return status === 'done' && rows.find((candidate) => candidate.id === dragging)?.status === 'done';
}

function makeDraggable(node, row) {
  node.draggable = true;
  node.addEventListener('dragstart', (event) => {
    dragging = row.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', row.id);
    node.classList.add('dragging');
  });
  node.addEventListener('dragend', () => {
    dragging = null;
    clearDropMarks();
    render();
  });
  node.addEventListener('dragover', (event) => {
    if (!dragging || dragging === row.id || reordersWithinDone(row.status)) return;
    event.preventDefault();
    clearDropMarks();
    if (row.status === 'done') document.querySelector('.group[data-status="done"]')?.classList.add('drop-into');
    else node.classList.add(dropTarget(event, row).after ? 'drop-after' : 'drop-before');
  });
  node.addEventListener('drop', (event) => {
    if (!dragging || dragging === row.id || reordersWithinDone(row.status)) return;
    event.preventDefault();
    const { beforeId } = dropTarget(event, row);
    post({ type: 'move', id: dragging, beforeId: beforeId === dragging ? null : beforeId, status: row.status });
  });
}

function makeGroupDropTarget(header, group, members) {
  header.addEventListener('dragover', (event) => {
    if (!dragging || reordersWithinDone(group.status)) return;
    event.preventDefault();
    clearDropMarks();
    header.classList.add('drop-into');
  });
  header.addEventListener('drop', (event) => {
    if (!dragging || reordersWithinDone(group.status)) return;
    event.preventDefault();
    const first = members.find((member) => member.id !== dragging);
    post({ type: 'move', id: dragging, beforeId: first?.id ?? null, status: group.status });
  });
}

function renderRow(row) {
  const node = el('div', `row${row.selected ? ' selected' : ''}${row.running ? '' : ' dormant-row'}${row.needsYou ? ' needs-you' : ''}${row.stale ? ' stale' : ''}`);
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  node.dataset.vscodeContext = JSON.stringify({ webviewSection: 'session', sessionId: row.id, preventDefaultContextMenuItems: true });
  node.appendChild(el('i', `dot ${dotClass(row)}`));

  const letter = TYPES.find((type) => type.key === row.type)?.letter ?? '';
  const badge = el('button', `badge ${row.type ?? 'none'}`, letter);
  badge.title = 'Set type';
  badge.setAttribute('aria-label', row.type ? `Type: ${row.type}. Change type` : 'Set type');
  badge.addEventListener('click', (event) => {
    event.stopPropagation();
    openTypeMenu(row, badge);
  });
  node.appendChild(badge);

  const text = el('div', 'text');
  const name = el('span', `name${row.named ? '' : ' unnamed'}`, shownName(row.name, row.type));
  if (row.notes) {
    const mark = svgIcon(ICONS.notes, 11, 'note-mark');
    mark.setAttribute('aria-label', 'Has notes');
    const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    tip.textContent = 'Has notes';
    mark.prepend(tip);
    name.appendChild(mark);
  }
  name.title = 'Double-click to rename';
  name.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    startRename(row.id);
  });
  text.appendChild(name);
  text.appendChild(metaElement(meta(row)));
  if (row.status === 'windingDown' && row.windDownUntil && row.statusChangedAt) {
    const total = Date.parse(row.windDownUntil) - Date.parse(row.statusChangedAt);
    const left = Date.parse(row.windDownUntil) - Date.now();
    const bar = el('div', 'wind-bar');
    const fill = el('div', 'wind-fill');
    fill.style.width = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
    bar.appendChild(fill);
    text.appendChild(bar);
  }
  node.appendChild(text);
  node.appendChild(hoverActions(row));

  const select = () => post({ type: 'select', id: row.id });
  node.addEventListener('click', select);
  node.addEventListener('keydown', (event) => {
    if (event.target !== node) return;
    if (event.key === 'Enter' || event.key === ' ') select();
    if (event.key === 'F2') startRename(row.id);
  });
  node.dataset.id = row.id;
  makeDraggable(node, row);
  return node;
}

function render() {
  if (renaming || dragging) return;
  renderChips();
  const searching = query.trim() !== '';
  const visible = rows.filter((row) => (filter === null || row.type === filter) && matchesQuery(row, query));
  const children = [];
  for (const group of GROUPS) {
    const members = visible.filter((row) => row.status === group.status);
    if (group.status === 'done') members.sort((a, b) => b.statusChangedAt.localeCompare(a.statusChangedAt));
    if (!members.length && searching) continue;
    const folded = collapsed[group.status] && !searching;
    const header = el('button', `group${folded ? ' collapsed' : ''}`);
    header.dataset.status = group.status;
    header.appendChild(svgIcon('M4 6l4 4 4-4', 10, 'chev'));
    header.appendChild(document.createTextNode(group.label));
    header.appendChild(el('span', 'count', String(members.length)));
    header.addEventListener('click', () => {
      collapsed[group.status] = !collapsed[group.status];
      persist();
      render();
    });
    makeGroupDropTarget(header, group, members);
    children.push(header);
    if (!folded) children.push(...members.map(renderRow));
  }
  if (!children.length) children.push(el('div', 'empty', 'No sessions match your search.'));
  else if (!rows.length) children.push(el('div', 'empty', 'No sessions yet. Start one above.'));
  document.getElementById('groups').replaceChildren(...children);

  const hasSelection = rows.some((row) => row.selected && row.running);
  document.getElementById('placeholder').hidden = hasSelection;
  document.getElementById('terminal').classList.toggle('hidden', !hasSelection);
  syncOrcha();
  syncNotes();
}

window.addEventListener('message', (event) => {
  const message = event.data;
  switch (message.type) {
    case 'state': {
      ensureTerminal(message.terminal);
      const json = JSON.stringify([message.rows, message.orcha]);
      if (json === lastRowsJson) break;
      lastRowsJson = json;
      rows = message.rows;
      orcha = message.orcha;
      render();
      sendSize();
      break;
    }
    case 'output':
      term?.write(message.data);
      break;
    case 'reset':
      term?.reset();
      break;
    case 'toggleList':
      setListHidden(!listHidden);
      break;
    case 'focusTerminal':
      term?.focus();
      break;
    case 'openNotes':
      openNotes(message.id);
      break;
    case 'linkResults':
      linkCallbacks.get(message.requestId)?.(message.valid);
      linkCallbacks.delete(message.requestId);
      break;
    case 'openTypeMenu': {
      const row = rows.find((candidate) => candidate.id === message.id);
      const badge = document.querySelector(`.row[data-id="${message.id}"] .badge`);
      if (row && badge) openTypeMenu(row, badge);
      break;
    }
    case 'startRename':
      startRename(message.id);
      break;
  }
});

const LIST_MIN_WIDTH = 180;
const LIST_HIDE_BELOW = 100;
const PANE_MIN_WIDTH = 240;

function applyList() {
  document.querySelector('.list').style.width = `${listWidth}px`;
  document.body.classList.toggle('list-hidden', listHidden);
}

function setListHidden(hidden) {
  listHidden = hidden;
  applyList();
  persist();
}

function startListResize(event) {
  if (event.button !== 0) return;
  const splitter = event.currentTarget;
  const left = document.querySelector('.list').getBoundingClientRect().left;
  splitter.setPointerCapture(event.pointerId);
  splitter.classList.add('dragging');
  document.body.classList.add('resizing');
  const move = (moveEvent) => {
    const width = moveEvent.clientX - left;
    if (width < LIST_HIDE_BELOW) return setListHidden(true);
    listWidth = Math.round(Math.min(Math.max(width, LIST_MIN_WIDTH), window.innerWidth - PANE_MIN_WIDTH));
    listHidden = false;
    applyList();
  };
  const stop = () => {
    splitter.removeEventListener('pointermove', move);
    splitter.classList.remove('dragging');
    document.body.classList.remove('resizing');
    persist();
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('lostpointercapture', stop, { once: true });
}

applyList();
document.getElementById('splitter').addEventListener('pointerdown', startListResize);
document.getElementById('splitter').addEventListener('dblclick', () => setListHidden(true));
document.getElementById('list-hide').addEventListener('click', () => setListHidden(true));
document.getElementById('list-show').addEventListener('click', () => setListHidden(false));
document.getElementById('new').addEventListener('click', () => post({ type: 'newSession' }));
const search = document.getElementById('search');
search.value = query;
search.addEventListener('input', () => {
  query = search.value;
  persist();
  render();
});
search.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !search.value) return;
  search.value = '';
  query = '';
  persist();
  render();
});
document.getElementById('more').addEventListener('click', () => post({ type: 'newSessionMenu' }));
document.getElementById('notes-toggle').addEventListener('click', () => {
  notesCollapsed = !notesCollapsed;
  persist();
  syncNotes(!notesCollapsed);
});
document.getElementById('orcha-toggle').addEventListener('click', () => {
  orchaCollapsed = !orchaCollapsed;
  persist();
  syncOrcha();
  term?.focus();
});
document.getElementById('notes-text').addEventListener('input', () => {
  clearTimeout(notesTimer);
  notesTimer = setTimeout(flushNotes, 500);
});
document.getElementById('notes-text').addEventListener('blur', flushNotes);
document.addEventListener('click', (event) => {
  if (!document.getElementById('type-menu').contains(event.target)) closeTypeMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeTypeMenu();
});
setInterval(() => {
  if (rows.some((row) => ['windingDown', 'waiting', 'done'].includes(row.status))) render();
}, 60000);

render();
post({ type: 'ready' });

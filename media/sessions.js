const vscode = acquireVsCodeApi();

const GROUPS = [
  { status: 'active', label: 'Active' },
  { status: 'hold', label: 'On hold', collapsed: true },
  { status: 'windingDown', label: 'Winding down' },
  { status: 'paused', label: 'Paused', collapsed: true },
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
  auth: 'Needs auth, see the session',
  done: 'Turn done',
  interrupted: 'Interrupted',
  idle: 'Idle',
};
const ICONS = {
  hold: 'M6 4v8 M10 4v8',
  paused: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11 M8 5v3l2 1.5',
  windingDown: 'M4.5 2.5h7 M4.5 13.5h7 M5 2.5c0 3 6 3 6 5.5s-6 2.5-6 5.5 M11 2.5c0 3-6 3-6 5.5',
  done: 'M3 8.5l3.2 3L13 4.5',
  active: 'M5 3.5l7 4.5-7 4.5z',
};
const SOURCE_ICONS = {
  slack: 'M6.5 2.5l-1.5 11 M11 2.5l-1.5 11 M3 6h10.5 M2.5 10h10.5',
  github: 'M5 5.5v5 M5 2.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M5 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M11 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3 M11 10.5V7a2 2 0 0 0-2-2H7.5 M9 3.5L7.5 5L9 6.5',
  notion: 'M3.5 2.5h9v11h-9z M6 11V5l4 6V5',
  link: 'M7 9a2.5 2.5 0 0 0 3.5 0l2-2a2.5 2.5 0 0 0-3.5-3.5l-.5.5 M9 7a2.5 2.5 0 0 0-3.5 0l-2 2a2.5 2.5 0 0 0 3.5 3.5l.5-.5',
};
const STATE_URGENCY = ['blocked', 'auth', 'working', 'background', 'interrupted', 'done', 'idle', 'dormant'];
const GROUP_COLORS = [
  ['--vscode-charts-blue', '#3794ff'],
  ['--vscode-charts-green', '#89d185'],
  ['--vscode-charts-orange', '#d18616'],
  ['--vscode-charts-purple', '#b180d7'],
  ['--vscode-charts-red', '#f14c4c'],
  ['--vscode-charts-yellow', '#cca700'],
];
const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

const saved = vscode.getState() || {};
let query = saved.query ?? '';
let collapsed = { ...Object.fromEntries(GROUPS.map((g) => [g.status, Boolean(g.collapsed)])), ...saved.collapsed };
let rows = [];
let lastRowsJson = '';
let orcha = null;
let brief = null;
let topic = null;
let topicsAvailable = false;
let reviewDesk = false;
let orchaMenuOpen = false;
let orchaMergedShown = false;
let orchaMenuFor = null;
let orchaNextExpanded = false;
let listWidth = saved.listWidth ?? 260;
let listHidden = saved.listHidden ?? false;
let renaming = null;
let dragging = null;
let todos = [];
let draggingTodo = null;
const todoInput = el('input', 'todo-add');
let selectedId = undefined;
let selectedFold = null;
let linkRequest = 0;
let hoveredLink = null;
const linkCallbacks = new Map();
const SHORTCUT_CODES = new Set(['KeyN', 'KeyH', 'KeyW', 'KeyD', 'KeyA', 'KeyT', 'KeyJ']);
const CYCLE_KEYS = {
  BracketLeft: -1,
  BracketRight: 1,
  '[': -1,
  '{': -1,
  ']': 1,
  '}': 1,
};
const MAC_EDITING_KEYS = [
  { meta: true, key: 'Backspace', send: '\x15' },
  { alt: true, key: 'Backspace', send: '\x17' },
  { meta: true, key: 'ArrowLeft', send: '\x01' },
  { meta: true, key: 'ArrowRight', send: '\x05' },
  { alt: true, key: 'ArrowLeft', send: '\x1bb' },
  { alt: true, key: 'ArrowRight', send: '\x1bf' },
  { meta: true, key: 'Enter', send: '\x1b\r' },
  { shift: true, key: 'Enter', send: '\x1b\r' },
  { ctrl: true, key: 'Enter', send: '\x1b[13;5u' },
];

function macEditingSequence(event) {
  const match = MAC_EDITING_KEYS.find(
    (binding) =>
      binding.key === event.key &&
      Boolean(binding.meta) === event.metaKey &&
      Boolean(binding.alt) === event.altKey &&
      Boolean(binding.shift) === event.shiftKey &&
      Boolean(binding.ctrl) === event.ctrlKey,
  );
  return match?.send;
}
const URL_PATTERN = /https?:\/\/[^\s<>"'`|)\]]*[^\s<>"'`|)\].,;:!?*_]/g;
// Claude breaks long words a column or two short of the right edge.
const WRAP_EDGE_SLACK = 3;
const FILE_PATTERN =/(?:~|\.{1,2})?\/?(?:[\w.@+-]+\/)+(?:[\w@+-][\w.@+-]*)?(?::\d+){0,2}|[\w@+-][\w.@+-]*\.[A-Za-z0-9]{1,10}(?::\d+){0,2}/g;
let term;
let fit;
let fontKey = '';
let terminalFont = { fontFamily: 'Menlo, monospace', fontSize: 12, lineHeight: 1 };

const persist = () => vscode.setState({ query, collapsed, listWidth, listHidden, usage: usageView.state() });
const post = (message) => vscode.postMessage(message);
const usageView = createUsageView({
  post,
  saved: saved.usage,
  persist: () => persist(),
  onClose: () => {
    repaintTerminal();
    term?.focus();
  },
  onUnit: () => render(),
});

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

function repaintTerminal() {
  requestAnimationFrame(() => {
    if (!term) return;
    sendSize();
    term.refresh(0, term.rows - 1);
  });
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
    const shortcut =
      event.key === 'F2' ||
      (event.ctrlKey && event.altKey && SHORTCUT_CODES.has(event.code)) ||
      cycleStep(event) !== 0;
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

function summaryTooltip(row) {
  const ago = formatIdle(row.summaryAt);
  return `${row.summary}\n${ago === 'just now' ? 'Summarised just now' : `Summarised ${ago} ago`}`;
}

function backAt(until) {
  const ms = Date.parse(until) - Date.now();
  if (ms < 24 * 3600_000) return `Back in ${formatRemaining(ms)}`;
  const date = new Date(until);
  const day = date.toLocaleDateString(undefined, { weekday: 'short' });
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return ms < 6 * 24 * 3600_000 ? `Back ${day} ${time}` : `Back ${day} ${date.getDate()}/${date.getMonth() + 1} ${time}`;
}

function meta(row) {
  if (row.status === 'done' && !row.running) return doneAgo(row.statusChangedAt);
  if (row.status === 'paused' && row.pausedUntil) return row.running ? backAt(row.pausedUntil) : `${backAt(row.pausedUntil)} · dormant`;
  if (!row.running) return 'Dormant · click to resume';
  if (row.stale && row.activityAt) return `Idle ${formatIdle(row.activityAt)} · wind down?`;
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
    row.status === 'paused'
      ? ['active', 'Back to active', () => post({ type: 'setStatus', id: row.id, status: 'active' })]
      : ['paused', 'Pause: back in Active at a set time', (button) => openPauseMenu(row, button)],
    row.status === 'windingDown'
      ? ['done', 'Mark done and stop Claude', () => post({ type: 'setStatus', id: row.id, status: 'done' })]
      : ['windingDown', 'Wind down: closes after a few hours without activity', () => post({ type: 'setStatus', id: row.id, status: 'windingDown' })],
  ];
  for (const [icon, label, run] of buttons) {
    const button = el('button', 'icon-button');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.appendChild(svgIcon(ICONS[icon]));
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      run(button);
    });
    bar.appendChild(button);
  }
  return bar;
}

function openTypeMenu(row, anchor) {
  const options = [...TYPES, { key: null, label: 'No type', letter: '' }];
  openMenu(anchor, options.map((option) => {
    const item = el('button', `menu-item${row.type === option.key ? ' current' : ''}`);
    item.appendChild(el('span', `badge ${option.key ?? 'none'}`, option.letter));
    item.appendChild(el('span', 'menu-label', option.label));
    return [item, () => post({ type: 'setType', id: row.id, value: option.key })];
  }));
}

function addDays(date, days, hours = 0, minutes = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, hours, minutes);
}

function nextMondayMorning(now) {
  const monday = addDays(now, (8 - now.getDay()) % 7, 8, 30);
  if (monday <= now) monday.setDate(monday.getDate() + 7);
  return monday;
}

const PAUSE_OPTIONS = [
  ['In 30 mins', (now) => new Date(now.getTime() + 30 * 60000)],
  ['In 1 hour', (now) => new Date(now.getTime() + 60 * 60000)],
  ['In 3 hours', (now) => new Date(now.getTime() + 180 * 60000)],
  ['Tomorrow at 08:30', (now) => addDays(now, 1, 8, 30)],
  ['Monday at 08:30', nextMondayMorning],
];

const PAUSE_TIMES = ['08:30', '13:00', '17:00'];

function pad(value) {
  return String(value).padStart(2, '0');
}

function clockTime(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dateValue(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function weekday(date) {
  return date.toLocaleDateString(undefined, { weekday: 'short' });
}

function pauseHint(date, now) {
  return date.toDateString() === now.toDateString() ? clockTime(date) : `${weekday(date)} ${clockTime(date)}`;
}

function openPauseMenu(row, anchor) {
  const now = new Date();
  openMenu(anchor, PAUSE_OPTIONS.map(([label, resolve]) => {
    const item = el('button', 'menu-item');
    item.append(el('span', 'menu-label', label), el('span', 'menu-hint', pauseHint(resolve(now), now)));
    return [item, () => post({ type: 'pause', id: row.id, at: resolve(new Date()).toISOString() })];
  }));
  const custom = el('button', 'menu-item');
  custom.appendChild(el('span', 'menu-label', 'Custom…'));
  custom.addEventListener('click', (event) => {
    event.stopPropagation();
    showCustomPause(row, anchor);
  });
  document.getElementById('type-menu').appendChild(custom);
}

function pauseDays(now) {
  const days = [['Today', dateValue(now)], ['Tomorrow', dateValue(addDays(now, 1))]];
  const mondayOffset = (8 - now.getDay()) % 7 || 7;
  for (let offset = 2; offset <= mondayOffset; offset++) {
    const day = addDays(now, offset);
    if (![0, 6].includes(day.getDay())) days.push([weekday(day), dateValue(day)]);
  }
  return days;
}

function showCustomPause(row, anchor) {
  const menu = document.getElementById('type-menu');
  const origin = { left: menu.style.left, top: menu.style.top };
  const now = new Date();
  const pick = { day: dateValue(addDays(now, 1)), time: '08:30' };

  const dayInput = el('input', 'pause-input');
  dayInput.type = 'date';
  dayInput.min = dateValue(now);
  dayInput.value = pick.day;
  dayInput.setAttribute('aria-label', 'Other day');
  const timeInput = el('input', 'pause-input');
  timeInput.type = 'time';
  timeInput.value = pick.time;
  timeInput.setAttribute('aria-label', 'Other time');
  const preview = el('div', 'pause-preview');
  preview.setAttribute('aria-live', 'polite');
  const button = el('button', 'menu-confirm', 'Pause');

  const resumeAt = () => {
    if (!pick.day || !pick.time) return null;
    const [year, month, day] = pick.day.split('-').map(Number);
    const [hours, minutes] = pick.time.split(':').map(Number);
    return new Date(year, month - 1, day, hours, minutes);
  };
  const chipsFor = (field, input, options) => options.map(([label, value]) => {
    const chip = el('button', 'chip', label);
    chip.dataset.value = value;
    chip.addEventListener('click', () => {
      pick[field] = value;
      input.value = value;
      update();
    });
    return chip;
  });
  const dayChips = chipsFor('day', dayInput, pauseDays(now));
  const timeChips = chipsFor('time', timeInput, PAUSE_TIMES.map((time) => [time, time]));
  const update = () => {
    for (const [chips, input, value] of [[dayChips, dayInput, pick.day], [timeChips, timeInput, pick.time]]) {
      for (const chip of chips) {
        chip.classList.toggle('on', chip.dataset.value === value);
        chip.setAttribute('aria-pressed', String(chip.dataset.value === value));
      }
      input.classList.toggle('on', !chips.some((chip) => chip.dataset.value === value));
    }
    const at = resumeAt();
    const valid = at !== null && at.getTime() > Date.now();
    preview.textContent = !at
      ? 'Pick a day and a time'
      : valid
        ? `Back ${weekday(at)} ${at.getDate()} ${at.toLocaleDateString(undefined, { month: 'short' })}, ${clockTime(at)}`
        : 'That time has already passed';
    preview.classList.toggle('invalid', !valid);
    button.disabled = !valid;
    return valid ? at : null;
  };
  dayInput.addEventListener('input', () => {
    pick.day = dayInput.value;
    update();
  });
  timeInput.addEventListener('input', () => {
    pick.time = timeInput.value;
    update();
  });
  const confirm = () => {
    const at = update();
    if (!at) return;
    closeTypeMenu();
    post({ type: 'pause', id: row.id, at: at.toISOString() });
  };
  button.addEventListener('click', confirm);

  const back = el('button', 'menu-back', '‹');
  back.title = 'Back';
  back.setAttribute('aria-label', 'Back to presets');
  back.addEventListener('click', (event) => {
    event.stopPropagation();
    openPauseMenu(row, anchor);
    Object.assign(menu.style, origin);
  });
  const head = el('div', 'pause-head');
  head.append(back, el('span', null, 'Pause until'));
  const dayRow = el('div', 'pause-chips');
  dayRow.append(...dayChips, dayInput);
  const timeRow = el('div', 'pause-chips');
  timeRow.append(...timeChips, timeInput);
  const panel = el('div', 'pause-panel');
  panel.append(head, el('div', 'pause-label', 'Day'), dayRow, el('div', 'pause-label', 'Time'), timeRow, preview, button);
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target === back || event.target.classList?.contains('chip')) return;
    event.preventDefault();
    confirm();
  });
  update();
  menu.replaceChildren(panel);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - rect.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(rect.top, window.innerHeight - rect.height - 4))}px`;
  button.focus();
}

function openMenu(anchor, entries) {
  const menu = document.getElementById('type-menu');
  menu.replaceChildren(
    ...entries.map(([item, choose]) => {
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTypeMenu();
        choose();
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

let placeholderKey = null;
let terminalShown = false;
let transcript = null;
let transcriptShown = null;

function doneCard(selected, compact) {
  const card = el('div', `done-card${compact ? ' compact' : ''}`);
  const head = el('div', 'done-head');
  head.appendChild(el('span', 'done-name', shownName(selected.name, selected.type)));
  head.appendChild(el('span', 'done-ago', doneAgo(selected.statusChangedAt)));
  const resume = el('button', 'done-resume', 'Resume');
  resume.addEventListener('click', () => post({ type: 'resume', id: selected.id }));
  if (compact) head.appendChild(resume);
  card.appendChild(head);
  if (selected.summary) card.appendChild(el('div', 'done-summary', selected.summary));
  if (!compact) card.appendChild(resume);
  return card;
}

function linkNode(text, open) {
  const link = el('span', 'log-link', text);
  link.addEventListener('click', open);
  return link;
}

function linkify(text, files) {
  const matches = [...text.matchAll(URL_PATTERN)].map((match) => ({ index: match.index, text: match[0], url: true }));
  for (const match of text.matchAll(FILE_PATTERN)) {
    const overlaps = matches.some((other) => match.index < other.index + other.text.length && other.index < match.index + match[0].length);
    if (files.has(match[0]) && !overlaps) matches.push({ index: match.index, text: match[0], url: false });
  }
  matches.sort((a, b) => a.index - b.index);
  const nodes = [];
  let at = 0;
  for (const match of matches) {
    if (match.index > at) nodes.push(document.createTextNode(text.slice(at, match.index)));
    nodes.push(linkNode(match.text, () => post(match.url ? { type: 'openLink', url: match.text } : { type: 'openFile', text: match.text })));
    at = match.index + match.text.length;
  }
  if (at < text.length) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}

function fileCandidates(text) {
  return [...text.matchAll(FILE_PATTERN)].map((match) => match[0]).filter((candidate) => candidate.includes('/') || candidate.includes(':'));
}

function fillLog(log, files) {
  const lines = [];
  if (transcript.omitted) lines.push(el('div', 'log-omitted', 'Earlier messages omitted'));
  for (const message of transcript.messages) {
    const line = el('div', `log-${message.kind}`);
    line.appendChild(el('span', 'log-mark', message.kind === 'user' ? '>' : '⏺'));
    const body = el('span', 'log-text');
    body.append(...linkify(message.text, files));
    line.appendChild(body);
    lines.push(line);
  }
  log.replaceChildren(...lines);
}

function showTranscript(log, id) {
  const fresh = log.dataset.id !== id;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
  const scrollTop = log.scrollTop;
  log.dataset.id = id;
  fillLog(log, new Set());
  log.scrollTop = fresh || atBottom ? log.scrollHeight : scrollTop;
  const candidates = [...new Set(transcript.messages.flatMap((message) => fileCandidates(message.text)))];
  if (!candidates.length) return;
  const shown = transcript;
  const requestId = ++linkRequest;
  linkCallbacks.set(requestId, (valid) => {
    if (transcript !== shown || !log.isConnected) return;
    const keep = log.scrollTop;
    fillLog(log, new Set(valid));
    log.scrollTop = keep;
  });
  post({ type: 'checkLinks', requestId, candidates });
}

function syncPlaceholder() {
  const selected = rows.find((row) => row.selected);
  const placeholder = document.getElementById('placeholder');
  const attached = Boolean(selected?.running);
  placeholder.hidden = attached;
  document.getElementById('terminal').classList.toggle('hidden', !attached);
  if (attached && !terminalShown) repaintTerminal();
  terminalShown = attached;
  if (attached) {
    placeholderKey = null;
    placeholder.replaceChildren();
    return;
  }
  const reading = selected?.status === 'done' && transcript?.id === selected.id && transcript.messages.length > 0;
  const key = JSON.stringify([selected?.id, selected && shownName(selected.name, selected.type), selected?.status, selected?.summary, selected?.statusChangedAt && doneAgo(selected.statusChangedAt), reading]);
  placeholder.classList.toggle('reading', reading);
  if (key !== placeholderKey) {
    placeholderKey = key;
    if (selected?.status !== 'done') {
      placeholder.replaceChildren('Pick a session, or start a new one.');
      return;
    }
    if (!reading) {
      placeholder.replaceChildren(doneCard(selected, false));
      return;
    }
    const card = doneCard(selected, true);
    const kept = placeholder.querySelector('.log');
    if (kept) placeholder.querySelector('.done-card').replaceWith(card);
    else {
      placeholder.replaceChildren(card, el('div', 'log'));
      transcriptShown = null;
    }
  }
  if (!reading || transcriptShown === transcript) return;
  transcriptShown = transcript;
  const log = placeholder.querySelector('.log');
  Object.assign(log.style, { fontFamily: terminalFont.fontFamily, fontSize: `${terminalFont.fontSize}px`, lineHeight: String(Math.max(1.35, terminalFont.lineHeight)) });
  showTranscript(log, selected.id);
}

function fillSourceLink(button, row) {
  const more = row.links.length - 1;
  const icon = svgIcon(SOURCE_ICONS[row.linkKind] ?? SOURCE_ICONS.link, 12);
  button.replaceChildren(...(more ? [icon, el('span', 'source-count', `+${more}`)] : [icon]));
  button.classList.toggle('multi', more > 0);
  button.title = row.links.join('\n');
  button.setAttribute('aria-label', more ? `Open one of ${row.links.length} links` : `Open ${row.links[0]}`);
}

function sourceLink(row) {
  const button = el('button', 'source-link');
  fillSourceLink(button, row);
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    post({ type: 'openLinks', id: row.id });
  });
  button.addEventListener('dblclick', (event) => event.stopPropagation());
  return button;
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

const WAITING_LABELS = { user: 'Your move', claude: "Claude's move", other: 'Waiting on others' };

function prNumber(pr) {
  const number = /\/pull\/(\d+)/.exec(pr.url)?.[1];
  return number ? `#${number}` : pr.url.replace(/^https?:\/\//, '');
}

const prFinished = (pr) => pr.state === 'merged' || pr.state === 'closed';

function finishedLabel(prs) {
  const closed = prs.filter((pr) => pr.state === 'closed').length;
  const merged = prs.length - closed;
  return [merged && `${merged} merged`, closed && `${closed} closed`].filter(Boolean).join(', ');
}

function orchaPrRow(pr) {
  const row = el('div', `orcha-pr${prFinished(pr) ? ' finished' : ''}`);
  row.appendChild(el('span', `pr-state ${pr.state ?? 'unknown'}`, pr.state ?? 'pr'));
  const open = el('button', 'orcha-pr-open');
  open.title = pr.url;
  const headline = pr.githubTitle ?? pr.title;
  open.appendChild(el('span', 'orcha-pr-title', headline ?? prNumber(pr)));
  if (headline) open.appendChild(el('span', 'orcha-pr-number', prNumber(pr)));
  if (pr.githubTitle && pr.title && pr.title !== pr.githubTitle) open.appendChild(el('span', 'orcha-pr-about', pr.title));
  open.addEventListener('click', () => post({ type: 'openLink', url: pr.url }));
  row.appendChild(open);
  if (reviewDesk && !prFinished(pr)) {
    const review = el('button', 'orcha-review', 'Review');
    review.title = `Review ${pr.url} in Review Desk`;
    review.addEventListener('click', () => {
      closeOrchaMenu();
      post({ type: 'reviewPr', url: pr.url });
    });
    row.appendChild(review);
  }
  return row;
}

function orchaMenuSection(label, children) {
  const section = el('div', 'orcha-section');
  section.appendChild(el('div', 'orcha-caption', label));
  section.append(...children);
  return section;
}

function orchaMenuSections() {
  const sections = [];
  if (orcha.blockers.length) {
    sections.push(orchaMenuSection('Blocked', orcha.blockers.map((blocker) => el('div', 'orcha-blocker', blocker))));
  }
  const openPrs = orcha.prs.filter((pr) => !prFinished(pr));
  const merged = orcha.prs.filter(prFinished);
  if (orcha.prs.length) {
    const children = openPrs.map(orchaPrRow);
    if (merged.length) {
      const toggle = el('button', 'orcha-merged-toggle', `${finishedLabel(merged)}, ${orchaMergedShown ? 'hide' : 'show'}`);
      toggle.addEventListener('click', () => {
        orchaMergedShown = !orchaMergedShown;
        syncOrcha();
      });
      children.push(toggle);
      if (orchaMergedShown) children.push(...merged.map(orchaPrRow));
    }
    sections.push(orchaMenuSection('Pull requests', children));
  }
  if (orcha.files.length) {
    const links = el('div', 'orcha-row');
    links.append(...orcha.files.map((file) => orchaLink(file.replace(/\.md$/, ''), `Open ${file}`, () => post({ type: 'openOrchaFile', file }))));
    sections.push(orchaMenuSection('Docs', [links]));
  }
  if (orcha.worktrees.length) {
    const worktrees = orcha.worktrees.map((worktree) => {
      const row = el('div', 'orcha-row');
      const name = el('span', 'orcha-worktree', worktree.split('/').pop());
      name.title = worktree;
      row.append(name, orchaLink('Open', `Open ${worktree} in a new window`, () => post({ type: 'openOrchaWorktree', path: worktree })));
      return row;
    });
    sections.push(orchaMenuSection(orcha.worktrees.length === 1 ? 'Worktree' : 'Worktrees', worktrees));
  }
  const written = orcha.updatedAt && formatIdle(orcha.updatedAt);
  const footer = [orcha.slug, orcha.stage, written && (written === 'just now' ? 'status written just now' : `status written ${written} ago`)].filter(Boolean);
  if (footer.length) sections.push(el('div', 'orcha-footer', footer.join(' · ')));
  return sections;
}

function closeOrchaMenu() {
  if (!orchaMenuOpen) return;
  orchaMenuOpen = false;
  syncOrcha();
}

function syncOrcha() {
  const panel = document.getElementById('orcha');
  const selected = rows.find((row) => row.selected);
  if (!orcha || !selected) {
    panel.hidden = true;
    return;
  }
  if (orchaMenuFor !== selected.id) {
    orchaMenuFor = selected.id;
    orchaMenuOpen = false;
    orchaMergedShown = false;
    orchaNextExpanded = false;
  }
  panel.hidden = false;
  const waiting = document.getElementById('orcha-waiting');
  waiting.hidden = !orcha.waitingOn;
  waiting.textContent = WAITING_LABELS[orcha.waitingOn] ?? '';
  waiting.className = `orcha-waiting ${orcha.waitingOn ?? ''}`;
  const next = document.getElementById('orcha-next');
  next.textContent = orcha.next ?? '';
  next.hidden = !orcha.next;
  next.title = orchaNextExpanded ? 'Click to shorten' : 'Click to show the whole next step';
  next.classList.toggle('expanded', orchaNextExpanded);
  next.setAttribute('aria-expanded', String(orchaNextExpanded));
  const marker = document.getElementById('orcha-blocked');
  marker.hidden = !orcha.blockers.length;
  marker.title = orcha.blockers.length ? `Blocked: ${orcha.blockers.join(' · ')}` : '';
  const openCount = orcha.prs.filter((pr) => !prFinished(pr)).length;
  document.getElementById('orcha-menu-label').textContent = openCount ? `${openCount} PR${openCount === 1 ? '' : 's'}` : orcha.prs.length ? 'PRs' : 'Details';
  const toggle = document.getElementById('orcha-menu-toggle');
  toggle.setAttribute('aria-expanded', String(orchaMenuOpen));
  toggle.classList.toggle('open', orchaMenuOpen);
  const menu = document.getElementById('orcha-menu');
  menu.hidden = !orchaMenuOpen;
  menu.replaceChildren(...(orchaMenuOpen ? orchaMenuSections() : []));
}

const BRIEF_LABELS = new Set(['About', 'Done', 'Stopped', 'Next']);

function briefLine(line) {
  const match = /^(\w+):\s*(.*)$/.exec(line);
  if (!match || !BRIEF_LABELS.has(match[1])) return el('div', 'brief-line', line);
  return orchaField(match[1], match[2]);
}

function syncBrief() {
  const panel = document.getElementById('brief');
  const shown = brief && rows.some((row) => row.selected && row.id === brief.id);
  panel.hidden = !shown;
  if (!shown) return;
  const body = brief.pending ? [el('div', 'brief-pending', 'Catching up on this session…')] : brief.text.split('\n').map(briefLine);
  document.getElementById('brief-body').replaceChildren(...body);
}

function cacheBadge(cache) {
  const tokens = tokenCount(cache.amount.tokens);
  const node = el('span', `cache-badge ${cache.state}`, cache.state === 'cold' ? `❄ ${tokens}` : `⏳ ${cache.minutesLeft}m`);
  node.title = cacheText(cache);
  return node;
}

function cacheText(cache) {
  const tokens = tokenCount(cache.amount.tokens);
  const usd = cache.amount.usd ? ` (≈${money(cache.amount.usd)})` : '';
  if (cache.state === 'cold') return `Cache expired. Your next message re-sends all ${tokens} tokens${usd}. Start a fresh session or /compact if you don't need this context.`;
  return `Cache expires in ${cache.minutesLeft} min. After that, the next message re-sends ${tokens} tokens${usd}.`;
}

function syncCache() {
  const panel = document.getElementById('cache');
  const row = rows.find((candidate) => candidate.selected);
  panel.hidden = !row?.cache;
  if (!row?.cache) return;
  panel.className = `cache-banner ${row.cache.state}`;
  document.getElementById('cache-body').textContent = cacheText(row.cache);
}

function syncTopic() {
  const panel = document.getElementById('topic');
  const shown = Boolean(topic) && rows.some((row) => row.selected);
  panel.hidden = !shown;
  if (!shown) return;
  document.getElementById('topic-chip').textContent = topic.name;
  const entries = topic.entries.map((entry) => orchaField(entry.kind, entry.text));
  document.getElementById('topic-entries').replaceChildren(...(entries.length ? entries : [el('div', 'brief-pending', 'No history yet.')]));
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

function refusesDrop(status) {
  return status === 'paused' || ((status === 'done' || status === 'windingDown') && rows.find((candidate) => candidate.id === dragging)?.status === status);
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
    if (!dragging || dragging === row.id || refusesDrop(row.status)) return;
    event.preventDefault();
    clearDropMarks();
    if (row.status === 'done' || row.status === 'windingDown') document.querySelector(`.group[data-status="${row.status}"]`)?.classList.add('drop-into');
    else node.classList.add(dropTarget(event, row).after ? 'drop-after' : 'drop-before');
  });
  node.addEventListener('drop', (event) => {
    if (!dragging || dragging === row.id || refusesDrop(row.status)) return;
    event.preventDefault();
    const { beforeId } = dropTarget(event, row);
    post({ type: 'move', id: dragging, beforeId: beforeId === dragging ? null : beforeId, status: row.status });
  });
}

function makeGroupDropTarget(header, group, members) {
  header.addEventListener('dragover', (event) => {
    if (!dragging || refusesDrop(group.status)) return;
    event.preventDefault();
    clearDropMarks();
    header.classList.add('drop-into');
  });
  header.addEventListener('drop', (event) => {
    if (!dragging || refusesDrop(group.status)) return;
    event.preventDefault();
    const first = members.find((member) => member.id !== dragging);
    post({ type: 'move', id: dragging, beforeId: first?.id ?? null, status: group.status });
  });
}

function groupKey(status, name) {
  return `${status}:${name}`;
}

function groupFolded(status, name) {
  return Boolean(collapsed[groupKey(status, name)]) && query.trim() === '';
}

function groupColor(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  const [variable, fallback] = GROUP_COLORS[hash % GROUP_COLORS.length];
  return `var(${variable}, ${fallback})`;
}

function typeKey(status, type) {
  return `${status}:type:${type}`;
}

function typeFolded(status, type) {
  return Boolean(collapsed[typeKey(status, type)]) && query.trim() === '';
}

function sectionBlocks(members) {
  const groups = [];
  const byName = new Map();
  for (const row of members.filter((member) => member.group)) {
    if (byName.has(row.group)) byName.get(row.group).members.push(row);
    else {
      const block = { name: row.group, members: [row] };
      byName.set(row.group, block);
      groups.push(block);
    }
  }
  const ungrouped = members.filter((member) => !member.group);
  const folders = TYPES.map((type) => ({ type, members: ungrouped.filter((row) => row.type === type.key) })).filter(
    (folder) => folder.members.length,
  );
  const loose = ungrouped.filter((row) => !TYPES.some((type) => type.key === row.type)).map((row) => ({ row }));
  return [...groups, ...folders, ...loose];
}

function mostUrgent(members) {
  const rank = (row) => STATE_URGENCY.indexOf(dotClass(row));
  return members.reduce((best, row) => (rank(row) < rank(best) ? row : best));
}

function makeFolderDropTarget(header, status, members, fields) {
  const refuses = () => {
    const draggedStatus = rows.find((candidate) => candidate.id === dragging)?.status;
    return !dragging || (draggedStatus !== status && refusesDrop(status));
  };
  header.addEventListener('dragover', (event) => {
    if (refuses()) return;
    event.preventDefault();
    clearDropMarks();
    header.classList.add('drop-into');
  });
  header.addEventListener('drop', (event) => {
    if (refuses()) return;
    event.preventDefault();
    const first = members.find((member) => member.id !== dragging);
    post({ type: 'move', id: dragging, beforeId: first?.id ?? null, status, ...fields });
  });
}

function renderSessionGroup(status, name, members) {
  const folded = groupFolded(status, name);
  const header = el('button', `cluster${folded ? ' collapsed' : ''}${members.some((row) => row.needsYou) ? ' needs-you' : ''}`);
  header.dataset.vscodeContext = JSON.stringify({ webviewSection: 'group', groupName: name, preventDefaultContextMenuItems: true });
  header.appendChild(svgIcon('M4 6l4 4 4-4', 10, 'chev'));
  const color = el('i', 'cluster-color');
  color.style.background = groupColor(name);
  header.appendChild(color);
  header.appendChild(el('span', 'cluster-name', name));
  header.appendChild(el('span', 'count', String(members.length)));
  const urgent = mostUrgent(members);
  const state = el('i', `dot ${dotClass(urgent)}`);
  state.title = urgent.running ? STATE_TEXT[urgent.state] ?? 'Running' : 'Dormant';
  header.appendChild(state);
  header.title = name;
  header.addEventListener('click', () => {
    const key = groupKey(status, name);
    collapsed[key] = !collapsed[key];
    persist();
    render();
  });
  makeFolderDropTarget(header, status, members, { group: name });
  const card = el('div', 'folder folder-group');
  card.style.setProperty('--folder-color', groupColor(name));
  card.append(header);
  if (!folded) card.append(...members.map(renderRow));
  return [card];
}

function renderTypeFolder(status, type, members) {
  const folded = typeFolded(status, type.key);
  const header = el('button', `cluster${folded ? ' collapsed' : ''}${members.some((row) => row.needsYou) ? ' needs-you' : ''}`);
  header.appendChild(svgIcon('M4 6l4 4 4-4', 10, 'chev'));
  header.appendChild(el('span', `badge ${type.key}`, type.letter));
  header.appendChild(el('span', 'cluster-name', type.label));
  header.appendChild(el('span', 'count', String(members.length)));
  const urgent = mostUrgent(members);
  const state = el('i', `dot ${dotClass(urgent)}`);
  state.title = urgent.running ? STATE_TEXT[urgent.state] ?? 'Running' : 'Dormant';
  header.appendChild(state);
  header.title = type.label;
  header.addEventListener('click', () => {
    const key = typeKey(status, type.key);
    collapsed[key] = !collapsed[key];
    persist();
    render();
  });
  makeFolderDropTarget(header, status, members, { sessionType: type.key });
  const card = el('div', 'folder folder-type');
  card.append(header);
  if (!folded) {
    const nodes = members.map((row) => renderRow(row));
    for (const node of nodes) node.classList.add('grouped');
    card.append(...nodes);
  }
  return [card];
}

function renderBlock(status, block) {
  if (block.row) return [renderRow(block.row)];
  if (block.type) return renderTypeFolder(status, block.type, block.members);
  return renderSessionGroup(status, block.name, block.members);
}

function renderRow(row) {
  const node = el('div', `row${row.selected ? ' selected' : ''}${row.running ? '' : ' dormant-row'}${row.needsYou ? ' needs-you' : ''}${row.stale ? ' stale' : ''}${row.cache ? ` cache-${row.cache.state}` : ''}${row.group ? ' grouped' : ''}`);
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  node.dataset.vscodeContext = JSON.stringify({
    webviewSection: 'session',
    sessionId: row.id,
    plannerTopics: topicsAvailable,
    topicLinked: row.topicLinked,
    grouped: Boolean(row.group),
    orcha: row.orcha,
    preventDefaultContextMenuItems: true,
  });
  if (row.summary) node.title = summaryTooltip(row);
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
  const name = el('span', `name${row.named ? '' : ' unnamed'}`);
  name.appendChild(el('span', 'name-text', shownName(row.name, row.type)));
  if (row.links.length) name.appendChild(sourceLink(row));
  name.title = row.summary ? `${summaryTooltip(row)}\nDouble-click to rename` : 'Double-click to rename';
  name.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    startRename(row.id);
  });
  text.appendChild(name);
  text.appendChild(metaElement(meta(row)));
  if (row.topicSuggestion) text.appendChild(topicSuggestion(row));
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
  if (row.cache) node.appendChild(cacheBadge(row.cache));
  node.appendChild(hoverActions(row));

  const select = () => post({ type: 'select', id: row.id, via: 'click' });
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

function suggestionButton(label, title, onClick) {
  const button = el('button', 'orcha-link', label);
  button.title = title;
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  button.addEventListener('dblclick', (event) => event.stopPropagation());
  return button;
}

function topicSuggestion(row) {
  const { topicId, name } = row.topicSuggestion;
  const line = el('div', 'topic-suggest');
  const question = el('span', 'topic-suggest-text');
  question.append('Part of ', el('b', '', name), '?');
  question.title = `Part of ${name}?`;
  line.append(
    question,
    suggestionButton('Link', `Link this session to ${name}`, () => post({ type: 'linkTopic', id: row.id, topicId })),
    el('span', 'orcha-sep', '·'),
    suggestionButton('Other topic…', 'Pick another planner topic', () => post({ type: 'pickTopic', id: row.id })),
    el('span', 'orcha-sep', '·'),
    suggestionButton('✕', 'Not this topic', () => post({ type: 'dismissTopicSuggestion', id: row.id, topicId })),
  );
  return line;
}

function shownGroups() {
  const searching = query.trim() !== '';
  const visible = rows.filter((row) => matchesQuery(row, query));
  return GROUPS.flatMap((group) => {
    const members = visible.filter((row) => row.status === group.status);
    if (group.status === 'done') members.sort((a, b) => b.statusChangedAt.localeCompare(a.statusChangedAt));
    if (group.status === 'windingDown') members.sort((a, b) => (b.windDownUntil ?? '').localeCompare(a.windDownUntil ?? ''));
    if (group.status === 'paused') members.sort((a, b) => (a.pausedUntil ?? '').localeCompare(b.pausedUntil ?? ''));
    if (!members.length && searching) return [];
    return [{ group, members, folded: collapsed[group.status] && !searching }];
  });
}

function cycleStep(event) {
  if (!event.metaKey || !event.shiftKey || event.ctrlKey || event.altKey) return 0;
  return CYCLE_KEYS[event.code] ?? CYCLE_KEYS[event.key] ?? 0;
}

window.addEventListener(
  'keydown',
  (event) => {
    if (event.ctrlKey && event.altKey && !event.metaKey && event.code === 'KeyB') {
      event.preventDefault();
      event.stopPropagation();
      closeTypeMenu();
      setListHidden(!listHidden);
      return;
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'KeyW') {
      event.preventDefault();
      event.stopPropagation();
      closeTypeMenu();
      const selected = rows.find((row) => row.selected);
      if (selected && selected.status !== 'done' && selected.status !== 'windingDown') {
        post({ type: 'setStatus', id: selected.id, status: 'windingDown' });
      }
      return;
    }
    const step = cycleStep(event);
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    closeTypeMenu();
    cycleSession(step);
  },
  true,
);

function openSessionIds() {
  return shownGroups()
    .filter(({ group, folded }) => group.status !== 'done' && group.status !== 'paused' && !folded)
    .flatMap(({ group, members }) =>
      sectionBlocks(members).flatMap((block) => {
        if (block.row) return [block.row.id];
        const folded = block.type ? typeFolded(group.status, block.type.key) : groupFolded(group.status, block.name);
        return folded ? [] : block.members.map((row) => row.id);
      }),
    );
}

function advanceFrom(id) {
  const ids = openSessionIds();
  const index = ids.indexOf(id);
  const next = index === -1 ? undefined : ids[index + 1] ?? ids[index - 1];
  if (next) post({ type: 'select', id: next, via: 'advance' });
}

function unfoldSelectedGroup() {
  const selected = rows.find((row) => row.selected);
  const id = selected?.id ?? null;
  const typed = selected && TYPES.some((type) => type.key === selected.type);
  const key = !selected ? null : selected.group ? groupKey(selected.status, selected.group) : typed ? typeKey(selected.status, selected.type) : null;
  if (id === selectedId && key === selectedFold) return;
  const firstSighting = selectedId === undefined;
  selectedId = id;
  selectedFold = key;
  if (firstSighting) return;
  if (!key || !collapsed[key]) return;
  collapsed[key] = false;
  persist();
}

function cycleSession(step) {
  const ids = openSessionIds();
  if (!ids.length) return;
  const index = ids.indexOf(rows.find((row) => row.selected)?.id);
  const next = index === -1 ? (step > 0 ? 0 : ids.length - 1) : (index + step + ids.length) % ids.length;
  if (next !== index) post({ type: 'select', id: ids[next], via: 'cycle' });
}

todoInput.type = 'text';
todoInput.placeholder = 'Add a to-do';
todoInput.setAttribute('aria-label', 'Add a to-do');
todoInput.spellcheck = false;
todoInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || !todoInput.value.trim()) return;
  post({ type: 'todoAdd', text: todoInput.value });
  todoInput.value = '';
});

function makeTodoDraggable(node, todo) {
  node.draggable = true;
  node.addEventListener('dragstart', (event) => {
    draggingTodo = todo.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', todo.id);
    node.classList.add('dragging');
  });
  node.addEventListener('dragend', () => {
    draggingTodo = null;
    clearDropMarks();
    render();
  });
  const after = (event) => {
    const rect = node.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };
  node.addEventListener('dragover', (event) => {
    if (!draggingTodo || draggingTodo === todo.id) return;
    event.preventDefault();
    clearDropMarks();
    node.classList.add(after(event) ? 'drop-after' : 'drop-before');
  });
  node.addEventListener('drop', (event) => {
    if (!draggingTodo || draggingTodo === todo.id) return;
    event.preventDefault();
    post(
      after(event)
        ? { type: 'todoMove', id: draggingTodo, afterId: todo.id }
        : { type: 'todoMove', id: draggingTodo, beforeId: todo.id },
    );
  });
}

function renderTodo(todo) {
  const node = el('div', 'row todo');
  const tick = el('button', 'todo-tick');
  tick.title = 'Done';
  tick.setAttribute('aria-label', `Done: ${todo.text}`);
  tick.appendChild(svgIcon(ICONS.done, 10));
  tick.addEventListener('click', () => post({ type: 'todoDone', id: todo.id }));
  node.appendChild(tick);
  const text = el('div', 'text');
  const label = el(todo.sessionId ? 'button' : 'span', `todo-text${todo.sessionId ? ' linked' : ''}`, todo.text);
  label.title = todo.text;
  if (todo.sessionId) label.addEventListener('click', () => post({ type: 'select', id: todo.sessionId, via: 'todo' }));
  text.appendChild(label);
  if (todo.sessionName) text.appendChild(el('span', 'meta', todo.sessionName));
  node.appendChild(text);
  makeTodoDraggable(node, todo);
  return node;
}

function renderTodos() {
  const folded = Boolean(collapsed.todos);
  const header = el('button', `group${folded ? ' collapsed' : ''}`);
  header.appendChild(svgIcon('M4 6l4 4 4-4', 10, 'chev'));
  header.appendChild(document.createTextNode('To do'));
  header.appendChild(el('span', 'count', String(todos.length)));
  header.addEventListener('click', () => {
    collapsed.todos = !folded;
    persist();
    render();
  });
  if (folded) return [header];
  const add = el('div', 'todo-add-wrap');
  add.appendChild(todoInput);
  return [header, ...todos.map((todo) => renderTodo(todo)), add];
}

function render() {
  if (renaming || dragging || draggingTodo) return;
  const children = [];
  for (const { group, members, folded } of shownGroups()) {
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
    if (folded) continue;
    for (const block of sectionBlocks(members)) children.push(...renderBlock(group.status, block));
  }
  if (!children.length) children.push(el('div', 'empty', 'No sessions match your search.'));
  else if (!rows.length) children.push(el('div', 'empty', 'No sessions yet. Start one above.'));
  const typing = document.activeElement === todoInput;
  document.getElementById('groups').replaceChildren(...children, ...renderTodos());
  if (typing) todoInput.focus();

  syncPlaceholder();
  syncOrcha();
  syncTopic();
  syncBrief();
  syncCache();
}

window.addEventListener('message', (event) => {
  const message = event.data;
  switch (message.type) {
    case 'state': {
      ensureTerminal(message.terminal);
      terminalFont = message.terminal;
      const json = JSON.stringify([message.rows, message.orcha, message.brief, message.topic, message.topicsAvailable, message.reviewDesk, message.todos]);
      if (json === lastRowsJson) break;
      lastRowsJson = json;
      rows = message.rows;
      orcha = message.orcha;
      brief = message.brief;
      topic = message.topic;
      topicsAvailable = message.topicsAvailable;
      reviewDesk = message.reviewDesk;
      todos = message.todos;
      unfoldSelectedGroup();
      render();
      sendSize();
      break;
    }
    case 'output':
      term?.write(message.data);
      break;
    case 'transcript':
      transcript = message;
      if (message.id === rows.find((row) => row.selected)?.id) syncPlaceholder();
      break;
    case 'reset':
      term?.write('\x1bc');
      break;
    case 'focusTerminal':
      term?.focus();
      break;
    case 'repaint':
      repaintTerminal();
      break;
    case 'cycleSession':
      cycleSession(message.step);
      break;
    case 'toggleList':
      setListHidden(!listHidden);
      break;
    case 'advanceFrom':
      advanceFrom(message.id);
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
    case 'usage':
      usageView.update(message);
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
function toggleOrchaNext() {
  orchaNextExpanded = !orchaNextExpanded;
  syncOrcha();
  sendSize();
}
document.getElementById('orcha-next').addEventListener('click', () => {
  toggleOrchaNext();
  term?.focus();
});
document.getElementById('orcha-next').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  toggleOrchaNext();
});
document.getElementById('orcha-menu-toggle').addEventListener('click', () => {
  orchaMenuOpen = !orchaMenuOpen;
  syncOrcha();
});
document.getElementById('topic-chip').addEventListener('click', () => post({ type: 'openTopic' }));
document.getElementById('brief-close').addEventListener('click', () => {
  if (brief) post({ type: 'dismissBrief', id: brief.id });
  brief = null;
  syncBrief();
  sendSize();
  term?.focus();
});
document.addEventListener('click', (event) => {
  if (!document.getElementById('type-menu').contains(event.target)) closeTypeMenu();
  if (event.target.isConnected && !document.getElementById('orcha').contains(event.target)) closeOrchaMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeTypeMenu();
  closeOrchaMenu();
});
setInterval(() => {
  if (rows.some((row) => ['windingDown', 'done', 'paused'].includes(row.status))) render();
}, 60000);

render();
post({ type: 'ready' });

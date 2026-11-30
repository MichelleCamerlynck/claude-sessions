const USAGE_RANGES = [0, 7, 30, 90];
const USAGE_HISTORY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const USAGE_CAUSES = {
  start: 'Session start',
  idle: 'Idle past TTL',
  compaction: 'Compaction',
  modelSwitch: 'Model switch',
  other: 'Other',
};
const USAGE_COST_TYPES = [
  ['write', 'Cache write'],
  ['read', 'Cache read'],
  ['output', 'Output'],
  ['input', 'Input'],
];
const USAGE_MODELS = [
  ['opus', 'Opus'],
  ['sonnet', 'Sonnet'],
  ['haiku', 'Haiku'],
  ['fable', 'Fable'],
  ['other', 'Other'],
];
const USAGE_TOP_TABS = [
  ['sessions', 'Sessions'],
  ['items', 'Items'],
  ['groups', 'Groups'],
];
const SVG_NS = 'http://www.w3.org/2000/svg';
const WAKE_TOOLTIP = 'Cache expired. Your next message re-sends all of it.';

function createUsageView({ post, saved, persist, onClose, onUnit }) {
  let unit = saved?.unit === 'tok' ? 'tok' : 'usd';
  let range = USAGE_RANGES.includes(saved?.range) ? saved.range : 30;
  let offset = 0;
  let chart = saved?.chart === 'model' ? 'model' : 'type';
  let topTab = USAGE_TOP_TABS.some(([key]) => key === saved?.top) ? saved.top : 'sessions';
  let report = null;
  let scanning = null;
  let error = null;
  let isOpen = false;
  const root = document.getElementById('usage');

  const h = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const s = (parent, tag, attrs, text) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  const value = (amount) => (unit === 'usd' ? amount.usd : amount.tokens);
  const fmt = (amount) => (unit === 'usd' ? money(amount.usd) : tokenCount(amount.tokens));
  const percent = (fraction) => `${Math.round(fraction * 100)}%`;

  function state() {
    return { unit, range, chart, top: topTab };
  }

  function open() {
    isOpen = true;
    root.hidden = false;
    document.body.classList.add('usage-open');
    load();
    render();
    root.querySelector('.usage-back')?.focus();
  }

  function load() {
    post({ type: 'loadUsage', rangeDays: range, offset });
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    root.hidden = true;
    document.body.classList.remove('usage-open');
    post({ type: 'closeUsage' });
    onClose();
  }

  function update(message) {
    if (message.report) report = message.report;
    scanning = message.scanning ?? null;
    error = message.error ?? null;
    if (isOpen) render();
  }

  function setUnit(next) {
    unit = next;
    persist();
    render();
    onUnit();
  }

  function segmented(label, options, current, onPick) {
    const group = h('div', 'usage-seg');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    for (const [key, text] of options) {
      const button = h('button', key === current ? 'on' : '', text);
      button.setAttribute('aria-pressed', String(key === current));
      button.addEventListener('click', () => onPick(key));
      group.appendChild(button);
    }
    return group;
  }

  function periodLabel() {
    if (!offset) return range ? `Last ${range} days` : 'Today';
    if (!range) {
      const day = new Date();
      day.setDate(day.getDate() - offset);
      return day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    }
    const to = Date.now() - offset * range * DAY_MS;
    return `${shortDate(to - range * DAY_MS)} – ${shortDate(to)}`;
  }

  function stepButton(label, path, next, disabled) {
    const button = h('button', 'icon-button');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.disabled = disabled;
    button.appendChild(svgIcon(path, 14));
    button.addEventListener('click', () => {
      offset = next;
      load();
      render();
      document.querySelector(`[aria-label="${label}"]:not(:disabled)`)?.focus();
    });
    return button;
  }

  function periodNav() {
    const nav = h('div', 'usage-period');
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', 'Period');
    const max = maxOffset(range);
    nav.append(
      stepButton('Earlier period', 'M10 4l-4 4 4 4', offset + 1, offset >= max),
      h('span', 'usage-period-label', periodLabel()),
      stepButton('Later period', 'M6 4l4 4-4 4', offset - 1, offset <= 0),
    );
    return nav;
  }

  function header() {
    const head = h('header', 'usage-head');
    const back = h('button', 'icon-button usage-back');
    back.title = 'Back to sessions';
    back.setAttribute('aria-label', 'Back to sessions');
    back.appendChild(svgIcon('M10 4l-4 4 4 4', 14));
    back.addEventListener('click', close);
    head.append(
      back,
      h('h1', '', 'Token usage'),
      segmented('Show costs in', [['usd', '$'], ['tok', 'Tokens']], unit, setUnit),
    );
    if (maxOffset(range)) head.appendChild(periodNav());
    head.appendChild(
      segmented(
        'Time range',
        USAGE_RANGES.map((days) => [days, days ? `${days}d` : 'Today']),
        range,
        (days) => {
          range = days;
          offset = 0;
          persist();
          load();
          render();
          document.querySelector('[aria-label="Time range"] [aria-pressed="true"]')?.focus();
        },
      ),
    );
    return head;
  }

  function block(title, more) {
    const node = h('div', 'usage-blk');
    const heading = h('h2', '', title);
    if (more) {
      const extra = typeof more === 'string' ? h('span', 'usage-more', more) : more;
      extra.classList.add('usage-more');
      heading.appendChild(extra);
    }
    node.appendChild(heading);
    return node;
  }

  function note(text) {
    return h('p', 'usage-q', text);
  }

  function table(widths, heads, rows) {
    const node = h('table', 'usage-table');
    const cols = h('colgroup');
    for (const width of widths) {
      const col = h('col');
      col.style.width = width;
      cols.appendChild(col);
    }
    const head = h('tr');
    for (const [text, right] of heads) head.appendChild(h('th', right ? 'r' : '', text));
    const body = h('tbody');
    for (const row of rows) body.appendChild(row);
    const thead = h('thead');
    thead.appendChild(head);
    node.append(cols, thead, body);
    return node;
  }

  function cell(content, className) {
    const td = h('td', className);
    if (content instanceof Node) td.appendChild(content);
    else td.textContent = content;
    if (typeof content === 'string') td.title = content;
    return td;
  }

  function jump(id) {
    post({ type: 'select', id, via: 'usage' });
    close();
  }

  function tiles() {
    const { tiles: t } = report;
    const tile = (key, main, sub, extra) => {
      const node = h('div', `usage-tile${extra ? ` ${extra}` : ''}`);
      node.append(h('span', 'k', key), h('span', 'v', main), h('span', 's', sub));
      return node;
    };
    const node = h('div', 'usage-tiles');
    node.append(
      tile('Spend', fmt(t.spend), unit === 'usd' ? (report.rangeDays ? `~${money(t.perDay.usd)}/day · API-equivalent` : report.offset ? 'API-equivalent' : 'Since midnight · API-equivalent') : `${percent(t.readShare)} cache read`),
      tile('Rewrites', fmt(t.rewrites), `${percent(t.rewriteShare)} of Opus cache writes`, 'alert'),
      tile('Fable', fmt(t.fable), `${percent(t.fableMainShare)} from switched sessions`, 'warn'),
      tile('Context', tokenCount(t.avgContext), 'avg per request'),
    );
    return node;
  }

  function wakeBlock() {
    const rows = report.wake;
    const node = block('Wake-up cost', `${rows.length} session${rows.length === 1 ? '' : 's'}`);
    if (!rows.length) {
      node.appendChild(note('Every open session still has a warm cache.'));
      return node;
    }
    node.appendChild(note(WAKE_TOOLTIP));
    const statusText = (row) => {
      const label = row.status === 'paused' ? 'Paused' : row.status === 'hold' ? 'On hold' : 'Idle';
      return `${label} ${age(row.idleMs)}`;
    };
    const body = rows.map((row) => {
      const tr = h('tr', 'usage-link-row');
      tr.addEventListener('click', () => jump(row.id));
      const action = h('button', 'usage-lnk', row.orcha ? 'Start fresh' : 'Open');
      action.title = row.orcha ? 'End this conversation and start a fresh session on the same orcha item' : 'Jump to the session';
      action.addEventListener('click', (event) => {
        event.stopPropagation();
        if (row.orcha) post({ type: 'freshOrcha', id: row.id });
        else jump(row.id);
      });
      tr.append(cell(row.name), cell(h('span', 'usage-pill', statusText(row))), cell(fmt(row.amount), 'r'), cell(action, 'r'));
      return tr;
    });
    node.appendChild(table(['40%', '22%', '15%', '23%'], [['Session'], ['Status'], ['To wake', true], ['', true]], body));
    return node;
  }

  function niceMax(max) {
    if (max <= 0) return 1;
    const power = 10 ** Math.floor(Math.log10(max));
    return [1, 2, 2.5, 5, 10].map((step) => step * power).find((candidate) => candidate >= max);
  }

  function axisLabel(v) {
    return unit === 'usd' ? money(v) : tokenCount(v);
  }

  function grid(svg, x0, x1, y0, y1, max) {
    for (const tick of [0, max / 2, max]) {
      const y = y1 - (tick / max) * (y1 - y0);
      s(svg, 'line', { x1: x0, x2: x1, y1: y, y2: y, class: 'usage-grid' });
      s(svg, 'text', { x: x0 - 5, y: y + 3, 'text-anchor': 'end' }, axisLabel(tick));
    }
  }

  function spendBlock() {
    const series = chart === 'type' ? USAGE_COST_TYPES : USAGE_MODELS;
    const partOf = (bucket, key) => value(chart === 'type' ? bucket.byType[key] : bucket.byModel[key]);
    const shown = series.filter(([key]) => key !== 'other' || report.buckets.some((bucket) => partOf(bucket, key) > 0));
    const node = block('Spend over time', segmented('Group spend', [['type', 'By cost type'], ['model', 'By model']], chart, (next) => {
      chart = next;
      persist();
      render();
    }));
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 620 124');
    svg.setAttribute('width', '100%');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', chart === 'type' ? 'Spend per period stacked by cost type' : 'Spend per period stacked by model');
    const buckets = report.buckets;
    const totals = buckets.map((bucket) => shown.reduce((acc, [key]) => acc + partOf(bucket, key), 0));
    const max = niceMax(Math.max(0, ...totals));
    const x0 = 44;
    const x1 = 615;
    const y0 = 6;
    const y1 = 100;
    const step = (x1 - x0) / Math.max(1, buckets.length);
    const width = Math.min(60, step * 0.7);
    const labelEvery = buckets.length > 8 ? 2 : 1;
    grid(svg, x0, x1, y0, y1, max);
    buckets.forEach((bucket, i) => {
      const x = x0 + i * step + (step - width) / 2;
      let y = y1;
      for (const [key, label] of shown) {
        const part = partOf(bucket, key);
        const height = (part / max) * (y1 - y0);
        if (height <= 0) continue;
        y -= height;
        const rect = s(svg, 'rect', { x, y, width, height, class: `usage-fill-${key}` });
        s(rect, 'title', {}, `${bucket.label}: ${label} ${axisLabel(part)}`);
      }
      if (i % labelEvery === 0 || bucket.partial) {
        s(svg, 'text', { x: x + width / 2, y: 116, 'text-anchor': 'middle' }, bucket.label + (bucket.partial && labelEvery === 1 ? ' (so far)' : ''));
      }
    });
    node.appendChild(svg);
    const legend = h('div', 'usage-legend');
    for (const [key, label] of shown) {
      const item = h('span');
      item.append(h('i', `usage-swatch usage-fill-${key}`), label);
      legend.appendChild(item);
    }
    node.appendChild(legend);
    return node;
  }

  function rewriteBlock() {
    const { rewrites } = report;
    const node = block('Why the cache was rewritten');
    node.appendChild(note(`Opus main, ${rewrites.count} events, ${unit === 'usd' ? money(rewrites.amount.usd) : `${tokenCount(rewrites.amount.tokens)} tokens rewritten`}`));
    const causes = rewrites.causes.filter((cause) => cause.count > 0);
    const max = Math.max(0, ...causes.map((cause) => value(cause.amount)));
    for (const cause of causes) {
      const row = h('div', 'usage-hbar');
      const label = h('span', 'usage-hbar-label', USAGE_CAUSES[cause.cause]);
      label.appendChild(h('span', 'usage-count', ` ${cause.count}`));
      label.title = `${USAGE_CAUSES[cause.cause]}: ${cause.count} rewrites`;
      const track = h('div', 'usage-track');
      const fill = h('div', 'usage-fill-write');
      fill.style.width = `${max ? (value(cause.amount) / max) * 100 : 0}%`;
      track.appendChild(fill);
      row.append(label, track, h('span', 'n', fmt(cause.amount)));
      node.appendChild(row);
    }
    if (!causes.length) node.appendChild(note('No full-context rewrites in this range.'));
    return node;
  }

  function contextBlock() {
    const node = block('Spend by context size');
    node.appendChild(note('Right side = old context re-carried'));
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 300 100');
    svg.setAttribute('width', '100%');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Spend share by context size');
    const total = report.contextSizes.reduce((acc, size) => acc + value(size.amount), 0);
    const shares = report.contextSizes.map((size) => (total ? value(size.amount) / total : 0));
    const max = Math.max(0.01, ...shares);
    const x0 = 4;
    const x1 = 296;
    const y0 = 14;
    const y1 = 84;
    const width = 44;
    const step = (x1 - x0) / shares.length;
    s(svg, 'line', { x1: x0, x2: x1, y1, y2: y1, class: 'usage-grid' });
    report.contextSizes.forEach((size, i) => {
      const height = (shares[i] / max) * (y1 - y0);
      const x = x0 + i * step + (step - width) / 2;
      s(svg, 'rect', { x, y: y1 - height, width, height, rx: 2, class: i >= 2 ? 'usage-fill-write' : 'usage-fill-read' });
      s(svg, 'text', { x: x + width / 2, y: y1 - height - 3, 'text-anchor': 'middle', class: 'usage-strong' }, percent(shares[i]));
      s(svg, 'text', { x: x + width / 2, y: 96, 'text-anchor': 'middle' }, size.label);
    });
    node.appendChild(svg);
    return node;
  }

  function topBlock() {
    const tabs = h('span', 'usage-tabs');
    USAGE_TOP_TABS.forEach(([key, label], i) => {
      if (i) tabs.appendChild(document.createTextNode(' · '));
      const button = h('button', key === topTab ? 'on' : '', label);
      button.addEventListener('click', () => {
        topTab = key;
        persist();
        render();
      });
      tabs.appendChild(button);
    });
    const node = block(`Top ${USAGE_TOP_TABS.find(([key]) => key === topTab)[1].toLowerCase()}`, tabs);
    const rows = report.top[topTab];
    if (!rows.length) {
      node.appendChild(note(topTab === 'items' ? 'No sessions linked to an orcha item in this range.' : topTab === 'groups' ? 'No grouped sessions in this range.' : 'No sessions in this range.'));
      return node;
    }
    const body = rows.map((row) => {
      const tr = h('tr', row.id ? 'usage-link-row' : '');
      if (row.id) tr.addEventListener('click', () => jump(row.id));
      tr.append(cell(row.name), cell(fmt(row.amount), 'r'), cell(tokenCount(row.peak), 'r'), cell(String(row.rewrites), 'r'), cell(percent(value(row.subagentShare)), 'r'));
      return tr;
    });
    node.appendChild(table(['42%', '16%', '14%', '14%', '14%'], [['Name'], [unit === 'usd' ? 'Cost' : 'Tokens', true], ['Peak', true], ['Rewrites', true], ['Subagents', true]], body));
    if (topTab === 'sessions') {
      const footer = note(`Top ${rows.length} = ${percent(value(report.top.topShare))} of spend. Click a row to jump to the session.`);
      footer.classList.add('usage-foot');
      node.appendChild(footer);
    }
    return node;
  }

  function fableBlock() {
    const week = report.fableWeek;
    const node = block('Fable this week');
    const reset = new Date(week.resetAt);
    const resetLabel = `${reset.toLocaleDateString('en-US', { weekday: 'short' })} ${reset.toTimeString().slice(0, 5)}`;
    node.appendChild(note(`Resets ${resetLabel} · ${fmt(week.total)} so far this week`));
    const total = value(week.total);
    const split = h('div', 'usage-split');
    const main = h('div', 'usage-fill-crit');
    const sub = h('div', 'usage-fill-read');
    main.style.width = `${total ? (value(week.main) / total) * 100 : 0}%`;
    sub.style.width = `${total ? (value(week.subagent) / total) * 100 : 0}%`;
    split.append(main, sub);
    const legend = h('div', 'usage-legend');
    const item = (className, label, amount) => {
      const span = h('span');
      span.append(h('i', `usage-swatch ${className}`), `${label} ${fmt(amount)}`);
      return span;
    };
    legend.append(item('usage-fill-crit', 'Switched', week.main), item('usage-fill-read', 'Subagents', week.subagent));
    node.append(split, legend);
    if (week.biggest) {
      const biggest = note(`Biggest: "${week.biggest.name}", ${week.biggest.requests} requests on Fable.`);
      biggest.classList.add('usage-foot');
      node.appendChild(biggest);
    }
    return node;
  }

  function baselineBlock() {
    const { baseline } = report;
    const node = block('Baseline per start');
    node.appendChild(note(unit === 'usd' ? `Tokens before you type · ~${money(baseline.perStart.usd)} per start` : `Tokens before you type · ~${tokenCount(baseline.perStart.tokens)} per start`));
    const points = baseline.weeks.filter((week) => week.median > 0);
    if (points.length < 2) {
      node.appendChild(note('Not enough fresh sessions yet for a trend.'));
      return node;
    }
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 300 80');
    svg.setAttribute('width', '100%');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Median baseline context per week');
    const max = niceMax(Math.max(...points.map((point) => point.median)));
    const x0 = 30;
    const x1 = 290;
    const y0 = 8;
    const y1 = 62;
    const step = (x1 - x0) / (points.length - 1);
    for (const tick of [0, max]) {
      const y = y1 - (tick / max) * (y1 - y0);
      s(svg, 'line', { x1: x0, x2: x1, y1: y, y2: y, class: 'usage-grid' });
      s(svg, 'text', { x: x0 - 5, y: y + 3, 'text-anchor': 'end' }, tokenCount(tick));
    }
    const xy = points.map((point, i) => [x0 + i * step, y1 - (point.median / max) * (y1 - y0)]);
    const line = xy.map((p) => p.join(',')).join(' L');
    s(svg, 'path', { d: `M${line} L${x1},${y1} L${x0},${y1} Z`, class: 'usage-area' });
    s(svg, 'path', { d: `M${line}`, class: 'usage-line' });
    const last = xy[xy.length - 1];
    const change = (points[points.length - 1].median - points[0].median) / points[0].median;
    s(svg, 'circle', { cx: last[0], cy: last[1], r: 3, class: 'usage-dot' });
    s(svg, 'text', { x: last[0] - 5, y: last[1] - 6, 'text-anchor': 'end', class: 'usage-strong' }, `${tokenCount(points[points.length - 1].median)}, ${change >= 0 ? '+' : ''}${percent(change)}`);
    s(svg, 'text', { x: x0, y: 76 }, points[0].label);
    s(svg, 'text', { x: x1, y: 76, 'text-anchor': 'end' }, points[points.length - 1].label);
    node.appendChild(svg);
    return node;
  }

  function subagentBlock() {
    const { subagents } = report;
    const saving = subagents.sonnetSavingPerMonth;
    const more = saving >= 1 ? (unit === 'usd' ? `Opus → Sonnet would save ~${money(saving)}/mo` : `Opus → Sonnet: same tokens, ~${money(saving)}/mo less`) : undefined;
    const node = block('Subagents', more);
    if (!subagents.rows.length) {
      node.appendChild(note('No subagent runs in this range.'));
      return node;
    }
    const label = (model) => USAGE_MODELS.find(([key]) => key === model)?.[1] ?? model;
    const body = subagents.rows.map((row) => {
      const tr = h('tr');
      tr.append(cell(row.type), cell(label(row.model)), cell(String(row.runs), 'r'), cell(fmt(row.perRun), 'r'));
      return tr;
    });
    node.appendChild(table(['46%', '18%', '16%', '20%'], [['Type'], ['Model'], ['Runs', true], ['Per run', true]], body));
    return node;
  }

  function scanningBody() {
    const body = h('div', 'usage-scanning');
    if (error) {
      body.append(h('p', '', 'Could not read the transcripts.'), h('p', 'usage-q', error.split('\n')[0]));
      return body;
    }
    const fraction = scanning && scanning.total ? scanning.done / scanning.total : 0;
    body.appendChild(h('p', '', `Scanning transcripts… ${Math.round(fraction * 100)}%`));
    const bar = h('div', 'usage-track usage-progress');
    const fill = h('div', 'usage-fill-read');
    fill.style.width = `${fraction * 100}%`;
    bar.appendChild(fill);
    body.append(bar, note('The first scan reads every transcript once. Later opens only read what was added.'));
    return body;
  }

  function two(...blocks) {
    const node = h('div', 'usage-two');
    node.append(...blocks);
    return node;
  }

  function render() {
    if (!isOpen) return;
    const scrollTop = root.scrollTop;
    const body = h('div', 'usage-body');
    if (!report) {
      body.appendChild(scanningBody());
    } else {
      body.append(
        tiles(),
        ...(report.offset ? [] : [wakeBlock()]),
        spendBlock(),
        two(rewriteBlock(), contextBlock()),
        topBlock(),
        two(fableBlock(), baselineBlock()),
        subagentBlock(),
      );
      if (report.rangeDays !== range || report.offset !== offset) body.classList.add('usage-stale');
    }
    root.replaceChildren(header(), body);
    root.scrollTop = scrollTop;
  }

  document.getElementById('usage-open').addEventListener('click', open);
  document.addEventListener('keydown', (event) => {
    if (isOpen && event.key === 'Escape') close();
  });

  return { state, update, open, close, isOpen: () => isOpen };
}

function maxOffset(range) {
  return range ? Math.floor(USAGE_HISTORY_DAYS / range) - 1 : USAGE_HISTORY_DAYS - 1;
}

function shortDate(t) {
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function money(usd) {
  if (usd === 0) return '$0';
  if (usd >= 10) return `$${Math.round(usd).toLocaleString('en-US')}`;
  return `$${usd.toFixed(2)}`;
}

function tokenCount(tokens) {
  if (tokens >= 1e9) return `${(tokens / 1e9).toFixed(1)}B`;
  if (tokens >= 1e8) return `${Math.round(tokens / 1e6)}M`;
  if (tokens >= 1e6) return `${(tokens / 1e6).toFixed(1)}M`;
  if (tokens >= 1e3) return `${Math.round(tokens / 1e3)}k`;
  return String(Math.round(tokens));
}

function age(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

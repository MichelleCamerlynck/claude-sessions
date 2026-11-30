import { HOUR_MS, MAX_AGE_DAYS, Request, RewriteCause, UsageRow } from './scan';

export interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

export type Prices = Record<string, Price>;

export const DEFAULT_PRICES: Prices = {
  opus: { input: 4, output: 20, cacheRead: 0.2 },
  sonnet: { input: 2, output: 10, cacheRead: 0.1 },
  haiku: { input: 0.1, output: 0.5, cacheRead: 0.01 },
  fable: { input: 8, output: 40, cacheRead: 0.2 },
};

export const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number] | 'other';
const COST_TYPES = ['input', 'write', 'read', 'output'] as const;
type CostType = (typeof COST_TYPES)[number];
const CAUSES: RewriteCause[] = ['start', 'idle', 'compaction', 'modelSwitch', 'other'];
const CONTEXT_SIZES: [string, number][] = [
  ['<50k', 50_000],
  ['50-100k', 100_000],
  ['100-200k', 200_000],
  ['200k+', Infinity],
];
const DAY_MS = 24 * HOUR_MS;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TOP_ROWS = 10;
const BASELINE_MIN_DAYS = 49;

export interface Amount {
  usd: number;
  tokens: number;
}

export interface SessionInfo {
  id: string;
  claudeSessionId: string;
  name: string;
  orchaSlug?: string;
  group?: string;
  status: string;
  busy: boolean;
}

export interface ReportOptions {
  now: number;
  rangeDays: number;
  offset: number;
  prices: Prices;
  sessions: SessionInfo[];
  titles: Record<string, string>;
  fableReset: { day: string; time: string };
}

export interface TopRow {
  name: string;
  id?: string;
  amount: Amount;
  peak: number;
  rewrites: number;
  subagentShare: Amount;
}

export interface UsageReport {
  rangeDays: number;
  offset: number;
  requests: number;
  tiles: {
    spend: Amount;
    perDay: Amount;
    readShare: number;
    rewrites: Amount;
    rewriteShare: number;
    fable: Amount;
    fableMainShare: number;
    avgContext: number;
  };
  wake: { id: string; name: string; status: string; idleMs: number; amount: Amount; orcha: boolean }[];
  buckets: { start: number; label: string; partial: boolean; byType: Record<CostType, Amount>; byModel: Record<ModelFamily, Amount> }[];
  daily: boolean;
  rewrites: { count: number; amount: Amount; causes: { cause: RewriteCause; count: number; amount: Amount }[] };
  contextSizes: { label: string; amount: Amount }[];
  top: { sessions: TopRow[]; items: TopRow[]; groups: TopRow[]; topShare: Amount };
  fableWeek: { resetAt: number; total: Amount; main: Amount; subagent: Amount; biggest?: { name: string; requests: number } };
  baseline: { median: number; perStart: Amount; weeks: { start: number; label: string; median: number }[] };
  subagents: { rows: { type: string; model: string; runs: number; perRun: Amount; total: Amount }[]; sonnetSavingPerMonth: number };
}

export function priceFor(model: string, prices: Prices): Price | undefined {
  const lower = model.toLowerCase();
  const key = Object.keys(prices)
    .filter((name) => lower.includes(name.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  return key ? prices[key] : undefined;
}

export function familyOf(model: string): ModelFamily {
  const lower = model.toLowerCase();
  return MODEL_FAMILIES.find((family) => lower.includes(family)) ?? 'other';
}

function tokenParts(request: Request): Record<CostType, number> {
  return { input: request.input, write: request.write5m + request.write1h, read: request.read, output: request.output };
}

function costParts(request: Request, price: Price | undefined): Record<CostType, number> {
  if (!price) return { input: 0, write: 0, read: 0, output: 0 };
  const scale = (request.fast ? 2 : 1) / 1e6;
  return {
    input: request.input * price.input * scale,
    write: (request.write5m * 1.25 + request.write1h * 2) * price.input * scale,
    read: request.read * price.cacheRead * scale,
    output: request.output * price.output * scale,
  };
}

function zero(): Amount {
  return { usd: 0, tokens: 0 };
}

function add(target: Amount, usd: number, tokens: number): void {
  target.usd += usd;
  target.tokens += tokens;
}

function sum(parts: Record<CostType, number>): number {
  return parts.input + parts.write + parts.read + parts.output;
}

function share(part: Amount, whole: Amount): Amount {
  return { usd: whole.usd ? part.usd / whole.usd : 0, tokens: whole.tokens ? part.tokens / whole.tokens : 0 };
}

function scaled(amount: Amount, factor: number): Amount {
  return { usd: amount.usd * factor, tokens: amount.tokens * factor };
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function startOfDay(t: number): number {
  const date = new Date(t);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function startOfWeek(t: number): number {
  const date = new Date(startOfDay(t));
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
}

type Granularity = 'hour' | 'day' | 'week';

function bucketStarts(from: number, to: number, granularity: Granularity): number[] {
  const starts: number[] = [];
  const date = new Date(granularity === 'week' ? startOfWeek(from) : startOfDay(from));
  while (date.getTime() < to) {
    starts.push(date.getTime());
    if (granularity === 'hour') date.setHours(date.getHours() + 1);
    else date.setDate(date.getDate() + (granularity === 'day' ? 1 : 7));
  }
  return starts;
}

function bucketIndex(starts: number[], t: number): number {
  let index = -1;
  for (let i = 0; i < starts.length && starts[i] <= t; i++) index = i;
  return index;
}

function dayLabel(t: number): string {
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function hourLabel(t: number): string {
  return new Date(t).toTimeString().slice(0, 5);
}

export function maxOffset(rangeDays: number): number {
  return rangeDays ? Math.floor(MAX_AGE_DAYS / rangeDays) - 1 : MAX_AGE_DAYS - 1;
}

function period(now: number, rangeDays: number, offset: number): { from: number; to: number } {
  if (rangeDays) {
    const to = now - offset * rangeDays * DAY_MS;
    return { from: to - rangeDays * DAY_MS, to };
  }
  const start = new Date(startOfDay(now));
  start.setDate(start.getDate() - offset);
  if (!offset) return { from: start.getTime(), to: now };
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { from: start.getTime(), to: end.getTime() };
}

export function lastReset(now: number, day: string, time: string): number {
  const target = WEEKDAYS.indexOf(day.toLowerCase());
  const [hours, minutes] = time.split(':').map(Number);
  const date = new Date(now);
  date.setHours(hours || 0, minutes || 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() - (target < 0 ? 1 : target) + 7) % 7));
  if (date.getTime() > now) date.setDate(date.getDate() - 7);
  return date.getTime();
}

export function lastMainRequests(rows: UsageRow[]): Map<string, Request> {
  const last = new Map<string, Request>();
  for (const row of rows) {
    if (row.agent) continue;
    const previous = last.get(row.session);
    if (!previous || row.t > previous.t) last.set(row.session, row);
  }
  return last;
}

export function rewarmCost(last: Request, prices: Prices): Amount {
  const price = priceFor(last.model, prices);
  const usd = price ? (last.ctx * price.input * 2 * (last.fast ? 2 : 1)) / 1e6 : 0;
  return { usd, tokens: last.ctx };
}

export function wakeUpCost(last: Request | undefined, prices: Prices, now: number): Amount | null {
  if (!last || now - last.t <= last.ttlMs) return null;
  return rewarmCost(last, prices);
}

interface SessionTotals {
  amount: Amount;
  subagent: Amount;
  peak: number;
  rewrites: number;
}

function topRows(groups: Map<string, SessionTotals>, name: (key: string) => string, id: (key: string) => string | undefined): TopRow[] {
  return [...groups.entries()]
    .sort((a, b) => b[1].amount.usd - a[1].amount.usd || b[1].amount.tokens - a[1].amount.tokens)
    .slice(0, TOP_ROWS)
    .map(([key, totals]) => ({
      name: name(key),
      id: id(key),
      amount: totals.amount,
      peak: totals.peak,
      rewrites: totals.rewrites,
      subagentShare: share(totals.subagent, totals.amount),
    }));
}

function mergeTotals(target: SessionTotals | undefined, totals: SessionTotals): SessionTotals {
  if (!target) return { amount: { ...totals.amount }, subagent: { ...totals.subagent }, peak: totals.peak, rewrites: totals.rewrites };
  add(target.amount, totals.amount.usd, totals.amount.tokens);
  add(target.subagent, totals.subagent.usd, totals.subagent.tokens);
  target.peak = Math.max(target.peak, totals.peak);
  target.rewrites += totals.rewrites;
  return target;
}

export function buildReport(rows: UsageRow[], options: ReportOptions): UsageReport {
  const { now, rangeDays, prices } = options;
  const offset = Math.min(Math.max(0, Math.floor(options.offset)), maxOffset(rangeDays));
  const today = rangeDays === 0;
  const { from, to } = period(now, rangeDays, offset);
  const days = today ? 1 : rangeDays;
  const sessionsById = new Map(options.sessions.map((session) => [session.claudeSessionId, session]));
  const daily = rangeDays <= 7;
  const starts = bucketStarts(from, to, today ? 'hour' : daily ? 'day' : 'week');
  const buckets: UsageReport['buckets'] = starts.map((start, i) => ({
    start,
    label: today ? hourLabel(start) : dayLabel(start),
    partial: offset === 0 && i === starts.length - 1,
    byType: { input: zero(), write: zero(), read: zero(), output: zero() },
    byModel: { opus: zero(), sonnet: zero(), haiku: zero(), fable: zero(), other: zero() },
  }));
  const total = zero();
  let readTokens = 0;
  let contextSum = 0;
  let requests = 0;
  let opusMainWrites = 0;
  const rewriteTotal = zero();
  const causes = new Map(CAUSES.map((cause) => [cause, { count: 0, amount: zero() }]));
  let rewriteCount = 0;
  const contextSizes = CONTEXT_SIZES.map(([label]) => ({ label, amount: zero() }));
  const fableRange = zero();
  const fableMain = zero();
  const resetAt = lastReset(now, options.fableReset.day, options.fableReset.time);
  const fableWeekMain = zero();
  const fableWeekSub = zero();
  const fableBySession = new Map<string, number>();
  const sessionTotals = new Map<string, SessionTotals>();
  const subagentGroups = new Map<string, { type: string; model: string; runs: Set<string>; total: Amount; opusUsd: number; sonnetUsd: number }>();
  const baselineFrom = Math.min(period(now, rangeDays, 0).from, now - BASELINE_MIN_DAYS * DAY_MS);
  const baselineStarts = bucketStarts(baselineFrom, now, 'week');
  const baselineByWeek = baselineStarts.map(() => [] as number[]);
  const baselineInRange: number[] = [];
  const baselineCostInRange: number[] = [];

  for (const row of rows) {
    const price = priceFor(row.model, prices);
    const family = familyOf(row.model);
    if (row.fresh && !row.agent) {
      const week = row.t >= baselineFrom ? bucketIndex(baselineStarts, row.t) : -1;
      if (week >= 0) baselineByWeek[week].push(row.ctx);
      if (row.t >= from && row.t < to) {
        baselineInRange.push(row.ctx);
        baselineCostInRange.push(price ? (row.ctx * price.input * 2) / 1e6 : 0);
      }
    }
    const costs = costParts(row, price);
    const tokens = tokenParts(row);
    const usd = sum(costs);
    const tokenTotal = sum(tokens);
    if (family === 'fable' && row.t >= resetAt) {
      add(row.agent ? fableWeekSub : fableWeekMain, usd, tokenTotal);
      if (!row.agent) fableBySession.set(row.session, (fableBySession.get(row.session) ?? 0) + 1);
    }
    if (row.t < from || row.t >= to) continue;

    requests++;
    add(total, usd, tokenTotal);
    readTokens += row.read;
    contextSum += row.ctx;
    const bucket = buckets[bucketIndex(starts, row.t)];
    if (bucket) {
      for (const type of COST_TYPES) add(bucket.byType[type], costs[type], tokens[type]);
      add(bucket.byModel[family], usd, tokenTotal);
    }
    const size = CONTEXT_SIZES.findIndex(([, limit]) => row.ctx < limit);
    add(contextSizes[size].amount, usd, tokenTotal);
    if (family === 'fable') {
      add(fableRange, usd, tokenTotal);
      if (!row.agent) add(fableMain, usd, tokenTotal);
    }
    if (family === 'opus' && !row.agent) {
      opusMainWrites += tokens.write;
      if (row.rewrite) {
        rewriteCount++;
        add(rewriteTotal, costs.write, tokens.write);
        const cause = causes.get(row.rewrite)!;
        cause.count++;
        add(cause.amount, costs.write, tokens.write);
      }
    }

    const totals = sessionTotals.get(row.session) ?? { amount: zero(), subagent: zero(), peak: 0, rewrites: 0 };
    sessionTotals.set(row.session, totals);
    add(totals.amount, usd, tokenTotal);
    if (row.agent) add(totals.subagent, usd, tokenTotal);
    else if (row.rewrite) totals.rewrites++;
    totals.peak = Math.max(totals.peak, row.ctx);

    if (row.agent) {
      const type = row.agentType ?? 'unknown';
      const key = `${type}\u0000${family}`;
      const group = subagentGroups.get(key) ?? { type, model: family, runs: new Set<string>(), total: zero(), opusUsd: 0, sonnetUsd: 0 };
      subagentGroups.set(key, group);
      group.runs.add(row.agent);
      add(group.total, usd, tokenTotal);
      if (family === 'opus') {
        group.opusUsd += usd;
        group.sonnetUsd += sum(costParts(row, prices.sonnet));
      }
    }
  }

  const nameOf = (session: string) =>
    sessionsById.get(session)?.name ?? options.titles[session]?.replace(/\s+/g, ' ').trim() ?? session.slice(0, 8);
  const byKey = (key: (session: string) => string | undefined) => {
    const groups = new Map<string, SessionTotals>();
    for (const [session, totals] of sessionTotals) {
      const name = key(session);
      if (name) groups.set(name, mergeTotals(groups.get(name), totals));
    }
    return groups;
  };
  const sessions = topRows(sessionTotals, nameOf, (session) => sessionsById.get(session)?.id);
  const topTotal = sessions.reduce((acc, row) => ({ usd: acc.usd + row.amount.usd, tokens: acc.tokens + row.amount.tokens }), zero());

  const lastRequests = lastMainRequests(rows);
  const wake = options.sessions
    .filter((session) => session.status !== 'done' && !session.busy)
    .flatMap((session) => {
      const last = lastRequests.get(session.claudeSessionId);
      const amount = wakeUpCost(last, prices, now);
      return last && amount ? [{ id: session.id, name: session.name, status: session.status, idleMs: now - last.t, amount, orcha: Boolean(session.orchaSlug) }] : [];
    })
    .sort((a, b) => b.amount.usd - a.amount.usd || b.amount.tokens - a.amount.tokens);

  const biggestFable = [...fableBySession.entries()].sort((a, b) => b[1] - a[1])[0];
  const subagentRows = [...subagentGroups.values()].sort((a, b) => b.total.usd - a.total.usd || b.total.tokens - a.total.tokens);
  const saving = subagentRows.reduce((acc, group) => acc + group.opusUsd - group.sonnetUsd, 0);

  return {
    rangeDays,
    offset,
    requests,
    tiles: {
      spend: total,
      perDay: scaled(total, 1 / days),
      readShare: total.tokens ? readTokens / total.tokens : 0,
      rewrites: rewriteTotal,
      rewriteShare: opusMainWrites ? rewriteTotal.tokens / opusMainWrites : 0,
      fable: fableRange,
      fableMainShare: fableRange.usd ? fableMain.usd / fableRange.usd : 0,
      avgContext: requests ? contextSum / requests : 0,
    },
    wake,
    buckets,
    daily,
    rewrites: { count: rewriteCount, amount: rewriteTotal, causes: CAUSES.map((cause) => ({ cause, ...causes.get(cause)! })) },
    contextSizes,
    top: {
      sessions,
      items: topRows(byKey((session) => sessionsById.get(session)?.orchaSlug), (key) => key, () => undefined),
      groups: topRows(byKey((session) => sessionsById.get(session)?.group), (key) => key, () => undefined),
      topShare: share(topTotal, total),
    },
    fableWeek: {
      resetAt,
      total: { usd: fableWeekMain.usd + fableWeekSub.usd, tokens: fableWeekMain.tokens + fableWeekSub.tokens },
      main: fableWeekMain,
      subagent: fableWeekSub,
      biggest: biggestFable && { name: nameOf(biggestFable[0]), requests: biggestFable[1] },
    },
    baseline: {
      median: median(baselineInRange),
      perStart: { usd: median(baselineCostInRange), tokens: median(baselineInRange) },
      weeks: baselineStarts.map((start, i) => ({ start, label: dayLabel(start), median: median(baselineByWeek[i]) })),
    },
    subagents: {
      rows: subagentRows.slice(0, 8).map((group) => ({
        type: group.type,
        model: group.model,
        runs: group.runs.size,
        total: group.total,
        perRun: scaled(group.total, 1 / group.runs.size),
      })),
      sonnetSavingPerMonth: (saving * 30) / days,
    },
  };
}

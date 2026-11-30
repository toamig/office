import { providerLabel } from "./catalogue";
import type { LimitWindow, ProviderLimits, UsageData, UsageFact, UsageTotals } from "./usage";

/*
 * The Usage page and the usage popover, as pure functions: who used what, in which group, and how much of
 * the total each is. Colour follows the group (a fixed order), never a rank; shares are of weighted tokens,
 * because cache reads swamp the raw count (Everyday 4.1).
 */

export type UsageGroupId = "chats" | "pipelines" | "workflows" | "upkeep" | "brief" | "other";

export interface UsageGroup {
  id: UsageGroupId;
  label: string;
  /** The CSS variable of the series colour. */
  color: string;
  kinds: readonly string[];
}

/** The five groups in their fixed order, then Other. */
export const USAGE_GROUPS: readonly UsageGroup[] = [
  { id: "chats", label: "Your chats and sessions", color: "var(--series-1)", kinds: ["chat"] },
  { id: "pipelines", label: "Pipelines", color: "var(--series-2)", kinds: ["builder"] },
  { id: "workflows", label: "Workflows and routines", color: "var(--series-3)", kinds: ["workflow", "cloud"] },
  { id: "upkeep", label: "Brain upkeep", color: "var(--series-4)", kinds: ["recorder", "learning", "router", "upkeep"] },
  { id: "brief", label: "Morning brief", color: "var(--series-5)", kinds: ["brief"] },
  { id: "other", label: "Other", color: "var(--series-other)", kinds: ["other"] },
];

/** The group a kind of usage belongs to; a kind nobody listed is Other. */
export function groupOf(kind: string): UsageGroup {
  return USAGE_GROUPS.find((group) => group.kinds.includes(kind)) ?? USAGE_GROUPS[USAGE_GROUPS.length - 1]!;
}

/** What each kind of token counts for in a share: uncached input 1, cache write 1.25, cache read 0.1, output 5. */
export const USAGE_WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 } as const;

type Counts = Pick<UsageFact, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">;

/** The weighted tokens of a row of counts. For Codex the cached part is already apart from its input. */
export function weightedTokens(counts: Counts): number {
  return counts.inputTokens * USAGE_WEIGHTS.input + counts.cacheWriteTokens * USAGE_WEIGHTS.cacheWrite
    + counts.cacheReadTokens * USAGE_WEIGHTS.cacheRead + counts.outputTokens * USAGE_WEIGHTS.output;
}

export type UsageRange = "today" | "week" | "month";
export const USAGE_RANGES: ReadonlyArray<{ id: UsageRange; label: string; days: number }> = [
  { id: "today", label: "Today", days: 1 }, { id: "week", label: "7 days", days: 7 }, { id: "month", label: "30 days", days: 30 },
];

export interface UsageFilter {
  range: UsageRange;
  /** A provider id, or "" for all of them. */
  provider: string;
}

/** The facts inside the range and provider; `days` is the data's own list of days, oldest first. */
export function filterFacts(data: UsageData, filter: UsageFilter): UsageFact[] {
  const span = USAGE_RANGES.find((range) => range.id === filter.range)?.days ?? 30;
  const inside = new Set(data.days.slice(-span));
  return data.facts.filter((fact) => inside.has(fact.day) && (!filter.provider || fact.provider === filter.provider));
}

interface Sum {
  weighted: number;
  tokens: number;
  turns: number;
  /** The cost the programs reported; null when none of the rows reported one. */
  costUsd: number | null;
}

const blank = (): Sum => ({ weighted: 0, tokens: 0, turns: 0, costUsd: null });

function addTo(sum: Sum, fact: UsageFact): void {
  sum.weighted += weightedTokens(fact);
  sum.tokens += fact.inputTokens + fact.outputTokens + fact.cacheReadTokens + fact.cacheWriteTokens;
  sum.turns += fact.turns;
  if (fact.costUsd !== null) sum.costUsd = (sum.costUsd ?? 0) + fact.costUsd;
}

export interface GroupShare extends Sum {
  group: UsageGroup;
  /** 0 to 1 of the weighted tokens of all the facts shown. */
  share: number;
}

/** The share of each group, in the fixed order; a group that used nothing is left out. */
export function groupShares(facts: readonly UsageFact[]): GroupShare[] {
  const sums = new Map<UsageGroupId, Sum>();
  for (const fact of facts) {
    const group = groupOf(fact.kind);
    const sum = sums.get(group.id) ?? blank();
    addTo(sum, fact);
    sums.set(group.id, sum);
  }
  const total = [...sums.values()].reduce((all, sum) => all + sum.weighted, 0);
  return USAGE_GROUPS.flatMap((group) => {
    const sum = sums.get(group.id);
    return sum && sum.weighted > 0 ? [{ ...sum, group, share: total > 0 ? sum.weighted / total : 0 }] : [];
  });
}

/** "42%", and "under 1%" for a share too small to round to one. */
export function percentLabel(share: number): string {
  const percent = share * 100;
  return percent > 0 && percent < 1 ? "under 1%" : `${Math.round(percent)}%`;
}

export interface ProjectUsage extends Sum {
  key: string;
  label: string;
  share: number;
  /** Weighted tokens by group, in the fixed order, so the row's bar can be split in the group colours. */
  split: Array<{ group: UsageGroup; weighted: number }>;
  link: string | null;
}

const NO_PROJECT = "No project";

/** The projects ranked by weighted tokens: the top few, then the rest folded into "Other projects". */
export function projectUsage(facts: readonly UsageFact[], names: UsageData["projects"], top = 8): ProjectUsage[] {
  const byProject = new Map<string, UsageFact[]>();
  for (const fact of facts) byProject.set(fact.projectId ?? "", [...(byProject.get(fact.projectId ?? "") ?? []), fact]);
  const total = facts.reduce((all, fact) => all + weightedTokens(fact), 0);
  const build = (key: string, label: string, rows: readonly UsageFact[], link: string | null): ProjectUsage => {
    const sum = blank();
    const split = new Map<UsageGroupId, number>();
    for (const row of rows) {
      addTo(sum, row);
      const group = groupOf(row.kind).id;
      split.set(group, (split.get(group) ?? 0) + weightedTokens(row));
    }
    return {
      ...sum, key, label, share: total > 0 ? sum.weighted / total : 0, link,
      split: USAGE_GROUPS.flatMap((group) => split.get(group.id) ? [{ group, weighted: split.get(group.id)! }] : []),
    };
  };
  const ranked = [...byProject].map(([key, rows]) =>
    build(key, key ? names[key] ?? "A project that is gone" : NO_PROJECT, rows, key || null))
    .filter((row) => row.weighted > 0).sort((a, b) => b.weighted - a.weighted);
  if (ranked.length <= top) return ranked;
  const rest = ranked.slice(top).flatMap((row) => byProject.get(row.key) ?? []);
  return [...ranked.slice(0, top), build("__other__", "Other projects", rest, null)];
}

export interface DayUsage {
  day: string;
  weighted: number;
  tokens: number;
  costUsd: number | null;
  split: Array<{ group: UsageGroup; weighted: number }>;
}

/** One column per day, stacked in the group colours. */
export function dailyUsage(facts: readonly UsageFact[], days: readonly string[]): DayUsage[] {
  return days.map((day) => {
    const rows = facts.filter((fact) => fact.day === day);
    const sum = blank();
    const split = new Map<UsageGroupId, number>();
    for (const row of rows) {
      addTo(sum, row);
      const group = groupOf(row.kind).id;
      split.set(group, (split.get(group) ?? 0) + weightedTokens(row));
    }
    return { day, weighted: sum.weighted, tokens: sum.tokens, costUsd: sum.costUsd,
      split: USAGE_GROUPS.flatMap((group) => split.get(group.id) ? [{ group, weighted: split.get(group.id)! }] : []) };
  });
}

export interface HeavyRow {
  key: string;
  name: string;
  project: string;
  /** The providers that did the work, as names. */
  provider: string;
  share: number;
  weighted: number;
  link: { view: string; params?: Record<string, string> } | null;
}

/** The heaviest sessions or workflows: name, project, provider and share of the total. */
export function heaviest(facts: readonly UsageFact[], data: UsageData, by: "session" | "workflow", count = 8): HeavyRow[] {
  const total = facts.reduce((all, fact) => all + weightedTokens(fact), 0);
  const rows = new Map<string, { weighted: number; providers: Set<string>; projects: Set<string> }>();
  for (const fact of facts) {
    const key = by === "session" ? fact.sessionId : fact.workflowId;
    if (!key) continue;
    const row = rows.get(key) ?? { weighted: 0, providers: new Set(), projects: new Set() };
    row.weighted += weightedTokens(fact);
    row.providers.add(fact.provider);
    if (fact.projectId) row.projects.add(fact.projectId);
    rows.set(key, row);
  }
  return [...rows].sort((a, b) => b[1].weighted - a[1].weighted).slice(0, count).map(([key, row]) => {
    const session = by === "session" ? data.sessions[key] : undefined;
    const projectId = session?.projectId ?? [...row.projects][0] ?? null;
    const gone = by === "session" ? !session : !(key in data.workflows);
    return {
      key,
      name: by === "session" ? session?.title ?? "A session that is gone" : data.workflows[key] ?? "A workflow that is gone",
      project: projectId ? data.projects[projectId] ?? "A project that is gone" : "",
      provider: [...row.providers].map(providerLabel).join(", "),
      share: total > 0 ? row.weighted / total : 0,
      weighted: row.weighted,
      link: gone ? null : by === "session" ? { view: "agents", params: { session: key } } : { view: "workflows" },
    };
  });
}

/** A plan window's tone: calm below 80 percent, a warning from 80, and a problem from 95. */
export function limitTone(utilization: number): "ok" | "warn" | "bad" {
  return utilization >= 0.95 ? "bad" : utilization >= 0.8 ? "warn" : "ok";
}

/** The word that goes with a tone, so colour is never the only signal. */
export function limitWord(utilization: number): string {
  return utilization >= 0.95 ? "Almost used up" : utilization >= 0.8 ? "Running high" : "";
}

/** "Resets Tue 00:10", in the viewer's own time. */
export function resetLabel(iso: string | null, locale?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  const day = date.toLocaleDateString(locale, { weekday: "short" });
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  return `Resets ${day} ${time}`;
}

export interface PlanBlock {
  id: string;
  label: string;
  /** The plan windows the provider reported; empty when it reports none. */
  windows: Array<{ key: string; label: string; percent: number; tone: "ok" | "warn" | "bad"; word: string; resets: string }>;
  /** Today's use, shown when there are no windows. */
  today: { weighted: number; tokens: number };
  /** The line to show when the provider reports no windows. */
  empty: string;
}

/** A provider the app knows: its id, name and whether it is signed in. */
export interface ProviderState {
  id: string;
  label: string;
  installed: boolean;
  loggedIn: boolean | null;
}

/** The popover's blocks, one per signed-in provider (a provider with limits is shown even when its state is unknown). */
export function planBlocks(limits: readonly ProviderLimits[], providers: readonly ProviderState[], locale?: string): PlanBlock[] {
  return limits.flatMap((entry) => {
    const known = providers.find((provider) => provider.id === entry.id);
    if (known && (!known.installed || known.loggedIn === false)) return [];
    const today: UsageTotals = entry.today;
    return [{
      id: entry.id, label: known?.label ?? providerLabel(entry.id),
      windows: entry.windows.map((window: LimitWindow) => ({
        key: window.key, label: window.label, percent: Math.round(window.utilization * 100), tone: limitTone(window.utilization),
        word: limitWord(window.utilization), resets: resetLabel(window.resetsAt, locale),
      })),
      today: { weighted: weightedTokens(today), tokens: today.tokens },
      empty: "No plan limits reported",
    }];
  });
}

export interface MeterData {
  /** The text of the top-bar meter. */
  text: string;
  tone: "ok" | "warn" | "bad";
  /** What the meter shows: the highest window, or today's use when no provider reports limits. */
  kind: "window" | "today";
}

/** The meter: the highest window across providers, or today's weighted use when none reports limits. */
export function meterData(blocks: readonly PlanBlock[]): MeterData {
  const windows = blocks.flatMap((block) => block.windows.map((window) => ({ block, window })));
  const top = windows.sort((a, b) => b.window.percent - a.window.percent)[0];
  if (top) return { text: `${top.window.label} ${top.window.percent}%`, tone: top.window.tone, kind: "window" };
  const weighted = blocks.reduce((all, block) => all + block.today.weighted, 0);
  return { text: `Today ${formatCompact(weighted)}`, tone: "ok", kind: "today" };
}

/** 12400 as "12k", 2300000 as "2.3M". */
export function formatCompact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

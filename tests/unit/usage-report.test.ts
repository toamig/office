import { describe, expect, it } from "vitest";
import { openDb } from "../../src/main/core/db";
import { UsageService, type UsageNames } from "../../src/main/modules/usage/usage";
import { PALETTES, paletteVariables } from "../../src/shared/theme";
import { codexUsage, type UsageData, type UsageFact } from "../../src/shared/usage";
import {
  dailyUsage, filterFacts, formatCompact, groupOf, groupShares, heaviest, limitTone, limitWord, meterData, percentLabel, planBlocks,
  projectUsage, resetLabel, USAGE_GROUPS, weightedTokens,
} from "../../src/shared/usage-report";

const days = Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, "0")}`);
const fact = (over: Partial<UsageFact>): UsageFact => ({
  provider: "claude-code", model: "m", kind: "chat", projectId: null, sessionId: null, workflowId: null, day: "2026-11-30", turns: 1,
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, ...over,
});
const data = (facts: UsageFact[], over: Partial<UsageData> = {}): UsageData => ({ facts, days, projects: {}, sessions: {}, workflows: {}, ...over });

describe("usage groups and the measure", () => {
  it("puts every kind in its group, in a fixed order, and an unknown kind in Other", () => {
    expect(USAGE_GROUPS.map((group) => group.id)).toEqual(["chats", "pipelines", "workflows", "upkeep", "brief", "other"]);
    const of = (kind: string) => groupOf(kind).id;
    expect(["chat", "builder", "workflow", "cloud", "recorder", "learning", "router", "upkeep", "brief", "other", "mystery"].map(of))
      .toEqual(["chats", "pipelines", "workflows", "workflows", "upkeep", "upkeep", "upkeep", "upkeep", "brief", "other", "other"]);
    expect(USAGE_GROUPS.map((group) => group.color)).toEqual([
      "var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)", "var(--series-other)",
    ]);
  });

  it("weights uncached input 1, cache write 1.25, cache read 0.1 and output 5", () => {
    expect(weightedTokens({ inputTokens: 100, cacheWriteTokens: 100, cacheReadTokens: 1000, outputTokens: 10 })).toBeCloseTo(100 + 125 + 100 + 50);
  });

  it("takes Codex's cached input out of its input before weighting", () => {
    const [report] = codexUsage({ usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 10 } });
    expect(report).toMatchObject({ inputTokens: 400, cacheReadTokens: 600 });
    expect(weightedTokens(report!)).toBeCloseTo(400 + 60 + 50);
  });

  it("gives shares of weighted tokens, so cache reads do not swamp the others", () => {
    const shares = groupShares([
      fact({ kind: "chat", inputTokens: 100, cacheReadTokens: 100_000 }),
      fact({ kind: "workflow", outputTokens: 2000 }),
    ]);
    expect(shares.map((share) => [share.group.id, Math.round(share.share * 100)])).toEqual([["chats", 50], ["workflows", 50]]);
    expect(shares.reduce((all, share) => all + share.share, 0)).toBeCloseTo(1);
  });

  it("keeps a group's place whatever its rank, and leaves out a group that used nothing", () => {
    const shares = groupShares([fact({ kind: "brief", outputTokens: 1000 }), fact({ kind: "chat", outputTokens: 10 }), fact({ kind: "builder" })]);
    expect(shares.map((share) => share.group.id)).toEqual(["chats", "brief"]);
  });

  it("adds cost only where a program reported one", () => {
    const [chat, flow] = groupShares([fact({ kind: "chat", outputTokens: 10, costUsd: 0.5 }), fact({ kind: "workflow", outputTokens: 10 })]);
    expect([chat!.costUsd, flow!.costUsd]).toEqual([0.5, null]);
  });

  it("labels shares, with a word for a sliver", () => {
    expect([percentLabel(0.424), percentLabel(0.004), percentLabel(1), percentLabel(0)]).toEqual(["42%", "under 1%", "100%", "0%"]);
    expect([formatCompact(900), formatCompact(12_400), formatCompact(2_300_000)]).toEqual(["900", "12.4k", "2.3M"]);
  });
});

describe("the filters", () => {
  const all = data([
    fact({ day: "2026-11-30", outputTokens: 1 }), fact({ day: "2026-11-25", outputTokens: 1 }), fact({ day: "2026-11-02", outputTokens: 1, provider: "codex" }),
  ]);
  it("keep today, the last 7 days or the last 30, and one provider", () => {
    expect(filterFacts(all, { range: "today", provider: "" })).toHaveLength(1);
    expect(filterFacts(all, { range: "week", provider: "" })).toHaveLength(2);
    expect(filterFacts(all, { range: "month", provider: "" })).toHaveLength(3);
    expect(filterFacts(all, { range: "month", provider: "codex" }).map((row) => row.day)).toEqual(["2026-11-02"]);
  });
});

describe("by project, by day and the heaviest", () => {
  it("ranks projects, splits each by group, and folds the rest past eight into Other projects", () => {
    const facts = Array.from({ length: 10 }, (_, index) => fact({ projectId: `p${index}`, outputTokens: 100 - index, kind: index === 0 ? "workflow" : "chat" }));
    const names = Object.fromEntries(facts.map((row) => [row.projectId!, `Project ${row.projectId}`]));
    const rows = projectUsage([...facts, fact({ projectId: null, outputTokens: 1 })], names);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({ label: "Project p0", split: [{ group: { id: "workflows" } }] });
    expect(rows.at(-1)!.label).toBe("Other projects");
    expect(rows.reduce((all, row) => all + row.share, 0)).toBeCloseTo(1);
    expect(projectUsage([fact({ outputTokens: 5 })], {})[0]!.label).toBe("No project");
  });

  it("stacks one column per day in the group colours", () => {
    const series = dailyUsage([fact({ day: "2026-11-29", kind: "brief", outputTokens: 2 }), fact({ day: "2026-11-29", kind: "chat", outputTokens: 1 })], days);
    expect(series).toHaveLength(30);
    expect(series.at(-2)!.split.map((part) => part.group.id)).toEqual(["chats", "brief"]);
    expect(series.at(-1)!.weighted).toBe(0);
  });

  it("lists the heaviest sessions and workflows with project, provider and share", () => {
    const facts = [
      fact({ sessionId: "s1", projectId: "alpha", outputTokens: 30 }), fact({ sessionId: "s1", provider: "codex", projectId: "alpha", outputTokens: 10 }),
      fact({ sessionId: "s2", outputTokens: 10 }), fact({ workflowId: "w1", kind: "workflow", outputTokens: 20 }),
    ];
    const source = data(facts, { projects: { alpha: "Alpha" }, sessions: { s1: { title: "Fix the bug", projectId: "alpha" } }, workflows: { w1: "Weekly watch" } });
    const sessions = heaviest(facts, source, "session");
    expect(sessions.map((row) => [row.name, row.project, row.provider, Math.round(row.share * 100)])).toEqual([
      ["Fix the bug", "Alpha", "Claude Code, Codex", 57], ["A session that is gone", "", "Claude Code", 14],
    ]);
    expect(sessions[0]!.link).toEqual({ view: "agents", params: { session: "s1" } });
    expect(sessions[1]!.link).toBeNull();
    expect(heaviest(facts, source, "workflow")[0]).toMatchObject({ name: "Weekly watch", link: { view: "workflows" } });
  });
});

describe("limits for more than one provider and the popover", () => {
  const today = { turns: 2, inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 0, costUsd: 0, tokens: 1110 };
  const window = (key: string, label: string, utilization: number, resetsAt: string | null = null) => ({ key, label, utilization, resetsAt, status: null });
  const limits = [
    { id: "claude-code", windows: [window("five_hour", "5-hour window", 0.42), window("seven_day", "Weekly limit", 0.86)], updatedAt: null, today },
    { id: "codex", windows: [], updatedAt: null, today },
  ];
  const state = [
    { id: "claude-code", label: "Claude Code", installed: true, loggedIn: true as boolean | null },
    { id: "codex", label: "Codex", installed: true, loggedIn: true as boolean | null },
  ];

  it("makes one block per signed-in provider, with a tone only past 80 and 95 percent and a word to go with it", () => {
    const blocks = planBlocks(limits, state);
    expect(blocks.map((block) => block.id)).toEqual(["claude-code", "codex"]);
    expect(blocks[0]!.windows.map((entry) => [entry.percent, entry.tone, entry.word])).toEqual([[42, "ok", ""], [86, "warn", "Running high"]]);
    expect([limitTone(0.79), limitTone(0.8), limitTone(0.95)]).toEqual(["ok", "warn", "bad"]);
    expect(limitWord(0.97)).toBe("Almost used up");
  });

  it("says no limits are reported for a provider with none, and gives today's use instead", () => {
    const codex = planBlocks(limits, state)[1]!;
    expect(codex.windows).toEqual([]);
    expect(codex.empty).toBe("No plan limits reported");
    expect(codex.today.weighted).toBeCloseTo(100 + 100 + 50);
  });

  it("leaves out a provider that is not installed or signed out", () => {
    const out = planBlocks(limits, [state[0]!, { ...state[1]!, loggedIn: false }]);
    expect(out.map((block) => block.id)).toEqual(["claude-code"]);
  });

  it("shows the highest window across providers in the meter, and today's use when none reports limits", () => {
    const withCodex = [...limits];
    withCodex[1] = { ...limits[1]!, windows: [window("primary", "Plan window", 0.97)] };
    expect(meterData(planBlocks(withCodex, state))).toMatchObject({ text: "Plan window 97%", tone: "bad", kind: "window" });
    expect(meterData(planBlocks(limits, state))).toMatchObject({ text: "Weekly limit 86%", tone: "warn", kind: "window" });
    const none = meterData(planBlocks([{ ...limits[1]!, id: "codex" }], state));
    expect(none).toMatchObject({ kind: "today", tone: "ok" });
    expect(none.text).toMatch(/^Today /);
  });

  it("writes when a window resets as a weekday and a 24-hour time", () => {
    const date = new Date(2026, 10, 24, 0, 10);
    expect(resetLabel(date.toISOString(), "en-GB")).toBe("Resets Tue 00:10");
    expect(resetLabel(null)).toBe("");
  });
});

describe("the recorded facts", () => {
  const names: UsageNames = {
    project: (id) => (id === "alpha" ? "Alpha" : undefined),
    session: (id) => (id === "s1" ? { title: "Fix the bug", projectId: "alpha" } : undefined),
    workflow: (id) => (id === "wf" ? "Weekly watch" : undefined),
  };

  it("carry the names, the model of a Codex turn and each provider's limits and today", () => {
    const db = openDb(":memory:");
    const now = new Date(2026, 10, 30, 12, 0);
    const usage = new UsageService({ db, now: () => now });
    const turn = { model: null, inputTokens: 60, outputTokens: 10, cacheReadTokens: 40, cacheWriteTokens: 0, costUsd: null, durationMs: null };
    usage.record({ provider: "codex", kind: "chat", projectId: "alpha", sessionId: "s1", model: "gpt-5.4" }, [turn]);
    usage.record({ provider: "claude-code", kind: "router" }, [{ ...turn, model: "haiku", costUsd: 0.01 }]);
    usage.setLimits("claude-code", [{ key: "five_hour", label: "5-hour window", utilization: 0.4, resetsAt: "2026-12-30T00:00:00.000Z", status: null }]);
    const report = usage.facts(names);
    expect(report.days).toHaveLength(30);
    expect(report.days.at(-1)).toBe("2026-11-30");
    expect(report.projects).toEqual({ alpha: "Alpha" });
    expect(report.sessions).toEqual({ s1: { title: "Fix the bug", projectId: "alpha" } });
    const codex = report.facts.find((row) => row.provider === "codex")!;
    expect(codex).toMatchObject({ model: "gpt-5.4", kind: "chat", turns: 1, cacheReadTokens: 40, costUsd: null });
    expect(groupOf(report.facts.find((row) => row.provider === "claude-code")!.kind).id).toBe("upkeep");
    const both = usage.providerLimits(["claude-code", "codex"]);
    expect(both.map((entry) => [entry.id, entry.windows.length, entry.today.turns])).toEqual([["claude-code", 1, 1], ["codex", 0, 1]]);
    db.close();
  });
});

describe("the series tokens", () => {
  it("exist in both themes with the values of the plan, and become CSS variables", () => {
    expect(PALETTES.dark).toMatchObject({ series1: "#3987e5", series2: "#d95926", series3: "#199e70", series4: "#9085e9", series5: "#d55181" });
    expect(PALETTES.light).toMatchObject({ series1: "#2a78d6", series2: "#eb6834", series3: "#1baf7a", series4: "#6250d6", series5: "#e87ba4" });
    const variables = paletteVariables("dark");
    expect(["--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-other"].map((name) => variables[name])).toEqual([
      "#3987e5", "#d95926", "#199e70", "#9085e9", "#d55181", PALETTES.dark.seriesOther,
    ]);
  });
});

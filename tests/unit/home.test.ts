import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { comingUp, healthSummary, homeDate, needsShowMore } from "../../src/shared/home";

const now = new Date(2026, 10, 30, 12, 0);
const at = (hours: number, minutes = 0, day = 30): string => new Date(2026, 10, day, hours, minutes).toISOString();
const workflow = (id: string, over: Partial<{ enabled: boolean; valid: boolean; lastFiredAt: string | null; nextRun: string | null }> = {}) => ({
  id, name: `Workflow ${id}`, enabled: true, valid: true, lastFiredAt: null, nextRun: null, ...over,
});

describe("what is coming up today", () => {
  it("lists what ran and what is due, workflows, cloud runs and reminders, in time order", () => {
    const items = comingUp(
      now,
      [workflow("a", { lastFiredAt: at(8) }), workflow("b", { nextRun: at(18, 30) }), workflow("c", { nextRun: at(9, 0, 1) })],
      [{ id: "r1", name: "Radar", enabled: true, finished: false, nextRun: at(15) }],
      [{ date: "2026-11-30", text: "Call the bank", source: "Office reminder", projectName: "Life" }],
    );
    expect(items.map((item) => [item.kind, item.name, item.state])).toEqual([
      ["workflow", "Workflow a", "ran"], ["cloud", "Radar", "due"], ["workflow", "Workflow b", "due"], ["reminder", "Call the bank", "due"],
    ]);
    expect(items.at(-1)!.at).toBeNull();
  });

  it("leaves out what is off, invalid, finished, on another day, or a waiting line that is not a reminder", () => {
    const items = comingUp(
      now,
      [workflow("off", { enabled: false, nextRun: at(10) }), workflow("bad", { valid: false, nextRun: at(10) }), workflow("old", { lastFiredAt: at(8, 0, 29) })],
      [{ id: "done", name: "Once", enabled: true, finished: true, nextRun: at(10) }],
      [{ date: "2026-11-30", text: "Waiting on the vendor", source: "Radar", projectName: "P" }, { date: "2026-12-01", text: "Later", source: "Office reminder", projectName: "P" }],
    );
    expect(items).toEqual([]);
  });
});

describe("health on Home", () => {
  const fine = { outOfSync: 0, hubAttention: 0, checksFail: false, checkProblems: 0, warnings: 0, signedOut: [] as string[] };
  it("is one line when all is well", () => {
    expect(healthSummary(fine)).toEqual({ ok: true, line: "All good: brain synced, providers signed in", problems: [] });
  });

  it("lists the problems, and counts a signed-out provider as one", () => {
    const summary = healthSummary({ ...fine, outOfSync: 2, warnings: 1, signedOut: ["Codex"] });
    expect(summary.ok).toBe(false);
    expect(summary.problems).toEqual(["2 projects are out of sync", "1 warning", "Codex is signed out"]);
    expect(healthSummary({ ...fine, checksFail: true }).problems).toEqual(["The brain checks found problems"]);
    expect(healthSummary({ ...fine, outOfSync: 1 }).problems).toEqual(["1 project is out of sync"]);
  });
});

describe("the page", () => {
  it("folds a long suggestion to two lines, and a short one stays whole", () => {
    expect(needsShowMore("Short text.")).toBe(false);
    expect(needsShowMore(undefined)).toBe(false);
    expect(needsShowMore("a\nb\nc")).toBe(true);
    expect(needsShowMore("x".repeat(400))).toBe(true);
  });

  it("dates the header with the weekday, day and month", () => {
    expect(homeDate(now, "en-GB")).toBe("Monday 30 November");
  });

  it("puts the rail beside the main column from 1100 px and stacks Needs you right after the request box", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../../src/renderer/src/ui/ui.css"), "utf8");
    expect(css).toMatch(/@container main \(min-width: 1100px\)\s*\{\s*\.home-layout\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\) clamp\(320px, 28vw, 380px\)/);
    const order = (slot: string) => Number(new RegExp(`\\[data-slot="${slot}"\\] \\{ order: (\\d); \\}`).exec(css)?.[1]);
    expect(["ask", "needs", "live", "left", "today", "worth", "health"].map(order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

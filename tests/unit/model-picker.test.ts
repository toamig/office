import { describe, expect, it } from "vitest";
import {
  automaticChoice, chatProviderLock, checkModelId, chooseModel, effortLabel, newChatProvider, pickerButton, pickerEfforts, pickerGroups,
  providerDot, providerLabel, usableDefaults, type ProviderCatalogue,
} from "../../src/shared/catalogue";

const claude: ProviderCatalogue = {
  id: "claude-code", label: "Claude Code", installed: true, signedIn: true, fallback: false, defaultModel: "opus", cheapest: "haiku",
  models: [
    { id: "opus", label: "Opus 5.5", note: "Most capable", efforts: ["low", "high", "max"] },
    { id: "haiku", label: "Haiku 4.5", note: "Fastest and cheapest", efforts: [] },
  ],
};
const codex: ProviderCatalogue = {
  id: "codex", label: "Codex", installed: true, signedIn: true, fallback: true, cheapest: "gpt-5.4-mini",
  models: [{ id: "gpt-5.4", label: "GPT-5.4", note: "Codex model", efforts: ["low", "high"] }, { id: "gpt-5.4-mini", label: "GPT-5.4 mini", note: "Faster and cheaper", efforts: ["low"] }],
};
const signedOut: ProviderCatalogue = { ...codex, signedIn: false, models: [], fallback: false };
const missing: ProviderCatalogue = { ...codex, installed: false, signedIn: false, models: [], fallback: false };
const here = { provider: "claude-code", model: "opus", effort: "high" };

describe("the picker's menu", () => {
  it("groups the models by provider, names the state and checks the current one", () => {
    const groups = pickerGroups([claude, codex], here);
    expect(groups.map((group) => [group.label, group.stateLabel, group.disabled])).toEqual([["Claude Code", "Ready", false], ["Codex", "Ready", false]]);
    expect(groups[0]!.models.map((row) => [row.label, row.selected])).toEqual([["Opus 5.5", true], ["Haiku 4.5", false]]);
    expect(groups[1]!.models.every((row) => !row.selected && !row.disabled)).toBe(true);
  });

  it("disables a provider that is not signed in or not installed, with one line pointing at Setup", () => {
    const groups = pickerGroups([claude, signedOut, missing], here);
    expect(groups[1]).toMatchObject({ disabled: true, hint: "Sign in to Codex in Setup", models: [], stateLabel: "Signed out" });
    expect(groups[2]).toMatchObject({ disabled: true, hint: "Install Codex in Setup", stateLabel: "Not installed" });
    expect(groups[0]!.hint).toBeUndefined();
  });

  it("says when the models are the built-in list", () => {
    expect(pickerGroups([codex], here)[0]!.fallbackNote).toContain("Could not read the live list");
    expect(pickerGroups([claude], here)[0]!.fallbackNote).toBeUndefined();
  });

  it("filters by what is typed in the label, id or note and keeps the groups that cannot be used", () => {
    const groups = pickerGroups([claude, codex, signedOut], here, { query: "mini" });
    expect(groups.map((group) => group.id)).toEqual(["codex", "codex"]);
    expect(pickerGroups([claude, codex], here, { query: "cheapest" }).flatMap((group) => group.models.map((row) => row.id))).toEqual(["haiku"]);
    expect(pickerGroups([claude, codex], here, { query: "zzz" })).toEqual([]);
  });

  it("offers the efforts of the chosen model only, and the default model when none is chosen", () => {
    expect(pickerEfforts([claude, codex], here)).toEqual(["low", "high", "max"]);
    expect(pickerEfforts([claude, codex], { provider: "claude-code", model: "haiku", effort: "" })).toEqual([]);
    expect(pickerEfforts([claude, codex], { provider: "claude-code", model: "", effort: "" })).toEqual(["low", "high", "max"]);
    expect(pickerEfforts([claude, codex], { provider: "codex", model: "", effort: "" })).toEqual([]);
  });

  it("writes the button as the model with the effort in secondary ink, with no separator", () => {
    expect(pickerButton([claude], here)).toEqual({ model: "Opus 5.5", effort: "High" });
    expect(pickerButton([claude], { ...here, effort: "" })).toEqual({ model: "Opus 5.5", effort: "" });
    expect(pickerButton([claude], { provider: "claude-code", model: "haiku", effort: "high" })).toEqual({ model: "Haiku 4.5", effort: "" });
    expect(pickerButton([claude], { provider: "claude-code", model: "claude-opus-6", effort: "" })).toEqual({ model: "claude-opus-6", effort: "" });
    expect(effortLabel("xhigh")).toBe("Extra high");
  });

  it("resets the effort when another model is chosen", () => {
    expect(chooseModel(here, "claude-code", "opus")).toEqual(here);
    expect(chooseModel(here, "claude-code", "haiku")).toEqual({ provider: "claude-code", model: "haiku", effort: "" });
    expect(chooseModel(here, "codex", "gpt-5.4")).toEqual({ provider: "codex", model: "gpt-5.4", effort: "" });
  });

  it("checks a typed model id against its provider", () => {
    expect(checkModelId("claude-code", "claude-opus-6-1")).toBeNull();
    expect(checkModelId("claude-code", "sonnet[1m]")).toBeNull();
    expect(checkModelId("claude-code", "gpt-5")).toMatch(/Claude model ids/);
    expect(checkModelId("codex", "gpt-6.1-codex")).toBeNull();
    expect(checkModelId("codex", "bad id")).toMatch(/no spaces/);
    expect(checkModelId("codex", " ")).toBe("Type a model id.");
  });
});

describe("the chat's provider lock", () => {
  it("is open in an empty chat and fixes the provider once there is a message", () => {
    expect(chatProviderLock("claude-code", false)).toEqual({});
    expect(chatProviderLock("claude-code", true)).toEqual({ lockedTo: "claude-code" });
  });

  it("shows other providers' models disabled with the reason, and opens a new chat on them when it can", () => {
    const rows = (canStartNew: boolean) => pickerGroups([claude, codex], here, { lockedTo: "claude-code", canStartNew })[1]!.models;
    expect(rows(true).every((row) => row.disabled && row.reason === "Start a new chat to use Codex" && row.newChat === true)).toBe(true);
    expect(rows(false).every((row) => row.disabled && row.newChat === false)).toBe(true);
    expect(pickerGroups([claude, codex], here, { lockedTo: "claude-code" })[0]!.models.some((row) => row.disabled)).toBe(false);
  });

  it("starts a new chat on the remembered provider while it is still signed in", () => {
    const defaults = { provider: "codex", model: "gpt-5.4", effort: "low" };
    expect(newChatProvider([claude, codex], defaults)).toBe("codex");
    expect(newChatProvider([claude, signedOut], defaults)).toBe("claude-code");
    expect(newChatProvider([missing, signedOut], undefined)).toBeUndefined();
    expect(newChatProvider([signedOut, codex], undefined)).toBe("codex");
    expect(usableDefaults([claude, signedOut], defaults)).toBeUndefined();
  });
});

describe("automatic", () => {
  it("is the cheapest model of the setting's provider, else of the first signed-in one", () => {
    expect(automaticChoice([claude, codex], "codex")).toEqual({ provider: "codex", model: "gpt-5.4-mini" });
    expect(automaticChoice([claude, codex], "")).toEqual({ provider: "claude-code", model: "haiku" });
    expect(automaticChoice([signedOut, claude], "codex")).toEqual({ provider: "claude-code", model: "haiku" });
    expect(automaticChoice([signedOut, claude], "codex", "sonnet")).toEqual({ provider: "claude-code", model: "sonnet" });
    expect(automaticChoice([missing, signedOut], "")).toBeUndefined();
  });

  it("names a provider from one place", () => {
    expect([providerLabel("claude-code"), providerLabel("codex"), providerLabel("other")]).toEqual(["Claude Code", "Codex", "other"]);
    expect([providerDot("claude-code"), providerDot("codex")]).toEqual(["var(--series-2)", "var(--series-1)"]);
  });
});

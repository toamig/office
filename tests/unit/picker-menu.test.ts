import { describe, expect, it } from "vitest";
import { claudeModelCatalog, claudeModelLabel } from "../../src/main/modules/providers/chat-models";
import { isOlderModel } from "../../src/main/modules/providers/catalogue";
import { pickerButton, pickerMenu, selectedModel, type ProviderCatalogue } from "../../src/shared/catalogue";

/** Claude Code's initialize reply, as Claude Code 2.1.280 sends it (2026-11-30). */
const claudeReply = [
  { value: "default", resolvedModel: "claude-opus-5-5[1m]", displayName: "Default (recommended)", description: "Opus 5.5 with 1M context · Best for everyday, complex tasks" },
  { value: "opus[1m]", resolvedModel: "claude-opus-5-5[1m]", displayName: "Opus (1M context)", description: "Opus 5.5 with 1M context · Best for everyday, complex tasks", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "sonnet", resolvedModel: "claude-sonnet-5", displayName: "Sonnet", description: "Sonnet 5 · Efficient for routine tasks", supportedEffortLevels: ["low", "high"] },
  { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku", description: "Haiku 4.5 · Fastest for quick answers" },
];

const claude: ProviderCatalogue = {
  id: "claude-code", label: "Claude Code", installed: true, signedIn: true, fallback: false, defaultModel: "claude-opus-5-5[1m]",
  models: [
    { id: "opus[1m]", label: "Opus 5.5", note: "", efforts: ["low", "high"], resolved: "claude-opus-5-5[1m]" },
    { id: "haiku", label: "Haiku 4.5", note: "", efforts: [] },
  ],
};
const codex: ProviderCatalogue = {
  id: "codex", label: "Codex", installed: true, signedIn: true, fallback: false,
  models: [
    { id: "gpt-6.2-sol", label: "GPT-6.2-Sol", note: "", efforts: ["low"] },
    { id: "gpt-6-sol", label: "GPT-6-Sol", note: "", efforts: ["low"], older: true },
  ],
};

describe("Claude's model names", () => {
  it("take the version from the description, and the rest becomes the note", () => {
    expect(claudeModelLabel("Opus (1M context)", "Opus 5.5 with 1M context · Best for everyday, complex tasks"))
      .toEqual({ label: "Opus 5.5", note: "1M context. Best for everyday, complex tasks" });
    expect(claudeModelLabel("Haiku", "Haiku 4.5 · Fastest for quick answers")).toEqual({ label: "Haiku 4.5", note: "Fastest for quick answers" });
    expect(claudeModelLabel("Sonnet")).toEqual({ label: "Sonnet", note: "" });
  });

  it("reads the real reply: no Default row, versions on every model, and the full id each alias points to", () => {
    const models = claudeModelCatalog(claudeReply);
    expect(models.map((model) => model.label)).toEqual(["Opus 5.5", "Sonnet 5", "Haiku 4.5"]);
    expect(models[0]).toMatchObject({ id: "opus[1m]", resolved: "claude-opus-5-5[1m]" });
  });
});

describe("the picker menu, laid out like Claude's", () => {
  it("numbers the current models and keeps legacy and previous generation ones under More models", () => {
    expect(isOlderModel({ description: "Legacy model for coding." })).toBe(true);
    expect(isOlderModel({ description: "Previous generation model for coding." })).toBe(true);
    expect(isOlderModel({ description: "Fast, go-to model." })).toBe(false);
    const menu = pickerMenu([claude, codex], { provider: "codex", model: "gpt-6.2-sol", effort: "" });
    expect(menu.sections.map((section) => section.rows.map((row) => [row.label, row.key ?? ""]))).toEqual([
      [["Opus 5.5", "1"], ["Haiku 4.5", "2"]], [["GPT-6.2-Sol", "3"]],
    ]);
    expect(menu.more).toEqual([{ id: "codex", label: "Codex", rows: [expect.objectContaining({ label: "GPT-6-Sol" })] }]);
    expect(menu.headed).toBe(true);
  });

  it("checks the program's default when nothing is picked, through the full id its alias points to", () => {
    const none = { provider: "claude-code", model: "", effort: "" };
    expect(selectedModel([claude], none)?.label).toBe("Opus 5.5");
    expect(pickerButton([claude], none).model).toBe("Opus 5.5");
    expect(pickerMenu([claude], none).sections[0]!.rows.find((row) => row.selected)?.label).toBe("Opus 5.5");
  });

  it("lists only the chat's own program once the chat is tied to it", () => {
    const here = { provider: "claude-code", model: "haiku", effort: "" };
    const tied = pickerMenu([claude, codex], here, { lockedTo: "claude-code" });
    expect(tied.sections.map((section) => section.id)).toEqual(["claude-code"]);
    expect(tied.more).toEqual([]);
    expect(tied.headed).toBe(false);
    const canStart = pickerMenu([claude, codex], here, { lockedTo: "claude-code", canStartNew: true });
    expect(canStart.more.map((group) => group.label)).toEqual(["New chat with Codex"]);
    expect(canStart.more[0]!.rows.every((row) => row.newChat)).toBe(true);
  });
});

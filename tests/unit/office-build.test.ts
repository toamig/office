import { describe, expect, it, vi } from "vitest";
import { OfficeBuild } from "../../src/main/modules/chat/office-build";
import { OfficeTools } from "../../src/main/modules/chat/office-tools";
import { draftPipeline, parseDraft } from "../../src/main/modules/tasks/pipeline-draft";
import { CHANGEABLE_SETTINGS } from "../../src/shared/office-tools";

const roles = {
  planner: { provider: "claude-code", purpose: "Plans work", instructions: "", readOnly: false, allowedCommands: [] },
  builder: { provider: "claude-code", purpose: "Builds code", instructions: "", readOnly: false, allowedCommands: [] },
};
const workspace = { projects: [{ id: "alpha", name: "Alpha", path: "alpha", pinned: false, archived: false }], roles, permissionProfiles: {}, pipelines: {}, workflows: [], automations: [] };
const reply = JSON.stringify({
  name: "Plan and build",
  stages: [
    { name: "Plan", role: "planner", gate: true, prompt: "Write the plan." },
    { name: "Build", role: "wizard", worktree: true, prompt: "Build it." },
  ],
});

function fixture(autonomy = "ask-first", confirmedFullAuto = false) {
  const savePipeline = vi.fn(async () => undefined);
  const saveRole = vi.fn(async () => undefined);
  const setNotifications = vi.fn(async () => undefined);
  const applySettings = vi.fn();
  const entries = [
    { id: "skill-1", provider: "claude-code", kind: "skill", name: "review", title: "review", projectId: null, disabled: false },
    { id: "plugin-1", provider: "claude-code", kind: "plugin", name: "lint", title: "lint", projectId: null, disabled: false },
  ];
  const preview = vi.fn((edit: { action: string; id?: string }) => ({ id: "00000000-0000-0000-0000-000000000000", changes: [{ path: "settings.json", diff: `+ ${edit.action} ${edit.id ?? ""}` }] }));
  const apply = vi.fn();
  const runs = { start: vi.fn(() => ({ result: Promise.resolve({ ok: true, resultText: reply }) })) };
  const build = new OfficeBuild({
    workspace: () => workspace as never,
    settings: () => ({ confirmedFullAuto, theme: "dark" }) as never,
    providers: { get: (id) => id === "claude-code" || id === "codex" ? {} : undefined },
    editor: { savePipeline, saveRole, setNotifications },
    draft: (description) => draftPipeline({ runs: runs as never, provider: () => "claude-code", cwd: () => "x" }, description, roles),
    toolConfig: { list: () => entries as never, preview: preview as never, apply },
    applySettings,
  });
  const tool = new OfficeTools({
    bus: { emit: vi.fn() }, store: { state: { workspace } }, build,
    settings: () => ({ workspaceRoot: "root", confirmedFullAuto }),
    sessions: { find: () => ({ running: true, autonomy, incognito: false }) },
  } as unknown as ConstructorParameters<typeof OfficeTools>[0]);
  const abort = new AbortController();
  return {
    tool, savePipeline, saveRole, setNotifications, applySettings, apply, runs,
    call: (name: string, args: unknown) => tool.request("chat", { kind: "call", name, arguments: args }, abort.signal) as Promise<Record<string, unknown>>,
  };
}

const calls: Array<[string, Record<string, unknown>]> = [
  ["office_create_pipeline", { description: "Plan then build" }],
  ["office_create_pipeline", { name: "Quick", stages: [{ name: "Do", role: "builder", prompt: "Do it" }] }],
  ["office_create_role", { id: "tester", provider: "claude-code", purpose: "Tests", instructions: "Test." }],
  ["office_change_tool", { action: "disable", name: "review" }],
  ["office_change_setting", { key: "theme", value: "light" }],
];

describe("Office build tools", () => {
  it("do nothing until their card is approved, at every autonomy level", async () => {
    for (const level of ["ask-first", "act-on-risk", "full-auto"]) {
      for (const [name, args] of calls) {
        const f = fixture(level, true);
        const result = f.call(name, args);
        await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
        for (const spy of [f.savePipeline, f.saveRole, f.applySettings, f.apply]) expect(spy).not.toHaveBeenCalled();
        await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
        expect(await result).not.toHaveProperty("error");
        expect([f.savePipeline, f.saveRole, f.applySettings, f.apply].some((spy) => spy.mock.calls.length > 0)).toBe(true);
      }
    }
  });

  it("do nothing when the card is discarded", async () => {
    const f = fixture("full-auto", true);
    const result = f.call("office_create_role", { id: "tester", provider: "codex", instructions: "x" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, false);
    expect(await result).toHaveProperty("error");
    expect(f.saveRole).not.toHaveBeenCalled();
  });

  it("drafts a pipeline from a description exactly as Create with AI does from the same reply", async () => {
    const f = fixture();
    const result = f.call("office_create_pipeline", { description: "Plan then build" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    const card = f.tool.list("chat")[0]!;
    expect(card.preview.map((line) => line.label)).toEqual(["Name", "Stage 1: Plan", "Stage 2: Build"]);
    await f.tool.answer("chat", card.id, true);
    const expected = parseDraft(reply, roles);
    expect(f.savePipeline).toHaveBeenCalledWith("plan-and-build", expected);
    expect(expected.stages[1]!.role).toBe("builder");
    expect(await result).toMatchObject({ id: "plan-and-build" });
  });

  it("lets the owner edit a stage of the card before saving", async () => {
    const f = fixture();
    void f.call("office_create_pipeline", { description: "Plan then build" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    const card = f.tool.list("chat")[0]!;
    expect(card.fields.map((field) => field.key)).toContain("stage2_prompt");
    await f.tool.answer("chat", card.id, true, { stage2_prompt: "Build it carefully.", stage1_gate: false });
    const saved = (f.savePipeline.mock.calls[0] as unknown as [string, { stages: Array<{ prompt: string; gate: boolean }> }])[1];
    expect(saved.stages.map((stage) => [stage.prompt, stage.gate])).toEqual([["Write the plan.", false], ["Build it carefully.", false]]);
  });

  it("refuses a pipeline that uses a profile that does not exist, or asks for both a description and stages", async () => {
    const f = fixture();
    expect(await f.call("office_create_pipeline", { name: "X", stages: [{ name: "A", role: "ghost", prompt: "p" }] })).toHaveProperty("error");
    expect(await f.call("office_create_pipeline", { description: "d", stages: [{ name: "A", role: "builder", prompt: "p" }] })).toHaveProperty("error");
    expect(f.tool.list("chat")).toEqual([]);
  });

  it("refuses every setting outside its list with a plain sentence and no card", async () => {
    const f = fixture("full-auto", true);
    const outside = ["autonomy", "confirmedFullAuto", "workspaceRoot", "projectsRoot", "relay", "sessionMode", "hooks", "ntfyTopicUrl",
      "editorCommand", "artVaultRoot", "briefModel", "startWithWindows", "modules", "__proto__", "toString", "constructor", "claudeToken"];
    for (const key of outside) {
      const result = await f.call("office_change_setting", { key, value: "x" });
      expect(result["error"], key).toEqual(expect.stringContaining("does not change"));
    }
    expect(f.tool.list("chat")).toEqual([]);
    expect(f.applySettings).not.toHaveBeenCalled();
    expect(f.setNotifications).not.toHaveBeenCalled();
  });

  it("checks the value of an allowed setting before it shows a card", async () => {
    const f = fixture();
    for (const [key, value] of [["zoom", 500], ["theme", "neon"], ["briefTime", "8am"], ["quietHours", "late"], ["briefEnabled", "maybe"], ["urgentNotifications", "nonsense"], ["mutedProjects", "nobody"]] as const)
      expect(await f.call("office_change_setting", { key, value }), key).toHaveProperty("error");
    expect(f.tool.list("chat")).toEqual([]);
    expect(Object.keys(CHANGEABLE_SETTINGS)).not.toContain("autonomy");
  });

  it("applies an approved setting through the same patch the Setup screen uses", async () => {
    const f = fixture();
    const result = f.call("office_change_setting", { key: "quietHours", value: "22:00-07:00" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await result;
    expect(f.applySettings).toHaveBeenCalledWith({ quietHours: { from: "22:00", to: "07:00" } });
    const muted = f.call("office_change_setting", { key: "mutedProjects", value: "alpha" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await muted;
    expect(f.setNotifications).toHaveBeenCalledWith({ mutedProjects: ["alpha"] });
  });

  it("refuses a profile that asks for Full auto before it was confirmed, or an effort the program lacks", async () => {
    const f = fixture("ask-first", false);
    expect(await f.call("office_create_role", { id: "risky", provider: "claude-code", autonomy: "full-auto" })).toHaveProperty("error");
    expect(await f.call("office_create_role", { id: "odd", provider: "codex", effort: "max" })).toHaveProperty("error");
    expect(await f.call("office_create_role", { id: "builder", provider: "codex" })).toHaveProperty("error");
    expect(await f.call("office_update_role", { id: "nobody", purpose: "x" })).toHaveProperty("error");
    expect(f.tool.list("chat")).toEqual([]);
  });

  it("shows the Tools view's one sentence and the exact change, and applies only what the card showed", async () => {
    const f = fixture();
    const result = f.call("office_change_tool", { action: "disable", name: "lint" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    const card = f.tool.list("chat")[0]!;
    expect(card.preview).toEqual([{ label: "Change", text: "Turn off the lint plugin for Claude Code, everywhere." }]);
    expect(card.details).toContain("+ disable plugin-1");
    await f.tool.answer("chat", card.id, true);
    await result;
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(await f.call("office_change_tool", { action: "enable", name: "lint" })).toHaveProperty("error");
    expect(await f.call("office_change_tool", { action: "disable", name: "missing" })).toHaveProperty("error");
  });
});

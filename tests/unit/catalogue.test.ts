import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Bus } from "../../src/main/core/bus";
import { spawnStream } from "../../src/main/core/exec";
import { readSettings } from "../../src/main/core/settings";
import { ChatService, type ChatServiceDeps } from "../../src/main/modules/chat/service";
import { buildProviderCatalogue, ModelCatalogue, modelNote, type CatalogueSource } from "../../src/main/modules/providers/catalogue";
import { claudeModelCatalog, codexChatModels } from "../../src/main/modules/providers/chat-models";
import { PermissionBroker } from "../../src/main/modules/runs/permissions";
import { cheapestModelId, staticCheapest } from "../../src/shared/catalogue";
import { AppSettingsPatch } from "../../src/shared/models";

vi.mock("../../src/main/core/exec", async (original) => ({
  ...(await original<typeof import("../../src/main/core/exec")>()),
  spawnStream: vi.fn(),
}));

const folders: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "office-catalogue-"));
  folders.push(dir);
  return dir;
};

/** What the initialize reply of Claude lists, as the program prints it. */
const claudeReply = [
  { value: "default", displayName: "Default", supportedEffortLevels: [] },
  { value: "claude-opus-5-5", displayName: "Opus 5.5", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "claude-sonnet-5", displayName: "Sonnet 5", supportedEffortLevels: ["low", "medium", "high"] },
  { value: "claude-haiku-4-5", displayName: "Haiku 4.5" },
];

/** A fake codex app-server: whatever the client writes, it answers the three requests in order. */
function fakeAppServer(models: unknown, failList = false) {
  const lines = [
    JSON.stringify({ id: 1, result: {} }),
    JSON.stringify({ id: 2, result: { config: { model: "gpt-5.4" } } }),
    failList ? JSON.stringify({ id: 3, error: { message: "no" } }) : JSON.stringify({ id: 3, result: { data: models, nextCursor: null } }),
  ];
  vi.mocked(spawnStream).mockReturnValue({
    lines: (async function* () { yield* lines; })(),
    exit: Promise.resolve({ code: 0, stderr: "" }), kill: vi.fn(), write: vi.fn(),
  });
}

const source = (over: Partial<CatalogueSource>): CatalogueSource => ({
  id: "claude-code", label: "Claude Code", chatKind: "claude",
  detect: async () => ({ installed: true, loggedIn: true, version: "2.1.0" }), ...over,
});

describe("the catalogue is built from the replies of the programs", () => {
  it("lists the models of Claude with their notes and efforts, and picks Haiku as the cheapest", async () => {
    const models = claudeModelCatalog(claudeReply);
    const entry = await buildProviderCatalogue(source({ chatModels: async () => ({ models, defaultModel: models[1]! }) }), "/x");
    expect(entry).toMatchObject({ id: "claude-code", installed: true, signedIn: true, version: "2.1.0", fallback: false, defaultModel: "claude-sonnet-5", cheapest: "claude-haiku-4-5" });
    expect(entry.models.map((model) => [model.label, model.note])).toEqual([
      ["Opus 5.5", "Most capable, for hard problems"], ["Sonnet 5", "Balanced, for everyday work"], ["Haiku 4.5", "Fastest and cheapest"],
    ]);
    expect(entry.models[0]!.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("reads the list of Codex with its descriptions and picks the mini model as the cheapest", async () => {
    fakeAppServer([
      { model: "gpt-5.4", displayName: "GPT-5.4", isDefault: true, description: "Strong at code. Slower.", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] },
      { model: "gpt-5.4-mini", displayName: "GPT-5.4 mini", isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
    ]);
    const live = await codexChatModels({ cmd: "codex", args: ["app-server"] }, "/x");
    const entry = await buildProviderCatalogue(source({ id: "codex", label: "Codex", chatKind: "codex", chatModels: async () => live }), "/x");
    expect(entry.defaultModel).toBe("gpt-5.4");
    expect(entry.cheapest).toBe("gpt-5.4-mini");
    expect(entry.models.map((model) => model.note)).toEqual(["Strong at code.", "Faster and cheaper"]);
    expect(entry.fallback).toBe(false);
  });

  it("says it is a fallback, and still lists models, when the live read fails or comes back empty", async () => {
    fakeAppServer([], true);
    const live = await codexChatModels({ cmd: "codex", args: ["app-server"] }, "/x");
    expect(live.models).toEqual([]);
    const fallback = [{ id: "gpt-5.4", label: "GPT-5.4", efforts: ["low"] }, { id: "gpt-5.4-mini", label: "GPT-5.4 mini", efforts: ["low"] }];
    for (const chatModels of [async () => live, async () => { throw new Error("offline"); }]) {
      const entry = await buildProviderCatalogue(source({ id: "codex", label: "Codex", chatKind: "codex", chatModels, fallbackChatModels: () => fallback }), "/x");
      expect(entry.fallback).toBe(true);
      expect(entry.models.map((model) => model.id)).toEqual(["gpt-5.4", "gpt-5.4-mini"]);
      expect(entry.cheapest).toBe("gpt-5.4-mini");
    }
  });

  it("lists no models for a provider that is not installed or not signed in, and never asks it", async () => {
    const chatModels = vi.fn();
    const out = await buildProviderCatalogue(source({ detect: async () => ({ installed: true, loggedIn: false }), chatModels }), "/x");
    const missing = await buildProviderCatalogue(source({ detect: async () => ({ installed: false, loggedIn: false }), chatModels }), "/x");
    expect(out).toMatchObject({ installed: true, signedIn: false, models: [] });
    expect(missing).toMatchObject({ installed: false, signedIn: false, models: [] });
    expect(chatModels).not.toHaveBeenCalled();
  });

  it("gives each provider its own cheapest model", () => {
    const claude = claudeModelCatalog(claudeReply);
    expect(cheapestModelId("claude-code", claude)).toBe("claude-haiku-4-5");
    expect(cheapestModelId("codex", [{ id: "gpt-5.4" }, { id: "gpt-5.4-mini" }])).toBe("gpt-5.4-mini");
    expect(cheapestModelId("codex", [{ id: "gpt-6" }, { id: "gpt-6-pro" }])).toBe("gpt-6");
    expect(cheapestModelId("claude-code", [])).toBeUndefined();
    // No Haiku in Claude's list: never the first model (often Opus); callers use the "haiku" alias instead.
    expect(cheapestModelId("claude-code", [{ id: "claude-opus-5-5" }, { id: "claude-sonnet-5-5" }])).toBeUndefined();
    expect([staticCheapest("claude-code"), staticCheapest("codex")]).toEqual(["haiku", "gpt-5.4-mini"]);
    expect(modelNote("claude-code", { id: "x", label: "x", efforts: [] })).toBe("");
  });

  it("answers the cheapest model at once: the built-in one before the first read, the catalogue one after", async () => {
    const live = new ModelCatalogue({
      providers: () => [
        source({ chatModels: async () => ({ models: claudeModelCatalog(claudeReply) }) }),
        source({ id: "codex", label: "Codex", chatKind: "codex", detect: async () => ({ installed: false, loggedIn: false }) }),
      ],
      cwd: () => "/x",
    });
    expect(live.cheapestModel("claude-code")).toBe("haiku");
    const list = await live.list();
    expect(list.map((entry) => entry.id)).toEqual(["claude-code", "codex"]);
    expect(live.cheapestModel("claude-code")).toBe("claude-haiku-4-5");
    expect(live.cheapestModel("codex")).toBe("gpt-5.4-mini");
  });
});

describe("the three provider settings", () => {
  it("default to automatic for a settings file written before they existed", () => {
    const dir = folder();
    const path = join(dir, "settings.json");
    writeFileSync(path, JSON.stringify({
      version: 1, workspaceRoot: "C:/w", recorderModel: "haiku", briefModel: "sonnet", requestRouterModel: "", relay: { port: 1, token: "t" },
    }));
    const settings = readSettings(path);
    expect([settings.briefProvider, settings.recorderProvider, settings.requestRouterProvider]).toEqual(["", "", ""]);
    expect([settings.recorderModel, settings.briefModel, settings.workspaceRoot]).toEqual(["haiku", "sonnet", "C:/w"]);
    expect(settings.chatDefaults).toBeUndefined();
  });

  it("accept a provider and the chat defaults in a patch", () => {
    expect(AppSettingsPatch.safeParse({ recorderProvider: "codex", chatDefaults: { provider: "codex", model: "gpt-5.4", effort: "low" } }).success).toBe(true);
  });
});

describe("a Codex chat", () => {
  /** A chat on a Codex stub whose program is a fake: lines pushed in are what Codex prints. */
  function codexChat(model?: string) {
    const dir = folder();
    const id = "11111111-2222-4333-8444-555555555555";
    mkdirSync(join(dir, "chats", id), { recursive: true });
    const row = { id, mode: "chat", cwd: dir, provider: "codex", title: "Chat", conversationStarted: false, projectId: null };
    const record = vi.fn();
    const provider = {
      id: "codex", chatKind: "codex", chatCommand: () => ({ cmd: "codex", args: [] }),
      chatModels: async () => ({
        models: [{ id: "gpt-5.4", label: "GPT-5.4", efforts: ["low"] }, { id: "gpt-5.4-mini", label: "GPT-5.4 mini", efforts: ["low"] }],
        defaultModel: { id: "gpt-5.4", label: "GPT-5.4", efforts: ["low"] },
      }),
    };
    const lines = new Readable({ objectMode: true, read() {} });
    vi.mocked(spawnStream).mockReturnValue({
      lines, exit: new Promise<{ code: number; stderr: string }>((done) => lines.on("end", () => done({ code: 0, stderr: "" }))), write: vi.fn(), kill: vi.fn(),
    });
    const deps = {
      bus: new Bus(), chatsDir: join(dir, "chats"), usage: { record },
      broker: new PermissionBroker({ db: { prepare: () => ({ get: () => undefined }) } as never, bus: new Bus(), notifier: { notify: vi.fn() } as never }),
      providers: { get: () => provider },
      sessions: {
        find: () => row, get: () => row, markStarted: vi.fn(), setStatus: vi.fn(), rename: vi.fn(), setProviderSessionId: vi.fn(),
        brainForSession: () => undefined, officeMcpForSession: () => undefined,
        roleForAgent: () => ({ provider: "codex", instructions: "", readOnly: false, allowedCommands: [] }),
      },
      writeMcpConfig: () => join(dir, "mcp.json"),
    } as unknown as ChatServiceDeps;
    const chat = new ChatService(deps);
    return {
      id, chat, record,
      start: async () => {
        await chat.state(id);
        if (model) chat.setOptions(id, { model });
        chat.send(id, "hello");
        await vi.waitFor(() => expect(spawnStream).toHaveBeenCalled());
        lines.push(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } }));
        lines.push(null);
        await vi.waitFor(() => expect(record).toHaveBeenCalled());
      },
    };
  }

  it("lists its models in the chat state", async () => {
    const { id, chat } = codexChat();
    const state = await chat.state(id);
    expect(state.kind).toBe("codex");
    expect(state.models.map((model) => model.id)).toEqual(["gpt-5.4", "gpt-5.4-mini"]);
  });

  it("records its usage with the name of the default model when none was picked", async () => {
    const { record, start } = codexChat();
    await start();
    expect(record.mock.calls[0]![0]).toMatchObject({ provider: "codex", kind: "chat", model: "gpt-5.4" });
    expect(record.mock.calls[0]![1][0]).toMatchObject({ inputTokens: 60, cacheReadTokens: 40, outputTokens: 10 });
  });

  it("records its usage with the model that was picked", async () => {
    const { record, start } = codexChat("gpt-5.4-mini");
    await start();
    expect(record.mock.calls[0]![0]).toMatchObject({ model: "gpt-5.4-mini" });
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Bus } from "../../src/main/core/bus";
import { openDb } from "../../src/main/core/db";
import { Notifier } from "../../src/main/core/notifier";
import { ExploreService } from "../../src/main/modules/explore/explore";
import { ClaudeCodeProvider } from "../../src/main/modules/providers/claude-code";
import { ProviderRegistry } from "../../src/main/modules/providers/registry";
import { SessionService } from "../../src/main/modules/sessions/service";
import { applyAutonomy } from "../../src/shared/autonomy";

const root = mkdtempSync(join(tmpdir(), "office-workmode-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fixture(autonomy: "ask-first" | "act-on-risk" | "full-auto" = "act-on-risk", confirmedFullAuto = false) {
  const db = openDb(":memory:");
  const bus = new Bus();
  const providers = new ProviderRegistry();
  const notifier = new Notifier({ db, bus, workspace: () => null, quietHours: () => undefined });
  const sessions = new SessionService({
    db, bus, providers, notifier, workspace: () => null, projectPath: () => undefined, logsDir: join(root, "logs"),
    autonomySettings: () => ({ autonomy, confirmedFullAuto }),
  });
  const configure = vi.fn();
  sessions.chat = { configure, send: vi.fn(), stop: vi.fn(), archive: vi.fn(), running: () => false, activity: () => undefined, keep: vi.fn(), forget: vi.fn(), history: () => [] };
  const explore = new ExploreService({
    sessions, bus, exploreDir: join(root, "explore"), workspaceRoot: () => join(root, "brain"),
    spawn: {} as never,
  });
  return { explore, configure };
}

const claude = new ClaudeCodeProvider({ bin: "office-fixture-claude" });
const common = { cwd: "C:/chats/one", officeSessionId: "chat-1", resume: false, runDir: "C:/chats/one", addDirs: ["C:/brain"] };

describe("the Chat view's Work mode", () => {
  it("starts in the chat folder with the brain added, not restricted, at the owner's default autonomy", () => {
    const { explore, configure } = fixture("act-on-risk");
    const row = explore.start("claude-code", false, undefined, { mode: "work" });
    expect(row.autonomy).toBe("act-on-risk");
    expect(row.cwd.startsWith(join(root, "explore"))).toBe(true);
    expect(configure).toHaveBeenCalledWith(row.id, { addDirs: [join(root, "brain")] });
  });

  it("is Read only by default for the system's own chats, and for every incognito chat", () => {
    const { explore, configure } = fixture("full-auto", true);
    const system = explore.start("claude-code", false);
    expect(system.autonomy).toBeUndefined();
    expect(configure).toHaveBeenCalledWith(system.id, expect.objectContaining({ restricted: true }));
    const secret = explore.start("claude-code", true, undefined, { mode: "work" });
    expect(secret.autonomy).toBeUndefined();
    expect(configure).toHaveBeenLastCalledWith(secret.id, expect.objectContaining({ restricted: true, incognito: true }));
  });

  it("never runs with Full auto unless it is picked and confirmed", () => {
    expect(fixture("full-auto", false).explore.start("claude-code", false, undefined, { mode: "work" }).autonomy).toBe("act-on-risk");
    expect(fixture("ask-first", true).explore.start("claude-code", false, undefined, { mode: "work" }).autonomy).toBe("ask-first");
    expect(fixture("full-auto", true).explore.start("claude-code", false, undefined, { mode: "work", autonomy: "act-on-risk" }).autonomy).toBe("act-on-risk");
    expect(() => fixture("act-on-risk", false).explore.start("claude-code", false, undefined, { mode: "work", autonomy: "full-auto" })).toThrow();
  });

  it("runs with no tool list and no strict MCP config, while Read only keeps today's flags", () => {
    const role = applyAutonomy({ provider: "claude-code", instructions: "", readOnly: false, allowedCommands: [] }, "act-on-risk");
    const work = claude.chatCommand({ ...common, role, restricted: false, permission: { kind: "ask", mcpConfig: "C:/mcp.json" } }).args;
    expect(work).not.toContain("--tools");
    expect(work).not.toContain("--strict-mcp-config");
    expect(work).toContain("--add-dir");
    const readOnly = claude.chatCommand({ ...common, restricted: true, permission: { kind: "readonly" } }).args;
    expect(readOnly).toContain("--tools");
    expect(readOnly).toContain("--strict-mcp-config");
    expect(readOnly[readOnly.indexOf("--permission-mode") + 1]).toBe("dontAsk");
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { OfficeReads } from "../../src/main/modules/chat/office-reads";
import { OfficeTools } from "../../src/main/modules/chat/office-tools";
import { emptyTotals } from "../../src/shared/usage";

const root = mkdtempSync(join(tmpdir(), "office-reads-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "Open"));
mkdirSync(join(root, "Secret"));
writeFileSync(join(root, "Secret", "brain.json"), JSON.stringify({ private: true }));

const project = (id: string, vault: string) => ({ id, name: id.toUpperCase(), path: id, vault, pinned: false, archived: false });
const workspace = {
  projects: [project("open", "Open"), project("secret", "Secret"), project("other", "Other")],
  roles: { builder: { provider: "claude-code", model: "opus", purpose: "Builds" } },
  permissionProfiles: {}, pipelines: {}, workflows: [], automations: [], vault: { kind: "brain-hub" },
};

const session = (id: string, over: Record<string, unknown> = {}) => ({
  id, provider: "claude-code", projectId: null, cwd: root, title: id, status: "idle", running: true, incognito: false,
  archivedAt: null, updatedAt: "2026-11-30T10:00:00Z", lastOutputAt: null, role: null, mode: "chat", autonomy: "ask-first", ...over,
});

function fixture(caller: { projectId: string | null } = { projectId: "open" }) {
  const all = [
    session("mine", { projectId: caller.projectId }),
    session("incognito", { incognito: true, projectId: "open" }),
    session("secret-one", { projectId: "secret" }),
    session("open-one", { projectId: "open", updatedAt: "2026-11-29T10:00:00Z" }),
    session("old", { projectId: null, updatedAt: "2026-01-01T10:00:00Z" }),
  ];
  // The service never lists an incognito chat, but a lookup by id would find it: both are exercised.
  const listed = all.filter((entry) => !entry.incognito);
  const task = (id: string, projectId: string) => ({
    id, projectId, projectName: projectId, pipeline: "p", pipelineName: "P", title: id, description: "", branch: null, worktree: null,
    stageIndex: 0, fanout: 1, recorded: false, status: "waiting-gate", createdAt: "", updatedAt: "",
    stages: [{ idx: 0, stageId: "plan", role: "planner", provider: null, gate: true, worktree: false, status: "waiting-gate" }],
  });
  const usageRow = (key: string) => ({ key, label: key, totals: emptyTotals(), link: null });
  const reads = new OfficeReads({
    workspace: () => workspace as never,
    root: () => root,
    sessions: () => listed as never,
    find: (id) => all.find((entry) => entry.id === id) as never,
    recapOf: (id) => id === "open-one" ? { sessionId: id, at: "t", asked: "Fix it", done: ["x"], unfinished: [], next: "Ship" } : null,
    lastAnswer: () => "The last words",
    filesChanged: async () => ["a.ts"],
    facts: async (entry) => ({ project: entry, sessions: [], commits: [], notes: [], open: [{ text: "Ask", heading: "Waiting on you", waiting: true }], cloud: [], stands: ["1 uncommitted file"] }),
    overview: () => "State text",
    tasks: () => [task("t-open", "open"), task("t-secret", "secret")] as never,
    pending: () => [
      { key: "a", kind: "waiting", severity: "attention", projectId: "open", title: "Visible", detail: null, link: { view: "inbox" }, fingerprint: "1" },
      { key: "b", kind: "waiting", severity: "attention", projectId: "secret", title: "Hidden", detail: null, link: { view: "inbox" }, fingerprint: "2" },
    ] as never,
    usage: () => ({
      today: emptyTotals(), week: emptyTotals(), month: emptyTotals(), daily: [],
      byProject: [usageRow("open"), usageRow("secret")], byKind: [], byModel: [], byProgram: [],
      sessions: [usageRow("mine"), usageRow("incognito"), usageRow("secret-one")], workflows: [], limits: { claudeCode: null, updatedAt: null },
    }),
    cloud: () => ({
      status: "ok", message: null, reason: null, refreshedAt: null, refreshing: false,
      routines: [
        { id: "r1", name: "Open routine", enabled: true, finished: false, schedule: "Daily", nextRun: null, lastRun: null, link: "", sendTo: "worth-a-look", projectName: "OPEN", details: {} },
        { id: "r2", name: "Secret routine", enabled: true, finished: false, schedule: "Daily", nextRun: null, lastRun: null, link: "", sendTo: "worth-a-look", projectName: "SECRET", details: {} },
      ],
    } as never),
  });
  const tool = new OfficeTools({
    bus: { emit: vi.fn() }, store: { state: { workspace } }, settings: () => ({ workspaceRoot: root }),
    sessions: { find: (id: string) => all.find((entry) => entry.id === id) }, reads,
  } as unknown as ConstructorParameters<typeof OfficeTools>[0]);
  const call = (name: string, args: Record<string, unknown> = {}, chat = "mine") =>
    tool.request(chat, { kind: "call", name, arguments: args }, new AbortController().signal) as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  return { call };
}

describe("Office read tools", () => {
  it("never return an incognito session, in a list, by id or in the usage", async () => {
    const { call } = fixture();
    const list = await call("office_list_sessions", { includeArchived: true });
    expect(list["sessions"].map((entry: { id: string }) => entry.id)).not.toContain("incognito");
    expect(await call("office_get_session", { id: "incognito" })).toHaveProperty("error");
    expect((await call("office_get_usage"))["sessions"].map((entry: { key: string }) => entry.key)).not.toContain("incognito");
  });

  it("keep another project's private notes, sessions, tasks, items and routines away from a chat of a different project", async () => {
    const { call } = fixture({ projectId: "open" });
    const ids = (await call("office_list_sessions"))["sessions"].map((entry: { id: string }) => entry.id);
    expect(ids).toEqual(expect.arrayContaining(["mine", "open-one"]));
    expect(ids).not.toContain("secret-one");
    expect(await call("office_get_session", { id: "secret-one" })).toHaveProperty("error");
    expect(await call("office_project_status", { projectId: "secret" })).toHaveProperty("error");
    expect(await call("office_list_sessions", { projectId: "secret" })).toHaveProperty("error");
    expect((await call("office_list_tasks"))["tasks"].map((entry: { id: string }) => entry.id)).toEqual(["t-open"]);
    expect((await call("office_list_needs_you"))["items"].map((entry: { title: string }) => entry.title)).toEqual(["Visible"]);
    const usage = await call("office_get_usage");
    expect(usage["byProject"].map((entry: { key: string }) => entry.key)).toEqual(["open"]);
    expect(usage["sessions"].map((entry: { key: string }) => entry.key)).toEqual(["mine"]);
    expect((await call("office_list_cloud_routines"))["routines"].map((entry: { id: string }) => entry.id)).toEqual(["r1"]);
  });

  it("let a chat of that same project read its private project", async () => {
    const { call } = fixture({ projectId: "secret" });
    expect((await call("office_list_sessions"))["sessions"].map((entry: { id: string }) => entry.id)).toContain("secret-one");
    expect(await call("office_project_status", {})).toMatchObject({ project: { id: "secret" }, overview: "State text", stands: ["1 uncommitted file"] });
  });

  it("answers at once with no card, and filters by status, project and since", async () => {
    const { call } = fixture();
    expect((await call("office_list_sessions", { projectId: "open", since: "2026-11-29" }))["sessions"].map((entry: { id: string }) => entry.id).sort())
      .toEqual(["mine", "open-one"]);
    expect((await call("office_list_sessions", { status: "working" }))["sessions"]).toEqual([]);
    expect(await call("office_get_session", { id: "open-one" })).toMatchObject({ recap: { next: "Ship" }, filesChanged: ["a.ts"], lastAnswer: "The last words" });
    expect(await call("office_list_sessions", { since: "not a date" })).toHaveProperty("error");
  });

  it("lists pipelines, profiles and permission profiles with the workflows", async () => {
    const { call } = fixture();
    const catalog = await call("office_list_workflows");
    expect(catalog["profiles"]).toEqual([expect.objectContaining({ id: "builder", provider: "claude-code" })]);
    expect(catalog["permissionProfiles"].length).toBeGreaterThan(0);
  });
});

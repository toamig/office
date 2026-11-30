import { describe, expect, it, vi } from "vitest";
import { Bus } from "../../src/main/core/bus";
import { OfficeBuild } from "../../src/main/modules/chat/office-build";
import { OfficeTeam } from "../../src/main/modules/chat/office-team";
import { OfficeTools } from "../../src/main/modules/chat/office-tools";

type Row = Record<string, unknown> & { id: string; status: string; running: boolean; startedBy?: string };
const project = { id: "alpha", name: "Alpha", path: "alpha", pinned: false, archived: false };
const workspace = { projects: [project], roles: { builder: { provider: "claude-code", instructions: "" } }, permissionProfiles: {}, pipelines: {}, workflows: [], automations: [] };

function fixture(autonomy: string | null, limit = 2, defaultAutonomy = "ask-first") {
  const bus = new Bus();
  const rows = new Map<string, Row>();
  const base = { provider: "claude-code", projectId: "alpha", cwd: "x", incognito: false, archivedAt: null, updatedAt: "t", lastOutputAt: null, mode: "chat" };
  rows.set("chat", { ...base, id: "chat", title: "Boss", status: "working", running: true, autonomy });
  rows.set("incog", { ...base, id: "incog", title: "Secret", status: "idle", running: false, incognito: true });
  rows.set("foreign", { ...base, id: "foreign", title: "Other work", status: "working", running: true });
  let counter = 0;
  let concurrent = 0;
  let peak = 0;
  const started: Array<Record<string, unknown>> = [];
  const delivered: Array<[string, string]> = [];
  const stopped: string[] = [];
  const settle = (id: string, status = "idle"): void => {
    const row = rows.get(id)!;
    row.status = status;
    row.running = status === "working" || status === "starting" || status === "needs-you";
    concurrent = [...rows.values()].filter((entry) => entry.startedBy && entry.running && ["working", "starting", "needs-you"].includes(entry.status)).length;
    bus.emit("session.status", { id, status });
  };
  const team = new OfficeTeam({
    bus, workspace: () => workspace as never,
    list: () => [...rows.values()] as never,
    start: (input) => {
      started.push(input as never);
      const id = `s${++counter}`;
      const row: Row = { ...base, id, title: input.title ?? id, status: "working", running: true };
      rows.set(id, row);
      return row as never;
    },
    link: (id, chat) => {
      rows.get(id)!.startedBy = chat;
      concurrent = [...rows.values()].filter((entry) => entry.startedBy && entry.running).length;
      peak = Math.max(peak, concurrent);
    },
    deliver: (id, text) => { delivered.push([id, text]); },
    stop: async (id) => { stopped.push(id); },
    limit: () => limit,
    worktree: async (_project, name) => `wt/${name}`,
    recapOf: (id) => id === "s1" ? { sessionId: id, at: "t", asked: "A", done: ["d"], unfinished: [], next: null } : null,
    lastAnswer: (id) => `answer of ${id}`,
    lookup: (_caller, id) => { const row = rows.get(id); return row && !row.incognito ? row as never : undefined; },
    confirmedFullAuto: () => true,
    defaultAutonomy: () => defaultAutonomy,
    sleep: () => new Promise(() => undefined),
  });
  const build = new OfficeBuild({ workspace: () => workspace as never } as never);
  const tool = new OfficeTools({
    bus, store: { state: { workspace } }, build, team,
    settings: () => ({ workspaceRoot: "root" }),
    sessions: { find: (id: string) => rows.get(id) },
  } as unknown as ConstructorParameters<typeof OfficeTools>[0]);
  const abort = new AbortController();
  return {
    tool, team, rows, settle, started, delivered, stopped, peak: () => peak,
    call: (name: string, args: unknown) => tool.request("chat", { kind: "call", name, arguments: args }, abort.signal) as Promise<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

const three = { sessions: [{ goal: "One" }, { goal: "Two", worktree: true, profile: "builder" }, { goal: "Three", firstMessage: "Do three" }] };

describe("Office team tools", () => {
  it("start nothing until one card for the whole batch is approved, and link each session to the chat", async () => {
    const f = fixture("full-auto", 5);
    const result = f.call("office_start_sessions", three);
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    expect(f.started).toEqual([]);
    expect(f.tool.list("chat")[0]!.title).toBe("Start 3 sessions");
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    const out = await result;
    expect(out["sessions"].map((entry: { id: string }) => entry.id)).toEqual(["s1", "s2", "s3"]);
    expect(f.team.team("chat").map((row) => row.id).sort()).toEqual(["s1", "s2", "s3"]);
    expect(f.started[1]).toMatchObject({ cwd: "wt/Two", roleId: "builder", mode: "chat" });
    expect(f.started[2]).toMatchObject({ prompt: "Do three" });
    expect(f.started[0]).toMatchObject({ prompt: "One" });
  });

  it("hold the running limit: a start over it waits for a free place", async () => {
    const f = fixture("act-on-risk", 2);
    const result = f.call("office_start_sessions", three);
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await vi.waitFor(() => expect(f.started).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(f.started).toHaveLength(2);
    expect(f.team.active()).toBe(2);
    f.settle("s1");
    await vi.waitFor(() => expect(f.started).toHaveLength(3));
    expect(f.peak()).toBeLessThanOrEqual(2);
    const out = await result;
    expect(out["sessions"]).toHaveLength(3);
  });

  it("answers the owner at once even while sessions wait for a place", async () => {
    const f = fixture("act-on-risk", 1);
    const result = f.call("office_start_sessions", { sessions: [{ goal: "A" }, { goal: "B" }] });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await expect(f.tool.answer("chat", f.tool.list("chat")[0]!.id, true)).resolves.toBeUndefined();
    expect(f.started).toHaveLength(1);
    f.settle("s1");
    expect((await result)["sessions"]).toHaveLength(2);
  });

  it("wait returns exactly the named sessions, once each has ended its turn or asked", async () => {
    const f = fixture("act-on-risk", 5);
    const started = f.call("office_start_sessions", three);
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await started;
    let finished = false;
    const waited = f.call("office_wait_for_sessions", { ids: ["s1", "s3", "s1"] }).then((out) => { finished = true; return out; });
    f.settle("s1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(false);
    f.settle("s3", "needs-you");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(true);
    const out = await waited;
    expect(out["sessions"].map((entry: { id: string }) => entry.id)).toEqual(["s1", "s3"]);
    expect(out["sessions"][0]).toMatchObject({ state: "turn-ended", lastAnswer: "answer of s1", recap: { asked: "A" } });
    expect(out["sessions"][1]).toMatchObject({ state: "asking-the-owner" });
    expect(out["timedOut"]).toBe(false);
  });

  it("wait refuses a session that does not exist, an incognito one, and the chat itself", async () => {
    const f = fixture("act-on-risk");
    expect(await f.call("office_wait_for_sessions", { ids: ["nope"] })).toHaveProperty("error");
    expect(await f.call("office_wait_for_sessions", { ids: ["incog"] })).toHaveProperty("error");
    expect(await f.call("office_wait_for_sessions", { ids: ["chat"] })).toHaveProperty("error");
    expect(await f.call("office_send_to_session", { id: "incog", text: "hi" })).toHaveProperty("error");
  });

  it("skip the card for send and stop only on the chat's own team, at Act and ask on risk and Full auto", async () => {
    for (const level of ["act-on-risk", "full-auto"]) {
      const f = fixture(level, 5);
      f.rows.set("mine", { id: "mine", status: "working", running: true, startedBy: "chat", title: "Mine", incognito: false, archivedAt: null, provider: "claude-code", projectId: "alpha", mode: "chat" });
      expect(await f.call("office_send_to_session", { id: "mine", text: "go" })).not.toHaveProperty("error");
      expect(f.delivered).toEqual([["mine", "go"]]);
      expect(await f.call("office_stop_session", { id: "mine" })).not.toHaveProperty("error");
      expect(f.stopped).toEqual(["mine"]);
      expect(f.tool.list("chat")).toEqual([]);
      // A session somebody else started always asks, even under Full auto.
      const pending = f.call("office_send_to_session", { id: "foreign", text: "hello" });
      await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
      expect(f.delivered).toHaveLength(1);
      await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
      await pending;
      expect(f.delivered).toHaveLength(2);
      const stop = f.call("office_stop_session", { id: "foreign" });
      await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
      expect(f.stopped).toEqual(["mine"]);
      await f.tool.answer("chat", f.tool.list("chat")[0]!.id, false);
      expect(await stop).toHaveProperty("error");
      expect(f.stopped).toEqual(["mine"]);
    }
  });

  it("a chat without its own level works at the owner's default, for the team exception too", async () => {
    for (const [fallback, asks] of [["act-on-risk", false], ["ask-first", true]] as const) {
      const f = fixture(null, 5, fallback);
      f.rows.set("mine", { id: "mine", status: "working", running: true, startedBy: "chat", title: "Mine", incognito: false, archivedAt: null, provider: "claude-code", projectId: "alpha", mode: "chat" });
      const sent = f.call("office_send_to_session", { id: "mine", text: "go" });
      if (asks) {
        await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
        expect(f.delivered).toEqual([]);
        await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
      }
      await sent;
      expect(f.delivered).toEqual([["mine", "go"]]);
    }
  });

  it("ask for send and stop even on the chat's own team at Ask first", async () => {
    const f = fixture("ask-first", 5);
    f.rows.set("mine", { id: "mine", status: "working", running: true, startedBy: "chat", title: "Mine", incognito: false, archivedAt: null, provider: "claude-code", projectId: "alpha", mode: "chat" });
    const sent = f.call("office_send_to_session", { id: "mine", text: "go" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    expect(f.delivered).toEqual([]);
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await sent;
    expect(f.delivered).toEqual([["mine", "go"]]);
    const stop = f.call("office_stop_session", { id: "mine" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    expect(f.stopped).toEqual([]);
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await stop;
    expect(f.stopped).toEqual(["mine"]);
  });

  it("let the owner edit one session of the batch on the card", async () => {
    const f = fixture("act-on-risk", 5);
    const result = f.call("office_start_sessions", { sessions: [{ goal: "One" }, { goal: "Two" }] });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true, { session2_goal: "Second", session2_worktree: true });
    await result;
    expect(f.started[1]).toMatchObject({ title: "Second", cwd: "wt/Second" });
  });

  it("refuse a profile that does not exist and a project the chat cannot use", async () => {
    const f = fixture("act-on-risk");
    expect(await f.call("office_start_sessions", { sessions: [{ goal: "x", profile: "ghost" }] })).toHaveProperty("error");
    expect(await f.call("office_start_sessions", { sessions: [{ goal: "x", projectId: "nope" }] })).toHaveProperty("error");
    expect(f.tool.list("chat")).toEqual([]);
  });
});

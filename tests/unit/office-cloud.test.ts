import { describe, expect, it, vi } from "vitest";
import { OfficeCloud } from "../../src/main/modules/chat/office-cloud";
import { OfficeTools } from "../../src/main/modules/chat/office-tools";

const routine = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Routine ${id}`, enabled: true, finished: false, schedule: "Daily", nextRun: null, lastRun: null, link: "", sendTo: "worth-a-look", projectName: null, details: {}, ...over,
});

function fixture(autonomy: string) {
  const runNow = vi.fn(async () => undefined);
  const setEnabled = vi.fn(async () => undefined);
  const cloud = new OfficeCloud({
    state: () => ({ status: "ok", message: null, reason: null, refreshedAt: null, refreshing: false, routines: [
      routine("trig_a"), routine("trig_off", { enabled: false }), routine("trig_done", { finished: true }), routine("trig_secret", { projectName: "Secret" }),
    ] }) as never,
    runNow, setEnabled, hidden: () => new Set(["Secret"]),
  });
  const tool = new OfficeTools({
    bus: { emit: vi.fn() }, store: { state: { workspace: null } }, cloud,
    settings: () => ({ workspaceRoot: "root" }),
    sessions: { find: () => ({ running: true, autonomy, incognito: false }) },
  } as unknown as ConstructorParameters<typeof OfficeTools>[0]);
  const abort = new AbortController();
  return { tool, runNow, setEnabled, call: (name: string, args: unknown) => tool.request("chat", { kind: "call", name, arguments: args }, abort.signal) as Promise<Record<string, unknown>> };
}

describe("cloud routines from chat", () => {
  it("run and pause nothing until the card is approved, at every autonomy level, and then confirm M20's call", async () => {
    for (const level of ["ask-first", "act-on-risk", "full-auto"]) {
      const f = fixture(level);
      const run = f.call("office_run_routine", { id: "trig_a" });
      await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
      expect(f.tool.list("chat")[0]!.preview).toEqual([{ label: "Change", text: "Run Routine trig_a now in the cloud." }]);
      expect(f.runNow).not.toHaveBeenCalled();
      await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
      await run;
      expect(f.runNow).toHaveBeenCalledWith("trig_a", true);
      const pause = f.call("office_pause_routine", { id: "trig_a", pause: true });
      await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
      expect(f.setEnabled).not.toHaveBeenCalled();
      await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
      await pause;
      expect(f.setEnabled).toHaveBeenCalledWith("trig_a", false, true);
    }
  });

  it("does nothing when the card is discarded, and resumes a paused routine", async () => {
    const f = fixture("full-auto");
    const run = f.call("office_run_routine", { id: "trig_a" });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, false);
    expect(await run).toHaveProperty("error");
    expect(f.runNow).not.toHaveBeenCalled();
    const resume = f.call("office_pause_routine", { id: "trig_off", pause: false });
    await vi.waitFor(() => expect(f.tool.list("chat")).toHaveLength(1));
    await f.tool.answer("chat", f.tool.list("chat")[0]!.id, true);
    await resume;
    expect(f.setEnabled).toHaveBeenCalledWith("trig_off", true, true);
  });

  it("refuses an unknown, finished, hidden or already paused routine without a card", async () => {
    const f = fixture("act-on-risk");
    for (const [name, args] of [
      ["office_run_routine", { id: "nope" }], ["office_run_routine", { id: "trig_done" }], ["office_run_routine", { id: "trig_secret" }],
      ["office_pause_routine", { id: "trig_off", pause: true }], ["office_pause_routine", { id: "trig_a", pause: false }],
    ] as const) expect(await f.call(name, args), `${name} ${JSON.stringify(args)}`).toHaveProperty("error");
    expect(f.tool.list("chat")).toEqual([]);
  });
});

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../../src/main/core/db";
import { Recorder } from "../../src/main/modules/vault/recorder";
import { brainRelative, Cursor, filedNotes, readRecording } from "../../src/main/modules/vault/recording-input";
import { checkAdr, readAdrs, recordingPrompt, titleWords } from "../../src/main/modules/vault/recording-plan";
import { VaultWriter } from "../../src/main/modules/vault/writer";
import type { SessionRow } from "../../src/shared/models";
import { Workspace } from "../../src/shared/schemas";
import { commit, sh, tmp, write } from "../fixtures/repos/make";

let root: string;
let db: ReturnType<typeof openDb>;
beforeEach(() => {
  root = tmp("office-recorder-filed-");
  db = openDb(join(root, "office.db"));
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const brainRoot = join("C:", "Brain");
const use = (name: string, input: Record<string, unknown>) => ({ t: "tool-use", name, input });
const at = "2026-11-30T09:00:00Z";
const line = (seq: number, event: Record<string, unknown>) => `${JSON.stringify({ seq, at, event })}\n`;

describe("the notes a session filed itself", () => {
  it("are the Write, Edit and MultiEdit calls inside the brain, by path, with the new text", () => {
    const filed = filedNotes([
      use("Write", { file_path: join(brainRoot, "Projects", "Alpha", "Decisions.md"), content: "## ADR-4: Use teal\n" }),
      use("Edit", { file_path: join(brainRoot, "Projects", "Alpha", "Decisions.md"), old_string: "x", new_string: "More about teal" }),
      use("MultiEdit", { file_path: join(brainRoot, "Projects", "Alpha", "Notes.md"), edits: [{ old_string: "a", new_string: "first" }, { old_string: "b", new_string: "second" }] }),
      use("Write", { file_path: join("D:", "code", "app.ts"), content: "outside the brain" }),
      use("Edit", { file_path: join(brainRoot, ".git", "config"), new_string: "git's own" }),
      use("Read", { file_path: join(brainRoot, "Projects", "Alpha", "Overview.md") }),
      { t: "assistant", name: undefined },
    ], brainRoot);
    expect(filed.map((note) => note.path)).toEqual(["Projects/Alpha/Decisions.md", "Projects/Alpha/Notes.md"]);
    expect(filed[0]!.text).toContain("ADR-4: Use teal");
    expect(filed[0]!.text).toContain("More about teal");
    expect(filed[1]!.text).toContain("first");
    expect(filed[1]!.text).toContain("second");
  });

  it("are clipped, and a path outside the brain or without a root is no path", () => {
    const [note] = filedNotes([use("Write", { file_path: join(brainRoot, "Big.md"), content: "x".repeat(10_000) })], brainRoot);
    expect(note!.text.length).toBeLessThanOrEqual(1500);
    expect(brainRelative(brainRoot, join(brainRoot, "..", "Other", "a.md"))).toBeNull();
    expect(brainRelative("", join(brainRoot, "a.md"))).toBeNull();
    expect(brainRelative(brainRoot, "Projects/a.md")).toBe("Projects/a.md");
  });

  it("come out of the transcript with the new messages only, and leave the messages as they were", () => {
    write(root, "chats/s1/chat.jsonl",
      line(1, { t: "user", id: "m1", text: "Decide the colour", images: 0 })
      + line(2, { t: "tool-use", id: "t1", name: "Write", input: { file_path: join(root, "brain", "Projects", "Alpha", "Decisions.md"), content: "## ADR-9: Teal\n" } })
      + line(3, { t: "assistant", id: "a1", text: "Filed it as ADR-9.", thinking: "" }));
    const first = readRecording(join(root, "chats"), join(root, "terminals"), "s1", Cursor.parse({}), join(root, "brain"));
    expect(first.filed).toEqual([{ path: "Projects/Alpha/Decisions.md", text: "## ADR-9: Teal\n" }]);
    expect(first.text).toBe("Owner: Decide the colour\n\nAssistant: Filed it as ADR-9.");
    const again = readRecording(join(root, "chats"), join(root, "terminals"), "s1", Cursor.parse({ chat: first.cursor.chat }), join(root, "brain"));
    expect(again.filed).toEqual([]);
    expect(readRecording(join(root, "chats"), join(root, "terminals"), "s1", Cursor.parse({}), "").filed).toEqual([]);
  });

  it("are given to the recorder as data under 'Already filed by this session', with a rule to skip what they cover", () => {
    const prompt = recordingPrompt("Owner: hello", false, false, "", true, null, [{ path: "Projects/Alpha/Decisions.md", text: "## ADR-9: Teal" }]);
    expect(prompt).toContain("Already filed by this session");
    expect(prompt).toContain("File Projects/Alpha/Decisions.md");
    expect(prompt).toContain("> ## ADR-9: Teal");
    expect(prompt).toContain("Skip every note, decision and open item that these files already cover");
    expect(prompt).toContain("Still write the recap and where the project stands");
    expect(prompt.indexOf("Already filed by this session")).toBeLessThan(prompt.indexOf("Owner: hello"));
    expect(recordingPrompt("Owner: hello", false, false)).not.toContain("Already filed");
  });
});

const decisions = [
  "# Decisions", "",
  "## ADR-1: Use Postgres for storage", "", "**Status:** Accepted", "**Date:** 2026-10-01", "**Decision:** Postgres holds the data.", "",
  "## ADR-2: Adopt a teal accent colour", "", "**Status:** Accepted", "**Date:** 2026-11-30", "**Decision:** The accent is teal.", "",
].join("\n");
const span = { from: "2026-11-29", to: "2026-11-30" };

describe("a decision the session already filed", () => {
  it("reads the ADRs of a note with their dates", () => {
    expect(readAdrs(decisions).map((adr) => [adr.number, adr.title, adr.date])).toEqual([
      [1, "Use Postgres for storage", "2026-10-01"], [2, "Adopt a teal accent colour", "2026-11-30"],
    ]);
    expect(titleWords("The Teal accent, colour!")).toEqual(["accent", "colour", "teal"]);
  });

  it("is a duplicate when an ADR of the span has the same title words in any order, and unsure when one word differs", () => {
    expect(checkAdr(decisions, { title: "Teal accent colour adopted?", text: "x" }, span)).toBe("unsure");
    expect(checkAdr(decisions, { title: "Adopt teal as the accent colour", text: "x" }, span)).toBe("duplicate");
    expect(checkAdr(decisions, { title: "Colour accent teal adopt", text: "x" }, span)).toBe("duplicate");
  });

  it("is a duplicate when the decision line matches, and unsure when most of the title words are shared", () => {
    expect(checkAdr(decisions, { title: "Something else", text: "The accent is teal" }, span)).toBe("duplicate");
    expect(checkAdr(decisions, { title: "Adopt a teal accent", text: "other words" }, span)).toBe("unsure");
  });

  it("is new when the matching ADR is older than the session or the titles differ", () => {
    expect(checkAdr(decisions, { title: "Use Postgres for storage", text: "x" }, span)).toBe("new");
    expect(checkAdr(decisions, { title: "Pick a database", text: "x" }, span)).toBe("new");
    expect(checkAdr("", { title: "Adopt teal", text: "x" }, span)).toBe("new");
  });
});

describe("the recorder and a session that filed its own decision", () => {
  const workspace = Workspace.parse({
    version: 1, vault: { kind: "folder" }, projects: [{ id: "alpha", name: "Alpha", path: "Alpha", vault: "Projects/Alpha" }],
    roles: {}, pipelines: {}, notifications: { urgent: [] },
  });

  function setup(plan: unknown) {
    const brain = join(root, "Brain");
    write(brain, "Projects/Alpha/Overview.md", "# Alpha\n");
    write(brain, "Projects/Alpha/Decisions.md", decisions);
    write(brain, "Common/rules.json", JSON.stringify({
      name: "own", source: "own", read: "Common/AGENTS.md", write: "Common/Authoring.md",
      placement: "Common/Authoring.md#Placement", templates: "Common/Templates.md",
    }));
    write(brain, "Common/Authoring.md", "# Authoring\n\n## Placement\n\nDecisions go in Decisions.\n");
    sh(brain, "init", "-q", "-b", "main");
    commit(brain, "Projects/Alpha/Overview.md", "# Alpha\n", "Start the fixture");
    sh(brain, "add", "-A");
    sh(brain, "commit", "-q", "-m", "Notes");
    const writer = new VaultWriter({ hubRoot: () => null, onWarning: vi.fn(), today: () => "2026-11-30" });
    const complete = vi.fn<(session: SessionRow, prompt: string) => Promise<string>>().mockResolvedValue(JSON.stringify(plan));
    const recorder = new Recorder({
      db, writer, workspace: () => workspace, root: () => brain, projectFolder: () => undefined, sessions: () => [],
      chatsDir: join(root, "chats"), terminalsDir: join(root, "terminals"),
      settings: () => ({ enabled: true, learning: false, idleMinutes: 10 }), complete, changed: vi.fn(),
    });
    const session = {
      id: "one", provider: "fake", projectId: "alpha", brainRoot: brain, cwd: join(root, "code"), incognito: false, role: null,
      createdAt: "2026-11-30T08:00:00Z",
    } as SessionRow;
    write(root, "chats/one/chat.jsonl", line(1, { t: "user", id: "m", text: "We chose teal", images: 0 })
      + line(2, { t: "tool-use", id: "t", name: "Edit", input: { file_path: join(brain, "Projects", "Alpha", "Decisions.md"), new_string: "teal" } }));
    return { recorder, session, complete, brain };
  }
  const decision = (title: string, certainty = "save") => ({ entries: [
    { destination: "decision", text: title, certainty, decision: { title } },
    { destination: "journal", text: "Talked about the accent", certainty: "save" },
  ] });

  it("shows the recorder what the session wrote", async () => {
    const { recorder, session, complete } = setup(decision("A different choice entirely"));
    await recorder.record(session);
    expect(complete.mock.calls[0]![1]).toContain("Already filed by this session");
    expect(complete.mock.calls[0]![1]).toContain("File Projects/Alpha/Decisions.md");
  });

  it("skips an ADR that matches the one the session filed, and still files the rest", async () => {
    const { recorder, session, brain } = setup(decision("Adopt teal as the accent colour"));
    expect(await recorder.record(session)).toEqual({ saved: 1, proposed: 0 });
    expect(sh(brain, "show", "HEAD:Projects/Alpha/Decisions.md").match(/## ADR-/g)).toHaveLength(2);
    expect(recorder.pending()).toEqual([]);
  });

  it("asks 'Save this?' instead of writing when the match is only close", async () => {
    const { recorder, session, brain } = setup(decision("Adopt a teal accent"));
    expect(await recorder.record(session)).toEqual({ saved: 1, proposed: 1 });
    expect(recorder.pending()).toMatchObject([{ title: "Save this?", detail: "Adopt a teal accent" }]);
    expect(sh(brain, "show", "HEAD:Projects/Alpha/Decisions.md").match(/## ADR-/g)).toHaveLength(2);
  });

  it("files a decision the session did not file", async () => {
    const { recorder, session, brain } = setup(decision("Pick a database host"));
    expect(await recorder.record(session)).toEqual({ saved: 2, proposed: 0 });
    expect(sh(brain, "show", "HEAD:Projects/Alpha/Decisions.md")).toContain("## ADR-3: Pick a database host");
  });
});

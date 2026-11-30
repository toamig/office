import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { PendingItem, RecordedNote, SessionRow, WrapUpResult } from "../../../shared/models";
import type { Workspace } from "../../../shared/types";
import type { Db } from "../../core/db";
import { nowIso } from "../../core/util";
import { Cursor, readRecording } from "./recording-input";
import { appendDecision, checkAdr, DecisionDetails, type Entry, localDayOf, type RecordTarget, parsePlan, recordTarget, recordingPrompt } from "./recording-plan";
import { readRulePack, ruleBody } from "./rule-pack";
import { appendToSection, formatWaitingLine } from "./openitems";
import { replaceSection, sectionLines } from "./sections";
import { quoteAsData } from "../../../shared/cloud";
import { recentCloudRuns } from "../cloud/reports";
import { recapLine, type Recap, type SessionRecap } from "../../../shared/recap";
import { notesPath, readText } from "./scope";
import type { VaultWriter } from "./writer";

interface RecorderDeps {
  db: Db;
  writer: VaultWriter;
  workspace: () => Workspace | null;
  root: () => string;
  projectFolder: (id: string) => string | undefined;
  sessions: () => SessionRow[];
  chatsDir: string;
  terminalsDir: string;
  settings: () => { enabled: boolean; learning: boolean; idleMinutes: number };
  complete: (session: SessionRow, prompt: string) => Promise<string | null>;
  changed: () => void;
  afterSave?: (root: string) => Promise<void>;
}

type Proposal = Pick<Entry, "destination" | "text"> & {
  id: string;
  workspace: string;
  project_id: string | null;
  created_at: string;
  decision?: string | null;
};

const empty = (): WrapUpResult => ({ saved: 0, proposed: 0 });

/** The section of a project's Overview that holds where the project stands now. */
export const STATE_HEADING = "Where it stands";

export class Recorder {
  private readonly active = new Map<string, Promise<WrapUpResult>>();
  private nextIdle = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: RecorderDeps) {
    deps.db.prepare("UPDATE recorder_proposals SET state = 'ask' WHERE state = 'writing'").run();
  }

  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.checkIdle(), 60_000);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async checkIdle(): Promise<void> {
    const { enabled, idleMinutes } = this.deps.settings();
    if (!enabled || this.active.size) return;
    const now = Date.now();
    const age = idleMinutes * 60_000;
    for (const session of this.deps.sessions()) {
      if (session.status === "starting" || session.status === "working" || session.status === "needs-you")
        continue;
      const updated = Math.max(Date.parse(session.updatedAt), Date.parse(session.lastOutputAt ?? session.updatedAt));
      if (now - updated < age || (this.nextIdle.get(session.id) ?? 0) > now) continue;
      this.nextIdle.set(session.id, now + age);
      const result = await this.record(session);
      if (result.saved || result.proposed || result.error || result.stopped) break;
    }
  }

  record(session: SessionRow): Promise<WrapUpResult> {
    if (session.incognito || session.provider === "terminal" || !this.deps.settings().enabled)
      return Promise.resolve(empty());
    const active = this.active.get(session.id);
    if (active) return active;
    const recording = this.recordNew(session).catch((error: unknown) => ({
      ...empty(),
      error: error instanceof Error ? error.message : "The recorder could not read this session.",
    })).finally(() => this.active.delete(session.id));
    this.active.set(session.id, recording);
    return recording;
  }

  private belongs(session: SessionRow, root: string): boolean {
    if (session.brainRoot) return resolve(session.brainRoot) === resolve(root);
    const folder = session.projectId ? this.deps.projectFolder(session.projectId) : undefined;
    return Boolean(folder && resolve(session.cwd) === resolve(folder));
  }

  private async recordNew(session: SessionRow): Promise<WrapUpResult> {
    const { db, chatsDir, terminalsDir } = this.deps;
    const ws = this.deps.workspace();
    const root = this.deps.root();
    const general = !session.projectId && (session.role === "chat" || session.role === "explore");
    if (!ws || !root || !this.belongs(session, root) || (!session.projectId && !general)) return empty();
    if (!recordTarget(ws, root, session.projectId, "journal")) return empty();
    const prev = db.prepare("SELECT cursor FROM recorder_cursors WHERE session_id = ?").get(session.id) as { cursor: string } | undefined;
    const cursor = Cursor.parse(prev ? JSON.parse(prev.cursor) : {});
    const delta = readRecording(chatsDir, terminalsDir, session.id, cursor, root);
    if (!delta.text.trim()) return empty();
    const learning = this.deps.settings().learning;
    const pack = readRulePack(root);
    const result = await this.deps.complete(session, recordingPrompt(delta.text + this.cloudContext(session, general), general, learning,
      pack ? ruleBody(root, pack.placement) : "", !!pack, this.recapOf(session.id), delta.filed));
    if (result === null) return { ...empty(), stopped: true };
    if (this.deps.root() !== root || !this.deps.settings().enabled) return empty();
    const plan = parsePlan(result);
    if (!general && plan.recap) this.storeRecap(session, plan.recap);
    if (!general && plan.state?.length && session.projectId) {
      try { await this.writeState(root, session.projectId, plan.state); } catch { /* the state is kept by the next run */ }
    }
    const entries = plan.entries.flatMap((entry) => {
      if ((entry.destination === "lesson" || entry.destination === "profile") && !learning) return [];
      const target = this.target(root, session.projectId, entry.destination);
      if (!target) return [];
      if (entry.destination === "decision" && pack && !general) {
        // A session that filed its own ADR must not get a second one in other words.
        const verdict = this.adrVerdict(root, target, entry, session);
        if (verdict === "duplicate") return [];
        if (verdict === "unsure") return [{ entry: { ...entry, certainty: "ask" as const }, target }];
      }
      return [{ entry, target }];
    });
    return await this.fileEntries(session, root, delta.cursor, entries);
  }

  /** Whether the project's Decisions note already gained this decision while the session ran. */
  private adrVerdict(root: string, target: RecordTarget, entry: Entry, session: SessionRow): ReturnType<typeof checkAdr> {
    const path = notesPath(root, target.path);
    if (!path) return "new";
    const today = this.deps.writer.today();
    const from = session.createdAt ? localDayOf(session.createdAt) : today;
    return checkAdr(readText(path), { title: entry.decision?.title ?? entry.text, text: entry.text }, { from, to: today });
  }

  /** The cloud routine runs of the session's project in the last three days, quoted as data, for the project's state. */
  private cloudContext(session: SessionRow, general: boolean): string {
    if (general || !session.projectId) return "";
    const runs = recentCloudRuns(this.deps.db, session.projectId, new Date(Date.now() - 3 * 86_400_000), 3);
    if (runs.length === 0) return "";
    const lines = runs.map((run) => `${run.routine}: ${run.state}${run.state === "failed" ? ` (${run.failure ?? "no reason given"})` : run.excerpt ? `, result: ${run.excerpt.slice(0, 400)}` : ""}`);
    return `\n\nCloud routine runs of this project (they count for where it stands)\n${quoteAsData(lines.join("\n"))}`;
  }

  /** Keeps the latest recap of a session; it is shown when the session is reopened and read by the brief. */
  private storeRecap(session: SessionRow, recap: Recap): void {
    this.deps.db.prepare(`INSERT INTO session_recaps (session_id, project_id, at, asked, done, unfinished, next_step) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET project_id = excluded.project_id, at = excluded.at, asked = excluded.asked, done = excluded.done,
      unfinished = excluded.unfinished, next_step = excluded.next_step`)
      .run(session.id, session.projectId, nowIso(), recap.asked, JSON.stringify(recap.done), JSON.stringify(recap.unfinished), recap.next);
    this.deps.changed();
  }

  recapOf(sessionId: string): SessionRecap | null {
    const row = this.deps.db.prepare("SELECT at, asked, done, unfinished, next_step FROM session_recaps WHERE session_id = ?")
      .get(sessionId) as { at: string; asked: string; done: string; unfinished: string; next_step: string | null } | undefined;
    if (!row) return null;
    const list = (json: string): string[] => { try { const value: unknown = JSON.parse(json); return Array.isArray(value) ? value.map(String) : []; } catch { return []; } };
    return { sessionId, at: row.at, asked: row.asked, done: list(row.done), unfinished: list(row.unfinished), next: row.next_step };
  }

  /** One line for each session that has a recap, for the Sessions list. */
  recapLines(): Record<string, string> {
    const rows = this.deps.db.prepare("SELECT session_id, asked, next_step FROM session_recaps").all() as Array<{ session_id: string; asked: string; next_step: string | null }>;
    return Object.fromEntries(rows.map((row) => [row.session_id, recapLine({ asked: row.asked, next: row.next_step })]));
  }

  /** Keeps the project's Overview current: its "Where it stands" section is the state the brief and new sessions read. */
  private async writeState(root: string, projectId: string, state: string[]): Promise<void> {
    const ws = this.deps.workspace();
    const project = ws?.projects.find((entry) => entry.id === projectId);
    if (!ws || ws.vault.kind === "none" || !project || project.vault === undefined || this.deps.root() !== root) return;
    const relative = `${project.vault}/Overview.md`.replaceAll("\\", "/");
    const path = notesPath(root, relative);
    if (!path) return;
    const { writer } = this.deps;
    const date = writer.today();
    const body = [...state.map((line) => `- ${line}`), "", `Updated ${date} by the Office recorder.`];
    const facts = (lines: string[]): string => lines.filter((line) => line.trim() && !line.startsWith("Updated ")).join(" | ");
    const same = (current: string[] | null): boolean => current !== null && facts(current) === facts(body);
    const result = await writer.edit(path, `${project.name}: update where it stands`, (content) =>
      same(sectionLines(content, STATE_HEADING)) ? content : replaceSection(content, STATE_HEADING, body));
    if (result.committed) await this.deps.afterSave?.(root);
  }

  private async fileEntries(
    session: SessionRow,
    root: string,
    cursor: Cursor,
    entries: Array<{ entry: Entry; target: RecordTarget }>,
  ): Promise<WrapUpResult> {
    const { db } = this.deps;
    const grouped = new Map<string, Proposal[]>();
    let proposed = 0;
    const insert = db.prepare(`INSERT INTO recorder_proposals
      (id, workspace, project_id, destination, text, created_at, state, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    db.transaction(() => {
      for (const { entry, target } of entries) {
        const proposal: Proposal = {
          id: randomUUID(), workspace: root, project_id: session.projectId,
          destination: entry.destination, text: entry.text, created_at: nowIso(),
          decision: entry.destination === "decision" && entry.decision ? JSON.stringify(entry.decision) : null,
        };
        insert.run(proposal.id, root, proposal.project_id, proposal.destination, proposal.text, proposal.created_at,
          entry.certainty === "ask" ? "ask" : "writing", proposal.decision);
        if (entry.certainty === "ask") proposed++;
        else grouped.set(target.path, [...(grouped.get(target.path) ?? []), proposal]);
      }
      db.prepare(`INSERT INTO recorder_cursors VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET cursor = excluded.cursor`).run(session.id, JSON.stringify(cursor));
    })();
    let saved = 0;
    for (const batch of grouped.values()) {
      try {
        saved += await this.save(batch);
      } catch {
        for (const row of batch) db.prepare("UPDATE recorder_proposals SET state = 'ask' WHERE id = ?").run(row.id);
        proposed += batch.length;
      }
    }
    if (saved) await this.deps.afterSave?.(root);
    if (entries.length) this.deps.changed();
    return { saved, proposed };
  }

  private target(root: string, projectId: string | null, destination: Entry["destination"]): RecordTarget | null {
    const ws = this.deps.workspace();
    if (!ws || this.deps.root() !== root) return null;
    const target = recordTarget(ws, root, projectId, destination);
    return target && notesPath(root, target.path) ? target : null;
  }

  private async save(batch: Proposal[]): Promise<number> {
    const first = batch[0];
    if (!first) return 0;
    const { db, writer } = this.deps;
    const target = this.target(first.workspace, first.project_id, first.destination);
    const path = target && notesPath(first.workspace, target.path);
    if (!target || !path) throw new Error("This note has no safe location in the current brain.");
    const checkPath = () => {
      const current = this.target(first.workspace, first.project_id, first.destination);
      if (!current || notesPath(first.workspace, current.path) !== path)
        throw new Error("The note's destination changed.");
    };
    mkdirSync(dirname(path), { recursive: true });
    const date = writer.today();
    const useAdr = !!readRulePack(first.workspace);
    const result = await writer.edit(path, `${target.name}: record ${target.path.split("/").at(-1)}`, (content) => {
      for (const row of batch) {
        const current = this.target(row.workspace, row.project_id, row.destination);
        if (current?.path !== target.path || !current.heading) throw new Error("The note's destination changed.");
        if (useAdr && row.destination === "decision") {
          const details = row.decision ? DecisionDetails.parse(JSON.parse(row.decision)) : undefined;
          content = appendDecision(content, date, row.text, details);
          continue;
        }
        const line = row.destination === "waiting"
          ? formatWaitingLine(date, row.text, "Office recorder")
          : `- ${date} ${row.text}`;
        const textOf = (entry: string) => entry.replace(/^(- (?:\[ \] )?)\d{4}-\d{2}-\d{2} /, "$1");
        if (!content.split(/\r?\n/).some((entry) => textOf(entry) === textOf(line)))
          content = appendToSection(content, current.heading, line);
      }
      return content;
    }, target.initial, checkPath);
    db.transaction(() => {
      if (result.commit) db.prepare("INSERT INTO recorder_saves VALUES (?, ?, ?, ?, ?, ?, NULL)")
        .run(first.id, first.workspace, target.path, batch.map((row) => row.text).join(" "), result.commit, nowIso());
      for (const proposal of batch)
        db.prepare("UPDATE recorder_proposals SET state = 'saved' WHERE id = ?").run(proposal.id);
    })();
    return result.committed ? 1 : 0;
  }

  pending(): PendingItem[] {
    const rows = this.deps.db.prepare("SELECT * FROM recorder_proposals WHERE workspace = ? AND state = 'ask' ORDER BY created_at")
      .all(this.deps.root()) as Proposal[];
    return rows.map((row) => ({
      key: `save:${row.id}`, kind: "save-proposal", severity: "attention",
      projectId: row.project_id, title: "Save this?", detail: row.text,
      link: { view: "inbox" }, fingerprint: row.id, proposalId: row.id,
    }));
  }

  async answer(id: string, save: boolean): Promise<void> {
    const { db } = this.deps;
    const row = db.prepare("SELECT * FROM recorder_proposals WHERE id = ? AND workspace = ? AND state = 'ask'")
      .get(id, this.deps.root()) as Proposal | undefined;
    if (!row) return;
    const claimed = db.prepare("UPDATE recorder_proposals SET state = ? WHERE id = ? AND state = 'ask'")
      .run(save ? "writing" : "dismissed", id);
    if (!claimed.changes) return;
    try {
      if (save && await this.save([row])) await this.deps.afterSave?.(row.workspace);
    } catch (error) {
      db.prepare("UPDATE recorder_proposals SET state = 'ask' WHERE id = ?").run(id);
      throw error;
    }
    this.deps.changed();
  }

  async saveNote(projectId: string | null, text: string): Promise<void> {
    const proposal: Proposal = {
      id: randomUUID(), workspace: this.deps.root(), project_id: projectId,
      destination: "journal", text: text.replace(/\s+/g, " ").trim(), created_at: nowIso(),
    };
    if (await this.save([proposal])) await this.deps.afterSave?.(proposal.workspace);
    this.deps.changed();
  }

  markBrief(): void {
    const { db } = this.deps;
    const root = this.deps.root();
    db.prepare(`INSERT INTO recorder_brief VALUES (?, '', ?)
      ON CONFLICT(workspace) DO UPDATE SET since = cutoff, cutoff = excluded.cutoff`).run(root, nowIso());
  }

  digest(): RecordedNote[] {
    const { db } = this.deps;
    const root = this.deps.root();
    const mark = db.prepare("SELECT since FROM recorder_brief WHERE workspace = ?").get(root) as { since: string } | undefined;
    return db.prepare(`SELECT id, path, summary FROM recorder_saves WHERE workspace = ? AND undone_at IS NULL
      AND saved_at >= ? ORDER BY saved_at DESC`).all(root, mark?.since ?? "") as RecordedNote[];
  }

  async undo(id: string): Promise<void> {
    const { db, writer } = this.deps;
    const root = this.deps.root();
    const saved = db.prepare("SELECT path, git_commit FROM recorder_saves WHERE id = ? AND workspace = ? AND undone_at IS NULL")
      .get(id, root) as { path: string; git_commit: string } | undefined;
    const file = saved && notesPath(root, saved.path);
    if (!saved || !file) throw new Error("This save is unavailable.");
    await writer.revert(file, saved.git_commit, () => {
      if (this.deps.root() !== root || notesPath(root, saved.path) !== file)
        throw new Error("The note's destination changed.");
    });
    db.prepare("UPDATE recorder_saves SET undone_at = ? WHERE id = ?").run(nowIso(), id);
    await this.deps.afterSave?.(root);
    this.deps.changed();
  }
}

import { AUTONOMY_LEVELS } from "../../../shared/autonomy";
import type { OfficeConfirmation, ToolInput } from "../../../shared/office-tools";
import type { SessionRow, StartSession } from "../../../shared/models";
import type { SessionRecap } from "../../../shared/recap";
import type { Project, Workspace } from "../../../shared/types";
import type { Bus } from "../../core/bus";
import type { Mutation, OfficeCall, Output } from "./office-tool-plan";

type Field = OfficeConfirmation["fields"][number];
type Spec = ToolInput<"office_start_sessions">["sessions"][number];

export const TEAM_TOOLS = ["office_start_sessions", "office_send_to_session", "office_stop_session"] as const;
export type TeamCall = Extract<OfficeCall, { name: (typeof TEAM_TOOLS)[number] }>;
export const isTeamCall = (call: OfficeCall): call is TeamCall => (TEAM_TOOLS as readonly string[]).includes(call.name);

export interface TeamDeps {
  bus: Bus;
  workspace: () => Workspace | null;
  /** Every saved session, archived included. */
  list: () => SessionRow[];
  start: (input: StartSession) => SessionRow;
  /** Records which chat started a session. */
  link: (sessionId: string, chatId: string) => void;
  /** Queues a message into a session (a chat queues it behind a running turn). */
  deliver: (id: string, text: string) => void;
  stop: (id: string) => Promise<void>;
  /** The most sessions the assistant may have running at once. */
  limit: () => number;
  /** A new git worktree of a project for a session; returns its folder. */
  worktree: (projectId: string, name: string) => Promise<string>;
  recapOf: (id: string) => SessionRecap | null;
  lastAnswer: (id: string) => string;
  /** A session this chat may see (never incognito, never another project's private one). */
  lookup: (caller: SessionRow, id: string) => SessionRow | undefined;
  confirmedFullAuto: () => boolean;
  /** The owner's default autonomy, which a chat without its own level works at. */
  defaultAutonomy?: () => string;
  /** Pauses between checks; tests replace it. */
  sleep?: (ms: number) => Promise<void>;
}

const BUSY = new Set(["starting", "working"]);
/** A session that has ended its turn, asked the owner something, or is gone. */
const settled = (session: SessionRow): boolean => !BUSY.has(session.status);
const WAIT_LIMIT_MS = 30 * 60_000;

const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What a chat does with the sessions it started: start them, message them, wait for them and stop them. */
export class OfficeTeam {
  constructor(private readonly deps: TeamDeps) {}

  /** How many sessions started through the Office tools are working or asking now. The limit counts these. */
  active(): number {
    return this.deps.list().filter((session) => session.startedBy && session.running && (BUSY.has(session.status) || session.status === "needs-you")).length;
  }

  /** The team of a chat: the sessions it started, newest first. */
  team(chatId: string): SessionRow[] {
    return this.deps.list().filter((session) => session.startedBy === chatId && !session.archivedAt);
  }

  private async slot(chatId: string): Promise<void> {
    const sleep = this.deps.sleep ?? sleepFor;
    for (;;) {
      if (!this.deps.list().find((session) => session.id === chatId)?.running) throw new Error("The conversation ended.");
      if (this.active() < this.deps.limit()) return;
      await new Promise<void>((resolve) => {
        const off = this.deps.bus.on("session.status", () => { off(); resolve(); });
        void sleep(2000).then(() => { off(); resolve(); });
      });
    }
  }

  plan(caller: SessionRow, call: TeamCall, project: (id: string | undefined) => Project): Mutation {
    switch (call.name) {
      case "office_start_sessions": return this.startPlan(caller, call.input, project);
      case "office_send_to_session": return this.sendPlan(caller, call.input);
      case "office_stop_session": return this.stopPlan(caller, call.input);
    }
  }

  private exempt(caller: SessionRow, target: SessionRow): boolean {
    // A chat without its own level works at the owner's default, so that is the level that counts.
    const level = caller.autonomy ?? this.deps.defaultAutonomy?.();
    return target.startedBy === caller.id && (level === "act-on-risk" || level === "full-auto");
  }

  private target(caller: SessionRow, id: string): SessionRow {
    const found = this.deps.lookup(caller, id);
    if (!found || found.archivedAt) throw new Error("That session could not be found.");
    if (found.id === caller.id) throw new Error("A chat cannot direct itself.");
    return found;
  }

  private startPlan(caller: SessionRow, input: ToolInput<"office_start_sessions">, project: (id: string | undefined) => Project): Mutation {
    const workspace = this.deps.workspace();
    const roles = Object.keys(workspace?.roles ?? {});
    const specs = input.sessions.map((spec) => {
      const found = project(spec.projectId);
      if (spec.profile && !workspace?.roles[spec.profile]) throw new Error(`The profile "${spec.profile}" does not exist. Profiles: ${roles.join(", ") || "none"}.`);
      if (spec.autonomy === "full-auto" && !this.deps.confirmedFullAuto()) throw new Error("Full auto has not been confirmed in Setup, so a session cannot start with it.");
      return { ...spec, projectId: found.id, name: found.name };
    });
    const fields: Field[] = specs.flatMap((spec, at): Field[] => {
      const n = at + 1;
      return [
        { key: `session${n}_goal`, label: `Session ${n}: goal`, value: spec.goal, kind: "text" },
        { key: `session${n}_firstMessage`, label: `Session ${n}: first message`, value: spec.firstMessage ?? spec.goal, kind: "multiline" },
        { key: `session${n}_profile`, label: `Session ${n}: profile`, value: spec.profile ?? "", kind: "text", nullable: true, options: roles.map((role) => ({ label: role, value: role })) },
        { key: `session${n}_worktree`, label: `Session ${n}: work in its own worktree`, value: spec.worktree ?? false, kind: "boolean" },
        { key: `session${n}_autonomy`, label: `Session ${n}: autonomy`, value: spec.autonomy ?? "", kind: "text", nullable: true, options: Object.entries(AUTONOMY_LEVELS).map(([value, level]) => ({ label: level.label, value })) },
      ];
    });
    const free = Math.max(0, this.deps.limit() - this.active());
    return {
      title: specs.length === 1 ? "Start a session" : `Start ${specs.length} sessions`, ask: true, background: true, fields,
      preview: [
        ...specs.map((spec, at) => ({
          label: `Session ${at + 1}: ${spec.goal}`,
          text: `${spec.name}. ${spec.profile ? `Profile ${spec.profile}. ` : ""}${spec.autonomy ? `${AUTONOMY_LEVELS[spec.autonomy].label}. ` : ""}${spec.worktree ? "In its own worktree. " : ""}\n${spec.firstMessage ?? spec.goal}`,
        })),
        ...(specs.length > free ? [{ label: "Limit", text: `Up to ${this.deps.limit()} run at once; the rest wait for a free place.` }] : []),
      ],
      details: JSON.stringify(specs.map(({ name: _name, ...spec }) => spec), null, 2),
      run: async () => {
        const started: Output[] = [];
        for (const spec of specs) {
          try {
            await this.slot(caller.id);
            started.push(await this.begin(caller, spec));
          } catch (error) {
            started.push({ goal: spec.goal, error: error instanceof Error ? error.message : String(error) });
            if (!this.deps.list().find((session) => session.id === caller.id)?.running) break;
          }
        }
        return { message: `Started ${started.filter((entry) => entry["id"]).length} of ${specs.length}.`, sessions: started };
      },
    };
  }

  private async begin(caller: SessionRow, spec: Spec & { projectId: string }): Promise<Output> {
    const cwd = spec.worktree ? await this.deps.worktree(spec.projectId, spec.goal) : undefined;
    const row = this.deps.start({
      projectId: spec.projectId, title: spec.goal, mode: "chat", prompt: spec.firstMessage ?? spec.goal,
      ...(spec.profile ? { roleId: spec.profile } : { providerId: caller.provider }),
      ...(spec.autonomy ? { autonomy: spec.autonomy } : {}),
      ...(cwd ? { cwd } : {}),
    });
    this.deps.link(row.id, caller.id);
    return { id: row.id, goal: spec.goal, project: spec.projectId };
  }

  private sendPlan(caller: SessionRow, input: ToolInput<"office_send_to_session">): Mutation {
    const target = this.target(caller, input.id);
    return {
      title: "Send a message to a session", ask: true, exempt: this.exempt(caller, target),
      fields: [{ key: "text", label: "Message", value: input.text, kind: "multiline" }],
      preview: [{ label: "Session", text: target.title ?? target.id }, { label: "Message", text: input.text }],
      guard: () => { this.target(caller, input.id); },
      run: async () => {
        this.deps.deliver(target.id, input.text);
        return { message: `Queued the message for ${target.title ?? "the session"}.` };
      },
    };
  }

  private stopPlan(caller: SessionRow, input: ToolInput<"office_stop_session">): Mutation {
    const target = this.target(caller, input.id);
    return {
      title: "Stop a session", ask: true, exempt: this.exempt(caller, target), fields: [],
      preview: [{ label: "Session", text: target.title ?? target.id }],
      guard: () => { this.target(caller, input.id); },
      run: async () => {
        await this.deps.stop(target.id);
        return { message: `Stopped ${target.title ?? "the session"}.` };
      },
    };
  }

  /** Waits until every named session has ended its turn or asked something, then reports exactly those sessions. */
  async wait(caller: SessionRow, input: ToolInput<"office_wait_for_sessions">, signal: AbortSignal): Promise<Output> {
    const ids = [...new Set(input.ids)];
    for (const id of ids) {
      const found = this.deps.lookup(caller, id);
      if (!found) throw new Error(`The session ${id} could not be found.`);
      if (found.id === caller.id) throw new Error("A chat cannot wait for itself.");
    }
    const sleep = this.deps.sleep ?? sleepFor;
    const until = Date.now() + (input.minutes ?? 30) * 60_000;
    const limit = Math.min(until, Date.now() + WAIT_LIMIT_MS);
    const current = (): SessionRow[] => ids.map((id) => this.deps.lookup(caller, id)).filter((row): row is SessionRow => !!row);
    while (!current().every(settled)) {
      if (signal.aborted) throw new Error("The conversation ended.");
      if (Date.now() >= limit) break;
      await new Promise<void>((resolve) => {
        const wanted = new Set(ids);
        const offs: Array<() => void> = [];
        const done = (): void => { offs.forEach((off) => off()); resolve(); };
        for (const type of ["session.status", "chat.state"] as const)
          offs.push(this.deps.bus.on(type, (event) => {
            const payload = event.payload as { id?: string; sessionId?: string };
            if (wanted.has(payload.id ?? payload.sessionId ?? "")) done();
          }));
        void sleep(5000).then(done);
      });
    }
    const rows = current();
    return {
      sessions: ids.map((id) => {
        const row = rows.find((entry) => entry.id === id);
        const recap = this.deps.recapOf(id);
        if (!row) return { id, state: "gone" };
        return {
          id, title: row.title, status: row.status,
          state: !settled(row) ? "still-working" : row.status === "needs-you" ? "asking-the-owner" : row.status === "failed" ? "failed" : row.status === "exited" ? "ended" : "turn-ended",
          recap: recap ? { asked: recap.asked, done: recap.done, unfinished: recap.unfinished, next: recap.next } : null,
          lastAnswer: this.deps.lastAnswer(id).slice(0, 4000),
        };
      }),
      timedOut: !rows.every(settled),
    };
  }
}

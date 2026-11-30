import type { SessionRow, TaskView } from "../../../shared/models";
import type { SessionRecap } from "../../../shared/recap";
import { recapLine } from "../../../shared/recap";
import type { CloudState } from "../../../shared/cloud";
import type { PendingItem } from "../../../shared/models";
import type { Project, Workspace } from "../../../shared/types";
import type { UsageView } from "../../../shared/usage";
import { workflowsFor } from "../../../shared/workflow";
import type { ProjectFacts } from "../brief/brief-facts";
import { privateNotes } from "../vault/scope";
import type { ReadCall } from "./office-tool-plan";

type Output = Record<string, unknown>;

export interface ReadDeps {
  workspace: () => Workspace | null;
  root: () => string;
  /** Every saved session (work, chat and terminal), archived ones included. Incognito chats are never in it. */
  sessions: () => SessionRow[];
  find: (id: string) => SessionRow | undefined;
  recapOf: (id: string) => SessionRecap | null;
  lastAnswer: (id: string) => string;
  filesChanged: (cwd: string) => Promise<string[]>;
  facts: (project: Project, since: Date) => Promise<ProjectFacts>;
  overview: (project: Project) => string;
  tasks: () => TaskView[];
  pending: () => PendingItem[];
  usage: () => UsageView;
  cloud: () => CloudState;
  now?: () => Date;
}

const clip = (text: string, size: number): string => text.length > size ? `${text.slice(0, size)}...` : text;

/** What an Office chat can find out about Office itself. Nothing here changes anything. */
export class OfficeReads {
  constructor(private readonly deps: ReadDeps) {}

  /** A project the calling chat may see: its own, and every project whose notes are not private. */
  private visible(caller: SessionRow, projectId: string | null | undefined): boolean {
    if (!projectId || projectId === caller.projectId) return true;
    const project = this.deps.workspace()?.projects.find((entry) => entry.id === projectId);
    if (!project) return true;
    return !project.vault || !privateNotes(this.deps.root(), project.vault);
  }

  private project(caller: SessionRow, id: string | undefined): Project {
    const wanted = id ?? caller.projectId;
    if (!wanted) throw new Error("Choose a project for this question.");
    const project = this.deps.workspace()?.projects.find((entry) => entry.id === wanted);
    if (!project || project.archived || !this.visible(caller, project.id)) throw new Error("That project is unavailable in this conversation.");
    return project;
  }

  /** A session the caller may read: saved, never incognito, and not of another project's private notes. */
  private readable(caller: SessionRow, session: SessionRow | undefined): session is SessionRow {
    return !!session && !session.incognito && this.visible(caller, session.projectId);
  }

  /** Names of the projects whose notes are private to another project: their routines stay out of this chat. */
  hiddenProjectNames(caller: SessionRow): Set<string> {
    return new Set((this.deps.workspace()?.projects ?? []).filter((project) => !this.visible(caller, project.id)).map((project) => project.name));
  }

  /** A session this chat may read, or undefined: never an incognito chat, never another project's private one. */
  lookup(caller: SessionRow, id: string): SessionRow | undefined {
    const found = this.deps.find(id);
    return this.readable(caller, found) ? found : undefined;
  }

  async answer(caller: SessionRow, call: ReadCall): Promise<Output> {
    switch (call.name) {
      case "office_list_sessions": return this.listSessions(caller, call.input);
      case "office_get_session": return this.getSession(caller, call.input.id);
      case "office_project_status": return this.projectStatus(caller, call.input.projectId);
      case "office_list_tasks": return this.listTasks(caller, call.input);
      case "office_list_needs_you": return this.needsYou(caller);
      case "office_get_usage": return this.usage(caller);
      case "office_list_cloud_routines": return this.cloud(caller);
    }
  }

  private listSessions(caller: SessionRow, input: Extract<ReadCall, { name: "office_list_sessions" }>["input"]): Output {
    if (input.projectId) this.project(caller, input.projectId);
    const since = input.since ? Date.parse(input.since) : NaN;
    if (input.since && !Number.isFinite(since)) throw new Error("since must be a date or a time, for example 2026-11-01.");
    const sessions = this.deps.sessions()
      .filter((session) => this.readable(caller, session))
      .filter((session) => input.includeArchived || !session.archivedAt)
      .filter((session) => !input.projectId || session.projectId === input.projectId)
      .filter((session) => !input.team || session.startedBy === caller.id)
      .filter((session) => !input.status || session.status === input.status)
      .filter((session) => !input.since || Date.parse(session.updatedAt) >= since)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const limit = input.limit ?? 30;
    const projects = this.deps.workspace()?.projects ?? [];
    return {
      total: sessions.length,
      sessions: sessions.slice(0, limit).map((session) => {
        const recap = this.deps.recapOf(session.id);
        return {
          id: session.id, title: session.title ?? "Untitled", projectId: session.projectId,
          project: projects.find((project) => project.id === session.projectId)?.name ?? null,
          kind: session.provider === "terminal" ? "terminal" : session.role === "chat" || session.role === "explore" ? "chat" : "work",
          provider: session.provider, status: session.status, running: session.running,
          autonomy: session.autonomy ?? null, lastActivity: session.lastOutputAt ?? session.updatedAt,
          archived: session.archivedAt !== null, startedBy: session.startedBy ?? null, recap: recap ? recapLine(recap) : null,
        };
      }),
    };
  }

  private async getSession(caller: SessionRow, id: string): Promise<Output> {
    const session = this.deps.find(id);
    if (!this.readable(caller, session)) throw new Error("That session could not be found.");
    const recap = this.deps.recapOf(id);
    let files: string[] = [];
    try { files = await this.deps.filesChanged(session.cwd); } catch { /* not a repository */ }
    return {
      id, title: session.title ?? "Untitled", projectId: session.projectId, provider: session.provider,
      status: session.status, running: session.running, autonomy: session.autonomy ?? null,
      activity: session.activity ?? null, lastActivity: session.lastOutputAt ?? session.updatedAt,
      recap: recap ? { asked: recap.asked, done: recap.done, unfinished: recap.unfinished, next: recap.next, at: recap.at } : null,
      filesChanged: files.slice(0, 60),
      lastAnswer: clip(this.deps.lastAnswer(id), 4000),
    };
  }

  private async projectStatus(caller: SessionRow, id: string | undefined): Promise<Output> {
    const project = this.project(caller, id);
    const now = this.deps.now?.() ?? new Date();
    const facts = await this.deps.facts(project, new Date(now.getTime() - 14 * 86_400_000));
    const projects = this.deps.workspace()?.projects ?? [];
    return {
      project: { id: project.id, name: project.name },
      overview: clip(this.deps.overview(project), 2500),
      waitingOnYou: facts.open.filter((item) => item.waiting).map((item) => item.text),
      openItems: facts.open.filter((item) => !item.waiting).slice(0, 30).map((item) => ({ section: item.heading, text: item.text })),
      stands: facts.stands,
      recentCommits: facts.commits.slice(0, 10).map((commit) => ({ sha: commit.short, subject: commit.subject, at: commit.at })),
      recentSessions: facts.sessions.slice(0, 8).map((session) => ({ id: session.id, title: session.title, at: session.at, asked: session.recap?.asked ?? null })),
      runningTasks: this.deps.tasks().filter((task) => task.projectId === project.id && ["running", "waiting-gate", "waiting-permission"].includes(task.status))
        .map((task) => ({ id: task.id, title: task.title, status: task.status })),
      workflows: workflowsFor(this.deps.workspace()).filter((workflow) => workflow.projectId === project.id)
        .map((workflow) => ({ id: workflow.id, name: workflow.name, schedule: workflow.schedule, enabled: workflow.enabled })),
      cloudRoutines: this.deps.cloud().routines.filter((routine) => routine.projectName === project.name)
        .map((routine) => ({ id: routine.id, name: routine.name, enabled: routine.enabled, schedule: routine.schedule })),
      otherProjects: projects.filter((entry) => !entry.archived && this.visible(caller, entry.id)).length - 1,
    };
  }

  private listTasks(caller: SessionRow, input: Extract<ReadCall, { name: "office_list_tasks" }>["input"]): Output {
    if (input.projectId) this.project(caller, input.projectId);
    const tasks = this.deps.tasks()
      .filter((task) => this.visible(caller, task.projectId))
      .filter((task) => !input.projectId || task.projectId === input.projectId)
      .filter((task) => !input.status || task.status === input.status);
    return {
      tasks: tasks.slice(0, 50).map((task) => {
        const stage = task.stages[task.stageIndex];
        return {
          id: task.id, title: task.title, projectId: task.projectId, project: task.projectName, pipeline: task.pipelineName,
          status: task.status, currentStage: stage?.stageId ?? null, gateWaiting: task.status === "waiting-gate",
          stages: task.stages.map((entry) => ({ stage: entry.stageId, role: entry.role, status: entry.status })),
          updatedAt: task.updatedAt,
        };
      }),
    };
  }

  private needsYou(caller: SessionRow): Output {
    return {
      items: this.deps.pending().filter((item) => this.visible(caller, item.projectId)).map((item) => ({
        kind: item.kind, severity: item.severity, projectId: item.projectId, title: item.title, detail: item.detail, link: item.link,
      })),
    };
  }

  private usage(caller: SessionRow): Output {
    const view = this.deps.usage();
    const own = (rows: UsageView["byProject"]) => rows.filter((row) => this.visible(caller, row.key || null));
    const known = new Set(this.deps.sessions().filter((session) => this.readable(caller, session)).map((session) => session.id));
    return {
      today: view.today, week: view.week, month: view.month,
      byProject: own(view.byProject), byKind: view.byKind, byModel: view.byModel, byProgram: view.byProgram,
      sessions: view.sessions.filter((row) => known.has(row.key)).slice(0, 15),
      workflows: view.workflows.slice(0, 15), limits: view.limits,
    };
  }

  private cloud(caller: SessionRow): Output {
    const state = this.deps.cloud();
    const hidden = this.hiddenProjectNames(caller);
    return {
      status: state.status, message: state.message, refreshedAt: state.refreshedAt,
      routines: state.routines.filter((routine) => !routine.projectName || !hidden.has(routine.projectName)).map((routine) => ({
        id: routine.id, name: routine.name, enabled: routine.enabled, finished: routine.finished, schedule: routine.schedule,
        nextRun: routine.nextRun, project: routine.projectName, lastRun: routine.lastRun, sendTo: routine.sendTo,
      })),
    };
  }
}

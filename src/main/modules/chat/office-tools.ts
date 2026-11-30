import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { NotificationLink, SessionRow } from "../../../shared/models";
import type { OfficeConfirmation } from "../../../shared/office-tools";
import type { Project } from "../../../shared/types";
import { Workflow, workflowsFor, type Workflow as WorkflowDefinition } from "../../../shared/workflow";
import type { AppContext } from "../../context";
import { checkPreviewUrl } from "../../core/dev-server";
import { validCron } from "../../core/scheduler";
import type { DevServers } from "./dev-servers";
import { reminderDate } from "../ask/router";
import { slugify } from "../explore/files";
import { readNote } from "../notes/notes";
import { privateNotes } from "../vault/scope";
import { allProfiles } from "../../../shared/permissions";
import { isCloudCall, type OfficeCloud } from "./office-cloud";
import { isBuildCall, mergeEdits, type OfficeBuild } from "./office-build";
import type { OfficeReads } from "./office-reads";
import { isTeamCall, type OfficeTeam } from "./office-team";
import { fieldsPreview, isReadTool, officeCatalog, parseOfficeCall, toolFields, workflowPreview, type Mutation, type OfficeCall, type Output } from "./office-tool-plan";

type Deps = Pick<AppContext, "bus" | "sessions" | "settings" | "store" | "scheduler" | "editor" | "explore" | "recorder" | "ops" | "tasks" | "workflowResults"> & { devServers: DevServers; reads: OfficeReads; build: OfficeBuild; team: OfficeTeam; cloud: OfficeCloud };
type Waiting = {
  sessionId: string;
  root: string;
  call: OfficeCall;
  card: OfficeConfirmation;
  mutation: Mutation;
  finish: (result: Output) => void;
};

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const discussionActions = new Set(["office_create_task", "office_start_session", "office_save_note"]);

export class OfficeTools {
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly deps: Deps) {}

  private session(id: string): SessionRow {
    const session = this.deps.sessions.find(id);
    const root = this.deps.settings().workspaceRoot;
    if (!root || !session || session.incognito || session.archivedAt || !session.running ||
        (session.brainRoot && session.brainRoot !== root))
      throw new Error("Office tools require an active saved conversation in this workspace.");
    return session;
  }

  async request(id: string, body: Output, signal: AbortSignal): Promise<Output> {
    try {
      const session = this.session(id);
      if (body["kind"] === "list") return { tools: officeCatalog };
      if (body["kind"] !== "call" || signal.aborted) throw new Error("Invalid Office tool request.");
      const asked = parseOfficeCall(body["name"], body["arguments"]);
      const call = asked.name === "office_create_pipeline" ? await this.deps.build.prepare(asked) : asked;
      if (call.name === "office_list_workflows") return this.catalog(session);
      if (isReadTool(call.name)) return await this.deps.reads.answer(session, call as Parameters<OfficeReads["answer"]>[1]);
      if (call.name === "office_wait_for_sessions") return await this.deps.team.wait(session, call.input, signal);
      if (call.name === "office_open") return this.open(session, call.input);
      if (call.name === "office_preview_open") return this.previewOpen(session, call.input);
      if (call.name === "office_preview_start") return await this.previewStart(session, call, signal);
      const mutation = this.plan(session, call);
      if (mutation.exempt || (session.autonomy === "full-auto" && !mutation.public && !mutation.ask))
        return await this.apply(id, this.deps.settings().workspaceRoot, call, mutation);
      return await this.confirm(id, call, mutation, signal);
    } catch (error) {
      return { error: message(error) };
    }
  }

  list(sessionId: string): OfficeConfirmation[] {
    return [...this.waiting.values()].filter((item) => item.sessionId === sessionId).map(({ card }) => card);
  }

  private confirm(sessionId: string, call: OfficeCall, mutation: Mutation, signal: AbortSignal): Promise<Output> {
    if (signal.aborted) return Promise.resolve({ error: "The conversation ended." });
    if (this.list(sessionId).length >= 12) return Promise.resolve({ error: "Finish existing Office requests first." });
    const id = randomUUID();
    const card = {
      id, title: mutation.title, fields: mutation.fields,
      preview: mutation.preview ?? fieldsPreview(mutation.fields),
      ...(mutation.details ? { details: mutation.details } : {}),
    };
    return new Promise((resolve) => {
      const abort = () => finish({ error: "The conversation ended." });
      const finish = (result: Output) => {
        this.waiting.delete(id);
        signal.removeEventListener("abort", abort);
        this.deps.bus.emit("office.confirmation", { sessionId });
        resolve(result);
      };
      this.waiting.set(id, { sessionId, root: this.deps.settings().workspaceRoot, call, mutation, card, finish });
      signal.addEventListener("abort", abort, { once: true });
      this.deps.bus.emit("office.confirmation", { sessionId });
    });
  }

  async answer(sessionId: string, id: string, save: boolean, edits?: Output): Promise<void> {
    const waiting = this.waiting.get(id);
    if (!waiting || waiting.sessionId !== sessionId) throw new Error("This Office request is no longer waiting.");
    if (!save) { waiting.finish({ error: "The owner discarded this request." }); return; }
    const session = this.session(sessionId);
    if (this.deps.settings().workspaceRoot !== waiting.root) throw new Error("The workspace changed.");
    waiting.mutation.guard?.();
    let mutation = waiting.mutation;
    if (edits && Object.keys(edits).length) {
      const allowed = new Set(waiting.card.fields.map((field) => field.key));
      if (Object.keys(edits).some((key) => !allowed.has(key))) throw new Error("That field cannot be edited.");
      const call = parseOfficeCall(waiting.call.name, mergeEdits(waiting.call, edits));
      mutation = this.plan(session, call);
    }
    this.waiting.delete(id);
    this.deps.bus.emit("office.confirmation", { sessionId });
    if (mutation.background) {
      // Sessions that wait for a free place may take long: the owner's answer returns now, the chat gets the result later.
      void this.apply(sessionId, waiting.root, waiting.call, mutation).then(waiting.finish, (error) => waiting.finish({ error: message(error) }));
      return;
    }
    try {
      waiting.finish(await this.apply(sessionId, waiting.root, waiting.call, mutation));
    } catch (error) {
      waiting.finish({ error: message(error) });
      throw error;
    }
  }

  private async apply(sessionId: string, root: string, call: OfficeCall, mutation: Mutation): Promise<Output> {
    const result = await mutation.run();
    if (discussionActions.has(call.name)) this.deps.workflowResults.resolveDiscussion(sessionId, root);
    return result;
  }

  /** Shows an address or one of the session's files in the chat's side panel, at once and without asking. */
  private previewOpen(session: SessionRow, input: Extract<OfficeCall, { name: "office_preview_open" }>["input"]): Output {
    if (Boolean(input.address) === Boolean(input.file)) throw new Error("Give either an address or a file, not both.");
    if (input.address) {
      const url = checkPreviewUrl(input.address);
      this.deps.bus.emit("chat.preview", { sessionId: session.id, url });
      return { message: `Showing ${url} in the side panel.` };
    }
    const folder = session.cwd;
    const path = resolve(folder, input.file!);
    const inside = relative(folder, path);
    if (inside.startsWith("..") || isAbsolute(inside)) throw new Error("A file can only be shown from this session's folder.");
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error("That file does not exist.");
    this.deps.bus.emit("chat.preview", { sessionId: session.id, path });
    return { message: `Showing ${inside.replaceAll("\\", "/")} in the side panel.` };
  }

  /** Starts a dev server for the session. Ask first asks the owner; the other levels start it, since it stays in the folder. */
  private async previewStart(session: SessionRow, call: Extract<OfficeCall, { name: "office_preview_start" }>, signal: AbortSignal): Promise<Output> {
    const { command, port, folder } = call.input;
    const run = async (): Promise<Output> => {
      const state = this.deps.devServers.start(session.id, { command, port: port ?? null, folder });
      return { message: `Started ${command}. Its output shows in the side panel and the page opens when it is ready.`, running: state.running };
    };
    if (session.autonomy !== "ask-first") return run();
    const mutation: Mutation = {
      title: "Start a dev server", run,
      fields: [],
      preview: [
        { label: "Command", text: command }, { label: "Folder", text: folder ?? session.cwd },
        ...(port ? [{ label: "Port", text: String(port) }] : []),
      ],
    };
    return this.confirm(session.id, call, mutation, signal);
  }

  private projects(session: SessionRow): Project[] {
    const root = this.deps.settings().workspaceRoot;
    return this.deps.store.state.workspace?.projects.filter((project) =>
      !project.archived && (project.id === session.projectId || !project.vault || !privateNotes(root, project.vault))) ?? [];
  }

  private project(session: SessionRow, id: string | null | undefined, required = false): Project | undefined {
    if (id == null) {
      if (required) throw new Error("Choose a project for this action.");
      return undefined;
    }
    const project = this.projects(session).find((item) => item.id === id);
    if (!project) throw new Error("That project is unavailable in this conversation.");
    return project;
  }

  private catalog(session: SessionRow): Output {
    const projects = this.projects(session).map(({ id, name }) => ({ id, name }));
    const ids = new Set(projects.map((project) => project.id));
    return {
      workflows: workflowsFor(this.deps.store.state.workspace).filter((workflow) => !workflow.projectId || ids.has(workflow.projectId)),
      projects,
      pipelines: this.pipelines(),
      profiles: Object.entries(this.deps.store.state.workspace?.roles ?? {}).map(([profileId, role]) => ({
        id: profileId, provider: role.provider, model: role.model ?? null, effort: role.effort ?? null,
        autonomy: role.autonomy ?? null, permissionProfile: role.permissionProfile ?? null, purpose: role.purpose ?? null,
      })),
      permissionProfiles: allProfiles(this.deps.store.state.workspace?.permissionProfiles)
        .map(({ id: profileId, name, description }) => ({ id: profileId, name, description })),
    };
  }

  private pipelines() {
    return Object.entries(this.deps.store.state.workspace?.pipelines ?? {}).map(([value, pipeline]) =>
      ({ label: pipeline.name, value }));
  }

  private open(session: SessionRow, input: Extract<OfficeCall, { name: "office_open" }>["input"]): Output {
    const project = input.projectId || input.view === "project" || input.note
      ? this.project(session, input.projectId ?? session.projectId, true) : undefined;
    if (input.taskId) {
      const task = this.deps.tasks.list().find((item) => item.id === input.taskId);
      if (!task) throw new Error("That Board task could not be found.");
      this.project(session, task.projectId, true);
      return this.navigate({ view: "board", params: { task: task.id } }, `Opened ${task.title}.`);
    }
    if (input.note && project) {
      const note = readNote(this.deps.store.state.workspace, this.deps.settings().workspaceRoot, project.id, input.note);
      if (!note.exists) throw new Error("That project note could not be found.");
      return this.navigate({ view: "project", params: { id: project.id, tab: "notes", note: note.name } }, `Opened ${note.name}.`);
    }
    const params = project ? { [input.view === "project" ? "id" : "project"]: project.id } : undefined;
    return this.navigate({ view: input.view, ...(params ? { params } : {}) }, "Opened in Office.");
  }

  private navigate(link: NotificationLink, description: string): Output {
    this.deps.bus.emit("app.navigate", link);
    return { message: description, link };
  }

  private workflow(session: SessionRow, id: string): WorkflowDefinition {
    const found = workflowsFor(this.deps.store.state.workspace).find((item) => item.id === id);
    if (!found) throw new Error("That workflow could not be found.");
    this.project(session, found.projectId);
    return found;
  }

  private workflowPlan(session: SessionRow, call: Extract<OfficeCall, {
    name: "office_create_workflow" | "office_update_workflow" | "office_run_workflow"
  }>): Mutation {
    if (call.name === "office_run_workflow") {
      const workflow = this.workflow(session, call.input.id);
      if (!workflow.enabled) throw new Error("Enable this workflow before running it.");
      const guard = () => this.checkWorkflow(session, workflow);
      return {
        title: "Run workflow now", fields: [], guard,
        preview: workflowPreview(workflow, this.project(session, workflow.projectId)?.name),
        run: async () => {
          const runId = await this.deps.scheduler.fire(workflow.id);
          return { runId, message: runId ? `Ran ${workflow.name}.` : `${workflow.name} is already running.` };
        },
      };
    }
    const previous = call.name === "office_update_workflow" ? this.workflow(session, call.input.id) : undefined;
    const id = previous?.id ?? slugify(call.input.name ?? "");
    const workflow = Workflow.parse({ ...previous, ...call.input, id });
    const project = this.project(session, workflow.projectId);
    if (!project && ["project", "both"].includes(workflow.read)) throw new Error("Choose a project for the read scope.");
    if (workflow.schedule && !validCron(workflow.schedule)) throw new Error("That schedule is invalid.");
    if (!previous && workflowsFor(this.deps.store.state.workspace).some((item) => item.id === id))
      throw new Error("A workflow with that name already exists.");
    return {
      title: previous ? "Update workflow" : "Create workflow",
      guard: () => {
        if (previous) this.checkWorkflow(session, previous);
        this.project(session, workflow.projectId);
      },
      fields: toolFields(call, this.projects(session), workflow, this.pipelines()),
      preview: workflowPreview(workflow, project?.name),
      run: async () => {
        await this.deps.editor.saveWorkflow(workflow, previous ? { previous } : { absent: true });
        return { message: `Saved ${workflow.name}.`, id };
      },
    };
  }

  private checkWorkflow(session: SessionRow, workflow: WorkflowDefinition): void {
    if (JSON.stringify(this.workflow(session, workflow.id)) !== JSON.stringify(workflow))
      throw new Error("This workflow changed after the preview. Ask for a new preview.");
  }

  private plan(session: SessionRow, call: OfficeCall): Mutation {
    if (isCloudCall(call)) return this.deps.cloud.plan(session, call);
    if (isTeamCall(call)) return this.deps.team.plan(session, call, (id) => this.project(session, id ?? session.projectId, true)!);
    if (isBuildCall(call)) return this.deps.build.plan(call, this.deps.settings().confirmedFullAuto);
    if (call.name === "office_create_workflow" || call.name === "office_update_workflow" || call.name === "office_run_workflow")
      return this.workflowPlan(session, call);
    if (call.name === "office_resolve_item") {
      if (!this.deps.workflowResults.isDiscussion(session.id))
        throw new Error("There is no active Worth a look item for this conversation.");
      const root = this.deps.settings().workspaceRoot;
      return {
        title: "Close this Worth a look item",
        fields: toolFields(call, [], call.input, []),
        run: async () => {
          this.deps.workflowResults.resolveDiscussion(session.id, root);
          return { message: "Closed the item." };
        },
      };
    }
    const { name, input } = call;
    const project = "projectId" in input || name !== "office_create_project"
      ? this.project(session, ("projectId" in input ? input.projectId : undefined) ?? session.projectId,
        ["office_start_session", "office_set_reminder", "office_add_waiting", "office_create_task"].includes(name))
      : undefined;
    const fields = toolFields(call, this.projects(session), { ...input, ...(project ? { projectId: project.id } : {}) }, this.pipelines());
    const guard = () => { this.project(session, project?.id); };
    switch (name) {
      case "office_create_project": {
        const projectInput = { ...input, exploreSessionId: session.id, publicConfirmed: false };
        this.deps.explore.plan(projectInput);
        return {
          title: input.visibility === "public" ? "Create and publish a public project" : "Create project",
          public: input.visibility === "public", fields,
          run: async () => {
            const report = await this.deps.explore.spawn({ ...projectInput, publicConfirmed: input.visibility === "public" });
            if (!report.ok || !report.sessionId) {
              const failed = report.steps.find((step) => step.status === "failed");
              throw new Error(failed?.result ?? "Office could not finish creating the project.");
            }
            return { ...this.navigate({ view: "agents", params: { session: report.sessionId } }, `Created ${input.name}.`), projectId: report.projectId };
          },
        };
      }
      case "office_start_session":
        return { title: "Start session", fields, guard, run: async () => {
          const started = this.deps.sessions.start({
            projectId: project!.id, providerId: session.provider, title: input.goal,
            mode: "chat", ...(input.firstMessage ? { prompt: input.firstMessage } : {}),
          });
          return this.navigate({ view: "agents", params: { session: started.id } }, `Started ${input.goal}.`);
        } };
      case "office_create_task":
        if (!this.pipelines().some((pipeline) => pipeline.value === input.pipeline)) throw new Error("Choose an existing pipeline.");
        return { title: "Create Board task", fields, guard, run: async () => {
          const task = this.deps.tasks.create({ ...input, projectId: project!.id });
          return this.navigate({ view: "board", params: { task: task.id } }, `Created ${task.title}.`);
        } };
      case "office_save_note":
        return { title: "Save Brain note", fields, guard, run: async () => {
          await this.deps.recorder.saveNote(project?.id ?? null, input.text);
          return { message: "Saved the note." };
        } };
      case "office_add_waiting":
        return { title: "Add to Waiting on you", fields, guard, run: async () => {
          await this.deps.ops.addWaiting(project!.id, input.text);
          this.deps.bus.emit("vault.changed", {}, project!.id);
          return { message: "Added the waiting item." };
        } };
      case "office_set_reminder": {
        const date = reminderDate(input.date);
        return { title: "Set reminder", fields, guard, run: async () => {
          await this.deps.ops.addReminder(project!.id, date, input.text);
          this.deps.bus.emit("vault.changed", {}, project!.id);
          return { message: `Set the reminder for ${date}.` };
        } };
      }
      default:
        throw new Error("This action does not change Office.");
    }
  }
}

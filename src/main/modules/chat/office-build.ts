import { AUTONOMY_LEVELS, DEFAULT_AUTONOMY } from "../../../shared/autonomy";
import { NotificationKind } from "../../../shared/models";
import { idFromName } from "../../../shared/pipeline-presets";
import { allProfiles, roleForFile } from "../../../shared/permissions";
import { effortsFor } from "../../../shared/roles";
import { CHANGEABLE_SETTINGS, type ChangeableSetting, type OfficeConfirmation, type ToolInput } from "../../../shared/office-tools";
import { groupOf, type ToolEdit, type ToolEditPreview, type ToolEntry } from "../../../shared/tool-config";
import { AppSettingsPatch } from "../../../shared/models";
import type { MachineSettings, Pipeline, Role, Workspace } from "../../../shared/types";
import type { Mutation, OfficeCall } from "./office-tool-plan";

type Field = OfficeConfirmation["fields"][number];
type PipelineInput = ToolInput<"office_create_pipeline">;
type StageInput = NonNullable<PipelineInput["stages"]>[number];

export interface BuildDeps {
  workspace: () => Workspace | null;
  settings: () => MachineSettings;
  providers: { get: (id: string) => unknown };
  editor: {
    savePipeline: (id: string, pipeline: Pipeline) => Promise<void>;
    saveRole: (id: string, role: Role) => Promise<void>;
    setNotifications: (patch: { urgent?: string[]; mutedProjects?: string[] }) => Promise<void>;
  };
  /** Drafts a pipeline from a description: the same function the Board's Create with AI uses. */
  draft: (description: string) => Promise<Pipeline>;
  toolConfig: {
    list: (projectId?: string) => ToolEntry[];
    preview: (edit: ToolEdit) => ToolEditPreview;
    apply: (id: string) => void;
  };
  /** Changes machine settings the way the Setup screen does. */
  applySettings: (patch: AppSettingsPatch) => void;
}

export const BUILD_TOOLS = [
  "office_create_pipeline", "office_update_pipeline", "office_create_role", "office_update_role",
  "office_change_tool", "office_change_setting",
] as const;
export type BuildCall = Extract<OfficeCall, { name: (typeof BUILD_TOOLS)[number] }>;
export const isBuildCall = (call: OfficeCall): call is BuildCall => (BUILD_TOOLS as readonly string[]).includes(call.name);

const PROGRAMS: Record<ToolEntry["provider"], string> = { "claude-code": "Claude Code", codex: "Codex" };
const NOUNS = { skills: "skill", connections: "connection", plugins: "plugin", automatic: "automatic action" } as const;
const switchable = (entry: ToolEntry): boolean =>
  (entry.provider === "claude-code" && entry.kind === "plugin") || (entry.provider === "codex" && entry.kind !== "hook" && entry.kind !== "skill");

/** Builds what a build tool does, and shows it to the owner first. Nothing here writes until the owner approves. */
export class OfficeBuild {
  constructor(private readonly deps: BuildDeps) {}

  private ws(): Workspace {
    const workspace = this.deps.workspace();
    if (!workspace) throw new Error("There is no workspace yet.");
    return workspace;
  }

  /** Work that needs the model or the disk before a card can be shown: a pipeline described in words is drafted. */
  async prepare(call: OfficeCall): Promise<OfficeCall> {
    if (call.name !== "office_create_pipeline") return call;
    const { description, stages, name } = call.input;
    if (Boolean(description) === Boolean(stages)) throw new Error("Give either a description or a name with stages, not both and not neither.");
    if (description) {
      const draft = await this.deps.draft(description);
      return { name: call.name, input: { name: draft.name, stages: draft.stages.map(fromStage) } };
    }
    if (!name) throw new Error("Give the pipeline a name.");
    return call;
  }

  plan(call: BuildCall, confirmed: boolean): Mutation {
    switch (call.name) {
      case "office_create_pipeline":
      case "office_update_pipeline": return this.pipeline(call);
      case "office_create_role":
      case "office_update_role": return this.role(call, confirmed);
      case "office_change_tool": return this.tool(call.input);
      case "office_change_setting": return this.setting(call.input);
    }
  }

  // ---------- pipelines ----------

  private pipeline(call: Extract<BuildCall, { name: "office_create_pipeline" | "office_update_pipeline" }>): Mutation {
    const workspace = this.ws();
    const update = call.name === "office_update_pipeline";
    const previous = update ? workspace.pipelines[(call.input as { id: string }).id] : undefined;
    if (update && !previous) throw new Error("That pipeline could not be found. Get its ID from office_list_workflows.");
    const input = call.input;
    const name = input.name ?? previous?.name;
    if (!name) throw new Error("Give the pipeline a name.");
    const rawStages = input.stages;
    if (!update && !rawStages) throw new Error("A pipeline needs stages.");
    const roles = Object.keys(workspace.roles);
    const taken = new Set<string>();
    const stages = rawStages ? rawStages.map((stage) => {
      if (!workspace.roles[stage.role]) throw new Error(`The profile "${stage.role}" does not exist. Profiles: ${roles.join(", ") || "none"}.`);
      const existing = previous?.stages.find((entry) => (entry.name ?? entry.id).toLowerCase() === stage.name.toLowerCase());
      const id = existing && !taken.has(existing.id) ? existing.id : idFromName(stage.name, taken);
      taken.add(id);
      return { id, name: stage.name, role: stage.role, exclude: stage.exclude ?? [], gate: stage.gate ?? false, worktree: stage.worktree ?? false, prompt: stage.prompt };
    }) : previous!.stages;
    const pipelineId = update ? (input as { id: string }).id : idFromName(name, Object.keys(workspace.pipelines));
    if (!update && workspace.pipelines[pipelineId]) throw new Error("A pipeline with that name already exists.");
    const pipeline: Pipeline = { name, stages };
    const fields: Field[] = [
      { key: "name", label: "Name", value: name, kind: "text" },
      ...stages.flatMap((stage, at): Field[] => [
        { key: `stage${at + 1}_name`, label: `Stage ${at + 1}: name`, value: stage.name ?? stage.id, kind: "text" },
        { key: `stage${at + 1}_role`, label: `Stage ${at + 1}: profile`, value: stage.role, kind: "text", options: roles.map((role) => ({ label: role, value: role })) },
        { key: `stage${at + 1}_gate`, label: `Stage ${at + 1}: wait for my approval after it`, value: stage.gate, kind: "boolean" },
        { key: `stage${at + 1}_worktree`, label: `Stage ${at + 1}: work in its own worktree`, value: stage.worktree, kind: "boolean" },
        { key: `stage${at + 1}_prompt`, label: `Stage ${at + 1}: prompt`, value: stage.prompt, kind: "multiline" },
      ]),
    ];
    return {
      title: update ? "Update pipeline" : "Create pipeline", ask: true, fields,
      preview: [
        { label: "Name", text: name },
        ...stages.map((stage, at) => ({
          label: `Stage ${at + 1}: ${stage.name ?? stage.id}`,
          text: `Profile ${stage.role}. ${stage.gate ? "Waits for your approval after it." : "Runs straight on."} ${stage.worktree ? "Works in its own worktree." : "Works in the project folder."}\n${stage.prompt}`,
        })),
      ],
      details: JSON.stringify({ id: pipelineId, ...pipeline }, null, 2),
      guard: () => { if (update && JSON.stringify(this.ws().pipelines[pipelineId]) !== JSON.stringify(previous)) throw new Error("This pipeline changed after the preview. Ask for a new preview."); },
      run: async () => {
        await this.deps.editor.savePipeline(pipelineId, pipeline);
        return { message: `Saved the pipeline ${name}. It is on the Board.`, id: pipelineId };
      },
    };
  }

  // ---------- profiles ----------

  private role(call: Extract<BuildCall, { name: "office_create_role" | "office_update_role" }>, confirmedFullAuto: boolean): Mutation {
    const workspace = this.ws();
    const create = call.name === "office_create_role";
    const id = call.input.id;
    const previous = workspace.roles[id];
    if (create && previous) throw new Error("A profile with that ID already exists.");
    if (!create && !previous) throw new Error("That profile could not be found. Get its ID from office_list_workflows.");
    const base = previous ? roleForFile(previous) as Partial<Role> : {};
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(call.input)) {
      if (key === "id") continue;
      if (value === undefined || value === "") delete merged[key];
      else merged[key] = value;
    }
    const role = merged as unknown as Role;
    if (!role.provider) throw new Error("A profile needs a provider.");
    if (!this.deps.providers.get(role.provider)) throw new Error(`The program "${role.provider}" is not available in Office.`);
    if (role.effort && !effortsFor(role.provider).includes(role.effort)) throw new Error(`${PROGRAMS[role.provider as ToolEntry["provider"]] ?? role.provider} does not offer the effort "${role.effort}".`);
    const profiles = allProfiles(workspace.permissionProfiles);
    if (role.permissionProfile && !profiles.some((profile) => profile.id === role.permissionProfile))
      throw new Error(`The permission profile "${role.permissionProfile}" does not exist.`);
    if (role.autonomy === "full-auto" && !confirmedFullAuto) throw new Error("Full auto has not been confirmed in Setup, so a profile cannot use it yet.");
    if (!role.permissionProfile && !role.autonomy) role.autonomy = DEFAULT_AUTONOMY;
    role.instructions ??= "";
    const fields: Field[] = [
      ...(create ? [{ key: "id", label: "ID", value: id, kind: "text" as const }] : []),
      { key: "provider", label: "Agent tool", value: role.provider, kind: "text", options: [{ label: "Claude Code", value: "claude-code" }, { label: "Codex", value: "codex" }] },
      { key: "model", label: "Model", value: role.model ?? "", kind: "text" },
      { key: "effort", label: "Effort", value: role.effort ?? "", kind: "text", options: effortsFor(role.provider).map((value) => ({ label: value, value })) },
      { key: "autonomy", label: "Autonomy", value: role.autonomy ?? "", kind: "text", options: Object.entries(AUTONOMY_LEVELS).map(([value, level]) => ({ label: level.label, value })) },
      { key: "permissionProfile", label: "Permission profile", value: role.permissionProfile ?? "", kind: "text", options: profiles.map((profile) => ({ label: profile.name, value: profile.id })) },
      { key: "purpose", label: "Purpose", value: role.purpose ?? "", kind: "text" },
      { key: "instructions", label: "Instructions", value: role.instructions, kind: "multiline" },
    ];
    return {
      title: create ? "Create profile" : "Update profile", ask: true, fields,
      preview: [
        { label: "Profile", text: id },
        { label: "Agent tool", text: PROGRAMS[role.provider as ToolEntry["provider"]] ?? role.provider },
        { label: "Model", text: role.model || "The program's default" },
        { label: "Effort", text: role.effort ?? "Default" },
        { label: role.permissionProfile ? "Permission profile" : "Autonomy", text: role.permissionProfile ? (profiles.find((profile) => profile.id === role.permissionProfile)?.name ?? role.permissionProfile) : AUTONOMY_LEVELS[role.autonomy ?? DEFAULT_AUTONOMY].label },
        ...(role.purpose ? [{ label: "Purpose", text: role.purpose }] : []),
        ...(role.instructions ? [{ label: "Instructions", text: role.instructions }] : []),
      ],
      details: JSON.stringify({ id, ...role }, null, 2),
      guard: () => { if (!create && JSON.stringify(this.ws().roles[id]) !== JSON.stringify(previous)) throw new Error("This profile changed after the preview. Ask for a new preview."); },
      run: async () => {
        await this.deps.editor.saveRole(id, role);
        return { message: `Saved the profile ${id}.`, id };
      },
    };
  }

  // ---------- tools ----------

  private tool(input: ToolInput<"office_change_tool">): Mutation {
    const where = input.projectId ? `in ${this.ws().projects.find((project) => project.id === input.projectId)?.name ?? "one project"}` : "everywhere";
    const project = input.projectId ? { projectId: input.projectId } : {};
    let edits: ToolEdit[];
    let text: string;
    if (input.action === "add") {
      if (!input.provider || !input.kind || !input.value) throw new Error("To add a tool, give the provider, the kind and the address or command as value.");
      if (input.kind === "hook") throw new Error("Automatic actions cannot be added from chat.");
      edits = [{ action: "add", provider: input.provider, kind: input.kind, name: input.name, value: input.value, ...project }];
      text = `Add the ${input.name} ${NOUNS[groupOf(input.kind)]} to ${PROGRAMS[input.provider]}, ${where}.`;
    } else {
      const all = this.deps.toolConfig.list(input.projectId);
      const wanted = input.name.toLowerCase();
      const found = all.filter((entry) => (entry.title || entry.name).toLowerCase() === wanted || entry.name.toLowerCase() === wanted)
        .filter((entry) => !input.provider || entry.provider === input.provider)
        .filter((entry) => !input.kind || entry.kind === input.kind);
      const groups = new Map<string, ToolEntry[]>();
      for (const entry of found) groups.set(`${entry.kind}|${(entry.title || entry.name).toLowerCase()}|${entry.projectId ?? ""}`, [...(groups.get(`${entry.kind}|${(entry.title || entry.name).toLowerCase()}|${entry.projectId ?? ""}`) ?? []), entry]);
      if (groups.size === 0) throw new Error(`No tool named "${input.name}". Some that exist: ${[...new Set(all.map((entry) => entry.title || entry.name))].slice(0, 40).join(", ")}.`);
      if (groups.size > 1) throw new Error(`More than one tool is named "${input.name}". Say which kind (skill, mcp, plugin or hook) and which program.`);
      const entries = [...groups.values()][0]!;
      const off = input.action === "disable";
      const pending = entries.filter((entry) => entry.disabled !== off);
      if (pending.length === 0) throw new Error(`The ${input.name} tool is already ${off ? "off" : "on"}.`);
      edits = pending.map((entry) => ({ action: input.action as "enable" | "disable", id: entry.id, ...project }));
      const first = entries[0]!;
      const programs = [...new Set(pending.map((entry) => PROGRAMS[entry.provider]))].join(" and ");
      const what = `the ${first.title || first.name} ${NOUNS[groupOf(first.kind)]}`;
      const place = first.projectId ? `in ${this.ws().projects.find((entry) => entry.id === first.projectId)?.name ?? "one project"}` : "everywhere";
      text = !off ? `Turn on ${what} for ${programs}, ${place}.`
        : pending.every(switchable) ? `Turn off ${what} for ${programs}, ${place}.`
        : `Remove ${what} from ${programs}, ${place}. A backup is kept, and you can add it again.`;
    }
    const previews = edits.map((edit) => this.deps.toolConfig.preview(edit));
    const details = previews.flatMap((entry) => entry.changes.map((change) => `${change.path}\n${change.diff}`)).join("\n\n");
    return {
      title: "Change tools", ask: true, fields: [], preview: [{ label: "Change", text }], details,
      run: async () => {
        // The preview made for the card may have expired while the owner was away: the same change is previewed
        // again, and only applied when it is exactly what the card showed.
        const again = edits.map((edit) => this.deps.toolConfig.preview(edit));
        const now = again.flatMap((entry) => entry.changes.map((change) => `${change.path}\n${change.diff}`)).join("\n\n");
        if (now.replace(/[0-9a-f-]{36}/g, "") !== details.replace(/[0-9a-f-]{36}/g, "")) throw new Error("The tool configuration changed after the preview. Ask for a new preview.");
        for (const entry of again) this.deps.toolConfig.apply(entry.id);
        return { message: text };
      },
    };
  }

  // ---------- settings ----------

  private setting(input: ToolInput<"office_change_setting">): Mutation {
    const key = input.key;
    if (!Object.hasOwn(CHANGEABLE_SETTINGS, key))
      throw new Error(`Office does not change "${key}" from chat. Only these can be changed here: ${Object.keys(CHANGEABLE_SETTINGS).join(", ")}. Permissions, autonomy defaults, hooks and sign-ins are changed by the owner in Setup.`);
    const name = key as ChangeableSetting;
    const value = input.value;
    const text = value === null ? "" : String(value).trim();
    const bool = (): boolean => {
      if (value === true || /^true$/i.test(text)) return true;
      if (value === false || /^false$/i.test(text)) return false;
      throw new Error(`${name} is ${CHANGEABLE_SETTINGS[name]}.`);
    };
    let apply: () => Promise<void>;
    let shown: string;
    const settings = this.deps.settings();
    const patch = (values: Record<string, unknown>): (() => Promise<void>) => {
      const parsed = AppSettingsPatch.safeParse(values);
      if (!parsed.success) throw new Error(`${name} is ${CHANGEABLE_SETTINGS[name]}.`);
      return async () => { this.deps.applySettings(parsed.data); };
    };
    switch (name) {
      case "theme": case "density": case "accent": shown = text; apply = patch({ [name]: text }); break;
      case "zoom": shown = text; apply = patch({ zoom: Number(text) }); if (!Number.isInteger(Number(text))) throw new Error(`zoom is ${CHANGEABLE_SETTINGS.zoom}.`); break;
      case "briefTime": shown = text; apply = patch({ briefTime: text }); break;
      case "briefEnabled": case "recorderEnabled": case "learningEnabled": case "requestRouterEnabled": {
        const on = bool(); shown = on ? "On" : "Off"; apply = patch({ [name]: on }); break;
      }
      case "quietHours": {
        if (value === null || /^(off|none|no)$/i.test(text) || text === "") { shown = "Off"; apply = patch({ quietHours: null }); break; }
        const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(text);
        if (!match) throw new Error(`quietHours is ${CHANGEABLE_SETTINGS.quietHours}.`);
        shown = `${match[1]} to ${match[2]}`; apply = patch({ quietHours: { from: match[1], to: match[2] } }); break;
      }
      case "urgentNotifications": {
        const list = text.split(",").map((item) => item.trim()).filter(Boolean);
        const bad = list.find((item) => !NotificationKind.safeParse(item).success);
        if (bad) throw new Error(`"${bad}" is not a notification kind. Kinds: ${NotificationKind.options.join(", ")}.`);
        shown = list.join(", ") || "None"; apply = async () => { await this.deps.editor.setNotifications({ urgent: list }); }; break;
      }
      case "mutedProjects": {
        const list = text.split(",").map((item) => item.trim()).filter(Boolean);
        const known = new Set(this.ws().projects.map((project) => project.id));
        const bad = list.find((item) => !known.has(item));
        if (bad) throw new Error(`"${bad}" is not a project ID.`);
        shown = list.join(", ") || "None"; apply = async () => { await this.deps.editor.setNotifications({ mutedProjects: list }); }; break;
      }
    }
    const bools = ["briefEnabled", "recorderEnabled", "learningEnabled", "requestRouterEnabled"];
    const current = (settings as unknown as Record<string, unknown>)[name];
    return {
      title: "Change a setting", ask: true,
      fields: [{
        key: "value", label: name, kind: bools.includes(name) ? "boolean" : name === "zoom" ? "number" : "text",
        value: bools.includes(name) ? shown === "On" : name === "zoom" ? Number(text) : text,
        ...(name === "theme" ? { options: ["system", "light", "dark"].map((entry) => ({ label: entry, value: entry })) } : {}),
        ...(name === "density" ? { options: ["compact", "comfortable"].map((entry) => ({ label: entry, value: entry })) } : {}),
      }],
      preview: [
        { label: "Setting", text: name },
        ...(current !== undefined && typeof current !== "object" ? [{ label: "Now", text: String(current) }] : []),
        { label: "Change to", text: shown },
      ],
      details: JSON.stringify({ [name]: shown }, null, 2),
      run: async () => { await apply(); return { message: `Changed ${name} to ${shown}.` }; },
    };
  }
}

/** The owner's edits to a card, folded back into the call. Pipeline cards edit their stages one field at a time. */
export function mergeEdits(call: OfficeCall, edits: Record<string, unknown>): Record<string, unknown> {
  const lists: Partial<Record<OfficeCall["name"], { list: string; prefix: string; fields: string }>> = {
    office_create_pipeline: { list: "stages", prefix: "stage", fields: "name|role|gate|worktree|prompt" },
    office_update_pipeline: { list: "stages", prefix: "stage", fields: "name|role|gate|worktree|prompt" },
    office_start_sessions: { list: "sessions", prefix: "session", fields: "goal|firstMessage|profile|worktree|autonomy" },
  };
  const shape = lists[call.name];
  if (!shape) return { ...call.input, ...edits };
  const { [shape.list]: current, ...rest } = call.input as Record<string, unknown>;
  const items = (Array.isArray(current) ? current as Array<Record<string, unknown>> : []).map((item) => ({ ...item }));
  const own: Record<string, unknown> = {};
  const pattern = new RegExp(String.raw`^${shape.prefix}(\d+)_(${shape.fields})$`);
  for (const [key, value] of Object.entries(edits)) {
    const match = pattern.exec(key);
    if (!match) { own[key] = value; continue; }
    const item = items[Number(match[1]) - 1];
    if (!item) throw new Error("That entry does not exist.");
    if (value === null || value === "") delete item[match[2]!];
    else item[match[2]!] = value;
  }
  return { ...rest, ...own, ...(Array.isArray(current) ? { [shape.list]: items } : {}) };
}

function fromStage(stage: Pipeline["stages"][number]): StageInput {
  return { name: stage.name ?? stage.id, role: stage.role, gate: stage.gate, worktree: stage.worktree, ...(stage.exclude.length ? { exclude: stage.exclude } : {}), prompt: stage.prompt };
}

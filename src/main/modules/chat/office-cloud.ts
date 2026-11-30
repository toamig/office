import type { CloudRoutineView, CloudState } from "../../../shared/cloud";
import type { SessionRow } from "../../../shared/models";
import type { ToolInput } from "../../../shared/office-tools";
import type { Mutation, OfficeCall } from "./office-tool-plan";

export const CLOUD_TOOLS = ["office_run_routine", "office_pause_routine"] as const;
export type CloudCall = Extract<OfficeCall, { name: (typeof CLOUD_TOOLS)[number] }>;
export const isCloudCall = (call: OfficeCall): call is CloudCall => (CLOUD_TOOLS as readonly string[]).includes(call.name);

export interface CloudToolDeps {
  state: () => CloudState;
  /** M20's own calls: they refuse anything not confirmed, and Office only calls them after the card is approved. */
  runNow: (id: string, confirmed: boolean) => Promise<void>;
  setEnabled: (id: string, enabled: boolean, confirmed: boolean) => Promise<void>;
  /** Projects whose notes are private to another project (their routines are out of reach of this chat). */
  hidden: (caller: SessionRow) => Set<string>;
}

/** Cloud routines from chat: Run now, Pause and Resume, each behind a card, through the code of the Workflows screen. */
export class OfficeCloud {
  constructor(private readonly deps: CloudToolDeps) {}

  private routine(caller: SessionRow, id: string): CloudRoutineView {
    const found = this.deps.state().routines.find((routine) => routine.id === id);
    if (!found || (found.projectName && this.deps.hidden(caller).has(found.projectName)))
      throw new Error("That routine is not in the list. Get its ID from office_list_cloud_routines.");
    return found;
  }

  plan(caller: SessionRow, call: CloudCall): Mutation {
    const routine = this.routine(caller, call.input.id);
    if (call.name === "office_run_routine") {
      if (routine.finished) throw new Error("That routine has finished and cannot run again.");
      const text = `Run ${routine.name} now in the cloud.`;
      return {
        title: "Run a cloud routine", ask: true, fields: [], preview: [{ label: "Change", text }],
        details: JSON.stringify({ action: "run", id: routine.id, routine: routine.name }, null, 2),
        run: async () => { await this.deps.runNow(routine.id, true); return { message: text }; },
      };
    }
    const { pause } = call.input as ToolInput<"office_pause_routine">;
    if (routine.finished) throw new Error("That routine has finished.");
    if (pause === !routine.enabled) throw new Error(`${routine.name} is already ${pause ? "paused" : "on"}.`);
    const text = pause ? `Pause ${routine.name} in the cloud.` : `Resume ${routine.name} in the cloud.`;
    return {
      title: pause ? "Pause a cloud routine" : "Resume a cloud routine", ask: true, fields: [], preview: [{ label: "Change", text }],
      details: JSON.stringify({ action: "update", id: routine.id, routine: routine.name, enabled: !pause }, null, 2),
      run: async () => { await this.deps.setEnabled(routine.id, !pause, true); return { message: text }; },
    };
  }
}

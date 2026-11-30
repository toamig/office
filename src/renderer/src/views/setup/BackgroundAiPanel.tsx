import { useState, type ReactNode } from "react";
import type { AppSettingsPatch } from "@shared/models";
import { office } from "../../lib/ipc";
import { useQuery } from "../../lib/hooks";
import { useCatalogue } from "../../lib/catalogue";
import { Card, Group, Input, ModelPicker, SettingRow, notifyError } from "../../ui";

function Job({ label, enabled, toggle, children, disabled, note }: {
  label: string; enabled: boolean; toggle: (on: boolean) => void; children?: ReactNode; disabled?: boolean;
  /** One line saying what the job does. */
  note?: string;
}) {
  return (
    <SettingRow
      title={
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} disabled={disabled} onChange={(event) => toggle(event.target.checked)} />
          {label}
        </label>
      }
      help={note ? <span data-testid="job-note">{note}</span> : undefined}
    >
      {children}
    </SettingRow>
  );
}

/** A job's provider and model in one picker; its first row leaves both to Office. */
function JobModel({ job, provider, model, automatic = "Automatic: cheapest signed-in model", save }: {
  job: string; provider: string; model: string; automatic?: string; save: (provider: string, model: string) => void;
}) {
  const { catalogue } = useCatalogue();
  return <ModelPicker field effort={false} label={`${job} model`} automatic={automatic} catalogue={catalogue}
    value={{ provider, model, effort: "" }} onChange={(next) => save(next.provider, next.model)} />;
}

export function BackgroundAiPanel() {
  const settings = useQuery("settings.get", undefined, ["settings.changed", "workspace.changed"]);
  const workflows = useQuery("workflows.list", undefined, ["workspace.changed"]);
  const [busy, setBusy] = useState<string>();
  const s = settings.data;
  const set = async (patch: AppSettingsPatch): Promise<void> => {
    try {
      await office.invoke("settings.set", patch);
      settings.reload();
    } catch (error) { notifyError(error, "Could not change Background AI", "background-ai"); }
  };
  const toggle = async (id: string, enabled: boolean): Promise<void> => {
    setBusy(id);
    try {
      await office.invoke("workflows.setEnabled", { id, enabled });
      workflows.reload();
    } catch (error) { notifyError(error, "Could not change the workflow switch", id); }
    finally { setBusy(undefined); }
  };
  return (
    <Card title="Background AI" testId="panel-background-ai">
      {s && (
        <>
          <Job label="Morning brief" enabled={s.briefEnabled} toggle={(briefEnabled) => void set({ briefEnabled })}
            note="A short summary of where things stand, ready at the time you choose.">
            <JobModel job="Morning brief" provider={s.briefProvider} model={s.briefModel} automatic="Automatic: Sonnet"
              save={(briefProvider, briefModel) => void set({ briefProvider, briefModel })} />
            <Input type="time" hideLabel label="Morning brief time" value={s.briefTime}
              onChange={(event) => { if (event.target.value) void set({ briefTime: event.target.value }); }} />
          </Job>
          <Job label="Recorder" enabled={s.recorderEnabled} toggle={(recorderEnabled) => void set({ recorderEnabled })}
            note="Files what your sessions did not: recaps, where each project stands, and decisions or open items left out.">
            <JobModel job="Recorder" provider={s.recorderProvider} model={s.recorderModel}
              save={(recorderProvider, recorderModel) => void set({ recorderProvider, recorderModel })} />
            <Input type="number" className="w-20" min={1} max={120} key={s.recorderIdleMinutes} defaultValue={s.recorderIdleMinutes}
              hideLabel label="Recorder idle minutes" onBlur={(event) => {
                const recorderIdleMinutes = Number(event.target.value);
                if (event.target.validity.valid && recorderIdleMinutes !== s.recorderIdleMinutes)
                  void set({ recorderIdleMinutes });
              }} />
            <span className="ui-line-sub">idle minutes or at wrap-up</span>
          </Job>
          <Job label="Learning" enabled={s.learningEnabled} toggle={(learningEnabled) => void set({ learningEnabled })}
            note="Uses the recorder’s model and schedule." />
          <Job label="Request router" enabled={s.requestRouterEnabled} toggle={(requestRouterEnabled) => void set({ requestRouterEnabled })}
            note="Picks the project a request belongs to when you send it.">
            <JobModel job="Request router" provider={s.requestRouterProvider} model={s.requestRouterModel}
              save={(requestRouterProvider, requestRouterModel) => void set({ requestRouterProvider, requestRouterModel })} />
          </Job>
        </>
      )}
      {(workflows.data?.length ?? 0) > 0 && <Group>Workflows</Group>}
      {workflows.error && <p className="ui-bad">{workflows.error}</p>}
      {workflows.data?.map((workflow) => (
        <Job key={workflow.id} label={workflow.name} enabled={workflow.enabled}
          disabled={busy !== undefined} toggle={(enabled) => void toggle(workflow.id, enabled)} />
      ))}
    </Card>
  );
}

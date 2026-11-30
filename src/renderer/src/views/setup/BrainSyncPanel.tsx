import { useEffect, useState } from "react";
import type { BrainSyncState } from "@shared/models";
import { office } from "../../lib/ipc";
import { Card, SettingRow, StatusBadge } from "../../ui";

const when = (value: string | null): string => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : value ?? "Never";
};

/** The Windows task that keeps the Brain in step every 15 minutes, with or without Office. Office only shows it. */
export function BrainSyncPanel() {
  const [state, setState] = useState<BrainSyncState | null>(null);
  useEffect(() => { void office.invoke("setup.brainSync").then(setState).catch(() => setState(null)); }, []);
  return (
    <Card title="Brain auto-sync" testId="panel-brain-sync">
      <SettingRow title="Windows task"
        help="Pulls the Brain and pushes saved notes every 15 minutes, even when Office is closed. Office only shows its state.">
        {!state ? <span className="ui-muted">Checking</span> : state.state === "unsupported"
          ? <span className="ui-muted">Not available on this computer</span>
          : state.state === "missing"
            ? <StatusBadge status="not-set-up" tone="attention" label="Not set up" />
            : <StatusBadge status={state.state} tone={state.state === "on" ? "success" : "attention"} label={state.state === "on" ? "On" : "Off"} />}
      </SettingRow>
      {state && state.state !== "unsupported" && state.state !== "missing" && <>
        <SettingRow title="Last run" help={state.lastResultOk === false ? "It reported a problem." : undefined}>
          <span className="num">{when(state.last)}</span>
        </SettingRow>
        <SettingRow title="Next run"><span className="num">{when(state.next)}</span></SettingRow>
      </>}
    </Card>
  );
}

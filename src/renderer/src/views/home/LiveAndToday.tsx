import { StatusChip } from "../../components/StatusChip";
import { BackgroundRuns, useBackgroundRuns } from "../../components/BackgroundRuns";
import { useQuery } from "../../lib/hooks";
import { useUi } from "../../stores/ui";
import { providerDot, providerLabel } from "@shared/catalogue";
import { comingUp } from "@shared/home";
import { Card, EmptyState, LinkButton, StatusBadge } from "../../ui";

/** Running agents and the ones that need you, plus how many have finished since the owner looked. */
export function LiveAgentsPanel() {
  const navigate = useUi((s) => s.navigate);
  const sessions = useQuery("sessions.list", {}, ["session.status", "session.activity"]);
  const projects = useQuery("projects.list", undefined, ["workspace.changed"]);
  const names = new Map((projects.data ?? []).map((project) => [project.id, project.name]));
  const runs = useBackgroundRuns();
  const all = sessions.data ?? [];
  const live = all.filter((s) => s.running);
  const idle = all.filter((s) => s.idle);
  const finished = all.filter(
    (s) => !s.running && (s.status === "exited" || s.status === "failed"),
  );
  return (
    <Card title="Live now" testId="panel-live">
      {live.length === 0 && runs.length === 0 && finished.length === 0 && (
        <EmptyState title="Nothing running">Start a session from a project page.</EmptyState>
      )}
      {live.map((s) => (
        <div key={s.id} className="ui-line" data-testid="live-agent">
          <StatusChip status={s.status} />
          <div className="ui-line-main">
            <LinkButton onClick={() => navigate("agents")}>{s.title ?? s.provider}</LinkButton>
            <div className="ui-line-sub flex items-center gap-2">
              <span className="picker-dot" style={{ background: providerDot(s.provider) }} aria-hidden="true" />
              <span>{providerLabel(s.provider)}</span>
              {s.projectId && names.get(s.projectId) && <span className="truncate">{names.get(s.projectId)}</span>}
            </div>
            {s.activity && <div className="ui-line-sub truncate" title={s.activity}>{s.activity}</div>}
          </div>
        </div>
      ))}
      <BackgroundRuns runs={runs} />
      {finished.length > 0 && (
        <div className="ui-line-sub pt-2" data-testid="finished-agents">
          {finished.length} finished {finished.length === 1 ? "session" : "sessions"} to wrap up in
          Sessions.
        </div>
      )}
      {idle.length > 0 && (
        <div className="ui-line-sub pt-2" data-testid="idle-sessions">
          {idle.length} {idle.length === 1 ? "session is" : "sessions are"} past the idle time.{" "}
          <LinkButton onClick={() => navigate("agents")}>Review</LinkButton>
        </div>
      )}
    </Card>
  );
}

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Workflows, cloud runs and reminders for today, with their times. */
export function TodayPanel() {
  const workflows = useQuery("workflows.list", undefined, ["run.done", "workspace.changed"]);
  const cloud = useQuery("cloud.state", undefined, ["cloud.changed"]);
  const waiting = useQuery("vault.waiting", undefined, ["vault.changed"]);
  const items = comingUp(new Date(), workflows.data ?? [], cloud.data?.routines ?? [], waiting.data ?? []);
  return (
    <Card title="Coming up today" testId="panel-today">
      {items.length === 0 && <EmptyState title="Nothing due today">No workflows, cloud runs or reminders are set for today.</EmptyState>}
      {items.map((item) => (
        <div key={item.key} className="ui-line" data-testid={item.state === "ran" ? "today-ran" : "today-due"}>
          {item.state === "ran" ? <StatusBadge status="done" label="Ran" /> : <StatusBadge status="waiting" label={item.kind === "reminder" ? "Reminder" : "Due"} tone="neutral" />}
          <div className="ui-line-main">
            {item.name}
            <div className="ui-line-sub num">{item.at ? clock(item.at) : "Today"}{item.kind === "cloud" ? ", cloud" : ""}</div>
          </div>
        </div>
      ))}
    </Card>
  );
}

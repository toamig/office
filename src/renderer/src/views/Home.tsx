import { useState } from "react";
import { useQuery } from "../lib/hooks";
import { office } from "../lib/ipc";
import { useUi } from "../stores/ui";
import { Button, Card, LinkButton, Page, StatusBadge, notifyError } from "../ui";
import { describeValidate } from "@shared/health";
import { healthSummary, homeDate } from "@shared/home";
import { FixButton } from "../components/Fix";
import { RepoItem } from "../components/HealthItems";
import { PendingGroups } from "../components/PendingList";
import { PermissionRequests } from "../components/PermissionRequests";
import { usePending } from "../lib/pending";
import { LiveAgentsPanel, TodayPanel } from "./home/LiveAndToday";
import { RequestComposer } from "./home/RequestComposer";
import { WorthALook } from "./home/WorthALook";
import { BriefPanel } from "./home/BriefCards";

/** Home shows the first few; Needs you shows them all. */
const SHOWN = 8;

function NeedsYouPanel() {
  const { items } = usePending();
  const navigate = useUi((s) => s.navigate);
  const rows = items.filter((i) => i.kind !== "permission");
  // Nothing waiting means no card at all: an empty one would only say there is nothing to do.
  if (items.length === 0) return null;
  return (
    <Card title="Needs you" testId="panel-waiting">
      <PermissionRequests compact />
      <PendingGroups items={rows.slice(0, SHOWN)} />
      {rows.length > SHOWN && (
        <Button onClick={() => navigate("inbox")} data-testid="needs-you-more">
          Show all {rows.length}
        </Button>
      )}
    </Card>
  );
}

function HealthPanel() {
  const navigate = useUi((s) => s.navigate);
  const projects = useQuery("projects.list", undefined, ["project.status"]);
  const health = useQuery("vault.health", undefined, ["vault.health"]);
  const [syncing, setSyncing] = useState<string | null>(null);
  const outOfSync = (projects.data ?? []).filter(
    (p) => !p.archived && (p.ahead > 0 || p.behind > 0),
  );
  const hubAttention = (health.data?.repos ?? []).filter((r) => r.attention);
  const validate = health.data?.validate;
  const problems = validate?.problems ?? [];
  const warnings = health.data?.warnings ?? [];
  const providers = useQuery("providers.list");
  const summary = healthSummary({
    outOfSync: outOfSync.length, hubAttention: hubAttention.length, checksFail: validate?.ok === false, checkProblems: problems.length,
    warnings: warnings.length, signedOut: (providers.data ?? []).filter((p) => p.installed && p.loggedIn === false).map((p) => p.label),
  });
  const allGood = summary.ok;
  const sync = async (id: string, name: string): Promise<void> => {
    setSyncing(id);
    try {
      await office.invoke("git.syncProject", { id });
      projects.reload();
    } catch (err) {
      notifyError(err, `Could not sync ${name}`, `sync-${id}`);
    } finally {
      setSyncing(null);
    }
  };
  // Fine is one line; a problem makes it a card.
  if (allGood) return (
    <div className="home-health-line" data-testid="panel-health">
      <StatusBadge status="in-sync" label={summary.line} />
    </div>
  );
  return (
    <Card title="Health" testId="panel-health">
      {summary.problems.length > 0 && <p className="ui-muted m-0">{summary.problems.join(". ")}.</p>}
      {outOfSync.map((p) => (
        <div key={p.id} className="ui-line" data-testid="health-out-of-sync">
          <StatusBadge status="behind" label="Out of sync" />
          <div className="ui-line-main">
            <LinkButton onClick={() => navigate("project", { id: p.id })}>{p.name}</LinkButton>
            <div className="ui-line-sub">
              {[p.ahead > 0 ? `${p.ahead} to push` : "", p.behind > 0 ? `${p.behind} to pull` : ""]
                .filter(Boolean)
                .join(", ")}
            </div>
          </div>
          <Button
            size="sm"
            disabled={syncing === p.id}
            onClick={() => void sync(p.id, p.name)}
            data-testid="health-sync"
          >
            {syncing === p.id ? "Syncing..." : "Sync"}
          </Button>
        </div>
      ))}
      {hubAttention.map((r) => (
        <RepoItem key={r.folder} repo={r} />
      ))}
      {validate?.ran && (!validate.ok || problems.length > 0) && (
        <div className="ui-line" data-testid="health-summary">
          <StatusBadge
            status={validate.ok ? "passed" : "failed"}
            label={validate.ok ? "Checks pass" : "Checks fail"}
          />
          <span className="ui-muted ui-line-main">{describeValidate(validate)}</span>
          <LinkButton onClick={() => navigate("brain")}>Open Brain</LinkButton>
        </div>
      )}
      {warnings.map((w) => (
        <div key={w.at + w.message} className="ui-line" data-testid="health-warning">
          <StatusBadge status="behind" label="Warning" />
          <div className="ui-line-main">{w.message}</div>
          <FixButton subject={{ type: "warning", message: w.message }} />
        </div>
      ))}
    </Card>
  );
}

/** The morning screen: ask, what needs you, where you left off; beside them what is live, coming up and health. */
export function Home() {
  return (
    <Page title="Home" subtitle={homeDate(new Date())} testId="home">
      <div className="home-layout">
        <div className="home-main">
          <div data-slot="ask"><RequestComposer /></div>
          <div data-slot="needs"><NeedsYouPanel /></div>
          <div data-slot="left"><BriefPanel /></div>
          <div data-slot="worth"><WorthALook /></div>
        </div>
        <aside className="home-rail" aria-label="Live, today and health">
          <div data-slot="live"><LiveAgentsPanel /></div>
          <div data-slot="today"><TodayPanel /></div>
          <div data-slot="health"><HealthPanel /></div>
        </aside>
      </div>
    </Page>
  );
}

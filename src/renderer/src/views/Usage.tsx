import { useState, type ReactNode } from "react";
import { durationWords } from "@shared/cloud";
import { providerLabel } from "@shared/catalogue";
import type { UsageData } from "@shared/usage";
import {
  dailyUsage, filterFacts, formatCompact, groupShares, heaviest, percentLabel, planBlocks, projectUsage, USAGE_RANGES,
  type DayUsage, type GroupShare, type HeavyRow, type ProjectUsage, type UsageGroup, type UsageRange,
} from "@shared/usage-report";
import { useQuery } from "../lib/hooks";
import { useUi } from "../stores/ui";
import { Banner, Card, EmptyState, LinkButton, Muted, Page, SegmentedControl, Table, type Column } from "../ui";
import { formatCost, PlanBlockView } from "../components/UsageMeter";

/** A chart with a switch to the same numbers as a table, so no figure is only a colour. */
function ChartCard({ title, table, testId, children }: { title: string; table: ReactNode; testId?: string; children: ReactNode }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <Card title={title} testId={testId} action={
      <SegmentedControl label={`${title} view`} value={view} onChange={setView}
        options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />
    }>
      {view === "chart" ? children : table}
    </Card>
  );
}

const tokens = (weighted: number): string => `${formatCompact(weighted)} weighted`;
const cost = (usd: number | null): string => (usd === null ? "No cost reported" : formatCost(usd));
const groupTip = (share: GroupShare): string =>
  `${share.group.label}: ${percentLabel(share.share)}, ${Math.round(share.weighted).toLocaleString()} weighted tokens (${share.tokens.toLocaleString()} raw), ${cost(share.costUsd)}`;

function Dot({ group }: { group: UsageGroup }) {
  return <span className="usage-dot" style={{ background: group.color }} aria-hidden="true" />;
}

/** One bar split by what used it, each segment named under itself, and one line per group below. */
function WhereItWent({ shares }: { shares: GroupShare[] }) {
  const columns: Array<Column<GroupShare>> = [
    { id: "group", header: "What used it", cell: (row) => row.group.label },
    { id: "share", header: "Share", cell: (row) => percentLabel(row.share), sortBy: (row) => row.share },
    { id: "weighted", header: "Weighted tokens", cell: (row) => Math.round(row.weighted).toLocaleString(), sortBy: (row) => row.weighted },
    { id: "cost", header: "Cost", cell: (row) => cost(row.costUsd) },
  ];
  return (
    <ChartCard title="Where your usage went" testId="usage-where"
      table={<Table label="Where your usage went" columns={columns} rows={shares} rowKey={(row) => row.group.id} />}>
      <div className="usage-stack" role="img" aria-label={`Usage by what used it: ${shares.map((share) => `${share.group.label} ${percentLabel(share.share)}`).join(", ")}`}>
        {shares.map((share) => <span key={share.group.id} title={groupTip(share)} style={{ flex: share.share, background: share.group.color }} />)}
      </div>
      <div className="usage-stack-labels" aria-hidden="true">
        {shares.map((share) => (
          <span key={share.group.id} style={{ flex: share.share }} title={groupTip(share)}>
            <span className="truncate">{share.share >= 0.12 ? share.group.label : " "}</span>
            <span className="tabular-nums">{percentLabel(share.share)}</span>
          </span>
        ))}
      </div>
      <div className="usage-legend">
        {shares.map((share) => (
          <div key={share.group.id} className="usage-legend-row" title={groupTip(share)}>
            <Dot group={share.group} />
            <span className="min-w-0 truncate">{share.group.label}</span>
            <span className="tabular-nums">{percentLabel(share.share)}</span>
            <span className="ui-muted tabular-nums">{tokens(share.weighted)}</span>
            <span className="ui-muted tabular-nums">{cost(share.costUsd)}</span>
          </div>
        ))}
      </div>
      <p className="ui-muted m-0 pt-2" title="Weights: input 1, cache write 1.25, cache read 0.1, output 5. Codex's cached input is taken out of its input first. Cost is what the program reported; your plans are subscriptions, so it is not a bill.">
        Shares weigh tokens by price: cache reads count a tenth, output five times.
      </p>
    </ChartCard>
  );
}

function ByProject({ rows }: { rows: ProjectUsage[] }) {
  const navigate = useUi((state) => state.navigate);
  const most = Math.max(1, ...rows.map((row) => row.weighted));
  const columns: Array<Column<ProjectUsage>> = [
    { id: "project", header: "Project", cell: (row) => row.label },
    { id: "share", header: "Share", cell: (row) => percentLabel(row.share), sortBy: (row) => row.share },
    { id: "weighted", header: "Weighted tokens", cell: (row) => Math.round(row.weighted).toLocaleString(), sortBy: (row) => row.weighted },
    { id: "cost", header: "Cost", cell: (row) => cost(row.costUsd) },
  ];
  return (
    <ChartCard title="By project" testId="usage-projects" table={<Table label="Usage by project" columns={columns} rows={rows} rowKey={(row) => row.key} />}>
      {rows.length === 0 ? <Muted>Nothing recorded in this range.</Muted> : (
        <div className="grid gap-1.5">
          {rows.map((row) => {
            const body = <>
              <span className="min-w-0 truncate">{row.label}</span>
              <span className="usage-track" aria-hidden="true">
                <span className="usage-stack usage-stack-thin" style={{ width: `${Math.max(2, (row.weighted / most) * 100)}%` }}>
                  {row.split.map((part) => <span key={part.group.id} style={{ flex: part.weighted, background: part.group.color }}
                    title={`${row.label}, ${part.group.label}: ${Math.round(part.weighted).toLocaleString()} weighted tokens`} />)}
                </span>
              </span>
              <span className="ui-muted text-right tabular-nums">{percentLabel(row.share)}</span>
            </>;
            return row.link
              ? <button key={row.key} type="button" className="usage-row usage-link" onClick={() => navigate("project", { id: row.link! })}>{body}</button>
              : <div key={row.key} className="usage-row">{body}</div>;
          })}
        </div>
      )}
    </ChartCard>
  );
}

function Daily({ days }: { days: DayUsage[] }) {
  const peak = Math.max(1, ...days.map((day) => day.weighted));
  const columns: Array<Column<DayUsage>> = [
    { id: "day", header: "Day", cell: (row) => row.day, sortBy: (row) => row.day },
    { id: "weighted", header: "Weighted tokens", cell: (row) => Math.round(row.weighted).toLocaleString(), sortBy: (row) => row.weighted },
    { id: "cost", header: "Cost", cell: (row) => cost(row.costUsd) },
  ];
  return (
    <ChartCard title="Daily, last 30 days" testId="usage-daily" table={<Table label="Usage by day" columns={columns} rows={[...days].reverse()} rowKey={(row) => row.day} />}>
      <div className="ui-muted tabular-nums pb-1">Tallest day: {formatCompact(peak)} weighted tokens. The axis starts at 0.</div>
      <div className="usage-columns" role="img" aria-label="Weighted tokens per day for the last 30 days, split by what used them">
        {days.map((day) => (
          <div key={day.day} className="usage-column"
            title={`${day.day}: ${Math.round(day.weighted).toLocaleString()} weighted tokens${day.split.map((part) => `, ${part.group.label} ${percentLabel(part.weighted / day.weighted)}`).join("")}`}>
            {day.split.map((part) => <span key={part.group.id} style={{ height: `${(part.weighted / peak) * 100}%`, background: part.group.color }} />)}
          </div>
        ))}
      </div>
      <div className="ui-muted flex justify-between pt-1"><span>{days[0]?.day}</span><span>{days.at(-1)?.day}</span></div>
    </ChartCard>
  );
}

function Heaviest({ title, rows, empty }: { title: string; rows: HeavyRow[]; empty: string }) {
  const navigate = useUi((state) => state.navigate);
  const columns: Array<Column<HeavyRow>> = [
    { id: "name", header: "Name", cell: (row) => row.name, sortBy: (row) => row.name },
    { id: "project", header: "Project", cell: (row) => row.project || "None", sortBy: (row) => row.project },
    { id: "provider", header: "Provider", cell: (row) => row.provider, sortBy: (row) => row.provider },
    { id: "share", header: "Share", cell: (row) => percentLabel(row.share), sortBy: (row) => row.share },
    { id: "open", header: "", cell: (row) => row.link ? <LinkButton onClick={() => navigate(row.link!.view as never, row.link!.params)}>Open</LinkButton> : null },
  ];
  return (
    <Card title={title}>
      {rows.length === 0 ? <Muted>{empty}</Muted> : <Table label={title} columns={columns} rows={rows} rowKey={(row) => row.key} />}
    </Card>
  );
}

/** Cloud routine runs by count and time. The routines API reports no tokens, so there are none to show. */
function CloudUsage() {
  const cloud = useQuery("cloud.usage", undefined, ["cloud.changed"]);
  const data = cloud.data;
  if (!data || data.runs === 0) return null;
  return (
    <Card title="Cloud routines" testId="usage-cloud">
      <p className="ui-muted pb-2">
        {data.runs} {data.runs === 1 ? "run" : "runs"} in the last 30 days{durationWords(data.seconds) ? `, ${durationWords(data.seconds)} in all` : ""}.
        Claude reports no tokens for cloud routines, so only counts and time are shown.
      </p>
      <div className="grid gap-1.5">
        {data.routines.map((routine) => (
          <div key={routine.id} className="usage-row">
            <span className="min-w-0 truncate">{routine.name}</span>
            <span aria-hidden />
            <span className="ui-muted text-right tabular-nums">
              {routine.runs} {routine.runs === 1 ? "run" : "runs"}{durationWords(routine.seconds) ? `, ${durationWords(routine.seconds)}` : ""}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Report({ data }: { data: UsageData }) {
  const [range, setRange] = useState<UsageRange>("month");
  const [provider, setProvider] = useState("");
  const providers = useQuery("providers.list").data ?? [];
  const limits = useQuery("usage.limits", undefined, ["usage.changed"]).data;
  const facts = filterFacts(data, { range, provider });
  const shares = groupShares(facts);
  const blocks = planBlocks(limits?.providers ?? [], providers).filter((block) => !provider || block.id === provider);
  const known = [...new Set([...providers.map((entry) => entry.id), ...data.facts.map((fact) => fact.provider)])];
  return <>
    <div className="usage-filters" data-testid="usage-filters">
      <SegmentedControl label="Range" value={range} onChange={setRange} options={USAGE_RANGES.map(({ id, label }) => ({ value: id, label }))} />
      <SegmentedControl label="Provider" value={provider} onChange={setProvider}
        options={[{ value: "", label: "All" }, ...known.map((id) => ({ value: id, label: providerLabel(id) }))]} />
    </div>
    <Card title="Plan limits" testId="usage-limits">
      {blocks.length === 0
        ? <Muted>No signed-in provider reports plan limits yet.</Muted>
        : <div className="usage-plans">{blocks.map((block) => <PlanBlockView key={block.id} block={block} />)}</div>}
    </Card>
    {shares.length === 0
      ? <EmptyState title="Nothing recorded in this range">Usage appears here after an agent finishes a turn.</EmptyState>
      : <WhereItWent shares={shares} />}
    {shares.length > 0 && <>
      <ByProject rows={projectUsage(facts, data.projects)} />
      <Daily days={dailyUsage(facts, data.days)} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Heaviest title="Heaviest sessions" rows={heaviest(facts, data, "session")} empty="No session has used tokens in this range." />
        <Heaviest title="Heaviest workflows" rows={heaviest(facts, data, "workflow")} empty="No workflow has used tokens in this range." />
      </div>
    </>}
  </>;
}

/** What your agents used across providers, as the programs report it: by what used it, by project and by day. */
export function Usage() {
  const usage = useQuery("usage.report", undefined, ["usage.changed"]);
  return (
    <Page title="Usage" subtitle="What your agents used, as the programs report it." testId="usage">
      {usage.error && <Banner tone="danger">{usage.error}</Banner>}
      {usage.data && <Report data={usage.data} />}
      <CloudUsage />
    </Page>
  );
}

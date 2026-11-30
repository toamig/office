import { useRef, useState } from "react";
import { providerDot } from "@shared/catalogue";
import { meterData, planBlocks, type PlanBlock } from "@shared/usage-report";
import { useQuery } from "../lib/hooks";
import { useUi } from "../stores/ui";
import { Button, Popover } from "../ui";

export const formatTokens = (tokens: number): string =>
  tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M tokens` : tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k tokens` : `${tokens} tokens`;

export const formatCost = (usd: number): string => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);

/** One provider's plan windows as labelled bars: the percentage, a word past 80 and 95 percent, and when it resets. */
export function PlanBlockView({ block }: { block: PlanBlock }) {
  return (
    <section className="plan-block" aria-label={`${block.label} plan usage`} data-testid="plan-block">
      <h3 className="plan-head">
        <span className="picker-dot" style={{ background: providerDot(block.id) }} aria-hidden="true" />
        {block.label}
      </h3>
      {block.windows.length === 0 && <>
        <p className="ui-muted m-0">{block.empty}</p>
        <p className="m-0 tabular-nums">Today {formatTokens(Math.round(block.today.weighted))} (weighted)</p>
      </>}
      {block.windows.map((window) => (
        <div key={window.key} className="grid gap-1">
          <div className="flex justify-between gap-2">
            <span>{window.label}</span>
            <span className="tabular-nums" data-tone={window.tone}>{window.percent}% used{window.word ? `, ${window.word}` : ""}</span>
          </div>
          <div className="usage-limit" data-tone={window.tone} role="meter" aria-label={window.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.percent}>
            <span style={{ width: `${Math.min(100, window.percent)}%` }} />
          </div>
          {window.resets && <span className="ui-muted">{window.resets}</span>}
        </div>
      ))}
    </section>
  );
}

/** The plan blocks of every signed-in provider, from the two queries that hold their limits and their state. */
export function usePlanBlocks(): PlanBlock[] {
  const limits = useQuery("usage.limits", undefined, ["usage.changed"]).data;
  const providers = useQuery("providers.list").data ?? [];
  return planBlocks(limits?.providers ?? [], providers);
}

/**
 * The top bar's one usage entry: the highest plan window across providers (today's use when none reports a window).
 * It opens a popover with one block per signed-in provider and a way to the whole page.
 */
export function UsageMeter() {
  const blocks = usePlanBlocks();
  const navigate = useUi((state) => state.navigate);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (blocks.length === 0) return null;
  const meter = meterData(blocks);
  return <>
    <button ref={anchor} type="button" className="bar-button usage-meter" data-testid="usage-meter" aria-haspopup="dialog" aria-expanded={open}
      aria-label={`Usage: ${meter.text}. Open plan usage.`} onClick={() => setOpen(!open)}>
      <span data-tone={meter.tone}>{meter.text}</span>
    </button>
    <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Plan usage limits" width={360} align="end" testId="usage-popover">
      <div className="plan-popover">
        <h2 className="m-0 text-[length:var(--text-md)]">Plan usage limits</h2>
        {blocks.map((block) => <PlanBlockView key={block.id} block={block} />)}
        <div className="flex justify-end">
          <Button size="sm" onClick={() => { setOpen(false); navigate("usage"); }} data-testid="usage-see-all">See all</Button>
        </div>
      </div>
    </Popover>
  </>;
}

import { randomUUID } from "node:crypto";
import type { Db } from "../main/core/db";

/** The sessions and workflows the seeded usage is filed under, so the Usage page can name them. */
export interface UsageSeedTargets {
  sessions: Array<{ id: string; projectId: string }>;
  workflows: Array<{ id: string; projectId: string | null }>;
}

const localDay = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/**
 * Test host only (never the packaged app): fills the usage table with a month of mixed use, so the look loop sees
 * the Usage page as it looks after real work: several kinds (chat, builder, workflow, recorder, brief), two
 * providers, two projects and most days of the last 30. Deterministic, so two runs look the same.
 */
export function seedUsage(db: Db, targets: UsageSeedTargets, now = new Date()): number {
  let seed = 7;
  const next = (): number => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const insert = db.prepare(`INSERT INTO usage (id, at, day, provider, model, kind, project_id, session_id, workflow_id, run_id,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const session = (index: number) => targets.sessions[index % Math.max(1, targets.sessions.length)];
  const workflow = (index: number) => targets.workflows[index % Math.max(1, targets.workflows.length)];
  let rows = 0;
  const add = (day: Date, provider: string, model: string, kind: string, projectId: string | null, ids: { sessionId?: string; workflowId?: string },
    size: number): void => {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9 + Math.floor(next() * 9), Math.floor(next() * 60));
    // A turn is mostly cached reading, with some fresh input, a little cache writing and a short answer.
    const input = Math.round(size * (0.02 + next() * 0.02));
    const cacheRead = Math.round(size * (0.7 + next() * 0.2));
    const cacheWrite = Math.round(size * (0.03 + next() * 0.03));
    const output = Math.round(size * (0.01 + next() * 0.02));
    const cost = provider === "claude-code" ? Math.round((size / 1_000_000) * 4 * 100) / 100 : null;
    insert.run(randomUUID(), at.toISOString(), localDay(at), provider, model, kind, projectId, ids.sessionId ?? null, ids.workflowId ?? null,
      null, input, output, cacheRead, cacheWrite, cost, 20_000 + Math.round(next() * 90_000));
    rows += 1;
  };
  for (let back = 29; back >= 0; back -= 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    // Every fourth day is a rest day, and weekends are light.
    if (back % 4 === 3 && back !== 0) continue;
    const busy = weekend ? 0.3 : 0.6 + next() * 1.4;
    const a = session(0);
    const b = session(1);
    add(day, "claude-code", "claude-opus-5-5", "chat", a?.projectId ?? "alpha", { ...(a ? { sessionId: a.id } : {}) }, 1_800_000 * busy);
    if (next() > 0.4) add(day, "claude-code", "claude-sonnet-5", "chat", b?.projectId ?? "beta", { ...(b ? { sessionId: b.id } : {}) }, 900_000 * busy);
    if (next() > 0.5) add(day, "codex", "gpt-6-luna", "chat", a?.projectId ?? "alpha", { ...(a ? { sessionId: a.id } : {}) }, 700_000 * busy);
    if (next() > 0.55) add(day, "claude-code", "claude-sonnet-5", "builder", b?.projectId ?? "beta", { ...(b ? { sessionId: b.id } : {}) }, 1_200_000 * busy);
    if (next() > 0.45) {
      const w = workflow(back);
      add(day, back % 2 === 0 ? "codex" : "claude-code", back % 2 === 0 ? "gpt-6-luna" : "claude-haiku-4-5", "workflow", w?.projectId ?? null,
        { ...(w ? { workflowId: w.id } : {}) }, 350_000);
    }
    add(day, "claude-code", "claude-haiku-4-5", "recorder", null, {}, 160_000);
    if (!weekend) add(day, "claude-code", "claude-sonnet-5", "brief", null, {}, 90_000);
  }
  return rows;
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { GithubOverview, PrInfo, RunInfo } from "../../../shared/models";
import type { Notifier } from "../../core/notifier";
import { run } from "../../core/exec";
import { mapLimit } from "../../core/util";
import type { ProjectService } from "../git/service";
import { readOrigin } from "../git/status";

const PrRow = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  headRefName: z.string(),
  reviewDecision: z.string().nullable().optional(),
  url: z.string(),
});
const RunRow = z.object({
  workflowDatabaseId: z.number().int().optional(),
  name: z.string().optional().default(""),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  headBranch: z.string().optional().default(""),
  url: z.string(),
});

/** gh prints "" for an undecided review; the UI treats that as no decision. */
export function parsePrs(json: string): PrInfo[] {
  try {
    const rows = z.array(PrRow).parse(JSON.parse(json));
    return rows.map((r) => ({ ...r, reviewDecision: r.reviewDecision ? r.reviewDecision : null }));
  } catch {
    return [];
  }
}

export function parseRuns(json: string): RunInfo[] {
  try {
    const rows = z.array(RunRow).parse(JSON.parse(json));
    return rows.map((r) => ({ ...r, conclusion: r.conclusion ? r.conclusion : null }));
  } catch {
    return [];
  }
}

/** True for github.com origins in https, ssh or scp form. */
export function isGithubOrigin(url: string | null): boolean {
  return url !== null && /(^|[@/])github\.com[:/]/i.test(url);
}

/**
 * "owner/name" of a GitHub origin, for gh's --repo flag. Without it gh starts git to find the repository, and on
 * Windows a console program started by gh (which Office starts with no console) opens a visible window: one flash
 * per project every time the Projects page asks for pull requests and CI.
 */
export function githubRepo(url: string | null): string | null {
  if (!isGithubOrigin(url)) return null;
  const match = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? "");
  return match ? `${match[1]}/${match[2]}` : null;
}

export const PR_FIELDS = "number,title,state,headRefName,reviewDecision,url";
export const RUN_FIELDS = "status,conclusion,name,headBranch,url,workflowDatabaseId";

/** Open PRs and the last CI runs of a repo, through `gh`. Failures come back as an error text. */
export async function fetchOverview(
  repoPath: string,
  origin: string | null,
): Promise<GithubOverview> {
  if (!isGithubOrigin(origin)) return { isGithub: false, prs: [], runs: [] };
  const repo = githubRepo(origin);
  const target = repo ? ["--repo", repo] : [];
  const [prs, runs] = await Promise.all([
    run("gh", ["pr", "list", ...target, "--json", PR_FIELDS], { cwd: repoPath, timeoutMs: 30_000 }),
    run("gh", ["run", "list", ...target, "--limit", "5", "--json", RUN_FIELDS], {
      cwd: repoPath,
      timeoutMs: 30_000,
    }),
  ]);
  const failed = prs.code !== 0 ? prs : runs.code !== 0 ? runs : null;
  return {
    isGithub: true,
    prs: prs.code === 0 ? parsePrs(prs.stdout) : [],
    runs: runs.code === 0 ? parseRuns(runs.stdout) : [],
    ...(failed ? { error: (failed.stderr.trim().split("\n")[0] ?? "") || "gh failed" } : {}),
  };
}

/** CI alerts are useful only for workflows that the repository can still run. */
async function relevantRuns(repoPath: string, runs: RunInfo[], repo: string | null): Promise<RunInfo[]> {
  if (!runs.some((entry) => entry.conclusion === "failure")) return runs;
  // The named repository, not gh's {owner}/{repo} placeholders, which make gh start git to fill them in.
  const api = (path: string, flags: string[]) => run("gh", ["api", `repos/${repo ?? "{owner}/{repo}"}/${path}`, ...flags], {
    cwd: repoPath, timeoutMs: 30_000,
  });
  const [permissions, workflows, files] = await Promise.all([
    api("actions/permissions", ["--jq", ".enabled"]),
    api("actions/workflows?per_page=100", ["--paginate", "--jq", '.workflows[] | select(.state == "active") | [.id, .path] | @tsv']),
    api("contents/.github/workflows", ["--jq", '.[] | select(.type == "file") | .path']),
  ]);
  if (permissions.code === 0 && permissions.stdout.trim() === "false") return [];
  if (workflows.code !== 0 || files.code !== 0) return [];
  const present = new Set(files.stdout.split(/\r?\n/).filter(Boolean));
  const active = new Set(workflows.stdout.split(/\r?\n/).flatMap((line) => {
    const [id, path] = line.split("\t");
    return path && id && present.has(path) ? [Number(id)] : [];
  }));
  return runs.filter((entry) => entry.workflowDatabaseId !== undefined && active.has(entry.workflowDatabaseId));
}

/** Polls GitHub for the projects that live there, and raises ci.failed and pr.review-requested. */
export class GithubService {
  private timer: NodeJS.Timeout | undefined;
  private readonly seen = new Set<string>();

  /** What the last poll found that still waits on the owner, per project. */
  private readonly live = new Map<string, { ci: RunInfo | null; reviews: PrInfo[] }>();

  /** Called when a poll changed what waits on the owner. */
  onChange?: () => void;

  constructor(private readonly deps: { projects: ProjectService; notifier: Notifier }) {}

  /** Failed CI and review requests as of the last poll; a project that is green again is not listed. */
  pendingState(): Array<{ projectId: string; ci: RunInfo | null; reviews: PrInfo[] }> {
    return [...this.live].map(([projectId, v]) => ({ projectId, ...v }));
  }

  async overview(projectId: string): Promise<GithubOverview> {
    const project = this.deps.projects.find(projectId);
    if (!project) return { isGithub: false, prs: [], runs: [] };
    const path = this.deps.projects.absPath(project);
    if (!existsSync(join(path, ".git"))) return { isGithub: false, prs: [], runs: [] };
    return fetchOverview(path, await readOrigin(path));
  }

  /** One pass over every non-archived project with a GitHub origin. */
  async poll(): Promise<void> {
    const projects = this.deps.projects.list().filter((p) => !p.archived && p.isRepo);
    await mapLimit(projects, 2, async (p) => {
      const info = await this.overview(p.id);
      if (!info.isGithub || info.error) {
        if (this.live.delete(p.id)) this.onChange?.();
        return;
      }
      const repo = githubRepo(await readOrigin(this.deps.projects.absPath(p)));
      const [runs, reviews] = await Promise.all([
        relevantRuns(this.deps.projects.absPath(p), info.runs, repo),
        this.notifyReviewRequests(p.id, p.name, repo),
      ]);
      this.notifyFailures(p.id, p.name, runs);
      // The newest finished run decides: red while it failed, gone once a later run passed.
      const latest = runs.find((r) => r.status === "completed") ?? null;
      this.live.set(p.id, { ci: latest?.conclusion === "failure" ? latest : null, reviews });
      this.onChange?.();
    });
  }

  private notifyFailures(projectId: string, name: string, runs: RunInfo[]): void {
    for (const r of runs) {
      if (r.conclusion !== "failure" || this.seen.has(r.url)) continue;
      this.seen.add(r.url);
      this.deps.notifier.notify({
        kind: "ci.failed",
        projectId,
        title: `CI failed in ${name}`,
        body: `${r.name} on ${r.headBranch}`,
        link: { view: "git", params: { project: projectId, tab: "prs" } },
      });
    }
  }

  private async notifyReviewRequests(projectId: string, name: string, repo: string | null): Promise<PrInfo[]> {
    const project = this.deps.projects.find(projectId);
    if (!project) return [];
    const out = await run(
      "gh",
      ["pr", "list", ...(repo ? ["--repo", repo] : []), "--search", "review-requested:@me", "--json", PR_FIELDS],
      {
        cwd: this.deps.projects.absPath(project),
        timeoutMs: 30_000,
      },
    );
    if (out.code !== 0) return this.live.get(projectId)?.reviews ?? [];
    const prs = parsePrs(out.stdout);
    for (const pr of prs) {
      if (this.seen.has(pr.url)) continue;
      this.seen.add(pr.url);
      this.deps.notifier.notify({
        kind: "pr.review-requested",
        projectId,
        title: `Review requested in ${name}: #${pr.number}`,
        body: pr.title,
        link: { view: "git", params: { project: projectId, tab: "prs" } },
      });
    }
    return prs;
  }

  /** Every 5 minutes while the app is open (plan 13, M3.5). */
  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.poll().catch(() => undefined), 5 * 60 * 1000);
    setTimeout(() => void this.poll().catch(() => undefined), 15_000).unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }
}

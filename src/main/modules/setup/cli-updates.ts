import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ToolStatus } from "../../../shared/models";
import { isNewerVersion, parseVersion } from "../../../shared/versions";
import { IpcFailure } from "../../core/ipc";

/** Runs a command and answers with how it ended. Injected, so tests and the look host never start a real npm or CLI. */
export type CommandRunner = (
  cmd: string,
  args: string[],
  opts: { timeoutMs: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

/** The tools Office can update, with the npm package that tells the newest version and the command that updates it. */
export const UPDATABLE: Record<string, { label: string; pkg: string; update: { cmd: string; args: string[] } }> = {
  "claude-code": { label: "Claude Code", pkg: "@anthropic-ai/claude-code", update: { cmd: "claude", args: ["update"] } },
  codex: { label: "Codex", pkg: "@openai/codex", update: { cmd: "npm", args: ["i", "-g", "@openai/codex@latest"] } },
};

const DAY_MS = 24 * 60 * 60 * 1000;

interface Cache {
  at: number;
  latest: Record<string, string>;
}

/**
 * The newest published version of each AI command-line tool, looked up with `npm view` at most once a day and
 * kept in a file, and the update commands. A failed lookup is silent: the tool just shows no update.
 */
export class CliUpdates {
  private cache: Cache | null = null;
  private inflight: Promise<Record<string, string>> | null = null;

  constructor(
    private readonly deps: {
      run: CommandRunner;
      /** The file that remembers the last lookup. */
      file: string;
      now?: () => number;
      /** False when running against test data without fake commands: nothing is looked up or run. */
      enabled?: () => boolean;
    },
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private load(): Cache | null {
    if (this.cache) return this.cache;
    try {
      if (existsSync(this.deps.file)) this.cache = JSON.parse(readFileSync(this.deps.file, "utf8")) as Cache;
    } catch {
      this.cache = null;
    }
    return this.cache;
  }

  /** The newest versions: from the file when it is under a day old, otherwise asked of npm. Never throws. */
  async latest(): Promise<Record<string, string>> {
    if (this.deps.enabled && !this.deps.enabled()) return {};
    const saved = this.load();
    if (saved && this.now() - saved.at < DAY_MS) return saved.latest;
    this.inflight ??= this.lookup().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async lookup(): Promise<Record<string, string>> {
    const latest: Record<string, string> = {};
    await Promise.all(
      Object.entries(UPDATABLE).map(async ([id, tool]) => {
        try {
          const result = await this.deps.run("npm", ["view", tool.pkg, "version"], { timeoutMs: 20_000 });
          const text = result.stdout.trim();
          if (result.code === 0 && parseVersion(text)) latest[id] = text;
        } catch {
          /* a failed lookup shows nothing */
        }
      }),
    );
    // A day passes even when npm said nothing: a failed lookup is not retried at every check.
    this.cache = { at: this.now(), latest: Object.keys(latest).length ? latest : (this.cache?.latest ?? {}) };
    try {
      mkdirSync(dirname(this.deps.file), { recursive: true });
      writeFileSync(this.deps.file, JSON.stringify(this.cache));
    } catch {
      /* the cache file is a convenience */
    }
    return this.cache.latest;
  }

  /** The tools, each with the version a newer release has when there is one. */
  async annotate(tools: ToolStatus[]): Promise<ToolStatus[]> {
    if (!tools.some((tool) => UPDATABLE[tool.id] && tool.installed)) return tools;
    const latest = await this.latest().catch(() => ({}) as Record<string, string>);
    return tools.map((tool) => {
      const newest = latest[tool.id];
      return UPDATABLE[tool.id] && tool.installed && newest && isNewerVersion(tool.version, newest)
        ? { ...tool, updateTo: newest }
        : tool;
    });
  }

  /** Runs the tool's own update command. Throws with a plain reason when it fails. */
  async update(id: string): Promise<void> {
    const tool = UPDATABLE[id];
    if (!tool) throw new IpcFailure("no-update", "Office does not know how to update this tool.");
    if (this.deps.enabled && !this.deps.enabled())
      throw new IpcFailure("no-update", "Updates are off while running against test data.");
    const result = await this.deps.run(tool.update.cmd, tool.update.args, { timeoutMs: 300_000 });
    if (result.code !== 0) {
      const reason = (result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");
      throw new IpcFailure("update-failed", `${tool.label} did not update.${reason ? ` ${reason}` : ""}`);
    }
  }
}

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CliUpdates, type CommandRunner } from "../../src/main/modules/setup/cli-updates";
import type { ToolStatus } from "../../src/shared/models";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(answers: Record<string, string> = { "@anthropic-ai/claude-code": "2.2.0", "@openai/codex": "0.117.0" }, fail = false) {
  const dir = mkdtempSync(join(tmpdir(), "office-cli-updates-"));
  dirs.push(dir);
  const calls: string[] = [];
  const run: CommandRunner = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (fail) return { code: 1, stdout: "", stderr: "network down" };
    if (cmd === "npm" && args[0] === "view") return { code: 0, stdout: `${answers[args[1] ?? ""] ?? ""}\n`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  let at = 1_000_000;
  const updates = new CliUpdates({ run, file: join(dir, "latest.json"), now: () => at });
  return { updates, calls, dir, file: join(dir, "latest.json"), advance: (ms: number) => (at += ms), run };
}

const tool = (id: string, version: string): ToolStatus => ({ id, label: id, installed: true, loggedIn: true, version });

describe("CLI updates", () => {
  it("marks a tool whose published version is newer, and leaves a current one alone", async () => {
    const { updates } = setup();
    const out = await updates.annotate([tool("claude-code", "2.1.999"), tool("codex", "0.117.0"), tool("git", "2.46.0")]);
    expect(out.find((t) => t.id === "claude-code")?.updateTo).toBe("2.2.0");
    expect(out.find((t) => t.id === "codex")?.updateTo).toBeUndefined();
    expect(out.find((t) => t.id === "git")?.updateTo).toBeUndefined();
  });

  it("asks npm at most once a day, and again after a day", async () => {
    const { updates, calls, advance } = setup();
    await updates.latest();
    await updates.latest();
    expect(calls.filter((c) => c.startsWith("npm view"))).toHaveLength(2);
    advance(23 * 3600 * 1000);
    await updates.latest();
    expect(calls.filter((c) => c.startsWith("npm view"))).toHaveLength(2);
    advance(2 * 3600 * 1000);
    await updates.latest();
    expect(calls.filter((c) => c.startsWith("npm view"))).toHaveLength(4);
  });

  it("remembers the answer in its file across restarts", async () => {
    const first = setup();
    await first.updates.latest();
    const again = new CliUpdates({ run: first.run, file: first.file, now: () => 1_000_500 });
    const before = first.calls.length;
    expect((await again.latest())["claude-code"]).toBe("2.2.0");
    expect(first.calls.length).toBe(before);
  });

  it("is silent when the lookup fails", async () => {
    const { updates } = setup({}, true);
    const out = await updates.annotate([tool("claude-code", "2.1.999")]);
    expect(out[0]?.updateTo).toBeUndefined();
  });

  it("runs the update command of each tool and says why when it fails", async () => {
    const ok = setup();
    await ok.updates.update("claude-code");
    await ok.updates.update("codex");
    expect(ok.calls).toContain("claude update");
    expect(ok.calls).toContain("npm i -g @openai/codex@latest");
    const bad = setup({}, true);
    await expect(bad.updates.update("codex")).rejects.toThrow(/Codex did not update. network down/);
    await expect(bad.updates.update("git")).rejects.toThrow(/does not know/);
  });

  it("does nothing when switched off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "office-cli-updates-"));
    dirs.push(dir);
    const calls: string[] = [];
    const updates = new CliUpdates({
      run: async (cmd, args) => (calls.push(`${cmd} ${args.join(" ")}`), { code: 0, stdout: "9.9.9", stderr: "" }),
      file: join(dir, "latest.json"),
      enabled: () => false,
    });
    expect(await updates.annotate([tool("codex", "0.1.0")])).toEqual([tool("codex", "0.1.0")]);
    await expect(updates.update("codex")).rejects.toThrow(/off/);
    expect(calls).toEqual([]);
  });
});

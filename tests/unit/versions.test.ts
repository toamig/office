import { describe, expect, it } from "vitest";
import { isNewerVersion, parseVersion } from "../../src/shared/versions";

describe("version comparison", () => {
  it("reads the numbers out of what a CLI prints", () => {
    expect(parseVersion("2.1.999 (Claude Code)")).toEqual([2, 1, 999]);
    expect(parseVersion("codex-cli 0.117.0")).toEqual([0, 117, 0]);
    expect(parseVersion("v1.2.3-beta.1")).toEqual([1, 2, 3]);
    expect(parseVersion("none")).toBeNull();
  });

  it("compares numerically, not as text", () => {
    expect(isNewerVersion("2.1.999", "2.1.1000")).toBe(true);
    expect(isNewerVersion("0.9.0", "0.10.0")).toBe(true);
    expect(isNewerVersion("1.9.9", "2.0.0")).toBe(true);
    expect(isNewerVersion("2.1.333", "2.1.333")).toBe(false);
    expect(isNewerVersion("2.2.0", "2.1.999")).toBe(false);
  });

  it("is never newer when a side is missing or unreadable", () => {
    expect(isNewerVersion(undefined, "1.0.0")).toBe(false);
    expect(isNewerVersion("1.0.0", undefined)).toBe(false);
    expect(isNewerVersion("1.0.0", "latest")).toBe(false);
    expect(isNewerVersion("unknown", "1.0.0")).toBe(false);
  });
});

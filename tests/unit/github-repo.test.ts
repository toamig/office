import { describe, expect, it } from "vitest";
import { githubRepo } from "../../src/main/modules/github/gh";

describe("the GitHub repository of an origin, for gh --repo", () => {
  it("reads owner and name from https, ssh and scp origins", () => {
    expect(githubRepo("https://github.com/toamig/office.git")).toBe("toamig/office");
    expect(githubRepo("https://github.com/toamig/office/")).toBe("toamig/office");
    expect(githubRepo("git@github.com:toamig/office.git")).toBe("toamig/office");
    expect(githubRepo("ssh://git@github.com/toamig/office")).toBe("toamig/office");
  });
  it("gives nothing for other hosts or no origin", () => {
    expect(githubRepo("https://gitlab.com/a/b.git")).toBeNull();
    expect(githubRepo(null)).toBeNull();
  });
});

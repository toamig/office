// A fake `npm` for tests and the look loop: it answers `npm view <package> version` and accepts a global install.
// It never touches the network or the machine. FAKE_NPM_FAIL=1 makes every call fail.
const args = process.argv.slice(2);
if (process.env["FAKE_NPM_FAIL"] === "1") {
  console.error("npm error network");
  process.exit(1);
}
if (args[0] === "view" && args[2] === "version") {
  const latest = {
    "@anthropic-ai/claude-code": process.env["FAKE_NPM_CLAUDE_LATEST"] ?? "2.2.0",
    "@openai/codex": process.env["FAKE_NPM_CODEX_LATEST"] ?? "0.117.0",
  };
  console.log(latest[args[1]] ?? "1.0.0");
  process.exit(0);
}
if (args[0] === "i" || args[0] === "install") {
  console.log("added 1 package in 1s");
  process.exit(0);
}
console.error(`fake npm: unsupported ${args.join(" ")}`);
process.exit(1);

// A fake `claude` CLI for tests and `npm run dev`. It behaves like the real CLI for the parts
// Office drives: --version, auth status, mcp list, headless `-p` with stream-json output, and an
// interactive mode that runs the user's hooks the way Claude Code does.
//
// Headless behaviour is selected by the prompt text (see `respond`), so tests stay readable.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes(name);
const home = process.env["OFFICE_HOME"] ?? "";

/**
 * Like the real CLI, an interactive or chat process refuses --session-id for a conversation that already
 * exists and --resume for one that does not. Conversations are remembered as files under the fake home.
 */
function checkConversation() {
  if (!home) return;
  const dir = join(home, ".fake-claude-sessions");
  const created = flag("--session-id");
  const resumed = flag("--resume");
  if (created) {
    mkdirSync(dir, { recursive: true });
    if (existsSync(join(dir, created))) {
      process.stderr.write(`Error: Session ID ${created} is already in use.
`);
      process.exit(1);
    }
    writeFileSync(join(dir, created), "");
  } else if (resumed && !existsSync(join(dir, resumed))) {
    process.stderr.write(`No conversation found with session ID: ${resumed}
`);
    process.exit(1);
  }
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

// ---------- simple commands ----------
const versionFile = join(home, ".fake-claude-version");
if (args[0] === "--version") {
  const updated = home && existsSync(versionFile) ? readFileSync(versionFile, "utf8").trim() : "";
  console.log(`${updated || "2.1.999"} (Claude Code)`);
  process.exit(0);
}
if (args[0] === "update") {
  // The fake update installs the version the fake npm calls the newest.
  if (home) writeFileSync(versionFile, process.env["FAKE_NPM_CLAUDE_LATEST"] ?? "2.2.0");
  console.log("Claude Code updated");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = process.env["FAKE_LOGGED_IN"] !== "0";
  console.log(JSON.stringify({ loggedIn, authMethod: "fake" }, null, 2));
  process.exit(loggedIn ? 0 : 1);
}
if (args[0] === "mcp" && args[1] === "list") {
  console.log("Checking MCP server health...\n");
  console.log("notion: npx -y @notionhq/notion-mcp-server - ✔ Connected");
  console.log("other: https://example.invalid/mcp (HTTP) - ! Needs authentication");
  process.exit(0);
}

// ---------- hooks, as Claude Code runs them ----------
function runHooks(event, sessionId, extra = {}) {
  try {
    const settingsPath = join(home, ".claude", "settings.json");
    if (!existsSync(settingsPath)) return;
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    const payload = JSON.stringify({
      session_id: sessionId,
      hook_event_name: event,
      cwd: process.cwd(),
      ...extra,
    });
    for (const group of settings.hooks?.[event] ?? []) {
      for (const hook of group.hooks ?? []) {
        if (hook.type === "command" && hook.command) {
          spawnSync(hook.command, { input: payload, shell: true, stdio: ["pipe", "ignore", "ignore"], timeout: 10000 });
        }
      }
    }
  } catch {
    /* hooks never break the agent */
  }
}

// ---------- headless ----------
const prompt = has("-p") ? args[args.indexOf("-p") + 1] : null;
const sessionId = flag("--session-id") ?? flag("--resume") ?? "00000000-0000-4000-8000-000000000001";

function writeFileAt(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Decides what a headless run does, from the prompt. Returns the final text. */
function respond(text) {
  const plan = /Write the plan to (.+?)\.?$/m.exec(text);
  if (plan) {
    writeFileAt(plan[1], "# Plan\n\n1. Do the thing.\n");
    return `Plan written to ${plan[1]}`;
  }
  if (/Implement the plan/.test(text)) {
    const name = `built-${Date.now()}.txt`;
    writeFileSync(join(process.cwd(), name), "built by the fake builder\n");
    execFileSync("git", ["add", "--", name], { stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "Fake builder change"], { stdio: "ignore" });
    return `Built ${name}`;
  }
  const findings = /Write findings to (.+?)\.?$/m.exec(text);
  if (findings) {
    writeFileAt(findings[1], "No problems found.\n");
    return `Findings written to ${findings[1]}`;
  }
  if (/left undone or waiting/.test(text)) {
    return JSON.stringify({
      items: [
        { text: "Decide the art style", kind: "waiting" },
        { text: "Write the level two script", kind: "todo" },
      ],
    });
  }
  if (/Answer from this vault/.test(text)) {
    return "Alpha is a fixture game, and its notes say so.\n\nSources: Alpha/Overview.md, Alpha/OpenItems.md";
  }
  if (/morning brief/i.test(text)) {
    // The short brief: three plain lines from the facts in the prompt.
    const names = [...text.matchAll(/^### (.+)$/gm)]
      .map((m) => m[1])
      .filter((n) => !/^Needs the owner/.test(n));
    const needs = /### Needs the owner now/.test(text);
    return [
      `- ${names.length > 0 ? `${names[0]} changed: new commits and notes.` : "Nothing changed in your projects."}`,
      `- ${needs ? "Some things need you: open Needs you." : "Nothing needs you."}`,
      `- Worth doing next: ${names.length > 0 ? `review ${names[0]}.` : "pick the next idea."}`,
    ].join("\n");
  }
  if (/SUMMARY_OF_EXPLORATION/.test(text)) {
    return "## Positioning and vision\n\nA fake exploration summary.\n\n## Open items\n- Name the game\n- Draw the sheep";
  }
  if (/FAIL_RUN/.test(text)) throw new Error("the fake agent was told to fail");
  return `FAKE: ${text.slice(0, 60)}`;
}

// ---------- permissions, as Claude Code handles them in a headless run ----------
/** True when a rule such as "Bash(git status:*)" lists the command. */
function listed(command, rules) {
  return rules.some((rule) => {
    const m = /^Bash\((.*?)(:\*)?\)$/.exec(rule);
    return m ? command.startsWith(m[1]) : false;
  });
}

/** Calls a test MCP server configured on the command line. */
async function callTool(toolRef, input) {
  const setup = flag("--mcp-config");
  const config = JSON.parse(setup.startsWith("{") ? setup : readFileSync(setup, "utf8"));
  const [, serverId, name] = toolRef.split("__");
  const server = config.mcpServers[serverId];
  const child = spawn(server.command, server.args, {
    env: { ...process.env, ...(server.env ?? {}) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const waiting = new Map();
  child.on("error", (error) => {
    for (const { reject } of waiting.values()) reject(error);
  });
  child.on("exit", (code) => {
    for (const { reject } of waiting.values()) reject(new Error(`MCP server exited (${code})`));
  });
  lines.on("line", (line) => {
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.resolve(msg);
    waiting.delete(msg.id);
  });
  let next = 1;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "1" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  try {
    const reply = await call("tools/call", { name, arguments: input });
    return JSON.parse(reply.result.content[0].text);
  } finally {
    child.stdin.end();
  }
}

/** NEEDS_PERMISSION: <command> makes the run want to run a shell command. Returns [text, denials]. */
async function needsPermission(text) {
  const command = /NEEDS_PERMISSION: (.+)$/m.exec(text)[1].trim();
  // One argument per rule, up to the next flag (the option is variadic).
  const at = args.indexOf("--allowedTools");
  const rules = [];
  for (let i = at + 1; at >= 0 && i < args.length && !args[i].startsWith("--"); i++) rules.push(args[i]);
  if (listed(command, rules)) return [`Ran ${command}`, []];
  const tool = flag("--permission-prompt-tool");
  if (tool && flag("--permission-prompts") !== "none") {
    const decision = await callTool(tool, { tool_name: "Bash", input: { command }, tool_use_id: "toolu_fake" });
    if (decision.behavior === "allow") return [`Ran ${command} after the owner allowed it`, []];
    return [`Could not run ${command}: ${decision.message}`, []];
  }
  // Nobody can answer: Claude Code refuses and lists the request on the final result.
  return [`Refused ${command}`, [{ tool_name: "Bash", tool_input: { command } }]];
}

// ---------- chat: a long-lived `claude -p --input-format stream-json`, as Claude Code does it ----------
// Each stdin line is a user message; the answer streams out as stream_event partials, the finished assistant
/** What the real program reports on a result line, with small made-up counts, so usage can be tested. */
const usage = () => ({
  total_cost_usd: 0.0123,
  usage: { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 800, cache_creation_input_tokens: 60 },
  modelUsage: { "claude-fake-1": { inputTokens: 1200, outputTokens: 340, cacheReadInputTokens: 800, cacheCreationInputTokens: 60, costUSD: 0.0123 } },
});
const limits = () => ({
  type: "rate_limit_event",
  rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600,
    unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 }, seven_day: { utilization: 0.81, resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400 } } },
});

/** Claude Code's model list in the shape the real program sends it in its initialize reply. */
const FAKE_MODELS = [
  { value: "default", resolvedModel: "claude-opus-5-5[1m]", displayName: "Default (recommended)", description: "Opus 5.5 with 1M context · Best for everyday, complex tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "opus[1m]", resolvedModel: "claude-opus-5-5[1m]", displayName: "Opus (1M context)", description: "Opus 5.5 with 1M context · Best for everyday, complex tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "claude-fable-5-1[1m]", resolvedModel: "claude-fable-5-1", displayName: "Fable", description: "Fable 5.1 · Most capable for your hardest and longest-running tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "sonnet", resolvedModel: "claude-sonnet-5", displayName: "Sonnet", description: "Sonnet 5 · Efficient for routine tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku", description: "Haiku 4.5 · Fastest for quick answers" },
];

const FAKE_QUESTIONS = { questions: [{
  question: "Which layout should the Usage page lead with?", header: "Layout", multiSelect: false,
  options: [
    { label: "One summary bar", description: "Where usage went, split by what used it" },
    { label: "A daily chart", description: "Thirty days of columns, stacked by group" },
    { label: "A table", description: "Every session and workflow with its share" },
  ],
}] };

const LONG_ANSWER = [
  "Here is what I found in the chat view, with the change I suggest.",
  "",
  "The column is capped at a fixed width, so on a wide window most of the screen is empty. Reading text should stay near 72 characters a line, but code, tables and cards can use more.",
  "",
  "```ts",
  ".chat-column {",
  "  max-width: 760px; /* fixed, whatever the pane width */",
  "  margin: 0 auto;",
  "}",
  "```",
  "",
  "| Width of the pane | Column | Code and tables |",
  "|---|---|---|",
  "| up to 1400 px | 760 px | 1100 px |",
  "| 1400 to 1900 px | 880 px | 1100 px |",
  "| above 1900 px | 960 px | 1100 px |",
  "",
  "1. Measure the pane, not the window.",
  "2. Let wide blocks break out of the column.",
  "3. Keep the composer as wide as the column.",
].join("\n");

// message, tool calls and results, and a result line. The text of the message picks what happens:
//   THINK, READ <path>, EDIT, RUN <cmd>, TODO, NEEDS_PERMISSION: <cmd>, SLOW, anything else is echoed.
async function chatLoop() {
  checkConversation();
  const log = process.env["FAKE_ARGS_LOG"];
  if (log) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(log, `${JSON.stringify({ tool: "claude", args })}\n`);
  }
  out({ type: "system", subtype: "init", session_id: sessionId, model: flag("--model") ?? "claude-opus-5-5[1m]" });
  let turn = 0;
  const lines = createInterface({ input: process.stdin });
  const stream = (event) => out({ type: "stream_event", event, session_id: sessionId });
  const say = async (id, text) => {
    for (const chunk of text.match(/.{1,6}/gs) ?? []) {
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } });
      await new Promise((r) => setTimeout(r, 15));
    }
    out({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] }, session_id: sessionId });
  };
  const tool = async (id, name, input, run) => {
    out({ type: "assistant", message: { id, role: "assistant", content: [{ type: "tool_use", id: `toolu_${id}`, name, input }] }, session_id: sessionId });
    const [content, isError] = await run();
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${id}`, content, is_error: isError }] }, session_id: sessionId });
  };
  // A question card the turn is waiting on: the hook request's id, and how to finish the turn once answered.
  let asking = null;
  for await (const raw of lines) {
    if (!raw.trim()) continue;
    const msg = JSON.parse(raw);
    if (msg.type === "control_request" && msg.request?.subtype === "initialize") {
      // The real program answers with its commands and its model list (shape read from Claude Code 2.1.280).
      out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { commands: [], models: FAKE_MODELS } } });
      continue;
    }
    if (msg.type === "control_response") {
      if (asking && msg.response?.request_id === asking.requestId) {
        const done = asking;
        asking = null;
        await done.finish(msg.response.response);
      }
      continue;
    }
    const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [{ type: "text", text: String(msg.message?.content ?? "") }];
    const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const images = blocks.filter((b) => b.type === "image").length;
    const started = Date.now();
    turn += 1;
    const id = `msg_${turn}`;
    stream({ type: "message_start", message: { id, role: "assistant" } });
    if (/THINK/.test(text)) {
      stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Let me think about it." } });
      out({ type: "assistant", message: { id, role: "assistant", content: [{ type: "thinking", thinking: "Let me think about it." }] }, session_id: sessionId });
    }
    const read = /READ (\S+)/.exec(text);
    const run = /RUN (.+)$/m.exec(text);
    const ask = /NEEDS_PERMISSION: (.+)$/m.exec(text);
    if (/SLOW/.test(text)) await new Promise((r) => setTimeout(r, 20000));
    if (read) await tool(`${id}r`, "Read", { file_path: read[1] }, async () => ["line one\nline two", false]);
    if (/EDIT/.test(text)) {
      await tool(`${id}e`, "Edit", { file_path: "notes.txt", old_string: "one", new_string: "two" }, async () => ["The file notes.txt has been updated.", false]);
    }
    if (run) await tool(`${id}b`, "Bash", { command: run[1].trim() }, async () => [`ran: ${run[1].trim()}`, false]);
    if (/TODO/.test(text)) {
      await tool(`${id}t`, "TodoWrite", { todos: [{ content: "Write the test", status: "completed" }, { content: "Run it", status: "in_progress" }, { content: "Ship", status: "pending" }] }, async () => ["Todos updated", false]);
    }
    let answer = `echo: ${text}${images ? ` (${images} image${images > 1 ? "s" : ""})` : ""}`;
    if (/^LONG\b/.test(text)) answer = LONG_ANSWER;
    const plan = /^PLAN\b/.test(text);
    if (/^ASK\b/.test(text) || plan) {
      // AskUserQuestion or ExitPlanMode through Office's PreToolUse hook; the turn ends when Office answers.
      const requestId = `hook_${turn}`;
      const toolName = plan ? "ExitPlanMode" : "AskUserQuestion";
      const input = plan ? { plan: "1. Read the chat view.\n2. Widen the column.\n3. Check it at three widths." } : FAKE_QUESTIONS;
      out({ type: "assistant", message: { id, role: "assistant", content: [{ type: "tool_use", id: `toolu_${id}q`, name: toolName, input }] }, session_id: sessionId });
      out({ type: "control_request", request_id: requestId, request: { subtype: "hook_callback", callback_id: "office-chat-interaction", tool_use_id: `toolu_${id}q`, input: { tool_name: toolName, tool_use_id: `toolu_${id}q`, tool_input: input } } });
      asking = { requestId, finish: async (reply) => {
        const said = `Thanks, noted: ${JSON.stringify(reply ?? {}).slice(0, 200)}`;
        await say(id, said);
        out({ type: "result", subtype: "success", is_error: false, result: said, duration_ms: Date.now() - started, session_id: sessionId, ...usage() });
      } };
      continue;
    }
    if (text === "OFFICE_WORKFLOW") {
      const name = "mcp__office__office_create_workflow";
      const input = { name: "Weekly review", prompt: "Summarize the week", schedule: "0 9 * * 6" };
      await tool(`${id}w`, name, input, async () => {
        const result = await callTool(name, input);
        answer = result.message ?? result.error;
        return [answer, !!result.error];
      });
    }
    if (ask) {
      const command = ask[1].trim();
      let outcome = "";
      await tool(`${id}p`, "Bash", { command }, async () => {
        const [reply] = await needsPermission(`NEEDS_PERMISSION: ${command}`);
        outcome = reply;
        return [reply, /Could not run|Refused/.test(reply)];
      });
      answer = outcome;
    }
    await say(id, answer);
    out(limits());
    out({ type: "result", subtype: "success", is_error: false, result: answer, duration_ms: Date.now() - started, session_id: sessionId, ...usage() });
  }
}

if (flag("--input-format") === "stream-json") {
  await chatLoop();
  process.exit(0);
}

if (prompt !== null) {
  out({ type: "system", subtype: "init", session_id: sessionId, model: flag("--model") ?? "claude-opus-5-5[1m]" });
  try {
    const delay = Number(process.env["FAKE_DELAY_MS"] ?? 0);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    let denials = [];
    let final;
    if (/NEEDS_PERMISSION: /.test(prompt)) [final, denials] = await needsPermission(prompt);
    else final = respond(prompt);
    out({ type: "assistant", message: { content: [{ type: "text", text: final }] } });
    out(limits());
    out({ type: "result", subtype: "success", is_error: false, result: final, session_id: sessionId, permission_denials: denials, ...usage() });
    process.exit(0);
  } catch (err) {
    out({ type: "result", subtype: "error_during_execution", is_error: true, result: String(err.message), session_id: sessionId });
    process.exit(1);
  }
}

// ---------- interactive ----------
// Reads lines as prompts. "ask" makes it raise a Notification (needs you), "quit" ends the session,
// anything else is a turn: UserPromptSubmit, a short reply, Stop.
checkConversation();
const sid = sessionId;
runHooks("SessionStart", sid);
process.stdout.write(`fake-claude ready (${sid})\r\n> `);
const rl = createInterface({ input: process.stdin });
let ending = false;
function end(code) {
  if (ending) return;
  ending = true;
  runHooks("SessionEnd", sid);
  process.exit(code);
}
rl.on("line", (line) => {
  // A bracketed paste (how Office sends multi-line messages) arrives wrapped in ESC [200~ ... ESC [201~.
  const text = line.replace(/\x1b\[20[01]~/g, "").trim();
  if (!text) return;
  if (text === "quit") return end(0);
  if (text === "crash") return end(3);
  if (text === "build") {
    // Acts like a builder: leaves an uncommitted change in the folder it runs in.
    const name = `built-${Date.now()}.txt`;
    writeFileSync(join(process.cwd(), name), "built by the fake builder\n");
    process.stdout.write(`built ${name}\r\n> `);
    return;
  }
  runHooks("UserPromptSubmit", sid, { prompt: text });
  if (text.startsWith("ask")) {
    process.stdout.write("Do you want to proceed? (y/n)\r\n");
    runHooks("Notification", sid, { message: "Claude needs your permission to continue" });
    return;
  }
  process.stdout.write(`echo: ${text}\r\n`);
  runHooks("Stop", sid);
  process.stdout.write("> ");
});
rl.on("close", () => end(0));

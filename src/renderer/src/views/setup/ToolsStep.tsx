import { RefreshCw } from "lucide-react";
import { useState } from "react";
import type { ToolStatus } from "@shared/models";
import { FixButton } from "../../components/Fix";
import { Banner, Button, Group, Skeleton, StatusBadge, notifyError } from "../../ui";
import { modelsLine, providerDot, providerState } from "@shared/catalogue";
import { useCatalogue } from "../../lib/catalogue";
import { office } from "../../lib/ipc";
import { useQuery } from "../../lib/hooks";
import { ToolRunDialog, type ToolRun } from "./ToolRunDialog";
import { ClaudeSignInDialog } from "./ClaudeSignInDialog";

/** What a provider's row says besides its status: the models it offers and the plan windows it reported. */
function ProviderFacts({ id, signedInVia }: { id: string; signedInVia?: string | undefined }) {
  const { catalogue } = useCatalogue();
  const limits = useQuery("usage.limits", undefined, ["usage.changed"]).data;
  const entry = catalogue.find((item) => item.id === id);
  const windows = id === "claude-code" ? limits?.claudeCode ?? [] : [];
  return <div className="ui-muted" data-testid="provider-facts">
    {[signedInVia, entry && providerState(entry) === "ready" ? modelsLine(entry) : undefined,
      ...windows.map((window) => `${window.label} ${Math.round(window.utilization * 100)}%`)].filter(Boolean).join(". ")}
  </div>;
}

/** Which of the tools a first run cannot do without, as a short note next to each row. */
/** The tools that are AI providers; the rest are tools Office uses. */
const AI_PROVIDERS = ["claude-code", "codex"];

const NEEDED: Record<string, string> = {
  git: "Required",
  "claude-code": "One of Claude Code or Codex is required",
  codex: "One of Claude Code or Codex is required",
};

/** The command a tool's Fix line says to run, when Office knows how to run it (the Codex install and update). */
function fixCommand(t: ToolStatus): string | null {
  const found = /npm i -g @openai[/]codex/.exec(t.fix ?? "");
  return t.id === "codex" && found ? found[0] : null;
}

/**
 * Which command-line tools are installed and logged in, with a fix for each problem. Logging in and installing
 * run in a terminal shown right here, so the owner never has to find it; when it ends the tools are checked
 * again. Used by the welcome flow and by Setup.
 */
export function ToolsStep({ staySignedIn = false }: { staySignedIn?: boolean }) {
  const tools = useQuery("setup.detectTools", undefined, ["setup.changed"]);
  const [checking, setChecking] = useState(false);
  const [run, setRun] = useState<ToolRun | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const token = useQuery("setup.claudeTokenStatus", undefined, ["setup.changed"]);
  const saved = token.data?.saved;

  const changeSignIn = async () => {
    setTokenBusy(true);
    try {
      if (saved) await office.invoke("setup.removeClaudeToken");
      else {
        await office.invoke("setup.startClaudeToken");
        setSigningIn(true);
      }
      token.reload();
    } catch (error) {
      notifyError(error, "Could not change Claude Code sign-in", "claude-sign-in");
    } finally {
      setTokenBusy(false);
    }
  };

  const recheck = async (): Promise<void> => {
    setChecking(true);
    try {
      await office.invoke("setup.recheckTools");
    } catch (err) {
      notifyError(err, "Could not check the tools", "tools");
    } finally {
      setChecking(false);
    }
  };

  /** Opens the tool's login, or a command that fixes it, in a dialog of its own. */
  const start = async (kind: "login" | "run", tool: ToolStatus): Promise<void> => {
    try {
      const session = await office.invoke(
        kind === "login" ? "setup.loginSession" : "setup.installSession",
        { id: tool.id },
      );
      setRun({
        session,
        kind,
        toolId: tool.id,
        toolLabel: tool.label,
        again: () => void start(kind, tool),
      });
    } catch (err) {
      notifyError(err, `Could not start ${tool.label}`, "tools");
    }
  };

  const agentReady = (tools.data ?? []).some(
    (t) => (t.id === "claude-code" || t.id === "codex") && t.installed && t.loggedIn !== false,
  );
  /** One row: a provider (with its models and plan windows) or a tool Office uses. */
  const renderRow = (t: ToolStatus) => {
    const quickFix =
      t.installed && t.loggedIn !== false && Boolean(t.problem) && fixCommand(t) !== null;
    return (
      <div key={t.id} className="ui-line" data-testid="tool-row">
        <span className="w-32 font-medium">{AI_PROVIDERS.includes(t.id) && <span className="picker-dot mr-2 inline-block" style={{ background: providerDot(t.id) }} aria-hidden="true" />}{t.label}</span>
        <span className="ui-badges">
          {t.installed ? (
            <StatusBadge status="installed" label={`Installed ${t.version ?? ""}`.trim()} />
          ) : (
            <StatusBadge status="missing" />
          )}
          {t.loggedIn === true && <StatusBadge status="logged-in" />}
          {t.loggedIn === false && <StatusBadge status="not-logged-in" />}
        </span>
        <div className="ui-line-main">
          {NEEDED[t.id] && (t.id === "git" ? !t.installed : !agentReady) && (
            <div className="ui-muted" data-testid="tool-needed">
              {NEEDED[t.id]}
            </div>
          )}
          {AI_PROVIDERS.includes(t.id) && <ProviderFacts id={t.id} signedInVia={t.id === "claude-code" && saved ? "A saved sign-in" : undefined} />}
          {quickFix ? (
            <div className="ui-warn" data-testid="tool-update">
              Update available: your config needs a newer Codex
            </div>
          ) : (
            <>
              {t.problem && <div className="ui-warn">{t.problem}</div>}
              {t.fix && <div className="ui-muted">Fix: {t.fix}</div>}
            </>
          )}
        </div>
        {t.installed && t.loggedIn === false && (
          <Button onClick={() => void start("login", t)} data-testid="tool-login">
            Log in
          </Button>
        )}
        {staySignedIn && t.id === "claude-code" && token.data && (saved || (t.installed && token.data.available)) && (
          <Button disabled={tokenBusy || signingIn} onClick={() => void changeSignIn()}>
            {saved ? "Remove saved sign-in" : "Stay signed in"}
          </Button>
        )}
        {quickFix && (
          <Button
            onClick={() => void start("run", t)}
            title={fixCommand(t) ?? undefined}
            data-testid="tool-run"
          >
            Run
          </Button>
        )}
        {t.installed && t.loggedIn !== false && t.problem && !quickFix && (
          <FixButton
            subject={{
              type: "problem",
              key: `tool:${t.id}`,
              title: `${t.label} has a problem`,
              detail: [t.problem, t.fix ? `Suggested fix: ${t.fix}` : ""]
                .filter(Boolean)
                .join("\n"),
            }}
          />
        )}
        {!t.installed && t.id === "codex" && (
          <Button onClick={() => void start("run", t)} data-testid="tool-install">
            Install (npm i -g @openai/codex)
          </Button>
        )}
      </div>
    );
  };
  return (
    <div data-testid="tools-step">
      <div className="mb-2 flex items-center">
        <span className="flex-1 ui-muted">
          Office drives your own command-line tools with your own logins. It never sees a password.
        </span>
        <Button onClick={() => void recheck()} disabled={checking} data-testid="tools-check">
          <RefreshCw /> {checking ? "Checking..." : "Check again"}
        </Button>
      </div>
      {tools.error && <Banner tone="danger">{tools.error}</Banner>}
      {tools.loading && !tools.data && <Skeleton width={30} />}
      <div data-testid="tools">
        <Group>AI providers</Group>
        {(tools.data ?? []).filter((t) => AI_PROVIDERS.includes(t.id)).map(renderRow)}
        <Group>Tools Office uses</Group>
        {(tools.data ?? []).filter((t) => !AI_PROVIDERS.includes(t.id)).map(renderRow)}
      </div>
      {run && (
        <ToolRunDialog
          run={run}
          onClose={() => {
            setRun(null);
            void recheck();
          }}
        />
      )}
      {signingIn && <ClaudeSignInDialog onClose={() => { setSigningIn(false); token.reload(); }} />}
    </div>
  );
}

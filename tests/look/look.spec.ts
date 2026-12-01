import { test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, repoRoot } from "../web/helpers";

/*
 * The look loop (owner, 2026-11-30): the real interface on test data, photographed at the sizes the owner uses,
 * for Claude to look at while working on the UI. Not a test: it asserts nothing and never runs in the unit suite.
 * Run: npm run look (builds the web version first). Shots land in .look/<size>/.
 * LOOK_ONLY=chat,usage limits the run to some scenes.
 */

const SIZES = [
  { name: "1920", width: 1920, height: 1080 },
  { name: "1366", width: 1366, height: 768 },
];
const only = (process.env["LOOK_ONLY"] ?? "").split(",").filter(Boolean);
const wanted = (scene: string): boolean => only.length === 0 || only.includes(scene);

async function shot(page: Page, size: string, name: string): Promise<void> {
  const dir = join(repoRoot, ".look", size);
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

async function view(page: Page, id: string): Promise<void> {
  await page.getByTestId(`rail-${id}`).click();
  await page.waitForTimeout(600);
}

for (const size of SIZES) {
  test(`look at ${size.name}`, async () => {
    test.setTimeout(240_000);
    const { app, page } = await launch({ world: true, fakeTools: true, env: { FAKE_CODEX_CONFIG_OK: "1" } });
    try {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.getByTestId("topbar").waitFor();
      // The owner works in the dark theme.
      await page.evaluate(() => window.office.invoke("settings.set", { theme: "dark" }));
      // Some history so Home, Sessions and Usage have something to show.
      await page.evaluate(() => window.office.invoke("sessions.start", { projectId: "beta", providerId: "codex", mode: "chat" }));
      await page.evaluate(() => window.office.invoke("sessions.start", { projectId: "alpha", providerId: "claude-code", mode: "chat" }));
      // A month of mixed usage, filed under real sessions and workflows, so the Usage page has something to show.
      const targets = await page.evaluate(async () => {
        const sessions = await window.office.invoke("sessions.list", {});
        const workflows = await window.office.invoke("workflows.list");
        return {
          sessions: sessions.filter((row) => row.projectId).map((row) => ({ id: row.id, projectId: row.projectId as string })).reverse(),
          workflows: workflows.map((flow) => ({ id: flow.id, projectId: null })),
        };
      });
      await app.control("seedUsage", targets);

      if (wanted("home")) { await view(page, "home"); await shot(page, size.name, "home"); }

      if (wanted("chat")) {
        await view(page, "agents");
        await page.getByTestId("session-row").first().click();
        const input = page.getByTestId("composer-input");
        await input.fill("LONG");
        await input.press("Enter");
        await page.getByTestId("chat-assistant").last().waitFor();
        await page.waitForTimeout(2500);
        await shot(page, size.name, "chat-long");
        await input.fill("ASK");
        await input.press("Enter");
        await page.waitForTimeout(2500);
        await shot(page, size.name, "chat-question");
      }

      if (wanted("picker")) {
        await view(page, "agents");
        await page.getByTestId("session-row").first().click();
        await page.getByTestId("chat-model").click().catch(() => undefined);
        await shot(page, size.name, "picker");
        await page.getByRole("menuitem", { name: "More models" }).hover().catch(() => undefined);
        await shot(page, size.name, "picker-more");
        await page.getByRole("menuitem", { name: /^Effort/ }).hover().catch(() => undefined);
        await shot(page, size.name, "picker-effort");
        await page.keyboard.press("Escape");
      }

      if (wanted("explore")) {
        await view(page, "explore");
        await shot(page, size.name, "explore-empty");
        await page.getByTestId("explore-start").click().catch(() => undefined);
        await page.waitForTimeout(1500);
        const box = page.getByTestId("composer-input").last();
        await box.fill("LONG").catch(() => undefined);
        await box.press("Enter").catch(() => undefined);
        await page.waitForTimeout(3000);
        await shot(page, size.name, "explore-chat");
      }

      for (const id of ["projects", "board", "workflows", "usage"]) {
        if (!wanted(id)) continue;
        if (id === "usage") {
          await page.getByTestId("usage-meter").click().catch(() => undefined);
          await shot(page, size.name, "usage-popover");
          await page.getByRole("button", { name: "See all" }).click().catch(() => undefined);
          await page.waitForTimeout(600);
        } else await view(page, id);
        await shot(page, size.name, id);
        if (id === "usage") {
          // The whole page in one picture.
          await page.setViewportSize({ width: size.width, height: 2600 });
          await shot(page, size.name, "usage-full");
          await page.setViewportSize({ width: size.width, height: size.height });
        }
      }

      for (const section of ["general", "folders", "programs", "rules", "notifications", "background", "advanced", "about"]) {
        if (!wanted("setup") && !wanted(`setup-${section}`)) continue;
        await view(page, "setup");
        await page.getByTestId(`setup-section-${section}`).click();
        await page.waitForTimeout(800);
        await shot(page, size.name, `setup-${section}`);
        if (section === "programs") {
          // The update notice for Claude Code (the fake npm calls 2.2.0 the newest), then the update itself.
          await page.getByTestId("tool-update-run").click().catch(() => undefined);
          await page.waitForTimeout(150);
          await shot(page, size.name, "setup-programs-updating");
          await page.waitForTimeout(1500);
          await shot(page, size.name, "setup-programs-updated");
        }
        if (section === "background") {
          // The model picker of a background job.
          await page.getByTestId("setup-section-body-background").getByRole("button", { name: /model|sonnet|opus|haiku|default/i }).first().click().catch(() => undefined);
          await shot(page, size.name, "setup-background-picker");
          await page.keyboard.press("Escape");
        }
      }
    } finally {
      await app.close();
    }
  });
}

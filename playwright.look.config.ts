import { defineConfig } from "@playwright/test";

// The look loop: screenshots of the real interface on test data, for working on the UI (tests/look).
export default defineConfig({
  testDir: "tests/look",
  timeout: 240000,
  use: { actionTimeout: 5000 },
  fullyParallel: true,
  workers: 2,
  reporter: "list",
});

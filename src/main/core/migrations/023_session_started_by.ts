import type { Migration } from "./index";

/** Which chat started a session through the Office tools, so a chat can direct its own team. */
export const migration023: Migration = {
  id: 23,
  name: "session started by",
  sql: `
    ALTER TABLE sessions ADD COLUMN started_by TEXT;
    CREATE INDEX sessions_by_starter ON sessions (started_by);
  `,
};

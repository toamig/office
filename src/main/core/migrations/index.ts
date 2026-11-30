import { migration001 } from "./001_init";
import { migration002 } from "./002_session_capture";
import { migration003 } from "./003_fanout";
import { migration004 } from "./004_task_record";
import { migration005 } from "./005_task_base_branch";
import { migration006 } from "./006_session_mode";
import { migration007 } from "./007_conversation_started";
import { migration008 } from "./008_pending_items";
import { migration009 } from "./009_session_kept";
import { migration010 } from "./010_chat_kinds";
import { migration011 } from "./011_fixes";
import { migration012 } from "./012_autonomy";
import { migration013 } from "./013_recorder";
import { migration014 } from "./014_workflows";
import { migration015 } from "./015_workflow_runs";
import { migration016 } from "./016_workflow_items";
import { migration017 } from "./017_recorder_decisions";
import { migration018 } from "./018_run_titles";
import { migration019 } from "./019_workflow_late";
import { migration020 } from "./020_usage";
import { migration021 } from "./021_session_recaps";
import { migration022 } from "./022_cloud_runs";
import { migration023 } from "./023_session_started_by";

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/** Numbered, append-only. Never edit a migration that has shipped; add a new one. */
export const migrations: Migration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
  migration023,
];

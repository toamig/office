/*
 * Home as pure functions: what is coming up today, whether health is one line or a card, and when a long
 * suggestion folds behind "Show more". The screens only render what these return.
 */

export interface TodayWorkflow {
  id: string;
  name: string;
  enabled: boolean;
  valid: boolean;
  lastFiredAt: string | null;
  nextRun: string | null;
}

export interface TodayCloudRoutine {
  id: string;
  name: string;
  enabled: boolean;
  finished: boolean;
  nextRun: string | null;
}

export interface TodayReminder {
  date: string;
  text: string;
  source?: string | undefined;
  projectName: string;
}

export interface ComingUpItem {
  key: string;
  kind: "workflow" | "cloud" | "reminder";
  name: string;
  /** "ran" for something that already ran today, "due" for something still to come. */
  state: "ran" | "due";
  /** When it happens, or null for a reminder that has a date and no time. */
  at: string | null;
}

const REMINDER_SOURCE = "Office reminder";

const sameDay = (iso: string | null, now: Date): boolean => {
  if (!iso) return false;
  const date = new Date(iso);
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
};

const localDate = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Workflows, cloud runs and reminders for today, in time order: what ran and what is still due. */
export function comingUp(
  now: Date, workflows: readonly TodayWorkflow[], cloud: readonly TodayCloudRoutine[], reminders: readonly TodayReminder[],
): ComingUpItem[] {
  const items: ComingUpItem[] = [];
  for (const workflow of workflows.filter((entry) => entry.enabled && entry.valid)) {
    if (sameDay(workflow.lastFiredAt, now)) items.push({ key: `ran-${workflow.id}`, kind: "workflow", name: workflow.name, state: "ran", at: workflow.lastFiredAt });
    if (sameDay(workflow.nextRun, now)) items.push({ key: `due-${workflow.id}`, kind: "workflow", name: workflow.name, state: "due", at: workflow.nextRun });
  }
  for (const routine of cloud.filter((entry) => entry.enabled && !entry.finished)) {
    if (sameDay(routine.nextRun, now)) items.push({ key: `cloud-${routine.id}`, kind: "cloud", name: routine.name, state: "due", at: routine.nextRun });
  }
  for (const reminder of reminders.filter((entry) => entry.source === REMINDER_SOURCE && entry.date === localDate(now))) {
    items.push({ key: `reminder-${reminder.projectName}-${reminder.text}`, kind: "reminder", name: reminder.text, state: "due", at: null });
  }
  // Timed things in time order; a reminder with no time goes last.
  return items.sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
}

export interface HealthInput {
  outOfSync: number;
  hubAttention: number;
  checksFail: boolean;
  checkProblems: number;
  warnings: number;
  /** Providers that are installed but signed out, by name. */
  signedOut: readonly string[];
}

export interface HealthSummary {
  ok: boolean;
  /** The one line shown when all is well. */
  line: string;
  /** What is wrong, as short sentences, when it is not. */
  problems: string[];
}

/** One line when fine ("All good: brain synced, providers signed in"); the problems when not. */
export function healthSummary(input: HealthInput): HealthSummary {
  const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  const problems = [
    ...(input.outOfSync > 0 ? [`${plural(input.outOfSync, "project is", "projects are")} out of sync`] : []),
    ...(input.hubAttention > 0 ? [`${plural(input.hubAttention, "brain repo needs", "brain repos need")} attention`] : []),
    ...(input.checksFail || input.checkProblems > 0 ? ["The brain checks found problems"] : []),
    ...(input.warnings > 0 ? [plural(input.warnings, "warning", "warnings")] : []),
    ...input.signedOut.map((name) => `${name} is signed out`),
  ];
  return { ok: problems.length === 0, line: "All good: brain synced, providers signed in", problems };
}

/** Whether a suggestion's text is long enough to fold to two lines with "Show more". */
export function needsShowMore(text: string | undefined, width = 90): boolean {
  if (!text) return false;
  const lines = text.split("\n").reduce((all, line) => all + Math.max(1, Math.ceil(line.length / width)), 0);
  return lines > 2;
}

/** Home's date line: "Monday 30 November". */
export function homeDate(now: Date, locale?: string): string {
  return now.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
}

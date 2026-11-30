import { z } from "zod";

/** One model a provider offers: its id, a label, a one-line note and the efforts it supports. */
export const CatalogueModel = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string(),
  efforts: z.array(z.string()),
  /** The provider calls it legacy or previous generation: offered under More models. */
  older: z.boolean().optional(),
  /** The full model id an alias points to now, to recognise the program's default among the aliases. */
  resolved: z.string().optional(),
});
export type CatalogueModel = z.infer<typeof CatalogueModel>;

/** What Office knows about one AI provider: whether it is ready, and the models it offers. */
export const ProviderCatalogue = z.object({
  id: z.string(),
  label: z.string(),
  installed: z.boolean(),
  signedIn: z.boolean(),
  version: z.string().optional(),
  models: z.array(CatalogueModel),
  /** True when the live list could not be read and `models` is the built-in list. */
  fallback: z.boolean(),
  /** The model the program uses when none is chosen. */
  defaultModel: z.string().optional(),
  /** The provider's own cheapest model, for work nobody watches. */
  cheapest: z.string().optional(),
});
export type ProviderCatalogue = z.infer<typeof ProviderCatalogue>;

/** The remembered default for a new chat: provider, model and effort ("" is the program's own default). */
export const ChatDefaults = z.object({
  provider: z.string(),
  model: z.string().default(""),
  effort: z.string().default(""),
});
export type ChatDefaults = z.infer<typeof ChatDefaults>;

/** The names of the providers, taken from here everywhere a provider is named. */
export const PROVIDER_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", fake: "Fake agent" };

/** A provider's name; an id this list does not know is shown as it is. */
export function providerLabel(id: string): string {
  return PROVIDER_NAMES[id] ?? id;
}

/** The built-in cheapest model per provider, used only until a live catalogue says otherwise. */
const STATIC_CHEAPEST: Record<string, string> = { "claude-code": "haiku", fake: "haiku", codex: "gpt-5.4-mini" };

/** The fallback cheapest model of a provider, for the moments before the catalogue has been read. */
export function staticCheapest(providerId: string): string {
  return STATIC_CHEAPEST[providerId] ?? "haiku";
}

/** A provider's own cheapest model out of its list: Claude's Haiku or Codex's mini model. */
export function cheapestModelId(providerId: string, models: ReadonlyArray<{ id: string; label?: string }>): string | undefined {
  const family = providerId === "codex" ? /mini/i : /haiku/i;
  return (models.find((model) => family.test(model.id)) ?? models.find((model) => family.test(model.label ?? ""))
    // Claude's "haiku" alias always works, so a list without Haiku falls back to it, never to the first (often Opus);
    // a Codex list without a mini model keeps its first model, since a made-up mini name would fail the run.
    ?? (providerId === "codex" ? models[0] : undefined))?.id;
}

/** The fixed colour slot of a provider's dot: Claude Code is orange (series 2) and Codex blue (series 1). */
export function providerDot(providerId: string): string {
  return providerId === "codex" ? "var(--series-1)" : providerId === "claude-code" ? "var(--series-2)" : "var(--muted)";
}

/** A provider's ready state, which decides whether its models can be chosen. */
export type ProviderState = "ready" | "not-installed" | "signed-out";

export function providerState(entry: Pick<ProviderCatalogue, "installed" | "signedIn">): ProviderState {
  return !entry.installed ? "not-installed" : entry.signedIn ? "ready" : "signed-out";
}

/** What the picker has chosen: a provider and a model ("" means automatic or the program's default). */
export interface PickerSelection {
  provider: string;
  model: string;
  effort: string;
}

export interface PickerRow {
  id: string;
  label: string;
  note: string;
  selected: boolean;
  /** Shown but not choosable here. */
  disabled: boolean;
  /** Why it is disabled, in one line. */
  reason?: string;
  /** Choosing this row opens a new chat on this model (a locked chat only). */
  newChat?: boolean;
  /** The provider calls it legacy or previous generation: it sits under More models. */
  older?: boolean;
  /** The number key (1 to 9) that picks it, for the current models only. */
  key?: string;
}

export interface PickerGroup {
  id: string;
  label: string;
  state: ProviderState;
  /** The group's state as a word: "Ready", "Signed out", "Not installed". */
  stateLabel: string;
  /** One line for a group that cannot be used: "Sign in to Codex in Setup". */
  hint?: string;
  /** One line when the models come from the built-in list. */
  fallbackNote?: string;
  disabled: boolean;
  models: PickerRow[];
}

export interface PickerOptions {
  /** The provider the chat is fixed to once it has a message; other providers' models are disabled. */
  lockedTo?: string;
  /** Whether a locked chat can open a new chat on another provider's model (the Chat view). */
  canStartNew?: boolean;
  /** The text typed to filter the models. */
  query?: string;
}

const STATE_LABEL: Record<ProviderState, string> = { ready: "Ready", "signed-out": "Signed out", "not-installed": "Not installed" };

/** The group's hint for a provider that cannot be used. */
function hintFor(label: string, state: ProviderState): string | undefined {
  if (state === "not-installed") return `Install ${label} in Setup`;
  if (state === "signed-out") return `Sign in to ${label} in Setup`;
  return undefined;
}

/** The picker's menu as data: one group per provider, with disabled states, the check and the filter applied. */
export function pickerGroups(
  catalogue: readonly ProviderCatalogue[], selection: PickerSelection, options: PickerOptions = {},
): PickerGroup[] {
  const query = options.query?.trim().toLowerCase() ?? "";
  return catalogue.map((entry): PickerGroup => {
    const state = providerState(entry);
    const ready = state === "ready";
    const lockedOut = Boolean(options.lockedTo && options.lockedTo !== entry.id);
    const models = ready ? entry.models.filter((model) =>
      !query || `${model.label} ${model.id} ${model.note}`.toLowerCase().includes(query)).map((model): PickerRow => ({
      id: model.id, label: model.label, note: model.note, ...(model.older ? { older: true } : {}),
      selected: selection.provider === entry.id && (selection.model ? selection.model === model.id : isDefault(entry, model)),
      disabled: lockedOut,
      ...(lockedOut ? { reason: `Start a new chat to use ${entry.label}`, newChat: options.canStartNew === true } : {}),
    })) : [];
    const hint = hintFor(entry.label, state);
    return {
      id: entry.id, label: entry.label, state, stateLabel: STATE_LABEL[state],
      ...(hint ? { hint } : {}),
      ...(ready && entry.fallback ? { fallbackNote: `Could not read the live list. These are ${entry.label}'s usual models.` } : {}),
      disabled: !ready, models,
    };
  }).filter((group) => !query || group.models.length > 0 || group.state !== "ready");
}

/** Whether a model is the one the program uses when none is chosen (its id, or the full id an alias points to). */
function isDefault(entry: ProviderCatalogue, model: CatalogueModel): boolean {
  return Boolean(entry.defaultModel && (model.id === entry.defaultModel || model.resolved === entry.defaultModel));
}

/** The model the selection means: the chosen one, else the provider's default, else nothing. */
export function selectedModel(catalogue: readonly ProviderCatalogue[], selection: PickerSelection): CatalogueModel | undefined {
  const entry = catalogue.find((item) => item.id === selection.provider);
  if (!entry) return undefined;
  if (selection.model) return entry.models.find((model) => model.id === selection.model);
  return entry.models.find((model) => isDefault(entry, model));
}

/** The efforts the segmented row offers: those of the chosen model only. */
export function pickerEfforts(catalogue: readonly ProviderCatalogue[], selection: PickerSelection): string[] {
  return selectedModel(catalogue, selection)?.efforts ?? [];
}

/** "xhigh" as "Extra high", the rest capitalised. */
export function effortLabel(effort: string): string {
  return effort === "xhigh" ? "Extra high" : effort ? `${effort[0]!.toUpperCase()}${effort.slice(1)}` : "";
}

/** The picker button's two parts: the model ("Opus 5.5") and the effort in secondary ink ("High"). */
export function pickerButton(
  catalogue: readonly ProviderCatalogue[], selection: PickerSelection, automatic = "Default",
): { model: string; effort: string } {
  const known = selectedModel(catalogue, selection);
  const model = known?.label ?? (selection.model || automatic);
  const efforts = known?.efforts ?? [];
  return { model, effort: selection.effort && (!known || efforts.includes(selection.effort)) ? effortLabel(selection.effort) : "" };
}

/** Whether a chat may change provider: not once it has a message, since its transcript belongs to one program. */
export function chatProviderLock(sessionProvider: string, hasMessages: boolean): { lockedTo?: string } {
  return hasMessages ? { lockedTo: sessionProvider } : {};
}

/** The one-line check of a typed model id against its provider, or null when the id looks right. */
export function checkModelId(providerId: string, raw: string): string | null {
  const id = raw.trim();
  if (!id) return "Type a model id.";
  if (id.length > 120 || /\s/.test(id)) return "A model id has no spaces.";
  if (providerId === "codex") return /^[a-z0-9][a-z0-9._:-]*$/i.test(id) ? null : "Codex model ids use letters, digits, dots and hyphens.";
  const claude = /^(?:default|best|opusplan|opus|sonnet|haiku|fable)(?:\[1m\])?$|^claude-[a-z0-9.-]+(?:\[1m\])?$/i;
  return claude.test(id) ? null : "Claude model ids are a family name (opus, sonnet, haiku) or start with claude-.";
}

/** Whether a stored default can still be used: its provider is signed in. */
export function usableDefaults(catalogue: readonly ProviderCatalogue[], defaults: ChatDefaults | undefined): ChatDefaults | undefined {
  if (!defaults) return undefined;
  const entry = catalogue.find((item) => item.id === defaults.provider);
  return entry && providerState(entry) === "ready" ? defaults : undefined;
}

/** The provider a new chat starts on: the remembered one when usable, else Claude Code, else the first signed in. */
export function newChatProvider(catalogue: readonly ProviderCatalogue[], defaults: ChatDefaults | undefined): string | undefined {
  const ready = catalogue.filter((entry) => providerState(entry) === "ready");
  return usableDefaults(catalogue, defaults)?.provider ?? ready.find((entry) => entry.id === "claude-code")?.id ?? ready[0]?.id;
}

/** The provider and model that "Automatic" means: the setting's provider when signed in, else the first signed in. */
export function automaticChoice(
  catalogue: readonly ProviderCatalogue[], providerSetting: string, modelSetting = "",
): { provider: string; model: string } | undefined {
  const ready = catalogue.filter((entry) => providerState(entry) === "ready");
  const entry = ready.find((item) => item.id === providerSetting)
    ?? ready.find((item) => item.id === "claude-code") ?? ready[0];
  if (!entry) return undefined;
  return { provider: entry.id, model: modelSetting || entry.cheapest || cheapestModelId(entry.id, entry.models) || staticCheapest(entry.id) };
}

/** "12 models" or why there is no count, for a provider's row in Setup. */
export function modelsLine(entry: Pick<ProviderCatalogue, "installed" | "signedIn" | "models" | "fallback"> | undefined): string {
  if (!entry || !entry.installed) return "Not installed";
  if (!entry.signedIn) return "Sign in to see its models";
  const count = entry.models.length;
  return `${count} ${count === 1 ? "model" : "models"}${entry.fallback ? ", the usual list (the live one could not be read)" : ""}`;
}

/** The menu's models as a selection: choosing a model of another provider resets the effort. */
export function chooseModel(current: PickerSelection, provider: string, model: string): PickerSelection {
  return { provider, model, effort: provider === current.provider && model === current.model ? current.effort : "" };
}

/** The menu as Claude's app lays it out: the current models of each provider, numbered; older ones apart. */
export interface PickerMenu {
  /** One section per provider; its heading is shown only when there is more than one. */
  sections: Array<Omit<PickerGroup, "models"> & { rows: PickerRow[] }>;
  /** Older models, per provider, for the More models submenu. */
  more: Array<{ id: string; label: string; rows: PickerRow[] }>;
  /** Whether section headings are worth showing (more than one provider). */
  headed: boolean;
}

export function pickerMenu(
  catalogue: readonly ProviderCatalogue[], selection: PickerSelection, options: Omit<PickerOptions, "query"> = {},
): PickerMenu {
  const groups = pickerGroups(catalogue, selection, options);
  // A chat tied to one program lists only that program's models, as Claude's own picker does; the other programs
  // appear under More models, as a new chat, only where the view can start one.
  const own = options.lockedTo ? groups.filter((group) => group.id === options.lockedTo) : groups;
  const others = options.lockedTo && options.canStartNew
    ? groups.filter((group) => group.id !== options.lockedTo && group.state === "ready") : [];
  let next = 1;
  const sections = own.map(({ models, ...group }) => ({
    ...group,
    rows: models.filter((row) => !row.older).map((row) => {
      const key = next <= 9 && (!row.disabled || row.newChat) ? String(next++) : undefined;
      return key ? { ...row, key } : row;
    }),
  }));
  const more = [
    ...own.map((group) => ({ id: group.id, label: group.label, rows: group.models.filter((row) => row.older) })),
    ...others.map((group) => ({ id: group.id, label: `New chat with ${group.label}`, rows: group.models.filter((row) => !row.older) })),
  ].filter((group) => group.rows.length > 0);
  return { sections, more, headed: own.length > 1 || others.length > 0 };
}

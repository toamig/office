import type { ChatModel } from "../../../shared/models";
import { cheapestModelId, staticCheapest, type CatalogueModel, type ProviderCatalogue } from "../../../shared/catalogue";
import { BackgroundCache } from "../../core/background-cache";
import type { Detection } from "./types";

/** What the catalogue needs from a provider: a name, whether it is ready, and its chat models. */
export interface CatalogueSource {
  id: string;
  label: string;
  chatKind?: "claude" | "codex";
  detect(): Promise<Detection>;
  chatModels?(cwd: string): Promise<{ models: ChatModel[]; defaultModel?: ChatModel; fallback?: boolean }>;
  /** The built-in models, offered when the live list cannot be read. */
  fallbackChatModels?(): ChatModel[];
}

const CLAUDE_NOTES: Record<string, string> = {
  opus: "Most capable, for hard problems",
  sonnet: "Balanced, for everyday work",
  haiku: "Fastest and cheapest",
  fable: "Newest family, for deep work",
};

/** The one line under a model's name: its own description when the program gave one, else what its family is for. */
export function modelNote(providerId: string, model: ChatModel): string {
  if (model.description) return providerId === "codex" ? model.description.split(/(?<=[.!?])\s/)[0]!.trim() : model.description.trim();
  if (providerId === "codex") return /mini/i.test(model.id) ? "Faster and cheaper" : "Codex model";
  const family = /(opus|sonnet|haiku|fable)/i.exec(model.id)?.[1]?.toLowerCase();
  return family ? CLAUDE_NOTES[family] ?? "" : "";
}

/** A model the provider itself calls legacy or previous generation: the picker keeps it under More models. */
export function isOlderModel(model: Pick<ChatModel, "description">): boolean {
  return /^(?:legacy|previous[- ]generation)\b/i.test(model.description?.trim() ?? "");
}

function toCatalogueModel(providerId: string, model: ChatModel): CatalogueModel {
  return {
    id: model.id, label: model.label, note: modelNote(providerId, model), efforts: model.efforts,
    ...(isOlderModel(model) ? { older: true } : {}),
    ...(model.resolved ? { resolved: model.resolved } : {}),
  };
}

/**
 * One provider's entry. A provider that is not installed or not signed in lists no models (the picker shows a
 * line pointing at Setup instead); one that is ready lists its live models, or the built-in list marked as a
 * fallback when the live read failed or came back empty.
 */
export async function buildProviderCatalogue(provider: CatalogueSource, cwd: string): Promise<ProviderCatalogue> {
  const detection = await provider.detect().catch((): Detection => ({ installed: false, loggedIn: false }));
  const base = {
    id: provider.id, label: provider.label, installed: detection.installed, signedIn: detection.installed && detection.loggedIn,
    ...(detection.version ? { version: detection.version } : {}),
  };
  if (!base.signedIn || !provider.chatModels) return { ...base, models: [], fallback: false };
  const live = await provider.chatModels(cwd).catch(() => ({ models: [] as ChatModel[], defaultModel: undefined, fallback: true }));
  const liveRead = live.models.length > 0 && live.fallback !== true;
  const source = live.models.length > 0 ? live.models : provider.fallbackChatModels?.() ?? [];
  const models = source.map((model) => toCatalogueModel(provider.id, model));
  const cheapest = cheapestModelId(provider.id, models) ?? staticCheapest(provider.id);
  return {
    ...base, models, fallback: !liveRead,
    ...(live.defaultModel ? { defaultModel: live.defaultModel.id } : {}), cheapest,
  };
}

/**
 * Every provider that can chat, with its models, kept the way the providers list is: a read answers at once
 * from the last result and a stale one is worked out again behind it.
 */
export class ModelCatalogue {
  private readonly cache: BackgroundCache<null, ProviderCatalogue[]>;
  private last: ProviderCatalogue[] = [];

  constructor(private readonly deps: {
    providers: () => CatalogueSource[];
    cwd: () => string;
    changed?: () => void;
  }) {
    this.cache = new BackgroundCache(async () => {
      const list = await Promise.all(this.deps.providers().filter((provider) => provider.chatKind)
        .map((provider) => buildProviderCatalogue(provider, this.deps.cwd())));
      this.last = list;
      return list;
    }, { keyOf: () => "all", staleMs: 60_000, onChange: () => this.deps.changed?.() });
  }

  list(): Promise<ProviderCatalogue[]> | ProviderCatalogue[] {
    return this.cache.get(null);
  }

  refresh(): Promise<ProviderCatalogue[]> {
    return this.cache.refresh(null);
  }

  invalidate(): void {
    this.cache.invalidate();
  }

  /** The last catalogue worked out, or nothing before the first read. */
  current(): ProviderCatalogue[] {
    return this.last;
  }

  /** The model a provider uses when none is chosen, from the last catalogue. */
  defaultModel(providerId: string): string | undefined {
    return this.last.find((entry) => entry.id === providerId)?.defaultModel;
  }

  /** A provider's cheapest model: its own pick from the last catalogue, or the built-in one before it exists. */
  cheapestModel(providerId: string): string {
    return this.last.find((entry) => entry.id === providerId)?.cheapest ?? staticCheapest(providerId);
  }
}

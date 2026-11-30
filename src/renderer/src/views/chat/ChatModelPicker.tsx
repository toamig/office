import { chatProviderLock, type PickerSelection } from "@shared/catalogue";
import type { ChatOptions, ChatState, SessionRow } from "@shared/models";
import { useCatalogue } from "../../lib/catalogue";
import { ModelPicker } from "../../ui";

/**
 * The chat's one model picker. A chat belongs to one program: with messages in it, other providers' models are
 * shown but disabled (and open a new chat when the view can start one); in an empty chat any signed-in model can
 * be chosen and the chat moves to that provider.
 */
export function ChatModelPicker({ session, state, working, hasMessages, onOptions, onOtherProvider }: {
  session: SessionRow;
  state: ChatState | null;
  working: boolean;
  hasMessages: boolean;
  onOptions: (options: ChatOptions) => void;
  /** Starts the chat on another provider (a new chat that replaces this one when it is still empty). */
  onOtherProvider?: (next: PickerSelection, replace: boolean) => void;
}) {
  const { catalogue } = useCatalogue();
  const defaultModel = state?.defaultModel?.id;
  const live = catalogue.map((entry) => entry.id === session.provider && defaultModel ? { ...entry, defaultModel } : entry);
  const value: PickerSelection = { provider: session.provider, model: state?.options.model ?? "", effort: state?.options.effort ?? "" };
  const lock = onOtherProvider ? chatProviderLock(session.provider, hasMessages).lockedTo : session.provider;
  return <ModelPicker label="Model" testId="chat-model" catalogue={live} value={value} disabled={!state || working}
    {...(lock ? { lockedTo: lock } : {})}
    {...(onOtherProvider ? { onNewChat: (next: PickerSelection) => onOtherProvider(next, !hasMessages) } : {})}
    onChange={(next) => {
      if (next.provider !== session.provider) return onOtherProvider?.(next, !hasMessages);
      onOptions({ model: next.model, effort: next.effort as ChatOptions["effort"] });
    }} />;
}

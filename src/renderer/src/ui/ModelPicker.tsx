import { Check, ChevronDown } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  checkModelId, chooseModel, effortLabel, pickerButton, pickerEfforts, pickerGroups, providerDot, providerState,
  type PickerGroup, type PickerRow, type PickerSelection, type ProviderCatalogue,
} from "@shared/catalogue";
import { useUi } from "../stores/ui";
import { Popover } from "./Popover";

/** One thing the keyboard can land on: a row of a group, the automatic row, or "Use another model id". */
type Stop =
  | { kind: "automatic" }
  | { kind: "model"; group: PickerGroup; row: PickerRow }
  | { kind: "other" };

/**
 * The one model picker: a quiet button ("Opus 5.5 High") that opens a menu of provider groups, each model with its
 * note, an effort row for the chosen model, and a way to type a model id the catalogue does not know yet.
 * `automatic` adds a first row that leaves the choice to Office (an empty provider and model).
 */
export function ModelPicker({
  value, onChange, catalogue, label, automatic, lockedTo, onNewChat, effort = true, disabled, field, testId, defaultLabel = "Default",
}: {
  value: PickerSelection;
  onChange: (next: PickerSelection) => void;
  catalogue: ProviderCatalogue[];
  /** The name for the control, which the menu and the button announce. */
  label: string;
  /** The first row's text, e.g. "Automatic: cheapest signed-in model"; absent, there is no such row. */
  automatic?: string;
  /** The provider a chat with messages is fixed to; other providers' models are shown but disabled. */
  lockedTo?: string;
  /** Choosing a locked row opens a new chat on that model. */
  onNewChat?: (next: PickerSelection) => void;
  /** Whether the menu offers an effort row. */
  effort?: boolean;
  disabled?: boolean;
  /** Draw the button as a boxed form field, not a quiet text button. */
  field?: boolean;
  testId?: string;
  /** The button's text when no model is chosen and none is known. */
  defaultLabel?: string;
}) {
  const navigate = useUi((state) => state.navigate);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const listId = useId();
  const groups = useMemo(
    () => pickerGroups(catalogue, value, { ...(lockedTo ? { lockedTo } : {}), canStartNew: Boolean(onNewChat), query }),
    [catalogue, value, lockedTo, onNewChat, query],
  );
  const stops: Stop[] = useMemo(() => [
    ...(automatic && !query ? [{ kind: "automatic" } as const] : []),
    ...groups.flatMap((group) => group.models.filter((row) => !row.disabled || row.newChat).map((row) => ({ kind: "model", group, row }) as const)),
    ...(!query && !lockedTo ? [{ kind: "other" } as const] : []),
  ], [groups, automatic, query, lockedTo]);
  const efforts = pickerEfforts(catalogue, value);
  const isAutomatic = value.provider === "" && value.model === "";
  const shown = isAutomatic && automatic ? { model: "Automatic", effort: "" } : pickerButton(catalogue, value, defaultLabel);
  const otherProvider = catalogue.find((entry) => entry.id === value.provider && providerState(entry) === "ready")
    ?? catalogue.find((entry) => providerState(entry) === "ready");
  const problem = typing && typed ? checkModelId(otherProvider?.id ?? "", typed) : null;

  const close = () => { setOpen(false); setQuery(""); setTyping(false); setTyped(""); };
  const pick = (stop: Stop | undefined) => {
    if (!stop) return;
    if (stop.kind === "automatic") { onChange({ provider: "", model: "", effort: "" }); return close(); }
    if (stop.kind === "other") { setTyping(true); return; }
    const next = chooseModel(value, stop.group.id, stop.row.id);
    if (stop.row.newChat && onNewChat) onNewChat(next);
    else if (!stop.row.disabled) onChange(next);
    close();
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((at) => Math.max(0, Math.min(stops.length - 1, at + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter" && !typing) {
      event.preventDefault();
      pick(stops[active]);
    }
  };
  const stopIndex = (group: string, row: string) =>
    stops.findIndex((stop) => stop.kind === "model" && stop.group.id === group && stop.row.id === row);
  const opening = () => {
    if (open) return close();
    setActive(Math.max(0, stops.findIndex((stop) => (stop.kind === "model" && stop.row.selected) || (stop.kind === "automatic" && isAutomatic))));
    setOpen(true);
  };

  return <>
    <button ref={anchor} type="button" className="picker-button" data-field={field || undefined} disabled={disabled}
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} data-testid={testId} onClick={opening}>
      <span>{shown.model}</span>
      {shown.effort && <span className="picker-effort">{shown.effort}</span>}
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    <Popover anchor={anchor} open={open} onClose={close} label={label} width={340} testId="model-picker-menu">
      <input className="picker-filter" autoFocus placeholder="Filter models" aria-label="Filter models" role="combobox"
        aria-expanded="true" aria-controls={listId} value={query} onKeyDown={key}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }} />
      <div id={listId} role="listbox" aria-label={label}>
        {automatic && !query && <div className="picker-group">
          <button type="button" role="option" aria-selected={isAutomatic} className="picker-row"
            data-active={stops[active]?.kind === "automatic"} onMouseEnter={() => setActive(0)} onClick={() => pick({ kind: "automatic" })}>
            <span className="picker-check">{isAutomatic && <Check size={13} />}</span>
            <span className="picker-text"><span>{automatic}</span></span>
          </button>
        </div>}
        {groups.map((group) => <div key={group.id} className="picker-group" role="group" aria-label={group.label}>
          <div className="picker-head">
            <span className="picker-dot" style={{ background: providerDot(group.id) }} aria-hidden="true" />
            <span>{group.label}</span>
            <span className="picker-state">{group.stateLabel}</span>
          </div>
          {group.hint && <button type="button" className="picker-hint" onClick={() => { close(); navigate("setup"); }}>{group.hint}</button>}
          {group.fallbackNote && <span className="picker-hint">{group.fallbackNote}</span>}
          {group.models.map((row) => {
            const at = stopIndex(group.id, row.id);
            return <button key={row.id} type="button" role="option" aria-selected={row.selected}
              aria-disabled={row.disabled && !row.newChat} data-active={at === active} data-disabled={row.disabled || undefined}
              data-new-chat={row.newChat || undefined} disabled={row.disabled && !row.newChat} className="picker-row"
              onMouseEnter={() => at >= 0 && setActive(at)} onClick={() => pick({ kind: "model", group, row })}>
              <span className="picker-check">{row.selected && <Check size={13} />}</span>
              <span className="picker-text">
                <span>{row.label}</span>
                {(row.reason ?? row.note) && <span className="picker-note">{row.reason ?? row.note}</span>}
              </span>
            </button>;
          })}
        </div>)}
        {groups.length === 0 && <span className="picker-hint">No model matches.</span>}
      </div>
      {effort && efforts.length > 0 && !query && <div className="picker-efforts" role="radiogroup" aria-label="Effort">
        <span className="ui-muted">Effort</span>
        <div className="segmented">
          {efforts.map((level) => <button key={level} type="button" role="radio" aria-checked={value.effort === level} className="segmented-option"
            onClick={() => onChange({ ...value, effort: value.effort === level ? "" : level })}>{effortLabel(level)}</button>)}
        </div>
      </div>}
      {!query && !lockedTo && <div className="picker-other">
        <button type="button" className="picker-row" data-active={stops[active]?.kind === "other"}
          onMouseEnter={() => setActive(stops.length - 1)} onClick={() => setTyping(true)}>
          <span className="picker-text"><span>Use another model id…</span></span>
        </button>
        {typing && <>
          <input className="picker-filter" autoFocus aria-label="Model id" placeholder="A model id, for a model newer than this list"
            value={typed} onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !otherProvider || checkModelId(otherProvider.id, typed)) return;
              event.preventDefault();
              onChange(chooseModel(value, otherProvider.id, typed.trim()));
              close();
            }} />
          {problem && <span className="picker-note" role="alert">{problem}</span>}
          {!otherProvider && <span className="picker-note">Sign in to a provider in Setup first.</span>}
        </>}
      </div>}
    </Popover>
  </>;
}

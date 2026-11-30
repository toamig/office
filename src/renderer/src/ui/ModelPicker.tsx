import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  checkModelId, chooseModel, effortLabel, pickerButton, pickerEfforts, pickerMenu, providerDot, providerState,
  type PickerRow, type PickerSelection, type ProviderCatalogue,
} from "@shared/catalogue";
import { useUi } from "../stores/ui";
import { Popover } from "./Popover";

type Sub = "more" | "effort" | null;

/**
 * The one model picker, laid out like Claude's: a quiet button ("Opus 5.5 High"), then a short menu of the current
 * models with their number keys and a check, More models and Effort as rows that open a submenu beside the menu.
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
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<Sub>(null);
  const [subAt, setSubAt] = useState<{ left: number; top: number } | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const data = useMemo(
    () => pickerMenu(catalogue, value, { ...(lockedTo ? { lockedTo } : {}), canStartNew: Boolean(onNewChat) }),
    [catalogue, value, lockedTo, onNewChat],
  );
  const efforts = effort ? pickerEfforts(catalogue, value) : [];
  const isAutomatic = value.provider === "" && value.model === "";
  const shown = isAutomatic && automatic ? { model: "Automatic", effort: "" } : pickerButton(catalogue, value, defaultLabel);
  const typedFor = catalogue.find((entry) => entry.id === value.provider && providerState(entry) === "ready")
    ?? catalogue.find((entry) => providerState(entry) === "ready");
  const problem = typing && typed ? checkModelId(typedFor?.id ?? "", typed) : null;
  const canType = !lockedTo;
  const hasMore = data.more.length > 0 || canType;

  const close = () => { setOpen(false); setSub(null); setTyping(false); setTyped(""); };
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>("[data-current], [role^='menuitem']:not(:disabled)")?.focus();
  }, [open]);

  const choose = (provider: string, item: PickerRow) => {
    const next = chooseModel(value, provider, item.id);
    if (item.newChat && onNewChat) onNewChat(next);
    else if (!item.disabled) onChange(next);
    close();
  };
  const showSub = (which: Sub, target: HTMLElement) => {
    const box = menu.current?.getBoundingClientRect();
    if (box) setSubAt(flyoutPlace(box, target.getBoundingClientRect()));
    setSub(which);
  };
  const items = (): HTMLElement[] => [...(menu.current?.querySelectorAll<HTMLElement>("[role^='menuitem']:not(:disabled)") ?? [])];
  const key = (event: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      list[(at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (/^[1-9]$/.test(event.key) && !typing) {
      const target = menu.current?.querySelector<HTMLElement>(`[data-key="${event.key}"]`);
      if (target) { event.preventDefault(); target.click(); }
    } else if (event.key === "ArrowRight") {
      const target = document.activeElement as HTMLElement | null;
      const which = target?.dataset["sub"] as Sub | undefined;
      if (which && target) { event.preventDefault(); showSub(which, target); }
    } else if (event.key === "ArrowLeft" && sub) {
      event.preventDefault();
      const was = sub;
      setSub(null);
      menu.current?.querySelector<HTMLElement>(`[data-sub="${was}"]`)?.focus();
    }
  };

  const row = (provider: string, item: PickerRow) => (
    <button key={`${provider}:${item.id}`} type="button" role="menuitemradio" aria-checked={item.selected}
      className="menu-row" data-current={item.selected || undefined} data-key={item.key}
      disabled={item.disabled && !item.newChat} title={item.reason ?? item.note}
      onClick={() => choose(provider, item)}>
      <span className="menu-label">{item.label}</span>
      {item.selected ? <Check size={14} className="menu-end" aria-hidden="true" /> : item.key && <span className="menu-key">{item.key}</span>}
    </button>
  );

  const flyout = (children: ReactNode, name: string) => subAt && (
    <div className="menu-flyout" role="menu" aria-label={name} style={subAt}>
      {children}
    </div>
  );

  return <>
    <button ref={anchor} type="button" className="picker-button" data-field={field || undefined} disabled={disabled}
      aria-label={label} aria-haspopup="menu" aria-expanded={open} data-testid={testId}
      onClick={() => (open ? close() : setOpen(true))}>
      <span>{shown.model}</span>
      {shown.effort && <span className="picker-effort">{shown.effort}</span>}
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    <Popover anchor={anchor} open={open} onClose={close} label={label} width={248} testId="model-picker-menu">
      <div ref={menu} role="menu" aria-label={label} className="menu" onKeyDown={key}>
        {automatic && <button type="button" role="menuitemradio" aria-checked={isAutomatic} className="menu-row"
          data-current={isAutomatic || undefined} onMouseEnter={() => setSub(null)}
          onClick={() => { onChange({ provider: "", model: "", effort: "" }); close(); }}>
          <span className="menu-label">{automatic}</span>
          {isAutomatic && <Check size={14} className="menu-end" aria-hidden="true" />}
        </button>}
        {data.sections.map((section, index) => <div key={section.id} role="group" aria-label={section.label}
          className={index > 0 || automatic ? "menu-section" : undefined} onMouseEnter={() => setSub(null)}>
          {data.headed && <div className="menu-heading">
            <span className="picker-dot" style={{ background: providerDot(section.id) }} aria-hidden="true" />
            {section.label}
          </div>}
          {section.hint && <button type="button" role="menuitem" className="menu-row menu-hint"
            onClick={() => { close(); navigate("setup"); }}>{section.hint}</button>}
          {section.fallbackNote && <p className="menu-note">{section.fallbackNote}</p>}
          {section.rows.map((item) => row(section.id, item))}
        </div>)}
        {(hasMore || efforts.length > 0) && <div className="menu-section">
          {hasMore && <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={sub === "more"} className="menu-row"
            data-sub="more" data-open={sub === "more" || undefined} onMouseEnter={(event) => showSub("more", event.currentTarget)}
            onClick={(event) => showSub("more", event.currentTarget)}>
            <span className="menu-label">More models</span>
            <ChevronRight size={14} className="menu-end" aria-hidden="true" />
          </button>}
          {efforts.length > 0 && <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={sub === "effort"} className="menu-row"
            data-sub="effort" data-open={sub === "effort" || undefined} onMouseEnter={(event) => showSub("effort", event.currentTarget)}
            onClick={(event) => showSub("effort", event.currentTarget)}>
            <span className="menu-label">Effort</span>
            <span className="menu-aside">{effortLabel(value.effort) || "Default"}</span>
            <ChevronRight size={14} className="menu-end" aria-hidden="true" />
          </button>}
        </div>}
        {sub === "more" && flyout(<>
          {data.more.map((group, index) => <div key={group.id} role="group" aria-label={group.label} className={index > 0 ? "menu-section" : undefined}>
            {data.headed && <div className="menu-heading">{group.label}</div>}
            {group.rows.map((item) => row(group.id, item))}
          </div>)}
          {canType && <div className={data.more.length > 0 ? "menu-section" : undefined}>
            {!typing
              ? <button type="button" role="menuitem" className="menu-row" onClick={() => setTyping(true)}>
                <span className="menu-label">Use another model id…</span>
              </button>
              : <div className="menu-type">
                <input className="menu-input" autoFocus aria-label="Model id" placeholder="Model id" value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Escape") { setTyping(false); return; }
                    if (event.key !== "Enter" || !typedFor || checkModelId(typedFor.id, typed)) return;
                    event.preventDefault();
                    onChange(chooseModel(value, typedFor.id, typed.trim()));
                    close();
                  }} />
                {problem && <span className="menu-note" role="alert">{problem}</span>}
                {!typedFor && <span className="menu-note">Sign in to a provider in Setup first.</span>}
              </div>}
          </div>}
        </>, "More models")}
        {sub === "effort" && flyout(<>
          {["", ...efforts].map((level) => <button key={level || "default"} type="button" role="menuitemradio"
            aria-checked={value.effort === level} className="menu-row"
            onClick={() => { onChange({ ...value, effort: level }); close(); }}>
            <span className="menu-label">{level ? effortLabel(level) : "Default"}</span>
            {value.effort === level && <Check size={14} className="menu-end" aria-hidden="true" />}
          </button>)}
        </>, "Effort")}
      </div>
    </Popover>
  </>;
}

/** Beside the menu at the row's height: to the right when it fits, else to the left. */
function flyoutPlace(menu: DOMRect, row: DOMRect): { left: number; top: number } {
  const width = 236;
  const right = menu.right + 4;
  const left = right + width <= window.innerWidth - 8 ? right : Math.max(8, menu.left - width - 4);
  return { left, top: Math.max(8, Math.min(row.top - 5, window.innerHeight - 320)) };
}

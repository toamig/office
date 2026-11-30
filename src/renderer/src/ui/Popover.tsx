import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * A panel that opens beside its anchor: in a portal above everything, flipped above the anchor when there is
 * no room below, closed by a click outside, Esc, or a resize. The caller owns `open` and keeps the focus.
 */
export function Popover({ anchor, open, onClose, label, width = 320, align = "start", children, testId }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  label: string;
  width?: number;
  align?: "start" | "end";
  children: ReactNode;
  testId?: string;
}) {
  const panel = useRef<HTMLDivElement | null>(null);
  /** Places the panel beside the anchor; the DOM node is the external system, so no state is involved. */
  const place = (node: HTMLDivElement | null): void => {
    panel.current = node;
    const rect = anchor.current?.getBoundingClientRect();
    if (!node || !rect) return;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const flip = below < 260 && above > below;
    const left = align === "end" ? rect.right - width : rect.left;
    node.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
    node.style.maxHeight = `${Math.max(160, flip ? above : below)}px`;
    node.style.top = flip ? "auto" : `${rect.bottom + 4}px`;
    node.style.bottom = flip ? `${window.innerHeight - rect.top + 4}px` : "auto";
  };
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose();
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", onClose);
    };
  }, [open, anchor, onClose]);
  if (!open) return null;
  return createPortal(
    <div ref={place} role="dialog" aria-label={label} data-testid={testId} className="ui-pop" style={{ width }}>
      {children}
    </div>,
    document.body,
  );
}

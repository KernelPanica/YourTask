import { CaretDown } from "@phosphor-icons/react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./button-menu.css";

const controls = "button:enabled, input:enabled";

/** A non-modal popover: contents may include search and multiple actions per row. */
export function ButtonMenu({
  label,
  title,
  icon,
  active,
  disabled,
  children,
}: {
  label: string;
  title: string;
  icon?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const openAt = useRef<"first" | "last" | null>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const menu = panel.current;
    const button = trigger.current;
    if (!open || !menu || !button) return;
    const position = () => {
      const anchor = button.getBoundingClientRect();
      const roomBelow = window.innerHeight - anchor.bottom - 18;
      const roomAbove = anchor.top - 76;
      const up = roomBelow < 220 && roomAbove > roomBelow;
      menu.dataset.above = String(up);
      menu.style.maxHeight = Math.max(128, up ? roomAbove : roomBelow) + "px";
      const offset = Math.max(12 - anchor.left, Math.min(0, window.innerWidth - 12 - anchor.left - menu.offsetWidth));
      menu.style.left = offset + "px";
    };
    position();
    const focus = openAt.current;
    openAt.current = null;
    const items = menu.querySelectorAll<HTMLElement>(controls);
    const initial = focus ? items[focus === "first" ? 0 : items.length - 1] : null;
    (initial ?? menu).focus({ preventScroll: true });
    function dismiss(event: Event) {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  return (
    <div
      className="button-menu"
      ref={host}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          event.preventDefault();
          close();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const direction = event.key === "ArrowDown" ? 1 : -1;
          event.preventDefault();
          if (!open) {
            openAt.current = direction > 0 ? "first" : "last";
            setOpen(true);
            return;
          }
          const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(controls) ?? []);
          const index = items.indexOf(event.target as HTMLElement);
          const next =
            index < 0 && direction < 0 ? items.length - 1 : (index + direction + items.length) % items.length;
          items[next]?.focus();
        }
      }}
    >
      <button
        type="button"
        className="button-menu__trigger"
        ref={trigger}
        title={title}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        data-active={active || undefined}
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {icon}
        <span>{label}</span>
        <CaretDown aria-hidden size={14} />
      </button>
      {open && (
        <div className="button-menu__panel" role="dialog" id={id} ref={panel} tabIndex={-1} aria-label={title}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

import { mountDialog } from "@yourworkspace/client/interactions";
import { X } from "@phosphor-icons/react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

interface DialogProps {
  children: ReactNode;
  className?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  open: boolean;
  title: string;
}

export function Dialog({ children, className, initialFocus, onClose, open, title }: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open || !dialogRef.current) return;
    return mountDialog(dialogRef.current, {
      initialFocus: initialFocus?.current ?? null,
      requestClose: () => onCloseRef.current(),
    });
  }, [open, initialFocus]);

  if (!open) return null;

  return createPortal(
    <div
      className="ui-dialog__backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        className={className ? `ui-dialog ${className}` : "ui-dialog"}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        <div className="ui-dialog__header">
          <h2 id={titleId}>{title}</h2>
          <button aria-label="Close dialog" className="ui-icon-button" onClick={onClose} type="button">
            <X aria-hidden="true" size={20} />
          </button>
        </div>
        <div className="ui-dialog__body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

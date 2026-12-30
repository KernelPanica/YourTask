import { useEffect, useRef, useState } from "react";
import { Check, LinkSimple } from "@phosphor-icons/react";
import { Dialog, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import "./ticket-facade.css";

export function ticketAddress(key: string, commentId?: string) {
  const url = new URL("/tickets/" + encodeURIComponent(key), window.location.origin);
  if (commentId) {
    url.searchParams.set("tab", "comments");
    url.hash = "comment-" + encodeURIComponent(commentId);
  }
  return url.href;
}

export function ShareTicket({ ticketKey, commentId }: { ticketKey: string; commentId?: string }) {
  const { t, locale } = useI18n();
  const label = commentId ? t("comment.copyLink") : (locale === "ru" ? "Поделиться" : "Share") + " · " + ticketKey;
  const [feedback, setFeedback] = useState<"copied" | "manual" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (feedback === "manual") input.current?.select();
    if (feedback !== "copied") return;
    const timeout = window.setTimeout(() => setFeedback(null), 2500);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ticketAddress(ticketKey, commentId));
      setFeedback("copied");
    } catch {
      setFeedback("manual");
    }
  };
  return (
    <>
      <button
        className="ticket-facade-action"
        aria-label={label}
        title={feedback === "copied" ? t("ticket.linkCopied") : label}
        type="button"
        draggable={false}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          void copy();
        }}
      >
        {feedback === "copied" ? <Check size={16} aria-hidden="true" /> : <LinkSimple size={16} aria-hidden="true" />}
      </button>
      {feedback === "copied" && (
        <span className="vh" role="status">
          {t("ticket.linkCopied")}
        </span>
      )}
      {feedback === "manual" && (
        <Dialog open initialFocus={input} title={label} onClose={() => setFeedback(null)}>
          <Input
            label={t("ticket.copyLinkManually")}
            ref={input}
            readOnly
            value={ticketAddress(ticketKey, commentId)}
            onFocus={(e) => e.currentTarget.select()}
          />
        </Dialog>
      )}
    </>
  );
}

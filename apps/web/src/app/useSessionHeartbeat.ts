import { useEffect, useState } from "react";
import { setSessionExpired } from "../api/client";
import { freezeSessionDrafts, startSessionHeartbeat } from "@yourworkspace/client/session-heartbeat";

const draftSelector = "[data-session-draft],form:not([role=search])";
const editControl = "textarea,[contenteditable=true],input:not([type=hidden]):not([type=search])";
const loginHref = () =>
  "/login?force=1&returnTo=" + encodeURIComponent(location.pathname + location.search + location.hash);

export function useSessionHeartbeat(sessionId: string | undefined) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!sessionId) return;
    setSessionExpired(false);
    let currentDraft: HTMLElement | null = null;
    const dirty = (event: Event) => {
      const control = event.target as HTMLElement;
      const field = control.closest<HTMLElement>(draftSelector);
      if (field && control.matches(editControl)) currentDraft = field;
    };
    document.addEventListener("input", dirty, true);
    const heartbeat = startSessionHeartbeat({
      signInHref: loginHref,
      retainEditor: () => {
        const active = document.activeElement;
        return !!(active?.matches(editControl) && active.closest(draftSelector)) || currentDraft?.isConnected === true;
      },
      onExpire: (keep) => {
        setSessionExpired(true);
        if (keep) freezeSessionDrafts();
        else setExpired(true);
      },
    });
    const revoke = () => heartbeat.expire();
    window.addEventListener("yourtask:session-rejected", revoke);
    return () => {
      heartbeat.stop();
      window.removeEventListener("yourtask:session-rejected", revoke);
      document.removeEventListener("input", dirty, true);
      setSessionExpired(false);
    };
  }, [sessionId]);
  return expired;
}

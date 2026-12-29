/// <reference types="vite/client" />
import { isTaskLoginScreen } from "@yourtask/contracts";
import { safeLoginReturn } from "@yourworkspace/client/return-path";

// An installation can opt in for a new origin. This marker grants no access.
export function firstVisitSsoEnabled() {
  const runtime = document.querySelector<HTMLMetaElement>('meta[name="yourtask-first-sso-origin"]');
  const origin = runtime ? runtime.content : import.meta.env.VITE_YOURTASK_FIRST_SSO_ORIGIN;
  return window.location.protocol === "https:" && origin === window.location.origin;
}

export function firstVisitSignIn(
  signedIn: boolean,
  location: Pick<Location, "pathname" | "search" | "hash">,
): string | null {
  const key = "yourtask.firstVisit";
  try {
    if (localStorage.getItem(key)) return null;
    // Record before navigation. Signing out or declining the first attempt must not start another one.
    localStorage.setItem(key, "seen");
  } catch {
    return null;
  }
  if (signedIn || !isTaskLoginScreen(location.pathname)) return null;
  const target = safeLoginReturn(location.pathname + location.search + location.hash, isTaskLoginScreen);
  return "/api/v1/auth/login" + (target === "/" ? "" : "?returnTo=" + encodeURIComponent(target));
}

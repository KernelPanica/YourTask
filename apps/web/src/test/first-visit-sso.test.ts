import { expect, test, vi } from "vitest";
import { firstVisitSignIn, firstVisitSsoEnabled } from "../app/firstVisitSso";

const ticket = { pathname: "/tickets/AOS-5228", search: "?x=a%2Bb&tab=comments", hash: "#reply" };

test("first visit preserves the spaces index with its query and fragment", () => {
  const login = firstVisitSignIn(false, { pathname: "/spaces", search: "?x=1", hash: "#x" });
  expect(login).toBe("/api/v1/auth/login?returnTo=%2Fspaces%3Fx%3D1%23x");
});

test("first visit goes through normal login once and keeps the full local URL", () => {
  expect(firstVisitSignIn(false, ticket)).toBe(
    "/api/v1/auth/login?returnTo=%2Ftickets%2FAOS-5228%3Fx%3Da%252Bb%26tab%3Dcomments%23reply",
  );
  expect(firstVisitSignIn(false, ticket)).toBeNull();
});

test("signed-in arrival followed by sign-out stays signed out", () => {
  expect(firstVisitSignIn(true, ticket)).toBeNull();
  expect(firstVisitSignIn(false, ticket)).toBeNull();
});

test("the home page starts sign-in without a redundant return parameter", () => {
  expect(firstVisitSignIn(false, { pathname: "/", search: "", hash: "" })).toBe("/api/v1/auth/login");
});

test("unknown routes do not start authentication", () => {
  expect(firstVisitSignIn(false, { ...ticket, pathname: "/api/v1/me" })).toBeNull();
});

test("explicit login, errors and forced reauthentication remain manual", () => {
  expect(firstVisitSignIn(false, { ...ticket, pathname: "/login", search: "?force=1&error=login_expired" })).toBeNull();
  expect(firstVisitSignIn(false, ticket)).toBeNull();
});

test("an unavailable marker store falls back to the normal sign-in screen", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  expect(firstVisitSignIn(false, ticket)).toBeNull();
});

test("other installations do not opt in implicitly", () => {
  expect(firstVisitSsoEnabled()).toBe(false);
});

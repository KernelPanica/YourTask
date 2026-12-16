import { fireEvent, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { meFixture, mockApi, problem, renderApp } from "./utils";

test("external identity login uses organization copy and preserves a deep link", async () => {
  mockApi({
    "GET /api/v1/me": () => problem(401, "unauthenticated"),
    "GET /api/v1/auth/config": () => ({ status: 200, body: { provider: "external" } }),
  });
  renderApp("/login?returnTo=%2Fspaces%2Fteam&error=identity_provider_error", "en");
  expect(await screen.findByRole("link", { name: "Sign in with your organization" })).toHaveAttribute(
    "href",
    "/api/v1/auth/login?returnTo=%2Fspaces%2Fteam",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Your identity provider is unavailable");
  expect(screen.queryByRole("link", { name: "Sign in with YourSpace" })).not.toBeInTheDocument();
});

test.each(["yourspace", "external"])(
  "%s protected deep links retain their query and anchor after sign-in",
  async (provider) => {
    mockApi({
      "GET /api/v1/me": () => problem(401, "unauthenticated"),
      "GET /api/v1/auth/config": () => ({ status: 200, body: { provider } }),
    });
    renderApp("/spaces/team?view=board#ticket-42", "en");
    expect(
      await screen.findByRole("link", {
        name: provider === "yourspace" ? "Sign in with YourSpace" : "Sign in with your organization",
      }),
    ).toHaveAttribute("href", "/api/v1/auth/login?returnTo=%2Fspaces%2Fteam%3Fview%3Dboard%23ticket-42");
  },
);

test("sign-in configuration failure can be retried without losing the destination", async () => {
  let attempts = 0;
  mockApi({
    "GET /api/v1/me": () => problem(401, "unauthenticated"),
    "GET /api/v1/auth/config": () =>
      ++attempts === 1 ? problem(503, "unavailable") : { status: 200, body: { provider: "external" } },
  });
  renderApp("/login?returnTo=%2Fspaces%2Fteam", "en");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "Sign in with your organization" })).toHaveAttribute(
    "href",
    "/api/v1/auth/login?returnTo=%2Fspaces%2Fteam",
  );
});

test.each(["yourspace", "external"])("%s login discards an API or malformed destination", async (provider) => {
  mockApi({
    "GET /api/v1/me": () => problem(401, "unauthenticated"),
    "GET /api/v1/auth/config": () => ({ status: 200, body: { provider } }),
  });
  renderApp("/login?returnTo=" + encodeURIComponent("/tickets/%2e%2e/api/v1/me"), "en");
  expect(
    await screen.findByRole("link", {
      name: provider === "yourspace" ? "Sign in with YourSpace" : "Sign in with your organization",
    }),
  ).toHaveAttribute("href", "/api/v1/auth/login");
});

test("an already authenticated login page returns to its allowed product screen", async () => {
  mockApi({ "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }) });
  renderApp("/login?returnTo=" + encodeURIComponent("/help?section=boards#shortcuts"), "en");
  expect(await screen.findByRole("heading", { name: "Quick guide" })).toBeInTheDocument();
});

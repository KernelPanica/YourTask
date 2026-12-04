import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { mockApi, problem, renderApp } from "./utils";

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

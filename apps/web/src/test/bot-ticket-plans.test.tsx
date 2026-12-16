import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";

const path = "/api/v1/me/bot-ticket-plans/plan-1";
const initial = {
  id: "plan-1",
  revision: "revision-1",
  subject: "local-test-subject",
  client: "ys-ai-telegram",
  kind: "edit",
  ticketKey: "AOS-12",
  expectedVersion: 4,
  diff: [
    { field: "title", before: "Original title", after: "Reviewed title" },
    { field: "description", before: "Original description", after: "<script>alert(1)</script>\n**literal**" },
  ],
  status: "pending",
  expiresAt: "2099-01-01T00:00:00.000Z",
};
function shell() {
  return {
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
  };
}

test("review shows literal diff and only confirms the displayed revision on an explicit click", async () => {
  const calls = mockApi({
    ...shell(),
    [`GET ${path}`]: () => ({ status: 200, body: initial }),
    [`POST ${path}/confirm`]: () => ({ status: 200, body: { ...initial, status: "confirmed" } }),
  });
  renderApp("/integrations/ys-ai/ticket-plans/plan-1", "en");
  await screen.findByText("Reviewed title");
  expect(
    screen.getByText("<script>alert(1)</script>\n**literal**", { normalizer: (text) => text }),
  ).toBeInTheDocument();
  expect(document.querySelector("script")).not.toBeInTheDocument();
  expect(calls.filter((call) => call.method === "POST" && call.path.startsWith(path))).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Confirm these changes" }));
  await screen.findByText("Confirmed. The bot can now apply this plan.");
  const confirmation = calls.find((call) => call.method === "POST" && call.path === `${path}/confirm`);
  expect(confirmation?.path).toBe(`${path}/confirm`);
  expect(JSON.parse(String(confirmation?.init?.body))).toEqual({ revision: "revision-1" });
  expect(confirmation?.init?.headers).toMatchObject({ "x-yourtask-csrf": "csrf-1" });
  expect(screen.queryByRole("button", { name: "Confirm these changes" })).not.toBeInTheDocument();
});

test("expired plans have no confirmation action", async () => {
  const calls = mockApi({
    ...shell(),
    [`GET ${path}`]: () => ({ status: 200, body: { ...initial, expiresAt: "2020-01-01T00:00:00.000Z" } }),
  });
  renderApp("/integrations/ys-ai/ticket-plans/plan-1", "en");
  await screen.findByText("This plan has expired. Ask the bot to prepare a new plan.");
  expect(screen.queryByRole("button", { name: "Confirm these changes" })).not.toBeInTheDocument();
  expect(calls.filter((call) => call.method === "POST" && call.path.startsWith(path))).toHaveLength(0);
});

test("credentials are shown once in memory and can be cleared or revoked", async () => {
  const credentialPath = "/api/v1/me/bot-ticket-credentials";
  const calls = mockApi({
    ...shell(),
    [`POST ${credentialPath}`]: () => ({
      status: 201,
      body: {
        token: "local-test-key",
        scope: "tickets:preview",
        client: "ys-ai-telegram",
        expiresAt: initial.expiresAt,
      },
    }),
    [`DELETE ${credentialPath}`]: () => ({ status: 204 }),
  });
  renderApp("/integrations/ys-ai", "en");
  await userEvent.click(await screen.findByRole("button", { name: "Issue a new key" }));
  expect(await screen.findByRole("textbox", { name: "Personal bot key" })).toHaveValue("local-test-key");
  expect(Object.values(localStorage)).not.toContain("local-test-key");
  await userEvent.click(screen.getByRole("button", { name: "Hide key" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Personal bot key" })).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: "Revoke bot access" }));
  await screen.findByText("Bot access revoked.");
  expect(calls.filter((call) => call.method === "DELETE" && call.path === credentialPath)).toHaveLength(1);
});

test("an unsigned review deep link continues through YourSpace sign-in", async () => {
  mockApi({ "GET /api/v1/me": () => ({ status: 401, body: { code: "unauthenticated" } }) });
  renderApp("/integrations/ys-ai/ticket-plans/plan-1", "en");
  const login = await screen.findByRole("link", { name: "Sign in with YourSpace" });
  expect(login.getAttribute("href")).toContain("returnTo=%2Fintegrations%2Fys-ai%2Fticket-plans%2Fplan-1");
});

test("view-as blocks plan reads and confirmation controls", async () => {
  const calls = mockApi({
    ...shell(),
    "GET /api/v1/me": () => ({
      status: 200,
      body: { ...meFixture("en"), lens: { kind: "person", id: "another-user", name: "Another person", show: false } },
    }),
  });
  renderApp("/integrations/ys-ai/ticket-plans/plan-1", "en");
  await screen.findByText("Leave View as to manage your bot access or confirm changes.");
  expect(calls.some((call) => call.path === path)).toBe(false);
  expect(screen.queryByRole("button", { name: "Confirm these changes" })).not.toBeInTheDocument();
});

import { isTaskLoginScreen } from "@yourtask/contracts";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { safeLoginReturn } from "@yourworkspace/client/return-path";
import { meFixture, mockApi, problem, renderApp } from "./utils";

afterEach(() => vi.restoreAllMocks());

const url = "https://wiki.example.test/documents/android";
const path = "/link-document?" + new URLSearchParams({ url });
const route = "/api/v1/wiki-link-targets";
const search = (q = "") => "GET " + route + "?" + new URLSearchParams({ url, q });
const first = { key: "AOS-1", title: "Собрать игру", typeId: "story", linked: false };
const second = { key: "AOS-3", title: "План теста", typeId: "story", linked: false };
const existing = { ...second, key: "AOS-11", title: "Установить сборку", linked: true };
const list = (...items: (typeof first)[]) => ({
  status: 200,
  body: { document: { id: "android", title: "Установка.md", url }, items },
});
const shared = {
  "GET /api/v1/me": () => ({ status: 200, body: meFixture() }),
  "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [] } }),
};
test("an incoming Wiki address survives sign in, leaves the first visit available and does not change tickets", async () => {
  expect(safeLoginReturn(path, isTaskLoginScreen)).toBe(path);
  const calls = mockApi({ ...shared, [search()]: () => list(first, existing) });
  renderApp(path);
  expect(await screen.findByText("Установка.md")).toBeVisible();
  expect(screen.getByRole("link", { name: "К документу" })).toHaveAttribute("href", url);
  expect(screen.getByRole("checkbox", { name: /AOS-11 .*Уже связана/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  expect(calls.some((c) => c.method === "POST" && (c.path === route || c.path.endsWith("/onboarding/visit")))).toBe(
    false,
  );
});
test("the read view opens a ticket or its actual branch without requesting edit targets", async () => {
  const calls = mockApi({
    ...shared,
    ["GET " + route + "?" + new URLSearchParams({ url, view: "linked" })]: () => ({
      status: 200,
      body: { ...list().body, items: [{ ...existing, space: "team-docs" }], canLink: false },
    }),
  });
  renderApp(path + "&view=linked");
  expect(await screen.findByRole("link", { name: /AOS-11 Установить сборку/ })).toHaveAttribute(
    "href",
    "/tickets/AOS-11",
  );
  expect(screen.getByRole("link", { name: "Ветка в дереве AOS-11" })).toHaveAttribute(
    "href",
    "/spaces/team-docs/tree?root=AOS-11",
  );
  expect(screen.queryByRole("link", { name: "Связать с задачей" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(calls.filter((call) => call.path.startsWith(route))).toHaveLength(1);
});

test("keeps checked tasks while searching and saves only new links on explicit confirmation", async () => {
  const user = userEvent.setup();
  const calls = mockApi({
    ...shared,
    [search()]: () => list(first, existing),
    [search("План")]: () => list(second),
    ["POST " + route]: () => ({ status: 200, body: { keys: [first.key, second.key] } }),
  });
  renderApp(path);
  await user.click(await screen.findByRole("checkbox", { name: /AOS-1 Собрать игру/ }));
  await user.type(screen.getByRole("searchbox"), "План");
  await user.click(await screen.findByRole("checkbox", { name: /AOS-3 План теста/ }));
  await user.click(screen.getByRole("button", { name: /Выбрано/ }));
  expect(screen.getByRole("checkbox", { name: /Собрать игру/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /План теста/ })).toBeChecked();
  expect(calls.filter((c) => c.method === "POST" && c.path === route)).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByRole("link", { name: /AOS-1 Собрать игру/ })).toHaveAttribute("href", "/tickets/AOS-1");
  expect(screen.getByRole("link", { name: /AOS-3 План теста/ })).toHaveAttribute("href", "/tickets/AOS-3");
  const writes = calls.filter((c) => c.method === "POST" && c.path === route);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]?.init?.body))).toEqual({ url, keys: ["AOS-1", "AOS-3"] });
  await user.click(screen.getByRole("link", { name: /AOS-1 Собрать игру/ }));
  await waitFor(() => expect(calls.some((c) => c.path === "/api/v1/tickets/AOS-1")).toBe(true));
  expect(calls.some((c) => c.path.endsWith("/onboarding/visit"))).toBe(false);
});
test("when access changes a denied save can be refreshed without a duplicate submission", async () => {
  let canEdit = true;
  const user = userEvent.setup();
  const calls = mockApi({
    ...shared,
    [search()]: () => (canEdit ? list(first) : list()),
    ["POST " + route]: () => {
      canEdit = false;
      return problem(403, "forbidden");
    },
  });
  renderApp(path);
  await user.click(await screen.findByRole("checkbox", { name: /Собрать игру/ }));
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await screen.findByText(/Доступ к документу или одной/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Обновить список" }));
  await waitFor(() => expect(screen.getByText(/Нет задач, которые/)).toBeVisible());
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(calls.filter((c) => c.method === "POST" && c.path === route)).toHaveLength(1);
});
test.each([
  [502, "integration_unavailable", /YourWiki временно недоступна/],
  [409, "conflict", /Войдите в YourTask/],
  [404, "not_found", /Документ недоступен/],
  [400, "validation_failed", /Откройте документ/],
] as const)("document lookup failure %i does not offer a save or a raw address", async (status, code, text) => {
  mockApi({ ...shared, [search()]: () => problem(status, code) });
  renderApp(path);
  expect(await screen.findByText(text)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "К документу" })).not.toBeInTheDocument();
});

test("a temporary Wiki failure recovers on refresh with the same document address without sign-in or writes", async () => {
  let available = false;
  const user = userEvent.setup();
  const calls = mockApi({
    ...shared,
    [search()]: () => (available ? list(first) : problem(502, "integration_unavailable")),
  });
  renderApp(path);
  expect(await screen.findByText(/YourWiki временно недоступна/)).toBeVisible();
  expect(screen.queryByText(/Войдите в YourTask/)).not.toBeInTheDocument();
  available = true;
  await user.click(screen.getByRole("button", { name: "Обновить список" }));
  expect(await screen.findByRole("checkbox", { name: /AOS-1 Собрать игру/ })).toBeVisible();
  expect(screen.getByRole("link", { name: "К документу" })).toHaveAttribute("href", url);
  expect(calls.some((call) => call.method === "POST" && call.path === route)).toBe(false);
});

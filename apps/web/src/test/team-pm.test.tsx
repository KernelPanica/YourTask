import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";

function setup(path: string, pmId = "u1") {
  const team = { id: "t1", name: "Workshop", key: "workshop", pm: { id: pmId, name: "Anna" }, members: [] };
  const person = {
    ...meFixture("en").user,
    teams: [team],
    managedTeams: [team, { id: "t2", name: "Art" }],
    guilds: [],
  };
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en") }),
    "GET /api/v1/people": () => ({ status: 200, body: { items: [person] } }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/feature-teams/t1": () => ({ status: 200, body: team }),
    "PATCH /api/v1/feature-teams/t1": () => ({ status: 200, body: team }),
  });
  renderApp(path, "en");
  return calls;
}

test("team PM saves only roster and name", async () => {
  const calls = setup("/teams/t1");
  const save = await screen.findByRole("button", { name: "Save" });
  expect(screen.getByDisplayValue("workshop", { exact: true })).toBeDisabled();
  expect(screen.getByLabelText("PM")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  fireEvent.change(screen.getByDisplayValue("Workshop"), { target: { value: "New team" } });
  fireEvent.click(save);
  await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
  expect(JSON.parse(String(calls.find((c) => c.method === "PATCH")?.init?.body))).toEqual({
    name: "New team",
    memberIds: [],
  });
});

test("other team stays read-only", async () => {
  setup("/teams/t1", "u2");
  expect(await screen.findByDisplayValue("Workshop")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("people show PM-only teams and deduplicate memberships", async () => {
  setup("/people");
  expect(await screen.findByRole("cell", { name: "Workshop (PM), Art (PM)" })).toBeInTheDocument();
});

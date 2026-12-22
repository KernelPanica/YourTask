import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";

test("directory previews the selected permitted record and filters members and managed teams", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const group = { id: "team-one", name: "First team" };
  const base = {
    email: null,
    locale: "en",
    role: "member",
    wipLimit: null,
    linked: true,
    deactivated: false,
    deactivatedAt: null,
    guilds: [],
    catalog: null,
  };
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en", "member") }),
    "GET /api/v1/people": () => ({
      status: 200,
      body: {
        items: [
          { ...base, id: "a", name: "Alpha", teams: [group] },
          { ...base, id: "b", name: "Beta", teams: [], managedTeams: [group] },
          { ...base, id: "c", name: "Gamma", teams: [] },
        ],
      },
    }),
  });
  renderApp("/people");
  const beta = await screen.findByRole("link", { name: "Beta" });
  await userEvent.click(beta);
  const panel = document.querySelector(".studio-people-directory__profile") as HTMLElement;
  expect(within(panel).getByRole("heading", { name: "Beta" })).toBeInTheDocument();
  expect(within(panel).getByRole("link", { name: "Open profile" })).toHaveAttribute("href", "/people/b");
  fireEvent.change(screen.getByRole("combobox", { name: /teams/i }), { target: { value: "team-one" } });
  expect(screen.getByRole("link", { name: "Alpha" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Beta" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Gamma" })).not.toBeInTheDocument();
  vi.unstubAllGlobals();
});

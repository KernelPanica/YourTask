import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { starterRights } from "@yourtask/contracts";
import { Grants, ProfilePage } from "../features/access/AccessPage";
import { I18nProvider } from "../i18n";

const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.clear()));
function fixture(lens = false, editor = false, global = false) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  let items: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input),
      method = init?.method ?? "GET";
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === "/api/v1/me")
      return Response.json({
        user: { role: "superadmin" },
        session: { mfa: true },
        lens: lens ? { kind: "profile", id: "profile-member" } : null,
        csrfToken: "csrf",
      });
    if (path === "/api/v1/access/profiles")
      return Response.json({
        items: [
          {
            id: "profile-superadmin",
            name: "Superadmin",
            rights: starterRights("superadmin"),
            system: true,
            grants: 1,
          },
          { id: "profile-member", name: "Member", rights: starterRights("member"), system: true, grants: 0 },
          { id: "profile-observer", name: "Observer", rights: starterRights("observer"), system: true, grants: 0 },
        ],
      });
    if (path === "/api/v1/spaces")
      return Response.json({
        items: [
          { id: "space", name: "Workshop" },
          { id: "other", name: "Other" },
        ],
      });
    if (path === "/api/v1/access/grants?spaceId=space")
      return Response.json({ items, assignableProfileIds: ["profile-member"] });
    if (path === "/api/v1/access/grants" && method === "POST") {
      const grant = {
        id: "grant",
        subject: { kind: "everyone", id: null },
        place: { spaceId: "space", spaceName: "Workshop" },
        profileName: "Member",
      };
      items = [grant];
      return Response.json(grant, { status: 201 });
    }
    if (path === "/api/v1/access/grants/grant" && method === "DELETE") {
      items = [];
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <MemoryRouter initialEntries={["/access/profiles/profile-member"]}>
          {editor ? (
            <Routes>
              <Route path="/access/profiles/:id" element={<ProfilePage />} />
            </Routes>
          ) : (
            <Grants {...(global ? {} : { spaceId: "space" })} />
          )}
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  return calls;
}

test("space grants fix the space, omit reserved profile, create and revoke", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const button = await screen.findByRole("button", { name: /^Grant$/ });
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.queryByRole("option", { name: "Superadmin" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Space")).not.toBeInTheDocument();
  expect(screen.getByText("Space:")).toHaveTextContent("Space:");
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "everyone" } });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Grant these permissions to everyone"));
  expect(screen.queryByRole("option", { name: "All spaces" })).not.toBeInTheDocument();
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      calls.some(
        (call) => call.method === "POST" && (call.body as { place: { spaceId: string } }).place.spaceId === "space",
      ),
    ).toBe(true),
  );
  const search = screen.getByRole("searchbox", { name: "Search grants" });
  fireEvent.change(search, { target: { value: "missing recipient" } });
  expect(screen.getByText("No matching grants")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Take .* back from/ })).not.toBeInTheDocument();
  fireEvent.change(search, { target: { value: "workshop" } });
  fireEvent.click(await screen.findByRole("button", { name: /Take .* back from/ }));
  await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
});

test("lens hides the unusable grants form", async () => {
  const calls = fixture(true);
  await screen.findByText("Leave View as to manage grants.");
  expect(screen.queryByRole("button", { name: "Grant" })).not.toBeInTheDocument();
  expect(calls.some((call) => call.path.includes("access/grants"))).toBe(false);
});

test("lens disables profile name, matrix, Save and Copy without writes", async () => {
  const calls = fixture(true, true);
  const copy = await screen.findByRole("button", { name: /Copy/ });
  expect(copy).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getByLabelText("Profile name")).toBeDisabled();
  screen.getAllByRole("checkbox").forEach((input) => expect(input).toBeDisabled());
  fireEvent.click(copy);
  fireEvent.submit(screen.getByRole("button", { name: "Save" }).closest("form")!);
  expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
});

test("global grants require explicit scope and everyone confirmation", async () => {
  const calls = fixture(false, false, true);
  expect(await screen.findByRole("searchbox", { name: "Search grants" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Grant$/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Grant rights" }));
  const button = await screen.findByRole("button", { name: /^Grant$/ });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Who"), { target: { value: "everyone" } });
  fireEvent.click(screen.getByLabelText("Grant these permissions to everyone"));
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "all" } });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      calls.some(
        (call) => call.method === "POST" && (call.body as { place: { spaceId: null } }).place.spaceId === null,
      ),
    ).toBe(true),
  );
});

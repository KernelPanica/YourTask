import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { type AccessProfile, starterRights } from "@yourtask/contracts";
import { AccessPage, Grants, ProfilePage } from "../features/access/AccessPage";
import { SpacePage } from "../features/spaces/SpacePage";
import { I18nProvider } from "../i18n";

const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.clear()));
function fixture(
  _legacy = false,
  editor = false,
  global = false,
  pm = false,
  allowedIds: string[] | null = ["profile-member"],
  spacePage = false,
  accessPage = false,
  extraProfiles: AccessProfile[] = [],
) {
  void _legacy;
  const calls: { path: string; method: string; body: unknown }[] = [];
  let items: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input),
      method = init?.method ?? "GET";
    calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === "/api/v1/me")
      return Response.json({
        user: { role: pm ? "member" : "superadmin" },
        session: { mfa: true },
        csrfToken: "csrf",
      });
    if (path === "/api/v1/spaces/workshop")
      return Response.json({ id: "space", slug: "workshop", name: "Workshop", rights: [], canDelegate: pm });
    if (path === "/api/v1/access/roles?spaceId=space")
      return Response.json({ spaceId: "space", canDesign: false, roles: [], people: [] });
    if (path === "/api/v1/people")
      return Response.json({
        items: [
          { id: "colleague", name: "Active colleague", deactivated: false },
          { id: "inactive", name: "Inactive colleague", deactivated: true },
        ],
      });
    if (path === "/api/v1/access/profiles")
      return Response.json({
        items: [
          ...extraProfiles,
          {
            id: "reserved-renamed",
            baseRank: 90,
            key: "superadmin",
            name: "Superadmin",
            rights: starterRights("superadmin"),
            system: true,
            grants: 1,
          },
          {
            id: "profile-member",
            key: "member",
            name: "Member",
            rights: starterRights("member"),
            system: true,
            grants: 0,
          },
          { id: "profile-observer", name: "Observer", rights: starterRights("observer"), system: true, grants: 0 },
        ],
      });
    if (path === "/api/v1/spaces")
      return Response.json({
        items: [
          { id: "space", name: "Workshop", canDelegate: pm },
          { id: "other", name: "Other" },
        ],
      });
    if (path === "/api/v1/access/grants?spaceId=space")
      return Response.json({
        items,
        ...(allowedIds === null ? {} : { assignableProfileIds: allowedIds }),
        ...(pm ? { pmLimited: true } : {}),
      });
    if (path === "/api/v1/access/grants" && method === "POST") {
      const grant = {
        id: "grant",
        subject: pm ? { kind: "person", id: "colleague", name: "Active colleague" } : { kind: "everyone", id: null },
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
        <MemoryRouter
          initialEntries={[spacePage ? "/spaces/workshop?tab=settings" : "/access/profiles/profile-member"]}
        >
          {accessPage ? (
            <AccessPage />
          ) : spacePage ? (
            <Routes>
              <Route path="/spaces/:slug" element={<SpacePage />} />
            </Routes>
          ) : editor ? (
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

test("PM manages personal space grants through space settings without global admin", async () => {
  const calls = fixture(false, false, false, true, ["profile-member"], true);
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const button = await screen.findByRole("button", { name: /^Grant$/ });
  await screen.findByRole("option", { name: "Active colleague" });
  await screen.findByRole("option", { name: "Member" });
  expect(button).toBeDisabled();
  expect(screen.getByLabelText("Who")).toHaveValue("person");
  expect(screen.queryByRole("option", { name: "Everyone" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Inactive colleague" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Observer" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "Superadmin" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Scope")).not.toBeInTheDocument();
  expect(screen.queryByText("Branch and field restrictions")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Exactly whom"), { target: { value: "colleague" } });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      subject: { kind: "person", id: "colleague" },
      place: { spaceId: "space", branchKey: null, fieldKey: null, fieldValue: null },
      profileId: "profile-member",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: /Take .* back from/ }));
  await waitFor(() => expect(calls.some((call) => call.method === "DELETE")).toBe(true));
});

test.each([[], null])("PM cannot submit without a server approved profile list: %j", async (allowedIds) => {
  const calls = fixture(false, false, false, true, allowedIds);
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const button = await screen.findByRole("button", { name: /^Grant$/ });
  await screen.findByRole("option", { name: "Active colleague" });
  fireEvent.change(screen.getByLabelText("Exactly whom"), { target: { value: "colleague" } });
  expect(button).toBeDisabled();
  fireEvent.submit(button.closest("form")!);
  expect(calls.some((call) => call.method === "POST")).toBe(false);
});

test("PM access page requests only delegated role directory", async () => {
  const calls = fixture(false, false, false, true, undefined, false, true);
  expect(await screen.findByText("No matching people")).toBeInTheDocument();
  expect(screen.getByLabelText("Space")).toHaveValue("space");
  expect(screen.queryByRole("option", { name: "Other" })).toBeNull();
  expect(screen.queryByRole("tab", { name: "Advanced assignments" })).toBeNull();
  expect(calls.some((c) => c.path === "/api/v1/access/grants")).toBe(false);
});

test("grant preview follows the selected PM profile before submitting", async () => {
  const calls = fixture(false, false, false, true, ["profile-member", "profile-observer"]);
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const preview = await screen.findByRole("region", { name: "Profile permissions" });
  expect(preview).toHaveTextContent("Throughout the selected scope");
  expect(preview).toHaveTextContent("Attach files");
  expect(preview).toHaveTextContent("Change status");
  fireEvent.change(screen.getByLabelText("Profile"), { target: { value: "profile-observer" } });
  expect(preview).toHaveTextContent("View");
  expect(preview).not.toHaveTextContent("Attach files");
  expect(calls.every((call) => call.method === "GET")).toBe(true);
});

test("management roles with arbitrary IDs disable dynamic heads but working roles permit them", async () => {
  fixture(false, false, false, false, null, false, false, [
    {
      id: "arbitrary-lead",
      key: "custom_lead",
      name: "Custom lead",
      rights: starterRights("guild_lead"),
      system: false,
      grants: 0,
    },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const profile = await screen.findByLabelText("Profile");
  const who = screen.getByLabelText("Who");
  fireEvent.change(who, { target: { value: "team_pm" } });
  const button = screen.getByRole("button", { name: /^Grant$/ });
  expect(button).toBeEnabled();
  fireEvent.change(profile, { target: { value: "arbitrary-lead" } });
  expect(button).toBeDisabled();
  expect(who.querySelector('option[value="team_pm"]')).toBeDisabled();
  expect(who.querySelector('option[value="guild_lead"]')).toBeDisabled();
  fireEvent.change(who, { target: { value: "person" } });
  fireEvent.change(screen.getByLabelText("Exactly whom"), { target: { value: "colleague" } });
  expect(button).toBeEnabled();
});

test("capabilities constrain custom space and application administrator scopes", async () => {
  const calls = fixture(false, false, true, false, null, false, false, [
    {
      id: "custom-space-owner",
      key: "owner",
      name: "Owner",
      rights: starterRights("space_admin"),
      system: false,
      grants: 0,
    },
    {
      id: "custom-application-admin",
      key: "application_owner",
      name: "Application owner",
      rights: starterRights("administrator"),
      system: false,
      grants: 0,
    },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Grant rights" }));
  const profile = await screen.findByLabelText("Profile");
  const button = screen.getByRole("button", { name: /^Grant$/ });
  await screen.findByRole("option", { name: "Active colleague" });
  fireEvent.change(profile, { target: { value: "custom-space-owner" } });
  fireEvent.change(screen.getByLabelText("Exactly whom"), { target: { value: "colleague" } });
  expect(button).toBeDisabled();
  await screen.findByRole("option", { name: "Workshop" });
  fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "space" } });
  expect(button).toBeEnabled();
  fireEvent.change(profile, { target: { value: "custom-application-admin" } });
  expect(button).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "all" } });
  expect(button).toBeEnabled();
  expect(screen.getByLabelText("Who").querySelector('option[value="everyone"]')).toBeDisabled();
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && (call.body as { profileId: string }).profileId === "custom-application-admin",
      ),
    ).toBe(true),
  );
});

test("access workspace has one navigation row with administrator tools and no duplicate page heading", async () => {
  fixture(false, false, false, false, undefined, false, true);
  expect(await screen.findByRole("tab", { name: "Roles and hierarchy" })).toBeVisible();
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Advanced assignments" }));
  expect(await screen.findByRole("button", { name: "Grant rights" })).toBeVisible();
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
});

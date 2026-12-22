import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { I18nProvider } from "../i18n";
import type { ScopedRole, DirectoryRole } from "@yourtask/contracts";
import { roleLabel } from "../features/access/labels";
import { RolesWorkspace } from "../features/access/RolesWorkspace";

const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.clear()));
function fixture(
  fail = false,
  admin = false,
  eligible = true,
  multiple = false,
  personAdmin = false,
  scoped: ScopedRole[] = [],
  scopedOnly = false,
) {
  let roleIds = scopedOnly ? [] : personAdmin ? ["administrator"] : ["reader"];
  const calls: unknown[] = [];
  const role = (id: string, name: string) => ({
    id,
    key: id,
    name,
    rank: 10,
    canAssign: true,
    canEdit: false,
    canDelete: false,
    custom: false,
    system: true,
    count: 1,
    rights: { view: ["all"] },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/v1/me")
      return Response.json({ user: { role: "superadmin" }, csrfToken: "csrf", session: { mfa: true } });
    if (path === "/api/v1/spaces")
      return Response.json({
        items: [
          { id: "s", name: "Synthetic space" },
          { id: "s2", name: "Second synthetic space" },
        ],
      });
    if (path.startsWith("/api/v1/access/roles/eligible?userId="))
      return Response.json({
        items: ["s", "s2"].map((spaceId) => ({
          spaceId,
          roleIds,
          inheritedIds: ["inherited"],
          assignableIds: ["reader", "member", "inherited"],
        })),
      });
    if (path.startsWith("/api/v1/access/explain?"))
      return Response.json(
        roleIds.includes("member")
          ? { allowed: true, level: "full", grants: [], reasons: [], roleNames: ["Member"], suggestRole: false }
          : { allowed: false, level: "full", grants: [], roleNames: [], reasons: ["noGrant"], suggestRole: true },
      );
    if (path.startsWith("/api/v1/access/roles?spaceId="))
      return Response.json({
        spaceId: path.endsWith("=s2") ? "s2" : "s",
        canDesign: true,
        canAssignAdmin: admin,
        roles: [
          role("reader", "Reader"),
          ...(personAdmin ? [role("administrator", "Administrator")] : []),
          { ...role("member", "Member"), rights: { view: ["all"], status: ["all"] } },
          role("inherited", "Inherited"),
          { ...role("scoped", "Scoped legacy"), rights: { view: ["self"] } },
          {
            ...role("qa", "QA"),
            custom: true,
            system: false,
            canEdit: true,
            rights: { view: ["all"], attach: ["all"] },
          },
        ],
        people: [
          {
            id: "p",
            name: "Synthetic Person",
            login: "synthetic",
            active: true,
            canManage: true,
            canAssignAdministrator: eligible,
            administrator: personAdmin,
            roleIds,
            scoped,
            lockedIds: [],
            inheritedIds: scopedOnly ? [] : ["inherited"],
            rights: { view: ["all"], attach: ["all"] },
          },
          ...(multiple
            ? [
                {
                  id: "p2",
                  name: "Second Person",
                  login: "second",
                  active: true,
                  canManage: true,
                  roleIds: [],
                  inheritedIds: [],
                  lockedIds: [],
                  rights: { view: ["all"] },
                },
              ]
            : []),
        ],
      });
    if (path.startsWith("/api/v1/access/roles/profiles") && (init?.method === "PATCH" || init?.method === "POST")) {
      calls.push(JSON.parse(String(init.body)));
      return Response.json({ id: "qa" });
    }
    if (path.startsWith("/api/v1/access/grants/") && init?.method === "DELETE") {
      calls.push({ deleted: path });
      scoped = scoped.filter((grant) => !path.endsWith(grant.grantId));
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/dimensions")
      return Response.json({ items: [{ id: "dimension", key: "team", name: "Team" }] });
    if (path === "/api/v1/access/roles/administrator" && init?.method === "PUT") {
      calls.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/access/roles/policy" && init?.method === "PUT") {
      calls.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    if (path === "/api/v1/access/roles" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      if (fail) return Response.json({ title: "Conflict", code: "conflict", status: 409 }, { status: 409 });
      roleIds = body.changes[0].roleIds;
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale="en">
        <RolesWorkspace />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return calls;
}

test("combines direct roles, protects inherited roles and sends expected assignment", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  expect(screen.getByRole("checkbox", { name: /Inherited/ })).toBeDisabled();
  expect(screen.getByText("Attach files", { selector: "li" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Member" }));
  await waitFor(() =>
    expect(calls).toEqual([
      { changes: [{ spaceId: "s", userId: "p", expected: ["reader"], roleIds: ["reader", "member"] }] },
    ]),
  );
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Member" })).toBeChecked());
});

test("failed assignment preserves current roles and allows retry", async () => {
  fixture(true);
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Member" }));
  await screen.findAllByRole("alert");
  expect(screen.getByRole("checkbox", { name: "Reader" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Member" })).not.toBeChecked();
});

test("custom role form uses simple permission choices with viewing protected", async () => {
  fixture();
  fireEvent.click(await screen.findByRole("tab", { name: "Roles and hierarchy" }));
  fireEvent.click(screen.getByRole("button", { name: "Create role" }));
  expect(screen.getByRole("textbox", { name: "Role name" })).toBeInTheDocument();
  const view = screen.getByRole("checkbox", { name: "View" });
  expect(view).toBeChecked();
  expect(view).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Attach files" })).toBeEnabled();
});

test("assigns across spaces with one eligibility read and the exact reviewed role sets", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByRole("button", { name: "Assign across spaces" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Add role" }), { target: { value: "member" } });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Synthetic space" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Second synthetic space" }));
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Confirm assignments" }));
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/roles/eligible?userId=p"))).toHaveLength(
    1,
  );
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("roles?spaceId=s2"))).toBe(false);
  await waitFor(() =>
    expect(calls).toEqual([
      {
        changes: [
          { spaceId: "s", userId: "p", expected: ["reader"], roleIds: ["reader", "member"] },
          { spaceId: "s2", userId: "p", expected: ["reader"], roleIds: ["reader", "member"] },
        ],
      },
    ]),
  );
});

test("inherited roles do not become permanent when assigning roles across spaces", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByRole("button", { name: "Assign across spaces" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Add role" }), { target: { value: "inherited" } });
  expect(await screen.findByRole("checkbox", { name: /Second synthetic space/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
  expect(calls).toEqual([]);
});

test("a group grant never adds a direct copy of an inherited role", async () => {
  const calls = fixture(false, false, true, true);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Synthetic Person" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Second Person" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Add role to selection" }), { target: { value: "inherited" } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm assignments" }));
  await waitFor(() =>
    expect(calls).toEqual([{ changes: [{ spaceId: "s", userId: "p2", expected: [], roleIds: ["inherited"] }] }]),
  );
});

test("a scoped permission check suggests an assignable role and names every extra action", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByText("Check on an issue"));
  fireEvent.change(screen.getByLabelText("Issue key"), { target: { value: "aos-8" } });
  fireEvent.change(screen.getByLabelText("Action"), { target: { value: "status" } });
  fireEvent.click(screen.getByRole("button", { name: "Check permission" }));
  const button = await screen.findByRole("button", { name: "Assign Member" });
  expect(screen.getByText("Adds across the entire space")).toBeInTheDocument();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url).includes("access/explain?spaceId=s&userId=p&key=AOS-8&right=status")),
  ).toBe(true);
  fireEvent.click(button);
  await waitFor(() =>
    expect(calls).toEqual([
      { changes: [{ spaceId: "s", userId: "p", expected: ["reader"], roleIds: ["reader", "member"] }] },
    ]),
  );
  expect(await screen.findByText("Allowed")).toBeInTheDocument();
  expect(screen.getByLabelText("Issue key")).toHaveValue("aos-8");
  expect(screen.queryByText("Denied")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Issue key"), { target: { value: "AOS-9" } });
  expect(screen.queryByText("Allowed")).not.toBeInTheDocument();
});

test("space protection requires explicit confirmation and sends prior policy", async () => {
  const calls = fixture();
  await screen.findByRole("button", { name: /Synthetic Person/ });
  fireEvent.click(screen.getByText("Space protection"));
  fireEvent.change(screen.getByRole("combobox", { name: "Assignment policy" }), { target: { value: "direct" } });
  expect(screen.getByRole("button", { name: "Change protection" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "I confirm the change to participant access" }));
  fireEvent.click(screen.getByRole("button", { name: "Change protection" }));
  await waitFor(() => expect(calls).toContainEqual({ spaceId: "s", policy: "direct", expected: "open" }));
});

test("global administrator assignment is separate and requires confirmation", async () => {
  const calls = fixture(false, true);
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByRole("button", { name: "Assign administrator" }));
  expect(calls).toEqual([]);
  expect(screen.getByText(/Change this person's global permissions/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(calls).toContainEqual({ userId: "p", expected: false, enabled: true }));
});

test.each([
  [false, true],
  [true, false],
])("global administrator action respects system and target guards (%s, %s)", async (admin, eligible) => {
  fixture(false, admin, eligible);
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  expect(screen.queryByRole("button", { name: "Assign administrator" })).not.toBeInTheDocument();
});

test("disabling a role permission removes it from the request and preserves the expected version", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("tab", { name: "Roles and hierarchy" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const box = await screen.findByRole("checkbox", { name: "Attach files" });
  expect(box).toBeChecked();
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        spaceId: "s",
        name: "QA",
        rights: { view: ["all"] },
        expected: { name: "QA", rights: { view: ["all"], attach: ["all"] } },
      },
    ]),
  );
});
test("checking and unchecking a permission before first save submits a valid role", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("tab", { name: "Roles and hierarchy" }));
  fireEvent.click(screen.getByRole("button", { name: "Create role" }));
  fireEvent.change(await screen.findByLabelText(/Role name/), { target: { value: "Testing" } });
  const box = screen.getByRole("checkbox", { name: "Attach files" });
  fireEvent.click(box);
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls).toEqual([{ spaceId: "s", name: "Testing", rights: { view: ["all"] } }]));
});

test("previews each selected person and confirms their assignments in one request", async () => {
  const calls = fixture(false, false, true, true);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Synthetic Person" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Second Person" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Add role to selection" }), { target: { value: "qa" } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(calls).toEqual([]);
  expect(screen.getByText("Available actions stay the same")).toBeInTheDocument();
  expect(screen.getByText("Attach files", { selector: "li" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm assignments" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        changes: [
          { spaceId: "s", userId: "p", expected: ["reader"], roleIds: ["reader", "qa"] },
          { spaceId: "s", userId: "p2", expected: [], roleIds: ["qa"] },
        ],
      },
    ]),
  );
});

test("creates a working role and assigns it to the person in the same request", async () => {
  const calls = fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  fireEvent.click(screen.getByRole("button", { name: "Create and assign role" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), { target: { value: "Editor" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Based on role" }), { target: { value: "qa" } });
  fireEvent.click(screen.getByRole("button", { name: "Create and assign" }));
  await waitFor(() =>
    expect(calls).toEqual([
      {
        spaceId: "s",
        name: "Editor",
        rights: { view: ["all"], attach: ["all"] },
        assignTo: { userId: "p", expected: ["reader"] },
      },
    ]),
  );
});

test("switching people clears a cross-space form in the persistent desktop pane", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  fixture(false, false, true, true);
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  expect(screen.getByRole("complementary", { name: "Synthetic Person" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Assign across spaces" }));
  fireEvent.click(screen.getByRole("button", { name: /Second Person/ }));
  expect(screen.queryByRole("combobox", { name: "Add role" })).not.toBeInTheDocument();
  expect(screen.getByRole("complementary", { name: "Second Person" })).toBeInTheDocument();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

test("small-screen role editing replaces the person drawer and restores it on close", async () => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  try {
    fixture();
    fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person · synthetic · Reader · Inherited/ }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Create and assign role" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Role name" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Synthetic Person" })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("combobox", { name: "Based on role" })).queryByRole("option", { name: "Scoped legacy" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Synthetic Person" })).toBeInTheDocument();
  } finally {
    delete (window as { matchMedia?: unknown }).matchMedia;
  }
});

test("administrator metadata supplies a single roster role chip", async () => {
  fixture(false, false, true, false, true);
  const person = await screen.findByRole("button", {
    name: /Synthetic Person · synthetic · Administrator · Inherited/,
  });
  expect(within(person).getByText("Administrator")).toBeInTheDocument();
  expect(within(person).queryByText("YourTask administrator")).not.toBeInTheDocument();
});

test("scoped grants stay separate and revoke only after confirmation", async () => {
  const calls = fixture(false, false, true, false, false, [
    {
      grantId: "personal",
      roleId: "member",
      branchKey: "OPS",
      fieldKey: "team",
      fieldValueName: "Frogs",
      personal: true,
      canRevoke: true,
    },
    {
      grantId: "shared",
      roleId: "member",
      branchKey: null,
      fieldKey: "team",
      fieldValueName: "Owls",
      personal: false,
      canRevoke: false,
    },
  ]);
  expect(await screen.findByText("Scoped · 2")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Synthetic Person/ }));
  const section = screen.getByRole("region", { name: "Scoped roles" });
  expect(within(section).getByText("Branch: OPS · Team: Frogs")).toBeInTheDocument();
  expect(within(section).getByText(/Via group or shared assignment · Read only/)).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Member" })).not.toBeChecked();
  expect(within(section).getAllByRole("button", { name: "Revoke assignment" })).toHaveLength(1);
  fireEvent.click(within(section).getByRole("button", { name: "Revoke assignment" }));
  expect(calls).toEqual([]);
  fireEvent.click(within(section).getByRole("button", { name: "Confirm revocation" }));
  await waitFor(() => expect(calls).toEqual([{ deleted: "/api/v1/access/grants/personal" }]));
  await waitFor(() => expect(screen.getByText("Scoped · 1")).toBeInTheDocument());
});

test.each([false, true])("only system roles translate canonical keys (ru=%s)", (ru) => {
  const role: DirectoryRole = {
    id: "custom",
    key: "reader",
    name: "Custom reader name",
    system: false,
    custom: false,
    rank: 1,
    canAssign: true,
    canEdit: false,
    canDelete: false,
    count: 0,
    rights: {},
  };
  expect(roleLabel(role, ru)).toBe("Custom reader name");
  expect(roleLabel({ ...role, system: true }, ru)).toBe(ru ? "Читатель" : "Reader");
});

test("scoped-only people have a scoped roster label instead of no roles", async () => {
  fixture(
    false,
    false,
    true,
    false,
    false,
    [
      {
        grantId: "scoped-only",
        roleId: "member",
        branchKey: null,
        fieldKey: "team",
        fieldValueName: "Frogs",
        personal: false,
        canRevoke: false,
      },
    ],
    true,
  );
  const row = await screen.findByRole("button", { name: /Synthetic Person/ });
  expect(within(row).getByText("Scoped · 1")).toBeInTheDocument();
  expect(within(row).queryByText("No roles")).not.toBeInTheDocument();
  fireEvent.click(row);
  expect(screen.getByRole("checkbox", { name: "Member" })).not.toBeChecked();
});

test("global and hidden branch grants are read only and keep scopes legible", async () => {
  fixture(false, false, true, false, false, [
    {
      grantId: "global",
      roleId: "member",
      branchKey: null,
      fieldKey: "team",
      fieldValueName: "Frogs",
      personal: true,
      canRevoke: false,
      global: true,
    },
    {
      grantId: "hidden",
      roleId: "member",
      branchKey: null,
      fieldKey: null,
      fieldValueName: null,
      personal: false,
      canRevoke: false,
      restrictedBranch: true,
    },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  const section = screen.getByRole("region", { name: "Scoped roles" });
  expect(within(section).getByText("All open spaces · Team: Frogs")).toBeInTheDocument();
  expect(within(section).getByText("Restricted branch")).toBeInTheDocument();
  expect(within(section).queryByRole("button", { name: "Revoke assignment" })).not.toBeInTheDocument();
});

test("the hierarchy closes the person pane and explains a custom role in place", async () => {
  fixture();
  fireEvent.click(await screen.findByRole("button", { name: /Synthetic Person/ }));
  expect(screen.getByRole("checkbox", { name: "Member" })).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Roles and hierarchy" }));
  expect(screen.queryByRole("checkbox", { name: "Member" })).not.toBeInTheDocument();
  const summary = screen.getByText("QA").closest("summary")!;
  expect(summary).toHaveTextContent("Attach files");
  const permissions = summary.closest("details")!;
  expect(permissions.open).toBe(false);
  fireEvent.click(summary);
  expect(permissions.open).toBe(true);
  expect(within(permissions).getByRole("list")).toHaveTextContent("Attach files");
  expect(within(permissions).getByRole("list")).not.toHaveTextContent("Change status");
  fireEvent.click(screen.getByRole("tab", { name: /People/ }));
  expect(screen.queryByRole("checkbox", { name: "Member" })).not.toBeInTheDocument();
});

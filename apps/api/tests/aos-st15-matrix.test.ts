import type { StatusScheme, Ticket } from "@yourtask/contracts";
import { beforeEach, afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";
let app: FastifyInstance, admin: Client, actor: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
  actor = (await signIn(app, { login: "anna" })).user;
});
afterEach(async () => app?.close());
const write = async (who: Client, method: string, path: string, body?: unknown) =>
  who.request(method, path, body, await csrf(who));
async function space(name: string) {
  const r = await write(admin, "POST", "/api/v1/spaces", { name });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as string;
}
async function card(spaceId: string, title: string) {
  const r = await write(admin, "POST", "/api/v1/tickets", { spaceId, typeId: "type-task", title });
  expect(r.statusCode, r.body).toBe(201);
  return r.json();
}
// All grants below are new rows inside createTestApp's private disposable fixture.
// Starter profiles, real databases and installation settings are never changed.
test.each([
  ["reader", false, false, false],
  ["observer", true, false, false],
  ["member", true, true, false],
  ["team-pm", undefined, undefined, false],
  ["guild-lead", true, true, false],
  ["space-admin", true, true, true],
] as const)(
  "ST15 %s: capabilities and archive authority remain scoped to the granted space",
  async (role, comment, edit, archive) => {
    const a = await space("ST15 isolated A"),
      b = await space("ST15 isolated B"),
      own = await card(a, "Synthetic own card"),
      foreign = await card(b, "Synthetic hidden card");
    const person = (await actor.request("GET", "/api/v1/me")).json().user.id;
    const grant = await write(admin, "POST", "/api/v1/access/grants", {
      subject: { kind: "person", id: person },
      place: { spaceId: a, branchKey: null, fieldKey: null, fieldValue: null },
      profileId: "profile-" + role,
    });
    expect(grant.statusCode, grant.body).toBe(201);
    if (role === "team-pm") {
      await app.db
        .prepare(
          "INSERT INTO feature_teams(id,name,pm_id,is_test,created_at,updated_at) VALUES('st15-managed','Synthetic managed team',?,1,1,1)",
        )
        .run(person);
      const assigned = await write(admin, "PATCH", "/api/v1/tickets/" + own.key, {
        version: own.version,
        values: { team: "st15-managed" },
      });
      expect(assigned.statusCode, assigned.body).toBe(200);
      const positive = await write(actor, "PATCH", "/api/v1/tickets/" + own.key, {
        version: assigned.json().version,
        description: "Managed-team synthetic edit",
      });
      expect(positive.statusCode, positive.body).toBe(200);
      const outOfTeam = await card(a, "Synthetic outside managed team");
      const deniedEdit = await write(actor, "PATCH", "/api/v1/tickets/" + outOfTeam.key, {
        version: outOfTeam.version,
        description: "Must remain unchanged",
      });
      expect(deniedEdit.statusCode, deniedEdit.body).toBe(403);
    }
    expect((await actor.request("GET", "/api/v1/tickets/" + own.key)).statusCode).toBe(200);
    const denied = await actor.request("GET", "/api/v1/tickets/" + foreign.key);
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain(foreign.title);
    if (comment !== undefined) {
      const result = await write(actor, "POST", `/api/v1/tickets/${own.key}/comments`, {
        body: "Synthetic role comment",
      });
      expect(result.statusCode, result.body).toBe(comment ? 201 : 403);
    }
    if (edit !== undefined) {
      const fresh = (await actor.request("GET", "/api/v1/tickets/" + own.key)).json();
      const result = await write(actor, "PATCH", "/api/v1/tickets/" + own.key, {
        version: fresh.version,
        description: "Synthetic role edit",
      });
      expect(result.statusCode, result.body).toBe(edit ? 200 : 403);
    }
    const fresh = (await actor.request("GET", "/api/v1/tickets/" + own.key)).json();
    const result = await write(actor, "POST", `/api/v1/tickets/${own.key}/archive`, {
      version: fresh.version,
      reason: "unmarked",
    });
    expect(result.statusCode, result.body).toBe(archive ? 200 : 403);
    const cross = await write(actor, "POST", `/api/v1/tickets/${foreign.key}/archive`, {
      version: foreign.version,
      reason: "unmarked",
    });
    expect([403, 404]).toContain(cross.statusCode);
    expect((await admin.request("GET", "/api/v1/tickets/" + foreign.key)).json().archived).toBeNull();
  },
);
test("an explicitly delegated archive action works without edit, stays scoped and is revocable", async () => {
  const id = (await actor.request("GET", "/api/v1/me")).json().user.id;
  const scope = await space("Scoped archive"),
    other = await space("Outside archive");
  const own = await card(scope, "Scoped test"),
    outside = await card(other, "Outside");
  await app.db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,is_system,created_at,updated_at,home_space_id) VALUES('archive-role','archive-role','Archiver',?,0,1,1,?)",
    )
    .run(JSON.stringify({ view: ["all"], archive: ["all"] }), scope);
  await app.db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES('archive-grant','person',?,?,'archive-role',1)",
    )
    .run(id, scope);
  const path = "/api/v1/tickets/" + own.key;
  const archive = await write(actor, "POST", path + "/archive", { version: own.version, reason: "unmarked" });
  expect(archive.statusCode, archive.body).toBe(200);
  expect(
    (await write(actor, "PATCH", path, { version: archive.json().version, description: "Denied" })).statusCode,
  ).toBe(403);
  const restored = await write(actor, "POST", path + "/unarchive", { version: archive.json().version });
  expect(restored.statusCode, restored.body).toBe(200);
  expect([403, 404]).toContain(
    (
      await write(actor, "POST", "/api/v1/tickets/" + outside.key + "/archive", {
        version: outside.version,
        reason: "unmarked",
      })
    ).statusCode,
  );
  await app.db
    .prepare("UPDATE access_profiles SET rights=? WHERE id='archive-role'")
    .run(JSON.stringify({ view: ["all"] }));
  expect(
    (await write(actor, "POST", path + "/archive", { version: restored.json().version, reason: "unmarked" }))
      .statusCode,
  ).toBe(403);
});

test("ST15 superadmin can archive a disposable card without changing its identity or destroying history", async () => {
  const s = await space("ST15 superadmin fixture"),
    c = await card(s, "Synthetic administrative card");
  const r = await write(admin, "POST", `/api/v1/tickets/${c.key}/archive`, { version: c.version, reason: "unmarked" });
  expect(r.statusCode, r.body).toBe(200);
  expect((await admin.request("GET", "/api/v1/tickets/" + c.key)).json()).toMatchObject({ id: c.id, key: c.key });
});
async function personalFixture() {
  const a = await space("ST15 personal allowed"),
    b = await space("ST15 personal hidden");
  const own = await card(a, "Synthetic unassigned colleague work"),
    foreign = await card(b, "Synthetic inaccessible personal work");
  const id = (await actor.request("GET", "/api/v1/me")).json().user.id;
  const grant = await write(admin, "POST", "/api/v1/access/grants", {
    subject: { kind: "person", id },
    place: { spaceId: a, branchKey: null, fieldKey: null, fieldValue: null },
    profileId: "profile-member",
  });
  expect(grant.statusCode, grant.body).toBe(201);
  return { a, own, foreign };
}
test("ST15 built-in personal board is empty without own assignments; an explicit broader filter retains current ACL", async () => {
  const { a, own, foreign } = await personalFixture();
  const mine = (await actor.request("GET", "/api/v1/boards"))
    .json()
    .items.find((board: { kind: string }) => board.kind === "mine");
  expect(mine).toBeTruthy();
  expect((await actor.request("GET", "/api/v1/boards/" + mine.id)).json().cards).toEqual([]);
  const created = await write(actor, "POST", "/api/v1/boards", {
    name: "Explicit synthetic personal view",
    spaceId: null,
    query: `space = "${a}"`,
  });
  expect(created.statusCode, created.body).toBe(201);
  const view = await actor.request("GET", "/api/v1/boards/" + created.json().id);
  expect(view.statusCode, view.body).toBe(200);
  expect(view.json().cards.map((c: { key: string }) => c.key)).toEqual([own.key]);
  expect(view.body).not.toContain(foreign.title);
  expect((await admin.request("GET", "/api/v1/boards/" + created.json().id)).statusCode).toBe(404);
});
// Regression for the approved creation-only personal default correction.
test("ST15 new custom personal board with blank input excludes colleague work by default", async () => {
  await personalFixture();
  const created = await write(actor, "POST", "/api/v1/boards", {
    name: "Default synthetic personal view",
    spaceId: null,
    query: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const view = await actor.request("GET", "/api/v1/boards/" + created.json().id);
  expect(view.statusCode, view.body).toBe(200);
  expect(view.json().board.query).toBe("assignee = me()");
  expect(view.json().cards).toEqual([]);
});

test("ST15 explicit nonempty personal expansion remains available and existing blank boards are not rewritten", async () => {
  const { own } = await personalFixture();
  const created = await write(actor, "POST", "/api/v1/boards", {
    name: "Explicit synthetic broader filter",
    spaceId: null,
    query: "type = task",
  });
  expect(created.statusCode, created.body).toBe(201);
  expect(
    (await actor.request("GET", "/api/v1/boards/" + created.json().id)).json().cards.map((c: { key: string }) => c.key),
  ).toEqual([own.key]);
  await app.db.prepare("UPDATE boards SET query='' WHERE id=?").run(created.json().id);
  const fresh = await write(actor, "POST", "/api/v1/boards", { name: "New default only", spaceId: null, query: "  " });
  expect(fresh.statusCode, fresh.body).toBe(201);
  expect(await app.db.prepare("SELECT query FROM boards WHERE id=?").get(created.json().id)).toEqual({ query: "" });
  expect(
    (await actor.request("GET", "/api/v1/boards/" + created.json().id)).json().cards.map((c: { key: string }) => c.key),
  ).toEqual([own.key]);
});

// Expected capabilities are specified independently of the server's advertised permissions.
// Every write goes through the normal HTTP handler and is checked against the persisted card.
test.each([
  ["reader", false, false, false, false],
  ["observer", false, false, false, false],
  ["member", true, false, false, false],
  ["team-pm", true, true, false, false],
  ["guild-lead", true, true, true, false],
  ["space-admin", true, true, true, true],
  ["administrator", true, true, true, true],
  ["superadmin", true, true, true, true],
] as const)(
  "1.3 %s: changes, dates, people, visibility, transitions, archive, restore, trash and scope",
  async (role, work, plan, visibility, archive) => {
    const local = await space("Synthetic team work");
    const remote = await space("Synthetic restricted space");
    const person = (await actor.request("GET", "/api/v1/me")).json().user.id;
    const who = role === "superadmin" ? admin : actor;
    const policy = await write(admin, "PUT", "/api/v1/access/roles/policy", { spaceId: remote, policy: "direct" });
    expect(policy.statusCode, policy.body).toBe(204);
    const grant =
      role === "superadmin"
        ? null
        : await write(admin, "POST", "/api/v1/access/grants", {
            subject: { kind: "person", id: person },
            place: {
              spaceId: role === "administrator" ? null : local,
              branchKey: null,
              fieldKey: null,
              fieldValue: null,
            },
            profileId: "profile-" + role,
          });
    if (grant) expect(grant.statusCode, grant.body).toBe(201);
    const team = await write(admin, "POST", "/api/v1/feature-teams", {
      name: "Scope matrix",
      pmId: role === "team-pm" ? person : null,
    });
    expect(team.statusCode, team.body).toBe(201);
    const attrs = { typeId: "type-task", title: "Controlled ticket", spaceId: local };
    const item = await write(admin, "POST", "/api/v1/tickets", attrs);
    expect(item.statusCode, item.body).toBe(201);
    const ticketPath = "/api/v1/tickets/" + item.json().key;
    const setTeam = async (card: Ticket) => {
      const updated = await write(admin, "PATCH", "/api/v1/tickets/" + card.key, {
        version: card.version,
        values: { team: team.json().id },
      });
      expect(updated.statusCode, updated.body).toBe(200);
      return updated.json<Ticket>();
    };
    await setTeam(item.json());
    const fresh = async () => (await admin.request("GET", ticketPath)).json<Ticket>();
    const checkWrite = async (
      label: string,
      allowed: boolean,
      patch: Record<string, unknown>,
      action = "",
      method = "POST",
    ) => {
      const before = await fresh();
      const res = await write(who, method, ticketPath + action, { version: before.version, ...patch });
      expect(res.statusCode, label + " " + res.body.slice(0, 200)).toBe(allowed ? 200 : 403);
      const after = await fresh();
      if (allowed) expect(after.version, label).toBeGreaterThan(before.version);
      else expect(after, label).toEqual(before);
      return after;
    };
    const existing = (await who.request("GET", ticketPath)).json<Ticket>();
    expect(existing.permissions).toMatchObject({
      archive,
      status: work,
      edit: work,
      assign: plan,
      dates: plan,
      visibility,
      trash: plan,
      move: plan,
      bulk: plan,
    });
    const duplicate = await write(who, "POST", "/api/v1/tickets", { ...attrs, title: "Created by role" });
    expect(duplicate.statusCode, duplicate.body).toBe(work ? 201 : 403);
    const text = await checkWrite("edit", work, { description: "Access matrix" }, "", "PATCH");
    expect(text.description).toBe(work ? "Access matrix" : "");
    const dates = await checkWrite("plan dates", plan, { startDate: "2027-01-05", endDate: "2027-01-07" }, "", "PATCH");
    expect(dates.endDate).toBe(plan ? "2027-01-07" : null);
    const assigned = await checkWrite("assign", plan, {}, "/assign-me");
    expect(assigned.people.assignees.length).toBe(plan ? 1 : 0);
    await checkWrite("visibility", visibility, { visibility: "open" }, "/visibility", "PUT");
    const scheme = (
      await admin.request("GET", "/api/v1/ticket-types/type-task/scheme?spaceId=" + local)
    ).json<StatusScheme>();
    const target = scheme.statuses.find((s) => s.category === "in_progress" && !s.waiting)!;
    const moved = await checkWrite("transition", work, { statusId: target.id }, "/transition");
    expect(moved.statusId).toBe(work ? target.id : existing.statusId);
    let archived = await checkWrite("archive", archive, { reason: "postponed" }, "/archive");
    if (!archive) {
      const res = await write(admin, "POST", ticketPath + "/archive", {
        version: archived.version,
        reason: "postponed",
      });
      expect(res.statusCode, res.body).toBe(200);
      archived = await fresh();
    }
    expect(archived.archived).toBeTruthy();
    const back = await checkWrite("restore", archive, {}, "/unarchive");
    if (!archive) {
      const res = await write(admin, "POST", ticketPath + "/unarchive", { version: back.version });
      expect(res.statusCode, res.body).toBe(200);
    }
    const trashed = await write(who, "POST", "/api/v1/tickets/trash", { keys: [existing.key] });
    expect(trashed.statusCode, trashed.body).toBe(plan ? 200 : 403);
    if (plan) {
      const restored = await write(who, "POST", "/api/v1/trash/restore", { keys: [existing.key] });
      expect(restored.statusCode, restored.body).toBe(200);
    }
    const final = await fresh();
    expect(final).toMatchObject({
      key: existing.key,
      archived: null,
      description: text.description,
      statusId: moved.statusId,
    });
    if (grant) {
      const other = await write(admin, "POST", "/api/v1/tickets", {
        ...attrs,
        spaceId: remote,
        title: "No access through membership",
      });
      expect(other.statusCode, other.body).toBe(201);
      const protectedItem = await setTeam(other.json());
      const path = "/api/v1/tickets/" + protectedItem.key;
      for (const [method, action, payload] of [
        ["GET", "", undefined],
        ["PATCH", "", { version: protectedItem.version, title: "Do not write" }],
        ["POST", "/transition", { version: protectedItem.version, statusId: target.id }],
        ["POST", "/archive", { version: protectedItem.version, reason: "postponed" }],
        ["POST", "/comments", { body: "Do not post" }],
      ] as const) {
        const res = await write(who, method, path + action, payload);
        expect([403, 404], res.body.slice(0, 180)).toContain(res.statusCode);
        expect(res.body).not.toContain("No access through membership");
      }
      expect((await admin.request("GET", path)).json<Ticket>()).toMatchObject({
        version: protectedItem.version,
        archived: null,
      });
      expect((await write(admin, "DELETE", "/api/v1/access/grants/" + grant.json().id)).statusCode).toBe(204);
      const revoked = await write(who, "PATCH", ticketPath, { version: final.version, description: "Revoked" });
      expect([403, 404]).toContain(revoked.statusCode);
      expect(await fresh()).toMatchObject({ version: final.version, description: final.description });
    }
  },
);

import { createTestApp, signIn, csrf } from "./helpers.js";
import { orm } from "../src/db/index.js";
import { users } from "../src/db/schema.js";
import { ticketService } from "../src/tickets/service.js";
import { absenceRisks } from "../src/integrations/absence-risks.js";
import { expect, test } from "vitest";
import { propagateRisks } from "../src/integrations/absence-risks.js";
const visible = new Set(["a", "b", "c", "leave", "second"]);
const links = [
  { source: "a", target: "b" },
  { source: "b", target: "c" },
  { source: "c", target: "a" },
];
const overlaps = [
  { source: "leave", target: "a" },
  { source: "second", target: "a" },
];
test("overlapping absences and repeated paths mark one risk per ticket, recomputed on reassignment", () => {
  expect([...propagateRisks(overlaps, links, visible)]).toEqual(["a", "b", "c"]);
  expect(propagateRisks([], links, visible).size).toBe(0);
});
test("hidden leave and restricted intermediate cards cannot propagate risk", () => {
  expect([...propagateRisks(overlaps, links, new Set(["a", "c", "leave"]))]).toEqual(["a"]);
  expect(propagateRisks(overlaps, links, new Set(["a", "b", "c"])).size).toBe(0);
});
test("live assignment overlap uses stable IDs and reevaluates when people change", async () => {
  const app = await createTestApp();
  try {
    const { user } = await signIn(app, { login: "admin" });
    const actor = (await orm(app.db).select().from(users).all()).find((row) => row.role === "superadmin")!;
    async function create(typeId: string) {
      const fields = { startDate: "2026-01-01", endDate: "2026-01-02", people: { assigneeIds: [actor.id] } };
      const response = await user.request(
        "POST",
        "/api/v1/tickets",
        {
          spaceId: "space-production",
          typeId,
          title: "Risk",
          ...(typeId === "type-absence" ? fields : {}),
        },
        await csrf(user),
      );
      expect(response.statusCode, response.body).toBe(201);
      const id = response.json().id;
      if (typeId === "type-task") {
        const updated = await user.request(
          "PATCH",
          "/api/v1/tickets/" + response.json().key,
          { ...fields, version: response.json().version },
          await csrf(user),
        );
        expect(updated.statusCode, updated.body).toBe(200);
      }
      await app.db.prepare("UPDATE tickets SET is_test=0 WHERE id=?").run(id);
      return id;
    }
    const task = await create("type-task");
    await create("type-absence");
    const check = () => absenceRisks(app.db, ticketService(app.db, "AOS"), actor, [task]);
    expect(await check()).toEqual(new Set([task]));
    await app.db.prepare("DELETE FROM ticket_people WHERE ticket_id=? AND role='assignee'").run(task);
    expect((await check()).size).toBe(0);
  } finally {
    await app.close();
  }
});

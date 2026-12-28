import { expect, test } from "vitest";
import type { LinkType, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, signIn } from "./helpers.js";

test("direct links reject cycles on add and type conversion; competing reverse edges cannot both commit", async () => {
  const app = await createTestApp();
  try {
    const user = (await signIn(app, { login: "admin" })).user;
    const send = async (method: string, url: string, body: unknown) =>
      user.request(method, url, body, await csrf(user));
    const types = (await user.request("GET", "/api/v1/link-types")).json<{ items: LinkType[] }>().items;
    const blocks = types.find((type) => type.key === "blocks")!.id,
      relates = types.find((type) => type.key === "relates")!.id;
    const create = async (title: string) => {
      const response = await send("POST", "/api/v1/tickets", {
        spaceId: "space-production",
        typeId: "type-task",
        title,
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<Ticket>();
    };
    const [a, b, c, d, e] = (await Promise.all(["A", "B", "C", "D", "E"].map(create))) as [
      Ticket,
      Ticket,
      Ticket,
      Ticket,
      Ticket,
    ];
    const add = (from: Ticket, to: Ticket, typeId = blocks) =>
      send("POST", `/api/v1/tickets/${from.key}/links`, { targetKey: to.key, typeId });
    expect((await add(a, b)).statusCode).toBe(200);
    expect((await add(b, c)).statusCode).toBe(200);
    const cycle = await add(c, a);
    expect(cycle.statusCode, cycle.body).toBe(422);
    expect(cycle.json().errors).toContainEqual({ field: "targetKey", message: "dependency_cycle" });
    const ordinary = await add(c, a, relates);
    expect(ordinary.statusCode, ordinary.body).toBe(200);
    const link = ordinary.json<Ticket>().relations.links.find((link) => link.typeId === relates)!;
    const change = await send("PATCH", `/api/v1/links/${link.id}`, { fromKey: c.key, typeId: blocks });
    expect(change.statusCode, change.body).toBe(422);
    const unchanged = (await user.request("GET", `/api/v1/tickets/${c.key}`)).json<Ticket>();
    expect(unchanged.relations.links.find((item) => item.id === link.id)?.typeId).toBe(relates);
    const competing = await Promise.all([add(d, e), add(e, d)]);
    expect(competing.map((response) => response.statusCode).sort()).toEqual([200, 422]);
    const after = (await user.request("GET", `/api/v1/tickets/${d.key}`)).json<Ticket>();
    expect(after.relations.links.filter((link) => link.typeKey === "blocks")).toHaveLength(1);
  } finally {
    await app.close();
  }
});

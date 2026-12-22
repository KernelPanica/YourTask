import { afterEach, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, BoardView, Person, Space, Ticket } from "@yourtask/contracts";
import { createTestApp, csrf, seedFieldValues, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

test("board coordinator reads are bounded and project current person references", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const people = (await admin.request("GET", "/api/v1/people")).json().items as Person[];
  const ben = people.find((person) => person.catalog?.username === "ben")!;
  const anna = people.find((person) => person.catalog?.username === "anna")!;
  const spaces = (await admin.request("GET", "/api/v1/spaces")).json().items as Space[];
  const space = spaces.find((item) => item.slug === "production")!;
  const tickets: Ticket[] = [];
  for (let index = 0; index < 12; index += 1) {
    const response = await admin.request(
      "POST",
      "/api/v1/tickets",
      {
        spaceId: space.id,
        typeId: "type-story",
        title: `Batch coordinator ${index}`,
      },
      headers,
    );
    expect(response.statusCode, response.body).toBe(201);
    const ticket = response.json() as Ticket;
    await seedFieldValues(app, ticket.id, {
      coordinator: index === 11 ? "nonexistent-person" : index % 2 ? anna.id : ben.id,
    });
    tickets.push(ticket);
  }
  const response = await admin.request(
    "POST",
    "/api/v1/boards",
    {
      name: "Coordinator batch",
      query: 'space = "production"',
      spaceId: space.id,
    },
    headers,
  );
  expect(response.statusCode, response.body).toBe(201);
  const board = response.json() as Board;
  const prepare = vi.spyOn(app.db, "prepare");
  const read = async (viewer: Client = admin, expectedLookups = 1) => {
    prepare.mockClear();
    const response = await viewer.request("GET", `/api/v1/boards/${board.id}`);
    expect(response.statusCode, response.body).toBe(200);
    // Count both the former per-card lookup and the batched equivalent.
    const lookups = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) =>
        /SELECT\s+(?:u\.)?id,\s*(?:u\.)?name,\s*(?:u\.)?email,\s*(?:u\.)?deactivated_at IS NOT NULL AS deactivated\s+FROM/.test(
          sql,
        ),
      );
    expect(lookups, JSON.stringify(lookups)).toHaveLength(expectedLookups);
    if (expectedLookups) expect(lookups[0]).toContain("JOIN users u ON u.id = j.value");
    return (response.json() as BoardView).cards;
  };
  const first = await read();
  for (const [index, ticket] of tickets.entries()) {
    expect(first.find((card) => card.id === ticket.id)?.coordinator).toEqual(
      index === 11
        ? null
        : {
            id: index % 2 ? anna.id : ben.id,
            name: index % 2 ? anna.name : ben.name,
            email: index % 2 ? anna.email : ben.email,
            deactivated: false,
          },
    );
  }
  await app.db
    .prepare("UPDATE users SET name = ?, deactivated_at = ? WHERE id = ?")
    .run("Renamed coordinator", Date.now(), ben.id);
  const updated = await read();
  expect(updated.find((card) => card.id === tickets[0]!.id)?.coordinator).toMatchObject({
    id: ben.id,
    name: "Renamed coordinator",
    deactivated: true,
  });
  const member = (await signIn(app, { login: "anna" })).user;
  const mask = await admin.request(
    "PUT",
    "/api/v1/access/masks/field-coordinator",
    {
      profileIds: ["profile-member"],
    },
    headers,
  );
  expect(mask.statusCode, mask.body).toBe(204);
  const masked = await read(member, 0);
  for (const ticket of tickets) {
    expect(masked.find((card) => card.id === ticket.id)?.coordinator).toBeNull();
  }
  await read(); // A different viewer must not reuse the member's masked projection.
  const unmask = await admin.request(
    "PUT",
    "/api/v1/access/masks/field-coordinator",
    {
      profileIds: [],
    },
    headers,
  );
  expect(unmask.statusCode, unmask.body).toBe(204);
  expect((await read(member)).find((card) => card.id === tickets[0]!.id)?.coordinator).toMatchObject({
    id: ben.id,
    name: "Renamed coordinator",
    deactivated: true,
  });
});

test("board directory projections share fresh labels with unchanged precedence and skip empty parents", async () => {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  const now = Date.now();
  await app.db
    .prepare(
      `INSERT INTO dimensions
    (id,key,name,kind,source,multiple,is_system,is_test,created_at,updated_at)
    VALUES ('dim-batch-labels','batch_labels','Batch labels','list',NULL,1,0,0,?,?)`,
    )
    .run(now, now);
  await app.db
    .prepare(
      `INSERT INTO ticket_fields
    (id,key,name,kind,multiple,dimension_id,is_system,is_test,created_at,updated_at)
    VALUES ('field-batch-labels','batch_labels','Batch labels','dimension',1,'dim-batch-labels',0,0,?,?)`,
    )
    .run(now, now);
  for (const [index, id] of ["batch-option", "batch-team", "batch-guild"].entries()) {
    await app.db
      .prepare("INSERT INTO dimension_options (id,dimension_id,label,position) VALUES (?,'dim-batch-labels',?,?)")
      .run(id, `Option ${index}`, index);
  }
  for (const id of ["batch-team", "batch-guild"]) {
    await app.db
      .prepare("INSERT INTO feature_teams (id,name,created_at,updated_at) VALUES (?,?,?,?)")
      .run(id, `Team ${id}`, now, now);
  }
  await app.db
    .prepare("INSERT INTO guilds (id,name,created_at,updated_at) VALUES ('batch-guild','Guild wins',?,?)")
    .run(now, now);
  const created = await admin.request(
    "POST",
    "/api/v1/tickets",
    {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Directory projection",
    },
    headers,
  );
  expect(created.statusCode, created.body).toBe(201);
  const ticket = created.json() as Ticket;
  await seedFieldValues(app, ticket.id, {
    team: "batch-team",
    stream: ["batch-guild"],
    batch_labels: ["batch-option", "batch-team", "batch-guild", "unknown-label"],
  });
  const createdBoard = await admin.request(
    "POST",
    "/api/v1/boards",
    {
      name: "Directory projection",
      query: `key = ${ticket.key}`,
      spaceId: null,
    },
    headers,
  );
  expect(createdBoard.statusCode, createdBoard.body).toBe(201);
  const board = createdBoard.json() as Board;
  const prepare = vi.spyOn(app.db, "prepare");
  const read = async () => {
    prepare.mockClear();
    const response = await admin.request("GET", `/api/v1/boards/${board.id}`);
    expect(response.statusCode, response.body).toBe(200);
    const queries = prepare.mock.calls.map(([sql]) => sql.replace(/\s+/g, " ").trim());
    for (const table of ["feature_teams", "guilds"]) {
      expect(
        queries.filter((sql) => new RegExp(`^SELECT id, name(?: AS label)? FROM ${table}$`).test(sql)),
      ).toHaveLength(1);
    }
    expect(queries.filter((sql) => sql.startsWith("SELECT t.id, t.key, t.title FROM"))).toHaveLength(0);
    const cards = (response.json() as BoardView).cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]?.parents).toEqual([]);
    return cards[0]!;
  };
  const first = await read();
  expect(first.dims.batch_labels).toEqual([
    { id: "batch-option", name: "Option 0" },
    { id: "batch-team", name: "Team batch-team" },
    { id: "batch-guild", name: "Guild wins" },
    { id: "unknown-label", name: "unknown-label" },
  ]);
  await app.db.prepare("UPDATE feature_teams SET name='Renamed team' WHERE id='batch-team'").run();
  await app.db.prepare("UPDATE guilds SET name='Renamed guild' WHERE id='batch-guild'").run();
  await app.db.prepare("UPDATE dimension_options SET label='Renamed option' WHERE id='batch-option'").run();
  const updated = await read();
  expect(updated.team?.name).toBe("Renamed team");
  expect(updated.streams[0]?.name).toBe("Renamed guild");
  expect(updated.dims.batch_labels?.map((value) => value.name)).toEqual([
    "Renamed option",
    "Renamed team",
    "Renamed guild",
    "unknown-label",
  ]);
  // Exercise a fixture without any additional dimension projections, including involvedTeams.
  await app.db
    .prepare(
      "UPDATE ticket_fields SET kind='text',dimension_id=NULL WHERE kind='dimension' AND key NOT IN ('team','stream')",
    )
    .run();
  expect((await read()).dims).toEqual({});
  expect(prepare.mock.calls.some(([sql]) => sql === "SELECT id, label FROM dimension_options")).toBe(false);
});

import { makeReader } from "./scenario-rights.js";
import type { ImportEntry } from "../src/import/model.js";
import { expect, test } from "vitest";
import { parseRoadmap, readRoadmapInput } from "../src/import/roadmap.js";

test("parses roadmap dates, sizes and project scoped references without title matching", () => {
  const result = parseRoadmap({
    sourceId: "sheet-demo",
    rows: [
      ["ID", "Project", "Taiga", "Title", "Start", "End", "Size", "Group"],
      ["r1", "demo", "#12", "Feature", "01.12.2026", "2026-12-05", "M", "Core"],
      ["r2", "demo", "", "Feature", "", "", "XL", ""],
    ],
  });
  expect(result.rows[0]).toMatchObject({
    sourceId: "r1",
    project: "demo",
    ref: 12,
    startDate: "2026-12-01",
    endDate: "2026-12-05",
    size: "M",
    group: "Core",
    reviewRequired: true,
  });
  expect(result.rows[1]?.ref).toBeNull();
  expect(result.issues.map((issue) => issue.code)).toContain("unsupported_size");
});

test("rejects invalid periods and never treats row position as a stable absence identity", () => {
  const result = parseRoadmap({
    sourceId: "demo",
    rows: [
      ["Type", "Person", "Start", "End", "Reason"],
      ["absence", "person", "2026-02-30", "2026-03-02", "confidential"],
    ],
  });
  expect(result.issues.map((issue) => issue.code)).toEqual(
    expect.arrayContaining(["invalid_date", "missing_stable_id"]),
  );
  expect(JSON.stringify(result.issues)).not.toContain("confidential");
});

test("reads normalized exports and quoted CSV without exposing reason cells in reports", () => {
  const normalized = readRoadmapInput(
    {
      rows: [
        {
          id: "absence-1",
          kind: "absence",
          person: "alice",
          startDate: "2026-12-01",
          endDate: "2026-12-02",
          reason: "private",
        },
      ],
    },
    "demo",
  );
  expect(parseRoadmap(normalized).rows[0]).toMatchObject({ sourceId: "absence-1", kind: "absence", reason: "private" });
  const csv = readRoadmapInput('ID,Project,Taiga,Title\nr1,demo,#1,"A, B"\n', "demo");
  expect(parseRoadmap(csv).rows[0]?.title).toBe("A, B");
});

test("applies dates and estimates once, reports ambiguous references and respects subsequent edits", async () => {
  const { createTestApp, signIn, csrf } = await import("./helpers.js");
  const { orm } = await import("../src/db/index.js");
  const { users } = await import("../src/db/schema.js");
  const { importRoadmap } = await import("../src/import/roadmap.js");
  const app = await createTestApp();
  try {
    const { user } = await signIn(app, { login: "admin" });
    const actor = (await orm(app.db).select().from(users).all()).find((person) => person.role === "superadmin")!;
    const response = await user.request(
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-story", title: "Import fixture" },
      await csrf(user),
    );
    expect(response.statusCode).toBe(201);
    const ticket = response.json() as { id: string; key: string };
    await app.db.prepare("UPDATE tickets SET legacy_number = 'Demo #7' WHERE id = ?").run(ticket.id);
    const input = {
      rows: [{ project: "Demo", ref: 7, startDate: "2026-12-01", endDate: "2026-12-08", size: "M", group: "Core" }],
    };
    const entries: ImportEntry[] = [];
    const options = { actor, keyPrefix: "AOS", namespace: "demo" };
    await importRoadmap(app.db, input, (entry) => entries.push(entry), options);
    expect(entries.some((entry) => entry.state === "updated")).toBe(true);
    expect(
      await app.db
        .prepare("SELECT start_date, imported_estimate_review, imported_size, roadmap_group FROM tickets WHERE id = ?")
        .get(ticket.id),
    ).toMatchObject({
      start_date: "2026-12-01",
      imported_estimate_review: 1,
      imported_size: "M",
      roadmap_group: "Core",
    });
    const fields = (await app.db.prepare("SELECT field_values FROM tickets WHERE id = ?").get(ticket.id)) as {
      field_values: string;
    };
    expect(JSON.parse(fields.field_values).size).toBe("scale-tshirt-m");
    entries.length = 0;
    await importRoadmap(app.db, input, (entry) => entries.push(entry), options);
    expect(entries.some((entry) => entry.state === "unchanged")).toBe(true);
    await importRoadmap(
      app.db,
      { rows: [{ project: "Demo", ref: 7, group: "Updated group" }] },
      (entry) => entries.push(entry),
      options,
    );
    const ownership = (await app.db
      .prepare("SELECT metadata FROM import_records WHERE kind = 'roadmap' AND target_id = ?")
      .get(ticket.id)) as { metadata: string };
    expect(JSON.parse(ownership.metadata)).toEqual({ startDate: "2026-12-01", endDate: "2026-12-08" });
    await app.db
      .prepare("UPDATE tickets SET version = version + 1, start_date = '2026-12-02' WHERE id = ?")
      .run(ticket.id);
    await importRoadmap(
      app.db,
      { rows: [{ ...input.rows[0], startDate: "2026-12-03" }] },
      (entry) => entries.push(entry),
      options,
    );
    expect(await app.db.prepare("SELECT start_date FROM tickets WHERE id = ?").get(ticket.id)).toEqual({
      start_date: "2026-12-02",
    });
    expect(entries.some((entry) => entry.state === "skipped")).toBe(true);
    const duplicateResponse = await user.request(
      "POST",
      "/api/v1/tickets",
      { spaceId: "space-production", typeId: "type-story", title: "Another import fixture" },
      await csrf(user),
    );
    expect(duplicateResponse.statusCode).toBe(201);
    await app.db
      .prepare("UPDATE tickets SET legacy_number = 'Demo #7' WHERE id = ?")
      .run((duplicateResponse.json() as { id: string }).id);
    await importRoadmap(
      app.db,
      { rows: [{ id: "another-source", project: "Demo", ref: 7, startDate: "2026-12-04" }] },
      (entry) => entries.push(entry),
      options,
    );
    expect(entries.at(-1)?.message).toContain("ambiguous_match");
  } finally {
    await app.close();
  }
});

test("creates ordinary masked absences only for explicitly mapped people and persistent IDs", async () => {
  const { createTestApp, signIn } = await import("./helpers.js");
  const { orm } = await import("../src/db/index.js");
  const { users } = await import("../src/db/schema.js");
  const { importRoadmap } = await import("../src/import/roadmap.js");
  const { ticketService } = await import("../src/tickets/service.js");
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    await signIn(app, { login: "anna" });
    await signIn(app, { login: "vera" });
    const people = await orm(app.db).select().from(users).all();
    const actor = people.find((person) => person.role === "superadmin")!;
    const subject = people.find((person) => person.name.includes("Анна"))!;
    const outsider = people.find((person) => person.name.includes("Вера"))!;
    await app.db.prepare("UPDATE users SET is_test = 1 WHERE id = ?").run(outsider.id);
    outsider.isTest = true;
    await makeReader(app, outsider.id);
    const entries: ImportEntry[] = [];
    const input = {
      rows: [
        {
          id: "away-1",
          kind: "absence",
          person: "alice",
          reason: "confidential absence reason",
          startDate: "2026-12-01",
          endDate: "2026-12-03",
        },
      ],
    };
    const options = { actor, keyPrefix: "AOS", namespace: "demo" };
    await importRoadmap(app.db, input, (entry) => entries.push(entry), options);
    expect(entries.at(-1)?.state).toBe("skipped");
    await importRoadmap(app.db, input, (entry) => entries.push(entry), {
      ...options,
      peopleMap: { alice: subject.id },
    });
    const created = entries.find((entry) => entry.state === "created")!;
    expect(created).toBeDefined();
    expect(JSON.stringify(entries)).not.toContain("confidential absence reason");
    const service = ticketService(app.db, "AOS");
    expect((await service.get(actor, created.targetId!)).values.absence_reason).toBe("confidential absence reason");
    const masked = await service.get(outsider, created.targetId!);
    expect(masked.masked).toContain("absence_reason");
    expect(JSON.stringify(masked)).not.toContain("confidential absence reason");
    await importRoadmap(app.db, input, (entry) => entries.push(entry), {
      ...options,
      peopleMap: { alice: subject.id },
    });
    expect(entries.at(-1)?.state).toBe("unchanged");
    expect(await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE type_id = 'type-absence'").get()).toEqual({
      n: 1,
    });
  } finally {
    await app.close();
  }
});

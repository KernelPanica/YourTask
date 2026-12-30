import { afterEach, beforeEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Board, Space, Ticket, TicketType } from "@yourtask/contracts";
import { descriptionWithoutFields, readDescriptionSection, writeDescriptionSection } from "@yourtask/contracts";
import { createTestApp, csrf, signIn, type Client } from "./helpers.js";

let app: FastifyInstance;
let admin: Client;
beforeEach(async () => {
  app = await createTestApp();
  admin = (await signIn(app, { login: "admin" })).user;
});
afterEach(async () => app?.close());

async function post(url: string, body: unknown) {
  return admin.request("POST", url, body, await csrf(admin));
}

test("template section selection is independent, searchable and leaves old cards and explicit text unchanged", async () => {
  const templates = "/api/v1/ticket-types/type-story/templates";
  const create = (templateId: string, description?: string) =>
    post("/api/v1/tickets", {
      spaceId: "space-production",
      typeId: "type-story",
      title: "Scoped description",
      templateId,
      description,
    });
  const input = {
    name: "Checks and scope",
    description: "Additional notes",
    descriptionFieldIds: ["field-work-scope"],
    values: { feature_goal: "Stored independently", work_scope: "Searchable scope" },
    checklist: ["Accept the result"],
  };
  const template = await post(templates, input);
  expect(template.statusCode, template.body).toBe(201);
  expect(template.json().descriptionFieldIds).toEqual(input.descriptionFieldIds);
  const id = template.json().id;
  const member = (await signIn(app, { login: "anna" })).user;
  expect(
    (await member.request("PATCH", "/api/v1/ticket-templates/" + id, { descriptionFieldIds: [] }, await csrf(member)))
      .statusCode,
  ).toBe(403);
  const old = await create(id);
  expect(old.statusCode, old.body).toBe(201);
  expect(old.json()).toMatchObject({
    descriptionSections: { work_scope: "Состав работ" },
    values: input.values,
    description: "Additional notes\n\n## Состав работ\n\nSearchable scope",
    checklist: [{ text: "Accept the result", done: false }],
  });
  const custom = await create(id, "Keep this exact text");
  expect(custom.json()).toMatchObject({ description: "Keep this exact text", descriptionSections: {} });
  const patch = async (descriptionFieldIds: string[]) =>
    admin.request("PATCH", "/api/v1/ticket-templates/" + id, { descriptionFieldIds }, await csrf(admin));
  for (const bad of [["missing"], ["field-team"], ["field-work-scope", "field-work-scope"]]) {
    const invalid = await patch(bad);
    expect(invalid.statusCode, invalid.body).toBe(400);
  }
  const cleared = await patch([]);
  expect(cleared.statusCode, cleared.body).toBe(200);
  expect((await create(id)).json()).toMatchObject({
    description: input.description,
    descriptionSections: {},
    values: input.values,
  });
  const original = await admin.request("GET", "/api/v1/tickets/" + old.json().key);
  expect(original.json().description).toBe(old.json().description);
  expect(original.json().version).toBe(old.json().version);
  const changed = await admin.request(
    "PATCH",
    "/api/v1/tickets/" + old.json().key,
    {
      version: original.json().version,
      description: original.json().description.replace("Searchable scope", "Revised scope"),
    },
    await csrf(admin),
  );
  expect(changed.statusCode, changed.body).toBe(200);
  expect(changed.json().values).toMatchObject({ feature_goal: "Stored independently", work_scope: "Revised scope" });
  const clone = await post("/api/v1/tickets/" + changed.json().key + "/clone", {
    version: changed.json().version,
    requestId: "clone-with-sections",
  });
  expect(clone.statusCode, clone.body).toBe(200);
  expect(clone.json().descriptionSections).toEqual({ work_scope: "Состав работ" });
  const clonedEdit = await admin.request(
    "PATCH",
    "/api/v1/tickets/" + clone.json().key,
    {
      version: clone.json().version,
      description: clone.json().description.replace("Revised scope", "Copy only"),
    },
    await csrf(admin),
  );
  expect(clonedEdit.statusCode, clonedEdit.body).toBe(200);
  expect(clonedEdit.json().values.work_scope).toBe("Copy only");
  expect((await admin.request("GET", "/api/v1/tickets/" + old.json().key)).json().values.work_scope).toBe(
    "Revised scope",
  );
});

test("headings in fenced Markdown are content, including during field redaction", () => {
  for (const fence of ["```", "````", "~~~"]) {
    const example = fence + "markdown\n## Scope\n# Example\n" + fence;
    const payload = "Before\n" + example + "\nAfter";
    const source = example + "\n\n## Scope\n\n" + payload + "\n\n## Next\n\nKeep";
    expect(readDescriptionSection(source, "Scope")).toBe(payload);
    expect(writeDescriptionSection(source, "Scope", "Replacement")).toBe(
      example + "\n\n## Scope\n\nReplacement\n\n## Next\n\nKeep",
    );
    const redacted = writeDescriptionSection(source, "Scope", "");
    expect(redacted).not.toContain("After");
    expect(redacted).toContain("## Next\n\nKeep");
  }
});

test("custom template fields retain literal text, zero and headings across a rename", async () => {
  const text = await post("/api/v1/fields", { name: "Код участка", key: "area_reference", kind: "text" });
  const numeric = await post("/api/v1/fields", { name: "Поправка", key: "area_offset", kind: "number" });
  expect(text.statusCode, text.body).toBe(201);
  expect(numeric.statusCode, numeric.body).toBe(201);
  const fieldId = text.json().id;
  const story = (await admin.request("GET", "/api/v1/ticket-types/type-story")).json<TicketType>();
  const configure = async (documentFieldIds: string[]) =>
    admin.request(
      "PATCH",
      "/api/v1/ticket-types/type-story",
      {
        fieldIds: [...story.fieldIds, fieldId, numeric.json().id],
        documentFieldIds,
      },
      await csrf(admin),
    );
  const initial = await configure([fieldId]);
  expect(initial.statusCode, initial.body).toBe(200);
  const input = {
    name: "Own template",
    descriptionFieldIds: [fieldId],
    description: "## Код участка\n\n",
    values: { area_reference: "0007", area_offset: 0 },
  };
  const url = "/api/v1/ticket-types/type-story/templates";
  expect((await post(url, input)).statusCode).toBe(400);
  expect((await configure([])).statusCode).toBe(200);
  const template = await post(url, input);
  expect(template.statusCode, template.body).toBe(201);
  expect(template.json().values).toEqual(input.values);
  const create = () =>
    post("/api/v1/tickets", {
      title: "Local section",
      spaceId: "space-production",
      typeId: "type-story",
      templateId: template.json().id,
    });
  const ticket = await create();
  expect(ticket.statusCode, ticket.body).toBe(201);
  expect(ticket.json()).toMatchObject({
    description: "## Код участка\n\n0007",
    descriptionSections: { area_reference: "Код участка" },
    values: input.values,
  });
  const renamed = await admin.request("PATCH", "/api/v1/fields/" + fieldId, { name: "Код объекта" }, await csrf(admin));
  expect(renamed.statusCode, renamed.body).toBe(200);
  expect((await create()).json().descriptionSections).toEqual({ area_reference: "Код объекта" });
  const before = await admin.request("GET", "/api/v1/tickets/" + ticket.json().key);
  expect(before.json().description).toBe(ticket.json().description);
  expect(before.json().descriptionSections).toEqual(ticket.json().descriptionSections);
});

test("space and board creation persist descriptions and keep template defaults when omitted", async () => {
  const { items: spaces } = (await admin.request("GET", "/api/v1/spaces")).json<{ items: Space[] }>();
  const { items: types } = (await admin.request("GET", "/api/v1/ticket-types")).json<{ items: TicketType[] }>();
  const spaceId = spaces.find((space) => space.slug === "core")!.id;
  const typeId = types.find((type) => type.key === "story")!.id;
  const boardResponse = await post("/api/v1/boards", { name: "Description check", query: "", spaceId });
  expect(boardResponse.statusCode, boardResponse.body).toBe(201);
  const board = boardResponse.json<Board>();
  for (const url of ["/api/v1/tickets", `/api/v1/boards/${board.id}/tickets`]) {
    const base = { spaceId, typeId, title: "Description check", templateId: "template-story" };
    const unwrap = (response: Awaited<ReturnType<typeof post>>) => {
      expect(response.statusCode, response.body).toBe(201);
      const body = response.json();
      return (body.ticket ?? body) as Ticket;
    };
    const fromTemplate = unwrap(await post(url, base));
    expect(fromTemplate.description).toContain("## Критерии приёмки");
    const description = "Первая строка\nВторая строка";
    const custom = unwrap(await post(url, { ...base, description }));
    expect(custom.description).toBe(description);
    expect(custom.descriptionSections).toEqual({});
    expect(custom.checklist.map((item) => item.text)).toEqual(fromTemplate.checklist.map((item) => item.text));
    const stored = (await admin.request("GET", `/api/v1/tickets/${custom.key}`)).json<Ticket>();
    expect(stored.description).toBe(description);
    for (const explicit of ["", "  \n\t", "## Цель фичи\n\nUser supplied goal\n"]) {
      expect(unwrap(await post(url, { ...base, description: explicit })).description).toBe(explicit);
    }
    expect(unwrap(await post(url, { ...base, description: "x".repeat(100_000) })).description).toHaveLength(100_000);
    for (const invalid of [{ text: "invalid" }, "x".repeat(100_001)]) {
      expect((await post(url, { ...base, description: invalid })).statusCode).toBe(400);
    }
  }
});

test("the full roadmap card renders each template field once and preserves user-authored Markdown", () => {
  const block = "A memo\n\n```md\n## Scope\nvisible\n```";
  const source = block + "\n\n## Scope\n\nvisible\n\n## Notes\n\nkeep this";
  expect(descriptionWithoutFields(source, [{ heading: "Scope", text: "visible" }])).toBe(
    block + "\n\n## Notes\n\nkeep this",
  );
  expect(descriptionWithoutFields(source, [{ heading: "Scope", text: "new" }])).toBe(source);
  expect(descriptionWithoutFields(source, [])).toBe(source);
});

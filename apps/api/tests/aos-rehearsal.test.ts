import { test, expect } from "vitest";
import { createApp } from "../src/app.js";
import { testConfig } from "../src/config.js";
import { signIn, csrf, type Client } from "./helpers.js";
import type { Attachment, UploadSession, IssuedProductSource } from "@yourtask/contracts";

const base = process.env.AOS_TEMP_PG;
const store = process.env.AOS_TEMP_BLOBS;
const phase = process.env.AOS_TEMP_PHASE;
const definition = {
  spaceId: "space-production",
  name: "Restored local product",
  unit: "orders",
  metric: "Payment",
  target: "200",
};
const title = "Local rehearsal file owner";
const sourceData = { id: "synthetic-01", amount: "0.25" };

async function upload(user: Client, key: string, content: string, previous?: Attachment) {
  const data = Buffer.from(content);
  const start = await user.request(
    "POST",
    "/api/v1/tickets/" + key + "/uploads",
    {
      name: "Инструкция.md",
      size: data.length,
      ...(previous ? { replacesId: previous.id, previousRevision: 1 } : {}),
    },
    await csrf(user),
  );
  expect(start.statusCode, start.body).toBe(201);
  const sent = await user.request("PUT", "/api/v1/uploads/" + start.json().id + "?offset=0", data, {
    ...(await csrf(user)),
    "content-type": "application/octet-stream",
  });
  expect(sent.statusCode, sent.body).toBe(200);
  return (sent.json() as UploadSession).attachment!;
}

test.skipIf(!base || !store || !phase)(
  "only isolated rehearsal • independent PG pools, one delivery and restored database + attachment revisions",
  async () => {
    const selected = new URL(base!);
    if (
      selected.hostname !== "127.0.0.1" ||
      !selected.port ||
      selected.search ||
      selected.pathname !== (phase === "seed" ? "/task" : "/task_restored") ||
      !["seed", "restored"].includes(phase!) ||
      !/^\/tmp\/tmp\.[a-zA-Z0-9]+\/task-(?:blobs|copy)$/.test(store!)
    )
      throw new Error("Only disposable local installation fixtures are allowed");
    const config = testConfig({ databaseUrl: selected.href, attachmentsPath: store!, seedTestData: phase === "seed" });
    const app = await createApp({ config, webRoot: "/nonexistent" });
    try {
      const admin = (await signIn(app, { login: "admin" })).user;
      const post = async (path: string, data: object) => admin.request("POST", path, data, await csrf(admin));
      const products = "/api/v1/tracked-products";
      const content = "# Вручную\n\n" + "Изменения.\n".repeat(12);
      const newer = content + "\n## Вторая версия\n";
      if (phase === "seed") {
        const ticket = await post("/api/v1/tickets", { title, typeId: "type-task", spaceId: definition.spaceId });
        expect(ticket.statusCode, ticket.body).toBe(201);
        const v1 = await upload(admin, ticket.json().key, content);
        await upload(admin, ticket.json().key, newer, v1);
        const product = await post(products, definition);
        expect(product.statusCode, product.body).toBe(201);
        const issued = await post(products + "/" + product.json().id + "/sources", {
          name: "fixture",
          kind: "sale",
          mode: "add",
        });
        expect(issued.statusCode).toBe(201);
        const handle = issued.json() as IssuedProductSource;
        const peer = await createApp({ config: { ...config, seedTestData: false }, webRoot: "/nonexistent" });
        try {
          const responses = await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
              (i % 2 === 0 ? app : peer).inject({
                method: "POST",
                url: new URL(handle.endpoint).pathname,
                headers: { authorization: "Bearer " + handle.secret },
                payload: sourceData,
              }),
            ),
          );
          expect(responses.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
          expect(responses.filter((r) => !r.json().repeated)).toHaveLength(1);
        } finally {
          await peer.close();
        }
      }
      const list = (await admin.request("GET", products)).json().items;
      expect(list).toHaveLength(1);
      const result = (await admin.request("GET", products + "/" + list[0].id)).json();
      expect(result).toMatchObject({ name: definition.name, value: "0.25" });
      expect(result.entries).toHaveLength(1);
      const row = (await app.db.prepare("SELECT key FROM tickets WHERE title=?").get(title)) as { key: string };
      const attachment = (await admin.request("GET", "/api/v1/tickets/" + row.key + "/attachments")).json()
        .items[0] as Attachment;
      expect(attachment.revision).toBe(2);
      expect((await admin.request("GET", attachment.url + "?version=1")).rawPayload).toEqual(Buffer.from(content));
      expect((await admin.request("GET", attachment.url)).rawPayload).toEqual(Buffer.from(newer));
    } finally {
      await app.close();
    }
  },
  60000,
);

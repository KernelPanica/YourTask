import { spawnSync } from "node:child_process";
import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { createTestApp, csrf, signIn } from "./helpers.js";
let app: FastifyInstance;
afterEach(async () => app?.close());
async function fixture(kind: "board" | "space") {
  app = await createTestApp();
  const admin = (await signIn(app, { login: "admin" })).user;
  const headers = await csrf(admin);
  async function send(method: string, url: string, body?: unknown, status = 200) {
    const response = await admin.request(method, url, body, headers);
    expect(response.statusCode, response.body).toBe(status);
    return response.json();
  }
  let createUrl = "/api/v1/spaces/space-production/templates";
  if (kind === "board") {
    const board = await send(
      "POST",
      "/api/v1/boards",
      { name: "Template source", query: "", spaceId: "space-production" },
      201,
    );
    createUrl = `/api/v1/boards/${board.id}/templates`;
  }
  const template = await send("POST", createUrl, { name: "Original template" }, 201);
  return { admin, headers, template, url: `/api/v1/${kind}-templates/${template.id}`, send };
}
for (const kind of ["board", "space"] as const) {
  test(`${kind} template PATCH rejects a stale editor and preserves the winner`, async () => {
    const { template, url, send } = await fixture(kind);
    const winner = await send("PATCH", url, { version: template.version, name: "Winner" });
    const stale = await send("PATCH", url, { version: template.version, name: "Stale editor" }, 409);
    expect(stale.code).toBe("version_conflict");
    expect(winner).toMatchObject({ name: "Winner", version: template.version + 1 });
    const listed = await send("GET", `/api/v1/${kind}-templates`);
    expect(listed.items.find((item: { id: string }) => item.id === template.id)).toMatchObject({
      name: "Winner",
      version: winner.version,
    });
  });
  test.skipIf(!process.env.TEST_POSTGRES_SUITE_URL)(
    `${kind} template PATCH fences an overlapping PostgreSQL route writer`,
    async () => {
      const { admin, headers, template, url, send } = await fixture(kind);
      const schema = (await app.db.prepare("SELECT current_schema() AS name").get()) as { name: string };
      const databaseUrl = new URL(process.env.TEST_POSTGRES_SUITE_URL!);
      databaseUrl.searchParams.set("options", `-csearch_path=${schema.name},public`);
      const prepare = app.db.prepare.bind(app.db);
      let raced = false;
      // Lose after reading version 1: a separate process commits a winning real
      // PATCH before this transaction's UPDATE (READ COMMITTED overlap).
      app.db.prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (sql.startsWith(`UPDATE ${kind}_templates SET`)) {
          const run = statement.run.bind(statement);
          statement.run = async (...args: unknown[]) => {
            if (!raced) {
              raced = true;
              const child = spawnSync(
                process.execPath,
                [
                  "--conditions",
                  "development",
                  "--import",
                  "tsx",
                  "--input-type=module",
                  "-e",
                  `
              import {createApp} from './src/app.ts';
              import {testConfig} from './src/config.ts';
              import {PostgresSliceDatabase} from '../../tools/database-postgres/client.mjs';
              const db=new PostgresSliceDatabase(process.env.TEMPLATE_DATABASE_URL);
              const app=await createApp({webRoot:'/nonexistent',config:testConfig({seedTestData:false}),databaseProbe:{database:db,migrate:()=>{}}});
              try {
                const result=await app.inject({method:'PATCH',url:process.env.TEMPLATE_ROUTE,headers:JSON.parse(process.env.TEMPLATE_HEADERS),payload:{version:1,name:'Concurrent winner'}});
                process.stdout.write(JSON.stringify({status:result.statusCode,body:result.json()}));
              } finally {await app.close();await db.close();}
            `,
                ],
                {
                  cwd: new URL("..", import.meta.url),
                  env: {
                    ...process.env,
                    TEMPLATE_DATABASE_URL: databaseUrl.href,
                    TEMPLATE_ROUTE: url,
                    TEMPLATE_HEADERS: JSON.stringify({ cookie: admin.jar.header(), ...headers }),
                  },
                  encoding: "utf8",
                  timeout: 20000,
                },
              );
              expect(child.error).toBeUndefined();
              expect(child.status, child.stderr).toBe(0);
              expect(JSON.parse(child.stdout)).toMatchObject({
                status: 200,
                body: { name: "Concurrent winner", version: 2 },
              });
            }
            return await run(...args);
          };
        }
        return statement;
      }) as typeof app.db.prepare;
      const stale = await send("PATCH", url, { version: template.version, name: "Overlapping stale editor" }, 409);
      expect(raced).toBe(true);
      expect(stale.code).toBe("version_conflict");
      const listed = await send("GET", `/api/v1/${kind}-templates`);
      expect(listed.items.find((item: { id: string }) => item.id === template.id)).toMatchObject({
        name: "Concurrent winner",
        version: 2,
      });
    },
  );
}

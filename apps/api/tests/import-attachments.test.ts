import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import { writeTaiga } from "../src/import/taiga-writer.js";
import { writeTaigaAttachments, type AttachmentImportOptions } from "../src/import/attachments.js";
import type { ImportEntry, TaigaAttachment } from "../src/import/model.js";
let db: Database;
let root: string;
let ids: Map<string, string>;
beforeEach(async () => {
  db = openDatabase(":memory:");
  await migrate(db);
  root = mkdtempSync(join(tmpdir(), "taiga-files-"));
  ids = await writeTaiga(
    db,
    {
      people: [{ sourceKey: "p", name: "Historical uploader" }],
      relations: [],
      attachments: [],
      tickets: [
        {
          sourceKey: "ticket",
          project: "General",
          ref: 1,
          legacyNumber: "General #1",
          aliases: [],
          spaceSlug: "production",
          typeKey: "task",
          title: "Imported",
          description: "",
          statusName: "Backlog",
          tags: [],
          assigneeKeys: [],
          watcherKeys: [],
          createdAt: 1,
          updatedAt: 1,
          historyIncomplete: true,
          comments: [],
          history: [],
        },
      ],
    },
    () => {},
  );
});
afterEach(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
});
const attachment = (body = "hello attachment"): TaigaAttachment => ({
  sourceKey: "a",
  ticketKey: "ticket",
  name: "hello.txt",
  authorKey: "p",
  createdAt: 20,
  inlineData: Buffer.from(body).toString("base64"),
});
const run = async (rows = [attachment()], options: AttachmentImportOptions = {}) => {
  const report: ImportEntry[] = [];
  await writeTaigaAttachments(db, rows, ids, root, (entry) => report.push(entry), options);
  return report;
};
const stored = async () =>
  (await db.prepare("SELECT * FROM attachments").get()) as {
    id: string;
    storage_key: string;
    name: string;
    created_at: number;
  };
const pathOf = (key: string) => join(root, "files", key.slice(0, 2), key);

test("writes real bytes using storage contract and historical metadata exactly once", async () => {
  expect((await run()).some((entry) => entry.state === "created")).toBe(true);
  const first = await stored();
  expect(first.created_at).toBe(20);
  expect(readFileSync(pathOf(first.storage_key), "utf8")).toBe("hello attachment");
  expect((await run()).some((entry) => entry.state === "unchanged")).toBe(true);
  expect((await stored()).id).toBe(first.id);
  expect(await db.prepare("SELECT count(*) n FROM attachments").get()).toEqual({ n: 1 });
  expect(await db.prepare("SELECT actor_id FROM ticket_history WHERE field = 'attachments'").get()).toEqual({
    actor_id: (
      (await db.prepare("SELECT target_id FROM import_records WHERE kind = 'person'").get()) as { target_id: string }
    ).target_id,
  });
});

test("decimal SUM results from PostgreSQL respect the exact ticket limit on retries", async () => {
  await db.prepare("UPDATE attachment_settings SET max_ticket_bytes = 12").run();
  const prepare = db.prepare.bind(db);
  // Return the same decimal strings as pg for SUM(bigint) on nonempty rows.
  const original = db.prepare;
  db.prepare = ((sql: string) =>
    prepare(sql.replace(/sum\((a\.)?size\) n/g, "CAST(sum($1size) AS TEXT) n"))) as Database["prepare"];
  try {
    const first = attachment("12345678");
    const second = { ...attachment("abcd"), sourceKey: "b" };
    expect((await run([first, second])).map((e) => e.state)).toEqual(["created", "created"]);
    expect((await run([first, second])).map((e) => e.state)).toEqual(["unchanged", "unchanged"]);
    expect((await run([{ ...attachment("x"), sourceKey: "c" }]))[0]?.message).toContain("ticket_size");
  } finally {
    db.prepare = original;
  }
});

test("source replacement commits new storage and then removes old bytes", async () => {
  await run();
  const first = await stored();
  expect((await run([attachment("updated attachment")])).some((entry) => entry.state === "updated")).toBe(true);
  const next = await stored();
  expect(next.id).toBe(first.id);
  expect(next.storage_key).not.toBe(first.storage_key);
  expect(readFileSync(pathOf(next.storage_key), "utf8")).toBe("updated attachment");
  expect(existsSync(pathOf(first.storage_key))).toBe(false);
});

test("local deletions and locally modified bytes are never overwritten", async () => {
  await run();
  const row = await stored();
  writeFileSync(pathOf(row.storage_key), "local bytes");
  expect((await run([attachment("source changed")])).some((entry) => entry.state === "loss")).toBe(true);
  expect(readFileSync(pathOf(row.storage_key), "utf8")).toBe("local bytes");
  await db.prepare("DELETE FROM attachments WHERE id = ?").run(row.id);
  await run();
  expect(await db.prepare("SELECT count(*) n FROM attachments").get()).toEqual({ n: 0 });
});

test("rejects missing bytes, mismatched content, bad base64, declared size and configured limits", async () => {
  expect((await run([{ ...attachment(), inlineData: "%%%" }]))[0]?.state).toBe("loss");
  const absent = attachment();
  delete absent.inlineData;
  absent.url = "https://example.test/file.txt";
  expect((await run([absent]))[0]?.state).toBe("loss");
  expect((await run([{ ...attachment(), name: "hello.png" }]))[0]?.state).toBe("loss");
  expect((await run([{ ...attachment(), size: 999 }]))[0]?.state).toBe("loss");
  await db.prepare("UPDATE attachment_settings SET max_file_bytes = 2").run();
  expect((await run())[0]?.state).toBe("loss");
  expect(await db.prepare("SELECT count(*) n FROM attachments").get()).toEqual({ n: 0 });
});

test("only mapped relative manifest files inside the root are read", async () => {
  const files = join(root, "manifest");
  mkdirSync(files);
  writeFileSync(join(files, "file.txt"), "manifest attachment");
  const row = attachment();
  delete row.inlineData;
  expect((await run([row], { manifest: { a: "../outside.txt" }, manifestRoot: files }))[0]?.state).toBe("loss");
  expect((await run([row], { manifest: { a: join(files, "file.txt") }, manifestRoot: files }))[0]?.state).toBe("loss");
  writeFileSync(join(root, "outside.txt"), "outside");
  symlinkSync(join(root, "outside.txt"), join(files, "escape.txt"));
  expect((await run([row], { manifest: { a: "escape.txt" }, manifestRoot: files }))[0]?.state).toBe("loss");
  expect(
    (await run([row], { manifest: { a: "file.txt" }, manifestRoot: files })).some((entry) => entry.state === "created"),
  ).toBe(true);
  expect(readFileSync(pathOf((await stored()).storage_key), "utf8")).toBe("manifest attachment");
});

test("SQL failure rolls back attachment replacement and removes staged bytes", async () => {
  await run();
  const first = await stored();
  const report: ImportEntry[] = [];
  await db.exec(
    "CREATE TRIGGER fail_attachment_history BEFORE INSERT ON ticket_history WHEN NEW.field = 'attachments' BEGIN SELECT RAISE(ABORT, 'injected failure'); END",
  );
  await expect(
    async () => await writeTaigaAttachments(db, [attachment("replacement")], ids, root, (entry) => report.push(entry)),
  ).rejects.toThrow("injected failure");
  expect((await stored()).storage_key).toBe(first.storage_key);
  expect(readFileSync(pathOf(first.storage_key), "utf8")).toBe("hello attachment");
  const all = readdirSync(join(root, "files"), { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.isFile(),
  );
  expect(all).toHaveLength(1);
  expect(report).toEqual([]);
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { migrate, openDatabase, type Database } from "../src/db/index.js";
import type { ImportEntry, TaigaImport, TaigaTicket } from "../src/import/model.js";
import { writeTaiga } from "../src/import/taiga-writer.js";

async function snapshot(db: Database) {
  const tables = [
    "spaces",
    "users",
    "tickets",
    "ticket_history",
    "ticket_comments",
    "ticket_people",
    "ticket_numbers",
    "import_records",
  ];
  return Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [table, await db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]),
    ),
  );
}
async function seedActor(db: Database) {
  await db
    .prepare(
      "INSERT INTO users (id,name,email,role,locale,is_test,catalog_match,created_at,updated_at) VALUES ('reconcile-admin','Synthetic reviewer','reviewer@example.test','superadmin','en',0,'subject',1,1)",
    )
    .run();
}

test("SQLite dry-run report reconciles explicit missing source records and roadmap rows without touching its fresh source", async () => {
  const directory = mkdtempSync(join(tmpdir(), "yourtask-reconciliation-fixture-"));
  const dbPath = join(directory, "source.sqlite");
  const db = openDatabase(dbPath);
  try {
    await migrate(db);
    await seedActor(db);
    const source = join(directory, "invented-taiga.json"),
      config = join(directory, "invented-options.json"),
      roadmap = join(directory, "invented-roadmap.json"),
      report = join(directory, "new-report.json");
    const at = "2024-01-02T03:04:05Z";
    writeFileSync(
      source,
      JSON.stringify({
        name: "General",
        slug: "general",
        tasks: [
          {
            ref: 11,
            subject: "Synthetic alpha",
            status: "Creation",
            created_date: at,
            history: [
              {
                id: 101,
                created_at: at,
                comment: "Visible synthetic context",
                diff: { status: ["Backlog", "Creation"] },
              },
            ],
          },
          { ref: 12, subject: "Synthetic snapshot only", status: "Creation", created_date: at },
          {
            ref: 13,
            subject: "Explicitly rejected fixture",
            status: "Unmapped fixture state",
            created_date: at,
            comments: [{ id: 103, created_at: at, comment: "Unimported synthetic comment" }],
          },
        ],
      }),
    );
    writeFileSync(
      config,
      JSON.stringify({
        namespace: "reconciliation-fixture",
        profile: "aos-legacy",
        statusMap: { General: { Backlog: "Backlog", Creation: "Creation" } },
      }),
    );
    writeFileSync(
      roadmap,
      JSON.stringify({
        rows: [
          {
            id: "r-alpha",
            project: "General",
            ref: 11,
            startDate: "2026-12-01",
            endDate: "2026-12-08",
            size: "M",
            group: "Synthetic planning",
          },
          { id: "r-missing", project: "General", ref: 999, startDate: "2026-12-01" },
        ],
      }),
    );
    const before = await snapshot(db);
    const child = spawnSync(
      process.execPath,
      [
        "--conditions",
        "development",
        "--import",
        "tsx",
        resolve("src/import/cli.ts"),
        "--db",
        dbPath,
        "--taiga",
        source,
        "--roadmap",
        roadmap,
        "--actor",
        "reconcile-admin",
        "--config",
        config,
        "--report",
        report,
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "test" } },
    );
    expect(child.error).toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    const result = JSON.parse(readFileSync(report, "utf8")) as {
      mode: string;
      reconciliation: Record<string, { source: number; present: number; missing: string[] }>;
      entries: ImportEntry[];
    };
    expect(result.mode).toBe("dry-run");
    expect(result.reconciliation.ticket).toMatchObject({ source: 3, present: 2 });
    expect(result.reconciliation.ticket!.missing).toHaveLength(1);
    expect(result.reconciliation.comment).toMatchObject({ source: 2, present: 1 });
    expect(result.reconciliation.comment!.missing).toHaveLength(1);
    for (const kind of ["ticket", "comment"]) {
      const missing = result.reconciliation[kind]!.missing;
      expect(
        result.entries
          .filter((entry) => entry.kind === kind && missing.includes(entry.sourceKey))
          .every((entry) => entry.state === "loss" || entry.state === "skipped"),
      ).toBe(true);
    }
    const rows = result.entries.filter((entry) => entry.kind === "roadmap");
    // One row may emit both a review loss and a successful metadata update.
    expect(rows).toHaveLength(3);
    expect(rows.filter((entry) => entry.state === "loss")).toEqual([
      expect.objectContaining({ message: expect.stringContaining("no compatible size scale") }),
    ]);
    expect(rows.filter((entry) => entry.state === "updated")).toHaveLength(1);
    expect(rows.filter((entry) => entry.state === "skipped")).toHaveLength(1);
    expect(
      result.entries.some(
        (entry) => entry.kind === "history" && entry.state === "loss" && entry.message?.includes("snapshot"),
      ),
    ).toBe(true);
    expect(await snapshot(db)).toEqual(before);
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

const sourceTicket = (sourceKey: string, ref: number): TaigaTicket => ({
  sourceKey,
  project: "General",
  ref,
  legacyNumber: `General #${ref}`,
  aliases: [`General #${ref}`],
  spaceSlug: "production",
  typeKey: "task",
  title: `Synthetic ${ref}`,
  description: "Invented reconciliation fixture",
  statusName: "Creation",
  tags: [],
  assigneeKeys: ["source-active", "source-former"],
  watcherKeys: [],
  createdByKey: "source-active",
  createdAt: 100 + ref,
  updatedAt: 400,
  historyIncomplete: false,
  comments: [],
  history: [],
});

test("source roster, assignment history, comments and numbering reconcile in memory; absent history is flagged and spaces never implicitly merged", async () => {
  const db = openDatabase(":memory:");
  try {
    await migrate(db);
    await db
      .prepare(
        "INSERT INTO users (id,name,email,role,locale,is_test,catalog_match,yourspace_subject,created_at,updated_at) VALUES ('catalog-active','Active roster member','active@example.test','member','en',0,'subject','ys-synthetic-active',1,1)",
      )
      .run();
    const catalogBefore = await db.prepare("SELECT * FROM users WHERE id='catalog-active'").get();
    const complete = sourceTicket("fixture:11", 11),
      incomplete = sourceTicket("fixture:12", 12);
    complete.comments = [
      {
        sourceKey: "fixture:comment:1",
        authorKey: "source-former",
        body: "Exact synthetic source comment",
        createdAt: 275,
      },
    ];
    complete.history = [
      {
        sourceKey: "fixture:history:status",
        actorKey: "source-former",
        at: 200,
        field: "status",
        from: "Backlog",
        to: "Creation",
      },
      {
        sourceKey: "fixture:history:assignment",
        actorKey: "source-active",
        at: 250,
        field: "assigned_to",
        from: "source-former",
        to: "source-active",
      },
    ];
    incomplete.historyIncomplete = true;
    const input: TaigaImport = {
      people: [
        { sourceKey: "source-active", name: "Source display alias", email: "active@example.test" },
        { sourceKey: "source-former", name: "Former synthetic member", email: "former@example.test" },
      ],
      tickets: [complete, incomplete],
      relations: [],
      attachments: [],
    };
    const entries: ImportEntry[] = [];
    const ids = await writeTaiga(db, input, (entry) => entries.push(entry), {
      peopleMap: { "source-active": "catalog-active" },
    });
    expect(ids.size).toBe(2);
    expect(await db.prepare("SELECT * FROM users WHERE id='catalog-active'").get()).toEqual(catalogBefore);
    const former = (await db
      .prepare("SELECT id,name,deactivated_at FROM users WHERE email='former@example.test'")
      .get()) as { id: string; name: string; deactivated_at: number };
    expect(former.name).toBe("Former synthetic member");
    expect(former.deactivated_at).toBeGreaterThan(0);
    expect(await db.prepare("SELECT count(*) n FROM users").get()).toEqual({ n: 2 });
    expect(
      await db
        .prepare("SELECT user_id,role,position FROM ticket_people WHERE ticket_id=? ORDER BY position")
        .all(ids.get(complete.sourceKey)),
    ).toEqual([
      { user_id: "catalog-active", role: "assignee", position: 0 },
      { user_id: former.id, role: "assignee", position: 1 },
    ]);
    const event = (await db
      .prepare("SELECT at,actor_id,from_value,to_value FROM ticket_history WHERE ticket_id=? AND field='assigned_to'")
      .get(ids.get(complete.sourceKey))) as { at: number; actor_id: string; from_value: string; to_value: string };
    expect(event.at).toBe(250);
    expect(event.actor_id).toBe("catalog-active");
    expect(JSON.parse(event.from_value).raw).toBe("source-former");
    expect(JSON.parse(event.to_value).raw).toBe("source-active");
    expect(await db.prepare("SELECT author_id,author_name,body,created_at FROM ticket_comments").get()).toEqual({
      author_id: former.id,
      author_name: former.name,
      body: "Exact synthetic source comment",
      created_at: 275,
    });
    expect(
      await db
        .prepare("SELECT legacy_number,history_incomplete,status_changed_at FROM tickets WHERE id=?")
        .get(ids.get(complete.sourceKey)),
    ).toEqual({ legacy_number: "General #11", history_incomplete: 0, status_changed_at: 200 });
    expect(
      await db.prepare("SELECT alias FROM import_ticket_aliases WHERE ticket_id=?").get(ids.get(complete.sourceKey)),
    ).toEqual({ alias: "General #11" });
    expect(
      await db.prepare("SELECT number FROM ticket_numbers WHERE ticket_id=?").get(ids.get(complete.sourceKey)),
    ).toEqual({ number: "1" });
    // This is the existing marked snapshot baseline, not a reconstructed transition date.
    expect(
      await db
        .prepare("SELECT history_incomplete,status_changed_at FROM tickets WHERE id=?")
        .get(ids.get(incomplete.sourceKey)),
    ).toEqual({ history_incomplete: 1, status_changed_at: incomplete.createdAt });
    expect(
      await db
        .prepare("SELECT count(*) n FROM ticket_history WHERE ticket_id=? AND field='assigned_to'")
        .get(ids.get(incomplete.sourceKey)),
    ).toEqual({ n: 0 });
    expect(
      await db
        .prepare("SELECT count(*) n FROM import_records WHERE kind='history' AND target_id=?")
        .get(ids.get(incomplete.sourceKey)),
    ).toEqual({ n: 0 });
    expect(
      entries.some(
        (entry) => entry.kind === "history" && entry.sourceKey === incomplete.sourceKey && entry.state === "loss",
      ),
    ).toBe(true);
    const beforeMerge = await snapshot(db),
      mergeEntries: ImportEntry[] = [];
    await expect(
      writeTaiga(db, { people: [], tickets: [], relations: [], attachments: [] }, (entry) => mergeEntries.push(entry), {
        createSpaces: true,
        projectMap: { "Invented A": { spaceSlug: "production" }, "Invented B": { spaceSlug: "production" } },
      }),
    ).rejects.toThrow("Projects must use separate spaces");
    expect(mergeEntries).toEqual([]);
    expect(await snapshot(db)).toEqual(beforeMerge);
  } finally {
    await db.close();
  }
});

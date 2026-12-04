import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import BetterSqlite3 from "better-sqlite3";
import { eq, or, sql } from "drizzle-orm";
import { migrate, openDatabase, orm, type Database } from "../db/index.js";
import { users } from "../db/schema.js";
import { writeTaigaAttachments } from "./attachments.js";
import type { ImportEntry, TaigaImport, TaigaOptions } from "./model.js";
import { importRoadmap, readOdsRoadmap, type RoadmapOptions } from "./roadmap.js";
import { writeTaiga } from "./taiga-writer.js";
import { normalizeTaiga } from "./taiga.js";

interface ImportConfiguration extends TaigaOptions {
  peopleMap?: Record<string, string>;
  roadmap?: Pick<RoadmapOptions, "absenceSpaceId" | "defaultProject" | "rowKeys">;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const recordTargets = {
  ticket: "tickets",
  comment: "ticket_comments",
  attachment: "attachments",
} as const;

function reconcile(db: Database, data: TaigaImport, entries: ImportEntry[]) {
  const normalizedKeys = {
    ticket: data.tickets.map((ticket) => ticket.sourceKey),
    comment: data.tickets.flatMap((ticket) => ticket.comments.map((comment) => comment.sourceKey)),
    attachment: data.attachments.map((attachment) => attachment.sourceKey),
  };
  const applicable: Record<keyof typeof recordTargets, string> = {
    ticket: "target.deleted_at IS NULL AND target.purged_at IS NULL",
    comment: "target.deleted_at IS NULL",
    attachment: "1",
  };
  return Object.fromEntries(
    (Object.keys(recordTargets) as (keyof typeof recordTargets)[]).map((kind) => {
      const table = recordTargets[kind];
      const sources = new Set([
        ...normalizedKeys[kind],
        ...entries.filter((entry) => entry.kind === kind).map((entry) => entry.sourceKey),
      ]);
      const locate = db.prepare(
        `SELECT target.id FROM import_records AS record JOIN ${table} AS target ON target.id = record.target_id
          WHERE record.kind = ? AND record.source_key = ? AND ${applicable[kind]}`,
      );
      const missing = [...sources].filter((sourceKey) => !locate.get(kind, sourceKey));
      return [kind, { source: sources.size, present: sources.size - missing.length, missing }];
    }),
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" },
      taiga: { type: "string", multiple: true, default: [] },
      roadmap: { type: "string" },
      "roadmap-sheet": { type: "string" },
      config: { type: "string" },
      actor: { type: "string" },
      assets: { type: "string" },
      attachments: { type: "string" },
      report: { type: "string" },
      apply: { type: "boolean", default: false },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(
      "import:taiga --db FILE [--taiga PROJECT.json ...] [--roadmap FILE --actor ADMIN [--roadmap-sheet NAME]] [--config FILE] [--assets MANIFEST.json] [--attachments DIR] [--report NEW.json] [--apply]\nDefaults to an isolated dry run. --apply writes to the specified database.\n",
    );
    return;
  }
  if (!values.db || (!values.taiga.length && !values.roadmap))
    throw new Error("Provide --db and at least one --taiga or --roadmap input");
  const dbPath = realpathSync(values.db);
  const config = values.config ? readJson<ImportConfiguration>(values.config) : {};
  const projects = values.taiga.flatMap((path) => readJson<unknown[]>(path));
  const manifest = values.assets ? readJson<Record<string, string>>(values.assets) : undefined;
  const roadmap = values.roadmap
    ? values.roadmap.toLowerCase().endsWith(".ods")
      ? readOdsRoadmap(values.roadmap, values["roadmap-sheet"])
      : values.roadmap.toLowerCase().endsWith(".csv")
        ? readFileSync(values.roadmap, "utf8")
        : readJson<unknown>(values.roadmap)
    : undefined;
  if (roadmap !== undefined && !values.actor)
    throw new Error("Roadmap import requires --actor with a superadmin ID or email");
  const keyPrefix = process.env.YOURTASK_KEY_PREFIX ?? "AOS";
  const entries: ImportEntry[] = [];
  const report = (entry: ImportEntry) => entries.push(entry);
  const data = normalizeTaiga(projects, config, report);
  const workspace = values.apply ? undefined : mkdtempSync(join(tmpdir(), "yourtask-import-"));
  let db: Database | undefined;
  let reportFile: number | undefined;
  try {
    if (values.report) reportFile = openSync(values.report, "wx", 0o600);
    const targetPath = workspace ? join(workspace, "import.sqlite") : dbPath;
    if (workspace) {
      const source = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
      try {
        await source.backup(targetPath);
      } finally {
        source.close();
      }
    }
    db = openDatabase(targetPath);
    migrate(db);
    const admins = values.actor
      ? orm(db)
          .select()
          .from(users)
          .where(or(eq(users.id, values.actor), sql`lower(${users.email}) = lower(${values.actor})`))
          .all()
      : [];
    const actor =
      admins.length === 1 && admins[0]?.role === "superadmin" && admins[0].deactivatedAt === null
        ? admins[0]
        : undefined;
    if (roadmap !== undefined && !actor) throw new Error("Roadmap import requires a unique active superadmin");
    const ticketIds = writeTaiga(db, data, report, {
      keyPrefix,
      ...(config.peopleMap ? { peopleMap: config.peopleMap } : {}),
    });
    const storageRoot = resolve(
      values.attachments ?? process.env.YOURTASK_ATTACHMENTS_PATH ?? join(dirname(dbPath), "attachments"),
    );
    writeTaigaAttachments(
      db,
      data.attachments,
      ticketIds,
      workspace ? join(workspace, "attachments") : storageRoot,
      report,
      {
        ...(manifest && values.assets ? { manifest, manifestRoot: dirname(realpathSync(values.assets)) } : {}),
        ...(workspace ? { existingStorageRoot: storageRoot } : {}),
      },
    );
    if (roadmap !== undefined && actor)
      importRoadmap(db, roadmap, report, {
        ...config.roadmap,
        actor,
        keyPrefix,
        namespace: config.namespace ?? "taiga",
        ...(config.peopleMap ? { peopleMap: config.peopleMap } : {}),
      });
    const summary: Record<string, Record<string, number>> = {};
    for (const { kind, state } of entries) {
      const counts = (summary[kind] ??= {});
      counts[state] = (counts[state] ?? 0) + 1;
    }
    const result =
      JSON.stringify(
        { mode: values.apply ? "apply" : "dry-run", summary, reconciliation: reconcile(db, data, entries), entries },
        null,
        2,
      ) + "\n";
    if (reportFile !== undefined) writeFileSync(reportFile, result);
    else process.stdout.write(result);
  } catch (error) {
    if (reportFile !== undefined)
      writeFileSync(
        reportFile,
        JSON.stringify({ mode: values.apply ? "apply" : "dry-run", failed: true, entries }, null, 2) + "\n",
      );
    throw error;
  } finally {
    if (reportFile !== undefined) closeSync(reportFile);
    db?.close();
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Import failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});

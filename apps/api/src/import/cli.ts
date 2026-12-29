import { filterSeries, mapSeries } from "../db/series.js";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { eq, or, sql } from "drizzle-orm";
import { migrate, openDatabase, orm, type Database } from "../db/index.js";
import { resolveTicketPrefix } from "../tickets/key-prefix.js";
import { users } from "../db/schema.js";
import { writeTaigaAttachments } from "./attachments.js";
import type { ImportEntry, TaigaImport, TaigaOptions } from "./model.js";
import { importRoadmap, readOdsRoadmap, type RoadmapOptions } from "./roadmap.js";
import { writeTaiga } from "./taiga-writer.js";
import { normalizeTaiga, previewTaiga } from "./taiga.js";

interface ImportConfiguration extends TaigaOptions {
  peopleMap?: Record<string, string>;
  spacePeopleMap?: Record<string, string>;
  pendingSpacePeople?: string[];
  roadmap?: Pick<RoadmapOptions, "absenceSpaceId" | "defaultProject" | "rowKeys">;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const recordTargets = {
  ticket: "tickets",
  comment: "ticket_comments",
  attachment: "attachments",
} as const;

async function reconcile(db: Database, data: TaigaImport, entries: ImportEntry[]) {
  const normalizedKeys = {
    ticket: data.tickets.map((ticket) => ticket.sourceKey),
    comment: data.tickets.flatMap((ticket) => ticket.comments.map((comment) => comment.sourceKey)),
    attachment: data.attachments.map((attachment) => attachment.sourceKey),
  };
  const applicable: Record<keyof typeof recordTargets, string> = {
    ticket: "target.deleted_at IS NULL AND target.purged_at IS NULL",
    comment: "target.deleted_at IS NULL",
    attachment: "1 = 1",
  };
  return Object.fromEntries(
    await mapSeries(Object.keys(recordTargets) as (keyof typeof recordTargets)[], async (kind) => {
      const table = recordTargets[kind];
      const sources = new Set([
        ...normalizedKeys[kind],
        ...entries.filter((entry) => entry.kind === kind).map((entry) => entry.sourceKey),
      ]);
      const locate = db.prepare(
        `SELECT target.id FROM import_records AS record JOIN ${table} AS target ON target.id = record.target_id
          WHERE record.kind = ? AND record.source_key = ? AND ${applicable[kind]}`,
      );
      const missing = await filterSeries([...sources], async (sourceKey) => !(await locate.get(kind, sourceKey)));
      return [kind, { source: sources.size, present: sources.size - missing.length, missing }];
    }),
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" },
      "database-url-env": { type: "string" },
      taiga: { type: "string", multiple: true, default: [] },
      roadmap: { type: "string" },
      "roadmap-sheet": { type: "string" },
      config: { type: "string" },
      actor: { type: "string" },
      assets: { type: "string" },
      attachments: { type: "string" },
      report: { type: "string" },
      preview: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(
      "import:taiga --preview --taiga PROJECT.json [--config FILE] (read-only preview, no database)\nimport:taiga (--db FILE | --database-url-env NAME) [--taiga PROJECT.json ...] [--roadmap FILE --actor ADMIN [--roadmap-sheet NAME]] [--config FILE] [--assets MANIFEST.json] [--attachments DIR] [--report NEW.json] [--apply]\nSQLite defaults to an isolated dry run. PostgreSQL requires --apply and --attachments; rehearse on a pg_dump/pg_restore copy with copied attachment storage. --apply writes to the specified database.\n",
    );
    return;
  }
  if (values.preview) {
    if (!values.taiga.length) throw new Error("--preview requires at least one --taiga input");
    if (values.apply || values.roadmap)
      throw new Error("--preview only reads Taiga JSON; it cannot be combined with --apply or --roadmap");
    const config = values.config ? readJson<ImportConfiguration>(values.config) : {};
    const entries: ImportEntry[] = [];
    const projects = values.taiga.flatMap((path) => readJson<unknown[]>(path));
    const data = normalizeTaiga(projects, config, (entry) => entries.push(entry));
    process.stdout.write(
      JSON.stringify({
        preview: true,
        projects: previewTaiga(projects, config),
        entries,
        tickets: data.tickets.map((ticket) => ({
          sourceKey: ticket.sourceKey,
          project: ticket.project,
          statusName: ticket.statusName,
          spaceSlug: ticket.spaceSlug,
        })),
      }) + "\n",
    );
    return;
  }
  if (
    (!values.db && !values["database-url-env"]) ||
    (values.db && values["database-url-env"]) ||
    (!values.taiga.length && !values.roadmap)
  )
    throw new Error("Provide exactly one of --db or --database-url-env and at least one --taiga or --roadmap input");
  const urlVariable = values["database-url-env"];
  const databaseUrl = urlVariable ? process.env[urlVariable]?.trim() : undefined;
  if (urlVariable) {
    if (!databaseUrl) throw new Error("The --database-url-env variable is empty or unset");
    let valid = false;
    try {
      const url = new URL(databaseUrl);
      valid = ["postgres:", "postgresql:"].includes(url.protocol) && !!url.hostname;
    } catch {}
    if (!valid) throw new Error("The --database-url-env variable must contain a PostgreSQL URL");
    if (!values.apply)
      throw new Error(
        "PostgreSQL dry run is not supported. Use pg_dump/pg_restore to create an isolated database copy, copy attachment storage, then use --apply --attachments COPY_DIR against that copy.",
      );
    if (!values.attachments)
      throw new Error(
        "PostgreSQL import requires an explicit --attachments directory; use copied storage for a rehearsal",
      );
  }
  const dbPath = values.db ? realpathSync(values.db) : "";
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
      const { default: BetterSqlite3 } = await import("better-sqlite3");
      const source = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
      try {
        await source.backup(targetPath);
      } finally {
        source.close();
      }
    }
    db = openDatabase(targetPath, databaseUrl);
    await migrate(db);
    const keyPrefix = await resolveTicketPrefix(db, process.env.YOURTASK_KEY_PREFIX);
    const admins = values.actor
      ? await orm(db)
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
    const ticketIds = await writeTaiga(db, data, report, {
      keyPrefix,
      ...(config.createSpaces !== undefined ? { createSpaces: config.createSpaces } : {}),
      ...(config.namespace ? { namespace: config.namespace } : {}),
      ...(config.projectMap ? { projectMap: config.projectMap } : {}),
      ...(config.peopleMap ? { peopleMap: config.peopleMap } : {}),
      ...(config.spacePeopleMap ? { spacePeopleMap: config.spacePeopleMap } : {}),
      ...(config.pendingSpacePeople ? { pendingSpacePeople: config.pendingSpacePeople } : {}),
    });
    const storageRoot = resolve(
      values.attachments ?? process.env.YOURTASK_ATTACHMENTS_PATH ?? join(dirname(dbPath), "attachments"),
    );
    await writeTaigaAttachments(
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
      await importRoadmap(db, roadmap, report, {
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
        {
          mode: values.apply ? "apply" : "dry-run",
          summary,
          reconciliation: await reconcile(db, data, entries),
          entries,
        },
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
    if (db) await db.close();
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Import failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});

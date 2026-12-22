import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FieldValue, TicketPatch } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";
import { visibleSql } from "../directory/common.js";
import { ticketService } from "../tickets/service.js";
import { historyService } from "../tickets/history.js";
import type { ReportImport } from "./model.js";

/** Roadmap parsing is deliberately local: callers provide an exported sheet, never a live write target. */
export interface RoadmapIssue {
  row: number;
  code: string;
  message: string;
}
export interface RoadmapRow {
  row: number;
  sourceId: string | null;
  project: string | null;
  ref: number | null;
  key: string | null;
  title: string;
  kind: "ticket" | "absence";
  person: string | null;
  reason: string | null;
  startDate: string | null;
  endDate: string | null;
  size: "S" | "M" | "L" | null;
  group: string | null;
  reviewRequired: boolean;
}
export interface RoadmapInput {
  sourceId: string;
  rows: unknown[][];
  /** Zero-based row containing headers; earlier rows may contain presentation headings. */
  headerRow?: number;
  /** Explicit mappings from canonical field names to exact exported header labels. */
  columns?: Partial<Record<RoadmapColumn, string>>;
}
type RoadmapColumn =
  | "id"
  | "project"
  | "ref"
  | "key"
  | "title"
  | "kind"
  | "person"
  | "reason"
  | "start"
  | "end"
  | "size"
  | "group";
const aliases: Record<RoadmapColumn, string[]> = {
  id: ["id", "source id", "row id", "идентификатор"],
  project: ["project", "проект", "проект taiga"],
  ref: ["taiga", "taiga ref", "ref", "номер taiga", "ссылка taiga"],
  key: ["key", "ticket", "t-number", "номер", "ключ", "тикет"],
  title: ["title", "name", "task", "название", "задача", "наименование"],
  kind: ["type", "kind", "тип"],
  person: ["person", "assignee", "сотрудник", "участник", "исполнитель"],
  reason: ["reason", "причина"],
  start: ["start", "start date", "начало", "дата начала", "старт"],
  end: ["end", "end date", "окончание", "дата окончания", "конец", "финиш"],
  size: ["size", "размер", "оценка"],
  group: ["group", "группа", "команда", "группировка"],
};
const string = (value: unknown): string => (value == null ? "" : String(value).trim());
const normalize = (value: unknown): string => string(value).toLocaleLowerCase("ru").replace(/\s+/g, " ");

function date(value: unknown): string | null {
  const text = string(value);
  if (!text) return null;
  let iso = text;
  const local = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text);
  if (local) iso = `${local[3]}-${local[2]!.padStart(2, "0")}-${local[1]!.padStart(2, "0")}`;
  // Google Sheets' numeric date serials use the 1899-12-30 epoch. Only explicit numeric cells qualify.
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0 && value < 2958466)
    iso = new Date(Date.UTC(1899, 11, 30) + value * 86400000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(Date.parse(iso))) return null;
  return new Date(iso).toISOString().slice(0, 10) === iso ? iso : null;
}

export function parseRoadmap(input: RoadmapInput): { rows: RoadmapRow[]; issues: RoadmapIssue[] } {
  const issues: RoadmapIssue[] = [];
  const headerRow = input.headerRow ?? 0;
  const headers = input.rows[headerRow]?.map(normalize) ?? [];
  const columns = {} as Record<RoadmapColumn, number>;
  for (const field of Object.keys(aliases) as RoadmapColumn[]) {
    const names = input.columns?.[field] ? [normalize(input.columns[field])] : aliases[field];
    const indices = headers.flatMap((header, index) => (names.includes(header) ? [index] : []));
    columns[field] = indices.length === 1 ? indices[0]! : -1;
    if (indices.length > 1)
      issues.push({ row: headerRow + 1, code: "ambiguous_column", message: `Choose one column for ${field}` });
  }
  const rows: RoadmapRow[] = [];
  const seen = new Map<string, number>();
  for (let index = headerRow + 1; index < input.rows.length; index++) {
    const cells = input.rows[index]!;
    if (!cells.some((cell) => string(cell))) continue;
    const row = index + 1;
    const cell = (field: RoadmapColumn) => cells[columns[field]];
    const value = (field: RoadmapColumn) => string(cell(field));
    const issue = (code: string, message: string) => issues.push({ row, code, message });
    const kind = /^(absence|отсутствие|отсутствия)$/i.test(value("kind")) ? "absence" : "ticket";
    const sourceId = value("id") || null;
    if (sourceId && seen.has(sourceId)) {
      issue("duplicate_identity", "Duplicate source row identity");
      issues.push({ row: seen.get(sourceId)!, code: "duplicate_identity", message: "Duplicate source row identity" });
    }
    if (sourceId) seen.set(sourceId, row);
    if (kind === "absence" && !sourceId)
      issue("missing_stable_id", "Absence requires a persistent source row identity");
    const startDate = date(cell("start"));
    const endDate = date(cell("end"));
    for (const field of ["start", "end"] as const)
      if (value(field) && !(field === "start" ? startDate : endDate)) issue("invalid_date", `Invalid ${field} date`);
    if (startDate && endDate && startDate > endDate) issue("invalid_period", "Start is after end");
    if (kind === "absence" && (!startDate || !endDate)) issue("missing_period", "Absence requires both dates");
    const sizeText = value("size").toUpperCase();
    const size = sizeText === "S" || sizeText === "M" || sizeText === "L" ? sizeText : null;
    if (sizeText && !size) issue("unsupported_size", "Size is not S, M or L");
    const refText = value("ref");
    const refMatch = /^(?:#|T-)?(\d+)$/i.exec(refText);
    const ref =
      refMatch && Number.isSafeInteger(Number(refMatch[1])) && Number(refMatch[1]) > 0 ? Number(refMatch[1]) : null;
    if (refText && !ref) issue("invalid_reference", "Taiga reference requires an explicit project and positive number");
    const keyText = value("key");
    const key = /^[A-Z][A-Z0-9]*-\d+$/i.test(keyText) ? keyText.toUpperCase() : null;
    if (keyText && !key) issue("invalid_key", "Unrecognized ticket key");
    rows.push({
      row,
      sourceId,
      project: value("project") || null,
      ref,
      key,
      title: value("title"),
      kind,
      person: value("person") || null,
      reason: kind === "absence" ? value("reason") || null : null,
      startDate,
      endDate,
      size,
      group: value("group") || null,
      reviewRequired: size !== null,
    });
  }
  return { rows, issues };
}

/** RFC 4180 quoted fields, including line breaks; delimiter may be explicitly selected. */
function csvRows(csv: string, delimiter = ","): string[][] {
  if (delimiter.length !== 1) throw new Error("Roadmap delimiter must be one character");
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (char === '"') {
      if (quoted && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (quoted || !cell) quoted = !quoted;
      else throw new Error("Invalid quoted roadmap field");
    } else if (!quoted && (char === delimiter || char === "\n" || char === "\r")) {
      row.push(cell);
      cell = "";
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === "\r" && csv[i + 1] === "\n") i++;
      }
    } else cell += char;
  }
  if (quoted) throw new Error("Unclosed quoted roadmap field");
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

export function readRoadmapInput(value: unknown, sourceId: string): RoadmapInput {
  if (typeof value === "string") return { sourceId, rows: csvRows(value.replace(/^\uFEFF/, "")) };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a roadmap export");
  const object = value as Record<string, unknown>;
  const columns = object.columns as RoadmapInput["columns"];
  const headerRow = object.headerRow === undefined ? 0 : Number(object.headerRow);
  if (!Number.isSafeInteger(headerRow) || headerRow < 0) throw new Error("Invalid roadmap header row");
  if (typeof object.csv === "string")
    return {
      sourceId,
      rows: csvRows(object.csv, typeof object.delimiter === "string" ? object.delimiter : ","),
      ...(columns ? { columns } : {}),
      headerRow,
    };
  const rows = object.rows ?? object.values;
  if (!Array.isArray(rows)) throw new Error("Roadmap export requires rows");
  if (rows.every(Array.isArray)) return { sourceId, rows, ...(columns ? { columns } : {}), headerRow };
  const fields: Record<RoadmapColumn, string> = {
    id: "id",
    project: "project",
    ref: "ref",
    key: "key",
    title: "title",
    kind: "kind",
    person: "person",
    reason: "reason",
    start: "startDate",
    end: "endDate",
    size: "size",
    group: "group",
  };
  const names = Object.keys(fields) as RoadmapColumn[];
  return {
    sourceId,
    columns: Object.fromEntries(names.map((field) => [field, fields[field]])),
    rows: [
      names.map((field) => fields[field]),
      ...rows.map((row) => {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid normalized roadmap row");
        return names.map((field) => (row as Record<string, unknown>)[fields[field]]);
      }),
    ],
  };
}

export interface RoadmapOptions {
  actor: UserRow;
  keyPrefix: string;
  namespace: string;
  peopleMap?: Record<string, string>;
  /** Used only for absence creation, which has no existing Taiga ticket. */
  absenceSpaceId?: string;
  defaultProject?: string;
  /** Explicit, operator-maintained persistent identities for exports without an ID column. */
  rowKeys?: Record<string, string>;
}
interface ImportRecord {
  metadata: string | null;
  target_id: string;
  fingerprint: string;
  target_version: number | null;
}
interface RoadmapTicket {
  id: string;
  key: string;
  legacy_number: string | null;
  version: number;
  type_id: string;
  deleted_at: number | null;
  aliases?: string[];
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function importRoadmap(
  db: Database,
  input: unknown,
  report: ReportImport,
  options: RoadmapOptions,
): Promise<void> {
  if (options.actor.role !== "superadmin")
    throw new AppError(403, "forbidden", "Only administrators can import roadmap exports");
  const parsed = parseRoadmap(readRoadmapInput(input, options.namespace));
  if (input && typeof input === "object" && "losses" in input && Array.isArray(input.losses)) {
    for (const entry of input.losses) {
      const loss = entry as Partial<RoadmapIssue>;
      // Parser-provided diagnostics are codes only; arbitrary input messages could contain private cells.
      report({
        kind: "roadmap",
        sourceKey: `${options.namespace}:row:${Number(loss.row) || 0}`,
        state: "loss",
        message: /^[a-z_]+$/.test(String(loss.code)) ? String(loss.code) : "source_conversion_loss",
      });
    }
  }
  const service = ticketService(db, options.keyPrefix);
  const blocked = new Set(
    parsed.issues
      .filter((issue) => !["unsupported_size", "missing_stable_id"].includes(issue.code))
      .map((issue) => issue.row),
  );
  const globalAmbiguity = parsed.issues.some((issue) => issue.code === "ambiguous_column");
  for (const issue of parsed.issues)
    report({
      kind: "roadmap",
      sourceKey: `${options.namespace}:row:${issue.row}`,
      state: "loss",
      message: `${issue.code}: ${issue.message}`,
    });
  const tickets = (await db
    .prepare(
      `SELECT id, key, legacy_number, version, type_id, deleted_at FROM tickets WHERE ${visibleSql(options.actor)}`,
    )
    .all()) as RoadmapTicket[];
  for (const ticket of tickets)
    ticket.aliases = (
      (await db.prepare("SELECT alias FROM import_ticket_aliases WHERE ticket_id = ?").all(ticket.id)) as {
        alias: string;
      }[]
    ).map(({ alias }) => normalize(alias));
  const lookup = db.prepare(
    "SELECT target_id, fingerprint, target_version, metadata FROM import_records WHERE kind = ? AND source_key = ?",
  );
  const remember =
    db.prepare(`INSERT INTO import_records (kind, source_key, target_id, fingerprint, target_version, imported_at, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, source_key) DO UPDATE SET target_id=excluded.target_id, fingerprint=excluded.fingerprint, target_version=excluded.target_version, imported_at=excluded.imported_at, metadata=excluded.metadata`);
  const identities = new Set<string>();
  for (const row of parsed.rows) {
    const project = row.project || options.defaultProject || null;
    const stableId =
      row.sourceId ||
      options.rowKeys?.[String(row.row)] ||
      (row.kind === "ticket" && project && row.ref
        ? `${normalize(project)}#${row.ref}`
        : row.kind === "ticket" && row.key
          ? row.key
          : null);
    const sourceKey = `${options.namespace}:${stableId ?? `row:${row.row}`}`;
    const kind = row.kind === "absence" ? "absence" : "roadmap";
    const emit = (
      state: "updated" | "created" | "unchanged" | "skipped" | "loss",
      message: string,
      targetId?: string,
    ) => report({ kind, sourceKey, state, message, ...(targetId ? { targetId } : {}) });
    if (!stableId || blocked.has(row.row) || globalAmbiguity || identities.has(sourceKey)) {
      emit("skipped", "Row requires an unambiguous stable identity and valid dates");
      continue;
    }
    identities.add(sourceKey);
    const fingerprint = hash({
      ...row,
      row: undefined,
      sourceId: undefined,
      project,
      person: row.person ? options.peopleMap?.[row.person] : undefined,
    });
    const previous = (await lookup.get(kind, sourceKey)) as ImportRecord | undefined;
    if (previous?.fingerprint === fingerprint) {
      emit("unchanged", "Source row already imported", previous.target_id);
      continue;
    }
    try {
      let targetId = "",
        created = false,
        previousVersion: number | null = null;
      await db.transaction(async () => {
        if (row.kind === "absence") {
          const personId = row.person ? options.peopleMap?.[row.person] : undefined;
          if (!personId || !row.startDate || !row.endDate) throw new Error("unmapped_absence");
          const values = row.reason ? { absence_reason: row.reason } : {};
          if (previous) {
            const existing = await service.get(options.actor, previous.target_id);
            if (
              existing.typeId !== "type-absence" ||
              existing.people.assignees[0]?.id !== personId ||
              existing.version !== previous.target_version
            )
              throw new Error("local_changes");
            targetId = (
              await service.update(options.actor, existing.id, {
                version: existing.version,
                startDate: row.startDate,
                endDate: row.endDate,
                values,
              })
            ).id;
          } else {
            targetId = (
              await service.create(
                options.actor,
                {
                  spaceId: options.absenceSpaceId ?? "space-production",
                  typeId: "type-absence",
                  title: "Отсутствие",
                  startDate: row.startDate,
                  endDate: row.endDate,
                  people: { assigneeIds: [personId] },
                  values,
                },
                "roadmap import",
              )
            ).id;
            created = true;
          }
        } else {
          const expectedLegacy = project && row.ref ? normalize(`${project} #${row.ref}`) : null;
          const projectPrefix = project ? normalize(project) + " #" : null;
          const matches = tickets.filter((ticket) => {
            const legacy = normalize(ticket.legacy_number);
            if (
              expectedLegacy &&
              (legacy === expectedLegacy || ticket.aliases?.includes(expectedLegacy)) &&
              (!row.key || ticket.aliases?.includes(normalize(row.key)) || normalize(ticket.key) === normalize(row.key))
            )
              return true;
            if (!row.ref && row.key) {
              const nativeKey = normalize(ticket.key) === normalize(row.key);
              const aliasKey = Boolean(projectPrefix && ticket.aliases?.includes(normalize(row.key)));
              const withinProject =
                !projectPrefix ||
                legacy.startsWith(projectPrefix) ||
                ticket.aliases?.some((alias) => alias.startsWith(projectPrefix));
              return (nativeKey || aliasKey) && Boolean(withinProject);
            }
            return false;
          });
          if (matches.length !== 1) throw new Error(matches.length ? "ambiguous_match" : "unmatched_ticket");
          const match = matches[0]!;
          if (match.deleted_at !== null || (previous && previous.target_id !== match.id))
            throw new Error("target_changed");
          const existing = await service.get(options.actor, match.id);
          previousVersion = existing.version;
          if (previous && previous.target_version !== existing.version) throw new Error("local_changes");
          if (
            !previous &&
            (await db
              .prepare(
                "SELECT 1 FROM import_records WHERE kind = 'ticket' AND target_id = ? AND target_version IS NOT NULL AND target_version <> ? LIMIT 1",
              )
              .get(existing.id, existing.version))
          )
            throw new Error("local_changes");
          const patch: TicketPatch = { version: existing.version };
          if (row.startDate) patch.startDate = row.startDate;
          if (row.endDate) patch.endDate = row.endDate;
          if (row.size) {
            const option = (await db
              .prepare(
                `SELECT v.id FROM ticket_type_fields tf JOIN ticket_fields f ON f.id = tf.field_id
              JOIN estimate_scale_values v ON v.scale_id = f.scale_id WHERE tf.type_id = ? AND f.key = 'size' AND v.label = ?`,
              )
              .get(existing.typeId, row.size)) as { id: string } | undefined;
            if (option) patch.values = { size: option.id } satisfies Record<string, FieldValue>;
            else emit("loss", "Source size retained for review; ticket type has no compatible size scale", existing.id);
          }
          const updated = await service.update(options.actor, existing.id, patch);
          targetId = updated.id;
          const before = (await db
            .prepare("SELECT roadmap_group, imported_size, imported_estimate_review FROM tickets WHERE id = ?")
            .get(targetId)) as {
            roadmap_group: string | null;
            imported_size: string | null;
            imported_estimate_review: number;
          };
          const group = row.group ?? before.roadmap_group;
          const size = row.size ?? before.imported_size;
          const review = row.size ? 1 : before.imported_estimate_review;
          if (
            group !== before.roadmap_group ||
            size !== before.imported_size ||
            review !== before.imported_estimate_review
          ) {
            await db
              .prepare(
                "UPDATE tickets SET roadmap_group = ?, imported_size = ?, imported_estimate_review = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?",
              )
              .run(group, size, review, options.actor.id, Date.now(), targetId);
            await historyService(db).record(
              targetId,
              { id: options.actor.id, name: options.actor.name, source: "system", detail: "roadmap import" },
              [
                {
                  field: "roadmap",
                  from: { raw: before, text: "Previous roadmap metadata" },
                  to: {
                    raw: { group, size, reviewRequired: review === 1 },
                    text: "Imported roadmap metadata; estimate requires review",
                  },
                },
              ],
            );
          }
        }
        const current = (await db.prepare("SELECT version FROM tickets WHERE id = ?").get(targetId)) as {
          version: number;
        };
        // An importer-owned enrichment is not a human edit to the original Taiga import.
        // Only advance a record which still exactly matched the pre-enrichment version.
        if (previousVersion !== null)
          await db
            .prepare(
              "UPDATE import_records SET target_version = ? WHERE kind = 'ticket' AND target_id = ? AND target_version = ?",
            )
            .run(current.version, targetId, previousVersion);
        const previousMetadata = previous?.metadata
          ? (JSON.parse(previous.metadata) as { startDate?: string | null; endDate?: string | null })
          : {};
        const metadata =
          kind === "roadmap"
            ? JSON.stringify({
                startDate: row.startDate ?? previousMetadata.startDate ?? null,
                endDate: row.endDate ?? previousMetadata.endDate ?? null,
              })
            : null;
        await remember.run(kind, sourceKey, targetId, fingerprint, current.version, Date.now(), metadata);
      })();
      emit(
        created ? "created" : "updated",
        row.kind === "absence" ? "Ordinary absence imported; reason protected" : "Roadmap dates and metadata imported",
        targetId,
      );
    } catch (error) {
      const code =
        error instanceof AppError
          ? error.code
          : error instanceof Error &&
              ["unmapped_absence", "local_changes", "ambiguous_match", "unmatched_ticket", "target_changed"].includes(
                error.message,
              )
            ? error.message
            : "invalid_row";
      emit("skipped", `${code}: row requires operator review`);
    }
  }
}

/** Reads the native ODS using a bundled Node helper. No network or formula execution. */
export function readOdsRoadmap(path: string, sheet = "2026"): unknown {
  const helper = fileURLToPath(new URL("../../scripts/read-roadmap-ods.mjs", import.meta.url));
  try {
    const json = execFileSync(process.execPath, [helper, path, sheet], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(json) as unknown;
  } catch {
    throw new Error("Unable to read ODS roadmap; verify file, sheet and supported structure");
  }
}

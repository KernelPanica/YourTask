import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, fstatSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance, FastifyRequest, FastifyReply, FastifyPluginAsync } from "fastify";
import {
  checkUpload,
  FILE_KIND_KEYS,
  FILE_KINDS,
  kindFromName,
  isBuiltInFileKind,
  normalizeCustomAttachmentExtension,
  MAX_CUSTOM_ATTACHMENT_TYPES,
  MAX_CUSTOM_ATTACHMENT_TYPE_NAME_LENGTH,
  type AttachmentKind,
  type CustomAttachmentType,
  type Attachment,
  type AttachmentSettings,
  type FileKind,
  type UploadSession,
  type UploadStart,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError, problemResponses } from "../errors.js";
import { requireAuth, requireSuperadmin, type UserRow } from "../auth/sessions.js";
import { forbidden } from "../access/service.js";
import { idParams } from "../directory/common.js";
import { ticketService, type TicketRow } from "../tickets/service.js";
import { isPostgresDatabase } from "../db/capabilities.js";
import { isTextAttachment, sniff, textInspector } from "./sniff.js";
import { assertPurpose } from "./purposes.js";

/**
 * Вложения (R-2.24, R-3.2; YT-13, docs/adr/0019).
 * - Лимиты и типы проверяются до начала загрузки: и в интерфейсе, и на сервере при открытии загрузки — без 413.
 * - Загрузка частями по 4 МБ; после обрыва клиент спрашивает, сколько байт уже на сервере, и продолжает.
 * - Тип — по содержимому: расширение должно совпасть с сигнатурой. SVG и HTML не принимаются.
 * - Файлы лежат вне публичного каталога под случайными именами; выдаются только через проверку прав на тикет,
 *   с nosniff и CSP sandbox — браузер их не исполнит.
 */
export const CHUNK_SIZE = 4 * 1024 * 1024;
const STALE_UPLOAD_MS = 24 * 3_600_000;

interface SettingsRow {
  max_file_bytes: number;
  max_ticket_bytes: number;
  max_space_bytes: number;
  allowed: string;
  custom_types: string;
  updated_at: number;
}

interface AttachmentRow {
  version_of: string | null;
  revision: number;
  purpose: string | null;
  owner_id?: string | null;
  id: string;
  ticket_id: string;
  name: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  storage_key: string;
  uploaded_by: string | null;
  uploader_name: string | null;
  created_at: number;
}

interface UploadRow {
  replaces_id: string | null;
  previous_revision: number | null;
  purpose: string | null;
  id: string;
  ticket_id: string;
  user_id: string;
  name: string;
  kind: AttachmentKind;
  size: number;
  received: number;
}

export { safeName } from "./names.js";
import { safeName } from "./names.js";

export function attachmentService(db: Database, root: string, keyPrefix: string) {
  const tickets = ticketService(db, keyPrefix);
  const filesDir = join(root, "files");
  const partsDir = join(root, "uploads");
  const fileOf = (key: string) => join(filesDir, key.slice(0, 2), key);
  const partOf = (id: string) => join(partsDir, `${id}.part`);

  async function settings(): Promise<AttachmentSettings> {
    const row = (await db.prepare("SELECT * FROM attachment_settings WHERE id = 1").get()) as SettingsRow;
    return {
      maxFileBytes: row.max_file_bytes,
      maxTicketBytes: row.max_ticket_bytes,
      maxSpaceBytes: row.max_space_bytes,
      allowed: (JSON.parse(row.allowed) as FileKind[]).filter((kind) => kind in FILE_KINDS),
      customTypes: JSON.parse(row.custom_types) as CustomAttachmentType[],
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  /** Сколько уже занято: файлы тикета и пространства плюс незавершённые загрузки (их место зарезервировано). */
  async function used(ticket: Pick<TicketRow, "id" | "space_id">, exceptUpload?: string) {
    // A single snapshot avoids missing a reservation as it becomes an attachment.
    // PostgreSQL returns SUM(bigint) as a decimal string.
    const totals = (await db
      .prepare(
        `
      SELECT sum(CASE WHEN sizes.ticket_id = ? THEN sizes.size ELSE 0 END) AS ticket,
             sum(sizes.size) AS space
      FROM (
        SELECT a.ticket_id,a.size FROM attachments a JOIN tickets t ON t.id=a.ticket_id WHERE t.space_id=?
        UNION ALL
        SELECT u.ticket_id,u.size FROM attachment_uploads u JOIN tickets t ON t.id=u.ticket_id WHERE t.space_id=? AND u.id<>?
      ) sizes`,
      )
      .get(ticket.id, ticket.space_id, ticket.space_id, exceptUpload ?? "")) as {
      ticket: string | number | null;
      space: string | number | null;
    };
    return { ticket: Number(totals.ticket ?? 0), space: Number(totals.space ?? 0) };
  }

  async function refuse(ticket: TicketRow, file: { name: string; size: number }, exceptUpload?: string) {
    const refusal = checkUpload(await settings(), file, await used(ticket, exceptUpload));
    if (refusal) {
      throw new AppError(422, "upload_refused", "The file cannot be attached: see `refusal`", undefined, { refusal });
    }
  }

  function toAttachment(
    viewer: UserRow,
    row: AttachmentRow,
    canModerate: boolean,
    canAttach: boolean,
    canEdit = false,
  ): Attachment {
    const id = row.version_of ?? row.id;
    const owner = row.version_of ? row.owner_id : row.uploaded_by;
    return {
      id,
      revision: row.revision,
      purpose: row.purpose,
      canReplace: canAttach && (canEdit || canModerate || owner === viewer.id || viewer.role === "superadmin"),
      name: row.name,
      kind: row.kind,
      group: isBuiltInFileKind(row.kind) ? FILE_KINDS[row.kind].group : "document",
      mime: isBuiltInFileKind(row.kind) ? row.mime : "application/octet-stream",
      size: row.size,
      url: `/api/v1/attachments/${id}`,
      uploadedBy: row.uploaded_by ? { id: row.uploaded_by, name: row.uploader_name ?? "" } : null,
      createdAt: new Date(row.created_at).toISOString(),
      canDelete: canModerate || viewer.role === "superadmin" || (canAttach && owner === viewer.id),
    };
  }

  const versionSelect = `SELECT a.*, u.name AS uploader_name, original.uploaded_by AS owner_id, original.purpose AS root_purpose
    FROM attachments a JOIN attachments original ON original.id=coalesce(a.version_of,a.id) AND original.ticket_id=a.ticket_id
    LEFT JOIN users u ON u.id=a.uploaded_by`;
  const latest = `NOT EXISTS (SELECT 1 FROM attachments newer WHERE newer.version_of=original.id AND newer.revision>a.revision)`;

  async function checkReplacement(
    viewer: UserRow,
    ticket: TicketRow,
    acc: Awaited<ReturnType<typeof tickets.load>>["acc"],
    id: string,
    revision: number | undefined,
  ) {
    // All writers serialize on the original. Re-check the version after hashing,
    // before committing the new bytes, even if the upload spans several days.
    const original = (await db
      .prepare(
        "SELECT * FROM attachments WHERE ticket_id=? AND id=? AND version_of IS NULL" +
          (isPostgresDatabase(db) ? " FOR UPDATE" : ""),
      )
      .get(ticket.id, id)) as AttachmentRow | undefined;
    if (!original) throw new AppError(404, "not_found", "File not found");
    if (
      !toAttachment(viewer, original, acc.rights.has("trash"), acc.rights.has("attach"), acc.rights.has("edit"))
        .canReplace
    )
      throw forbidden("attach");
    if (original.purpose && (await tickets.access.maskedFields(acc.profiles)).has(original.purpose))
      throw forbidden("edit");
    const last = (await db
      .prepare("SELECT coalesce(max(revision),1) AS n FROM attachments WHERE version_of=?")
      .get(id)) as { n: number };
    if (last.n !== revision) throw new AppError(409, "conflict", "A newer attachment version exists");
    return original;
  }

  async function ownUpload(viewer: UserRow, id: string) {
    const row = (await db.prepare("SELECT * FROM attachment_uploads WHERE id = ?").get(id)) as UploadRow | undefined;
    if (!row || row.user_id !== viewer.id) throw new AppError(404, "not_found", "Upload not found");
    return row;
  }

  async function ownChunkUpload(viewer: UserRow, id: string) {
    try {
      return await ownUpload(viewer, id);
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 404) throw error;
      // Publication consumes the upload row. Its UUID remains the attachment UUID,
      // so retries can distinguish completed uploads from cancelled or unknown ones.
      const completed = (await db.prepare("SELECT * FROM attachments WHERE id = ?").get(id)) as
        | AttachmentRow
        | undefined;
      if (!completed || completed.uploaded_by !== viewer.id) throw error;
      const { acc } = await tickets.load(viewer, completed.ticket_id);
      tickets.requireRight(acc, "attach");
      throw new AppError(409, "conflict", "Continue from the offset the server already has", undefined, {
        offset: completed.size,
      });
    }
  }

  async function dropUpload(id: string) {
    await db.prepare("DELETE FROM attachment_uploads WHERE id = ?").run(id);
    await rm(partOf(id), { force: true });
  }

  /** Remove an invalid upload while its database row is locked by the caller. */
  async function discardUpload(id: string) {
    rmSync(partOf(id), { force: true });
    await db.prepare("DELETE FROM attachment_uploads WHERE id = ?").run(id);
  }

  async function cleanStale() {
    // The chunk transaction locks the row while writing and advances updated_at.
    // Only remove files for rows still expired when this statement acquires the lock.
    const removed = (await db
      .prepare("DELETE FROM attachment_uploads WHERE updated_at < ? RETURNING id")
      .all(Date.now() - STALE_UPLOAD_MS)) as {
      id: string;
    }[];
    for (const row of removed) await rm(partOf(row.id), { force: true });
  }

  const session = (row: UploadRow, attachment: Attachment | null = null): UploadSession => ({
    id: row.id,
    offset: row.received,
    size: row.size,
    chunkSize: CHUNK_SIZE,
    attachment,
  });

  async function hashOf(path: string, kind: string) {
    const hash = createHash("sha256");
    const valid = isTextAttachment(kind) ? textInspector() : null;
    for await (const chunk of createReadStream(path)) {
      if (valid && !valid(chunk as Buffer)) return null;
      hash.update(chunk as Buffer);
    }
    if (valid && !valid()) return null;
    return hash.digest("hex");
  }

  async function finish(viewer: UserRow, upload: UploadRow): Promise<UploadSession> {
    const ticket = await tickets.byId(upload.ticket_id);
    // Пока файл грузился, лимиты могли поменять или место могли занять — проверяем ещё раз.
    try {
      await refuse(ticket, upload, upload.id);
    } catch (error) {
      await dropUpload(upload.id);
      throw error;
    }
    // Preserve the server-generated upload UUID for durable completed-chunk detection.
    const id = upload.id;
    const storageKey = randomUUID();
    const target = fileOf(storageKey);
    await mkdir(join(filesDir, storageKey.slice(0, 2)), { recursive: true });
    // Hash outside the transaction: this can take time for large files. A completed
    // upload cannot accept more bytes, but cancellation may remove it while hashing.
    let sha256: string;
    try {
      const digest = await hashOf(partOf(upload.id), upload.kind);
      if (digest === null) {
        await dropUpload(upload.id);
        throw new AppError(422, "file_type_mismatch", "The uploaded text must be valid UTF-8 without active markup");
      }
      sha256 = digest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await ownUpload(viewer, upload.id);
      await dropUpload(upload.id);
      throw new AppError(409, "conflict", "The upload data is missing; start again");
    }
    let moved = false;
    try {
      const result = await db
        .transaction(async (): Promise<{ value: UploadSession } | { error: unknown }> => {
          // Reacquire the row lock after every asynchronous operation. In particular,
          // cancellation must not be followed by publishing a now-unowned upload.
          await db.prepare("UPDATE attachment_uploads SET received = received WHERE id = ?").run(upload.id);
          const current = await ownUpload(viewer, upload.id);
          try {
            const live = await tickets.load(viewer, current.ticket_id);
            tickets.requireRight(live.acc, "attach");
            if (current.ticket_id !== ticket.id)
              throw new AppError(409, "conflict", "The ticket changed during upload");
            if (current.replaces_id) {
              await checkReplacement(
                viewer,
                live.row,
                live.acc,
                current.replaces_id,
                current.previous_revision ?? undefined,
              );
            } else {
              await assertPurpose(db, tickets, live.row.type_id, live.acc, current.purpose);
            }
            await refuse(live.row, current, current.id);
          } catch (error) {
            await discardUpload(current.id);
            return { error };
          }
          let physicalSize: number;
          try {
            physicalSize = statSync(partOf(current.id)).size;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            await discardUpload(current.id);
            return { error: new AppError(409, "conflict", "The upload data is missing; start again") };
          }
          if (current.received !== current.size || physicalSize !== current.size) {
            await discardUpload(current.id);
            return {
              error: new AppError(409, "conflict", "The uploaded bytes do not match the declared size; start again"),
            };
          }
          renameSync(partOf(current.id), target);
          moved = true;
          try {
            const now = Date.now();
            await db
              .prepare(
                `INSERT INTO attachments (id, ticket_id, name, kind, mime, size, sha256, storage_key, uploaded_by, created_at, version_of,revision,purpose)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                id,
                ticket.id,
                current.name,
                current.kind,
                isBuiltInFileKind(current.kind) ? FILE_KINDS[current.kind].mime : "application/octet-stream",
                physicalSize,
                sha256,
                storageKey,
                viewer.id,
                now,
                current.replaces_id,
                (current.previous_revision ?? 0) + 1,
                current.purpose,
              );
            await db.prepare("DELETE FROM attachment_uploads WHERE id = ?").run(current.id);
            await tickets.history.record(ticket.id, tickets.actorOf(viewer), [
              {
                field: "attachments",
                from: current.replaces_id ? { raw: current.replaces_id, text: "v" + current.previous_revision } : null,
                to: {
                  raw: current.replaces_id ?? id,
                  text: current.name + (current.replaces_id ? " · v" + ((current.previous_revision ?? 0) + 1) : ""),
                },
              },
            ]);
            const row = (await db.prepare(`${versionSelect} WHERE a.id = ?`).get(id)) as AttachmentRow;
            const { acc } = await tickets.load(viewer, current.ticket_id);
            return {
              value: session(current, toAttachment(viewer, row, acc.rights.has("trash"), true, acc.rights.has("edit"))),
            };
          } catch (error) {
            renameSync(target, partOf(upload.id));
            moved = false;
            throw error;
          }
        })
        .immediate();
      if ("error" in result) throw result.error;
      return result.value;
    } catch (error) {
      // A failed INSERT/history update rolls back the database. Keep the complete
      // part available too, rather than leaving its row pointing at a missing file.
      if (
        moved &&
        (await db.prepare("SELECT id FROM attachment_uploads WHERE id = ?").get(upload.id)) &&
        !(await db.prepare("SELECT id FROM attachments WHERE id = ?").get(id))
      ) {
        renameSync(target, partOf(upload.id));
      }
      throw error;
    }
  }

  return {
    settings,

    async updateSettings(viewer: UserRow, input: Omit<AttachmentSettings, "updatedAt">) {
      const allowed = [...new Set(input.allowed)].filter((kind) => FILE_KIND_KEYS.includes(kind));
      const customTypes = input.customTypes ?? (await settings()).customTypes ?? [];
      const seen = new Set<string>();
      const normalized: CustomAttachmentType[] = [];
      if (customTypes.length > MAX_CUSTOM_ATTACHMENT_TYPES) {
        throw new AppError(400, "validation_failed", "Too many custom attachment types", [
          { field: "customTypes", message: "too many types" },
        ]);
      }
      for (const type of customTypes) {
        const extension = normalizeCustomAttachmentExtension(type.extension);
        const name = type.name.trim();
        if (!extension || !name || name.length > MAX_CUSTOM_ATTACHMENT_TYPE_NAME_LENGTH || seen.has(extension)) {
          throw new AppError(400, "validation_failed", "Check the custom attachment type", [
            { field: "customTypes", message: "invalid or duplicate extension or name" },
          ]);
        }
        seen.add(extension);
        normalized.push({ extension, name });
      }
      if (input.maxFileBytes > input.maxTicketBytes || input.maxTicketBytes > input.maxSpaceBytes) {
        throw new AppError(400, "validation_failed", "Limits must grow: file ≤ ticket ≤ space", [
          { field: "maxFileBytes", message: "file ≤ ticket ≤ space" },
        ]);
      }
      await db
        .prepare(
          "UPDATE attachment_settings SET max_file_bytes = ?, max_ticket_bytes = ?, max_space_bytes = ?, allowed = ?, custom_types = ?, updated_by = ?, updated_at = ? WHERE id = 1",
        )
        .run(
          input.maxFileBytes,
          input.maxTicketBytes,
          input.maxSpaceBytes,
          JSON.stringify(allowed),
          JSON.stringify(normalized),
          viewer.id,
          Date.now(),
        );
      await tickets.access.log(viewer, "attachments.settings", { ...input, allowed, customTypes: normalized });
      return await settings();
    },

    async list(viewer: UserRow, key: string): Promise<Attachment[]> {
      const { row, acc } = await tickets.load(viewer, key);
      const masked = await tickets.access.maskedFields(acc.profiles);
      const rows = (await db
        .prepare(`${versionSelect} WHERE a.ticket_id = ? AND ${latest} ORDER BY original.created_at,original.id`)
        .all(row.id)) as AttachmentRow[];
      return rows
        .filter((item) => !item.purpose || !masked.has(item.purpose))
        .map((item) =>
          toAttachment(viewer, item, acc.rights.has("trash"), acc.rights.has("attach"), acc.rights.has("edit")),
        );
    },

    /** Открыть загрузку: проверка прав, типа и лимитов до первого байта. */
    async start(viewer: UserRow, key: string, input: UploadStart): Promise<UploadSession> {
      const { row: ticket, acc } = await tickets.load(viewer, key);
      tickets.requireRight(acc, "attach");
      if (
        (input.replacesId === undefined) !== (input.previousRevision === undefined) ||
        (input.replacesId !== undefined && input.purpose !== undefined)
      )
        throw new AppError(400, "validation_failed", "Replacement requires an attachment and its current revision");
      await cleanStale();
      const name = safeName(input.name);
      const id = randomUUID();
      await mkdir(partsDir, { recursive: true });
      await (await open(partOf(id), "wx")).close();
      try {
        return await db
          .transaction(async () => {
            // Serialize reservations in one space, including across PostgreSQL workers.
            if (isPostgresDatabase(db))
              await db.prepare("SELECT id FROM spaces WHERE id = ? FOR UPDATE").get(ticket.space_id);
            const live = await tickets.load(viewer, ticket.id);
            tickets.requireRight(live.acc, "attach");
            const original = input.replacesId
              ? await checkReplacement(viewer, live.row, live.acc, input.replacesId, input.previousRevision)
              : null;
            if (!original) await assertPurpose(db, tickets, live.row.type_id, live.acc, input.purpose);
            await refuse(live.row, { name, size: input.size });
            const kind = kindFromName(name, (await settings()).customTypes) as AttachmentKind;
            const now = Date.now();
            await db
              .prepare(
                "INSERT INTO attachment_uploads (id, ticket_id, user_id, name, kind, size, received, created_at, updated_at, replaces_id, previous_revision, purpose) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)",
              )
              .run(
                id,
                ticket.id,
                viewer.id,
                name,
                kind,
                input.size,
                now,
                now,
                input.replacesId ?? null,
                input.previousRevision ?? null,
                original?.purpose ?? input.purpose ?? null,
              );
            return session(await ownUpload(viewer, id));
          })
          .immediate();
      } catch (error) {
        // A lost COMMIT response can still mean the reservation is live.
        if ((error as NodeJS.ErrnoException).code !== "08007") await rm(partOf(id), { force: true });
        throw error;
      }
    },

    /** Сколько уже на сервере — с этого места продолжают после обрыва. */
    async status(viewer: UserRow, id: string): Promise<UploadSession> {
      const upload = await ownUpload(viewer, id);
      const { row: ticket, acc } = await tickets.load(viewer, upload.ticket_id);
      tickets.requireRight(acc, "attach");
      await refuse(ticket, upload, upload.id);
      return session(upload);
    },

    /** Часть файла с позиции offset. Позиция не та — 409 с актуальной: клиент продолжит с неё. */
    async chunk(viewer: UserRow, id: string, offset: number, data: Buffer): Promise<UploadSession> {
      const existing = await ownChunkUpload(viewer, id);
      const { row: ticket, acc } = await tickets.load(viewer, existing.ticket_id);
      tickets.requireRight(acc, "attach");
      await refuse(ticket, existing, existing.id);
      // Тип проверяется по первым байтам сразу — подменённое расширение отклоняется до загрузки остального.
      const head = data.subarray(0, 4096);
      const invalidContent = isBuiltInFileKind(existing.kind)
        ? !sniff(head, head.length === existing.size).includes(existing.kind)
        : /<\s*(?:!doctype\s+html|script|html|svg|iframe)\b/i.test(head.toString("utf8"));
      type ChunkMutation = { error: unknown } | { upload: UploadRow; received: number };
      const mutation = await db
        .transaction(async (): Promise<ChunkMutation> => {
          // The no-op update takes this upload's write lock on both SQLite and PostgreSQL.
          await db.prepare("UPDATE attachment_uploads SET received = received WHERE id = ?").run(id);
          const upload = await ownChunkUpload(viewer, id);
          if (offset !== upload.received) {
            throw new AppError(409, "conflict", "Continue from the offset the server already has", undefined, {
              offset: upload.received,
            });
          }
          if (data.length === 0 || offset + data.length > upload.size) {
            throw new AppError(400, "validation_failed", "The chunk does not fit the declared size", [
              { field: "offset", message: `the file is ${upload.size} bytes` },
            ]);
          }
          if (offset === 0 && invalidContent) {
            await discardUpload(id);
            return {
              error: new AppError(
                422,
                "file_type_mismatch",
                `The content of the file is not ${upload.kind.toUpperCase()}: the extension does not match what is inside`,
              ),
            };
          }

          let descriptor: number;
          try {
            descriptor = openSync(partOf(id), "r+");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            await db.prepare("DELETE FROM attachment_uploads WHERE id = ?").run(id);
            return { error: new AppError(409, "conflict", "The upload data is missing; start again") };
          }
          let received = 0;
          let writeError: unknown;
          try {
            const before = fstatSync(descriptor).size;
            if (before !== upload.received) {
              writeError = new AppError(409, "conflict", "The uploaded bytes are inconsistent; start again");
            } else {
              let written = 0;
              while (written < data.length) {
                const count = writeSync(descriptor, data, written, data.length - written, offset + written);
                if (!count) throw new Error("Unable to advance attachment upload");
                written += count;
              }
              received = fstatSync(descriptor).size;
              if (received !== offset + data.length)
                writeError = new AppError(409, "conflict", "The uploaded bytes are inconsistent; start again");
            }
          } catch (error) {
            writeError = error;
          } finally {
            closeSync(descriptor);
          }
          if (writeError) {
            await discardUpload(id);
            return { error: writeError };
          }
          await db
            .prepare("UPDATE attachment_uploads SET received = ?, updated_at = ? WHERE id = ?")
            .run(received, Date.now(), id);
          return { upload, received };
        })
        .immediate();
      if ("error" in mutation) throw mutation.error;
      const current = { ...mutation.upload, received: mutation.received };
      return mutation.received === mutation.upload.size ? finish(viewer, current) : session(current);
    },

    async cancel(viewer: UserRow, id: string) {
      await db
        .transaction(async () => {
          await db.prepare("UPDATE attachment_uploads SET received = received WHERE id = ?").run(id);
          await ownUpload(viewer, id);
          await discardUpload(id);
        })
        .immediate();
    },

    /** Файл для выдачи: только с доступом к содержимому тикета. */
    async file(viewer: UserRow, id: string, version?: number) {
      const row = (await db
        .prepare(`${versionSelect} WHERE original.id = ? AND ${version === undefined ? latest : "a.revision=?"}`)
        .get(id, ...(version === undefined ? [] : [version]))) as AttachmentRow | undefined;
      if (!row) throw new AppError(404, "not_found", "File not found");
      const { acc } = await tickets.load(viewer, row.ticket_id);
      if (row.purpose && (await tickets.access.maskedFields(acc.profiles)).has(row.purpose))
        throw new AppError(404, "not_found", "File not found");
      return { row, path: fileOf(row.storage_key) };
    },

    async versions(viewer: UserRow, id: string) {
      const { row } = await this.file(viewer, id);
      const rows = (await db
        .prepare(`${versionSelect} WHERE original.id=? AND original.ticket_id=? ORDER BY a.revision DESC`)
        .all(id, row.ticket_id)) as AttachmentRow[];
      return rows.map((item) => ({
        ...toAttachment(viewer, item, false, false),
        canDelete: false,
        url: `/api/v1/attachments/${id}?version=${item.revision}`,
      }));
    },

    async remove(viewer: UserRow, id: string) {
      const files = await db
        .transaction(async () => {
          const row = (await db
            .prepare(
              `SELECT * FROM attachments WHERE id = ? AND version_of IS NULL${isPostgresDatabase(db) ? " FOR UPDATE" : ""}`,
            )
            .get(id)) as AttachmentRow | undefined;
          if (!row) throw new AppError(404, "not_found", "File not found");
          const { acc } = await tickets.load(viewer, row.ticket_id);
          if (!toAttachment(viewer, row, acc.rights.has("trash"), acc.rights.has("attach")).canDelete)
            throw forbidden("attach");
          if (row.purpose && (await tickets.access.maskedFields(acc.profiles)).has(row.purpose))
            throw forbidden("edit");
          const versions = (await db.prepare("SELECT storage_key FROM attachments WHERE version_of=?").all(id)) as {
            storage_key: string;
          }[];
          await db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
          await tickets.history.record(row.ticket_id, tickets.actorOf(viewer), [
            { field: "attachments", from: { raw: id, text: row.name }, to: null },
          ]);
          return [row, ...versions];
        })
        .immediate();
      for (const file of files) await rm(fileOf(file.storage_key), { force: true });
    },
  };
}

const customTypesSchema = {
  type: "array",
  maxItems: MAX_CUSTOM_ATTACHMENT_TYPES,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["extension", "name"],
    properties: {
      extension: { type: "string", minLength: 1, maxLength: 17 },
      name: { type: "string", minLength: 1, maxLength: MAX_CUSTOM_ATTACHMENT_TYPE_NAME_LENGTH },
    },
  },
} as const;

const settingsSchema = {
  type: "object",
  required: ["maxFileBytes", "maxTicketBytes", "maxSpaceBytes", "allowed", "updatedAt"],
  properties: {
    maxFileBytes: { type: "integer" },
    maxTicketBytes: { type: "integer" },
    maxSpaceBytes: { type: "integer" },
    allowed: { type: "array", items: { type: "string" } },
    customTypes: customTypesSchema,
    updatedAt: { type: "string" },
  },
} as const;
const loose = { type: "object", additionalProperties: true } as const;

export const attachmentRoutes: FastifyPluginAsync<{ service: ReturnType<typeof attachmentService> }> = async (
  app,
  { service },
) => {
  const tags = ["attachments"];
  app.get(
    "/api/v1/attachment-settings",
    {
      schema: {
        tags,
        summary: "Attachment limits and allowed types (the client checks them before uploading)",
        response: { 200: settingsSchema, ...problemResponses },
      },
    },
    async (request) => {
      requireAuth(request);
      return await service.settings();
    },
  );

  app.put(
    "/api/v1/attachment-settings",
    {
      schema: {
        tags,
        summary: "Change limits and allowed types (superadmin); applies at once, no restart",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["maxFileBytes", "maxTicketBytes", "maxSpaceBytes", "allowed"],
          properties: {
            maxFileBytes: { type: "integer", minimum: 1024, maximum: 10 * 1024 ** 3 },
            maxTicketBytes: { type: "integer", minimum: 1024, maximum: 100 * 1024 ** 3 },
            maxSpaceBytes: { type: "integer", minimum: 1024, maximum: 100 * 1024 ** 4 },
            allowed: { type: "array", maxItems: 50, items: { type: "string", enum: FILE_KIND_KEYS } },
            customTypes: customTypesSchema,
          },
        },
        response: { 200: settingsSchema, ...problemResponses },
      },
    },
    async (request) => {
      const { user } = requireSuperadmin(request);
      return await service.updateSettings(user, request.body as Omit<AttachmentSettings, "updatedAt">);
    },
  );

  app.get(
    "/api/v1/tickets/:key/attachments",
    {
      schema: {
        tags,
        summary: "Attachments of a ticket",
        params: { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 64 } } },
        response: {
          200: { type: "object", required: ["items"], properties: { items: { type: "array", items: loose } } },
          ...problemResponses,
        },
      },
    },
    async (request) => ({
      items: await service.list(requireAuth(request).user, (request.params as { key: string }).key),
    }),
  );

  registerFileTransfers(app, service, "/api/v1", async (request) => requireAuth(request).user);

  app.get(
    "/api/v1/attachments/:id",
    {
      schema: {
        tags,
        summary: "Download or show a file — only with access to the ticket. Supports Range for video",
        params: idParams,
        querystring: {
          type: "object",
          properties: { download: { type: "string" }, version: { type: "integer", minimum: 1 } },
        },
      },
    },
    async (request, reply) => {
      const { row, path } = await service.file(
        requireAuth(request).user,
        (request.params as { id: string }).id,
        (request.query as { version?: number }).version,
      );
      const builtin = isBuiltInFileKind(row.kind);
      const group = isBuiltInFileKind(row.kind) ? FILE_KINDS[row.kind].group : "document";
      const inline =
        (group === "image" || group === "video" || row.kind === "pdf") &&
        !(request.query as { download?: string }).download;
      const ascii = row.name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
      reply
        .header("Content-Type", builtin ? row.mime : "application/octet-stream")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; media-src 'self'")
        .header("Cache-Control", "private, max-age=0, must-revalidate")
        .header("Accept-Ranges", "bytes")
        .header(
          "Content-Disposition",
          `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        );
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, row.size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), row.size - 1) : row.size - 1;
        if (start >= row.size || start > end) {
          return reply.code(416).header("Content-Range", `bytes */${row.size}`).send();
        }
        return reply
          .code(206)
          .header("Content-Range", `bytes ${start}-${end}/${row.size}`)
          .header("Content-Length", end - start + 1)
          .send(createReadStream(path, { start, end }));
      }
      return reply.header("Content-Length", row.size).send(createReadStream(path));
    },
  );

  app.delete(
    "/api/v1/attachments/:id",
    {
      schema: {
        tags,
        summary: "Delete an attachment (its author or whoever edits the ticket)",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await service.remove(requireAuth(request).user, (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );
};

/** Use exactly the same upload, revision guards, access checks and cancellation in Task and Dash. */
export function registerFileTransfers(
  app: FastifyInstance,
  service: ReturnType<typeof attachmentService>,
  prefix: string,
  identify: (request: FastifyRequest, reply: FastifyReply) => Promise<UserRow>,
) {
  const schema =
    prefix === "/api/v1"
      ? { tags: ["attachments"] }
      : { tags: ["integrations"], security: [{ yourDashDelegation: [] }] };
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: CHUNK_SIZE + 1024 },
    (_request, body, done) => done(null, body),
  );

  app.post(
    prefix + "/tickets/:key/uploads",
    {
      schema: {
        ...schema,
        summary: "Open an upload: rights, type and limits are checked before the first byte (422 upload_refused)",
        params: { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 64 } } },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "size"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 300 },
            size: { type: "integer", minimum: 1 },
            replacesId: { type: "string", minLength: 1, maxLength: 128 },
            previousRevision: { type: "integer", minimum: 1 },
            purpose: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
        response: { 201: loose, ...problemResponses },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await service.start(
            await identify(request, reply),
            (request.params as { key: string }).key,
            request.body as UploadStart,
          ),
        ),
  );

  app.get(
    prefix + "/uploads/:id",
    {
      schema: {
        ...schema,
        summary: "Where to continue an interrupted upload",
        params: idParams,
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request, reply) =>
      await service.status(await identify(request, reply), (request.params as { id: string }).id),
  );

  app.put(
    prefix + "/uploads/:id",
    {
      bodyLimit: CHUNK_SIZE + 1024,
      schema: {
        ...schema,
        summary:
          "Send a chunk (application/octet-stream, up to 4 MB) at ?offset=. A wrong offset gives 409 with the server's offset",
        params: idParams,
        querystring: { type: "object", required: ["offset"], properties: { offset: { type: "integer", minimum: 0 } } },
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request, reply) =>
      service.chunk(
        await identify(request, reply),
        (request.params as { id: string }).id,
        (request.query as { offset: number }).offset,
        request.body as Buffer,
      ),
  );

  app.delete(
    prefix + "/uploads/:id",
    {
      schema: {
        ...schema,
        summary: "Cancel an upload",
        params: idParams,
        response: { 204: { type: "null" }, ...problemResponses },
      },
    },
    async (request, reply) => {
      await service.cancel(await identify(request, reply), (request.params as { id: string }).id);
      return reply.code(204).send();
    },
  );

  app.get(
    prefix + "/attachments/:id/versions",
    {
      schema: {
        ...schema,
        params: idParams,
        summary: "List versions of a readable attachment",
        response: { 200: loose, ...problemResponses },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return { items: await service.versions(await identify(request, reply), (request.params as { id: string }).id) };
    },
  );
}

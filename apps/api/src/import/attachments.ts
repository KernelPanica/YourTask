import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkUpload, FILE_KINDS, isBuiltInFileKind, kindFromName, type AttachmentSettings } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { safeName } from "../attachments/names.js";
import { isTextAttachment, sniff, validTextBytes } from "../attachments/sniff.js";
import { historyService } from "../tickets/history.js";
import type { ImportEntry, ReportImport, TaigaAttachment } from "./model.js";

export interface AttachmentImportOptions {
  /** Source attachment keys mapped to relative files, never URLs or arbitrary absolute paths. */
  manifest?: Record<string, string>;
  manifestRoot?: string;
  /** Read existing bytes from the original storage when writing to a disposable copy. */
  existingStorageRoot?: string;
}
interface StoredAttachment {
  id: string;
  ticket_id: string;
  name: string;
  sha256: string;
  size: number;
  created_at: number;
  uploaded_by: string | null;
  storage_key: string;
  kind: string;
  mime: string;
}
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const snapshot = (row: Omit<StoredAttachment, "id" | "storage_key">) =>
  digest(
    JSON.stringify([
      row.ticket_id,
      row.name,
      row.sha256,
      row.size,
      row.created_at,
      row.uploaded_by,
      row.kind,
      row.mime,
    ]),
  );
const contained = (root: string, path: string) => {
  const tail = relative(root, path);
  return tail !== ".." && !tail.startsWith(`..${sep}`) && !isAbsolute(tail);
};
class InvalidAttachment extends Error {}

function bytesOf(attachment: TaigaAttachment, options: AttachmentImportOptions, maxBytes: number) {
  if (attachment.inlineData !== undefined) {
    const encoded = attachment.inlineData;
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
      throw new InvalidAttachment("Invalid base64 attachment data");
    if (encoded.length > Math.ceil(maxBytes / 3) * 4)
      throw new InvalidAttachment("Attachment exceeds configured file size limit");
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length > maxBytes) throw new InvalidAttachment("Attachment exceeds configured file size limit");
    return bytes;
  }
  const mapped = options.manifest?.[attachment.sourceKey];
  if (!mapped)
    throw new InvalidAttachment("Attachment bytes unavailable; provide inline data or a local manifest mapping");
  if (!options.manifestRoot || isAbsolute(mapped) || mapped.split(/[\\/]/).includes(".."))
    throw new InvalidAttachment("Manifest entries must be relative paths inside manifestRoot");
  const root = realpathSync(options.manifestRoot);
  const requested = resolve(root, mapped);
  if (!contained(root, requested) || !contained(root, realpathSync(requested)))
    throw new InvalidAttachment("Manifest path escapes its root");
  const fd = openSync(requested, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes)
      throw new InvalidAttachment("Manifest entry is not a file within the configured size limit");
    const bytes = readFileSync(fd);
    if (bytes.length > maxBytes) throw new InvalidAttachment("Attachment exceeds configured file size limit");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

/** Publish new random files before the SQLite commit; failures remove them and preserve prior files. */
export async function writeTaigaAttachments(
  db: Database,
  attachments: readonly TaigaAttachment[],
  ticketIds: ReadonlyMap<string, string>,
  storageRoot: string,
  report: ReportImport,
  options: AttachmentImportOptions = {},
): Promise<void> {
  if (db.inTransaction) throw new Error("Attachment import must own its database transaction");
  const createdFiles: string[] = [];
  const obsoleteFiles: { path: string; sourceKey: string }[] = [];
  const entries: ImportEntry[] = [];
  const loss = (sourceKey: string, message: string) =>
    entries.push({ kind: "attachment", sourceKey, state: "loss", message });
  const fileOf = (key: string, root = storageRoot) => {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw new Error("Invalid attachment storage key");
    return join(root, "files", key.slice(0, 2), key);
  };
  try {
    await db
      .transaction(async () => {
        const now = Date.now();
        const settingsRow = (await db.prepare("SELECT * FROM attachment_settings WHERE id = 1").get()) as {
          max_file_bytes: number;
          max_ticket_bytes: number;
          max_space_bytes: number;
          allowed: string;
          custom_types: string;
        };
        const settings: AttachmentSettings = {
          maxFileBytes: settingsRow.max_file_bytes,
          maxTicketBytes: settingsRow.max_ticket_bytes,
          maxSpaceBytes: settingsRow.max_space_bytes,
          allowed: JSON.parse(settingsRow.allowed),
          customTypes: JSON.parse(settingsRow.custom_types),
          updatedAt: "",
        };
        // PostgreSQL returns SUM(bigint) as text. Convert before adding pending uploads.
        const sum = async (sql: string, ...args: unknown[]) =>
          Number(((await db.prepare(sql).get(...args)) as { n: string | number | null }).n ?? 0);
        for (const attachment of attachments) {
          const ticketId = ticketIds.get(attachment.ticketKey);
          const ticket = ticketId
            ? ((await db
                .prepare(
                  "SELECT id, space_id FROM tickets WHERE id = ? AND deleted_at IS NULL AND purged_at IS NULL AND is_test = 0",
                )
                .get(ticketId)) as { id: string; space_id: string } | undefined)
            : undefined;
          if (!ticket) {
            loss(attachment.sourceKey, "Attachment ticket is missing, deleted, or unavailable");
            continue;
          }
          const imported = (await db
            .prepare("SELECT target_id, fingerprint FROM import_records WHERE kind = 'attachment' AND source_key = ?")
            .get(attachment.sourceKey)) as { target_id: string; fingerprint: string } | undefined;
          const prior = imported
            ? ((await db.prepare("SELECT * FROM attachments WHERE id = ?").get(imported.target_id)) as
                | StoredAttachment
                | undefined)
            : undefined;
          if (imported && (!prior || snapshot(prior) !== imported.fingerprint)) {
            loss(attachment.sourceKey, "Local attachment was changed or removed; source replacement requires review");
            continue;
          }
          if (prior) {
            try {
              if (digest(readFileSync(fileOf(prior.storage_key, options.existingStorageRoot))) !== prior.sha256) {
                loss(
                  attachment.sourceKey,
                  "Stored attachment bytes changed locally; source replacement requires review",
                );
                continue;
              }
            } catch {
              loss(attachment.sourceKey, "Stored attachment file is unavailable; source replacement requires review");
              continue;
            }
          }
          let bytes: Buffer;
          try {
            bytes = bytesOf(attachment, options, settings.maxFileBytes);
          } catch (error) {
            if (
              error instanceof InvalidAttachment ||
              (error &&
                typeof error === "object" &&
                "code" in error &&
                ["ENOENT", "ELOOP", "EACCES", "EISDIR"].includes(String(error.code)))
            ) {
              loss(
                attachment.sourceKey,
                error instanceof InvalidAttachment ? error.message : "Manifest file unavailable",
              );
              continue;
            }
            throw error;
          }
          if (attachment.size !== undefined && attachment.size !== bytes.length) {
            loss(attachment.sourceKey, "Declared attachment size differs from actual bytes");
            continue;
          }
          const name = safeName(attachment.name);
          const kind = kindFromName(name, settings.customTypes);
          const used = {
            ticket:
              (await sum("SELECT sum(size) n FROM attachments WHERE ticket_id = ?", ticket.id)) +
              (await sum("SELECT sum(size) n FROM attachment_uploads WHERE ticket_id = ?", ticket.id)) -
              (prior?.ticket_id === ticket.id ? prior.size : 0),
            space:
              (await sum(
                "SELECT sum(a.size) n FROM attachments a JOIN tickets t ON t.id = a.ticket_id WHERE t.space_id = ?",
                ticket.space_id,
              )) +
              (await sum(
                "SELECT sum(a.size) n FROM attachment_uploads a JOIN tickets t ON t.id = a.ticket_id WHERE t.space_id = ?",
                ticket.space_id,
              )) -
              (prior?.ticket_id === ticket.id ? prior.size : 0),
          };
          const refusal = checkUpload(settings, { name, size: bytes.length }, used);
          if (refusal || !kind) {
            loss(attachment.sourceKey, `Attachment refused by configured policy: ${refusal?.reason ?? "type"}`);
            continue;
          }
          const head = bytes.subarray(0, 4096);
          if (
            isBuiltInFileKind(kind)
              ? !sniff(head, head.length === bytes.length).includes(kind) ||
                (isTextAttachment(kind) && !validTextBytes(bytes))
              : /<\s*(?:!doctype\s+html|script|html|svg|iframe)\b/i.test(head.toString("utf8"))
          ) {
            loss(attachment.sourceKey, "Attachment content does not match an allowed file type");
            continue;
          }
          const person = attachment.authorKey
            ? ((await db
                .prepare("SELECT target_id FROM import_records WHERE kind = 'person' AND source_key = ?")
                .get(attachment.authorKey)) as { target_id: string } | undefined)
            : undefined;
          if (attachment.authorKey && !person) loss(attachment.sourceKey, "Historical uploader could not be mapped");
          const next = {
            ticket_id: ticket.id,
            name,
            kind,
            mime: isBuiltInFileKind(kind) ? FILE_KINDS[kind].mime : "application/octet-stream",
            sha256: digest(bytes),
            size: bytes.length,
            created_at: attachment.createdAt ?? prior?.created_at ?? now,
            uploaded_by: person?.target_id ?? null,
          };
          const hash = snapshot(next);
          if (prior && imported?.fingerprint === hash) {
            entries.push({
              kind: "attachment",
              sourceKey: attachment.sourceKey,
              state: "unchanged",
              targetId: prior.id,
            });
            continue;
          }
          if (name !== attachment.name)
            loss(attachment.sourceKey, "Attachment display name normalized by existing filename policy");
          const id = prior?.id ?? randomUUID();
          const storageKey = randomUUID();
          const path = fileOf(storageKey);
          mkdirSync(join(storageRoot, "files", storageKey.slice(0, 2)), { recursive: true });
          createdFiles.push(path);
          writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
          if (prior) {
            await db
              .prepare(
                "UPDATE attachments SET ticket_id = ?, name = ?, kind = ?, mime = ?, size = ?, sha256 = ?, storage_key = ?, uploaded_by = ?, created_at = ? WHERE id = ?",
              )
              .run(
                next.ticket_id,
                next.name,
                next.kind,
                next.mime,
                next.size,
                next.sha256,
                storageKey,
                next.uploaded_by,
                next.created_at,
                id,
              );
            if (!options.existingStorageRoot)
              obsoleteFiles.push({ path: fileOf(prior.storage_key), sourceKey: attachment.sourceKey });
            await db
              .prepare(
                "UPDATE import_records SET fingerprint = ?, imported_at = ? WHERE kind = 'attachment' AND source_key = ?",
              )
              .run(hash, now, attachment.sourceKey);
          } else {
            await db
              .prepare(
                "INSERT INTO attachments (id, ticket_id, name, kind, mime, size, sha256, storage_key, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
              )
              .run(
                id,
                next.ticket_id,
                next.name,
                next.kind,
                next.mime,
                next.size,
                next.sha256,
                storageKey,
                next.uploaded_by,
                next.created_at,
              );
            await db
              .prepare(
                "INSERT INTO import_records (kind, source_key, target_id, fingerprint, imported_at) VALUES ('attachment', ?, ?, ?, ?)",
              )
              .run(attachment.sourceKey, id, hash, now);
          }
          await historyService(db).record(
            ticket.id,
            { id: next.uploaded_by, name: null, source: "system", detail: "import:taiga:attachment" },
            [{ field: "attachments", from: prior ? { raw: id, text: prior.name } : null, to: { raw: id, text: name } }],
            attachment.createdAt ?? now,
          );
          entries.push({
            kind: "attachment",
            sourceKey: attachment.sourceKey,
            state: prior ? "updated" : "created",
            targetId: id,
          });
        }
      })
      .immediate();
  } catch (error) {
    for (const path of createdFiles) {
      try {
        rmSync(path, { force: true });
      } catch {
        /* Preserve the transaction error; orphan files are unreachable. */
      }
    }
    throw error;
  }
  for (const file of obsoleteFiles) {
    try {
      rmSync(file.path, { force: true });
    } catch {
      loss(file.sourceKey, "Replaced attachment saved; obsolete storage file requires cleanup");
    }
  }
  for (const entry of entries) report(entry);
}

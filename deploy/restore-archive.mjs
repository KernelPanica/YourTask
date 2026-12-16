#!/usr/bin/env node
/** Validate an authenticated tar archive before atomically publishing a new restore directory. */
import {
  openSync,
  closeSync,
  readSync,
  writeSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join, dirname, resolve, isAbsolute } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const [archive, output, target] = process.argv.slice(2);
if (!archive || !output || !target) throw Error("Missing restore paths");
function number(buffer) {
  if (buffer[0] & 0x80) {
    let n = BigInt(buffer[0] & 0x7f);
    for (const byte of buffer.subarray(1)) n = n * 256n + BigInt(byte);
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("Archive value is too large");
    return Number(n);
  }
  const value = buffer.toString("ascii").replace(/\0.*$/, "").trim();
  if (value && !/^[0-7]+$/.test(value)) throw Error("Invalid archive number");
  return parseInt(value || "0", 8);
}
const string = (buffer) => buffer.toString("utf8").replace(/\0.*$/, "");
const fd = openSync(archive, "r");
let offset = 0;
function read(size) {
  const buffer = Buffer.alloc(size);
  let bytes = 0;
  while (bytes < size) {
    const count = readSync(fd, buffer, bytes, size - bytes, offset + bytes);
    if (!count) throw Error("Truncated archive");
    bytes += count;
  }
  offset += size;
  return buffer;
}
function pathFor(name) {
  if (isAbsolute(name) || name.split("/").includes("..") || name.includes("\0")) throw Error("Unsafe archive member");
  const path = resolve(output, name);
  if (path !== resolve(output) && !path.startsWith(resolve(output) + "/")) throw Error("Unsafe archive member");
  return path;
}
function pax(buffer) {
  const result = {};
  for (let at = 0; at < buffer.length; ) {
    const space = buffer.indexOf(32, at),
      length = Number(buffer.subarray(at, space).toString());
    if (
      space < 0 ||
      !Number.isSafeInteger(length) ||
      length <= space - at + 1 ||
      at + length > buffer.length ||
      buffer[at + length - 1] !== 10
    )
      throw Error("Invalid archive metadata");
    const record = buffer.subarray(space + 1, at + length - 1).toString("utf8"),
      equals = record.indexOf("=");
    if (equals < 1) throw Error("Invalid archive metadata");
    result[record.slice(0, equals)] = record.slice(equals + 1);
    at += length;
  }
  return result;
}
try {
  let attributes = {};
  while (true) {
    const header = read(512);
    if (header.every((byte) => byte === 0)) break;
    const expected = number(header.subarray(148, 156));
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
    if (checksum !== expected) throw Error("Invalid archive checksum");
    let size = number(header.subarray(124, 136));
    const kind = String.fromCharCode(header[156] || 48);
    if (kind === "x") {
      if (size > 1024 * 1024) throw Error("Archive metadata exceeds limit");
      attributes = pax(read(size));
      offset += Math.ceil(size / 512) * 512 - size;
      continue;
    }
    if (!["0", "5"].includes(kind)) throw Error("Unsafe archive member");
    const prefix = string(header.subarray(345, 500)),
      name = attributes.path ?? (prefix ? prefix + "/" : "") + string(header.subarray(0, 100));
    if (attributes.size !== undefined) {
      if (!/^\d+$/.test(attributes.size) || !Number.isSafeInteger(Number(attributes.size)))
        throw Error("Invalid archive size");
      size = Number(attributes.size);
    }
    attributes = {};
    const destination = pathFor(name);
    if (kind === "5") {
      if (size) throw Error("Invalid directory member");
      mkdirSync(destination, { recursive: true });
    } else {
      mkdirSync(dirname(destination), { recursive: true });
      const out = openSync(destination, "wx", 0o600);
      try {
        let left = size;
        while (left) {
          const chunk = read(Math.min(left, 1024 * 1024));
          let written = 0;
          while (written < chunk.length) written += writeSync(out, chunk, written);
          left -= chunk.length;
        }
      } finally {
        closeSync(out);
      }
    }
    offset += Math.ceil(size / 512) * 512 - size;
  }
} finally {
  closeSync(fd);
}
function* walk(path) {
  for (const item of readdirSync(path, { withFileTypes: true })) {
    const name = join(path, item.name);
    if (item.isDirectory()) yield* walk(name);
    else yield name;
  }
}
const databases = [...walk(output)].filter((path) => /\.(?:db|sqlite|sqlite3)$/i.test(path));
let DatabaseSync;
if (databases.length) ({ DatabaseSync } = await import("node:sqlite"));
for (const path of databases) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare("PRAGMA integrity_check").all();
    if (rows.length !== 1 || Object.values(rows[0])[0] !== "ok") throw Error("SQLite integrity check failed");
  } finally {
    db.close();
  }
}
function hashFile(path) {
  const fd = openSync(path, "r");
  try {
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(1024 * 1024);
    for (let count; (count = readSync(fd, buffer)); ) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}
const manifestPath = join(output, "backup-manifest.json");
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  let rows;
  if (manifest.version === 2 && manifest.database === "yourtask.pgdump") {
    if (hashFile(join(output, "yourtask.pgdump")) !== manifest.sha256 || !Array.isArray(manifest.attachments))
      throw Error("Invalid PostgreSQL backup manifest or dump");
    rows = manifest.attachments;
  } else {
    if (manifest.version !== 1 || manifest.database !== "yourtask.db" || !existsSync(join(output, "yourtask.db")))
      throw Error("Invalid backup manifest");
    const db = new DatabaseSync(join(output, "yourtask.db"), { readOnly: true });
    try {
      rows = db
        .prepare("SELECT storage_key,sha256,size FROM attachments")
        .all()
        .map((row) => [row.storage_key, row.sha256, row.size]);
    } finally {
      db.close();
    }
    if (rows.length !== manifest.attachments) throw Error("Backup attachment count does not match manifest");
  }
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3) throw Error("Invalid attachment row");
    const [key, digest, size] = row;
    if (typeof key !== "string" || !/^[-a-zA-Z0-9]+$/.test(key)) throw Error("Invalid attachment identifier");
    const path = join(output, "attachments", "files", key.slice(0, 2), key),
      stat = lstatSync(path);
    if (!stat.isFile() || stat.size !== size || hashFile(path) !== digest)
      throw Error("Backup attachment checksum mismatch");
  }
}
// GNU mv uses Linux renameat2(RENAME_NOREPLACE) for --no-clobber. Keep the
// staging directory on the same filesystem and refuse any copy fallback.
execFileSync("mv", ["--no-copy", "--no-clobber", "-T", "--", output, target], { stdio: "inherit" });
if (existsSync(output)) throw Error("Destination already exists; restore was not published");

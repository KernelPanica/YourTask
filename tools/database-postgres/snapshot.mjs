#!/usr/bin/env node
/** Native PostgreSQL snapshot and attachment staging; credentials stay in child environment. */
import { randomUUID, createHash } from "node:crypto";
import { hostname } from "node:os";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { constants } from "node:fs";
import { open, realpath, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { resolve, join, dirname, basename, relative, isAbsolute } from "node:path";
const ATTACHMENTS = "SELECT json_build_array(storage_key,sha256,size) FROM attachments ORDER BY storage_key;";
const controller = new AbortController();
process.on("SIGTERM", () => controller.abort(Error("Snapshot interrupted")));
process.on("SIGINT", () => controller.abort(Error("Snapshot interrupted")));
process.umask(0o077);
function launch(command, args, { signal = controller.signal } = {}) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"], signal: signal ?? undefined });
  const done = new Promise((accept, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? accept() : reject(Error(`${command} failed`))));
  });
  // The caller can be busy copying a file when the subprocess exits.
  done.catch(() => {});
  return { child, done };
}
async function run(command, args, { input = "", signal = controller.signal } = {}) {
  const { child, done } = launch(command, args, { signal }),
    chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  await done;
  return Buffer.concat(chunks).toString("utf8");
}
const psql = (args, options) => run("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", ...args], options);
function within(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
}
async function hashFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Error("Invalid attachment file");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return { hash: hash.digest("hex"), size: stat.size };
  } finally {
    await file.close();
  }
}
function filePath(root, key) {
  if (typeof key !== "string" || !/^[-a-zA-Z0-9]+$/.test(key)) throw Error("Invalid attachment storage key");
  return join(root, "files", key.slice(0, 2), key);
}
async function validateFile(root, key, digest, size) {
  const path = filePath(root, key);
  if (!within(root, await realpath(path))) throw Error("Attachment escapes storage root");
  const actual = await hashFile(path);
  if (actual.hash !== digest || actual.size !== size) throw Error("Attachment checksum mismatch");
  return path;
}
async function copyAttachment(root, target, [key, digest, size]) {
  const path = filePath(root, key);
  if (!within(root, await realpath(path))) throw Error("Attachment escapes storage root");
  const destination = filePath(target, key);
  await mkdir(dirname(destination), { recursive: true });
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
    output = await open(destination, "wx");
  try {
    if (!(await source.stat()).isFile()) throw Error("Invalid attachment file");
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of source.createReadStream({ autoClose: false })) {
      controller.signal.throwIfAborted();
      hash.update(chunk);
      bytes += chunk.length;
      let offset = 0;
      while (offset < chunk.length) offset += (await output.write(chunk, offset)).bytesWritten;
    }
    if (bytes !== size || hash.digest("hex") !== digest) throw Error("Attachment checksum mismatch");
  } finally {
    await source.close();
    await output.close();
  }
}
async function withHold(work) {
  const inherited = process.env.YOURTASK_MAINTENANCE_TOKEN;
  delete process.env.YOURTASK_MAINTENANCE_TOKEN;
  const token = inherited || randomUUID();
  if (!/^[a-f0-9-]{36}$/.test(token)) throw Error("Invalid maintenance token");
  const query = inherited
    ? `SELECT backup_token FROM maintenance_state WHERE id=1 AND backup_token='${token}';`
    : `BEGIN; UPDATE maintenance_state SET backup_token='${token}',backup_pid=${process.pid},backup_host='${hostname().replaceAll("'", "''")}' WHERE id=1 AND backup_token IS NULL RETURNING backup_token; COMMIT;`;
  if ((await psql(["-c", query])).trim() !== token)
    throw Error("Another backup holds maintenance, or the API hold has been lost");
  try {
    if (!inherited) {
      const deadline = performance.now() + 30000;
      while (Number((await psql(["-c", "SELECT count(*) FROM maintenance_operations;"])).trim())) {
        if (performance.now() > deadline) throw Error("Active operations did not drain; no snapshot was taken");
        await new Promise((accept) => setTimeout(accept, 50));
      }
    }
    return await work();
  } finally {
    if (!inherited)
      await psql(
        [
          "-c",
          `UPDATE maintenance_state SET backup_token=NULL,backup_pid=NULL,backup_host=NULL WHERE id=1 AND backup_token='${token}';`,
        ],
        { signal: null },
      );
  }
}
async function stage(root, target) {
  root = await realpath(root);
  target = resolve(target);
  target = join(await realpath(dirname(target)), basename(target));
  if (within(root, target)) throw Error("Stage outside the attachments directory");
  await mkdir(target, { mode: 0o700 });
  const { child, done } = launch("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1"]),
    lines = createInterface({ input: child.stdout }),
    iterator = lines[Symbol.asyncIterator]();
  child.stdin.on("error", () => {});
  try {
    child.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();\n");
    const snapshot = (await iterator.next()).value?.trim();
    if (!snapshot || !/^[-0-9a-f]+$/i.test(snapshot)) throw Error("Could not export a database snapshot");
    const dump = join(target, "yourtask.pgdump");
    await run("pg_dump", [
      "--format=custom",
      "--no-owner",
      "--no-acl",
      "--exclude-table-data=maintenance_operations",
      "--snapshot",
      snapshot,
      "--file",
      dump,
    ]);
    child.stdin.end(ATTACHMENTS + "\nCOMMIT;\n\\q\n");
    const rows = [];
    for (let item = await iterator.next(); !item.done; item = await iterator.next()) {
      const row = JSON.parse(item.value);
      await copyAttachment(root, join(target, "attachments"), row);
      rows.push(row);
    }
    await done;
    await writeFile(
      join(target, "backup-manifest.json"),
      JSON.stringify({
        version: 2,
        database: "yourtask.pgdump",
        sha256: (await hashFile(dump)).hash,
        attachments: rows,
      }),
    );
  } catch (error) {
    child.kill("SIGTERM");
    await rm(target, { recursive: true, force: true });
    throw error;
  } finally {
    lines.close();
    child.stdin.destroy();
  }
}
async function restore(root, database) {
  if (
    !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database) ||
    ["postgres", "template0", "template1"].includes(database.toLowerCase())
  )
    throw Error("Choose a new, ordinary database name");
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(join(root, "backup-manifest.json"), "utf8")),
    dump = join(root, "yourtask.pgdump");
  if (
    manifest.version !== 2 ||
    manifest.database !== "yourtask.pgdump" ||
    !Array.isArray(manifest.attachments) ||
    (await hashFile(dump)).hash !== manifest.sha256
  )
    throw Error("Invalid PostgreSQL snapshot");
  for (const row of manifest.attachments) await validateFile(join(root, "attachments"), ...row);
  await run("createdb", ["--template=template0", database]);
  try {
    await run("pg_restore", [
      "--single-transaction",
      "--exit-on-error",
      "--no-owner",
      "--no-acl",
      "--dbname",
      database,
      dump,
    ]);
    const rows = (await psql(["-d", database, "-c", ATTACHMENTS]))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    if (JSON.stringify(rows) !== JSON.stringify(manifest.attachments))
      throw Error("Restored database and attachment index differ");
    await psql(["-d", database, "-c", "UPDATE backup_settings SET running_since=NULL WHERE id=1;"]);
    if ((await psql(["-d", database, "-c", "SELECT to_regclass('maintenance_state') IS NOT NULL;"])).trim() === "t")
      await psql([
        "-d",
        database,
        "-c",
        "UPDATE maintenance_state SET backup_token=NULL,backup_pid=NULL,backup_host=NULL WHERE id=1; DELETE FROM maintenance_operations;",
      ]);
  } catch (error) {
    await run("dropdb", [database], { signal: null });
    throw error;
  }
}
async function main() {
  const url = process.env.YOURTASK_SNAPSHOT_URL;
  delete process.env.YOURTASK_SNAPSHOT_URL;
  if (url) {
    const connection = new URL(url);
    if (!["postgres:", "postgresql:"].includes(connection.protocol) || !connection.hostname)
      throw Error("Invalid PostgreSQL connection");
    const mapping = JSON.parse(await readFile(new URL("./libpq-options.json", import.meta.url), "utf8"));
    for (const [key, value] of connection.searchParams) {
      if (!["sslmode", "sslcert", "sslkey", "sslrootcert", "connect_timeout", "application_name"].includes(key))
        throw Error(
          "Unsupported PostgreSQL backup connection option: " +
            (key.slice(0, 96).replace(/[^a-zA-Z0-9_.-]/g, "?") || "(empty)"),
        );
      process.env[mapping[key]] = value;
    }
    Object.assign(process.env, {
      PGHOST: connection.hostname.replace(/^\[|\]$/g, ""),
      PGPORT: connection.port || "5432",
      PGDATABASE: decodeURIComponent(connection.pathname.replace(/^\//, "")),
      PGUSER: decodeURIComponent(connection.username),
      PGPASSWORD: decodeURIComponent(connection.password),
    });
  }
  const [action, source, target, ...extra] = process.argv.slice(2);
  if (!source || !target || extra.length)
    throw Error("Usage: snapshot.mjs stage ATTACHMENTS NEW_DIRECTORY | restore SNAPSHOT NEW_DATABASE");
  if (action === "stage") {
    if (!process.env.PGDATABASE) throw Error("Set PGDATABASE explicitly");
    await withHold(() => stage(source, target));
  } else if (action === "restore") await restore(source, target);
  else throw Error("Invalid snapshot mode");
}
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Snapshot failed");
  process.exitCode = 1;
}

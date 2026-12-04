#!/usr/bin/env node
// Offline, explicit operator mapping. Run only with the application stopped.
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

const [database, userId, issuer, subject, option] = process.argv.slice(2);
if (!database || !userId || !issuer || !subject || (option && option !== "--apply") || process.argv.length > 7) {
  console.error("Usage: node deploy/link-identity.mjs DATABASE USER_ID EXACT_ISSUER EXACT_SUBJECT [--apply]");
  process.exit(2);
}
const url = new URL(issuer);
if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
  throw new Error("Issuer must be the exact trusted HTTPS issuer without credentials, query or fragment");
}
const apply = option === "--apply";
const db = new Database(database, { fileMustExist: true, readonly: !apply });
try {
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    const user = db.prepare("SELECT id, name, role, deactivated_at FROM users WHERE id = ?").get(userId);
    if (!user || user.deactivated_at !== null) throw new Error("Select an existing active local user ID");
    const target = db
      .prepare("SELECT user_id FROM identity_bindings WHERE issuer = ? AND subject = ?")
      .get(issuer, subject);
    if (target && target.user_id !== userId)
      throw new Error("Target identity already belongs to another local user; no automatic merge");
    const previous = db
      .prepare("SELECT issuer, subject FROM identity_bindings WHERE user_id = ? ORDER BY issuer, subject")
      .all(userId);
    console.log(
      JSON.stringify({ operation: apply ? "apply" : "preview", user, previous, target: { issuer, subject } }),
    );
    if (!apply) return;
    db.prepare("INSERT OR IGNORE INTO identity_bindings (issuer, subject, user_id) VALUES (?, ?, ?)").run(
      issuer,
      subject,
      userId,
    );
    db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(Date.now(), userId);
    db.prepare(
      "INSERT INTO security_events (id, at, actor_id, actor_name, action, detail) VALUES (?, ?, NULL, ?, ?, ?)",
    ).run(
      randomUUID(),
      Date.now(),
      "offline administrator",
      "auth.identity_link",
      JSON.stringify({ userId, issuer, subject }),
    );
  })();
} finally {
  db.close();
}

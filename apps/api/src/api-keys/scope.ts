import type { Database } from "../db/index.js";

export const apiKeyAudience = "yourtask";
export const apiKeyOperation = "tickets:read";
export const apiKeyListOperation = "tickets:list";
export const legacyFields = [
  { id: "field.title", label: "Название" },
  { id: "field.typeId", label: "Тип" },
  { id: "field.statusId", label: "Статус" },
];
export const fields = [
  ...legacyFields,
  { id: "field.createdAt", label: "Дата создания" },
  { id: "field.updatedAt", label: "Дата изменения" },
];

/** Run inside the startup transaction, after importing protected-space policies.
 * The old grant included the three original fields and all then-visible ordinary spaces.
 * Even an empty snapshot is final. Nothing is expanded when a key is used. */
export async function freezeLegacyReadScopes(db: Database) {
  const claimed = await db
    .prepare("UPDATE access_bootstrap SET key_scopes_imported_at=? WHERE id=1 AND key_scopes_imported_at IS NULL")
    .run(Date.now());
  if (!claimed.changes) return;
  const keys = (await db
    .prepare(
      `SELECT k.id,k.operations,u.is_test FROM product_api_keys k
    JOIN users u ON u.id=k.owner_id WHERE k.audience=? AND k.revoked_at IS NULL`,
    )
    .all(apiKeyAudience)) as { id: string; operations: string; is_test: number }[];
  if (!keys.length) return;
  const spaces = (await db.prepare("SELECT id,is_test FROM spaces WHERE access_policy='open' ORDER BY id").all()) as {
    id: string;
    is_test: number;
  }[];
  for (const key of keys) {
    const ops: unknown = JSON.parse(key.operations);
    if (!Array.isArray(ops) || ops.length !== 1 || ops[0] !== apiKeyOperation) continue;
    const scope = spaces.filter((s) => !s.is_test || key.is_test).map((s) => "space." + s.id);
    const snapshot = [apiKeyOperation, ...legacyFields.map((f) => f.id), ...scope];
    await db
      .prepare("UPDATE product_api_keys SET operations=? WHERE id=? AND operations=? AND revoked_at IS NULL")
      .run(JSON.stringify(snapshot), key.id, key.operations);
  }
}

import type { Database } from "../db/index.js";
import { jsonEach } from "../db/product-sql.js";

/** A text query may search description sections backed by different fields on each ticket. */
export const DESCRIPTION_SECTIONS = "__description_sections";

/** A field is hidden only when every effective profile masks it; no profiles means no masks. */
export async function maskedFieldsFor(db: Database, profilesByKey: Map<string, Set<string>>) {
  const profiles = [...new Set([...profilesByKey.values()].flatMap((values) => [...values]))];
  const rows = profiles.length
    ? ((await db
        .prepare(
          `SELECT f.key, m.profile_id AS profile FROM field_masks m JOIN ticket_fields f ON f.id = m.field_id
     WHERE m.profile_id IN (SELECT value FROM ${jsonEach(db)}(?))`,
        )
        .all(JSON.stringify(profiles))) as { key: string; profile: string }[])
    : [];
  const byField = new Map<string, Set<string>>();
  for (const row of rows) byField.set(row.key, (byField.get(row.key) ?? new Set()).add(row.profile));
  return new Map(
    [...profilesByKey].map(([key, effective]) => [
      key,
      new Set(
        effective.size
          ? [...byField]
              .filter(([, hidden]) => [...effective].every((profile) => hidden.has(profile)))
              .map(([field]) => field)
          : [],
      ),
    ]),
  );
}

import {
  ApiKeyError,
  apiKeyExpiryIso,
  apiKeyDeadline,
  createAsyncApiKeyService,
  type ApiKeyRecord,
} from "@yourworkspace/api-keys";
import type { Database } from "../db/index.js";
import { apiKeyExpirySeconds, type ApiKeyChoiceGroup } from "@yourworkspace/service/api-key-management";
import { AppError } from "../errors.js";
import { recordSecurityEvent, recordSecurityEvents, type SecurityActor } from "../security/audit.js";

import { apiKeyAudience, apiKeyOperation, apiKeyListOperation, fields, legacyFields } from "./scope.js";
export { apiKeyAudience, apiKeyOperation };
export const externalTicketPath = "/api/v1/external/tickets/:key";

type StoredKey = Omit<ApiKeyRecord, "operations"> & { operations: string; label: string };
const columns = `id,label,token_hash AS "tokenHash",audience,operations,owner_id AS "ownerId",
  created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt"`;

export function productApiKeys(db: Database) {
  async function spaces(isTest: boolean) {
    return (
      (await db
        .prepare("SELECT id,name FROM spaces WHERE access_policy='open' AND (is_test=0 OR ?=1) ORDER BY lower(name)")
        .all(+isTest)) as {
        id: string;
        name: string;
      }[]
    ).map((s) => ({ id: "space." + s.id, label: s.name }));
  }
  async function groups(isTest: boolean): Promise<ApiKeyChoiceGroup[]> {
    return [
      {
        title: "Операции · выберите хотя бы одну",
        choices: [
          { id: apiKeyOperation, label: "Чтение карточки по номеру", checked: true },
          { id: apiKeyListOperation, label: "Список карточек (до 100)", checked: false },
        ],
      },
      { title: "Пространства · выберите хотя бы одно", choices: await spaces(isTest) },
      {
        title: "Поля карточки · номер включён всегда",
        choices: fields.map((f) => ({ ...f, checked: legacyFields.some((legacy) => legacy.id === f.id) })),
      },
    ];
  }
  const owner = async (id: string) =>
    (await db
      .prepare(
        `SELECT id,name,is_test AS "isTest" FROM users WHERE id=? AND role='superadmin' AND deactivated_at IS NULL`,
      )
      .get(id)) as { id: string; name: string; isTest: number } | undefined;
  async function lifecycle(now: () => number = Date.now, label = "") {
    // A formerly open space is still a known operation. Only issuance and the
    // actual read consult today's visibility, so unrelated grants keep working.
    const knownSpaces = (await db.prepare("SELECT id FROM spaces ORDER BY id").all()) as { id: string }[];
    return createAsyncApiKeyService({
      prefix: "ytt_",
      now,
      catalog: {
        [apiKeyAudience]: {
          allowNoExpiry: true,
          operations: [
            apiKeyOperation,
            apiKeyListOperation,
            ...fields.map((f) => f.id),
            ...knownSpaces.map((s) => "space." + s.id),
          ],
        },
      },
      authorizeIssue: async (id) => !!(await owner(id)),
      authorizeRevoke: async (id) => !!(await owner(id)),
      ownerEligible: async (id) => !!(await owner(id)),
      persist: async (key) => {
        await db
          .prepare(
            `INSERT INTO product_api_keys(id,label,token_hash,audience,operations,owner_id,created_at,expires_at,revoked_at)
          VALUES(?,?,?,?,?,?,?,?,NULL)`,
          )
          .run(
            key.id,
            label,
            key.tokenHash,
            key.audience,
            JSON.stringify(key.operations),
            key.ownerId,
            key.createdAt,
            key.expiresAt,
          );
      },
      findByHash: async (hash) => {
        const row = (await db.prepare(`SELECT ${columns} FROM product_api_keys WHERE token_hash=?`).get(hash)) as
          | StoredKey
          | undefined;
        return row ? { ...row, operations: JSON.parse(row.operations) as string[] } : undefined;
      },
      markRevoked: async (id, at) =>
        !!(await db.prepare("UPDATE product_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(at, id))
          .changes,
    });
  }
  function translate(error: unknown): never {
    if (error instanceof ApiKeyError) {
      if (error.code === "forbidden") throw new AppError(403, "forbidden");
      if (error.code === "not_found") throw new AppError(404, "not_found");
      throw new AppError(400, "bad_request", "Invalid API key grant");
    }
    throw error;
  }
  async function readTickets(token: unknown, key?: string) {
    // Re-check the grant after the asynchronous directory check. The same
    // scoped SELECT defines visibility for both single and list responses.
    const operation = key === undefined ? apiKeyListOperation : apiKeyOperation;
    const verified = await (await lifecycle()).verify(token, { audience: apiKeyAudience, operation });
    if (!verified.active) throw new AppError(401, "unauthenticated");
    const current = await owner(verified.key.ownerId);
    if (!current) throw new AppError(401, "unauthenticated");
    const ops = verified.key.operations;
    const selected = ops.filter((op) => op.startsWith("space.")).map((op) => op.slice(6));
    if (!selected.length) return [];
    const rows = (await db
      .prepare(
        `SELECT t.key,t.title,t.type_id AS "typeId",t.status_id AS "statusId",t.created_at AS "createdAt",t.updated_at AS "updatedAt"
      FROM tickets t JOIN spaces s ON s.id=t.space_id
      WHERE s.access_policy='open' AND t.space_id IN (${selected.map(() => "?").join(",")})
      AND t.deleted_at IS NULL AND t.purged_at IS NULL AND ((s.is_test=0 AND t.is_test=0) OR ?=1)
      ${key === undefined ? "ORDER BY t.key LIMIT 100" : "AND t.key=?"}`,
      )
      .all(...selected, current.isTest, ...(key === undefined ? [] : [key]))) as {
      key: string;
      title: string;
      typeId: string;
      statusId: string;
      createdAt: number;
      updatedAt: number;
    }[];
    await recordSecurityEvents(
      db,
      current,
      "api_key.read",
      rows.map((row) => ({ id: verified.key.id, key: row.key })),
    );
    return rows.map((ticket) => ({
      key: ticket.key,
      ...(ops.includes("field.title") ? { title: ticket.title } : {}),
      ...(ops.includes("field.typeId") ? { typeId: ticket.typeId } : {}),
      ...(ops.includes("field.statusId") ? { statusId: ticket.statusId } : {}),
      ...(ops.includes("field.createdAt") ? { createdAt: ticket.createdAt } : {}),
      ...(ops.includes("field.updatedAt") ? { updatedAt: ticket.updatedAt } : {}),
    }));
  }
  return {
    groups,
    async list(viewerId: string) {
      const labels = new Map([...(await spaces(true)), ...fields].map((x) => [x.id, x.label]));
      const current = await owner(viewerId);
      const editable = new Set(
        current ? (await groups(!!current.isTest)).flatMap((g) => g.choices.map((c) => c.id)) : [],
      );
      function permissions(raw: string) {
        const ops: string[] = JSON.parse(raw);
        if (!ops.some((o) => o.startsWith("space."))) return "Нет доступных пространств";
        return (
          ops
            .filter((o) => [apiKeyOperation, apiKeyListOperation].includes(o))
            .map((operation) => (operation === apiKeyListOperation ? "Список карточек" : "Чтение карточки по номеру"))
            .join(", ") +
          " · " +
          ops
            .filter((o) => o.startsWith("space."))
            .map((o) => labels.get(o) ?? "Недоступное пространство")
            .join(", ") +
          " · " +
          ["Номер", ...fields.filter((f) => ops.includes(f.id)).map((f) => f.label)].join(", ")
        );
      }
      return (
        (await db
          .prepare(
            `SELECT id,label,owner_id AS "ownerId",audience,operations,expires_at AS "expiresAt",revoked_at AS "revokedAt" FROM product_api_keys ORDER BY created_at DESC,id`,
          )
          .all()) as {
          id: string;
          label: string;
          ownerId: string;
          audience: string;
          operations: string;
          expiresAt: number;
          revokedAt: number | null;
        }[]
      ).map((row) => ({
        id: row.id,
        label: row.label,
        permissions: permissions(row.operations),
        expiresAt: apiKeyExpiryIso(row.expiresAt),
        ...(row.ownerId === viewerId &&
        row.audience === apiKeyAudience &&
        row.revokedAt === null &&
        row.expiresAt > Date.now() &&
        (JSON.parse(row.operations) as string[]).every((op) => editable.has(op))
          ? { selected: JSON.parse(row.operations) as string[] }
          : {}),
        revoked: row.revokedAt !== null,
      }));
    },
    async issue(actor: SecurityActor, label: unknown, expiresAt: unknown, choices: readonly string[]) {
      if (typeof label !== "string" || !label.trim() || label.trim().length > 100)
        throw new AppError(400, "bad_request", "Choose a name of 1–100 characters");
      const now = Date.now(),
        ttlSeconds = apiKeyExpirySeconds(expiresAt, now);
      if (ttlSeconds === undefined) throw new AppError(400, "bad_request", "Choose a future expiry in UTC");
      return await db.transaction(async () => {
        try {
          const current = await owner(actor.id ?? "");
          if (!current) throw new AppError(403, "forbidden");
          const allowed = new Set((await groups(!!current.isTest)).flatMap((g) => g.choices.map((c) => c.id)));
          if (
            !choices.some((c) => c.startsWith("space.")) ||
            !choices.some((c) => c === apiKeyOperation || c === apiKeyListOperation) ||
            choices.some((c) => !allowed.has(c))
          )
            throw new AppError(400, "bad_request", "Choose a valid space");
          const issued = await (
            await lifecycle(() => now, label.trim())
          ).issue(actor.id ?? "", {
            audience: apiKeyAudience,
            operations: choices,
            ttlSeconds,
          });
          await recordSecurityEvent(db, actor, "api_key.issue", {
            id: issued.key.id,
            audience: apiKeyAudience,
            operations: choices.filter((choice) => choice === apiKeyOperation || choice === apiKeyListOperation),
            choices,
            expiresAt: issued.key.expiresAt,
          });
          return issued.token;
        } catch (error) {
          return translate(error);
        }
      })();
    },
    async connections() {
      const rows = (await db
        .prepare(
          `SELECT expires_at AS "expiresAt", 'notifications' AS kind FROM bot_notification_credentials
        UNION ALL SELECT expires_at AS "expiresAt", 'tickets' AS kind FROM bot_ticket_credentials ORDER BY "expiresAt" DESC`,
        )
        .all()) as { expiresAt: number; kind: string }[];
      return rows.map((row) => ({
        label: row.kind === "notifications" ? "Бот · уведомления" : "Бот · изменения карточек",
        permissions:
          row.kind === "notifications"
            ? "notifications:read · Чтение уведомлений связанного аккаунта; доступ проверяется при запросе"
            : "tickets:preview · Предпросмотр и план изменений карточек связанного аккаунта; применение требует отдельного подтверждения и действующих прав",
        expiresAt: apiKeyExpiryIso(row.expiresAt),
      }));
    },
    async update(actor: SecurityActor, id: string, label: unknown, expiresAt: unknown, choices: readonly string[]) {
      if (typeof label !== "string" || !label.trim() || label.trim().length > 100)
        throw new AppError(400, "bad_request");
      const now = Date.now(),
        ttl = apiKeyExpirySeconds(expiresAt, now);
      if (ttl === undefined) throw new AppError(400, "bad_request");
      await db.transaction(async () => {
        const current = await owner(actor.id ?? "");
        if (!current) throw new AppError(403, "forbidden");
        const allowed = new Set((await groups(!!current.isTest)).flatMap((g) => g.choices.map((c) => c.id)));
        if (
          !choices.some((c) => c.startsWith("space.")) ||
          !choices.some((c) => c === apiKeyOperation || c === apiKeyListOperation) ||
          choices.some((c) => !allowed.has(c))
        )
          throw new AppError(400, "bad_request");
        const result = await db
          .prepare(
            `UPDATE product_api_keys SET label=?,operations=?,expires_at=?
          WHERE id=? AND owner_id=? AND audience=? AND revoked_at IS NULL AND expires_at>?`,
          )
          .run(
            label.trim(),
            JSON.stringify([...new Set(choices)]),
            apiKeyDeadline(ttl, now),
            id,
            actor.id,
            apiKeyAudience,
            now,
          );
        if (!result.changes) throw new AppError(404, "not_found");
        await recordSecurityEvent(db, actor, "api_key.update", { id, choices, expiresAt: apiKeyDeadline(ttl, now) });
      })();
    },
    async revoke(actor: SecurityActor, id: string) {
      await db.transaction(async () => {
        try {
          await (await lifecycle()).revoke(actor.id ?? "", id);
          await recordSecurityEvent(db, actor, "api_key.revoke", { id });
        } catch (error) {
          translate(error);
        }
      })();
    },
    async ownerForToken(token: unknown, operation = apiKeyOperation) {
      const verified = await (await lifecycle()).verify(token, { audience: apiKeyAudience, operation });
      return verified.active ? verified.key.ownerId : undefined;
    },
    async ticketList(token: unknown) {
      return { items: await readTickets(token) };
    },
    async ticket(token: unknown, key: string) {
      if (!key) throw new AppError(404, "not_found");
      const [ticket] = await readTickets(token, key);
      if (!ticket) throw new AppError(404, "not_found");
      return ticket;
    },
  };
}

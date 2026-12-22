import { ApiKeyError, createAsyncApiKeyService, type ApiKeyRecord } from "@yourworkspace/api-keys";
import type { Database } from "../db/index.js";
import { accessService } from "../access/service.js";
import { apiKeyExpirySeconds, type ApiKeyChoiceGroup } from "@yourworkspace/service/api-key-management";
import { AppError } from "../errors.js";
import { recordSecurityEvent, type SecurityActor } from "../security/audit.js";

import { apiKeyAudience, apiKeyOperation, fields } from "./scope.js";
export { apiKeyAudience, apiKeyOperation };
export const externalTicketPath = "/api/v1/external/tickets/:key";

type StoredKey = Omit<ApiKeyRecord, "operations"> & { operations: string; label: string };
const columns = `id,label,token_hash AS "tokenHash",audience,operations,owner_id AS "ownerId",
  created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt"`;

export function productApiKeys(db: Database) {
  const access = accessService(db);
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
      { title: "Пространства · выберите хотя бы одно", choices: await spaces(isTest) },
      { title: "Поля карточки · номер включён всегда", choices: fields.map((f) => ({ ...f, checked: true })) },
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
          operations: [apiKeyOperation, ...fields.map((f) => f.id), ...knownSpaces.map((s) => "space." + s.id)],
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
  return {
    groups,
    async list() {
      const labels = new Map([...(await spaces(true)), ...fields].map((x) => [x.id, x.label]));
      function permissions(raw: string) {
        const ops: string[] = JSON.parse(raw);
        if (!ops.some((o) => o.startsWith("space."))) return "Нет доступных пространств";
        return (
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
            `SELECT id,label,operations,expires_at AS "expiresAt",revoked_at AS "revokedAt" FROM product_api_keys ORDER BY created_at DESC,id`,
          )
          .all()) as { id: string; label: string; operations: string; expiresAt: number; revokedAt: number | null }[]
      ).map((row) => ({
        id: row.id,
        label: row.label,
        permissions: permissions(row.operations),
        expiresAt: new Date(row.expiresAt).toISOString(),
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
          if (!choices.some((c) => c.startsWith("space.")) || choices.some((c) => !allowed.has(c)))
            throw new AppError(400, "bad_request", "Choose a valid space");
          const issued = await (
            await lifecycle(() => now, label.trim())
          ).issue(actor.id ?? "", {
            audience: apiKeyAudience,
            operations: [apiKeyOperation, ...choices],
            ttlSeconds,
          });
          await recordSecurityEvent(db, actor, "api_key.issue", {
            id: issued.key.id,
            audience: apiKeyAudience,
            operation: apiKeyOperation,
            choices,
            expiresAt: issued.key.expiresAt,
          });
          return issued.token;
        } catch (error) {
          return translate(error);
        }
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
    async ownerForToken(token: unknown) {
      const verified = await (
        await lifecycle()
      ).verify(token, { audience: apiKeyAudience, operation: apiKeyOperation });
      return verified.active ? verified.key.ownerId : undefined;
    },
    async ticket(token: unknown, key: string) {
      const verified = await (
        await lifecycle()
      ).verify(token, { audience: apiKeyAudience, operation: apiKeyOperation });
      if (!verified.active)
        throw new AppError(401, "unauthenticated", "A valid local tickets:read API key is required");
      const current = await owner(verified.key.ownerId);
      if (!current) throw new AppError(401, "unauthenticated");
      const ticket = (await db
        .prepare(
          `SELECT space_id AS "spaceId",key,title,type_id AS "typeId",status_id AS "statusId" FROM tickets
        WHERE key=? AND deleted_at IS NULL AND purged_at IS NULL AND (is_test=0 OR ?=1)`,
        )
        .get(key, current.isTest)) as
        | { spaceId: string; key: string; title: string; typeId: string; statusId: string }
        | undefined;
      const ops = verified.key.operations;
      if (!ticket || (await access.isRestrictedSpace(ticket.spaceId)) || !ops.includes("space." + ticket.spaceId))
        throw new AppError(404, "not_found");
      await recordSecurityEvent(db, current, "api_key.read", { id: verified.key.id, key: ticket.key });
      return {
        key: ticket.key,
        ...(ops.includes("field.title") ? { title: ticket.title } : {}),
        ...(ops.includes("field.typeId") ? { typeId: ticket.typeId } : {}),
        ...(ops.includes("field.statusId") ? { statusId: ticket.statusId } : {}),
      };
    },
  };
}

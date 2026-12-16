import { ApiKeyError, createApiKeyService, type ApiKeyRecord } from "@yourworkspace/api-keys";
import type { Database } from "../db/index.js";
import { apiKeyExpirySeconds } from "../sdk-api-key-management.js";
import { AppError } from "../errors.js";
import { recordSecurityEvent, type SecurityActor } from "../security/audit.js";

export const apiKeyAudience = "yourtask";
export const apiKeyOperation = "tickets:read";
export const externalTicketPath = "/api/v1/external/tickets/:key";

type StoredKey = Omit<ApiKeyRecord, "operations"> & { operations: string; label: string };
const columns = `id,label,token_hash AS "tokenHash",audience,operations,owner_id AS "ownerId",
  created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt"`;

export function productApiKeys(db: Database) {
  const owner = (id: string) =>
    db
      .prepare(
        `SELECT id,name,is_test AS "isTest" FROM users WHERE id=? AND role='superadmin' AND deactivated_at IS NULL`,
      )
      .get(id) as { id: string; name: string; isTest: number } | undefined;
  function lifecycle(now: () => number = Date.now, label = "") {
    return createApiKeyService({
      prefix: "ytt_",
      now,
      catalog: { [apiKeyAudience]: { operations: [apiKeyOperation] } },
      authorizeIssue: (id) => !!owner(id),
      authorizeRevoke: (id) => !!owner(id),
      ownerEligible: (id) => !!owner(id),
      persist: (key) => {
        db.prepare(
          `INSERT INTO product_api_keys(id,label,token_hash,audience,operations,owner_id,created_at,expires_at,revoked_at)
          VALUES(?,?,?,?,?,?,?,?,NULL)`,
        ).run(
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
      findByHash: (hash) => {
        const row = db.prepare(`SELECT ${columns} FROM product_api_keys WHERE token_hash=?`).get(hash) as
          | StoredKey
          | undefined;
        return row ? { ...row, operations: JSON.parse(row.operations) as string[] } : undefined;
      },
      markRevoked: (id, at) =>
        !!db.prepare("UPDATE product_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(at, id).changes,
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
    list() {
      return (
        db
          .prepare(
            `SELECT id,label,expires_at AS "expiresAt",revoked_at AS "revokedAt" FROM product_api_keys ORDER BY created_at DESC,id`,
          )
          .all() as { id: string; label: string; expiresAt: number; revokedAt: number | null }[]
      ).map((row) => ({
        id: row.id,
        label: row.label,
        expiresAt: new Date(row.expiresAt).toISOString(),
        revoked: row.revokedAt !== null,
      }));
    },
    issue(actor: SecurityActor, label: unknown, expiresAt: unknown) {
      if (typeof label !== "string" || !label.trim() || label.trim().length > 100)
        throw new AppError(400, "bad_request", "Choose a name of 1–100 characters");
      const now = Date.now(),
        ttlSeconds = apiKeyExpirySeconds(expiresAt, now);
      if (ttlSeconds === undefined) throw new AppError(400, "bad_request", "Choose a future expiry in UTC");
      return db.transaction(() => {
        try {
          const issued = lifecycle(() => now, label.trim()).issue(actor.id ?? "", {
            audience: apiKeyAudience,
            operations: [apiKeyOperation],
            ttlSeconds,
          });
          recordSecurityEvent(db, actor, "api_key.issue", {
            id: issued.key.id,
            audience: apiKeyAudience,
            operation: apiKeyOperation,
            expiresAt: issued.key.expiresAt,
          });
          return issued.token;
        } catch (error) {
          return translate(error);
        }
      })();
    },
    revoke(actor: SecurityActor, id: string) {
      db.transaction(() => {
        try {
          lifecycle().revoke(actor.id ?? "", id);
          recordSecurityEvent(db, actor, "api_key.revoke", { id });
        } catch (error) {
          translate(error);
        }
      })();
    },
    ownerForToken(token: unknown) {
      const verified = lifecycle().verify(token, { audience: apiKeyAudience, operation: apiKeyOperation });
      return verified.active ? verified.key.ownerId : undefined;
    },
    ticket(token: unknown, key: string) {
      const verified = lifecycle().verify(token, { audience: apiKeyAudience, operation: apiKeyOperation });
      if (!verified.active)
        throw new AppError(401, "unauthenticated", "A valid local tickets:read API key is required");
      const current = owner(verified.key.ownerId);
      if (!current) throw new AppError(401, "unauthenticated");
      const ticket = db
        .prepare(
          `SELECT key,title,type_id AS "typeId",status_id AS "statusId" FROM tickets
        WHERE key=? AND deleted_at IS NULL AND purged_at IS NULL AND (is_test=0 OR ?=1)`,
        )
        .get(key, current.isTest) as { key: string; title: string; typeId: string; statusId: string } | undefined;
      if (!ticket) throw new AppError(404, "not_found");
      recordSecurityEvent(db, current, "api_key.read", { id: verified.key.id, key: ticket.key });
      return ticket;
    },
  };
}

import { and, eq, isNull, lt, ne, or, isNotNull } from "drizzle-orm";
import type { Orm } from "../db/index.js";
import { sessions } from "../db/schema.js";
import type { SessionRepository, SessionRow } from "./sessions.js";
export class IntegratedSessionRepository implements SessionRepository {
  constructor(private readonly orm: Orm) {}
  insert(session: SessionRow): void {
    this.orm
      .delete(sessions)
      .where(or(lt(sessions.expiresAt, Date.now()), isNotNull(sessions.revokedAt)))
      .run();
    this.orm.insert(sessions).values(session).run();
  }
  find(tokenHash: string): SessionRow | undefined {
    return this.orm.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
  }
  list(userId: string): SessionRow[] {
    return this.orm
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .all();
  }
  patch(id: string, values: Partial<SessionRow>): void {
    this.orm
      .update(sessions)
      .set(values)
      .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)))
      .run();
  }
  revoke(userId: string, sessionId?: string, exceptSessionId?: string): number {
    const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
    if (sessionId) conditions.push(eq(sessions.id, sessionId));
    if (exceptSessionId) conditions.push(ne(sessions.id, exceptSessionId));
    return this.orm
      .update(sessions)
      .set({ revokedAt: Date.now() })
      .where(and(...conditions))
      .run().changes;
  }
  async close() {}
}

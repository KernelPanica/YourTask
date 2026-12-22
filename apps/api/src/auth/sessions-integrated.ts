import { and, eq, isNull, lt, ne, or, isNotNull } from "drizzle-orm";
import type { Orm } from "../db/index.js";
import { sessions } from "../db/schema.js";
import type { SessionRepository, SessionRow } from "./sessions.js";
export class IntegratedSessionRepository implements SessionRepository {
  constructor(private readonly orm: Orm) {}
  async insert(session: SessionRow): Promise<void> {
    await this.orm
      .delete(sessions)
      .where(or(lt(sessions.expiresAt, Date.now()), isNotNull(sessions.revokedAt)))
      .run();
    await this.orm.insert(sessions).values(session).run();
  }
  async find(tokenHash: string): Promise<SessionRow | undefined> {
    return await this.orm.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
  }
  async list(userId: string): Promise<SessionRow[]> {
    return await this.orm
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .all();
  }
  async patch(id: string, values: Partial<SessionRow>): Promise<void> {
    await this.orm
      .update(sessions)
      .set(values)
      .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)))
      .run();
  }
  async revoke(userId: string, sessionId?: string, exceptSessionId?: string): Promise<number> {
    const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
    if (sessionId) conditions.push(eq(sessions.id, sessionId));
    if (exceptSessionId) conditions.push(ne(sessions.id, exceptSessionId));
    const affected = await this.orm
      .update(sessions)
      .set({ revokedAt: Date.now() })
      .where(and(...conditions))
      .returning({ id: sessions.id })
      .all();
    return affected.length;
  }
  async ready() {}
  async close() {}
}

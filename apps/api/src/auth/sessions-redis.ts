import { createClient } from "@redis/client";
import type { SessionRepository, SessionRow } from "./sessions.js";

/** Bounded, asynchronous Redis commands. Never queue operations for replay after disconnect. */
export class RedisSessionRepository implements SessionRepository {
  private readonly key: string;
  private readonly client: ReturnType<typeof createClient>;
  private connection: Promise<unknown> | undefined;
  private closed = false;
  constructor(url: string, namespace: string) {
    const parsed = new URL(url);
    if (!["redis:", "rediss:"].includes(parsed.protocol)) throw new Error("Session URL must use redis or rediss");
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(namespace))
      throw new Error("Session namespace must identify this installation");
    this.key = "yourtask:{" + namespace + "}:sessions:";
    this.client = createClient({
      url,
      disableOfflineQueue: true,
      socket: { connectTimeout: 2000, reconnectStrategy: false },
    });
    this.client.on("error", () => {});
  }
  async ready() {
    await this.eval("return 1", []);
  }
  async close() {
    this.closed = true;
    if (this.client.isOpen) this.client.destroy();
    await this.connection?.catch(() => {});
  }
  private async eval(script: string, args: string[]): Promise<unknown> {
    if (this.closed) throw new Error("Redis session store is closed");
    try {
      if (!this.client.isReady) {
        this.connection ??= this.client.connect().finally(() => {
          this.connection = undefined;
        });
        await this.connection;
      }
      return await this.client.sendCommand(["EVAL", script, "1", this.key, ...args], {
        timeout: 5000,
        rejectInFlight: true,
      });
    } catch {
      throw new Error("Redis session store unavailable");
    }
  }
  async insert(session: SessionRow): Promise<void> {
    await this.eval(
      `local base=KEYS[1]; local s=cjson.decode(ARGV[1]); local deadline=s.expiresAt
redis.call('SET',base..'record:'..s.id,ARGV[1],'PXAT',deadline)
redis.call('SET',base..'token:'..s.tokenHash,s.id,'PXAT',deadline)
local index=base..'user:'..s.userId; redis.call('SADD',index,s.id)
local ttl=redis.call('PTTL',index); local now=tonumber(ARGV[2]); redis.call('PEXPIREAT',index,math.max(deadline,now+math.max(0,ttl))); return 1`,
      [JSON.stringify(session), String(Date.now())],
    );
  }
  async find(tokenHash: string): Promise<SessionRow | undefined> {
    const raw = await this.eval(
      `local id=redis.call('GET',KEYS[1]..'token:'..ARGV[1]); if not id then return nil end
return redis.call('GET',KEYS[1]..'record:'..id)`,
      [tokenHash],
    );
    return typeof raw === "string" ? (JSON.parse(raw) as SessionRow) : undefined;
  }
  async list(userId: string): Promise<SessionRow[]> {
    const values = (await this.eval(
      `local index=KEYS[1]..'user:'..ARGV[1]; local ids=redis.call('SMEMBERS',index); local result={}
for _,id in ipairs(ids) do local raw=redis.call('GET',KEYS[1]..'record:'..id); if raw then table.insert(result,raw) else redis.call('SREM',index,id) end end
return result`,
      [userId],
    )) as string[];
    return values.map((value) => JSON.parse(value) as SessionRow);
  }
  async patch(id: string, values: Partial<SessionRow>): Promise<void> {
    await this.eval(
      `local key=KEYS[1]..'record:'..ARGV[1]; local raw=redis.call('GET',key); if not raw then return 0 end
local s=cjson.decode(raw); if s.revokedAt~=cjson.null or s.expiresAt<=tonumber(ARGV[3]) then return 0 end
for k,v in pairs(cjson.decode(ARGV[2])) do s[k]=v end
redis.call('SET',key,cjson.encode(s),'KEEPTTL'); return 1`,
      [id, JSON.stringify(values), String(Date.now())],
    );
  }
  async revoke(userId: string, sessionId?: string, exceptSessionId?: string): Promise<number> {
    return Number(
      await this.eval(
        `local base=KEYS[1]; local index=base..'user:'..ARGV[1]; local ids=redis.call('SMEMBERS',index); local n=0
for _,id in ipairs(ids) do if (ARGV[2]=='' or id==ARGV[2]) and id~=ARGV[3] then
 local raw=redis.call('GET',base..'record:'..id)
 if raw then local s=cjson.decode(raw); if s.userId==ARGV[1] then redis.call('DEL',base..'record:'..id,base..'token:'..s.tokenHash); n=n+1 end end
 redis.call('SREM',index,id)
end end
return n`,
        [userId, sessionId ?? "", exceptSessionId ?? ""],
      ),
    );
  }
}

import { Worker } from "node:worker_threads";
import type { SessionRepository, SessionRow } from "./sessions.js";

// Keep network I/O off the synchronous database thread, with bounded waits.
const workerSource = `
const { parentPort, workerData } = require('node:worker_threads');
const moduleReady = import('@redis/client');
let client;
async function connected() {
  if (client?.isReady) return client;
  if (client?.isOpen) client.destroy();
  const {createClient} = await moduleReady;
  client = createClient({url: workerData.url, disableOfflineQueue: true, socket: {connectTimeout: 2000, reconnectStrategy: false}});
  client.on('error', () => {}); await client.connect(); return client;
}
parentPort.on('message', async ({command, shared}) => {
  const state = new Int32Array(shared, 0, 2);
  try {
    const result = await (await connected()).sendCommand(command);
    const bytes = Buffer.from(JSON.stringify({result}));
    if (bytes.length > shared.byteLength - 8) throw Error('Session response exceeds limit');
    new Uint8Array(shared, 8, bytes.length).set(bytes); Atomics.store(state, 1, bytes.length);
  } catch {
    const bytes = Buffer.from(JSON.stringify({error: 'Redis session store unavailable'}));
    new Uint8Array(shared, 8, bytes.length).set(bytes); Atomics.store(state, 1, bytes.length);
  } finally { Atomics.store(state, 0, 1); Atomics.notify(state, 0); }
});
moduleReady.catch(() => {});
`;
export class RedisSessionRepository implements SessionRepository {
  private worker: Worker;
  private buffer = new SharedArrayBuffer(8 + 4 * 1024 * 1024);
  private readonly url: string;
  private readonly key: string;
  constructor(url: string, namespace: string) {
    const parsed = new URL(url);
    if (!["redis:", "rediss:"].includes(parsed.protocol)) throw new Error("Session URL must use redis or rediss");
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(namespace))
      throw new Error("Session namespace must identify this installation");
    this.key = `yourtask:{${namespace}}:sessions:`;
    this.url = url;
    this.worker = this.startWorker();
    try {
      this.command(["PING"]);
    } catch (error) {
      void this.worker.terminate();
      throw error;
    }
  }
  private startWorker() {
    const worker = new Worker(workerSource, { eval: true, execArgv: [], workerData: { url: this.url } });
    worker.on("error", () => {});
    worker.unref();
    return worker;
  }
  close() {
    return this.worker.terminate();
  }
  private command(command: string[]): unknown {
    const shared = this.buffer;
    const state = new Int32Array(shared, 0, 2);
    Atomics.store(state, 0, 0);
    this.worker.postMessage({ command, shared });
    if (Atomics.wait(state, 0, 0, 5000) === "timed-out") {
      void this.worker.terminate();
      // A late worker reply must never wake the next command.
      this.buffer = new SharedArrayBuffer(shared.byteLength);
      this.worker = this.startWorker();
      throw new Error("Redis session store timed out");
    }
    const response = JSON.parse(Buffer.from(shared, 8, Atomics.load(state, 1)).toString()) as {
      result?: unknown;
      error?: string;
    };
    if (response.error) throw new Error(response.error);
    return response.result;
  }
  private eval(script: string, args: string[]): unknown {
    return this.command(["EVAL", script, "1", this.key, ...args]);
  }
  insert(session: SessionRow): void {
    this.eval(
      `local base=KEYS[1]; local s=cjson.decode(ARGV[1]); local deadline=s.expiresAt
redis.call('SET',base..'record:'..s.id,ARGV[1],'PXAT',deadline)
redis.call('SET',base..'token:'..s.tokenHash,s.id,'PXAT',deadline)
local index=base..'user:'..s.userId; redis.call('SADD',index,s.id)
local ttl=redis.call('PTTL',index); local now=tonumber(ARGV[2]); redis.call('PEXPIREAT',index,math.max(deadline,now+math.max(0,ttl))); return 1`,
      [JSON.stringify(session), String(Date.now())],
    );
  }
  find(tokenHash: string): SessionRow | undefined {
    const raw = this.eval(
      `local id=redis.call('GET',KEYS[1]..'token:'..ARGV[1]); if not id then return nil end
return redis.call('GET',KEYS[1]..'record:'..id)`,
      [tokenHash],
    );
    return typeof raw === "string" ? (JSON.parse(raw) as SessionRow) : undefined;
  }
  list(userId: string): SessionRow[] {
    const values = this.eval(
      `local index=KEYS[1]..'user:'..ARGV[1]; local ids=redis.call('SMEMBERS',index); local result={}
for _,id in ipairs(ids) do local raw=redis.call('GET',KEYS[1]..'record:'..id); if raw then table.insert(result,raw) else redis.call('SREM',index,id) end end
return result`,
      [userId],
    ) as string[];
    return values.map((value) => JSON.parse(value) as SessionRow);
  }
  patch(id: string, values: Partial<SessionRow>): void {
    this.eval(
      `local key=KEYS[1]..'record:'..ARGV[1]; local raw=redis.call('GET',key); if not raw then return 0 end
local s=cjson.decode(raw); if s.revokedAt~=cjson.null or s.expiresAt<=tonumber(ARGV[3]) then return 0 end
for k,v in pairs(cjson.decode(ARGV[2])) do s[k]=v end
redis.call('SET',key,cjson.encode(s),'KEEPTTL'); return 1`,
      [id, JSON.stringify(values), String(Date.now())],
    );
  }
  revoke(userId: string, sessionId?: string, exceptSessionId?: string): number {
    return Number(
      this.eval(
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

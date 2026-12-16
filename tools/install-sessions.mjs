import { writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
const args = process.argv.slice(2),
  option = (name, fallback) => {
    const at = args.indexOf(name);
    return at < 0 ? fallback : args[at + 1];
  };
const root = resolve(option("--root", process.cwd())),
  type = option("--type", "integrated");
if (!["integrated", "redis"].includes(type)) throw Error("Session type must be integrated or redis");
const source =
  type === "redis"
    ? `import {RedisSessionRepository} from "./sessions-redis.js";
import type {AppConfig} from "../config.js";
import type {Orm} from "../db/index.js";
export const sessionType="redis" as "integrated"|"redis";
export function createSessionRepository(_orm:Orm,config?:AppConfig) {if(!config)throw Error("Redis sessions require installation configuration");return new RedisSessionRepository(config.sessionUrl,config.sessionNamespace);}
`
    : `import {IntegratedSessionRepository} from "./sessions-integrated.js";
import type {AppConfig} from "../config.js";
import type {Orm} from "../db/index.js";
export const sessionType="integrated" as "integrated"|"redis";
export function createSessionRepository(orm:Orm,_config?:AppConfig) {return new IntegratedSessionRepository(orm);}
`;
await writeFile(join(root, "apps/api/src/auth/installed-sessions.ts"), source);
const other = type === "integrated" ? "redis" : "integrated";
for (const ext of ["js", "d.ts", "js.map", "d.ts.map"])
  await rm(join(root, "apps/api/dist/auth/sessions-" + other + "." + ext), { force: true });
await writeFile(join(root, "installation-sessions.json"), JSON.stringify({ type }) + "\n");

import { IntegratedSessionRepository } from "./sessions-integrated.js";
import type { AppConfig } from "../config.js";
import type { Orm } from "../db/index.js";
export const sessionType = "integrated" as "integrated" | "redis";
export function createSessionRepository(orm: Orm, _config?: AppConfig) {
  void _config;
  return new IntegratedSessionRepository(orm);
}

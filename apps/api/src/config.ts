import type { WorkloadCapacityConfig } from "./integrations/workload-capacity.js";
import { readWorkloadCapacityConfig } from "./integrations/workload-capacity.js";
import { DEFAULT_TICKET_PREFIX, TICKET_PREFIX } from "./tickets/key-prefix.js";
import { oidcStatusUrl } from "@yourworkspace/service/identity-freshness";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDelegationPublicKey } from "./auth/delegation.js";

const DEFAULT_SESSION_HOURS = 14 * 24;
const DEFAULT_IDLE_MINUTES = DEFAULT_SESSION_HOURS * 60;

/**
 * Профили конфигурации (docs/adr/0002):
 * - development — локальный запуск одной командой: всё имеет безопасные значения по умолчанию,
 *   YourSpace подменяется встроенной заглушкой, тестовые данные создаются автоматически;
 * - test — автотесты: БД в памяти, фиксированные секреты, заглушка YourSpace, тестовые данные;
 * - production — всё обязательное задаётся явно, заглушка и тестовые данные запрещены.
 */
export type Profile = "development" | "test" | "production";

export type YourSpaceConfig =
  | { mode: "dev" }
  | {
      mode: "oidc";
      issuer: string;
      clientId: string;
      clientSecret: string;
      scopes: string;
      statusUrl?: string | undefined;
    };

export interface AppConfig {
  profile: Profile;
  authProvider: "yourspace" | "external";
  bootstrapAdminSubject: string;
  /** Mounted off-host backup destination and separately managed encryption key. */
  backup: { destination: string; keyFile: string; offHost: boolean };
  notificationEmail: { sendmailPath: string; from: string; batchMinutes: number };
  databasePath: string;
  databaseUrl?: string;
  sessionType: "integrated" | "redis";
  sessionUrl: string;
  sessionNamespace: string;
  secretKey: string;
  publicUrl: string;
  secureCookies: boolean;
  logLevel: string;
  yourspace: YourSpaceConfig;
  /** Email-адреса, которые получают роль администратора при входе. */
  superadminEmails: string[];
  /** Создавать тестовое пространство и тестовых пользователей. */
  seedTestData: boolean;
  sessionTtlHours: number;
  /** Максимальное время без обращения к API, минуты. */
  sessionIdleMinutes: number;
  /** Доверять X-Forwarded-* (за обратным прокси). */
  trustProxy: boolean;
  /** Как часто опрашивать ленту событий каталога YourSpace; 0 — только при запуске и вручную (docs/adr/0009). */
  catalogPollSeconds: number;
  /** Токен, с которым YourSpace читает колодцы и команды (GET /api/v1/catalog/org); пусто — выгрузка выключена. */
  catalogExportToken: string;
  /** Ed25519 verification key for the server-side YourDash people integration. */
  yourDashDelegationPublicKey: string;
  /** Optional stable space ID for the explicit Core membership slice in Dash. */
  coreSpaceId?: string;
  workloadCapacity?: WorkloadCapacityConfig | undefined;
  /** Separate Ed25519 verification key for delegated YourSpace profile organization reads. */
  yourSpaceDelegationPublicKey: string;
  /** Префикс новых карточек. Ранее выданные ключи неизменны. */
  ticketKeyPrefix: string;
  continueTicketSeries?: boolean;
  /** YourWiki: заглушка (разработка), API по контракту WK-02 или выключено (docs/adr/0018). */
  yourwiki: YourWikiConfig;
  /** Заголовки ссылок с адресов внутренней сети (только разработка и тесты: защита от SSRF). */
  linkPreviewPrivate: boolean;
  /** Каталог вложений — вне публичного каталога веба; выдача только через API с проверкой прав (docs/adr/0019). */
  attachmentsPath: string;
  /** Как часто системное правило проверяет корзину на просроченное, минуты; 0 — выключено (docs/adr/0020). */
  trashSweepMinutes: number;
  /**
   * Адрес YourSpace для переключателя сайтов: оттуда берётся список сайтов (GET /api/products).
   * По умолчанию — издатель OIDC, в разработке — заглушка /dev/yourspace.
   */
  yourspaceUrl: string;
  /** Адреса сайтов для dev-заглушки YourSpace — те же переменные, что в .env YourSpace (YOURSPACE_*_URL). */
  siteUrls: Record<string, string>;
}

/** Переменные адресов сайтов, как в YourSpace (docs/site-switcher.md). Пустая — сайт не подключён. */
export const SITE_URL_ENV = {
  yourdash: "YOURSPACE_YOURDASH_URL",
  yourmail: "YOURSPACE_YOURMAIL_URL",
  yourtask: "YOURSPACE_YOURTASK_URL",
  yourwiki: "YOURSPACE_YOURWIKI_URL",
} as const;

/** Полный адрес через HTTPS (http — только localhost), без логина и пароля; иначе ошибка с именем переменной. */
export function siteUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a full address like https://task.example.com`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ConfigError(`${name} must use HTTPS (http only for localhost)`);
  }
  if (url.username || url.password) throw new ConfigError(`${name} must not contain a login or password`);
  return url.href;
}

function siteUrlsFrom(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, name] of Object.entries(SITE_URL_ENV)) {
    const value = env[name]?.trim();
    if (value) result[id] = siteUrl(value, name);
  }
  return result;
}

export type YourWikiConfig = { mode: "dev" } | { mode: "off" } | { mode: "api"; url: string; apiUrl?: string };

function yourwikiFrom(env: NodeJS.ProcessEnv, profile: Profile): YourWikiConfig {
  const mode =
    env.YOURTASK_YOURWIKI_MODE ?? (profile === "production" ? (env.YOURTASK_YOURWIKI_URL ? "api" : "off") : "dev");
  if (mode === "dev" || mode === "off") return { mode };
  if (mode !== "api") throw new ConfigError(`YOURTASK_YOURWIKI_MODE must be "dev", "api" or "off", got "${mode}"`);
  const url = (env.YOURTASK_YOURWIKI_URL ?? "").replace(/\/+$/, "");
  if (!url) throw new ConfigError("YOURTASK_YOURWIKI_URL is required in api mode");
  try {
    new URL(url);
  } catch {
    throw new ConfigError("YOURTASK_YOURWIKI_URL must be an absolute URL");
  }
  const apiUrl = (env.YOURTASK_YOURWIKI_API_URL ?? url).replace(/\/+$/, "");
  for (const [name, value] of [
    ["YOURTASK_YOURWIKI_URL", url],
    ["YOURTASK_YOURWIKI_API_URL", apiUrl],
  ] as const) {
    const parsed = new URL(siteUrl(value, name));
    if (parsed.search || parsed.hash) throw new ConfigError(`${name} must not contain a query or fragment`);
  }
  return { mode, url, apiUrl };
}

export const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

export class ConfigError extends Error {
  override name = "ConfigError";
}

function profileFrom(env: NodeJS.ProcessEnv): Profile {
  const value = env.YOURTASK_PROFILE ?? env.NODE_ENV;
  if (value === "production" || value === "test") return value;
  return "development";
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return value === "true" || value === "1";
}

/** В разработке секрет создаётся один раз и хранится рядом с БД, чтобы сессии переживали перезапуск. */
function developmentSecret(databasePath: string): string {
  const file = join(dirname(databasePath), ".secret-key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(dirname(file), { recursive: true });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

function yourspaceFrom(env: NodeJS.ProcessEnv, profile: Profile): YourSpaceConfig {
  const external = env.YOURTASK_AUTH_PROVIDER === "external";
  const mode = external ? "oidc" : (env.YOURTASK_YOURSPACE_MODE ?? (profile === "production" ? "oidc" : "dev"));
  if (mode === "dev") return { mode: "dev" };
  if (mode !== "oidc") throw new ConfigError(`YOURTASK_YOURSPACE_MODE must be "dev" or "oidc", got "${mode}"`);
  const issuer = (external ? env.YOURTASK_OIDC_ISSUER : env.YOURTASK_YOURSPACE_ISSUER) ?? "";
  const clientId = (external ? env.YOURTASK_OIDC_CLIENT_ID : env.YOURTASK_YOURSPACE_CLIENT_ID) ?? "";
  const clientSecret = (external ? env.YOURTASK_OIDC_CLIENT_SECRET : env.YOURTASK_YOURSPACE_CLIENT_SECRET) ?? "";
  if (!issuer || !clientId || !clientSecret) {
    throw new ConfigError(
      external
        ? "YOURTASK_OIDC_ISSUER, YOURTASK_OIDC_CLIENT_ID and YOURTASK_OIDC_CLIENT_SECRET are required for external OIDC"
        : "YOURTASK_YOURSPACE_ISSUER, YOURTASK_YOURSPACE_CLIENT_ID and YOURTASK_YOURSPACE_CLIENT_SECRET are required in oidc mode",
    );
  }
  return {
    mode: "oidc",
    issuer: external ? issuer : issuer.replace(/\/+$/, ""),
    clientId,
    clientSecret,
    statusUrl: external ? oidcStatusUrl(env.YOURTASK_OIDC_STATUS_URL) : undefined,
    scopes: (external ? env.YOURTASK_OIDC_SCOPES : env.YOURTASK_YOURSPACE_SCOPES) ?? "openid email profile",
  };
}

function yourspaceUrlFrom(env: NodeJS.ProcessEnv, profile: Profile, publicUrl: string) {
  if (env.YOURTASK_AUTH_PROVIDER === "external") return "";
  const explicit = env.YOURTASK_YOURSPACE_URL?.trim();
  if (explicit) return siteUrl(explicit, "YOURTASK_YOURSPACE_URL");
  const mode = env.YOURTASK_YOURSPACE_MODE ?? (profile === "production" ? "oidc" : "dev");
  if (mode === "oidc" && env.YOURTASK_YOURSPACE_ISSUER)
    return siteUrl(env.YOURTASK_YOURSPACE_ISSUER, "YOURTASK_YOURSPACE_ISSUER");
  return `${publicUrl}/dev/yourspace/`;
}

export function spaceManagesSessions(config: Pick<AppConfig, "authProvider" | "yourspace">): boolean {
  return config.authProvider === "yourspace" && config.yourspace.mode === "oidc";
}

export function validateConfig(config: AppConfig): AppConfig {
  if (!["yourspace", "external"].includes(config.authProvider))
    throw new ConfigError("YOURTASK_AUTH_PROVIDER must be yourspace or external");
  if (config.yourspace.mode === "oidc") {
    const name = config.authProvider === "external" ? "YOURTASK_OIDC_ISSUER" : "YOURTASK_YOURSPACE_ISSUER";
    const issuer = new URL(siteUrl(config.yourspace.issuer, name));
    if (issuer.search || issuer.hash) throw new ConfigError(`${name} must not contain a query or fragment`);
    if (!config.yourspace.scopes.split(/\s+/).includes("openid"))
      throw new ConfigError("OIDC scopes must include openid");
  }
  if (config.authProvider === "external" && config.yourwiki.mode === "api")
    throw new ConfigError("YourWiki API delegation requires YOURTASK_AUTH_PROVIDER=yourspace");
  if (config.secretKey.length < 32) {
    throw new ConfigError("YOURTASK_SECRET_KEY must be a random value of at least 32 characters");
  }
  if (!["integrated", "redis"].includes(config.sessionType))
    throw new ConfigError("YOURTASK_SESSION_TYPE must be integrated or redis");
  if (config.sessionType === "redis") {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(config.sessionNamespace))
      throw new ConfigError("YOURTASK_SESSION_NAMESPACE must identify this installation");
    let url: URL;
    try {
      url = new URL(config.sessionUrl);
    } catch {
      throw new ConfigError("YOURTASK_SESSION_URL must use redis or rediss");
    }
    if (!["redis:", "rediss:"].includes(url.protocol))
      throw new ConfigError("YOURTASK_SESSION_URL must use redis or rediss");
  } else if (config.sessionUrl) throw new ConfigError("Integrated sessions do not use a session URL");
  if (!config.databasePath) throw new ConfigError("YOURTASK_DATABASE_PATH must not be empty");
  const { sendmailPath, from, batchMinutes } = config.notificationEmail;
  if (Boolean(sendmailPath) !== Boolean(from) || (sendmailPath && !isAbsolute(sendmailPath))) {
    throw new ConfigError("Configure YOURTASK_MAIL_SENDMAIL_PATH (absolute path) and YOURTASK_MAIL_FROM together");
  }
  if (!Number.isInteger(batchMinutes) || batchMinutes < 1 || batchMinutes > 1440) {
    throw new ConfigError("YOURTASK_MAIL_BATCH_MINUTES must be an integer between 1 and 1440");
  }
  let publicUrl: URL;
  try {
    publicUrl = new URL(config.publicUrl);
  } catch {
    throw new ConfigError("YOURTASK_PUBLIC_URL must be an absolute URL");
  }
  if (config.catalogExportToken && config.catalogExportToken.length < 32) {
    throw new ConfigError("YOURTASK_CATALOG_EXPORT_TOKEN must be a random value of at least 32 characters");
  }
  if (config.yourDashDelegationPublicKey) {
    try {
      readDelegationPublicKey(config.yourDashDelegationPublicKey);
    } catch {
      throw new ConfigError(
        "YOURTASK_YOURDASH_DELEGATION_PUBLIC_KEY must be an Ed25519 public key in base64 DER SPKI format",
      );
    }
  }
  if (config.yourSpaceDelegationPublicKey) {
    try {
      readDelegationPublicKey(config.yourSpaceDelegationPublicKey);
    } catch {
      throw new ConfigError(
        "YOURTASK_YOURSPACE_DELEGATION_PUBLIC_KEY must be an Ed25519 public key in base64 DER SPKI format",
      );
    }
  }
  if (!Number.isFinite(config.catalogPollSeconds) || config.catalogPollSeconds < 0) {
    throw new ConfigError("YOURTASK_CATALOG_POLL_SECONDS must be 0 or a positive number of seconds");
  }
  if (!TICKET_PREFIX.test(config.ticketKeyPrefix)) {
    throw new ConfigError("YOURTASK_KEY_PREFIX must be 1–10 Latin capitals or digits, starting with a letter");
  }
  const spaceAuthoritative = spaceManagesSessions(config);
  if (!spaceAuthoritative && (!Number.isFinite(config.sessionTtlHours) || config.sessionTtlHours <= 0)) {
    throw new ConfigError("YOURTASK_SESSION_TTL_HOURS must be a positive finite number");
  }
  if (!spaceAuthoritative && (!Number.isFinite(config.sessionIdleMinutes) || config.sessionIdleMinutes <= 0)) {
    throw new ConfigError("YOURTASK_SESSION_IDLE_MINUTES must be a positive finite number");
  }
  if (config.yourwiki.mode === "api") {
    if (config.yourspace.mode !== "oidc" || config.yourspace.clientId !== "yourtask") {
      throw new ConfigError("YourWiki API requires YourSpace OIDC client yourtask");
    }
    const identity = new URL(siteUrl(config.yourspace.issuer, "YOURTASK_YOURSPACE_ISSUER"));
    if (identity.search || identity.hash)
      throw new ConfigError("YOURTASK_YOURSPACE_ISSUER must not contain a query or fragment");
    for (const [name, address] of [
      ["YOURTASK_YOURWIKI_URL", config.yourwiki.url],
      ["YOURTASK_YOURWIKI_API_URL", config.yourwiki.apiUrl ?? config.yourwiki.url],
    ] as const) {
      const parsed = new URL(siteUrl(address, name));
      if (parsed.search || parsed.hash) throw new ConfigError(`${name} must not contain a query or fragment`);
    }
  }
  if (config.profile === "production") {
    if (config.yourspace.mode === "dev") {
      throw new ConfigError("The development YourSpace stub cannot be used in production");
    }
    if (config.seedTestData) throw new ConfigError("Test data cannot be seeded in production");
    if (config.yourwiki.mode === "dev")
      throw new ConfigError("The development YourWiki stub cannot be used in production");
    if (config.linkPreviewPrivate)
      throw new ConfigError("Link previews from the internal network are for development only");
    if (
      publicUrl.protocol !== "https:" ||
      publicUrl.username ||
      publicUrl.password ||
      publicUrl.pathname !== "/" ||
      publicUrl.search ||
      publicUrl.hash
    ) {
      throw new ConfigError("YOURTASK_PUBLIC_URL must be an HTTPS origin in production");
    }
    if (!config.secureCookies) throw new ConfigError("YOURTASK_SECURE_COOKIES must be enabled in production");
    const services: [string, string][] = [
      [
        config.authProvider === "external" ? "YOURTASK_OIDC_ISSUER" : "YOURTASK_YOURSPACE_ISSUER",
        config.yourspace.issuer,
      ],
      ...(config.yourspaceUrl ? [["YOURTASK_YOURSPACE_URL", config.yourspaceUrl] as [string, string]] : []),
    ];
    if (config.yourwiki.mode === "api") services.push(["YOURTASK_YOURWIKI_URL", config.yourwiki.url]);
    for (const [name, address] of services) {
      if (new URL(siteUrl(address, name)).protocol !== "https:") {
        throw new ConfigError(`${name} must use HTTPS in production`);
      }
    }
  }
  return config;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseType = env.YOURTASK_DATABASE_TYPE ?? "integrated";
  if (!["integrated", "sqlite", "postgres"].includes(databaseType))
    throw new ConfigError("YOURTASK_DATABASE_TYPE must be integrated, sqlite or postgres");
  if (env.YOURTASK_DATABASE_URL && env.YOURTASK_DATABASE_URL_FILE)
    throw new ConfigError("Configure only one PostgreSQL URL source");
  const databaseUrl = env.YOURTASK_DATABASE_URL_FILE
    ? readFileSync(env.YOURTASK_DATABASE_URL_FILE, "utf8").trim()
    : (env.YOURTASK_DATABASE_URL ?? "").trim();
  if (databaseType === "postgres") {
    let url: URL;
    try {
      url = new URL(databaseUrl);
    } catch {
      throw new ConfigError("YOURTASK_DATABASE_URL must use postgres or postgresql");
    }
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2)
      throw new ConfigError("YOURTASK_DATABASE_URL must use postgres or postgresql");
  } else if (databaseUrl) throw new ConfigError("Integrated primary database does not use YOURTASK_DATABASE_URL");
  if (env.YOURTASK_DATABASE_PATH?.includes("://"))
    throw new ConfigError("YOURTASK_DATABASE_PATH requires a filesystem path");
  const sessionType = env.YOURTASK_SESSION_TYPE ?? "integrated";
  if (!["integrated", "redis"].includes(sessionType))
    throw new ConfigError("YOURTASK_SESSION_TYPE must be integrated or redis");
  const sessionUrl = env.YOURTASK_SESSION_URL_FILE
    ? readFileSync(env.YOURTASK_SESSION_URL_FILE, "utf8").trim()
    : (env.YOURTASK_SESSION_URL ?? "");
  const sessionNamespace = env.YOURTASK_SESSION_NAMESPACE ?? "";
  if (sessionType === "redis" && (!sessionUrl || !sessionNamespace))
    throw new ConfigError("Redis sessions require YOURTASK_SESSION_URL and YOURTASK_SESSION_NAMESPACE");
  if (sessionType === "integrated" && sessionUrl) throw new ConfigError("Integrated sessions do not use a session URL");
  const profile = profileFrom(env);
  const databasePath =
    env.YOURTASK_DATABASE_PATH ?? (profile === "test" ? ":memory:" : resolve(repoRoot, "data", "yourtask.db"));

  let secretKey = env.YOURTASK_SECRET_KEY ?? "";
  if (!secretKey && profile === "test") secretKey = "test-secret-key-that-is-at-least-32-characters";
  if (!secretKey && profile === "development") secretKey = developmentSecret(databasePath);
  if (!secretKey) throw new ConfigError("YOURTASK_SECRET_KEY is required in production");

  const publicUrl = (env.YOURTASK_PUBLIC_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  const authProvider = (env.YOURTASK_AUTH_PROVIDER ?? "yourspace") as AppConfig["authProvider"];
  const yourspace = yourspaceFrom(env, profile);
  const managed = spaceManagesSessions({ authProvider, yourspace });

  return validateConfig({
    profile,
    authProvider,
    bootstrapAdminSubject: env.YOURTASK_BOOTSTRAP_ADMIN_SUBJECT?.trim() ?? "",
    databasePath,
    ...(databaseUrl ? { databaseUrl } : {}),
    sessionType: sessionType as AppConfig["sessionType"],
    sessionUrl,
    sessionNamespace,
    backup: {
      destination: env.YOURTASK_BACKUP_DESTINATION ?? "",
      keyFile: env.YOURTASK_BACKUP_KEY_FILE ?? "",
      offHost: bool(env.YOURTASK_BACKUP_OFF_HOST, false),
    },
    notificationEmail: {
      sendmailPath: env.YOURTASK_MAIL_SENDMAIL_PATH?.trim() ?? "",
      from: env.YOURTASK_MAIL_FROM?.trim() ?? "",
      batchMinutes: Number(env.YOURTASK_MAIL_BATCH_MINUTES ?? "15"),
    },
    secretKey,
    publicUrl,
    secureCookies: bool(env.YOURTASK_SECURE_COOKIES, publicUrl.startsWith("https://")),
    logLevel: env.YOURTASK_LOG_LEVEL ?? (profile === "test" ? "silent" : "info"),
    yourspace,
    superadminEmails: list(env.YOURTASK_SUPERADMIN_EMAILS),
    seedTestData: bool(env.YOURTASK_SEED_TEST_DATA, profile !== "production"),
    sessionTtlHours: managed ? DEFAULT_SESSION_HOURS : Number(env.YOURTASK_SESSION_TTL_HOURS ?? DEFAULT_SESSION_HOURS),
    sessionIdleMinutes: managed
      ? DEFAULT_IDLE_MINUTES
      : Number(env.YOURTASK_SESSION_IDLE_MINUTES ?? DEFAULT_IDLE_MINUTES),
    trustProxy: bool(env.YOURTASK_TRUST_PROXY, false),
    catalogPollSeconds: Number(env.YOURTASK_CATALOG_POLL_SECONDS ?? (profile === "test" ? "0" : "10")),
    catalogExportToken: env.YOURTASK_CATALOG_EXPORT_TOKEN ?? "",
    yourDashDelegationPublicKey: env.YOURTASK_YOURDASH_DELEGATION_PUBLIC_KEY?.trim() ?? "",
    workloadCapacity: readWorkloadCapacityConfig(env.YOURTASK_WORKLOAD_CAPACITY),
    ...(env.YOURTASK_CORE_SPACE_ID?.trim() ? { coreSpaceId: env.YOURTASK_CORE_SPACE_ID.trim() } : {}),
    yourSpaceDelegationPublicKey: env.YOURTASK_YOURSPACE_DELEGATION_PUBLIC_KEY?.trim() ?? "",
    ticketKeyPrefix: env.YOURTASK_KEY_PREFIX || DEFAULT_TICKET_PREFIX,
    continueTicketSeries: !env.YOURTASK_KEY_PREFIX,
    yourwiki: yourwikiFrom(env, profile),
    linkPreviewPrivate: bool(env.YOURTASK_LINK_PREVIEW_PRIVATE, profile !== "production"),
    attachmentsPath:
      env.YOURTASK_ATTACHMENTS_PATH ??
      (databasePath === ":memory:"
        ? join(tmpdir(), `yourtask-attachments-${process.pid}`)
        : join(dirname(databasePath), "attachments")),
    trashSweepMinutes: Number(env.YOURTASK_TRASH_SWEEP_MINUTES ?? (profile === "test" ? "0" : "60")),
    yourspaceUrl: yourspaceUrlFrom(env, profile, publicUrl),
    siteUrls: siteUrlsFrom(env),
  });
}

/** Тестовая конфигурация, независимая от окружения процесса. */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return validateConfig({
    profile: "test",
    authProvider: "yourspace",
    bootstrapAdminSubject: "",
    databasePath: ":memory:",
    sessionType: "integrated",
    sessionUrl: "",
    sessionNamespace: "",
    backup: { destination: "", keyFile: "", offHost: false },
    notificationEmail: { sendmailPath: "", from: "", batchMinutes: 15 },
    secretKey: "test-secret-key-that-is-at-least-32-characters",
    publicUrl: "http://localhost:3000",
    secureCookies: false,
    logLevel: "silent",
    yourspace: { mode: "dev" },
    superadminEmails: [],
    seedTestData: true,
    sessionTtlHours: DEFAULT_SESSION_HOURS,
    sessionIdleMinutes: DEFAULT_IDLE_MINUTES,
    trustProxy: false,
    catalogPollSeconds: 0,
    catalogExportToken: "",
    yourDashDelegationPublicKey: "",
    yourSpaceDelegationPublicKey: "",
    ticketKeyPrefix: "AOS",
    yourwiki: { mode: "dev" },
    linkPreviewPrivate: true,
    attachmentsPath: join(tmpdir(), `yourtask-attachments-${process.pid}-${Math.random().toString(36).slice(2)}`),
    trashSweepMinutes: 0,
    yourspaceUrl: "http://localhost:3000/dev/yourspace/",
    siteUrls: {},
    ...overrides,
  });
}

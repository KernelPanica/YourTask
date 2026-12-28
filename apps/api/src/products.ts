import { createHash } from "node:crypto";
import { createPublicCache } from "./cache/public-cache.js";
import type { Cache } from "./cache/installed-cache.js";
import type { FastifyPluginAsync } from "fastify";
import { CURRENT_SITE, SITE_INFO, sortProducts, type SiteProduct } from "@yourtask/contracts";
import { problemResponses } from "./errors.js";
import { DEV_YOURSPACE_PATH } from "./auth/dev-yourspace.js";
import { siteUrl } from "./config.js";

/**
 * Переключатель сайтов (YourSpace docs/site-switcher.md): список подключённых сайтов берётся у YourSpace
 * (GET <YourSpace>/api/products), кэшируется на 5 минут и всегда сортируется здесь же: YourSpace первым, остальные A→Z.
 * YourSpace недоступен — последний удачный ответ, а без него хотя бы YourSpace и сам YourTask. Ошибки на странице нет.
 */
const TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 2000;

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Сайт для показа: свой логотип для известных (копии лежат в /sites), подписи RU/EN. */
function normalize(raw: Partial<SiteProduct> & { id: string }): SiteProduct | null {
  if (typeof raw.id !== "string" || raw.id.length > 128) return null;
  const info = Object.hasOwn(SITE_INFO, raw.id) ? SITE_INFO[raw.id] : undefined;
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!url) return null;
  const name = raw.name ?? info?.name ?? raw.id,
    ru = raw.description?.ru ?? info?.description.ru ?? "",
    en = raw.description?.en ?? info?.description.en ?? "";
  if (typeof name !== "string" || typeof ru !== "string" || typeof en !== "string") return null;
  return {
    id: raw.id,
    name,
    url,
    logo: info?.logo ?? (typeof raw.logo === "string" ? raw.logo : "/sites/yourspace.svg"),
    description: { ru, en },
  };
}

const STALE_TTL_SECONDS = 24 * 60 * 60;
export function productDirectory(options: {
  yourspaceUrl: string;
  publicUrl: string;
  fetch?: Fetch;
  now?: () => number;
  cache?: Cache;
}) {
  const fetcher: Fetch = options.fetch ?? ((url, init) => fetch(url, init)),
    now = options.now ?? Date.now;
  const self = normalize({ id: CURRENT_SITE, url: `${options.publicUrl.replace(/\/+$/, "")}/` });
  if (!self) throw Error("Product directory requires a public URL");
  const yourspace = normalize({ id: "yourspace", url: options.yourspaceUrl });
  const scope = JSON.stringify({
    version: 1,
    source: options.yourspaceUrl.replace(/\/+$/, ""),
    publicUrl: options.publicUrl.replace(/\/+$/, ""),
  });
  const key = "directory:" + createHash("sha256").update(scope).digest("hex");
  let cached: { at: number; list: SiteProduct[] } | null = null,
    pending: Promise<SiteProduct[]> | null = null,
    controller: AbortController | undefined,
    closed = false;
  const finish = (list: SiteProduct[]) => {
    const byId = new Map(list.map((item) => [item.id, item]));
    if (yourspace && !byId.has("yourspace")) byId.set("yourspace", yourspace);
    if (!byId.has(CURRENT_SITE)) byId.set(CURRENT_SITE, self);
    return sortProducts([...byId.values()]);
  };
  function products(value: unknown) {
    if (!Array.isArray(value)) throw Error("Invalid product list");
    return finish(
      value
        .filter(
          (item): item is Partial<SiteProduct> & { id: string } =>
            !!item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string",
        )
        .map(normalize)
        .filter((item): item is SiteProduct => item !== null),
    );
  }
  async function readCache() {
    if (!options.cache) return;
    try {
      const value = await options.cache.get(key);
      if (!value) return;
      try {
        if (Buffer.byteLength(value) > 65536) throw Error();
        const record = JSON.parse(value) as { version?: unknown; scope?: unknown; at?: unknown; products?: unknown };
        if (
          record.version !== 1 ||
          record.scope !== scope ||
          typeof record.at !== "number" ||
          !Number.isFinite(record.at) ||
          record.at < 0 ||
          record.at > now() + 60000 ||
          now() - record.at > STALE_TTL_SECONDS * 1000
        )
          throw Error();
        const list = products(record.products);
        if (!Array.isArray(record.products) || JSON.stringify(list) !== JSON.stringify(record.products)) throw Error();
        if (!closed && (!cached || record.at >= cached.at)) cached = { at: record.at, list };
      } catch {
        await options.cache.delete(key).catch(() => {});
      }
    } catch {
      /* Cache failures must not hide the upstream or last good list. */
    }
  }
  async function load(): Promise<SiteProduct[]> {
    controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const upstream = (async () => {
        const base = options.yourspaceUrl.endsWith("/") ? options.yourspaceUrl : options.yourspaceUrl + "/";
        const response = await fetcher(new URL("api/products", base).href, { signal });
        if (!response.ok) throw Error("YourSpace did not answer");
        const body = await response.json();
        if (!body || typeof body !== "object") throw Error("Invalid product list");
        return products((body as { products?: unknown }).products);
      })();
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller?.abort();
          reject(Error("Product directory timeout"));
        }, TIMEOUT_MS);
      });
      const result = await Promise.race([upstream, timeout]);
      if (!closed) {
        cached = { at: now(), list: result };
        await options.cache
          ?.set(key, JSON.stringify({ version: 1, scope, at: cached.at, products: result }), STALE_TTL_SECONDS)
          .catch(() => {});
      }
      return result;
    } finally {
      clearTimeout(timer);
      controller = undefined;
    }
  }
  return {
    async list(): Promise<SiteProduct[]> {
      if (!options.yourspaceUrl || closed) return structuredClone(cached?.list ?? finish([]));
      if (cached && now() - cached.at < TTL_MS) return structuredClone(cached.list);
      pending ??= (async () => {
        await readCache();
        if (closed) return cached?.list ?? finish([]);
        if (cached && now() - cached.at < TTL_MS) return cached.list;
        return load();
      })().finally(() => {
        pending = null;
      });
      try {
        return structuredClone(await pending);
      } catch {
        return structuredClone(cached?.list ?? finish([]));
      }
    },
    async close() {
      closed = true;
      controller?.abort();
      await pending?.catch(() => {});
    },
  };
}

const productSchema = {
  type: "object",
  required: ["id", "name", "url", "logo", "description"],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    url: { type: "string" },
    logo: { type: "string" },
    description: {
      type: "object",
      required: ["ru", "en"],
      properties: { ru: { type: "string" }, en: { type: "string" } },
    },
  },
} as const;

export const productRoutes: FastifyPluginAsync<{
  yourspaceUrl: string;
  publicUrl: string;
  siteUrls: Record<string, string>;
  dashDelegation: boolean;
  devStub: boolean;
  fetch?: Fetch;
  cache?: Cache;
}> = async (app, options) => {
  const cache = options.cache ?? (options.yourspaceUrl ? createPublicCache("yourtask-public-products-v1") : undefined);
  const directory = productDirectory({ ...options, ...(cache ? { cache } : {}) });
  app.addHook("onClose", async () => {
    await directory.close();
    if (!options.cache) await cache?.close().catch(() => {});
  });
  const response = {
    200: {
      type: "object",
      required: ["products"],
      properties: { products: { type: "array", items: productSchema }, productWorkspace: { type: "string" } },
    },
    ...problemResponses,
  };

  // Без входа: в ответе только адреса сайтов (переключатель есть и на странице входа).
  app.get(
    "/api/v1/products",
    {
      schema: { tags: ["system"], summary: "Sites of the YourSpace switcher: YourSpace first, the rest A→Z", response },
    },
    async () => {
      const products = await directory.list();
      // The switcher can list Dash even on installations without a delegated Task connection.
      const dash = options.siteUrls.yourdash || products.find((item) => item.id === "yourdash")?.url;
      if (options.dashDelegation && dash) {
        try {
          const target = new URL("/products", siteUrl(dash, "YourDash"));
          if (target.origin !== new URL(options.publicUrl).origin) return { products, productWorkspace: target.href };
        } catch {
          // A malformed discovery record must not break navigation or the standalone editor.
        }
      }
      return { products };
    },
  );

  // Dev-заглушка YourSpace отдаёт тот же список, что настоящий YourSpace: адреса — из .env YourTask (YOURSPACE_*_URL).
  if (options.devStub) {
    app.get(`${DEV_YOURSPACE_PATH}/api/products`, { schema: { hide: true } }, async () => ({
      products: sortProducts(
        [
          { id: "yourspace", name: "YourSpace", url: options.yourspaceUrl },
          ...Object.entries(options.siteUrls).map(([id, url]) => ({ id, name: SITE_INFO[id]?.name ?? id, url })),
        ].map((item) => normalize(item) as SiteProduct),
      ),
    }));
  }
};

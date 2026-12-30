import { IdentityProviderError } from "../auth/provider.js";
import { mapSeries } from "../db/series.js";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { WikiDocument, WikiResource } from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import { AppError } from "../errors.js";

/**
 * YourWiki через его API WK-02 (R-2.40, R-2.24; YT-12, docs/adr/0018). Прямого доступа к хранилищу нет,
 * права не синхронизируются — только читаются для конкретного человека.
 *
 * Контракт WK-02 (код — yourwiki, apps/server/src/integrations), Bearer — короткоживущий делегированный токен YourSpace:
 * - GET  {base}/api/internal/integrations/documents/{id}           → WikiDocument;
 * - GET  {base}/api/internal/integrations/documents/resolve?url=…  → WikiDocument (адрес YourWiki или исходника);
 * Недоступный документ приходит как `unavailable` без названия: YourTask его и не раскрывает.
 */
export interface WikiCredential {
  /** Токен доступа YourSpace из сессии; без него настоящий YourWiki человека не узнает. */
  token: string | null;
  subject: string | null;
}

export interface WikiMatches {
  items: (WikiResource & { id: string; title: string; url: string })[];
  nextCursor: string | null;
}
type WikiBrowse = { resources?: boolean; parent?: string };
export interface YourWiki {
  search?(q: string, who: WikiCredential, after?: string, options?: WikiBrowse): Promise<WikiMatches>;
  folder?(id: string, who: WikiCredential): Promise<WikiDocument>;
  readonly baseUrl: string;
  /** Адрес ведёт в YourWiki (а не на внешний сайт). */
  owns(url: string): boolean;
  document(id: string, who: WikiCredential): Promise<WikiDocument>;
  resolve(url: string, who: WikiCredential): Promise<WikiDocument>;
}

export class SignInAgainError extends Error {
  override name = "SignInAgainError";
}

export class WikiSecondFactorError extends SignInAgainError {}

export const resourceFrom = (baseUrl: string, url: string) => {
  try {
    const parsed = new URL(url);
    const base = new URL(baseUrl);
    if (parsed.origin !== base.origin || parsed.username || parsed.password) return null;
    const prefix = base.pathname.replace(/\/+$/, "") + "/";
    if (!parsed.pathname.startsWith(prefix)) return null;
    const parts = /^(documents|folders)\/([^/]+)\/?$/.exec(parsed.pathname.slice(prefix.length));
    if (!parts) return null;
    const id = decodeURIComponent(parts[2]!);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
    const kind = parts[1] === "folders" ? ("folder" as const) : ("document" as const);
    return { id, kind, url: base.origin + prefix + parts[1] + "/" + id };
  } catch {
    return null;
  }
};

export const documentIdFrom = (baseUrl: string, url: string) => {
  const match = resourceFrom(baseUrl, url);
  return match?.kind === "document" ? match.id : null;
};

/** Клиент настоящего YourWiki (WK-02): каждый вызов — с новым делегированным токеном человека. */
export class YourWikiApi implements YourWiki {
  constructor(
    readonly baseUrl: string,
    private readonly timeoutMs = 3000,
    private readonly delegation?: {
      accessToken: (subjectToken: string) => Promise<string>;
      apiUrl?: string;
    },
  ) {}

  owns(url: string) {
    return resourceFrom(this.baseUrl, url) !== null;
  }

  private async call<T>(path: string, who: WikiCredential): Promise<T> {
    if (!who.token) throw new SignInAgainError("No YourSpace token in this session");
    if (!this.delegation) throw new AppError(502, "integration_unavailable", "Wiki delegation is not configured");
    let token: string;
    try {
      token = await this.delegation.accessToken(who.token);
    } catch (error) {
      if (error instanceof IdentityProviderError && error.rejected)
        throw new SignInAgainError("YourSpace did not authorize Wiki delegation");
      throw new AppError(502, "integration_unavailable", "YourSpace Wiki delegation is unavailable");
    }
    const apiUrl = (this.delegation.apiUrl ?? this.baseUrl).replace(/\/+$/, "");
    const response = await fetch(`${apiUrl}/api/internal/integrations/documents${path}`, {
      redirect: "error",
      cache: "no-store",
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (response.status === 401 && response.headers.get("www-authenticate")?.includes('acr_values="mfa"'))
      throw new WikiSecondFactorError("A second factor is required to open Wiki");
    // The user's token was just exchanged successfully. A downstream rejection indicates
    // a trust or account policy mismatch; another login cannot establish that permission.
    if (response.status === 401 || response.status === 403)
      throw new AppError(502, "integration_unavailable", "YourWiki did not accept its delegated credential");
    if (!response.ok) throw new AppError(502, "integration_unavailable", `YourWiki answered ${response.status}`);
    return (await response.json()) as T;
  }

  async search(q: string, who: WikiCredential, after?: string, options?: WikiBrowse): Promise<WikiMatches> {
    const page = await this.call<WikiMatches>(
      `/search?${new URLSearchParams({
        q,
        ...(after ? { after } : {}),
        ...(options?.resources ? { resources: "1" } : {}),
        ...(options?.resources && !q && options.parent ? { parent: options.parent } : {}),
      })}`,
      who,
    );
    if (
      !Array.isArray(page.items) ||
      page.items.length > 20 ||
      (page.nextCursor !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(page.nextCursor)) ||
      page.items.some((item) => {
        const match = resourceFrom(this.baseUrl, item.url);
        return (
          !match ||
          match.id !== item.id ||
          match.kind !== (item.kind ?? "document") ||
          (!options?.resources && match.kind === "folder") ||
          typeof item.title !== "string" ||
          (item.path !== undefined && (!Array.isArray(item.path) || item.path.some((name) => typeof name !== "string")))
        );
      })
    )
      throw new AppError(502, "integration_unavailable", "Invalid Wiki search response");
    return {
      items: page.items.map(({ id, title, url, kind, path }) => ({
        id,
        title,
        url: resourceFrom(this.baseUrl, url)!.url,
        ...(options?.resources ? { kind: kind ?? "document", path: path ?? [] } : {}),
      })),
      nextCursor: page.nextCursor,
    };
  }

  folder(id: string, who: WikiCredential) {
    return this.call<WikiDocument>(`/folders/${encodeURIComponent(id)}`, who);
  }

  document(id: string, who: WikiCredential) {
    return this.call<WikiDocument>(`/${encodeURIComponent(id)}`, who);
  }

  resolve(url: string, who: WikiCredential) {
    return this.call<WikiDocument>(`/resolve?${new URLSearchParams({ url })}`, who);
  }
}

export const DEV_YOURWIKI_PATH = "/dev/yourwiki";

interface DocRow {
  id: string;
  title: string;
  state: "active" | "trashed" | "deleted";
  open_to_all: number;
  original_url: string | null;
}

const hidden = (): WikiDocument => ({
  id: null,
  url: null,
  title: null,
  state: "unavailable",
  access: "none",
  source: null,
  original: { available: false, reason: "not_available" },
  canRequestAccess: false,
});

/**
 * Заглушка YourWiki для разработки и автотестов: ответы как у WK-02, данные — в своих таблицах.
 * Стартовые документы — для сценария карточки: ГДД открыт всем (оригинал в Google — у суперадмина и Анны),
 * ТехГДД — только суперадмину.
 */
export class DevYourWiki implements YourWiki {
  constructor(
    private readonly db: Database,
    readonly baseUrl: string,
  ) {}
  static async create(db: Database, baseUrl: string) {
    const now = Date.now();
    const insert = db.prepare(
      `INSERT INTO dev_yourwiki_documents (id, title, state, open_to_all, original_url, updated_at) VALUES (?, ?, 'active', ?, ?, ?) ON CONFLICT DO NOTHING`,
    );
    await insert.run(
      "gdd-combat",
      "ГДД: боевая система",
      1,
      "https://docs.google.com/document/d/gdd-combat-original/edit",
      now,
    );
    await insert.run("tech-camera", "ТехГДД: камера", 0, null, now);
    await insert.run("team-mechanics", "Механика работы фичекоманд", 1, null, now);
    const grant = db.prepare(
      `INSERT INTO dev_yourwiki_access (document_id, subject, original) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
    );
    await grant.run("gdd-combat", "ys-test-admin", 1);
    await grant.run("gdd-combat", "ys-test-anna", 1);
    await grant.run("tech-camera", "ys-test-admin", 0);
    return new DevYourWiki(db, baseUrl);
  }

  owns(url: string) {
    return resourceFrom(this.baseUrl, url) !== null;
  }

  async search(q: string, who: WikiCredential, after = ""): Promise<WikiMatches> {
    const rows = (await this.db
      .prepare("SELECT id,title FROM dev_yourwiki_documents WHERE state='active' AND id>? ORDER BY id")
      .all(after)) as { id: string; title: string }[];
    const items: WikiMatches["items"] = [];
    for (const row of rows) {
      if (!row.title.toLowerCase().includes(q.toLowerCase())) continue;
      const doc = await this.metadata(row.id, who.subject);
      if (doc.access === "none" || !doc.url) continue;
      if (items.length === 20) return { items, nextCursor: items.at(-1)!.id };
      items.push({ ...row, url: doc.url });
    }
    return { items, nextCursor: null };
  }

  /** Как LinkedDocuments.metadata в WK-02. */
  async metadata(id: string | null, subject: string | null): Promise<WikiDocument> {
    if (!id) return hidden();
    const row = (await this.db.prepare("SELECT * FROM dev_yourwiki_documents WHERE id = ?").get(id)) as
      | DocRow
      | undefined;
    if (!row) return hidden();
    const grant = subject
      ? ((await this.db
          .prepare("SELECT original FROM dev_yourwiki_access WHERE document_id = ? AND subject = ?")
          .get(id, subject)) as { original: number } | undefined)
      : undefined;
    if (row.open_to_all !== 1 && !grant) return hidden();
    const state = row.state === "active" ? "available" : row.state;
    const original =
      state === "available" && row.original_url && grant?.original === 1
        ? { available: true, url: row.original_url }
        : { available: false, reason: "source_access_not_verified" };
    return {
      id,
      url: `${this.baseUrl}/documents/${encodeURIComponent(id)}`,
      title: state === "deleted" ? null : row.title,
      state,
      access: state === "available" ? "read" : "none",
      source:
        state === "deleted"
          ? null
          : row.original_url
            ? { type: "google", name: "Google Диск" }
            : { type: "local", name: "YourWiki" },
      original,
      canRequestAccess: false,
      audience: row.open_to_all === 1 ? "everyone" : "restricted",
    };
  }

  async document(id: string, who: WikiCredential) {
    return await this.metadata(id, who.subject);
  }

  async resolve(url: string, who: WikiCredential) {
    return await this.metadata(documentIdFrom(this.baseUrl, url), who.subject);
  }
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

const page = (title: string, body: string) =>
  `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escape(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;line-height:1.5}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ccc;padding:.4rem;text-align:left;vertical-align:top}
input,select,button{font:inherit}</style></head><body>${body}</body></html>`;

/**
 * Страницы и API заглушки: «админ YourWiki» переименовывает документы, кладёт в корзину и выдаёт доступ;
 * страница документа; API по контракту WK-02 (токен человека проверяет заглушка YourSpace).
 */
export const devYourWikiRoutes: FastifyPluginAsync<{
  db: Database;
  wiki: DevYourWiki;
  userinfo: (token: string) => string | null;
}> = async (app, { db, wiki, userinfo }) => {
  const P = DEV_YOURWIKI_PATH;
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 16 * 1024 },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  const html = (reply: FastifyReply, body: string, status = 200) =>
    reply.code(status).header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(body);

  app.get(P, { schema: { hide: true } }, async (_request, reply) => {
    const docs = (await db.prepare("SELECT * FROM dev_yourwiki_documents ORDER BY title").all()) as DocRow[];
    const access = db.prepare(
      "SELECT subject, original FROM dev_yourwiki_access WHERE document_id = ? ORDER BY subject",
    );
    const rows = (
      await mapSeries(docs, async (doc) => {
        const subjects = ((await access.all(doc.id)) as { subject: string; original: number }[]).map(
          (row) => `${row.subject}${row.original ? " (+оригинал)" : ""}`,
        );
        const states = ["active", "trashed", "deleted"]
          .map((state) => `<option ${state === doc.state ? "selected" : ""}>${state}</option>`)
          .join("");
        return `<tr><td><a href="${P}/documents/${escape(doc.id)}">${escape(doc.title)}</a><br><small>${escape(`${wiki.baseUrl}/documents/${doc.id}`)}</small></td>
<td><form method="post" action="${P}/documents/${escape(doc.id)}"><input name="title" value="${escape(doc.title)}" aria-label="Название ${escape(doc.id)}">
<select name="state" aria-label="Состояние ${escape(doc.id)}">${states}</select>
<label><input type="checkbox" name="open" ${doc.open_to_all ? "checked" : ""}> открыт всем</label>
<input name="grant" placeholder="выдать доступ: sub" aria-label="Выдать доступ ${escape(doc.id)}"> <button>Сохранить</button></form></td>
<td>${subjects.map(escape).join(", ") || "—"}</td></tr>`;
      })
    ).join("");
    return html(
      reply,
      page(
        "YourWiki (заглушка)",
        `<h1>YourWiki — заглушка для разработки</h1><p>«Админ YourWiki» переименовывает документы, кладёт их в корзину и выдаёт доступ. YourTask читает это через API WK-02 от имени каждого человека.</p>
<table><thead><tr><th>Документ</th><th>Правка</th><th>Доступ (sub)</th></tr></thead><tbody>${rows}</tbody></table>`,
      ),
    );
  });

  app.post(`${P}/documents/:id`, { schema: { hide: true } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { title?: string; state?: string; open?: string; grant?: string };
    if (!(await db.prepare("SELECT 1 FROM dev_yourwiki_documents WHERE id = ?").get(id))) {
      return html(reply, page("Нет", "<h1>Нет документа</h1>"), 404);
    }
    const state = ["active", "trashed", "deleted"].includes(body.state ?? "") ? body.state : "active";
    await db
      .prepare(
        "UPDATE dev_yourwiki_documents SET title = coalesce(nullif(trim(?), ''), title), state = ?, open_to_all = ?, updated_at = ? WHERE id = ?",
      )
      .run(body.title ?? "", state, body.open ? 1 : 0, Date.now(), id);
    if (body.grant?.trim()) {
      await db
        .prepare(
          `INSERT INTO dev_yourwiki_access (document_id, subject, original) VALUES (?, ?, 0) ON CONFLICT DO NOTHING`,
        )
        .run(id, body.grant.trim());
      await db
        .prepare("DELETE FROM dev_yourwiki_requests WHERE document_id = ? AND subject = ?")
        .run(id, body.grant.trim());
    }
    return reply.redirect(P, 303);
  });

  app.get(`${P}/documents/:id`, { schema: { hide: true } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const doc = (await db.prepare("SELECT * FROM dev_yourwiki_documents WHERE id = ?").get(id)) as DocRow | undefined;
    if (!doc || doc.state === "deleted") return html(reply, page("Документ удалён", "<h1>Документ удалён</h1>"), 404);
    const trash = doc.state === "trashed" ? "<p><strong>В корзине.</strong></p>" : "";
    return html(
      reply,
      page(
        doc.title,
        `<p><a href="${P}">← YourWiki</a></p><h1>${escape(doc.title)}</h1>${trash}<p>Документ в YourWiki (заглушка).</p>`,
      ),
    );
  });

  // Страница с заголовком — для показа превью внешней ссылки.
  app.get("/dev/pages/:name", { schema: { hide: true } }, async (request, reply) => {
    const { name } = request.params as { name: string };
    const titles: Record<string, string> = { reference: "Референс: переключение героя в бою" };
    return html(reply, page(titles[name] ?? name, `<h1>${escape(titles[name] ?? name)}</h1>`));
  });

  // ---- API WK-02 ----
  const API = `${P}/api/internal/integrations/documents`;
  const subjectOf = (request: FastifyRequest) => {
    const header = request.headers.authorization ?? "";
    if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return null;
    return userinfo(header.slice(7));
  };
  const unauthorized = (reply: FastifyReply) => reply.code(401).send({ error: { code: "SESSION_REQUIRED" } });

  app.get(`${API}/resolve`, { schema: { hide: true } }, async (request, reply) => {
    const subject = subjectOf(request);
    if (!subject) return unauthorized(reply);
    return await wiki.metadata(documentIdFrom(wiki.baseUrl, (request.query as { url?: string }).url ?? ""), subject);
  });

  app.get(`${API}/:id`, { schema: { hide: true } }, async (request, reply) => {
    const subject = subjectOf(request);
    if (!subject) return unauthorized(reply);
    return await wiki.metadata((request.params as { id: string }).id, subject);
  });
};

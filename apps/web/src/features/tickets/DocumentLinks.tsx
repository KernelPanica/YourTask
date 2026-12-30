import { useState, type ReactNode } from "react";
import { LinkSimple, LockSimple, Warning, Trash } from "@phosphor-icons/react";
import { isDocumentUrl, type Ticket } from "@yourtask/contracts";
import { useI18n, type MessageKey } from "../../i18n";
import { useWebLinks, useAddWebLink, useRemoveWebLink } from "../../api/hooks";
import { ErrorState } from "../../app/states";
import { Badge, Button, Input } from "../../components/ui";
import { Notice, useErrorText } from "../directory/shared";
import { WikiDocumentPicker } from "./WikiDocumentPicker";
import { wikiReturnHref } from "./wiki-return";

export function DocumentLinks({
  ticket,
  purpose,
  purposeNames,
  files,
}: {
  ticket: Ticket;
  purpose: string;
  purposeNames: Record<string, string>;
  files: ReactNode;
}) {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const [showUrl, setShowUrl] = useState(false);
  const old = Object.keys(ticket.documentBindings ?? {}).flatMap((key) => {
    const value = ticket.values[key];
    return typeof value === "string" && value.trim() ? [{ key, value }] : [];
  });
  const errorText = useErrorText();
  const links = useWebLinks(ticket.key);
  const add = useAddWebLink(ticket.key);
  const remove = useRemoveWebLink(ticket.key);
  const [url, setUrl] = useState("");
  const failed = [add, remove].find((mutation) => mutation.isError);
  const items = links.isError ? [] : (links.data?.items ?? []);

  const attach = (address: string) =>
    add.mutate(
      { url: address.trim(), ...(purpose ? { purpose } : {}) },
      {
        onSuccess: () => {
          setUrl("");
          setShowUrl(false);
        },
      },
    );
  const invalid = url.trim() !== "" && !isDocumentUrl(url.trim());
  return (
    <section className="ticket-document-links" aria-label={t("weblinks.title")}>
      <div className="document-source-actions">
        {files}
        {ticket.permissions.edit && (
          <>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              aria-expanded={showUrl}
              onClick={() => setShowUrl(!showUrl)}
            >
              <LinkSimple size={16} aria-hidden="true" />
              {ru ? "По ссылке" : "From URL"}
            </Button>
            <WikiDocumentPicker allowFolder={!purpose} ticketKey={ticket.key} busy={add.isPending} choose={attach} />
          </>
        )}
      </div>
      {showUrl && ticket.permissions.edit && (
        <form
          className="document-inline-url"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim() && !invalid && !add.isPending) attach(url);
          }}
        >
          <Input
            autoFocus
            label={t("weblinks.add")}
            placeholder="https://"
            maxLength={2000}
            onChange={(e) => setUrl(e.target.value)}
            type="url"
            required
            value={url}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setShowUrl(false);
                setUrl("");
              }
            }}
            error={invalid ? t("weblinks.hint") : undefined}
          />
          <Button type="submit" disabled={!url.trim() || invalid} loading={add.isPending} variant="secondary">
            {t("weblinks.addButton")}
          </Button>
        </form>
      )}
      {old.map(({ key, value }) => (
        <div key={key} className="legacy-document">
          <span className="document-purpose">{purposeNames[key] ?? key}</span>
          {isDocumentUrl(value) ? (
            <a href={value} target="_blank" rel="noopener noreferrer nofollow">
              {value}
            </a>
          ) : (
            <span>{value}</span>
          )}
        </div>
      ))}
      <Notice
        error={failed ? errorText(failed.error) : null}
        onDismiss={() => [add, remove].forEach((m) => m.reset())}
      />
      {items.length ? (
        <ul className="relation-list">
          {items.map((link) => {
            const doc = link.document;
            const title = link.kind === "web" ? (link.title ?? link.url) : (link.title ?? t("weblinks.wikiDocument"));
            const href = link.kind === "web" ? link.url : (doc?.wikiUrl ?? null);
            return (
              <li className="relation weblink" key={link.id}>
                <span className="relation__main">
                  {link.purpose && (
                    <span className="document-purpose">{purposeNames[link.purpose] ?? link.purpose}</span>
                  )}
                  {href ? (
                    <a
                      className="link-row"
                      href={link.kind === "yourwiki" ? wikiReturnHref(href, ticket.key) : href}
                      rel="noopener noreferrer nofollow"
                      target="_blank"
                    >
                      {title}
                    </a>
                  ) : (
                    <span>{title}</span>
                  )}{" "}
                  <span className="relation__meta">
                    ·{" "}
                    {doc?.kind === "folder"
                      ? ru
                        ? "Папка YourWiki"
                        : "YourWiki folder"
                      : link.kind === "web"
                        ? t("weblinks.external")
                        : doc?.source && doc.source.type !== "local"
                          ? `YourWiki · ${doc.source.name}`
                          : "YourWiki"}
                  </span>
                  {!!doc?.path?.length && (
                    <small className="wiki-document-path">{[ru ? "Файлы" : "Files", ...doc.path].join(" / ")}</small>
                  )}
                </span>
                {link.kind === "yourwiki" ? (
                  <span className="weblink__state">
                    {link.unavailable ? (
                      <Badge variant="warning">{t(`weblinks.unavailable.${link.unavailable}` as MessageKey)}</Badge>
                    ) : doc?.state === "trashed" ? (
                      <Badge variant="warning">{t("weblinks.trashed")}</Badge>
                    ) : doc?.state === "deleted" ? (
                      <Badge variant="danger">{t("weblinks.deleted")}</Badge>
                    ) : doc?.state === "unavailable" ? (
                      <Badge variant="danger">
                        <LockSimple aria-hidden="true" size={12} /> {t("weblinks.noAccess")}
                      </Badge>
                    ) : doc ? (
                      <Badge variant="success">{t("weblinks.hasAccess")}</Badge>
                    ) : null}
                    {doc?.originalUrl ? (
                      <a
                        className="ui-button ui-button--ghost"
                        href={doc.originalUrl}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        {t("weblinks.openOriginal")}
                      </a>
                    ) : null}
                  </span>
                ) : null}
                {link.warning ? (
                  <p className="weblink__warning" role="note">
                    <Warning aria-hidden="true" size={14} /> {t(`weblinks.warning.${link.warning}` as MessageKey)}
                  </p>
                ) : null}
                {ticket.permissions.edit ? (
                  <Button
                    aria-label={t("weblinks.remove", { title })}
                    loading={remove.isPending && remove.variables === link.id}
                    onClick={() => remove.mutate(link.id)}
                    variant="ghost"
                  >
                    <Trash aria-hidden="true" size={16} />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : links.isPending ? null : links.isError ? (
        <ErrorState error={links.error} onRetry={() => void links.refetch()} />
      ) : null}
    </section>
  );
}

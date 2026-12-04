import { LinkSimple, Trash } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";
import type { PinnedLink } from "@yourtask/contracts";
import { useCreatePinnedLink, useDeletePinnedLink, usePinnedLinks } from "../../api/pinned-links";
import { Button, Card, Input } from "../../components/ui";
import { useI18n } from "../../i18n";

export function PinnedLinks({ kind, id, canEdit = false }: { kind: "space" | "board"; id: string; canEdit?: boolean }) {
  const { t } = useI18n();
  const links = usePinnedLinks(kind, id);
  const create = useCreatePinnedLink(kind, id);
  const remove = useDeletePinnedLink(kind, id);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !url.trim()) return;
    create.mutate(
      { title: title.trim(), url: url.trim() },
      {
        onSuccess: () => {
          setTitle("");
          setUrl("");
        },
      },
    );
  };
  return (
    <Card className="pinned-links">
      <h2>
        <LinkSimple aria-hidden="true" size={18} />
        {t("pinned.title")}
      </h2>
      {links.data?.items.length ? (
        <ul>
          {links.data.items.map((link: PinnedLink) => (
            <li key={link.id}>
              <a
                className="link-row"
                href={link.url}
                rel={/^https?:/i.test(link.url) ? "noreferrer" : undefined}
                target={/^https?:/i.test(link.url) ? "_blank" : undefined}
              >
                {link.title}
              </a>
              {canEdit ? (
                <Button
                  aria-label={t("pinned.remove", { title: link.title })}
                  onClick={() => remove.mutate(link.id)}
                  variant="ghost"
                >
                  <Trash aria-hidden="true" size={16} />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ui-field__hint">{t("pinned.empty")}</p>
      )}
      {canEdit ? (
        <form className="pinned-links__form" onSubmit={submit}>
          <Input
            label={t("pinned.name")}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            required
            value={title}
          />
          <Input
            label={t("pinned.url")}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://… или /…"
            required
            value={url}
          />
          {create.isError ? (
            <p className="ui-field__error" role="alert">
              {t("pinned.error")}
            </p>
          ) : null}
          <Button loading={create.isPending} type="submit" variant="secondary">
            {t("pinned.add")}
          </Button>
        </form>
      ) : null}
    </Card>
  );
}

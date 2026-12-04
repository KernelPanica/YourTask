import { useState } from "react";
import { useTags, useReplaceTag } from "../../api/tags";
import { Button, Card, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { Notice, PageHeader, useErrorText } from "../directory/shared";

export function TagsPage() {
  const { t } = useI18n();
  const tags = useTags();
  const replace = useReplaceTag();
  const errorText = useErrorText();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  return (
    <section className="page">
      <PageHeader title={t("ticket.tags")} description={t("tags.lead")} />
      {tags.isPending ? <Loading /> : null}
      {tags.isError ? <ErrorState error={tags.error} /> : null}
      {tags.data?.canManage ? (
        <Card>
          <form
            className="inline-form"
            onSubmit={(event) => {
              event.preventDefault();
              replace.mutate(
                { from, to },
                {
                  onSuccess: () => {
                    setFrom("");
                    setTo("");
                  },
                },
              );
            }}
          >
            <Select label={t("tags.source")} value={from} onChange={(event) => setFrom(event.target.value)} required>
              <option value="">—</option>
              {tags.data.items.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </Select>
            <Input
              label={t("tags.target")}
              value={to}
              onChange={(event) => setTo(event.target.value)}
              maxLength={60}
              required
              list="tag-targets"
            />
            <datalist id="tag-targets">
              {tags.data.items.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
            <Button loading={replace.isPending} disabled={!from || !to.trim()} type="submit">
              {t("tags.apply")}
            </Button>
          </form>
        </Card>
      ) : null}
      <Notice error={replace.isError ? errorText(replace.error) : null} onDismiss={() => replace.reset()} />
      {replace.isSuccess ? (
        <p role="status">{t("tags.updated", { count: replace.data.changed, tag: replace.data.name })}</p>
      ) : null}
      {tags.data ? (
        <Card>
          <div className="button-row">
            {tags.data.items.map((tag) => (
              <span className="board-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
          {!tags.data.items.length ? <p>{t("tags.empty")}</p> : null}
        </Card>
      ) : null}
    </section>
  );
}

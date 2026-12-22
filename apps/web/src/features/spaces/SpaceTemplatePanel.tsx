import { useState } from "react";
import {
  spaceTemplateKeys,
  useDeleteSpaceTemplate,
  useSaveSpaceTemplate,
  useSpaceTemplates,
  useUpdateSpaceTemplate,
} from "../../api/templates";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { TemplateListRecovery, useTemplateListReview, isTemplateConflict } from "../templates/TemplateListReview";

export function SpaceTemplatePanel({ spaceId, canManageTemplate }: { spaceId: string; canManageTemplate: boolean }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const save = useSaveSpaceTemplate(spaceId);
  const templates = useSpaceTemplates(canManageTemplate, { manualRefresh: true });
  const update = useUpdateSpaceTemplate();
  const remove = useDeleteSpaceTemplate();
  const review = useTemplateListReview({
    scope: `space:${spaceId}`,
    queryKey: spaceTemplateKeys.all,
    items: templates.data?.items,
    refetch: () => templates.refetch(),
    onRefreshed: () => {
      update.reset();
      remove.reset();
    },
  });
  const mutating = update.isPending || remove.isPending;
  const locked = mutating || review.refreshing || review.conflicted;
  return (
    <section className="yt21-tools space-templates">
      {canManageTemplate ? (
        <>
          <form
            className="board-template-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (save.isPending || !name.trim()) return;
              save.mutate(name.trim(), { onSuccess: () => setName("") });
            }}
          >
            <h2>{t("templates.spaceTitle")}</h2>
            <p className="ui-field__hint">{t("templates.spaceHint")}</p>
            <Input
              label={t("templates.name")}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
            <Notice error={save.isError ? errorText(save.error) : null} onDismiss={() => save.reset()} />
            {save.isSuccess ? <p role="status">{t("templates.saved")}</p> : null}
            <Button loading={save.isPending} type="submit" variant="secondary">
              {t("templates.saveSpace")}
            </Button>
          </form>
          <div className="space-templates__saved">
            <TemplateListRecovery
              review={review}
              listError={templates.isError}
              disabled={mutating || templates.isFetching}
            />
            {templates.data?.items.length || review.selected ? (
              <div className="template-manage">
                <Input
                  label={t("templates.existing")}
                  list={`space-templates-${spaceId}`}
                  onChange={(event) =>
                    review.select(templates.data?.items.find((item) => item.name === event.target.value)?.id ?? "")
                  }
                  disabled={locked}
                  value={review.selected?.name ?? ""}
                />
                <datalist id={`space-templates-${spaceId}`}>
                  {(templates.data?.items ?? []).map((item) => (
                    <option key={item.id} value={item.name} />
                  ))}
                </datalist>
                <Button
                  type="button"
                  disabled={!review.selected || locked}
                  loading={update.isPending}
                  onClick={() => {
                    if (mutating || review.refreshing) return;
                    const item = review.guard();
                    if (item)
                      update.mutate(
                        { id: item.id, version: item.version, sourceSpaceId: spaceId },
                        { onError: review.conflict, onSuccess: review.clear },
                      );
                  }}
                  variant="secondary"
                >
                  {t("templates.refreshSpace")}
                </Button>
                <Button
                  type="button"
                  disabled={!review.selected || locked}
                  loading={remove.isPending}
                  onClick={() => {
                    if (mutating || review.refreshing) return;
                    const item = review.guard();
                    if (item) remove.mutate(item.id, { onSuccess: review.clear, onError: review.conflict });
                  }}
                  variant="danger"
                >
                  {t("templates.delete")}
                </Button>
                {update.isSuccess ? <span role="status">{t("templates.updated")}</span> : null}
                <Notice
                  error={
                    update.isError && !isTemplateConflict(update.error)
                      ? errorText(update.error)
                      : remove.isError && !isTemplateConflict(remove.error)
                        ? errorText(remove.error)
                        : null
                  }
                  onDismiss={() => {
                    update.reset();
                    remove.reset();
                  }}
                />
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

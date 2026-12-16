import { useState } from "react";
import type { BoardTemplateParameterKind } from "@yourtask/contracts";
import {
  boardTemplateKeys,
  useBoardTemplates,
  useDeleteBoardTemplate,
  useSaveBoardTemplate,
  useUpdateBoardTemplate,
} from "../../api/templates";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { TemplateListRecovery, useTemplateListReview, isTemplateConflict } from "../templates/TemplateListReview";
import { PinnedLinks } from "../spaces/PinnedLinks";

export function BoardTemplatePanel({
  boardId,
  spaceId,
  canEdit,
}: {
  boardId: string;
  spaceId: string | undefined;
  canEdit: boolean;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const save = useSaveBoardTemplate(boardId);
  const templates = useBoardTemplates(spaceId, { manualRefresh: true });
  const update = useUpdateBoardTemplate(spaceId ?? "");
  const remove = useDeleteBoardTemplate(spaceId ?? "");
  const [name, setName] = useState("");
  const [parameter, setParameter] = useState<"" | BoardTemplateParameterKind>("");
  const review = useTemplateListReview({
    scope: `board:${boardId}:${spaceId ?? ""}`,
    queryKey: boardTemplateKeys.list(spaceId),
    items: templates.data?.items,
    refetch: () => templates.refetch(),
    onRefreshed: () => {
      update.reset();
      remove.reset();
    },
  });
  const mutating = update.isPending || remove.isPending;
  const locked = mutating || review.refreshing || review.conflicted;
  if (!spaceId) return null;
  return (
    <section className="yt21-tools">
      <PinnedLinks canEdit={canEdit} id={boardId} kind="board" />
      {canEdit ? (
        <>
          <form
            className="board-template-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (save.isPending || !name.trim()) return;
              save.mutate({ name: name.trim(), parameterKind: parameter || null }, { onSuccess: () => setName("") });
            }}
          >
            <h2>{t("templates.boardTitle")}</h2>
            <p className="ui-field__hint">{t("templates.boardHint")}</p>
            <Input
              label={t("templates.name")}
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
            <Select
              hint={
                parameter === "team"
                  ? t("templates.parameterTeamHint")
                  : parameter === "guild"
                    ? t("templates.parameterGuildHint")
                    : undefined
              }
              label={t("templates.parameter")}
              onChange={(event) => setParameter(event.target.value as "" | BoardTemplateParameterKind)}
              value={parameter}
            >
              <option value="">{t("templates.noParameter")}</option>
              <option value="team">{t("templates.team")}</option>
              <option value="guild">{t("templates.guild")}</option>
            </Select>
            <Notice error={save.isError ? errorText(save.error) : null} onDismiss={() => save.reset()} />
            {save.isSuccess ? <p role="status">{t("templates.saved")}</p> : null}
            <Button loading={save.isPending} type="submit" variant="secondary">
              {t("templates.saveBoard")}
            </Button>
          </form>
          <TemplateListRecovery
            review={review}
            listError={templates.isError}
            disabled={mutating || templates.isFetching}
          />
          {templates.data?.items.length || review.selected ? (
            <div className="template-manage">
              <Select
                label={t("templates.existing")}
                onChange={(event) => review.select(event.target.value)}
                disabled={locked}
                value={review.selected?.id ?? ""}
              >
                <option value="">{t("common.none")}</option>
                {(templates.data?.items ?? []).map((template) => {
                  const item = review.selected?.id === template.id ? review.selected : template;
                  return (
                    <option key={item.id} value={item.id}>
                      {item.name} · v{item.version}
                    </option>
                  );
                })}
                {review.selected && !templates.data?.items.some((item) => item.id === review.selected?.id) ? (
                  <option value={review.selected.id}>
                    {review.selected.name} · v{review.selected.version}
                  </option>
                ) : null}
              </Select>
              <Button
                type="button"
                disabled={!review.selected || locked}
                loading={update.isPending}
                onClick={() => {
                  if (mutating || review.refreshing) return;
                  const item = review.guard();
                  if (item)
                    update.mutate(
                      { id: item.id, version: item.version, sourceBoardId: boardId },
                      { onError: review.conflict, onSuccess: review.clear },
                    );
                }}
                variant="secondary"
              >
                {t("templates.refreshBoard")}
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
        </>
      ) : null}
    </section>
  );
}

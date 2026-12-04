import { useState } from "react";
import type { BoardTemplateParameterKind } from "@yourtask/contracts";
import {
  useBoardTemplates,
  useDeleteBoardTemplate,
  useSaveBoardTemplate,
  useUpdateBoardTemplate,
} from "../../api/templates";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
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
  const templates = useBoardTemplates(spaceId);
  const update = useUpdateBoardTemplate(spaceId ?? "");
  const remove = useDeleteBoardTemplate(spaceId ?? "");
  const [name, setName] = useState("");
  const [parameter, setParameter] = useState<"" | BoardTemplateParameterKind>("");
  const [templateId, setTemplateId] = useState("");
  if (!spaceId) return null;
  return (
    <section className="yt21-tools">
      <PinnedLinks canEdit={canEdit} id={boardId} kind="board" />
      {canEdit ? (
        <form
          className="board-template-form"
          onSubmit={(event) => {
            event.preventDefault();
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
          {templates.data?.items.length ? (
            <div className="template-manage">
              <Select
                label={t("templates.existing")}
                onChange={(event) => setTemplateId(event.target.value)}
                value={templateId}
              >
                <option value="">{t("common.none")}</option>
                {templates.data.items.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name} · v{template.version}
                  </option>
                ))}
              </Select>
              <Button
                disabled={!templateId}
                loading={update.isPending}
                onClick={() => {
                  const item = templates.data?.items.find((template) => template.id === templateId);
                  if (item) update.mutate({ id: item.id, version: item.version, sourceBoardId: boardId });
                }}
                variant="secondary"
              >
                {t("templates.refreshBoard")}
              </Button>
              <Button
                disabled={!templateId}
                loading={remove.isPending}
                onClick={() => {
                  if (templateId) remove.mutate(templateId, { onSuccess: () => setTemplateId("") });
                }}
                variant="danger"
              >
                {t("templates.delete")}
              </Button>
              {update.isSuccess ? <span role="status">{t("templates.updated")}</span> : null}
              <Notice
                error={update.isError ? errorText(update.error) : remove.isError ? errorText(remove.error) : null}
                onDismiss={() => {
                  update.reset();
                  remove.reset();
                }}
              />
            </div>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}

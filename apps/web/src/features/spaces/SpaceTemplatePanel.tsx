import { useState } from "react";
import {
  useDeleteSpaceTemplate,
  useSaveSpaceTemplate,
  useSpaceTemplates,
  useUpdateSpaceTemplate,
} from "../../api/templates";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

export function SpaceTemplatePanel({ spaceId, canManageTemplate }: { spaceId: string; canManageTemplate: boolean }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const save = useSaveSpaceTemplate(spaceId);
  const templates = useSpaceTemplates(canManageTemplate);
  const update = useUpdateSpaceTemplate();
  const remove = useDeleteSpaceTemplate();
  const [templateId, setTemplateId] = useState("");
  return (
    <section className="yt21-tools">
      {canManageTemplate ? (
        <form
          className="board-template-form"
          onSubmit={(event) => {
            event.preventDefault();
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
          {templates.data?.items.length ? (
            <div className="template-manage">
              <Input
                label={t("templates.existing")}
                list={`space-templates-${spaceId}`}
                onChange={(event) =>
                  setTemplateId(templates.data?.items.find((item) => item.name === event.target.value)?.id ?? "")
                }
                value={templates.data.items.find((item) => item.id === templateId)?.name ?? ""}
              />
              <datalist id={`space-templates-${spaceId}`}>
                {templates.data.items.map((item) => (
                  <option key={item.id} value={item.name} />
                ))}
              </datalist>
              <Button
                disabled={!templateId}
                loading={update.isPending}
                onClick={() => {
                  const item = templates.data?.items.find((template) => template.id === templateId);
                  if (item) update.mutate({ id: item.id, version: item.version, sourceSpaceId: spaceId });
                }}
                variant="secondary"
              >
                {t("templates.refreshSpace")}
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

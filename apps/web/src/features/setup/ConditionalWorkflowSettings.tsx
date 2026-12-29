import "./workflow-settings.css";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EntryRequirement, FieldValue, TicketType } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useFields, useLinkTypes, useScheme, useSpaces, useTicketTypes } from "../../api/hooks";
import { Button, Card, Dialog, Input, Select } from "../../components/ui";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { ValueEditor } from "./fieldValues";
interface Rule {
  id: string;
  name: string;
  tagsAll: string[];
  fieldsEqual: Record<string, FieldValue>;
  statusIds: string[];
  requirements: EntryRequirement[];
  version: number;
}
export function ConditionalWorkflowSettings({ type }: { type: TicketType }) {
  const { locale } = useI18n();
  const spaces = useSpaces();
  const [space, setSpace] = useState("");
  return (
    <Card>
      <h2>{locale === "ru" ? "Условные правила переходов" : "Conditional transition rules"}</h2>
      <Select
        label={locale === "ru" ? "Область настройки" : "Scope"}
        value={space}
        onChange={(event) => setSpace(event.target.value)}
      >
        <option value="">{locale === "ru" ? "Для типа во всех пространствах" : "Type default"}</option>
        {(spaces.data?.items ?? []).map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
      <Rules key={space} type={type} space={space} />
    </Card>
  );
}
function Rules({ type, space }: { type: TicketType; space: string }) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const fields = useFields();
  const links = useLinkTypes();
  const types = useTicketTypes();
  const scheme = useScheme(type.id, space || null);
  const path = `/api/v1/ticket-types/${type.id}/transition-rules${space ? `?spaceId=${space}` : ""}`;
  const key = ["transition-rules", type.id, space];
  const list = useQuery({ queryKey: key, queryFn: () => api<{ items: Rule[]; canEdit: boolean }>(path) });
  const [editing, setEditing] = useState<Rule | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [conditionField, setConditionField] = useState("");
  const [conditionValue, setConditionValue] = useState<FieldValue>(null);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [requiredFields, setRequiredFields] = useState<string[]>([]);
  const [kinds, setKinds] = useState<string[]>([]);
  const [linkType, setLinkType] = useState("");
  const [singleTagged, setSingleTagged] = useState("");
  const [targetTypeId, setTargetTypeId] = useState("");
  const [direction, setDirection] = useState<"in" | "out">("out");
  const [evidence, setEvidence] = useState<string[]>([]);
  const typeFields = (fields.data?.items ?? []).filter((field) => type.fieldIds.includes(field.id));
  const basic = [
    { id: "description", label: locale === "ru" ? "Описание" : "Description" },
    { id: "checklist_done", label: locale === "ru" ? "Все критерии выполнены" : "All checklist criteria complete" },
    { id: "checklist_present", label: locale === "ru" ? "Критерии приёмки заданы" : "Acceptance checklist present" },
    { id: "no_blocking_bugs", label: locale === "ru" ? "Нет блокирующих QA-багов" : "No blocking QA bugs" },
    { id: "comment.tester", label: locale === "ru" ? "Подтверждение проверяющих" : "Reviewer confirmation" },
    { id: "comment.assignees", label: locale === "ru" ? "Комментарий исполнителя" : "Assignee comment" },
  ];
  const reset = () => {
    setEditing(null);
    setName("");
    setTags("");
    setConditionField("");
    setConditionValue(null);
    setStatuses([]);
    setRequiredFields([]);
    setKinds([]);
    setLinkType("");
    setDirection("out");
    setSingleTagged("");
    setTargetTypeId("");
    setEvidence([]);
  };
  const save = useMutation({
    mutationFn: () => {
      const requirements: EntryRequirement[] = [
        ...requiredFields.map((fieldKey): EntryRequirement => ({ kind: "field", fieldKey })),
        ...kinds.map(
          (kind): EntryRequirement =>
            kind.startsWith("comment.")
              ? { kind: "comment", role: kind.slice(8) as "tester" | "assignees" }
              : ({ kind } as EntryRequirement),
        ),
        ...(linkType
          ? [
              {
                kind: "linked_complete" as const,
                linkTypeId: linkType,
                direction,
                requiredFields: evidence,
                ...(singleTagged.trim() ? { singleTagged: singleTagged.trim() } : {}),
                ...(targetTypeId ? { targetTypeId } : {}),
              },
            ]
          : []),
      ];
      const previousField = Object.keys(editing?.fieldsEqual ?? {})[0];
      const fieldsEqual = {
        ...Object.fromEntries(Object.entries(editing?.fieldsEqual ?? {}).filter(([key]) => key !== previousField)),
        ...(conditionField ? { [conditionField]: conditionValue } : {}),
      };
      const previousLinked = editing?.requirements.find((item) => item.kind === "linked_complete");
      const preserved =
        editing?.requirements.filter(
          (item) =>
            item.kind !== "field" &&
            item.kind !== "linked_complete" &&
            item.kind !== "comment" &&
            !basic.some((option) => option.id === item.kind),
        ) ?? [];
      const merged = requirements.map((item) =>
        item.kind === "comment"
          ? (editing?.requirements.find((old) => old.kind === "comment" && old.role === item.role) ?? item)
          : item.kind === "linked_complete" &&
              previousLinked?.kind === "linked_complete" &&
              previousLinked.linkTypeId === item.linkTypeId
            ? { ...previousLinked, ...item }
            : item,
      );
      for (const item of merged) {
        if (item.kind !== "linked_complete") continue;
        if (!singleTagged.trim()) delete item.singleTagged;
        if (!targetTypeId) delete item.targetTypeId;
      }
      const extraLinked =
        editing?.requirements.filter((item) => item.kind === "linked_complete" && item !== previousLinked) ?? [];
      return api<Rule>(path, {
        method: "POST",
        body: JSON.stringify({
          ...(editing ? { id: editing.id, version: editing.version } : {}),
          name,
          tagsAll: tags
            .split(",")
            .map((tag) => tag.trim())
            .filter(Boolean),
          fieldsEqual,
          statusIds: statuses,
          requirements: [...merged, ...preserved, ...extraLinked],
        }),
      });
    },
    onSuccess: () => {
      reset();
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      api<{ removed: boolean }>(
        `/api/v1/ticket-types/${type.id}/transition-rules/${deleting!.id}${space ? `?spaceId=${space}` : ""}`,
        { method: "DELETE", body: JSON.stringify({ version: deleting!.version }) },
      ),
    onSuccess: () => {
      setDeleting(null);
      reset();
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const edit = (rule: Rule) => {
    setEditing(rule);
    setName(rule.name);
    setTags(rule.tagsAll.join(", "));
    const entry = Object.entries(rule.fieldsEqual)[0];
    setConditionField(entry?.[0] ?? "");
    setConditionValue(entry?.[1] ?? null);
    setStatuses(rule.statusIds);
    setRequiredFields(rule.requirements.flatMap((item) => (item.kind === "field" ? [item.fieldKey] : [])));
    setKinds(
      rule.requirements.flatMap((item) =>
        item.kind === "comment"
          ? [`comment.${item.role}`]
          : basic.some((option) => option.id === item.kind)
            ? [item.kind]
            : [],
      ),
    );
    const linked = rule.requirements.find((item) => item.kind === "linked_complete");
    setSingleTagged(linked?.singleTagged ?? "");
    setTargetTypeId(linked?.targetTypeId ?? "");
    setLinkType(linked?.kind === "linked_complete" ? linked.linkTypeId : "");
    setDirection(linked?.kind === "linked_complete" ? linked.direction : "out");
    setEvidence(linked?.kind === "linked_complete" ? (linked.requiredFields ?? []) : []);
  };
  return (
    <div className="form-stack">
      <p className="ui-field__hint">
        {locale === "ru"
          ? "Правило закрепляется за задачей при совпадении условий. Снятие метки или изменение поля не отменяет обязательные проверки. Настройки пусты до явного сохранения."
          : "Matching conditions attach the rule permanently to a ticket. Removing labels or changing the field does not bypass its checks. No rule is active until explicitly saved."}
      </p>
      {list.isError ? (
        <Notice
          error={errorText(list.error)}
          onDismiss={() => {
            void list.refetch();
          }}
        />
      ) : null}
      {(list.data?.items ?? []).map((rule) => (
        <div key={rule.id}>
          <strong>{rule.name}</strong> · {rule.tagsAll.join(", ")}
          {list.data?.canEdit ? (
            <>
              <Button type="button" variant="ghost" onClick={() => edit(rule)}>
                {t("ticket.edit")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setDeleting(rule)}>
                {t("common.delete")}
              </Button>
            </>
          ) : null}
        </div>
      ))}
      {deleting ? (
        <Dialog
          open
          title={locale === "ru" ? "Удалить обязательное правило?" : "Remove a mandatory rule?"}
          onClose={() => {
            if (!remove.isPending) setDeleting(null);
          }}
        >
          <p>
            {deleting.name} ·{" "}
            {locale === "ru"
              ? "Это отменит правило и его закрепление за задачами. История задач сохранится."
              : "This removes the rule and its sticky assignment to tickets. Ticket history is preserved."}
          </p>
          {remove.isError ? <Notice error={errorText(remove.error)} onDismiss={remove.reset} /> : null}
          <div className="workflow-settings-actions">
            <Button type="button" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t("common.delete")}
            </Button>
            <Button type="button" variant="secondary" disabled={remove.isPending} onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </Dialog>
      ) : null}
      {list.data?.canEdit ? (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset className="plain-fieldset form-stack" disabled={save.isPending}>
            <Input
              label={t("common.name")}
              required
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              label={locale === "ru" ? "Все метки (через запятую)" : "All matching labels (comma separated)"}
              maxLength={3000}
              value={tags}
              onChange={(event) => setTags(event.target.value)}
            />
            <Select
              label={locale === "ru" ? "Условие по полю" : "Field condition"}
              value={conditionField}
              onChange={(event) => {
                setConditionField(event.target.value);
                setConditionValue(null);
              }}
            >
              <option value="">—</option>
              {typeFields.map((field) => (
                <option key={field.key} value={field.key}>
                  {field.name}
                </option>
              ))}
            </Select>
            {typeFields.find((field) => field.key === conditionField) ? (
              <ValueEditor
                field={typeFields.find((field) => field.key === conditionField)!}
                value={conditionValue}
                onChange={setConditionValue}
              />
            ) : null}
            <CheckboxPicker
              label={locale === "ru" ? "Проверять при входе в статусы" : "Validate entry into statuses"}
              options={(scheme.data?.statuses ?? []).map((status) => ({ id: status.id, label: status.name }))}
              value={statuses}
              onChange={setStatuses}
            />
            <CheckboxPicker
              label={locale === "ru" ? "Обязательные поля" : "Required fields"}
              options={typeFields.map((field) => ({ id: field.key, label: field.name }))}
              value={requiredFields}
              onChange={setRequiredFields}
            />
            <CheckboxPicker
              label={locale === "ru" ? "Обязательные проверки" : "Required checks"}
              options={basic}
              value={kinds}
              onChange={setKinds}
            />
            <Select
              label={locale === "ru" ? "Завершённые связанные работы" : "Completed linked work"}
              value={linkType}
              onChange={(event) => setLinkType(event.target.value)}
            >
              <option value="">—</option>
              {(links.data?.items ?? []).map((link) => (
                <option key={link.id} value={link.id}>
                  {link.name}
                </option>
              ))}
            </Select>
            {linkType ? (
              <>
                <Select
                  label={locale === "ru" ? "Направление связи" : "Link direction"}
                  value={direction}
                  onChange={(event) => setDirection(event.target.value as "in" | "out")}
                >
                  <option value="out">{locale === "ru" ? "Исходящая" : "Outgoing"}</option>
                  <option value="in">{locale === "ru" ? "Входящая" : "Incoming"}</option>
                </Select>
                <Select
                  label={locale === "ru" ? "Тип связанной карточки" : "Linked ticket type"}
                  value={targetTypeId}
                  onChange={(event) => setTargetTypeId(event.target.value)}
                >
                  <option value="">{locale === "ru" ? "Любой тип" : "Any type"}</option>
                  {(types.data?.items ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                <Input
                  label={
                    locale === "ru" ? "Метка единственной проверяемой карточки" : "Tag selecting one linked ticket"
                  }
                  value={singleTagged}
                  maxLength={60}
                  onChange={(event) => setSingleTagged(event.target.value)}
                />
                <small>
                  {locale === "ru"
                    ? "Без метки проверяются все связанные карточки. С меткой должна быть ровно одна."
                    : "Leave blank to check all linked tickets. Otherwise exactly one must carry this tag."}
                </small>
                <CheckboxPicker
                  label={
                    locale === "ru" ? "Поля доказательств в связанных задачах" : "Evidence fields on linked tickets"
                  }
                  options={(fields.data?.items ?? []).map((field) => ({ id: field.key, label: field.name }))}
                  value={evidence}
                  onChange={setEvidence}
                />
              </>
            ) : null}
          </fieldset>
          {save.isError ? <Notice error={errorText(save.error)} onDismiss={save.reset} /> : null}
          <div className="workflow-settings-actions">
            <Button
              type="submit"
              loading={save.isPending}
              disabled={
                !name.trim() ||
                !statuses.length ||
                (!tags.trim() && !conditionField) ||
                (!requiredFields.length && !kinds.length && !linkType)
              }
            >
              {t("ticket.save")}
            </Button>
            <Button type="button" variant="secondary" disabled={save.isPending} onClick={reset}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

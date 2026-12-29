import { CardLayoutSettings, useCardLayout } from "./CardLayoutSettings";
import { UserPlus, Warning } from "@phosphor-icons/react";
import {
  PRIORITIES,
  type FieldValue,
  type Priority,
  type Ticket,
  type TicketField,
  type TicketType,
} from "@yourtask/contracts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import {
  useDimensions,
  useFields,
  useGroups,
  useMe,
  usePeople,
  useScales,
  useTicketAction,
  useUpdateTicket,
} from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { WipExceptionDialog } from "../boards/WipExceptionDialog";
import { Notice, useErrorText } from "../directory/shared";
import { dimensionOptions, ValueEditor } from "../setup/fieldValues";
import { TagsInput } from "../tags/TagsInput";
import { TicketPeoplePicker, TicketProperty } from "./TicketDetailControls";

import type { OnError } from "./ticket-editor-types";

interface PropertiesForm {
  ownerId: string;
  assigneeIds: string[];
  customerIds: string[];
  reviewPolicy: "any" | "all";
  reviewerIds: string[];
  watcherIds: string[];
  priority: Priority;
  tags: string;
  startDate: string;
  endDate: string;
  blocked: boolean;
  blockedReason: string;
  values: Record<string, FieldValue>;
}

const toForm = (ticket: Ticket): PropertiesForm => ({
  ownerId: ticket.people.owner?.id ?? "",
  assigneeIds: ticket.people.assignees.map((person) => person.id),
  customerIds: (ticket.people.customers ?? (ticket.people.customer ? [ticket.people.customer] : [])).map(
    (person) => person.id,
  ),
  reviewPolicy: ticket.reviewPolicy ?? "any",
  reviewerIds: (ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : [])).map(
    (person) => person.id,
  ),
  watcherIds: ticket.people.watchers.map((person) => person.id),
  priority: ticket.priority,
  tags: ticket.tags.join(", "),
  startDate: ticket.startDate ?? "",
  endDate: ticket.endDate ?? "",
  blocked: ticket.blocked,
  blockedReason: ticket.blockedReason ?? "",
  values: ticket.values,
});

/** Люди, приоритет, теги, даты, блокировка и поля типа. Сохраняются явной кнопкой. */
export function PropertiesCard({
  ticket,
  type,
  onError,
  statusControl,
}: {
  ticket: Ticket;
  type: TicketType;
  onError: OnError;
  statusControl: ReactNode;
}) {
  const { t, locale } = useI18n();
  const people = usePeople();
  const fields = useFields();
  const me = useMe();
  const update = useUpdateTicket(ticket.key);
  const assignMe = useTicketAction<{ version: number }>(ticket.key, "assign-me");
  const errorText = useErrorText();
  const [form, setForm] = useState(() => toForm(ticket));
  const [base, setBase] = useState(ticket);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timeout = window.setTimeout(() => setSaved(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [saved]);
  const [editorKey, setEditorKey] = useState(0);
  const [assignmentOverride, setAssignmentOverride] = useState(false);
  // Чужие изменения подтягиваются в форму, только пока человек сам ничего не правит.
  useEffect(() => {
    if (!dirty) {
      setForm(toForm(ticket));
      setBase(ticket);
    }
  }, [ticket, dirty]);
  const edit = (change: Partial<PropertiesForm>) => {
    setDirty(true);
    setSaved(false);
    setForm({ ...form, ...change });
  };

  const typeFields = useMemo(
    () =>
      type.fieldIds
        .map((id) => fields.data?.items.find((field) => field.id === id))
        .filter((field): field is TicketField => Boolean(field))
        .filter((field) => !["coordinator", "involvedTeams", "feature_goal", "work_scope"].includes(field.key))
        .filter((field) => !Object.prototype.hasOwnProperty.call(ticket.descriptionSections ?? {}, field.key))
        // Поля под маской зритель не видит и не отправляет (R-2.20).
        .filter((field) => !ticket.masked.includes(field.key))
        .filter((field) => !Object.prototype.hasOwnProperty.call(ticket.documentBindings ?? {}, field.key)),
    [fields.data, type.fieldIds, ticket.masked, ticket.documentBindings, ticket.descriptionSections],
  );
  const layout = useCardLayout(ticket.typeId, ticket.spaceId);
  const rareFields = typeFields.filter((field) => field.key !== "team" && field.key !== "due_date");
  const configuredGroups = (layout.data?.groups ?? []).map((group) => ({
    ...group,
    fields: group.fieldKeys.flatMap((key) => rareFields.find((field) => field.key === key) ?? []),
  }));
  const remaining = rareFields.filter(
    (field) => !configuredGroups.some((group) => group.fieldKeys.includes(field.key)),
  );
  const fieldGroups = [
    ...configuredGroups,
    ...(remaining.length
      ? [{ id: "other", name: locale === "ru" ? "Другие поля" : "Other fields", collapsed: false, fields: remaining }]
      : []),
  ];
  const emptyRareFields = rareFields.filter(({ key }) => {
    const value = form.values[key];
    return value == null || value === "" || (Array.isArray(value) && !value.length);
  }).length;
  const teamField = typeFields.find((field) => field.key === "team");
  const can = ticket.permissions;
  const scales = useScales();
  const dimensions = useDimensions();
  const teams = useGroups("feature-teams");
  const guilds = useGroups("guilds");
  const fieldText = (field: TicketField) => {
    const value = form.values[field.key];
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return "—";
    const choices =
      field.kind === "list"
        ? field.options
        : field.kind === "person"
          ? options
          : field.kind === "estimate"
            ? (scales.data?.items.find((scale) => scale.id === field.scaleId)?.values ?? [])
            : field.kind === "dimension"
              ? dimensionOptions(
                  dimensions.data?.items.find((dimension) => dimension.id === field.dimensionId),
                  teams.data?.items ?? [],
                  guilds.data?.items ?? [],
                )
              : [];
    const label = (item: string | number) => choices.find((choice) => choice.id === item)?.label ?? String(item);
    if (field.kind === "date" && typeof value === "string") return dateText(value);
    return Array.isArray(value) ? value.map(label).join(", ") : label(value);
  };
  const rollupText = (key: string) => {
    const range = ticket.rollup.estimates[key];
    if (!range) return null;
    const scale = scales.data?.items.find((item) => item.id === range.scaleId);
    const label = range.valueId ? scale?.values.find((value) => value.id === range.valueId)?.label : null;
    const number = (value: number) => Math.round(value * 10) / 10;
    return label ?? (range.min === range.max ? `${number(range.min)}` : `${number(range.min)}–${number(range.max)}`);
  };
  const dateText = (value: string | null) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString(locale) : "—");
  const hidden = Object.keys(ticket.values).filter(
    (key) =>
      !["coordinator", "involvedTeams", "feature_goal", "work_scope"].includes(key) &&
      !Object.prototype.hasOwnProperty.call(ticket.descriptionSections ?? {}, key) &&
      !Object.prototype.hasOwnProperty.call(ticket.documentBindings ?? {}, key) &&
      !typeFields.some((field) => field.key === key),
  );
  const knownPeople = [
    ...(people.data?.items ?? []),
    ...ticket.people.assignees,
    ...ticket.people.watchers,
    ...(ticket.people.owner ? [ticket.people.owner] : []),
    ...(ticket.people.customers ?? (ticket.people.customer ? [ticket.people.customer] : [])),
    ...(ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : [])),
  ];
  const options = [...new Map(knownPeople.map((person) => [person.id, person])).values()].map((person) => ({
    id: person.id,
    label: person.name,
    hint: person.email ?? undefined,
  }));
  const datesWrong = Boolean(form.startDate && form.endDate && form.endDate < form.startDate);
  const soleAssignee =
    form.assigneeIds.length === 1
      ? knownPeople.find((person) => person.id === form.assigneeIds[0] && !person.deactivated)
      : undefined;

  function save(reason?: string) {
    setAssignmentOverride(false);
    const previous = toForm(base);
    // Compare with the version the user started editing, not a newer live snapshot.
    const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const values = Object.fromEntries(
      typeFields
        .filter(({ key }) => changed(form.values[key] ?? null, previous.values[key] ?? null))
        .map(({ key }) => [key, form.values[key] ?? null]),
    );
    const people = {
      ...(!soleAssignee && form.ownerId !== previous.ownerId ? { ownerId: form.ownerId || null } : {}),
      ...(changed(form.assigneeIds, previous.assigneeIds) ? { assigneeIds: form.assigneeIds } : {}),
      ...(changed(form.watcherIds, previous.watcherIds) ? { watcherIds: form.watcherIds } : {}),
      ...(changed(form.customerIds, previous.customerIds) ? { customerIds: form.customerIds } : {}),
      ...(changed(form.reviewerIds, previous.reviewerIds) ? { reviewerIds: form.reviewerIds } : {}),
    };
    update.mutate(
      {
        version: base.version,
        ...(form.reviewPolicy !== previous.reviewPolicy ? { reviewPolicy: form.reviewPolicy } : {}),
        ...(reason ? { wipOverride: { reason } } : {}),
        ...(form.priority !== previous.priority ? { priority: form.priority } : {}),
        ...(form.tags !== previous.tags
          ? {
              tags: form.tags
                .split(",")
                .map((tag) => tag.trim())
                .filter(Boolean),
            }
          : {}),
        ...(form.startDate !== previous.startDate ? { startDate: form.startDate || null } : {}),
        ...(form.endDate !== previous.endDate ? { endDate: form.endDate || null } : {}),
        ...(form.blocked !== previous.blocked || form.blockedReason !== previous.blockedReason
          ? { blocked: form.blocked, blockedReason: form.blocked ? form.blockedReason : null }
          : {}),
        ...(Object.keys(values).length ? { values } : {}),
        ...(Object.keys(people).length ? { people } : {}),
      },
      {
        onSuccess: () => {
          setDirty(false);
          setSaved(true);
          setEditorKey((value) => value + 1);
        },
        onError: (error) => {
          if (error instanceof ApiError && error.code === "wip_blocked" && error.problem?.wip?.canOverride) {
            setAssignmentOverride(true);
          } else {
            onError(base)(error);
          }
        },
      },
    );
  }

  return (
    <Card className="ticket-section ticket-properties">
      <CardLayoutSettings typeId={ticket.typeId} spaceId={ticket.spaceId} fields={rareFields} />
      <div className="ticket-section__head">
        <h2>{t("ticket.properties")}</h2>
        {can.assign && !ticket.people.assignees.some((person) => person.id === me.data?.user.id) ? (
          <Button
            loading={assignMe.isPending}
            onClick={() => assignMe.mutate({ version: ticket.version }, { onError: onError(ticket) })}
            variant="ghost"
          >
            <UserPlus aria-hidden="true" size={16} /> {t("ticket.assignMe")}
          </Button>
        ) : null}
      </div>
      <Notice
        error={
          assignMe.isError
            ? errorText(assignMe.error)
            : update.isError && !(update.error instanceof ApiError && update.error.code === "version_conflict")
              ? errorText(update.error)
              : null
        }
        message={saved ? t("common.saved") : null}
        onDismiss={() => {
          update.reset();
          assignMe.reset();
          setSaved(false);
        }}
      />
      {assignmentOverride ? <WipExceptionDialog onClose={() => setAssignmentOverride(false)} onConfirm={save} /> : null}
      <div className="ticket-properties-grid">
        {statusControl}
        <form
          className="form-stack"
          key={editorKey}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {teamField ? (
            <TicketProperty
              label={teamField.name}
              value={fieldText(teamField)}
              editable={Boolean(can.editTeam || can.firstTeam)}
              inline={Boolean(ticket.values.team && can.editTeam)}
            >
              <Select
                label={teamField.name}
                value={String(form.values.team ?? "")}
                onChange={(event) => edit({ values: { ...form.values, team: event.target.value || null } })}
              >
                <option value="">{t("template.notSet")}</option>
                {(teams.data?.items ?? [])
                  .filter((team) => can.editTeam || can.firstTeam === "all" || can.firstTeam?.includes(team.id))
                  .map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
              </Select>
            </TicketProperty>
          ) : null}
          <fieldset className="plain-fieldset" data-transition-editor="assignees" tabIndex={-1} disabled={!can.assign}>
            <TicketPeoplePicker
              disabled={!can.assign}
              label={t("ticket.assignees")}
              onChange={(assigneeIds) => edit({ assigneeIds })}
              options={options}
              value={form.assigneeIds}
            />
          </fieldset>
          {ticket.people.owner !== undefined ? (
            <TicketProperty
              label={t("rework.owner")}
              value={
                soleAssignee?.name ??
                options.find((person) => person.id === form.ownerId)?.label ??
                t("rework.ownerUnset")
              }
              editable={!soleAssignee && Boolean(ticket.canSetOwner)}
            >
              <Select
                label={t("rework.owner")}
                value={form.ownerId}
                disabled={!ticket.canSetOwner}
                onChange={(event) => edit({ ownerId: event.target.value })}
              >
                <option value="">{t("rework.ownerUnset")}</option>
                {options.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.label}
                  </option>
                ))}
              </Select>
            </TicketProperty>
          ) : null}
          {typeFields
            .filter((field) => field.key === "due_date")
            .map((field) => (
              <TicketProperty key={field.id} label={field.name} value={fieldText(field)} editable={can.edit}>
                <ValueEditor
                  field={field}
                  onChange={(value) => edit({ values: { ...form.values, [field.key]: value } })}
                  value={form.values[field.key] ?? null}
                />
              </TicketProperty>
            ))}
          <div data-transition-editor="tester" tabIndex={-1}>
            <TicketPeoplePicker
              label={t("ticket.tester")}
              options={options}
              value={form.reviewerIds}
              onChange={(reviewerIds) => edit({ reviewerIds })}
              disabled={!can.edit}
            />
            {form.reviewerIds.length > 1 ? (
              <div className="ticket-review-rule">
                <Select
                  label={locale === "ru" ? "Подтверждение проверки" : "Review confirmation"}
                  value={form.reviewPolicy}
                  disabled={!can.edit}
                  onChange={(event) => edit({ reviewPolicy: event.target.value as "any" | "all" })}
                >
                  <option value="any">{locale === "ru" ? "Достаточно одного проверяющего" : "Any reviewer"}</option>
                  <option value="all">{locale === "ru" ? "Нужны все проверяющие" : "All reviewers"}</option>
                </Select>
                <p className="ui-field__hint">
                  {form.reviewPolicy === "all"
                    ? locale === "ru"
                      ? "Нужен комментарий каждого проверяющего в текущем статусе."
                      : "Every reviewer must comment in the current status."
                    : locale === "ru"
                      ? "Достаточно комментария одного проверяющего в текущем статусе."
                      : "One reviewer’s comment in the current status is enough."}
                </p>
              </div>
            ) : null}
          </div>
          <TicketProperty
            label={t("ticket.priority")}
            value={t(`ticket.priority.${form.priority}` as MessageKey)}
            editable={can.edit}
          >
            <Select
              label={t("ticket.priority")}
              onChange={(e) => edit({ priority: e.target.value as Priority })}
              value={form.priority}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {t(`ticket.priority.${priority}` as MessageKey)}
                </option>
              ))}
            </Select>
          </TicketProperty>
          <details className="ticket-more-properties">
            <summary>
              {locale === "ru" ? "Дополнительно" : "More properties"}
              {rareFields.length > 0 && (
                <>
                  {" · "}
                  {t("ticket.fields")}: {rareFields.length}
                  {" · "}
                  {locale === "ru" ? "не заполнено: " : "empty: "}
                  {emptyRareFields}
                </>
              )}
            </summary>
            <div>
              <fieldset className="plain-fieldset form-stack" disabled={!can.edit}>
                <div className="form-row">
                  <div data-transition-editor="customer" tabIndex={-1}>
                    <TicketPeoplePicker
                      label={t("ticket.customer")}
                      options={options}
                      value={form.customerIds}
                      onChange={(customerIds) => edit({ customerIds })}
                      disabled={!can.edit}
                    />
                  </div>
                </div>
                <TicketPeoplePicker
                  disabled={!can.edit}
                  label={t("ticket.watchers")}
                  onChange={(watcherIds) => edit({ watcherIds })}
                  options={options}
                  value={form.watcherIds}
                />
                <div className="form-row">
                  <TicketProperty label={t("ticket.tags")} value={form.tags || "—"} editable={can.edit}>
                    <TagsInput onChange={(tags) => edit({ tags })} value={form.tags} />
                  </TicketProperty>
                </div>
              </fieldset>
              <fieldset className="plain-fieldset form-stack" disabled={!can.dates}>
                <div className="form-row">
                  <TicketProperty
                    label={t("ticket.startDate")}
                    value={dateText(form.startDate || null)}
                    editable={can.dates}
                  >
                    <Input
                      label={t("ticket.startDate")}
                      onChange={(e) => edit({ startDate: e.target.value })}
                      type="date"
                      value={form.startDate}
                    />
                  </TicketProperty>
                  <TicketProperty
                    label={t("ticket.endDate")}
                    value={dateText(form.endDate || null)}
                    editable={can.dates}
                  >
                    <Input
                      error={datesWrong ? t("ticket.datesWarning") : undefined}
                      label={t("ticket.endDate")}
                      onChange={(e) => edit({ endDate: e.target.value })}
                      type="date"
                      value={form.endDate}
                    />
                  </TicketProperty>
                </div>
                {ticket.rollup.startDate || ticket.rollup.endDate ? (
                  <p className={`ui-field__hint ${ticket.rollup.datesDiffer ? "dates-differ" : ""}`}>
                    {ticket.rollup.datesDiffer ? <Warning aria-hidden="true" size={14} /> : null}{" "}
                    {t("ticket.rollupDates", {
                      start: dateText(ticket.rollup.startDate),
                      end: dateText(ticket.rollup.endDate),
                    })}
                    {ticket.rollup.datesDiffer ? ` — ${t("ticket.datesDiffer")}` : ""}
                  </p>
                ) : null}
              </fieldset>
              <fieldset className="plain-fieldset form-stack" disabled={!can.edit}>
                <TicketProperty
                  label={t("ticket.blocked")}
                  value={form.blocked ? form.blockedReason || t("ticket.blocked") : "—"}
                  editable={can.edit}
                >
                  <label className="checkbox-inline">
                    <input
                      checked={form.blocked}
                      onChange={(e) => edit({ blocked: e.target.checked })}
                      type="checkbox"
                    />
                    {t("ticket.blocked")}
                  </label>
                  {form.blocked ? (
                    <Input
                      label={t("ticket.blockedReason")}
                      maxLength={500}
                      onChange={(e) => edit({ blockedReason: e.target.value })}
                      required
                      value={form.blockedReason}
                    />
                  ) : null}
                </TicketProperty>
                <fieldset className="plain-fieldset form-stack ticket-type-fields">
                  <legend className="ui-field__label">{t("ticket.fields")}</legend>
                  {fieldGroups.map((group) => (
                    <details key={group.id} open={!group.collapsed}>
                      <summary>
                        {group.name} · {group.fields.length} · {locale === "ru" ? "не заполнено: " : "empty: "}
                        {
                          group.fields.filter((field) => {
                            const value = form.values[field.key];
                            return value == null || value === "" || (Array.isArray(value) && !value.length);
                          }).length
                        }
                      </summary>
                      {group.fields.map((field) => (
                        <div key={field.id}>
                          <TicketProperty label={field.name} value={fieldText(field)} editable={can.edit}>
                            <ValueEditor
                              field={field}
                              onChange={(value) => edit({ values: { ...form.values, [field.key]: value } })}
                              value={form.values[field.key] ?? null}
                            />
                          </TicketProperty>
                          {rollupText(field.key) ? (
                            <p className="ui-field__hint">
                              {t("ticket.rollupEstimate", { value: rollupText(field.key) ?? "" })}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </details>
                  ))}
                  {hidden.length ? (
                    <p className="ui-field__hint">{t("ticket.hiddenFields", { fields: hidden.join(", ") })}</p>
                  ) : null}
                </fieldset>
              </fieldset>
            </div>
          </details>
          {dirty && (can.edit || can.firstTeam || can.assign || can.dates) ? (
            <div className="page-actions">
              <Button
                disabled={datesWrong || (form.blocked && !form.blockedReason.trim())}
                loading={update.isPending}
                type="submit"
              >
                {t("ticket.save")}
              </Button>
              <Button
                disabled={update.isPending}
                variant="secondary"
                onClick={() => {
                  setForm(toForm(ticket));
                  setBase(ticket);
                  setDirty(false);
                  setEditorKey((value) => value + 1);
                  update.reset();
                }}
              >
                {t("ticket.cancelEdit")}
              </Button>
            </div>
          ) : null}
        </form>
      </div>
    </Card>
  );
}

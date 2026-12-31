import { CardLayoutSettings, useCardLayout } from "./CardLayoutSettings";
import { UserPlus, Warning } from "@phosphor-icons/react";
import type { FieldValue, PersonRef, Ticket, TicketField, TicketType } from "@yourtask/contracts";
import { type ReactNode } from "react";
import { useDimensions, useFields, useGroups, useMe, usePeople, useScales, useTicketAction } from "../../api/hooks";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { dimensionOptions, ValueEditor } from "../setup/fieldValues";
import { TagsInput } from "../tags/TagsInput";
import { PriorityChoices, TicketPeopleInput, TicketProperty } from "./TicketDetailControls";
import type { OnError } from "./ticket-editor-types";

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
  const ru = locale === "ru";
  const people = usePeople();
  const fields = useFields();
  const me = useMe();
  const assignMe = useTicketAction<{ version: number }>(ticket.key, "assign-me");
  const errorText = useErrorText();
  const layout = useCardLayout(ticket.typeId, ticket.spaceId);
  const can = ticket.permissions;
  const scales = useScales();
  const dimensions = useDimensions();
  const teams = useGroups("feature-teams");
  const guilds = useGroups("guilds");
  const typeFields = type.fieldIds
    .map((id) => fields.data?.items.find((field) => field.id === id))
    .filter((field): field is TicketField => Boolean(field))
    .filter(
      ({ key }) =>
        !["feature_goal", "work_scope"].includes(key) &&
        !ticket.masked.includes(key) &&
        !Object.hasOwn(ticket.descriptionSections ?? {}, key) &&
        !Object.hasOwn(ticket.documentBindings ?? {}, key),
    );
  const teamField = typeFields.find(({ key }) => key === "team");
  const dueField = typeFields.find(({ key }) => key === "due_date");
  const extraFields = typeFields.filter((field) => field !== teamField && field !== dueField);
  const groups = (layout.data?.groups ?? []).map((group) => ({
    ...group,
    fields: group.fieldKeys.flatMap((key) => extraFields.find((field) => field.key === key) ?? []),
  }));
  const remaining = extraFields.filter((field) => !groups.some((group) => group.fieldKeys.includes(field.key)));
  const visibleGroups = [
    ...groups.filter((group) => group.fields.length),
    ...(remaining.length
      ? [
          {
            id: "other",
            name: groups.length ? (ru ? "Другие поля" : "Other fields") : t("ticket.fields"),
            fields: remaining,
          },
        ]
      : []),
  ];
  const hidden = Object.keys(ticket.values).filter(
    (key) =>
      !["coordinator", "involvedTeams", "feature_goal", "work_scope"].includes(key) &&
      !Object.hasOwn(ticket.descriptionSections ?? {}, key) &&
      !Object.hasOwn(ticket.documentBindings ?? {}, key) &&
      !typeFields.some((field) => field.key === key) &&
      !ticket.masked.includes(key),
  );
  const { assignees, owner, watchers, tester, customer } = ticket.people;
  const customers = ticket.people.customers ?? (customer ? [customer] : []);
  const reviewers = ticket.people.reviewers ?? (tester ? [tester] : []);
  const knownPeople: PersonRef[] = [
    ...assignees,
    ...watchers,
    ...(owner ? [owner] : []),
    ...customers,
    ...reviewers,
    ...(people.data?.items ?? []),
  ];
  const logins = new Map(people.data?.items.map((person) => [person.id, person.catalog?.username]));
  const options = [...new Map(knownPeople.map((person) => [person.id, person])).values()].map((person) => ({
    id: person.id,
    label: person.name,
    hint: [logins.get(person.id), person.email].filter(Boolean).join(" · "),
    inactive: person.deactivated,
  }));
  const soleAssignee = assignees.length === 1 && !assignees[0]?.deactivated ? assignees[0] : undefined;
  const fieldText = (field: TicketField) => {
    const value = ticket.values[field.key];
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

  const common = { ticket, onError };
  const peopleRow = (
    field: "assigneeIds" | "watcherIds" | "customerIds" | "reviewerIds",
    label: string,
    selected: PersonRef[],
  ) => (
    <TicketProperty
      {...common}
      label={label}
      editable={field === "assigneeIds" ? can.assign : can.edit}
      initial={selected.map((person) => person.id)}
      value={selected.map((person) => person.name).join(", ") || t("ticket.nobody")}
      patch={(ids) => ({ people: { [field]: ids } })}
    >
      {(ids, change) => <TicketPeopleInput label={label} options={options} value={ids} onChange={change} />}
    </TicketProperty>
  );
  const fieldRow = (field: TicketField) => {
    const rollup = rollupText(field.key);
    const single =
      ["list", "dimension", "person", "estimate"].includes(field.kind) &&
      !(field.kind === "dimension"
        ? dimensions.data?.items.find((item) => item.id === field.dimensionId)?.multiple
        : field.multiple) &&
      !(field.kind === "estimate" && scales.data?.items.find((item) => item.id === field.scaleId)?.kind === "numeric");
    return (
      <div key={field.id} data-field={field.key}>
        <TicketProperty<FieldValue>
          {...common}
          label={field.name}
          editable={can.edit && (field.key !== "coordinator" || can.assign) && field.key !== "involvedTeams"}
          initial={ticket.values[field.key] ?? null}
          value={fieldText(field)}
          patch={(value) => ({ values: { [field.key]: value } })}
        >
          {(value, change, choose) => <ValueEditor field={field} onChange={single ? choose : change} value={value} />}
        </TicketProperty>
        {rollup && <p className="ui-field__hint">{t("ticket.rollupEstimate", { value: rollup })}</p>}
      </div>
    );
  };
  const dateRow = (key: "startDate" | "endDate") => {
    const label = t(key === "startDate" ? "ticket.startDate" : "ticket.endDate");
    return (
      <TicketProperty
        {...common}
        label={label}
        editable={can.dates}
        initial={ticket[key] ?? ""}
        value={dateText(ticket[key])}
        patch={(value) => ({ [key]: value || null })}
        validate={(value) =>
          value &&
          (key === "startDate"
            ? ticket.endDate && ticket.endDate < value
            : ticket.startDate && value < ticket.startDate)
            ? t("ticket.datesWarning")
            : undefined
        }
      >
        {(value, change) => <Input label={label} type="date" value={value} onChange={(e) => change(e.target.value)} />}
      </TicketProperty>
    );
  };
  const reviewLabel = ru ? "Подтверждение проверки" : "Review confirmation";
  const reviewChoices = { any: ru ? "Достаточно одного" : "Any reviewer", all: ru ? "Нужны все" : "All reviewers" };
  return (
    <Card className="ticket-section ticket-properties">
      <div className="ticket-section__head">
        <h2>{t("ticket.properties")}</h2>
        {can.assign && !assignees.some((person) => person.id === me.data?.user.id) ? (
          <Button
            loading={assignMe.isPending}
            size="sm"
            onClick={() => assignMe.mutate({ version: ticket.version }, { onError: onError(ticket) })}
            variant="ghost"
          >
            <UserPlus aria-hidden="true" size={16} /> {t("ticket.assignMe")}
          </Button>
        ) : null}
      </div>
      {assignMe.isError && <Notice error={errorText(assignMe.error)} onDismiss={assignMe.reset} />}
      {fields.isError && <Notice error={errorText(fields.error)} onDismiss={() => void fields.refetch()} />}
      <div className="ticket-properties-grid">
        {statusControl}
        <TicketProperty
          {...common}
          label={t("ticket.priority")}
          value={t(`ticket.priority.${ticket.priority}` as MessageKey)}
          editable={can.edit}
          initial={ticket.priority}
          patch={(priority) => ({ priority })}
        >
          {(value, _change, choose) => <PriorityChoices value={value} choose={choose} />}
        </TicketProperty>
        {teamField && (
          <TicketProperty
            {...common}
            label={teamField.name}
            value={fieldText(teamField)}
            editable={Boolean(can.editTeam || can.firstTeam)}
            initial={String(ticket.values.team ?? "")}
            patch={(team) => ({ values: { team: team || null } })}
          >
            {(team, _change, choose) => (
              <Select label={teamField.name} value={team} onChange={(e) => choose(e.target.value)}>
                <option value="">{t("template.notSet")}</option>
                {(teams.data?.items ?? [])
                  .filter((team) => can.editTeam || can.firstTeam === "all" || can.firstTeam?.includes(team.id))
                  .map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
              </Select>
            )}
          </TicketProperty>
        )}
        <div data-transition-editor="assignees" tabIndex={-1}>
          {peopleRow("assigneeIds", t("ticket.assignees"), assignees)}
        </div>
        {owner !== undefined && (
          <TicketProperty
            {...common}
            label={t("rework.owner")}
            value={
              ticket.people.owners
                ? ticket.people.owners.map((person) => person.name).join(", ") || t("rework.ownerUnset")
                : (soleAssignee?.name ?? owner?.name ?? t("rework.ownerUnset"))
            }
            initial={owner?.id ?? ""}
            editable={!ticket.people.owners && !soleAssignee && Boolean(ticket.canSetOwner)}
            patch={(ownerId) => ({ people: { ownerId: ownerId || null } })}
          >
            {(value, _change, choose) => (
              <Select label={t("rework.owner")} value={value} onChange={(e) => choose(e.target.value)}>
                <option value="">{t("rework.ownerUnset")}</option>
                {options
                  .filter((person) => !person.inactive || person.id === value)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.label}
                    </option>
                  ))}
              </Select>
            )}
          </TicketProperty>
        )}
        <div data-transition-editor="customer" tabIndex={-1}>
          {peopleRow("customerIds", t("ticket.customer"), customers)}
        </div>
        {dueField && fieldRow(dueField)}
        <div data-transition-editor="tester" tabIndex={-1}>
          {peopleRow("reviewerIds", t("ticket.tester"), reviewers)}
          {reviewers.length > 1 && (
            <TicketProperty
              {...common}
              label={reviewLabel}
              initial={ticket.reviewPolicy ?? "any"}
              value={reviewChoices[ticket.reviewPolicy ?? "any"]}
              editable={can.edit}
              patch={(reviewPolicy) => ({ reviewPolicy })}
            >
              {(value, _change, choose) => (
                <Select
                  label={reviewLabel}
                  value={value}
                  onChange={(e) => choose(e.target.value as "any" | "all")}
                  hint={
                    ru
                      ? "Учитываются комментарии проверяющих в текущем статусе."
                      : "Counts review comments in the current status."
                  }
                >
                  <option value="any">{reviewChoices.any}</option>
                  <option value="all">{reviewChoices.all}</option>
                </Select>
              )}
            </TicketProperty>
          )}
        </div>
        {dateRow("startDate")}
        {dateRow("endDate")}
        {(ticket.rollup.startDate || ticket.rollup.endDate) && (
          <p className={`ui-field__hint ticket-field-wide ${ticket.rollup.datesDiffer ? "dates-differ" : ""}`}>
            {ticket.rollup.datesDiffer ? <Warning aria-hidden="true" size={14} /> : null}{" "}
            {t("ticket.rollupDates", {
              start: dateText(ticket.rollup.startDate),
              end: dateText(ticket.rollup.endDate),
            })}
            {ticket.rollup.datesDiffer ? ` — ${t("ticket.datesDiffer")}` : ""}
          </p>
        )}
        {peopleRow("watcherIds", t("ticket.watchers"), watchers)}
        <TicketProperty
          {...common}
          label={t("ticket.tags")}
          value={ticket.tags.join(", ") || "—"}
          initial={ticket.tags.join(", ")}
          editable={can.edit}
          patch={(text) => ({
            tags: text
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean),
          })}
        >
          {(value, change) => <TagsInput value={value} onChange={change} />}
        </TicketProperty>
        <TicketProperty
          {...common}
          label={t("ticket.blocked")}
          value={ticket.blocked ? ticket.blockedReason || t("ticket.blocked") : "—"}
          initial={{ blocked: ticket.blocked, reason: ticket.blockedReason ?? "" }}
          editable={can.edit}
          patch={({ blocked, reason }) => ({ blocked, blockedReason: blocked ? reason.trim() : null })}
          validate={({ blocked, reason }) => (blocked && !reason.trim() ? t("ticket.blockedReason") : undefined)}
        >
          {(value, change) => (
            <>
              <label className="checkbox-inline">
                <input
                  checked={value.blocked}
                  type="checkbox"
                  onChange={(e) => change({ ...value, blocked: e.target.checked })}
                />
                {t("ticket.blocked")}
              </label>
              {value.blocked && (
                <Input
                  label={t("ticket.blockedReason")}
                  maxLength={500}
                  onChange={(e) => change({ ...value, reason: e.target.value })}
                  required
                  value={value.reason}
                />
              )}
            </>
          )}
        </TicketProperty>
      </div>
      {visibleGroups.map((group) => (
        <section className="ticket-field-group" key={group.id}>
          <h3>
            {group.name}
            <small>
              {group.fields.length} · {ru ? "не заполнено " : "empty "}
              {
                group.fields.filter(({ key }) => {
                  const value = ticket.values[key];
                  return value == null || value === "" || (Array.isArray(value) && !value.length);
                }).length
              }
            </small>
          </h3>
          <div className="ticket-properties-grid">{group.fields.map(fieldRow)}</div>
        </section>
      ))}
      {hidden.length ? (
        <p className="ui-field__hint">{t("ticket.hiddenFields", { fields: hidden.join(", ") })}</p>
      ) : null}
      {extraFields.length > 0 && (
        <CardLayoutSettings typeId={ticket.typeId} spaceId={ticket.spaceId} fields={extraFields} />
      )}
    </Card>
  );
}

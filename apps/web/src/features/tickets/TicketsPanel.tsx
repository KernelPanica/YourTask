import { usePackageSelection } from "../consolidation/package-selection";
import { PackageSelectionBar } from "../consolidation/PackageSelectionBar";
import { TicketResultTable } from "./TicketResultTable";
import { BulkActions } from "./BulkActions";
import { boardSelectionQuery } from "../boards/selection-query";
import "./tickets-list.css";
import { CreateTicketDescription, DESCRIPTION_LIMIT } from "./CreateTicketDescription";
import { CreateRecordForm, OptionPicker } from "@yourworkspace/ui";
import { TicketTypeSelect } from "./TicketTypeSelect";
import { ParentSuggestions, useParentSuggestions } from "./ParentSuggestions";
import { MechanicHint } from "../onboarding/MechanicHint";
import { LockSimple, Plus, Prohibit, Target, Tray } from "@phosphor-icons/react";
import { useState, type FormEvent, type MouseEvent } from "react";
import { QuickEditTicket } from "./TicketCellEditor";
import { ShareTicket } from "./ShareTicket";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { Space, TicketSummary, TicketType } from "@yourtask/contracts";
import { useVocabulary, useCreateTicket, useMe, useScheme, useTicketTypes, useTickets } from "../../api/hooks";
import { useAbsencePeople } from "../../api/absence";
import { Badge, Button, Card, Dialog, Input } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { TypeMark } from "../setup/shared";
import { AbsenceFields, type AbsenceDraft } from "./AbsenceFields";

/** Тикеты пространства (YT-06): компактный композер, создание по шаблону, список. */
export function TicketsPanel({ space }: { space: Space }) {
  const { t, locale } = useI18n();
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const canCreate = space.rights.includes("create");
  const [archived, setArchived] = useState(false);
  const [sort, setSort] = useState<"number" | "flow" | "coverage">("number");
  // Поиск из адреса: ссылка «parentTrace(AOS-199)» со следа родителя открывает список бывших детей.
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const tableView = params.get("ticketView") === "table";
  const tickets = useTickets(space.id, archived ? "only" : "exclude", tableView ? "tql" : sort, query);
  const types = useTicketTypes();
  const vocabulary = useVocabulary();
  const selectionKey = JSON.stringify([space.id, query, archived]);
  const packageQuery = (() => {
    try {
      return boardSelectionQuery(
        `space = ${JSON.stringify(space.id)} and archived = ${archived ? "true" : "false"}`,
        query,
        vocabulary.data?.customFields.map((field) => field.key) ?? [],
      );
    } catch {
      return undefined;
    }
  })();
  const packageSelection = usePackageSelection(selectionKey, packageQuery);
  const currentPicked = new Set(
    packageSelection.all
      ? (tickets.data?.items ?? [])
          .filter((ticket) => packageSelection.selected(ticket.key))
          .map((ticket) => ticket.key)
      : packageSelection.keys,
  );
  const pick = (key: string, enabled: boolean) => {
    if (packageSelection.selected(key) !== enabled) packageSelection.toggle(key);
  };
  const typeById = new Map((types.data?.items ?? []).map((type) => [type.id, type]));

  return (
    <section aria-labelledby="tickets-title" className="tickets-panel">
      <div className="tickets-panel__head">
        <h2 id="tickets-title">{t("tickets.title")}</h2>
        <label className="tickets-panel__sort" hidden={tableView}>
          <span className="ui-field__hint">{t("tickets.sort")}</span>
          <select
            className="ui-select"
            onChange={(e) => setSort(e.target.value as "number" | "flow" | "coverage")}
            value={sort}
          >
            <option value="number">{t("tickets.sortNewest")}</option>
            <option value="flow">{t("tickets.sortFlow")}</option>
            <option value="coverage">{t("tickets.sortCoverage")}</option>
          </select>
        </label>
        <label className="checkbox-inline">
          <input checked={archived} onChange={(e) => setArchived(e.target.checked)} type="checkbox" />
          {t("tickets.showArchived")}
        </label>
        {canCreate ? (
          <Button aria-haspopup="dialog" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" size={18} />
            {t("tickets.create")}
          </Button>
        ) : null}
      </div>
      <form
        className="tickets-panel__search"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const value = String(new FormData(event.currentTarget).get("q") ?? "").trim();
          const next = new URLSearchParams(params);
          if (value) next.set("q", value);
          else next.delete("q");
          setParams(next, { replace: true });
        }}
        role="search"
      >
        <Input defaultValue={query} hint={t("tickets.searchHint")} key={query} label={t("tickets.search")} name="q" />
      </form>
      {canCreate && creating ? (
        <CreateTicketDialog
          onClose={() => setCreating(false)}
          onCreated={(key) => {
            setCreatedKey(key);
            setCreating(false);
          }}
          space={space}
          types={types.data?.items ?? []}
        />
      ) : null}
      {createdKey ? (
        <p className="ticket-create__success" role="status">
          {t("tickets.createdOnSpace", { key: createdKey })}{" "}
          <Link className="link-action" to={`/tickets/${createdKey}`}>
            {t("board.openTicket")}
          </Link>
        </p>
      ) : null}
      {space.rights.includes("bulk") ? (
        <PackageSelectionBar
          selection={packageSelection}
          pageKeys={(tickets.data?.items ?? []).filter((ticket) => !ticket.titleOnly).map((ticket) => ticket.key)}
          queryAvailable={packageQuery !== undefined}
        />
      ) : null}
      <BulkActions
        keys={packageSelection.keys}
        query={packageQuery}
        selectionOverride={packageSelection.selection}
        onClear={packageSelection.clear}
      />
      <div className="page-actions">
        <Button
          type="button"
          variant="secondary"
          aria-pressed={tableView}
          onClick={() => {
            const next = new URLSearchParams(params);
            next.set("ticketView", tableView ? "list" : "table");
            setParams(next, { replace: true });
          }}
        >
          {locale === "ru" ? (tableView ? "Список" : "Таблица") : tableView ? "List" : "Table"}
        </Button>
      </div>
      {tableView && tickets.data?.items.length ? (
        <TicketResultTable
          items={tickets.data.items.map((item) => ({ ...item, spaceId: space.id }))}
          query={query}
          selected={currentPicked}
          onToggle={space.rights.includes("bulk") ? (key) => pick(key, !currentPicked.has(key)) : undefined}
        />
      ) : null}

      {tickets.isPending ? <Loading /> : null}
      {tickets.isError ? <ErrorState error={tickets.error} onRetry={() => void tickets.refetch()} /> : null}
      {tickets.data?.items.length === 0 ? (
        <Card className="empty-state">
          <Tray aria-hidden="true" size={32} />
          <p>{t("tickets.empty")}</p>
        </Card>
      ) : null}
      {!tableView && tickets.data?.items.length ? (
        <>
          <div className="studio-ticket-list-head" aria-hidden="true">
            <span>{locale === "ru" ? "Карточка" : "Card"}</span>
            <span>{locale === "ru" ? "Название" : "Title"}</span>
            <span>{locale === "ru" ? "Статус" : "Status"}</span>
            <span>{locale === "ru" ? "Исполнитель" : "Assignee"}</span>
            <span>{locale === "ru" ? "Обновлено" : "Updated"}</span>
          </div>
          <ul className="ticket-list studio-ticket-list">
            {tickets.data.items.map((ticket) => (
              <TicketCard
                key={ticket.id}
                selected={currentPicked.has(ticket.key)}
                onSelect={
                  space.rights.includes("bulk") && !ticket.titleOnly
                    ? (enabled) => pick(ticket.key, enabled)
                    : undefined
                }
                showNumbers={sort === "flow"}
                space={space}
                ticket={ticket}
                type={typeById.get(ticket.typeId)}
              />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

const INTERACTIVE = "a, button, input, select, textarea, label, [role=dialog], .ui-dialog__backdrop";

/** Карточка в списке открывается кликом по любой свободной части (R-3.3); с клавиатуры — по ссылке в названии. */
function TicketCard({
  ticket,
  type,
  space,
  showNumbers,
  selected,
  onSelect,
}: {
  selected?: boolean;
  onSelect?: ((selected: boolean) => void) | undefined;
  showNumbers: boolean;
  ticket: TicketSummary;
  type: TicketType | undefined;
  space: Space;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const scheme = useScheme(ticket.typeId, space.id);
  const status = scheme.data?.statuses.find((item) => item.id === ticket.statusId);
  const open = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest(INTERACTIVE)) return;
    navigate(`/tickets/${ticket.key}`, { state: { ticketList: location } });
  };
  return (
    <li>
      <article className="ui-card ticket-card" onClick={open}>
        <div className="ticket-card__top">
          {onSelect && (
            <input
              type="checkbox"
              aria-label={`${locale === "ru" ? "Выбрать" : "Select"} ${ticket.key}`}
              checked={selected ?? false}
              onChange={(event) => onSelect(event.target.checked)}
            />
          )}

          {type ? <TypeMark color={type.color} icon={type.icon} iconColor={type.iconColor} size={16} /> : null}
          <span className="ticket-key">{ticket.key}</span>
          {!ticket.titleOnly && (
            <>
              <ShareTicket ticketKey={ticket.key} />
              <QuickEditTicket ticketKey={ticket.key} permissions={ticket.permissions} />
            </>
          )}
          {showNumbers && ticket.numbers.length ? (
            <span className="flow-number" title={t("flow.hint")}>
              {t("flow.number", { number: ticket.numbers.join(" · ") })}
            </span>
          ) : null}

          {ticket.blocked ? (
            <Badge variant="danger">
              <Prohibit aria-hidden="true" size={12} /> {t("tickets.blockedBadge")}
            </Badge>
          ) : null}
          {ticket.archived ? <Badge variant="warning">{t("tickets.archivedBadge")}</Badge> : null}
          {ticket.titleOnly ? (
            <Badge>
              <LockSimple aria-hidden="true" size={12} /> {t("relations.titleOnly")}
            </Badge>
          ) : null}
          {ticket.coverage ? (
            <Badge variant="info" title={t("tickets.coverage")}>
              <Target aria-hidden="true" size={12} /> {t("relations.coverage", { count: ticket.coverage })}
            </Badge>
          ) : null}
          {ticket.progress ? <span className="ui-field__hint">{ticket.progress.percent}%</span> : null}
        </div>
        <Link className="ticket-card__title" state={{ ticketList: location }} to={`/tickets/${ticket.key}`}>
          {ticket.title}
        </Link>
        <span className="studio-ticket-status" data-category={status?.category}>
          {status?.name ?? "—"}
        </span>
        <span className="studio-ticket-assignees">
          {!ticket.titleOnly
            ? ticket.assignees.length
              ? ticket.assignees.map((person) => (
                  <span className="studio-ticket-person" key={person.id}>
                    <span className="studio-ticket-avatar" aria-hidden="true">
                      {person.name
                        .trim()
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((part) => Array.from(part)[0])
                        .join("")}
                    </span>
                    {person.name}
                  </span>
                ))
              : t("tickets.unassigned")
            : "—"}
        </span>
        <time className="studio-ticket-updated" dateTime={ticket.titleOnly ? undefined : ticket.updatedAt}>
          {ticket.titleOnly
            ? "—"
            : new Date(ticket.updatedAt).toLocaleDateString(locale, { day: "numeric", month: "short" })}
        </time>
      </article>
    </li>
  );
}

function CreateTicketDialog({
  space,
  types,
  onClose,
  onCreated,
}: {
  space: Space;
  types: TicketType[];
  onClose(): void;
  onCreated(key: string): void;
}) {
  const { t } = useI18n();
  const create = useCreateTicket();
  const errorText = useErrorText();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [typeId, setTypeId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const type = types.find((item) => item.id === typeId) ?? types.find((item) => item.key === "task") ?? types[0];
  const templates = type?.templates ?? [];
  const isAbsence = type?.key.toLowerCase() === "absence";
  const initialScheme = useScheme(type?.id ?? "", space.id);
  const me = useMe();
  const absencePeople = useAbsencePeople(isAbsence);
  const [absence, setAbsence] = useState<AbsenceDraft>({
    personId: "",
    startDate: "",
    endDate: "",
    reason: "",
  });
  const suggestions = useParentSuggestions(
    { spaceId: space.id, typeId: type?.id ?? "", title: title.trim(), ...(templateId ? { templateId } : {}) },
    !isAbsence && !create.isPending,
  );
  const absenceDraft = { ...absence, personId: absence.personId || me.data?.user.id || "" };
  const absenceReady =
    absenceDraft.personId &&
    absence.startDate &&
    absence.endDate &&
    absence.endDate >= absence.startDate &&
    !absencePeople.isPending &&
    !absencePeople.isError;

  function close() {
    if (!create.isPending) onClose();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      !type ||
      create.isPending ||
      (isAbsence ? !absenceReady : !title.trim() || description.length > DESCRIPTION_LIMIT)
    )
      return;
    create.mutate(
      isAbsence
        ? {
            spaceId: space.id,
            typeId: type.id,
            title: type.name,
            startDate: absence.startDate,
            endDate: absence.endDate,
            people: { assigneeIds: [absenceDraft.personId] },
            values: { absence_reason: absence.reason },
          }
        : {
            spaceId: space.id,
            typeId: type.id,
            title: title.trim(),
            ...(description.trim() ? { description } : {}),
            ...(templateId ? { templateId } : {}),
            ...(suggestions.parentKey ? { parentKey: suggestions.parentKey } : {}),
          },
      { onSuccess: (ticket) => onCreated(ticket.key) },
    );
  }

  return (
    <Dialog className="ticket-create-dialog" onClose={close} open title={t("tickets.create")}>
      <CreateRecordForm
        label={t("tickets.create")}
        className="ticket-create-form"
        onSubmit={submit}
        pending={create.isPending}
        {...(isAbsence
          ? {}
          : {
              titleField: {
                label: t("tickets.quickTitle"),
                value: title,
                onChange: setTitle,
                required: true,
                maxLength: 500,
                autoFocus: true,
              },
            })}
        actions={
          <div className="dialog-actions">
            <Button disabled={create.isPending} onClick={close} type="button" variant="secondary">
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!type || (isAbsence ? !absenceReady : !title.trim() || description.length > DESCRIPTION_LIMIT)}
              loading={create.isPending}
              type="submit"
            >
              {t("tickets.create")}
            </Button>
          </div>
        }
      >
        <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
        <fieldset className="form-stack ticket-create-form" disabled={create.isPending}>
          <div className="yws-create-record-selectors">
            <TicketTypeSelect
              label={t("tickets.type")}
              types={types}
              value={type?.id ?? ""}
              onChange={(id) => {
                setTypeId(id);
                setTemplateId("");
              }}
            />
            {!isAbsence && initialScheme.data?.statuses[0] ? (
              <div className="ticket-create-status">
                <span className="ui-field__label">{t("ticket.status")}</span>
                <span>{initialScheme.data.statuses[0].name}</span>
              </div>
            ) : null}
            {!isAbsence && templates.length ? (
              <OptionPicker
                label={t("tickets.template")}
                value={templateId}
                onChange={setTemplateId}
                options={[
                  { value: "", label: t("tickets.noTemplate") },
                  ...templates.map((template) => ({ value: template.id, label: template.name })),
                ]}
              />
            ) : null}
          </div>
          {!isAbsence ? <CreateTicketDescription value={description} onChange={setDescription} /> : null}
          <ParentSuggestions suggestions={suggestions} />
          {isAbsence ? (
            <>
              {absencePeople.isPending ? <Loading /> : null}
              {absencePeople.isError ? (
                <ErrorState error={absencePeople.error} onRetry={() => void absencePeople.refetch()} />
              ) : null}
              <AbsenceFields
                value={absenceDraft}
                people={absencePeople.data?.items ?? []}
                onChange={(change) => setAbsence({ ...absenceDraft, ...change })}
              />
            </>
          ) : null}
        </fieldset>
        <p className="ticket-create-space">{space.name}</p>
        <MechanicHint compact id="create" />
      </CreateRecordForm>
    </Dialog>
  );
}

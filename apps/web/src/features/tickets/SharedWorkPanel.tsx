import { CreateRecordForm } from "@yourworkspace/ui";
import { TicketTypeSelect } from "./TicketTypeSelect";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { RelationList } from "./RelationList";
import type { SharedWorkView, Ticket, TicketType } from "@yourtask/contracts";
import { useGroups, usePeople, useTicketTypes } from "../../api/hooks";
import { useConfigureSharedWork, useCreateSharedParts, useSharedWork } from "../../api/shared-work";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { Badge, Button, Card, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import "./shared-work.css";

export function SharedWorkPanel({ ticket, type }: { ticket: Ticket; type: TicketType }) {
  const { t } = useI18n();
  const [settingUp, setSettingUp] = useState(false);
  const configured =
    type.key === "build" ||
    Boolean(ticket.values.coordinator) ||
    (Array.isArray(ticket.values.involvedTeams) && ticket.values.involvedTeams.length > 0) ||
    ticket.relations.children.length > 0;
  if (!configured && !settingUp) {
    if (!ticket.permissions.edit || !ticket.permissions.assign) return null;
    return (
      <div className="shared-work__setup">
        <Button variant="ghost" onClick={() => setSettingUp(true)}>
          {t("sharedWork.setup")}
        </Button>
      </div>
    );
  }
  return <LoadedSharedWork ticket={ticket} />;
}

function LoadedSharedWork({ ticket }: { ticket: Ticket }) {
  const shared = useSharedWork(ticket.key);
  const refetch = shared.refetch;
  useEffect(() => {
    void refetch();
  }, [ticket.version, refetch]);
  if (shared.isPending) return <Loading />;
  if (shared.isError) return <ErrorState error={shared.error} onRetry={() => void shared.refetch()} />;
  return <SharedWorkViewPanel view={shared.data} />;
}

function SharedWorkViewPanel({ view }: { view: SharedWorkView }) {
  const { t, locale } = useI18n();
  const location = useLocation();
  const ru = locale === "ru";
  const explicit = view.explicitlyShared ?? view.manualTeamIds.length > 0;
  const title = explicit ? t("sharedWork.title") : ru ? "Участие команд" : "Team participation";
  const [configuring, setConfiguring] = useState(false);
  const [creating, setCreating] = useState(false);
  const done = view.parts.filter(({ ticket }) => Boolean(ticket.outcome)).length;
  return (
    <Card className="shared-work" aria-label={title}>
      <div className="shared-work__header">
        <h2>{title}</h2>
        <div className="button-row">
          {view.canConfigure ? (
            <Button variant="ghost" onClick={() => setConfiguring(!configuring)} aria-expanded={configuring}>
              {t("sharedWork.configure")}
            </Button>
          ) : null}
          {view.canCreateParts ? (
            <Button variant="secondary" onClick={() => setCreating(!creating)} aria-expanded={creating}>
              {t("sharedWork.createParts")}
            </Button>
          ) : null}
        </div>
      </div>
      {!explicit && (
        <p className="ui-field__hint">
          {ru
            ? "Владелец задаётся отдельно. Команды дочерних карточек не назначают владельца и не делают задачу общей автоматически."
            : "Ownership is set separately. Child teams do not assign an owner or make this a shared task automatically."}
        </p>
      )}
      <dl className="shared-work__facts">
        <div>
          <dt>{t("sharedWork.coordinator")}</dt>
          <dd>{view.coordinator?.name ?? "—"}</dd>
        </div>
        <div>
          <dt>{t("sharedWork.involvedTeams")}</dt>
          <dd>
            {view.involvedTeams.length
              ? view.involvedTeams.map((team) => <Badge key={team.id}>{team.name}</Badge>)
              : "—"}
          </dd>
        </div>
        <div>
          <dt>{ru ? "Заданные команды" : "Explicit teams"}</dt>
          <dd>
            {view.manualTeamIds
              .map((id) => view.involvedTeams.find((team) => team.id === id)?.name)
              .filter(Boolean)
              .join(", ") || "—"}
          </dd>
        </div>
        <div>
          <dt>{ru ? "Команды дочерних карточек" : "Teams inferred from children"}</dt>
          <dd>{view.computedTeams?.map((team) => team.name).join(", ") || "—"}</dd>
        </div>
      </dl>
      {configuring ? <ConfigureShared view={view} close={() => setConfiguring(false)} /> : null}
      {creating ? <CreateParts view={view} close={() => setCreating(false)} /> : null}
      {view.parts.length ? (
        <section className="shared-work__parts" aria-label={t("sharedWork.parts")}>
          <div className="shared-work__header">
            <h3>{t("sharedWork.parts")}</h3>
            <strong>{t("sharedWork.progress", { done, total: view.parts.length })}</strong>
          </div>
          <RelationList
            items={view.parts}
            label={t("sharedWork.parts")}
            searchText={({ ticket, team }) => [ticket.key, ticket.title, team?.name].join(" ")}
            render={({ ticket, team, statusName }) => (
              <li key={ticket.id}>
                <span className="shared-work__team">{team?.name ?? t("sharedWork.noTeam")}</span>
                <Link className="link-action" to={`/tickets/${ticket.key}`} state={location.state}>
                  {ticket.key} · {ticket.title}
                </Link>
                <Badge variant={ticket.outcome ? "success" : "neutral"}>{statusName}</Badge>
              </li>
            )}
          />
        </section>
      ) : (
        <p className="ui-field__hint">{t("sharedWork.noParts")}</p>
      )}
      {!view.canConfigure && !view.canCreateParts ? (
        <p className="ui-field__hint">{t("sharedWork.teamRights")}</p>
      ) : null}
    </Card>
  );
}

function ConfigureShared({ view, close }: { view: SharedWorkView; close(): void }) {
  const { t } = useI18n();
  const groups = useGroups("feature-teams");
  const people = usePeople();
  const save = useConfigureSharedWork(view.ticket.key);
  const errorText = useErrorText();
  const [coordinatorId, setCoordinatorId] = useState(view.coordinator?.id ?? "");
  const [teamIds, setTeamIds] = useState(view.manualTeamIds);
  const [version] = useState(view.ticket.version);
  const teams = groups.data?.items ?? [];
  const knownIds = new Set(teams.map(({ id }) => id));
  const teamOptions = [...teams, ...view.involvedTeams.filter(({ id }) => !knownIds.has(id))].map(({ id, name }) => ({
    id,
    label: name,
  }));
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({ version, coordinatorId: coordinatorId || null, teamIds }, { onSuccess: close });
  }
  return (
    <form className="shared-work__form" onSubmit={submit} aria-label={t("sharedWork.configure")}>
      <Select
        label={t("sharedWork.coordinator")}
        value={coordinatorId}
        onChange={(event) => setCoordinatorId(event.target.value)}
      >
        <option value="">—</option>
        {view.coordinator && !people.data?.items.some(({ id }) => id === view.coordinator?.id) ? (
          <option value={view.coordinator.id}>{view.coordinator.name}</option>
        ) : null}
        {people.data?.items
          .filter(({ deactivated }) => !deactivated)
          .map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
      </Select>
      {groups.isPending || people.isPending ? <Loading /> : null}
      {groups.isError ? <ErrorState error={groups.error} onRetry={() => void groups.refetch()} /> : null}
      {people.isError ? <ErrorState error={people.error} onRetry={() => void people.refetch()} /> : null}
      <CheckboxPicker label={t("sharedWork.manualTeams")} options={teamOptions} value={teamIds} onChange={setTeamIds} />
      <p className="ui-field__hint">{t("sharedWork.manualHint")}</p>
      <Notice error={save.isError ? errorText(save.error) : null} onDismiss={() => save.reset()} />
      <div className="button-row">
        <Button variant="secondary" type="button" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button loading={save.isPending} type="submit">
          {t("common.save")}
        </Button>
      </div>
    </form>
  );
}

function CreateParts({ view, close }: { view: SharedWorkView; close(): void }) {
  const { t } = useI18n();
  const teams = useGroups("feature-teams");
  const types = useTicketTypes();
  const create = useCreateSharedParts(view.ticket.key);
  const errorText = useErrorText();
  const alreadyCreated = new Set(view.parts.flatMap(({ team }) => (team ? [team.id] : [])));
  const available = (teams.data?.items ?? []).filter(({ id }) => !alreadyCreated.has(id));
  const [selected, setSelected] = useState(() =>
    view.involvedTeams.filter(({ id }) => !alreadyCreated.has(id)).map(({ id }) => id),
  );
  const [typeId, setTypeId] = useState("");
  const [version] = useState(view.ticket.version);
  const defaultType = types.data?.items.find(({ key }) => key === "task")?.id ?? types.data?.items[0]?.id ?? "";
  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate({ version, teamIds: selected, typeId: typeId || defaultType }, { onSuccess: close });
  }
  return (
    <CreateRecordForm
      className="shared-work__form"
      label={t("sharedWork.createParts")}
      onSubmit={submit}
      pending={create.isPending}
      actions={
        <div className="button-row">
          <Button variant="secondary" type="button" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            loading={create.isPending}
            disabled={!selected.length || !(typeId || defaultType) || teams.isPending || types.isPending}
            type="submit"
          >
            {t("sharedWork.createSelected", { count: selected.length })}
          </Button>
        </div>
      }
    >
      {teams.isPending || types.isPending ? <Loading /> : null}
      {teams.isError ? <ErrorState error={teams.error} onRetry={() => void teams.refetch()} /> : null}
      {types.isError ? <ErrorState error={types.error} onRetry={() => void types.refetch()} /> : null}
      <CheckboxPicker
        label={t("sharedWork.partsTeams")}
        options={available.map(({ id, name }) => ({ id, label: name }))}
        value={selected}
        onChange={setSelected}
      />
      {!available.length && !teams.isPending ? (
        <p className="ui-field__hint">{t("sharedWork.allPartsCreated")}</p>
      ) : null}
      <TicketTypeSelect
        label={t("sharedWork.partType")}
        value={typeId || defaultType}
        onChange={setTypeId}
        types={types.data?.items ?? []}
      />
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
    </CreateRecordForm>
  );
}

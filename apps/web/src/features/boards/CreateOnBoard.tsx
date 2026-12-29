import {
  CANCELLED_OUTCOME,
  zoneKeyResolver,
  type BoardZone,
  UNMAPPED_ZONE,
  type BoardColumn,
  type BoardCreateTicketInput,
  type Space,
} from "@yourtask/contracts";
import { Button, CreateRecordForm, Dialog, Disclosure, OptionPicker, useRecordSubmission } from "@yourworkspace/ui";
import { useEffect, useState } from "react";
import { useCreateOnBoard } from "../../api/boards";
import { useGroups, useScheme, useTicketTypes } from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import { MechanicHint } from "../onboarding/MechanicHint";
import { CreateTicketDescription, DESCRIPTION_LIMIT } from "../tickets/CreateTicketDescription";
import { ParentSuggestions, useParentSuggestions } from "../tickets/ParentSuggestions";
import { TicketTypeSelect } from "../tickets/TicketTypeSelect";

import type { NoticeState } from "./board-screen-types";
import type { CreationTarget } from "./lanes";

function TeamPicker({
  label,
  ids,
  value,
  onChange,
}: {
  label: string;
  ids: string[] | undefined;
  value: string;
  onChange: (value: string) => void;
}) {
  const teams = useGroups("feature-teams");
  if (teams.isPending) return <Loading />;
  if (teams.isError) return <ErrorState error={teams.error} onRetry={() => void teams.refetch()} />;
  return (
    <OptionPicker
      label={label}
      value={value}
      onChange={onChange}
      options={[
        { value: "", label: "—" },
        ...teams.data.items.filter((t) => !ids || ids.includes(t.id)).map((t) => ({ value: t.id, label: t.name })),
      ]}
    />
  );
}

/** «Создать» на доске: тип и название; явная ФТ из дорожки имеет приоритет над фильтром. */
export function CreateOnBoard({
  target,
  boardId,
  zones = [],
  column,
  columns,
  ownerSpaceId,
  spaces,
  onDone,
  onClose,
}: {
  target: CreationTarget | undefined;
  boardId: string;
  zones?: BoardZone[];
  column: BoardColumn;
  columns: BoardColumn[];
  ownerSpaceId: string | null;
  spaces: readonly Space[];
  onDone(notice: NoticeState): void;
  onClose(): void;
}) {
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const types = useTicketTypes();
  const create = useCreateOnBoard(boardId);
  const [typeId, setTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [useInitialStatus, setUseInitialStatus] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [pickedTeam, setPickedTeam] = useState("");
  const lane = target?.lane;
  const allowedTeams = spaces.find((s) => s.id === (ownerSpaceId || spaceId))?.creationTeamIds;
  const shared = lane?.mode === "shared";
  const teamId =
    lane?.mode === "team"
      ? lane.value
      : shared
        ? null
        : allowedTeams?.length === 1
          ? allowedTeams[0]
          : allowedTeams?.includes(pickedTeam)
            ? pickedTeam
            : null;
  const chooseTeam = shared || (lane?.mode !== "team" && (allowedTeams?.length ?? 0) > 1);
  const blockedTeam =
    allowedTeams && (shared || (lane?.mode === "team" && (!teamId || !allowedTeams.includes(teamId))));
  const spaceBoard = Boolean(ownerSpaceId);
  const chosenType =
    typeId || types.data?.items.find((type) => type.key === "task")?.id || types.data?.items[0]?.id || "";
  useEffect(() => {
    if (!spaceBoard && !spaceId && spaces.length === 1) setSpaceId(spaces[0]!.id);
  }, [spaceBoard, spaceId, spaces.length, spaces[0]?.id]);
  const scheme = useScheme(chosenType, ownerSpaceId || spaceId || null);
  const keyOf = zoneKeyResolver(zones);
  const statuses = (scheme.data?.statuses ?? []).filter((status) =>
    column.statuses.includes(keyOf(status.id, status.name, chosenType)),
  );
  const [statusId, setStatusId] = useState("");
  const [outcome, setOutcome] = useState("");
  const absence = chosenType === "type-absence";
  const fallbackStatus = absence && !statuses.length ? scheme.data?.statuses[0] : undefined;
  const destination =
    (fallbackStatus &&
      columns.find(
        (c) => c.id !== UNMAPPED_ZONE && c.statuses.includes(keyOf(fallbackStatus.id, fallbackStatus.name, chosenType)),
      )?.name) ||
    t("board.unmapped");
  const initialPlacement = Boolean(fallbackStatus && useInitialStatus);
  const selectedStatus = statuses.find((status) => status.id === statusId) ?? statuses[0];
  const selectedOutcome = selectedStatus?.outcomes.includes(outcome) ? outcome : "";
  const suggestions = useParentSuggestions(
    {
      spaceId: ownerSpaceId || spaceId,
      typeId: chosenType,
      title: title.trim(),
      ...(templateId ? { templateId } : {}),
    },
    !create.isPending && lane?.mode !== "parent",
  );
  const availableOutcomes = (selectedStatus?.outcomes ?? []).filter((key) => key !== CANCELLED_OUTCOME);
  const ready = Boolean(
    !scheme.isFetching &&
      !blockedTeam &&
      (!chooseTeam || (shared ? pickedTeam : teamId)) &&
      !(absence && (lane || allowedTeams)) &&
      (absence || (title.trim() && description.length <= DESCRIPTION_LIMIT)) &&
      (!absence || (startDate && endDate && startDate <= endDate)) &&
      chosenType &&
      (selectedStatus || initialPlacement) &&
      (spaceBoard || spaces.some((space) => space.id === spaceId)) &&
      (selectedStatus?.category !== "done" || selectedOutcome),
  );
  const parentKey = lane?.mode === "parent" ? lane.value : suggestions.parentKey;
  const draft: BoardCreateTicketInput = {
    ...(teamId && !absence ? { teamId } : {}),
    ...(lane ? { lane: shared ? { ...lane, value: pickedTeam } : lane } : {}),
    typeId: chosenType,
    title:
      title.trim() || (absence ? (types.data?.items.find((type) => type.id === chosenType)?.name ?? "Absence") : ""),
    ...(!absence && description.trim() ? { description } : {}),
    ...(absence ? { startDate, endDate } : {}),
    ...(parentKey ? { parentKey } : {}),
    ...(!initialPlacement ? { zoneId: column.zoneId, statusId: selectedStatus?.id ?? "" } : {}),
    ...(selectedOutcome ? { outcome: selectedOutcome } : {}),
    ...(templateId ? { templateId } : {}),
    ...(spaceBoard ? {} : { spaceId }),
  };
  const submission = useRecordSubmission({
    draft,
    validate: () => (ready ? null : t("error.validation_failed")),
    create: (input) => create.mutateAsync(input),
    errorMessage: errorText,
    onSuccess: ({ ticket, onBoard }) => {
      setTitle("");
      onClose();
      onDone(
        onBoard
          ? { tone: "success", text: t("board.created", { key: ticket.key }), link: `/tickets/${ticket.key}` }
          : {
              tone: "info",
              text: t("board.createdOff", { key: ticket.key }),
              link: `/tickets/${ticket.key}`,
            },
      );
    },
  });
  function close() {
    if (!submission.pending) onClose();
  }

  return (
    <Dialog
      className="board-create-dialog"
      closeLabel={t("board.close")}
      open
      onClose={close}
      title={t("board.createIn", { zone: target ? `${column.name} · ${target.label}` : column.name })}
    >
      <CreateRecordForm
        label={t("board.createSubmit")}
        className="board-create"
        onSubmit={(event) => void submission.submit(event)}
        pending={submission.pending}
        error={submission.error}
        titleField={{
          label: t("board.createTitle"),
          value: title,
          onChange: setTitle,
          required: !absence,
          maxLength: 500,
          autoFocus: true,
        }}
        actions={
          <div className="dialog-actions">
            <Button disabled={submission.pending} onClick={close} type="button" variant="secondary">
              {t("common.cancel")}
            </Button>
            <Button disabled={!ready || submission.status === "success"} loading={submission.pending} type="submit">
              {t("board.createSubmit")}
            </Button>
          </div>
        }
      >
        {submission.completionError && submission.result ? (
          <p role="alert">
            {t("board.created", { key: submission.result.ticket.key })} {errorText(submission.completionError)}
          </p>
        ) : null}

        <div className="board-create__actions">
          <TicketTypeSelect
            label={t("board.createType")}
            types={types.data?.items ?? []}
            value={chosenType}
            onChange={(id) => {
              setTypeId(id);
              setUseInitialStatus(false);
              setTemplateId("");
              setStatusId("");
              setOutcome("");
            }}
          />
          {spaceBoard ? null : (
            <OptionPicker
              label={t("board.createSpace")}
              value={spaceId}
              onChange={(value) => {
                setSpaceId(value);
                setPickedTeam("");
                setUseInitialStatus(false);
                setStatusId("");
                setOutcome("");
              }}
              options={[{ value: "", label: "—" }, ...spaces.map((space) => ({ value: space.id, label: space.name }))]}
            />
          )}
          {chooseTeam && !blockedTeam && (
            <TeamPicker
              label={
                shared
                  ? locale === "ru"
                    ? "Участвующая команда"
                    : "Participating team"
                  : locale === "ru"
                    ? "Ваша фичекоманда"
                    : "Your feature team"
              }
              ids={allowedTeams}
              value={pickedTeam}
              onChange={setPickedTeam}
            />
          )}
          {statuses.length > 1 ? (
            <OptionPicker
              label={t("ticket.status")}
              value={selectedStatus?.id ?? ""}
              onChange={(value) => {
                setStatusId(value);
                setOutcome("");
              }}
              options={statuses.map((status) => ({ value: status.id, label: status.name }))}
            />
          ) : null}
          {selectedStatus?.category === "done" ? (
            <OptionPicker
              label={t("ticket.outcome")}
              value={selectedOutcome}
              onChange={setOutcome}
              options={[
                { value: "", label: "—" },
                ...availableOutcomes.map((key) => ({
                  value: key,
                  label:
                    types.data?.items.find((type) => type.id === chosenType)?.outcomes.find((item) => item.key === key)
                      ?.label ?? key,
                })),
              ]}
            />
          ) : null}
        </div>
        {blockedTeam ? (
          <p className="ui-field__hint">
            {locale === "ru"
              ? "Создавать карточки можно только в своих фичекомандах."
              : "You can only create cards for the teams you manage."}
          </p>
        ) : null}
        {absence && (lane || allowedTeams) ? (
          <p className="ui-field__hint">
            {locale === "ru"
              ? "Для отсутствия выберите вид без дорожек и пространство с правом создавать без ФТ."
              : "For an absence, turn off lanes and choose a space that allows creation without a team."}
          </p>
        ) : null}
        {absence ? (
          <div className="board-create__actions board-create__dates">
            <Input
              label={t("absence.start")}
              type="date"
              required
              value={startDate}
              max={endDate || undefined}
              onChange={(event) => setStartDate(event.target.value)}
            />
            <Input
              label={t("absence.end")}
              type="date"
              required
              value={endDate}
              min={startDate || undefined}
              onChange={(event) => setEndDate(event.target.value)}
            />
          </div>
        ) : null}
        {scheme.isPending ? <Loading /> : null}
        {scheme.isError ? <ErrorState error={scheme.error} onRetry={() => void scheme.refetch()} /> : null}
        {scheme.data && !statuses.length && !fallbackStatus ? (
          <p className="ui-field__hint">{t("board.createNoStatus")}</p>
        ) : null}
        {fallbackStatus ? (
          <label className="board-create__placement">
            <input
              type="checkbox"
              checked={useInitialStatus}
              onChange={(event) => setUseInitialStatus(event.target.checked)}
            />{" "}
            <span>
              {locale === "ru"
                ? `Создать в начальном статусе «${fallbackStatus.name}» в колонке «${destination}» вместо «${column.name}».`
                : `Create in the initial status “${fallbackStatus.name}” in “${destination}” instead of “${column.name}”.`}
            </span>
          </label>
        ) : null}
        {!absence ? (
          <CreateTicketDescription value={description} onChange={setDescription} disabled={submission.pending} />
        ) : null}
        {lane?.mode !== "parent" && <ParentSuggestions suggestions={suggestions} />}
        <Disclosure className="board-create__details" label={locale === "ru" ? "Подробности" : "Details"}>
          <OptionPicker
            label={t("tickets.template")}
            value={templateId}
            onChange={setTemplateId}
            options={[
              { value: "", label: t("tickets.noTemplate") },
              ...(types.data?.items.find((type) => type.id === chosenType)?.templates ?? []).map((template) => ({
                value: template.id,
                label: template.name,
              })),
            ]}
          />
        </Disclosure>
        <MechanicHint compact id="create" />
      </CreateRecordForm>
    </Dialog>
  );
}

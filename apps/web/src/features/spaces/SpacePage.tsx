import { AbsenceBatchPanel } from "../tickets/AbsenceBatchPanel";
import { SpaceDeletionInventory } from "./SpaceDeletionInventory";
import { SpaceAutomations } from "./SpaceAutomations";
import { DownloadSimple } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import type { Space } from "@yourtask/contracts";
import { useBoards } from "../../api/boards";
import { useRenameSpace, useSpace, useTicketTypes } from "../../api/hooks";
import { Button, Card, Input } from "../../components/ui";
import { Notice, useErrorText, useCanAdministerSpace } from "../directory/shared";
import { useI18n } from "../../i18n";
import { ErrorState, Loading } from "../../app/states";
import { SpaceTemplatePanel } from "./SpaceTemplatePanel";
import { TicketsPanel } from "../tickets/TicketsPanel";
import { SpaceAgingSettings } from "./SpaceAgingSettings";
import { MilestonesPanel } from "./MilestonesPanel";
import { Grants } from "../access/AccessPage";
import { PinnedLinks } from "./PinnedLinks";

export function SpacePage() {
  const { slug = "" } = useParams();
  const [params] = useSearchParams();
  const requestedTab = params.get("tab") ?? (params.has("q") ? "tickets" : "overview");
  const tab = ["overview", "boards", "tickets", "milestones", "links", "settings"].includes(requestedTab)
    ? requestedTab
    : "overview";
  const space = useSpace(slug);
  const isSuperadmin = useCanAdministerSpace(space.data);

  return (
    <section className="page">
      {space.isPending ? <Loading /> : null}
      {space.isError ? <ErrorState error={space.error} onRetry={() => void space.refetch()} /> : null}
      {space.data ? (
        <>
          {tab === "overview" ? <SpaceOverview space={space.data} /> : null}
          {tab === "boards" ? <SpaceBoards space={space.data} /> : null}
          {tab === "tickets" ? (
            <>
              <AbsenceBatchPanel
                key={space.data.id}
                spaceId={space.data.id}
                canBatch={
                  space.data.rights.includes("create") ||
                  (space.data.rights.includes("edit") && space.data.rights.includes("dates"))
                }
              />
              <TicketsPanel space={space.data} />
            </>
          ) : null}
          {tab === "milestones" ? <MilestonesPanel spaceId={space.data.id} /> : null}
          {tab === "links" ? (
            <PinnedLinks
              canEdit={space.data.rights.includes("boards_space") || isSuperadmin}
              id={space.data.id}
              kind="space"
            />
          ) : null}
          {tab === "settings" ? (
            <section className="space-settings-page">
              <RenameSpace space={space.data} />
              {isSuperadmin || (space.data.rights.includes("grant") && space.data.rights.includes("manage_roles")) ? (
                <SpaceDeletionInventory spaceId={space.data.id} />
              ) : null}
              <SpaceSettings space={space.data} />
              {isSuperadmin || space.data.rights.includes("grant") || space.data.canDelegate ? (
                <Grants key={space.data.id} spaceId={space.data.id} />
              ) : null}
              {isSuperadmin || space.data.rights.includes("configure") ? (
                <SpaceAgingSettings space={space.data} />
              ) : null}
              {isSuperadmin || space.data.rights.includes("configure") ? (
                <SpaceSchemes spaceId={space.data.id} />
              ) : null}
              {isSuperadmin || space.data.rights.includes("configure") ? (
                <SpaceAutomations spaceId={space.data.id} />
              ) : null}
              <SpaceTemplatePanel spaceId={space.data.id} canManageTemplate={isSuperadmin} />
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function SpaceSchemes({ spaceId }: { spaceId: string }) {
  const { t } = useI18n();
  const types = useTicketTypes();
  return (
    <Card className="space-settings">
      <h2>{t("spaces.statusSchemes")}</h2>
      {types.isPending ? <Loading /> : null}
      {types.isError ? <ErrorState error={types.error} onRetry={() => void types.refetch()} /> : null}
      <div className="button-row space-schemes__links">
        {types.data?.items.map((type) => (
          <Link
            className="link-action"
            key={type.id}
            to={`/types/${type.id}/scheme?space=${encodeURIComponent(spaceId)}`}
          >
            {type.name}
          </Link>
        ))}
      </div>
    </Card>
  );
}

function SpaceOverview({ space }: { space: Space }) {
  const { locale } = useI18n(),
    boards = useBoards();
  if (boards.isPending) return <Loading />;
  if (boards.isError) return <ErrorState error={boards.error} onRetry={() => void boards.refetch()} />;
  const primary = boards.data.items.find((board) => board.owner.kind === "space" && board.owner.spaceId === space.id);
  if (primary) return <Navigate replace to={`/boards/${primary.id}`} />;
  return (
    <Card>
      <p>{locale === "ru" ? "В пространстве пока нет рабочей доски." : "This space has no work board yet."}</p>
      <div className="page-actions">
        <Link to={`/boards?mode=spaces&space=${encodeURIComponent(space.id)}`}>
          {locale === "ru" ? "Открыть каталог и создать доску" : "Open catalog and create a board"}
        </Link>
        <Link to={`/spaces/${encodeURIComponent(space.slug)}?tab=tickets`}>
          {locale === "ru" ? "Карточки пространства" : "Space tickets"}
        </Link>
        <Link to={`/spaces/${encodeURIComponent(space.slug)}?tab=settings`}>
          {locale === "ru" ? "Настройки пространства" : "Space settings"}
        </Link>
      </div>
    </Card>
  );
}

function SpaceBoards({ space }: { space: Space }) {
  return <Navigate replace to={`/boards?mode=spaces&space=${encodeURIComponent(space.id)}`} />;
}

function RenameSpace({ space }: { space: Space }) {
  const { t } = useI18n();
  const rename = useRenameSpace();
  const errorText = useErrorText();
  const [name, setName] = useState(space.name);
  const admin = useCanAdministerSpace(space);
  if (!admin && !space.rights.includes("configure")) return null;
  return (
    <>
      <Notice error={rename.isError ? errorText(rename.error) : null} onDismiss={() => rename.reset()} />
      <form
        className="inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) rename.mutate({ id: space.id, body: { name: name.trim() } });
        }}
      >
        <Input
          label={t("common.name")}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          required
          value={name}
        />
        <Button loading={rename.isPending} type="submit" variant="secondary">
          {t("spaces.rename")}
        </Button>
      </form>
    </>
  );
}

/** Ограничители подчинения и конвертер оценок пространства (R-2.7, R-2.26; YT-04). */
function SpaceSettings({ space }: { space: Space }) {
  const { t } = useI18n();
  const update = useRenameSpace();
  const errorText = useErrorText();
  const isSuperadmin = useCanAdministerSpace(space);
  // Локальное состояние: переключатель отзывается сразу, при ошибке возвращается назад.
  const [enforced, setEnforced] = useState(space.enforceSubordination);
  useEffect(() => setEnforced(space.enforceSubordination), [space.enforceSubordination]);
  return (
    <Card className="space-settings">
      <Notice error={update.isError ? errorText(update.error) : null} onDismiss={() => update.reset()} />
      <label className="checkbox-inline">
        <input
          checked={enforced}
          disabled={!isSuperadmin && !space.rights.includes("configure")}
          onChange={(e) => {
            const next = e.target.checked;
            setEnforced(next);
            update.mutate(
              { id: space.id, body: { enforceSubordination: next } },
              { onError: () => setEnforced(space.enforceSubordination) },
            );
          }}
          type="checkbox"
        />
        {t("spaces.subordination")}
      </label>
      <p className="ui-field__hint">{t("spaces.subordinationHint")}</p>
      <div className="button-row space-settings__actions">
        <Link className="ui-button ui-button--secondary" to={`/estimates?space=${space.id}`}>
          {t("spaces.converterLink")}
        </Link>
        {space.rights.includes("export") ? (
          <a
            className="ui-button ui-button--secondary"
            download
            href={`/api/v1/spaces/${encodeURIComponent(space.id)}/export`}
          >
            <DownloadSimple aria-hidden="true" size={16} />
            <span>{t("spaces.exportData")}</span>
          </a>
        ) : null}
      </div>
    </Card>
  );
}

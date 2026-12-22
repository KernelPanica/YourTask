import { SpaceAutomations } from "./SpaceAutomations";
import { DownloadSimple, Kanban, ListBullets, TreeStructure } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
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
          {tab === "tickets" ? <TicketsPanel space={space.data} /> : null}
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
  const { t } = useI18n();
  return (
    <div className="space-overview">
      <div className="space-overview__actions">
        <Link className="ui-card space-overview__action" to={`/spaces/${encodeURIComponent(space.slug)}?tab=boards`}>
          <Kanban aria-hidden="true" size={22} />
          <strong>{t("spaceNav.boards")}</strong>
          <span>{t("spaces.overviewBoards")}</span>
        </Link>
        <Link className="ui-card space-overview__action" to={`/spaces/${encodeURIComponent(space.slug)}?tab=tickets`}>
          <ListBullets aria-hidden="true" size={22} />
          <strong>{t("spaceNav.tickets")}</strong>
          <span>{t("spaces.overviewTickets")}</span>
        </Link>
        <Link className="ui-card space-overview__action" to={`/spaces/${encodeURIComponent(space.slug)}/tree`}>
          <TreeStructure aria-hidden="true" size={22} />
          <strong>{t("spaceNav.tree")}</strong>
          <span>{t("spaces.overviewTree")}</span>
        </Link>
      </div>
    </div>
  );
}

function SpaceBoards({ space }: { space: Space }) {
  const { t } = useI18n();
  const boards = useBoards();
  if (boards.isPending) return <Loading />;
  if (boards.isError) return <ErrorState error={boards.error} onRetry={() => void boards.refetch()} />;
  const items = boards.data.items.filter((board) => board.owner.kind === "space" && board.owner.spaceId === space.id);
  return (
    <section aria-labelledby="space-boards-title" className="space-boards">
      <header className="page-heading">
        <h2 id="space-boards-title">{t("spaceNav.boards")}</h2>
        <Link className="nav-link" to="/boards">
          {t("spaces.allBoards")}
        </Link>
      </header>
      {items.length ? (
        <ul className="space-boards__list">
          {items.map((board) => (
            <li key={board.id}>
              <Link className="ui-card space-boards__card" to={`/boards/${board.id}`}>
                <Kanban aria-hidden="true" size={20} />
                <strong>{board.name}</strong>
                <code>{board.query}</code>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="empty-state">
          <Kanban aria-hidden="true" size={30} />
          <p>{t("boards.noSpaceBoards")}</p>
        </Card>
      )}
    </section>
  );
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

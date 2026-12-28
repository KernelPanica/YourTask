import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { BOARD_LANES, type BoardLanes } from "@yourtask/contracts";
import { useBoards, useCreateBoard } from "../../api/boards";
import { useMe, useSpaces } from "../../api/hooks";
import { useGroups } from "../../api/hooks";
import { useBoardTemplates, useInstantiateBoardTemplate } from "../../api/templates";
import { ErrorState, Loading } from "../../app/states";
import { Button, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, useErrorText } from "../directory/shared";
import { BoardQueryPresets, spaceBoardFilter } from "./BoardQueryPresets";
import { NavigationSettings } from "../navigation/NavigationSettings";
import { navigationBoards, selectedBoards, useNavigationPreferences } from "../navigation/preferences";
import "./board-directory.css";
import { groupBoards } from "./board-groups";

/** Все доски зрителя: личные (с «Мои задачи») и доски пространств; новая доска — фильтр TQL и раскладка. */
export function BoardsPage({ compactStart = false }: { compactStart?: boolean }) {
  const { t, locale } = useI18n(),
    ru = locale === "ru";
  const boards = useBoards(),
    me = useMe(),
    spaces = useSpaces(),
    teams = useGroups("feature-teams");
  const [prefs, update] = useNavigationPreferences(me.data?.user.id ?? "anonymous");
  const [params, setParams] = useSearchParams();
  const mode = params.get("mode") === "flat" ? "flat" : params.get("mode") === "spaces" ? "spaces" : prefs.mode;
  const slice = ["favorites", "recent"].includes(params.get("slice") ?? "") ? params.get("slice")! : "available";
  const scope = params.get("space") ?? "";
  const items = navigationBoards(
    (boards.data?.items ?? []).filter(
      (board) => !scope || (board.owner.kind === "space" && board.owner.spaceId === scope),
    ),
    prefs.order,
  );
  const visible =
    slice === "favorites"
      ? navigationBoards(selectedBoards(items, prefs.favorites), prefs.order)
      : slice === "recent"
        ? selectedBoards(items, prefs.recent)
        : items;
  const grouped = groupBoards(visible, locale);
  const emptySpaces =
    slice === "available" && !compactStart
      ? (spaces.data?.items ?? []).filter(
          (space) =>
            (!scope || space.id === scope) &&
            !items.some((board) => board.owner.kind === "space" && board.owner.spaceId === space.id),
        )
      : [];
  const setView = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    if (key === "mode") update({ mode: value as typeof mode });
  };
  const ownTeams =
    teams.data?.items
      .filter(
        (team) =>
          (team.members ?? []).some((person) => person.id === me.data?.user.id) ||
          ("pm" in team && team.pm?.id === me.data?.user.id),
      )
      .map((team) => team.name) ?? [];
  const renderBoard = (board: (typeof items)[number]) => {
    const favorite = prefs.favorites.includes(board.id),
      hidden = prefs.hidden.includes(board.id);
    const label = board.kind === "mine" ? t("boards.mine") : board.name;
    return (
      <li key={board.id} data-directory-board={board.id} className="board-directory__item">
        <div>
          <Link to={`/boards/${board.id}`}>{label}</Link>
          <span className="ui-field__hint">
            {board.owner.kind === "space" ? board.owner.spaceName : ru ? "Личная доска" : "Personal board"}
          </span>
        </div>
        {!compactStart && (
          <div className="board-directory__actions">
            <Button
              type="button"
              variant="ghost"
              aria-pressed={favorite}
              aria-label={`${favorite ? (ru ? "Убрать из избранного" : "Remove favorite") : ru ? "В избранное" : "Favorite"}: ${label}`}
              onClick={() =>
                update({
                  favorites: favorite
                    ? prefs.favorites.filter((id) => id !== board.id)
                    : [...prefs.favorites, board.id],
                })
              }
            >
              {favorite ? "★" : "☆"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={hidden}
              aria-label={`${hidden ? (ru ? "Показать в меню" : "Show in sidebar") : ru ? "Скрыть из меню" : "Hide from sidebar"}: ${label}`}
              onClick={() =>
                update({ hidden: hidden ? prefs.hidden.filter((id) => id !== board.id) : [...prefs.hidden, board.id] })
              }
            >
              {hidden ? (ru ? "Показать" : "Show") : ru ? "Скрыть" : "Hide"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label={`${ru ? "Выше в меню" : "Move up in sidebar"}: ${label}`}
              disabled={items[0]?.id === board.id}
              onClick={() => {
                const ids = items.map((item) => item.id),
                  index = ids.indexOf(board.id);
                [ids[index - 1], ids[index]] = [ids[index]!, ids[index - 1]!];
                update({ order: ids });
              }}
            >
              ↑
            </Button>
          </div>
        )}
      </li>
    );
  };
  return (
    <section className="page board-directory">
      <PageHeader
        description={compactStart ? (me.data?.user.name ?? "") : t("boards.lead")}
        title={compactStart ? (ru ? "Начать работу" : "Start working") : t("boards.title")}
      />
      {compactStart && (
        <div className="board-directory__start">
          <p>
            {ru ? "Фичекоманды" : "Feature teams"}:{" "}
            {ownTeams.join(", ") ||
              (teams.isError
                ? ru
                  ? "Не удалось загрузить"
                  : "Could not load"
                : ru
                  ? "Пока не назначены"
                  : "Not assigned yet")}
          </p>
          <Link className="link-action" to="/help">
            {ru ? "Инструкция" : "Guide"}
          </Link>
        </div>
      )}
      <div className="form-row">
        <Select
          label={ru ? "Режим каталога" : "Catalog mode"}
          value={mode}
          onChange={(event) => setView("mode", event.target.value)}
        >
          <option value="spaces">{ru ? "По пространствам" : "By space"}</option>
          <option value="flat">{ru ? "Все доски" : "All boards"}</option>
        </Select>
        <Select
          label={ru ? "Показывать" : "Show"}
          value={slice}
          onChange={(event) => setView("slice", event.target.value)}
        >
          <option value="available">{ru ? "Доступные мне" : "Available to me"}</option>
          <option value="favorites">{ru ? "Избранное" : "Favorites"}</option>
          <option value="recent">{ru ? "Недавние" : "Recent"}</option>
        </Select>
      </div>
      {boards.isPending && <Loading />}
      {boards.isError && <ErrorState error={boards.error} onRetry={() => void boards.refetch()} />}
      {!boards.isPending && !boards.isError && !visible.length && (
        <p>
          {ru
            ? "Нет досок в этом срезе. Выберите «Доступные мне»."
            : "No boards in this slice. Choose Available to me."}
        </p>
      )}
      {mode === "flat" ? (
        <ul className="board-directory__list">{visible.map(renderBoard)}</ul>
      ) : (
        <div className="board-directory__groups">
          {grouped.personal.length > 0 && (
            <section>
              <h2>{t("boards.personal")}</h2>
              <ul className="board-directory__list">
                {navigationBoards(grouped.personal, prefs.order).map(renderBoard)}
              </ul>
            </section>
          )}
          {grouped.spaces.map((group) => (
            <section key={group.id} aria-label={group.name} data-directory-space={group.id}>
              <header>
                <h2>{group.name}</h2>
                {!compactStart && (
                  <Link
                    to={`/spaces/${encodeURIComponent(group.boards[0]!.owner.kind === "space" ? group.boards[0]!.owner.spaceSlug : "")}?tab=settings`}
                  >
                    {ru ? "Настройки пространства" : "Space settings"}
                  </Link>
                )}
              </header>
              <ul className="board-directory__list">{navigationBoards(group.boards, prefs.order).map(renderBoard)}</ul>
            </section>
          ))}
          {emptySpaces.map((space) => (
            <section key={space.id} aria-label={space.name} data-directory-space={space.id}>
              <header>
                <h2>{space.name}</h2>
                <Link to={`/spaces/${encodeURIComponent(space.slug)}?tab=settings`}>
                  {ru ? "Настройки пространства" : "Space settings"}
                </Link>
              </header>
              <p>{t("boards.noSpaceBoards")}</p>
              {space.rights.includes("boards_space") && (
                <Link
                  className="link-action"
                  to={`/boards?mode=spaces&space=${encodeURIComponent(space.id)}#create-board`}
                >
                  {t("boards.new")}
                </Link>
              )}
            </section>
          ))}
        </div>
      )}
      {compactStart ? (
        <Link className="link-action" to="/boards?mode=spaces">
          {ru ? "Открыть каталог досок" : "Open board catalog"}
        </Link>
      ) : (
        <>
          <details className="board-directory__preferences">
            <summary>{ru ? "Личная навигация" : "Personal navigation"}</summary>
            <NavigationSettings />
          </details>
          <Link className="link-action" to="/spaces">
            {ru ? "Управление пространствами" : "Manage spaces"}
          </Link>
        </>
      )}
      {!compactStart && me.data ? <BoardCreationForms key={scope || "all"} /> : null}
    </section>
  );
}

function BoardCreationForms() {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const errorText = useErrorText();
  const navigate = useNavigate();
  const spaces = useSpaces();
  const create = useCreateBoard();
  const [templateSpaceId, setTemplateSpaceId] = useState("");
  const templateList = useBoardTemplates(templateSpaceId || undefined, { enabled: true });
  const [templateOwnerSpaceId, setTemplateOwnerSpaceId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [parameterId, setParameterId] = useState("");
  const selectedTemplate = templateList.data?.items.find((item) => item.id === templateId);
  const groups = useGroups(selectedTemplate?.parameterKind === "guild" ? "guilds" : "feature-teams");
  const instantiate = useInstantiateBoardTemplate();
  const [name, setName] = useState("");
  const [customQuery, setQuery] = useState<string | null>(null);
  const [creationParams] = useSearchParams();
  const [spaceId, setSpaceId] = useState(creationParams.get("space") ?? "");
  const owner = spaces.data?.items.find((item) => item.id === spaceId);
  const query = customQuery ?? (spaceId ? spaceBoardFilter(owner?.slug) : "assignee = me()");
  const [lanes, setLanes] = useState<BoardLanes>("none");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate(
      { name, query, spaceId: spaceId || null, lanes },
      { onSuccess: (board) => navigate(`/boards/${board.id}`) },
    );
  };
  return (
    <>
      <form id="create-board" className="board-settings__form" onSubmit={submit}>
        <h2>{t("boards.new")}</h2>
        <Input label={t("board.name")} onChange={(event) => setName(event.target.value)} required value={name} />
        <Select label={t("boards.owner")} onChange={(event) => setSpaceId(event.target.value)} value={spaceId}>
          <option value="">{t("boards.ownerMe")}</option>
          {(spaces.data?.items ?? [])
            .filter((space) => space.rights.includes("boards_space"))
            .map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
        </Select>
        <Input
          error={create.isError ? errorText(create.error) : undefined}
          hint={
            !spaceId
              ? ru
                ? "По умолчанию — задачи, где вы исполнитель. Другой непустой фильтр расширяет выборку в пределах ваших прав; пустое поле сохраняет личный контекст."
                : "By default, only tasks assigned to you. A different nonempty filter expands the selection within your permissions; a blank field keeps the personal context."
              : t(query.trim() ? "boards.queryExample" : "boards.allVisible")
          }
          label={t("board.query")}
          onChange={(event) => setQuery(event.target.value)}
          value={query}
        />
        <BoardQueryPresets currentQuery={query} ownerSpaceId={spaceId || undefined} onApply={setQuery} />
        <Select
          hint={lanes === "involvedTeams" ? t("board.lanes.involvedTeamsHint") : undefined}
          label={t("board.lanes")}
          onChange={(event) => setLanes(event.target.value as BoardLanes)}
          value={lanes}
        >
          {BOARD_LANES.map((mode) => (
            <option key={mode} value={mode}>
              {t(`board.lanes.${mode}` as MessageKey)}
            </option>
          ))}
        </Select>
        <div className="board-settings__actions">
          <Button loading={create.isPending} type="submit">
            {t("boards.createSubmit")}
          </Button>
        </div>
      </form>
      <form
        className="board-template-create"
        onSubmit={(event) => {
          event.preventDefault();
          if (!selectedTemplate) return;
          instantiate.mutate(
            {
              id: selectedTemplate.id,
              name: templateName.trim(),
              spaceId: templateOwnerSpaceId || null,
              requestId: crypto.randomUUID(),
              version: selectedTemplate.version,
              ...(selectedTemplate.parameterKind ? { parameterId } : {}),
            },
            { onSuccess: (board) => navigate(`/boards/${board.id}`) },
          );
        }}
      >
        <h2>{t("templates.createBoard")}</h2>
        <Select
          label={t("boards.templateSourceSpace")}
          onChange={(event) => {
            setTemplateSpaceId(event.target.value);
            setTemplateId("");
            setParameterId("");
          }}
          value={templateSpaceId}
        >
          <option value="">{t("boards.allTemplateSpaces")}</option>
          {(spaces.data?.items ?? []).map((space) => (
            <option key={space.id} value={space.id}>
              {space.name}
            </option>
          ))}
        </Select>
        <Select
          label={t("boards.owner")}
          onChange={(event) => setTemplateOwnerSpaceId(event.target.value)}
          value={templateOwnerSpaceId}
        >
          <option value="">{t("boards.ownerMe")}</option>
          {(spaces.data?.items ?? [])
            .filter((space) => space.rights.includes("boards_space"))
            .map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
        </Select>
        <Select
          label={t("templates.choose")}
          onChange={(event) => {
            setTemplateId(event.target.value);
            setParameterId("");
          }}
          value={templateId}
        >
          <option value="">{t("common.none")}</option>
          {(templateList.data?.items ?? []).map((template) => (
            <option key={template.id} value={template.id}>
              {template.name} · v{template.version}
            </option>
          ))}
        </Select>
        <Input
          label={t("common.name")}
          maxLength={200}
          onChange={(event) => setTemplateName(event.target.value)}
          required
          value={templateName}
        />
        {selectedTemplate?.parameterKind ? (
          <Select
            label={t(selectedTemplate.parameterKind === "team" ? "templates.team" : "templates.guild")}
            onChange={(event) => setParameterId(event.target.value)}
            value={parameterId}
          >
            <option value="">{t("common.none")}</option>
            {(groups.data?.items ?? []).map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </Select>
        ) : null}
        <Notice
          error={instantiate.isError ? errorText(instantiate.error) : null}
          onDismiss={() => instantiate.reset()}
        />
        <Button
          disabled={!selectedTemplate || Boolean(selectedTemplate.parameterKind && !parameterId)}
          loading={instantiate.isPending}
          type="submit"
        >
          {t("templates.instantiateBoard")}
        </Button>
      </form>
    </>
  );
}

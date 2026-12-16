import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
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
import { groupBoards } from "./board-groups";

/** Все доски зрителя: личные (с «Мои задачи») и доски пространств; новая доска — фильтр TQL и раскладка. */
export function BoardsPage() {
  const { t, locale } = useI18n();
  const boards = useBoards();
  const me = useMe();
  const items = boards.data?.items ?? [];
  const grouped = groupBoards(items, locale);
  const label = (item: (typeof items)[number]) => (item.kind === "mine" ? t("boards.mine") : item.name);

  return (
    <section className="page">
      <PageHeader description={t("boards.lead")} title={t("boards.title")} />
      {boards.isPending ? <Loading /> : null}
      {boards.isError ? <ErrorState error={boards.error} /> : null}
      <div className="boards-list">
        <section>
          <h2>{t("boards.personal")}</h2>
          <ul>
            {grouped.personal.map((item) => (
              <li key={item.id}>
                <Link to={`/boards/${item.id}`}>{label(item)}</Link>
                <code>{item.query}</code>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>{t("boards.spaceBoards")}</h2>
          {grouped.spaces.length ? null : <p className="board-hint">{t("boards.noSpaceBoards")}</p>}
          {grouped.spaces.map((group) => (
            <section aria-labelledby={`board-space-${group.id}`} className="boards-list__space" key={group.id}>
              <h3 id={`board-space-${group.id}`}>{group.name}</h3>
              <ul>
                {group.boards.map((item) => (
                  <li key={item.id}>
                    <Link to={`/boards/${item.id}`}>{item.name}</Link>
                    <code>{item.query}</code>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      </div>
      {me.data && me.data.lens?.kind !== "person" ? <BoardCreationForms /> : null}
    </section>
  );
}

function BoardCreationForms() {
  const { t } = useI18n();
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
  const [spaceId, setSpaceId] = useState("");
  const owner = spaces.data?.items.find((item) => item.id === spaceId);
  const query = customQuery ?? spaceBoardFilter(owner?.slug);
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
      <form className="board-settings__form" onSubmit={submit}>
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
          hint={t(query.trim() ? "boards.queryExample" : "boards.allVisible")}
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

import { DeletedSpaces } from "./DeletedSpaces";
import { StudioIcon } from "../../components/StudioIcon";
import "./studio-spaces.css";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useBoards } from "../../api/boards";
import { groupBoards } from "../boards/board-groups";
import { useCreateSpace, useSpaces } from "../../api/hooks";
import { useInstantiateSpaceTemplate, useSpaceTemplates } from "../../api/templates";
import { Notice, PageHeader, useErrorText, useCanAdministerTask } from "../directory/shared";
import { Badge, Button, Card, Dialog, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ErrorState, Loading } from "../../app/states";
import "./spaces-create.css";

export function SpacesPage() {
  const { t, locale } = useI18n();
  const boards = useBoards();
  const boardNames = new Map(
    groupBoards(boards.data?.items ?? [], locale).spaces.map(({ id, boards }) => [
      id,
      boards.map((board) => board.name).join(", "),
    ]),
  );
  const spaces = useSpaces();
  const create = useCreateSpace();
  const navigate = useNavigate();
  const errorText = useErrorText();
  const isSuperadmin = useCanAdministerTask();
  const instantiate = useInstantiateSpaceTemplate();
  const [choosing, setChoosing] = useState(false);
  const [mode, setMode] = useState<"blank" | "template" | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [name, setName] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const templateSelect = useRef<HTMLSelectElement>(null);
  const restoreAddFocus = useRef(false);
  const fromTemplate = mode === "template";
  const templates = useSpaceTemplates(isSuperadmin && fromTemplate);
  const request = fromTemplate ? instantiate : create;

  useEffect(() => {
    if (choosing) choices.current?.querySelector("button")?.focus();
    else if (restoreAddFocus.current) {
      restoreAddFocus.current = false;
      addButton.current?.focus();
    }
  }, [choosing]);

  function openForm(next: "blank" | "template") {
    create.reset();
    instantiate.reset();
    setName("");
    setTemplateId("");
    setMode(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || request.isPending) return;
    const onSuccess = (space: { slug: string }) => navigate(`/spaces/${encodeURIComponent(space.slug)}`);
    if (mode === "blank") create.mutate({ name: trimmed }, { onSuccess });
    if (mode === "template" && templates.data?.items.some((item) => item.id === templateId)) {
      instantiate.mutate({ id: templateId, name: trimmed, requestId: crypto.randomUUID() }, { onSuccess });
    }
  }

  return (
    <section className="page studio-spaces">
      <PageHeader title={t("spaces.title")} />
      <nav aria-label={t("spaces.groupDirectory")} className="space-group-directory">
        <Link to="/teams">{t("shell.teams")}</Link>
        <Link to="/guilds">{t("shell.guilds")}</Link>
      </nav>
      {spaces.isPending ? <Loading /> : null}
      {spaces.isError ? <ErrorState error={spaces.error} onRetry={() => void spaces.refetch()} /> : null}
      {spaces.data?.items.length === 0 && !isSuperadmin ? (
        <Card className="empty-state">
          <StudioIcon name="SquaresFour" size={32} />
          <h2>{t("spaces.none.title")}</h2>
          <p>{t("spaces.none.text")}</p>
        </Card>
      ) : null}
      {spaces.data?.items.length || isSuperadmin ? (
        <ul className="space-grid">
          {(spaces.data?.items ?? []).map((space) => (
            <li key={space.id}>
              <Link className="ui-card space-card" to={`/spaces/${encodeURIComponent(space.slug)}`}>
                <StudioIcon name="FolderOpen" size={26} />
                <strong>{space.name}</strong>
                <span className="studio-spaces__slug" title={boardNames.get(space.id) || space.slug}>
                  {boardNames.get(space.id) || space.slug}
                </span>
                <StudioIcon name="CaretRight" className="studio-spaces__open" size={18} />
                {space.role === "owner" ? <Badge>{t(`spaces.role.${space.role}`)}</Badge> : null}
              </Link>
            </li>
          ))}
          {isSuperadmin ? (
            <li>
              {choosing ? (
                <div
                  aria-label={t("spaces.add")}
                  className="space-card space-create-card space-create-card--choices"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation();
                    restoreAddFocus.current = true;
                    setChoosing(false);
                  }}
                  ref={choices}
                  role="group"
                >
                  <Button onClick={() => openForm("blank")} type="button" variant="secondary">
                    {t("spaces.createBlank")}
                  </Button>
                  <Button onClick={() => openForm("template")} type="button" variant="secondary">
                    {t("spaces.createFromTemplate")}
                  </Button>
                </div>
              ) : (
                <button
                  aria-label={t("spaces.add")}
                  className="space-card space-create-card space-create-card--trigger"
                  onClick={() => setChoosing(true)}
                  ref={addButton}
                  title={t("spaces.add")}
                  type="button"
                >
                  <StudioIcon name="Plus" size={26} />
                </button>
              )}
            </li>
          ) : null}
        </ul>
      ) : null}
      <DeletedSpaces />
      {isSuperadmin && mode ? (
        <Dialog
          initialFocus={fromTemplate ? templateSelect : nameInput}
          onClose={() => {
            if (!request.isPending) setMode(null);
          }}
          open
          title={t(fromTemplate ? "templates.createFromSpace" : "spaces.add")}
        >
          <form className="form-stack" onSubmit={submit}>
            {fromTemplate ? (
              <>
                <Select
                  label={t("templates.choose")}
                  onChange={(event) => setTemplateId(event.target.value)}
                  ref={templateSelect}
                  required
                  value={templateId}
                >
                  <option value="">{t("common.none")}</option>
                  {(templates.data?.items ?? []).map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name} · v{template.version}
                    </option>
                  ))}
                </Select>
                {templates.isPending ? <p role="status">{t("common.loading")}</p> : null}
                {templates.isError ? (
                  <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
                ) : null}
                {templates.data?.items.length === 0 ? (
                  <p className="ui-field__hint">{t("types.templatesEmpty")}</p>
                ) : null}
              </>
            ) : null}
            <Input
              label={t("common.name")}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              ref={nameInput}
              required
              value={name}
            />
            <Button disabled={!name.trim() || (fromTemplate && !templateId)} loading={request.isPending} type="submit">
              {t("spaces.add")}
            </Button>
            <Notice error={request.isError ? errorText(request.error) : null} onDismiss={() => request.reset()} />
          </form>
        </Dialog>
      ) : null}
    </section>
  );
}

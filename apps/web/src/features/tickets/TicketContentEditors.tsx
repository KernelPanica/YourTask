import { DescriptionSections } from "./DescriptionSections";
import { Trash } from "@phosphor-icons/react";
import { type ChecklistItem, type Ticket, type WorkflowStatus } from "@yourtask/contracts";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api/client";
import { useAttachments, useDescriptionMentions, useTicketAction, useUpdateTicket, useWebLinks } from "../../api/hooks";
import { StudioIcon } from "../../components/StudioIcon";
import { Button, Card, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { MarkdownPreview } from "../setup/shared";
import { attachmentMarkdown, UploadRow, useTicketUploads } from "./Attachments";
import { TicketMarkdownEditor, type MentionExtra } from "./TicketMarkdownEditor";

import type { OnError } from "./ticket-editor-types";

/** Название правится явной кнопкой. */
const ImportedDescription = lazy(() => import("./ImportedDescription"));

export function TitleEditor({ ticket, onError }: { ticket: Ticket; onError: OnError }) {
  const { t } = useI18n();
  const update = useUpdateTicket(ticket.key);
  const errorText = useErrorText();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(ticket.title);
  if (!editing) {
    return (
      <div className="ticket-title">
        <h1>{ticket.title}</h1>
        {ticket.permissions.edit ? (
          <Button
            onClick={() => {
              setTitle(ticket.title);
              setEditing(true);
            }}
            variant="ghost"
          >
            <StudioIcon name="PencilSimple" size={20} />
            <span className="ticket-sr-only">{t("ticket.edit")}</span>
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <form
      className="inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        update.mutate(
          { version: ticket.version, title },
          { onSuccess: () => setEditing(false), onError: onError(ticket) },
        );
      }}
    >
      <Notice
        error={
          update.isError && !(update.error instanceof ApiError && update.error.code === "version_conflict")
            ? errorText(update.error)
            : null
        }
        onDismiss={() => update.reset()}
      />
      <Input
        label={t("ticket.titleLabel")}
        maxLength={500}
        onChange={(e) => setTitle(e.target.value)}
        required
        value={title}
      />
      <Button loading={update.isPending} type="submit">
        {t("ticket.save")}
      </Button>
      <Button onClick={() => setEditing(false)} variant="secondary">
        {t("ticket.cancelEdit")}
      </Button>
    </form>
  );
}

/**
 * Описание в Markdown: просмотр без HTML, правка явной кнопкой с живым предпросмотром.
 * Через @ — человек, связанный тикет или документ YourWiki из блока «Ссылки» (R-2.24).
 */
export function DescriptionEditor({
  ticket,
  status,
  onError,
}: {
  ticket: Ticket;
  status: WorkflowStatus | undefined;
  onError: OnError;
}) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const update = useUpdateTicket(ticket.key);
  const changeRequirements = useTicketAction<{
    version: number;
    description: string;
    checklist: ChecklistItem[];
    reason: string;
  }>(ticket.key, "change-requirements");
  const [editing, setEditing] = useState(false);
  const [changingRequirements, setChangingRequirements] = useState(false);
  const [reason, setReason] = useState("");
  const [checklist, setChecklist] = useState(ticket.checklist);
  const [base, setBase] = useState(ticket);
  const [text, setText] = useState(ticket.description);
  const mentions = useDescriptionMentions(ticket.key, ticket.description);
  const webLinks = useWebLinks(ticket.key);
  // Browsers can focus the opener without a document visibility change (two windows).
  const hasWiki = webLinks.data?.items.some((link) => link.kind === "yourwiki");
  const refreshDocuments = webLinks.refetch;
  useEffect(() => {
    if (!hasWiki) return;
    const refresh = () => void refreshDocuments({ cancelRefetch: false });
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [hasWiki, refreshDocuments]);
  const documents = (webLinks.isError ? [] : (webLinks.data?.items ?? []))
    .filter((link) => link.kind === "yourwiki")
    .map((link) => ({ url: link.url, title: link.title }));
  const related = [
    ...ticket.relations.parents,
    ...ticket.relations.children,
    ...ticket.relations.links.map((link) => link.ticket),
  ].flatMap((item) => (item.available ? [item] : []));
  const extra: MentionExtra[] = [
    ...documents
      .filter((doc) => doc.title)
      .map((doc) => ({
        search: doc.title as string,
        label: doc.title as string,
        hint: "YourWiki",
        insert: `[${doc.title}](${doc.url})`,
      })),
    ...related.map((item) => ({
      search: `${item.key} ${item.title}`,
      label: item.key,
      hint: item.title,
      insert: item.key,
    })),
  ];
  const attachments = useAttachments(ticket.key);
  const { uploads, add, dismiss } = useTicketUploads(ticket.key);
  const preview = {
    people: mentions.data?.people ?? [],
    tickets: mentions.data?.tickets ?? [],
    documents,
    attachments: attachments.data?.items ?? [],
  };
  return (
    <Card className="ticket-section">
      <div className="ticket-section__head">
        <h2>{t("ticket.description")}</h2>
        {!editing && (status?.freezeRequirements ? ticket.permissions.frozen : ticket.permissions.edit) ? (
          <Button
            onClick={() => {
              setText(ticket.description);
              setBase(ticket);
              setChangingRequirements(Boolean(status?.freezeRequirements));
              setReason("");
              setChecklist(ticket.checklist.map((item) => ({ ...item })));
              update.reset();
              changeRequirements.reset();
              setEditing(true);
            }}
            variant="ghost"
          >
            {t(status?.freezeRequirements ? "ticket.changeRequirements" : "ticket.edit")}
          </Button>
        ) : null}
      </div>
      {status?.freezeRequirements ? <p className="ui-field__hint">{t("ticket.requirementsFrozen")}</p> : null}
      {editing ? (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (status?.freezeRequirements && !changingRequirements) return;
            if (changingRequirements) {
              if (!reason.trim()) return;
              changeRequirements.mutate(
                { version: base.version, description: text, checklist, reason: reason.trim() },
                { onSuccess: () => setEditing(false), onError: onError(base) },
              );
              return;
            }
            update.mutate(
              { version: base.version, description: text },
              { onSuccess: () => setEditing(false), onError: onError(base) },
            );
          }}
        >
          <Notice
            error={
              changeRequirements.isError
                ? errorText(changeRequirements.error)
                : update.isError
                  ? errorText(update.error)
                  : null
            }
            onDismiss={() => {
              update.reset();
              changeRequirements.reset();
            }}
          />
          {changingRequirements ? (
            <Input
              label={t("ticket.requirementsReason")}
              onChange={(event) => setReason(event.target.value)}
              required
              maxLength={2000}
              value={reason}
            />
          ) : null}
          <div className="description-editor">
            <TicketMarkdownEditor
              extra={extra}
              hint={t("ticket.descriptionHint")}
              label={t("ticket.description")}
              onChange={setText}
              onFiles={
                ticket.permissions.attach ? async (files) => (await add(files)).map(attachmentMarkdown) : undefined
              }
              mentions={preview}
              scopeKey={ticket.key + "-description"}
              value={text}
            />
          </div>
          {uploads.map((upload) => (
            <UploadRow key={upload.id} onDismiss={() => dismiss(upload.id)} upload={upload} />
          ))}
          {changingRequirements ? (
            <fieldset className="plain-fieldset form-stack">
              <legend className="ui-field__label">{t("ticket.checklist")}</legend>
              {checklist.map((item, index) => (
                <div className="ticket-inline-form" key={item.id}>
                  <Input
                    label={t("ticket.requirementsCriterion", { number: index + 1 })}
                    hint={item.childKey ?? undefined}
                    maxLength={500}
                    onChange={(event) =>
                      setChecklist((current) =>
                        current.map((entry) => (entry.id === item.id ? { ...entry, text: event.target.value } : entry)),
                      )
                    }
                    required
                    value={item.text}
                  />
                  <Button
                    aria-label={t("ticket.checklistRemove", { text: item.text })}
                    onClick={() => setChecklist((current) => current.filter((entry) => entry.id !== item.id))}
                    variant="ghost"
                  >
                    <Trash aria-hidden="true" size={16} />
                  </Button>
                </div>
              ))}
              <Button
                onClick={() =>
                  setChecklist((current) => [...current, { id: crypto.randomUUID(), text: "", done: false }])
                }
                variant="secondary"
              >
                {t("ticket.checklistAddButton")}
              </Button>
            </fieldset>
          ) : null}
          <div className="page-actions">
            <Button
              disabled={
                !status ||
                (changingRequirements && !reason.trim()) ||
                (status.freezeRequirements && !changingRequirements)
              }
              loading={update.isPending || changeRequirements.isPending}
              type="submit"
            >
              {t(changingRequirements ? "ticket.changeRequirements" : "ticket.save")}
            </Button>
            <Button onClick={() => setEditing(false)} variant="secondary">
              {t("ticket.cancelEdit")}
            </Button>
          </div>
        </form>
      ) : ticket.legacyNumber && /<[a-z][^>]*>/i.test(ticket.description) ? (
        <Suspense fallback={<div className="md-preview">{ticket.description}</div>}>
          <ImportedDescription mentions={preview} source={ticket.description} />
        </Suspense>
      ) : ticket.description.trim() ? (
        <MarkdownPreview mentions={preview} source={ticket.description} />
      ) : (
        <p className="ui-field__hint">{t("ticket.descriptionEmpty")}</p>
      )}
      <DescriptionSections ticket={ticket} frozen={Boolean(status?.freezeRequirements)} onError={onError} />
    </Card>
  );
}

/**
 * Чеклист: самостоятельные пункты (отметка сохраняется сразу) и пункты-дети (R-2.12):
 * пункт-ребёнок отмечается сам, когда ребёнка закроют, и в прогрессе учитывается один раз.
 */
export function ChecklistEditor({ ticket, frozen, onError }: { ticket: Ticket; frozen: boolean; onError: OnError }) {
  const { t } = useI18n();
  const update = useUpdateTicket(ticket.key);
  const [text, setText] = useState("");
  const [childKey, setChildKey] = useState("");
  const canEdit = ticket.permissions.edit;
  const canChange = canEdit && !frozen;
  // Отметка видна сразу; если сервер не принял — возвращаем как было.
  const [items, setItems] = useState(ticket.checklist);
  useEffect(() => setItems(ticket.checklist), [ticket.checklist]);
  const done = items.filter((item) => item.done).length;
  const children = ticket.relations.children.filter(
    (item): item is Extract<typeof item, { available: true }> => item.available,
  );
  const free = children.filter((child) => !items.some((item) => item.childKey === child.key));
  const save = (checklist: ChecklistItem[]) => {
    setItems(checklist);
    update.mutate(
      { version: ticket.version, checklist },
      {
        onError: (error) => {
          setItems(ticket.checklist);
          onError(ticket)(error);
        },
      },
    );
  };
  return (
    <Card className="ticket-section">
      <div className="ticket-section__head">
        <h2>{t("ticket.checklist")}</h2>
        {ticket.checklist.length ? (
          <span className="ui-field__hint">
            {t("ticket.checklistProgress", { done, total: ticket.checklist.length })}
          </span>
        ) : null}
      </div>
      <ul className="checklist">
        {items.map((item) => {
          const child = item.childKey ? children.find((entry) => entry.key === item.childKey) : undefined;
          return (
            <li className={item.childKey ? "checklist__child" : undefined} key={item.id}>
              <label className="checkbox-inline">
                <input
                  checked={item.done}
                  disabled={update.isPending || !canEdit || Boolean(item.childKey)}
                  onChange={(e) =>
                    save(
                      ticket.checklist.map((entry) =>
                        entry.id === item.id ? { ...entry, done: e.target.checked } : entry,
                      ),
                    )
                  }
                  type="checkbox"
                />
                {item.childKey ? (
                  <span className={item.done ? "checklist__done" : undefined}>
                    {t("ticket.checklistChild")} <Link to={`/tickets/${item.childKey}`}>{item.childKey}</Link>{" "}
                    {child?.title ?? item.text}
                  </span>
                ) : (
                  <span className={item.done ? "checklist__done" : undefined}>{item.text}</span>
                )}
              </label>
              {item.childKey ? (
                <span className="ui-field__hint">{t("ticket.checklistChildHint", { key: item.childKey })}</span>
              ) : null}
              {canChange ? (
                <button
                  aria-label={t("ticket.checklistRemove", { text: item.childKey ?? item.text })}
                  className="ui-icon-button"
                  onClick={() => save(items.filter((entry) => entry.id !== item.id))}
                  type="button"
                >
                  <Trash aria-hidden="true" size={16} />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canChange ? (
        <form
          className="ticket-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!text.trim()) return;
            update.mutate(
              {
                version: ticket.version,
                checklist: [...ticket.checklist, { id: crypto.randomUUID(), text: text.trim(), done: false }],
              },
              { onSuccess: () => setText(""), onError: onError(ticket) },
            );
          }}
        >
          <Input
            label={t("ticket.checklistAdd")}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            value={text}
          />
          <Button loading={update.isPending} type="submit" variant="secondary">
            {t("ticket.checklistAddButton")}
          </Button>
        </form>
      ) : null}
      {canChange && free.length ? (
        <form
          className="ticket-inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            const child = free.find((entry) => entry.key === childKey);
            if (!child) return;
            update.mutate(
              {
                version: ticket.version,
                checklist: [
                  ...ticket.checklist,
                  { id: crypto.randomUUID(), text: child.title, done: false, childKey: child.key },
                ],
              },
              { onSuccess: () => setChildKey(""), onError: onError(ticket) },
            );
          }}
        >
          <Select label={t("ticket.checklistAddChild")} onChange={(e) => setChildKey(e.target.value)} value={childKey}>
            <option value="">{t("access.choose")}</option>
            {free.map((child) => (
              <option key={child.key} value={child.key}>
                {child.key} {child.title}
              </option>
            ))}
          </Select>
          <Button disabled={!childKey} loading={update.isPending} type="submit" variant="secondary">
            {t("ticket.checklistAddButton")}
          </Button>
        </form>
      ) : null}
    </Card>
  );
}

/** Статус по правилам схемы (YT-05), отмена с причиной, архив с причиной, смена типа. */

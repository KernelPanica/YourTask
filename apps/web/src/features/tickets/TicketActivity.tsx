import { useEffect, useImperativeHandle, useMemo, useRef, useState, type FormEvent, type Ref } from "react";
import { StudioIcon } from "../../components/StudioIcon";
import { Link, useLocation } from "react-router-dom";
import type { HistoryEntry, HistoryValue, Ticket, TicketComment } from "@yourtask/contracts";
import { useAttachments, useCommentAction, useComments, usePeople, useTicketHistory } from "../../api/hooks";
import { attachmentMarkdown, UploadRow, useTicketUploads } from "./Attachments";
import { Badge, Button, Card, Input, Select, Tabs } from "../../components/ui";
import { Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { TicketMarkdownEditor } from "./TicketMarkdownEditor";
import { ShareTicket } from "./ShareTicket";
import { MarkdownPreview } from "../setup/shared";

/** Вкладки «Комментарии» и «Действия» внизу карточки тикета (R-2.25, YT-07). */
export function TicketActivity({ ticket, openComment }: { ticket: Ticket; openComment?: Ref<() => void> }) {
  const [tab, setTab] = useState("comments");
  const [focusRequested, setFocusRequested] = useState(false);
  const composer = useRef<HTMLDetailsElement>(null);
  useImperativeHandle(
    openComment,
    () => () => {
      setTab("comments");
      setFocusRequested(true);
    },
    [],
  );
  const { t } = useI18n();
  const comments = useComments(ticket.key);
  const { hash, key: navigation } = useLocation();
  const anchor = /^#comment-[a-zA-Z0-9_-]{1,100}$/.test(hash) ? hash : "";
  const list = useRef<HTMLOListElement>(null);
  const restored = useRef(false);
  useEffect(() => {
    restored.current = false;
    if (anchor) setTab("comments");
  }, [ticket.key, navigation, anchor]);
  // The browser's initial fragment lookup can run before the comments arrive.
  // Only restore once per navigation, never on a background refresh or tab switch.
  useEffect(() => {
    if (!anchor || restored.current || tab !== "comments") return;
    const target = list.current?.querySelector<HTMLElement>(anchor);
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      if (!target.isConnected) return;
      target.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
      restored.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [ticket.key, navigation, anchor, tab, comments.data]);
  useEffect(() => {
    if (!focusRequested || comments.isPending) return;
    setFocusRequested(false);
    if (!composer.current || tab !== "comments") return;
    composer.current.open = true;
    composer.current
      .querySelector<HTMLElement>('[role="textbox"], textarea, [contenteditable="true"]')
      ?.focus({ preventScroll: true });
    composer.current.scrollIntoView?.({ block: "center" });
  }, [focusRequested, comments.isPending, tab]);
  const count = comments.data?.items.filter((comment) => !comment.deleted).length ?? 0;
  return (
    <Card className="ticket-section ticket-activity">
      <Tabs
        aria-label={t("activity.tabs")}
        value={tab}
        onValueChange={setTab}
        tabs={[
          {
            id: "comments",
            label: t("activity.comments", { count }),
            content: (
              <Comments
                list={list}
                composer={composer}
                items={comments.data?.items}
                loading={comments.isPending}
                ticket={ticket}
              />
            ),
          },
          { id: "actions", label: t("activity.actions"), content: <Actions ticket={ticket} /> },
        ]}
      />
    </Card>
  );
}

// ---- Комментарии ----

function Comments({
  list,
  composer,
  ticket,
  items,
  loading,
}: {
  list: React.RefObject<HTMLOListElement | null>;
  ticket: Ticket;
  composer: React.RefObject<HTMLDetailsElement | null>;
  items: TicketComment[] | undefined;
  loading: boolean;
}) {
  const { t } = useI18n();
  if (loading) return <Loading />;
  return (
    <div className="comments">
      {items?.length ? (
        <ol ref={list} className="comment-list">
          {items.map((comment) => (
            <CommentItem comment={comment} key={comment.id} ticket={ticket} />
          ))}
        </ol>
      ) : !ticket.permissions.comment ? (
        <p className="ui-field__hint">{t("activity.noComments")}</p>
      ) : null}
      {ticket.permissions.comment && <Composer ticket={ticket} composer={composer} />}
    </div>
  );
}

function Composer({ ticket, composer }: { ticket: Ticket; composer: React.RefObject<HTMLDetailsElement | null> }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const [body, setBody] = useState("");
  const { uploads, add, dismiss } = useTicketUploads(ticket.key);
  const attachments = useAttachments(ticket.key);
  const create = useCommentAction<string>(ticket.key, (text) => [
    "POST",
    `/api/v1/tickets/${ticket.key}/comments`,
    { body: text },
  ]);
  return (
    <details
      ref={composer}
      className="ticket-comment-compose"
      onToggle={(event) => {
        if (event.currentTarget.open)
          event.currentTarget.querySelector<HTMLElement>('[role="textbox"]')?.focus({ preventScroll: true });
      }}
    >
      <summary>
        <StudioIcon name="ChatCircle" size={17} />
        {t("comment.new")}
        <StudioIcon name="CaretDown" size={14} />
      </summary>
      <form
        className="form-stack comment-composer"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (body.trim() && !create.isPending) event.currentTarget.requestSubmit();
          }
        }}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (body.trim() && !create.isPending)
            create.mutate(body, {
              onSuccess: () => {
                setBody("");
                if (composer.current) {
                  composer.current.open = false;
                  composer.current.querySelector("summary")?.focus({ preventScroll: true });
                }
              },
            });
        }}
      >
        <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
        <TicketMarkdownEditor
          compact
          readOnly={create.isPending}
          scopeKey={ticket.key + "-new-comment"}
          mentions={{ people: [], tickets: [], attachments: attachments.data?.items ?? [] }}
          label={t("comment.new")}
          onChange={setBody}
          onFiles={ticket.permissions.attach ? async (files) => (await add(files)).map(attachmentMarkdown) : undefined}
          value={body}
        />
        {uploads.map((upload) => (
          <UploadRow key={upload.id} onDismiss={() => dismiss(upload.id)} upload={upload} />
        ))}
        <div className="comment-composer__footer">
          <span className="ui-field__hint">{t("comment.hint")}</span>
          <Button title="Ctrl + Enter" disabled={!body.trim()} loading={create.isPending} type="submit">
            {t("comment.send")}
          </Button>
        </div>
      </form>
    </details>
  );
}

function CommentItem({ comment, ticket }: { comment: TicketComment; ticket: Ticket }) {
  const { t, locale } = useI18n();
  const attachments = useAttachments(ticket.key);
  const errorText = useErrorText();
  const people = usePeople();
  const { uploads, add, dismiss } = useTicketUploads(ticket.key);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(comment.body);
  const [making, setMaking] = useState(false);
  const [title, setTitle] = useState(
    () =>
      comment.body
        .split("\n")[0]
        ?.replace(/[#*>`]/g, "")
        .trim()
        .slice(0, 120) ?? "",
  );
  const [assigneeId, setAssigneeId] = useState("");
  const update = useCommentAction<string>(ticket.key, (body) => ["PATCH", `/api/v1/comments/${comment.id}`, { body }]);
  const remove = useCommentAction<void>(ticket.key, () => ["DELETE", `/api/v1/comments/${comment.id}`]);
  const make = useCommentAction<{ title: string; assigneeId: string | null }, { ticketKey: string }>(
    ticket.key,
    (input) => ["POST", `/api/v1/comments/${comment.id}/make-ticket`, input],
  );
  const error = update.error ?? remove.error ?? make.error;
  const canMakeTicket = !comment.deleted && ticket.permissions.create && !comment.createdTicket;

  return (
    <li className="comment" id={`comment-${comment.id}`}>
      <div className="comment__header">
        <p className="comment__meta">
          <strong>{comment.authorName}</strong>
          <span>
            <time dateTime={comment.createdAt}>{new Date(comment.createdAt).toLocaleString(locale)}</time>
            {comment.editedAt ? ` · ${t("comment.edited")}` : ""}
          </span>
        </p>
        {!comment.deleted && <ShareTicket ticketKey={ticket.key} commentId={comment.id} />}
      </div>
      {error ? (
        <Notice error={errorText(error)} onDismiss={() => [update, remove, make].forEach((m) => m.reset())} />
      ) : null}
      {comment.deleted ? (
        <p className="ui-field__hint">{t("comment.deleted")}</p>
      ) : editing ? (
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            update.mutate(text, { onSuccess: () => setEditing(false) });
          }}
        >
          <TicketMarkdownEditor
            compact
            scopeKey={comment.id}
            label={t("comment.edit")}
            onChange={setText}
            value={text}
            onFiles={
              ticket.permissions.attach ? async (files) => (await add(files)).map(attachmentMarkdown) : undefined
            }
            mentions={{ ...comment.mentions, attachments: attachments.data?.items ?? [] }}
          />
          {uploads.map((upload) => (
            <UploadRow key={upload.id} onDismiss={() => dismiss(upload.id)} upload={upload} />
          ))}
          <div className="page-actions">
            <Button loading={update.isPending} type="submit">
              {t("comment.save")}
            </Button>
            <Button onClick={() => setEditing(false)} variant="secondary">
              {t("comment.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <MarkdownPreview
          mentions={{ ...comment.mentions, attachments: attachments.data?.items ?? [] }}
          source={comment.body}
        />
      )}
      {comment.createdTicket ? (
        <p className="comment__task">
          <Link className="link-action" to={`/tickets/${comment.createdTicket.key}`}>
            {t("comment.task", { key: comment.createdTicket.key })}
          </Link>{" "}
          {comment.createdTicket.title}{" "}
          {comment.createdTicket.statusName ? (
            <Badge variant={comment.createdTicket.category === "done" ? "success" : "info"}>
              {comment.createdTicket.statusName}
            </Badge>
          ) : null}
        </p>
      ) : null}
      {!comment.deleted && !editing && (comment.canEdit || canMakeTicket || comment.canDelete) ? (
        <div className="comment__actions">
          {comment.canEdit ? (
            <Button
              onClick={() => {
                setMaking(false);
                setText(comment.body);
                setEditing(true);
              }}
              variant="ghost"
            >
              {t("comment.edit")}
            </Button>
          ) : null}
          {canMakeTicket ? (
            <Button aria-expanded={making} onClick={() => setMaking(!making)} variant="ghost">
              {t("comment.makeTicket")}
            </Button>
          ) : null}
          {comment.canDelete ? (
            <Button
              className="comment__delete"
              loading={remove.isPending}
              onClick={() => {
                if (window.confirm(t("comment.deleteConfirm"))) remove.mutate();
              }}
              variant="ghost"
            >
              {t("comment.delete")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {making && canMakeTicket ? (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            make.mutate({ title, assigneeId: assigneeId || null }, { onSuccess: () => setMaking(false) });
          }}
        >
          <Input
            label={t("comment.taskTitle")}
            maxLength={500}
            onChange={(e) => setTitle(e.target.value)}
            required
            value={title}
          />
          <Select label={t("comment.taskAssignee")} onChange={(e) => setAssigneeId(e.target.value)} value={assigneeId}>
            <option value="">{t("ticket.nobody")}</option>
            {(people.data?.items ?? []).map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
          <Button loading={make.isPending} type="submit">
            {t("comment.create")}
          </Button>
        </form>
      ) : null}
    </li>
  );
}

// ---- Действия ----

// Older API clients consume the first person separately. Show a single line only when
// the same author recorded an identical list update alongside that compatibility entry.
function visibleChanges(items: HistoryEntry[]) {
  const identity = (entry: HistoryEntry, field: string) => {
    const snapshot = (value: HistoryValue | null) =>
      value && [Array.isArray(value.raw) ? value.raw[0] : value.raw, value.text];
    return JSON.stringify([
      field,
      entry.at,
      entry.actor?.id,
      entry.actorName,
      entry.source,
      entry.sourceDetail,
      snapshot(entry.from),
      snapshot(entry.to),
    ]);
  };
  const lists = new Set<string>();
  for (const entry of items) {
    if (entry.field === "people.reviewers") lists.add(identity(entry, "people.tester"));
    if (entry.field === "people.customers") lists.add(identity(entry, "people.customer"));
  }
  return items.filter(
    (entry) =>
      (entry.field !== "people.tester" && entry.field !== "people.customer") ||
      !lists.has(identity(entry, entry.field)),
  );
}

function Actions({ ticket }: { ticket: Ticket }) {
  const { t, locale } = useI18n();
  const history = useTicketHistory(ticket.key);
  const describe = useDescribe();
  if (history.isPending) return <Loading />;
  const items = visibleChanges(history.data?.items ?? []);
  return (
    <div className="actions-log">
      {items.length === 0 ? <p className="ui-field__hint">{t("activity.noActions")}</p> : null}
      <ol className="history-list">
        {items.map((entry) => (
          <li key={entry.id}>
            <span className="history-list__when">
              {new Date(entry.at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })} ·{" "}
              {entry.source === "person"
                ? (entry.actor?.name ?? entry.actorName ?? "—")
                : t(`history.source.${entry.source}` as MessageKey)}
              {entry.source !== "person" && entry.sourceDetail === "rollup" ? ` · ${t("history.rollup")}` : ""}
              {entry.source !== "person" && entry.sourceDetail?.startsWith("number:")
                ? ` · ${t("history.renumber")}`
                : ""}
            </span>
            <span className="history-list__what">{describe(entry)}</span>
          </li>
        ))}
      </ol>
      {ticket.permissions.export ? (
        <a className="link-action" download href={`/api/v1/tickets/${ticket.key}/status-history?format=csv`}>
          {t("history.export")}
        </a>
      ) : null}
    </div>
  );
}

/** «Поле: было → стало» человеческим языком. Значения — снимок на момент изменения. */
function useDescribe() {
  const { t, locale } = useI18n();
  const label = (entry: HistoryEntry) =>
    entry.field === "owner"
      ? t("rework.owner")
      : entry.field === "fixState"
        ? t("rework.bugState")
        : entry.field === "reworkRounds"
          ? t("rework.historyRounds")
          : entry.field.startsWith("values.")
            ? (entry.fieldLabel ?? entry.field.slice(7))
            : t(`history.field.${entry.field}` as MessageKey);
  const show = (entry: HistoryEntry, value: HistoryValue | null) => {
    if (value === null || value.text === "") return t("history.empty");
    if (entry.field === "priority") return t(`ticket.priority.${String(value.raw)}` as MessageKey);
    if (entry.field === "fixState") {
      return t(value.raw === "waiting_fix" ? "rework.waitingFix" : "rework.waitingVerification");
    }
    if (entry.field === "archived") return t(`ticket.archive.${String(value.raw)}` as MessageKey);
    if (entry.field === "blocked") return value.text ? `${t("history.yes")}: ${value.text}` : t("history.no");
    if (/^\d{4}-\d{2}-\d{2}$/.test(value.text)) return new Date(`${value.text}T00:00:00`).toLocaleDateString(locale);
    return value.text.length > 120 ? `${value.text.slice(0, 117)}…` : value.text;
  };
  return useMemo(
    () => (entry: HistoryEntry) => {
      if (entry.field === "created") return `${label(entry)}: ${entry.to?.text ?? ""}`;
      if (entry.field === "trash") {
        // Корзина (YT-14): удалён, восстановлен, очищен окончательно.
        if (entry.to?.text === "purged") return t("history.trash.purged");
        return entry.to ? t("history.trash.deleted") : t("history.trash.restored");
      }
      if (entry.field === "parents" || entry.field === "children") {
        // Недоступный связанный тикет не раскрывается (R-2.17): сервер отдаёт пустой текст.
        const linked = (value: HistoryValue | null) => (value?.text ? value.text : t("relations.unavailable"));
        // Связь снята удалением в корзину: у ребёнка остался след родителя (R-2.8).
        if (!entry.to && entry.sourceDetail === "trash") {
          return t(`history.link.${entry.field}.trashed` as MessageKey, { ticket: linked(entry.from) });
        }
        const via =
          entry.sourceDetail === "restore"
            ? ` · ${t("history.viaRestore")}`
            : entry.sourceDetail === "trace"
              ? ` · ${t("history.viaTrace")}`
              : "";
        return entry.to
          ? t(`history.link.${entry.field}.added` as MessageKey, { ticket: linked(entry.to) }) + via
          : t(`history.link.${entry.field}.removed` as MessageKey, { ticket: linked(entry.from) }) + via;
      }
      if (entry.field === "links") {
        // «Блокирует: AOS-5 …»; недоступный связанный тикет — без ключа и названия (R-2.17).
        const linked = (value: HistoryValue | null) => (value?.text ? value.text : t("relations.unavailable"));
        if (entry.from && entry.to)
          return t("history.link.links.changed", { from: linked(entry.from), to: linked(entry.to) });
        return entry.to
          ? t("history.link.links.added", { ticket: linked(entry.to) })
          : t("history.link.links.removed", { ticket: linked(entry.from) });
      }
      if (entry.field === "attachments") {
        return entry.to
          ? t("history.attachments.added", { name: entry.to.text })
          : t("history.attachments.removed", { name: entry.from?.text ?? "" });
      }
      if (entry.field === "webLinks") {
        return entry.to
          ? t("history.webLinks.added", { link: entry.to.text })
          : t("history.webLinks.removed", { link: entry.from?.text ?? "" });
      }
      if (entry.field === "number") {
        // «номер 1.3 → 1.4, вставлен AOS-…» — системная строка пересчёта (R-2.9).
        const [, kind, key] = (entry.sourceDetail ?? "").split(":");
        const base = t("history.number", { from: entry.from?.text ?? "—", to: entry.to?.text ?? "—" });
        return kind && key ? `${base}, ${t(`history.number.${kind}` as MessageKey, { key })}` : base;
      }
      if (entry.field === "visibility") {
        const text = (value: HistoryValue | null) => {
          const [mode, ...names] = (value?.text ?? "inherit").split(": ");
          const name = t(`ticket.visibility.${mode}` as MessageKey);
          return names.length ? `${name} (${names.join(": ")})` : name;
        };
        return `${label(entry)}: ${text(entry.from)} → ${text(entry.to)}`;
      }
      if (
        (entry.field === "description" || entry.field === "checklist") &&
        entry.sourceDetail?.startsWith("requirements:")
      ) {
        return t("history.requirementsChanged", { reason: entry.sourceDetail.slice("requirements:".length) });
      }
      if (entry.field === "description") return `${label(entry)} ${t("comment.edited")}`;
      return `${label(entry)}: ${show(entry, entry.from)} → ${show(entry, entry.to)}`;
    },
    [t, locale],
  );
}

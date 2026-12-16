import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Lightning,
  GitBranch,
  Plus,
  Trash,
  ChatText,
  User,
  Flag,
  Tag,
  Eye,
  UserMinus,
} from "@phosphor-icons/react";
import { PRIORITIES } from "@yourtask/contracts";
import { usePeople, useScheme, useTicketTypes } from "../../api/hooks";
import { Button, Dialog, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import "./rule-editor.css";

type Action =
  | { kind: "comment"; body: string }
  | { kind: "assign"; assigneeId: string }
  | { kind: "priority"; priority: string }
  | { kind: "add_tag" | "remove_tag"; tag: string }
  | { kind: "unassign" }
  | { kind: "watch"; userId: string };
type Conditions = {
  typeId?: string;
  statusId?: string;
  priority?: string;
  tag?: string;
  unassigned?: boolean;
  match?: "all" | "any" | "none";
};
export interface Rule {
  id?: string;
  name: string;
  enabled: boolean;
  event: "ticket_created" | "status_changed";
  conditions: Conditions;
  action: Action;
  additionalActions?: Action[];
  authorName?: string;
}
const kinds = {
  comment: ["Добавить комментарий", "Add comment", ChatText],
  assign: ["Назначить исполнителя", "Assign person", User],
  unassign: ["Снять исполнителей", "Clear assignees", UserMinus],
  priority: ["Изменить приоритет", "Change priority", Flag],
  add_tag: ["Добавить метку", "Add tag", Tag],
  remove_tag: ["Убрать метку", "Remove tag", Tag],
  watch: ["Добавить наблюдателя", "Add watcher", Eye],
} as const;
const options = Object.keys(kinds) as Action["kind"][];
function create(kind: Action["kind"]): Action {
  switch (kind) {
    case "comment":
      return { kind, body: "" };
    case "assign":
      return { kind, assigneeId: "" };
    case "unassign":
      return { kind };
    case "watch":
      return { kind, userId: "" };
    case "priority":
      return { kind, priority: "high" };
    default:
      return { kind, tag: "" };
  }
}
function incomplete(a: Action) {
  switch (a.kind) {
    case "comment":
      return !a.body.trim();
    case "assign":
      return !a.assigneeId;
    case "watch":
      return !a.userId;
    case "add_tag":
    case "remove_tag":
      return !a.tag.trim();
    default:
      return false;
  }
}
export function RuleEditor({
  initial,
  spaceId,
  ru,
  pending,
  error,
  onSave,
  onCancel,
}: {
  initial: Rule;
  spaceId: string;
  ru: boolean;
  pending: boolean;
  error: string | null;
  onSave: (rule: Rule) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const tr = (r: string, en: string) => (ru ? r : en);
  const [rule, setRule] = useState(initial);
  const [actions, setActions] = useState<Action[]>([initial.action, ...(initial.additionalActions ?? [])]);
  const [selected, select] = useState(-2);
  const [discard, setDiscard] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = flow.current;
    if (!rail) return;
    const reveal = () => {
      const current = rail.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!current) return;
      if (rail.scrollWidth > rail.clientWidth) {
        rail.scrollLeft +=
          current.getBoundingClientRect().left -
          rail.getBoundingClientRect().left -
          (rail.clientWidth - current.offsetWidth) / 2;
      } else if (rail.scrollHeight > rail.clientHeight) {
        rail.scrollTop +=
          current.getBoundingClientRect().top -
          rail.getBoundingClientRect().top -
          (rail.clientHeight - current.offsetHeight) / 2;
      }
    };
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [selected, actions.length]);
  const drag = useRef<number | null>(null);
  const types = useTicketTypes(),
    people = usePeople();
  const c = rule.conditions;
  const scheme = useScheme(c.typeId ?? "", spaceId);
  const priority = (p: string) => t(("ticket.priority." + p) as MessageKey);
  const person = (id: string) => people.data?.items.find((p) => p.id === id)?.name;
  const active = actions[selected];
  const any = tr("Любой", "Any");
  const modes = {
    all: tr("Все условия", "All conditions"),
    any: tr("Хотя бы одно", "Any condition"),
    none: tr("Ни одно", "None of these"),
  };
  const event =
    rule.event === "ticket_created" ? tr("Карточка создана", "Issue created") : tr("Статус изменён", "Status changed");
  const conditions = [
    c.typeId && types.data?.items.find((x) => x.id === c.typeId)?.name,
    c.statusId && scheme.data?.statuses.find((x) => x.id === c.statusId)?.name,
    c.priority && priority(c.priority),
    c.tag && "#" + c.tag,
    c.unassigned === undefined
      ? ""
      : c.unassigned
        ? tr("Без исполнителя", "Unassigned")
        : tr("Есть исполнитель", "Assigned"),
  ].filter(Boolean);
  function update(key: keyof Conditions, value: string | boolean) {
    const conditions = { ...c };
    if (value === "") delete conditions[key];
    else Object.assign(conditions, { [key]: value });
    if (key === "typeId") delete conditions.statusId;
    setRule({ ...rule, conditions });
  }
  function describe(a: Action) {
    switch (a.kind) {
      case "comment":
        return a.body;
      case "assign":
        return person(a.assigneeId);
      case "watch":
        return person(a.userId);
      case "priority":
        return priority(a.priority);
      case "unassign":
        return tr("Все исполнители", "All assignees");
      default:
        return a.tag && "#" + a.tag;
    }
  }
  function replace(a: Action) {
    setActions(actions.map((old, i) => (i === selected ? a : old)));
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= actions.length || from === to) return;
    const next = actions.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setActions(next);
    select(to);
  }
  function close() {
    if (pending) return;
    if (
      rule !== initial ||
      actions.length !== 1 + (initial.additionalActions?.length ?? 0) ||
      actions.some((a, i) => a !== (i ? initial.additionalActions?.[i - 1] : initial.action))
    )
      setDiscard(true);
    else onCancel();
  }
  const missing = actions.findIndex(incomplete);
  const trigger = tr("Когда", "When"),
    check = tr("Если", "If"),
    then = tr("Тогда", "Then");
  const template = tr("Срочные ошибки", "Urgent bugs");
  const choices = PRIORITIES.map((p) => (
    <option key={p} value={p}>
      {priority(p)}
    </option>
  ));
  const members = people.data?.items
    .filter((p) => !p.deactivated)
    .map((p) => (
      <option key={p.id} value={p.id}>
        {p.name}
      </option>
    ));
  const node = (i: number, label: string, summary: string, Icon: typeof Lightning) => (
    <button type="button" className="flow-node" aria-pressed={selected === i} onClick={() => select(i)}>
      <Icon size={20} aria-hidden="true" />
      <span>
        <b>{label}</b>
        <span>{summary}</span>
      </span>
    </button>
  );
  return (
    <Dialog
      open
      initialFocus={nameField}
      className="rule-dialog"
      title={tr("Конструктор правил", "Rule builder")}
      onClose={close}
    >
      <form
        className="rule-editor"
        onSubmit={(e) => {
          e.preventDefault();
          if (pending || discard) return;
          if (!rule.name.trim()) {
            nameField.current?.focus();
            setInvalid(true);
            return;
          }
          if (missing >= 0) {
            select(missing);
            setInvalid(true);
            return;
          }
          const { additionalActions: _extras, ...base } = rule;
          const conditions = { ...c };
          if (conditions.tag !== undefined) {
            conditions.tag = conditions.tag.trim();
            if (!conditions.tag) delete conditions.tag;
          }
          onSave({
            ...base,
            name: rule.name.trim(),
            conditions,
            action: actions[0]!,
            ...(actions.length > 1 ? { additionalActions: actions.slice(1) } : {}),
          });
        }}
      >
        <fieldset disabled={pending || discard} className="rule-main">
          <div className="rule-name">
            <Input
              ref={nameField}
              label={tr("Название правила", "Rule name")}
              value={rule.name}
              maxLength={120}
              required
              onChange={(e) => setRule({ ...rule, name: e.target.value })}
            />
            <label>
              <input
                type="checkbox"
                checked={rule.enabled}
                onChange={(e) => setRule({ ...rule, enabled: e.target.checked })}
              />
              {tr("Правило включено", "Rule enabled")}
            </label>
          </div>
          <div className="rule-workspace">
            <div ref={flow} className="rule-flow" aria-label={tr("Схема правила", "Rule flow")}>
              {node(-2, trigger, event, Lightning)}
              {node(
                -1,
                conditions.length ? check + " · " + modes[c.match ?? "all"] : check,
                conditions.join(" · ") || tr("Без ограничений", "No conditions"),
                GitBranch,
              )}
              {actions.map((a, i) => (
                <div
                  className="flow-step"
                  key={i}
                  draggable={actions.length > 1}
                  onDragStart={(e) => {
                    drag.current = i;
                    e.dataTransfer.setData("text/plain", String(i));
                  }}
                  onDragEnd={() => (drag.current = null)}
                  onDragOver={(e) => {
                    if (drag.current !== null) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag.current !== null) move(drag.current, i);
                    drag.current = null;
                  }}
                >
                  {node(
                    i,
                    i + 1 + " · " + kinds[a.kind][ru ? 0 : 1],
                    describe(a) || tr("Настроить действие", "Configure action"),
                    kinds[a.kind][2],
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="secondary"
                disabled={actions.length >= 8}
                onClick={() => {
                  select(actions.length);
                  setActions([...actions, create("comment")]);
                }}
              >
                <Plus size={16} />
                {tr("Добавить действие", "Add action")}
              </Button>
            </div>
            <div className="rule-inspector">
              {selected === -2 && (
                <>
                  <Select
                    label={trigger}
                    value={rule.event}
                    onChange={(e) => setRule({ ...rule, event: e.target.value as Rule["event"] })}
                  >
                    <option value="ticket_created">{tr("Карточка создана", "Issue created")}</option>
                    <option value="status_changed">{tr("Статус изменён", "Status changed")}</option>
                  </Select>
                  <p>
                    {tr(
                      "Выберите блок на схеме, чтобы задать условия или изменить действия. Они выполняются сверху вниз.",
                      "Select a block to edit conditions or actions. Actions run in order.",
                    )}
                  </p>
                  {rule === initial &&
                    !rule.id &&
                    !rule.name &&
                    actions.length === 1 &&
                    actions[0] === initial.action && (
                      <div className="rule-sample">
                        <strong>{tr("Попробовать шаблон", "Try a template")}</strong>
                        <p>
                          {tr(
                            "Помечать срочные ошибки и повышать приоритет при создании карточки с меткой bug.",
                            "Flag issues tagged bug and raise their priority on creation.",
                          )}
                        </p>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            setRule({ ...rule, name: template, conditions: { tag: "bug" } });
                            setActions([
                              { kind: "priority", priority: "high" },
                              { kind: "add_tag", tag: "urgent" },
                            ]);
                            select(-1);
                          }}
                        >
                          {template}
                        </Button>
                      </div>
                    )}
                </>
              )}
              {selected === -1 && (
                <>
                  <Select
                    label={tr("Совпадение условий", "Condition match")}
                    value={c.match ?? "all"}
                    onChange={(e) => update("match", e.target.value)}
                  >
                    {Object.entries(modes).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </Select>
                  <div className="rule-pair">
                    <Select
                      label={tr("Тип тикета", "Ticket type")}
                      value={c.typeId ?? ""}
                      onChange={(e) => update("typeId", e.target.value)}
                    >
                      <option value="">{any}</option>
                      {types.data?.items.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label={tr("Текущий статус", "Current status")}
                      disabled={!c.typeId}
                      value={c.statusId ?? ""}
                      onChange={(e) => update("statusId", e.target.value)}
                    >
                      <option value="">{any}</option>
                      {scheme.data?.statuses.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label={tr("Приоритет", "Priority")}
                      value={c.priority ?? ""}
                      onChange={(e) => update("priority", e.target.value)}
                    >
                      <option value="">{any}</option>
                      {choices}
                    </Select>
                    <Select
                      label={tr("Назначение", "Assignment")}
                      value={c.unassigned === undefined ? "" : String(c.unassigned)}
                      onChange={(e) => update("unassigned", e.target.value === "" ? "" : e.target.value === "true")}
                    >
                      <option value="">{tr("Любое", "Any")}</option>
                      <option value="true">{tr("Без исполнителя", "Unassigned")}</option>
                      <option value="false">{tr("Есть исполнитель", "Assigned")}</option>
                    </Select>
                  </div>
                  <Input
                    label={tr("Метка (необязательно)", "Tag (optional)")}
                    maxLength={120}
                    value={c.tag ?? ""}
                    onChange={(e) => update("tag", e.target.value)}
                  />
                  {!c.typeId && (
                    <p>
                      {tr(
                        "Чтобы выбрать статус, сначала укажите тип карточки.",
                        "Select an issue type to choose a status.",
                      )}
                    </p>
                  )}
                </>
              )}
              {active && (
                <>
                  <div className="rule-tools">
                    <strong>
                      {tr("Действие", "Action")} {selected + 1} / {actions.length}
                    </strong>
                    {actions.length > 1 && (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={tr("Переместить выше", "Move up")}
                          disabled={!selected}
                          onClick={() => move(selected, selected - 1)}
                        >
                          <ArrowUp size={18} />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={tr("Переместить ниже", "Move down")}
                          disabled={selected === actions.length - 1}
                          onClick={() => move(selected, selected + 1)}
                        >
                          <ArrowDown size={18} />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={tr("Удалить действие", "Remove action")}
                          onClick={() => {
                            setActions(actions.filter((_, i) => i !== selected));
                            select(Math.min(selected, actions.length - 2));
                          }}
                        >
                          <Trash size={18} />
                        </Button>
                      </>
                    )}
                  </div>
                  <Select
                    label={then}
                    value={active.kind}
                    onChange={(e) => replace(create(e.target.value as Action["kind"]))}
                  >
                    {options.map((k) => (
                      <option value={k} key={k}>
                        {kinds[k][ru ? 0 : 1]}
                      </option>
                    ))}
                  </Select>
                  {active.kind === "comment" && (
                    <label className="ui-field">
                      {tr("Комментарий", "Comment")}
                      <textarea
                        aria-label={tr("Комментарий", "Comment")}
                        className="ui-input"
                        rows={5}
                        maxLength={50000}
                        value={active.body}
                        onChange={(e) => replace({ ...active, body: e.target.value })}
                      />
                    </label>
                  )}
                  {active.kind === "priority" && (
                    <Select
                      label={tr("Новый приоритет", "New priority")}
                      value={active.priority}
                      onChange={(e) => replace({ ...active, priority: e.target.value })}
                    >
                      {choices}
                    </Select>
                  )}
                  {(active.kind === "add_tag" || active.kind === "remove_tag") && (
                    <Input
                      label={tr("Метка", "Tag")}
                      maxLength={120}
                      value={active.tag}
                      onChange={(e) => replace({ ...active, tag: e.target.value })}
                    />
                  )}
                  {(active.kind === "assign" || active.kind === "watch") && (
                    <Select
                      label={active.kind === "assign" ? tr("Исполнитель", "Assignee") : tr("Наблюдатель", "Watcher")}
                      value={active.kind === "assign" ? active.assigneeId : active.userId}
                      onChange={(e) =>
                        replace(
                          active.kind === "assign"
                            ? { ...active, assigneeId: e.target.value }
                            : { ...active, userId: e.target.value },
                        )
                      }
                    >
                      <option value="">{tr("Выберите человека", "Choose person")}</option>
                      {members}
                    </Select>
                  )}
                  {active.kind === "unassign" && (
                    <p>{tr("У карточки будут сняты все исполнители.", "All assignees will be removed.")}</p>
                  )}
                  {active.kind === "assign" && (
                    <p>
                      {tr(
                        "Этот человек заменит текущих исполнителей.",
                        "This person will replace the current assignees.",
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </fieldset>
        <div className="rule-bottom">
          {discard ? (
            <>
              <strong>{tr("Закрыть без сохранения?", "Discard changes?")}</strong>
              <Button type="button" variant="secondary" onClick={() => setDiscard(false)}>
                {tr("Продолжить", "Continue editing")}
              </Button>
              <Button type="button" variant="danger" onClick={onCancel}>
                {tr("Закрыть", "Discard")}
              </Button>
            </>
          ) : (
            <>
              {error || (invalid && (missing >= 0 || !rule.name.trim())) ? (
                <span role="alert">
                  {error ||
                    (!rule.name.trim()
                      ? tr("Укажите название", "Enter a name")
                      : tr("Заполните действие", "Complete action") + " " + (missing + 1))}
                </span>
              ) : (
                <small>{tr("Правило работает с вашими правами.", "The rule uses your permissions.")}</small>
              )}
              <Button type="button" disabled={pending} variant="ghost" onClick={close}>
                {tr("Отмена", "Cancel")}
              </Button>
              <Button type="submit" loading={pending}>
                {tr("Сохранить", "Save")}
              </Button>
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}

import { useTicketKeyExample } from "../../api/ticket-key";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  WORKING_RIGHTS,
  type PermissionExplanation,
  type AccessReason,
  type Right,
  type DirectoryRole,
  type RolePerson,
} from "@yourtask/contracts";
import { ErrorState } from "../../app/states";
import { api } from "../../api/client";
import { usePeople } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { Button, Input, Select } from "../../components/ui";
import { Notice, useErrorText } from "../directory/shared";
import { rightLabel, roleLabel, useGrantText } from "./labels";

// These actions are defined on cards. System and administration capabilities are not.
const cardActions = [
  "view",
  "comment",
  "attach",
  "status",
  "edit",
  "assign",
  "dates",
  "move",
  "trash",
  "visibility",
  "export",
] as const satisfies readonly Right[];

export function ExplainPermission() {
  const people = usePeople();
  if (people.error) return <ErrorState error={people.error} />;
  return <PermissionCheck people={people.data?.items ?? []} />;
}

interface CheckProps {
  personId?: string;
  spaceId?: string;
  people?: readonly { id: string; name: string }[];
  person?: RolePerson;
  roles?: readonly DirectoryRole[];
  onAddRole?: (id: string) => void;
  pending?: boolean;
}

export function PermissionCheck({
  personId,
  spaceId,
  people = [],
  person,
  roles = [],
  onAddRole,
  pending,
}: CheckProps) {
  const { t, locale } = useI18n();
  const ticketKeyExample = useTicketKeyExample(17);
  const ru = locale === "ru";
  const text = useGrantText();
  const [selected, user] = useState("");
  const userId = personId ?? selected;
  const [key, ticket] = useState("");
  const [right, select] = useState<Right>("status");
  const errorText = useErrorText();
  const reasons: Record<AccessReason, string> = ru
    ? {
        superadmin: "Глобальная роль суперадминистратора",
        visibility: "Видимость ограничена на карточке или у родителя",
        noView: "Нет права просмотра карточки",
        absence: "Действуют особые права управления отсутствиями",
        archived: "Верните карточку из архива, чтобы изменить статус.",
        noGrant: "Нет подходящего назначения для этого действия",
      }
    : {
        superadmin: "Global superadmin role",
        visibility: "Visibility restricted here or on an ancestor",
        noView: "No view permission",
        absence: "Absence management rules apply",
        archived: "Restore the issue from the archive to change its status.",
        noGrant: "No matching grant for this action",
      };
  const query = new URLSearchParams({
    ...(spaceId ? { spaceId } : {}),
    userId,
    key: key.trim().toUpperCase(),
    right,
  }).toString();
  // Retain the issue after a grant. Invalidating "access" on a successful
  // write reruns the server decision without losing the user's selection.
  const [submitted, submit] = useState<string | null>(null);
  const check = useQuery({
    queryKey: ["access", "explain", submitted],
    queryFn: ({ signal }) => api<PermissionExplanation>("/api/v1/access/explain?" + submitted, { signal }),
    enabled: submitted === query,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const result = submitted === query && !pending && !check.isFetching && !check.error ? check.data : undefined;
  const suggestion =
    result?.suggestRole && person?.active && person.canManage && onAddRole
      ? roles
          .filter(
            (role) =>
              role.canAssign &&
              role.rights[right]?.includes("all") &&
              !person.roleIds.includes(role.id) &&
              !person.inheritedIds.includes(role.id) &&
              Object.keys(role.rights).every((key) => WORKING_RIGHTS.some((action) => action === key)),
          )
          .map((role) => ({
            role,
            additional: WORKING_RIGHTS.filter(
              (action) => role.rights[action]?.includes("all") && !person.rights[action]?.includes("all"),
            ),
          }))
          .filter((option) => option.additional.length)
          .sort((a, b) => a.additional.length - b.additional.length || a.role.rank - b.role.rank)[0]
      : undefined;
  return (
    <form
      className="form-stack"
      onChange={() => submit(null)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!userId || !key.trim()) return;
        if (submitted === query) void check.refetch();
        else submit(query);
      }}
    >
      {!personId && (
        <Select required label={ru ? "Сотрудник" : "Person"} value={userId} onChange={(e) => user(e.target.value)}>
          <option value="">—</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      )}
      <Input
        required
        label={ru ? "Номер карточки" : "Issue key"}
        placeholder={ticketKeyExample}
        maxLength={40}
        value={key}
        onChange={(e) => ticket(e.target.value)}
      />
      <Select label={ru ? "Действие" : "Action"} value={right} onChange={(e) => select(e.target.value as Right)}>
        {cardActions.map((r) => (
          <option key={r} value={r}>
            {rightLabel(r, ru, t)}
          </option>
        ))}
      </Select>
      <div>
        <Button type="submit" disabled={!userId || !key.trim()} loading={check.isFetching}>
          {ru ? "Проверить право" : "Check permission"}
        </Button>
      </div>
      <Notice
        error={check.error && submitted === query ? errorText(check.error) : null}
        onDismiss={() => submit(null)}
      />
      {result && (
        <div role="status">
          <strong>{result.allowed ? (ru ? "Разрешено" : "Allowed") : ru ? "Запрещено" : "Denied"}</strong>
          {result.level === "title" && <p>{ru ? "Видно только название" : "Title only"}</p>}
          {result.reasons.map((reason) => (
            <p key={reason}>{reasons[reason]}</p>
          ))}
          {spaceId && !!result.roleNames?.length && <p>{result.roleNames.join(" · ")}</p>}
          {suggestion && (
            <div className="form-stack">
              <p>{ru ? "Дополнительно во всём пространстве" : "Adds across the entire space"}</p>
              <ul>
                {suggestion.additional.map((action) => (
                  <li key={action}>{rightLabel(action, ru, t)}</li>
                ))}
              </ul>
              <Button type="button" disabled={pending} onClick={() => onAddRole?.(suggestion.role.id)}>
                {ru
                  ? "Назначить роль «" + roleLabel(suggestion.role, ru) + "»"
                  : "Assign " + roleLabel(suggestion.role, ru)}
              </Button>
            </div>
          )}
          {result.grants.length > 0 && (
            <>
              <p>{ru ? "Подходящие назначения" : "Matching grants"}</p>
              <ul>
                {result.grants.map((g) => (
                  <li key={g.id}>
                    {text.subject(g)} → <strong>{g.profileName}</strong> · {text.place(g)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </form>
  );
}

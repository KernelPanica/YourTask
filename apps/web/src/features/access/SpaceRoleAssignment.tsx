import type { DirectoryRole, RoleChange, RoleDestination, RolePerson, Space } from "@yourtask/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client";
import { Button, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import { roleLabel } from "./labels";

interface Props {
  person: RolePerson;
  roles: DirectoryRole[];
  spaces: Pick<Space, "id" | "name">[];
  onSaved: () => Promise<void>;
}

export function assignRoles(changes: RoleChange[]) {
  return api<void>("/api/v1/access/roles", { method: "PUT", body: JSON.stringify({ changes }) });
}

/** Already inherited roles must not silently become permanent personal grants. */
export function hasRole(person: Pick<RolePerson, "roleIds" | "inheritedIds">, id: string) {
  return person.roleIds.includes(id) || person.inheritedIds.includes(id);
}

export function SpaceRoleAssignment({ person, roles, spaces, onSaved }: Props) {
  const ru = useI18n().locale === "ru";
  const explain = useErrorText();
  const [open, toggle] = useState(false);
  const [id, select] = useState("");
  const [selected, choose] = useState<string[]>([]);
  // Keep the exact role sets that were reviewed. Concurrent edits must yield a
  // conflict, never silently change the payload of the confirmation.
  const [preview, review] = useState<RoleChange[] | null>(null);
  const options = useQuery({
    queryKey: ["access", "eligible", person.id],
    queryFn: ({ signal }) =>
      api<{ items: RoleDestination[] }>("/api/v1/access/roles/eligible?userId=" + encodeURIComponent(person.id), {
        signal,
      }),
    enabled: open && !preview,
  });
  const reset = () => {
    toggle(false);
    review(null);
    choose([]);
    select("");
  };
  const save = useMutation({
    mutationFn: assignRoles,
    onSuccess: async () => {
      reset();
      await onSaved();
    },
  });
  if (!person.canManage || !person.active || spaces.length < 2) return null;
  if (!open)
    return (
      <Button
        variant="secondary"
        onClick={() => {
          save.reset();
          toggle(true);
        }}
      >
        {ru ? "Назначить в нескольких пространствах" : "Assign across spaces"}
      </Button>
    );
  const destinations = options.data?.items ?? [];
  const eligible = destinations.filter((item) => item.assignableIds.includes(id));
  const candidates = roles.filter((r) => !r.custom && r.canAssign);
  const chosen = candidates.find((r) => r.id === id);
  const changes = eligible
    .filter((item) => selected.includes(item.spaceId) && !hasRole(item, id))
    .map((item) => ({
      userId: person.id,
      spaceId: item.spaceId,
      expected: item.roleIds,
      roleIds: [...item.roleIds, id],
    }));
  const role = chosen ? roleLabel(chosen, ru) : "";
  return (
    <form
      className="form-stack role-batch"
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        if (preview) save.mutate(preview);
        else if (chosen && changes.length) review(changes);
      }}
    >
      {preview ? (
        <div className="role-group">
          <strong>
            {person.name} · {role}
          </strong>
          <p>{ru ? "Добавить роль в пространствах" : "Add this role in"}</p>
          <ul>
            {preview.map((change) => (
              <li key={change.spaceId}>{spaces.find((s) => s.id === change.spaceId)?.name}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <Select
            label={ru ? "Добавить роль" : "Add role"}
            value={id}
            onChange={(event) => {
              select(event.target.value);
              choose([]);
            }}
          >
            <option value="">{ru ? "Выберите роль" : "Choose role"}</option>
            {candidates.map((r) => (
              <option key={r.id} value={r.id}>
                {roleLabel(r, ru)}
              </option>
            ))}
          </Select>
          {options.isPending && (
            <p role="status">{ru ? "Проверяем доступные пространства…" : "Checking eligible spaces…"}</p>
          )}
          <Notice error={options.error ? explain(options.error) : null} onDismiss={() => void options.refetch()} />
          {chosen &&
            options.isSuccess &&
            (eligible.length ? (
              <fieldset>
                <legend>{ru ? "Пространства" : "Spaces"}</legend>
                {spaces.map((space) => {
                  const item = eligible.find((candidate) => candidate.spaceId === space.id);
                  if (!item) return null;
                  const held = hasRole(item, id);
                  return (
                    <label className="role-option" key={space.id}>
                      <input
                        type="checkbox"
                        checked={held || selected.includes(space.id)}
                        disabled={held}
                        onChange={(e) =>
                          choose(e.target.checked ? [...selected, space.id] : selected.filter((s) => s !== space.id))
                        }
                      />
                      <span>
                        {space.name}
                        {held && <small>{ru ? "Роль уже есть" : "Role already assigned"}</small>}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            ) : (
              <p>{ru ? "Нет доступных пространств для этой роли." : "No eligible spaces for this role."}</p>
            ))}
          {chosen && !!changes.length && (
            <p className="ui-field__hint">
              {ru
                ? "Все назначения сохранятся одновременно. Текущие роли сохранятся."
                : "All assignments are saved together. Existing roles are kept."}
            </p>
          )}
        </>
      )}
      <Notice error={save.error ? explain(save.error) : null} onDismiss={() => save.reset()} />
      <div className="page-actions">
        <Button
          type="submit"
          loading={save.isPending}
          disabled={!preview && (!changes.length || !chosen || !options.isSuccess)}
        >
          {preview
            ? ru
              ? "Подтвердить назначения"
              : "Confirm assignments"
            : ru
              ? "Посмотреть изменения"
              : "Review changes"}
        </Button>
        <Button
          type="button"
          disabled={save.isPending}
          variant="ghost"
          onClick={() => {
            if (preview) {
              review(null);
              save.reset();
              void options.refetch();
            } else reset();
          }}
        >
          {preview ? (ru ? "Назад" : "Back") : ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </form>
  );
}

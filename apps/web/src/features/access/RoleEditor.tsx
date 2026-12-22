import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Drawer } from "@yourworkspace/ui";
import { WORKING_RIGHTS, type DirectoryRole, type RolePerson, type ProfileRights } from "@yourtask/contracts";
import { api } from "../../api/client";
import { Button, Input, Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { rightLabel, roleLabel } from "./labels";
import { Notice, useErrorText } from "../directory/shared";

export function RoleEditor({
  spaceId,
  role,
  roles,
  assignTo,
  onClose,
  onSaved,
}: {
  spaceId: string;
  role: DirectoryRole | null;
  roles: DirectoryRole[];
  assignTo: RolePerson | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const ru = locale === "ru";
  const errorText = useErrorText();
  const [name, setName] = useState(role?.name ?? "");
  const bases = roles.filter((r) =>
    Object.entries(r.rights).every(
      ([right, scopes]) =>
        WORKING_RIGHTS.includes(right as (typeof WORKING_RIGHTS)[number]) &&
        (!scopes?.length || (scopes.length === 1 && scopes[0] === "all")),
    ),
  );
  const defaultBase = bases.find((r) => r.key === "reader") ?? bases[0];
  const [baseId, setBaseId] = useState(defaultBase?.id ?? "");
  const [rights, setRights] = useState<ProfileRights>(role?.rights ?? defaultBase?.rights ?? { view: ["all"] });
  const save = useMutation({
    mutationFn: () =>
      api(`/api/v1/access/roles/profiles${role ? `/${encodeURIComponent(role.id)}` : ""}`, {
        method: role ? "PATCH" : "POST",
        body: JSON.stringify({
          spaceId,
          name: name.trim(),
          rights,
          ...(!role && assignTo ? { assignTo: { userId: assignTo.id, expected: assignTo.roleIds } } : {}),
          ...(role ? { expected: { name: role.name, rights: role.rights } } : {}),
        }),
      }),
    onSuccess: onSaved,
  });
  return (
    <Drawer
      open
      title={role ? (ru ? "Изменить роль" : "Edit role") : ru ? "Создать роль" : "Create role"}
      closeLabel={ru ? "Закрыть" : "Close"}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      className="access-grant-dialog role-editor-dialog"
    >
      <form
        className="form-stack role-editor-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        {assignTo && (
          <p className="role-editor-recipient">
            {ru ? "Кому" : "For"} · {assignTo.name}
          </p>
        )}
        <Input
          required
          label={ru ? "Название роли" : "Role name"}
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {!role && (
          <Select
            label={ru ? "На основе роли" : "Based on role"}
            value={baseId}
            onChange={(e) => {
              setBaseId(e.target.value);
              setRights(bases.find((r) => r.id === e.target.value)?.rights ?? { view: ["all"] });
            }}
          >
            {bases.map((r) => (
              <option key={r.id} value={r.id}>
                {roleLabel(r, ru)}
              </option>
            ))}
          </Select>
        )}
        <p className="ui-field__hint">
          {ru
            ? "Рабочая роль действует только в этом пространстве. Просмотр включён всегда."
            : "A working role applies only to this space. Viewing is always included."}
        </p>
        <div className="role-options">
          {WORKING_RIGHTS.map((right) => (
            <label className="role-option" key={right}>
              <input
                type="checkbox"
                checked={!!rights[right]?.length}
                disabled={right === "view" || save.isPending}
                onChange={(event) => {
                  const next = { ...rights };
                  if (event.target.checked) next[right] = ["all"];
                  else delete next[right];
                  setRights(next);
                }}
              />
              <span>{rightLabel(right, ru, t)}</span>
            </label>
          ))}
        </div>
        <Notice error={save.error ? errorText(save.error) : null} onDismiss={() => save.reset()} />
        <div className="role-editor-actions">
          <Button variant="ghost" disabled={save.isPending} onClick={onClose}>
            {ru ? "Отмена" : "Cancel"}
          </Button>
          <Button type="submit" disabled={!name.trim()} loading={save.isPending}>
            {assignTo ? (ru ? "Создать и назначить" : "Create and assign") : ru ? "Сохранить" : "Save"}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

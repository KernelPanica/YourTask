import { RoleEditor } from "./RoleEditor";
import { PersonPanel } from "./PersonPanel";
import { StudioIcon } from "../../components/StudioIcon";
import { RoleCatalog, PermissionList, RoleIcon, roleTone } from "./RoleDetails";
import { useState, type ReactNode } from "react";
import { assignRoles, hasRole, SpaceRoleAssignment } from "./SpaceRoleAssignment";
import { PermissionCheck } from "./PermissionCheck";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Right, type RoleDirectory, type RolePerson, type Space, type DirectoryRole } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useMe, useSpaces, useDimensions, useDeleteGrant } from "../../api/hooks";
import { Button, Input, Select, Tabs } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { roleLabel } from "./labels";
import { Notice, useErrorText, useIsSuperadmin, canAdministerSpace } from "../directory/shared";

const directoryKey = ["access", "roles"];

type AccessTool = { id: string; label: string; content: ReactNode };

export function RolesWorkspace({ tools = [] }: { tools?: AccessTool[] } = {}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const admin = useIsSuperadmin();
  const me = useMe();
  const spaces = useSpaces();
  const [selected, select] = useState("");
  if (spaces.isPending) return <Loading />;
  if (spaces.isError)
    return tools.length ? (
      <Tabs
        aria-label={ru ? "Управление доступом" : "Manage access"}
        tabs={[
          { id: "people", label: ru ? "Участники" : "People", content: <ErrorState error={spaces.error} /> },
          ...tools,
        ]}
      />
    ) : (
      <ErrorState error={spaces.error} />
    );
  const available = spaces.data.items.filter((space) => canAdministerSpace(me.data, space) || space.canDelegate);
  const current = available.find((space) => space.id === selected) ?? available[0];
  if (!current)
    return (
      <Tabs
        aria-label={ru ? "Управление доступом" : "Manage access"}
        tabs={[
          {
            id: "people",
            label: ru ? "Участники" : "People",
            content: (
              <p>
                {ru
                  ? "Нет пространств, в которых вы можете управлять доступом."
                  : "No spaces where you can manage access."}
              </p>
            ),
          },
          ...tools,
        ]}
      />
    );
  return (
    <div className="form-stack">
      <div className={admin ? "role-toolbar role-toolbar--admin" : "role-toolbar"}>
        <Select
          label={ru ? "Пространство" : "Space"}
          value={current.id}
          onChange={(event) => select(event.target.value)}
        >
          {available.map((space) => (
            <option key={space.id} value={space.id}>
              {space.name}
            </option>
          ))}
        </Select>
        {admin && (
          <SpacePolicy
            key={`policy-${current.id}-${current.accessPolicy}`}
            spaceId={current.id}
            policy={current.accessPolicy ?? "open"}
          />
        )}
      </div>
      <SpacePeople key={current.id} spaceId={current.id} spaces={available} tools={tools} />
    </div>
  );
}

function SpacePeople({ spaceId, spaces, tools }: { spaceId: string; spaces: Space[]; tools: AccessTool[] }) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const me = useMe();
  const client = useQueryClient();
  const dimensions = useDimensions();
  const revoke = useDeleteGrant();
  const [revokeId, confirmRevoke] = useState("");
  const [adminConfirmation, confirmAdmin] = useState(false);
  const errorText = useErrorText();
  const directory = useQuery({
    queryKey: [...directoryKey, spaceId],
    queryFn: ({ signal }) =>
      api<RoleDirectory>(`/api/v1/access/roles?spaceId=${encodeURIComponent(spaceId)}`, { signal }),
  });
  const [query, search] = useState("");
  const [filter, filterRole] = useState("");
  const [personId, selectPerson] = useState("");
  const [editing, editRole] = useState<DirectoryRole | "new" | null>(null);
  const [selectedPeople, setSelectedPeople] = useState<string[]>([]);
  const [groupRole, setGroupRole] = useState("");
  const [groupReview, setGroupReview] = useState(false);
  const [createFor, setCreateFor] = useState<RolePerson | null>(null);
  const [feedback, notify] = useState("");
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["access"] }),
      client.invalidateQueries({ queryKey: ["spaces"] }),
    ]);
  const pmClaim = useMutation({
    mutationFn: (expected: boolean) =>
      api<void>("/api/v1/access/roles/pm-claim", {
        method: "PUT",
        body: JSON.stringify({ spaceId, expected, enabled: !expected }),
      }),
    onSuccess: async () => {
      await client.invalidateQueries();
      notify(ru ? "Право ПМа сохранено" : "PM permission saved");
    },
    onError: () => {
      void directory.refetch();
    },
  });
  const assign = useMutation({
    mutationFn: (input: { person: RolePerson; roleIds: string[] }) =>
      assignRoles([{ spaceId, userId: input.person.id, expected: input.person.roleIds, roleIds: input.roleIds }]),
    onSuccess: async () => {
      notify(ru ? "Роли сохранены" : "Roles saved");
      await refresh();
    },
  });
  const groupAssign = useMutation({
    mutationFn: assignRoles,
    onSuccess: async () => {
      setSelectedPeople([]);
      setGroupReview(false);
      setGroupRole("");
      notify(ru ? "Роли сохранены" : "Roles saved");
      await refresh();
    },
  });
  const administrator = useMutation({
    mutationFn: (person: RolePerson) =>
      api<void>("/api/v1/access/roles/administrator", {
        method: "PUT",
        body: JSON.stringify({ userId: person.id, expected: !!person.administrator, enabled: !person.administrator }),
      }),
    onSuccess: async (_, person) => {
      confirmAdmin(false);
      await client.invalidateQueries();
      notify(
        person.administrator
          ? ru
            ? "Роль администратора снята"
            : "Administrator role removed"
          : ru
            ? "Роль администратора назначена"
            : "Administrator role assigned",
      );
    },
  });
  const remove = useMutation({
    mutationFn: (role: DirectoryRole) =>
      api<void>(`/api/v1/access/roles/profiles/${encodeURIComponent(role.id)}?spaceId=${encodeURIComponent(spaceId)}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      notify(ru ? "Роль удалена" : "Role deleted");
      await refresh();
    },
  });
  if (directory.isPending) return <Loading />;
  if (directory.isError)
    return tools.length ? (
      <Tabs
        aria-label={ru ? "Управление доступом" : "Manage access"}
        tabs={[
          { id: "people", label: ru ? "Участники" : "People", content: <ErrorState error={directory.error} /> },
          ...tools,
        ]}
      />
    ) : (
      <ErrorState error={directory.error} />
    );
  const data = directory.data;
  const roles = [...data.roles].sort((a, b) => b.rank - a.rank);
  const person = data.people.find((item) => item.id === personId);
  const visible = data.people.filter(
    (item) =>
      `${item.name} ${item.login}`.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()) &&
      (!filter ||
        [...item.roleIds, ...item.inheritedIds, ...(item.scoped ?? []).map((grant) => grant.roleId)].includes(filter)),
  );
  const groupChanges = data.people
    .filter((p) => selectedPeople.includes(p.id) && p.canManage && p.active && !hasRole(p, groupRole))
    .map((p) => ({ spaceId, userId: p.id, expected: p.roleIds, roleIds: [...p.roleIds, groupRole] }));
  const roleName = (id: string) => {
    const role = roles.find((item) => item.id === id);
    return role ? roleLabel(role, ru) : ru ? "Недоступная роль" : "Unavailable role";
  };
  const roleList = (
    <div className="form-stack">
      <div className="access-grants__toolbar">
        <p className="ui-field__hint">
          {ru
            ? "Лид → ПМ → рабочие роли. Права нескольких ролей складываются."
            : "Lead → PM → working roles. Permissions from multiple roles are combined."}
        </p>
        {data.canDesign && <Button onClick={() => editRole("new")}>{ru ? "Создать роль" : "Create role"}</Button>}
      </div>
      <RoleCatalog
        roles={roles}
        pmClaim={{
          enabled: data.pmClaimUnassigned,
          pending: pmClaim.isPending,
          ...(data.canDesign ? { toggle: () => pmClaim.mutate(data.pmClaimUnassigned) } : {}),
        }}
        edit={editRole}
        remove={(role) => remove.mutate(role)}
        removing={remove.isPending ? remove.variables?.id : undefined}
      />
    </div>
  );
  return (
    <div className={`form-stack roles-workspace${person ? " roles-workspace--selected" : ""}`}>
      <Notice
        error={pmClaim.error ? errorText(pmClaim.error) : remove.error ? errorText(remove.error) : null}
        onDismiss={() => {
          pmClaim.reset();
          assign.reset();
          remove.reset();
        }}
      />
      <p role="status" className="role-feedback">
        {!person && feedback}
      </p>
      <Tabs
        defaultValue="people"
        onValueChange={(tab) => {
          if (tab !== "people") {
            selectPerson("");
            confirmAdmin(false);
            confirmRevoke("");
            notify("");
          }
        }}
        aria-label={ru ? "Управление доступом" : "Manage access"}
        tabs={[
          {
            id: "people",
            label: `${ru ? "Участники" : "People"} · ${data.people.length}`,
            content: (
              <div className="form-stack">
                <div className="role-search">
                  <Input
                    type="search"
                    label={ru ? "Имя или логин" : "Name or login"}
                    value={query}
                    onChange={(event) => search(event.target.value)}
                  />
                  <Select
                    label={ru ? "Роль" : "Role"}
                    value={filter}
                    onChange={(event) => filterRole(event.target.value)}
                  >
                    <option value="">{ru ? "Все роли" : "All roles"}</option>
                    {roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {roleLabel(role, ru)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="role-roster-heading">
                  <span>{ru ? "Сотрудник" : "Person"}</span>
                  <span>{ru ? "Роли" : "Roles"}</span>
                </div>
                {selectedPeople.length > 0 && (
                  <section
                    className="role-group form-stack"
                    aria-label={ru ? "Назначить группе" : "Assign to selected people"}
                  >
                    <strong>
                      {ru ? "Выбрано" : "Selected"}: {selectedPeople.length}
                    </strong>
                    <Select
                      label={ru ? "Добавить роль группе" : "Add role to selection"}
                      value={groupRole}
                      onChange={(e) => {
                        setGroupRole(e.target.value);
                        setGroupReview(false);
                      }}
                    >
                      <option value="">{ru ? "Выберите роль" : "Choose role"}</option>
                      {roles
                        .filter((r) => r.canAssign)
                        .map((r) => (
                          <option value={r.id} key={r.id}>
                            {roleLabel(r, ru)}
                          </option>
                        ))}
                    </Select>
                    {!groupReview ? (
                      <Button disabled={!groupRole} onClick={() => setGroupReview(true)}>
                        {ru ? "Посмотреть изменения" : "Review changes"}
                      </Button>
                    ) : (
                      <>
                        {data.people
                          .filter((p) => selectedPeople.includes(p.id))
                          .map((p) => {
                            const added = roles.find((r) => r.id === groupRole);
                            const gained = Object.fromEntries(
                              Object.entries(added?.rights ?? {}).filter(([right, scopes]) =>
                                scopes?.some(
                                  (scope) =>
                                    !p.rights[right as Right]?.includes("all") &&
                                    !p.rights[right as Right]?.includes(scope),
                                ),
                              ),
                            );
                            return (
                              <div key={p.id}>
                                <strong>{p.name}</strong>
                                <p>
                                  {p.roleIds.includes(groupRole) || p.inheritedIds.includes(groupRole)
                                    ? ru
                                      ? "Роль уже назначена"
                                      : "Role already assigned"
                                    : `${ru ? "Добавится" : "Add"}: ${roleName(groupRole)}`}
                                </p>
                                {Object.keys(gained).length ? (
                                  <PermissionList rights={gained} />
                                ) : (
                                  <small>
                                    {ru ? "Доступные действия не изменятся" : "Available actions stay the same"}
                                  </small>
                                )}
                              </div>
                            );
                          })}
                        <Notice
                          error={groupAssign.error ? errorText(groupAssign.error) : null}
                          onDismiss={() => groupAssign.reset()}
                        />
                        <Button
                          loading={groupAssign.isPending}
                          disabled={!groupChanges.length}
                          onClick={() => groupAssign.mutate(groupChanges)}
                        >
                          {ru ? "Подтвердить назначения" : "Confirm assignments"}
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setSelectedPeople([]);
                        setGroupReview(false);
                      }}
                    >
                      {ru ? "Отмена" : "Cancel"}
                    </Button>
                  </section>
                )}
                <ul className="role-people">
                  {visible.map((item) => (
                    <li key={item.id} className={personId === item.id ? "is-selected" : undefined}>
                      <input
                        type="checkbox"
                        aria-label={`${ru ? "Выбрать" : "Select"} ${item.name}`}
                        disabled={
                          !item.canManage ||
                          !item.active ||
                          groupAssign.isPending ||
                          (selectedPeople.length >= 100 && !selectedPeople.includes(item.id))
                        }
                        checked={selectedPeople.includes(item.id)}
                        onChange={(e) => {
                          setSelectedPeople(
                            e.target.checked
                              ? [...selectedPeople, item.id]
                              : selectedPeople.filter((id) => id !== item.id),
                          );
                          setGroupReview(false);
                        }}
                      />
                      <button
                        type="button"
                        className="role-person"
                        aria-label={[
                          item.name,
                          item.login,
                          ...[...new Set([...item.roleIds, ...item.inheritedIds])].map(roleName),
                          ...(item.administrator ? [ru ? "Администратор YourTask" : "YourTask administrator"] : []),
                        ].join(" · ")}
                        onClick={() => {
                          selectPerson(item.id);
                          setCreateFor(null);
                          confirmAdmin(false);
                          administrator.reset();
                          assign.reset();
                          notify("");
                        }}
                      >
                        <span className="role-avatar" aria-hidden="true">
                          {item.name
                            .split(" ")
                            .map((word) => word[0])
                            .slice(0, 2)
                            .join("")}
                        </span>
                        <span className="role-person__name">
                          <strong>{item.name}</strong>
                          <small>
                            {item.login}
                            {!item.active ? (ru ? " · Неактивен" : " · Inactive") : ""}
                          </small>
                        </span>
                        <span className="role-chips">
                          {item.administrator &&
                            ![...item.roleIds, ...item.inheritedIds].some((id) =>
                              roles.some((role) => role.id === id && role.system && role.key === "administrator"),
                            ) && (
                              <span className="role-chip">
                                {ru ? "Администратор YourTask" : "YourTask administrator"}
                              </span>
                            )}
                          {[...new Set([...item.roleIds, ...item.inheritedIds])].map((id) => (
                            <span
                              className={`role-chip role-tone--${roleTone(roles.find((r) => r.id === id))}`}
                              key={id}
                            >
                              <RoleIcon role={roles.find((r) => r.id === id)} />
                              {roleName(id)}
                              {item.inheritedIds.includes(id) ? " ↳" : ""}
                            </span>
                          ))}
                          {!!item.scoped?.length && (
                            <span className="role-chip">
                              {ru ? "С ограничениями" : "Scoped"} · {item.scoped.length}
                            </span>
                          )}
                          {!item.roleIds.length &&
                            !item.inheritedIds.length &&
                            !item.scoped?.length &&
                            !item.administrator && <small>{ru ? "Без ролей" : "No roles"}</small>}
                        </span>
                        <StudioIcon name="CaretRight" size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
                {!visible.length && <p role="status">{ru ? "Участники не найдены" : "No matching people"}</p>}
              </div>
            ),
          },
          { id: "roles", label: ru ? "Роли и иерархия" : "Roles and hierarchy", content: roleList },
          ...tools,
        ]}
      />
      {person && !editing && (
        <PersonPanel key={person.id} onClose={() => selectPerson("")} title={person.name}>
          <p className="ui-field__hint">{person.login}</p>
          <div className="role-pane-heading">
            <h3>{ru ? "Роли в пространстве" : "Roles in this space"}</h3>
            {data.canDesign && person.active && person.canManage && (
              <Button
                variant="ghost"
                aria-label={ru ? "Создать и назначить роль" : "Create and assign role"}
                onClick={() => {
                  setCreateFor(person);
                  editRole("new");
                }}
              >
                <StudioIcon name="Plus" size={18} />
              </Button>
            )}
          </div>
          <div className="role-options">
            {roles
              .filter(
                (role) => role.canAssign || person.roleIds.includes(role.id) || person.inheritedIds.includes(role.id),
              )
              .map((role) => {
                const direct = person.roleIds.includes(role.id);
                const inherited = person.inheritedIds.includes(role.id);
                const locked = person.lockedIds.includes(role.id);
                return (
                  <label key={role.id} className={`role-option role-tone--${roleTone(role)}`}>
                    <RoleIcon role={role} />
                    <input
                      type="checkbox"
                      checked={direct || inherited}
                      disabled={
                        assign.isPending ||
                        !person.canManage ||
                        !role.canAssign ||
                        locked ||
                        (inherited && !direct) ||
                        (!person.active && !direct)
                      }
                      onChange={(event) =>
                        assign.mutate({
                          person,
                          roleIds: event.target.checked
                            ? [...person.roleIds, role.id]
                            : person.roleIds.filter((id) => id !== role.id),
                        })
                      }
                    />
                    <span>
                      {roleLabel(role, ru)}
                      {inherited || locked ? (
                        <small>
                          {inherited
                            ? ru
                              ? "Через группу или общее назначение"
                              : "Via group or shared assignment"
                            : ru
                              ? "От администратора или лида"
                              : "From an administrator or lead"}
                        </small>
                      ) : null}
                    </span>
                  </label>
                );
              })}
          </div>
          <Notice error={assign.error ? errorText(assign.error) : null} onDismiss={() => assign.reset()} />
          <p role="status">{assign.isPending ? (ru ? "Сохранение…" : "Saving…") : feedback}</p>
          <SpaceRoleAssignment
            person={person}
            roles={roles}
            spaces={spaces}
            onSaved={async () => {
              notify(ru ? "Роль назначена в выбранных пространствах" : "Role assigned in selected spaces");
              await refresh();
            }}
          />
          {!!person.scoped?.length && (
            <section className="form-stack role-scoped" aria-label={ru ? "Роли с ограничениями" : "Scoped roles"}>
              <h3>{ru ? "Роли с ограничениями" : "Scoped roles"}</h3>
              <p className="ui-field__hint">
                {ru
                  ? "Эти назначения действуют только в указанной области."
                  : "These assignments apply only within the listed scope."}
              </p>
              {person.scoped.map((grant) => (
                <div className="form-stack role-scoped-grant" key={grant.grantId}>
                  <strong>{roleName(grant.roleId)}</strong>
                  <p>
                    {[
                      grant.restrictedBranch
                        ? ru
                          ? "Ограниченная ветка"
                          : "Restricted branch"
                        : grant.branchKey
                          ? `${ru ? "Ветка" : "Branch"}: ${grant.branchKey}`
                          : null,
                      grant.global ? (ru ? "Все открытые пространства" : "All open spaces") : null,
                      grant.fieldKey
                        ? `${dimensions.data?.items.find((field) => field.key === grant.fieldKey)?.name ?? (ru ? "Поле" : "Field")}: ${grant.fieldValueName ?? (ru ? "Значение недоступно" : "Value unavailable")}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || (ru ? "Ограниченная область" : "Restricted scope")}
                  </p>
                  <small>
                    {grant.personal
                      ? ru
                        ? "Личное назначение"
                        : "Personal assignment"
                      : ru
                        ? "Через группу или общее назначение"
                        : "Via group or shared assignment"}
                    {!grant.canRevoke ? (ru ? " · Только чтение" : " · Read only") : ""}
                  </small>
                  {grant.canRevoke &&
                    (revokeId === grant.grantId ? (
                      <div
                        className="form-stack"
                        role="group"
                        aria-label={ru ? "Подтверждение отзыва" : "Confirm revocation"}
                      >
                        <p>
                          {ru
                            ? "Отозвать это назначение роли в указанной области?"
                            : "Revoke this role assignment within the listed scope?"}
                        </p>
                        <Button
                          loading={revoke.isPending}
                          onClick={() =>
                            revoke.mutate(grant.grantId, {
                              onSuccess: () => {
                                confirmRevoke("");
                                notify(ru ? "Назначение отозвано" : "Assignment revoked");
                              },
                            })
                          }
                        >
                          {ru ? "Подтвердить отзыв" : "Confirm revocation"}
                        </Button>
                        <Button variant="ghost" disabled={revoke.isPending} onClick={() => confirmRevoke("")}>
                          {ru ? "Отмена" : "Cancel"}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          revoke.reset();
                          confirmRevoke(grant.grantId);
                        }}
                      >
                        {ru ? "Отозвать назначение" : "Revoke assignment"}
                      </Button>
                    ))}
                </div>
              ))}
              <Notice error={revoke.error ? errorText(revoke.error) : null} onDismiss={() => revoke.reset()} />
            </section>
          )}
          <h3>{ru ? "Что доступно во всём пространстве" : "Space-wide permissions"}</h3>
          <PermissionList rights={person.rights} />
          {person.active && (
            <details>
              <summary>{ru ? "Проверить на карточке" : "Check on an issue"}</summary>
              <PermissionCheck
                key={person.id}
                pending={assign.isPending}
                personId={person.id}
                spaceId={spaceId}
                person={person}
                roles={roles}
                onAddRole={(roleId: string) =>
                  assign.mutate({ person, roleIds: [...new Set([...person.roleIds, roleId])] })
                }
              />
            </details>
          )}
          {data.canAssignAdmin &&
            person.canAssignAdministrator &&
            person.id !== me.data?.user.id &&
            (person.active || person.administrator) && (
              <section className="form-stack role-global-admin">
                <h3>{ru ? "Администратор YourTask" : "YourTask administrator"}</h3>
                <p className="ui-field__hint">
                  {ru
                    ? "Управляет всеми обычными пространствами. Настройки сервера остаются у суперадмина."
                    : "Manages business settings across all ordinary spaces. System settings require a superadmin."}
                </p>
                {!adminConfirmation && (
                  <Button variant="secondary" onClick={() => confirmAdmin(true)}>
                    {person.administrator
                      ? ru
                        ? "Снять администратора"
                        : "Remove administrator"
                      : ru
                        ? "Назначить администратором"
                        : "Assign administrator"}
                  </Button>
                )}
                {adminConfirmation && (
                  <div
                    className="role-admin-prompt"
                    role="group"
                    aria-label={ru ? "Подтверждение назначения" : "Confirm administrator change"}
                  >
                    <p>
                      {ru
                        ? "Изменить глобальные права этого пользователя во всех обычных пространствах?"
                        : "Change this person's global permissions across all ordinary spaces?"}
                    </p>
                    <Button loading={administrator.isPending} onClick={() => administrator.mutate(person)}>
                      {ru ? "Подтвердить" : "Confirm"}
                    </Button>
                    <Button variant="ghost" onClick={() => confirmAdmin(false)}>
                      {ru ? "Отмена" : "Cancel"}
                    </Button>
                  </div>
                )}
                <Notice
                  error={administrator.error ? errorText(administrator.error) : null}
                  onDismiss={() => administrator.reset()}
                />
              </section>
            )}
        </PersonPanel>
      )}
      {editing && (
        <RoleEditor
          spaceId={spaceId}
          roles={roles}
          assignTo={createFor}
          role={editing === "new" ? null : editing}
          onClose={() => {
            editRole(null);
            setCreateFor(null);
          }}
          onSaved={async () => {
            editRole(null);
            setCreateFor(null);
            notify(ru ? "Роль сохранена" : "Role saved");
            await refresh();
          }}
        />
      )}
    </div>
  );
}

function SpacePolicy({ spaceId, policy }: { spaceId: string; policy: "open" | "pm" | "direct" }) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const client = useQueryClient();
  const errorText = useErrorText();
  const [next, setNext] = useState(policy);
  const [confirmed, confirm] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api<void>("/api/v1/access/roles/policy", {
        method: "PUT",
        body: JSON.stringify({ spaceId, policy: next, expected: policy }),
      }),
    onSuccess: () => client.invalidateQueries(),
  });
  return (
    <details className="access-grant__restrictions">
      <summary>{ru ? "Защита пространства" : "Space protection"}</summary>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmed && next !== policy) save.mutate();
        }}
      >
        <Select
          label={ru ? "Правила назначений" : "Assignment policy"}
          value={next}
          onChange={(event) => {
            setNext(event.target.value as typeof policy);
            confirm(false);
          }}
        >
          <option value="open">{ru ? "Обычные правила доступа" : "Normal access rules"}</option>
          <option value="pm">{ru ? "Только защищённые назначения ПМов" : "Protected PM assignments only"}</option>
          <option value="direct">
            {ru ? "Только защищённые личные назначения" : "Protected personal assignments only"}
          </option>
        </Select>
        <p className="ui-field__hint">
          {ru
            ? "Обычные правила не открывают публичный доступ. Защита приостанавливает обычные назначения. При возврате к обычным правилам прежние назначения снова начнут действовать."
            : "Normal rules do not enable public access. Protection suspends ordinary assignments. Returning to normal rules reactivates existing assignments."}
        </p>
        {next !== policy && (
          <label className="role-option">
            <input type="checkbox" checked={confirmed} onChange={(event) => confirm(event.target.checked)} />
            <span>
              {ru ? "Подтверждаю изменение доступа участников" : "I confirm the change to participant access"}
            </span>
          </label>
        )}
        <Notice error={save.error ? errorText(save.error) : null} onDismiss={() => save.reset()} />
        <Button type="submit" disabled={next === policy || !confirmed} loading={save.isPending}>
          {ru ? "Изменить защиту" : "Change protection"}
        </Button>
      </form>
    </details>
  );
}

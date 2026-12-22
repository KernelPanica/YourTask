import { StudioIcon } from "../../components/StudioIcon";
import type { ProfileRights, Right, DirectoryRole } from "@yourtask/contracts";
import { useI18n, type MessageKey } from "../../i18n";
import { rightLabel, roleLabel } from "./labels";
import { Button } from "../../components/ui";

export function PermissionList({ rights }: { rights: ProfileRights }) {
  const { locale, t } = useI18n();
  const entries = Object.entries(rights).filter(([, scopes]) => scopes?.length);
  return entries.length ? (
    <ul className="role-rights">
      {entries.map(([right, scopes]) => (
        <li key={right}>
          <StudioIcon name="Check" size={14} />
          {rightLabel(right as Right, locale === "ru", t)}
          {!scopes?.includes("all") && (
            <small> · {scopes?.map((scope) => t(`access.scope.${scope}` as MessageKey)).join(", ")}</small>
          )}
        </li>
      ))}
    </ul>
  ) : (
    <p>{locale === "ru" ? "Нет прав" : "No permissions"}</p>
  );
}

export function roleTone(role?: DirectoryRole | undefined) {
  if (!role) return "reader";
  if (!role.system) return "custom";
  if (role.key.includes("lead")) return "lead";
  if (role.key.includes("pm")) return "pm";
  return role.key;
}
export function RoleIcon({ role }: { role?: DirectoryRole | undefined }) {
  const tone = roleTone(role);
  const name =
    tone === "reader"
      ? "AddressBook"
      : tone === "observer"
        ? "ChatCircle"
        : tone === "pm"
          ? "UsersThree"
          : tone === "lead"
            ? "UserCircle"
            : tone === "custom"
              ? "PencilSimple"
              : tone.includes("admin")
                ? "ShieldCheck"
                : "User";
  return <StudioIcon name={name} size={16} />;
}

// Hierarchy and system settings are separate from the per-ticket rights below.
const responsibilities: Record<string, [string, string]> = {
  superadmin: [
    "Настраивает систему и назначает администраторов",
    "Manages system settings and appoints administrators",
  ],
  administrator: [
    "Управляет YourTask и назначает лидов. Системные настройки закрыты",
    "Manages YourTask and appoints leads. System settings are restricted",
  ],
  space_admin: ["Управляет одним пространством", "Manages a single space"],
  guild_lead: [
    "Настраивает пространство, создаёт роли и назначает ПМов",
    "Configures the space, creates roles and appoints PMs",
  ],
  team_pm: [
    "Управляет карточками своих фичекоманд и назначает рабочие роли",
    "Manages cards in teams they lead and assigns working roles",
  ],
  member: [
    "Создаёт, правит и архивирует карточки, меняет статус, комментирует и добавляет файлы",
    "Creates, edits and archives cards, changes status, comments and attaches files",
  ],
};
export function RoleCatalog({
  roles,
  pmClaim,
  edit,
  remove,
  removing,
}: {
  roles: DirectoryRole[];
  pmClaim: { enabled: boolean; pending: boolean; toggle?: () => void };
  edit: (role: DirectoryRole) => void;
  remove: (role: DirectoryRole) => void;
  removing: string | undefined;
}) {
  const { locale, t } = useI18n();
  const ru = locale === "ru";
  return (
    <ul className="role-catalog">
      {roles.map((role) => {
        const rights = Object.entries(role.rights)
          .filter(([, scopes]) => scopes?.length)
          .map(([key]) => key as Right);
        const responsibility = role.system ? responsibilities[role.key]?.[ru ? 0 : 1] : undefined;
        const summary = rights
          .slice(0, 4)
          .map((right) => {
            const scopes = role.rights[right];
            const label = rightLabel(right, ru, t);
            return scopes?.includes("all")
              ? label
              : label + " (" + scopes?.map((scope) => t(`access.scope.${scope}` as MessageKey)).join(", ") + ")";
          })
          .join(" · ");
        const extra = rights.length - 4;
        return (
          <li key={role.id}>
            <details>
              <summary>
                <span className={`role-catalog__icon role-tone--${roleTone(role)}`}>
                  <RoleIcon role={role} />
                </span>
                <span>
                  <strong>{roleLabel(role, ru)}</strong>
                  <span className="role-catalog__hint">
                    {responsibility || summary || (ru ? "Нет прав" : "No permissions")}
                    {!responsibility && extra > 0 && (ru ? " · ещё " + extra : " · " + extra + " more")}
                  </span>
                </span>
                <span className="role-catalog__count">
                  <StudioIcon name="UsersThree" size={16} />
                  <span className="visually-hidden">{ru ? "Участники" : "People"} </span>
                  {role.count}
                </span>
                <StudioIcon name="CaretRight" size={16} />
              </summary>
              {role.system && role.key === "team_pm" && (
                <label className="role-claim-option">
                  <input
                    type="checkbox"
                    checked={pmClaim.enabled}
                    onChange={pmClaim.toggle}
                    disabled={pmClaim.pending || !pmClaim.toggle}
                  />
                  <span>
                    {ru ? "Забирать карточки без ФТ в свою команду" : "Claim unassigned cards for a team you manage"}
                    <small>
                      {ru
                        ? "Только в этом пространстве. Назначенные карточки останутся в своих командах."
                        : "Only in this space. Cards already assigned keep their team."}
                    </small>
                  </span>
                </label>
              )}
              <PermissionList rights={role.rights} />
            </details>
            {(role.canEdit || role.canDelete) && (
              <div className="page-actions">
                {role.canEdit && (
                  <Button variant="secondary" onClick={() => edit(role)}>
                    {ru ? "Изменить" : "Edit"}
                  </Button>
                )}
                {role.canDelete && (
                  <Button variant="ghost" loading={removing === role.id} onClick={() => remove(role)}>
                    {ru ? "Удалить" : "Delete"}
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

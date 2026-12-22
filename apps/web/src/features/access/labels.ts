import type { AccessGrant, DirectoryRole, Right } from "@yourtask/contracts";
import { useI18n, type MessageKey } from "../../i18n";

export function rightLabel(right: Right, ru: boolean, t: (key: MessageKey) => string): string {
  const labels: Partial<Record<Right, [string, string]>> = {
    plan: ["Управлять спринтами и вехами", "Manage sprints and milestones"],
    view_absence_reason: ["Видеть причины отсутствия", "View absence reasons"],
    attach: ["Добавлять вложения", "Attach files"],
    delegate: ["Назначать рабочие роли", "Assign working roles"],
    manage_roles: ["Создавать и изменять роли", "Create and edit roles"],
    manage_types: ["Управлять типами карточек", "Manage issue types"],
    administer: ["Управлять YourTask", "Administer YourTask"],
  };
  return labels[right]?.[ru ? 0 : 1] ?? t(`access.right.${right}` as MessageKey);
}

export function roleLabel(role: DirectoryRole, ru: boolean): string {
  const names: Record<string, [string, string]> = {
    reader: ["Читатель", "Reader"],
    observer: ["Наблюдатель", "Observer"],
    member: ["Участник", "Member"],
    pm: ["ПМ", "PM"],
    team_pm: ["ПМ", "PM"],
    lead: ["Лид", "Lead"],
    guild_lead: ["Лид", "Lead"],
    administrator: ["Администратор", "Administrator"],
    space_admin: ["Администратор пространства", "Space administrator"],
    superadmin: ["Суперадмин", "Superadmin"],
  };
  return role.system && names[role.key] ? names[role.key]![ru ? 0 : 1] : role.name;
}

/** Текст выдачи: «ПМ команды Жабы × Производство × ПМ команды». */
export function useGrantText() {
  const { t } = useI18n();
  return {
    subject: (grant: AccessGrant) => {
      const kind = t(`access.subject.${grant.subject.kind}` as MessageKey);
      if (grant.subject.kind === "everyone") return kind;
      if (!grant.subject.id) return t(`access.subject.any.${grant.subject.kind}` as MessageKey);
      return `${kind}: ${grant.subject.name ?? "?"}`;
    },
    place: (grant: AccessGrant) =>
      [
        grant.place.spaceName ?? (grant.place.branchKey ? null : t("access.place.anySpace")),
        grant.place.branchKey
          ? t("access.place.branchOf", { key: grant.place.branchKey, title: grant.place.branchTitle ?? "" })
          : null,
        grant.place.fieldKey
          ? `${grant.place.fieldKey} = ${grant.place.fieldValueName ?? grant.place.fieldValue}`
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
  };
}

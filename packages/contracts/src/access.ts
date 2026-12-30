/**
 * Права и видимость (R-2.20, R-5.2; YT-08, docs/adr/0014).
 * Выдача = кто × где × профиль. Профиль — набор прав, у каждого права — области, где оно действует.
 * Здесь только чистые правила; сервер применяет их к каждому запросу.
 */

/** Отдельные права матрицы R-5.2. Системные имена — английские. */
export const RIGHTS = [
  "view",
  "comment",
  "attach",
  "create",
  "edit",
  "status",
  "close_without_completion",
  "archive",
  "assign",
  "dates",
  "move",
  "trash",
  "visibility",
  "bulk",
  "assistant",
  "boards_space",
  "boards_personal",
  "configure",
  "automation",
  "wip_override",
  "grant",
  "delegate",
  "plan",
  "view_absence_reason",
  "manage_roles",
  "manage_types",
  "administer",
  "org",
  "purge",
  "restore",
  "export",
  "directory",
  "tags",
  "frozen",
] as const;
export type Right = (typeof RIGHTS)[number];

/**
 * Где действует право внутри места выдачи:
 * - all — все тикеты места;
 * - team — тикеты своей фичекоманды;
 * - managed_team — только фичекоманды, которыми человек руководит;
 * - stream — тикеты своего стрима (колодца) в любой команде;
 * - no_team — тикеты своего стрима без фичекоманды (атомарные задачи и реквесты колодца);
 * - own — свои объекты (доски, строка справочника);
 * - own_queued — свои тикеты, пока они в очереди;
 * - own_deleted — удалённое самим человеком (корзина, YT-14).
 */
export const RIGHT_SCOPES = [
  "all",
  "team",
  "managed_team",
  "stream",
  "no_team",
  "own",
  "own_queued",
  "own_deleted",
] as const;
export type RightScope = (typeof RIGHT_SCOPES)[number];

export type ProfileRights = Partial<Record<Right, RightScope[]>>;

export type SpacePolicy = "open" | "direct" | "pm";
export interface DirectoryRole {
  id: string;
  system: boolean;
  key: string;
  name: string;
  rights: ProfileRights;
  rank: number;
  canAssign: boolean;
  canEdit: boolean;
  canDelete: boolean;
  custom: boolean;
  count: number;
}
export interface ScopedRole {
  global?: boolean;
  restrictedBranch?: boolean;
  grantId: string;
  roleId: string;
  branchKey: string | null;
  fieldKey: string | null;
  fieldValueName: string | null;
  personal: boolean;
  canRevoke: boolean;
}
export interface RolePerson {
  scoped?: ScopedRole[];
  id: string;
  name: string;
  login: string;
  active: boolean;
  canManage: boolean;
  administrator?: boolean;
  canAssignAdministrator?: boolean;
  roleIds: string[];
  inheritedIds: string[];
  lockedIds: string[];
  rights: ProfileRights;
}
export interface RoleDirectory {
  spaceId: string;
  pmClaimUnassigned: boolean;
  canDesign: boolean;
  canAssignAdmin: boolean;
  roles: DirectoryRole[];
  people: RolePerson[];
}
export interface RoleChange {
  spaceId: string;
  userId: string;
  expected: string[];
  roleIds: string[];
}
/** Preview for one person, without copying every roster to the browser. */
export interface RoleDestination {
  spaceId: string;
  roleIds: string[];
  inheritedIds: string[];
  assignableIds: string[];
}

export interface AccessProfile {
  id: string;
  key: string;
  name: string;
  rights: ProfileRights;
  /** Стандартную роль можно взять за основу. Она защищена от изменения и удаления. */
  system: boolean;
  baseRank?: number;
  /** Сколько выдач использует профиль. */
  grants: number;
}

export interface AccessProfileInput {
  name: string;
  key?: string;
  rights: ProfileRights;
}

/** Кто получает права. Динамические руководители групп допустимы только для рабочих прав. */
export const SUBJECT_KINDS = ["person", "team", "guild", "team_pm", "guild_lead", "everyone"] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export interface GrantSubject {
  kind: SubjectKind;
  /** Человек, команда или колодец. У team_pm и guild_lead пусто — «ПМ любой команды», «лид любого колодца». */
  id: string | null;
}

/** Где действуют права. Пустые части не ограничивают: всё пусто — во всех пространствах. */
export interface GrantPlace {
  spaceId: string | null;
  /** Ветка: тикет и все его потомки. */
  branchKey: string | null;
  /** Значение измерения: системное имя поля и значение (id команды, колодца или варианта). */
  fieldKey: string | null;
  fieldValue: string | null;
}

export interface AccessGrant {
  id: string;
  /** name — имя человека, команды или колодца; null у «все» и «любой команды / колодца». */
  subject: GrantSubject & { name: string | null };
  place: GrantPlace & { spaceName: string | null; branchTitle: string | null; fieldValueName: string | null };
  profileId: string;
  profileName: string;
  createdAt: string;
}

export interface SecurityEvent {
  id: string;
  at: string;
  actorName: string;
  action: string;
  detail: Record<string, unknown>;
}

export type AccessReason = "superadmin" | "visibility" | "noView" | "absence" | "archived" | "noGrant";
export interface PermissionExplanation {
  allowed: boolean;
  level: AccessLevel;
  grants: AccessGrant[];
  roleNames: string[];
  reasons: AccessReason[];
  suggestRole: boolean;
}

export interface AccessGrantInput {
  subject: GrantSubject;
  place: GrantPlace;
  profileId: string;
}

/** Видимость тикета (R-2.20). Пусто — наследуется от родителей. */
export const VISIBILITIES = ["open", "title_only", "hidden"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export interface VisibilityAllowEntry {
  kind: "person" | "team" | "guild";
  id: string;
  name: string;
}

export interface TicketVisibility {
  /** Задано у самого тикета; null — наследуется. */
  own: Visibility | null;
  /** Действующая для посторонних: своя или унаследованная. */
  effective: Visibility;
  /** Откуда унаследована (ключ предка), если не своя. */
  inheritedFrom: string | null;
  allow: VisibilityAllowEntry[];
}

export interface VisibilityInput {
  version: number;
  visibility: Visibility | null;
  allow?: { kind: "person" | "team" | "guild"; id: string }[];
}

/** Что зритель может делать с тикетом — для кнопок интерфейса. Решает всегда сервер. */
export type TicketPermissions = Record<
  "comment" | "edit" | "status" | "assign" | "dates" | "move" | "trash" | "visibility" | "create" | "export",
  boolean
> & {
  bulk?: boolean;
  attach?: boolean;
  archive?: boolean;
  closeWithoutCompletion?: boolean;
  frozen?: boolean;
  editTeam?: boolean;
  firstTeam?: "all" | string[];
};

// Rights describe actions. Rank only controls who may assign or edit roles.
export const STARTER_PROFILE_KEYS = [
  "superadmin",
  "administrator",
  "space_admin",
  "guild_lead",
  "team_pm",
  "member",
  "observer",
  "reader",
] as const;
export type StarterProfileKey = (typeof STARTER_PROFILE_KEYS)[number];
export const WORKING_RIGHTS = [
  "view",
  "comment",
  "attach",
  "status",
  "create",
  "edit",
  "assign",
  "dates",
  "archive",
  "close_without_completion",
] as const;
const projectRights: Right[] = [
  ...WORKING_RIGHTS.filter((right) => right !== "archive" && right !== "close_without_completion"),
  "move",
  "trash",
  "bulk",
  "boards_space",
  "boards_personal",
  "restore",
  "export",
  "tags",
  "frozen",
  "directory",
  "automation",
  "wip_override",
  "plan",
];
const leadRights: Right[] = [...projectRights, "visibility", "configure", "delegate", "manage_roles", "manage_types"];
const ROLE_ACTIONS: Record<StarterProfileKey, readonly Right[]> = {
  reader: ["view"],
  observer: ["view", "comment"],
  member: ["view", "comment", "attach", "status", "create", "edit"],
  team_pm: [...projectRights, "delegate", "manage_types"],
  guild_lead: leadRights,
  // Pre-existing space owners retain their scope, without global catalogue or system access.
  space_admin: [
    ...projectRights,
    "archive",
    "view_absence_reason",
    "grant",
    "visibility",
    "configure",
    "assistant",
    "manage_roles",
  ],
  administrator: [...leadRights, "archive", "view_absence_reason", "grant", "org", "purge", "assistant", "administer"],
  superadmin: RIGHTS,
};
const managedTicketActions = new Set<Right>([
  "comment",
  "attach",
  "status",
  "close_without_completion",
  "create",
  "edit",
  "assign",
  "dates",
  "move",
  "trash",
  "bulk",
  "restore",
  "export",
  "frozen",
  "wip_override",
]);
export function starterRights(key: StarterProfileKey): ProfileRights {
  return Object.fromEntries(
    ROLE_ACTIONS[key].map((right) => [
      right,
      [key === "team_pm" && managedTicketActions.has(right) ? "managed_team" : "all"],
    ]),
  ) as ProfileRights;
}

/** Each explicit permission covers a named scope, independently of the role's label or identifier. */
export function roleRank(rights: ProfileRights, baseRank = 30): number {
  if (baseRank === 90) return 90;
  if (rights.administer?.includes("all")) return 80;
  if (rights.manage_roles?.includes("all") || rights.grant?.includes("all")) return 70;
  if (rights.delegate?.includes("all") || rights.manage_types?.includes("all")) return 60;
  return baseRank;
}

/** Management grants must not follow changes to the head of a group. */
export function hasManagementAuthority(rights: ProfileRights, baseRank = 30): boolean {
  return (
    roleRank(rights, baseRank) >= 60 ||
    (["grant", "delegate", "manage_roles", "manage_types", "administer"] as const).some((right) =>
      Boolean(rights[right]?.length),
    )
  );
}

/** Legacy space administrators must receive one unfiltered space. */
export function requiresWholeSpace(rights: ProfileRights): boolean {
  return Boolean(rights.grant?.length && rights.manage_roles?.length && !rights.administer?.length);
}

export function mergeRights(entries: Iterable<ProfileRights>): ProfileRights {
  const result: ProfileRights = {};
  for (const entry of entries) {
    for (const right of RIGHTS) {
      const scopes = entry[right];
      if (!scopes?.length) continue;
      const union = new Set([...(result[right] ?? []), ...scopes]);
      result[right] = union.has("all") ? ["all"] : [...union];
    }
  }
  return result;
}

// ---- Проверка области ----

/** Тикет глазами правил: команда, стримы, автор, категория статуса. */
export interface ScopeTicket {
  team: string | null;
  streams: readonly string[];
  createdBy: string | null;
  category: "queue" | "in_progress" | "done";
  deletedBy?: string | null;
}

/** Контекст выдачи: чьи команды и колодцы считаются «своими» для этой выдачи. */
export interface ScopeContext {
  userId: string;
  teams: ReadonlySet<string>;
  pmTeams?: ReadonlySet<string>;
  guilds: ReadonlySet<string>;
}

export function scopeMatches(scope: RightScope, context: ScopeContext, ticket: ScopeTicket): boolean {
  switch (scope) {
    case "all":
      return true;
    case "team":
      return ticket.team !== null && context.teams.has(ticket.team);
    case "managed_team":
      return ticket.team !== null && context.teams.has(ticket.team) && context.pmTeams?.has(ticket.team) === true;
    case "stream":
      return ticket.streams.some((stream) => context.guilds.has(stream));
    case "no_team":
      return ticket.team === null && ticket.streams.some((stream) => context.guilds.has(stream));
    case "own":
      return ticket.createdBy === context.userId;
    case "own_queued":
      return ticket.createdBy === context.userId && ticket.category === "queue";
    case "own_deleted":
      return Boolean(ticket.deletedBy) && ticket.deletedBy === context.userId;
  }
}

export function rightAllows(
  rights: ProfileRights,
  right: Right,
  context: ScopeContext,
  ticket: ScopeTicket | null,
): boolean {
  const scopes = rights[right];
  if (!scopes?.length) return false;
  // Без тикета (право в пространстве: создать, выдать) достаточно любой области.
  if (!ticket) return true;
  return scopes.some((scope) => scopeMatches(scope, context, ticket));
}

// ---- Видимость ----

/** Ограничение, действующее на тикет: от самого тикета или от предка с явной видимостью. */
export interface Restriction {
  sourceId: string;
  visibility: Exclude<Visibility, "open">;
  /** Зритель допущен к содержимому источника (список допущенных, право «менять видимость», суперадмин). */
  exempt: boolean;
}

export type AccessLevel = "full" | "title" | "none";

/**
 * Уровень доступа к тикету по его ограничениям (R-2.20):
 * «только заголовок» у самого тикета — посторонний видит название и прогресс;
 * у предка — потомки скрыты целиком («содержимое и дети — только перечисленным»); «скрыт» — не виден.
 */
export function accessLevel(ticketId: string, restrictions: readonly Restriction[]): AccessLevel {
  let level: AccessLevel = "full";
  for (const item of restrictions) {
    if (item.exempt) continue;
    if (item.visibility === "title_only" && item.sourceId === ticketId) level = "title";
    else return "none";
  }
  return level;
}

/**
 * Какие ограничения у тикета: явная своя видимость важнее унаследованной (явное «открыт» снимает
 * ограничения предков), иначе — все ограничения родителей.
 */
export function ownRestrictions(ticketId: string, own: Visibility | null, fromParents: readonly string[]): string[] {
  if (own === "open") return [];
  if (own) return [ticketId];
  return [...new Set(fromParents)];
}

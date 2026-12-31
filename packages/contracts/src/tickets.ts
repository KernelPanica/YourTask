/** Тикет (R-2.5, R-2.6, R-2.10, R-2.11; YT-06, docs/adr/0012). */
import type { PersonRef } from "./index.js";
import type { FieldValue } from "./ticket-types.js";
import type { ScaledRange } from "./estimates.js";
import type { TicketPermissions, TicketVisibility } from "./access.js";
import type { Progress, TicketRelations } from "./hierarchy.js";
import type { WorkflowReviewState } from "./workflow-bindings.js";

export const PRIORITIES = ["highest", "high", "normal", "low", "lowest"] as const;

export const BOT_TICKET_PREVIEW_SCOPE = "tickets:preview";
export const BOT_TICKET_CLIENT = "ys-ai-telegram";
export const BOT_TICKET_FIELDS = ["title", "description", "priority"] as const;
export type BotTicketFields = Pick<TicketPatch, (typeof BOT_TICKET_FIELDS)[number]>;
export type BotTicketDiff = { field: (typeof BOT_TICKET_FIELDS)[number]; before: string; after: string };
export type BotTicketPlanStatus = "pending" | "confirmed" | "applied" | "expired";

export interface BotTicketCredential {
  token: string;
  scope: typeof BOT_TICKET_PREVIEW_SCOPE;
  client: typeof BOT_TICKET_CLIENT;
  expiresAt: string;
}

export interface BotTicketOperation {
  operationId: string;
  ticketKey: string;
  version: number;
  kind: "edit" | "undo";
}

export interface BotTicketPlan {
  id: string;
  revision: string;
  subject: string;
  client: typeof BOT_TICKET_CLIENT;
  kind: BotTicketOperation["kind"];
  ticketKey: string;
  expectedVersion: number;
  diff: BotTicketDiff[];
  status: BotTicketPlanStatus;
  expiresAt: string;
  operation?: BotTicketOperation;
}

export interface BotTicketPreview {
  plan: BotTicketPlan;
  executionToken: string;
  confirmationPath: string;
}
export type Priority = (typeof PRIORITIES)[number];

/** Архив — признак с причиной, а не статус (R-2.11). */
export const ARCHIVE_REASONS = ["done", "postponed", "unmarked"] as const;
export type ArchiveReason = (typeof ARCHIVE_REASONS)[number];

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  /** Пункт-ребёнок: ключ ребёнка; отмечается сам, когда ребёнок закрыт (R-2.12). */
  childKey?: string | null;
}

/** Что родитель знает по детям (R-2.12). */
export interface TicketRollup {
  progress: Progress | null;
  /** Даты по детям; ручные даты — startDate/endDate тикета. */
  startDate: string | null;
  endDate: string | null;
  /** Ручные даты расходятся со свёрткой. */
  datesDiffer: boolean;
  /** Сумма оценок детей по полям-оценкам типа. */
  estimates: Record<string, ScaledRange>;
  /** «Все дети закрыты — закрыть?»: закрывает человек. */
  closeSuggested: boolean;
}

export interface TicketPeople {
  /** All active assignees when the workflow uses shared responsibility. */
  owners?: PersonRef[];
  /** A single owner for clients which cannot display a group. */
  owner?: PersonRef | null;
  customers?: PersonRef[];
  reviewers?: PersonRef[];
  assignees: PersonRef[];
  customer: PersonRef | null;
  tester: PersonRef | null;
  watchers: PersonRef[];
}

export interface Ticket {
  canSetOwner?: boolean;
  reworkAvailable?: boolean;
  workflowReview?: WorkflowReviewState;
  reviewPolicy?: "any" | "all";
  documentBindings?: Record<string, boolean>;
  descriptionSections?: Record<string, string>;
  id: string;
  /** Сквозной ключ с префиксом установки, не меняется и не переиспользуется (R-2.6). */
  key: string;
  number: number;
  spaceId: string;
  typeId: string;
  statusId: string;
  outcome: string | null;
  title: string;
  description: string;
  checklist: ChecklistItem[];
  /** Значения полей типа по системному имени. */
  values: Record<string, FieldValue>;
  priority: Priority;
  tags: string[];
  startDate: string | null;
  endDate: string | null;
  blocked: boolean;
  blockedReason: string | null;
  cancelReason: string | null;
  archived: { reason: ArchiveReason; at: string } | null;
  /** Старый номер Taiga («General #57»): только чтение, заполняет импорт (YT-29); ищется TQL legacyNumber. */
  legacyNumber: string | null;
  historyIncomplete?: boolean;
  importedEstimateReview?: boolean;
  importedSize?: "S" | "M" | "L" | null;
  roadmapGroup?: string | null;
  people: TicketPeople;
  /** Версия для защиты от параллельных правок (R-3.1). */
  version: number;
  createdBy: PersonRef | null;
  updatedBy: PersonRef | null;
  createdAt: string;
  updatedAt: string;
  /** Номера в потоке (R-2.9): по одному на путь от верхнего предка; parentKey — прямой родитель на пути. */
  numbers: FlowNumberView[];
  visibility: TicketVisibility;
  permissions: TicketPermissions;
  /** Поля типа, скрытые маской от зрителя (R-2.20): интерфейс их не показывает и не отправляет. */
  masked: string[];
  relations: TicketRelations;
  rollup: TicketRollup;
}

/** Номер в потоке для показа: «№ 1.3 в AOS-201». Недоступный родитель — без ключа (R-2.17). */
export interface FlowNumberView {
  number: string;
  parentKey: string | null;
}

/** Ответ на запрос содержимого тикета «только заголовок»: что можно показать постороннему. */
export interface TitleOnlyTicket {
  key: string;
  title: string;
  typeId: string;
  progress: Progress | null;
}

export interface TicketSummary {
  values?: Record<string, FieldValue>;
  masked?: string[];
  startDate?: string | null;
  endDate?: string | null;
  statusName?: string;
  /** Table controls are hints only; mutations recheck the complete ticket permissions. */
  permissions?: Pick<TicketPermissions, "edit" | "assign" | "dates" | "status" | "bulk">;
  id: string;
  key: string;
  title: string;
  typeId: string;
  statusId: string;
  outcome: string | null;
  priority: Priority;
  assignees: PersonRef[];
  blocked: boolean;
  archived: boolean;
  updatedAt: string;
  /** Посторонний видит только название и прогресс (R-2.20). */
  titleOnly: boolean;
  progress: Progress | null;
  /** Охват: сколько целей среди предков (R-2.8). */
  coverage: number;
  /** Номера в потоке (R-2.9). */
  numbers: string[];
}

export interface TicketCreateInput {
  /** Omit to keep the selected template description. */
  description?: string;
  wipOverride?: { reason: string };
  spaceId: string;
  typeId: string;
  title: string;
  templateId?: string;
  /** Absence creation uses the ordinary dates, assignee and protected reason in one request. */
  startDate?: string | null;
  endDate?: string | null;
  people?: { assigneeIds?: string[] };
  values?: Record<string, FieldValue>;
  /** Создать сразу ребёнком этого тикета («+ ребёнок», R-2.17). */
  parentKey?: string;
  /** Создать сразу родителем этого тикета («+ родитель»). */
  childKey?: string;
  /** С parentKey: встать перед этим ребёнком (вставка в середину потока, R-2.9); без него — в конец. */
  beforeKey?: string;
}

export const PARENT_SUGGESTIONS_DEADLINE_MS = 2000;

export const PARENT_SUGGESTION_REASONS = ["textual_match", "similar_children", "same_team", "same_stream"] as const;
export type ParentSuggestionReason = (typeof PARENT_SUGGESTION_REASONS)[number];

export interface ParentSuggestionInput {
  spaceId: string;
  typeId: string;
  title: string;
  templateId?: string;
  description?: string;
  teamId?: string;
  streamIds?: string[];
}

export interface ParentSuggestion {
  key: string;
  title: string;
  reasons: ParentSuggestionReason[];
}

export interface ParentSuggestionsResponse {
  similar?: { key: string; title: string }[];
  items: ParentSuggestion[];
}

export interface TicketPatch {
  reviewPolicy?: "any" | "all";
  wipOverride?: { reason: string };
  version: number;
  title?: string;
  description?: string;
  checklist?: ChecklistItem[];
  values?: Record<string, FieldValue>;
  priority?: Priority;
  tags?: string[];
  startDate?: string | null;
  endDate?: string | null;
  blocked?: boolean;
  blockedReason?: string | null;
  people?: {
    ownerId?: string | null;
    assigneeIds?: string[];
    customerId?: string | null;
    testerId?: string | null;
    customerIds?: string[];
    reviewerIds?: string[];
    watcherIds?: string[];
  };
}

/** Read-only entry checks for one revision. A move still validates the current ticket. */
export interface TransitionReadiness {
  version: number;
  statusId: string;
  choices: { statusId: string; outcome?: string; blockers: string[] }[];
}

/** Contextual edits are committed only when the workflow transition succeeds. */
export interface TicketTransition {
  version: number;
  statusId: string;
  outcome?: string;
  wipOverride?: { reason: string };
  changes?: Pick<TicketPatch, "description" | "values" | "checklist" | "people" | "startDate" | "endDate">;
}

import type { FieldValue } from "./ticket-types.js";
/**
 * Схемы статусов и их правила (R-2.10, R-2.7, R-5.1; YT-05, docs/adr/0011).
 * Чистые функции: ими пользуются сервер (проверка переходов) и интерфейс (подсказки до отправки).
 */

export const STATUS_CATEGORIES = ["queue", "in_progress", "done"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** Общий для всех типов исход закрытия без выполнения. */
export const CANCELLED_OUTCOME = "cancelled";

export interface Outcome {
  key: string;
  label: string;
}

export const DEFAULT_OUTCOMES: Outcome[] = [
  { key: "done", label: "Выполнено" },
  { key: CANCELLED_OUTCOME, label: "Отменено" },
];

export const RESPONSIBLE_ROLES = ["gd", "pm", "assignees", "tester"] as const;
export type ResponsibleRole = (typeof RESPONSIBLE_ROLES)[number];

/** Что должно быть заполнено на входе в статус. */
export type EntryRequirement =
  | { kind: "field"; fieldKey: string; allowEmptyOnCancel?: boolean }
  | { kind: "people"; role: "assignees" | "customer" | "tester"; allowEmptyOnCancel?: boolean }
  | { kind: "description"; allowEmptyOnCancel?: boolean }
  | { kind: "checklist_done" }
  | { kind: "checklist_present" }
  | { kind: "goal_or_milestone" }
  | { kind: "no_blocking_bugs" }
  | { kind: "bug_report" }
  | { kind: "tester_if_required" }
  | {
      kind: "linked_complete";
      linkTypeId: string;
      direction: "in" | "out";
      minCount?: number;
      /** If set, exactly one active linked card must carry this tag. */
      singleTagged?: string;
      targetTypeId?: string;
      requiredFields?: string[];
      fieldsEqual?: Record<string, FieldValue>;
    }
  | { kind: "comment"; role: "assignees" | "tester"; outcome?: string };

export function isCancellableField(
  item: EntryRequirement,
): item is Extract<EntryRequirement, { kind: "field" | "people" | "description" }> {
  return item.kind === "field" || item.kind === "people" || item.kind === "description";
}

export interface WorkflowStatus {
  id: string;
  name: string;
  category: StatusCategory;
  /** Статус-буфер: метрики видят простой, в WIP не считается. */
  waiting: boolean;
  /** Null follows category and waiting. Independent of WIP enforcement. */
  countsLoad?: boolean | null;
  countsPersonLimit?: boolean;
  /** Исходы, с которыми тикет может стоять в завершённом статусе. */
  outcomes: string[];
  requirements: EntryRequirement[];
  responsibleRoles: ResponsibleRole[];
  /** Требования заморожены: описание меняется только действием «Изменить требования» (YT-07). */
  freezeRequirements: boolean;
}

export interface StatusScheme {
  /** Active tickets allowed in the scheme; null means unlimited. */
  wipLimit?: number | null;
  typeId: string;
  /** null — схема по умолчанию для всех пространств. */
  spaceId: string | null;
  /** У пространства нет своей схемы для типа — действует схема по умолчанию. */
  inherited: boolean;
  /** Строгий порядок: только на следующий статус или назад на любой. Иначе переходы свободные. */
  strictOrder: boolean;
  statuses: WorkflowStatus[];
}

export type WorkflowStatusInput = Omit<WorkflowStatus, "id"> & { id?: string | undefined };

export interface StatusSchemeInput {
  /** Omit to preserve the existing or inherited limit. */
  wipLimit?: number | null;
  spaceId?: string | null;
  strictOrder: boolean;
  statuses: WorkflowStatusInput[];
}

export interface SchemeProblem {
  field: string;
  message: string;
}

/** Проверка схемы перед сохранением: категория, исходы у завершённых, место для отмены. */
export function validateScheme(
  scheme: { statuses: readonly Partial<WorkflowStatusInput>[] },
  typeOutcomes: readonly Outcome[],
): SchemeProblem[] {
  const problems: SchemeProblem[] = [];
  const known = new Set(typeOutcomes.map((outcome) => outcome.key));
  const names = new Set<string>();
  if (scheme.statuses.length === 0) problems.push({ field: "statuses", message: "a scheme needs at least one status" });
  scheme.statuses.forEach((status, index) => {
    const field = `statuses/${index}`;
    const name = status.name?.trim() ?? "";
    if (!name) problems.push({ field: `${field}/name`, message: "a status needs a name" });
    const key = name.toLocaleLowerCase("ru");
    if (name && names.has(key)) problems.push({ field: `${field}/name`, message: "status names must be unique" });
    names.add(key);
    if (!status.category || !STATUS_CATEGORIES.includes(status.category)) {
      problems.push({ field: `${field}/category`, message: "a status needs a category" });
    }
    const outcomes = status.outcomes ?? [];
    if (status.category === "done" && outcomes.length === 0) {
      problems.push({ field: `${field}/outcomes`, message: "a done status needs at least one outcome" });
    }
    if (status.category !== "done" && outcomes.length > 0) {
      problems.push({ field: `${field}/outcomes`, message: "only a done status has outcomes" });
    }
    for (const outcome of outcomes) {
      if (!known.has(outcome)) problems.push({ field: `${field}/outcomes`, message: `unknown outcome "${outcome}"` });
    }
  });
  if (!scheme.statuses.some((status) => status.category === "done" && status.outcomes?.includes(CANCELLED_OUTCOME))) {
    problems.push({
      field: "statuses",
      message: 'a done status with the outcome "cancelled" is required for cancelling',
    });
  }
  return problems;
}

/** Можно ли перейти из статуса в статус. Отмена — отдельное действие и разрешена всегда. */
export function canTransition(scheme: Pick<StatusScheme, "strictOrder" | "statuses">, fromId: string, toId: string) {
  const from = scheme.statuses.findIndex((status) => status.id === fromId);
  const to = scheme.statuses.findIndex((status) => status.id === toId);
  if (to < 0) return false;
  if (from < 0 || from === to) return from !== to;
  if (!scheme.strictOrder) return true;
  return to === from + 1 || to < from;
}

/** Куда ведёт отмена: первый завершённый статус, где разрешён исход «отменено». */
export function cancelTarget(scheme: Pick<StatusScheme, "statuses">) {
  return scheme.statuses.find((status) => status.category === "done" && status.outcomes.includes(CANCELLED_OUTCOME));
}

/** Apply only to the base scheme. Conditional rules are added afterwards and remain binding. */
export function cancellationRequirements(target: WorkflowStatus): WorkflowStatus {
  return {
    ...target,
    requirements: target.requirements.filter((item) => {
      if (isCancellableField(item)) return !item.allowEmptyOnCancel;
      // Proof of completed work is not a prerequisite for cancelling it.
      if (item.kind === "checklist_done" || item.kind === "tester_if_required") return false;
      if (item.kind === "comment") return item.outcome === CANCELLED_OUTCOME;
      return true;
    }),
  };
}

/** Тикет глазами проверки входа в статус. */
export interface RequirementSubject {
  documentBindings?: Record<string, boolean>;
  workflowReview?: { required: boolean; skipped: boolean };
  values: Record<string, unknown>;
  description: string;
  checklist: readonly { done: boolean }[];
  people: { assignees: readonly unknown[]; customer: unknown; tester: unknown };
  outcome?: string | null;
  workflowChecks?: {
    goalOrMilestone: boolean;
    noBlockingBugs: boolean;
    bugReportComplete: boolean;
    comments: { assignees: boolean; tester: boolean };
    linkedComplete?: Record<string, boolean>;
  };
}

const filled = (value: unknown) =>
  value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);

/** Compatibility with former text fields. Invalid text remains readable without becoming a link. */
export function isDocumentUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return Boolean(url.hostname) && !url.username && !url.password;
}

/** Apply only to the base scheme, before adding mandatory conditional rules. */
export function reviewTarget(
  status: WorkflowStatus,
  review: { required: boolean; skipped: boolean } | undefined,
): WorkflowStatus {
  if (status.category !== "done" || !review?.skipped) return status;
  if (status.requirements.some((item) => item.kind === "people" && item.role === "tester")) return status;
  return {
    ...status,
    requirements: status.requirements.filter((item) => item.kind !== "comment" || item.role !== "tester"),
  };
}

/** Какие требования входа не выполнены. Пусто — можно входить. */
export function missingRequirements(status: Pick<WorkflowStatus, "requirements">, ticket: RequirementSubject) {
  return status.requirements.filter((requirement) => {
    switch (requirement.kind) {
      case "field":
        if (ticket.documentBindings && Object.hasOwn(ticket.documentBindings, requirement.fieldKey)) {
          const old = ticket.values[requirement.fieldKey];
          // Existing valid links continue to satisfy the requirement when a field becomes a document slot.
          if (isDocumentUrl(old)) return false;
          return !ticket.documentBindings[requirement.fieldKey];
        }
        return !filled(ticket.values[requirement.fieldKey]);
      case "people":
        return requirement.role === "assignees"
          ? ticket.people.assignees.length === 0
          : !filled(ticket.people[requirement.role]);
      case "description":
        return !ticket.description.trim();
      case "checklist_done":
        return ticket.checklist.some((item) => !item.done);
      case "checklist_present":
        return ticket.checklist.length === 0;
      case "goal_or_milestone":
        return ticket.workflowChecks ? !ticket.workflowChecks.goalOrMilestone : false;
      case "no_blocking_bugs":
        return ticket.workflowChecks ? !ticket.workflowChecks.noBlockingBugs : false;
      case "bug_report":
        return ticket.workflowChecks ? !ticket.workflowChecks.bugReportComplete : false;
      case "tester_if_required":
        return Boolean(ticket.workflowReview?.required) && !filled(ticket.people.tester);
      case "linked_complete":
        return ticket.workflowChecks?.linkedComplete
          ? !ticket.workflowChecks.linkedComplete[JSON.stringify(requirement)]
          : false;
      case "comment":
        if (requirement.outcome && requirement.outcome !== ticket.outcome) return false;
        return ticket.workflowChecks ? !ticket.workflowChecks.comments[requirement.role] : false;
    }
  });
}

export type StatusMapping = { kind: "name" | "category"; statusId: string } | { kind: "ask"; candidates: string[] };

/**
 * Перенос статуса при смене типа (R-2.7): по имени, иначе по категории;
 * если вариантов по категории несколько или ни одного — спросить человека.
 */
export function mapStatusOnTypeChange(
  current: Pick<WorkflowStatus, "name" | "category">,
  target: readonly Pick<WorkflowStatus, "id" | "name" | "category">[],
): StatusMapping {
  const name = current.name.trim().toLocaleLowerCase("ru");
  const byName = target.find((status) => status.name.trim().toLocaleLowerCase("ru") === name);
  if (byName) return { kind: "name", statusId: byName.id };
  const byCategory = target.filter((status) => status.category === current.category);
  if (byCategory.length === 1 && byCategory[0]) return { kind: "category", statusId: byCategory[0].id };
  return { kind: "ask", candidates: (byCategory.length ? byCategory : target).map((status) => status.id) };
}

/** Do not expose details of a masked requirement in a workflow hint. */
export function requirementMasked(field: string, masked: readonly string[]) {
  if (field === "hidden") return true;
  if (field.startsWith("comment.")) field = "people." + field.slice(8);
  if (field.startsWith("values."))
    return masked.some((key) => key === "values" || key === field || key === field.slice(7));
  if (field === "description" || field === "bug_report") return masked.includes("description");
  if (field === "checklist_done" || field === "checklist_present") return masked.includes("checklist");
  const role = field === "tester_if_required" ? "tester" : field.startsWith("people.") ? field.slice(7) : "";
  if (!role) return false;
  const aliases =
    role === "tester"
      ? ["tester", "testerId", "reviewers", "reviewerIds"]
      : role === "customer"
        ? ["customer", "customers", "customerId", "customerIds"]
        : ["assignees", "assigneeIds"];
  return masked.some((key) => key === "people" || aliases.includes(key.replace(/^people\./, "")));
}

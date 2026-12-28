export type AutomationSchedule = {
  kind: "daily" | "weekly" | "date_field" | "event";
  event?: "ticket_created" | "status_changed";
  timezone: string;
  hour: number;
  minute: number;
  /** ISO Monday=1 through Sunday=7. */
  weekday?: number;
  /** Built-in startDate/endDate or a date field key. */
  dateField?: string;
  offsetDays?: number;
};
export type ScheduledAction =
  | { kind: "create"; typeId: string; templateId: string; title: string }
  | { kind: "transition"; typeId?: string; statusId: string; outcome?: string };
export type ScheduledRuleInput = {
  name: string;
  enabled: boolean;
  query: string;
  schedule: AutomationSchedule;
  action: ScheduledAction;
  version?: number;
};

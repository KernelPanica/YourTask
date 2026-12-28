import { type Ticket, type WorkflowStatus } from "@yourtask/contracts";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { designLeads } from "./design-leads.js";
import { notifier } from "../notifications/service.js";
import { json } from "../ticket-types/common.js";
import { absenceAssignee, absenceManagers, isAbsenceType } from "./absence.js";
import { notifyShared } from "./shared-meta.js";
import { type TicketRow } from "./ticket-row.js";

/** Status watchers, responsible roles and absence managers share permission-filtered delivery. */
export function ticketNotifications(db: Database, snapshot: (row: TicketRow) => Promise<Ticket>) {
  const byId = async (id: string) => (await db.prepare("SELECT * FROM tickets WHERE id = ?").get(id)) as TicketRow;
  /** Наблюдателям — смена статуса (R-2.27): «откуда → куда»; группировку и права делает уведомитель. */
  async function notifyStatus(viewer: UserRow, id: string, from: string, to: string) {
    const watchers = (
      (await db.prepare("SELECT user_id FROM ticket_people WHERE ticket_id = ? AND role = 'watcher'").all(id)) as {
        user_id: string;
      }[]
    ).map((row) => row.user_id);
    const name = async (statusId: string) =>
      (
        (await db.prepare("SELECT name FROM scheme_statuses WHERE id = ?").get(statusId)) as
          | { name: string }
          | undefined
      )?.name ?? null;
    await notifyShared(db, id, "shared_status_changed", viewer.id, { from: await name(from), to: await name(to) });
    await notifier(db).publish({
      kind: "status_changed",
      actorId: viewer.id,
      recipients: watchers,
      entries: [{ ticketId: id, from: await name(from), to: await name(to) }],
    });
    const status = (await db.prepare("SELECT name, responsible_roles FROM scheme_statuses WHERE id = ?").get(to)) as
      | { name: string; responsible_roles: string }
      | undefined;
    const roles = status ? json<WorkflowStatus["responsibleRoles"]>(status.responsible_roles, []) : [];
    if (!roles.length) return;
    const ticket = await snapshot(await byId(id));
    const recipients = new Set<string>();
    if (roles.includes("assignees")) ticket.people.assignees.forEach((person) => recipients.add(person.id));
    if (roles.includes("tester"))
      for (const reviewer of ticket.people.reviewers ?? (ticket.people.tester ? [ticket.people.tester] : []))
        recipients.add(reviewer.id);
    if (roles.includes("pm") && typeof ticket.values.team === "string") {
      const team = (await db.prepare("SELECT pm_id FROM feature_teams WHERE id = ?").get(ticket.values.team)) as
        | { pm_id: string | null }
        | undefined;
      if (team?.pm_id) recipients.add(team.pm_id);
    }
    if (roles.includes("gd")) {
      for (const id of await designLeads(db, ticket.values.stream)) recipients.add(id);
    }
    await notifier(db).publish({
      kind: "status_action_required",
      actorId: viewer.id,
      recipients: [...recipients],
      entries: [{ ticketId: id, from: await name(from), to: status?.name ?? null }],
    });
  }

  async function notifyAbsence(viewer: UserRow, id: string, kind: "absence_created" | "absence_changed") {
    const row = await byId(id);
    const person = await absenceAssignee(db, id);
    if (!person || !isAbsenceType(row.type_id)) return;
    await notifier(db).publish({
      kind,
      actorId: viewer.id,
      recipients: await absenceManagers(db, person),
      entries: [{ ticketId: id, from: row.start_date, to: row.end_date }],
    });
  }

  return { notifyStatus, notifyAbsence };
}

import type { Right, StatusScheme, Ticket } from "@yourtask/contracts";
import type { TicketAccess, ViewerContext } from "../access/service.js";
import type { UserRow } from "../auth/sessions.js";
import type { HistoryActor } from "./history.js";
import type { TicketRow } from "./ticket-row.js";

/** Versioned mutation boundary. Implementations retain the shared transaction, journal and rollup policy. */
export interface TicketMutation {
  actorOf(viewer: UserRow): HistoryActor;
  load(viewer: UserRow, key: string, context?: ViewerContext): Promise<{ row: TicketRow; acc: TicketAccess }>;
  checkVersion(viewer: UserRow, row: TicketRow, version: number): Promise<void>;
  requireRight(access: TicketAccess, right: Right): void;
  snapshot(row: TicketRow, viewer?: UserRow): Promise<Ticket>;
  schemeFor(viewer: UserRow, row: TicketRow): Promise<StatusScheme>;
  bump(
    row: TicketRow,
    viewer: UserRow,
    sets: [string, unknown][],
    before?: Ticket,
    wipReason?: string,
    related?: () => Promise<void>,
  ): Promise<void>;
  get(viewer: UserRow, key: string): Promise<Ticket>;
}

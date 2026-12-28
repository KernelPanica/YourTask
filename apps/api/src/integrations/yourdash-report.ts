import { once } from "node:events";
import { PassThrough } from "node:stream";
import { activityVersion, compactActivityPageSize, type ActivityTicket } from "@yourworkspace/client/activity";
import { activityReport, encodeActivityFrame, type ActivityFrame } from "@yourworkspace/client/activity-report";
import type { UserRow } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { largeRead } from "../db/request-scheduling.js";
import { AppError } from "../errors.js";
import type { TicketService } from "../tickets/service.js";
import type { TqlService } from "../tickets/tql-service.js";
import { projectActivityItems } from "./yourdash-activity.js";
import { listYourDashPeople } from "./yourdash-people.js";

/** Only emit an end frame after COMMIT. A failed page invalidates the entire stream.
 * The caller supplies the sink to keep HTTP flow control out of the database logic. */
export async function produceActivityReport(
  db: Database,
  tickets: TicketService,
  tql: TqlService,
  identify: () => Promise<UserRow>,
  emit: (frame: ActivityFrame) => Promise<void>,
  signal: AbortSignal,
  period?: { from: string; to: string },
  coreSpaceId?: string,
) {
  const total = await largeRead(db, () =>
    db
      .transaction(async () => {
        signal.throwIfAborted();
        if (db.dialect === "postgres") await db.exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        const viewer = await identify();
        const roster = viewer.yourspaceSubject
          ? await listYourDashPeople(db, viewer.yourspaceSubject, "activity", period, coreSpaceId)
          : null;
        if (!roster) throw new AppError(403, "forbidden", "Viewer is not available in YourTask");
        signal.throwIfAborted();
        const ctx = await tickets.access.context(viewer);
        await emit({ kind: "start", contractVersion: activityVersion, people: roster.items });
        let offset = 0;
        const selection = await tql.match(viewer, await tql.parse(""), {
          ctx,
          visit: async (ids, accs) => {
            signal.throwIfAborted();
            for (let index = 0; index < ids.length; index += compactActivityPageSize) {
              signal.throwIfAborted();
              const rows = await projectActivityItems(
                db,
                tickets,
                viewer,
                ctx,
                ids.slice(index, index + compactActivityPageSize),
                accs,
                true,
                signal,
              );
              const items = rows.map((entry): ActivityTicket => {
                if (entry.titleOnly) return { key: entry.key, titleOnly: true };
                if ("activity" in entry && entry.activity)
                  return { key: entry.key, titleOnly: false, activity: entry.activity };
                throw new Error("Missing compact ticket projection");
              });
              await emit({ kind: "tickets", offset, items });
              offset += items.length;
            }
          },
        });
        signal.throwIfAborted();
        if (selection.total !== offset) throw new Error("Inconsistent report size");
        return offset;
      })
      .deferred(),
  );
  signal.throwIfAborted();
  await emit({ kind: "end", total });
}

/** Bound both buffered output and the time a slow consumer can own a read transaction.
 * Authorize before exposing the stream so denial uses the normal JSON error handler. */
export function openActivityStream(
  db: Database,
  tickets: TicketService,
  tql: TqlService,
  identify: () => Promise<UserRow>,
  client: AbortSignal,
  onFailure?: () => void,
  period?: { from: string; to: string },
  coreSpaceId?: string,
): Promise<PassThrough> {
  const output = new PassThrough({ highWaterMark: 64 * 1024 });
  const closed = new AbortController();
  const signal = AbortSignal.any([client, closed.signal, AbortSignal.timeout(activityReport.timeoutMs)]);
  output.once("close", () => closed.abort());
  return new Promise((resolve, reject) => {
    let started = false;
    const write = async (frame: ActivityFrame) => {
      signal.throwIfAborted();
      const line = encodeActivityFrame(frame);
      if (!started) {
        started = true;
        resolve(output);
      }
      if (!output.write(line)) await once(output, "drain", { signal });
    };
    void produceActivityReport(db, tickets, tql, identify, write, signal, period, coreSpaceId).then(
      () => output.end(),
      (error: unknown) => {
        if (!started) reject(error);
        else if (!client.aborted && !closed.signal.aborted) onFailure?.();
        // No commit marker on any error. End cleanly so the consumer can always detect truncation.
        output.end();
      },
    );
  });
}

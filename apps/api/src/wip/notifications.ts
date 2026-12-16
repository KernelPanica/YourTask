import { isPostgresDatabase } from "../db/capabilities.js";
import type { Database } from "../db/index.js";
import { notifier, type NotifyEvent } from "../notifications/service.js";
import { ACTIVE_WIP, allLoads } from "./service.js";

/** Persisted edge detection survives restarts; queue insertion and dedup state commit together. */
export function scanOverload(db: Database, now = Date.now()) {
  const settings = db.prepare("SELECT window_minutes,digest_hour FROM wip_settings WHERE id=1").get() as {
    window_minutes: number;
    digest_hour: number;
  };
  const day = new Date(now).toISOString().slice(0, 10);
  db.transaction(() => {
    if (isPostgresDatabase(db)) db.prepare("SELECT id FROM wip_settings WHERE id=1 FOR UPDATE").get();
    const loads = allLoads(db, true, now);
    const grouped = new Map<string, NotifyEvent>();
    const triggered = new Set<string>();
    const snapshots: {
      load: ReturnType<typeof allLoads>[number];
      targets: { recipient: string; liveKey: string; teamId?: string; trigger: boolean }[];
    }[] = [];
    const morning = new Date(now).getUTCHours() === settings.digest_hour;
    const digestRecipients = new Set<string>();
    for (const load of loads) {
      const previous = db
        .prepare("SELECT overloaded,entered_at,pending,notified_day FROM overload_state WHERE user_id=?")
        .get(load.person.id) as
        | { overloaded: number; entered_at: number | null; pending: number; notified_day: string | null }
        | undefined;
      if (load.level !== "over") {
        db.prepare(
          "INSERT INTO overload_state(user_id,overloaded,pending) VALUES (?,0,0) ON CONFLICT(user_id) DO UPDATE SET overloaded=0,pending=0,entered_at=NULL",
        ).run(load.person.id);
        continue;
      }
      const entered = previous?.overloaded ? (previous.entered_at ?? now) : now;
      const pending = previous?.overloaded ? previous.pending : 1;
      const due = Boolean(
        pending && now - entered >= settings.window_minutes * 60_000 && previous?.notified_day !== day,
      );
      db.prepare(
        `INSERT INTO overload_state(user_id,overloaded,entered_at,pending) VALUES (?,1,?,1)
        ON CONFLICT(user_id) DO UPDATE SET overloaded=1,entered_at=excluded.entered_at,pending=?`,
      ).run(load.person.id, entered, pending);
      // Previously notified people remain in the current team snapshot. A new entrant still waits
      // the complete window, even when another person on their team becomes due sooner.
      if (!due && !morning && previous?.notified_day !== day) continue;
      const recipients = [...new Set([load.person.id, ...load.audience.pms, ...load.audience.leads])];
      const targets: { recipient: string; liveKey: string; teamId?: string; trigger: boolean }[] = [];
      for (const recipient of recipients) {
        const digest = db.prepare("SELECT day FROM wip_digest WHERE user_id=?").get(recipient) as
          | { day: string }
          | undefined;
        const isDigest = morning && digest?.day !== day;
        const teams =
          recipient === load.person.id
            ? []
            : (db
                .prepare(
                  `SELECT t.id FROM feature_team_members m JOIN feature_teams t ON t.id=m.team_id
          WHERE m.user_id=? AND t.pm_id=? ORDER BY t.id`,
                )
                .all(load.person.id, recipient) as { id: string }[]);
        const keys = teams.length
          ? teams.map((t) => ({ liveKey: `overload:team:${t.id}`, teamId: t.id }))
          : [{ liveKey: `overload:person:${recipient}` }];
        for (const key of keys) targets.push({ recipient, ...key, trigger: due || isDigest });
        if (isDigest) digestRecipients.add(recipient);
      }
      // No previously sent group can be updated unless a due entrant or digest triggers it.
      if (!targets.length) continue;
      snapshots.push({ load, targets });
      for (const target of targets) if (target.trigger) triggered.add(`${target.recipient}:${target.liveKey}`);
      if (due)
        db.prepare("UPDATE overload_state SET pending=0,notified_day=? WHERE user_id=?").run(day, load.person.id);
    }
    for (const { load, targets } of snapshots) {
      const activeTargets = targets.filter((target) => triggered.has(`${target.recipient}:${target.liveKey}`));
      if (!activeTargets.length) continue;
      const tickets = db
        .prepare(
          `SELECT DISTINCT t.id, t.number FROM ticket_people p JOIN tickets t ON t.id=p.ticket_id
        JOIN scheme_statuses s ON s.id=t.status_id WHERE p.role IN ('assignee','tester') AND ${ACTIVE_WIP} AND p.user_id=? ORDER BY t.number`,
        )
        .all(load.person.id) as { id: string }[];
      for (const target of activeTargets) {
        const key = `${target.recipient}:${target.liveKey}`;
        const event = grouped.get(key) ?? {
          kind: "overload",
          actorId: null,
          recipients: [target.recipient],
          liveKey: target.liveKey,
          entries: [],
        };
        event.entries.push(
          ...tickets.map((ticket) => ({
            ticketId: ticket.id,
            wipPersonId: load.person.id,
            ...(target.teamId ? { wipTeamId: target.teamId } : {}),
            excerpt: `${load.person.name}: ${load.load}/${load.norm}`,
          })),
        );
        grouped.set(key, event);
      }
    }
    for (const recipient of digestRecipients)
      db.prepare(
        "INSERT INTO wip_digest(user_id,day) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET day=excluded.day",
      ).run(recipient, day);
    notifier(db).flush(
      [...grouped].filter(([key]) => triggered.has(key)).map(([, event]) => event),
      { dispatch: false },
    );
  })();
  notifier(db).dispatch();
}

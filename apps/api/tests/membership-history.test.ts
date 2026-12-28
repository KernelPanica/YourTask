import { test, expect } from "vitest";
import { createTestApp, signIn } from "./helpers.js";
import { readMembershipHistory } from "../src/integrations/membership-history.js";

test("installed membership triggers record future joins/leaves and roll back on both database providers", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    const people = (await app.db
      .prepare("SELECT id,yourspace_subject FROM users WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')")
      .all()) as { id: string; yourspace_subject: string }[];
    const admin = people.find((p) => p.yourspace_subject === "ys-test-admin")!.id,
      member = people.find((p) => p.yourspace_subject === "ys-test-ben")!.id;
    await app.db
      .prepare("INSERT INTO feature_teams(id,name,pm_id,is_test,created_at,updated_at) VALUES(?,?,?,0,1,1)")
      .run("observed-team", "Observed team", admin);
    const coverage = (await app.db.prepare("SELECT started_at FROM membership_history_coverage WHERE id=1").get()) as {
      started_at: number;
    };
    await app.db
      .prepare("INSERT INTO feature_team_members(team_id,user_id,created_at) VALUES(?,?,1)")
      .run("observed-team", member);
    let history = await readMembershipHistory(app.db, admin, [member]);
    expect(Date.parse(history.get(member)!.coverageFrom)).toBe(Number(coverage.started_at));
    const interval = history.get(member)!.intervals.find((i) => i.id === "observed-team")!;
    expect(Date.parse(interval.from)).toBeGreaterThanOrEqual(Number(coverage.started_at));
    expect(interval.until).toBeNull();
    const rollback = new Error("rollback");
    await expect(
      app.db.transaction(async () => {
        await app.db
          .prepare("DELETE FROM feature_team_members WHERE team_id=? AND user_id=?")
          .run("observed-team", member);
        throw rollback;
      })(),
    ).rejects.toBe(rollback);
    history = await readMembershipHistory(app.db, admin, [member]);
    expect(history.get(member)!.intervals.find((i) => i.id === "observed-team")!.until).toBeNull();
    await app.db.prepare("DELETE FROM feature_team_members WHERE team_id=? AND user_id=?").run("observed-team", member);
    history = await readMembershipHistory(app.db, admin, [member]);
    expect(history.get(member)!.intervals.find((i) => i.id === "observed-team")!.until).not.toBeNull();
    await app.db.prepare("UPDATE feature_teams SET pm_id=? WHERE id=?").run(member, "observed-team");
    expect((await readMembershipHistory(app.db, admin, [member])).get(member)!.intervals).not.toContainEqual(
      expect.objectContaining({ id: "observed-team" }),
    );
  } finally {
    await app.close();
  }
});

test("the activity roster observes manager changes separately and never expands directory scope", async () => {
  const app = await createTestApp();
  try {
    await signIn(app, { login: "admin" });
    const people = (await app.db
      .prepare("SELECT id,yourspace_subject FROM users WHERE yourspace_subject IN ('ys-test-admin','ys-test-ben')")
      .all()) as { id: string; yourspace_subject: string }[];
    const previous = people.find((p) => p.yourspace_subject === "ys-test-admin")!.id;
    const next = people.find((p) => p.yourspace_subject === "ys-test-ben")!.id;
    const events = async (viewer: string, user = viewer, management = true) =>
      (await readMembershipHistory(app.db, viewer, [user], management))
        .get(user)!
        .intervals.filter((i) => i.id === "observation-lead");
    for (const [table, field, kind] of [
      ["feature_teams", "pm_id", "team"],
      ["guilds", "lead_id", "guild"],
    ] as const) {
      await app.db
        .prepare(
          `INSERT INTO ${table}(id,name,${field},is_test,created_at,updated_at) VALUES('observation-lead','Group',?,0,1,1)`,
        )
        .run(previous);
      expect(await events(previous)).toMatchObject([{ kind, manages: true, until: null }]);
      expect(await events(previous, previous, false)).toEqual([]);
      expect(await events(next, previous)).toEqual([]);
      await app.db.prepare(`UPDATE ${table} SET ${field}=? WHERE id='observation-lead'`).run(previous);
      expect(await events(previous)).toHaveLength(1);
      await app.db.prepare(`UPDATE ${table} SET ${field}=? WHERE id='observation-lead'`).run(next);
      const old = (await events(previous))[0]!,
        fresh = (await events(next))[0]!;
      expect(old.until).not.toBeNull();
      expect(old.until).toBe(fresh.from);
      expect(fresh.until).toBeNull();
      expect(await events(previous, next)).toEqual([]);
      await app.db.prepare(`DELETE FROM ${table} WHERE id='observation-lead'`).run();
      expect(await events(previous)).toEqual([]);
    }
  } finally {
    await app.close();
  }
});

import { verifyManagerUpgrade } from "./manager-upgrade-fixture.js";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrationsFolder, openDatabase, migrate } from "../src/db/index.js";
import { importLegacySpacePolicies } from "../src/access/upgrade.js";
import { assignments, memberships, subjectGrants } from "../src/access/assignments.js";
import { applies, readPolicies } from "../src/access/policy.js";
let dir: string;
let db: ReturnType<typeof openDatabase>;
test("legacy game-design guilds retain their designation through renaming and reopening", async () => {
  await db.prepare("UPDATE guilds SET key='GD' WHERE id='legacy-guild'").run();
  await db.prepare("INSERT INTO guilds (id,name,created_at,updated_at) VALUES ('old-name','Гд',1,1)").run();
  await migrate(db);
  await db.prepare("UPDATE guilds SET key=NULL,name='Renamed' WHERE id='legacy-guild'").run();
  await db.prepare("INSERT INTO guilds (id,name,key,created_at,updated_at) VALUES ('new-guild','ГД','GD',2,2)").run();
  await migrate(db);
  expect(await db.prepare("SELECT id FROM guilds WHERE is_game_design=1 ORDER BY id").all()).toEqual([
    { id: "legacy-guild" },
    { id: "old-name" },
  ]);
});
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "yourtask-role-upgrade-"));
  const folder = join(dir, "old");
  await mkdir(join(folder, "meta"), { recursive: true });
  const journal = JSON.parse(await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"));
  const cutoff = journal.entries.findIndex((entry: { tag: string }) => entry.tag === "0049_role_directory");
  expect(journal.entries[cutoff - 1].tag).toBe("0048_automations");
  const entries = journal.entries.slice(0, cutoff);
  await writeFile(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) await copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`));
  db = openDatabase(":memory:");
  await db.migrate(folder);
  for (const [id, name] of [
    ["u-pm", "Project manager"],
    ["u-lead", "Guild lead"],
    ["u-name", "Project manager"],
  ]) {
    await db
      .prepare("INSERT INTO users(id,email,name,is_test,created_at,updated_at) VALUES (?,?,?,0,1,1)")
      .run(id, `${id}@example.invalid`, name);
  }
  await db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,is_system,created_at,updated_at) VALUES ('custom-display','custom-display','ПМ','{\"view\":[\"all\"]}',0,1,1)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES ('display-grant','person','u-name','space-production','custom-display',1)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO feature_teams(id,name,pm_id,created_at,updated_at) VALUES ('legacy-team','Legacy team','u-pm',1,1)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO guilds(id,name,lead_id,created_at,updated_at) VALUES ('legacy-guild','Legacy guild','u-lead',1,1)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO sessions(id,user_id,token_hash,csrf_token,method,created_at,last_seen_at,expires_at,lens_kind,lens_id,lens_show) VALUES ('lens-session','u-pm','lens-hash','csrf','password',1,1,9999999999999,'profile','profile-member',1),('normal-session','u-pm','normal-hash','csrf','password',1,1,9999999999999,NULL,NULL,0)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO access_grants(id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES ('pm-old','person','u-pm','space-production','profile-member',1),('direct-old','person','u-name','space-direction','profile-member',1),('retained','person','u-pm','space-direction','profile-member',1),('pm-protected','person','u-pm','space-core','profile-team-pm',1),('ordinary-direct','person','u-lead','space-direction','profile-member',1)",
    )
    .run();
});
afterEach(async () => {
  await db?.close();
  await rm(dir, { recursive: true, force: true });
});
async function effective(userId: string, spaceId: string) {
  const grants = subjectGrants(await assignments(db, false), userId, (await memberships(db, userId))(userId));
  const policy = (await readPolicies(db)).policies.get(spaceId);
  return grants.filter((grant) => applies(grant, spaceId, policy)).map((grant) => grant.profileId);
}
test("upgrades old assignments, protected policies and session state once", async () => {
  await migrate(db);
  expect(await effective("u-pm", "space-production")).toContain("profile-team-pm");
  expect(await effective("u-lead", "space-production")).toContain("profile-guild-lead");
  expect(await effective("u-pm", "space-core")).toContain("profile-team-pm");
  expect(await effective("u-name", "space-production")).not.toContain("profile-team-pm");
  expect(await effective("u-name", "space-production")).not.toContain("profile-guild-lead");
  const named = subjectGrants(await assignments(db, false), "u-name", (await memberships(db, "u-name"))("u-name"));
  expect(named.find((grant) => grant.profileId === "custom-display")?.rights).toEqual({ view: ["all"] });
  expect(await effective("u-pm", "space-direction")).toContain("profile-member");
  await importLegacySpacePolicies(db, {
    YOURTASK_SUPERADMIN_SPACE_IDS: "space-direction",
    YOURTASK_PM_SPACE_IDS: "space-core",
    YOURTASK_RETAINED_GRANT_IDS: "retained",
  });
  expect(await effective("u-pm", "space-core")).toEqual(["profile-team-pm"]);
  expect(await effective("u-lead", "space-core")).toEqual([]);
  expect(await effective("u-lead", "space-direction")).toEqual([]);
  expect(await effective("u-name", "space-direction")).toContain("profile-member");
  expect(await effective("u-pm", "space-direction")).toContain("profile-member");
  expect(
    await db
      .prepare(
        "SELECT id,issued_as FROM access_grants WHERE id IN ('pm-old','direct-old','retained','pm-protected') ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "direct-old", issued_as: "protected" },
    { id: "pm-old", issued_as: "pm" },
    { id: "pm-protected", issued_as: "protected" },
    { id: "retained", issued_as: "protected" },
  ]);
  await db.prepare("UPDATE access_grants SET id='renamed' WHERE id='pm-old'").run();
  expect(await db.prepare("SELECT issued_as FROM access_grants WHERE id='renamed'").get()).toEqual({ issued_as: "pm" });
  await db.prepare("UPDATE access_grants SET id='renamed-direct' WHERE id='direct-old'").run();
  expect(await effective("u-name", "space-direction")).toContain("profile-member");
  expect(await db.prepare("SELECT issued_as FROM access_grants WHERE id='renamed-direct'").get()).toEqual({
    issued_as: "protected",
  });
  expect(await db.prepare("SELECT id,revoked_at,lens_kind,lens_id,lens_show FROM sessions ORDER BY id").all()).toEqual([
    { id: "lens-session", revoked_at: 1797900000000, lens_kind: null, lens_id: null, lens_show: 0 },
    { id: "normal-session", revoked_at: null, lens_kind: null, lens_id: null, lens_show: 0 },
  ]);
  const before = await db.prepare("SELECT id,access_policy FROM spaces ORDER BY id").all();
  await migrate(db);
  await importLegacySpacePolicies(db, { YOURTASK_PM_SPACE_IDS: "space-production" });
  expect(await db.prepare("SELECT id,access_policy FROM spaces ORDER BY id").all()).toEqual(before);
  expect(await db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
test("unknown legacy space rolls back all imported policies and can be retried", async () => {
  await migrate(db);
  await expect(
    importLegacySpacePolicies(db, { YOURTASK_SUPERADMIN_SPACE_IDS: "space-direction,missing-space" }),
  ).rejects.toThrow("unknown space");
  expect(await db.prepare("SELECT imported_at FROM access_bootstrap WHERE id=1").get()).toEqual({ imported_at: null });
  expect(await db.prepare("SELECT access_policy FROM spaces WHERE id='space-direction'").get()).toEqual({
    access_policy: "open",
  });
  await importLegacySpacePolicies(db, { YOURTASK_SUPERADMIN_SPACE_IDS: "space-direction" });
  expect(await db.prepare("SELECT access_policy FROM spaces WHERE id='space-direction'").get()).toEqual({
    access_policy: "direct",
  });
});
test("legacy custom profile keys survive system profile creation without taking their identity", async () => {
  await db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,is_system,created_at,updated_at) VALUES ('custom-reader','reader','Custom reader','{\"comment\":[\"own\"]}',0,1,1),('custom-admin','administrator','Custom admin','{}',0,1,1)",
    )
    .run();
  await migrate(db);
  expect(
    await db
      .prepare(
        "SELECT id,key,name,rights,is_system FROM access_profiles WHERE id IN ('custom-reader','custom-admin') ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "custom-admin", key: "administrator", name: "Custom admin", rights: "{}", is_system: 0 },
    { id: "custom-reader", key: "reader", name: "Custom reader", rights: '{"comment":["own"]}', is_system: 0 },
  ]);
  expect(
    await db
      .prepare(
        "SELECT id,key,is_system FROM access_profiles WHERE id IN ('profile-reader','profile-administrator') ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "profile-administrator", key: "system:administrator", is_system: 1 },
    { id: "profile-reader", key: "system:reader", is_system: 1 },
  ]);
});

test("reserved profile ID collision preserves the custom profile and creates the system role", async () => {
  await db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,is_system,created_at,updated_at) VALUES ('profile-reader','legacy-custom','Custom','{}',0,1,1)",
    )
    .run();
  await migrate(db);
  expect(
    await db.prepare("SELECT key,name,rights,is_system FROM access_profiles WHERE id='profile-reader'").get(),
  ).toEqual({ key: "legacy-custom", name: "Custom", rights: "{}", is_system: 0 });
  const system = (await db
    .prepare("SELECT id,rights FROM access_profiles WHERE name='Читатель' AND is_system=1")
    .get()) as { id: string; rights: string };
  expect(system.id).not.toBe("profile-reader");
  expect(JSON.parse(system.rights)).toEqual({ view: ["all"] });
});

test("conflicting fallback key preserves custom profiles and creates the system role", async () => {
  await db
    .prepare(
      "INSERT INTO access_profiles(id,key,name,rights,is_system,created_at,updated_at) VALUES ('custom-reader','reader','Custom','{}',0,1,1),('custom-fallback','system:reader','Fallback','{}',0,1,1)",
    )
    .run();
  await migrate(db);
  expect(
    await db
      .prepare(
        "SELECT id,key,name,rights FROM access_profiles WHERE id IN ('custom-reader','custom-fallback') AND is_system=0 ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "custom-fallback", key: "system:reader", name: "Fallback", rights: "{}" },
    { id: "custom-reader", key: "reader", name: "Custom", rights: "{}" },
  ]);
  const system = (await db
    .prepare("SELECT id,key,rights FROM access_profiles WHERE name='Читатель' AND is_system=1")
    .get()) as { id: string; key: string; rights: string };
  expect(["reader", "system:reader"]).not.toContain(system.key);
  expect(JSON.parse(system.rights)).toEqual({ view: ["all"] });
});

test("once-only personal manager import survives changing leadership and manual revocation", async () => {
  await verifyManagerUpgrade(db, () => migrate(db));
});

import { expect } from "vitest";
import type { Database } from "../src/db/index.js";
import { importLegacySpacePolicies } from "../src/access/upgrade.js";

export async function verifyManagerUpgrade(db: Database, migrate: () => Promise<void>) {
  for (const name of ["pm", "lead", "new", "former"]) {
    await db
      .prepare("INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,1,1)")
      .run("upgrade-" + name, name, name + "-upgrade@example.invalid");
  }
  await db.prepare("UPDATE users SET deactivated_at=1 WHERE id='upgrade-former'").run();
  await db
    .prepare(
      `INSERT INTO feature_teams(id,name,pm_id,created_at,updated_at) VALUES
    ('ug-a','Group A','upgrade-pm',1,1),('ug-b','Group B','upgrade-pm',1,1),('ug-old','Old group','upgrade-former',1,1)`,
    )
    .run();
  await db
    .prepare("INSERT INTO guilds(id,name,lead_id,created_at,updated_at) VALUES ('ug-g','Old guild','upgrade-lead',1,1)")
    .run();
  await db
    .prepare(
      `INSERT INTO access_grants (id,subject_kind,subject_id,space_id,profile_id,created_at) VALUES
    ('ug-person','person','upgrade-pm','space-production','profile-team-pm',5),
    ('ug-person-core','person','upgrade-pm','space-core','profile-team-pm',6),
    ('ug-admin-zone','team_pm','ug-a','space-direction','profile-team-pm',7),
    ('ug-other','team_pm','ug-a','space-infrastructure','profile-member',8),
    ('ug-global','guild_lead','ug-g',NULL,'profile-guild-lead',9),
    ('ug-nonexistent-group','team_pm','no-group','space-infrastructure','profile-team-pm',10)`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO access_grants (id,subject_kind,subject_id,space_id,profile_id,field_key,field_value,created_by,created_at)
    VALUES ('ug-scoped','team_pm','ug-a','space-infrastructure','profile-team-pm','team','ug-a','upgrade-lead',11)`,
    )
    .run();
  await migrate();
  const env = { YOURTASK_PM_SPACE_IDS: "space-core", YOURTASK_SUPERADMIN_SPACE_IDS: "space-direction" };
  await importLegacySpacePolicies(db, env);
  const rows = () =>
    db
      .prepare(
        `SELECT subject_id,space_id,profile_id FROM access_grants
    WHERE subject_kind='person' AND subject_id LIKE 'upgrade-%' ORDER BY subject_id,space_id`,
      )
      .all();
  const personal = [
    { subject_id: "upgrade-lead", space_id: "space-infrastructure", profile_id: "profile-guild-lead" },
    { subject_id: "upgrade-lead", space_id: "space-production", profile_id: "profile-guild-lead" },
    { subject_id: "upgrade-pm", space_id: "space-core", profile_id: "profile-team-pm" },
    { subject_id: "upgrade-pm", space_id: "space-infrastructure", profile_id: "profile-team-pm" },
    { subject_id: "upgrade-pm", space_id: "space-production", profile_id: "profile-team-pm" },
  ];
  expect(await rows()).toEqual(personal);
  expect(
    await db
      .prepare("SELECT id,issued_as FROM access_grants WHERE id IN ('ug-person','ug-person-core') ORDER BY id")
      .all(),
  ).toEqual([
    { id: "ug-person", issued_as: "admin" },
    { id: "ug-person-core", issued_as: "protected" },
  ]);
  expect(
    await db
      .prepare(
        "SELECT field_key,field_value,created_by,created_at FROM access_grants WHERE subject_id='upgrade-pm' AND space_id='space-infrastructure'",
      )
      .get(),
  ).toEqual({
    field_key: "team",
    field_value: "ug-a",
    created_by: "upgrade-lead",
    created_at: 11,
  });
  expect(await db.prepare("SELECT id FROM access_grants WHERE subject_kind IN ('team_pm','guild_lead')").all()).toEqual(
    [{ id: "ug-other" }],
  );
  await db.prepare("UPDATE feature_teams SET pm_id='upgrade-new' WHERE id IN ('ug-a','ug-b')").run();
  await db.prepare("UPDATE guilds SET lead_id='upgrade-new' WHERE id='ug-g'").run();
  await importLegacySpacePolicies(db, env);
  expect(await rows()).toEqual(personal);
  await db
    .prepare(
      "DELETE FROM access_grants WHERE subject_id IN ('upgrade-pm','upgrade-lead') AND space_id='space-production'",
    )
    .run();
  await migrate();
  await importLegacySpacePolicies(db, env);
  expect(await rows()).toEqual(personal.filter((g) => g.space_id !== "space-production"));
}

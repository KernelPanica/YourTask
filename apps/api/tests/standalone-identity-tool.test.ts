import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { openDatabase, migrate, orm } from "../src/db/index.js";
import { provisionUser } from "../src/users/service.js";
import { repoRoot } from "../src/config.js";

test("offline identity mapping previews, preserves the user and rights, audits and refuses collisions", async () => {
  const directory = mkdtempSync(join(tmpdir(), "yourtask-identity-tool-"));
  const path = join(directory, "yourtask.db");
  const db = openDatabase(path);
  try {
    await migrate(db);
    await migrate(db);
    const user = await provisionUser(
      orm(db),
      {
        subject: "legacy-admin",
        email: "admin@example.org",
        name: "Admin",
        method: "password",
        mfa: true,
        role: "superadmin",
      },
      [],
    );
    const command = (...extra: string[]) =>
      spawnSync(
        process.execPath,
        [
          join(repoRoot, "deploy/link-identity.mjs"),
          path,
          user.id,
          "https://external.example.org",
          "new-subject",
          ...extra,
        ],
        { encoding: "utf8" },
      );
    const preview = command();
    expect(preview.status, preview.stderr).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM identity_bindings").get()).toEqual({ n: 0 });
    const apply = command("--apply");
    expect(apply.status, apply.stderr).toBe(0);
    const returning = await provisionUser(
      orm(db),
      { subject: "new-subject", email: "changed@example.org", name: "Renamed", method: "password", mfa: true },
      [],
      { issuer: "https://external.example.org", external: true, bootstrapSubject: "" },
    );
    expect(returning.id).toBe(user.id);
    expect(returning.role).toBe("superadmin");
    expect(returning.yourspaceSubject).toBe("legacy-admin");
    expect(
      await db.prepare("SELECT action FROM security_events WHERE action = 'auth.identity_link'").all(),
    ).toHaveLength(1);
    const other = await provisionUser(
      orm(db),
      { subject: "another", email: "admin@example.org", name: "Other", method: "password", mfa: true },
      [],
    );
    const collision = spawnSync(
      process.execPath,
      [
        join(repoRoot, "deploy/link-identity.mjs"),
        path,
        other.id,
        "https://external.example.org",
        "new-subject",
        "--apply",
      ],
      { encoding: "utf8" },
    );
    expect(collision.status).not.toBe(0);
    expect(collision.stderr).toContain("already belongs to another");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM identity_bindings").get()).toEqual({ n: 1 });
  } finally {
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

import { describe, expect, test } from "vitest";
import {
  accessLevel,
  computeProgress,
  datesRollup,
  ownRestrictions,
  mergeRights,
  roleRank,
  RIGHTS,
  rightAllows,
  starterRights,
  STARTER_PROFILE_KEYS,
  statusRollup,
  type ScopeContext,
  type ScopeTicket,
  type StarterProfileKey,
} from "@yourtask/contracts";
import { openDatabase } from "../src/db/index.js";
import { migrate } from "../src/db/index.js";
import { profileCapabilities } from "../src/access/policy.js";

// Контекст выдачи: человек в команде «Жабы» и в колодце «ГД».
const me: ScopeContext = { userId: "me", teams: new Set(["toads"]), guilds: new Set(["gd"]) };
const ticket = (patch: Partial<ScopeTicket>): ScopeTicket => ({
  team: null,
  streams: [],
  createdBy: "someone",
  category: "in_progress",
  ...patch,
});

/** Тикеты, на которых различаются области R-5.2. */
const CASES = {
  ownTeam: ticket({ team: "toads" }),
  otherTeamMyStream: ticket({ team: "pigs", streams: ["gd"] }),
  noTeamMyStream: ticket({ streams: ["gd"] }),
  foreign: ticket({ team: "pigs", streams: ["art"] }),
  mineQueued: ticket({ team: "pigs", createdBy: "me", category: "queue" }),
  mineInWork: ticket({ team: "pigs", createdBy: "me", category: "in_progress" }),
  deletedByMe: ticket({ team: "pigs", deletedBy: "me" }),
} as const;
type Case = keyof typeof CASES;

describe("space roles and legacy scopes", () => {
  for (const [profile, expected] of [
    ["reader", ["view"]],
    ["observer", ["view", "comment"]],
    ["member", ["view", "comment", "attach", "create", "edit", "status"]],
  ] as const) {
    test("permits only explicit actions for " + profile, () => {
      for (const item of Object.values(CASES)) {
        const rights = starterRights(profile);
        expect(RIGHTS.filter((right) => rightAllows(rights, right, me, item))).toEqual(expected);
      }
    });
  }
  test("merges without dropping inherited scope restrictions", () => {
    const rights = mergeRights([
      starterRights("observer"),
      { attach: ["team"], edit: ["own_queued"] },
      { attach: ["stream"] },
    ]);
    expect(rights).toEqual({ view: ["all"], comment: ["all"], attach: ["team", "stream"], edit: ["own_queued"] });
    for (const [name, item] of Object.entries(CASES) as [Case, ScopeTicket][]) {
      expect(rightAllows(rights, "attach", me, item)).toBe(
        ["ownTeam", "otherTeamMyStream", "noTeamMyStream"].includes(name),
      );
      expect(rightAllows(rights, "edit", me, item)).toBe(name === "mineQueued");
    }
  });
  test("role management follows capabilities, not the profile label", () => {
    const pm = starterRights("team_pm"),
      lead = starterRights("guild_lead"),
      admin = starterRights("administrator");
    for (const rights of [pm, lead, admin]) expect(rights.manage_types).toEqual(["all"]);
    expect(pm.manage_roles).toBeUndefined();
    expect(lead.manage_roles).toEqual(["all"]);
    expect(lead.administer).toBeUndefined();
    expect([roleRank(pm), roleRank(lead), roleRank(admin), roleRank(starterRights("superadmin"), 90)]).toEqual([
      60, 70, 80, 90,
    ]);
  });
  test("legacy profiles retain their stored grants and expose the same capabilities as the contracts", async () => {
    const db = openDatabase(":memory:");
    await migrate(db);
    const rows = (await db.prepare("SELECT key, rights FROM access_profiles WHERE is_system = 1").all()) as {
      key: StarterProfileKey;
      rights: string;
    }[];
    expect(rows.map((row) => row.key).sort()).toEqual([...STARTER_PROFILE_KEYS].sort());
    for (const row of rows) {
      const saved = JSON.parse(row.rights);
      expect(saved, row.key).not.toHaveProperty("archive");
      expect(saved, row.key).not.toHaveProperty("close_without_completion");
      expect(profileCapabilities(saved, row.key), row.key).toEqual(starterRights(row.key));
      expect(profileCapabilities(saved, null), row.key).toEqual(saved);
      if (row.key !== "superadmin") expect(starterRights(row.key)).not.toHaveProperty("close_without_completion");
    }
    await db.close();
  });
});

describe("visibility (R-2.20)", () => {
  test("title only: the ticket itself shows the title, its descendants are hidden", () => {
    const epic = { sourceId: "epic", visibility: "title_only" as const, exempt: false };
    expect(accessLevel("epic", [epic])).toBe("title");
    expect(accessLevel("story", [epic])).toBe("none");
    expect(accessLevel("story", [{ ...epic, exempt: true }])).toBe("full");
    expect(accessLevel("x", [{ sourceId: "x", visibility: "hidden", exempt: false }])).toBe("none");
    expect(accessLevel("x", [])).toBe("full");
  });

  test("an explicit setting of a descendant wins over the inherited one", () => {
    expect(ownRestrictions("story", null, ["epic"])).toEqual(["epic"]);
    expect(ownRestrictions("story", "open", ["epic"])).toEqual([]);
    expect(ownRestrictions("story", "hidden", ["epic"])).toEqual(["story"]);
  });
});

describe("rollups (R-2.12)", () => {
  const child = (
    id: string,
    category: "queue" | "in_progress" | "done",
    outcome: string | null = null,
    weight: number | null = null,
  ) => ({
    id,
    category,
    outcome,
    weight,
  });

  test("three children and two own checklist items: equal weights, a checklist child counted once", () => {
    const progress = computeProgress(
      "both",
      false,
      "in_progress",
      [{ done: true }, { done: false }, { done: false, childId: "a" }],
      [child("a", "done", "fixed"), child("b", "done", "fixed"), child("c", "in_progress")],
    );
    // 2 пункта + 3 ребёнка = 5 единиц; готовы: пункт 1, a (через чеклист), b.
    expect(progress).toEqual({ done: 3, total: 5, percent: 60 });
  });

  test("a cancelled child does not pull the progress down", () => {
    const progress = computeProgress(
      "children",
      false,
      "in_progress",
      [],
      [child("a", "done", "fixed"), child("b", "done", "cancelled")],
    );
    expect(progress).toEqual({ done: 1, total: 1, percent: 100 });
  });

  test("weights by estimate; a child without an estimate gets the average", () => {
    const progress = computeProgress(
      "children",
      true,
      "in_progress",
      [],
      [child("a", "done", "fixed", 8), child("b", "queue", null, 2), child("c", "queue")],
    );
    expect(progress).toEqual({ done: 8, total: 15, percent: 53 });
  });

  test("status: the first child in work starts the parent; all closed raises the flag; a reopened child reopens the parent", () => {
    expect(
      statusRollup("queue", [
        { category: "in_progress", outcome: null },
        { category: "queue", outcome: null },
      ]),
    ).toEqual({
      action: "start",
      suggestClose: false,
    });
    expect(
      statusRollup("in_progress", [
        { category: "done", outcome: "fixed" },
        { category: "done", outcome: "cancelled" },
      ]),
    ).toEqual({
      action: null,
      suggestClose: true,
    });
    expect(statusRollup("done", [{ category: "in_progress", outcome: null }])).toEqual({
      action: "reopen",
      suggestClose: false,
    });
    expect(statusRollup("done", [{ category: "done", outcome: "fixed" }])).toEqual({
      action: null,
      suggestClose: false,
    });
  });

  test("dates: the earliest start and the latest end of the children", () => {
    expect(
      datesRollup([
        { start: "2026-11-03", end: "2026-11-10" },
        { start: "2026-11-05", end: "2026-11-21" },
        { start: null, end: null },
      ]),
    ).toEqual({ start: "2026-11-03", end: "2026-11-21" });
  });
});

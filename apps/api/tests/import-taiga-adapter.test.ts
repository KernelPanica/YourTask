import { expect, test } from "vitest";
import { normalizeTaiga, suggestTaigaProject, suggestTaigaStatus } from "../src/import/taiga.js";
import type { ImportEntry, TaigaOptions } from "../src/import/model.js";

const created_date = "2024-01-02T03:04:05Z";
const card = (ref: number, extra: Record<string, unknown> = {}) => ({
  ref,
  subject: `Card ${ref}`,
  status: "Testing",
  created_date,
  ...extra,
});
const options: TaigaOptions = {
  profile: "aos-legacy",
  namespace: "fixture",
  statusMap: { General: { Testing: "Test", "To Research": "Backlog" }, Core: { Testing: "Test" } },
};

test("normalizes independent standard exports preserving people, dates, history, parents and embedded attachment data", () => {
  const entries: ImportEntry[] = [];
  const output = normalizeTaiga(
    [
      {
        name: "General",
        slug: "general",
        memberships: [{ user: "owner@example.org" }],
        user_stories: [
          card(1, {
            owner: "owner@example.org",
            assigned_users: ["one@example.org", "two@example.org"],
            tags: [["team", "#fff"]],
            due_date: "2024-02-01",
            history: [
              {
                created_at: created_date,
                user: ["owner@example.org", "Original Owner"],
                comment: "Context",
                diff: { status: ["To Research", "Testing"] },
              },
            ],
            attachments: [
              { name: "proof.txt", attached_file: { name: "proof.txt", data: "aGVsbG8=" }, size: 5, created_date },
            ],
          }),
        ],
        tasks: [card(2, { user_story: 1 })],
      },
      { name: "Core", slug: "core", issues: [card(1)] },
    ],
    options,
    (entry) => entries.push(entry),
  );
  expect(output.tickets).toHaveLength(3);
  const story = output.tickets[0]!;
  expect(story.legacyNumber).toBe("General #1");
  expect(story.sourceKey).not.toBe(output.tickets[2]!.sourceKey);
  expect(story.tags).toEqual(["team"]);
  expect(story.assigneeKeys).toHaveLength(2);
  expect(story.createdAt).toBe(Date.parse(created_date));
  expect(story.endDate).toBe("2024-02-01");
  expect(story.history.find((event) => event.field === "status")).toMatchObject({
    field: "status",
    fromText: "Backlog",
    toText: "Test",
  });
  expect(story.comments[0]).toMatchObject({ body: "Context", createdAt: Date.parse(created_date) });
  expect(output.relations[0]).toMatchObject({
    fromKey: story.sourceKey,
    toKey: output.tickets[1]!.sourceKey,
    kind: "parent",
  });
  expect(output.attachments[0]).toMatchObject({
    ticketKey: story.sourceKey,
    inlineData: "aGVsbG8=",
    name: "proof.txt",
    size: 5,
  });
  expect(output.tickets[2]).toMatchObject({ spaceSlug: "core", typeKey: "bug" });
});

test("unapproved statuses, ambiguous projects and invalid dates produce explicit losses", () => {
  const entries: ImportEntry[] = [];
  const output = normalizeTaiga(
    [
      { name: "Hypotheses", user_stories: [card(1)] },
      { name: "General", tasks: [card(2, { status: "Unknown" }), card(3, { created_date: "invalid" })] },
    ],
    options,
    (entry) => entries.push(entry),
  );
  expect(output.tickets).toEqual([]);
  expect(entries.filter((entry) => entry.kind === "ticket" && entry.state === "loss")).toHaveLength(3);
  expect(entries.some((entry) => entry.kind === "project" && entry.state === "loss")).toBe(true);
});

test("R-2.31 project decisions and roadmap conversion are explicit", () => {
  const output = normalizeTaiga(
    [
      { name: "Production", user_stories: [card(1)] },
      { name: "Roadmap", user_stories: [card(1)] },
    ],
    {
      profile: "aos-legacy",
      priorWork: { production: "archive" },
      statusMap: { Production: { Testing: "Test" }, Roadmap: { Testing: "Test" } },
    },
    () => {},
  );
  expect(output.tickets[0]).toMatchObject({ archiveReason: "postponed", spaceSlug: "production" });
  expect(output.tickets[1]).toMatchObject({ typeKey: "epic" });
  expect(suggestTaigaProject("Рэднек Сенситив", "aos-legacy").space).toBe("Дирекция");
  expect(suggestTaigaProject("Архив", "aos-legacy").archiveReason).toBe("не размечено");
  expect(suggestTaigaStatus("Testing", "aos-legacy").name).toBe("Test");
});

test("cross-project epic refs resolve slugs and duplicate source refs are reported", () => {
  const entries: ImportEntry[] = [];
  const output = normalizeTaiga(
    [
      {
        name: "General",
        epics: [card(10, { related_user_stories: [{ user_story: 1, source_project_slug: "core-team" }] })],
      },
      { name: "Core", slug: "core-team", user_stories: [card(1), card(1)] },
    ],
    options,
    (entry) => entries.push(entry),
  );
  expect(output.relations[0]?.toKey).toBe(output.tickets[1]?.sourceKey);
  expect(output.tickets).toHaveLength(2);
  expect(entries.some((entry) => entry.message?.includes("Duplicate"))).toBe(true);
});

test("malformed collections fail visibly and history status IDs without definitions remain incomplete", () => {
  expect(() => normalizeTaiga([{ name: "General", tasks: {} }], options, () => {})).toThrow("expected an array");
  const entries: ImportEntry[] = [];
  const output = normalizeTaiga(
    [{ name: "General", tasks: [card(1, { history: [{ created_at: created_date, diff: { status: [33, 44] } }] })] }],
    options,
    (entry) => entries.push(entry),
  );
  expect(output.tickets[0]?.historyIncomplete).toBe(true);
  expect(output.tickets[0]?.history.find((event) => event.field === "status")).toMatchObject({ from: 33, to: 44 });
  expect(entries.some((entry) => entry.message?.includes("Historical status"))).toBe(true);
});

test("restricted history and standalone comments cannot leak through raw history or diffs", () => {
  const entries: ImportEntry[] = [];
  const restricted = [{ is_hidden: true }, { delete_comment_date: created_date }, { is_private: true }];
  const output = normalizeTaiga(
    [
      {
        name: "General",
        tasks: [
          card(1, {
            history: restricted.map((flags, i) => ({
              id: `history-${i}`,
              created_at: created_date,
              ...flags,
              comment: "SECRET",
              comment_versions: [{ comment: "SECRET VERSION" }],
              snapshot: { comment: "SECRET SNAPSHOT", status: "Testing" },
              diff: {
                comment: ["SECRET BEFORE", "SECRET AFTER"],
                snapshot: [null, { body: "SECRET NESTED" }],
                status: ["To Research", "Testing"],
              },
            })),
            comments: restricted.map((flags, i) => ({
              id: `comment-${i}`,
              created_at: created_date,
              ...flags,
              body: "SECRET STANDALONE",
            })),
          }),
        ],
      },
    ],
    options,
    (entry) => entries.push(entry),
  );
  expect(output.tickets[0]!.comments).toEqual([]);
  expect(JSON.stringify(output)).not.toContain("SECRET");
  expect(output.tickets[0]!.history.filter((event) => event.field === "status")).toHaveLength(3);
  expect(entries.filter((entry) => entry.kind === "comment" && entry.state === "loss")).toHaveLength(6);
});

test("source IDs remain stable across project display-name changes and cross-project aliases resolve to them", () => {
  const before = normalizeTaiga([{ name: "General", slug: "general-stable", tasks: [card(1)] }], options, () => {});
  const after = normalizeTaiga(
    [{ name: "Renamed General", slug: "general-stable", tasks: [card(1)] }],
    {
      projectMap: { "general-stable": { spaceSlug: "production" } },
      statusMap: { "general-stable": { Testing: "Test" } },
      namespace: "fixture",
    },
    () => {},
  );
  expect(after.tickets[0]!.sourceKey).toBe(before.tickets[0]!.sourceKey);
  const crossProject = normalizeTaiga(
    [
      {
        name: "General",
        slug: "general",
        epics: [card(2, { related_user_stories: [{ user_story: 1, source_project_slug: "core-stable" }] })],
      },
      { id: 123, name: "Core", slug: "core-stable", user_stories: [card(1)] },
    ],
    options,
    () => {},
  );
  expect(crossProject.relations[0]!.toKey).toBe(crossProject.tickets[1]!.sourceKey);
});

test("skipped comment and history source keys reuse source IDs rather than list positions", () => {
  const project = {
    name: "General",
    tasks: [
      card(1, {
        history: [{ id: 71, created_at: created_date, comment: "Comment" }],
        comments: [{ id: 83, created_at: created_date, body: "Separate" }],
        attachments: [{ id: 97, name: "sample" }],
      }),
    ],
  };
  const entries: ImportEntry[] = [];
  const imported = normalizeTaiga([project], options, () => {});
  normalizeTaiga([project], {}, (entry) => entries.push(entry));
  for (const comment of imported.tickets[0]!.comments) {
    // Namespace is the only intentional difference between these invocations.
    expect(
      entries.some(
        (entry) => entry.kind === "comment" && entry.sourceKey === comment.sourceKey.replaceAll("fixture", "taiga"),
      ) && entries.some((entry) => entry.kind === "history" && entry.sourceKey.endsWith(":71")),
    ).toBe(true);
  }
  expect(entries.some((entry) => entry.kind === "attachment" && entry.sourceKey.endsWith(":97"))).toBe(true);
});

test("neutral imports never infer a department or status from organization names", async () => {
  const { previewTaiga } = await import("../src/import/taiga.js");
  expect(suggestTaigaProject("Core")).toMatchObject({ space: null, requiresDecision: true });
  expect(suggestTaigaStatus("Testing")).toEqual({ name: "Testing", archiveReason: null });
  const projects = [{ name: "General", tasks: [card(1, { status: "Unknown" })] }];
  expect(previewTaiga(projects, {})).toMatchObject([
    { mapping: null, statuses: [{ source: "Unknown", target: null, requiresDecision: true }] },
  ]);
  expect(normalizeTaiga(projects, {}, () => {}).tickets).toEqual([]);
  expect(
    normalizeTaiga(
      projects,
      { projectMap: { General: { spaceSlug: "team" } }, statusMap: { General: { Unknown: "Review" } } },
      () => {},
    ).tickets[0],
  ).toMatchObject({ spaceSlug: "team", statusName: "Review" });
});

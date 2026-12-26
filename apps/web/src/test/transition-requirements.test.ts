import { describe, expect, test } from "vitest";
import { requirementField, transitionRequirementText } from "../features/tickets/transitionRequirements";
import { translate, type MessageKey } from "../i18n";

const t = (key: MessageKey, params?: Record<string, string | number>) => translate("ru", key, params);
const fieldName = (key: string) => key;

describe("transition requirement wording", () => {
  test.each(["tester", "assignees"] as const)("local and server %s requirements use the same wording", (role) => {
    const field = requirementField({ kind: "comment", role });
    const text = transitionRequirementText(field, "English fallback", t, fieldName);
    expect(text).toContain("после перехода в текущий статус");
    expect(text).not.toContain("English");
    expect(text).not.toContain("не назначен");
  });

  test.each([["tester", "assignees"], ["people.tester", "people.assignees"], ["people"]])(
    "does not infer an unassigned role from masked data (%s)",
    (...masked) => {
      const ticket = {
        people: { tester: null, assignees: [], customer: null, watchers: [] },
        masked,
      };
      expect(transitionRequirementText("comment.tester", "", t, fieldName, ticket)).not.toContain("не назначен");
      expect(transitionRequirementText("comment.assignees", "", t, fieldName, ticket)).not.toContain("не назначен");
    },
  );

  test("preserves unknown server messages", () => {
    expect(transitionRequirementText("comment.future_role", "New server condition", t, fieldName)).toBe(
      "New server condition",
    );
  });
});

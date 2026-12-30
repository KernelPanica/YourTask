import { describe, expect, test } from "vitest";
import { isDocumentUrl, missingRequirements, type Ticket } from "@yourtask/contracts";
import {
  requirementEditor,
  requirementField,
  workflowStep,
  isWorkflowDenial,
  transitionRequirementText,
} from "../features/tickets/transitionRequirements";
import { translate, type MessageKey } from "../i18n";

const t = (key: MessageKey, params?: Record<string, string | number>) => translate("ru", key, params);
const fieldName = (key: string) => key;

describe("transition requirement wording", () => {
  test("suggests the next workflow step only for the current actionable status", () => {
    const step = (id: string, category: "in_progress" | "queue" | "done", outcomes: string[] = []) => ({
      id,
      name: id,
      category,
      outcomes,
      waiting: false,
      requirements: [],
      responsibleRoles: [],
      freezeRequirements: false,
    });
    const scheme = {
      strictOrder: false,
      statuses: [
        step("Start", "queue"),
        step("Cancelled", "done", ["cancelled"]),
        step("Review", "in_progress"),
        step("Ready", "done", ["done"]),
      ],
    };
    const card = { statusId: "Start", archived: null, outcome: null, permissions: { status: true } };
    expect(workflowStep(scheme, card, t)).toContain("Review");
    expect(workflowStep({ ...scheme, strictOrder: true }, card, t)).toBe(t("ticket.noNext"));
    expect(workflowStep(scheme, { ...card, statusId: "Ready" }, t)).toBe(t("ticket.finished"));
    expect(workflowStep(scheme, { ...card, statusId: "Cancelled", outcome: "cancelled" }, t)).toBe(
      t("ticket.closedWithoutCompletion"),
    );
    expect(workflowStep(scheme, { ...card, statusId: "retired" }, t)).toBe(t("ticket.noNext"));
    expect(
      workflowStep(scheme, { ...card, archived: { reason: "postponed", at: "2026-01-01T00:00:00.000Z" } }, t),
    ).toBe(t("ticket.statusArchived"));
    expect(workflowStep(scheme, { ...card, permissions: { ...card.permissions, status: false } }, t)).toBe(
      t("ticket.statusReadOnly"),
    );
  });
  test("role, QA and generic refusals do not share misleading prompts", () => {
    expect(isWorkflowDenial({ code: "forbidden", problem: { errors: [{ field: "people.tester" }] } })).toBeFalsy();
    for (const field of ["rework_owner", "rework_submission", "rework_tester"]) {
      expect(isWorkflowDenial({ code: "forbidden", problem: { errors: [{ field }] } })).toBe(true);
      expect(transitionRequirementText(field, "hidden diagnostic", t, fieldName)).not.toContain("hidden");
    }
  });
  test("hidden values never offer an editor or resolve the field label", () => {
    const card = {
      masked: ["values.cost", "people.reviewerIds", "description"],
      permissions: { edit: true },
    } as Ticket;
    for (const field of ["values.cost", "tester_if_required", "people.tester", "description"]) {
      expect(
        transitionRequirementText(
          field,
          "internal",
          t,
          () => {
            throw new Error("resolved masked key");
          },
          card,
        ),
      ).toBe(t("ticket.req.hidden"));
      expect(requirementEditor(field, card)).toBeNull();
    }
  });
  test("child-linked items and manual criteria have distinct guidance", () => {
    const card = {
      masked: [],
      checklist: [{ id: "1", childKey: "TEST-1", text: "Child", done: false }],
    } as unknown as Ticket;
    const hint = () => transitionRequirementText("checklist_done", "", t, fieldName, card);
    expect(hint()).toBe(t("ticket.req.childOpen"));
    card.checklist.push({ id: "2", text: "Manual", done: false });
    expect(hint()).toBe(t("ticket.req.mixedChecklist"));
    card.checklist[0]!.done = true;
    expect(hint()).toBe(t("ticket.req.checklist_done"));
  });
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

test("document slots retain legacy links and require a binding for plain text", () => {
  const subject = {
    documentBindings: { spec: false },
    values: { spec: "Первая строка\nВторая строка" },
  } as unknown as Ticket;
  const target = { requirements: [{ kind: "field" as const, fieldKey: "spec" }] };
  expect(missingRequirements(target, subject)).toHaveLength(1);
  expect(missingRequirements(target, { ...subject, documentBindings: { spec: true } })).toHaveLength(0);
  expect(missingRequirements(target, { ...subject, documentBindings: {} })).toHaveLength(0);
  for (const address of ["http://team.test/spec", "https://docs.example.test/слово?rev=1#heading"]) {
    expect(isDocumentUrl(address)).toBe(true);
    expect(missingRequirements(target, { ...subject, values: { spec: address } })).toHaveLength(0);
  }
  for (const address of ["notes", "/draft", "https://", "ftp://files.test/spec", "https://name@docs.test/spec"]) {
    expect(isDocumentUrl(address)).toBe(false);
    expect(missingRequirements(target, { ...subject, values: { spec: address } })).toHaveLength(1);
  }
  expect(subject.values.spec).toBe("Первая строка\nВторая строка");
});

test("only an assigned reviewer gets the comment shortcut, and all-reviewer approval is explicit", () => {
  const people = {
    reviewers: [{ id: "p1" }, { id: "p2" }],
    tester: { id: "p1" },
    assignees: [{ id: "p3" }],
  } as Ticket["people"];
  const permissions = { comment: true, edit: true, assign: true } as Ticket["permissions"];
  const ticket = { people, permissions, masked: [] as string[], reviewPolicy: "all" as const };
  expect(transitionRequirementText("comment.tester", "", t, fieldName, ticket)).toContain("каждого");
  expect(requirementEditor("comment.tester", ticket, "p2")).toBe("comments");
  expect(requirementEditor("comment.tester", ticket, "p3")).toBeNull();
  expect(requirementEditor("comment.assignees", ticket, "p3")).toBe("comments");
  expect(requirementEditor("comment.assignees", ticket, "p1")).toBeNull();
  expect(
    requirementEditor("comment.tester", { ...ticket, permissions: { ...permissions, comment: false } }, "p2"),
  ).toBeNull();
  for (const key of ["people", "tester", "people.reviewerIds", "reviewers"]) {
    const hidden = { ...ticket, masked: [key] };
    expect(requirementEditor("comment.tester", hidden, "p2")).toBeNull();
    expect(transitionRequirementText("comment.tester", "", t, fieldName, hidden)).not.toContain("каждого");
  }
  expect(
    requirementEditor("comment.tester", { ...ticket, people: { ...people, tester: null, reviewers: [] } }, "p2"),
  ).toBe("tester");
  expect(requirementEditor("goal_or_milestone", ticket, "p2")).toBe("relations");
});

test("opens all enclosing disclosures and focuses the exact existing editor", async () => {
  const { focusTransitionEditor } = await import("../features/tickets/transitionRequirements");
  const root = document.createElement("section");
  root.innerHTML =
    '<details><summary>More</summary><details><summary>Requirements</summary><div tabindex="-1" data-transition-editor="description">Description</div></details></details>';
  document.body.append(root);
  focusTransitionEditor(root, "description");
  expect([...root.querySelectorAll("details")].every((item) => item.open)).toBe(true);
  expect(document.activeElement).toBe(root.querySelector("[data-transition-editor]"));
  root.remove();
});

import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { Ticket, TicketField, TicketTransition, WorkflowStatus } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { TransitionDraft, hasInlineTransitionControl } from "../features/tickets/TransitionDraft";

vi.mock("../api/hooks", () => ({ usePeople: () => ({ data: { items: [{ id: "p1", name: "Reviewer One" }] } }) }));
vi.mock("../features/setup/fieldValues", () => ({
  ValueEditor: ({ field, value, onChange }: { field: TicketField; value: string; onChange(value: string): void }) => (
    <textarea aria-label={field.name} value={value ?? ""} onChange={(event) => onChange(event.target.value)} />
  ),
}));
const fields = [
  { id: "f1", key: "spec", name: "Specification" },
  { id: "f2", key: "existing", name: "Existing value" },
  { id: "f3", key: "secret", name: "Masked field" },
] as TicketField[];
const ticket = {
  key: "SYN-1",
  version: 3,
  values: { existing: "Retained" },
  description: "",
  checklist: [],
  masked: ["secret"],
  permissions: { edit: true, assign: true },
  people: { assignees: [], tester: null, customer: null },
} as unknown as Ticket;
const target = {
  requirements: [
    { kind: "field", fieldKey: "spec" },
    { kind: "field", fieldKey: "existing" },
    { kind: "field", fieldKey: "secret" },
    { kind: "description" },
    { kind: "people", role: "tester" },
  ],
} as WorkflowStatus;
function Harness({ disabled = false }: { disabled?: boolean }) {
  const [draft, setDraft] = useState<NonNullable<TicketTransition["changes"]>>({});
  return (
    <I18nProvider locale="en">
      <TransitionDraft
        ticket={ticket}
        target={target}
        fields={fields}
        draft={draft}
        onChange={setDraft}
        disabled={disabled}
      />
      <output>{JSON.stringify(draft)}</output>
    </I18nProvider>
  );
}
test("missing controls retain multiline drafts locally and omit existing or masked fields", async () => {
  render(<Harness />);
  expect(screen.getByText("Filled in form: 0 of 3")).toBeInTheDocument();
  expect(screen.getByText("The server will validate requirements when you move.")).toBeInTheDocument();
  expect(screen.queryByLabelText("Existing value")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Masked field")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Specification"), { target: { value: "One\nTwo" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Draft description" } });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Review" } });
  fireEvent.click(await screen.findByRole("option", { name: "Reviewer One" }));
  expect(screen.getByText("Filled in form: 3 of 3")).toBeInTheDocument();
  expect(screen.getByLabelText("Specification")).toHaveValue("One\nTwo");
  expect(screen.getByRole("status")).toHaveTextContent(
    JSON.stringify({ values: { spec: "One\nTwo" }, description: "Draft description", people: { reviewerIds: ["p1"] } }),
  );
});
test("a child criterion links only to an available child and cannot be checked manually", () => {
  const subject = {
    ...ticket,
    checklist: [
      { id: "a", text: "Linked", childKey: "SYN-2", done: false },
      { id: "b", text: "Restricted", childKey: "HIDDEN-111", done: false },
      { id: "c", text: "Manual", done: false },
    ],
    relations: { children: [{ available: true, key: "SYN-2", titleOnly: false }, { available: false }] },
  } as unknown as Ticket;
  const { container } = render(
    <I18nProvider locale="en">
      <TransitionDraft
        ticket={subject}
        target={{ ...target, requirements: [{ kind: "checklist_done" }] }}
        fields={fields}
        draft={{}}
        onChange={() => {}}
        disabled={false}
      />
    </I18nProvider>,
  );
  expect(screen.getByRole("link", { name: "Open SYN-2" })).toHaveAttribute("href", "/tickets/SYN-2");
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByRole("checkbox", { name: "Manual" })).toBeEnabled();
  expect(container.innerHTML).not.toContain("HIDDEN-111");
});
test("pending or unauthorized draft controls are disabled", () => {
  render(<Harness disabled />);
  expect(screen.getByLabelText("Specification")).toBeDisabled();
  expect(screen.getByLabelText("Description")).toBeDisabled();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

test("only permitted inline controls replace a hint; external checks, protected data and child warnings remain", () => {
  expect(hasInlineTransitionControl("values.spec", ticket, fields)).toBe(true);
  expect(hasInlineTransitionControl("values.unknown", ticket, fields)).toBe(false);
  expect(hasInlineTransitionControl("values.secret", ticket, fields)).toBe(false);
  for (const field of [
    "comment.tester",
    "no_blocking_bugs",
    "goal_or_milestone",
    "bug_report",
    "rework_test",
    "unavailable",
  ])
    expect(hasInlineTransitionControl(field, ticket, fields)).toBe(false);
  const reader = { ...ticket, permissions: { ...ticket.permissions, edit: false, assign: false } };
  for (const field of ["values.spec", "description", "people.tester", "people.assignees", "checklist_present"])
    expect(hasInlineTransitionControl(field, reader, fields)).toBe(false);
  const parent = { ...ticket, checklist: [{ id: "child", text: "Child", childKey: "SYN-2", done: false }] };
  expect(hasInlineTransitionControl("checklist_done", parent, fields)).toBe(false);
});

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Ticket, TicketField } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { TransitionField } from "../features/tickets/TransitionFields";

const mutate = vi.fn();
vi.mock("../api/hooks", () => ({ useUpdateTicket: () => ({ mutate, isPending: false, isError: false }) }));
vi.mock("../features/setup/fieldValues", () => ({
  ValueEditor: ({ field, value, onChange }: { field: TicketField; value: string; onChange(value: string): void }) => (
    <textarea aria-label={field.name} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
  ),
}));
const field = { id: "f1", key: "spec", name: "Specification", kind: "text" } as TicketField;
const ticket = { key: "AOS-1", version: 3, values: {}, permissions: { edit: true } } as unknown as Ticket;
const mount = (item: Ticket) => (
  <I18nProvider locale="en">
    <TransitionField ticket={item} field={field} onError={() => vi.fn()} />
  </I18nProvider>
);
beforeEach(() => mutate.mockReset());
test("saves missing field through versioned ordinary edit without changing status", () => {
  render(mount(ticket));
  fireEvent.change(screen.getByLabelText("Specification"), { target: { value: "line 1\nline 2" } });
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
  expect(mutate.mock.calls[0]?.[0]).toEqual({ version: 3, values: { spec: "line 1\nline 2" } });
});
test("live updates retain draft and original version so server can reject stale edits", () => {
  const view = render(mount(ticket));
  fireEvent.change(screen.getByLabelText("Specification"), { target: { value: "My draft" } });
  view.rerender(mount({ ...ticket, version: 4 }));
  expect(screen.getByLabelText("Specification")).toHaveValue("My draft");
  fireEvent.click(screen.getByRole("button", { name: /save/i }));
  expect(mutate.mock.calls[0]?.[0]).toEqual({ version: 3, values: { spec: "My draft" } });
});
test("read-only viewer cannot submit fields", () => {
  render(mount({ ...ticket, permissions: { ...ticket.permissions, edit: false } }));
  expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
  expect(screen.getByLabelText("Specification")).toBeDisabled();
});

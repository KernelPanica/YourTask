import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, afterAll, expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";

// Native dialog keyboard and focus behavior is covered in SDK Chromium tests.
// This shim exposes it in jsdom for the product API/authorization test.
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterAll(() => {
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
});

test("scale deletion requires confirmation, preserves server errors for retry and hides system deletion", async () => {
  let attempts = 0,
    removed = false;
  const scale = {
    id: "custom",
    key: "custom",
    name: "Custom scale",
    kind: "numeric",
    unit: "pts",
    system: false,
    values: [],
  };
  const system = { ...scale, id: "days", key: "days", name: "Days", system: true };
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("en", "superadmin") }),
    "GET /api/v1/estimate-scales": () => ({ status: 200, body: { items: removed ? [system] : [system, scale] } }),
    "GET /api/v1/estimate-converter": () => ({ status: 200, body: { spaceId: null, inherited: false, entries: [] } }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "DELETE /api/v1/estimate-scales/custom": () => {
      attempts++;
      if (attempts === 1)
        return {
          status: 409,
          body: { status: 409, code: "conflict", title: "Conflict", type: "x", requestId: "test" },
        };
      removed = true;
      return { status: 204 };
    },
  });
  renderApp("/estimates", "en");
  const card = (await screen.findByRole("heading", { name: "Custom scale" })).closest(".ui-card") as HTMLElement;
  expect(
    within((await screen.findByRole("heading", { name: "Days" })).closest(".ui-card") as HTMLElement).queryByRole(
      "button",
      { name: "Delete" },
    ),
  ).toBeNull();
  const trigger = within(card).getByRole("button", { name: "Delete" });
  await userEvent.click(trigger);
  let dialog = screen.getByRole("dialog", { name: "Delete" });
  expect(attempts).toBe(0);
  await userEvent.click(within(dialog).getAllByRole("button", { name: "Cancel" })[1]!);
  expect(attempts).toBe(0);
  await userEvent.click(trigger);
  dialog = screen.getByRole("dialog", { name: "Delete" });
  await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(within(dialog).getByRole("alert")).toBeVisible());
  expect(attempts).toBe(1);
  await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Custom scale" })).toBeNull());
  expect(attempts).toBe(2);
  const requests = calls.filter((call) => call.method === "DELETE");
  expect(requests.map((call) => call.path)).toEqual([
    "/api/v1/estimate-scales/custom",
    "/api/v1/estimate-scales/custom",
  ]);
});

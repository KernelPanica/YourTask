import { EditorView } from "@codemirror/view";
import { act } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, test, expect } from "vitest";
import { starterZones, DEFAULT_BOARD_PREFS } from "@yourtask/contracts";
import { mockApi, meFixture, renderApp, SPACE_RIGHTS } from "./utils";

afterEach(() => {
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
});

const space = {
  id: "space-core",
  slug: "core",
  name: "Core",
  description: "",
  rights: SPACE_RIGHTS,
  archived: null,
  isTest: false,
  enforceSubordination: false,
};
const type = {
  id: "type-task",
  key: "task",
  name: "Задача",
  color: "#123456",
  icon: "check",
  templates: [{ id: "template-task", name: "Task template" }],
  outcomes: [],
  fieldIds: [],
};
const status = { id: "s-backlog", name: "Backlog", category: "queue", waiting: false, outcomes: [] };

test.each(["space", "board"])(
  "%s creation sends Markdown multiline description and omits blank draft",
  async (surface) => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value() {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value() {
        this.removeAttribute("open");
      },
    });
    const zones = starterZones();
    zones[0]!.statuses = ["Backlog"];
    const endpoint = surface === "space" ? "/api/v1/tickets" : "/api/v1/boards/board-core/tickets";
    const calls = mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture() }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [space] } }),
      "GET /api/v1/spaces/space-core": () => ({ status: 200, body: space }),
      "GET /api/v1/tickets?spaceId=space-core&archived=exclude&sort=number": () => ({
        status: 200,
        body: { items: [] },
      }),
      "GET /api/v1/ticket-types": () => ({ status: 200, body: { items: [type] } }),
      "GET /api/v1/ticket-types/type-task/scheme?spaceId=space-core": () => ({
        status: 200,
        body: { statuses: [status] },
      }),
      "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
      "GET /api/v1/boards/board-core": () => ({
        status: 200,
        body: {
          board: {
            id: "board-core",
            name: "Core",
            kind: "custom",
            owner: { kind: "space", spaceId: space.id, spaceName: space.name, spaceSlug: space.slug },
            zones,
            query: "",
            canEdit: true,
            lanes: "parent",
            sort: "due",
            doneDays: 14,
            chips: [],
            tqlLanes: [],
            tqlChips: [],
          },
          prefs: DEFAULT_BOARD_PREFS,
          cards: [],
          schemes: {},
          hiddenDone: 0,
          dimensions: [],
          laneHits: {},
          chipHits: {},
          refine: null,
          overflow: 0,
          tookMs: 1,
        },
      }),
      "POST /api/v1/tickets/parent-suggestions": () => ({ status: 200, body: { items: [] } }),
      [`POST ${endpoint}`]: () => ({
        status: 201,
        body: surface === "space" ? { key: "AOS-1" } : { ticket: { key: "AOS-1" }, onBoard: true },
      }),
    });
    renderApp(surface === "space" ? "/spaces/space-core?tab=tickets" : "/boards/board-core");
    for (const description of ["Первая строка\nВторая строка", "   "]) {
      fireEvent.click(
        (await screen.findAllByRole("button", { name: surface === "space" ? "Создать тикет" : /^Создать в/ }))[0]!,
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: /Описание.*Markdown/ }));
      const field = within(dialog).getByRole("textbox", { name: "Описание" });
      const view = EditorView.findFromDOM(field)!;
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: surface === "space" ? "Название нового тикета" : "Название" }),
        { target: { value: "New ticket" } },
      );
      act(() => view.dispatch({ changes: { from: 0, insert: description } }));
      const submit = within(dialog).getByRole("button", {
        name: surface === "space" ? "Создать тикет" : "Создать",
      });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.submit(submit.closest("form")!);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const body = JSON.parse(
        String(calls.filter(({ path, method }) => path === endpoint && method === "POST").at(-1)?.init?.body),
      );
      if (description.trim()) expect(body.description).toBe(description);
      else expect(body).not.toHaveProperty("description");
    }
  },
);

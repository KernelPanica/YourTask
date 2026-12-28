import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";
for (const lang of ["ru", "en"] as const)
  test(`scale settings retain explicit value identities while renaming and reordering (${lang})`, async () => {
    const scale = {
      id: "custom",
      key: "custom",
      name: "Custom scale",
      kind: "ordinal",
      unit: null,
      system: false,
      values: [
        { id: "stable-s", label: "S" },
        { id: "stable-m", label: "M" },
      ],
    };
    let saved: unknown;
    mockApi({
      "GET /api/v1/me": () => ({ status: 200, body: meFixture(lang, "superadmin") }),
      "GET /api/v1/estimate-scales": () => ({ status: 200, body: { items: [scale] } }),
      "GET /api/v1/estimate-converter": () => ({ status: 200, body: { spaceId: null, inherited: false, entries: [] } }),
      "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
      "PATCH /api/v1/estimate-scales/custom": (init) => {
        saved = JSON.parse(String(init?.body));
        return { status: 200, body: scale };
      },
    });
    renderApp("/estimates", lang);
    const card = (await screen.findByRole("heading", { name: "Custom scale" })).closest(".ui-card") as HTMLElement;
    const fields = within(card.querySelector("fieldset")!).getAllByRole("textbox");
    await userEvent.clear(fields[0]!);
    await userEvent.type(fields[0]!, "Small");
    await userEvent.click(
      within(card).getByRole("button", { name: lang === "ru" ? "Ниже: Small" : "Move down: Small" }),
    );
    await userEvent.click(within(card).getByRole("button", { name: lang === "ru" ? "Сохранить" : "Save" }));
    await waitFor(() =>
      expect(saved).toEqual({
        name: "Custom scale",
        valueEntries: [
          { id: "stable-m", label: "M" },
          { id: "stable-s", label: "Small" },
        ],
      }),
    );
  });

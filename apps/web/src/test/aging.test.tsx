import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { Space } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { SpaceAgingSettings } from "../features/spaces/SpaceAgingSettings";
import { QueryEditor } from "../features/search/QueryEditor";
import { mockApi } from "./utils";

function settings(agingDays: number | null, waitingAgingDays: number | null) {
  const space = { id: "space-1", agingDays, waitingAgingDays } as Space;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider locale="ru">
        <SpaceAgingSettings space={space} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("card aging settings", () => {
  test("saves separate ordinary and waiting thresholds, then disables waiting", async () => {
    const calls = mockApi({
      "PATCH /api/v1/spaces/space-1": (init) => ({
        status: 200,
        body: { id: "space-1", ...JSON.parse(String(init?.body)) },
      }),
    });
    settings(null, null);
    expect(screen.getByLabelText("Обычные статусы, дней")).toBeDisabled();
    expect(screen.getByLabelText("Статусы ожидания, дней")).toBeDisabled();
    expect(screen.getByLabelText("Обычные статусы, дней")).toHaveValue(null);
    expect(screen.getByLabelText("Статусы ожидания, дней")).toHaveValue(null);
    fireEvent.click(screen.getByLabelText("Старение обычных статусов"));
    expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Обычные статусы, дней"), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText("Старение статусов ожидания"));
    fireEvent.change(screen.getByLabelText("Статусы ожидания, дней"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("status");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ agingDays: 3, waitingAgingDays: 10 });
    fireEvent.click(screen.getByLabelText("Старение статусов ожидания"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ agingDays: 3, waitingAgingDays: null });
  });

  test("does not submit invalid day values", () => {
    const calls = mockApi({});
    settings(3, null);
    for (const value of ["0", "-1", "1.5", ""]) {
      fireEvent.change(screen.getByLabelText("Обычные статусы, дней"), { target: { value } });
      expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
    }
    expect(calls).toHaveLength(0);
  });

  test("preserves editable input and shows a save error", async () => {
    mockApi({ "PATCH /api/v1/spaces/space-1": () => ({ status: 403, body: { code: "forbidden" } }) });
    settings(3, null);
    fireEvent.change(screen.getByLabelText("Обычные статусы, дней"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Обычные статусы, дней")).toHaveValue(4);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("zero-argument aged predicate is offered in query chips without an argument field", () => {
    const change = vi.fn();
    render(
      <I18nProvider locale="ru">
        <QueryEditor value="" onChange={change} onSubmit={vi.fn()} vocabulary={undefined} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "условие" }));
    fireEvent.change(screen.getByLabelText("Поле"), { target: { value: "fn:aged" } });
    expect(screen.queryByLabelText("Аргументы")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(change).toHaveBeenCalledWith("aged()");
  });
});

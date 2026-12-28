import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { I18nProvider } from "../i18n";
import { PackageResult } from "../features/consolidation/PackageResult";
test("atomic failure marks every row unapplied, distinguishes a version conflict and lists exclusions separately", () => {
  render(
    <I18nProvider locale="ru">
      <PackageResult
        result={{
          atomic: true,
          phase: "confirm",
          outcome: "rejected",
          rows: [
            { key: "SYN-1", state: "not_applied" },
            { key: "SYN-2", state: "not_applied", conflict: { code: "version_conflict", fields: ["version"] } },
          ],
          excludedKeys: ["SYN-3"],
          conflicts: [
            { key: "SYN-2", code: "version_conflict", fields: ["version"] },
            { code: "conflict", fields: [] },
          ],
        }}
      />
    </I18nProvider>,
  );
  const region = screen.getByRole("region", { name: "Результат атомарного пакета" });
  expect(region).toHaveTextContent("Ни одна строка не применена");
  expect(within(region).getAllByText(/Не применено/)).toHaveLength(2);
  expect(region).toHaveTextContent("SYN-2: Не применено · конфликт: версия");
  expect(region).toHaveTextContent("Исключены по вашему выбору");
  expect(region).toHaveTextContent("остальные строки не считаются ошибочными");
});
test("failed undo preserves the applied state and never displays an undone success", () => {
  render(
    <I18nProvider locale="ru">
      <PackageResult
        result={{
          atomic: true,
          phase: "undo",
          outcome: "rejected",
          rows: [{ key: "SYN-1", state: "not_undone" }],
          excludedKeys: [],
          conflicts: [],
        }}
      />
    </I18nProvider>,
  );
  expect(screen.getByRole("region")).toHaveTextContent("Отмена отклонена");
  expect(screen.getByRole("region")).toHaveTextContent("SYN-1: Не отменено");
});

import type { ConsolidationPackageResult } from "@yourtask/contracts";
import { useI18n } from "../../i18n";

/** A failed atomic package has zero successful rows, including rows visited before the blocker. */
export function PackageResult({ result }: { result?: ConsolidationPackageResult | undefined }) {
  const { locale } = useI18n();
  if (!result) return null;
  const ru = locale === "ru";
  const labels = {
    previewed: ru ? "Проверено, ещё не применено" : "Reviewed, not applied yet",
    applied: ru ? "Выполнено" : "Applied",
    undone: ru ? "Отменено" : "Undone",
    not_applied: ru ? "Не применено" : "Not applied",
    not_undone: ru ? "Не отменено" : "Not undone",
  };
  const fields = (values: string[]) =>
    values
      .map((field) =>
        field === "version" ? (ru ? "версия" : "version") : field === "status" ? (ru ? "статус" : "status") : field,
      )
      .join(", ");
  return (
    <section aria-label={ru ? "Результат атомарного пакета" : "Atomic package result"}>
      <p>
        {result.outcome === "rejected"
          ? result.phase === "undo"
            ? ru
              ? "Отмена отклонена. Пакет остаётся в прежнем состоянии."
              : "Undo rejected. The package remains in its previous state."
            : ru
              ? "Пакет отклонён. Ни одна строка не применена."
              : "Package rejected. No row was applied."
          : ru
            ? "Результат каждой строки пакета"
            : "Outcome of each package row"}
      </p>
      <ul>
        {result.rows.map((row) => (
          <li key={row.key}>
            <strong>{row.key}</strong>: {labels[row.state]}
            {row.conflict
              ? ` · ${ru ? "конфликт" : "conflict"}${row.conflict.fields.length ? `: ${fields(row.conflict.fields)}` : ""}`
              : ""}
          </li>
        ))}
      </ul>
      {result.conflicts.some((conflict) => !conflict.key) && (
        <p>
          {ru
            ? "Общий конфликт пакета; остальные строки не считаются ошибочными"
            : "Package-wide conflict; other rows are not individually blamed"}
          {result.conflicts.filter((conflict) => !conflict.key).flatMap((conflict) => conflict.fields).length
            ? `: ${fields([...new Set(result.conflicts.filter((conflict) => !conflict.key).flatMap((conflict) => conflict.fields))])}`
            : ""}
          .
        </p>
      )}
      {result.excludedKeys.length > 0 && (
        <div>
          <p>
            {ru
              ? "Исключены по вашему выбору и не изменялись (существование не проверялось)"
              : "Excluded by your choice and unchanged (existence was not checked)"}
          </p>
          <ul>
            {result.excludedKeys.map((key) => (
              <li key={key}>{key}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

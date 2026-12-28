import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ConsolidationPackageResult } from "@yourtask/contracts";
import { PackageResult } from "../consolidation/PackageResult";
import { api, ApiError } from "../../api/client";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

export function BulkUndo({
  operationId,
  dismissed,
  onResult,
}: {
  operationId: string;
  dismissed(): void;
  onResult?: (result: ConsolidationPackageResult | undefined) => void;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  const client = useQueryClient();
  const errorText = useErrorText();
  const undo = useMutation({
    mutationFn: () =>
      api<{ packageResult?: ConsolidationPackageResult }>(
        `/api/v1/tickets/bulk/${encodeURIComponent(operationId)}/undo`,
        { method: "POST" },
      ),
    onSuccess: async (result) => {
      onResult?.(result.packageResult);
      await client.invalidateQueries();
    },
  });
  return (
    <section className="form-stack">
      {undo.isSuccess ? (
        <Notice
          message={
            ru ? "Пакет отменён. Изменения сохранены в истории." : "Batch undone. Changes are retained in history."
          }
          onDismiss={dismissed}
        />
      ) : (
        <>
          <p>
            {ru
              ? "Отмена доступна, пока карточки не изменены. При конфликте проверьте историю для ручного восстановления."
              : "Undo is available while issues remain unchanged. If a conflict occurs, review history for manual recovery."}
          </p>
          <Button variant="secondary" disabled={undo.isPending} loading={undo.isPending} onClick={() => undo.mutate()}>
            {ru ? "Отменить пакет" : "Undo batch"}
          </Button>
          <PackageResult result={undo.error instanceof ApiError ? undo.error.problem?.packageResult : undefined} />
          <Notice error={undo.error ? errorText(undo.error) : null} onDismiss={dismissed} />
        </>
      )}
    </section>
  );
}

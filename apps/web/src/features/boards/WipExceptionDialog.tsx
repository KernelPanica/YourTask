import { useState } from "react";
import { Button, Dialog, Input } from "../../components/ui";
import { useI18n } from "../../i18n";

export function WipExceptionDialog({ onClose, onConfirm }: { onClose(): void; onConfirm(reason: string): void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  return (
    <Dialog open title={t("board.wip.exception")} onClose={onClose}>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (reason.trim()) onConfirm(reason.trim());
        }}
      >
        <p>{t("board.wip.blocked")}</p>
        <Input
          label={t("board.wip.reason")}
          maxLength={2000}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <Button type="submit" disabled={!reason.trim()}>
          {t("board.wip.confirm")}
        </Button>
      </form>
    </Dialog>
  );
}

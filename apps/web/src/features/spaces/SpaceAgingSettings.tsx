import { useEffect, useId, useState } from "react";
import type { Space } from "@yourtask/contracts";
import { useRenameSpace } from "../../api/hooks";
import { Button, Card, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

/** Each status class has an independent threshold; null explicitly disables aging. */
export function SpaceAgingSettings({ space }: { space: Space }) {
  const { t } = useI18n();
  const id = useId();
  const update = useRenameSpace();
  const errorText = useErrorText();
  const [normalEnabled, setNormalEnabled] = useState(space.agingDays != null);
  const [waitingEnabled, setWaitingEnabled] = useState(space.waitingAgingDays != null);
  const [normal, setNormal] = useState(String(space.agingDays ?? ""));
  const [waiting, setWaiting] = useState(String(space.waitingAgingDays ?? ""));
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setNormalEnabled(space.agingDays != null);
    setWaitingEnabled(space.waitingAgingDays != null);
    setNormal(String(space.agingDays ?? ""));
    setWaiting(String(space.waitingAgingDays ?? ""));
  }, [space.id, space.agingDays, space.waitingAgingDays]);
  const validDays = (value: string) =>
    Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= 104_249_991;
  const valid = (!normalEnabled || validDays(normal)) && (!waitingEnabled || validDays(waiting));
  return (
    <Card className="space-settings" role="region" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t("spaces.aging.title")}</h2>
      <p className="ui-field__hint">{t("spaces.aging.hint")}</p>
      <Notice error={update.isError ? errorText(update.error) : null} onDismiss={() => update.reset()} />
      <form
        className="space-settings"
        onChange={() => setSaved(false)}
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          update.mutate(
            {
              id: space.id,
              body: {
                agingDays: normalEnabled ? Number(normal) : null,
                waitingAgingDays: waitingEnabled ? Number(waiting) : null,
              },
            },
            { onSuccess: () => setSaved(true) },
          );
        }}
      >
        <label className="checkbox-inline">
          <input type="checkbox" checked={normalEnabled} onChange={(event) => setNormalEnabled(event.target.checked)} />
          {t("spaces.aging.normalEnabled")}
        </label>
        <Input
          label={t("spaces.aging.normalDays")}
          type="number"
          min={1}
          max={104_249_991}
          step={1}
          required
          disabled={!normalEnabled}
          value={normal}
          onChange={(event) => setNormal(event.target.value)}
        />
        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={waitingEnabled}
            onChange={(event) => setWaitingEnabled(event.target.checked)}
          />
          {t("spaces.aging.waitingEnabled")}
        </label>
        <Input
          label={t("spaces.aging.waitingDays")}
          hint={t("spaces.aging.waitingHint")}
          type="number"
          min={1}
          max={104_249_991}
          step={1}
          required
          disabled={!waitingEnabled}
          value={waiting}
          onChange={(event) => setWaiting(event.target.value)}
        />
        <div className="button-row">
          <Button type="submit" disabled={!valid} loading={update.isPending}>
            {t("common.save")}
          </Button>
          {saved ? <span role="status">{t("board.saved")}</span> : null}
        </div>
      </form>
    </Card>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { WipSettings } from "@yourtask/contracts";
import { boardKeys, type LoadedBoard } from "../../api/boards";
import { api } from "../../api/client";
import { useMe, useSpaces } from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, canAdministerTask, canAdministerSpace, useErrorText } from "../directory/shared";

const settingsKey = ["wip", "settings"] as const;

export function WipBoardSettings({ data }: { data: LoadedBoard }) {
  const { t } = useI18n();
  const me = useMe();
  const spaces = useSpaces();
  const client = useQueryClient();
  const errorText = useErrorText();
  const admin = canAdministerTask(me.data);
  const spaceId = data.board.owner.kind === "space" ? data.board.owner.spaceId : null;
  const space = spaces.data?.items.find((item) => item.id === spaceId);
  const canSetMode = Boolean(spaceId && (canAdministerSpace(me.data, space) || space?.rights.includes("wip_override")));
  const mode = useMutation({
    mutationFn: (value: string) =>
      api("/api/v1/wip/mode", { method: "PUT", body: JSON.stringify({ spaceId, mode: value }) }),
    onSuccess: () => client.invalidateQueries({ queryKey: boardKeys.all }),
  });
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => api<WipSettings>("/api/v1/wip/settings", { signal }),
    enabled: Boolean(admin && data.wip),
  });

  if (!data.wip || (!admin && !canSetMode)) return null;
  return (
    <section className="board-zones-editor" aria-label={t("board.wip.settings")}>
      <h2>{t("board.wip.settings")}</h2>
      {canSetMode ? (
        <Select
          disabled={mode.isPending}
          error={mode.isError ? errorText(mode.error) : undefined}
          label={t("board.wip.spaceMode")}
          onChange={(event) => mode.mutate(event.target.value)}
          value={data.wip.blocked ? "block" : "warn"}
        >
          <option value="warn">{t("board.wip.warn")}</option>
          <option value="block">{t("board.wip.block")}</option>
        </Select>
      ) : null}
      {settings.data ? <GlobalWipSettings initial={settings.data} /> : null}
      {settings.isError ? <p role="alert">{errorText(settings.error)}</p> : null}
    </section>
  );
}

const ranges = {
  defaultNorm: [1, 1000],
  windowMinutes: [0, 1440],
  teamShare: [1, 100],
  digestHour: [0, 23],
} as const;

function GlobalWipSettings({ initial }: { initial: WipSettings }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [values, setValues] = useState(initial);
  const save = useMutation({
    mutationFn: () => api<WipSettings>("/api/v1/wip/settings", { method: "PUT", body: JSON.stringify(values) }),
    onSuccess: async (saved) => {
      client.setQueryData(settingsKey, saved);
      await client.invalidateQueries({ queryKey: boardKeys.all });
    },
  });
  return (
    <form
      className="board-settings__form"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      {(Object.keys(ranges) as (keyof WipSettings)[]).map((field) => (
        <Input
          key={field}
          label={t(`board.wip.settings.${field}` as MessageKey)}
          min={ranges[field][0]}
          max={ranges[field][1]}
          type="number"
          required
          value={Number.isNaN(values[field]) ? "" : values[field]}
          onChange={(event) => setValues({ ...values, [field]: event.target.valueAsNumber })}
        />
      ))}
      <Notice
        error={save.isError ? errorText(save.error) : null}
        message={save.isSuccess ? t("common.saved") : null}
        onDismiss={() => save.reset()}
      />
      <Button loading={save.isPending} type="submit">
        {t("common.save")}
      </Button>
    </form>
  );
}

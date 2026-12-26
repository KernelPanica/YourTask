import { useEffect, useState } from "react";
import { useMe } from "../../api/hooks";
import { ApiError } from "../../api/client";
import { useBackupSettings, useRunBackup, useSaveBackupSettings, type BackupSettings } from "../../api/backup";
import { ErrorState, Loading } from "../../app/states";
import { Badge, Button, Card, Input, Toast } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, PageHeader, useErrorText } from "../directory/shared";
import { MaintenanceControls } from "./MaintenanceControls";
import "./backup-settings.css";

export function BackupSettingsPage({ recovery = false }: { recovery?: boolean }) {
  const { t } = useI18n();
  const me = useMe();
  const allowed = me.data?.user.role === "superadmin" && me.data.session.mfa;
  const settings = useBackupSettings(allowed);
  if (me.isPending) return <Loading />;
  if (!allowed) return <ErrorState error={new ApiError(403, "forbidden")} />;
  return (
    <section className="page backup-settings">
      <PageHeader title={t("backup.title")} description={t("backup.lead")} />
      {recovery ? <MaintenanceControls /> : null}
      {settings.isPending ? <Loading /> : null}
      {settings.isError ? <ErrorState error={settings.error} onRetry={() => void settings.refetch()} /> : null}
      {settings.data ? <BackupForm settings={settings.data} /> : null}
    </section>
  );
}

function BackupForm({ settings }: { settings: BackupSettings }) {
  const { t, locale } = useI18n();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [hour, setHour] = useState(String(settings.hourUtc));
  const [retention, setRetention] = useState(String(settings.retentionDays));
  useEffect(() => {
    setEnabled(settings.enabled);
    setHour(String(settings.hourUtc));
    setRetention(String(settings.retentionDays));
  }, [settings.enabled, settings.hourUtc, settings.retentionDays]);
  const save = useSaveBackupSettings();
  const run = useRunBackup();
  const errorText = useErrorText();
  const changed =
    enabled !== settings.enabled || Number(hour) !== settings.hourUtc || Number(retention) !== settings.retentionDays;
  const date = (value: string | null) => (value ? new Date(value).toLocaleString(locale) : t("backup.never"));
  const state = settings.running
    ? "running"
    : settings.lastError
      ? "failed"
      : !settings.configured
        ? "unconfigured"
        : settings.enabled
          ? "enabled"
          : "disabled";
  return (
    <div className="backup-settings__content">
      {!settings.configured ? (
        <Toast title={t("backup.unconfigured")} variant="warning">
          {t("backup.configureHint")}
        </Toast>
      ) : null}
      <Card>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ enabled, hourUtc: Number(hour), retentionDays: Number(retention) });
          }}
        >
          <div className="backup-settings__heading">
            <h2>{t("backup.schedule")}</h2>
            <Badge variant={settings.lastError ? "danger" : settings.running ? "info" : "neutral"}>
              {t(`backup.state.${state}`)}
            </Badge>
          </div>
          <fieldset className="plain-fieldset form-stack" disabled={save.isPending}>
            <label className="backup-settings__toggle">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => {
                  setEnabled(event.target.checked);
                  save.reset();
                }}
              />
              <span>{t("backup.automatic")}</span>
            </label>
            <div className="form-row">
              <Input
                label={t("backup.hour")}
                hint={t("backup.hourHint")}
                type="number"
                min={0}
                max={23}
                step={1}
                required
                value={hour}
                onChange={(event) => {
                  setHour(event.target.value);
                  save.reset();
                }}
              />
              <Input
                label={t("backup.retention")}
                hint={t("backup.retentionHint")}
                type="number"
                min={1}
                max={365}
                step={1}
                required
                value={retention}
                onChange={(event) => {
                  setRetention(event.target.value);
                  save.reset();
                }}
              />
            </div>
            <div>
              <Button type="submit" disabled={!changed} loading={save.isPending}>
                {t("common.save")}
              </Button>
            </div>
          </fieldset>
          <Notice
            message={save.isSuccess ? t("common.saved") : null}
            error={save.isError ? errorText(save.error) : null}
            onDismiss={() => save.reset()}
          />
        </form>
      </Card>
      <Card>
        <div className="backup-settings__heading">
          <h2>{t("backup.status")}</h2>
          <Button
            variant="secondary"
            disabled={!settings.configured || settings.running}
            loading={run.isPending}
            onClick={() => run.mutate()}
          >
            {t("backup.run")}
          </Button>
        </div>
        <dl className="backup-settings__details">
          <div>
            <dt>{t("backup.destination")}</dt>
            <dd>{settings.destinationLabel ?? t("backup.notConfigured")}</dd>
          </div>
          <div>
            <dt>{t("backup.nextRun")}</dt>
            <dd>{settings.nextRunAt ? date(settings.nextRunAt) : t("backup.notScheduled")}</dd>
          </div>
          <div>
            <dt>{t("backup.lastRun")}</dt>
            <dd>{date(settings.lastRunAt)}</dd>
          </div>
          <div>
            <dt>{t("backup.lastSuccess")}</dt>
            <dd>{date(settings.lastSuccessAt)}</dd>
          </div>
        </dl>
        {settings.running ? (
          <p role="status" className="ui-field__hint">
            {t("backup.runningHint")}
          </p>
        ) : null}
        {settings.lastError ? (
          <Toast title={t("backup.lastError")} variant="danger">
            {settings.lastError}
          </Toast>
        ) : null}
        <Notice error={run.isError ? errorText(run.error) : null} onDismiss={() => run.reset()} />
      </Card>
    </div>
  );
}

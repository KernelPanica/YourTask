import { ApiError } from "../../api/client";
import { useMe } from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { useMaintenanceStatus, useSetMaintenance } from "../../api/maintenance";
import { Badge, Button, Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, PageHeader, useErrorText } from "../directory/shared";
import "./backup-settings.css";

export function MaintenanceSettingsPage() {
  const { t } = useI18n();
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.data?.user.role !== "superadmin" || !me.data.session.mfa)
    return <ErrorState error={new ApiError(403, "forbidden")} />;
  return (
    <section className="page backup-settings">
      <PageHeader title={t("maintenance.title")} />
      <div className="backup-settings__content">
        <MaintenanceControls standalone />
      </div>
    </section>
  );
}

/** Manual maintenance stays enabled across automatic backup holds. */
export function MaintenanceControls({ standalone = false }: { standalone?: boolean }) {
  const { t } = useI18n();
  const status = useMaintenanceStatus();
  const change = useSetMaintenance();
  const errorText = useErrorText();
  return (
    <Card className="form-stack">
      <div className="backup-settings__heading">
        {!standalone && <h2>{t("maintenance.title")}</h2>}
        {status.data ? (
          <Badge variant={status.data.enabled ? "warning" : "neutral"}>
            {t(status.data.enabled ? "maintenance.on" : "maintenance.off")}
          </Badge>
        ) : null}
      </div>
      <p className="ui-field__hint">{t("maintenance.hint")}</p>
      {status.data?.backup ? <p role="status">{t("maintenance.backupHold")}</p> : null}
      <div>
        <Button
          variant={status.data?.manual ? "secondary" : "danger"}
          disabled={!status.data || status.isError}
          loading={change.isPending}
          onClick={() => {
            if (status.data) change.mutate(!status.data.manual);
          }}
        >
          {t(status.data?.manual ? "maintenance.disable" : "maintenance.enable")}
        </Button>
      </div>
      <Notice
        error={change.error ? errorText(change.error) : status.error ? errorText(status.error) : null}
        onDismiss={() => change.reset()}
      />
    </Card>
  );
}

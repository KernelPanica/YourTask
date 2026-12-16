import { useMaintenanceStatus, useSetMaintenance } from "../../api/maintenance";
import { Badge, Button, Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";

/** Manual maintenance stays enabled across automatic backup holds. */
export function MaintenanceControls() {
  const { t } = useI18n();
  const status = useMaintenanceStatus();
  const change = useSetMaintenance();
  const errorText = useErrorText();
  return (
    <Card className="form-stack">
      <div className="backup-settings__heading">
        <h2>{t("maintenance.title")}</h2>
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

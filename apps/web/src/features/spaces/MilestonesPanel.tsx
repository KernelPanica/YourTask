import { PushPin, PushPinSlash } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { ApiError } from "../../api/client";
import { useMilestoneAction, useMilestones } from "../../api/milestones";
import { ErrorState, Loading } from "../../app/states";
import { Button, Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";
import "./milestones.css";

export function useMilestoneError() {
  const { t } = useI18n();
  const errorText = useErrorText();
  return (error: unknown) =>
    error instanceof ApiError && error.status === 403
      ? t("milestones.forbidden")
      : error instanceof ApiError && (error.status === 400 || error.status === 409 || error.status === 422)
        ? t("milestones.invalid")
        : errorText(error);
}

export function MilestonesPanel({ spaceId }: { spaceId: string }) {
  const { t, locale } = useI18n();
  const milestones = useMilestones(spaceId);
  const action = useMilestoneAction(spaceId);
  const errorText = useMilestoneError();
  return (
    <section aria-labelledby="milestones-title" className="milestones">
      <header className="page-heading">
        <div>
          <h2 id="milestones-title">
            <PushPin aria-hidden="true" size={22} /> {t("spaceNav.milestones")}
          </h2>
          <p>{t("milestones.lead")}</p>
        </div>
      </header>
      <p className="ui-field__hint">{t("milestones.hint")}</p>
      <p className="ui-field__hint">{t("milestones.permission")}</p>
      {milestones.isPending ? <Loading /> : null}
      {milestones.isError ? <ErrorState error={milestones.error} onRetry={() => void milestones.refetch()} /> : null}
      {action.isError ? (
        <p className="ui-field__error" role="alert">
          {errorText(action.error)}
        </p>
      ) : null}
      {action.isSuccess ? <p role="status">{t("milestones.removed")}</p> : null}
      {milestones.data ? (
        milestones.data.items.length ? (
          <ul className="milestones__board">
            {milestones.data.items.map((item) => (
              <li className="milestones__card" key={item.id}>
                <PushPin aria-hidden="true" className="milestones__magnet" size={24} weight="fill" />
                <span className="ticket-key">{item.ticketKey}</span>
                <h3>{item.title}</h3>
                <p className="ui-field__hint">
                  {t("milestones.pinnedAt", { date: new Date(item.pinnedAt).toLocaleDateString(locale) })}
                </p>
                <Link className="link-action" to={`/tickets/${encodeURIComponent(item.ticketKey)}`}>
                  {t("milestones.original")}
                </Link>
                {item.canManage ? (
                  <Button
                    aria-label={t("milestones.removeLabel", { key: item.ticketKey })}
                    disabled={action.isPending}
                    onClick={() => action.mutate({ ticketKey: item.ticketKey, remove: true })}
                    variant="ghost"
                  >
                    <PushPinSlash aria-hidden="true" size={16} /> {t("milestones.unpin")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Card className="empty-state">
            <PushPin aria-hidden="true" size={30} />
            <p>{t("milestones.empty")}</p>
          </Card>
        )
      ) : null}
    </section>
  );
}

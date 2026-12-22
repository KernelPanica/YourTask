import { useState } from "react";
import { useRevokeAllSessions, useRevokeOtherSessions, useRevokeSession, useSessions } from "../../api/hooks";
import { Badge, Button, Card, Toast } from "../../components/ui";
import { useI18n } from "../../i18n";
import { ErrorState, Loading } from "../../app/states";
import { sessionDeviceLabel } from "@yourworkspace/client/session-device";

export function SessionsPage() {
  const { t, locale } = useI18n();
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const revokeAll = useRevokeAllSessions();
  const revokeOthers = useRevokeOtherSessions();
  const [notice, setNotice] = useState<string | null>(null);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const others = sessions.data?.items.filter((item) => !item.current).length ?? 0;
  const devices = [...(sessions.data?.items ?? [])].sort((a, b) => Number(b.current) - Number(a.current));

  return (
    <section className="page">
      <header className="page-heading">
        <h1>{t("sessions.title")}</h1>
        <p>{t("sessions.description")}</p>
      </header>
      {notice ? (
        <Toast dismissLabel={t("common.dismiss")} onDismiss={() => setNotice(null)} title={notice} variant="success" />
      ) : null}
      {sessions.isPending ? <Loading /> : null}
      {sessions.isError ? <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} /> : null}
      {revokeAll.isError ? <ErrorState error={revokeAll.error} /> : null}
      {revoke.isError ? <ErrorState error={revoke.error} /> : null}
      {revokeOthers.isError ? <ErrorState error={revokeOthers.error} /> : null}
      {sessions.data ? (
        <>
          <ul className="session-list">
            {devices.map((session) => (
              <li key={session.id}>
                <Card className="session-card">
                  <div className="session-card__main">
                    <strong>{sessionDeviceLabel(session.userAgent) ?? t("sessions.unknownDevice")}</strong>
                    <span>
                      {t(`sessions.method.${session.method}`)}
                      {session.ip ? ` · ${session.ip}` : ""} · {t("sessions.lastSeen")}:{" "}
                      {format.format(new Date(session.lastSeenAt))}
                    </span>
                    <span className="session-card__badges">
                      {session.current ? <Badge variant="success">{t("sessions.current")}</Badge> : null}
                      {session.mfa ? <Badge variant="info">{t("sessions.mfa")}</Badge> : null}
                    </span>
                  </div>
                  <Button
                    loading={revoke.isPending && revoke.variables === session.id}
                    onClick={() => revoke.mutate(session.id, { onSuccess: () => setNotice(t("sessions.revoked")) })}
                    variant="danger"
                  >
                    {t("sessions.revoke")}
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
          <div className="page-actions">
            <Button loading={revokeAll.isPending} onClick={() => revokeAll.mutate()} variant="danger">
              {t("sessions.revokeAll")}
            </Button>
            {others > 0 ? (
              <Button
                loading={revokeOthers.isPending}
                onClick={() =>
                  revokeOthers.mutate(undefined, {
                    onSuccess: (result) => setNotice(t("sessions.revokedOthers", { count: result.revoked })),
                  })
                }
                variant="secondary"
              >
                {t("sessions.revokeOthers")}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

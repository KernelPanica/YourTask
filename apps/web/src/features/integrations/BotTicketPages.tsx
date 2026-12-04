import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { BotTicketCredential as TicketCredential, BotTicketPlan as TicketPlan } from "@yourtask/contracts";
import { api, ApiError } from "../../api/client";
import { useMe } from "../../api/hooks";
import { ErrorState, Loading } from "../../app/states";
import { Button, Card, Input } from "../../components/ui";
import { useI18n } from "../../i18n";
import "./bot-ticket-pages.css";

const credentialPath = "/api/v1/me/bot-ticket-credentials";

export function BotTicketSettingsPage() {
  const { t, locale } = useI18n();
  const me = useMe();
  const [credential, setCredential] = useState<TicketCredential | null>(null);
  const [revoked, setRevoked] = useState(false);
  const issue = useMutation({
    mutationFn: async () => {
      const issued = await api<TicketCredential>(credentialPath, { method: "POST" });
      setCredential(issued);
      setRevoked(false);
    },
  });
  const revoke = useMutation({
    mutationFn: () => api<void>(credentialPath, { method: "DELETE" }),
    onSuccess: () => {
      clearCredential();
      setRevoked(true);
    },
  });
  function clearCredential() {
    setCredential(null);
    issue.reset();
  }
  const busy = issue.isPending || revoke.isPending;

  return (
    <section className="page bot-ticket-page">
      <header className="page-heading">
        <h1>{t("botTickets.title")}</h1>
        <p>{t("botTickets.lead")}</p>
      </header>
      {me.data?.lens ? (
        <p role="alert">{t("botTickets.leaveLens")}</p>
      ) : (
        <Card className="bot-ticket-card">
          <h2>{t("botTickets.credential")}</h2>
          <p>{t("botTickets.credentialHint")}</p>
          <div className="bot-ticket-actions">
            <Button disabled={busy} loading={issue.isPending} onClick={() => issue.mutate()}>
              {t("botTickets.issue")}
            </Button>
            <Button disabled={busy} loading={revoke.isPending} onClick={() => revoke.mutate()} variant="danger">
              {t("botTickets.revoke")}
            </Button>
          </div>
          {credential ? (
            <div className="bot-ticket-secret">
              <Input autoComplete="off" label={t("botTickets.key")} readOnly value={credential.token} />
              <p className="ui-field__hint">{t("botTickets.once")}</p>
              <p className="ui-field__hint">
                {t("botTickets.expires", {
                  date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                    new Date(credential.expiresAt),
                  ),
                })}
              </p>
              <Button onClick={clearCredential} variant="secondary">
                {t("botTickets.clearKey")}
              </Button>
            </div>
          ) : null}
          {revoked ? <p role="status">{t("botTickets.revoked")}</p> : null}
          {issue.isError ? <ErrorState error={issue.error} /> : null}
          {revoke.isError ? <ErrorState error={revoke.error} /> : null}
        </Card>
      )}
    </section>
  );
}

export function BotTicketPlanPage() {
  const { id = "" } = useParams();
  const { t, locale } = useI18n();
  const me = useMe();
  const client = useQueryClient();
  const queryKey = ["bot-ticket-plan", id];
  const planPath = `/api/v1/me/bot-ticket-plans/${encodeURIComponent(id)}`;
  const plan = useQuery({
    queryKey,
    queryFn: () => api<TicketPlan>(planPath),
    enabled: Boolean(id) && Boolean(me.data) && !me.data?.lens,
    retry: false,
  });
  const confirm = useMutation({
    mutationFn: (revision: string) =>
      api<TicketPlan>(`${planPath}/confirm`, { method: "POST", body: JSON.stringify({ revision }) }),
    onSuccess: (confirmed) => client.setQueryData(["bot-ticket-plan", confirmed.id], confirmed),
  });
  useEffect(() => confirm.reset(), [id]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const hidden = confirm.error instanceof ApiError && [401, 403, 404].includes(confirm.error.status);
  const data = plan.isError || hidden ? undefined : plan.data;
  const status = data && data.status !== "applied" && Date.parse(data.expiresAt) <= now ? "expired" : data?.status;
  const conflict = confirm.error instanceof ApiError && confirm.error.status === 409;

  return (
    <section className="page bot-ticket-page">
      <header className="page-heading">
        <h1>{t(data?.kind === "undo" ? "botTickets.undoTitle" : "botTickets.planTitle")}</h1>
        <p>{t("botTickets.reviewHint")}</p>
      </header>
      {me.data?.lens ? <p role="alert">{t("botTickets.leaveLens")}</p> : null}
      {!me.data?.lens && plan.isPending ? <Loading /> : null}
      {plan.isError ? <ErrorState error={plan.error} onRetry={() => void plan.refetch()} /> : null}
      {data && !me.data?.lens ? (
        <Card className="bot-ticket-card">
          <div className="bot-ticket-plan-heading">
            <Link className="link-action" to={`/tickets/${encodeURIComponent(data.ticketKey)}`}>
              {data.ticketKey}
            </Link>
            <span>{t("botTickets.version", { version: data.expectedVersion })}</span>
          </div>
          <p className="ui-field__hint">
            {t("botTickets.client", { client: data.client })} ·{" "}
            {t("botTickets.expires", {
              date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                new Date(data.expiresAt),
              ),
            })}
          </p>
          <div className="bot-ticket-diff">
            {data.diff.map((entry) => (
              <section key={entry.field} aria-label={t(`botTickets.field.${entry.field}`)}>
                <h2>{t(`botTickets.field.${entry.field}`)}</h2>
                <div className="bot-ticket-diff-columns">
                  <div>
                    <h3>{t("botTickets.before")}</h3>
                    <pre>{entry.before}</pre>
                  </div>
                  <div>
                    <h3>{t("botTickets.after")}</h3>
                    <pre>{entry.after}</pre>
                  </div>
                </div>
              </section>
            ))}
          </div>
          <p role="status">{status ? t(`botTickets.status.${status}`) : null}</p>
          {status === "pending" ? (
            <Button
              disabled={conflict || !data.diff.length}
              loading={confirm.isPending}
              onClick={() => confirm.mutate(data.revision)}
            >
              {t(data.kind === "undo" ? "botTickets.confirmUndo" : "botTickets.confirm")}
            </Button>
          ) : null}
        </Card>
      ) : null}
      {confirm.isError ? (
        <ErrorState
          error={confirm.error}
          onRetry={() => {
            void plan.refetch().then((result) => {
              if (result.isSuccess) confirm.reset();
            });
          }}
        />
      ) : null}
    </section>
  );
}

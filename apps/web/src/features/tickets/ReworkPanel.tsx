import { CreateRecordForm } from "@yourworkspace/ui";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { BugDecision, PersonRef, ReworkBug, ReworkView, Ticket } from "@yourtask/contracts";
import { usePeople } from "../../api/hooks";
import { useRework, useReworkAction } from "../../api/rework";
import { ApiError } from "../../api/client";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { Badge, Button, Card, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { Notice, useErrorText } from "../directory/shared";
import "./rework.css";

function decisionLabel(decision: BugDecision) {
  return decision === "before_acceptance" ? "rework.before" : decision === "later" ? "rework.later" : "rework.wontFix";
}

export function ReworkPanel({ ticket }: { ticket: Ticket }) {
  const rework = useRework(ticket.key);
  const { t } = useI18n();
  const previousVersion = useRef(ticket.version);
  useEffect(() => {
    if (previousVersion.current !== ticket.version) {
      previousVersion.current = ticket.version;
      void rework.refetch();
    }
  }, [ticket.version, rework.refetch]);
  if (rework.isPending) return <Loading />;
  if (rework.error instanceof ApiError && (rework.error.status === 404 || rework.error.status === 422)) return null;
  if (rework.isError) return <ErrorState error={rework.error} onRetry={() => void rework.refetch()} />;
  if (!rework.data) return null;
  const view = rework.data;
  const ownBug = view.bugs.find((bug) => bug.ticket.key === ticket.key);
  if (ownBug) {
    return (
      <Card className="rework-panel">
        <div className="rework-panel__header">
          <h2>{t("rework.bugState")}</h2>
          <Link className="link-action" to={`/tickets/${view.feature.key}`}>
            {view.feature.key} · {view.feature.title}
          </Link>
        </div>
        <p className="ui-field__hint">
          {t("rework.foundIn")} · {t(ownBug.foundIn === "after_done" ? "rework.foundAfterDone" : "rework.foundInTest")}
        </p>
        <ReworkBugRow bug={ownBug} />
      </Card>
    );
  }
  return <FeatureRework view={view} />;
}

function FeatureRework({ view }: { view: ReworkView }) {
  const { t } = useI18n();
  const [reporting, setReporting] = useState(false);
  const active = view.bugs.filter((bug) => !bug.ticket.outcome);
  const blockers = active.filter((bug) => !bug.decision || bug.decision === "before_acceptance");
  const groups = [
    { label: "rework.awaiting" as const, bugs: active.filter((bug) => !bug.decision) },
    { label: "rework.active" as const, bugs: active.filter((bug) => bug.decision === "before_acceptance") },
    { label: "rework.known" as const, bugs: active.filter((bug) => bug.decision === "later") },
  ];
  const closed = view.bugs.filter((bug) => Boolean(bug.ticket.outcome));
  if (!view.bugs.length && !reporting)
    return (
      <Card className="rework-panel rework-panel--empty">
        <div className="rework-panel__header">
          <h2>{t("rework.title")}</h2>
          <span className="ui-field__hint">
            {t("rework.empty")} · {t("rework.owner")}: {view.owner?.name ?? t("rework.ownerUnset")}
          </span>
          {view.canReport ? (
            <Button type="button" variant="secondary" onClick={() => setReporting(true)}>
              {t("rework.report")}
            </Button>
          ) : null}
        </div>
        {view.canSetOwner ? (
          <details>
            <summary>{t("rework.owner")}</summary>
            <FeatureOwner view={view} />
          </details>
        ) : null}
      </Card>
    );
  return (
    <Card className="rework-panel">
      <div className="rework-panel__header">
        <h2>{t("rework.title")}</h2>
        {view.canReport ? (
          <Button onClick={() => setReporting(!reporting)} variant="secondary" aria-expanded={reporting}>
            {t("rework.report")}
          </Button>
        ) : null}
      </div>
      <FeatureOwner view={view} />
      {reporting ? <ProblemReport view={view} close={() => setReporting(false)} /> : null}
      {view.bugs.length ? (
        <div className="rework-panel__counts">
          <Badge variant={view.counts.undecided ? "warning" : "neutral"}>
            {t("rework.awaiting")} · {view.counts.undecided}
          </Badge>
          <Badge variant={view.counts.rework ? "danger" : "neutral"}>
            {t("rework.active")} · {view.counts.rework}
          </Badge>
          <Badge>
            {t("rework.known")} · {view.counts.known}
          </Badge>
        </div>
      ) : (
        <p className="ui-field__hint">{t("rework.empty")}</p>
      )}
      {blockers.length ? (
        <div className="rework-blockers" role="status">
          <strong>{t("rework.blocked")}</strong>
          <div className="button-row">
            {blockers.map((bug) => (
              <Link className="link-action" key={bug.ticket.id} to={`/tickets/${bug.ticket.key}`}>
                {bug.ticket.key} · {bug.ticket.title}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
      {groups.map(({ label, bugs }) =>
        bugs.length ? (
          <section className="rework-panel" aria-label={t(label)} key={label}>
            <h3>{t(label)}</h3>
            <div className="rework-list">
              {bugs.map((bug) => (
                <ReworkBugRow bug={bug} key={bug.ticket.id} />
              ))}
            </div>
          </section>
        ) : null,
      )}
      {closed.length ? (
        <details>
          <summary>
            {t("rework.closed")} · {closed.length}
          </summary>
          <div className="rework-list">
            {closed.map((bug) => (
              <ReworkBugRow bug={bug} key={bug.ticket.id} />
            ))}
          </div>
        </details>
      ) : null}
    </Card>
  );
}

function FeatureOwner({ view }: { view: ReworkView }) {
  const { t } = useI18n();
  const people = usePeople();
  const save = useReworkAction(view.feature.key);
  const errorText = useErrorText();
  const [ownerId, setOwnerId] = useState(view.owner?.id ?? "");
  useEffect(() => setOwnerId(view.owner?.id ?? ""), [view.owner?.id]);
  if (!view.canSetOwner)
    return (
      <p className="ui-field__hint">
        {t("rework.owner")} · {view.owner?.name ?? t("rework.ownerUnset")}
      </p>
    );
  return (
    <>
      <form
        className="rework-panel__owner"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({ action: "owner", version: view.feature.version, ownerId: ownerId || null });
        }}
      >
        <Select label={t("rework.owner")} value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
          <option value="">{t("rework.ownerUnset")}</option>
          {view.owner && !people.data?.items.some((person) => person.id === view.owner?.id) ? (
            <option value={view.owner.id}>{view.owner.name}</option>
          ) : null}
          {people.data?.items.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </Select>
        <Button
          type="submit"
          variant="secondary"
          loading={save.isPending}
          disabled={ownerId === (view.owner?.id ?? "")}
        >
          {t("rework.ownerSave")}
        </Button>
      </form>
      <Notice error={save.isError ? errorText(save.error) : null} onDismiss={() => save.reset()} />
    </>
  );
}

function ProblemReport({ view, close }: { view: ReworkView; close(): void }) {
  const { t } = useI18n();
  const report = useReworkAction(view.feature.key);
  const errorText = useErrorText();
  const evidenceId = useId();
  const [title, setTitle] = useState("");
  const [evidence, setEvidence] = useState("");
  const [critical, setCritical] = useState(false);
  function submit(event: FormEvent) {
    event.preventDefault();
    report.mutate(
      {
        action: "report",
        version: view.feature.version,
        title: title.trim(),
        evidence: evidence.trim(),
        ...(critical ? { severity: "field-severity-critical" } : {}),
      },
      { onSuccess: close },
    );
  }
  return (
    <CreateRecordForm
      className="rework-report"
      onSubmit={submit}
      label={t("rework.report")}
      pending={report.isPending}
      actions={
        <div className="rework-actions">
          <Button variant="secondary" onClick={close}>
            {t("rework.cancel")}
          </Button>
          <Button type="submit" loading={report.isPending} disabled={!title.trim() || !evidence.trim()}>
            {t("rework.reportSubmit")}
          </Button>
        </div>
      }
    >
      <Input
        autoFocus
        label={t("rework.reportTitle")}
        maxLength={500}
        required
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <div className="ui-field">
        <label className="ui-field__label" htmlFor={evidenceId}>
          {t("rework.evidence")}
        </label>
        <textarea
          id={evidenceId}
          className="ui-input"
          required
          maxLength={10000}
          value={evidence}
          onChange={(event) => setEvidence(event.target.value)}
          aria-describedby={`${evidenceId}-hint`}
        />
        <p id={`${evidenceId}-hint`} className="ui-field__hint">
          {t("rework.evidenceHint")}
        </p>
      </div>
      <div className="rework-report__footer">
        <label className="checkbox-inline">
          <input type="checkbox" checked={critical} onChange={(event) => setCritical(event.target.checked)} />
          {t("rework.critical")}
        </label>
      </div>
      <Notice error={report.isError ? errorText(report.error) : null} onDismiss={() => report.reset()} />
    </CreateRecordForm>
  );
}

export function ReworkBugRow({ bug }: { bug: ReworkBug }) {
  const { t } = useI18n();
  const [editingDecision, setEditingDecision] = useState(false);
  useEffect(() => setEditingDecision(false), [bug.decision]);
  return (
    <article
      className={`rework-bug ${!bug.decision && !bug.ticket.outcome ? "rework-bug--undecided" : ""}`}
      aria-label={`${bug.ticket.key} ${bug.ticket.title}`}
    >
      <div className="rework-bug__heading">
        <Link className="link-action" to={`/tickets/${bug.ticket.key}`}>
          {bug.ticket.key} · {bug.ticket.title}
        </Link>
        {bug.suggestedDecision === "before_acceptance" ? <Badge variant="danger">{t("rework.critical")}</Badge> : null}
        <span className="rework-bug__meta">{bug.ticket.people.assignees.map((person) => person.name).join(", ")}</span>
        {bug.decision ? <Badge>{t(decisionLabel(bug.decision))}</Badge> : null}
        <Badge>{bug.statusName}</Badge>
        {!bug.ticket.outcome && bug.decision === "before_acceptance" ? (
          <Badge variant={bug.fixState === "waiting_fix" ? "warning" : "info"}>
            {t(bug.fixState === "waiting_fix" ? "rework.waitingFix" : "rework.waitingVerification")} ·{" "}
            {t("rework.rounds", { count: bug.reworkRounds })}
          </Badge>
        ) : null}
      </div>
      {bug.canDecide && bug.decision ? (
        <div className="rework-actions">
          <Button variant="ghost" aria-expanded={editingDecision} onClick={() => setEditingDecision(!editingDecision)}>
            {t("rework.changeDecision")}
          </Button>
        </div>
      ) : null}
      {bug.canDecide && (!bug.decision || editingDecision) ? <ReworkDecisionActions bug={bug} /> : null}
      <ReworkFixActions bug={bug} />
    </article>
  );
}

export function ReworkDecisionActions({ bug, assignees }: { bug: ReworkBug; assignees?: PersonRef[] }) {
  const { t } = useI18n();
  const action = useReworkAction(bug.ticket.key);
  const errorText = useErrorText();
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const people = assignees ?? bug.featureAssignees;
  const peopleKey = people.map((person) => person.id).join(",");
  useEffect(() => setChosen(peopleKey ? peopleKey.split(",") : []), [peopleKey]);
  const decide = (decision: BugDecision, assigneeIds?: string[]) => {
    action.mutate({
      action: "decision",
      version: bug.ticket.version,
      decision,
      ...(assigneeIds ? { assigneeIds } : {}),
    });
  };
  return (
    <div className="rework-bug__form">
      <div className="rework-actions">
        <Button loading={action.isPending} disabled={!people.length} onClick={() => decide("before_acceptance")}>
          {t("rework.before")}
          {bug.suggestedDecision === "before_acceptance" ? ` · ${t("rework.criticalSuggestion")}` : ""}
        </Button>
        <Button variant="secondary" disabled={action.isPending} onClick={() => decide("later")}>
          {t("rework.later")}
        </Button>
        <Button variant="secondary" disabled={action.isPending} onClick={() => decide("wont_fix")}>
          {t("rework.wontFix")}
        </Button>
        {people.length > 1 ? (
          <Button
            variant="ghost"
            disabled={action.isPending}
            onClick={() => setChoosing(!choosing)}
            aria-expanded={choosing}
          >
            {t("rework.chooseAssignees")}
          </Button>
        ) : null}
      </div>
      {choosing ? (
        <form
          className="rework-bug__form"
          onSubmit={(event) => {
            event.preventDefault();
            decide("before_acceptance", people.length ? chosen : undefined);
          }}
        >
          {people.length ? (
            <CheckboxPicker
              label={t("rework.chooseAssignees")}
              options={people.map((person) => ({ id: person.id, label: person.name }))}
              value={chosen}
              onChange={setChosen}
            />
          ) : (
            <p className="ui-field__hint">{t("rework.assigneesHint")}</p>
          )}
          <Button type="submit" loading={action.isPending} disabled={people.length > 0 && chosen.length === 0}>
            {t("rework.before")}
          </Button>
        </form>
      ) : null}
      {!people.length ? <p className="ui-field__hint">{t("rework.noAssignees")}</p> : null}
      <Notice error={action.isError ? errorText(action.error) : null} onDismiss={() => action.reset()} />
    </div>
  );
}

function ReworkFixActions({ bug }: { bug: ReworkBug }) {
  const { t } = useI18n();
  const action = useReworkAction(bug.ticket.key);
  const errorText = useErrorText();
  const [mode, setMode] = useState<"reject" | "close" | null>(null);
  const [comment, setComment] = useState("");
  if (!bug.canFix && !bug.canReject && !bug.canClose) return null;
  return (
    <div className="rework-bug__form">
      <div className="rework-actions">
        {bug.canFix ? (
          <Button
            variant="secondary"
            loading={action.isPending}
            onClick={() => action.mutate({ action: "fix", version: bug.ticket.version })}
          >
            {t("rework.fixed")}
          </Button>
        ) : null}
        {bug.canReject ? (
          <Button
            variant="secondary"
            disabled={action.isPending}
            aria-expanded={mode === "reject"}
            onClick={() => setMode(mode === "reject" ? null : "reject")}
          >
            {t("rework.failed")}
          </Button>
        ) : null}
        {bug.canClose ? (
          <Button
            variant="secondary"
            disabled={action.isPending}
            aria-expanded={mode === "close"}
            onClick={() => setMode(mode === "close" ? null : "close")}
          >
            {t("rework.verify")}
          </Button>
        ) : null}
      </div>
      {mode ? (
        <form
          className="rework-bug__form"
          onSubmit={(event) => {
            event.preventDefault();
            action.mutate(
              { action: mode, version: bug.ticket.version, comment: comment.trim() },
              {
                onSuccess: () => {
                  setComment("");
                  setMode(null);
                },
              },
            );
          }}
        >
          <Input
            autoFocus
            label={t(mode === "reject" ? "rework.failureComment" : "rework.verificationComment")}
            required
            maxLength={10000}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <Button
            variant={mode === "reject" ? "danger" : "primary"}
            type="submit"
            loading={action.isPending}
            disabled={!comment.trim()}
          >
            {t(mode === "reject" ? "rework.failed" : "rework.close")}
          </Button>
        </form>
      ) : null}
      <Notice error={action.isError ? errorText(action.error) : null} onDismiss={() => action.reset()} />
    </div>
  );
}

export function ReworkDecisionNotice({ bugKey }: { bugKey: string }) {
  const rework = useRework(bugKey);
  const bug = rework.data?.bugs.find((item) => item.ticket.key === bugKey);
  if (!bug?.canDecide || bug.decision) return null;
  return (
    <div className="rework-notification">
      <ReworkDecisionActions bug={bug} />
    </div>
  );
}

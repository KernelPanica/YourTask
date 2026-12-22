import { Warning } from "@phosphor-icons/react";
import { type BoardWip, type ReworkBug } from "@yourtask/contracts";
import { Button } from "@yourworkspace/ui";
import { Link } from "react-router-dom";
import { useReworkAction } from "../../api/rework";
import { useI18n } from "../../i18n";
import { useErrorText } from "../directory/shared";

export function PersonalReworkRow({ bug }: { bug: ReworkBug }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const fix = useReworkAction(bug.ticket.key);
  return (
    <div className="board-personal-rework__row">
      <div>
        <Link to={`/tickets/${bug.ticket.key}`}>
          {bug.ticket.key} {bug.ticket.title}
        </Link>
        <small>
          <Link to={`/tickets/${bug.feature.key}`}>
            {bug.feature.key} {bug.feature.title}
          </Link>
          {" · "}
          {t(bug.fixState === "waiting_review" ? "board.rework.waitingReview" : "board.rework.waitingFix")}
          {bug.reworkRounds ? ` · ${t("board.rework.round", { count: bug.reworkRounds })}` : ""}
        </small>
        {fix.isError ? <p role="alert">{errorText(fix.error)}</p> : null}
      </div>
      {bug.canFix ? (
        <Button
          loading={fix.isPending}
          onClick={() => fix.mutate({ action: "fix", version: bug.ticket.version })}
          variant="secondary"
        >
          {t("board.rework.fixed")}
        </Button>
      ) : null}
    </div>
  );
}

export function BoardWorkload({ wip, bannerOnly = false }: { wip: BoardWip; bannerOnly?: boolean }) {
  const { t } = useI18n();
  const teams = wip.teams.filter(({ size, overloaded }) => size > 0 && overloaded * 100 > size * wip.teamShare);
  return (
    <div className="board-wip">
      {bannerOnly && wip.banner.length ? (
        <section className="board-wip__banner" aria-label={t("board.wip.overload")}>
          <div className="board-wip__heading">
            <Warning size={18} aria-hidden="true" />
            <strong>{t(wip.selfOverloaded ? "board.wip.self" : "board.wip.overload")}</strong>
          </div>
          <ul>
            {wip.banner.slice(0, 5).map(({ person, load, norm }) => (
              <li key={person.id}>{t("board.wip.personOver", { name: person.name, load, norm })}</li>
            ))}
            {wip.banner.length > 5 ? <li>{t("board.wip.more", { count: wip.banner.length - 5 })}</li> : null}
          </ul>
          {teams.map((team) => (
            <p key={team.id}>{t("board.wip.teamOver", { name: team.name })}</p>
          ))}
        </section>
      ) : null}
      {!bannerOnly && wip.panel.length ? (
        <details className="board-wip__panel">
          <summary>{t("board.wip.panel")}</summary>
          <ul>
            {wip.panel.map(({ person, load, norm, level }) => {
              const subject = JSON.stringify(person.id);
              const query = `(assignee = ${subject} or tester = ${subject}) and statusCategory = active`;
              return (
                <li key={person.id}>
                  <Link to={`/search?q=${encodeURIComponent(query)}`}>{person.name}</Link>
                  <span>{t(`board.wip.level.${level}`, { load, norm })}</span>
                  <progress
                    max={Math.max(load, norm, 1)}
                    value={load}
                    aria-label={t("board.wip.progress", { name: person.name })}
                  />
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

import "./studio-directory.css";
import { personTeams } from "./shared";
import { useState } from "react";
import { Link } from "react-router-dom";
import { usePeople } from "../../api/hooks";
import { Badge, Button, Card } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n } from "../../i18n";
import { ReadOnlyNote, useCanAdministerTask } from "./shared";

/** Люди из общего каталога YourSpace (R-2.2): заводят их там, здесь — распределяют (YT-03). */
export function PeoplePage() {
  const { t, locale } = useI18n();
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const people = usePeople(showDeactivated, query);
  const isSuperadmin = useCanAdministerTask();
  const [selectedId, setSelectedId] = useState("");
  const [team, setTeam] = useState("");
  const visible = (people.data?.items ?? []).filter(
    (person) => !team || [...person.teams, ...(person.managedTeams ?? [])].some((item) => item.id === team),
  );
  const showTitles = visible.some((person) => person.catalog?.roleTitle?.trim());
  const selected = visible.find((person) => person.id === selectedId) ?? visible[0];
  const teams = [
    ...new Map(
      (people.data?.items ?? [])
        .flatMap((person) => [...person.teams, ...(person.managedTeams ?? [])])
        .map((item) => [item.id, item]),
    ).values(),
  ];
  const initials = (name: string) =>
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => Array.from(part)[0])
      .join("");

  return (
    <section className="page studio-people-directory">
      <div className="studio-people-directory__book">
        <header className="page-heading">
          <h1>{t("people.title")}</h1>
          {people.data && (
            <span className="studio-people-directory__count" aria-live="polite">
              {visible.length}
            </span>
          )}
          {isSuperadmin ? (
            <Link className="link-action" to="/people/catalog-report">
              {t("catalog.report")}
            </Link>
          ) : null}
        </header>
        <ReadOnlyNote />
        <form
          className="page-toolbar"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(search.trim());
          }}
        >
          <input
            className="ui-input"
            aria-label={t("people.search")}
            placeholder={t("people.search")}
            type="search"
            maxLength={100}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              if (!event.target.value) setQuery("");
            }}
          />
          <Button type="submit">{t("people.find")}</Button>
          <select
            className="ui-select"
            aria-label={t("people.teams")}
            value={team}
            onChange={(event) => setTeam(event.target.value)}
          >
            <option value="">{locale === "ru" ? "Все команды" : "All teams"}</option>
            {teams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <label className="checkbox-inline">
            <input checked={showDeactivated} onChange={(e) => setShowDeactivated(e.target.checked)} type="checkbox" />
            {t("people.showDeactivated")}
          </label>
        </form>
        {isSuperadmin && <p className="ui-field__hint people-help">{t("people.addInCatalog")}</p>}
        {people.isPending ? <Loading /> : null}
        {people.isError ? <ErrorState error={people.error} onRetry={() => void people.refetch()} /> : null}
        {people.data?.items.length === 0 ? (
          <Card className="empty-state">{t(query ? "people.noMatches" : "people.empty")}</Card>
        ) : null}
        {people.data?.items.length && !visible.length ? (
          <Card className="empty-state">{t("people.noMatches")}</Card>
        ) : null}
        {visible.length ? (
          <div className="table-wrap">
            <table className="data-table studio-directory-table">
              <thead>
                <tr>
                  <th scope="col">{t("people.name")}</th>
                  {showTitles && <th scope="col">{t("people.roleTitle")}</th>}
                  <th scope="col" className="studio-people-directory__extra">
                    {t("people.telegram")}
                  </th>
                  <th scope="col">{t("people.teams")}</th>
                  <th className="studio-people-directory__extra" scope="col">
                    {t("people.guilds")}
                  </th>
                  <th className="studio-people-directory__extra" scope="col">
                    {t("people.wip")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((person) => (
                  <tr
                    className={`${person.deactivated ? "is-deactivated" : ""} ${selected?.id === person.id ? "is-selected" : ""}`}
                    key={person.id}
                  >
                    <td data-label={t("people.name")}>
                      <div className="directory-person">
                        <Link
                          className="link-row"
                          aria-label={person.name}
                          aria-describedby={person.email ? `directory-email-${person.id}` : undefined}
                          aria-current={selected?.id === person.id ? "true" : undefined}
                          to={`/people/${person.id}`}
                          onClick={(event) => {
                            if (
                              typeof matchMedia !== "undefined" &&
                              matchMedia("(min-width:1200px)").matches &&
                              !event.ctrlKey &&
                              !event.metaKey &&
                              !event.shiftKey &&
                              !event.altKey
                            ) {
                              event.preventDefault();
                              setSelectedId(person.id);
                            }
                          }}
                        >
                          <span className="studio-person-avatar" aria-hidden="true">
                            {initials(person.name)}
                          </span>
                          <span className="directory-person__text">
                            <span>{person.name}</span>
                            {person.email ? (
                              <span id={`directory-email-${person.id}`} className="data-table__sub">
                                {person.email}
                              </span>
                            ) : null}
                          </span>
                        </Link>
                        {(person.role === "superadmin" || person.deactivated || !person.linked) && (
                          <span className="directory-person__badges">
                            {person.role === "superadmin" ? (
                              <Badge variant="info">{t("shell.superadmin")}</Badge>
                            ) : null}
                            {person.deactivated ? <Badge variant="warning">{t("people.deactivated")}</Badge> : null}
                            {!person.linked ? <Badge variant="danger">{t("people.notLinked")}</Badge> : null}
                          </span>
                        )}
                      </div>
                    </td>
                    {showTitles && (
                      <td data-label={t("people.roleTitle")} data-empty={!person.catalog?.roleTitle}>
                        {person.catalog?.roleTitle ?? "—"}
                      </td>
                    )}
                    <td className="studio-people-directory__extra" data-label={t("people.telegram")}>
                      {person.catalog?.telegram ?? "—"}
                    </td>
                    <td
                      data-label={t("people.teams")}
                      data-empty={!person.teams.length && !person.managedTeams?.length}
                    >
                      {personTeams(person, t("teams.head")) || "—"}
                    </td>
                    <td className="studio-people-directory__extra" data-label={t("people.guilds")}>
                      {person.guilds.map((guild) => guild.name).join(", ") || "—"}
                    </td>
                    <td className="studio-people-directory__extra" data-label={t("people.wip")}>
                      {person.wipLimit ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      {selected ? (
        <aside className="studio-people-directory__profile" aria-live="polite">
          <span className="studio-person-avatar studio-person-avatar--large" aria-hidden="true">
            {initials(selected.name)}
          </span>
          <h2>{selected.name}</h2>
          <p>{selected.catalog?.roleTitle}</p>
          <dl>
            <div>
              <dt>{t("people.name")}</dt>
              <dd>{selected.catalog?.fullName ?? selected.name}</dd>
            </div>
            <div>
              <dt>{t("people.email")}</dt>
              <dd>{selected.email ?? "—"}</dd>
            </div>
            <div>
              <dt>{t("people.telegram")}</dt>
              <dd>{selected.catalog?.telegram ?? "—"}</dd>
            </div>
            <div>
              <dt>{t("people.teams")}</dt>
              <dd>{personTeams(selected, t("teams.head")) || "—"}</dd>
            </div>
            <div>
              <dt>{t("people.guilds")}</dt>
              <dd>{selected.guilds.map((item) => item.name).join(", ") || "—"}</dd>
            </div>
            <div>
              <dt>{t("people.wip")}</dt>
              <dd>{selected.wipLimit ?? "—"}</dd>
            </div>
          </dl>
          <Link className="link-action" to={`/people/${selected.id}`}>
            {locale === "ru" ? "Открыть профиль" : "Open profile"}
          </Link>
        </aside>
      ) : null}
    </section>
  );
}

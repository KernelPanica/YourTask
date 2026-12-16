import { FilterTemplates } from "../search/FilterTemplates";
import { useState } from "react";
import { useGroups, usePeople, useSpaces } from "../../api/hooks";
import { Button, Select } from "../../components/ui";
import { useI18n } from "../../i18n";

const PRESETS = [
  "space",
  "spaceTeams",
  "spaceWithoutTeam",
  "team",
  "teamWithShared",
  "pmWatcher",
  "watcher",
  "mine",
  "unassigned",
  "overdue",
] as const;
type Preset = (typeof PRESETS)[number];

export const spaceBoardFilter = (slug?: string) => (slug ? `space = ${JSON.stringify(slug)}` : "");

/** Prepare an editable board filter. Applying a preset only updates the query field. */
export function BoardQueryPresets({
  ownerSpaceId,
  currentQuery,
  onApply,
}: {
  currentQuery: string;
  ownerSpaceId?: string | undefined;
  onApply: (query: string) => void;
}) {
  const { t } = useI18n();
  const spaces = useSpaces();
  const people = usePeople();
  const teams = useGroups("feature-teams");
  const [preset, setPreset] = useState<Preset | "">("");
  const [spaceChoice, setSpaceChoice] = useState("");
  const [personId, setPersonId] = useState("");
  const [teamId, setTeamId] = useState("");
  const [pmId, setPmId] = useState("");
  const spaceId = ownerSpaceId ?? spaceChoice;
  const space = spaces.data?.items.find((item) => item.id === spaceId);
  const person = people.data?.items.find((item) => item.id === personId);
  const team = teams.data?.items.find((item) => item.id === teamId);
  const managers = new Map(
    (teams.data?.items ?? []).flatMap((item) => ("pm" in item && item.pm ? [[item.pm.id, item.pm] as const] : [])),
  );
  const manager = managers.get(pmId);
  const spaceQuery = spaceBoardFilter(space?.slug);
  const scope = (query: string) => (spaceQuery ? `${spaceQuery} and ${query}` : query);

  let query = "";
  switch (preset) {
    case "space":
      query = spaceQuery;
      break;
    case "spaceTeams":
      query = spaceQuery ? `${spaceQuery} and team is not empty` : "";
      break;
    case "spaceWithoutTeam":
      query = spaceQuery ? scope("team is empty") : "";
      break;
    case "pmWatcher":
      query = manager ? scope(`watcher = ${JSON.stringify(manager.id)}`) : "";
      break;
    case "watcher":
      query = person ? scope(`watcher = ${JSON.stringify(person.id)}`) : "";
      break;
    case "team":
      query = team ? scope(`team = ${JSON.stringify(team.id)}`) : "";
      break;
    case "teamWithShared":
      if (team) {
        const value = JSON.stringify(team.id);
        query = scope(`(team = ${value} or involvedTeams = ${value})`);
      }
      break;
    case "unassigned":
      query = scope("assignee is empty and statusCategory != done");
      break;
    case "overdue":
      query = scope("due < today() and statusCategory != done");
      break;
    case "mine":
      query = "assignee = me() and statusCategory != done";
      break;
  }
  const unknownSpace = Boolean(spaceId && !space);

  return (
    <div className="board-query-presets">
      <div className="form-row">
        <FilterTemplates
          query={currentQuery}
          onApply={onApply}
          builtin={{
            value: preset,
            change: (value) => setPreset(value as Preset | ""),
            options: PRESETS.map((item) => (
              <option key={item} value={item}>
                {t(`board.presets.${item}`)}
              </option>
            )),
          }}
        />
        {preset && preset !== "mine" && !ownerSpaceId ? (
          <Select
            disabled={spaces.isPending}
            label={t("board.presets.spaceLabel")}
            onChange={(event) => setSpaceChoice(event.target.value)}
            value={spaceId}
          >
            <option value="">{t("common.none")}</option>
            {(spaces.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        ) : null}
        {preset === "watcher" ? (
          <Select
            disabled={people.isPending}
            label={t("board.presets.personLabel")}
            onChange={(event) => setPersonId(event.target.value)}
            value={personId}
          >
            <option value="">{t("common.none")}</option>
            {(people.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        ) : null}
        {preset === "pmWatcher" ? (
          <Select
            disabled={teams.isPending}
            label={t("board.presets.pmLabel")}
            onChange={(event) => setPmId(event.target.value)}
            value={pmId}
          >
            <option value="">{t("common.none")}</option>
            {[...managers.values()]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </Select>
        ) : null}
        {preset === "team" || preset === "teamWithShared" ? (
          <Select
            disabled={teams.isPending}
            label={t("board.presets.teamLabel")}
            onChange={(event) => setTeamId(event.target.value)}
            value={teamId}
          >
            <option value="">{t("common.none")}</option>
            {(teams.data?.items ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {preset ? (
        <Button
          disabled={!query || (preset !== "mine" && unknownSpace)}
          onClick={() => onApply(query)}
          type="button"
          variant="secondary"
        >
          {t("board.presets.apply")}
        </Button>
      ) : null}
    </div>
  );
}

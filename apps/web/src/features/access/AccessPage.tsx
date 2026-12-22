import { ExplainPermission } from "./PermissionCheck";
import { Drawer } from "@yourworkspace/ui";
import { Copy, Trash } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  hasManagementAuthority,
  requiresWholeSpace,
  RIGHT_SCOPES,
  RIGHTS,
  type AccessProfile,
  type ProfileRights,
  type RightScope,
  type SubjectKind,
} from "@yourtask/contracts";
import {
  useCreateGrant,
  useCreateProfile,
  useDeleteGrant,
  useDeleteProfile,
  useDimensions,
  useGroups,
  useGrants,
  useMe,
  usePeople,
  useProfiles,
  useSecurityLog,
  useSpaces,
  useUpdateProfile,
} from "../../api/hooks";
import { Button, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, useErrorText, useIsSuperadmin } from "../directory/shared";
import "./access.css";
import { rightLabel, useGrantText } from "./labels";
import { RolesWorkspace } from "./RolesWorkspace";

/** Права (R-2.20, R-5.2; YT-08): профили, выдачи «кто × где × профиль», журнал безопасности. */
export function AccessPage() {
  const { t, locale } = useI18n();
  const admin = useIsSuperadmin();
  return (
    <section className="page access-page">
      <RolesWorkspace
        tools={
          admin
            ? [
                {
                  id: "explain",
                  label: locale === "ru" ? "Проверка прав" : "Check access",
                  content: <ExplainPermission />,
                },
                {
                  id: "grants",
                  label: locale === "ru" ? "Дополнительные назначения" : "Advanced assignments",
                  content: <Grants />,
                },
                { id: "log", label: t("access.log"), content: <SecurityLog /> },
              ]
            : []
        }
      />
    </section>
  );
}

/** Legacy direct links for system administrators maintaining scoped grants. */
export function ProfilePage() {
  const { id = "" } = useParams();
  const { t } = useI18n();
  const profiles = useProfiles();
  const profile = profiles.data?.items.find((item) => item.id === id);
  if (profiles.isPending) return <Loading />;
  if (!profile) return <ErrorState error={profiles.error ?? new Error("not found")} />;
  return (
    <section className="page">
      <PageHeader back="/access" description={t("access.constructorLead")} title={profile.name} />
      <ProfileEditor key={profile.id} profile={profile} />
    </section>
  );
}

function ProfileEditor({ profile }: { profile: AccessProfile }) {
  const { t, locale } = useI18n();
  const readOnly = !useIsSuperadmin() || profile.system;
  const navigate = useNavigate();
  const update = useUpdateProfile(profile.id);
  const copy = useCreateProfile();
  const remove = useDeleteProfile();
  const errorText = useErrorText();
  const [name, setName] = useState(profile.name);
  const [rights, setRights] = useState<ProfileRights>(profile.rights);
  const [saved, setSaved] = useState(false);
  useEffect(() => setRights(profile.rights), [profile.rights]);
  const error = update.error ?? copy.error ?? remove.error;
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly) return;
        update.mutate({ name, rights }, { onSuccess: () => setSaved(true) });
      }}
    >
      <Notice
        error={error ? errorText(error) : null}
        message={saved ? t("common.saved") : null}
        onDismiss={() => {
          [update, copy, remove].forEach((mutation) => mutation.reset());
          setSaved(false);
        }}
      />
      {readOnly ? (
        <p className="ui-field__hint">
          {locale === "ru" ? "Изменение этой роли недоступно." : "Editing this role is unavailable."}
        </p>
      ) : null}
      <Input
        disabled={readOnly}
        label={t("access.profileName")}
        maxLength={120}
        onChange={(e) => setName(e.target.value)}
        value={name}
      />
      <div className="role-permission-choices">
        {RIGHTS.map((right) => (
          <Select
            key={right}
            label={rightLabel(right, locale === "ru", t)}
            disabled={readOnly}
            value={(rights[right] ?? []).join(",")}
            onChange={(e) => {
              setSaved(false);
              setRights({ ...rights, [right]: e.target.value ? (e.target.value.split(",") as RightScope[]) : [] });
            }}
          >
            <option value="">{locale === "ru" ? "Недоступно" : "Unavailable"}</option>
            {RIGHT_SCOPES.map((scope) => (
              <option key={scope} value={scope}>
                {t(`access.scope.${scope}` as MessageKey)}
              </option>
            ))}
            {(rights[right]?.length ?? 0) > 1 && (
              <option value={rights[right]!.join(",")}>
                {rights[right]!.map((scope) => t(`access.scope.${scope}` as MessageKey)).join(" + ")}
              </option>
            )}
          </Select>
        ))}
      </div>
      <div className="page-actions">
        <Button disabled={readOnly} loading={update.isPending} type="submit">
          {t("ticket.save")}
        </Button>
        <Button
          disabled={readOnly}
          loading={copy.isPending}
          onClick={() =>
            !readOnly &&
            copy.mutate(
              { name: t("access.copyName", { name: profile.name }), rights },
              { onSuccess: (created) => navigate(`/access/profiles/${created.id}`) },
            )
          }
          variant="secondary"
        >
          <Copy aria-hidden="true" size={16} /> {t("access.copy")}
        </Button>
        {!profile.system ? (
          <Button
            disabled={readOnly || profile.grants > 0}
            loading={remove.isPending}
            onClick={() => remove.mutate(profile.id, { onSuccess: () => navigate("/access") })}
            title={profile.grants > 0 ? t("access.deleteUsed") : undefined}
            variant="danger"
          >
            <Trash aria-hidden="true" size={16} /> {t("access.delete")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

const SUBJECTS: SubjectKind[] = ["everyone", "person", "team", "guild", "team_pm", "guild_lead"];

export function Grants({ spaceId }: { spaceId?: string }) {
  const { t, locale } = useI18n();
  const me = useMe();
  const readOnly = false;
  const grants = useGrants(spaceId, me.isSuccess && !readOnly);
  const remove = useDeleteGrant();
  const text = useGrantText();
  const errorText = useErrorText();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  if (readOnly)
    return (
      <p className="ui-field__hint">
        {locale === "ru"
          ? "Изменение назначений недоступно в текущем сеансе."
          : "Assignments cannot be edited in this session."}
      </p>
    );
  if (grants.isPending) return <Loading />;
  if (grants.isError) return <ErrorState error={grants.error} />;
  const visibleGrants = grants.data.items.filter((grant) =>
    [text.subject(grant), text.place(grant), grant.profileName]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <div className="form-stack">
      <div className="access-grants__toolbar">
        <Input
          label={locale === "ru" ? "Поиск назначений" : "Search grants"}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button onClick={() => setAdding(true)}>{t("access.addGrant")}</Button>
      </div>
      {adding && (
        <Drawer
          closeLabel={locale === "ru" ? "Закрыть" : "Close"}
          className="access-grant-dialog"
          open={adding}
          onClose={() => setAdding(false)}
          title={t("access.addGrant")}
        >
          <GrantForm
            spaceId={spaceId}
            allowedIds={grants.data.assignableProfileIds}
            pmLimited={grants.data.pmLimited === true}
            readOnly={readOnly}
            onSaved={() => setAdding(false)}
          />
        </Drawer>
      )}
      <Notice error={remove.isError ? errorText(remove.error) : null} onDismiss={() => remove.reset()} />
      {grants.data.items.length === 0 ? <p className="ui-field__hint">{t("access.noGrants")}</p> : null}
      {grants.data.items.length > 0 && visibleGrants.length === 0 ? (
        <p role="status">{locale === "ru" ? "Назначения не найдены" : "No matching grants"}</p>
      ) : null}
      <div className="table-scroll">
        <table className="data-table access-grants__table">
          <thead>
            <tr>
              <th scope="col">{t("access.who")}</th>
              <th scope="col">{t("access.where")}</th>
              <th scope="col">{t("access.profile")}</th>
              <th scope="col">
                <span className="visually-hidden">{t("access.revoke")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleGrants.map((grant) => (
              <tr key={grant.id}>
                <td>{text.subject(grant)}</td>
                <td data-label={t("access.where")}>{text.place(grant)}</td>
                <td data-label={t("access.profile")}>{grant.profileName}</td>
                <td>
                  <Button
                    aria-label={t("access.revokeOne", { who: text.subject(grant), profile: grant.profileName })}
                    disabled={readOnly}
                    loading={remove.isPending && remove.variables === grant.id}
                    onClick={() => remove.mutate(grant.id)}
                    variant="ghost"
                  >
                    {t("access.revoke")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function GrantForm({
  spaceId: fixedSpaceId,
  allowedIds,
  pmLimited,
  readOnly,
  onSaved,
}: {
  onSaved: () => void;
  spaceId?: string | undefined;
  allowedIds?: string[] | undefined;
  pmLimited: boolean;
  readOnly: boolean;
}) {
  const { t, locale } = useI18n();
  const people = usePeople();
  const teams = useGroups("feature-teams");
  const guilds = useGroups("guilds");
  const spaces = useSpaces();
  const profiles = useProfiles();
  const dimensions = useDimensions();
  const create = useCreateGrant();
  const errorText = useErrorText();
  const [kind, setKind] = useState<SubjectKind>("person");
  const [subjectId, setSubjectId] = useState("");
  const [spaceId, setSpaceId] = useState(fixedSpaceId ?? "");
  const [branchKey, setBranchKey] = useState("");
  const [fieldKey, setFieldKey] = useState("");
  const [fieldValue, setFieldValue] = useState("");
  const [profileId, setProfileId] = useState("");
  const [everyoneConfirmed, setEveryoneConfirmed] = useState(false);

  const availableProfiles = (profiles.data?.items ?? []).filter(
    (profile) =>
      profile.baseRank !== 90 &&
      (pmLimited ? !!allowedIds?.includes(profile.id) : !allowedIds || allowedIds.includes(profile.id)),
  );
  const selectedProfileId = availableProfiles.some((profile) => profile.id === profileId)
    ? profileId
    : (availableProfiles.find((profile) => profile.key === "member")?.id ?? availableProfiles[0]?.id ?? "");

  const selectedProfile = availableProfiles.find((profile) => profile.id === selectedProfileId);
  const spaceAdmin = !!selectedProfile && requiresWholeSpace(selectedProfile.rights);
  const applicationAdmin = Boolean(selectedProfile?.rights.administer?.length);
  const management = !!selectedProfile && hasManagementAuthority(selectedProfile.rights, selectedProfile.baseRank);
  const invalidSubject =
    (management && (kind === "team_pm" || kind === "guild_lead")) ||
    (applicationAdmin && (kind !== "person" || !subjectId));
  const invalidApplicationScope = applicationAdmin && (spaceId !== "all" || Boolean(branchKey.trim() || fieldKey));
  const invalidAdminScope = spaceAdmin && (!spaceId || spaceId === "all" || Boolean(branchKey.trim() || fieldKey));
  const subjects =
    kind === "person"
      ? (people.data?.items ?? [])
          .filter((item) => !pmLimited || !item.deactivated)
          .map((item) => ({ id: item.id, name: item.name }))
      : kind === "team" || kind === "team_pm"
        ? (teams.data?.items ?? []).map((item) => ({ id: item.id, name: item.name }))
        : kind === "guild" || kind === "guild_lead"
          ? (guilds.data?.items ?? []).map((item) => ({ id: item.id, name: item.name }))
          : [];
  const dimension = dimensions.data?.items.find((item) => item.key === fieldKey);
  const values = !dimension
    ? []
    : dimension.kind === "list"
      ? dimension.options.map((option) => ({ id: option.id, name: option.label }))
      : ((dimension.source === "guilds" ? guilds.data?.items : teams.data?.items) ?? []).map((item) => ({
          id: item.id,
          name: item.name,
        }));

  return (
    <div className="form-stack">
      {!pmLimited && (
        <p className="ui-field__hint">
          {locale === "ru"
            ? "Профили задают права в выбранном пространстве. Глобальная роль «Суперадмин» назначается через YourSpace SSO с MFA. Выдача профиля её не меняет."
            : "Profiles grant permissions in the selected space. The global superadmin role is managed through YourSpace SSO with MFA. Profile grants do not change it."}
        </p>
      )}
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            readOnly ||
            (pmLimited && (!fixedSpaceId || kind !== "person" || !subjects.some((item) => item.id === subjectId))) ||
            !selectedProfileId ||
            invalidAdminScope ||
            invalidSubject ||
            invalidApplicationScope ||
            (!fixedSpaceId && !spaceId) ||
            (["person", "team", "guild"].includes(kind) && !subjectId) ||
            (fieldKey && !fieldValue) ||
            (kind === "everyone" && !everyoneConfirmed)
          )
            return;
          create.mutate(
            {
              subject: { kind: pmLimited ? "person" : kind, id: kind === "everyone" ? null : subjectId || null },
              place: {
                spaceId: fixedSpaceId ?? (spaceId === "all" ? null : spaceId),
                branchKey: pmLimited ? null : branchKey.trim() || null,
                fieldKey: pmLimited ? null : fieldKey || null,
                fieldValue: pmLimited ? null : fieldKey ? fieldValue || null : null,
              },
              profileId: selectedProfileId,
            },
            { onSuccess: onSaved },
          );
        }}
      >
        <div className="form-row">
          <Select
            label={t("access.who")}
            onChange={(e) => {
              setKind(e.target.value as SubjectKind);
              setSubjectId("");
              setEveryoneConfirmed(false);
            }}
            value={kind}
          >
            {(pmLimited ? ["person" as const] : SUBJECTS).map((item) => (
              <option
                key={item}
                value={item}
                disabled={
                  (management && (item === "team_pm" || item === "guild_lead")) ||
                  (applicationAdmin && item !== "person")
                }
              >
                {t(`access.subject.${item}` as MessageKey)}
              </option>
            ))}
          </Select>
          {kind !== "everyone" ? (
            <Select
              label={t("access.whoExactly")}
              onChange={(e) => setSubjectId(e.target.value)}
              required={kind === "person" || kind === "team" || kind === "guild"}
              value={subjectId}
            >
              <option value="">
                {kind === "team_pm" || kind === "guild_lead"
                  ? t(`access.subject.any.${kind}` as MessageKey)
                  : t("access.choose")}
              </option>
              {subjects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          ) : null}
        </div>
        <Select label={t("access.profile")} onChange={(e) => setProfileId(e.target.value)} value={selectedProfileId}>
          {availableProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {requiresWholeSpace(profile.rights)
                ? locale === "ru"
                  ? "Администратор пространства"
                  : "Space administrator"
                : profile.name}
            </option>
          ))}
        </Select>
        {invalidSubject || invalidApplicationScope ? (
          <p className="ui-field__hint" role="status">
            {locale === "ru"
              ? "Управленческие роли не следуют за руководителем группы. Администратор приложения назначается человеку во всех пространствах без ограничений."
              : "Management roles cannot follow a group head. Application administrators require a personal grant across all spaces without restrictions."}
          </p>
        ) : null}
        {spaceAdmin ? (
          <p className="ui-field__hint" role="status">
            {locale === "ru"
              ? "Полное управление одним пространством. Выберите пространство без ограничений по ветке и полям."
              : "Full control of one space. Select a space without branch or field restrictions."}
          </p>
        ) : null}
        {fixedSpaceId ? (
          <p className="access-grant__scope">
            <strong>{t("access.place.space")}:</strong>{" "}
            {spaces.data?.items.find((space) => space.id === fixedSpaceId)?.name ?? fixedSpaceId}
          </p>
        ) : (
          <Select
            label={locale === "ru" ? "Область действия" : "Scope"}
            required
            onChange={(e) => setSpaceId(e.target.value)}
            value={spaceId}
          >
            <option value="">{t("access.choose")}</option>
            <option disabled={spaceAdmin} value="all">
              {t("access.place.anySpace")}
            </option>
            {(spaces.data?.items ?? []).map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </Select>
        )}
        {!pmLimited && (
          <details className="access-grant__restrictions">
            <summary>{locale === "ru" ? "Ограничения по ветке и полям" : "Branch and field restrictions"}</summary>
            <div className="form-stack">
              <Input
                hint={t("access.place.branchHint")}
                label={t("access.place.branch")}
                maxLength={40}
                onChange={(e) => setBranchKey(e.target.value)}
                value={branchKey}
              />
              <div className="form-row">
                <Select
                  label={t("access.place.field")}
                  onChange={(e) => {
                    setFieldKey(e.target.value);
                    setFieldValue("");
                  }}
                  value={fieldKey}
                >
                  <option value="">{t("access.place.anyValue")}</option>
                  {(dimensions.data?.items ?? []).map((item) => (
                    <option key={item.id} value={item.key}>
                      {item.name}
                    </option>
                  ))}
                </Select>
                {fieldKey ? (
                  <Select
                    label={t("access.place.value")}
                    onChange={(e) => setFieldValue(e.target.value)}
                    required
                    value={fieldValue}
                  >
                    <option value="">{t("access.choose")}</option>
                    {values.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </div>
            </div>
          </details>
        )}
        {selectedProfile && <GrantPreview rights={selectedProfile.rights} />}
        <p className="access-grant__summary" aria-live="polite">
          <strong>{locale === "ru" ? "Итог" : "Grant summary"}: </strong>
          {t(`access.subject.${kind}` as MessageKey)}
          {subjectId ? `: ${subjects.find((subject) => subject.id === subjectId)?.name ?? subjectId}` : ""}
          {" · "}
          {selectedProfile?.name}
          {" · "}
          {fixedSpaceId || spaceId !== "all"
            ? (spaces.data?.items.find((space) => space.id === (fixedSpaceId ?? spaceId))?.name ?? t("access.choose"))
            : t("access.place.anySpace")}
          {branchKey.trim() ? ` · ${branchKey.trim()}` : ""}
          {fieldKey ? ` · ${fieldKey} = ${values.find((value) => value.id === fieldValue)?.name ?? fieldValue}` : ""}
        </p>
        {kind === "everyone" ? (
          <label className="access-grant__confirm">
            <input
              type="checkbox"
              required
              checked={everyoneConfirmed}
              onChange={(event) => setEveryoneConfirmed(event.target.checked)}
            />
            {locale === "ru" ? "Выдать выбранные права всем" : "Grant these permissions to everyone"}
          </label>
        ) : null}
        <div className="page-actions">
          <Button
            disabled={
              readOnly ||
              (pmLimited && (!fixedSpaceId || !subjects.some((item) => item.id === subjectId))) ||
              !selectedProfileId ||
              invalidAdminScope ||
              invalidSubject ||
              invalidApplicationScope ||
              (!fixedSpaceId && !spaceId) ||
              (kind === "everyone" && !everyoneConfirmed)
            }
            loading={create.isPending}
            type="submit"
          >
            {t("access.grant")}
          </Button>
        </div>
      </form>
    </div>
  );
}

function GrantPreview({ rights }: { rights: ProfileRights }) {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const groups = RIGHT_SCOPES.map((scope) => ({
    scope,
    actions: RIGHTS.filter((right) => {
      const scopes = rights[right];
      return scopes?.includes(scope) && (scope === "all" || !scopes.includes("all"));
    }),
  })).filter((group) => group.actions.length);
  return (
    <section className="grant-preview" aria-label={ru ? "Права профиля" : "Profile permissions"} aria-live="polite">
      <strong>{ru ? "Что даёт этот профиль" : "What this profile grants"}</strong>
      {groups.length ? (
        <dl>
          {groups.map(({ scope, actions }) => (
            <div key={scope}>
              <dt>
                {scope === "all"
                  ? ru
                    ? "Во всей выбранной области"
                    : "Throughout the selected scope"
                  : t(`access.scopeHint.${scope}` as MessageKey)}
              </dt>
              <dd>
                {actions
                  .map((right) =>
                    right === "grant"
                      ? ru
                        ? "Выдавать права"
                        : "Grant access"
                      : rightLabel(right, locale === "ru", t),
                  )
                  .join(" · ")}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>{ru ? "В профиле нет прав" : "This profile grants no permissions"}</p>
      )}
    </section>
  );
}

function SecurityLog() {
  const { t, locale } = useI18n();
  const log = useSecurityLog();
  if (log.isPending) return <Loading />;
  if (log.isError) return <ErrorState error={log.error} />;
  if (!log.data.items.length) return <p className="ui-field__hint">{t("access.logEmpty")}</p>;
  return (
    <ol className="history-list">
      {log.data.items.map((event) => (
        <li key={event.id}>
          <span className="history-list__when">
            {new Date(event.at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })} · {event.actorName}
          </span>
          <span className="history-list__what">{t(`access.action.${event.action}` as MessageKey)}</span>
          <details className="access-log__details">
            <summary>{locale === "ru" ? "Подробности события" : "Event details"}</summary>
            <pre className="access-log__detail">{JSON.stringify(event.detail, null, 2)}</pre>
          </details>
        </li>
      ))}
    </ol>
  );
}

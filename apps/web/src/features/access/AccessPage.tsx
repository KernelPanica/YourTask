import { useMutation } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Drawer } from "@yourworkspace/ui";
import { Copy, Eye, Trash } from "@phosphor-icons/react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  RIGHT_SCOPES,
  RIGHTS,
  type AccessGrant,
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
  useGrants,
  useGroups,
  useLens,
  useMe,
  usePeople,
  useProfiles,
  useSecurityLog,
  useSpaces,
  useUpdateProfile,
} from "../../api/hooks";
import { Badge, Button, Input, Select, Tabs } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, useErrorText, useIsSuperadmin } from "../directory/shared";
import "./access.css";

/** Права (R-2.20, R-5.2; YT-08): профили, выдачи «кто × где × профиль», журнал безопасности. */
export function AccessPage() {
  const { t, locale } = useI18n();
  if (!useIsSuperadmin()) {
    return (
      <section className="page">
        <PageHeader title={t("access.title")} />
        <p className="ui-field__hint">{t("access.superadminOnly")}</p>
      </section>
    );
  }
  return (
    <section className="page access-page">
      <PageHeader description={t("access.lead")} title={t("access.title")} />
      <Tabs
        defaultValue="grants"
        aria-label={t("access.title")}
        tabs={[
          { id: "profiles", label: t("access.profiles"), content: <Profiles /> },
          { id: "grants", label: t("access.grants"), content: <Grants /> },
          { id: "explain", label: locale === "ru" ? "Проверка прав" : "Check access", content: <ExplainPermission /> },
          { id: "log", label: t("access.log"), content: <SecurityLog /> },
        ]}
      />
    </section>
  );
}

function Profiles() {
  const { t } = useI18n();
  const profiles = useProfiles();
  const create = useCreateProfile();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  if (profiles.isPending) return <Loading />;
  if (profiles.isError) return <ErrorState error={profiles.error} />;
  return (
    <div className="form-stack">
      <form
        className="inline-form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (!name.trim()) return;
          create.mutate(
            { name: name.trim(), rights: { view: ["all"], comment: ["all"] } },
            { onSuccess: (profile) => navigate(`/access/profiles/${profile.id}`) },
          );
        }}
      >
        <Input label={t("access.newProfile")} maxLength={120} onChange={(e) => setName(e.target.value)} value={name} />
        <Button loading={create.isPending} type="submit">
          {t("access.build")}
        </Button>
      </form>
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
      <ul className="access-profiles">
        {profiles.data.items.map((profile) => (
          <li key={profile.id}>
            <Link to={`/access/profiles/${profile.id}`}>{profile.name}</Link>
            {profile.system ? <Badge>{t("access.system")}</Badge> : <Badge variant="info">{t("access.custom")}</Badge>}
            <span className="ui-field__hint">
              {t("access.rightsCount", { count: Object.keys(profile.rights).length, total: RIGHTS.length })} ·{" "}
              {t("access.grantsCount", { count: profile.grants })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Конструктор профиля: для каждого права — где оно действует. Готовые профили правятся и копируются. */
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
  const readOnly = !useIsSuperadmin();
  const navigate = useNavigate();
  const update = useUpdateProfile(profile.id);
  const copy = useCreateProfile();
  const remove = useDeleteProfile();
  const { on } = useLens();
  const errorText = useErrorText();
  const [name, setName] = useState(profile.name);
  const [rights, setRights] = useState<ProfileRights>(profile.rights);
  const [saved, setSaved] = useState(false);
  useEffect(() => setRights(profile.rights), [profile.rights]);
  const toggle = (right: (typeof RIGHTS)[number], scope: RightScope, checked: boolean) => {
    setSaved(false);
    const current = new Set(rights[right] ?? []);
    if (checked) current.add(scope);
    else current.delete(scope);
    setRights({ ...rights, [right]: RIGHT_SCOPES.filter((item) => current.has(item)) });
  };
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
          {locale === "ru"
            ? "Режим просмотра: выйдите из «Смотреть как», чтобы изменять профили."
            : "Read only: leave View as to change profiles."}
        </p>
      ) : null}
      <Input
        disabled={readOnly}
        label={t("access.profileName")}
        maxLength={120}
        onChange={(e) => setName(e.target.value)}
        value={name}
      />
      <div
        aria-label={t("access.matrixCaption")}
        className="table-scroll access-matrix-scroll"
        role="region"
        tabIndex={0}
      >
        <table className="data-table access-matrix">
          <caption className="visually-hidden">{t("access.matrixCaption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("access.right")}</th>
              {RIGHT_SCOPES.map((scope) => (
                <th key={scope} scope="col" title={t(`access.scopeHint.${scope}` as MessageKey)}>
                  {t(`access.scope.${scope}` as MessageKey)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RIGHTS.map((right) => (
              <tr key={right}>
                <th scope="row">{t(`access.right.${right}` as MessageKey)}</th>
                {RIGHT_SCOPES.map((scope) => (
                  <td key={scope}>
                    <label className="access-matrix__toggle" data-scope={t(`access.scope.${scope}` as MessageKey)}>
                      <input
                        aria-label={`${t(`access.right.${right}` as MessageKey)}: ${t(`access.scope.${scope}` as MessageKey)}`}
                        disabled={readOnly}
                        checked={(rights[right] ?? []).includes(scope)}
                        onChange={(e) => toggle(right, scope, e.target.checked)}
                        type="checkbox"
                      />
                    </label>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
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
        <Button onClick={() => on.mutate({ kind: "profile", id: profile.id })} variant="secondary">
          <Eye aria-hidden="true" size={16} /> {t("lens.viewAsRole")}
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

/** Текст выдачи: «ПМ команды Жабы × Производство × ПМ команды». */
export function useGrantText() {
  const { t } = useI18n();
  return {
    subject: (grant: AccessGrant) => {
      const kind = t(`access.subject.${grant.subject.kind}` as MessageKey);
      if (grant.subject.kind === "everyone") return kind;
      if (!grant.subject.id) return t(`access.subject.any.${grant.subject.kind}` as MessageKey);
      return `${kind}: ${grant.subject.name ?? "?"}`;
    },
    place: (grant: AccessGrant) =>
      [
        grant.place.spaceName ?? (grant.place.branchKey ? null : t("access.place.anySpace")),
        grant.place.branchKey
          ? t("access.place.branchOf", { key: grant.place.branchKey, title: grant.place.branchTitle ?? "" })
          : null,
        grant.place.fieldKey
          ? `${grant.place.fieldKey} = ${grant.place.fieldValueName ?? grant.place.fieldValue}`
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
  };
}

export function Grants({ spaceId }: { spaceId?: string }) {
  const { t, locale } = useI18n();
  const me = useMe();
  const readOnly = !!me.data?.lens;
  const grants = useGrants(spaceId, me.isSuccess && !readOnly);
  const remove = useDeleteGrant();
  const text = useGrantText();
  const errorText = useErrorText();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  if (readOnly)
    return (
      <p className="ui-field__hint">
        {locale === "ru" ? "Выйдите из «Смотреть как», чтобы управлять выдачами." : "Leave View as to manage grants."}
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
  readOnly,
  onSaved,
}: {
  onSaved: () => void;
  spaceId?: string | undefined;
  allowedIds?: string[] | undefined;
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
  const [profileId, setProfileId] = useState("profile-member");
  const [everyoneConfirmed, setEveryoneConfirmed] = useState(false);

  const availableProfiles = (profiles.data?.items ?? []).filter(
    (profile) => profile.id !== "profile-superadmin" && (!allowedIds || allowedIds.includes(profile.id)),
  );
  const selectedProfileId = availableProfiles.some((profile) => profile.id === profileId)
    ? profileId
    : (availableProfiles[0]?.id ?? "");

  const subjects =
    kind === "person"
      ? (people.data?.items ?? []).map((item) => ({ id: item.id, name: item.name }))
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
      <p className="ui-field__hint">
        {locale === "ru"
          ? "Профили задают права в выбранном пространстве. Глобальная роль «Суперадмин» назначается через YourSpace SSO с MFA. Выдача профиля её не меняет."
          : "Profiles grant permissions in the selected space. The global superadmin role is managed through YourSpace SSO with MFA. Profile grants do not change it."}
      </p>
      <Notice error={create.isError ? errorText(create.error) : null} onDismiss={() => create.reset()} />
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            readOnly ||
            !selectedProfileId ||
            (!fixedSpaceId && !spaceId) ||
            (["person", "team", "guild"].includes(kind) && !subjectId) ||
            (fieldKey && !fieldValue) ||
            (kind === "everyone" && !everyoneConfirmed)
          )
            return;
          create.mutate(
            {
              subject: { kind, id: kind === "everyone" ? null : subjectId || null },
              place: {
                spaceId: fixedSpaceId ?? (spaceId === "all" ? null : spaceId),
                branchKey: branchKey.trim() || null,
                fieldKey: fieldKey || null,
                fieldValue: fieldKey ? fieldValue || null : null,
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
            {SUBJECTS.map((item) => (
              <option key={item} value={item}>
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
              {profile.name}
            </option>
          ))}
        </Select>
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
            <option value="all">{t("access.place.anySpace")}</option>
            {(spaces.data?.items ?? []).map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </Select>
        )}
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
        <p className="access-grant__summary" aria-live="polite">
          <strong>{locale === "ru" ? "Итог" : "Grant summary"}: </strong>
          {t(`access.subject.${kind}` as MessageKey)}
          {subjectId ? `: ${subjects.find((subject) => subject.id === subjectId)?.name ?? subjectId}` : ""}
          {" · "}
          {availableProfiles.find((profile) => profile.id === selectedProfileId)?.name}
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
              !selectedProfileId ||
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

function ExplainPermission() {
  const { t, locale } = useI18n();
  const ru = locale === "ru";
  const people = usePeople();
  const text = useGrantText();
  const [userId, user] = useState("");
  const [key, ticket] = useState("");
  const [right, select] = useState("edit");
  const errorText = useErrorText();
  const reasons: Record<string, string> = ru
    ? {
        superadmin: "Глобальная роль суперадминистратора",
        coordinator: "Координатор карточки или её родителя",
        visibility: "Видимость ограничена на карточке или у родителя",
        noView: "Нет права просмотра карточки",
        absence: "Действуют особые права управления отсутствиями",
        noGrant: "Нет подходящего назначения для этого действия",
      }
    : {
        superadmin: "Global superadmin role",
        coordinator: "Coordinator of this issue or its parent",
        visibility: "Visibility restricted here or on an ancestor",
        noView: "No view permission",
        absence: "Absence management rules apply",
        noGrant: "No matching grant for this action",
      };
  const query = new URLSearchParams({ userId, key: key.trim().toUpperCase(), right }).toString();
  const check = useMutation({
    mutationFn: (params: string) =>
      api<{ allowed: boolean; level: string; grants: AccessGrant[]; reasons: string[] }>(
        "/api/v1/access/explain?" + params,
      ),
  });
  const result = check.variables === query ? check.data : undefined;
  return (
    <form
      className="form-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (userId && key.trim()) check.mutate(query);
      }}
    >
      <Select required label={ru ? "Сотрудник" : "Person"} value={userId} onChange={(e) => user(e.target.value)}>
        <option value="">—</option>
        {people.data?.items.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Input
        required
        label={ru ? "Номер карточки" : "Issue key"}
        placeholder="AOS-17"
        maxLength={40}
        value={key}
        onChange={(e) => ticket(e.target.value)}
      />
      <Select label={ru ? "Действие" : "Action"} value={right} onChange={(e) => select(e.target.value)}>
        {RIGHTS.map((r) => (
          <option key={r} value={r}>
            {t(`access.right.${r}` as MessageKey)}
          </option>
        ))}
      </Select>
      <div>
        <Button type="submit" disabled={!userId || !key.trim()} loading={check.isPending}>
          {ru ? "Проверить право" : "Check permission"}
        </Button>
      </div>
      <Notice
        error={
          people.error
            ? errorText(people.error)
            : check.error && check.variables === query
              ? errorText(check.error)
              : null
        }
        onDismiss={() => check.reset()}
      />
      {result && (
        <div role="status">
          <strong>{result.allowed ? (ru ? "Разрешено" : "Allowed") : ru ? "Запрещено" : "Denied"}</strong>
          {result.level === "title" && <p>{ru ? "Видно только название" : "Title only"}</p>}
          {result.reasons.map((reason) => (
            <p key={reason}>{reasons[reason]}</p>
          ))}
          {result.grants.length > 0 && (
            <>
              <p>{ru ? "Подходящие назначения" : "Matching grants"}</p>
              <ul>
                {result.grants.map((g) => (
                  <li key={g.id}>
                    {text.subject(g)} → <Link to={"/access/profiles/" + g.profileId}>{g.profileName}</Link> ·{" "}
                    {text.place(g)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </form>
  );
}

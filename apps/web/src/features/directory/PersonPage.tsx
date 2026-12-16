import { OnboardingSettings } from "../onboarding/MechanicHint";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { LOCALES, type CatalogProfile, type Locale, type Me, type Person } from "@yourtask/contracts";
import { Eye } from "@phosphor-icons/react";
import { useGroups, useLens, useMe, usePerson, useUpdateAnimations, useUpdatePerson } from "../../api/hooks";
import { ThemeSwitcher } from "../../components/ThemeSwitcher";
import { AccentPicker } from "../../components/AccentPicker";
import { LanguageSwitcher } from "../../components/LanguageSwitcher";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { Badge, Button, Card, Input, Select } from "../../components/ui";
import { ErrorState, Loading } from "../../app/states";
import { useI18n, type MessageKey } from "../../i18n";
import { Notice, PageHeader, useErrorText, useIsSuperadmin } from "./shared";
import "./person-profile.css";

/**
 * Карточка человека (R-2.15, YT-03): профиль из каталога YourSpace только для показа
 * (чувствительные поля — маской) и то, что ведёт YourTask: язык, норма WIP, колодцы, команды.
 */
export function PersonPage() {
  const { t } = useI18n();
  const { id = "" } = useParams();
  const me = useMe();
  const person = usePerson(id);
  const ownProfile = me.data?.user.id === id ? me.data : null;
  const catalog = person.data ? <CatalogCard person={person.data} /> : null;
  const workspace = person.data ? <PersonWorkspace key={person.data.id} person={person.data} /> : null;

  return (
    <section className="page person-profile">
      <PageHeader back="/people" title={person.data?.name ?? t("people.title")} />
      {person.isPending ? <Loading /> : null}
      {person.isError ? <ErrorState error={person.error} /> : null}
      {ownProfile || person.data ? (
        <div className="profile-columns" data-own={Boolean(ownProfile)}>
          {ownProfile ? (
            <>
              <div className="profile-column">
                <Card className="profile-card profile-settings">
                  <h2>{t("people.personalSettings")}</h2>
                  <div className="profile-settings__row profile-settings__language">
                    <span>{t("language.label")}</span>
                    <LanguageSwitcher />
                  </div>
                  <div className="profile-settings__row">
                    <ThemeSwitcher />
                  </div>
                  <div className="profile-settings__row">
                    <AccentPicker />
                  </div>
                  <AnimationSettings me={ownProfile} />
                  <div className="profile-settings__row">
                    <Link className="link-action" to="/settings/sessions">
                      {t("shell.sessions")}
                    </Link>
                  </div>
                  <div className="profile-settings__row">
                    <OnboardingSettings />
                  </div>
                  <div className="profile-settings__row">
                    <Link className="link-action" to="/integrations/ys-ai">
                      {t("botTickets.title")}
                    </Link>
                  </div>
                </Card>
                {workspace}
              </div>
              {catalog}
            </>
          ) : (
            <>
              {catalog}
              {workspace}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

function AnimationSettings({ me }: { me: Me }) {
  const { t } = useI18n();
  const id = useId();
  const update = useUpdateAnimations();
  const errorText = useErrorText();
  const enabled = update.isPending ? update.variables : me.user.animationsEnabled !== false;

  return (
    <div className="profile-settings__row">
      <label className="checkbox-inline profile-motion">
        <input
          aria-describedby={id}
          checked={enabled}
          disabled={update.isPending || Boolean(me.lens)}
          onChange={(event) => update.mutate(event.currentTarget.checked)}
          type="checkbox"
        />
        {t("people.animations")}
      </label>
      <p className="ui-field__hint" id={id}>
        {t("people.animationsHint")}
      </p>
      {update.isError ? (
        <p className="inline-error" role="alert">
          {errorText(update.error)}
        </p>
      ) : null}
    </div>
  );
}

function Field({ label, children, locked = false }: { label: string; children: ReactNode; locked?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="fields__row">
      <dt>{label}</dt>
      <dd>
        {children ?? "—"}
        {locked ? <span className="fields__lock"> · {t("people.hidden")}</span> : null}
      </dd>
    </div>
  );
}

function CatalogCard({ person }: { person: Person }) {
  const { t, locale } = useI18n();
  const isSuperadmin = useIsSuperadmin();
  const me = useMe();
  const lens = useLens();
  const profile: CatalogProfile | null = person.catalog;
  return (
    <Card className="person-card profile-card">
      <div className="person-card__head">
        <h2>{t("people.profile")}</h2>
        {person.deactivated ? <Badge variant="warning">{t("people.deactivated")}</Badge> : null}
        {isSuperadmin && !person.deactivated && me.data?.user.id !== person.id ? (
          <Button
            loading={lens.on.isPending}
            onClick={() => lens.on.mutate({ kind: "person", id: person.id })}
            variant="secondary"
          >
            <Eye aria-hidden="true" size={16} /> {t("lens.viewAsPerson")}
          </Button>
        ) : null}
      </div>
      {person.deactivated ? <p className="person-card__note">{t("people.deactivatedNote")}</p> : null}
      {!profile ? (
        <p className="ui-field__hint">
          {t("people.noCatalog")}{" "}
          {isSuperadmin ? (
            <Link className="link-action" to="/people/catalog-report">
              {t("catalog.report")}
            </Link>
          ) : null}
        </p>
      ) : (
        <>
          <dl className="fields">
            <Field label={t("people.fullName")}>{profile.fullName ?? person.name}</Field>
            <Field label={t("people.nickname")}>{profile.nickname}</Field>
            <Field label={t("people.login")}>{profile.username}</Field>
            <Field label={t("people.email")}>{person.email}</Field>
            <Field label={t("people.telegram")}>
              {profile.telegram ? (
                <a
                  className="link-row"
                  href={`https://t.me/${profile.telegram.replace(/^@/, "")}`}
                  rel="noreferrer"
                  target="_blank"
                >
                  {profile.telegram}
                </a>
              ) : null}
            </Field>
            <Field label={t("people.vk")}>{profile.vk}</Field>
            <Field label={t("people.city")}>
              {profile.city || profile.timezone ? `${profile.city ?? "—"} · ${profile.timezone ?? "—"}` : null}
            </Field>
            <Field label={t("people.roleTitle")}>{profile.roleTitle}</Field>
            <Field label={t("people.status")}>
              {profile.membershipStatus ? t(`people.status.${profile.membershipStatus}` as MessageKey) : null}
            </Field>
            <Field label={t("people.tenure")}>{profile.tenure}</Field>
            <Field label={t("people.availability")}>
              {profile.availabilityHours === null
                ? null
                : t("people.availabilityValue", { hours: profile.availabilityHours })}
            </Field>
            <Field label={t("people.logins")}>
              {profile.giteaLogin || profile.perforceLogin
                ? `${profile.giteaLogin ?? "—"} · ${profile.perforceLogin ?? "—"}`
                : null}
            </Field>
            <Field label={t("people.phone")} locked={profile.masked.phone !== null}>
              {profile.masked.phone}
            </Field>
            <Field label={t("people.extraEmail")} locked={profile.masked.extraEmail !== null}>
              {profile.masked.extraEmail}
            </Field>
            <Field label={t("people.birthDate")} locked={profile.masked.birthDate !== null}>
              {profile.masked.birthDate}
            </Field>
          </dl>
          <p className="ui-field__hint">{t("people.profileNote")}</p>
          <p className="person-card__links">
            <a className="link-action" href={profile.profileUrl} rel="noreferrer" target="_blank">
              {t("people.openProfile")}
            </a>
            <span className="ui-field__hint">
              {t("people.syncedAt", { time: new Date(profile.syncedAt).toLocaleString(locale) })}
            </span>
          </p>
        </>
      )}
    </Card>
  );
}

function PersonWorkspace({ person }: { person: Person }) {
  const { t } = useI18n();
  const me = useMe();
  const canEdit = me.data?.user.role === "superadmin" && !me.data.lens;
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);

  return (
    <Card className="profile-card profile-workspace">
      <div className="person-card__head">
        <h2>{t("people.inYourTask")}</h2>
        {canEdit && !editing ? (
          <Button
            onClick={() => {
              setSaved(false);
              setEditing(true);
            }}
            variant="secondary"
          >
            {t("people.editWorkspace")}
          </Button>
        ) : null}
      </div>
      <Notice error={null} message={saved ? t("common.saved") : null} onDismiss={() => setSaved(false)} />
      {canEdit && editing ? (
        <PersonForm
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setSaved(true);
          }}
          person={person}
        />
      ) : (
        <dl className="fields">
          <Field label={t("people.locale")}>{t(`language.${person.locale}`)}</Field>
          <Field label={t("people.wip")}>{person.wipLimit}</Field>
          <Field label={t("people.teams")}>{person.teams.map((team) => team.name).join(", ") || null}</Field>
          <Field label={t("people.guilds")}>{person.guilds.map((guild) => guild.name).join(", ") || null}</Field>
        </dl>
      )}
    </Card>
  );
}

function PersonForm({ person, onCancel, onSaved }: { person: Person; onCancel(): void; onSaved(): void }) {
  const { t } = useI18n();
  const update = useUpdatePerson();
  const errorText = useErrorText();
  const guilds = useGroups("guilds");
  const teams = useGroups("feature-teams");
  const [form, setForm] = useState(() => toForm(person));

  function submit(event: FormEvent) {
    event.preventDefault();
    const wip = form.wipLimit.trim();
    update.mutate(
      {
        id: person.id,
        body: {
          locale: form.locale,
          wipLimit: wip === "" ? null : Number(wip),
          guildIds: form.guildIds,
          teamIds: form.teamIds,
        },
      },
      { onSuccess: onSaved },
    );
  }

  return (
    <>
      <Notice error={update.isError ? errorText(update.error) : null} message={null} onDismiss={update.reset} />
      <form className="form-stack" onSubmit={submit}>
        <fieldset className="form-stack" disabled={update.isPending}>
          <Select
            label={t("people.locale")}
            onChange={(e) => setForm({ ...form, locale: e.target.value as Locale })}
            value={form.locale}
          >
            {LOCALES.map((locale) => (
              <option key={locale} value={locale}>
                {t(`language.${locale}`)}
              </option>
            ))}
          </Select>
          <Input
            hint={t("people.wipHint")}
            inputMode="numeric"
            label={t("people.wip")}
            max={1000}
            min={0}
            onChange={(e) => setForm({ ...form, wipLimit: e.target.value })}
            type="number"
            value={form.wipLimit}
          />
          <CheckboxPicker
            label={t("people.teams")}
            onChange={(teamIds) => setForm({ ...form, teamIds })}
            options={(teams.data?.items ?? []).map((team) => ({ id: team.id, label: team.name }))}
            value={form.teamIds}
          />
          <CheckboxPicker
            label={t("people.guilds")}
            onChange={(guildIds) => setForm({ ...form, guildIds })}
            options={(guilds.data?.items ?? []).map((guild) => ({ id: guild.id, label: guild.name }))}
            value={form.guildIds}
          />
        </fieldset>
        <div className="page-actions">
          <Button loading={update.isPending} type="submit">
            {t("common.save")}
          </Button>
          <Button disabled={update.isPending} onClick={onCancel} variant="secondary">
            {t("common.cancel")}
          </Button>
        </div>
      </form>
    </>
  );
}

function toForm(person: Person) {
  return {
    locale: person.locale,
    wipLimit: person.wipLimit === null ? "" : String(person.wipLimit),
    guildIds: person.guilds.map((guild) => guild.id),
    teamIds: person.teams.map((team) => team.id),
  };
}

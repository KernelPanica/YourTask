# Local API keys / Локальные ключи API

YourTask issues and verifies its own keys. `/API` (also `/api`, with optional
trailing slash) is a local page, including installations with an external OIDC
provider. Guests go through the ordinary login page and return to `/API`.
Management requires the existing superadmin session, MFA, and no active viewing
lens. Issue/update/revoke forms require the session CSRF token and use same-origin
referrer policy so native browser form submissions retain their Origin.

## Выбор доступа

На странице `/API` выберите операции и одно или несколько пространств. По умолчанию включено `tickets:read` (чтение по номеру); `tickets:list` (список до 100 карточек, `GET /api/v1/external/tickets`) включается отдельно. Обе операции возвращают только выбранные поля и обычные пространства. Номер карточки возвращается всегда. Название, тип и статус можно выключить по отдельности. Даты создания `createdAt` и изменения `updatedAt` включаются отдельно и возвращаются в миллисекундах Unix. Если оставить только статус, ответ содержит `key` и `statusId`. Список выданных ключей показывает выбранные пространства и поля. Действующий собственный ключ можно настроить: изменить название, срок и набор разрешений без замены секрета. Изменения действуют со следующего запроса. Для чужих, истёкших, отозванных ключей редактор закрыт. Если прежний набор содержит уже недоступное пространство, редактор также закрыт, чтобы сохранение названия не удаляло незаметно часть разрешений; такой ключ можно отозвать и выпустить новый.

При первом запуске после обновления YourTask фиксирует для старых ключей с единственным разрешением `tickets:read` перечень обычных пространств, доступных владельцу на этот момент. Сохраняются номер, название, тип и статус. Системные ограничения пространств применяются до этого шага. Ключи с явным выбором полей и пространств сохраняют свой набор.

Новые пространства и пространства, открытые после обновления, в этот список автоматически не попадают. Даже если список оказался пустым, он останется пустым. Чтобы расширить доступ, явно измените разрешения собственного ключа или выпустите новый ключ на странице `/API`. При каждом чтении проверяется текущее пространство карточки. Если его защитили или карточку перенесли за пределы выданного доступа, запрос вернёт 404. При удалении выбранного пространства перевыпустите ключ с актуальным набором разрешений.

Each key has a label and either a future UTC expiry or an explicitly selected unbounded lifetime (blank expiry). The SDK stores the unbounded deadline sentinel and displays it as no expiry. There is no product TTL
ceiling. The full `ytt_` secret appears only in the issuance response; subsequent
GETs list metadata. SQLite migration `0045_local_api_keys` and PostgreSQL migration
`0004_local_api_keys` store SHA-256 hashes and grant metadata locally. Issue/update/revoke
and their audit records share a transaction. Expiry/revocation are checked on
every request; demotion or deactivation permanently revokes the owner's keys,
including after the account is reactivated. Existing browser sessions and OIDC
credentials retain their separate lifecycle.

## Проверка внешнего административного доступа

При входе через YourSpace конфиденциальный продуктовый клиент проверяет текущую роль `superadmin` и состояние владельца в каталоге YourSpace. При внешнем OIDC локальная роль владельца проверяется в базе YourTask. Для фоновых отчётов задайте `YOURTASK_OIDC_STATUS_URL` в `.env` отдельной установки. Без этого адреса используется актуальное логическое поле `admin` из UserInfo действующего сеанса владельца. Если право подтверждённо утрачено, чтение отвечает `401 unauthenticated`. Если за 30 секунд статус подтвердить не удалось, ответ — `503 identity_provider_error` в формате Problem Details. Протокол доверенного источника приведён в [администраторской памятке](admin-api-access.md#проверка-статуса-в-отдельной-установке).

The audience is `yourtask`. Use `tickets:read` for one ticket or `tickets:list` for up to 100 summaries.

```sh
curl --fail -H "Authorization: Bearer $YOURTASK_API_KEY" \
  https://task.example.test/api/v1/external/tickets/AOS-1
```

Each summary includes `key` and the selected fields among `title`, `typeId`, `statusId`, `createdAt` and `updatedAt`. It respects the current
owner's superadmin eligibility and test-data isolation, and excludes deleted or
purged tickets. A key cannot create a session, call other product endpoints, or
modify tickets. Missing, revoked, expired, wrong-audience or wrong-scope keys
receive 401; missing/unavailable tickets receive 404. Successful reads are audited
with key/ticket identifiers, never the secret. Use HTTPS and pass the token only
in the Authorization header.

Страница `/API` управляет ключами только этой установки YourTask, без перехода
в YourSpace. Гость проходит обычный вход, включая внешний OIDC, и возвращается
на `/API`. Выпуск и отзыв требуют MFA-сессии суперадмина без режима «Смотреть как»
и CSRF-токен формы. Секрет показывается один раз. Укажите будущую дату UTC или оставьте поле пустым для действия до отзыва. Ключ даёт только выбранные операции чтения кратких данных карточек по указанным маршрутам. Отзыв, истечение срока, деактивация или утрата роли сразу закрывают
доступ; возвращение роли не оживляет отозванный ключ. Ключ не подходит для других
продуктов и не заменяет браузерную сессию.

Verification: `npm test --workspace @yourtask/api -- tests/api-keys.test.ts`;
repeat with `TEST_POSTGRES_SUITE_URL` on a disposable PostgreSQL16 database.
The focused suite covers native forms, CSRF/MFA/lens gates, external OIDC,
scopes/audiences, real ticket reads, role loss, SQLite reopen, PostgreSQL connection
reopen and audit rollback. Real Chromium: `node --conditions development --import
tsx tools/api-keys.browser.mjs` (system Chromium by default, configurable through
`CHROMIUM_PATH`). It checks CSS/CSP, native issuance/revocation, one-time display,
and 390/1440px layouts using only synthetic data and a disposable local app.

[Отозвать один ключ или снять административный доступ с владельца](admin-api-access.md)

## Native bot connections

Administrators see separate metadata-only entries for existing notification and
ticket bot credentials. These list the native `notifications:read` or
`tickets:preview` scope and expiration, with no account identity, credential ID,
secret or hash. Native notification credentials read the linked account's feed;
ticket preview credentials create preview/plans and require separate confirmation
and current ACLs for changes. Their lifecycle remains on the existing per-user bot
endpoints; this page does not edit or revoke bot credentials. Viewing the page
does not rotate tokens or interrupt an existing bot.

The list operation applies the same current owner eligibility, external identity
freshness, audience, expiry, revocation, protected-space and field checks as reads
by key. Results are ordered by ticket key, capped at 100, without pagination.

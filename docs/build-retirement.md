# Build → Epic / Products: локальная репетиция / local rehearsal

## Русский

Постановка: AOS-5230 §1–3. Products находится в YourDash; данные, ACL,
координатор, межкомандные задачи и выпуск обслуживает YourTask. Ниже описана
проверенная репетиция на новой одноразовой базе. Это не миграция рабочих данных
и не команда для применения готовых настроек к установке пользователя.

1. Сохранить исходные настройки Build, Epic и дочерних типов: поля, разрешённые
   родители, свёртки, шаблоны, схемы статусов и условия переходов. Получить
   `/api/v1/ticket-types/:buildId/retirement-preview?targetTypeId=:epicId`.
   Идентификаторы и названия выбирать из своей установки.
2. Составить явное сопоставление. В синтетическом примере штатным
   `PATCH /api/v1/ticket-types/:id` добавлены поля Build в Epic, сохранены уже
   имеющиеся поля Epic, включены согласованные свёртки и разрешено использовать
   Epic как родителя типов, которым раньше был разрешён Build. Ссылки на Build
   оставлены для старых карточек. Слияние свёрток требует решения владельца:
   пример копирует настройки Build только внутри одноразовой базы.
3. Прочитать полный шаблон через `/api/v1/ticket-templates/:id` и создать новый
   через `/api/v1/ticket-types/:epicId/templates`, явно передав описание, чеклист,
   значения и метки. Каталог типов содержит только краткие ссылки на шаблоны.
   Старый шаблон сохранить. Новый Epic создаётся с явным `templateId`.
4. Схему Build не менять: старые карточки сохраняют её статусы и историю.
   Новый Epic использует собственную схему. В проверенном примере начало работы
   ребёнка переводит Build в `creation`, а Epic в `in-progress`; это разные
   идентификаторы одной категории работы. Условия QA и передачи настраиваются
   отдельно для нужного шаблона/метки. Не копировать идентификаторы статусов
   между схемами. Специфичные правила, автоматизации, TQL и внешние интеграции
   установки требуют отдельного списка сопоставлений; в этой фикстуре они не
   создавались и автоматически не переписываются.
5. Назначить координатора нового Epic через `PUT /api/v1/tickets/:key/shared`.
   Добавить части нескольких ФК через `POST .../shared/parts`. Координатор старого
   Build остаётся на старом Build. Профили доступа и выдачи прав не менять.
6. Повторно получить предпросмотр после всех изменений. Передать его актуальные
   `version`, `previewToken`, `targetTypeId` и `creationDisabled: true` в
   `POST /api/v1/ticket-types/:buildId/retirement`. Устаревший токен отклоняется.
   Новое создание Build запрещено; чтение старых ключей и история сохранены.
7. В Products создать этап выпуска со ссылкой на новый Epic; выбранной связью
   добавить состав через `/api/v1/tickets/bulk-epic-links`, проверить предпросмотр
   этапа и подтвердить выпуск. Продуктовый родитель фичи при этом не заменяется.
8. Архивирование старого Build — отдельное явное действие. Репетиция проверяет
   неизменность старой карточки, истории и координатора при выводе типа, затем
   восстановление карточки из архива при уже запрещённом создании Build.
   Для отмены запрета получить новый предпросмотр и отправить
   `creationDisabled: false`. Настройки каталога откатывать только по сохранённому
   сопоставлению после проверки новых зависимостей; удалять новые Epic и журнал
   выпуска для этого не требуется.

Проверка: `npm test --workspace @yourtask/api -- shared-work.test.ts type-retirement.test.ts product-release.test.ts`.
Тесты создают свои базы и не обращаются к работающему демо. Они проверяют старый
Build и замену на Epic: три команды, доски без дублирования, запрет изменения
чужой команды, уведомления о сроках/детях, прогресс и статус по детям, скрытие
команды закрытой части, выпуск в Products, сохранность архива и обратимость
запрета. Доставка уведомлений реальным людям и настоящая конфигурация не проверены.

## English

This is a disposable rehearsal of AOS-5230 §1–3, using existing APIs. Products
belongs to Dash; Task owns data, ACLs, shared work and release operations.
No live database, demo, roles or installation defaults are changed.

Save the current type configuration and obtain a retirement preview. Explicitly
map fields, parent permissions, rollups and full template contents to Epic using
the catalog APIs above. Retain the old Build type and parent references for
historical cards. Choose rollups deliberately; the test's copy is synthetic.
Preserve the old status scheme and map workflow semantics to Epic's own status
IDs. Installation-specific rules, automations, saved queries and integrations
need their own reviewed mapping; the rehearsal does not rewrite them.

Create an Epic using the copied template, explicitly assign its coordinator,
and create team parts through the shared-work API. Fetch a fresh preview and
disable Build creation with its version/token. Existing Build IDs, type, history,
coordinator and ACLs remain intact. Create a Product release stage referencing
the Epic, link its release scope, preview and confirm the release.

Archiving is a separate choice. Restoring an existing Build remains possible
after retirement. Re-enable creation with a fresh preview and
`creationDisabled: false`; restore catalog configuration from the saved plan
only after checking dependencies created since the change. Never delete new
Epics or release history as an implicit rollback.

The command above checks team permissions, hidden-part redaction, shared-work
notifications, status/progress rollups, template/configuration mapping, Product
release, historical-card preservation and retirement reversal using disposable
fixtures. It does not prove delivery to real notification providers or migration
of a real installation's configuration.

# Поля в описании карточки · AOS-5230 §9

## Настройка шаблона

1. Откройте нужный тип карточки и выберите шаблон. Разверните «Поля в описании».
2. Отметьте текстовые поля, которые команда читает и редактирует в описании. Проверьте разделы в предпросмотре и сохраните шаблон.
3. Создайте карточку по этому шаблону и проверьте значения в поиске. При редактировании содержания раздела обновится и значение связанного поля. Критерии приёмки остаются в чеклисте.

Заголовок второго уровня в Markdown задаёт начало раздела. Заголовок первого или второго уровня завершает его. Внутри блока кода заголовки остаются частью текста. Содержимое раздела в шаблоне имеет приоритет над его значением по умолчанию. Пользовательское описание, переданное при создании явно, сохраняется как есть.

Выбор доступен для однозначно названных текстовых полей этого типа. Назначения документов остаются в блоке вложений. Связанные значения участвуют в поиске, истории и проверках перехода. Если поле скрыто правами, соответствующее содержимое скрыто и в описании.

## Совместимость и API

`POST /api/v1/ticket-types/:id/templates` и `PATCH /api/v1/ticket-templates/:id` принимают `descriptionFieldIds`. Указывайте ID полей из своей установки. Порядок задаётся составом полей типа.

- При создании без этого параметра сохраняется совместимость со старыми шаблонами, которые используют `feature_goal` и `work_scope`.
- При изменении шаблона пропуск параметра сохраняет прежний выбор. Пустой массив отключает привязки для новых карточек.
- Уже созданная карточка хранит собственные названия разделов. После переименования поля её описание остаётся на месте. Копии сохраняют привязки оригинала и редактируются независимо.

Миграции SQLite `0069` и PostgreSQL `0032` добавляют в шаблоны один необязательный столбец. Массовой перезаписи описаний или автоматической настройки рабочих шаблонов нет.

## English

Open the ticket type, choose a template and expand **Fields in the description**. Select uniquely named text fields, review the preview and save. Document purposes stay in attachments and acceptance criteria stay on the checklist.

When creating a ticket, the template uses level-two Markdown headings for the selected fields. A level-one or level-two heading ends a section. Headings in fenced examples are text. Editing a section updates its searchable field value. Explicit descriptions supplied during creation are preserved as written. Existing tickets and their copies keep their heading bindings after template or field changes.

Pass `descriptionFieldIds` to the template endpoints above. Omitting it on creation retains the legacy defaults. Omitting it in a patch keeps the existing selection. An empty array disables bindings for future tickets. Database upgrades leave existing ticket text intact.

## Проверки · Checks

- [Сохранение, копии и границы Markdown](../apps/api/tests/create-description.test.ts)
- [Форма, предпросмотр и новая карточка](../e2e/aos-workflow-acceptance.spec.ts)
- [Перенос настроек Build](build-retirement.md)

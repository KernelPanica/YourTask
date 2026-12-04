# Вехи / Milestones

## Как закрепить тикет

ПМ открывает тикет своей команды, переводит его в статус категории «завершён» и нажимает **Закрепить в вехах**. Закреплённая карточка появится на вкладке **Вехи** того же пространства. Кнопка **Открыть исходный тикет** ведёт к оригиналу. Чтобы убрать карточку, нажмите **Снять с вех**.

Вехи хранятся на сервере и доступны после повторного входа. У закрепления нет срока действия. Любой, у кого есть полный доступ к исходному тикету, увидит его на вкладке пространства. Изменение прав и удаление тикета применяются сразу. Если тикет вновь открыли, его закрепление сохраняется.

Для настройки используйте существующую выдачу профиля «ПМ команды». Область выдачи и права редактирования ограничивают список тикетов, которыми ПМ может управлять. Суперадминистратор может управлять вехами пространства.

## Pinning a ticket

Open a ticket your team owns, move it to a status in the Done category, and select **Pin to Milestones**. The card appears on the space’s **Milestones** tab. Select **Open original ticket** to open the source. Select **Remove from Milestones** to remove a pin.

Pins are stored on the server and persist across sessions. They have no expiry. Readers need full access to the source ticket. Access changes and ticket deletion take effect immediately. Reopening a ticket preserves its pin.

Administrators can grant the existing team PM profile. Its scope and edit permissions determine which tickets the PM can manage. Superadmins can manage milestones in a space.

## API

- `GET /api/v1/spaces/:id/milestones` lists pins visible in the space. With `?ticketKey=KEY`, the result is scoped to the source ticket.
- `POST /api/v1/spaces/:id/milestones` with `{"ticketKey":"AOS-…" }` creates a pin for an eligible source. It returns 201 for a new pin or 200 for an existing pin.
- `DELETE /api/v1/spaces/:id/milestones/:ticketKey` removes the pin and leaves the original ticket in place.

Migration `0041_space_milestones` records each unique space and ticket pair with its pin time. Listing resolves the ticket's current title and access.

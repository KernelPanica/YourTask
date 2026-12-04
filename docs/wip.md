# WIP / Перегруз

## Русский

На доске счётчик зоны показывает количество задач и лимит, например `4 / 3`. Работающая карточка нагружает каждого исполнителя и тестировщика один раз во всех командах и пространствах. Очередь, ожидание, завершённые и отсутствия не входят в нагрузку. Во время текущего отсутствия личная норма равна нулю.

Панель показывает вашу нагрузку и людей, за которых вы отвечаете как ПМ или лид. Администратор видит панель без баннера. При перегрузе появляется один баннер, сначала люди с наибольшим превышением; из него можно открыть задачи и перераспределить работу. Остальные участники не видят чужого перегруза. В поиске `overloaded()` находит доступные задачи перегруженных людей в вашей зоне ответственности.

В режиме предупреждения превышение разрешено. В режиме запрета новое назначение или перенос сверх лимита отклоняется. Уполномоченный администратор может сделать исключение, указав причину; она останется в истории. Обычные правки и завершение работы остаются доступны. Личную норму администратор задаёт в карточке человека. Глобальные настройки и режимы доступны через документированный API `/api/v1/wip/settings` и `/api/v1/wip/mode`.

Уведомления накапливаются 15 минут; одна запись объединяет перегруз нескольких людей. Повторного сообщения о человеке в тот же день нет. Утренняя сводка использует час UTC из настроек. Уведомления можно отключить в профиле. Доступ к деталям пропадает после потери ответственности за человека.

## English

A board zone displays its task count and limit, for example `4 / 3`. Every active, non-waiting ticket contributes once to each assignee and tester across all teams and spaces. Queued, waiting, completed and absence tickets are excluded. An active absence sets the person's norm to zero.

The workload panel shows your load and people you manage as a PM or guild lead. Administrators see a panel without an overload banner. A single banner lists overloaded people by severity and links to their work for reassignment. Other participants cannot see another person's overload. Search with `overloaded()` to find accessible tickets of overloaded people within your responsibility.

Warning mode allows exceeding limits. Blocking mode rejects a new assignment or move exceeding a limit. An authorized administrator can supply an exception reason, retained in ticket history. Ordinary edits and completion remain available. Administrators set personal norms on a person's profile; global settings and space/team modes use the documented `/api/v1/wip/settings` and `/api/v1/wip/mode` APIs.

Overload events accumulate for 15 minutes into one live entry. A person is not notified about twice in the same day. The morning digest uses the configured UTC hour. Disable this notification kind in profile preferences. Details become unavailable when responsibility for the person ends.

import { Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { PageHeader } from "../directory/shared";

/** Short in-app guide for first-time users and workspace administrators. */
export function GuidePage() {
  const { locale } = useI18n();
  const copy = locale === "ru" ? ru : en;

  return (
    <section className="page">
      <PageHeader title={copy.title} description={copy.lead} />
      <Card>
        <h2>{copy.startTitle}</h2>
        <ol>
          {copy.start.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Card>
      <Card>
        <h2>{copy.adminTitle}</h2>
        <ol>
          {copy.admin.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Card>
      <Card>
        <h2>{copy.boardTitle}</h2>
        <ol>
          {copy.board.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Card>
      <Card>
        <h2>{copy.helpTitle}</h2>
        <p>{copy.help}</p>
      </Card>
    </section>
  );
}

const ru = {
  title: "Краткое руководство",
  lead: "Как начать работу в YourTask и подготовить пространство команды.",
  startTitle: "Первые шаги",
  start: [
    "Войдите через аккаунт YourSpace. При первом входе профиль YourTask создаётся автоматически.",
    "Откройте нужное пространство и выберите доску. Карточки на ней доступны в пределах ваших прав.",
    "Нажмите «Создать» в нужной колонке. Введите название, выберите тип и сохраните. Для поиска и создания из любого раздела используйте Ctrl+K.",
    "Откройте карточку, чтобы посмотреть детали, добавить комментарий или изменить доступные поля. Перетащите карточку в соседнюю колонку, если нужно сменить статус.",
    "Закройте одну подсказку кнопкой «Понятно» или клавишей Esc. Выключить все подсказки и включить их заново можно в профиле.",
  ],
  adminTitle: "Настройка для администратора",
  admin: [
    "Суперадминистратор проверяет людей и назначает роли и права в разделе «Организация».",
    "В разделе «Настройка тикетов» подготовьте типы тикетов, поля и статусы, необходимые команде.",
    "Создайте пространство и настройте доступ команды. Для общей доски назначьте право «Настроить доски пространства».",
    "В разделе «Администрирование → Резервные копии» задайте расписание, срок хранения и проверьте последнюю успешную копию. Для ручного запуска используйте «Создать копию сейчас». В этом же меню есть «Режим обслуживания».",
    "Добавьте рабочие инструкции в «Как у нас»: выберите тип, статус или поле, заполните текст на русском и английском и при необходимости добавьте ссылку на регламент.",
  ],
  boardTitle: "Создать доску",
  board: [
    "Откройте «Доски» → «Новая доска» и задайте название.",
    "Оставьте владельцем себя для личной доски или выберите пространство. Для доски пространства нужно соответствующее право.",
    "При необходимости задайте фильтр TQL, например team = Frogs, и группировку по родителю, фичекоманде, потоку или исполнителю.",
    "Чтобы использовать запрос повторно, нажмите «Сохранить фильтр» рядом с шаблонами и задайте имя. Выбрать его можно на другой доске, в поиске и через Ctrl+K. Удалить личный фильтр можно в разделе «Поиск».",
    "Нажмите «Создать доску». Откройте «Настроить» → «Зоны», если нужно распределить статусы по колонкам или задать лимит работы в колонке.",
    "Проверьте, что видны тикеты команды. Чипами можно уточнить выборку, а кнопкой «Ссылка на доску» поделиться текущим видом.",
  ],
  helpTitle: "Если что-то не получается",
  help: "Проверьте, что у вас есть доступ к пространству и нужные права. За доступом обратитесь к администратору YourTask, по вопросам входа — к администратору YourSpace.",
} as const;

const en = {
  title: "Quick guide",
  lead: "Get started with YourTask and prepare a workspace for your team.",
  startTitle: "Getting started",
  start: [
    "Sign in with your YourSpace account. Your YourTask profile is created automatically on first sign-in.",
    "Open a workspace and choose a board. You can see tickets there according to your access rights.",
    "Select Create in the column where the ticket belongs. Enter a title, choose a type, and save. Use Ctrl+K to find or create a ticket from any page.",
    "Open a ticket to review its details, comment, or edit fields available to you. Drag a card to another column to change its status.",
    "Choose Got it or press Esc to dismiss one tip. Turn tips off or restart them from your profile.",
  ],
  adminTitle: "Administrator setup",
  admin: [
    "A superadmin reviews people and assigns roles and rights under Organization.",
    "Under Ticket setup, prepare the ticket types, fields, and statuses your team needs.",
    "Create a space and configure team access. Grant the Configure space boards right to people who manage its shared boards.",
    "Add team instructions under How we work: choose a type, status, or field, enter Russian and English text, and optionally add a process document link.",
    "In Administration → Backups, set the schedule and retention and check the last successful backup. Choose Back up now to start one immediately. Maintenance is a separate item in the same menu.",
  ],
  boardTitle: "Create a board",
  board: [
    "Open Boards → New board and enter a name.",
    "Keep yourself as owner for a personal board, or choose a space. You need the relevant right to create a space board.",
    "Optionally add a TQL filter, such as team = Frogs, and group lanes by parent, feature team, stream, or assignee.",
    "Choose Save filter beside the templates and enter a name. Reuse it on another board, in Search or via Ctrl+K. Manage personal filters in Search.",
    "Select Create board. Open Configure → Zones to map statuses to columns or set a column’s work limit.",
    "Check that the team’s tickets are visible. Use chips to narrow the list and Link to the board to share the current view.",
  ],
  helpTitle: "Need help?",
  help: "Check that you can access the space and have the required rights. Ask your YourTask administrator about access and your YourSpace administrator about sign-in.",
} as const;

// Populate a fresh loopback-only YourTask development instance using the same API as the UI.
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3319");
if (origin.origin !== "http://127.0.0.1:3319" || origin.href !== origin.origin + "/") {
  throw new Error("Сценарий рассчитан на отдельный локальный стенд http://127.0.0.1:3319.");
}

const executablePath = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find(existsSync);
const browser = await chromium.launch({ executablePath });
try {
  const page = await browser.newPage({ baseURL: origin.origin, locale: "ru-RU" });
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("admin");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await page.getByLabel("Код / Code").fill("123456");
  await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  await page.getByRole("heading", { name: "Пространства" }).waitFor();

  const { csrfToken } = await (await page.request.get("/api/v1/me")).json();
  const api = async (method, path, data) => {
    const response = await page.request.fetch(path, { method, data, headers: { "x-yourtask-csrf": csrfToken } });
    if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  const make = (title, description, { type = "task", spaceId = "space-production", parent } = {}) =>
    api("POST", "/api/v1/tickets", { title, description, typeId: `type-${type}`, spaceId, parentKey: parent?.key });
  const linkParent = (child, parent) => api("POST", `/api/v1/tickets/${child.key}/parents`, { parentKey: parent.key });
  const card = (ticket) => `/tickets/${ticket.key}`;
  const tree = (ticket, space = "production") => `/spaces/${space}/tree?root=${ticket.key}`;
  const md = (label, path) => `[${label}](${path})`;

  const guide = await make("YT-09 · Иерархия и дерево", "Локальный маршрут демонстрации.");
  const chain = [];
  const levels = [
    ["Вертикальный срез", "Собрать один игровой эпизод для внутреннего плейтеста."],
    ["Арена в северной башне", "Подготовить арену и сценарий боя с мини-боссом."],
    ["Переключение персонажа в бою", "Игрок меняет активного героя без остановки боя."],
    ["Переход камеры при смене героя", "Камера держит обоих героев в кадре до завершения перехода."],
    ["Проверка перехода в прыжке", "Повторить смену героя в верхней точке прыжка."],
    ["Запись контрольного прогона", "Записать по одному прогону на клавиатуре и геймпаде."],
  ];
  for (const [index, [title, description]] of levels.entries()) {
    chain.push(await make(`Уровень ${index + 1} · ${title}`, description, { parent: chain.at(-1) }));
  }

  const goal = await make("Цель · Альфа", "Команда может завершить бой на арене от начала до конца.", { type: "goal" });
  const playtest = await make("Цель · Плейтест", "Наблюдатели видят, когда и почему игрок меняет героя.", {
    type: "goal",
  });
  const combat = await make("Эпик · Боевая система", "Подготовить основные боевые действия.", {
    type: "epic",
    parent: goal,
  });
  const hud = await make("Эпик · Интерфейс боя", "Сделать состояние героя заметным в бою.", {
    type: "epic",
    parent: playtest,
  });
  const shared = await make(
    "Смена активного героя",
    "После смены героя HUD обновляет портрет и шкалы в том же кадре.",
    {
      type: "story",
      parent: combat,
    },
  );
  await linkParent(shared, hud);

  const melee = await make(
    "Эпик · Ближний бой",
    "Выберите три стори в дереве и оберните их в новый тикет «Базовый набор приёмов».",
    { type: "epic" },
  );
  const stories = [];
  for (const [title, description] of [
    ["Удар", "Первый удар попадает по цели в пределах дистанции оружия."],
    ["Блок", "Удержание блока снижает входящий урон."],
    ["Уклон", "Перекат уводит героя из зоны удара."],
  ]) {
    stories.push(await make(title, description, { type: "story", parent: melee }));
  }

  const release = await make(
    "Релиз · Ветка из 50 тикетов",
    "Перенесите этот корень под «Кандидат в релиз». Все 49 потомков должны сохраниться.",
  );
  const target = await make("Кандидат в релиз", "Новый родитель ветки с проверками релизной сборки.", { type: "epic" });
  const branch = [release];
  const areas = ["Управление", "Камера", "Звук", "Интерфейс", "Сборка"];
  for (let index = 1; index < 50; index++) {
    const area = areas[(index - 1) % areas.length];
    branch.push(
      await make(
        `Релизная проверка ${index} · ${area}`,
        `Проверить «${area}» в новой сборке и записать результат в комментарии.`,
        {
          parent: branch[Math.floor((index - 1) / 3)],
        },
      ),
    );
  }

  const onboarding = await make(
    "Онбординг Веры · создать ребёнка",
    "Вера приступает к работе в Core. Создайте «Договор» в «Дирекции» кнопкой «+ ребёнок».",
    { spaceId: "space-core" },
  );
  const restricted = await make(
    "Онбординг Веры · проверка доступа",
    "Договор подготовлен. Откройте эту карточку как участник Core, чтобы проверить отображение связи.",
    { spaceId: "space-core" },
  );
  const contract = await make("Договор", "Демо-договор. Согласовать дату начала и отправить на подпись.", {
    spaceId: "space-direction",
    parent: restricted,
  });

  const guideDescription = [
    "Все карточки созданы в отдельной локальной базе. Вы можете менять названия, связи и структуру.",
    "",
    `1. ${md("Шесть уровней дерева", tree(chain[0]))}. Ветка от вертикального среза до записи контрольного прогона.`,
    `2. ${md("Смена активного героя", card(shared))}. Переименуйте стори и откройте ${md("дерево пространства", "/spaces/production/tree")}: один ключ под двумя эпиками.`,
    `3. ${md("Запрет цикла", card(chain[0]))}. В «Связях» укажите конечный узел **${chain.at(-1).key}** как родителя и нажмите «Связать».`,
    `4. ${md("Обернуть три стори", tree(melee))}. Выберите «Удар», «Блок» и «Уклон», затем создайте обёртку «Базовый набор приёмов». Изменение родителя проверьте во вкладке «Действия» у ${md("стори «Удар»", card(stories[0]))}.`,
    `5. ${md("Родитель выше корневого эпика", card(melee))}. Нажмите «+ родитель» и создайте цель «Играбельный билд».`,
    `6. ${md("Охват 2", card(shared))}. Два эпика ведут к разным целям: «Альфа» и «Плейтест».`,
    `7. ${md("Перенос 50 тикетов", "/spaces/production/tree")}. Выберите корень **${release.key}**, укажите «Перенести под» **${target.key}** и нажмите «Перенести». Состав ветки виден в ${md("её дереве", tree(release))}.`,
    `8. ${md("Быстрое создание из Core", card(onboarding))}. «+ ребёнок» → пространство «Дирекция» → название «Договор» → Enter. Сейчас открывается модальное окно.`,
    `9. ${md("Проверка доступа в карточке", card(restricted))} и ${md("в дереве Core", tree(restricted, "core"))}. Войдите в отдельном сеансе как ben, пароль yourspace. Должна остаться строка «Связанный тикет недоступен».`,
    `10. ${md("Появление связи после создания", card(onboarding))}. После шага 8 проверьте строку в «Связях» и откройте ${md("дерево онбординга", tree(onboarding, "core"))}.`,
  ].join("\n");
  const currentGuide = await api("GET", `/api/v1/tickets/${guide.key}`);
  await api("PATCH", `/api/v1/tickets/${guide.key}`, { version: currentGuide.version, description: guideDescription });
  const data = {
    guide: guide.key,
    chain: chain.map(({ key }) => key),
    shared: shared.key,
    melee: melee.key,
    branch: release.key,
    target: target.key,
    onboarding: onboarding.key,
    restricted: restricted.key,
    contract: contract.key,
  };
  console.log(JSON.stringify(data));
} finally {
  await browser.close();
}

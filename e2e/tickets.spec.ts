import { expect, test, type Page } from "@playwright/test";

/**
 * YT-05: админ открывает схему стори, показывает категории и статусы-буферы, добавляет обязательное поле на входе в To Do.
 * YT-06: ПМ создаёт стори по шаблону «Стори» → заполняет поля и чеклист → назначает двух исполнителей →
 * двигает статус → отменяет другую стори с причиной.
 */
async function signIn(page: Page, login: string, otp?: string) {
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill(login);
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  if (otp) {
    await page.getByLabel("Код / Code").fill(otp);
    await page.getByRole("button", { name: "Подтвердить / Verify" }).click();
  }
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.goto("/spaces");
  await expect(page.getByRole("heading", { name: "Пространства" })).toBeVisible();
}

test.use({ actionTimeout: 10_000 });

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
});

test("admin shows the story scheme and adds a required field on entry to To Do", async ({ page }) => {
  await signIn(page, "admin", "123456");
  await page.getByRole("navigation").getByRole("link", { name: "Типы тикетов", exact: true }).click();
  await page.locator(".ticket-types-list summary").filter({ hasText: "Стори" }).click();
  await page.getByRole("link", { name: "Открыть схему статусов" }).click();
  await expect(page.getByRole("heading", { name: "Схема статусов: Стори" })).toBeVisible();

  // Категории и буферы из R-5.1.
  const sequence = page.getByRole("list", { name: "Последовательность статусов" });
  await expect(sequence.getByRole("listitem")).toHaveCount(14);
  const card = page.locator(".scheme-status");
  const selectStatus = async (name: string) => {
    await sequence
      .getByRole("button")
      .filter({ has: page.getByText(name, { exact: true }) })
      .click();
  };
  await selectStatus("Backlog");
  await expect(card.getByLabel("Категория")).toHaveValue("queue");
  await selectStatus("Creation");
  await expect(card.getByLabel("Категория")).toHaveValue("in_progress");
  await expect(card.getByLabel("Ожидание (буфер)")).not.toBeChecked();
  await selectStatus("Done");
  await expect(card.getByLabel("Категория")).toHaveValue("done");
  await selectStatus("Discovery Done");
  await expect(card.getByLabel("Ожидание (буфер)")).toBeChecked();
  await selectStatus("Creation Done");
  await expect(card.getByLabel("Ожидание (буфер)")).toBeChecked();

  await selectStatus("To Do");
  await card.getByRole("button", { name: "Изменить" }).click();
  const toDo = card.getByRole("group", { name: "To Do: Обязательно на входе" });
  await expect(toDo.getByLabel("Размер", { exact: true })).toBeChecked();
  await toDo.getByLabel("Стрим").check();
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await page.reload();
  await selectStatus("To Do");
  await card.getByRole("button", { name: "Изменить" }).click();
  await expect(toDo.getByLabel("Стрим")).toBeChecked();

  await selectStatus("Done");
  await card.getByRole("button", { name: "Изменить" }).click();
  const normalDone = card.getByRole("group", { name: "Done: Обязательно на входе" });
  await normalDone.getByLabel("Описание", { exact: true }).check();
  const allowEmpty = card.getByRole("group", { name: "Можно оставить пустыми при закрытии без выполнения" });
  await expect(allowEmpty.getByLabel("Описание")).not.toBeChecked();
  await allowEmpty.getByLabel("Описание").check();
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await page.reload();
  await selectStatus("Done");
  await card.getByRole("button", { name: "Изменить" }).click();
  await expect(normalDone.getByLabel("Описание", { exact: true })).toBeChecked();
  await expect(allowEmpty.getByLabel("Описание")).toBeChecked();

  // Статус без категории не сохраняется.
  await page.getByRole("button", { name: "Добавить статус" }).click();
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(card.getByRole("alert")).toHaveText("Выберите категорию статуса.");
  await expect(card.getByLabel("Категория")).toHaveAttribute("aria-invalid", "true");
});

test("PM creates a story from the template, fills it, assigns two people, moves it, cancels another", async ({
  page,
  browser,
  baseURL,
}) => {
  await signIn(page, "anna");
  await page.getByRole("link", { name: /Тестовое пространство/ }).click();

  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();

  // Стори по шаблону «Стори».
  await page.getByRole("button", { name: "Создать тикет" }).click();
  await page.getByLabel("Название нового тикета").fill("Жаба прыгает через лужу");
  await page.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("option", { name: "Стори", exact: true }).click();
  await page.getByRole("combobox", { name: "Шаблон" }).click();
  await page.getByRole("option", { name: "Стори", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Создать тикет" }).click();
  await page.getByRole("link", { name: "Открыть тикет" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Жаба прыгает через лужу" })).toBeVisible();
  const key = (await page.locator(".ticket-header .ticket-key").textContent()) ?? "";
  expect(key).toMatch(/^TASK-\d+$/);
  await expect(page.getByRole("heading", { name: "Критерии приёмки" })).toBeVisible();

  // Чеклист: отмечаем пункт и добавляем свой.
  await page.getByRole("checkbox", { name: "Документы по ссылкам прочитаны" }).check();
  await expect(page.locator(".ticket-section__head").getByText("1 из 3", { exact: true })).toBeVisible();
  await page.getByLabel("Новый пункт").fill("Звук согласован");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  // Счётчик чеклиста (у стори он же и в полосе прогресса — YT-10).
  await expect(page.locator(".ticket-section__head").getByText("1 из 4")).toBeVisible();

  // Поля и два исполнителя.
  const property = (name: string) =>
    page
      .locator(".ticket-property")
      .filter({ has: page.locator(".ticket-property__label", { hasText: new RegExp(`^${name}$`) }) });
  const openProperty = async (name: string) => property(name).locator("summary").click();
  await openProperty("Исполнители");
  const assignees = property("Исполнители");
  for (const name of ["Анна Тестова", "Ben Tester"]) {
    await assignees.getByRole("searchbox").fill(name);
    await assignees.getByRole("option", { name }).click();
  }
  const save = async (label: string) => {
    await property(label).getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(property(label).locator("form")).toHaveCount(0);
  };
  await expect(assignees.getByRole("button", { name: "Сохранить", exact: true })).toBeVisible();
  if (process.env.REVIEW) await page.screenshot({ path: "output/video-review/save.png" });
  await save("Исполнители");
  await openProperty("Приоритет");
  await property("Приоритет").getByRole("button", { name: "высокий", exact: true }).click();
  await expect(property("Приоритет").locator("summary")).toContainText("высокий");
  await openProperty("Теги");
  await page.getByRole("textbox", { name: "Теги" }).fill("арт, анимация");
  await save("Теги");
  await openProperty("Размер");
  await page.getByLabel("Размер", { exact: true }).selectOption({ label: "M" });
  await expect(property("Размер").locator("summary")).toContainText("M");
  await openProperty("Оценка в днях");
  await page.getByLabel("Оценка в днях, дн.").fill("6");
  await save("Оценка в днях");
  await openProperty("Срок");
  await page.getByLabel("Срок", { exact: true }).fill("2026-12-20");
  await save("Срок");
  await openProperty("Начало");
  await page.getByLabel("Начало", { exact: true }).fill("2026-12-10");
  await save("Начало");
  await openProperty("Окончание");
  await page.getByLabel("Окончание", { exact: true }).fill("2026-12-01");
  await expect(page.getByText("Окончание раньше начала — проверьте даты.")).toBeVisible();
  await page.getByLabel("Окончание", { exact: true }).fill("2026-12-25");
  await save("Окончание");

  // После перезагрузки всё на месте.
  await page.reload();
  await expect(assignees.locator("summary")).toContainText("Анна Тестова");
  await expect(assignees.locator("summary")).toContainText("Ben Tester");
  await expect(property("Приоритет").locator("summary")).toContainText("высокий");
  await expect(property("Теги").locator("summary")).toContainText("арт, анимация");
  await openProperty("Оценка в днях");
  await expect(page.getByLabel("Оценка в днях, дн.")).toHaveValue("6");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("checkbox", { name: "Звук согласован" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Документы по ссылкам прочитаны" })).toBeChecked();

  // Проверяем создание родительской цели через панель связей.
  await page.locator("summary", { hasText: "Связи" }).click();
  await page.getByRole("button", { name: "+ родитель" }).click();
  const parent = page.getByRole("form", { name: /^Родительская карточка для .+/ });
  await parent.getByRole("combobox", { name: "Тип", exact: true }).click();
  await parent.getByRole("option", { name: "Цель", exact: true }).click();
  await parent.getByRole("textbox", { name: "Название", exact: true }).fill("Цель жабы");
  await parent.getByRole("textbox", { name: "Название", exact: true }).press("Enter");
  await expect(page.locator(".relation-list").getByText("Цель жабы")).toBeVisible();

  // Для Discovery нет обязательных полей, дополнительные правила To Do задаёт администратор.
  await page.locator(".ticket-status-control > summary", { hasText: "Backlog" }).click();
  await page.getByLabel("Перевести в").selectOption({ label: "Discovery" });
  await page.getByRole("button", { name: "Перевести" }).click();
  await expect(page.locator(".ticket-status-control > summary").getByText("Discovery", { exact: true })).toBeVisible();
  // To Do требует ещё и стрим (его добавил админ) — понятная ошибка.
  await page.getByLabel("Перевести в").selectOption({ label: "To Do" });
  await page.getByRole("button", { name: "Перевести" }).click();
  await expect(page.getByRole("alert")).toContainText("Что нужно для перехода в «To Do»");
  await expect(page.getByRole("alert")).toContainText("поле «Стрим»");

  // Другую стори отменяем с причиной.
  await page.locator(".back-link").click();
  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();
  await page.getByRole("button", { name: "Создать тикет" }).click();
  await page.getByLabel("Название нового тикета").fill("Лишняя стори");
  await page.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("option", { name: "Стори", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Создать тикет" }).click();
  await page.getByRole("link", { name: "Открыть тикет" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Лишняя стори" })).toBeVisible();
  const second = (await page.locator(".ticket-header .ticket-key").textContent()) ?? "";
  expect(Number(second.split("-")[1])).toBe(Number(key.split("-")[1]) + 2);
  await page.locator(".ticket-status-control > summary", { hasText: "Backlog" }).click();
  await expect(page.getByRole("button", { name: "Закрыть без выполнения", exact: true })).toHaveCount(0);
  // The PM keeps normal status rights. An additional role grants only the exception in this space.
  const admin = await browser.newPage({ baseURL: baseURL!, locale: "ru-RU" });
  try {
    await signIn(admin, "admin", "123456");
    const { user } = await (await page.request.get("/api/v1/me")).json();
    const { spaceId } = await (await page.request.get("/api/v1/tickets/" + second)).json();
    const { csrfToken } = await (await admin.request.get("/api/v1/me")).json();
    const headers = { "x-yourtask-csrf": csrfToken };
    const profile = await admin.request.post("/api/v1/access/profiles", {
      headers,
      data: {
        name: "Закрытие без выполнения",
        rights: { view: ["all"], close_without_completion: ["all"] },
      },
    });
    expect(profile.status(), await profile.text()).toBe(201);
    const grant = await admin.request.post("/api/v1/access/grants", {
      headers,
      data: {
        subject: { kind: "person", id: user.id },
        place: { spaceId, branchKey: null, fieldKey: null, fieldValue: null },
        profileId: (await profile.json()).id,
      },
    });
    expect(grant.status(), await grant.text()).toBe(201);
  } finally {
    await admin.close();
  }
  await page.reload();
  await page.locator(".ticket-status-control > summary", { hasText: "Backlog" }).click();
  await page.getByRole("button", { name: "Закрыть без выполнения", exact: true }).click();
  await page.getByLabel("Причина закрытия").fill("Дублирует жабу");
  await page.getByRole("button", { name: "Закрыть карточку", exact: true }).click();
  await expect(page.getByText("Закрыто без выполнения. Причина — Дублирует жабу")).toBeVisible();
  await expect(page.getByText("Исход: Отменено")).toBeVisible();

  // В архив и обратно — со статусом Done.
  await page.getByRole("button", { name: "В архив", exact: true }).click();
  await page.getByLabel("Причина архивации").selectOption("done");
  await page
    .locator("form")
    .filter({ has: page.getByLabel("Причина архивации") })
    .getByRole("button", { name: "В архив" })
    .click();
  await expect(page.getByText(/В архиве: выполнено/)).toBeVisible();
  await page.locator(".back-link").click();
  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();
  await expect(page.getByRole("link", { name: "Лишняя стори" })).toHaveCount(0);
  await page.getByLabel("Показать архив").check();
  await page.getByRole("link", { name: "Лишняя стори" }).click();
  await page.locator(".ticket-status-control > summary").click();
  await page.getByRole("button", { name: "Вернуть из архива" }).click();
  await expect(page.locator(".ticket-status-control > summary").getByText("Done", { exact: true })).toBeVisible();

  // Открытие кликом по свободной части карточки в списке.
  await page.locator(".back-link").click();
  await page
    .getByRole("navigation", { name: "Разделы пространства" })
    .getByRole("link", { name: "Тикеты", exact: true })
    .click();
  await page.locator(".ticket-card", { hasText: "Жаба прыгает через лужу" }).click({ position: { x: 400, y: 10 } });
  await expect(page.getByRole("heading", { level: 1, name: "Жаба прыгает через лужу" })).toBeVisible();
});

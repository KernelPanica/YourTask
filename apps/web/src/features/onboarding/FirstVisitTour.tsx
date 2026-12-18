import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Me } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useSpaces } from "../../api/hooks";
import { useBoards } from "../../api/boards";
import { useI18n } from "../../i18n";
import { showProductTour, type ProductTourStep } from "../../sdk/shell-ui.js";

import "./onboarding.css";

const replayEvent = "yourtask.onboarding.replay";
export const replayTour = () => window.dispatchEvent(new Event(replayEvent));

export function FirstVisitTour({ me }: { me: Me }) {
  const ru = useI18n().locale === "ru";
  const spaces = useSpaces(),
    boards = useBoards();
  const navigate = useNavigate(),
    location = useLocation();
  const [requested, request] = useState(false);
  const claim = useRef<{ userId: string; promise: Promise<{ show: boolean }>; consumed?: boolean } | null>(null);
  const hasLens = Boolean(me.lens);
  const userId = me.user.id;
  useEffect(() => {
    request(false);
    if (hasLens) return;
    if (claim.current?.userId !== userId)
      claim.current = { userId, promise: api<{ show: boolean }>("/api/v1/me/onboarding/visit", { method: "POST" }) };
    const pending = claim.current;
    let active = true;
    const replay = () => request(true);
    window.addEventListener(replayEvent, replay);
    void pending.promise
      .then(({ show }) => {
        if (!active || pending.consumed) return;
        pending.consumed = true;
        if (show) request(true);
      })
      .catch(() => {
        if (claim.current === pending) claim.current = null;
      });
    return () => {
      active = false;
      window.removeEventListener(replayEvent, replay);
    };
  }, [userId, hasLens]);

  // Keep the original route and the available controls stable through SPA navigation.
  const route = useRef({ navigate, location });
  route.current = { navigate, location };
  const ready = !spaces.isPending && !boards.isPending;
  useEffect(() => {
    if (!requested || hasLens || !ready) return;
    const initial = route.current.location;
    const go = (path: string) => {
      const here = route.current.location;
      if (here.pathname + here.search + here.hash !== path) void route.current.navigate(path, { replace: true });
    };
    const t = (r: string, e: string) => (ru ? r : e);
    const list = spaces.data?.items ?? [];

    const space = list.find((s) => s.rights?.includes("create")) ?? list[0];
    const board = boards.data?.items[0];
    const steps: ProductTourStep[] = [];
    function step(path: string, target: string, title: string, text: string) {
      steps.push({ target, title, text, prepare: () => go(path) });
    }
    step(
      "/",
      space ? `.space-grid a.space-card[href="/spaces/${encodeURIComponent(space.slug)}"]` : ".space-group-directory a",
      t("Добро пожаловать в YourTask", "Welcome to YourTask"),
      space
        ? t(
            "Это ваше пространство. Откройте его, чтобы увидеть доски и карточки команды.",
            "Open a space to see its boards and team tickets.",
          )
        : t(
            "Здесь можно найти команды. Когда вас добавят в пространство, оно появится на этой странице.",
            "Find teams here. Spaces appear on this page as you join them.",
          ),
    );
    if (space) {
      const base = "/spaces/" + encodeURIComponent(space.slug);
      step(
        base,
        '.space-overview__action[href*="tab=tickets"]',
        t("Карточки пространства", "Space tickets"),
        t(
          "Здесь собраны все доступные карточки пространства, даже если они не попали на доску.",
          "This opens all accessible tickets in the space, including those outside the board filter.",
        ),
      );
      const create = space.rights?.includes("create");
      step(
        base + "?tab=tickets",
        create ? '.tickets-panel__head button[aria-haspopup="dialog"]' : ".tickets-panel__sort select",
        create ? t("Создать карточку", "Create a ticket") : t("Порядок карточек", "Sort tickets"),
        create
          ? t(
              "Эта кнопка открывает форму. Выберите тип, укажите название и добавьте описание. Во время экскурсии ничего не создаётся.",
              "Open the form, choose a type, name the ticket and add a description. This tour creates nothing.",
            )
          : t(
              "Выберите, в каком порядке показать карточки. Нажмите на название, чтобы прочитать описание и комментарии.",
              "Choose the ticket order. Open a title to read its description and comments.",
            ),
      );
      if (create) {
        let opened = false;
        steps.push({
          title: t("Тип карточки", "Ticket type"),
          text: t(
            "Здесь выбирают задачу, баг или другой тип. От типа зависят поля формы и доступные статусы.",
            "Choose a task, bug or another type here. The type determines the available fields and statuses.",
          ),
          prepare: () => go(base + "?tab=tickets"),
          target: () => {
            const form = document.querySelector(".ui-dialog .ticket-create-form");
            if (!opened && !form) {
              const trigger = document.querySelector<HTMLButtonElement>(
                '.tickets-panel__head button[aria-haspopup="dialog"]',
              );
              if (trigger) {
                opened = true;
                trigger.click();
              }
            }
            return form?.querySelector(".ticket-type-select");
          },
          cleanup: () => {
            if (opened)
              document
                .querySelector<HTMLButtonElement>(".ui-dialog:has(.ticket-create-form) .ui-dialog__header button")
                ?.click();
            opened = false;
          },
        });
      }
    }
    step(
      "/boards",
      board ? `.boards-list a[href="/boards/${encodeURIComponent(board.id)}"]` : ".board-settings__form input",
      t("Ваши доски", "Your boards"),
      board
        ? t(
            "Нажмите на название доски, чтобы открыть её колонки. Общие доски сгруппированы по пространствам.",
            "Select a board to view its columns. Shared boards are grouped by space.",
          )
        : t(
            "Дайте личной доске название и задайте фильтр, чтобы собрать нужные карточки.",
            "Name your personal board and set a filter to select tickets.",
          ),
    );
    if (board)
      step(
        "/boards/" + encodeURIComponent(board.id),
        ".board-heading__actions button[data-tour-view], #board-lanes",
        t("Вид доски", "Board view"),
        t(
          "Колонки показывают этапы работы. В настройках вида можно сгруппировать карточки по исполнителям или командам.",
          "Columns show stages of work. Use the view controls to group tickets by assignee or team.",
        ),
      );
    const search = "/search?q=assignee%20%3D%20me%28%29";
    step(
      search,
      ".query-editor__modes button:last-of-type",
      t("Мои задачи", "My tickets"),
      t(
        "Мы открыли поиск с условием assignee = me(). Здесь можно переключаться между конструктором и текстом TQL.",
        "The search now uses assignee = me(). Switch between visual conditions and TQL text here.",
      ),
    );
    step(
      search,
      ".search-save input:not([type=checkbox])",
      t("Сохранить фильтр", "Save a filter"),
      t(
        "Назовите запрос, например «Мои задачи». После сохранения его можно выбрать из списка над конструктором.",
        "Name the query, for example “My tickets”. Saved filters appear above the query builder.",
      ),
    );
    step(
      "/people/" + encodeURIComponent(userId),
      '[data-testid="onboarding-replay-tour"]',
      t("Повторить экскурсию", "Replay the tour"),
      t(
        "В вашем профиле эта кнопка запускает показ заново. После завершения вернёмся туда, откуда начали.",
        "Use this button in your profile to start again. Finishing returns you to the page where you started.",
      ),
    );
    return showProductTour({
      language: ru ? "ru" : "en",
      steps,
      onFinish(outcome) {
        request(false);
        go(initial.pathname + initial.search + initial.hash);
        void api<void>("/api/v1/me/onboarding/outcome", { method: "PUT", body: JSON.stringify({ outcome }) }).catch(
          () => undefined,
        );
      },
    });
  }, [requested, ready, hasLens, userId]);
  return null;
}

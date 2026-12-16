import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Me } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useSpaces } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { Button, Dialog } from "../../components/ui";
import { canAdministerTask } from "../directory/shared";
import "./onboarding.css";

const replayEvent = "yourtask.onboarding.replay";
export const replayTour = () => window.dispatchEvent(new Event(replayEvent));
type Step = { title: string; text: string; path?: string; action?: string };
export function FirstVisitTour({ me }: { me: Me }) {
  const ru = useI18n().locale === "ru";
  const spaces = useSpaces();
  const navigate = useNavigate();
  const [step, setStep] = useState<number | null>(null);
  const claim = useRef<{ userId: string; promise: Promise<{ show: boolean }>; consumed?: boolean } | null>(null);
  const admin = canAdministerTask(me);
  const canCreate = admin || spaces.data?.items.some((space) => space.rights?.includes("create"));
  const canConfigure = admin || spaces.data?.items.some((space) => space.rights?.includes("configure"));
  const steps: Step[] = ru
    ? [
        {
          title: "Добро пожаловать в YourTask",
          text: "За несколько шагов познакомимся с пространствами, карточками, досками и поиском. Тур можно пропустить и повторить в своём профиле.",
        },
        {
          title: "Найдите своё пространство",
          text: "В левом меню откройте пространство команды. Здесь собраны её доски, карточки и дерево работ. Ваши права определяют доступные данные и действия.",
          action: "Открыть пространства",
          path: "/",
        },
        {
          title: "Доска — ход работы",
          text: "На доске колонки объединяют статусы, а дорожки группируют карточки. Нажмите ключ карточки, чтобы открыть её. Перенос между колонками меняет статус, если позволяют схема и права. Быстрые фильтры и «Уточнить» помогают найти нужное.",
          action: "Открыть список досок",
          path: "/boards",
        },
        {
          title: "Карточка и связи",
          text: `${canCreate ? "Создайте карточку в пространстве или колонке доски. Тип определяет поля, а шаблон заполняет исходное описание. " : "Откройте карточку по её ключу. Создание и редактирование доступны при наличии прав. "}В карточке меняйте описание и статус, добавляйте комментарии. Связи с родителем и детьми формируют дерево работ. История сохраняет изменения.`,
        },
        {
          title: "TQL: запросы и сохранённые шаблоны",
          text: "В «Поиске» выберите пример TQL, настройте условия и нажмите «Найти». Запрос assignee = me() найдёт назначенные вам карточки. Задайте имя и сохраните фильтр как шаблон для повторного поиска. Личные и общие фильтры доступны рядом с редактором. Для публикации общего нужны права в пространстве.",
          action: "Перейти к поиску TQL",
          path: "/search",
        },
        {
          title: canConfigure ? "Настройте процесс команды" : "Подсказки о процессе команды",
          text: canConfigure
            ? "Вам доступна настройка процесса в своих пространствах. Типы задают поля и статусы карточки, а шаблоны помогают повторять стандартные задачи. В «Подсказках по процессу» добавьте правила для коллег рядом с нужными элементами."
            : "Рядом с типами, статусами и полями могут появляться пояснения команды и ссылки на регламенты. Они помогают понять, когда менять статус и что заполнять. Если действие недоступно, проверьте свои права с администратором пространства.",
          ...(canConfigure ? { action: "Открыть подсказки по процессу", path: "/process-hints" } : {}),
        },
        {
          title: "Всё готово для работы",
          text: "Начните с доски или сохранённого фильтра. Подсказки «Как это работает?» помогут на месте. Повторить тур и включить подсказки заново можно в своём профиле.",
          action: "Открыть мой профиль",
          path: `/people/${me.user.id}`,
        },
      ]
    : [
        {
          title: "Welcome to YourTask",
          text: "A short introduction to navigation, tickets, boards and search. Skip whenever you like and replay from your profile. The automatic introduction is shown on your account's first application visit across devices.",
        },
        {
          title: "Find your space",
          text: "The left menu opens spaces, boards, search and people. A space provides overview, boards, tickets and tree tabs. Your permissions determine available data and actions.",
          action: "Open spaces",
          path: "/",
        },
        {
          title: "Boards show progress",
          text: "Columns show zones grouping statuses; lanes group tickets. Click a ticket key to open its card. Moving cards changes status when workflow and permissions allow it. Quick filters and Refine narrow the board.",
          action: "Open boards",
          path: "/boards",
        },
        {
          title: "Tickets and relationships",
          text: `${canCreate ? "Create a ticket in a space or board column. Choose a type and an available template to fill the initial description and fields. " : "Open an accessible ticket by its key. Creating and editing require the corresponding permissions. "}A ticket contains description, fields, status, relationships, comments and history. Parents and children form the work tree; repeated rows represent the same ticket.`,
        },
        {
          title: "TQL and saved query templates",
          text: "Open Search. Start with an example in the TQL editor, adjust conditions and run Find. For example, assignee = me() finds tickets assigned to you. Verify results, then name and save the filter to reuse the query. Select personal or shared saved filters next to the editor to apply them. Sharing requires permission in the selected space.",
          action: "Open TQL search",
          path: "/search",
        },
        {
          title: canConfigure ? "Configure your team's process" : "Your team's process guidance",
          text: canConfigure
            ? "You can configure the process in your permitted spaces. Types define fields and workflows; ticket templates help repeat standard work. Process guidance explains types, statuses and fields beside the corresponding control."
            : "Types, statuses and fields may have team guidance and links to regulations. These explain when to change status and what to fill in. Ask your space administrator about unavailable actions.",
          ...(canConfigure ? { action: "Open process guidance", path: "/process-hints" } : {}),
        },
        {
          title: "Ready to work",
          text: "Start from an available board or saved TQL filter. How does this work? help remains beside each feature. Your profile lets you restore tips and replay this tour. Signing out or changing devices does not repeat it automatically.",
          action: "Open my profile",
          path: `/people/${me.user.id}`,
        },
      ];
  const hasLens = Boolean(me.lens);
  useEffect(() => {
    setStep(null);
    if (hasLens) return;
    if (claim.current?.userId !== me.user.id)
      claim.current = {
        userId: me.user.id,
        promise: api<{ show: boolean }>("/api/v1/me/onboarding/visit", { method: "POST" }),
      };
    const pendingClaim = claim.current;
    let active = true;
    void pendingClaim.promise
      .then(({ show }) => {
        if (!active || pendingClaim.consumed) return;
        pendingClaim.consumed = true;
        if (show) setStep(0);
      })
      .catch(() => {
        if (claim.current?.userId === me.user.id) claim.current = null;
      });
    return () => {
      active = false;
    };
  }, [me.user.id, hasLens]);
  useEffect(() => {
    const replay = () => {
      setStep(0);
    };
    window.addEventListener(replayEvent, replay);
    return () => window.removeEventListener(replayEvent, replay);
  }, []);
  function finish(outcome: "skipped" | "completed") {
    // The visit is already persisted. Closing must work even when saving the outcome fails.
    setStep(null);
    void api<void>("/api/v1/me/onboarding/outcome", {
      method: "PUT",
      body: JSON.stringify({ outcome }),
    }).catch(() => undefined);
  }
  const current = step === null ? null : steps[step];
  return (
    <Dialog
      open={current !== null}
      onClose={() => void finish("skipped")}
      title={current?.title ?? ""}
      className="first-visit-tour"
    >
      {current && step !== null ? (
        <>
          <p className="ui-field__hint" aria-live="polite">
            {ru ? "Шаг" : "Step"} {step + 1} {ru ? "из" : "of"} {steps.length}
          </p>
          <p className="first-visit-tour__copy">{current.text}</p>
          {current.path ? (
            <Button
              variant="secondary"
              onClick={() => {
                finish("skipped");
                navigate(current.path!);
              }}
            >
              {current.action}
            </Button>
          ) : null}
          <div className="first-visit-tour__actions">
            <Button variant="ghost" onClick={() => void finish("skipped")}>
              {ru ? "Пропустить тур" : "Skip tour"}
            </Button>
            <Button variant="secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>
              {ru ? "Назад" : "Back"}
            </Button>
            <Button onClick={() => (step === steps.length - 1 ? void finish("completed") : setStep(step + 1))}>
              {step === steps.length - 1 ? (ru ? "Завершить" : "Finish") : ru ? "Далее" : "Next"}
            </Button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

import { useTicketKeyExample } from "../../api/ticket-key";
import { replayTour } from "./FirstVisitTour";
import { Disclosure, Banner, Button as BannerButton } from "@yourworkspace/ui";
import "@yourworkspace/ui/styles.css";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useMe } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { Button } from "../../components/ui";
import "./onboarding.css";

type HintId = "board" | "ticket" | "filters" | "tree" | "create";
type Preferences = { disabled: boolean; dismissed: HintId[] };
const empty: Preferences = { disabled: false, dismissed: [] };
const unavailable = new Set<string>();
const memory = new Map<string, Preferences>();
const eventName = "yourtask.onboarding.changed";
const keyFor = (userId: string) => `yourtask.onboarding.v1.${encodeURIComponent(userId)}`;
const ids: HintId[] = ["board", "ticket", "filters", "tree", "create"];

function read(userId: string): Preferences {
  const key = keyFor(userId);
  if (unavailable.has(key)) return memory.get(key) ?? empty;
  try {
    const raw = localStorage.getItem(key);
    const cached = memory.get(key);
    // Keep a stable snapshot for useSyncExternalStore, including when storage is unavailable.
    if (raw === JSON.stringify(cached)) return cached ?? empty;
    const value = raw ? JSON.parse(raw) : null;
    const next: Preferences = {
      disabled: value?.disabled === true,
      dismissed: Array.isArray(value?.dismissed) ? ids.filter((id) => value.dismissed.includes(id)) : [],
    };
    if (JSON.stringify(next) === JSON.stringify(cached)) return cached ?? empty;
    memory.set(key, next);
    return next;
  } catch {
    return memory.get(key) ?? empty;
  }
}

function write(userId: string, preferences: Preferences) {
  const key = keyFor(userId);
  memory.set(key, preferences);
  try {
    localStorage.setItem(key, JSON.stringify(preferences));
  } catch {
    unavailable.add(key);
    // The setting remains effective for this session if browser storage is blocked.
  }
  window.dispatchEvent(new Event(eventName));
}
function subscribe(callback: () => void) {
  window.addEventListener(eventName, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(eventName, callback);
    window.removeEventListener("storage", callback);
  };
}
function usePreferences() {
  const me = useMe();
  const userId = me.data?.user.id;
  const preferences = useSyncExternalStore(
    subscribe,
    () => (userId ? read(userId) : empty),
    () => empty,
  );
  return { userId, preferences };
}

const copy = {
  ru: {
    label: "Подсказка по инструменту",
    dismiss: "Понятно",
    disable: "Выключить подсказки",
    settings: "Подсказки по инструменту",
    enabled: "Показывать подсказки при знакомстве с функциями",
    restore: "Показать подсказки заново",
    local: "Настройка для вашего аккаунта в этом браузере. Esc закрывает текущую подсказку.",
    board:
      "Колонки показывают зоны — группы статусов. Например, зона «Производство» объединяет разработку и тестирование. Карточка на доске представляет тикет. Его ключ, например {key}, — постоянный идентификатор и ссылка на карточку тикета. Дорожки группируют карточки, а быстрые фильтры и поле «Уточнить» сужают выборку. Детализация меняет число видимых уровней зон. Перенос карточки меняет статус, если это разрешено схемой и вашими правами.",
    ticket:
      "Редактируемые поля и действия находятся в карточке. Сменить статус можно в блоке статуса, добавить родителя или ребёнка — в связях. Изменения доступны в пределах ваших прав; история и комментарии — ниже.",
    filters:
      "Составьте запрос в редакторе или начните с готового примера и нажмите «Найти». После поиска задайте имя фильтра и сохраните его. Личные и общие фильтры открываются справа. Для общего фильтра нужны права в выбранном пространстве.",
    tree: "Стрелки раскрывают ветки, «+» добавляет ребёнка. Перетаскивание меняет порядок или родителя. Для работы без перетаскивания выберите тикеты флажками и укажите нового родителя в панели выбора. Повторная строка — тот же тикет, а не копия.",
    create:
      "Тип определяет поля и схему статусов тикета. Если у типа есть шаблоны, выберите подходящий: он заполнит исходное описание и поля. Проверьте название перед созданием.",
    boardEmptyCreate:
      "Нажмите «Создать» в нужной колонке, чтобы добавить тикет. Если он не появился, проверьте базовый фильтр доски и уточнение.",
    boardEmptyRead: "Проверьте уточнение и включённые фильтры. Для поиска других доступных тикетов откройте поиск.",
    openSearch: "Открыть поиск",
    example: "Пример из вашей выборки:",
    treeStart: "Открыть тикеты пространства",
    treeTicket: "Открыть карточку",
    treeEmpty:
      "Здесь появится иерархия связанных тикетов. Начните с тикета пространства и добавьте ему ребёнка в блоке связей.",
  },
  en: {
    label: "Tool tip",
    dismiss: "Got it",
    disable: "Turn off tips",
    settings: "Tool tips",
    enabled: "Show tips when discovering features",
    restore: "Show tips again",
    local: "Saved for your account in this browser. Esc dismisses the current tip.",
    board:
      "Columns show zones, which group statuses. For example, a Production zone can include development and testing. Each board card represents a ticket. Its key, such as {key}, is a permanent identifier and a link to the ticket. Lanes group cards, while quick filters and the Refine field narrow the results. Detail controls how many zone levels are visible. Moving a card changes its status when the workflow and your permissions allow it.",
    ticket:
      "Editable fields and actions are on this ticket. Change status in the status section; add a parent or child in relations. Your permissions determine available changes. History and comments are below.",
    filters:
      "Build a query in the editor or start with a preset, then run the search. Name and save the filter after searching. Open personal and shared filters on the right. Sharing requires permission in the selected space.",
    tree: "Arrows expand branches; + adds a child. Drag a ticket to reorder it or change its parent. Without dragging, select tickets with checkboxes and enter a new parent in the selection toolbar. Repeated rows represent the same ticket, not a copy.",
    create:
      "The type determines the ticket fields and workflow. If the type has templates, choose one to fill its initial description and fields. Check the title before creating the ticket.",
    boardEmptyCreate:
      "Choose Create in the column you need to add a ticket. If it does not appear, check the board base filter and refinement.",
    boardEmptyRead: "Check the refinement and enabled filters. Open search to find other tickets available to you.",
    openSearch: "Open search",
    example: "Example from your results:",
    treeStart: "Open space tickets",
    treeTicket: "Open ticket",
    treeEmpty:
      "The hierarchy of linked tickets will appear here. Start with a space ticket and add a child in its relations section.",
  },
};
export function useOnboardingCopy() {
  const example = useTicketKeyExample(42);
  const text = copy[useI18n().locale];
  return { ...text, board: text.board.replace("{key}", example) };
}

/** Inline guidance stays beside real controls and never captures keyboard focus. */
export function MechanicHint({ id, example, compact = false }: { compact?: boolean; id: HintId; example?: ReactNode }) {
  const { userId, preferences } = usePreferences();
  const text = useOnboardingCopy();
  const { locale } = useI18n();
  const visible = Boolean(userId) && !preferences.disabled && !preferences.dismissed.includes(id);
  const dismiss = () => {
    if (userId) write(userId, { ...read(userId), dismissed: [...new Set([...read(userId).dismissed, id])] });
  };
  useEffect(() => {
    if (!visible) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (compact) {
        const help = document.querySelector<HTMLDetailsElement>(`details[open]:has([data-testid="onboarding-${id}"])`);
        if (help && !document.querySelector("dialog[open]")) {
          help.open = false;
          help.querySelector("summary")?.focus();
        }
        return;
      }
      if (document.querySelector('[role="dialog"], dialog[open]')) return;
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, select, [contenteditable="true"], [role="combobox"]')
      )
        return;
      dismiss();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [visible, userId, id, compact]);
  if (!visible) return null;
  const banner = (
    <Banner
      tone="tip"
      color="#8655DD"
      className="mechanic-hint"
      data-testid={`onboarding-${id}`}
      title={text.label}
      description={
        <>
          {text[id]}
          {example ? (
            <p>
              {text.example} {example}
            </p>
          ) : null}
        </>
      }
      actions={
        <>
          <BannerButton data-testid={`onboarding-${id}-dismiss`} onClick={dismiss} variant="secondary">
            {text.dismiss}
          </BannerButton>
          <BannerButton
            data-testid="onboarding-disable"
            onClick={() => userId && write(userId, { ...read(userId), disabled: true })}
            variant="ghost"
          >
            {text.disable}
          </BannerButton>
        </>
      }
    />
  );
  return compact ? (
    <Disclosure className="board-help" label={locale === "ru" ? "Как это работает?" : "How does this work?"}>
      {banner}
    </Disclosure>
  ) : (
    banner
  );
}

export function OnboardingSettings() {
  const { userId, preferences } = usePreferences();
  const text = useOnboardingCopy();
  const { locale } = useI18n();
  if (!userId) return null;
  return (
    <section aria-label={text.settings} className="onboarding-settings" data-testid="onboarding-settings">
      <h2>{text.settings}</h2>
      <Button data-testid="onboarding-replay-tour" onClick={replayTour} variant="secondary">
        {locale === "ru" ? "Повторить знакомство с YourTask" : "Replay the YourTask introduction"}
      </Button>
      <label className="checkbox-inline">
        <input
          checked={!preferences.disabled}
          data-testid="onboarding-enabled"
          onChange={(event) => write(userId, { ...read(userId), disabled: !event.target.checked })}
          type="checkbox"
        />
        {text.enabled}
      </label>
      <p className="ui-field__hint">{text.local}</p>
      <Button data-testid="onboarding-reset" onClick={() => write(userId, empty)} variant="secondary">
        {text.restore}
      </Button>
    </section>
  );
}

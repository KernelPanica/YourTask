import type { PackageSelection } from "./package-selection";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
export function PackageSelectionBar({
  selection,
  pageKeys,
  total,
  queryAvailable = true,
}: {
  selection: PackageSelection;
  pageKeys: string[];
  total?: number | undefined;
  queryAvailable?: boolean;
}) {
  const { locale } = useI18n(),
    ru = locale === "ru";
  const page = [...new Set(pageKeys)],
    selectedPage = page.filter(selection.selected).length;
  const willOverflow = !selection.all && new Set([...selection.keys, ...page]).size > selection.maximum;
  const exclusionOverflow = selection.all && new Set([...selection.excluded, ...page]).size > selection.maximum;
  const atLimit = selection.all
    ? selection.excluded.length >= selection.maximum
    : selection.keys.length >= selection.maximum;
  return (
    <section className="form-stack" aria-label={ru ? "Выбор пакета" : "Package selection"}>
      <p role="status">
        {selection.all
          ? ru
            ? `Все полные результаты текущего фильтра, исключений: ${selection.excluded.length}.`
            : `All full results of the current filter, exclusions: ${selection.excluded.length}.`
          : ru
            ? `Выбрано явно: ${selection.keys.length}. На текущей странице: ${selectedPage} из ${page.length}.`
            : `Explicitly selected: ${selection.keys.length}. On this page: ${selectedPage} of ${page.length}.`}{" "}
        {total !== undefined ? (ru ? `Всего результатов: ${total}.` : `Total results: ${total}.`) : ""}{" "}
        {ru
          ? `Предел пакета: ${selection.maximum}; недоступные и превышающие предел записи не отсекаются автоматически.`
          : `Package limit: ${selection.maximum}; inaccessible or over-limit objects are not silently omitted.`}
      </p>
      <div className="page-actions">
        <Button variant="secondary" disabled={!page.length || willOverflow} onClick={() => selection.selectPage(page)}>
          {ru ? "Добавить текущую страницу" : "Add this page"}
        </Button>
        <Button
          variant="secondary"
          disabled={!selectedPage || exclusionOverflow}
          onClick={() => selection.deselectPage(page)}
        >
          {ru ? "Снять текущую страницу" : "Remove this page"}
        </Button>
        {queryAvailable ? (
          <Button variant="secondary" onClick={selection.allMatching}>
            {ru ? "Все результаты фильтра (после проверки предела)" : "All filter results (subject to limit review)"}
          </Button>
        ) : null}
        <Button variant="ghost" onClick={selection.clear}>
          {ru ? "Очистить выбор" : "Clear selection"}
        </Button>
      </div>
      {willOverflow ? (
        <p role="status">
          {ru
            ? "Эта страница не помещается в пакет. Сузьте выбор или снимите выбранные карточки; частичного добавления нет."
            : "This page does not fit the package. Narrow the selection or remove tickets; no partial page is added."}
        </p>
      ) : null}
      {exclusionOverflow || atLimit ? (
        <p role="status">
          {ru
            ? "Достигнут предел выбора или исключений. Сузьте фильтр либо снимите ранее выбранные записи; частичного действия нет."
            : "The selection or exclusion limit is reached. Refine the filter or remove earlier choices; no partial action is performed."}
        </p>
      ) : null}
      {selection.excluded.length ? (
        <p>
          {ru ? "Исключены ключи" : "Excluded keys"}: {selection.excluded.join(", ")}
        </p>
      ) : null}
    </section>
  );
}

import { useBoards } from "../../api/boards";
import { useMe } from "../../api/hooks";
import { Select } from "../../components/ui";
import { useI18n } from "../../i18n";
import { useNavigationPreferences } from "./preferences";
export function NavigationSettings() {
  const me = useMe(),
    boards = useBoards(),
    { locale } = useI18n(),
    ru = locale === "ru";
  const [prefs, update] = useNavigationPreferences(me.data?.user.id ?? "anonymous");
  return (
    <div className="form-stack" aria-label={ru ? "Личная навигация" : "Personal navigation"}>
      <Select
        label={ru ? "После входа" : "After sign-in"}
        value={prefs.start}
        onChange={(event) => update({ start: event.target.value as typeof prefs.start })}
      >
        <option value="last">{ru ? "Последняя доступная доска" : "Last available board"}</option>
        <option value="mine">{ru ? "Мои задачи" : "My tasks"}</option>
        <option value="board">{ru ? "Выбранная доска" : "Chosen board"}</option>
      </Select>
      {prefs.start === "board" && (
        <Select
          label={ru ? "Стартовая доска" : "Start board"}
          value={prefs.startBoard}
          onChange={(event) => update({ startBoard: event.target.value })}
        >
          <option value="">{ru ? "Выберите доступную доску" : "Choose an available board"}</option>
          {boards.data?.items.map((board) => (
            <option key={board.id} value={board.id}>
              {board.name}
            </option>
          ))}
        </Select>
      )}
      <p className="ui-field__hint">
        {ru
          ? "Избранное, порядок и скрытие меняют только вашу навигацию в этом браузере. Права и состав досок сохраняются."
          : "Favorites, order and hiding affect only your navigation in this browser. Board contents and permissions stay the same."}
      </p>
    </div>
  );
}

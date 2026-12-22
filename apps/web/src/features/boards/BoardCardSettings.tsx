import { Button, Checkbox, Select } from "@yourworkspace/ui";
import { useI18n } from "../../i18n";
import { CARD_FIELDS, type BoardPersonal, type CardColor } from "./board-personal";

const labels = {
  numbers: ["Номера", "Numbers"],
  type: ["Тип", "Type"],
  streams: ["Потоки", "Streams"],
  team: ["Команда", "Team"],
  tags: ["Теги", "Tags"],
  parents: ["Родители и дочерние задачи", "Parents and children"],
  links: ["Связи между карточками", "Ticket links"],
  status: ["Статус", "Status"],
  assignees: ["Исполнители", "Assignees"],
  due: ["Срок", "Due date"],
  priority: ["Приоритет", "Priority"],
  progress: ["Прогресс", "Progress"],
} as const;
export function BoardCardSettings({
  value,
  onChange,
}: {
  value: BoardPersonal;
  onChange(patch: Partial<BoardPersonal>): void;
}) {
  const { locale } = useI18n();
  const ru = locale === "ru";
  return (
    <div className="board-card-settings">
      <p>
        {ru
          ? "Вид карточек сохраняется только для вас на этом устройстве."
          : "This board’s card layout is saved only for you on this device."}
      </p>
      <fieldset className="board-card-settings__fields">
        <legend>{ru ? "Поля карточки" : "Card fields"}</legend>
        <div className="board-card-settings__options">
          {CARD_FIELDS.map((field) => (
            <Checkbox
              key={field}
              label={labels[field][ru ? 0 : 1]}
              checked={(value.cardFields ?? CARD_FIELDS).includes(field)}
              onChange={(event) => {
                const fields = value.cardFields ?? [...CARD_FIELDS];
                onChange({
                  cardFields: event.target.checked ? [...fields, field] : fields.filter((item) => item !== field),
                });
              }}
            />
          ))}
        </div>
      </fieldset>
      <Select
        label={ru ? "Цвет карточки по" : "Card color by"}
        value={value.cardColor}
        onChange={(event) => onChange({ cardColor: event.target.value as CardColor })}
      >
        {(
          [
            ["none", "Без цвета", "None"],
            ["type", "Тип", "Type"],
            ["priority", "Приоритет", "Priority"],
            ["status", "Статус", "Status"],
            ["team", "Команда", "Team"],
          ] as const
        ).map(([id, russian, english]) => (
          <option key={id} value={id}>
            {ru ? russian : english}
          </option>
        ))}
      </Select>
      <Button variant="ghost" onClick={() => onChange({ cardFields: null, cardColor: "none" })}>
        {ru ? "Вернуть стандартный вид" : "Restore default display"}
      </Button>
    </div>
  );
}

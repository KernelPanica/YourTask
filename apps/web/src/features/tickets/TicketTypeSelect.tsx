import { OptionPicker } from "@yourworkspace/ui";
import "./ticket-type-select.css";
import type { TicketType } from "@yourtask/contracts";
import { TypeMark } from "../setup/shared";

type TypeOption = Pick<TicketType, "id" | "name" | "color" | "icon" | "iconColor">;

/** Product adapter supplies type marks; keyboard and list semantics belong to the SDK. */
export function TicketTypeSelect({
  label,
  types,
  value,
  onChange,
}: {
  label: string;
  types: readonly TypeOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="ticket-type-select">
      <OptionPicker
        label={label}
        value={value}
        onChange={onChange}
        options={types.map((type) => ({
          value: type.id,
          label: type.name,
          icon: <TypeMark icon={type.icon} color={type.color} iconColor={type.iconColor ?? null} size={13} />,
        }))}
      />
    </div>
  );
}

import { useId } from "react";
import { useTags } from "../../api/tags";
import { Button, Input } from "../../components/ui";
import { useI18n } from "../../i18n";

export function TagsInput({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { t } = useI18n();
  const suggestionsId = useId();
  const parts = value.split(",");
  const current = parts.at(-1)?.trim() ?? "";
  const tags = useTags(current, Boolean(current));
  const chosen = new Set(parts.slice(0, -1).map((tag) => tag.trim().toLocaleLowerCase("ru")));
  const suggestions = current
    ? (tags.data?.items.filter((tag) => !chosen.has(tag.toLocaleLowerCase("ru"))).slice(0, 8) ?? [])
    : [];
  return (
    <div className="form-stack">
      <Input
        aria-controls={suggestions.length ? suggestionsId : undefined}
        hint={t("ticket.tagsHint")}
        label={t("ticket.tags")}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {suggestions.length ? (
        <div aria-label={t("tags.suggestions")} className="button-row" id={suggestionsId}>
          {suggestions.map((tag) => (
            <Button
              key={tag}
              type="button"
              variant="secondary"
              onClick={() => {
                onChange(
                  [
                    ...parts
                      .slice(0, -1)
                      .map((part) => part.trim())
                      .filter(Boolean),
                    tag,
                    "",
                  ].join(", "),
                );
              }}
            >
              {tag}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

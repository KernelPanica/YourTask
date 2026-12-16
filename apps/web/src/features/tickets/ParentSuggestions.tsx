import { useEffect, useState } from "react";
import {
  PARENT_SUGGESTIONS_DEADLINE_MS,
  type ParentSuggestion,
  type ParentSuggestionInput,
  type ParentSuggestionsResponse,
} from "@yourtask/contracts";
import { api } from "../../api/client";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";
import "./parent-suggestions.css";

/** Suggestions never hold up creation. Context identity also guards transports that ignore abort. */
export function useParentSuggestions(input: ParentSuggestionInput, enabled = true) {
  const identity = JSON.stringify([input, enabled]);
  const context = JSON.stringify([input.spaceId, input.typeId, input.templateId]);
  const [result, setResult] = useState<{
    identity: string;
    items: ParentSuggestion[];
    similar?: NonNullable<ParentSuggestionsResponse["similar"]>;
    loading: boolean;
  }>();
  const [selection, setSelection] = useState<{ context: string; item: ParentSuggestion }>();
  const selected = selection?.context === context ? selection.item : undefined;
  useEffect(() => {
    setSelection(undefined);
  }, [context]);
  useEffect(() => {
    if (!enabled || selected || !input.spaceId || !input.typeId || !input.title.trim()) return;
    const controller = new AbortController();
    let active = true;
    const started = Date.now();
    setResult({ identity, items: [], loading: true });
    const deadline = setTimeout(() => {
      active = false;
      controller.abort();
      setResult({ identity, items: [], loading: false });
    }, PARENT_SUGGESTIONS_DEADLINE_MS);
    // A short debounce prevents a request on each keystroke; it is included in the hard deadline.
    const debounce = setTimeout(() => {
      void api<ParentSuggestionsResponse>("/api/v1/tickets/parent-suggestions", {
        method: "POST",
        body: JSON.stringify(input),
        signal: controller.signal,
      })
        .then((response) => {
          if (!active) return;
          const items = Date.now() - started < PARENT_SUGGESTIONS_DEADLINE_MS ? response.items.slice(0, 3) : [];
          setResult({
            identity,
            items,
            similar: Date.now() - started < PARENT_SUGGESTIONS_DEADLINE_MS ? (response.similar ?? []) : [],
            loading: false,
          });
        })
        .catch(() => {
          if (active) setResult({ identity, items: [], loading: false });
        })
        .finally(() => {
          if (active) clearTimeout(deadline);
        });
    }, 250);
    return () => {
      active = false;
      controller.abort();
      clearTimeout(deadline);
      clearTimeout(debounce);
    };
    // The serialized request is the complete context, independent of object reference churn.
  }, [identity, selected]);
  const current = enabled && result?.identity === identity ? result : undefined;
  return {
    similar: current?.similar ?? [],
    items: selected ? [selected] : (current?.items ?? []),
    loading: !selected && (current?.loading ?? false),
    parentKey: selected?.key ?? "",
    select: (item?: ParentSuggestion) => setSelection(item ? { context, item } : undefined),
  };
}

export function ParentSuggestions({ suggestions }: { suggestions: ReturnType<typeof useParentSuggestions> }) {
  const { t, locale } = useI18n();
  const related = suggestions.similar.length ? (
    <details open className="parent-suggestions">
      <summary>
        {locale === "ru" ? "Похожие карточки" : "Similar issues"} ({suggestions.similar.length})
      </summary>
      <ul>
        {suggestions.similar.map((item) => (
          <li key={item.key}>
            <a href={"/tickets/" + encodeURIComponent(item.key)} target="_blank" rel="noopener noreferrer">
              <strong>{item.key}</strong> {item.title} ↗
            </a>
          </li>
        ))}
      </ul>
    </details>
  ) : null;
  if (!suggestions.loading && !suggestions.items.length) return related;
  return (
    <>
      {related}
      <section className="parent-suggestions" aria-label={t("parentSuggestions.title")}>
        <p className="parent-suggestions__heading">{t("parentSuggestions.title")}</p>
        <p className="ui-field__hint" role="status">
          {t(suggestions.loading ? "parentSuggestions.loading" : "parentSuggestions.hint")}
        </p>
        {suggestions.items.length ? (
          <ul>
            {suggestions.items.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  className="parent-suggestions__choice"
                  aria-pressed={suggestions.parentKey === item.key}
                  onClick={() => suggestions.select(item)}
                >
                  <span>
                    <strong>{item.key}</strong> {item.title}
                    {suggestions.parentKey === item.key ? ` · ${t("parentSuggestions.selected")}` : ""}
                  </span>
                  <span className="ui-field__hint">
                    {item.reasons.map((reason) => t(`parentSuggestions.${reason}`)).join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {suggestions.parentKey ? (
          <Button type="button" variant="secondary" onClick={() => suggestions.select()}>
            {t("parentSuggestions.clear")}
          </Button>
        ) : null}
      </section>
    </>
  );
}

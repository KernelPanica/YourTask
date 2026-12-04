import { useProcessHints, type ProcessTarget } from "../../api/process-hints";
import { useI18n } from "../../i18n";
import "./process-hints.css";

/** Admin-maintained team process is deliberately independent of personal mechanic hints. */
export function ProcessHints({ targets }: { targets: ProcessTarget[] }) {
  const { locale } = useI18n();
  const hints = useProcessHints();
  const items =
    hints.data?.items.filter((hint) =>
      targets.some((target) => target.kind === hint.kind && target.targetId === hint.targetId),
    ) ?? [];
  if (!items.length) return null;
  return (
    <details className="process-hints" data-testid="process-hints">
      <summary>{locale === "ru" ? "Как у нас" : "How we work"}</summary>
      {items.map((hint) => (
        <div className="process-hints__item" key={`${hint.kind}:${hint.targetId}`}>
          <strong>{hint.name}</strong>
          <p>{locale === "ru" ? hint.textRu || hint.textEn : hint.textEn || hint.textRu}</p>
          {hint.regulationUrl ? (
            <a href={hint.regulationUrl} rel="noopener noreferrer" target="_blank">
              {locale === "ru" ? "Регламент в YourWiki" : "Process document in YourWiki"}
            </a>
          ) : null}
        </div>
      ))}
    </details>
  );
}

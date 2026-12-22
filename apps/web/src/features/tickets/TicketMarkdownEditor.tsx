import { MarkdownEditor } from "@yourworkspace/markdown-editor";
import "@yourworkspace/markdown-editor/styles.css";
import { usePeople } from "../../api/hooks";
import { useI18n } from "../../i18n";
import { MarkdownPreview, type MarkdownMentions } from "../setup/shared";

export interface MentionExtra {
  search: string;
  label: string;
  hint: string;
  insert: string;
}

interface Props {
  value: string;
  onChange(value: string): void;
  label: string;
  scopeKey: string;
  extra?: MentionExtra[];
  hint?: string;
  onFiles?: ((files: File[]) => Promise<string[]>) | undefined;
  mentions?: MarkdownMentions;
  readOnly?: boolean;
  split?: boolean;
  baseline?: string;
  compact?: boolean;
}

export function TicketMarkdownEditor({
  value,
  onChange,
  label,
  scopeKey,
  extra = [],
  hint,
  onFiles,
  mentions,
  readOnly = false,
  split = false,
  baseline,
  compact = false,
}: Props) {
  const { locale } = useI18n();
  const people = usePeople();
  return (
    <div className="ticket-markdown-field" data-session-draft={readOnly ? undefined : ""}>
      <span className="ui-field__label">{label}</span>
      <MarkdownEditor
        source={value}
        compact={compact}
        {...(baseline !== undefined ? { baseline } : {})}
        scopeKey={scopeKey}
        language={locale === "ru" ? "ru" : "en"}
        ariaLabel={label}
        initialTab={split ? "split" : "write"}
        readOnly={readOnly}
        onChange={onChange}
        renderPreview={(source) => <MarkdownPreview source={source} {...(mentions ? { mentions } : {})} />}
        adapters={{
          ...(onFiles && { uploadFiles: async (files: File[]) => (await onFiles(files)).join("\n") }),
          suggest: async (kind, query) => {
            const term = query.toLocaleLowerCase();
            const matchingPeople =
              kind === "user"
                ? (people.data?.items ?? [])
                    .flatMap((person) => {
                      const login = person.catalog?.username;
                      if (!login || !(login + " " + person.name).toLocaleLowerCase().includes(term)) return [];
                      return [{ label: "@" + login, detail: person.name, insert: "@" + login + " " }];
                    })
                    .slice(0, 6)
                : [];
            const related = extra.filter((item) => item.search.toLocaleLowerCase().includes(term)).slice(0, 6);
            return [
              ...matchingPeople,
              ...related.map((item) => ({
                label: item.label,
                detail: item.hint,
                insert: item.insert + " ",
              })),
            ];
          },
        }}
      />
      {hint && <span className="ui-field__hint">{hint}</span>}
    </div>
  );
}

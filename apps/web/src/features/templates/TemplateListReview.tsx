import { useEffect, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError } from "../../api/client";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";

type TemplateVersion = { id: string; name: string; version: number };
type List<T> = { items: T[] };
type Review<T> = {
  scope: string;
  selected: T | null;
  conflict: boolean;
  refreshing: boolean;
  refreshFailed: boolean;
  refreshed: boolean;
  removed: boolean;
};
const initial = <T,>(scope: string): Review<T> => ({
  scope,
  selected: null,
  conflict: false,
  refreshing: false,
  refreshFailed: false,
  refreshed: false,
  removed: false,
});
export const isTemplateConflict = (error: unknown) =>
  error instanceof ApiError && (error.code === "version_conflict" || error.code === "not_found");

/** Pin the version the user selected. A changed cache never silently authorizes a newer write. */
export function useTemplateListReview<T extends TemplateVersion>({
  scope,
  queryKey,
  items,
  refetch,
  onRefreshed,
}: {
  scope: string;
  queryKey: QueryKey;
  items: T[] | undefined;
  refetch: () => Promise<{ data: List<T> | undefined; isError: boolean }>;
  onRefreshed: () => void;
}) {
  const client = useQueryClient();
  const [stored, setStored] = useState<Review<T>>(() => initial(scope));
  const state = stored.scope === scope ? stored : initial<T>(scope);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const pending = useRef<{ scope: string; token: symbol } | null>(null);
  const selected = state.selected;
  const current = items?.find((item) => item.id === selected?.id);
  const stale = Boolean(selected && items && (!current || current.version !== selected.version));
  const conflicted = state.conflict || stale;
  useEffect(() => {
    if (!stale || !selected) return;
    setStored((old) =>
      old.scope === scope && old.selected?.id === selected.id && old.selected.version === selected.version
        ? { ...old, conflict: true, refreshed: false }
        : old,
    );
  }, [scope, stale, selected]);

  const conflict = (error: unknown) => {
    if (currentScope.current !== scope) return;
    if (isTemplateConflict(error))
      setStored((old) => ({ ...(old.scope === scope ? old : initial<T>(scope)), conflict: true, refreshed: false }));
  };
  const select = (id: string) => {
    if (currentScope.current !== scope || conflicted || pending.current?.scope === scope) return;
    // Pin what was rendered for this choice; a cache update can precede React's next commit.
    const item = items?.find((item) => item.id === id);
    setStored({ ...initial<T>(scope), selected: item ? { ...item } : null });
  };
  const guard = (): T | null => {
    if (currentScope.current !== scope || conflicted || pending.current?.scope === scope || !selected) return null;
    // Read the cache at click time as well, before React necessarily commits a background update.
    const latest = client.getQueryData<List<T>>(queryKey)?.items.find((item) => item.id === selected.id);
    if (!latest || latest.version !== selected.version) {
      setStored((old) => ({ ...(old.scope === scope ? old : initial<T>(scope)), conflict: true, refreshed: false }));
      return null;
    }
    return selected;
  };
  const clear = () => {
    if (currentScope.current === scope) setStored(initial<T>(scope));
  };
  const refresh = async () => {
    if (pending.current?.scope === scope) return;
    const token = Symbol();
    pending.current = { scope, token };
    setStored((old) => ({
      ...(old.scope === scope ? old : initial<T>(scope)),
      refreshing: true,
      refreshFailed: false,
      refreshed: false,
    }));
    try {
      const result = await refetch();
      if (currentScope.current !== scope) return;
      if (result.isError || !result.data) throw new Error("Template list refresh failed");
      const latest = result.data.items.find((item) => item.id === selected?.id);
      setStored({
        ...initial<T>(scope),
        selected: latest ? { ...latest } : null,
        removed: Boolean(selected && !latest),
        refreshed: true,
      });
      onRefreshed();
    } catch {
      if (currentScope.current === scope)
        setStored((old) => ({
          ...(old.scope === scope ? old : initial<T>(scope)),
          refreshing: false,
          refreshFailed: true,
        }));
    } finally {
      if (pending.current?.token === token) pending.current = null;
    }
  };
  return { ...state, conflicted, select, guard, conflict, clear, refresh };
}

export function TemplateListRecovery({
  review,
  listError,
  disabled,
}: {
  review: {
    conflicted: boolean;
    refreshing: boolean;
    refreshFailed: boolean;
    refreshed: boolean;
    removed: boolean;
    selected: TemplateVersion | null;
    refresh(): Promise<void>;
  };
  listError: boolean;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="form-stack">
      {review.selected ? (
        <p className="ui-field__hint">{t("templates.selectedVersion", { version: review.selected.version })}</p>
      ) : null}
      {review.conflicted ? <p role="alert">{t("templates.versionConflict")}</p> : null}
      {review.refreshFailed || listError ? <p role="alert">{t("templates.listRefreshFailed")}</p> : null}
      {review.refreshed ? (
        <p role="status">{t(review.removed ? "templates.selectedRemoved" : "templates.listRefreshed")}</p>
      ) : null}
      <Button
        type="button"
        variant="secondary"
        disabled={disabled}
        loading={review.refreshing}
        onClick={() => void review.refresh()}
      >
        {t("templates.refreshList")}
      </Button>
    </div>
  );
}

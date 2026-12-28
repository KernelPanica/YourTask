import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SpaceLifecycleInventory } from "@yourtask/contracts";
import { api } from "../../api/client";
import { useI18n } from "../../i18n";
import { Button, Card } from "../../components/ui";
import { SpaceLifecyclePanel } from "./SpaceLifecyclePanel";
export function DeletedSpaces() {
  const { locale } = useI18n(),
    ru = locale === "ru",
    [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["spaces-deleted"],
    queryFn: () => api<{ items: SpaceLifecycleInventory[] }>("/api/v1/spaces-deleted"),
    enabled: open,
  });
  return (
    <section className="space-lifecycle">
      <Button variant="secondary" loading={query.isFetching} onClick={() => setOpen(!open)}>
        {ru ? "Удалённые пространства и восстановление" : "Deleted spaces and recovery"}
      </Button>
      {open ? (
        <div className="form-stack">
          {query.data?.items.length === 0 ? (
            <p>
              {ru
                ? "Нет удалённых пространств, доступных для восстановления."
                : "No deleted spaces are available for recovery."}
            </p>
          ) : null}
          {query.data?.items.map((item) => (
            <Card key={item.space.id}>
              <h2>{item.space.name}</h2>
              <SpaceLifecyclePanel spaceId={item.space.id} restoring />
            </Card>
          ))}
        </div>
      ) : null}
    </section>
  );
}

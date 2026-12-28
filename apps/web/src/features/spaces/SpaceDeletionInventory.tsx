import { ConsolidationActions } from "../consolidation/ConsolidationActions";
import { Card } from "../../components/ui";
import { useI18n } from "../../i18n";
import { SpaceLifecyclePanel } from "./SpaceLifecyclePanel";
export function SpaceDeletionInventory({ spaceId }: { spaceId: string }) {
  const { locale } = useI18n(),
    ru = locale === "ru";
  return (
    <Card>
      <h2>{ru ? "Консолидация и зависимости пространства" : "Space consolidation and dependencies"}</h2>
      <p>
        {ru
          ? "Сначала перенесите или объедините карточки через общий предпросмотр. Затем проверьте остаток и отдельно решите судьбу настроек перед удалением пустого пространства."
          : "First transfer or merge issues using the shared preview. Then inspect remaining work and explicitly retain dependencies before separately deleting the empty space."}
      </p>
      <ConsolidationActions keys={[]} sourceSpaceIds={[spaceId]} />
      <SpaceLifecyclePanel spaceId={spaceId} />
    </Card>
  );
}

import { useEffect, useState, type ReactNode } from "react";
import { Drawer } from "@yourworkspace/ui";

export function useCompactBoard() {
  const [compact, setCompact] = useState(() => window.matchMedia?.("(max-width: 48rem)").matches ?? false);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 48rem)");
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact;
}

type DrawerProps = { title: string; closeLabel: string; onClose(): void; children: ReactNode };

/** Native modal semantics contain keyboard focus and the SDK restores the opener. */
export function BoardDrawer({ title, closeLabel, onClose, children }: DrawerProps) {
  return (
    <Drawer open className="board-drawer" title={title} closeLabel={closeLabel} onClose={onClose}>
      {children}
    </Drawer>
  );
}

export function BoardViewTools({ compact, open, ...props }: DrawerProps & { compact: boolean; open: boolean }) {
  if (!compact) return <div className="board-view-tools">{props.children}</div>;
  return open ? <BoardDrawer {...props} /> : null;
}

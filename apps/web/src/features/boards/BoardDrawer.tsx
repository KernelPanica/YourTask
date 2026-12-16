import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Drawer } from "@yourworkspace/ui";

export function useCompactBoard(container: RefObject<HTMLElement | null>) {
  const [compact, setCompact] = useState(() => window.matchMedia?.("(max-width: 48rem)").matches ?? false);
  useEffect(() => {
    const element = container.current;
    // Measure the board itself: the navigation can leave desktop viewports with
    // less room than a tablet. Ignore zero widths in hidden/unmeasured layouts.
    const measure = (width: number) => {
      if (width > 0) setCompact(width < 64 * parseFloat(getComputedStyle(document.documentElement).fontSize || "16"));
    };
    if (element && typeof ResizeObserver !== "undefined") {
      measure(element.getBoundingClientRect().width);
      const observer = new ResizeObserver(([entry]) => {
        if (entry) measure(entry.contentRect.width);
      });
      observer.observe(element);
      return () => observer.disconnect();
    }
    const media = window.matchMedia?.("(max-width: 48rem)");
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [container]);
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

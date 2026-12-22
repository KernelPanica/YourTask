import { useEffect, useState, type ReactNode } from "react";
import { StudioIcon } from "../../components/StudioIcon";
import { Drawer } from "@yourworkspace/ui";
import { Button } from "../../components/ui";
import { useI18n } from "../../i18n";

export function PersonPanel({ children, title, onClose }: { children: ReactNode; title: string; onClose: () => void }) {
  const { locale } = useI18n();
  const [wide, setWide] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1200px)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(min-width: 1200px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  if (!wide)
    return (
      <Drawer
        open
        title={title}
        closeLabel={locale === "ru" ? "Закрыть" : "Close"}
        onClose={onClose}
        className="access-grant-dialog role-person-drawer"
      >
        {children}
      </Drawer>
    );
  return (
    <aside className="role-person-pane" aria-label={title}>
      <header>
        <div className="role-pane-identity">
          <span className="role-avatar" aria-hidden="true">
            {title
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part[0])
              .join("")}
          </span>
          <h2>{title}</h2>
        </div>
        <Button variant="ghost" aria-label={locale === "ru" ? "Закрыть" : "Close"} onClick={onClose}>
          <StudioIcon name="X" size={18} />
        </Button>
      </header>
      {children}
    </aside>
  );
}

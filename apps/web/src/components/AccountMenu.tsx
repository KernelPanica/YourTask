import { BookOpen } from "@phosphor-icons/react";
import { avatarInitials } from "@yourworkspace/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import type { User } from "@yourtask/contracts";
import { useLogout } from "../api/hooks";
import { useI18n } from "../i18n";
import { useErrorText } from "../features/directory/shared";
import { bindShellMenu, renderAvatar, renderProfileMenu } from "@yourworkspace/shell-ui";
import "@yourworkspace/shell-ui/styles.css";
import "./account-menu.css";

export function AccountMenu({ user, onOpen }: { user: User; onOpen(): void }) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const logout = useLogout();
  const errorText = useErrorText();
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const [guideHost, setGuideHost] = useState<Element | null>(null);
  const [errorHost, setErrorHost] = useState<Element | null>(null);
  const markup = useMemo(
    () =>
      renderProfileMenu({
        id,
        label: t("shell.account", { name: user.name }),
        menuLabel: t("shell.accountMenu"),
        name: user.name,
        ...(user.email ? { subtitle: user.email } : {}),
        avatarHtml: renderAvatar({ name: user.name, initials: avatarInitials(user.name, "words-codepoints", "") }),
        items: [
          { label: t("shell.profile"), href: `/people/${user.id}`, icon: "profile" },
          { label: t("shell.guide"), href: "/help" },
          { label: t("shell.signOut"), action: "logout", icon: "logout" },
        ],
        extraHtml: "<div data-task-account-error></div>",
      }),
    [id, t, user.id, user.name, user.email],
  );

  useEffect(() => {
    const details = host.current?.querySelector<HTMLDetailsElement>("details");
    setGuideHost(host.current?.querySelector('.shell-profile-item[href="/help"]') ?? null);
    setErrorHost(host.current?.querySelector("[data-task-account-error]") ?? null);
    if (!details) return;
    const opened = () => {
      if (details.open) onOpen();
    };
    details.addEventListener("toggle", opened);
    const unbind = bindShellMenu(details, { hover: true });
    return () => {
      unbind();
      details.removeEventListener("toggle", opened);
    };
  }, [markup, onOpen]);

  useEffect(() => {
    const details = host.current?.querySelector<HTMLDetailsElement>("details");
    if (details) details.open = false;
    for (const link of host.current?.querySelectorAll<HTMLAnchorElement>(".shell-profile-item[href]") ?? []) {
      if (link.getAttribute("href") === location.pathname) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }, [location.key, location.pathname, markup]);

  useEffect(() => {
    const button = host.current?.querySelector<HTMLButtonElement>('[data-shell-action="logout"]');
    if (button) {
      button.disabled = logout.isPending;
      button.setAttribute("aria-disabled", String(logout.isPending));
    }
  }, [logout.isPending, markup]);

  return (
    <div
      className="task-account"
      ref={host}
      onClick={(event) => {
        const target = event.target as Element;
        if (target.closest('[data-shell-action="logout"]')) {
          if (!logout.isPending) logout.mutate(undefined, { onSuccess: () => navigate("/login", { replace: true }) });
          return;
        }
        const link = target.closest<HTMLAnchorElement>("a[href]");
        if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const details = host.current?.querySelector<HTMLDetailsElement>("details");
        if (details) {
          details.open = false;
          details.querySelector<HTMLElement>("summary")?.focus();
        }
        navigate(link.getAttribute("href")!);
      }}
    >
      <div dangerouslySetInnerHTML={{ __html: markup }} />
      {guideHost ? createPortal(<BookOpen aria-hidden="true" size={18} style={{ order: -1 }} />, guideHost) : null}
      {errorHost && logout.isError ? createPortal(<p role="alert">{errorText(logout.error)}</p>, errorHost) : null}
    </div>
  );
}

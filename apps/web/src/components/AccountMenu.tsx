import { avatarInitials } from '@yourworkspace/core';
import { BookOpen, CaretDown, SignOut, User as UserIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import type { User } from "@yourtask/contracts";
import { useLogout } from "../api/hooks";
import { useI18n } from "../i18n";
import { useErrorText } from "../features/directory/shared";
import "./account-menu.css";

export function AccountMenu({ user, onOpen }: { user: User; onOpen(): void }) {
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const logout = useLogout();
  const errorText = useErrorText();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const initials = avatarInitials(user.name, 'words-codepoints', '');

  useEffect(() => setOpen(false), [location.key]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [open]);

  return (
    <div
      className="task-account"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label={t("shell.account", { name: user.name })}
        className="task-account__trigger"
        ref={trigger}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
        type="button"
      >
        <span aria-hidden="true" className="task-account__avatar">
          {initials || <UserIcon size={16} />}
        </span>
        <span className="task-account__name">{user.name}</span>
        <CaretDown aria-hidden="true" size={14} />
      </button>
      <div aria-label={t("shell.accountMenu")} className="task-account__panel" hidden={!open} id={panelId} role="group">
        <div className="task-account__identity">
          <strong>{user.name}</strong>
          {user.email ? <span>{user.email}</span> : null}
        </div>
        <NavLink
          to={`/people/${user.id}`}
          onClick={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <UserIcon aria-hidden="true" size={18} />
          {t("shell.profile")}
        </NavLink>
        <NavLink
          to="/help"
          onClick={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          <BookOpen aria-hidden="true" size={18} />
          {t("shell.guide")}
        </NavLink>
        <button
          aria-disabled={logout.isPending}
          onClick={() => {
            if (!logout.isPending) {
              logout.mutate(undefined, { onSuccess: () => navigate("/login", { replace: true }) });
            }
          }}
          type="button"
        >
          <SignOut aria-hidden="true" size={18} />
          {t("shell.signOut")}
        </button>
        {logout.isError ? <p role="alert">{errorText(logout.error)}</p> : null}
      </div>
    </div>
  );
}

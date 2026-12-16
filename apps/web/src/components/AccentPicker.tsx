import { useEffect, useRef } from "react";
import { mountAccentPicker } from "@yourworkspace/tokens/accent";
import { useI18n } from "../i18n";

export function AccentPicker() {
  const { locale } = useI18n();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (host.current) return mountAccentPicker(host.current, "yourtask", locale);
  }, [locale]);

  return <div ref={host} />;
}

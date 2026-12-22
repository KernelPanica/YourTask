import { ProviderLoginPage } from "@yourworkspace/ui";
import { isTaskLoginScreen } from "@yourtask/contracts";
import { safeLoginReturn } from "@yourworkspace/client/return-path";
import { useSearchParams } from "react-router-dom";
import { api, isErrorCode } from "../../api/client";
import { AppBar } from "../../components/AppBar";
import { useI18n } from "../../i18n";

async function loadProvider(signal: AbortSignal): Promise<"yourspace" | "external"> {
  const config = await api<{ provider: string }>("/api/v1/auth/config", { signal });
  if (config.provider === "yourspace" || config.provider === "external") return config.provider;
  throw new Error("Sign-in provider is unavailable");
}

export function LoginPage() {
  const { t, locale, setLocale } = useI18n();
  const [params] = useSearchParams();
  const error = params.get("error");
  const returnTo = safeLoginReturn(params.get("returnTo"), isTaskLoginScreen);
  const query = new URLSearchParams();
  if (returnTo !== "/") query.set("returnTo", returnTo);
  const errorCode =
    error === "account_deactivated"
      ? "unlinked"
      : error === "login_expired"
        ? "invalid"
        : error === "identity_provider_error"
          ? "unavailable"
          : error;

  return (
    <div className="with-appbar">
      <ProviderLoginPage
        product="YourTask"
        mainId="main-content"
        locale={locale}
        onLocaleChange={setLocale}
        navigation={<AppBar />}
        loadProvider={loadProvider}
        loginHref={`/api/v1/auth/login${query.size ? `?${query}` : ""}`}
        errorCode={errorCode}
        fallbackError={t(error && isErrorCode(error) ? `error.${error}` : "error.login_failed")}
        hint={t("login.registrationHint")}
      />
    </div>
  );
}

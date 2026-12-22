import "@yourworkspace/client/session-heartbeat.css";
import "@yourworkspace/tokens/styles.css";
import "@yourworkspace/ui/styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installClientErrorReporting } from "./api/client";
import { initializeTheme } from "./appearance/theme";
import { restoreAccent } from "@yourworkspace/tokens/accent";
import { AppRouter } from "./app/router";
import { I18nProvider } from "./i18n";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/motion.css";
import "./styles/scrollbars.css";
import "./styles/workspace-layout.css";
import "./styles/studio.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

initializeTheme();
restoreAccent("yourtask");
installClientErrorReporting();

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false }, mutations: { retry: false } },
});

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <AppRouter />
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>,
);

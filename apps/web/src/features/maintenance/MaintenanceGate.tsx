import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { maintenanceEvent, maintenanceKey, useMaintenanceStatus } from "../../api/maintenance";
import { ErrorState, Loading } from "../../app/states";
import { maintenanceMessage } from "@yourworkspace/client/maintenance";
import "./maintenance.css";

const LoginPage = lazy(() => import("../auth/LoginPage").then((m) => ({ default: m.LoginPage })));

const BackupSettingsPage = lazy(() =>
  import("../backup/BackupSettingsPage").then((m) => ({ default: m.BackupSettingsPage })),
);

/** Replace mounted product routes, including cached tickets, as soon as maintenance is detected. */
export function MaintenanceGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const location = useLocation();
  const status = useMaintenanceStatus();
  const [detected, setDetected] = useState(false);
  const active = detected || Boolean(status.data?.enabled);
  const previous = useRef(false);
  const admin = status.data?.canManage === true;

  useEffect(() => {
    const detect = () => {
      setDetected(true);
      void client.invalidateQueries({ queryKey: maintenanceKey });
    };
    window.addEventListener(maintenanceEvent, detect);
    return () => window.removeEventListener(maintenanceEvent, detect);
  }, [client]);
  useEffect(() => {
    if (status.isSuccess) setDetected(status.data.enabled);
  }, [status.dataUpdatedAt, status.isSuccess, status.data?.enabled]);
  useLayoutEffect(() => {
    if (active && !previous.current) {
      const product = (query: { queryKey: readonly unknown[] }) =>
        !["maintenance", "me", "admin-backup"].includes(String(query.queryKey[0]));
      void client.cancelQueries({ predicate: product });
      client.removeQueries({ predicate: product });
    }
    if (!active && previous.current) void client.invalidateQueries({ queryKey: ["me"] });
    previous.current = active;
  }, [active, client]);

  if (active)
    return admin ? (
      <main className="maintenance-recovery">
        <p role="status">{maintenanceMessage}</p>
        <Suspense fallback={<Loading />}>
          <BackupSettingsPage recovery />
        </Suspense>
      </main>
    ) : location.pathname === "/login" ? (
      <>
        <p role="status">{maintenanceMessage}</p>
        <Suspense fallback={<Loading />}>
          <LoginPage />
        </Suspense>
      </>
    ) : (
      <main className="maintenance-page">
        <h1 role="status">{maintenanceMessage}</h1>
      </main>
    );
  if (status.isPending) return <Loading />;
  if (status.isError && !status.data) return <ErrorState error={status.error} onRetry={() => void status.refetch()} />;
  return children;
}

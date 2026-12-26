import { createWorkspaceClient, decodeApiError } from "@yourworkspace/client";
import { CSRF_HEADER, ERROR_CODES, type ErrorCode, type Problem } from "@yourtask/contracts";

/** Ошибка API в едином формате (docs/adr/0004): интерфейс показывает текст по `code`. */
export class ApiError extends Error {
  override name = "ApiError";
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode | "network",
    public readonly problem?: Problem,
  ) {
    super(problem?.detail ?? problem?.title ?? code);
  }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

let csrfToken: string | null = null;
let sessionExpired = false;
const http = createWorkspaceClient({ csrf: () => csrfToken, csrfHeader: CSRF_HEADER });
export function setSessionExpired(expired: boolean) {
  sessionExpired = expired;
}
export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (sessionExpired) throw new ApiError(401, "unauthenticated");
  let response: Response;
  try {
    response = await http.request(path, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network");
  }
  if (sessionExpired) throw new ApiError(401, "unauthenticated");
  // An individual integration can return 401 while the Task login is still valid.
  // Only the session heartbeat can end the editor session.
  if (!response.ok) {
    let problem: Problem | undefined;
    try {
      problem = (await response.json()) as Problem;
    } catch {
      problem = undefined;
    }
    if (
      response.status === 503 &&
      (response.headers.get("X-YourTask-Maintenance") === "true" ||
        (problem?.code as string | undefined) === "maintenance")
    )
      window.dispatchEvent(new Event("yourtask:maintenance"));
    const decoded = decodeApiError(response.status, problem);
    throw new ApiError(response.status, isErrorCode(decoded.code) ? decoded.code : "internal_error", problem);
  }
  if (response.status === 204) return undefined as T;
  const data = (await response.json()) as T;
  if (sessionExpired) throw new ApiError(401, "unauthenticated");
  return data;
}

/** Ошибки интерфейса уходят в журнал сервера (docs/adr/0007). */
export function reportClientError(message: string, stack?: string) {
  const body = JSON.stringify({
    message: message.slice(0, 2000),
    stack: stack?.slice(0, 8000),
    url: location.pathname,
    client: "web",
  });
  try {
    if (navigator.sendBeacon?.("/api/v1/client-errors", new Blob([body], { type: "application/json" }))) return;
  } catch {
    // ниже — запасной путь
  }
  void http
    .request("/api/v1/client-errors", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      keepalive: true,
    })
    .catch(() => undefined);
}

export function installClientErrorReporting() {
  window.addEventListener("error", (event) =>
    reportClientError(event.message, (event.error as Error | undefined)?.stack),
  );
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as unknown;
    if (reason instanceof ApiError) return; // ошибки API уже записаны сервером
    reportClientError(
      reason instanceof Error ? reason.message : String(reason),
      reason instanceof Error ? reason.stack : undefined,
    );
  });
}

import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";
import type { Me } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { FirstVisitTour, replayTour } from "../features/onboarding/FirstVisitTour";
const request = vi.hoisted(() => vi.fn());
vi.mock("../api/client", () => ({ api: request }));
vi.mock("../api/hooks", () => ({ useSpaces: () => ({ data: { items: [] } }), useMe: () => ({}) }));
const me = { user: { id: "tour-user", role: "member" }, session: { mfa: false }, lens: null } as Me;
function Tour({ viewer = me }: { viewer?: Me }) {
  return (
    <StrictMode>
      <MemoryRouter>
        <I18nProvider locale="ru">
          <FirstVisitTour me={viewer} />
        </I18nProvider>
      </MemoryRouter>
    </StrictMode>
  );
}
beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({ show: true });
});
test("claims once under StrictMode, supports back, next, TQL guidance and completion", async () => {
  render(<Tour />);
  expect(await screen.findByRole("dialog", { name: "Добро пожаловать в YourTask" })).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(screen.getByRole("dialog", { name: "Найдите своё пространство" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Назад" }));
  expect(screen.getByRole("dialog", { name: "Добро пожаловать в YourTask" })).toBeVisible();
  for (let index = 0; index < 4; index++) fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(screen.getByText(/assignee = me\(\)/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(screen.getByRole("dialog", { name: "Подсказки о процессе команды" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Открыть подсказки по процессу" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  fireEvent.click(screen.getByRole("button", { name: "Завершить" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith(
    "/api/v1/me/onboarding/outcome",
    expect.objectContaining({ body: JSON.stringify({ outcome: "completed" }) }),
  );
});
test("returning users can replay and close even if outcome storage fails", async () => {
  request.mockResolvedValueOnce({ show: false });
  render(<Tour />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent(window, new Event("yourtask.onboarding.replay"));
  expect(await screen.findByRole("dialog")).toBeVisible();
  request.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Пропустить тур" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(request.mock.calls.filter(([path]) => path.endsWith("/visit"))).toHaveLength(1);
});
test("view-as mode does not consume the real account's introduction", async () => {
  render(<Tour viewer={{ ...me, lens: { kind: "person", id: "other", name: "Other", show: false } }} />);
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(typeof replayTour).toBe("function");
});

test("returning from view-as does not reopen a consumed visit claim", async () => {
  const view = render(<Tour />);
  expect(await screen.findByRole("dialog")).toBeVisible();
  view.rerender(<Tour viewer={{ ...me, lens: { kind: "person", id: "other", name: "Other", show: false } }} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  view.rerender(<Tour />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

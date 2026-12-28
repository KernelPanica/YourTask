import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Me } from "@yourtask/contracts";
import { I18nProvider } from "../i18n";
import { FirstVisitTour } from "../features/onboarding/FirstVisitTour";
const request = vi.hoisted(() => vi.fn());
vi.mock("../api/client", () => ({ api: request }));
vi.mock("../api/boards", () => ({ useBoards: () => ({ data: { items: [] } }) }));
vi.mock("../api/hooks", () => ({ useSpaces: () => ({ data: { items: [] } }), useMe: () => ({}) }));
const me = { user: { id: "tour-user", role: "member" }, session: { mfa: false } } as Me;
function Tour({ viewer = me }: { viewer?: Me }) {
  return (
    <StrictMode>
      <MemoryRouter>
        <I18nProvider locale="ru">
          <div className="board-directory">
            <a href="/teams">Teams</a>
          </div>
          <div className="board-settings__form">
            <input />
          </div>
          <div className="query-editor__modes">
            <button>Board text</button>
          </div>
          <div className="search-page">
            <div className="query-editor__modes">
              <button>Search text</button>
            </div>
            <div className="search-save">
              <input />
            </div>
          </div>
          <button data-testid="onboarding-replay-tour">Replay</button>
          <FirstVisitTour me={viewer} />
        </I18nProvider>
      </MemoryRouter>
    </StrictMode>
  );
}
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(10, 10, 80, 40),
  ] as unknown as DOMRectList);
  request.mockReset();
  request.mockResolvedValue({ show: true });
});
test("claims once under StrictMode, supports back, next, TQL guidance and completion", async () => {
  render(<Tour />);
  const boardTarget = screen.getByRole("button", { name: "Board text" });
  const searchTarget = screen.getByRole("button", { name: "Search text" });
  boardTarget.scrollIntoView = vi.fn();
  searchTarget.scrollIntoView = vi.fn();
  expect(await screen.findByRole("dialog", { name: "Добро пожаловать в YourTask" })).toBeVisible();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(await screen.findByRole("dialog", { name: "Ваши доски" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Назад" }));
  expect(await screen.findByRole("dialog", { name: "Добро пожаловать в YourTask" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  await screen.findByRole("dialog", { name: "Ваши доски" });
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(await screen.findByText(/assignee = me\(\)/)).toBeVisible();
  expect(searchTarget.scrollIntoView).toHaveBeenCalled();
  expect(boardTarget.scrollIntoView).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  expect(await screen.findByRole("dialog", { name: "Сохранить фильтр" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Открыть подсказки по процессу" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Далее" }));
  fireEvent.click(await screen.findByRole("button", { name: "Завершить" }));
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

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { MechanicHint, OnboardingSettings } from "../features/onboarding/MechanicHint";

const session = vi.hoisted(() => ({ userId: "onboarding-u1" }));
vi.mock("../api/hooks", () => ({ useMe: () => ({ data: { user: { id: session.userId } } }) }));
function Hints({ locale = "en" }: { locale?: "ru" | "en" }) {
  return (
    <I18nProvider locale={locale}>
      <MechanicHint id="board" />
      <MechanicHint id="filters" />
      <OnboardingSettings />
    </I18nProvider>
  );
}

describe("first encounter tool guidance", () => {
  test("dismisses only one tip and retains dismissal on remount", () => {
    const view = render(<Hints />);
    fireEvent.click(screen.getByTestId("onboarding-board-dismiss"));
    expect(screen.queryByTestId("onboarding-board")).not.toBeInTheDocument();
    expect(screen.getByTestId("onboarding-filters")).toBeVisible();
    view.unmount();
    render(<Hints />);
    expect(screen.queryByTestId("onboarding-board")).not.toBeInTheDocument();
  });

  test("disables all tips, isolates users, and restores through profile control", () => {
    const view = render(<Hints />);
    fireEvent.click(screen.getAllByTestId("onboarding-disable")[0]!);
    expect(screen.queryByTestId("onboarding-board")).not.toBeInTheDocument();
    expect(screen.queryByTestId("onboarding-filters")).not.toBeInTheDocument();
    session.userId = "onboarding-other";
    view.rerender(<Hints />);
    expect(screen.getByTestId("onboarding-board")).toBeVisible();
    session.userId = "onboarding-u1";
    view.rerender(<Hints />);
    expect(screen.queryByTestId("onboarding-board")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("onboarding-reset"));
    expect(screen.getByTestId("onboarding-board")).toBeVisible();
    expect(screen.getByTestId("onboarding-enabled")).toBeChecked();
  });

  test("Esc dismisses without stealing editor or dialog keyboard behavior", () => {
    render(
      <I18nProvider locale="en">
        <MechanicHint id="tree" />
        <textarea aria-label="Editor" />
      </I18nProvider>,
    );
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.getByTestId("onboarding-tree")).toBeVisible();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByTestId("onboarding-tree")).toBeVisible();
    dialog.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("onboarding-tree")).not.toBeInTheDocument();
  });

  test("handles malformed or unavailable browser storage and shows Russian copy", () => {
    localStorage.setItem("yourtask.onboarding.v1.onboarding-u1", "broken JSON");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<Hints locale="ru" />);
    expect(screen.getAllByText("Подсказка по инструменту")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("onboarding-board-dismiss"));
    expect(screen.queryByTestId("onboarding-board")).not.toBeInTheDocument();
    expect(screen.getByTestId("onboarding-filters")).toBeVisible();
  });
});

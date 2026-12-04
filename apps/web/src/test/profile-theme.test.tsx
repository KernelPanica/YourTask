import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { initializeTheme, setTheme } from "../appearance/theme";
import { meFixture, mockApi, renderApp } from "./utils";

afterEach(() => {
  setTheme("system");
  localStorage.removeItem("yourtask.theme");
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

test("chooses a theme in the profile and restores it on startup", async () => {
  mockApi({ "GET /api/v1/me": () => ({ status: 200, body: meFixture() }) });
  initializeTheme();
  renderApp("/people/u1");
  const theme = await screen.findByRole("combobox", { name: "Тема" });
  expect(theme).toHaveValue("system");
  await userEvent.selectOptions(theme, "dark");
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  expect(localStorage.getItem("yourtask.theme")).toBe("dark");
  delete document.documentElement.dataset.theme;
  initializeTheme();
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
});

test("system follows OS changes and manual light overrides a dark OS", () => {
  let dark = false;
  let onChange = () => {};
  vi.stubGlobal("matchMedia", () => ({
    matches: dark,
    addEventListener: (_event: string, listener: () => void) => {
      onChange = listener;
    },
  }));
  initializeTheme();
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  dark = true;
  onChange();
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  setTheme("light");
  onChange();
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
});

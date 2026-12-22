import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { initializeTheme, setTheme } from "../appearance/theme";
import { restoreAccent, setAccentAccount } from "@yourworkspace/tokens/accent";
import { meFixture, mockApi, renderApp } from "./utils";

afterEach(() => {
  setTheme("system");
  localStorage.removeItem("yourtask.theme");
  delete document.documentElement.dataset.theme;
  setAccentAccount("yourtask", null);
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("yws.") && key.includes("accent")) localStorage.removeItem(key);
  }
  delete document.documentElement.dataset.ywsAccent;
  vi.unstubAllGlobals();
});

test("chooses a personal accent in the profile and restores it without changing brightness", async () => {
  mockApi({ "GET /api/v1/me": () => ({ status: 200, body: meFixture() }) });
  initializeTheme();
  renderApp("/people/u1");
  const brightness = document.documentElement.dataset.theme;
  const moss = await screen.findByRole("radio", { name: "Моховой" });
  await userEvent.click(moss);
  expect(moss).toBeChecked();
  expect(document.documentElement).toHaveAttribute("data-yws-accent", "green");
  expect(document.documentElement.dataset.theme).toBe(brightness);
  delete document.documentElement.dataset.ywsAccent;
  restoreAccent("yourtask");
  expect(document.documentElement).toHaveAttribute("data-yws-accent", "green");
  await userEvent.click(screen.getByRole("radio", { name: "По умолчанию" }));
  expect(document.documentElement).not.toHaveAttribute("data-yws-accent");
});

test("chooses a theme in the profile and restores it on startup", async () => {
  mockApi({ "GET /api/v1/me": () => ({ status: 200, body: meFixture() }) });
  initializeTheme();
  renderApp("/people/u1");
  const theme = await screen.findByRole("group", { name: "Тема" });
  expect(theme).toContainElement(screen.getByRole("radio", { name: "Системная" }));
  expect(screen.getByRole("radio", { name: "Системная" })).toBeChecked();
  const dark = screen.getByRole("radio", { name: "Тёмная" });
  await userEvent.click(dark);
  expect(dark).toBeChecked();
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

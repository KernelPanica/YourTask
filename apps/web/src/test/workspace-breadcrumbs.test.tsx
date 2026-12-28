import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Space } from "@yourtask/contracts";
import { SpaceWorkspaceNav } from "../components/SpaceWorkspaceNav";
import { I18nProvider } from "../i18n";

const space: Space = {
  id: "core",
  slug: "core",
  name: "Core workspace",
  role: "owner",
  rights: [],
  enforceSubordination: false,
  agingDays: null,
  waitingAgingDays: null,
  createdAt: "2026-01-01T00:00:00Z",
};
test("workspace breadcrumbs keep router links, labels and native modified clicks", async () => {
  render(
    <I18nProvider locale="en">
      <MemoryRouter initialEntries={["/spaces/core"]}>
        <Routes>
          <Route path="/spaces/:slug" element={<SpaceWorkspaceNav space={space} activeTab="overview" />} />
          <Route path="/boards" element={<h1>Board catalog</h1>} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  );
  const nav = screen.getByRole("navigation", { name: "Spaces" }),
    home = within(nav).getByRole("link", { name: "Spaces" });
  expect(home).toHaveAttribute("href", "/boards?mode=spaces");
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    const native = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...modifier });
    fireEvent(home, native);
    expect(native.defaultPrevented).toBe(false);
  }
  expect(screen.getByRole("heading", { name: "Core workspace" })).toBeVisible();
  await userEvent.click(home);
  expect(await screen.findByRole("heading", { name: "Board catalog" })).toBeVisible();
});

test("mobile board workspace disclosure controls the existing navigation", async () => {
  render(
    <I18nProvider locale="en">
      <MemoryRouter>
        <SpaceWorkspaceNav compact space={space} activeTab="boards" />
      </MemoryRouter>
    </I18nProvider>,
  );
  const toggle = screen.getByRole("button", { name: space.name });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const tabs = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(tabs.querySelector('[aria-current="page"]')).toHaveAttribute("href", "/spaces/core?tab=boards");
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

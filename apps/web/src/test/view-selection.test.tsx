import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { BoardNavigation } from "../features/boards/BoardNavigation";
import { SpaceWorkspaceNav } from "../components/SpaceWorkspaceNav";
import type { Space } from "@yourtask/contracts";

test("board list and tree links carry the same composed selection", () => {
  const query = 'priority = "high"';
  render(
    <I18nProvider locale="en">
      <MemoryRouter>
        <BoardNavigation
          slug="core"
          selectionQuery={query}
          visible={1}
          total={2}
          filtered
          panel={null}
          show={vi.fn()}
          planning={false}
          togglePlanning={vi.fn()}
        />
      </MemoryRouter>
    </I18nProvider>,
  );
  expect(screen.getByRole("link", { name: "List" })).toHaveAttribute(
    "href",
    `/spaces/core?tab=tickets&q=${encodeURIComponent(query)}`,
  );
  expect(screen.getByRole("link", { name: "Tree" })).toHaveAttribute(
    "href",
    `/spaces/core/tree?q=${encodeURIComponent(query)}`,
  );
});
test("space navigation retains table query on tree handoff", () => {
  const query = 'priority = "high"';
  render(
    <I18nProvider locale="en">
      <MemoryRouter initialEntries={[`/spaces/core?tab=tickets&q=${encodeURIComponent(query)}`]}>
        <SpaceWorkspaceNav
          space={{ id: "s1", slug: "core", name: "Core", rights: [] } as unknown as Space}
          activeTab="tickets"
        />
      </MemoryRouter>
    </I18nProvider>,
  );
  expect(screen.getByRole("link", { name: /tree/i })).toHaveAttribute(
    "href",
    `/spaces/core/tree?q=${encodeURIComponent(query)}`,
  );
});

test("large selection navigation waits for a short server token and never creates an unfiltered fallback link", async () => {
  const { useLocation } = await import("react-router-dom");
  const user = (await import("@testing-library/user-event")).default;
  function Destination() {
    const location = useLocation();
    return <output data-testid="destination">{location.pathname + location.search}</output>;
  }
  const resolver = vi.fn().mockResolvedValue('boardSelection("synthetic-token")');
  render(
    <I18nProvider locale="en">
      <MemoryRouter>
        <BoardNavigation
          slug="core"
          selectionQuery={null}
          resolveSelection={resolver}
          visible={5001}
          total={5001}
          filtered
          panel={null}
          show={vi.fn()}
          planning={false}
          togglePlanning={vi.fn()}
        />
        <Destination />
      </MemoryRouter>
    </I18nProvider>,
  );
  expect(screen.queryByRole("link", { name: "Tree" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Tree" }));
  expect(resolver).toHaveBeenCalledOnce();
  expect(await screen.findByTestId("destination")).toHaveTextContent(
    "/spaces/core/tree?q=boardSelection%28%22synthetic-token%22%29",
  );
});

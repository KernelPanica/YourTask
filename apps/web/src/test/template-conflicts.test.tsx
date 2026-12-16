import { QueryClient, QueryClientProvider, focusManager, onlineManager } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Locale } from "@yourtask/contracts";
import { BoardTemplatePanel } from "../features/boards/BoardTemplatePanel";
import { SpaceTemplatePanel } from "../features/spaces/SpaceTemplatePanel";
import { boardTemplateKeys, spaceTemplateKeys } from "../api/templates";
import { I18nProvider } from "../i18n";

const conflictText =
  "The selected template changed or is no longer available. Refresh the list and review it before continuing.";
const refreshedText = "Template list refreshed. Review the selected version before updating.";
const refreshFailedText = "Could not refresh the template list. Try Refresh list again.";
const summary = (version = 1, id = "template", name = "Original") => ({
  id,
  name,
  version,
  spaceId: "space",
  parameterKind: null,
  canEdit: true,
  config: {},
  createdAt: "2026-01-01T00:00:00.000Z",
});
const clients: QueryClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

function fixture(kind: "board" | "space", locale: Locale = "en") {
  const listPath = kind === "board" ? "/api/v1/board-templates?spaceId=space" : "/api/v1/space-templates";
  const itemPath = `/api/v1/${kind}-templates/template`;
  const savePath = kind === "board" ? "/api/v1/boards/board/templates" : "/api/v1/spaces/space/templates";
  const state = {
    items: [summary()],
    listFail: false,
    patchOk: false,
    deleteConflict: false,
    delayList: null as Promise<void> | null,
  };
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input),
      method = init?.method ?? "GET",
      body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, body });
    if (path === listPath && method === "GET") {
      if (state.delayList) await state.delayList;
      return state.listFail
        ? Response.json({ code: "internal_error" }, { status: 500 })
        : Response.json({ items: state.items });
    }
    if (path === "/api/v1/boards/board/pinned-links") return Response.json({ items: [] });
    if (path === itemPath && method === "PATCH") {
      if (!state.patchOk) return Response.json({ code: "version_conflict" }, { status: 409 });
      state.items = state.items.map((item) => (item.id === "template" ? { ...item, version: item.version + 1 } : item));
      return Response.json(state.items.find((item) => item.id === "template"));
    }
    if (path === itemPath && method === "DELETE")
      return state.deleteConflict
        ? Response.json({ code: "version_conflict" }, { status: 409 })
        : new Response(null, { status: 204 });
    if (path === savePath && method === "POST")
      return Response.json(summary(1, "new", String(body?.name)), { status: 201 });
    return Response.json({ code: "not_found" }, { status: 404 });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 2, retryDelay: 0 }, mutations: { retry: 2, retryDelay: 0 } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <I18nProvider locale={locale}>
        <MemoryRouter>
          {kind === "board" ? (
            <BoardTemplatePanel boardId="board" spaceId="space" canEdit />
          ) : (
            <SpaceTemplatePanel spaceId="space" canManageTemplate />
          )}
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  const queryKey = kind === "board" ? boardTemplateKeys.list("space") : spaceTemplateKeys.all;
  const choose = async () => {
    const input = await screen.findByLabelText(locale === "ru" ? "Существующий шаблон" : "Existing template");
    fireEvent.change(input, { target: { value: kind === "board" ? "template" : "Original" } });
    await screen.findByText(locale === "ru" ? "Выбрана версия: v1" : "Selected version: v1");
  };
  const update = () =>
    screen.getByRole("button", {
      name:
        locale === "ru"
          ? kind === "board"
            ? "Обновить из текущей доски"
            : "Обновить из текущего пространства"
          : kind === "board"
            ? "Update from this board"
            : "Update from this space",
    });
  const remove = () => screen.getByRole("button", { name: locale === "ru" ? "Удалить шаблон" : "Delete template" });
  const refresh = () => screen.getByRole("button", { name: locale === "ru" ? "Обновить список" : "Refresh list" });
  const reads = () => calls.filter((call) => call.method === "GET" && call.path === listPath);
  const patches = () => calls.filter((call) => call.method === "PATCH");
  return { state, calls, client, queryKey, choose, update, remove, refresh, reads, patches, savePath };
}

for (const kind of ["board", "space"] as const)
  describe(`${kind} template conflicts`, () => {
    test("server conflict requires manual list refresh and never silently retries an update or refetch", async () => {
      const f = fixture(kind);
      await f.choose();
      fireEvent.click(f.update());
      expect(await screen.findByText(conflictText)).toBeInTheDocument();
      expect(screen.queryByText("The ticket has changed. The current version is shown.")).not.toBeInTheDocument();
      expect(f.patches()).toHaveLength(1);
      expect(f.patches()[0]?.body?.version).toBe(1);
      expect(f.reads()).toHaveLength(1);
      expect(f.update()).toBeDisabled();
      expect(f.remove()).toBeDisabled();
      fireEvent.click(f.update());
      fireEvent.click(f.remove());
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(f.patches()).toHaveLength(1);
      expect(f.reads()).toHaveLength(1);
      expect(f.calls.some((call) => call.method === "DELETE")).toBe(false);
      f.state.items = [summary(2)];
      f.state.patchOk = true;
      fireEvent.click(f.refresh());
      expect(await screen.findByText(refreshedText)).toBeInTheDocument();
      expect(screen.getByText("Selected version: v2")).toBeInTheDocument();
      expect(f.patches()).toHaveLength(1);
      expect(f.update()).toBeEnabled();
      fireEvent.click(f.update());
      await waitFor(() => expect(f.patches()).toHaveLength(2));
      expect(f.patches()[1]?.body?.version).toBe(2);
      await screen.findByText("Template snapshot updated. Existing instances were not changed.");
      await waitFor(() => expect(screen.queryByText(conflictText)).not.toBeInTheDocument());
      expect(screen.queryByText("Selected version: v2")).not.toBeInTheDocument();
      expect(f.remove()).toBeDisabled();
    });

    test("a background cache refresh cannot silently replace the pinned selected version", async () => {
      const f = fixture(kind);
      await f.choose();
      f.state.items = [summary(2)];
      act(() => {
        f.client.setQueryData(f.queryKey, { items: f.state.items });
      });
      expect(await screen.findByText(conflictText)).toBeInTheDocument();
      expect(screen.getByText("Selected version: v1")).toBeInTheDocument();
      expect(f.update()).toBeDisabled();
      expect(f.remove()).toBeDisabled();
      expect(f.patches()).toHaveLength(0);
      expect(f.reads()).toHaveLength(1);
      fireEvent.click(f.refresh());
      await screen.findByText(refreshedText);
      expect(screen.getByText("Selected version: v2")).toBeInTheDocument();
      expect(f.update()).toBeEnabled();
      fireEvent.click(f.update());
      await screen.findByText(conflictText);
      expect(screen.queryByText(refreshedText)).not.toBeInTheDocument();
      expect(f.reads()).toHaveLength(2);
    });

    test("selection never adopts a cache version the user has not seen yet", async () => {
      const f = fixture(kind);
      const input = await screen.findByLabelText("Existing template");
      act(() => {
        f.client.setQueryData(f.queryKey, { items: [summary(2)] });
        fireEvent.change(input, { target: { value: kind === "board" ? "template" : "Original" } });
      });
      await screen.findByText(conflictText);
      expect(screen.getByText("Selected version: v1")).toBeInTheDocument();
      expect(f.update()).toBeDisabled();
      expect(f.remove()).toBeDisabled();
      expect(f.calls.some((call) => call.method !== "GET")).toBe(false);
    });

    test("cache changes before React renders cannot cause a stale DELETE", async () => {
      const f = fixture(kind);
      await f.choose();
      const remove = f.remove();
      act(() => {
        f.client.setQueryData(f.queryKey, { items: [summary(2)] });
        fireEvent.click(remove);
      });
      await screen.findByText(conflictText);
      expect(f.calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(f.reads()).toHaveLength(1);
    });

    test("failed refresh retains the original version and lock; only a successful manual retry clears it", async () => {
      const f = fixture(kind);
      await f.choose();
      fireEvent.click(f.update());
      await screen.findByText(conflictText);
      f.state.listFail = true;
      fireEvent.click(f.refresh());
      await screen.findByText(refreshFailedText);
      expect(screen.getByText(conflictText)).toBeInTheDocument();
      expect(screen.getByText("Selected version: v1")).toBeInTheDocument();
      expect(f.update()).toBeDisabled();
      expect(f.remove()).toBeDisabled();
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(f.reads()).toHaveLength(2);
      expect(f.patches()).toHaveLength(1);
      f.state.listFail = false;
      f.state.items = [summary(3)];
      fireEvent.click(f.refresh());
      await screen.findByText(refreshedText);
      expect(screen.queryByText(refreshFailedText)).not.toBeInTheDocument();
      expect(screen.queryByText(conflictText)).not.toBeInTheDocument();
      expect(screen.getByText("Selected version: v3")).toBeInTheDocument();
      expect(f.reads()).toHaveLength(3);
    });

    test("manual refresh clears a deleted selection without any save or delete request", async () => {
      const f = fixture(kind);
      await f.choose();
      fireEvent.click(f.update());
      await screen.findByText(conflictText);
      f.state.items = [];
      fireEvent.click(f.refresh());
      expect(
        await screen.findByText("The selected template was removed. Choose another template."),
      ).toBeInTheDocument();
      expect(screen.queryByText("Selected version: v1")).not.toBeInTheDocument();
      expect(screen.queryByText(conflictText)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Delete template" })).not.toBeInTheDocument();
      expect(f.patches()).toHaveLength(1);
      expect(f.calls.some((call) => call.method === "DELETE" || call.method === "POST")).toBe(false);
    });

    test("pending manual refresh blocks management actions without submitting the separate create form", async () => {
      const f = fixture(kind);
      await f.choose();
      fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "Separate template" } });
      let release!: () => void;
      f.state.delayList = new Promise<void>((resolve) => (release = resolve));
      fireEvent.click(f.refresh());
      await waitFor(() => expect(f.update()).toBeDisabled());
      expect(f.remove()).toBeDisabled();
      fireEvent.click(f.update());
      fireEvent.click(f.remove());
      expect(f.calls.filter((call) => call.method !== "GET")).toHaveLength(0);
      release();
      await screen.findByText(refreshedText);
      expect(screen.getByLabelText("Template name")).toHaveValue("Separate template");
    });

    test("creating a separate template remains available during conflict and does not unlock stale management", async () => {
      const f = fixture(kind);
      await f.choose();
      fireEvent.click(f.update());
      await screen.findByText(conflictText);
      fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "Separate template" } });
      const save = screen.getByRole("button", {
        name: kind === "board" ? "Save board as template" : "Save space as template",
      });
      expect(save).toBeEnabled();
      fireEvent.click(save);
      await waitFor(() =>
        expect(f.calls.filter((call) => call.method === "POST" && call.path === f.savePath)).toHaveLength(1),
      );
      expect(f.patches()).toHaveLength(1);
      expect(f.calls.some((call) => call.method === "DELETE")).toBe(false);
      expect(f.update()).toBeDisabled();
      expect(screen.getByText(conflictText)).toBeInTheDocument();
    });

    test("a conflicted delete is not retried and requires explicit list refresh", async () => {
      const f = fixture(kind);
      await f.choose();
      f.state.deleteConflict = true;
      fireEvent.click(f.remove());
      await screen.findByText(conflictText);
      fireEvent.click(f.remove());
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(f.calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
      expect(f.reads()).toHaveLength(1);
      expect(f.update()).toBeDisabled();
    });

    test("a selected template removed by a background cache update remains locked until manual refresh", async () => {
      const f = fixture(kind);
      await f.choose();
      f.state.items = [];
      act(() => {
        f.client.setQueryData(f.queryKey, { items: [] });
      });
      await screen.findByText(conflictText);
      expect(f.update()).toBeDisabled();
      expect(f.remove()).toBeDisabled();
      expect(f.reads()).toHaveLength(1);
      fireEvent.click(f.refresh());
      await screen.findByText("The selected template was removed. Choose another template.");
      expect(f.calls.some((call) => call.method !== "GET")).toBe(false);
    });

    test("Russian conflict and refresh copy identifies the template rather than a ticket", async () => {
      const f = fixture(kind, "ru");
      await f.choose();
      fireEvent.click(f.update());
      expect(
        await screen.findByText(
          "Выбранный шаблон изменён или больше недоступен. Обновите список и проверьте его перед продолжением.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("Тикет уже изменили. Показана актуальная версия.")).not.toBeInTheDocument();
      expect(f.refresh()).toBeEnabled();
      expect(f.reads()).toHaveLength(1);
    });
  });

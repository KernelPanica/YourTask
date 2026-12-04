import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { meFixture, mockApi, renderApp } from "./utils";
import type { BackupSettings } from "../api/backup";

const initial: BackupSettings = {
  enabled: true,
  hourUtc: 2,
  retentionDays: 30,
  configured: true,
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  nextRunAt: "2026-11-30T02:00:00.000Z",
  destinationLabel: "Encrypted remote storage",
};

function shell(role: "member" | "superadmin" = "superadmin") {
  return {
    "GET /api/v1/me": () => ({ status: 200, body: meFixture("ru", role) }),
    "GET /api/v1/spaces": () => ({ status: 200, body: { items: [] } }),
    "GET /api/v1/boards": () => ({ status: 200, body: { items: [] } }),
  };
}

test("an administrator can save the schedule, disable automatic backups and create a manual backup", async () => {
  let settings = { ...initial };
  const calls = mockApi({
    ...shell(),
    "GET /api/v1/admin/backup": () => ({ status: 200, body: settings }),
    "PATCH /api/v1/admin/backup": (init) => {
      settings = { ...settings, ...JSON.parse(String(init?.body)), nextRunAt: null };
      return { status: 200, body: settings };
    },
    "POST /api/v1/admin/backup/run": () => {
      settings = { ...settings, running: true };
      return { status: 202, body: settings };
    },
  });
  renderApp("/settings/backup");
  await screen.findByRole("heading", { name: "Резервное копирование" });
  await userEvent.click(await screen.findByRole("checkbox", { name: "Включить ежедневное копирование" }));
  const hour = screen.getByRole("spinbutton", { name: "Час запуска (UTC)" });
  await userEvent.clear(hour);
  await userEvent.type(hour, "4");
  const retention = screen.getByRole("spinbutton", { name: "Хранить копии, дней" });
  await userEvent.clear(retention);
  await userEvent.type(retention, "45");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Сохранено");
  const patch = calls.find((call) => call.method === "PATCH" && call.path === "/api/v1/admin/backup");
  expect(JSON.parse(String(patch?.init?.body))).toEqual({ enabled: false, hourUtc: 4, retentionDays: 45 });
  expect(screen.getByRole("checkbox", { name: "Включить ежедневное копирование" })).not.toBeChecked();
  expect(screen.getByText("Не запланирован")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Создать копию сейчас" }));
  await screen.findByText("Копия создаётся. Состояние обновляется автоматически.");
  expect(screen.getByRole("button", { name: "Создать копию сейчас" })).toBeDisabled();
  expect(calls.filter((call) => call.method === "POST" && call.path === "/api/v1/admin/backup/run")).toHaveLength(1);
});

test("unconfigured storage explains the server setup and disables a manual run", async () => {
  mockApi({
    ...shell(),
    "GET /api/v1/admin/backup": () => ({
      status: 200,
      body: { ...initial, configured: false, destinationLabel: null },
    }),
  });
  renderApp("/settings/backup");
  await screen.findByText("Хранилище копий требует настройки");
  expect(screen.getByRole("button", { name: "Создать копию сейчас" })).toBeDisabled();
});

test("members cannot open backup settings or request backup state", async () => {
  const calls = mockApi(shell("member"));
  renderApp("/settings/backup");
  await screen.findByRole("alert");
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Резервное копирование" })).not.toBeInTheDocument());
  expect(screen.queryByRole("link", { name: "Резервное копирование" })).not.toBeInTheDocument();
  expect(calls.some((call) => call.path === "/api/v1/admin/backup")).toBe(false);
});

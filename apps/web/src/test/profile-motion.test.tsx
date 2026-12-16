import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { meFixture, mockApi, problem, renderApp } from "./utils";

const profile = {
  id: "u1",
  name: "Анна Тестова",
  email: "anna@yourspace.test",
  locale: "ru",
  role: "member",
  wipLimit: null,
  linked: true,
  deactivated: false,
  deactivatedAt: null,
  guilds: [],
  teams: [],
  catalog: null,
};

test("the profile switch saves the motion preference and reload applies it", async () => {
  let enabled = true;
  const calls = mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: current() }),
    "GET /api/v1/people/u1": () => ({ status: 200, body: profile }),
    "PATCH /api/v1/me": (init) => {
      const patch = JSON.parse(String(init?.body)) as { animationsEnabled: boolean };
      enabled = patch.animationsEnabled;
      return { status: 200, body: current() };
    },
  });
  function current() {
    const me = meFixture();
    return { ...me, user: { ...me.user, animationsEnabled: enabled } };
  }

  const app = renderApp("/people/u1");
  const control = await screen.findByRole("checkbox", { name: "Анимации интерфейса" });
  expect(control).toBeChecked();
  await waitFor(() =>
    expect(document.querySelector(".appbar [data-task-brand-slot] .yourtask-mark__check")).toBeInTheDocument(),
  );
  expect(document.documentElement).toHaveAttribute("data-animations", "on");
  await userEvent.click(control);
  await waitFor(() => expect(document.documentElement).toHaveAttribute("data-animations", "off"));
  expect(control).not.toBeChecked();
  expect(calls.find((call) => call.method === "PATCH")?.init?.body).toBe('{"animationsEnabled":false}');

  app.unmount();
  renderApp("/people/u1");
  const reopened = await screen.findByRole("checkbox", { name: "Анимации интерфейса" });
  expect(reopened).not.toBeChecked();
  expect(document.documentElement).toHaveAttribute("data-animations", "off");
  await userEvent.click(reopened);
  await waitFor(() => expect(document.documentElement).toHaveAttribute("data-animations", "on"));
});

test("failed preference update keeps the previous animation setting", async () => {
  mockApi({
    "GET /api/v1/me": () => ({ status: 200, body: meFixture() }),
    "GET /api/v1/people/u1": () => ({ status: 200, body: profile }),
    "PATCH /api/v1/me": () => problem(409, "conflict"),
  });
  renderApp("/people/u1");
  const control = await screen.findByRole("checkbox", { name: "Анимации интерфейса" });
  await userEvent.click(control);
  await waitFor(() => expect(control).toBeEnabled());
  expect(control).toBeChecked();
  expect(document.documentElement).toHaveAttribute("data-animations", "on");
  expect(await screen.findByRole("alert")).toBeVisible();
});

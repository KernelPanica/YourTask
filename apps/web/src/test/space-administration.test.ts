import { expect, test } from "vitest";
import type { Me } from "@yourtask/contracts";
import { canAdministerSpace, canAdministerTask } from "../features/directory/shared";
import { meFixture } from "./utils";

test("application administration applies only to ordinary spaces", () => {
  const me = { ...meFixture(), canAdminister: true } as Me;
  expect(canAdministerTask(me)).toBe(true);
  expect(canAdministerSpace(me, { accessPolicy: "open" })).toBe(true);
  expect(canAdministerSpace(me, { accessPolicy: "direct" })).toBe(false);
  expect(canAdministerSpace(me, { accessPolicy: "pm" })).toBe(false);
  expect(canAdministerSpace(me, undefined)).toBe(false);
});

test("system administration requires MFA and applies to protected spaces", () => {
  const me = meFixture("en", "superadmin") as Me;
  expect(canAdministerSpace(me, { accessPolicy: "direct" })).toBe(true);
  expect(canAdministerSpace({ ...me, session: { ...me.session, mfa: false } }, { accessPolicy: "direct" })).toBe(false);
});

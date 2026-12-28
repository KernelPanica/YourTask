import { expect, test } from "vitest";
import { readWorkloadCapacityConfig, calendarCapacity } from "../src/integrations/workload-capacity.js";
test("capacity config has no implicit calendar and validates intervals and sensitive mappings", () => {
  expect(readWorkloadCapacityConfig(undefined)).toBeUndefined();
  const valid = {
    calendars: {
      subject: {
        week: [
          [],
          [
            [540, 720],
            [780, 1020],
          ],
          [],
          [],
          [],
          [],
          [],
        ],
        exceptions: { "2027-01-01": [] },
      },
    },
    fields: { startMinute: "start_minutes", endMinute: "end_minutes", substitute: "backup" },
  };
  expect(readWorkloadCapacityConfig(JSON.stringify(valid))).toEqual(valid);
  for (const value of [
    null,
    { fields: "wrong" },
    { calendars: [] },
    { fields: { unknown: "x" } },
    [],
    { fields: { substitute: "absence_reason" } },
    { calendars: { subject: { week: [] } } },
    { calendars: { subject: { week: [[], [], [], [], [], [], [[700, 600]]] } } },
  ])
    expect(() => readWorkloadCapacityConfig(JSON.stringify(value))).toThrow();
});

test("server preview capacity unions partial days and respects explicit calendars and unknown norms", () => {
  const calendar = {
    week: [[], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], [[540, 1020]], []],
    exceptions: { "2026-12-08": [] },
  };
  const periods = [
    { startDate: "2026-12-07", endDate: "2026-12-07", startMinute: 540, endMinute: 720 },
    { startDate: "2026-12-07", endDate: "2026-12-07", startMinute: 660, endMinute: 780 },
  ];
  expect(calendarCapacity(calendar, 20, "UTC", periods, "2026-12-07", "2026-12-08")).toBe(2);
  expect(calendarCapacity(calendar, 0, "UTC", [], "2026-12-07", "2026-12-08")).toBe(0);
  expect(calendarCapacity(calendar, null, "UTC", [], "2026-12-07", "2026-12-08")).toBeNull();
  expect(calendarCapacity(undefined, 20, "UTC", [], "2026-12-07", "2026-12-08")).toBeNull();
  expect(calendarCapacity(calendar, 20, "invalid", [], "2026-12-07", "2026-12-08")).toBeNull();
});

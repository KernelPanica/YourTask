import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import type { BoardZoneInput } from "@yourtask/contracts";
import { ZoneStatuses } from "../features/boards/ZoneStatuses";
import { waitingColumns } from "../features/boards/BoardNavigation";
import {
  availableZoneStatusNames,
  changeZoneColumns,
  editZoneStatuses,
  zoneColumnActions,
  type ZoneColumnStatus,
} from "../features/boards/zoneColumns";

const catalog: ZoneColumnStatus[] = [
  { id: "test-story", name: "Test", typeId: "story", type: "Story" },
  { id: "test-bug", name: "Test", typeId: "bug", type: "Bug" },
  { id: "review-story", name: "Review", typeId: "story", type: "Story" },
];
const makeZone = (patch: Partial<BoardZoneInput> = {}): BoardZoneInput => ({
  id: "zone",
  name: "Production",
  parentId: null,
  statuses: ["Review", "Test", "Done"],
  wipLimit: 4,
  color: "#112233",
  ...patch,
});

afterEach(cleanup);

test("a mixed stage does not mark the entire column as waiting", () => {
  const source = {
    name: "Test",
    columnKey: "Test",
    id: "s",
    category: "in_progress" as const,
    waiting: true,
    outcomes: [],
  };
  const working = { ...source, id: "b", waiting: false };
  expect(waitingColumns([source, working]).size).toBe(0);
  expect(waitingColumns([working, source]).size).toBe(0);
  expect([...waitingColumns([source, { ...working, waiting: true }])]).toEqual(["Test"]);
  expect([...waitingColumns([{ ...source, columnKey: "Test · Story" }, working])]).toEqual(["Test · Story"]);
});

test("split and merge keep stage position, ID bindings, zone settings and original custom label", () => {
  const original = makeZone({
    statuses: ["Review", "Quality · gate", "Done"],
    bindings: [{ label: "Quality · gate", ids: ["test-story", "test-bug"] }],
  });
  const splitAction = zoneColumnActions(original, catalog).get("Quality · gate")!;
  const split = { ...original, ...changeZoneColumns(original, splitAction, catalog, [original]) };
  expect(split.statuses).toEqual(["Review", "Quality · gate · Story", "Quality · gate · Bug", "Done"]);
  expect(split.bindings).toEqual([
    { label: "Quality · gate · Story", ids: ["test-story"], groupLabel: "Quality · gate" },
    { label: "Quality · gate · Bug", ids: ["test-bug"], groupLabel: "Quality · gate" },
  ]);
  expect(split.wipLimit).toBe(4);
  expect(split.color).toBe("#112233");
  // Renaming both underlying scheme statuses does not change the durable group label.
  const renamed = catalog.map((status) => ({ ...status, name: status.id === "test-story" ? "QA" : status.name }));
  const actions = zoneColumnActions(split, renamed);
  expect([...actions.values()].filter((action) => action.kind === "merge")).toHaveLength(1);
  const merged = { ...split, ...changeZoneColumns(split, actions.get(split.statuses[1]!)!, renamed, [split]) };
  expect(merged).toEqual(original);
});

test("legacy split columns merge by catalog IDs at the earliest selected position", () => {
  const zone = makeZone({
    statuses: ["Unrelated", "Test · Bug", "Review", "Arbitrary renamed column", "Done"],
    bindings: [
      { label: "Test · Bug", ids: ["test-bug"] },
      { label: "Arbitrary renamed column", ids: ["test-story"] },
    ],
  });
  const action = zoneColumnActions(zone, catalog).get("Test · Bug")!;
  expect(action.kind).toBe("merge");
  const merged = changeZoneColumns(zone, action, catalog, [zone]);
  expect(merged.statuses).toEqual(["Unrelated", "Test", "Review", "Done"]);
  expect(merged.bindings).toEqual([{ label: "Test", ids: ["test-bug", "test-story"] }]);
});

test("merge only uses selected columns in the same zone and leaves unknown IDs intact", () => {
  const zone = makeZone({ statuses: ["Test · Story"], bindings: [{ label: "Test · Story", ids: ["test-story"] }] });
  expect(zoneColumnActions(zone, catalog).size).toBe(0);
  const unknown = makeZone({ bindings: [{ label: "Test", ids: ["test-story", "test-bug", "missing"] }] });
  expect(zoneColumnActions(unknown, catalog).has("Test")).toBe(false);
  const mixed = makeZone({
    statuses: ["One", "Two"],
    bindings: [
      { label: "One", ids: ["test-story", "missing"], groupLabel: "Test" },
      { label: "Two", ids: ["test-bug"], groupLabel: "Test" },
    ],
  });
  const merged = changeZoneColumns(mixed, zoneColumnActions(mixed, catalog).get("One")!, catalog, [mixed]);
  expect(merged.bindings?.[0]?.ids).toEqual(["test-story", "missing", "test-bug"]);
});

test("split avoids existing labels and retains personal type/name mappings", () => {
  const zone = makeZone({
    bindings: [
      {
        label: "Test",
        ids: ["test-story", "test-bug"],
        personal: [
          { typeId: "story", name: "Test" },
          { typeId: "bug", name: "Test" },
        ],
      },
    ],
  });
  const other = makeZone({ id: "other", statuses: ["Test · Story"] });
  const split = changeZoneColumns(zone, zoneColumnActions(zone, catalog).get("Test")!, catalog, [zone, other]);
  expect(split.bindings?.[0]).toMatchObject({ label: "Test · Story 2", personal: [{ typeId: "story", name: "Test" }] });
  expect(split.bindings?.[1]).toMatchObject({ personal: [{ typeId: "bug", name: "Test" }] });
});

test("fully split stages are absent from available choices; incomplete stages remain available", () => {
  const zone = makeZone();
  const split = { ...zone, ...changeZoneColumns(zone, zoneColumnActions(zone, catalog).get("Test")!, catalog, [zone]) };
  expect(availableZoneStatusNames(["Test", "Review"], [split], catalog)).toEqual(["Review"]);
  const incomplete = { ...split, statuses: split.statuses.filter((label) => label !== "Test · Bug") };
  expect(availableZoneStatusNames(["Test", "Review"], [incomplete], catalog)).toEqual(["Test", "Review"]);
});

test.each([true, false])("picker exposes one reversible action per stage (Russian: %s)", (russian) => {
  function Editor() {
    const [zone, setZone] = useState(makeZone());
    return (
      <ZoneStatuses
        legend={russian ? "Статусы" : "Statuses"}
        russian={russian}
        disabled={false}
        zone={zone}
        zones={[zone]}
        catalog={catalog}
        options={availableZoneStatusNames(["Test", "Review"], [zone], catalog)}
        catalogReady
        onChange={(patch) => setZone({ ...zone, ...patch })}
      />
    );
  }
  render(<Editor />);
  const split = russian ? "Разделить по типам: Test" : "Split by type: Test";
  const merge = russian ? "Объединить колонки: Test" : "Merge columns: Test";
  expect(screen.getByRole("checkbox", { name: russian ? "Done (вне схемы)" : "Done (outside scheme)" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: split }));
  expect(screen.getAllByRole("button", { name: merge })).toHaveLength(1);
  expect(screen.getByRole("checkbox", { name: "Test · Story" })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: "Test" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: merge }));
  expect(screen.getByRole("checkbox", { name: "Test" })).toBeChecked();
});

test("adding a partially assigned stage only binds the missing type IDs", () => {
  const zone = makeZone({
    statuses: ["Test · Story"],
    bindings: [{ label: "Test · Story", ids: ["test-story"], groupLabel: "Test" }],
  });
  const edited = { ...zone, ...editZoneStatuses(zone, [...zone.statuses, "Test"], [zone], catalog) };
  expect(edited.bindings).toContainEqual({ label: "Test", ids: ["test-bug"] });
  const merged = changeZoneColumns(edited, zoneColumnActions(edited, catalog).get("Test · Story")!, catalog, [edited]);
  expect(merged.bindings).toEqual([{ label: "Test", ids: ["test-story", "test-bug"] }]);
});

test("a 120-character stage label survives a split/merge roundtrip", () => {
  const label = "Quality".repeat(18).slice(0, 120);
  const zone = makeZone({ statuses: [label], bindings: [{ label, ids: ["test-story", "test-bug"] }] });
  const split = { ...zone, ...changeZoneColumns(zone, zoneColumnActions(zone, catalog).get(label)!, catalog, [zone]) };
  expect(split.statuses.every((name) => name.length <= 120)).toBe(true);
  expect(split.statuses[0]).toMatch(/ · Story$/);
  const merged = changeZoneColumns(split, zoneColumnActions(split, catalog).get(split.statuses[0]!)!, catalog, [split]);
  expect(merged.statuses).toEqual([label]);
});

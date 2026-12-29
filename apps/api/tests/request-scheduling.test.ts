import { expect, test } from "vitest";
import { largeRead, ticketWrite } from "../src/db/request-scheduling.js";
import { searchQueue } from "../src/tickets/search-queue.js";

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

test.each(["sqlite", "postgres"] as const)(
  "%s shares equal scans in a waiting cohort, never the projected response",
  async (dialect) => {
    const db = { dialect, inTransaction: false } as const;
    const schedule = searchQueue(db);
    const writer = latch(),
      running = latch(),
      finish = latch();
    const saved = ticketWrite(db, () => writer.wait);
    const scans: string[] = [];
    let canSeePrivate = true;
    const read = (user: string) =>
      schedule("same text", async (batch) => {
        const scope = user === "lead" || canSeePrivate ? "all" : "member";
        const load = async () => {
          scans.push(scope);
          running.open();
          await finish.wait;
          return { ids: [scope], total: 1, hiddenDone: 0 };
        };
        const page = batch ? await batch.page(scope, load) : await load();
        return [user, ...page.ids];
      });
    const requests = [read("one"), read("two"), read("lead")];
    canSeePrivate = false;
    writer.open();
    await saved;
    await running.wait;
    expect(scans).toEqual(["member"]);
    const late = read("late");
    finish.open();
    expect(await Promise.all(requests)).toEqual([
      ["one", "member"],
      ["two", "member"],
      ["lead", "all"],
    ]);
    expect(await late).toEqual(["late", "member"]);
    expect(scans.sort()).toEqual(["all", "member", "member"]);
    await read("next");
    expect(scans).toHaveLength(4);
  },
);

test.each(["sqlite", "postgres"] as const)(
  "%s releases failed pages without cancelling another scope or a later retry",
  async (dialect) => {
    const db = { dialect, inTransaction: false };
    const schedule = searchQueue(db);
    const load = async () => ({ ids: ["ok"], total: 1, hiddenDone: 0 });
    const bad = () =>
      schedule("group", async (batch) =>
        batch!.page("bad", async () => {
          throw new Error("cancelled");
        }),
      );
    const other = schedule("group", async (batch) => batch!.page("other", load));
    const results = await Promise.allSettled([bad(), bad(), other]);
    expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected", "fulfilled"]);
    await expect(schedule("group", async (batch) => (batch ? batch.page("bad", load) : load()))).resolves.toMatchObject(
      {
        ids: ["ok"],
      },
    );
    db.inTransaction = true;
    await expect(schedule("group", async (batch) => batch)).resolves.toBeUndefined();
  },
);

test("a failed insert releases the queue and later inserts cannot starve the next scan", async () => {
  const db = { dialect: "postgres", inTransaction: false } as const;
  const first = latch(),
    last = latch();
  const order: string[] = [];
  const writing = ticketWrite(db, async () => {
    order.push("first");
    await first.wait;
    throw new Error("cancelled");
  });
  const result = largeRead(db, async () => {
    order.push("read");
    return 42;
  });
  const later = ticketWrite(db, async () => {
    order.push("second");
    await last.wait;
  });
  await largeRead({ ...db }, async () => {
    order.push("separate pool");
  });
  expect(order).toEqual(["first", "separate pool"]);
  first.open();
  await expect(writing).rejects.toThrow("cancelled");
  await expect(result).resolves.toBe(42);
  expect(order).toEqual(["first", "separate pool", "read", "second"]);
  last.open();
  await later;
});

test.each(["sqlite", "postgres"] as const)(
  "limits simultaneous scans per %s connection and releases slots on error",
  async (dialect) => {
    const db = { dialect, inTransaction: false };
    const started = latch(),
      finish = latch();
    const slots = dialect === "postgres" ? 2 : 1;
    let active = 0,
      peak = 0;
    const start: number[] = [];
    const reads = Array.from({ length: 6 }, (_, index) =>
      largeRead(db, async () => {
        start.push(index);
        peak = Math.max(peak, ++active);
        if (active === slots) started.open();
        await finish.wait;
        active--;
        if (index === 0) throw new Error("cancelled");
        return index;
      }),
    );
    const results = Promise.allSettled(reads);
    await started.wait;
    expect(start).toHaveLength(slots);
    db.inTransaction = true;
    await expect(largeRead(db, () => ticketWrite(db, async () => 17))).resolves.toBe(17);
    db.inTransaction = false;
    finish.open();
    expect((await results).map((r) => r.status)).toEqual(["rejected", ...Array(5).fill("fulfilled")]);
    expect(start).toEqual([0, 1, 2, 3, 4, 5]);
    expect(peak).toBe(slots);
  },
);

test.each(["sqlite", "postgres"] as const)(
  "%s shares an equivalent scan without caching it for later arrivals",
  async (dialect) => {
    const schedule = searchQueue({ dialect, inTransaction: false });
    let scans = 0;
    const read = (user: string) =>
      schedule("same page", async (batch) => {
        const load = async () => {
          scans++;
          await new Promise((resolve) => setImmediate(resolve));
          return { ids: ["visible"], total: 1, hiddenDone: 0 };
        };
        const page = batch ? await batch.page("same current SQL scope", load) : await load();
        return { user, ids: page.ids };
      });
    const users = ["a", "b", "c", "d", "e"];
    expect(await Promise.all(users.map(read))).toEqual(users.map((user) => ({ user, ids: ["visible"] })));
    expect(scans).toBe(1);
    await read("later");
    expect(scans).toBe(2);
  },
);

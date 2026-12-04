import { afterEach, expect, test, vi } from "vitest";
import { createCache, type Cache } from "@yourworkspace/cache/integrated";
import { productDirectory } from "../src/products.js";
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.useRealTimers();
});
const wiki = {
  id: "yourwiki",
  name: "YourWiki",
  url: "https://wiki.example/",
  logo: "/custom/logo.svg",
  description: { ru: "Документы", en: "Documents" },
};
const options = { yourspaceUrl: "https://space.example/realm/", publicUrl: "https://task.example" };
const reply = (products: unknown[]) => ({ ok: true, json: async () => ({ products }) });
function directory(extra: Parameters<typeof productDirectory>[0]) {
  const value = productDirectory(extra);
  cleanups.push(() => value.close());
  return value;
}
function fake(overrides: Partial<Cache> = {}): Cache {
  return { get: async () => null, set: async () => {}, delete: async () => {}, close: async () => {}, ...overrides };
}
test("read-through shared SDK cache skips upstream on a cold instance and isolates both origins", async () => {
  const cache = await createCache({ namespace: "task-public-products-test" });
  cleanups.push(() => cache.close());
  let calls = 0;
  const first = directory({
    ...options,
    cache,
    now: () => 0,
    fetch: async () => {
      calls++;
      return reply([wiki]);
    },
  });
  const result = await first.list();
  expect(calls).toBe(1);
  const second = directory({
    ...options,
    cache,
    now: () => 0,
    fetch: async () => {
      throw Error("should not fetch");
    },
  });
  expect(await second.list()).toEqual(result);
  result[0]!.name = "mutated";
  expect((await second.list())[0]!.name).toBe("YourSpace");
  const third = directory({
    ...options,
    yourspaceUrl: "https://other.example/realm/",
    cache,
    now: () => 0,
    fetch: async () => {
      calls++;
      return reply([]);
    },
  });
  expect((await third.list()).map((p) => p.id)).not.toContain("yourwiki");
  const fourth = directory({
    ...options,
    publicUrl: "https://other-task.example",
    cache,
    now: () => 0,
    fetch: async () => {
      calls++;
      return reply([]);
    },
  });
  expect((await fourth.list()).find((p) => p.id === "yourtask")?.url).toBe("https://other-task.example/");
  expect(calls).toBe(3);
});
test("malformed or foreign cache data is discarded, and cache read/write outages fail open", async () => {
  let deleted = 0,
    writes = 0;
  const cache = fake({
    get: async () => "{bad-json",
    delete: async () => {
      deleted++;
    },
    set: async (_k, value, ttl) => {
      writes++;
      expect(JSON.parse(value).version).toBe(1);
      expect(ttl).toBe(86400);
    },
  });
  const first = directory({ ...options, cache, now: () => 0, fetch: async () => reply([wiki]) });
  expect((await first.list()).some((p) => p.id === "yourwiki")).toBe(true);
  expect(deleted).toBe(1);
  expect(writes).toBe(1);
  let up = true,
    time = 0;
  const unavailable = fake({
    get: async () => {
      throw Error("cache unavailable");
    },
    set: async () => {
      throw Error("cache unavailable");
    },
  });
  const second = directory({
    ...options,
    cache: unavailable,
    now: () => time,
    fetch: async () => {
      if (!up) throw Error("upstream unavailable");
      return reply([wiki]);
    },
  });
  const good = await second.list();
  up = false;
  time = 360000;
  expect(await second.list()).toEqual(good);
});
test("concurrent cold requests coalesce and stale entries refresh at five minutes", async () => {
  const cache = await createCache({ namespace: "task-coalescing-test" });
  cleanups.push(() => cache.close());
  let calls = 0,
    time = 0;
  const first = directory({
    ...options,
    cache,
    now: () => time,
    fetch: async () => {
      calls++;
      return reply([wiki]);
    },
  });
  await Promise.all([first.list(), first.list(), first.list()]);
  expect(calls).toBe(1);
  await first.list();
  expect(calls).toBe(1);
  time = 300001;
  await Promise.all([first.list(), first.list()]);
  expect(calls).toBe(2);
});
test("internal development HTTP origins and relative custom logos retain their existing behavior", async () => {
  const value = directory({
    yourspaceUrl: "http://yourspace:3000/dev/",
    publicUrl: "http://yourtask:3000",
    fetch: async () => {
      throw Error("offline");
    },
  });
  expect((await value.list()).find((p) => p.id === "yourtask")?.url).toBe("http://yourtask:3000/");
  const custom = directory({
    ...options,
    fetch: async () => reply([{ ...wiki, id: "custom", logo: "icons/team.svg" }]),
  });
  expect((await custom.list()).find((p) => p.id === "custom")?.logo).toBe("icons/team.svg");
});
test("upstream timeout stays bounded even when an injected fetch ignores abort", async () => {
  vi.useFakeTimers();
  let aborted: AbortSignal | undefined;
  const value = directory({
    ...options,
    cache: fake(),
    fetch: async (_url, init) => {
      aborted = init?.signal;
      return new Promise(() => {});
    },
  });
  const pending = value.list();
  await vi.advanceTimersByTimeAsync(2100);
  expect((await pending).map((p) => p.id)).toEqual(["yourspace", "yourtask"]);
  expect(aborted?.aborted).toBe(true);
});
test("backing cache accepts the bounded upstream list plus mandatory local fallback sites", async () => {
  const cache = await createCache({ namespace: "task-bounded-list-test" });
  cleanups.push(() => cache.close());
  let calls = 0;
  const list = Array.from({ length: 32 }, (_, i) => ({ ...wiki, id: "custom" + i, name: "Custom " + i }));
  const make = () =>
    directory({
      ...options,
      cache,
      now: () => 0,
      fetch: async () => {
        calls++;
        return reply(list);
      },
    });
  expect(await make().list()).toHaveLength(34);
  expect(await make().list()).toHaveLength(34);
  expect(calls).toBe(1);
});

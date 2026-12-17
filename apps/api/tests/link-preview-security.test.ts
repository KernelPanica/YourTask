import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { RequestOptions } from "node:https";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:http", () => ({ request: mocks.request }));
vi.mock("node:https", () => ({ request: mocks.request }));
import { fetchTitle } from "../src/integrations/link-preview.js";

type Response = Readable & { statusCode: number; headers: Record<string, string> };
function response(statusCode = 200, headers: Record<string, string> = { "content-type": "text/html" }) {
  return Object.assign(Readable.from([Buffer.from("<title>Public title</title></head>")]), { statusCode, headers });
}
function respondWith(reply: Response) {
  return (_url: URL, _options: RequestOptions, receive: (reply: Response) => void) =>
    Object.assign(new EventEmitter(), { end: () => receive(reply) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  mocks.request.mockImplementation(respondWith(response()));
});

describe("link preview SSRF protection", () => {
  test.each([
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "192.168.1.1",
    "[::1]",
    "[::ffff:7f00:1]",
    "[::ffff:a00:1]",
    "[64:ff9b::7f00:1]",
    "[fe80::1]",
    "[fd00::1]",
  ])("rejects non-public literal %s before opening a connection", async (host) => {
    expect(await fetchTitle(`http://${host}/`, false)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  test("pins the validated DNS address and preserves HTTPS hostname verification", async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
    mocks.lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    expect(await fetchTitle("https://public.example/page", false)).toBe("Public title");
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    const [url, options] = mocks.request.mock.calls[0] as [URL, RequestOptions];
    expect(url.hostname).toBe("public.example");
    expect(options).toMatchObject({ agent: false, family: 4, servername: "public.example" });
    expect(options.headers).toMatchObject({ host: "public.example" });
    const pinned = vi.fn();
    options.lookup!("public.example", {}, pinned);
    expect(pinned).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
  });

  test("rejects mixed public/private DNS answers", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    expect(await fetchTitle("http://mixed.example/", false)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  test("revalidates redirect DNS and destroys the redirect response", async () => {
    const redirect = response(302, { location: "http://private.example/" });
    mocks.request.mockImplementationOnce(respondWith(redirect));
    mocks.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
    mocks.lookup.mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    expect(await fetchTitle("http://public.example/", false)).toBeNull();
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(redirect.destroyed).toBe(true);
  });

  test("rejects credentials and unsupported protocols", async () => {
    expect(await fetchTitle("http://user:password@public.example/", false)).toBeNull();
    expect(await fetchTitle("file:///etc/passwd", true)).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

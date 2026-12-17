import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/**
 * Заголовок внешней страницы для блока ссылок (R-2.24). Сервер сам ходит по адресу, поэтому защищён
 * от SSRF: только http(s), без адресов внутренней сети (кроме разработки), не больше 3 переадресаций,
 * 3 секунды и 256 КБ на ответ. Не вышло — ссылка сохраняется без заголовка.
 */
const MAX_BYTES = 256 * 1024;

type PinnedAddress = { address: string; family: 4 | 6 };

const NON_GLOBAL_IPV4: readonly (readonly [number, number])[] = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0586300, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 4],
  [0xf0000000, 4],
];

function ipv4Value(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function ipv6Value(address: string): bigint | null {
  if (address.includes("%")) return null;
  let source = address.toLowerCase();
  if (source.includes(".")) {
    const colon = source.lastIndexOf(":");
    const embedded = ipv4Value(source.slice(colon + 1));
    if (colon < 0 || embedded === null) return null;
    source = `${source.slice(0, colon)}:${(embedded >>> 16).toString(16)}:${(embedded & 0xffff).toString(16)}`;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const words = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  if (words.length !== 8 || words.some((word) => !/^[0-9a-f]{1,4}$/.test(word))) return null;
  return words.reduce((value, word) => (value << 16n) | BigInt(Number.parseInt(word, 16)), 0n);
}

function inIpv4Range(value: number, base: number, prefix: number): boolean {
  const size = 2 ** (32 - prefix);
  return Math.floor(value / size) === Math.floor(base / size);
}

function globalIpv4(value: number): boolean {
  // The PCP and TURN anycast addresses are the two globally reachable exceptions in 192.0.0.0/24.
  if (value === 0xc0000009 || value === 0xc000000a) return true;
  return !NON_GLOBAL_IPV4.some(([base, prefix]) => inIpv4Range(value, base, prefix));
}

function inIpv6Range(value: bigint, base: bigint, prefix: number): boolean {
  const shift = BigInt(128 - prefix);
  return value >> shift === base >> shift;
}

function globalIpv6(value: bigint): boolean {
  const embeddedIpv4 = Number(value & 0xffff_ffffn);
  // IPv4-mapped and well-known NAT64 forms inherit the reachability of their embedded IPv4 address.
  if (value >> 32n === 0xffffn) return globalIpv4(embeddedIpv4);
  if (inIpv6Range(value, 0x0064_ff9b_0000_0000_0000_0000_0000_0000n, 96)) return globalIpv4(embeddedIpv4);

  // 2001::/23 is reserved for special-purpose protocols; only its globally reachable assignments pass.
  if (inIpv6Range(value, 0x2001_0000_0000_0000_0000_0000_0000_0000n, 23)) {
    return (
      value === 0x2001_0001_0000_0000_0000_0000_0000_0001n ||
      value === 0x2001_0001_0000_0000_0000_0000_0000_0002n ||
      inIpv6Range(value, 0x2001_0003_0000_0000_0000_0000_0000_0000n, 32) ||
      inIpv6Range(value, 0x2001_0004_0112_0000_0000_0000_0000_0000n, 48) ||
      inIpv6Range(value, 0x2001_0030_0000_0000_0000_0000_0000_0000n, 28)
    );
  }

  return (
    inIpv6Range(value, 0x2000_0000_0000_0000_0000_0000_0000_0000n, 3) &&
    !inIpv6Range(value, 0x2001_0db8_0000_0000_0000_0000_0000_0000n, 32) &&
    !inIpv6Range(value, 0x2002_0000_0000_0000_0000_0000_0000_0000n, 16) &&
    !inIpv6Range(value, 0x3fff_0000_0000_0000_0000_0000_0000_0000n, 20)
  );
}

function globalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4Value(address);
    return value !== null && globalIpv4(value);
  }
  if (family === 6) {
    const value = ipv6Value(address);
    return value !== null && globalIpv6(value);
  }
  return false;
}

async function resolveTarget(url: URL, allowPrivate: boolean): Promise<PinnedAddress | null> {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // Native fetch rejects credentials in request URLs; retain that behavior with the pinned client below.
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(host);
  const resolved = literalFamily ? [{ address: host, family: literalFamily }] : await lookup(host, { all: true });
  const addresses: PinnedAddress[] = [];
  for (const item of resolved) {
    if (item.family !== 4 && item.family !== 6) return null;
    if (!allowPrivate && !globalAddress(item.address)) return null;
    addresses.push({ address: item.address, family: item.family });
  }
  return addresses[0] ?? null;
}

function pinnedLookup(target: PinnedAddress): LookupFunction {
  return (_hostname, _options, callback) => callback(null, target.address, target.family);
}

function get(url: URL, target: PinnedAddress, signal: AbortSignal): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const options: RequestOptions = {
    agent: false,
    family: target.family,
    headers: { accept: "text/html,application/xhtml+xml", host: url.host, "user-agent": "YourTask link preview" },
    lookup: pinnedLookup(target),
    signal,
    ...(url.protocol === "https:" && !isIP(host) ? { servername: host } : {}),
  };
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, options, resolve);
    request.on("error", reject);
    request.end();
  });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\s+/g, " ")
    .trim();
}

/** Заголовок из HTML: og:title, затем <title>. */
export function titleFromHtml(html: string): string | null {
  const og =
    html.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i);
  const title = og?.[1] ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const text = title ? decode(title).slice(0, 300) : "";
  return text || null;
}

export async function fetchTitle(raw: string, allowPrivate: boolean): Promise<string | null> {
  try {
    let url = new URL(raw);
    for (let hop = 0; hop < 4; hop += 1) {
      const target = await resolveTarget(url, allowPrivate);
      if (!target) return null;
      const response = await get(url, target, AbortSignal.timeout(3000));
      try {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          const location = response.headers.location;
          if (!location) return null;
          url = new URL(location, url);
          continue;
        }
        const contentType = response.headers["content-type"] ?? "";
        if (status < 200 || status >= 300 || !contentType.includes("html")) return null;
        let received = 0;
        let html = "";
        const decoder = new TextDecoder();
        for await (const chunk of response) {
          const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = MAX_BYTES - received;
          if (remaining <= 0) break;
          const bounded = value.subarray(0, remaining);
          received += bounded.byteLength;
          html += decoder.decode(bounded, { stream: true });
          if (/<\/title>/i.test(html) && /<\/head>/i.test(html)) break;
        }
        return titleFromHtml(html);
      } finally {
        response.destroy();
      }
    }
    return null;
  } catch {
    return null;
  }
}

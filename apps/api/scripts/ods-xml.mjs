import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { SaxesParser } from "saxes";

// Read one bounded ZIP member. No extraction, formulas, external entities or network.
export function readZipMember(path, name, limit = 64 * 1024 * 1024) {
  const zip = readFileSync(path);
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 65557); at--)
    if (zip.readUInt32LE(at) === 0x06054b50 && at + 22 + zip.readUInt16LE(at + 20) === zip.length) {
      end = at;
      break;
    }
  if (end < 0 || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6)) throw Error("Unsupported ZIP archive");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16),
    found;
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw Error("Invalid ZIP index");
    const flags = zip.readUInt16LE(at + 8),
      method = zip.readUInt16LE(at + 10),
      crc = zip.readUInt32LE(at + 16),
      packed = zip.readUInt32LE(at + 20),
      size = zip.readUInt32LE(at + 24),
      length = zip.readUInt16LE(at + 28),
      offset = zip.readUInt32LE(at + 42);
    const entry = zip.subarray(at + 46, at + 46 + length).toString("utf8");
    if (entry === name) {
      if (
        found ||
        flags & 1 ||
        size > limit ||
        ![0, 8].includes(method) ||
        offset + 30 > zip.length ||
        zip.readUInt32LE(offset) !== 0x04034b50
      )
        throw Error("Unsupported ZIP member");
      const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      if (start + packed > zip.length) throw Error("Truncated ZIP member");
      const raw = zip.subarray(start, start + packed),
        value = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: limit });
      let checksum = 0xffffffff;
      for (const byte of value) {
        checksum ^= byte;
        for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
      }
      if (value.length !== size || (checksum ^ 0xffffffff) >>> 0 !== crc) throw Error("Invalid ZIP checksum");
      found = value;
    }
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (!found) throw Error("Missing ZIP member");
  return found;
}
export const namespaces = {
  table: "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
  office: "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
  text: "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
  xlink: "http://www.w3.org/1999/xlink",
};
export const attr = (node, ns, name, fallback) => node?.attrs[`${namespaces[ns]}|${name}`] ?? fallback;
export const children = (node, ns, name) =>
  node.content.filter((item) => typeof item !== "string" && item.uri === namespaces[ns] && item.name === name);
export function descendants(node, ns, name) {
  return node.content.flatMap((item) =>
    typeof item === "string"
      ? []
      : [...(item.uri === namespaces[ns] && item.name === name ? [item] : []), ...descendants(item, ns, name)],
  );
}
export const text = (node) => node.content.map((item) => (typeof item === "string" ? item : text(item))).join("");
export function readOdsTables(path) {
  const xml = readZipMember(path, "content.xml").toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("ODS entity declarations are unsupported");
  const root = { content: [] },
    stack = [root],
    parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    const node = {
      name: tag.local,
      uri: tag.uri,
      attrs: Object.fromEntries(Object.values(tag.attributes).map((a) => [`${a.uri}|${a.local}`, a.value])),
      content: [],
    };
    stack.at(-1).content.push(node);
    stack.push(node);
  });
  parser.on("text", (value) => stack.at(-1).content.push(value));
  parser.on("cdata", (value) => stack.at(-1).content.push(value));
  parser.on("closetag", () => stack.pop());
  parser.write(xml).close();
  return descendants(root, "table", "table");
}

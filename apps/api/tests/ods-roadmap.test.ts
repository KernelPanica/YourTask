import { test, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { readOdsRoadmap } from "../src/import/roadmap.js";
const xml =
  '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:spreadsheet><table:table table:name="2026">\n        <table:table-row table:number-rows-repeated="2"><table:table-cell/></table:table-row>\n        <table:table-row><table:table-cell><text:p>Demo group</text:p></table:table-cell><table:covered-table-cell table:number-columns-repeated="7"/></table:table-row>\n        <table:table-row><table:table-cell><text:p>#7</text:p></table:table-cell><table:table-cell><text:p><text:a xlink:href="https://example.test/project/demo/epic/7">Feature</text:a></text:p></table:table-cell><table:table-cell office:date-value="2026-01-02"><text:p>Ambiguous display</text:p></table:table-cell><table:table-cell office:date-value="2026-01-04"/><table:covered-table-cell table:number-columns-repeated="2"/><table:table-cell><text:p>Средняя</text:p></table:table-cell></table:table-row>\n        <table:table-row><table:table-cell><text:p>Отсутствующие:</text:p></table:table-cell></table:table-row>\n        <table:table-row><table:table-cell><text:p>Demo person</text:p></table:table-cell><table:table-cell table:number-columns-repeated="7"/><table:table-cell table:formula="of:=BAD()"><text:p>Err:509</text:p></table:table-cell></table:table-row>\n        <table:table-row table:number-rows-repeated="1048500"><table:table-cell table:number-columns-repeated="16000"/></table:table-row>\n        </table:table></office:spreadsheet></office:body></office:document-content>';
function zipXml(value: string) {
  const name = Buffer.from("content.xml"),
    data = Buffer.from(value),
    packed = deflateRawSync(data);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50);
  head.writeUInt32LE(crc, 14);
  head.writeUInt16LE(8, 8);
  head.writeUInt32LE(packed.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt32LE(crc, 16);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  return Buffer.concat([head, name, packed, central, name, end]);
}
function read(value: string, sheet = "2026") {
  const dir = mkdtempSync(join(tmpdir(), "ods-fixture-"));
  try {
    const path = join(dir, "fixture.ods");
    writeFileSync(path, zipXml(value));
    return readOdsRoadmap(path, sheet) as { rows: Record<string, unknown>[]; losses: Record<string, unknown>[] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("native ODS preserves repeated/covered columns, stable Taiga identity and absence privacy", () => {
  const result = read(xml);
  expect(result.rows).toHaveLength(2);
  expect(result.rows[0]).toMatchObject({
    project: "demo",
    ref: 7,
    group: "Demo group",
    size: "M",
    startDate: "2026-01-02",
  });
  expect(result.rows[1]?.kind).toBe("absence");
  expect(result.losses[0]?.row).toBe(6);
  expect(JSON.stringify(result.losses)).not.toContain("Demo person");
});
test("native ODS rejects entities, duplicate/missing sheets and invalid repetition with private errors", () => {
  for (const value of [
    '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///private">]>' + xml,
    xml.replace('number-rows-repeated="2"', 'number-rows-repeated="0"'),
    xml.replace(
      "<table:table-row><table:table-cell><text:p>Demo group",
      '<table:table-row table:number-rows-repeated="10001"><table:table-cell><text:p>Demo group',
    ),
  ])
    expect(() => read(value)).toThrow("Unable to read ODS roadmap");
  expect(() => read(xml, "missing")).toThrow("Unable to read ODS roadmap");
});

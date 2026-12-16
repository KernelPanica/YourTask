import { pathToFileURL } from "node:url";
import { attr, children, descendants, readOdsTables, namespaces } from "./ods-xml.mjs";
import { text as allText } from "./ods-xml.mjs";
const content = (cell) => children(cell, "text", "p").map(allText).join(" ").trim();
const count = (value) => {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    throw Error("Invalid repetition");
  return Number(value);
};
function* expandedRows(table) {
  let number = 1;
  for (const row of descendants(table, "table", "table-row")) {
    const repeats = count(attr(row, "table", "number-rows-repeated", "1")),
      cells = new Map();
    let column = 0;
    for (const cell of row.content) {
      if (
        typeof cell === "string" ||
        cell.uri !== namespaces.table ||
        !["table-cell", "covered-table-cell"].includes(cell.name)
      )
        continue;
      const repeats = count(attr(cell, "table", "number-columns-repeated", "1"));
      if (content(cell) || attr(cell, "office", "date-value"))
        for (let i = column; i < Math.min(column + repeats, 512); i++) cells.set(i, cell);
      column += repeats;
    }
    if (cells.size) {
      if (repeats > 10000) throw Error("Too many populated repeated rows");
      for (let offset = 0; offset < repeats; offset++) yield [number + offset, cells];
    }
    number += repeats;
  }
}
export function readOds(path, sheet = "2026") {
  const tables = readOdsTables(path).filter((table) => attr(table, "table", "name") === sheet);
  if (tables.length !== 1) throw Error("Choose one existing ODS sheet");
  const rows = [],
    losses = [];
  let group = null,
    absent = false;
  const loss = (row, code, message) => losses.push({ row, code, message });
  for (const [number, cells] of expandedRows(tables[0])) {
    if (number <= 2) continue;
    const text = (column) => (cells.has(column) ? content(cells.get(column)) : ""),
      date = (column) => attr(cells.get(column), "office", "date-value", null);
    if (text(0).trim().toLowerCase().replace(/:+$/, "") === "отсутствующие") {
      absent = true;
      continue;
    }
    if (absent) {
      if (!Array.from({ length: 8 }, (_, i) => text(i)).some(Boolean)) continue;
      rows.push({ kind: "absence", person: text(0), startDate: date(2), endDate: date(3) });
      loss(
        number,
        "absence_mapping_required",
        "Absence requires an explicit stable ID, authorized person mapping and verified period; formula cells are not evaluated",
      );
      continue;
    }
    const matches = [];
    for (const link of cells.has(1) ? descendants(cells.get(1), "text", "a") : []) {
      let parsed;
      try {
        parsed = new URL(attr(link, "xlink", "href", ""), "https://ods.invalid");
      } catch {
        continue;
      }
      const match = /^\/project\/([^/]+)\/(?:epic|us|userstory|task|issue)\/(\d+)\/?$/.exec(parsed.pathname);
      if (match) matches.push([decodeURIComponent(match[1]), Number(match[2])]);
    }
    if (!matches.length) {
      if (text(0) && !text(1) && !/^#?\d+$/.test(text(0))) group = text(0);
      else if (text(1)) loss(number, "unlinked_task", "Task has no unambiguous Taiga hyperlink");
      continue;
    }
    if (new Set(matches.map(JSON.stringify)).size !== 1) {
      loss(number, "ambiguous_reference", "Task has conflicting Taiga hyperlinks");
      continue;
    }
    const [project, ref] = matches[0],
      rawSize = text(6),
      size =
        { s: "S", m: "M", l: "L", маленькая: "S", малая: "S", средняя: "M", большая: "L" }[rawSize.toLowerCase()] ??
        null;
    if (rawSize && !size) loss(number, "unsupported_size", "Complexity label has no agreed S/M/L mapping");
    rows.push({
      id: `${project}#${ref}`,
      project,
      ref,
      title: text(1),
      startDate: date(2) || text(2),
      endDate: date(3) || text(3),
      size,
      group,
      person: text(7),
    });
    if (rows.length > 10000) throw Error("Too many roadmap rows");
  }
  return { rows, losses };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(readOds(process.argv[2], process.argv[3])));
  } catch {
    console.error("Unable to read ODS roadmap: verify file, sheet and supported structure");
    process.exitCode = 1;
  }
}

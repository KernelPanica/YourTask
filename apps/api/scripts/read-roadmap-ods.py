"""Read local ODS roadmap exports using Python's standard library; never evaluate formulas."""
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET
import zipfile

NS = {"table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0", "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0", "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0", "xlink": "http://www.w3.org/1999/xlink"}
def attr(node, namespace, name, default=None):
    return node.get("{" + NS[namespace] + "}" + name, default)
def content(cell):
    return " ".join("".join(p.itertext()) for p in cell.findall("text:p", NS)).strip()
def expanded_rows(table):
    number = 1
    for row in table.iter("{" + NS["table"] + "}table-row"):
        repeats = int(attr(row, "table", "number-rows-repeated", "1"))
        if repeats < 1:
            raise ValueError("Invalid repeated row count")
        cells, column = {}, 0
        for cell in row:
            if cell.tag not in {"{" + NS["table"] + "}table-cell", "{" + NS["table"] + "}covered-table-cell"}:
                continue
            count = int(attr(cell, "table", "number-columns-repeated", "1"))
            if count < 1:
                raise ValueError("Invalid repeated column count")
            if content(cell) or attr(cell, "office", "date-value"):
                for index in range(column, min(column + count, 512)):
                    cells[index] = cell
            column += count
        # Formatting often repeats a million empty rows; do not materialize them.
        if cells:
            if repeats > 10000:
                raise ValueError("Too many populated repeated rows")
            for offset in range(repeats):
                yield number + offset, cells
        number += repeats

def read_ods(path, sheet="2026"):
    with zipfile.ZipFile(path) as archive:
        info = archive.getinfo("content.xml")
        if info.file_size > 64 * 1024 * 1024:
            raise ValueError("ODS XML exceeds import size limit")
        xml = archive.read(info)
    if b"<!DOCTYPE" in xml.upper() or b"<!ENTITY" in xml.upper():
        raise ValueError("ODS entity declarations are unsupported")
    root = ET.fromstring(xml)
    tables = [table for table in root.findall(".//table:table", NS) if attr(table, "table", "name") == sheet]
    if len(tables) != 1:
        raise ValueError("Choose one existing ODS sheet")
    result, losses, group, absent = [], [], None, False
    def loss(row, code, message):
        losses.append({"row": row, "code": code, "message": message})
    for number, cells in expanded_rows(tables[0]):
        if number <= 2:
            continue
        def text(column):
            return content(cells[column]) if column in cells else ""
        def date(column):
            return attr(cells[column], "office", "date-value") if column in cells else None
        if text(0).strip().casefold().rstrip(":") == "отсутствующие":
            absent = True
            continue
        if absent:
            if not any(text(column) for column in range(8)):
                continue
            # Never derive a person's name, a reason or dates from formula output.
            result.append({"kind": "absence", "person": text(0), "startDate": date(2), "endDate": date(3)})
            loss(number, "absence_mapping_required", "Absence requires an explicit stable ID, authorized person mapping and verified period; formula cells are not evaluated")
            continue
        links = [attr(a, "xlink", "href") for a in cells.get(1, ET.Element("empty")).findall(".//text:a", NS)]
        matches = []
        for link in links:
            parsed = urlsplit(link or "")
            match = re.fullmatch(r"/project/([^/]+)/(?:epic|us|userstory|task|issue)/(\d+)/?", parsed.path)
            if match:
                matches.append((unquote(match[1]), int(match[2])))
        if not matches:
            if text(0) and not text(1) and not re.fullmatch(r"#?\d+", text(0)):
                group = text(0)
            elif text(1):
                loss(number, "unlinked_task", "Task has no unambiguous Taiga hyperlink")
            continue
        if len(set(matches)) != 1:
            loss(number, "ambiguous_reference", "Task has conflicting Taiga hyperlinks")
            continue
        project, ref = matches[0]
        raw_size = text(6)
        size = {"s": "S", "m": "M", "l": "L", "маленькая": "S", "малая": "S", "средняя": "M", "большая": "L"}.get(raw_size.casefold())
        if raw_size and not size:
            loss(number, "unsupported_size", "Complexity label has no agreed S/M/L mapping")
        result.append({"id": f"{project}#{ref}", "project": project, "ref": ref, "title": text(1), "startDate": date(2) or text(2), "endDate": date(3) or text(3), "size": size, "group": group, "person": text(7)})
        if len(result) > 10000:
            raise ValueError("Too many roadmap rows")
    return {"rows": result, "losses": losses}

if __name__ == "__main__":
    try:
        print(json.dumps(read_ods(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else "2026"), ensure_ascii=False))
    except Exception:
        # Do not expose paths, XML, names or private cell contents in error reports.
        print("Unable to read ODS roadmap: verify file, sheet and supported structure", file=sys.stderr)
        sys.exit(1)

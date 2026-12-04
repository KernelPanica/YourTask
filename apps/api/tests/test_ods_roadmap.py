"""Synthetic ODS fixtures only; no real source workbook content."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("ods_roadmap", Path(__file__).parents[1] / "scripts/read-roadmap-ods.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class OdsRoadmapTest(unittest.TestCase):
    def test_repeated_and_covered_cells_preserve_columns_and_rows(self):
        xml = '''<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:spreadsheet><table:table table:name="2026">
        <table:table-row table:number-rows-repeated="2"><table:table-cell/></table:table-row>
        <table:table-row><table:table-cell><text:p>Demo group</text:p></table:table-cell><table:covered-table-cell table:number-columns-repeated="7"/></table:table-row>
        <table:table-row><table:table-cell><text:p>#7</text:p></table:table-cell><table:table-cell><text:p><text:a xlink:href="https://example.test/project/demo/epic/7">Feature</text:a></text:p></table:table-cell><table:table-cell office:date-value="2026-01-02"><text:p>Ambiguous display</text:p></table:table-cell><table:table-cell office:date-value="2026-01-04"/><table:covered-table-cell table:number-columns-repeated="2"/><table:table-cell><text:p>Средняя</text:p></table:table-cell></table:table-row>
        <table:table-row><table:table-cell><text:p>Отсутствующие:</text:p></table:table-cell></table:table-row>
        <table:table-row><table:table-cell><text:p>Demo person</text:p></table:table-cell><table:table-cell table:number-columns-repeated="7"/><table:table-cell table:formula="of:=BAD()"><text:p>Err:509</text:p></table:table-cell></table:table-row>
        <table:table-row table:number-rows-repeated="1048500"><table:table-cell table:number-columns-repeated="16000"/></table:table-row>
        </table:table></office:spreadsheet></office:body></office:document-content>'''
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "fixture.ods"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("content.xml", xml)
            result = module.read_ods(path, "2026")
        self.assertEqual(len(result["rows"]), 2)
        self.assertEqual(result["rows"][0]["project"], "demo")
        self.assertEqual(result["rows"][0]["ref"], 7)
        self.assertEqual(result["rows"][0]["group"], "Demo group")
        self.assertEqual(result["rows"][0]["size"], "M")
        self.assertEqual(result["rows"][0]["startDate"], "2026-01-02")
        self.assertEqual(result["rows"][1]["kind"], "absence")
        self.assertEqual(result["losses"][0]["row"], 6)
        self.assertNotIn("Demo person", str(result["losses"]))

if __name__ == "__main__":
    unittest.main()

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
function tar(entries) {
  const parts = [];
  for (const [name, value = "", kind = "0"] of entries) {
    const data = Buffer.from(value),
      header = Buffer.alloc(512);
    header.write(name);
    header.write("0000600\0", 100);
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.fill(32, 148, 156);
    header[156] = kind.charCodeAt(0);
    const sum = header.reduce((a, b) => a + b, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
function fixture(t, entries) {
  const root = mkdtempSync(join(tmpdir(), "restore-port-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = join(root, "archive.tar"),
    out = join(root, "staged"),
    target = join(root, "target");
  mkdirSync(out);
  writeFileSync(archive, tar(entries));
  return {
    root,
    out,
    target,
    run: () =>
      execFileSync(process.execPath, [resolve("deploy/restore-archive.mjs"), archive, out, target], { stdio: "pipe" }),
  };
}
test("safe nested archive publishes once without replacing an existing target", (t) => {
  const f = fixture(t, [
    ["./", "", "5"],
    ["./nested/", "", "5"],
    ["./nested/file", "fixture"],
  ]);
  f.run();
  assert.equal(readFileSync(join(f.target, "nested/file"), "utf8"), "fixture");
  assert.equal(existsSync(f.out), false);
  mkdirSync(f.out);
  writeFileSync(join(f.out, "new"), "new");
  assert.throws(f.run);
  assert.equal(readFileSync(join(f.target, "nested/file"), "utf8"), "fixture");
  assert.equal(existsSync(join(f.target, "new")), false);
});
test("unsafe traversal, links, duplicate files, corrupt SQLite and bad manifests never publish", (t) => {
  for (const entries of [
    [["../escape", "x"]],
    [["/absolute", "x"]],
    [["link", "", "2"]],
    [["hard", "", "1"]],
    [
      ["same", "a"],
      ["same", "b"],
    ],
    [["broken.db", "not a database"]],
    [["backup-manifest.json", '{"version":99}']],
  ]) {
    const f = fixture(t, entries);
    assert.throws(f.run);
    assert.equal(existsSync(f.target), false);
  }
});

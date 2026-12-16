import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, cp, mkdir, writeFile, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
const product = resolve(import.meta.dirname, "..");
for (const [palette, mode, tile] of [
  ["blue", "dark", "#0C5CAB"],
  ["purple", "light", "#7147A4"],
  ["green", "dark", "#477B19"],
])
  test("installs only " + palette + "/" + mode, async () => {
    const root = await mkdtemp(join(tmpdir(), "task-appearance-test-"));
    try {
      await mkdir(join(root, "apps/web/src/components"), { recursive: true });
      await mkdir(join(root, "apps/web/public"), { recursive: true });
      await mkdir(join(root, "node_modules/@yourworkspace"), { recursive: true });
      await cp(join(product, "node_modules/@yourworkspace/tokens"), join(root, "node_modules/@yourworkspace/tokens"), {
        recursive: true,
      });
      await writeFile(join(root, "apps/web/package.json"), JSON.stringify({ name: "@yourtask/web" }));
      await writeFile(
        join(root, "apps/web/src/test.css"),
        ':root{color-scheme:light;color:var(--yws-color-text)}:root[data-theme="dark"]{color-scheme:dark}:root[data-theme="light"]{color-scheme:light}@media(prefers-color-scheme:dark){:root{color:red}}.a:is(.x,.y){color:inherit}:root:not([data-theme=terminal]) .hint{color:orange}:root:not([data-theme=' +
          mode +
          "]) .opposite{color:red}",
      );
      await writeFile(
        join(root, "apps/web/src/components/ThemeSwitcher.tsx"),
        'export function ThemeSwitcher(){throw Error("not materialized")}',
      );
      await writeFile(
        join(root, "apps/web/public/favicon.svg"),
        '<svg><rect fill="var(--yws-brand-tile,#565449)"/><path stroke="var(--yws-brand-foreground,#FFFBF4)"/></svg>',
      );
      execFileSync(
        process.execPath,
        [join(product, "tools/install-appearance.mjs"), "--root", root, "--palette", palette, "--color-mode", mode],
        { stdio: "pipe" },
      );
      const profile = JSON.parse(await readFile(join(root, "installation-appearance.json"), "utf8"));
      assert.equal(profile.palette, palette);
      assert.equal(profile.colorMode, mode);
      assert.equal(profile.brand.tile, tile);
      const css = await readFile(join(root, "apps/web/src/test.css"), "utf8");
      assert(!css.includes("prefers-color-scheme"));
      assert(!css.includes('data-theme="' + (mode === "dark" ? "light" : "dark") + '"'));
      assert(!css.includes("color-scheme:" + (mode === "dark" ? "light" : "dark")));
      assert(css.includes(".a:is(.x,.y)"));
      assert(css.includes(".hint"));
      assert(!css.includes(".opposite"));
      assert(!css.includes("data-theme=terminal"));
      assert((await readFile(join(root, "apps/web/public/favicon.svg"), "utf8")).includes(tile));
      assert.match(await readFile(join(root, "apps/web/src/components/ThemeSwitcher.tsx"), "utf8"), /return null/);
      await assert.rejects(access(join(root, "node_modules/@yourworkspace/tokens/dist/materialize.mjs")));
      const sdk = await readFile(join(root, "node_modules/@yourworkspace/tokens/dist/palettes.js"), "utf8");
      assert(!sdk.includes("brandPalettes"));
      assert(sdk.includes('selectedPalette = "' + palette + '"'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

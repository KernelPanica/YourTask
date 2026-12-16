import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cards = JSON.parse(readFileSync(join(root, "acceptance/cards.json"), "utf8"));
const args = process.argv.slice(2);
const id = args.find((arg) => !arg.startsWith("-"))?.toUpperCase();
const list = args.includes("--list");
const exit = (code, message) => {
  console.error(message);
  process.exit(code);
};

if (
  args.filter((arg) => !arg.startsWith("-")).length > 1 ||
  args.some((arg) => arg.startsWith("-") && !["--list", "--headless"].includes(arg))
) {
  exit(2, "Использование: node scripts/replay-card.mjs [код карточки] [--list | --headless]");
}
if (!id && list) {
  for (const [code, card] of Object.entries(cards)) {
    console.log(`${code}  ${card.title}  [${card.playwright ? "Playwright" : "отчёт"}]`);
  }
  process.exit(0);
}
if (!id || !Object.hasOwn(cards, id)) exit(2, "Укажите код карточки. Чтобы увидеть все коды, передайте --list.");

const card = cards[id];
console.log(`${id}  ${card.title}`);
console.log(`Отчёт: ${join(root, "evidence", card.report)}`);
for (const proof of card.evidence ?? []) console.log(`Доказательства: ${join(root, "evidence", proof)}`);
if (!card.playwright) {
  console.log("Для этой карточки доступен отчёт. Браузерный сценарий не зарегистрирован.");
  process.exit(0);
}
if (card.playwright.scope) console.log(card.playwright.scope);

const { file, config, grep } = card.playwright;
const argv = [join(root, "node_modules/@playwright/test/cli.js"), "test", file];
if (config) argv.push("--config", config);
if (grep) argv.push("--grep", grep);
if (list) argv.push("--list");
else if (!args.includes("--headless")) argv.push("--headed");

const scratch = !list && !config ? mkdtempSync(join(tmpdir(), "yourtask-acceptance-")) : undefined;
const output = resolve(root, "test-results", "acceptance", id);
argv.push("--output", output);
try {
  const result = spawnSync(process.execPath, argv, {
    cwd: root,
    env: {
      ...process.env,
      ...(scratch
        ? { YOURTASK_E2E_DATA_DIR: scratch, YOURTASK_E2E_PORT: process.env.YOURTASK_E2E_PORT ?? "3102" }
        : {}),
    },
    stdio: "inherit",
  });
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

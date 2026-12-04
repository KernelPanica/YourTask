import { appendFileSync } from "node:fs";

export function recordLoadMeasurement(line: string) {
  process.stdout.write(line);
  const path = process.env.YT30_REPORT_PATH;
  if (path) appendFileSync(path, line, { mode: 0o600 });
}

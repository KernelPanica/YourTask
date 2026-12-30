import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { restoreLocale, useRussianLocale } from "./tree-ticket-ui";

test.afterEach(async ({ page }) => restoreLocale(page));

test("ST13 real playable video resumes the same upload after a connection loss; disallowed inert file is refused in UI", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const videoPath = info.outputPath("synthetic-pattern.mp4");
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1280x720:rate=30",
    "-t",
    "3",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-qp",
    "0",
    "-an",
    "-y",
    videoPath,
  ]);
  const original = await readFile(videoPath),
    sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  expect(original.length).toBeGreaterThan(4 * 1024 * 1024);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/login");
  await page.getByRole("link", { name: "Войти через YourSpace" }).click();
  await page.getByLabel("Логин / Login").fill("anna");
  await page.getByLabel("Пароль / Password").fill("yourspace");
  await page.getByRole("button", { name: "Войти / Sign in" }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  await useRussianLocale(page);
  await page.goto("/spaces/test?tab=tickets");
  await page.getByRole("button", { name: "Создать тикет", exact: true }).click();
  await page.getByLabel("Название нового тикета").fill("ST13 synthetic interrupted video");
  await page.getByRole("combobox", { name: "Тип", exact: true }).click();
  await page.getByRole("option", { name: "Баг", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Создать тикет", exact: true }).click();
  await page.getByRole("link", { name: "Открыть тикет", exact: true }).click();
  await expect(page.getByRole("heading", { name: "ST13 synthetic interrupted video", level: 1 })).toBeVisible();
  const key = new URL(page.url()).pathname.split("/").at(-1)!;
  await expect(page.getByRole("region", { name: "Вложения", exact: true })).toBeVisible();
  const input = page.getByLabel("Прикрепить файл", { exact: true });
  await expect(input).toBeAttached();
  let broken = false,
    uploadId = "",
    persistedOffset = 0,
    chunkSize = 0,
    startCount = 0;
  const attempts: { id: string; offset: number; aborted: boolean }[] = [];
  let release!: () => void, retryReached!: () => void;
  const retryGate = new Promise<void>((r) => {
      release = r;
    }),
    retrySeen = new Promise<void>((r) => {
      retryReached = r;
    });
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === `/api/v1/tickets/${key}/uploads`) startCount++;
  });
  await page.route("**/api/v1/uploads/*?offset=*", async (route) => {
    const url = new URL(route.request().url()),
      id = url.pathname.split("/").at(-1)!,
      offset = Number(url.searchParams.get("offset"));
    uploadId = id;
    if (offset > 0 && !broken) {
      const state = await page.request.get(`/api/v1/uploads/${id}`);
      expect(state.status()).toBe(200);
      const session = await state.json();
      persistedOffset = session.offset;
      chunkSize = session.chunkSize;
      expect(persistedOffset).toBe(offset);
      expect(offset).toBeGreaterThan(0);
      expect((await (await page.request.get(`/api/v1/tickets/${key}/attachments`)).json()).items).toHaveLength(0);
      broken = true;
      attempts.push({ id, offset, aborted: true });
      return route.abort("connectionreset");
    }
    attempts.push({ id, offset, aborted: false });
    if (broken && offset === persistedOffset) {
      retryReached();
      await retryGate;
    }
    return route.continue();
  });
  try {
    const resumedRead = page.waitForResponse(
      (r) => r.request().method() === "GET" && new URL(r.url()).pathname === `/api/v1/uploads/${uploadId}`,
    );
    await input.setInputFiles(videoPath);
    await retrySeen;
    const recovered = await resumedRead;
    expect((await recovered.json()).offset).toBe(persistedOffset);
    await expect(page.locator(".upload-row")).toContainText("продолжено после обрыва: 1");
    await page
      .getByRole("region", { name: "Вложения", exact: true })
      .screenshot({ path: info.outputPath("interrupted-resume.png") });
    release();
    const attachments = page.getByRole("region", { name: "Вложения", exact: true });
    const video = attachments.locator("video");
    await expect(video).toHaveCount(1, { timeout: 30_000 });
    expect(broken).toBe(true);
    expect(startCount).toBe(1);
    expect(new Set(attempts.map((a) => a.id)).size).toBe(1);
    expect(attempts.filter((a) => a.offset === 0)).toHaveLength(1);
    expect(attempts.filter((a) => a.offset === persistedOffset)).toHaveLength(2);
    expect(original.length).toBeGreaterThan(chunkSize);
    await page.unroute("**/api/v1/uploads/*?offset=*");
    const listed = await (await page.request.get(`/api/v1/tickets/${key}/attachments`)).json();
    expect(listed.items).toHaveLength(1);
    const item = listed.items[0];
    expect(item.group).toBe("video");
    expect(item.size).toBe(original.length);
    const url = await video.getAttribute("src");
    expect(url).toBeTruthy();
    const bytes = await page.request.get(url!);
    expect(bytes.status()).toBe(200);
    expect(sha(await bytes.body())).toBe(sha(original));
    const range = await page.request.get(url!, { headers: { range: "bytes=0-63" } });
    expect(range.status()).toBe(206);
    expect(await range.body()).toEqual(original.subarray(0, 64));
    await expect
      .poll(() =>
        video.evaluate((v: HTMLVideoElement) => ({
          width: v.videoWidth,
          height: v.videoHeight,
          duration: Math.round(v.duration),
        })),
      )
      .toEqual({ width: 1280, height: 720, duration: 3 });
    await video.evaluate((v: HTMLVideoElement) => v.play());
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    await video.evaluate((v: HTMLVideoElement) => v.pause());
    const beforeDenied = startCount;
    await input.setInputFiles({
      name: "inert-disallowed.exe",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("INERT SYNTHETIC TEST BYTES - NOT AN EXECUTABLE"),
    });
    await expect(attachments.getByText(/«inert-disallowed\.exe»: файлы \.exe прикреплять нельзя/)).toBeVisible();
    expect(startCount).toBe(beforeDenied);
    expect((await (await page.request.get(`/api/v1/tickets/${key}/attachments`)).json()).items).toHaveLength(1);
    await attachments.screenshot({ path: info.outputPath("completed-and-refused.png") });
    expect(errors).toEqual([]);
    await writeFile(
      info.outputPath("proof.json"),
      JSON.stringify(
        {
          key,
          name: item.name,
          size: original.length,
          sha256: sha(original),
          chunkSize,
          persistedOffset,
          attempts,
          startCount,
          disallowedStarted: false,
          decoded: { width: 1280, height: 720, duration: 3 },
          played: true,
          range206: true,
        },
        null,
        2,
      ),
    );
    // Only this test's own uploaded file is removed; the disposable fixture retains its audit.
    const me = await (await page.request.get("/api/v1/me")).json();
    const removed = await page.request.delete(item.url, { headers: { "x-yourtask-csrf": me.csrfToken } });
    expect(removed.status()).toBe(204);
    expect((await (await page.request.get(`/api/v1/tickets/${key}/attachments`)).json()).items).toHaveLength(0);
  } finally {
    release();
    await page.unroute("**/api/v1/uploads/*?offset=*");
  }
});

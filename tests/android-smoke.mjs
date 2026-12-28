// Runs the release build on an emulator: joins a household, lets a partner log a
// chore while the app is closed, and expects a notification saying who, what and how much.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { call, freshDatabase, serve } from "./local-server.mjs";

const APP = "au.choreduel.app";
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1e8 });
const shot = (name) => writeFileSync(`shots/${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1e8 }));
async function until(what, check, tries = 40) {
  for (let i = 0; i < tries; i++) { const v = await check(); if (v) return v; await sleep(1500); }
  throw new Error(`Timed out waiting for ${what}`);
}

mkdirSync("shots", { recursive: true });
const db = await freshDatabase(process.env.DATABASE_URL);
const server = await serve(db, 54321);
try {
  adb("root"); adb("wait-for-device");
  adb("reverse", "tcp:54321", "tcp:54321");
  adb("install", "-r", process.env.APK);
  adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
  adb("shell", "am", "start", "-W", "-n", `${APP}/.MainActivity`);
  const socket = await until("its web view", () => adb("shell", "cat", "/proc/net/unix").match(/webview_devtools_remote_\d+/)?.[0]);
  adb("forward", "tcp:9222", `localabstract:${socket}`);
  const browser = await chromium.connectOverCDP("http://localhost:9222");
  const page = await until("the page", () => browser.contexts()[0]?.pages()[0]);
  await page.getByText("Start a household").click();
  await page.getByLabel("Your name").fill("Kenny");
  await page.getByText("Start the duel").click();
  await page.getByText("What did you get done, Kenny?").waitFor();
  await sleep(2000); shot("1-app");

  const partner = randomUUID();
  const { rows: [{ join_code }] } = await db.query("select join_code from duel.households");
  await call(db, partner, "join_household", { p_code: join_code, p_name: "Agnieszka" });
  await until("the background check to be scheduled", () => adb("shell", "dumpsys", "jobscheduler").includes(`${APP}/androidx.work`));
  await sleep(5000);
  await browser.close();
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await sleep(2000);

  await call(db, partner, "log_chores", { p_items: [{ title: "Mopped the kitchen", category: "KITCHEN", minutes: 25, points: 30 }] });
  const later = Math.floor(Date.now() / 1000) + 20 * 60;  // skip the 15 minute wait
  adb("shell", "settings", "put", "global", "auto_time", "0");
  adb("shell", "date", `@${later}`);
  const seen = await until("the notification", () => {
    for (const [, id] of adb("shell", "dumpsys", "jobscheduler").matchAll(/JOB #u0a\d+\/(\d+):[^\n]*au\.choreduel\.app/g)) {
      try { adb("shell", "cmd", "jobscheduler", "run", "-f", APP, id); } catch { /* already gone */ }
    }
    const text = adb("shell", "dumpsys", "notification", "--noredact");
    return text.includes("Agnieszka logged a chore") && text;
  });
  assert.match(seen, /Mopped the kitchen, 30 points/);
  adb("shell", "cmd", "statusbar", "expand-notifications"); await sleep(2500); shot("2-notification");
  console.log("The notification arrived");
} catch (e) {
  shot("failed");
  console.log(adb("logcat", "-d").split("\n").filter((l) => /AndroidRuntime|choreduel|Capacitor|chromium|WM-|partner-alerts/.test(l)).slice(-120).join("\n"));
  console.log(adb("shell", "dumpsys", "activity", "activities").split("\n").filter((l) => /Resumed/.test(l)).join("\n"));
  throw e;
} finally {
  server.close(); server.closeAllConnections(); await db.end();
}
process.exit(0);

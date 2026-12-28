// Runs the release build on an emulator: joins a household, lets a partner log a
// chore while the app is closed, and expects a notification saying who, what and how much.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { call, freshDatabase, serve } from "./local-server.mjs";

const APP = "au.choreduel.app";
const runs = [];
let look;
const jobs = () => adb("shell", "dumpsys", "jobscheduler").split("\n").filter((l) => /^\s*JOB /.test(l) && l.includes(`${APP}/`)).join("\n");
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1e8 });
const shot = (name) => writeFileSync(`shots/${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1e8 }));
async function until(what, check, tries = 40) {
  for (let i = 0; i < tries; i++) { const v = await check(); if (v) return v; await sleep(1500); }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Playwright can't drive an app's web view, so this talks to its debugger directly. */
async function connect(url) {
  const socket = new WebSocket(url.replace(/\/\/[^/]+/, "//localhost:9222"));
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no; });
  let id = 0; const waiting = new Map();
  socket.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r.result?.result?.value); };
  return (expression) => new Promise((ok) => {
    waiting.set(++id, ok);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  });
}

mkdirSync("shots", { recursive: true });
const db = await freshDatabase(process.env.DATABASE_URL);
const server = await serve(db, 54321);
try {
  adb("root");  // restarts the connection, which takes a moment to settle
  await until("the emulator", () => { try { return adb("shell", "id", "-u").trim() === "0"; } catch { return false; } });
  await sleep(3000);
  adb("reverse", "tcp:54321", "tcp:54321");
  adb("install", "-r", process.env.APK);
  adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS");
  adb("shell", "am", "start", "-W", "-n", `${APP}/.MainActivity`);
  const socket = await until("its web view", () => adb("shell", "cat", "/proc/net/unix").match(/webview_devtools_remote_\d+/)?.[0]);
  adb("forward", "tcp:9222", `localabstract:${socket}`);
  const page = await until("the page", async () => (await (await fetch("http://localhost:9222/json")).json()).find((t) => t.type === "page"));
  const inApp = await connect(page.webSocketDebuggerUrl);
  look = inApp;
  const click = (text) => until(`"${text}"`, () => inApp(`(() => {
    const b = [...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(text)});
    b?.click(); return Boolean(b); })()`));
  await click("Start a household");
  await until("the name box", () => inApp(`(() => {
    const i = document.querySelector("input"); if (!i) return false;
    i.value = "Kenny"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`));
  await sleep(300);
  await click("Start the duel");
  await until("the scoreboard", () => inApp(`document.body.innerText.includes("What did you get done, Kenny?")`));
  await sleep(2000); shot("1-app");
  assert.match(adb("shell", "dumpsys", "window").match(/mCurrentFocus=.*/)[0], new RegExp(APP), "something opened over the app");

  const partner = randomUUID();
  const { rows: [{ join_code }] } = await db.query("select join_code from duel.households");
  await call(db, partner, "join_household", { p_code: join_code, p_name: "Agnieszka" });
  await until("the background check to be scheduled", () => adb("shell", "dumpsys", "jobscheduler").includes(`${APP}/androidx.work`));
  const notified = (text) => () => { const n = adb("shell", "dumpsys", "notification", "--noredact"); return n.includes(text) && n; };
  await until("the partner to show up", () => inApp(`document.body.innerText.includes("Agnieszka")`));
  await call(db, partner, "log_chores", { p_items: [{ title: "Fed the cat", category: "PETS", minutes: 5, points: 4 }] });
  await until("an alert while the app is open", notified("Fed the cat, 4 points"));
  await click("Settings"); await click("Send a test alert");
  await until("the test alert", notified("Notifications work on this phone."));
  console.log("Alerts work while the app is open");
  await sleep(1000);
  adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await sleep(2000);

  if (process.env.PUSH) {
    const member = async () => (await db.query("select push_token from duel.members where name = 'Kenny'")).rows[0].push_token;
    await until("the phone to register for push", member);
    await db.query(`create schema net; create table net.posts (body jsonb);
      create function net.http_post(url text, body jsonb, timeout_milliseconds int) returns bigint
        language sql as 'insert into net.posts values (body); select 1::bigint';
      update duel.config set push_url = 'http://push'`);
    adb("shell", "am", "kill", APP);  // what Android does to an app nobody is using
    await until("the app to be gone", () => { try { return !adb("shell", "pidof", APP).trim(); } catch { return true; } });
    await call(db, partner, "log_chores", { p_items: [{ title: "Walked the dog", category: "PETS", minutes: 30, points: 25 }] });
    const { rows: [{ body }] } = await db.query("select body from net.posts");
    const start = Date.now();
    const sent = await fetch(process.env.PUSH, { method: "POST", body: JSON.stringify(body) });
    console.log("Push function said:", sent.status, await sent.text());
    await until("the instant alert", notified("Walked the dog, 25 points"));
    console.log(`An instant alert reached the closed app in ${((Date.now() - start) / 1000).toFixed(1)} s`);
    await db.query("update duel.config set push_url = null");
  } else console.log("Firebase isn't set up, so instant alerts weren't tried");

  await call(db, partner, "log_chores", { p_items: [{ title: "Mopped the kitchen", category: "KITCHEN", minutes: 25, points: 30 }] });
  const later = Math.floor(Date.now() / 1000) + 20 * 60;  // skip the 15 minute wait
  adb("shell", "settings", "put", "global", "auto_time", "0");
  adb("shell", "date", `@${later}`);
  const seen = await until("the notification", () => {
    for (const [, space, id] of jobs().matchAll(/JOB (?:(\S+?):)?#?@?(?:\S+:)?#?u0a\d+\/(\d+)/g)) {
      const args = ["shell", "cmd", "jobscheduler", "run", "-f", ...(space ? ["-n", space.replace(/^@|@$/g, "")] : []), APP, id];
      try { runs.push(args.slice(3).join(" ") + ": " + adb(...args).trim()); } catch (e) { runs.push(String(e.stderr || e.message).trim()); }
    }
    const text = adb("shell", "dumpsys", "notification", "--noredact");
    return text.includes("Mopped the kitchen, 30 points") && text;
  });
  assert.match(seen, /Agnieszka logged a chore/);
  adb("shell", "cmd", "statusbar", "expand-notifications"); await sleep(2500); shot("2-notification");
  console.log("The notification arrived");
} catch (e) {
  shot("failed");
  if (look) console.log("App:", await Promise.race([look(`JSON.stringify([document.visibilityState, document.hasFocus(), navigator.onLine, performance.now(), document.body.innerText.slice(0, 600)])`), sleep(4000)]));
  console.log("Jobs:\n" + jobs() + "\nForced:\n" + runs.slice(-4).join("\n"));
  console.log("Crashes:", adb("logcat", "-b", "crash", "-d"));
  console.log(adb("logcat", "-d").split("\n").filter((l) => /Capacitor|partner-alerts|PartnerAlerts|WM-WorkerWrapper.*choreduel/.test(l)).slice(-60).join("\n"));
  throw e;
} finally {
  server.close(); server.closeAllConnections(); await db.end();
}
process.exit(0);

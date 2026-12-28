import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { call, freshDatabase } from "./local-server.mjs";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL to a throwaway Postgres database");
let db, ken, ann;
const as = (u, name, args) => call(db, u, name, args);
const chore = (points, title = "Mop") => ({ title, category: "CLEANING", minutes: 20, points });
const log = (u, ...points) => as(u, "log_chores", { p_items: points.map((p) => chore(p)) });
const endWeek = () => db.query("update duel.weeks set ends_at = now() - interval '1 second' where closed_at is null");
const sealed = async () => (await db.query("select sealed_prize from duel.weeks where closed_at is null")).rows[0].sealed_prize;

before(async () => { db = await freshDatabase(url); });
after(() => db.end());
beforeEach(async () => {
  await db.query("truncate duel.households cascade; update duel.config set max_households = 1, daily_ai_limit = 60");
  ken = randomUUID(); ann = randomUUID();
  await as(ken, "create_household", { p_name: "Ken", p_tz: "Australia/Adelaide", p_reset_dow: 0, p_reset_time: "20:00" });
  const { household } = await as(ken, "get_state");
  await as(ann, "join_household", { p_code: household.join_code.toLowerCase(), p_name: "Ann" });
});

test("the week ends at the chosen local time, across daylight saving", async () => {
  const next = async (after, dow = 0, time = "20:00") =>
    (await db.query("select duel.next_reset($1, $2, $3, 'Australia/Adelaide') as t", [after, dow, time])).rows[0].t.toISOString();
  assert.equal(await next("2026-12-28T03:00:00Z"), "2027-01-03T09:30:00.000Z");       // summer, UTC+10:30
  assert.equal(await next("2026-04-01T00:00:00Z"), "2026-04-05T10:30:00.000Z");       // clocks went back that morning
  assert.equal(await next("2027-01-03T09:30:00Z"), "2027-01-10T09:30:00.000Z");       // exactly at reset
  assert.equal(await next("2027-01-03T09:29:00Z"), "2027-01-03T09:30:00.000Z");
});

test("strangers and signed-out callers get nothing", async () => {
  assert.equal(await as(randomUUID(), "get_state"), null);
  await assert.rejects(as(null, "get_state"), /permission denied/);
  await assert.rejects(log(randomUUID(), 5), /NOT_IN_HOUSEHOLD/);
  await assert.rejects(as(randomUUID(), "create_household", { p_name: "X", p_tz: "UTC", p_reset_dow: 0, p_reset_time: "20:00" }), /SERVER_FULL/);
  const { household } = await as(ken, "get_state");
  await assert.rejects(as(randomUUID(), "join_household", { p_code: household.join_code, p_name: "X" }), /HOUSEHOLD_FULL/);
  await assert.rejects(as(randomUUID(), "join_household", { p_code: "AAAAAAAA", p_name: "X" }), /BAD_CODE/);
  const c = await db.connect();
  await c.query("begin; set local role authenticated");
  await assert.rejects(c.query("select * from duel.weeks"), /permission denied/);
  await c.query("rollback");
  await c.query("begin; set local role authenticated");
  await assert.rejects(c.query("select duel.settle_all()"), /permission denied/);
  await c.query("rollback"); c.release();
});

test("a reinstalled phone can take its seat back", async () => {
  await log(ann, 30);
  const { household } = await as(ken, "get_state");
  const phone = randomUUID();
  await as(phone, "join_household", { p_code: household.join_code, p_name: "", p_seat: "B" });
  const s = await as(phone, "get_state");
  assert.equal(s.me, "B"); assert.equal(s.chores[0].points, 30);
  assert.equal(await as(ann, "get_state"), null);
});

test("the prize seals at three, stays secret, and goes to the winner once", async () => {
  for (const t of ["Massage", "Takeaway"]) await as(ken, "add_prize", { p_text: t });
  assert.equal((await as(ken, "get_state")).week.sealed, false);
  await as(ann, "add_prize", { p_text: "Sleep in" });
  const s = await as(ann, "get_state");
  assert.equal(s.week.sealed, true);
  assert.ok(!JSON.stringify(s).includes("sealed_prize"));
  const secret = await sealed();
  await log(ken, 40, 10); await log(ann, 45);
  await endWeek();
  await Promise.all([as(ken, "get_state"), as(ann, "get_state"), db.query("select duel.settle_all()"), as(ken, "get_state")]);
  const { history, week, chores } = await as(ken, "get_state");
  assert.equal(history.length, 1);
  assert.deepEqual([history[0].winner, history[0].score_a, history[0].score_b, history[0].prize], ["A", 50, 45, secret]);
  assert.equal(history[0].best.points, 45);
  assert.equal(week.number, 2); assert.equal(chores.length, 0); assert.equal(week.sealed, true);
  assert.notEqual(await sealed(), secret, "the same prize shouldn't come up twice running");
  await as(ann, "set_claimed", { p_week: history[0].id, p_claimed: true });
  assert.equal((await as(ken, "get_state")).history[0].claimed, true);
});

test("a tie rolls the prize over, and an empty week is skipped", async () => {
  for (const t of ["One", "Two", "Three"]) await as(ken, "add_prize", { p_text: t });
  const secret = await sealed();
  await log(ken, 20); await log(ann, 20); await endWeek();
  let s = await as(ken, "get_state");
  assert.equal(s.history[0].winner, "TIE"); assert.equal(s.history[0].prize, null);
  assert.equal(await sealed(), secret);
  await endWeek(); s = await as(ken, "get_state");
  assert.equal(s.history.length, 1); assert.equal(s.week.number, 2); assert.ok(new Date(s.week.ends_at) > new Date());
});

test("a small pool still pays out at the end", async () => {
  await as(ken, "add_prize", { p_text: "Only one" });
  await log(ann, 5); await endWeek();
  assert.equal((await as(ken, "get_state")).history[0].prize, "Only one");
});

test("challenges settle by agreement, in the middle, or when the week ends", async () => {
  await log(ken, 50, 60, 70);
  const find = async (p) => (await as(ann, "get_state")).chores.find((c) => c.points === p);
  const [x, y, z] = [await find(50), await find(60), await find(70)];
  await assert.rejects(as(ken, "challenge_chore", { p_id: x.id, p_points: 5 }), /CHORE_LOCKED/);
  await assert.rejects(as(ann, "edit_chore", { p_id: x.id, p_title: "x", p_category: "PETS", p_minutes: 1, p_points: 1 }), /CHORE_LOCKED/);
  await assert.rejects(as(ann, "challenge_chore", { p_id: x.id, p_points: 50 }), /TOO_HIGH/);
  for (const c of [x, y, z]) await as(ann, "challenge_chore", { p_id: c.id, p_points: 20 });
  await assert.rejects(as(ken, "edit_chore", { p_id: x.id, p_title: "x", p_category: "PETS", p_minutes: 1, p_points: 90 }), /CHALLENGED/);
  await as(ken, "answer_challenge", { p_id: x.id, p_accept: true });
  await as(ken, "answer_challenge", { p_id: y.id, p_accept: false });
  await assert.rejects(as(ann, "challenge_chore", { p_id: x.id, p_points: 1 }), /CHALLENGED/);
  await endWeek();
  assert.equal((await as(ken, "get_state")).history[0].score_a, 20 + 40 + 45);
});

test("AI scores are remembered, so a raised score shows", async () => {
  const s = await as(ken, "begin_scoring", { p_input: "mopped and dusted" });
  await as(ken, "finish_scoring", { p_id: s.id, p_result: [{ points: 30, reason: "Wet" }, { points: 10, reason: "Dry" }] });
  await as(ken, "log_chores", { p_scoring: s.id, p_items: [{ ...chore(44, "Dust"), ai_index: 1 }, chore(9, "By hand")] });
  const { chores } = await as(ann, "get_state");
  const dust = chores.find((c) => c.title === "Dust"), hand = chores.find((c) => c.title === "By hand");
  assert.deepEqual([dust.points, dust.ai_points, dust.reason], [44, 10, "Dry"]);
  assert.equal(hand.ai_points, null);
  assert.equal((await as(ann, "begin_scoring", { p_input: "dusted" })).recent.length, 2);
});

test("limits hold", async () => {
  await db.query("update duel.config set daily_ai_limit = 1");
  await as(ken, "begin_scoring", { p_input: "mopped" });
  await assert.rejects(as(ann, "begin_scoring", { p_input: "mopped" }), /AI_LIMIT/);
  await assert.rejects(log(ken, 101), /check constraint/);
  await assert.rejects(as(ken, "log_chores", { p_items: [] }), /BAD_ITEMS/);
});

test("changing the crowning day moves this week's end", async () => {
  await as(ann, "update_settings", { p_name: "Annie", p_reset_dow: 5, p_reset_time: "18:30" });
  const s = await as(ken, "get_state");
  assert.equal(s.names.B, "Annie");
  const local = new Date(s.week.ends_at).toLocaleString("en-AU", { timeZone: s.household.tz, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  assert.match(local, /Friday.*18:30/);
});

test("a household can make, use and remove its own categories", async () => {
  await as(ken, "add_category", { p_name: " Coding ", p_emoji: "💻" });
  await assert.rejects(as(ann, "add_category", { p_name: "coding", p_emoji: "🎨" }), /CATEGORY_EXISTS/);
  const [coding] = (await as(ann, "get_state")).categories;
  assert.equal(coding.name, "Coding");
  assert.equal((await as(ann, "begin_scoring", { p_input: "built an app" })).categories[0].id, coding.id);
  await as(ann, "log_chores", { p_items: [{ ...chore(50, "App"), custom_id: coding.id }, chore(5, "Dust")] });
  await assert.rejects(as(ann, "log_chores", { p_items: [{ ...chore(5), custom_id: randomUUID() }] }), /BAD_CATEGORY/);
  await as(ken, "remove_category", { p_id: coding.id });
  let s = await as(ken, "get_state");
  assert.deepEqual(s.categories, []);
  const app = s.chores.find((c) => c.title === "App");
  assert.deepEqual([app.custom.name, app.category], ["Coding", "CLEANING"], "logged chores keep the name");
  assert.equal(s.chores.find((c) => c.title === "Dust").custom, null);
  await as(ann, "edit_chore", { p_id: app.id, p_title: "App", p_category: "PETS", p_minutes: 5, p_points: 50 });
  assert.equal((await as(ken, "get_state")).chores.find((c) => c.id === app.id).custom, null);
  await as(ken, "add_category", { p_name: "Coding", p_emoji: "🎨" });
});

test("Home Assistant can read the score with its token only", async () => {
  await log(ann, 12);
  const { household } = await as(ken, "get_state");
  const s = await as(null, "ha_scoreboard", { p_token: household.ha_token });
  assert.deepEqual([s.leader, s.score_b, s.player_a], ["Ann", 12, "Ken"]);
  await assert.rejects(as(null, "ha_scoreboard", { p_token: randomUUID() }), /BAD_TOKEN/);
});

test("a week can end early, once, and the next one is never tiny", async () => {
  await assert.rejects(as(ken, "end_week_early", { p_week: 1 }), /EMPTY_WEEK/);
  await as(ken, "add_prize", { p_text: "Only one" });
  await log(ken, 10); await log(ann, 30);
  await Promise.all([as(ken, "end_week_early", { p_week: 1 }), as(ann, "end_week_early", { p_week: 1 })]);
  const s = await as(ken, "get_state");
  assert.equal(s.history.length, 1);
  assert.deepEqual([s.history[0].winner, s.history[0].prize, s.week.number, s.chores.length], ["B", "Only one", 2, 0]);
  const days = (new Date(s.week.ends_at) - Date.now()) / 86400_000;
  assert.ok(days > 3 && days <= 10.1, String(days));
});

test("clearing history keeps this week, the prizes and other people's data", async () => {
  await as(ken, "add_prize", { p_text: "Keep me" });
  await log(ken, 10); await endWeek(); await log(ann, 7);
  await assert.rejects(as(randomUUID(), "clear_history"), /NOT_IN_HOUSEHOLD/);
  await as(ann, "clear_history");
  const s = await as(ken, "get_state");
  assert.deepEqual([s.history.length, s.week.number, s.chores.length, s.prizes.length], [0, 2, 1, 1]);
});

test("a phone hears about its partner's chores only, and once", async () => {
  const token = (await as(ken, "get_state")).alert_token;
  await log(ann, 9);
  const first = await as(null, "partner_alerts", { p_token: token });
  assert.deepEqual(first.alerts, [], "the first check only sets the starting point");
  await log(ann, 40); await log(ken, 5);
  const next = await as(null, "partner_alerts", { p_token: token, p_after: first.now });
  assert.deepEqual(next.alerts.map((a) => [a.title, a.body]), [["Ann logged a chore", "Mop, 40 points"]]);
  assert.deepEqual((await as(null, "partner_alerts", { p_token: token, p_after: next.now })).alerts, []);
  await as(ann, "end_week_early", { p_week: 1 });
  assert.equal((await as(null, "partner_alerts", { p_token: token, p_after: next.now })).alerts[0].title, "Week 1 is over");
  const { household } = await as(ken, "get_state");
  await as(randomUUID(), "join_household", { p_code: household.join_code, p_name: "", p_seat: "A" });
  await assert.rejects(as(null, "partner_alerts", { p_token: token }), /BAD_TOKEN/);
});

test("logging chores nudges only the partner's phone, once, and never blocks the log", async () => {
  const phone = "ann-phone-push-address-1";
  const { alert_token } = await as(ann, "get_state");
  const posts = async () => (await db.query("select body from net.posts")).rows.map((r) => r.body.ticket);
  await as(null, "set_push_token", { p_token: alert_token, p_push: phone });
  await assert.rejects(as(null, "set_push_token", { p_token: randomUUID(), p_push: phone }), /BAD_TOKEN/);
  await log(ken, 5);
  assert.equal((await db.query("select 1 from duel.pushes")).rowCount, 0);  // push isn't set up

  await db.query("update duel.config set push_url = 'http://push'");
  await log(ken, 5);  // no net extension here yet, and the chore is still saved
  assert.equal((await as(ken, "get_state")).chores.length, 2);

  await db.query(`create schema net; create table net.posts (body jsonb);
    create function net.http_post(url text, body jsonb, timeout_milliseconds int) returns bigint
      language sql as 'insert into net.posts values (body); select 1::bigint'`);
  try {
    await log(ken, 5, 6);
    await log(ann, 7);  // Ken has no push address
    const [ticket, ...rest] = await posts();
    assert.equal(rest.length, 0);
    await assert.rejects(as(ken, "take_push", { p_ticket: ticket }), /permission denied/);
    assert.equal(await as(null, "take_push", { p_ticket: ticket }), phone);
    assert.equal(await as(null, "take_push", { p_ticket: ticket }), null);

    await as(null, "forget_push_token", { p_push: phone });
    await log(ken, 5);
    assert.equal((await posts()).length, 1);
  } finally {
    await db.query("drop schema net cascade; update duel.config set push_url = null");
  }
});

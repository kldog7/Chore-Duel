// A small stand-in for Supabase, for tests and for running the app on a computer.
// It runs the real migration in a real Postgres, with a pretend sign-in and referee.
//   DATABASE_URL=postgres://... node tests/local-server.mjs
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import pg from "pg";

const dir = new URL("../supabase/migrations/", import.meta.url);

/** Wipes the database at `url` and applies the migrations. Only for a throwaway database. */
export async function freshDatabase(url) {
  const db = new pg.Pool({ connectionString: url });
  await db.query(`
    drop schema if exists duel cascade; drop schema if exists public cascade; create schema public;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    end $$;
    grant usage on schema public to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  for (const f of readdirSync(dir).sort()) await db.query(readFileSync(new URL(f, dir), "utf8"));
  return db;
}

/** Calls a function the way the web API does: as the given role, with the user's id in the claims. */
export async function call(db, user, name, args = {}) {
  const keys = Object.keys(args);
  const values = keys.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
  const c = await db.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${user ? "authenticated" : "anon"}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [user ? JSON.stringify({ sub: user }) : ""]);
    const r = await c.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as out`, values);
    await c.query("commit");
    return r.rows[0].out === "" ? null : r.rows[0].out;
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function session(id) {
  const exp = Math.floor(Date.now() / 1000) + 3600 * 24;
  return {
    access_token: `${b64({ alg: "none" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`,
    token_type: "bearer", expires_in: 86400, expires_at: exp, refresh_token: id,
    user: { id, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
  };
}

function pretendReferee(text) {
  return text.split(/,| and /).map((t) => t.trim()).filter(Boolean).map((t) => ({
    title: t[0].toUpperCase() + t.slice(1), category: /dish|cook/i.test(t) ? "KITCHEN" : /mow|bin/i.test(t) ? "YARD" : "CLEANING",
    minutes: 10 + (t.length % 5) * 10, points: 12 + (t.length % 5) * 9, reason: "Honest work, and nobody else was going to do it.",
  }));
}

export function serve(db, port) {
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      if (process.env.LOG) console.log(new Date().toISOString().slice(11, 19), req.method, req.url, status);
      res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    if (req.method === "OPTIONS") return send(200);
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const path = new URL(req.url, "http://x").pathname;
    let user = null;
    try { user = JSON.parse(Buffer.from(req.headers.authorization.split(".")[1], "base64url")).sub; } catch { /* anonymous */ }
    try {
      if (path === "/auth/v1/signup") return send(200, session(randomUUID()));
      if (path === "/auth/v1/token") return send(200, session(body.refresh_token));
      if (path === "/functions/v1/score") {
        const { id, categories } = await call(db, user, "begin_scoring", { p_input: body.text });
        const chores = pretendReferee(body.text).map((c) => ({
          ...c, custom_id: categories.find((k) => c.title.toLowerCase().includes(k.name.toLowerCase()))?.id ?? null }));
        await call(db, user, "finish_scoring", { p_id: id, p_result: chores });
        return send(200, { scoring_id: id, chores });
      }
      if (path.startsWith("/rest/v1/rpc/")) return send(200, await call(db, user, path.slice(13).replace(/\W/g, ""), body));
      send(404, {});
    } catch (e) { send(400, { message: e.message, error: e.message, code: e.code }); }
  });
  return new Promise((ok) => server.listen(port, () => ok(server)));
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  await serve(await freshDatabase(process.env.DATABASE_URL), 54321);
  console.log("Listening on http://localhost:54321");
}

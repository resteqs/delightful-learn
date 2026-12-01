// Migration 0014 (streak practice dates) on PGlite: practice_dates on the wallet records one ISO
// date per practiced day in wallet_daily_activity, capped at the last 365, and the one-time seed
// reconstructs existing learners' current run (last_active_date + streak_days, skipping frozen
// dates) exactly like the app's calendar reconstruction.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/streak_pglite.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);
const dir = path.join(root, "supabase/migrations");
const migrations = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
assert.ok(migrations.some((f) => f.includes("streak_practice_dates")), "migration 0014 present");

// Learners that exist before the migration are seeded from their current run. (Migration 0002
// backfills a profile for every pre-existing auth.users row, so the fixture upserts over it.)
const U = "00000000-0000-4000-8000-00000000000e";
const FRESH = "00000000-0000-4000-8000-00000000000f";
await db.exec(`insert into auth.users (id, email) values ('${U}', 'old@example.com'), ('${FRESH}', 'fresh@example.com')`);
const seed = (fields) => db.query(
  `insert into public.profiles (id, username, display_name, ${Object.keys(fields).join(", ")})
     values ($1, 'learner', 'Learner', ${Object.keys(fields).map((_, i) => `$${i + 2}`).join(", ")})
     on conflict (id) do update set ${Object.keys(fields).map((k, i) => `${k} = excluded.${k}`).join(", ")}`,
  [U, ...Object.values(fields)]);

for (const file of migrations) {
  if (file.includes("streak_practice_dates")) {
    await seed({
      streak_days: 4, streak_freezes: 1, last_active_date: "2026-11-28",
      streak_frozen_dates: JSON.stringify(["2026-11-26"]),
    });
  }
  await db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
}

const dates = async (uid = U) =>
  (await db.query("select practice_dates from public.profiles where id = $1", [uid])).rows[0].practice_dates;
const activity = (day) => db.query("select public.wallet_daily_activity($1, $2) as r", [U, day]);

// 1. The one-time seed reconstructs the run: four practiced days back from 2026-11-28 with
//    2026-11-26 frozen inside it, so the frozen day is skipped, not invented as practiced.
assert.deepEqual(await dates(), ["2026-11-24", "2026-11-25", "2026-11-27", "2026-11-28"],
  "seeded from the run, frozen day skipped");
assert.deepEqual(await dates(FRESH), [], "no run, no invented history");

// 2. wallet_daily_activity appends the practiced day once per day.
await activity("2026-11-29");
await activity("2026-11-29"); // same day: activity applies once
let row = (await db.query("select streak_days, practice_dates from public.profiles where id = $1", [U])).rows[0];
assert.equal(row.streak_days, 5);
assert.deepEqual(row.practice_dates.slice(-2), ["2026-11-28", "2026-11-29"], "one entry per practiced day");

// 3. The log is capped at the last 365 dates.
const old = (await db.query("select to_char('2025-01-01'::date + g, 'YYYY-MM-DD') as d from generate_series(0, 364) g")).rows.map((r) => r.d);
await db.query("update public.profiles set practice_dates = $1::jsonb, last_active_date = '' where id = $2", [JSON.stringify(old), U]);
await activity("2026-11-29");
row = (await db.query("select practice_dates from public.profiles where id = $1", [U])).rows[0];
assert.equal(row.practice_dates.length, 365);
assert.equal(row.practice_dates.at(-1), "2026-11-29", "the practiced day is the newest entry");
assert.equal(row.practice_dates[0], old[1], "the oldest entry drops off the cap");

// 4. practice_dates is wallet truth: progress meta copies are stripped of it.
assert.ok((await db.query("select public.wallet_meta_keys() as keys")).rows[0].keys.includes("practice_dates"));

console.log("ok  streak practice dates migration");

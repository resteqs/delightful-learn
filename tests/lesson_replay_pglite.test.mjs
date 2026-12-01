// Migration 0012 (lesson replay XP) on PGlite: finishing a fully passed lesson again pays a flat 5 XP once per
// lesson per UTC day, never for skip-finished lessons, never as a quest win, and claim_rewards is untouched.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/lesson_replay_pglite.test.mjs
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
const migrations = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
for (const file of migrations) await db.exec(fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8"));
assert.ok(migrations.some((f) => f.includes("lesson_replay_xp")), "migration 0012 present");

const U = "00000000-0000-4000-8000-000000000001";
const V = "00000000-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000001";
const UNRANKED = "cccccccc-0000-4000-8000-000000000002";
const content = { schema_version: 1, cards: [], districts: [
  { id: "M0", steps: [{ id: "a1", kind: "mcq", correct_index: 0 }, { id: "a2", kind: "code" }, { id: "b1", kind: "bet" }],
    lessons: [{ id: "L1", step_ids: ["a1", "a2"] }, { id: "L2", step_ids: ["b1"] }] },
] };
await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'u@example.com', '{\"username\": \"learner\"}')", [U]);
await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'v@example.com', '{\"username\": \"stranger\"}')", [V]);
await db.query(`insert into public.courses (id, slug, title, creator_id, invite_code, content) values ($1, 'replay', 'Replay', $2, 'RPLYQZ', $3)`, [C, U, content]);
await db.query(`insert into public.courses (id, slug, title, creator_id, invite_code, content) values ($1, 'unranked', 'Unranked', $2, 'UNRKQZ', $3)`, [UNRANKED, U, content]);
for (const course of [C, UNRANKED]) {
  await db.query("insert into public.course_members (course_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing", [course, U]);
}
await db.query("insert into public.reward_courses (course_id, content_sha) values ($1, public.course_content_sha($2::jsonb)) on conflict (course_id) do nothing", [C, content]);

const as = (sql, params = [], uid = U) => db.transaction(async (tx) => {
  await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true);`);
  return tx.query(sql, params);
});
const claim = async (claims) => (await as("select public.claim_rewards($1::uuid, $2::jsonb) as r", [C, JSON.stringify(claims)])).rows[0].r;
const replay = async (lesson, course = C, uid = U) => (await as("select public.claim_lesson_replay($1::uuid, $2) as r", [course, lesson], uid)).rows[0].r;
const saveEvents = (events) => db.query(`insert into public.course_progress (course_id, user_id, completed_events) values ($1, $2, $3::jsonb)
  on conflict (course_id, user_id) do update set completed_events = excluded.completed_events`, [C, U, JSON.stringify(events)]);
const profile = async () => (await db.query("select xp, daily_xp, weekly_xp, gems from public.profiles where id = $1", [U])).rows[0];
const wins = async () => Number((await db.query("select public.reward_quest_wins($1, public.utc_today()) as w", [U])).rows[0].w);
const rejects = async (promise, pattern) => {
  try { await promise; } catch (err) { assert.match(String(err.message), pattern); return; }
  assert.fail("expected rejection " + pattern);
};

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok", name); };

await test("membership, unknown lessons and unranked courses", async () => {
  await rejects(replay("L1", C, V), /Not a member/);
  await rejects(replay("nope"), /Unknown lesson/);
  assert.equal((await replay("L1", UNRANKED)).status, "unranked");
});

await test("a lesson that is not fully passed pays nothing", async () => {
  await saveEvents(["step-b1"]);
  assert.equal((await replay("L2")).status, "not_passed");
  await claim([{ id: "claim_b1_000", kind: "step", step_id: "b1", combo: 0 }]);
  await saveEvents(["step-b1", "step-a1", "skip-a2"]);
  await claim([{ id: "claim_a1_000", kind: "step", step_id: "a1", combo: 0 }]);
  await db.query("select public.record_code_skip($1, 'a2')", [C]).catch(() => {});
  const res = await replay("L1");
  assert.equal(res.status, "not_passed", "a skipped code exercise never pays a replay");
  assert.equal(Number(res.gained), 0);
});

await test("a passed lesson pays a flat 5 XP once per day, keyed by its canonical id", async () => {
  const before = await profile();
  const winsBefore = await wins();
  // Boost and combo do not apply to the replay award.
  await db.query("update public.profiles set xp_boost_until = now() + interval '10 minutes', xp_boost_pct = 300, xp_boost_mult = 3 where id = $1", [U]);
  const res = await replay("L2");
  assert.equal(res.status, "ok");
  assert.equal(Number(res.gained), 5);
  assert.equal(res.lesson_id, "L2");
  const after = await profile();
  assert.equal(Number(after.xp) - Number(before.xp), 5);
  assert.equal(Number(after.daily_xp) - Number(before.daily_xp), 5);
  assert.equal(Number(after.weekly_xp) - Number(before.weekly_xp), 5);
  assert.equal(Number(after.gems), Number(before.gems), "no per-award gem");
  assert.equal(await wins(), winsBefore, "not a quest win");
  assert.equal((await replay("L2")).status, "duplicate");
  assert.equal((await replay("b1")).status, "duplicate", "first-step alias is the same lesson");
  assert.equal(Number((await profile()).xp), Number(after.xp));
});

await test("the replay row counts toward course XP and resets the next day", async () => {
  const res = await claim([]);
  const ledgerXp = Number((await db.query("select coalesce(sum(xp), 0) as x from public.reward_ledger where user_id = $1 and course_id = $2", [U, C])).rows[0].x);
  assert.equal(Number(res.course_xp), ledgerXp);
  assert.equal(res.results.length, 0, "claim_rewards keeps its contract");
  await db.query("update public.reward_ledger set activity_date = activity_date - 1, claim_key = replace(claim_key, public.utc_today()::text, (public.utc_today() - 1)::text) where user_id = $1 and kind = 'replay'", [U]);
  assert.equal((await replay("L2")).status, "ok", "a new UTC day pays again");
});

await test("clients can't call the helpers or write replay rows", async () => {
  await rejects(as("select public.wallet_earn_flat_xp($1, public.utc_today(), 500)", [U]), /permission denied/);
  await rejects(as("select public.reward_steps_passed($1, $2, '[\"b1\"]'::jsonb)", [U, C]), /permission denied/);
  await rejects(as("insert into public.reward_ledger (user_id, claim_key, kind, activity_date) values ($1, 'replay:x', 'replay', current_date)", [U]), /permission denied/);
  await rejects(as("select public.claim_lesson_replay($1::uuid, 'L2')", [C], "00000000-0000-4000-8000-0000000000ff"), /Not a member|Authentication/);
});

console.log(`${passed} passed`);

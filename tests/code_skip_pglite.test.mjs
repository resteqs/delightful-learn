// Migration 0011 (skippable code steps) on PGlite: a saved skip-<id> marker finishes a lesson for the
// chest and the lesson record, record_code_skip writes that record once, and nothing pays twice.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/code_skip_pglite.test.mjs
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
assert.ok(migrations.some((f) => f.includes("code_step_skips")), "migration 0011 present");

const U = "00000000-0000-4000-8000-000000000001";
const C = "cccccccc-0000-4000-8000-000000000001";
const content = { schema_version: 1, cards: [], districts: [
  { id: "M0", steps: [{ id: "a1", kind: "mcq", correct_index: 0 }, { id: "a2", kind: "code" }, { id: "a3", kind: "live_lab" }],
    lessons: [{ id: "L1", step_ids: ["a1", "a2"] }, { id: "L2", step_ids: ["a3"] }] },
] };
await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'u@example.com', '{\"username\": \"learner\"}')", [U]);
await db.query(`insert into public.courses (id, slug, title, creator_id, invite_code, content) values ($1, 'skip', 'Skip', $2, 'SKIPQZ', $3)`, [C, U, content]);
await db.query("insert into public.course_members (course_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing", [C, U]);
await db.query("insert into public.reward_courses (course_id, content_sha) values ($1, public.course_content_sha($2::jsonb)) on conflict (course_id) do nothing", [C, content]);

const as = (sql, params = [], uid = U) => db.transaction(async (tx) => {
  await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true);`);
  return tx.query(sql, params);
});
const claim = async (claims) => (await as("select public.claim_rewards($1::uuid, $2::jsonb) as r", [C, JSON.stringify(claims)])).rows[0].r;
const skip = async (step) => (await as("select public.record_code_skip($1::uuid, $2) as r", [C, step])).rows[0].r;
// Fixture write (the client's own save path is covered by the RLS suite).
const saveEvents = (events) => db.query(`insert into public.course_progress (course_id, user_id, completed_events) values ($1, $2, $3::jsonb)
  on conflict (course_id, user_id) do update set completed_events = excluded.completed_events`, [C, U, JSON.stringify(events)]);
const done = async (ids) => (await db.query("select public.reward_steps_done($1, $2, $3::jsonb) as r", [U, C, JSON.stringify(ids)])).rows[0].r;
const ledger = async (kind) => (await db.query("select claim_key from public.reward_ledger where user_id = $1 and kind = $2 order by id", [U, kind])).rows.map((r) => r.claim_key);
const rejects = async (promise, pattern) => {
  try { await promise; } catch (err) { assert.match(String(err.message), pattern); return; }
  assert.fail("expected rejection " + pattern);
};

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok", name); };

await test("step a1 claimed, a2 not: lesson open", async () => {
  await saveEvents(["step-a1"]);
  await claim([{ id: "claim_a1_000", kind: "step", step_id: "a1", combo: 1 }]);
  assert.equal(await done(["a1", "a2"]), false);
  await rejects(claim([{ id: "chest_L1_000", kind: "chest", lesson_id: "L1" }]).then((r) => {
    if (r.results?.[0]?.status !== "ok") throw new Error(r.results?.[0]?.reason || "Finish every step");
  }), /Finish every step/);
});

await test("record_code_skip needs the saved marker and a code step", async () => {
  await rejects(skip("a2"), /Save the skip before recording it/);
  await rejects(skip("a1"), /Only code exercises and labs/);
  await rejects(skip("zz"), /Unknown step/);
});

await test("saved skip finishes the lesson; record written once; labs count as skippable", async () => {
  await saveEvents(["step-a1", "skip-a2", "skip-a3"]);
  assert.equal(await done(["a1", "a2"]), true);
  assert.equal(await done(["a3"]), true, "skip markers count for code steps and labs");
  assert.deepEqual((await skip("a2")).lessons, ["L1"]);
  assert.deepEqual((await skip("a2")).lessons, [], "idempotent");
  assert.deepEqual(await ledger("lesson"), [`lesson:${C}:L1`]);
  assert.equal((await db.query("select coalesce(sum(xp), 0)::int as xp from public.reward_ledger where user_id = $1 and kind = 'lesson'", [U])).rows[0].xp, 0);
  const labSkip = await skip("a3");
  assert.deepEqual(labSkip.lessons, ["L2"], "the skipped lab finishes its own lesson");
  assert.equal((await db.query("select coalesce(sum(xp), 0)::int as xp from public.reward_ledger where user_id = $1 and kind = 'lesson'", [U])).rows[0].xp, 0);
});

await test("chest opens once for the skip-finished lesson", async () => {
  const first = await claim([{ id: "chest_L1_001", kind: "chest", lesson_id: "L1" }]);
  assert.equal(first.results[0].status, "ok");
  const again = await claim([{ id: "chest_L1_002", kind: "chest", lesson_id: "L1" }]);
  assert.equal(again.results[0].status, "duplicate");
});

await test("passing the code later pays the step once and no second lesson record", async () => {
  await saveEvents(["step-a1", "skip-a2", "step-a2"]);
  const paid = await claim([{ id: "claim_a2_000", kind: "step", step_id: "a2", combo: 1 }]);
  assert.equal(paid.results[0].status, "ok");
  assert.ok(Number(paid.results[0].gained) > 0, "step XP paid");
  const dup = await claim([{ id: "claim_a2_001", kind: "step", step_id: "a2", combo: 1 }]);
  assert.equal(dup.results[0].status, "duplicate");
  assert.deepEqual(await ledger("lesson"), [`lesson:${C}:L1`, `lesson:${C}:L2`]);
  assert.equal((await ledger("chest")).length, 1);
});

console.log(`${passed} passed`);

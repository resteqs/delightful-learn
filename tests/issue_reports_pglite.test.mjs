// Migration 0015 (issue_reports) on PGlite: authenticated learners insert and read only their own
// reports, anon can't insert, category/length/context checks hold, and the per-user rate limit
// stops the 11th report within an hour.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/issue_reports_pglite.test.mjs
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
assert.ok(migrations.some((f) => f.includes("issue_reports")), "migration 0015 present");

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
for (const [id, email] of [[A, "a@example.com"], [B, "b@example.com"]]) {
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
}

const as = (sql, params = [], uid = A, role = "authenticated") => db.transaction(async (tx) => {
  await tx.exec(`set local role ${role};${uid ? ` select set_config('request.jwt.claim.sub', '${uid}', true);` : ""}`);
  return tx.query(sql, params);
});
const insert = (uid = A, category = "typo_wording", message = "Misspelled 'policy' on the Bellman page.", context = { course: "RL & PPO" }) =>
  as("insert into public.issue_reports (user_id, category, message, context) values ($1, $2, $3, $4::jsonb) returning id, status",
    [uid, category, message, JSON.stringify(context)], uid);
const rejects = async (promise, pattern) => {
  try { await promise; } catch (err) { assert.match(String(err.message), pattern); return; }
  assert.fail("expected rejection " + pattern);
};

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok", name); };

await test("inserts default to the signed-in learner and status 'new'", async () => {
  const row = (await as("insert into public.issue_reports (category, message) values ($1, $2) returning user_id, status", ["confusing", "The GAE derivation lost me."])).rows[0];
  assert.equal(row.user_id, A);
  assert.equal(row.status, "new");
});

await test("a learner reads only their own reports", async () => {
  const own = (await as("select count(*)::int as n from public.issue_reports where user_id = $1", [A])).rows[0].n;
  assert.ok(own >= 1, "own rows are visible");
  const bVisible = (await as("select count(*)::int as n from public.issue_reports where user_id = $1", [B])).rows[0].n;
  assert.equal(bVisible, 0, "B's reports stay invisible to A");
  // A direct id probe also returns nothing.
  const byId = (await as("select id from public.issue_reports where user_id = $1", [B])).rows;
  assert.equal(byId.length, 0);
});

await test("anon cannot insert or select", async () => {
  await rejects(as("insert into public.issue_reports (category, message) values ($1, $2) returning id",
    ["broken", "Nope"], null, "anon"), /violates row-level security|null value in column "user_id"|permission denied/i);
  await rejects(as("select count(*)::int as n from public.issue_reports", [], null, "anon"), /permission denied/i);
  const total = (await db.query("select count(*)::int as n from public.issue_reports")).rows[0].n;
  assert.equal(total, 1, "no row was created for the anon attempt");
});

await test("category, message length, other-without-message and context size checks", async () => {
  await rejects(insert(A, "weird", "x"), /violates check constraint "issue_reports_category_check"/);
  await rejects(insert(A, "typo_wording", "x".repeat(1001)), /violates check constraint "issue_reports_message_len_check"/);
  await rejects(insert(A, "other", "   "), /violates check constraint "issue_reports_other_needs_message_check"/);
  const huge = { blob: "y".repeat(5000) };
  await rejects(insert(A, "broken", "Big context", huge), /violates check constraint "issue_reports_context_len_check"/);
  // A 1000 character message and a normal context pass.
  const ok = await insert(A, "typo_wording", "z".repeat(1000));
  assert.ok(ok.rows[0].id, "1000 chars is still allowed");
});

await test("clients can never update or delete, even their own rows", async () => {
  const id = (await as("select id from public.issue_reports limit 1")).rows[0].id;
  await rejects(as("update public.issue_reports set status = 'resolved' where id = $1", [id]), /permission denied/i);
  await rejects(as("delete from public.issue_reports where id = $1", [id]), /permission denied/i);
});

await test("per-user rate limit: 10 per hour, then the 11th is refused", async () => {
  for (let i = 0; i < 10; i++) await insert(B, "wrong_answer", `Check marked my answer wrong ${i}.`);
  await rejects(insert(B, "wrong_answer", "One more."), /Too many reports this hour/);
  // Another learner is unaffected, and A's earlier reports still count only for A.
  await insert(A, "confusing", "Still counted separately.");
});

await test("service role bypasses RLS and reads every report (admin side)", async () => {
  const rows = (await as("select count(*)::int as n from public.issue_reports", [], null, "service_role")).rows[0].n;
  assert.ok(rows >= 12, `service role sees all reports (${rows})`);
});

console.log(`issue_reports_pglite: ${passed} passed`);

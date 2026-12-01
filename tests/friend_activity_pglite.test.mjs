// friend_activity (migration 0016): the "a friend finished a unit" feed.
//
//   * Only the actor inserts their own completion, idempotent per user and unit.
//   * Rows are unreadable through the table (no grants, RLS, no select policy).
//   * friend_feed(p_since) returns only accepted friends' rows, newer than the cursor.
//   * Reads prune rows older than 30 days.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/friend_activity_pglite.test.mjs
//
// tests/test_supabase_rls.py runs this with the other PGlite suites when PGLITE_MODULE is set.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modulePath = process.env.PGLITE_MODULE;
const { PGlite } = await import(modulePath ? pathToFileURL(modulePath).href : "@electric-sql/pglite");
const db = new PGlite();

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`);
const migrations = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
for (const file of migrations) await db.exec(fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8"));
console.log(`applied ${migrations.length} migrations`);

const users = {};
async function signUp(name) {
  const id = `00000000-0000-4000-8000-${String(Object.keys(users).length + 1).padStart(12, "0")}`;
  await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, `${name}@example.com`, { username: name }]);
  users[name] = id;
  return id;
}
const as = (name, sql, params = []) => db.transaction(async (tx) => {
  await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${users[name] || ""}', true);`);
  return tx.query(sql, params);
});
const rpc = async (name, fn, args = {}) => {
  const keys = Object.keys(args);
  return (await as(name, `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, keys.map((k) => args[k]))).rows[0].r;
};
const rejects = (promise, pattern, label) => assert.rejects(promise, (err) => { assert.match(String(err.message), pattern, label); return true; }, label);
const su = async (sql, params = []) => (await db.query(sql, params)).rows;

let passed = 0;
const test = async (label, fn) => { await fn(); passed += 1; console.log("ok -", label); };

const steps = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, kind: "bet" }));
const content = { schema_version: 1, districts: [{ id: "M1", steps, lessons: [{ id: "L1", step_ids: ["s0", "s1"] }] }], cards: [] };

for (const name of ["ann", "ben", "cy", "dee"]) await signUp(name);
await su("update public.profiles set display_name = 'Ann' where username = 'ann'");
const courseId = (await rpc("ann", "create_course", { p_title: "RL course", p_description: "", p_content: content })).id;

// ann and ben are friends (consent through the link token); cy and dee are strangers to them.
const token = await rpc("ann", "my_friend_token");
await rpc("ben", "accept_friend_link", { p_username: "ann", p_token: token });
const tokenCy = await rpc("cy", "my_friend_token");
await rpc("dee", "accept_friend_link", { p_username: "cy", p_token: tokenCy });

await test("the actor records their own unit completion, idempotently", async () => {
  await rpc("ann", "record_unit_completed", { p_course_id: courseId, p_unit_id: "M1", p_unit_title: "Value Functions & Bellman" });
  await rpc("ann", "record_unit_completed", { p_course_id: courseId, p_unit_id: "M1", p_unit_title: "Value Functions & Bellman" });
  const rows = await su("select unit_id, unit_title, kind from public.friend_activity where actor_id = $1", [users.ann]);
  assert.equal(rows.length, 1, "one row per user and unit");
  assert.deepEqual(rows[0], { unit_id: "M1", unit_title: "Value Functions & Bellman", kind: "unit_completed" });
});

await test("the table itself is unreadable, even for the actor", async () => {
  for (const name of ["ann", "ben", "cy"]) {
    await rejects(as(name, "select * from public.friend_activity"), /permission denied/, `select as ${name}`);
  }
  await rejects(as("ann", "insert into public.friend_activity (actor_id, kind, course_id, unit_id) values (auth.uid(), 'unit_completed', $1, 'M9')", [courseId]),
    /permission denied/, "direct insert");
});

await test("friends read the event through friend_feed, strangers do not", async () => {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const feed = await rpc("ben", "friend_feed", { p_since: since });
  assert.equal(feed.length, 1, "the friend sees one event");
  assert.deepEqual(Object.keys(feed[0]).sort(),
    ["course_id", "created_at", "display_name", "kind", "unit_id", "unit_title", "username"]);
  assert.equal(feed[0].username, "ann");
  assert.equal(feed[0].display_name, "Ann");
  assert.equal(feed[0].unit_title, "Value Functions & Bellman");
  assert.deepEqual(await rpc("cy", "friend_feed", { p_since: since }), [], "a stranger sees nothing");
  assert.deepEqual(await rpc("dee", "friend_feed", { p_since: since }), [], "another stranger sees nothing");
  assert.deepEqual(await rpc("ann", "friend_feed", { p_since: since }), [], "the actor's own feed stays quiet");
});

await test("the cursor skips older events and reads prune 30 day old rows", async () => {
  await su(`insert into public.friend_activity (actor_id, kind, course_id, unit_id, unit_title, created_at)
            values ($1, 'unit_completed', $2, 'M0', 'RL Fundamentals', now() - interval '31 days')`, [users.ann, courseId]);
  const fresh = await rpc("ben", "friend_feed", { p_since: new Date().toISOString() });
  assert.equal(fresh.length, 0, "a cursor after the event hides it");
  const kept = await su("select count(*)::int as n from public.friend_activity");
  assert.equal(kept[0].n, 1, "the feed read pruned the expired row");
  const window = await rpc("ben", "friend_feed", { p_since: new Date(Date.now() - 24 * 3600 * 1000).toISOString() });
  assert.equal(window.length, 1, "yesterday's cursor still finds the fresh row");
});

await test("unauthenticated calls are rejected", async () => {
  await rejects(db.transaction(async (tx) => {
    await tx.exec("set local role authenticated; select set_config('request.jwt.claim.sub', '', true);");
    return tx.query("select public.friend_feed(now() - interval '1 day')");
  }), /Authentication required/, "feed without a session");
});

console.log(`friend_activity: ${passed} passed`);

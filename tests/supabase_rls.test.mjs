// Applies every migration in supabase/migrations to PGlite (Postgres in WASM) on a minimal
// Supabase stand-in (auth schema, anon/authenticated roles, default grants), then checks RLS
// isolation, friend consent and the server-owned wallet.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/supabase_rls.test.mjs
//
// tests/test_supabase_rls.py runs this when PGLITE_MODULE is set (or @electric-sql/pglite resolves).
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
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  -- Supabase's default privileges: new public tables/functions are granted to the API roles.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);

const course = {
  schema_version: 1,
  districts: [
    { id: "M0", steps: [{ id: "a1", kind: "mcq" }, { id: "a2", kind: "code", xp: 9999 }, { id: "a3", kind: "live_lab" }],
      lessons: [{ id: "L1", step_ids: ["a1", "a2"] }, { id: "L2", step_ids: ["a3"] }] },
    { id: "M4", steps: [{ id: "b1", kind: "debrief" }], lessons: [{ id: "L3", step_ids: ["b1"] }] },
  ],
  cards: [{ card_id: "c1", module: "M0" }, { card_id: "c2", module: "M0" }],
};

const migrations = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
const LEGACY = "aaaaaaaa-0000-4000-8000-000000000009";
const LEGACY_FRIEND = "aaaaaaaa-0000-4000-8000-00000000000a";
const LEGACY_COURSE = "bbbbbbbb-0000-4000-8000-000000000001";
for (const file of migrations) {
  if (file.includes("000006")) await seedLegacy();
  const sql = fs.readFileSync(path.join(root, "supabase/migrations", file), "utf8");
  if (file.includes("000009")) {
    // The legacy course must be an approved revision before 0009's marker backfill runs,
    // otherwise its step and chest markers never reach the ledger and would pay twice.
    const at = sql.indexOf("-- 6. Legacy backfill");
    await db.exec(sql.slice(0, at));
    await db.exec(`insert into public.reward_courses (course_id, content_sha)
                   values ('${LEGACY_COURSE}',
                           public.course_content_sha((select content from public.courses where id = '${LEGACY_COURSE}')))
                   on conflict (course_id) do nothing`);
    await db.exec(sql.slice(at));
  } else {
    await db.exec(sql);
  }
}
console.log(`applied ${migrations.length} migrations: ${migrations.join(", ")}`);

// Live-like data from before 0006: XP-era achievements, finished steps, a one-way friendship.
async function seedLegacy() {
  await db.exec(`
    insert into auth.users (id, email) values ('${LEGACY}', 'legacy@example.com'), ('${LEGACY_FRIEND}', 'lf@example.com');
    update public.profiles set achievements = '["first_step"]'::jsonb, xp = 40 where id = '${LEGACY}';
    insert into public.friendships (user_id, friend_id) values ('${LEGACY}', '${LEGACY_FRIEND}');
    insert into public.courses (id, slug, title, creator_id, invite_code, content)
    values ('${LEGACY_COURSE}', 'legacy', 'Legacy', '${LEGACY}', 'LEGACY', '${JSON.stringify(course)}');
    insert into public.course_members (course_id, user_id, role) values ('${LEGACY_COURSE}', '${LEGACY}', 'owner');
    insert into public.course_progress (course_id, user_id, xp, completed_events)
    values ('${LEGACY_COURSE}', '${LEGACY}', 30, '["step-a1", "ach-combo_3", "chest-L1", "study-2026-11-20"]');
  `);
}

const users = {};
async function signUp(name) {
  const id = `00000000-0000-4000-8000-${String(Object.keys(users).length + 1).padStart(12, "0")}`;
  await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)",
    [id, `${name}@example.com`, { username: name }]);
  users[name] = id;
  return id;
}

// Runs fn as `authenticated` with auth.uid() = the user, inside a transaction that is rolled back on error.
async function as(name, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${users[name] || ""}', true);`);
    return tx.query(sql, params);
  });
}
async function asAnon(sql) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role anon; select set_config('request.jwt.claim.sub', '', true);");
    return tx.query(sql);
  });
}
const rpc = async (name, fn, args = {}) => {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  return (await as(name, sql, keys.map((k) => args[k]))).rows[0].r;
};
async function rejects(promise, pattern, label) {
  await assert.rejects(promise, (err) => {
    assert.match(String(err.message), pattern, label);
    return true;
  }, label);
}

let passed = 0;
async function test(label, fn) {
  await fn();
  passed += 1;
  console.log("ok -", label);
}

const today = (await db.query("select (now() at time zone 'utc')::date::text as d")).rows[0].d;

await test("profiles.meta trigger function pins its search_path", async () => {
  const fn = await db.query(
    "select proconfig, pg_get_functiondef(oid) as def from pg_proc where proname = 'ensure_profile_meta_object'");
  assert.equal(fn.rows.length, 1);
  assert.match(String(fn.rows[0].proconfig), /search_path=(''|""|""")/,
    "ensure_profile_meta_object must set search_path = ''");
  assert.match(String(fn.rows[0].def), /SET search_path TO ''/i);
});



await signUp("alice");
await signUp("bob");
await signUp("carol");
await signUp("mallory");
await db.exec(`update public.profiles set display_name = 'Alice' where username = 'alice'`);

const created = await rpc("alice", "create_course", { p_title: "Test course", p_description: "", p_content: course });
const courseId = created.id;
const course2 = (await rpc("alice", "create_course", { p_title: "Second course", p_description: "", p_content: course })).id;
await rpc("bob", "join_course_by_code", { p_code: created.invite_code });
await rpc("mallory", "join_course_by_code", { p_code: created.invite_code });
// Rewards pay only from approved revisions (0009): approve both test courses, as the other PGlite suites do.
await db.query(`insert into public.reward_courses (course_id, content_sha)
                 values ($1, public.course_content_sha($3::jsonb)), ($2, public.course_content_sha($3::jsonb))
                 on conflict (course_id) do nothing`, [courseId, course2, course]);

await test("anon reads nothing", async () => {
  await rejects(asAnon("select * from public.profiles"), /permission denied/, "anon profiles");
  await rejects(asAnon("select * from public.reward_ledger"), /permission denied/, "anon ledger");
  await rejects(asAnon("select public.claim_rewards(null, '[]')"), /permission denied/, "anon rpc");
});

await test("a course mate who is not a friend cannot read the profile or the membership rows", async () => {
  const seen = await as("mallory", "select id from public.profiles");
  assert.deepEqual(seen.rows.map((r) => r.id), [users.mallory]);
  const members = await as("mallory", "select user_id from public.course_members where course_id = $1", [courseId]);
  assert.deepEqual(members.rows.map((r) => r.user_id), [users.mallory]);
  const friends = await rpc("mallory", "get_friend_profiles");
  assert.deepEqual(friends, []);
  const lookup = await rpc("mallory", "find_user_by_username", { p_username: "alice" });
  assert.deepEqual(lookup, { username: "alice" }, "handle lookup reveals nothing else");
  await rejects(as("mallory", "select public.shares_course_with($1)", [users.alice]), /permission denied/, "probe");
});

await test("a stranger cannot friend without consent; a request needs acceptance", async () => {
  const res = await rpc("mallory", "send_friend_request", { p_username: "alice" });
  assert.equal(res.status, "requested");
  assert.equal(res.xp, undefined, "no stats before consent");
  await rejects(as("mallory", "insert into public.friendships (user_id, friend_id) values ($1, $2)", [users.mallory, users.alice]),
    /permission denied/, "direct insert");
  await rejects(as("mallory", "insert into public.friend_requests (from_id, to_id) values ($1, $2)", [users.mallory, users.bob]),
    /permission denied/, "direct request insert");
  await rejects(rpc("mallory", "accept_friend_link", { p_username: "alice", p_token: "0".repeat(32) }),
    /no longer valid/, "a guessed token never befriends");
  assert.deepEqual(await rpc("mallory", "get_friend_profiles"), []);
  const inbox = await rpc("alice", "list_friend_requests");
  assert.deepEqual(inbox.incoming.map((r) => r.username), ["mallory"]);
  await rpc("alice", "respond_friend_request", { p_username: "mallory", p_accept: false });
  assert.deepEqual((await rpc("alice", "list_friend_requests")).incoming, []);
  assert.deepEqual(await rpc("mallory", "get_friend_profiles"), []);
});

await test("the target's own friend-link token counts as consent", async () => {
  const token = await rpc("alice", "my_friend_token");
  assert.match(token, /^[a-f0-9]{32}$/);
  await rejects(as("bob", "select token from public.friend_link_tokens"), /permission denied/, "tokens are private");
  const res = await rpc("bob", "accept_friend_link", { p_username: "alice", p_token: token });
  assert.equal(res.status, "friends");
  assert.equal(res.display_name, "Alice");
  const bobSees = await rpc("bob", "get_friend_profiles");
  assert.deepEqual(bobSees.map((f) => f.username), ["alice"]);
  assert.deepEqual(Object.keys(bobSees[0]).sort(), ["current_step_id", "display_name", "id", "mascot_accessory",
    "mascot_color", "mascot_effect", "mascot_shape", "streak_days", "streak_on_ice", "username", "weekly_xp", "xp"]);
  assert.equal((await as("bob", "select * from public.profiles where id = $1", [users.alice])).rows.length, 0,
    "friends still can't select the raw row (gems, wallet)");
  const rotated = await rpc("alice", "rotate_friend_token");
  await rejects(rpc("carol", "accept_friend_link", { p_username: "alice", p_token: token }),
    /no longer valid/, "a rotated link no longer befriends");
  assert.notEqual(rotated, token);
  await rpc("carol", "send_friend_request", { p_username: "alice" });
  const mutual = await rpc("alice", "send_friend_request", { p_username: "carol" });
  assert.equal(mutual.status, "friends", "asking back accepts the pending request");
});

await test("legacy one-way friendships became pending requests", async () => {
  const edges = (await db.query("select count(*)::int as n from public.friendships where user_id = $1 or friend_id = $1", [LEGACY])).rows[0].n;
  assert.equal(edges, 0);
  const req = (await db.query("select count(*)::int as n from public.friend_requests where from_id = $1", [LEGACY])).rows[0].n;
  assert.equal(req, 1);
});

await test("clients cannot write wallet, score, streak or claim fields directly", async () => {
  for (const col of ["gems = 999", "xp = 999", "weekly_xp = 999", "streak_freezes = 2", "streak_days = 50",
                     "xp_boost_tokens = 10", "achievements = '[\"full_mastery\"]'", "unlocked_cosmetics = '[\"chef_hat\"]'",
                     "daily_goal_claimed_date = 'x'", "gems_earned_today = 0"]) {
    await rejects(as("mallory", `update public.profiles set ${col} where id = auth.uid()`), /permission denied/, col);
  }
  await as("mallory", "update public.profiles set mascot_color = '#10B981', display_name = 'M' where id = auth.uid()");
  await rejects(as("mallory", "insert into public.profiles (id, username, display_name, gems) values ($1, 'x_y', 'x', 999)",
    [users.mallory]), /permission denied/, "insert profile");
  await rejects(as("mallory", "insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems) values (auth.uid(), 'x', 'quest', current_date, 99)"),
    /permission denied/, "ledger insert");
  await rejects(as("mallory", "insert into public.course_progress (course_id, user_id, xp) values ($1, auth.uid(), 999)", [courseId]),
    /permission denied/, "progress xp insert");
  await as("mallory", `insert into public.course_progress (course_id, user_id, completed_events, meta)
                       values ($1, auth.uid(), '["step-a1"]', '{"gems": 999, "quest_claimed_date": "x", "client_save_id": "k"}')`, [courseId]);
  await rejects(as("mallory", "update public.course_progress set xp = 999, streak_days = 99 where user_id = auth.uid()"),
    /permission denied/, "progress xp update");
  const meta = (await as("mallory", "select meta from public.course_progress where user_id = auth.uid()")).rows[0].meta;
  assert.deepEqual(meta, { client_save_id: "k" }, "wallet keys stripped from meta");
  await rejects(as("mallory", "select public.wallet_add_gems(auth.uid(), current_date, 500, true)"), /permission denied/, "helper");
  const w = (await rpc("mallory", "claim_rewards", { p_course_id: courseId, p_claims: [] })).wallet;
  assert.equal(w.gems, 20);
  assert.equal(w.xp, 0);
});

const claim = (name, claims, courseRef = courseId) =>
  rpc(name, "claim_rewards", { p_course_id: courseRef, p_claims: claims });
const nonce = (() => { let n = 0; return () => `nonce-${String(++n).padStart(6, "0")}`; })();

await test("step awards are idempotent, priced by the server and update the wallet once", async () => {
  const first = await claim("bob", [{ id: nonce(), kind: "step", step_id: "a1", first_try: true, combo: 1 }]);
  assert.equal(first.results[0].status, "ok");
  assert.equal(first.results[0].gained, 20, "mcq = 20 XP");
  const again = await claim("bob", [{ id: nonce(), kind: "step", step_id: "a1", combo: 50 }]);
  assert.equal(again.results[0].status, "duplicate");
  const code = await claim("bob", [{ id: nonce(), kind: "step", step_id: "a2", combo: 3, first_try: true }]);
  assert.equal(code.results[0].gained, 55, "author xp capped at 50, +5 combo");
  assert.equal(code.wallet.xp, 75);
  assert.equal(code.wallet.weekly_xp, 75);
  assert.equal(code.wallet.gems, 20 + 1 + 1 + 10, "+1 per award, +10 daily goal at 50 XP");
  assert.equal(code.wallet.xp_boost_tokens, 1, "the daily goal pays gems, not a boost token");
  assert.equal(code.course_xp, 75);
  assert.equal(code.wallet.streak_days, 1);
  const bogus = await claim("bob", [{ id: nonce(), kind: "step", step_id: "nope" }, { id: "bad id!", kind: "step", step_id: "a3" }]);
  assert.deepEqual(bogus.results.map((r) => r.status), ["rejected", "rejected"]);
  await rejects(claim("carol", [{ id: nonce(), kind: "step", step_id: "a1" }]), /Not a member/, "non-member");
});

await test("chest opens once, only after every lesson step is finished", async () => {
  const early = await claim("bob", [{ id: nonce(), kind: "chest", lesson_id: "L2" }]);
  assert.equal(early.results[0].status, "rejected");
  const open = await claim("bob", [{ id: nonce(), kind: "chest", lesson_id: "L1" }]);
  assert.equal(open.results[0].status, "ok");
  assert.ok(["gems", "boost", "freeze"].includes(open.results[0].reward.kind));
  const twice = await claim("bob", [{ id: nonce(), kind: "chest", lesson_id: "L1" }, { id: nonce(), kind: "chest", lesson_id: "a1" }]);
  assert.deepEqual(twice.results.map((r) => r.status), ["duplicate", "duplicate"],
    "the first-step alias names the same lesson, so it can't open a second chest");
});

await test("achievements are criteria-checked and pay once", async () => {
  const res = await claim("bob", [
    { id: nonce(), kind: "achievement", achievement_id: "first_step" },
    { id: nonce(), kind: "achievement", achievement_id: "first_step" },
    { id: nonce(), kind: "achievement", achievement_id: "full_mastery" },
    { id: nonce(), kind: "achievement", achievement_id: "code_cracker" },
    { id: nonce(), kind: "achievement", achievement_id: "lab_explorer" },
    { id: nonce(), kind: "achievement", achievement_id: "ppo_boss" },
    { id: nonce(), kind: "achievement", achievement_id: "social_butterfly" },
    { id: nonce(), kind: "achievement", achievement_id: "combo_3" },
    { id: nonce(), kind: "achievement", achievement_id: "combo_5" },
  ]);
  assert.deepEqual(res.results.map((r) => r.status),
    ["ok", "duplicate", "rejected", "ok", "rejected", "rejected", "ok", "ok", "rejected"]);
  assert.ok(res.wallet.achievements.includes("first_step"));
  assert.ok(!res.wallet.achievements.includes("full_mastery"));
});

await test("legacy markers count as claimed and keep their XP", async () => {
  users.legacy = LEGACY;
  const res = await claim("legacy", [
    { id: nonce(), kind: "achievement", achievement_id: "first_step" },
    { id: nonce(), kind: "achievement", achievement_id: "combo_3" },
    { id: nonce(), kind: "step", step_id: "a1" },
    { id: nonce(), kind: "chest", lesson_id: "L1" },
  ], LEGACY_COURSE);
  assert.deepEqual(res.results.map((r) => r.status), ["duplicate", "duplicate", "duplicate", "duplicate"]);
  assert.equal(res.wallet.legacy_xp, 40, "account XP keeps the larger legacy figure as display XP");
  assert.equal(res.wallet.xp, 0, "ranked XP counts only server-awarded XP");
  assert.equal(res.course_xp, 30, "course XP carried into the ledger");
  assert.equal(res.wallet.last_active_date, "2026-11-20");
});

await test("shop: gems checked, freezes capped at 2, nonce makes retries safe", async () => {
  await db.exec(`update public.profiles set gems = 500, streak_freezes = 1 where id = '${users.carol}'`);
  const buy = { id: nonce(), kind: "shop", item_id: "streak_freeze" };
  const res = await claim("carol", [buy, buy, { id: nonce(), kind: "shop", item_id: "streak_freeze" }], null);
  assert.deepEqual(res.results.map((r) => r.status), ["ok", "duplicate", "rejected"]);
  assert.equal(res.wallet.streak_freezes, 2);
  assert.equal(res.wallet.gems, 455);
  const boostBuy = await claim("carol", [{ id: nonce(), kind: "shop", item_id: "xp_boost_15m" }], null);
  assert.deepEqual(boostBuy.results.map((r) => r.status), ["rejected"], "boosts are not sold any more");
  const boost = await claim("carol", [{ id: nonce(), kind: "boost" }, { id: nonce(), kind: "boost" }], null);
  assert.deepEqual(boost.results.map((r) => r.status), ["ok", "rejected"]);
});

await test("quests: one payout per tier per account and day, even from two courses", async () => {
  await rpc("bob", "join_course_by_code", { p_code: (await rpc("alice", "list_my_courses")).find((c) => c.id === course2).invite_code });
  // Whatever today's rotation drew for bob, reaching every kind's target pays each tier once,
  // from whichever course completed it (the same card on two courses counts twice).
  const kinds = (await db.query("select public.reward_quest_kinds($1, public.utc_today()) as r", [users.bob])).rows[0].r;
  const targets = { steps: 2, reviews: 3, lessons: 1, replays: 1, xp: 50 };
  const d = (await db.query("select public.utc_today()::text as d")).rows[0].d;
  for (const kind of kinds) {
    if (kind === "steps") continue;  // bob's two earlier steps already count
    if (kind === "xp") { await db.query("update public.profiles set daily_xp = 50 where id = $1", [users.bob]); continue; }
    for (let i = 0; i < targets[kind]; i++) {
      if (kind === "reviews") await claim("bob", [{ id: nonce(), kind: "review", card_id: "c1", quality: 4 }], i === 0 ? courseId : course2);
      else if (kind === "lessons") await claim("bob", [{ id: nonce(), kind: "step", step_id: "a3" }], courseId);
      // A replay is its own RPC (claim_lesson_repay), not a claim_rewards item.
      else if (kind === "replays") await as("bob", "select public.claim_lesson_replay($1::uuid, $2) as r", [courseId, "L1"]);
    }
  }
  const res = await claim("bob", [{ id: nonce(), kind: "review", card_id: "c2", quality: 4 }], course2);
  const won = res.quests.tiers.filter((t) => t.won).map((t) => t.id);
  assert.equal(won.length, 3, "every tier of today's trio is won");
  assert.deepEqual(res.quests.tiers.map((t) => t.metric), kinds, "the drawn kinds, in difficulty order");
  const paid = (await db.query(`select count(*)::int as n from public.reward_ledger
                                 where user_id = $1 and kind = 'quest' and claim_key like 'quest:' || public.utc_today() || ':%'`, [users.bob])).rows[0].n;
  assert.equal(paid, 3, "one payout per tier per account and UTC day");
  // The retired {kind: quest} claim settles nothing new: the tiers already paid.
  const [one, two] = await Promise.all([
    claim("bob", [{ id: nonce(), kind: "quest" }], courseId),
    claim("bob", [{ id: nonce(), kind: "quest" }], course2),
  ]);
  assert.deepEqual([one.results[0].status, two.results[0].status].sort(), ["duplicate", "duplicate"]);
  const third = await claim("carol", [{ id: nonce(), kind: "quest" }], null);
  assert.equal(third.results[0].status, "duplicate", "no progress, no quest");
});

await test("reviews pay once per card per day and the leaderboard shows only server figures to friends", async () => {
  const r = await claim("bob", [{ id: nonce(), kind: "review", card_id: "c1", quality: 5 }, { id: nonce(), kind: "review", card_id: "zz", quality: 5 }]);
  assert.ok(["duplicate", "ok"].includes(r.results[0].status));
  assert.equal(r.results[1].status, "rejected");
  const board = await rpc("alice", "get_course_leaderboard", { p_course_id: courseId });
  const names = board.map((e) => e.username).sort();
  assert.deepEqual(names, ["alice", "bob", "carol"], "friends + me; mallory (course mate, not a friend) is absent");
  const bob = board.find((e) => e.username === "bob");
  assert.equal(bob.weekly_xp, (await claim("bob", [])).wallet.weekly_xp);
  assert.equal(bob.gems, undefined);
  const mal = await rpc("mallory", "get_course_leaderboard", { p_course_id: courseId });
  assert.deepEqual(mal.map((e) => e.username), ["mallory"]);
});

await test("daily gem cap holds for repeatable sources", async () => {
  await db.exec(`update public.profiles set gems_earned_today = 299, gems_earned_date = '${today}' where id = '${users.alice}'`);
  const res = await claim("alice", [{ id: nonce(), kind: "step", step_id: "a1" }]);
  assert.equal(res.results[0].gems, 1);
  assert.equal(res.wallet.gems_earned_today, 300);
});

console.log(`${passed} passed`);

await test("the search_path-pinned meta trigger still strips unknown keys", async () => {
  await db.exec(`update public.profiles set meta = '{"analytics_consent": {"status": "granted"}, "junk": 1}'
                where id = '${users.alice}'`);
  const meta = (await db.query("select meta from public.profiles where id = $1", [users.alice])).rows[0].meta;
  assert.deepEqual(meta, { analytics_consent: { status: "granted" } }, "only the consent key survives the pinned trigger");
});

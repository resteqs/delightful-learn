// Daily quest rotation (migrations 0013 + 0021 + 0023) in claim_rewards, run against every
// migration applied to PGlite (Postgres in WASM): each day Bronze, Silver and Gold measure three
// DIFFERENT kinds of work from the pool (steps, reviews, lessons, replays, XP today), drawn
// deterministically per account and day, never the same trio two days in a row, in ascending
// difficulty, with targets scaled by the daily-goal tier. One payout per tier per day; a day
// that already started under an older definition keeps it (grandfathering). No focus sprints.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/daily_quests_pglite.test.mjs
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
  create role service_role nologin bypassrls;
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

const steps = Array.from({ length: 24 }, (_, i) => ({ id: `s${i}`, kind: "bet" }));
const cards = Array.from({ length: 24 }, (_, i) => ({ card_id: `c${i}`, module: "M0" }));
const content = { schema_version: 1, districts: [{ id: "M0", steps, lessons: [{ id: "L1", step_ids: ["s0", "s1"] }] }], cards };

for (const name of ["ann", "ben", "cy", "dee", "eve", "finn"]) await signUp(name);
const courseId = (await rpc("ann", "create_course", { p_title: "Quests", p_description: "", p_content: content })).id;
const code = (await su("select invite_code from public.courses where id = $1", [courseId]))[0].invite_code;
for (const name of ["ben", "cy", "dee", "eve", "finn"]) await rpc(name, "join_course_by_code", { p_code: code });
await su("insert into public.reward_courses (course_id, content_sha) select id, public.course_content_sha(content) from public.courses where id = $1", [courseId]);

const nonce = (() => { let n = 0; return () => `nonce-${String(++n).padStart(6, "0")}`; })();
const claim = (name, claims, course = courseId) => rpc(name, "claim_rewards", { p_course_id: course, p_claims: claims });
const step = (id, combo = 0) => ({ id: nonce(), kind: "step", step_id: id, combo });
const review = (cardId, quality = 4, id = nonce()) => ({ id, kind: "review", card_id: cardId, quality });
const secondsLeft = (w) => Math.round((Date.parse(w.xp_boost_until) - Date.now()) / 1000);
const queued = (w) => w.xp_boost_queue.reduce((sum, seg) => sum + seg.seconds, 0);
const tiers = (res) => res.quests.tiers.map((t) => [t.id, t.target, t.progress, t.won]);
const today = async () => (await su("select public.utc_today()::text as d"))[0].d;
const questRows = (name) => su("select claim_key, gems, detail from public.reward_ledger where user_id = $1 and kind = 'quest'", [users[name]]);

// The rotation, mirrored from the SQL (and dopamine.py / app.js): pool order is the difficulty.
const KINDS = ["steps", "reviews", "lessons", "replays", "xp"];
const COMBOS = [[0, 1, 2], [0, 1, 3], [0, 1, 4], [0, 2, 3], [0, 2, 4], [0, 3, 4], [1, 2, 3], [1, 2, 4], [1, 3, 4], [2, 3, 4]];
const TARGETS = { steps: { 50: 2, 100: 3, 150: 4 }, reviews: { 50: 3, 100: 5, 150: 7 },
  lessons: { 50: 1, 100: 1, 150: 2 }, replays: { 50: 1, 100: 1, 150: 2 }, xp: { 50: 50, 100: 100, 150: 150 } };
const TITLES = {
  steps: (n) => `Finish ${n} new lesson step${n === 1 ? "" : "s"}`,
  reviews: (n) => `Pass ${n} Anki card${n === 1 ? "" : "s"}`,
  lessons: (n) => `Finish ${n} lesson${n === 1 ? "" : "s"}`,
  replays: (n) => `Replay ${n} finished lesson${n === 1 ? "" : "s"}`,
  xp: (n) => `Earn ${n} XP today`,
};
const fnv1a = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = (h ^ text.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
};
const prevDay = (day) => new Date(Date.parse(day + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
const jsTrio = (seed, day) => {
  const idx = fnv1a(`${seed}|${day}`) % 10;
  const prev = fnv1a(`${seed}|${prevDay(day)}`) % 10;
  return COMBOS[idx === prev ? (idx + 1) % 10 : idx].map((i) => KINDS[i]);
};
const sqlTrio = async (seed, day) => (await su("select public.reward_quest_kind_trio($1, $2) as r", [seed, day]))[0].r;
const kindsOf = async (name, day) => sqlTrio(users[name], day);

await test("the trio rotates deterministically: distinct kinds, ascending difficulty, never two days alike", async () => {
  const day = await today();
  for (const seed of ["seed-a", users.ann, users.ben]) {
    const trios = [];
    for (let i = 0; i < 12; i++) trios.push(await sqlTrio(seed, prevDayN(day, -i)));
    for (let i = 0; i < trios.length; i++) {
      const [a, b, c] = trios[i];
      assert.ok(new Set(trios[i]).size === 3 && KINDS.includes(a) && KINDS.includes(b) && KINDS.includes(c),
        `day ${i}: three distinct pool kinds, got ${trios[i]}`);
      assert.ok(KINDS.indexOf(a) < KINDS.indexOf(b) && KINDS.indexOf(b) < KINDS.indexOf(c),
        `day ${i}: ascending difficulty, got ${trios[i]}`);
      assert.deepEqual(trios[i], await sqlTrio(seed, prevDayN(day, -i)), "deterministic per seed and day");
      assert.deepEqual(trios[i], jsTrio(seed, prevDayN(day, -i)), "the SQL, Python and JS draws agree");
      if (i > 0) assert.notDeepEqual(trios[i], trios[i - 1], `days ${i - 1} and ${i} never share a trio`);
      assert.ok(!trios[i].includes("sprints"), "no focus sprint ever joins the pool");
    }
  }
});

function prevDayN(day, offset) {
  return new Date(Date.parse(day + "T00:00:00Z") - offset * 86400000).toISOString().slice(0, 10);
}

// Seed a kind's counter for today without going through claims (reviews, lessons and replays
// have no claim in these fixtures; the rows are what the claim paths write anyway).
const seedKind = async (name, kind, n) => {
  const d = await today();
  if (kind === "xp") {
    await su(`update public.profiles set daily_xp = $2, daily_xp_date = $3 where id = $1`, [users[name], n, d]);
    return;
  }
  for (let i = 0; i < n; i++) {
    const key = `${kind}:seed-${name}-${seedSeq++}-${i}`;
    if (kind === "reviews") {
      await su(`insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, detail)
                values ($1, $2, 'review', $3, $4::date, jsonb_build_object('card_id', $5::text, 'quality', 4))`,
        [users[name], key, courseId, d, `c${20 + i}`]);
    } else {
      // The ledger kinds are singular: 'lesson' for the lessons kind, 'replay' for replays.
      const ledgerKind = kind === "lessons" ? "lesson" : "replay";
      await su(`insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date)
                values ($1, $2, $3, $4, $5::date)`, [users[name], key, ledgerKind, courseId, d]);
    }
  }
};

let seedSeq = 0;
// Pin a day's kinds the way the 0023 backfill did: the trigger would keep its own pins, so it is
// disabled for the write and re-enabled right after (the migration drops it for its backfill).
const pinQuestDay = async (name, targets, kinds) => {
  await su("alter table public.profiles disable trigger profiles_keep_daily_quest_targets");
  await su(`update public.profiles set quest_targets = $2, quest_targets_date = public.utc_today(),
            quest_kinds = $3, quest_kinds_date = public.utc_today() where id = $1`, [users[name], targets, kinds]);
  await su("alter table public.profiles enable trigger profiles_keep_daily_quest_targets");
};

await test("a new learner sees today's trio with one-line titles and no boost", async () => {
  const d = await today();
  const kinds = await kindsOf("ann", d);
  const res = await claim("ann", []);
  assert.deepEqual(res.quests.tiers.map((t) => t.metric), kinds, "the drawn kinds, in difficulty order");
  assert.deepEqual(res.quests.tiers.map((t) => t.target), kinds.map((k) => TARGETS[k][50]), "goal-50 targets");
  assert.deepEqual(res.quests.tiers.map((t) => [t.pct, t.minutes]), [[150, 15], [200, 15], [300, 15]]);
  for (const t of res.quests.tiers) {
    assert.equal(t.title, TITLES[t.metric](t.target));
    assert.equal(t.description, t.title, "the title IS the description: no second line");
  }
  assert.deepEqual(res.quests.counts, { steps: 0, reviews: 0, lessons: 0, replays: 0, sprints: 0, xp: 0, wins: 0 });
  assert.equal(res.quest, undefined, "the single rotating quest is gone");
  assert.equal(res.wallet.xp_boost_pct, 0);
  assert.deepEqual(res.wallet.xp_boost_queue, []);
});

await test("each tier counts its own kind and pays its boost once", async () => {
  const d = await today();
  const kinds = await kindsOf("ben", d);
  // Steps count through real claims; the other kinds through the rows their claims write.
  const stepClaims = [];
  for (let i = 0; i < (kinds.includes("steps") ? TARGETS.steps[50] : 1); i++) stepClaims.push(step(`s${i}`));
  for (const kind of kinds) {
    if (kind !== "steps") await seedKind("ben", kind, TARGETS[kind][50]);
  }
  const res = await claim("ben", stepClaims);
  assert.deepEqual(res.quests.tiers.map((t) => t.metric), kinds);
  for (const t of res.quests.tiers) {
    assert.ok(t.progress >= t.target, `${t.metric} reached its target`);
    assert.equal(t.won, true, `${t.id} is won`);
  }
  assert.equal(res.wallet.xp_boost_pct, 300, "Gold's boost runs");
  assert.deepEqual(res.wallet.xp_boost_queue, []);
  assert.ok(secondsLeft(res.wallet) >= 2695, "all three durations run at Gold’s multiplier");
  const rows = await questRows("ben");
  assert.equal(rows.length, 3, "one payout per tier");
  assert.deepEqual(rows.map((r) => r.detail.id).sort(), ["bronze", "gold", "silver"]);
  for (const r of rows) {
    assert.equal(r.gems, 0);
    assert.equal(r.detail.seconds, 900);
  }
  // A settled day pays nothing more: retries and the retired quest claim stay free.
  const before = await claim("ben", []);
  const more = await claim("ben", [step("s0"), { id: nonce(), kind: "quest" }]);
  assert.equal(more.results[0].status, "duplicate");
  assert.equal(more.results[1].status, "duplicate");
  assert.equal(more.wallet.gems, before.wallet.gems, "nothing new pays");
  assert.equal(more.wallet.xp_boost_pct, before.wallet.xp_boost_pct, "no new boost segment");
  assert.equal((await questRows("ben")).length, 3, "the quest ledger is stable");
});

await test("the xp kind reads the day's daily_xp, not award counts", async () => {
  const d = await today();
  await seedKind("cy", "xp", 49);
  await pinQuestDay("cy", [2, 50, 1], ["steps", "xp", "replays"]);
  const before = await claim("cy", []);
  assert.equal(before.quests.counts.xp, 49);
  const res = await claim("cy", [step("s0")]);
  assert.equal(res.quests.counts.xp, 59, "the step award moved the day's XP");
  const tier = res.quests.tiers.find((t) => t.metric === "xp");
  assert.deepEqual([tier.progress, tier.won], [50, true], "XP today reached its target and paid");
  assert.ok(res.quests.tiers.every((t) => t.won !== undefined));
});

await test("a day that started under the pooled definition keeps it until it ends", async () => {
  const d = await today();
  await su(`update public.profiles set daily_xp_date = $2 where id = $1`, [users.dee, d]);
  await pinQuestDay("dee", [3, 6, 10], ["wins", "wins", "wins"]);
  const res = await claim("dee", []);
  assert.deepEqual(res.quests.tiers.map((t) => t.metric), ["wins", "wins", "wins"]);
  assert.deepEqual(res.quests.tiers.map((t) => t.target), [3, 6, 10]);
  assert.equal(res.quests.tiers[0].title, "Earn wins today: finish steps or pass cards");
  await claim("dee", [step("s0"), step("s1"), step("s2")]);
  const paid = await claim("dee", []);
  assert.equal(paid.quests.tiers[0].won, true, "three pooled wins pay Bronze");
  assert.equal(paid.quests.tiers[1].won, false);
  assert.equal((await questRows("dee")).length, 1);
});

await test("the day's kinds and targets pin on the first award and never move", async () => {
  const d = await today();
  await su(`update public.profiles set xp = 900, daily_xp_date = '' where id = $1`, [users.eve]);
  await claim("eve", [step("s0")]);
  const kinds = await kindsOf("eve", d);
  const first = await claim("eve", []);
  assert.deepEqual(first.quests.tiers.map((t) => t.metric), kinds);
  assert.deepEqual(first.quests.tiers.map((t) => t.target), kinds.map((k) => TARGETS[k][100]), "goal-100 targets");
  await su(`update public.profiles set xp = 9000 where id = $1`, [users.eve]);
  const sameDay = await claim("eve", []);
  assert.deepEqual(sameDay.quests.tiers.map((t) => t.target), kinds.map((k) => TARGETS[k][100]), "targets don't move during the day");
  const pin = (await su("select quest_targets, quest_kinds, quest_targets_date, quest_kinds_date from public.profiles where id = $1", [users.eve]))[0];
  assert.deepEqual(pin.quest_kinds, kinds);
  assert.deepEqual(pin.quest_targets, kinds.map((k) => TARGETS[k][100]));
  assert.equal(new Date(pin.quest_kinds_date).toISOString().slice(0, 10), d, "the day's first award pins the kinds");
});

await test("the queue hands over at the end time when a segment finishes", async () => {
  await su(`update public.profiles set xp_boost_until = now() - interval '100 seconds', xp_boost_pct = 300,
            xp_boost_queue = '[{"pct": 200, "seconds": 600}, {"pct": 150, "seconds": 900}]' where id = $1`, [users.finn]);
  const res = await claim("finn", []);
  assert.equal(res.wallet.xp_boost_pct, 200);
  assert.ok(Math.abs(secondsLeft(res.wallet) - 500) <= 2, "2x started when 3x ended, 100 s ago");
  assert.deepEqual(res.wallet.xp_boost_queue, [{ pct: 150, seconds: 900 }]);
  await su(`update public.profiles set xp_boost_until = now() - interval '2 days' where id = $1`, [users.finn]);
  const later = await claim("finn", [step("s3")]);
  assert.equal(later.wallet.xp_boost_pct, 0);
  assert.deepEqual(later.wallet.xp_boost_queue, []);
  assert.equal(later.results[0].gained, 10, "an expired chain no longer multiplies");
});

await test("token boosts extend an active 3x boost, and confirmation is required", async () => {
  await su(`update public.profiles set xp_boost_until = now() + interval '5 minutes', xp_boost_pct = 300, xp_boost_mult = 3,
            xp_boost_queue = '[]', xp_boost_tokens = 2 where id = $1`, [users.finn]);
  const res = await claim("finn", [{ id: nonce(), kind: "boost" }, { id: nonce(), kind: "boost", extend: true }], null);
  assert.deepEqual(res.results.map((r) => r.status), ["rejected", "ok"]);
  assert.equal(res.wallet.xp_boost_pct, 300);
  assert.deepEqual(res.wallet.xp_boost_queue, []);
  assert.ok(secondsLeft(res.wallet) >= 1195);
  assert.equal(res.wallet.xp_boost_tokens, 1);
  assert.equal(res.wallet.badge_boost_uses, 1);
});

await test("a pre-0010 boost keeps its multiplier and legacy quest rewards stay", async () => {
  const d = await today();
  await su(`update public.profiles set xp_boost_until = now() + interval '10 minutes', xp_boost_mult = 3, xp_boost_pct = 0,
            gems = 77 where id = $1`, [users.ann]);
  await su(`insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
            values ($1, 'quest:' || $2 || ':lessons', 'quest', $2::date, 15, '{"kind": "lessons", "target": 2}')`, [users.ann, d]);
  const res = await claim("ann", [step("s20")]);
  assert.equal(res.results[0].gained, 30, "3x from xp_boost_mult");
  assert.equal(res.wallet.xp_boost_pct, 300);
  assert.equal(res.wallet.gems, 78);
  const kept = await su("select gems from public.reward_ledger where user_id = $1 and claim_key like '%:lessons'", [users.ann]);
  assert.equal(kept[0].gems, 15);
});

await test("legacy-flagged rows never count toward any tier", async () => {
  await su(`insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date)
            values ($1, 'step:legacy-x', 'step', $2, public.utc_today())`, [users.eve, courseId]);
  await su(`update public.reward_ledger set legacy = true where user_id = $1`, [users.eve]);
  const res = await claim("eve", []);
  assert.equal(res.quests.counts.steps, 0, "legacy rows are invisible to the counters");
  assert.equal(res.quests.wins, 0);
});

await test("rollover: a new UTC day starts at zero counts, draws a fresh trio and keeps yesterday's rewards", async () => {
  // Yesterday's rows, as a real day change would have left them (keys carry their own day).
  await su(`update public.reward_ledger
               set activity_date = activity_date - 1,
                   claim_key = case when kind = 'quest'
                                    then replace(claim_key, public.utc_today()::text, (public.utc_today() - 1)::text)
                                    else claim_key end
             where user_id = $1`, [users.ben]);
  await su(`update public.profiles set daily_xp_date = to_char(public.utc_today() - 1, 'YYYY-MM-DD'),
            quest_targets_date = public.utc_today() - 1, quest_kinds_date = public.utc_today() - 1 where id = $1`, [users.ben]);
  const res = await claim("ben", []);
  for (const t of res.quests.tiers) {
    assert.equal(t.progress, 0, "yesterday's work never counts today");
    assert.equal(t.won, false);
  }
  const kept = await su("select count(*)::int as n from public.reward_ledger where user_id = $1 and kind = 'quest'", [users.ben]);
  assert.equal(kept[0].n, 3, "yesterday's payouts stay paid");
  // Whatever today's bronze kind is, reaching its target pays the tier again.
  const kinds = await kindsOf("ben", await today());
  await seedKind("ben", kinds[0], TARGETS[kinds[0]][50]);
  const again = await claim("ben", kinds[0] === "steps" ? [step("s10"), step("s11")] : [step("s10")]);
  assert.equal(again.quests.tiers[0].won, true, "the same tier pays again on a new day");
  assert.equal((await questRows("ben")).length, 4);
});

await test("clients can't touch boost or quest state directly", async () => {
  for (const col of ["xp_boost_pct = 300", "xp_boost_queue = '[{\"pct\": 300, \"seconds\": 99999}]'", "xp_boost_until = now() + interval '1 day'",
                     "quest_targets = '{2, 3, 1}'", "quest_targets_date = current_date",
                     "quest_kinds = '{steps, reviews, lessons}'", "quest_kinds_date = current_date"]) {
    await rejects(as("eve", `update public.profiles set ${col} where id = auth.uid()`), /permission denied/, col);
  }
  for (const fn of ["wallet_grant_boost(auth.uid(), 300, 900)", "wallet_award_daily_quests(auth.uid(), current_date)",
                    "wallet_settle_boost(auth.uid())", "reward_daily_quests(auth.uid(), current_date)",
                    "reward_quest_counts(auth.uid(), current_date)", "reward_pinned_quest_targets(auth.uid(), current_date)",
                    "reward_quest_kinds(auth.uid(), current_date)", "reward_quest_tiers(auth.uid(), current_date)",
                    "reward_quest_target('steps', 50)"]) {
    await rejects(as("eve", `select public.${fn}`), /permission denied/, fn);
  }
  await as("eve", `insert into public.course_progress (course_id, user_id, meta)
                   values ($1, auth.uid(), '{"xp_boost_queue": [], "quest_wins": 99, "quest_tiers_won": ["x"],
                     "quest_schema": 3, "quest_counts_date": "2026-11-30", "quest_steps": 99, "quest_reviews": 99,
                     "quest_lessons": 99, "quest_replays": 99, "quest_kinds": ["steps"], "client_save_id": "k"}')
`, [courseId]);
  const meta = (await as("eve", "select meta from public.course_progress where user_id = auth.uid()")).rows[0].meta;
  assert.deepEqual(meta, { client_save_id: "k" });
  await rejects(su(`update public.profiles set xp_boost_queue = '[1, 2, 3, 4]' where id = $1`, [users.eve]), /check constraint/, "queue bound");
});

console.log(`${passed} passed`);

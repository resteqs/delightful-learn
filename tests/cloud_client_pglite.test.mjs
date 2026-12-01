// Drives app.js's cloud code (updateCloudProgress -> flush -> course_progress write -> profile
// look sync -> claim_rewards) against every migration applied to PGlite, through a minimal
// PostgREST-shaped client running each call as `authenticated` with auth.uid() set.
//
//   PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite/dist/index.js node tests/cloud_client_pglite.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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
for (const f of fs.readdirSync(path.join(root, "supabase/migrations")).sort()) {
  await db.exec(fs.readFileSync(path.join(root, "supabase/migrations", f), "utf8"));
}

const raw = { parsers: { 1184: (v) => v, 1114: (v) => v } };  // timestamps stay strings, like PostgREST
const asUser = (uid, sql, params = []) => db.transaction(async (tx) => {
  await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true);`);
  return tx.query(sql, params, raw);
});
const param = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v);
const wrap = async (fn) => {
  try { return { data: await fn(), error: null }; } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
};

function supabaseFor(uid) {
  const calls = [];
  return {
    calls,
    rpc(name, args = {}) {
      calls.push(["rpc", name]);
      const keys = Object.keys(args);
      return wrap(async () => (await asUser(uid,
        `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`,
        keys.map((k) => param(args[k])))).rows[0].r);
    },
    from(table) {
      const q = { op: "select", cols: "*", filters: [], returning: null };
      const exec = (single) => wrap(async () => {
        calls.push([q.op, table, q.payload && Object.keys(q.payload).sort()]);
        const params = [];
        const p = (v) => { params.push(param(v)); return `$${params.length}`; };
        const where = q.filters.length ? " where " + q.filters.map(([k, v]) => `${k} = ${p(v)}`).join(" and ") : "";
        let sql;
        if (q.op === "select") sql = `select ${q.cols} from public.${table}${where}`;
        if (q.op === "update") sql = `update public.${table} set ${Object.entries(q.payload).map(([k, v]) => `${k} = ${p(v)}`).join(", ")}${where} returning ${q.returning || "*"}`;
        if (q.op === "insert") {
          const cols = Object.keys(q.payload);
          sql = `insert into public.${table} (${cols.join(", ")}) values (${cols.map((c) => p(q.payload[c])).join(", ")})`
            + (q.ignore ? ` on conflict (${q.onConflict}) do nothing` : "") + ` returning ${q.returning || "*"}`;
        }
        const rows = (await asUser(uid, sql, params)).rows;
        return single ? rows[0] ?? null : rows;
      });
      const b = {
        select(cols = "*") { if (q.op === "select") q.cols = cols; else q.returning = cols; return b; },
        update(payload) { q.op = "update"; q.payload = payload; return b; },
        upsert(payload, opts = {}) { q.op = "insert"; q.payload = payload; q.ignore = opts.ignoreDuplicates; q.onConflict = opts.onConflict; return b; },
        eq(k, v) { q.filters.push([k, v]); return b; },
        abortSignal() { return b; },
        maybeSingle() { return exec(true); },
        then(resolve, reject) { return exec(false).then(resolve, reject); },
      };
      return b;
    },
  };
}

// The production script in a browser-shaped sandbox (same approach as tests/test_static_auth.py).
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const context = vm.createContext({
  assert, structuredClone, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval, console,
  localStorage: storage(), sessionStorage: storage(), navigator: { platform: "" },
  window: { APP_CONFIG: { supabaseUrl: "https://example.test", supabaseAnonKey: "k" }, location: new URL("https://example.test/s/"), addEventListener() {} },
  history: { replaceState() {} },
  document: { addEventListener() {}, documentElement: { setAttribute() {}, style: { setProperty() {} } }, getElementById: () => null },
});
const read = (f) => fs.readFileSync(path.join(root, "course_lib/static", f), "utf8");
vm.runInContext(read("delight.js"), context);
vm.runInContext(read("illustrations.js"), context);
vm.runInContext(read("app.js").replace(/\ninit\(\);\s*$/, ""), context, { filename: "app.js" });

await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'a@x', '{\"username\": \"ada\"}')", ["00000000-0000-4000-8000-000000000001"]);
const uid = "00000000-0000-4000-8000-000000000001";
const content = {
  schema_version: 1,
  districts: [{ id: "M0", chapter: "Unit", steps: [{ id: "s1", kind: "bet" }, { id: "s2", kind: "mcq", correct_index: 0 }],
    lessons: [{ id: "L1", title: "L", step_ids: ["s1", "s2"] }] }],
  cards: [{ card_id: "c1", module: "M0", lesson_step_ids: ["s2"], front: "f", back: "b" }],
};
const course = (await asUser(uid, "select public.create_course('Course', '', $1) as r", [JSON.stringify(content)])).rows[0].r;
// Rewards pay only from approved revisions (0009): approve the test course, as the other PGlite suites do.
await db.query("insert into public.reward_courses (course_id, content_sha) values ($1, public.course_content_sha($2::jsonb)) on conflict (course_id) do nothing", [course.id, content]);
const sb = supabaseFor(uid);
context.sb = sb;
context.courseId = course.id;
context.uid = uid;
context.content = content;

const run = (code) => vm.runInContext(`(async () => { ${code} })()`, context);
let passed = 0;
const test = async (label, code) => { await run(code); passed += 1; console.log("ok -", label); };

await run(`
  toast = (m) => { (globalThis.toasts ||= []).push(m); };
  state.sbClient = sb;
  state.sbUser = { id: uid };
  state.sbProfile = (await sb.from("profiles").select("*").eq("id", uid).maybeSingle()).data;
  state.course = { id: courseId, title: "Course", content };
  state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {}, meta: courseWallet(null, state.sbProfile) };
  state.data = cloudState(state.progress);
  state.progressVersion = null;
  savedCloudProgress = state.progress;
  walletStale = true;
  queueCloudProgress();
  await progressQueue;
`);

await test("opening reads the server wallet", `
  assert.equal(progressSaveError, false);
  assert.equal(state.data.gamification.gems, 20);
  assert.equal(state.data.gamification.xp, 0);
`);

await test("lesson steps save learning state and settle claims on the server", `
  updateCloudProgress("/api/complete_step", { step_id: "s1" });
  updateCloudProgress("/api/quiz", { step_id: "s2", choice: 0, first_try: true });
  await progressQueue;
  assert.equal(progressSaveError, false);
  const row = (await sb.from("course_progress").select("*").eq("course_id", courseId).eq("user_id", uid).maybeSingle()).data;
  assert.equal(JSON.stringify(row.completed_events.filter((e) => e.startsWith("step-"))), '["step-s1","step-s2"]');
  assert.equal(row.meta.gems, undefined);
  assert.equal(row.xp, 0, "the row's xp column is no longer client-written");
  const ledger = (await sb.from("reward_ledger").select("claim_key").eq("user_id", uid)).data.map((r) => r.claim_key).sort();
  assert.ok(ledger.includes("step:" + courseId + ":s1") && ledger.includes("lesson:" + courseId + ":L1"), ledger.join());
  assert.equal(state.data.gamification.xp, 30);
  assert.equal(state.data.gamification.gems, 22);
  assert.ok(boostRemaining() > 0 && boostPct() >= 200, "finishing the unit grants its timer immediately");
  assert.equal(state.data.gamification.xp_boost_tokens, 1, "the unit does not leave a separate token");
  assert.equal(state.progress.claims.length, 0);
`);

await test("the chest is rolled by the server once", `
  const opened = updateCloudProgress("/api/chest/open", { lesson_id: "L1" });
  const settled = await awaitClaim(opened.claim_id);
  assert.equal(settled.status, "ok");
  await progressQueue;
  assert.ok(state.progress.completed_events.includes("chest-L1"));
  const again = await sb.rpc("claim_rewards", { p_course_id: courseId, p_claims: [{ id: "retry-chest-1", kind: "chest", lesson_id: "L1" }] });
  assert.equal(again.data.results[0].status, "duplicate");
`);

await test("a recall rating claims a review; achievements are criteria-checked", `
  const pctBeforeAward = boostPct();
  const xpBeforeAward = state.data.gamification.xp;
  updateCloudProgress("/api/srs/rate", { card_id: "c1", quality: 4 });
  state.achievements = [];
  state.view = "mission";  // claims without the toast DOM
  unlockAchievement("first_step");
  unlockAchievement("full_mastery");
  unlockAchievement("streak_7");
  await new Promise((r) => setTimeout(r, 0));
  await progressQueue;
  assert.equal(progressSaveError, false);
  assert.ok(state.progress.completed_events.includes("ach-first_step"));
  assert.ok(state.progress.completed_events.includes("ach-full_mastery"), "full_mastery: both steps of the only unit are done");
  assert.ok(!state.progress.completed_events.includes("ach-streak_7"), "a 1-day streak can't claim Week Warrior");
  assert.ok(!state.achievements.includes("streak_7"));
  assert.equal(state.data.gamification.xp, xpBeforeAward + boostedXp(10, pctBeforeAward),
    "the review uses the boost already running at award time");
`);

await test("the client's look sync works and direct wallet writes fail", `
  state.mascotColor = "#10B981";
  await syncProgressToSupabase({ strict: true });
  const forged = await sb.from("profiles").update({ gems: 99999 }).eq("id", uid);
  assert.match(forged.error.message, /permission denied/);
  const score = await sb.from("profiles").update({ weekly_xp: 99999 }).eq("id", uid);
  assert.match(score.error.message, /permission denied/);
  const prof = (await sb.from("profiles").select("mascot_color, gems, weekly_xp").eq("id", uid).maybeSingle()).data;
  assert.equal(prof.mascot_color, "#10B981");
  assert.equal(prof.gems, state.data.gamification.gems);
`);

await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'b@x', '{\"username\": \"bea\"}')", ["00000000-0000-4000-8000-000000000002"]);
context.bea = supabaseFor("00000000-0000-4000-8000-000000000002");

await test("friend links need the sender's token; a typed handle only sends a request", `
  await loadCloudProfileAndFriends();
  assert.match(state.friendToken, /^[a-f0-9]{32}$/);
  const link = new URL(shareLinkUrl({ friend: "ada", token: state.friendToken }));
  // Bea types the handle: a request, not a friendship.
  const asBea = (fn) => { const keep = [state.sbClient, state.sbUser, state.sbProfile]; state.sbClient = bea;
    state.sbUser = { id: "00000000-0000-4000-8000-000000000002" }; state.sbProfile = { username: "bea" };
    return fn().finally(() => { [state.sbClient, state.sbUser, state.sbProfile] = keep; }); };
  const typed = await asBea(() => addFriendByUsername("ada"));
  assert.equal(typed.requested, true);
  await loadCloudProfileAndFriends();
  assert.equal(state.friends.length, 0);
  assert.equal(state.friendRequests.incoming[0].username, "bea");
  await sb.rpc("respond_friend_request", { p_username: "bea", p_accept: false });
  const viaLink = await asBea(() => addFriendByUsername(link.searchParams.get("friend"), link.searchParams.get("ft")));
  assert.equal(viaLink.message, "You and @ada are now friends!");
  await loadCloudProfileAndFriends();
  assert.equal(state.friends[0].username, "bea");
  assert.equal(state.friends[0].gems, undefined);
`);

console.log(`${passed} passed`);

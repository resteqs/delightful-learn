"""app.js side of the Bronze/Silver/Gold daily quests and the boost queue.

The numbers match tests/test_daily_quests.py (Python) and tests/daily_quests_pglite.test.mjs (SQL)."""

from tests.test_static_auth import CLOUD_SETUP, run_browser_js


def test_boosted_xp_uses_the_shared_integer_formula():
    run_browser_js(r"""
        const cases = [[10, 150, 15], [15, 150, 23], [25, 150, 38], [35, 150, 53], [1, 150, 2],
                       [20, 200, 40], [25, 300, 75], [0, 300, 0], [-5, 200, 0], [10, 100, 10]];
        for (const [base, pct, expected] of cases) assert.equal(boostedXp(base, pct), expected, `${base} at ${pct}`);
    """)


def test_boost_queue_matches_the_server_rules():
    run_browser_js(r"""
        const t0 = Date.parse("2026-11-28T12:00:00Z");
        const at = (m) => t0 + m * 60000;
        const w = normalizeWallet({});
        grantBoost(w, 200, 900, t0);
        grantBoost(w, 300, 900, at(5));
        assert.deepEqual([w.xp_boost_pct, w.xp_boost_queue], [300, []]);
        grantBoost(w, 150, 900, at(6));
        assert.equal(w.xp_boost_until, new Date(at(45)).toISOString());
        assert.equal(boostMultiplier(w, at(44)), 3);
        assert.equal(boostPct(w, at(45)), 100);

        const e = normalizeWallet({ xp_boost_until: new Date(at(1)).toISOString(),
          xp_boost_pct: 300, xp_boost_queue: [{ pct: 150, seconds: 600 }] });
        grantBoost(e, 200, 900, at(2) + 1);
        assert.equal(e.xp_boost_until, new Date(at(26)).toISOString());
        assert.equal(e.xp_boost_pct, 200);
        assert.deepEqual(e.xp_boost_queue, []);
        assert.throws(() => grantBoost(e, 120, 900, t0), /Invalid/);
        // Legacy wallets: 3x stored as xp_boost_mult only; junk queue entries are dropped.
        const legacy = normalizeWallet({ xp_boost_until: new Date(Date.now() + 60000).toISOString(), xp_boost_mult: 3,
          xp_boost_pct: 999, xp_boost_queue: [{ pct: 200, seconds: 30 }, { pct: 200, seconds: 30 }, { pct: 7, seconds: 9 }, "x"] });
        assert.equal(boostPct(legacy), 300);
        assert.deepEqual(legacy.xp_boost_queue, [{ pct: 200, seconds: 60 }]);
    """)


def test_the_trio_rotates_and_the_projection_pays_each_tier_once():
    run_browser_js(r"""
        const today = "2026-11-28";
        const KINDS = ["steps", "reviews", "lessons", "replays", "xp"];
        const difficulty = Object.fromEntries(KINDS.map((k, i) => [k, i]));
        let prev = null;
        for (let i = 0; i < 20; i++) {
          const day = new Date(Date.parse(today + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
          const trio = questKindTrio(QUEST_SEED, day);
          assert.equal(new Set(trio).size, 3, "three different kinds");
          assert.ok(trio.every((k) => KINDS.includes(k)) && !trio.includes("sprints"), "kinds from the pool, never sprints");
          assert.deepEqual([difficulty[trio[0]], difficulty[trio[1]], difficulty[trio[2]]],
            [0, 1, 2].map((i2) => difficulty[trio[i2]]).sort((a, b) => a - b), "ascending difficulty");
          if (prev) assert.notDeepEqual(trio, prev, "never the same trio two days in a row");
          prev = trio;
        }
        // Pinned draw: the same FNV-1a draw as the SQL and the server (tests/daily_quests_pglite.test.mjs).
        assert.deepEqual(questKindTrio("seed-a", "2026-11-30"), ["lessons", "replays", "xp"]);
        // The definition: kinds, per-kind targets scaled by the goal tier, one-line titles.
        const trio = questKindTrio(QUEST_SEED, today);
        const quests = dailyQuestsFor({ daily_goal: 50 }, today);
        assert.deepEqual(quests.map((q) => [q.id, q.metric, q.pct]),
          [["bronze", trio[0], 150], ["silver", trio[1], 200], ["gold", trio[2], 300]]);
        assert.deepEqual(quests.map((q) => q.target), trio.map((k) => questKindTarget(k, 50)));
        assert.deepEqual(dailyQuestsFor({ daily_goal: 150 }, today).map((q) => q.target),
          trio.map((k) => questKindTarget(k, 150)), "targets scale with the goal tier");
        for (const q of quests) assert.equal(q.title, q.description, "the title IS the description");
        assert.equal(questTitle("xp", 50), "Earn 50 XP today");
        assert.equal(questTitle("lessons", 1), "Finish 1 lesson");
        // The projection: one award of the day's kind pays its tier once.
        const now = Date.parse("2026-11-28T12:00:00Z");
        const w = normalizeWallet({ daily_goal: 50 });
        const kinds = quests.map((q) => q.metric);
        const bumpKind = (kind, n) => { for (let i = 0; i < n; i++) countWalletQuestEvent(w, kind === "reviews" ? "review-x" : "step-x", 0, today, now); };
        // Two steps complete the steps kind (target 2 at the fresh tier).
        const stepsWon = kinds.includes("steps") ? quests[kinds.indexOf("steps")].id : null;
        bumpKind("steps", 2);
        assert.deepEqual(w.quest_tiers_won, stepsWon ? [today + ":" + stepsWon] : []);
        // Reaching every kind's target pays every tier once, then nothing more pays.
        for (const q of quests) {
          if (q.metric === "steps") continue;
          if (q.metric === "xp") { w.daily_xp = 50; w.daily_xp_date = today; }
          else w["quest_" + q.metric] = q.target;
        }
        assert.equal(settleWalletQuestTiers(w, today, now).length, 2, "the other two tiers pay");
        assert.equal(w.xp_boost_pct, 300);
        assert.deepEqual(w.xp_boost_queue, []);
        assert.deepEqual(settleWalletQuestTiers(w, today, now), [], "once per day");
        // A schema-2 wallet keeps the 0013 quests for the rest of its day.
        const legacy = normalizeWallet({ quest_schema: 2, quest_counts_date: today, quest_steps: 2,
          quest_reviews: 0, quest_sprints: 0, daily_goal: 50 });
        assert.deepEqual(dailyQuestsFor(legacy, today).map((q) => [q.metric, q.target]),
          [["steps", 2], ["reviews", 3], ["sprints", 1]]);
        assert.match(dailyQuestsFor(legacy, today)[1].description, /rate Good or Easy on 3/);
    """)


def test_cloud_projection_counts_wins_and_server_quests_replace_it():
    run_browser_js(CLOUD_SETUP + r"""
        state.course.content.districts[0].steps.push({ id: "s3", kind: "bet" }, { id: "s4", kind: "bet" });
        state.data = cloudState(state.progress);
        let serverQuests = null;
        rpcHandler = async (name, args) => ({
          results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind, status: "ok" })),
          wallet: { xp: 40, streak_days: 1, gems: 23, xp_boost_tokens: 1, xp_boost_mult: 1, xp_boost_pct: 150,
            xp_boost_until: new Date(Date.now() + 899000).toISOString(), xp_boost_queue: [], daily_goal: 50,
            daily_xp: 30, daily_xp_date: day() },
          course_xp: 30, quests: serverQuests, claimed_achievements: [], opened_chests: [],
        });
        const kinds = questKindTrio(QUEST_SEED, questDay());
        const a = updateCloudProgress("/api/complete_step", { step_id: "bet" });
        const b = updateCloudProgress("/api/complete_step", { step_id: "s3" });
        const c = updateCloudProgress("/api/complete_step", { step_id: "s4" });
        const expected = kinds.map((k, i) => (k === "steps" && questKindTarget(k, 50) <= 3) ? ["bronze", "silver", "gold"][i] : null).filter(Boolean);
        assert.deepEqual([a.xp.quests_won, b.xp.quests_won, c.xp.quests_won].map((w) => w).flat(),
          expected, "the steps tier pays on the step that reaches its target");
        const g = state.data.gamification;
        assert.equal(boostMultiplier(g), 1.5);
        assert.ok(boostRemaining(g) > 890);
        const d = updateCloudProgress("/api/quiz", { step_id: "quiz", choice: 0 });
        assert.equal(d.xp.gained, boostedXp(20 + (state.progress.combo >= 3 ? 5 : 0), 150), "mcq 20 at 1.5x");
        assert.equal(xpGainLabel(d.xp), `+${d.xp.gained} XP (1.5× Boost)`);
        assert.deepEqual(state.progress.claims.map((cl) => cl.kind), ["step", "step", "step", "step"], "no client quest claim");
        assert.equal(updateCloudProgress("/api/quest/progress", { kind: "lessons" }).claim_id, null);
        for (const key of ["xp_boost_pct", "xp_boost_queue", "quest_wins", "quest_wins_date", "quest_tiers_won"]) {
          assert.equal(progressRowPayload(state.progress, "x").meta[key], undefined, key + " never reaches course_progress");
        }
        serverQuests = { date: questDay(), wins: 4, tiers: [
          { id: "bronze", metric: "steps", target: 2, progress: 2, won: true },
          { id: "silver", metric: "reviews", target: 3, progress: 1, won: false },
          { id: "gold", metric: "xp", target: 50, progress: 30, won: false }] };
        await progressQueue;
        const after = state.data.gamification;
        // The wallet adopts the server's kinds for the day and its per-kind progress.
        assert.deepEqual(after.quest_kinds, ["steps", "reviews", "xp"]);
        assert.deepEqual(dailyQuestsFor(after).map((q) => [q.metric, q.progress, q.won]),
          [["steps", 2, true], ["reviews", 1, false], ["xp", 30, false]]);
        assert.equal(after.xp_boost_pct, 150);
    """)


def test_today_lists_three_quests_with_potions_and_accessible_rewards():
    run_browser_js(r"""
        const today = day();
        const g = { daily_goal: 100, daily_xp: 10, daily_xp_date: today, quest_schema: QUEST_SCHEMA, quest_counts_date: today,
          quest_steps: 0, quest_reviews: 0, quest_lessons: 0, quest_replays: 0, quest_kinds: ["steps", "reviews", "xp"],
          quest_tiers_won: [today + ":bronze"] };
        const html = todayRailHtml(g);
        assert.equal((html.match(/data-quest-tier=/g) || []).length, 3);
        assert.match(html, /aria-label="Bronze quest, 1\.5× XP for 15 min"/);
        assert.match(html, /aria-label="Silver quest, 2× XP for 15 min"/);
        assert.match(html, /aria-label="Gold quest, 3× XP for 15 min"/);
        // The title IS the description: one short line, no second line.
        assert.match(html, /<strong>Finish 3 new lesson steps<\/strong>/);
        assert.match(html, /<strong>Pass 5 Anki cards<\/strong>/);
        assert.match(html, /<strong>Earn 100 XP today<\/strong>/);
        assert.doesNotMatch(html, /today-quest-desc|today-quest-note/, "no second line under the quest");
        assert.match(html, /data-quest-tier="bronze"[\s\S]*?Completed/);
        assert.match(html, /data-quest-tier="silver"[\s\S]*?0 of 5 reviews/);
        assert.match(html, /#go-flask-bronze-b/);
        assert.match(html, /#go-flask-gold-b/, "the next tier keeps its gold bottle visible");
        assert.doesNotMatch(html, /role="button"/, "a quest row never navigates anywhere");
        assert.match(html, /aria-label="Finish 3 new lesson steps quest"[^>]*aria-valuenow="0" aria-valuemax="3"[^>]*aria-valuetext="0 of 3 steps"/);
        assert.match(html, /aria-label="Earn 100 XP today quest"[^>]*aria-valuenow="10" aria-valuemax="100"[^>]*aria-valuetext="10 of 100 xp"/);
        assert.doesNotMatch(html, /Bonus quest/, "the rotating gem quest is gone");
        // Yesterday's work never shows today: fresh counters, fresh tiers.
        const fresh = todayRailHtml({ daily_goal: 50, quest_wins_date: "2020-01-01", quest_wins: 9, quest_tiers_won: ["2020-01-01:gold"] });
        assert.match(fresh, /aria-valuenow="0"/);
    """)


def test_quest_wins_celebrate_in_the_lesson_or_as_a_toast():
    run_browser_js(r"""
        const cards = [];
        notify = (item) => cards.push(item);
        state.data = { gamification: normalizeWallet({}) };
        state.view = "map";
        state.lesson = null;
        noteXpRewards({ quests_won: ["bronze", "silver"] });
        assert.equal(cards.at(-1).tier, "milestone");
        assert.equal(cards.at(-1).title, "Bronze and Silver quests complete.");
        assert.equal(cards.at(-1).detail, "1.5×, 2× XP Boosts for 15 minutes each.");
        noteXpRewards({ quests_won: ["gold"] });
        assert.equal(cards.at(-1).title, "Gold quest complete.");
        assert.equal(cards.at(-1).detail, "3× XP Boost for 15 minutes.");
        state.view = "mission";
        state.lesson = { questTiersWon: ["bronze"] };
        const before = cards.length;
        noteXpRewards({ quests_won: ["silver"] });
        assert.equal(cards.length, before, "inside a lesson the completion screen shows it");
        assert.deepEqual(state.lesson.questTiersWon, ["bronze", "silver"]);
    """)


def test_the_countdown_hands_over_to_the_next_queued_boost():
    run_browser_js(r"""
        const cards = [];
        notify = (item) => cards.push(item);
        const intervals = [];
        globalThis.setInterval = (fn, ms) => { intervals.push([fn, ms]); return intervals.length; };
        globalThis.clearInterval = () => {};
        const pill = { textContent: "" };
        document.body = { classList: { toggle() {}, remove() {} } };
        document.querySelectorAll = () => [pill];
        let redraws = 0;
        renderTopbar = () => { redraws++; };
        renderMap = () => {};
        state.view = "map";
        const now = Date.now();
        state.data = { gamification: normalizeWallet({ xp_boost_until: new Date(now + 60000).toISOString(), xp_boost_pct: 300,
          xp_boost_queue: [{ pct: 150, seconds: 600 }] }) };
        syncBoostTicker();
        assert.equal(boostTickerPct, 300);
        assert.match(boostPillHtml(), /#go-flask-gold-b/);
        assert.doesNotMatch(consumableCardsHtml(), /XP Boost/, "boosts are not sold in the shop any more");
        const realNow = Date.now;
        Date.now = () => now + 2 * 60000;
        intervals[0][0]();
        assert.equal(cards.at(-1).title, "3× XP Boost ended.");
        assert.equal(cards.at(-1).detail, "1.5× is running now.");
        assert.equal(redraws, 1, "the pills redraw with the new multiplier");
        assert.match(pill.textContent, /^09:00$/);
        assert.match(boostPillHtml(), /#go-flask-bronze-b/);
        Date.now = () => now + 12 * 60000;
        intervals[0][0]();
        assert.equal(cards.at(-1).title, "1.5× XP Boost ended.");
        assert.equal(cards.at(-1).detail, "");
        Date.now = realNow;
    """)

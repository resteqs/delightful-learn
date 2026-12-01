"""Client side of the reward round: cloud replay XP through claim_lesson_replay, replay eligibility, quest tier fills
from the pre-lesson value, and the unit-unlock celebration that replaced the chapter modal."""

from tests.test_static_auth import CLOUD_SETUP, run_browser_js

REPLAY_SERVER = r"""
    state.course.content.districts[0].lessons = [{ id: "L1", step_ids: ["bet", "quiz"] }];
    const replayCalls = [];
    let replayStatus = "ok";
    rpcHandler = async (name, args) => {
      if (name === "claim_lesson_replay") {
        replayCalls.push(args);
        return replayStatus === "ok" ? { status: "ok", gained: 5, lesson_id: "L1", daily_goal_reached: false } : { status: replayStatus, gained: 0 };
      }
      return {
        results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind, status: "ok" })),
        wallet: { xp: 0, streak_days: 1 }, course_xp: 40 + replayCalls.length * 5, opened_chests: [], claimed_achievements: [],
      };
    };
"""


def test_cloud_replay_pays_through_its_own_rpc_and_never_reaches_claim_rewards():
    run_browser_js(CLOUD_SETUP + REPLAY_SERVER + r"""
        assert.throws(() => updateCloudProgress("/api/lesson/replay", { lesson_id: "L1" }), /Pass every step/);
        updateCloudProgress("/api/complete_step", { step_id: "bet" });
        updateCloudProgress("/api/quiz", { step_id: "quiz", choice: 0 });
        await progressQueue;
        const winsBefore = state.data.gamification.quest_wins;
        const res = updateCloudProgress("/api/lesson/replay", { lesson_id: "bet" });
        assert.ok(res.claim_id, "queued, server-decided");
        assert.equal(res.xp, undefined, "no local preview of replay XP");
        const settled = await awaitClaim(res.claim_id);
        assert.equal(settled.status, "ok");
        assert.equal(settled.gained, 5);
        await progressQueue;
        assert.deepEqual(replayCalls, [{ p_course_id: "course-1", p_lesson_id: "L1" }], "canonical lesson id, one call");
        const sent = rpcCalls.filter(([name]) => name === "claim_rewards").flatMap(([, args]) => args.p_claims);
        assert.ok(sent.every((c) => c.kind !== "replay"), "replays never reach claim_rewards");
        assert.equal(rpcCalls.at(-1)[0], "claim_rewards", "the wallet refreshes after a replay");
        assert.equal(state.data.gamification.xp, 45, "course XP comes from the server");
        assert.equal(state.data.gamification.quest_wins, winsBefore, "a replay is not a quest win");
        assert.equal(pendingClaims().length, 0);
    """)


def test_cloud_replay_runs_once_even_if_the_wallet_refresh_fails_and_tolerates_a_missing_migration():
    run_browser_js(CLOUD_SETUP + REPLAY_SERVER + r"""
        state.progress = { ...state.progress, completed_events: ["step-bet", "step-quiz"] };
        state.data = cloudState(state.progress);
        let failRefresh = true;
        const inner = rpcHandler;
        rpcHandler = async (name, args) => {
          if (name === "claim_rewards" && failRefresh) { failRefresh = false; throw Object.assign(new Error("offline"), { code: "08006" }); }
          return inner(name, args);
        };
        const res = updateCloudProgress("/api/lesson/replay", { lesson_id: "L1" });
        const waiting = awaitClaim(res.claim_id);
        await progressQueue;
        queueCloudProgress();
        await progressQueue;
        const settled = await waiting;
        assert.equal(settled.gained, 5);
        assert.equal(replayCalls.length, 1, "the retry does not ask the server twice");

        // Before migration 0012 the RPC is missing: the entry is dropped and pays nothing.
        rpcHandler = async (name, args) => {
          if (name === "claim_lesson_replay") throw Object.assign(new Error("missing"), { code: "PGRST202" });
          return inner(name, args);
        };
        const again = updateCloudProgress("/api/lesson/replay", { lesson_id: "L1" });
        const outcome = awaitClaim(again.claim_id);
        await progressQueue;
        assert.deepEqual({ status: (await outcome).status, gained: (await outcome).gained }, { status: "unavailable", gained: 0 });
        assert.equal(pendingClaims().length, 0, "the queue never wedges");
    """)


def test_replay_needs_a_fresh_full_pass_of_a_passed_lesson():
    run_browser_js(CLOUD_SETUP + r"""
        const lesson = { id: "L1", step_ids: ["bet", "quiz"] };
        state.progress = { ...state.progress, completed_events: ["step-bet", "step-quiz"] };
        state.data = cloudState(state.progress);
        const base = { lesson, reviewing: true, freshStart: true };
        assert.equal(replayEligible(base), true);
        assert.equal(replayEligible({ ...base, reviewing: false }), false, "a first completion pays its steps instead");
        assert.equal(replayEligible({ ...base, freshStart: false }), false, "reopened at a step or resumed mid-way");
        assert.equal(replayEligible({ ...base, localSaveFailed: true }), false);
        state.progress = { ...state.progress, completed_events: ["step-bet", "skip-quiz"] };
        state.data = cloudState(state.progress);
        assert.equal(replayEligible(base), false, "a skipped exercise never pays a replay");

        // The completion screen never claims twice for the same pass.
        let calls = 0;
        walletAction = async () => { calls++; return { xp: { status: "ok", gained: 5 } }; };
        renderTopbar = () => {};
        state.progress = { ...state.progress, completed_events: ["step-bet", "step-quiz"] };
        state.data = cloudState(state.progress);
        const completed = { ...base, gained: 0 };
        await claimLessonReplay(completed);
        await claimLessonReplay(completed);
        assert.equal(calls, 1);
        assert.equal(completed.gained, 5);
        assert.match(replayNoteText(completed.replay), /\+5 XP/);
        assert.match(replayNoteText({ status: "duplicate", gained: 0 }), /already earned/);
    """)


def test_quest_tiers_fill_from_the_wins_before_the_lesson():
    run_browser_js(CLOUD_SETUP + r"""
        const today = questDay();
        const g = { ...state.data.gamification, quest_wins_date: today, quest_wins: 4, daily_goal: 50, quest_tiers_won: [`${today}:bronze`] };
        prefersReducedMotion = () => false;
        const html = completionQuestTiersHtml({ startingQuestWins: 2 }, g);
        assert.match(html, /data-quest-tier="bronze" class="won"/);
        assert.match(html, /tier-bronze" data-to="1.0000" style="--progress:0.6667"/, "bronze fills 2/3 -> 3/3");
        assert.match(html, /tier-silver" data-to="0.6667" style="--progress:0.3333"/, "silver fills 2/6 -> 4/6");
        const resumed = completionQuestTiersHtml({}, g);
        assert.match(resumed, /tier-silver" data-to="0.6667" style="--progress:0.6667"/, "no start value: no fake fill");
        const again = completionQuestTiersHtml({ startingQuestWins: 2 }, g, { silver: 4 });
        assert.match(again, /tier-silver" data-to="0.6667" style="--progress:0.6667"/, "a re-render continues from the screen");
        prefersReducedMotion = () => true;
        assert.match(completionQuestTiersHtml({ startingQuestWins: 2 }, g), /tier-silver" data-to="0.6667" style="--progress:0.6667"/);
    """)


def test_unit_unlock_is_celebrated_once_on_the_home_path_without_a_modal():
    run_browser_js(CLOUD_SETUP + r"""
        state.course.content.districts[0].lessons = [{ id: "L1", step_ids: ["bet", "quiz"] }];
        state.course.content.districts[1].lessons = [{ id: "L2", step_ids: ["c1"] }];
        state.progress = { ...state.progress, completed_events: ["step-bet", "step-quiz"] };
        state.data = cloudState(state.progress);
        assert.equal(typeof showChapterGate, "undefined", "the chapter modal is gone");
        const pending = pendingUnitUnlock();
        assert.equal(pending.di, 1);

        state.view = "map";
        onboardingStage = () => "done";
        prefersReducedMotion = () => true;
        const focused = [];
        const classes = new Set();
        const after = [];
        let height = 0;
        const section = {
          getBoundingClientRect: () => ({ height }),
          classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
          scrollIntoView: () => {},
          querySelector: (sel) => sel === ".unit-banner" ? { after: (el) => after.push(el) }
            : sel === ".path-node.current" ? { focus: () => focused.push("L2") } : null,
        };
        const path = { inert: false };
        document.getElementById = (id) => id === "unit-1" ? section : null;
        document.querySelector = (sel) => sel === ".path-layout" ? path : null;
        document.createElement = () => {
          const attrs = {};
          return { innerHTML: "", setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k], querySelector: () => null, isConnected: true };
        };
        const opened = [];
        openLesson = (...args) => opened.push(args);
        celebrateUnitUnlock();
        assert.equal(after.length, 0, "the small-window screen hides the path");
        assert.equal(pendingUnitUnlock().di, 1, "reveals once the path is visible");
        height = 100;
        celebrateUnitUnlock();
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.equal(after.length, 1, "ribbon under the unit banner");
        assert.equal(after[0].getAttribute("role"), "status", "announced politely");
        assert.match(after[0].innerHTML, /Unit 2 unlocked/);
        assert.ok(classes.has("unit-unlocked"));
        assert.equal(path.inert, false, "nothing stays blocked");
        assert.deepEqual(focused, ["L2"], "keyboard focus lands on the new unit's first lesson");
        assert.deepEqual(opened, [], "it does not open the lesson by itself");
        assert.equal(pendingUnitUnlock(), null, "once per unit");
        celebrateUnitUnlock();
        assert.equal(after.length, 1);
    """)

"""Cloud rewards go through claim_rewards; lesson-flow fixes from the security audit."""

from tests.test_static_auth import CLOUD_SETUP, run_browser_js


def test_server_wallet_replaces_the_local_preview_and_rejections_roll_back():
    run_browser_js(CLOUD_SETUP + r"""
        const today = day();
        rpcHandler = async (name, args) => {
          if (name !== "claim_rewards") return null;
          return {
            results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind,
              status: c.kind === "achievement" ? "rejected" : "ok", reason: "Achievement criteria not met" })),
            wallet: { xp: 500, streak_days: 4, gems: 7, weekly_xp: 33, weekly_xp_reset_at: weekStart(today) + "T00:00:00+00:00",
              streak_freezes: 2, streak_frozen_dates: [], last_active_date: today, xp_boost_tokens: 3, xp_boost_mult: 1,
              daily_xp: 33, daily_xp_date: today, daily_goal: 50, daily_goal_claimed_date: "", unlocked_cosmetics: [],
              achievements: [] },
            course_xp: 12,
            quests: { date: questDay(), wins: 2, tiers: [
              { id: "bronze", metric: "steps", target: 2, progress: 2, won: true },
              { id: "silver", metric: "reviews", target: 3, progress: 1, won: false },
              { id: "gold", metric: "xp", target: 50, progress: 33, won: false }] },
            claimed_achievements: [], opened_chests: [],
          };
        };
        state.achievements = ["full_mastery"];
        updateCloudProgress("/api/complete_step", { step_id: "bet" });
        updateCloudProgress("/api/achievement/claim", { achievement_id: "full_mastery" });
        assert.equal(state.data.gamification.gems, 20 + 1 + 100, "optimistic preview");
        await progressQueue;
        const g = state.data.gamification;
        assert.equal(g.gems, 7);
        assert.equal(g.xp, 12, "course XP is the server's");
        assert.equal(g.streak_days, 4);
        assert.equal(g.weekly_xp, 33);
        assert.equal(g.xp_boost_tokens, 3);
        assert.equal(g.quest_wins, 2, "the server's win count replaces the preview");
        assert.deepEqual(dailyQuestsFor(g).map((q) => [q.metric, q.progress, q.won]),
          [["steps", 2, true], ["reviews", 1, false], ["xp", 33, false]], "per-kind progress from the server");
        assert.ok(!g.completed_events.includes("ach-full_mastery"), "rejected claim marker removed");
        assert.ok(!state.achievements.includes("full_mastery"), "can be earned again later");
        assert.equal(state.progress.claims.length, 0);
        assert.deepEqual(rpcCalls.at(-1)[1].p_claims.map((c) => c.kind), ["step", "achievement"]);
        assert.equal(rpcCalls.at(-1)[1].p_course_id, "course-1");
        assert.equal(Object.hasOwn(rpcCalls.at(-1)[1], "p_date"), false);
    """)


def test_cloud_chest_waits_for_the_server_roll_and_cannot_open_twice():
    run_browser_js(CLOUD_SETUP + r"""
        state.course.content.districts[0].lessons = [{ id: "L1", step_ids: ["bet", "quiz"] }];
        let rolls = 0;
        rpcHandler = async (name, args) => ({
          results: args.p_claims.map((c) => c.kind === "chest"
            ? (rolls++ ? { id: c.id, kind: "chest", status: "duplicate" } : { id: c.id, kind: "chest", status: "ok", reward: { kind: "gems", amount: 40 } })
            : { id: c.id, kind: c.kind, status: "ok" }),
          wallet: { xp: 0, streak_days: 1 }, course_xp: 40, opened_chests: rolls ? ["L1"] : [], claimed_achievements: [],
        });
        assert.throws(() => updateCloudProgress("/api/chest/open", { lesson_id: "L1" }), /Finish every step/);
        updateCloudProgress("/api/complete_step", { step_id: "bet" });
        updateCloudProgress("/api/quiz", { step_id: "quiz", choice: 0 });
        const opened = updateCloudProgress("/api/chest/open", { lesson_id: "L1" });
        assert.ok(opened.claim_id);
        assert.equal(opened.reward, undefined, "no local roll");
        assert.equal(state.data.gamification.gems, 22, "no gems until the server rolls");
        const settled = await awaitClaim(opened.claim_id);
        assert.deepEqual(settled.reward, { kind: "gems", amount: 40 });
        await progressQueue;
        assert.ok(state.progress.completed_events.includes("chest-L1"));
        assert.throws(() => updateCloudProgress("/api/chest/open", { lesson_id: "L1" }), /already open/);
    """)


def test_first_attempts_survive_reopening_and_replays_earn_no_first_try_credit():
    run_browser_js(r"""
        state.sbUser = { id: "student" };
        const quests = [];
        questProgress = (kind) => quests.push(kind);
        const beat = { stepId: "quiz", beatIndex: 0 };
        state.lesson = { beats: [beat], correctChecks: 0, bestCombo: 0, reviewing: false };
        state.beatIdx = 0;
        recordLessonCheck(false, { quest: true });
        assert.equal(isFirstAttempt(beat), false);
        // Reopen: a fresh lesson object, the right answer now.
        state.lesson = { beats: [beat], correctChecks: 0, bestCombo: 0, reviewing: false };
        recordLessonCheck(true, { quest: true });
        assert.deepEqual(quests, [], "the miss is remembered, no first-try credit");
        assert.equal(state.lesson.firstAttempts.get(0), false, "accuracy keeps the original miss");

        // A step that was already done before the check never counts, even on its first stored attempt.
        const done = { stepId: "known", beatIndex: 0 };
        state.lesson = { beats: [done], correctChecks: 0, bestCombo: 0, reviewing: false };
        recordLessonCheck(true, { fresh: false, quest: true });
        assert.deepEqual(quests, []);

        const fresh = { stepId: "new", beatIndex: 2 };
        state.lesson = { beats: [fresh], correctChecks: 0, bestCombo: 0, reviewing: false };
        recordLessonCheck(true, { quest: true });
        assert.deepEqual(quests, ["first_try"]);
        // Micro-checks (no quest flag) never move the server-counted quest.
        const micro = { stepId: "new", beatIndex: 1 };
        state.lesson = { beats: [micro], correctChecks: 0, bestCombo: 0, reviewing: false };
        recordLessonCheck(true);
        assert.deepEqual(quests, ["first_try"]);
    """)


def test_reload_during_recall_resumes_on_the_same_card_and_keeps_the_chest():
    run_browser_js(r"""
        state.sbUser = { id: "student" };
        const district = { id: "M", chapter: "Unit", steps: [{ id: "s1", title: "S", kind: "story_concept" }],
          lessons: [{ id: "lesson", title: "Lesson", step_ids: ["s1"] }] };
        const cards = ["c1", "c2", "c3"].map((id) => ({ card_id: id, module: "M", front: id, back: id, lesson_step_ids: ["s1"] }));
        state.course = { id: "course", content: { districts: [district], cards } };
        state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {} };
        state.data = { districts: [district], gamification: { completed_events: [] }, srs: { unlocked_count: 0 } };
        render = () => {};
        primeAudio = () => {};
        openLesson(0, 0);
        assert.equal(state.lesson.beats.filter((b) => b.kind === "beat_anki").length, 3);
        // The step completes, the learner rates c1 and moves on to c2, then reloads.
        state.data.gamification.completed_events = ["step-s1"];
        state.progress.srs_state.c1 = { unlocked: true, repetitions: 1 };
        state.beatIdx = state.lesson.beats.findIndex((b) => b.kind === "beat_anki" && b.card.card_id === "c2");
        storeLessonCursor();
        state.view = "map";
        state.lesson = null;
        state.inFlight = true;
        assert.equal(resumeActiveLesson(), true);
        assert.equal(activeLessonBeat().card.card_id, "c2", "not c3: rated cards drop out of the list");
        assert.equal(state.lesson.reviewing, false, "the chest is still offered");
    """)


def test_recall_rates_once_after_a_failed_save_and_moves_again_to_the_back():
    run_browser_js(r"""
        const buttons = [0, 3, 4, 5].map((q) => ({ dataset: { q: String(q) }, disabled: false, focus() {} }));
        // Shared recall deck: rating buttons already showing (revealed), no reveal button.
        const node = { querySelectorAll: (sel) => sel === ".rate-btn" ? buttons : [], querySelector: () => null };
        const c1 = { kind: "beat_anki", card: { card_id: "c1" } };
        const c2 = { kind: "beat_anki", card: { card_id: "c2" } };
        state.lesson = { beats: [c1, c2], reviewedCardIds: new Set(), recalledCardIds: new Set() };
        state.beatIdx = 0;
        const toasts = [];
        toast = (message) => toasts.push(message);
        renderTopbar = renderMission = storeLessonCursor = playSound = recordLessonXp = spawnSparkles = () => {};
        prefersReducedMotion = () => true;
        // Cards change inside the same page (the stack refills) instead of re-mounting the lesson.
        const swaps = [];
        swapRecallBeat = (_, idx) => { swaps.push(idx); state.beatIdx = idx; };
        let calls = 0;
        api = async () => { calls++; throw new Error("offline"); };
        bindAnkiBeat(node, c1, 0);
        const first = buttons[0].onclick({ detail: 1 });
        buttons[0].onclick({ detail: 1 });
        await first;
        assert.equal(calls, 1);
        assert.equal(state.lesson.beats[0], c1);
        assert.ok(buttons.every((button) => !button.disabled));
        assert.match(toasts.at(-1), /couldn't be saved/);
        api = async () => ({ state: null });
        countCardReview = () => { calls += 10; };
        await buttons[0].onclick({ detail: 1 });
        assert.equal(state.lesson.beats[0], c2);
        assert.equal(state.lesson.beats[1], c1);
        assert.equal(state.beatIdx, 0);
        assert.deepEqual(swaps, [0]);
        assert.equal(calls, 11);
        assert.equal(state.lesson.recall.combo, 0);
        let advanced;
        advanceLesson = (last) => { advanced = last; };
        bindAnkiBeat(node, c2, 0);
        await buttons[2].onclick({ detail: 1 });
        assert.equal(advanced, undefined, "a card is still waiting, so the deck refills in place");
        assert.deepEqual(swaps, [0, 1]);
        assert.ok(state.lesson.recalledCardIds.has("c2"));
        assert.equal(state.lesson.recall.combo, 1);
        bindAnkiBeat(node, c1, 1);
        await buttons[3].onclick({ detail: 1 });
        assert.equal(advanced, true, "the last card finishes the recall");
    """)


def test_skipping_records_markers_for_labs_and_code_and_pays_nothing():
    run_browser_js(r"""
        const els = {};
        const host = { firstElementChild: {}, replaceChildren() {} };
        document.getElementById = (id) => id === "lesson-footer-host" ? host : id === "bet-options" ? null
          : (els[id] ||= { id, className: "", textContent: "", disabled: false, focus() {}, classList: { add() {}, remove() {} } });
        state.data = { gamification: { completed_events: [] } };
        const lab = { id: "lab", kind: "live_lab" }, code = { id: "code", kind: "code" };
        state.lesson = { complete: false, beats: [
          { kind: "live_lab", step: lab, stepId: "lab", isLastOfStep: true, beatIndex: 0 },
          { kind: "code", step: code, stepId: "code", isLastOfStep: true, beatIndex: 0 },
          { kind: "beat_md", step: { id: "end", kind: "story_concept" }, stepId: "end", isLastOfStep: false, beatIndex: 0 },
        ] };
        const completed = [];
        const skipped = [];
        applyLessonProgress = (path, body) => {
          if (path === "/api/skip_step") {
            skipped.push(body.step_id);
            state.data.gamification.completed_events.push("skip-" + body.step_id);
          } else completed.push(body.step_id);
          return { xp: { gained: 0 } };
        };
        advanceLesson = () => {};
        playSound = () => {};
        recordLessonXp = () => {};
        unlockAchievement = () => {};
        for (const [idx, id] of [[0, "lab"], [1, "code"]]) {
          state.beatIdx = idx;
          renderMissionFooter();
          const primary = els["btn-primary-footer"];
          assert.equal(primary.textContent, "Skip for now", id);
          primary.onclick({ detail: 1 });
        }
        assert.deepEqual(completed, [], "skips pay nothing and complete no step");
        // A skipped code exercise or lab finishes the lesson for unlocking but stays open (no step- event).
        assert.deepEqual(skipped, ["lab", "code"]);
        assert.ok(isStepSkipped("code") && !isStepDone("code") && isStepFinished("code"));
        assert.ok(isStepSkipped("lab") && !isStepDone("lab") && isStepFinished("lab"));
        state.beatIdx = 1;
        renderMissionFooter();
        els["btn-primary-footer"].onclick({ detail: 1 });
        assert.deepEqual(skipped, ["lab", "code"], "a second skip writes nothing new");
        state.labCache.lab = { ran: true };
        state.beatIdx = 0;
        renderMissionFooter();
        assert.equal(els["btn-primary-footer"].textContent, "Continue");
        els["btn-primary-footer"].onclick({ detail: 1 });
        assert.deepEqual(completed, ["lab"]);
    """)


def test_cloud_code_skip_finishes_the_lesson_records_it_before_claims_and_pays_once():
    run_browser_js(CLOUD_SETUP + r"""
        state.course.content.districts[0].steps.push({ id: "code", kind: "code" });
        state.course.content.districts[0].lessons = [{ id: "L1", step_ids: ["bet", "code"] }];
        const order = [];
        rpcHandler = async (name, args) => {
          order.push(name);
          if (name === "record_code_skip") return { status: "ok", lessons: ["L1"] };
          return {
            results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind, status: "ok", ...(c.kind === "chest" ? { reward: { kind: "gems", amount: 5 } } : {}) })),
            wallet: { xp: 0, streak_days: 1 }, course_xp: 10, opened_chests: [], claimed_achievements: [],
          };
        };
        updateCloudProgress("/api/complete_step", { step_id: "bet" });
        assert.throws(() => updateCloudProgress("/api/skip_step", { step_id: "bet" }), /Only code exercises/);
        const res = updateCloudProgress("/api/skip_step", { step_id: "code" });
        assert.equal(res.xp, undefined, "a skip pays nothing");
        updateCloudProgress("/api/skip_step", { step_id: "code" });
        assert.equal(state.progress.completed_events.filter((e) => e === "skip-code").length, 1);
        assert.equal(pendingClaims().filter((c) => c.kind === "skip").length, 1);
        const lesson = state.data.districts[0].lessons?.[0] || { step_ids: ["bet", "code"] };
        assert.ok(lessonDone(lesson) && !lessonFullyDone(lesson));
        const opened = updateCloudProgress("/api/chest/open", { lesson_id: "L1" });
        assert.ok(opened.claim_id, "a lesson finished by a skip opens its chest");
        await progressQueue;
        const skipCall = rpcCalls.find(([name]) => name === "record_code_skip");
        assert.deepEqual(skipCall[1], { p_course_id: "course-1", p_step_id: "code" });
        assert.ok(order.indexOf("record_code_skip") < order.indexOf("claim_rewards"), "lesson record before quest/chest claims");
        const sent = rpcCalls.filter(([name]) => name === "claim_rewards").flatMap(([, args]) => args.p_claims);
        assert.ok(sent.every((c) => c.kind !== "skip"), "skips never reach claim_rewards");
        assert.equal(pendingClaims().length, 0);
        // Passing the code later pays the step once; the chest stays opened.
        const passed = updateCloudProgress("/api/run_code", { step_id: "code", passed: true });
        assert.ok(passed.xp.gained > 0);
        assert.equal(updateCloudProgress("/api/run_code", { step_id: "code", passed: true }).xp.gained, 0);
        assert.ok(!isStepSkipped("code") && isStepDone("code"));
    """)


def test_answered_checks_keep_every_choice_mark_and_explanation():
    run_browser_js(r"""
        const check = { question: "Pick", options: ["A1", "B1", "C1"], feedback: ["Nope", "Yes, because", "No"] };
        const html = microCheckHtml(check, 2, { picked: 1, correct: true, wrong: new Set([0]) }, true);
        for (const option of ["A1", "B1", "C1"]) assert.match(html, new RegExp(option));
        assert.match(html, /choice-tile wrong[^]*?A1[^]*?choice-mark miss/);
        assert.match(html, /choice-tile correct[^]*?B1[^]*?choice-mark ok/);
        assert.match(html, /micro-feedback-row" >[^]*?beat-feedback ok[^]*?Yes, because/);
        assert.match(html, /micro-prompt-row">\s*<span class="micro-kubo">[^]*?mood-happy/, "Kubo stays beside the question");
        assert.doesNotMatch(html, /aria-keyshortcuts/, "read-only checks advertise no keys");
        const missed = microCheckHtml(check, 2, { picked: 2, correct: false, wrong: new Set([2]) });
        assert.match(missed, /micro-prompt-row">\s*<span class="micro-kubo">[^]*?mood-oops/);
        assert.match(missed, /beat-feedback err[^]*?No/);
    """)


def test_recall_deck_caps_the_stack_and_labels_every_interval():
    run_browser_js(r"""
        assert.equal((cardStackEdges(12).match(/recap-card-edge/g) ?? []).length, 4, "front card plus four edges");
        assert.equal((cardStackEdges(2).match(/recap-card-edge/g) ?? []).length, 1);
        const buttons = ratingButtonsHtml({ interval_previews: { "0": "<10m", "3": "1d", "4": "1d", "5": "1d" } }, false);
        assert.deepEqual([...buttons.matchAll(/rate-btn-int">([^<]*)</g)].map((m) => m[1]), ["&lt;10m", "1d", "1d", "1d"]);
        const fallback = ratingButtonsHtml({}, false);
        assert.deepEqual([...fallback.matchAll(/rate-btn-int">([^<]*)</g)].map((m) => m[1]), ["&lt;10m", "1d", "1d", "4d"]);
    """)

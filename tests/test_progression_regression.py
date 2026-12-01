"""Progression: a skipped code exercise finishes its lesson and opens the next one, now and after reload.

A saved `skip-<id>` marker counts like a pass for the path (and the chest) on both the local and the
cloud shapes, while rewards stay distinct: no step XP for the skip, no replay until a real pass.
The recall pile that follows a lesson only holds cards the learner can rate: a card locked because
every step of its lesson was skipped (lab plus code) can never be rated, and used to wedge the
lesson short of its completion screen, keeping the next lesson closed.
"""

from __future__ import annotations

import json

from tests.test_course_lib import studio  # noqa: F401  (fixture)
from tests.test_static_auth import CLOUD_SETUP, run_browser_js

# L1 ends in a skippable code exercise, L2 follows in the same unit, L3 sits in the next unit.
DISTRICTS_JS = r"""
  const districts = [
    { id: "M0", chapter: "First", steps: [
        { id: "read", kind: "story_concept" }, { id: "code", kind: "code" },
        { id: "wrap", kind: "debrief" }, { id: "after", kind: "story_concept" }],
      lessons: [{ id: "L1", title: "Lesson one", step_ids: ["read", "code", "wrap"] },
               { id: "L2", title: "Lesson two", step_ids: ["after"] }] },
    { id: "M1", chapter: "Second", steps: [{ id: "later", kind: "story_concept" }],
      lessons: [{ id: "L3", title: "Lesson three", step_ids: ["later"] }] },
  ];
  state.data = { districts, gamification: { completed_events: [] } };
  const lessons = districts.flatMap(lessonsForDistrict);
  const [l1, l2, l3] = lessons;
"""


def test_saved_skip_finishes_the_lesson_and_opens_the_next_one():
    run_browser_js(DISTRICTS_JS + r"""
    // A saved skipped state: only the code exercise is open, marked with a skip marker.
    state.data.gamification.completed_events = ["step-read", "skip-code", "step-wrap"];
    assert.ok(lessonDone(l1), "the chest still counts the skip-finished lesson");
    assert.ok(!lessonFullyDone(l1), "it was never fully passed");
    assert.deepEqual(findNextLesson(), { di: 0, li: 1, lesson: l2 }, "the path moves to the next lesson");
    assert.ok(canOpenLesson(0, 1), "the next lesson can be started right away");
    assert.ok(canOpenLesson(0, 0, "code"), "the skipped exercise stays one tap away");
    assert.equal(replayEligible({ reviewing: true, freshStart: true, lesson: l1 }), false,
      "a skipped lesson never pays a replay");

    // A fresh skip during this visit behaves the same, and a later pass pays the step once.
    state.data.gamification.completed_events = ["step-read", "step-wrap"];
    assert.deepEqual(findNextLesson(), { di: 0, li: 0, lesson: l1 });
    state.data.gamification.completed_events.push("skip-code");
    assert.deepEqual(findNextLesson(), { di: 0, li: 1, lesson: l2 }, "the skip itself moves the path");
    state.data.gamification.completed_events.push("step-code");
    assert.ok(canOpenLesson(0, 1) && canOpenLesson(0, 0), "everything before stays open");
    state.data.gamification.completed_events.push("step-after");
    assert.deepEqual(findNextLesson(), { di: 1, li: 0, lesson: l3 }, "a finished unit opens the next one");
    assert.ok(canOpenLesson(1, 0));
    """)


def test_cloud_saved_skip_keeps_the_next_lesson_open():
    run_browser_js(CLOUD_SETUP + r"""
    state.course.content.districts[0].steps.push({ id: "code", kind: "code" });
    state.course.content.districts[0].steps.push({ id: "after", kind: "story_concept" });
    state.course.content.districts[0].lessons = [{ id: "L1", title: "Lesson one", step_ids: ["bet", "quiz", "code"] },
                                                 { id: "L2", title: "Lesson two", step_ids: ["after"] }];
    rpcHandler = async () => ({ results: [], wallet: { xp: 0, streak_days: 0 } });

    // A skip saved on the server before this visit: the cloud row carries the marker.
    state.progress.completed_events = ["step-bet", "step-quiz", "skip-code"];
    state.data = cloudState(state.progress);
    const [l1, l2] = state.data.districts[0].lessons;
    assert.ok(lessonDone(l1) && !lessonFullyDone(l1));
    assert.deepEqual(findNextLesson(), { di: 0, li: 1, lesson: l2 }, "the saved skip keeps the path open");
    assert.ok(canOpenLesson(0, 1), "the next lesson starts from the saved cloud row");

    // A fresh skip through the cloud queue moves the path the same way.
    state.progress.completed_events = ["step-bet", "step-quiz"];
    state.data = cloudState(state.progress);
    updateCloudProgress("/api/skip_step", { step_id: "code" });
    assert.deepEqual(findNextLesson(), { di: 0, li: 1, lesson: l2 });
    assert.ok(canOpenLesson(0, 1));

    // Passing the exercise later pays the step once and leaves the path where it is.
    const paid = updateCloudProgress("/api/run_code", { step_id: "code", passed: true });
    assert.ok(paid.xp.gained > 0, "the step XP arrives with the real pass");
    assert.equal(updateCloudProgress("/api/run_code", { step_id: "code", passed: true }).xp.gained, 0);
    assert.ok(canOpenLesson(0, 1) && canOpenLesson(0, 0));
    await progressQueue;
    """)


def test_local_studio_saved_skip_opens_the_next_lesson(studio):
    """The local server's own saved skip state moves the path, with its reward rules intact."""
    from course_lib.curriculum import DISTRICTS

    earlier = [sid for d in DISTRICTS[:1] for l in d["lessons"][:4] for sid in l["step_ids"]]
    for step_id in earlier:
        assert studio.post("/api/complete_step", json={"step_id": step_id}).status_code == 200
    assert studio.post("/api/skip_step", json={"step_id": "m0_s6"}).status_code == 200
    assert studio.post("/api/complete_step", json={"step_id": "m0_s7"}).status_code == 200

    # Rewarded completion stays distinct: the chest opens once for the skip-finished lesson, its replay does not pay.
    assert studio.post("/api/chest/open", json={"lesson_id": "m0_l4"}).status_code == 200
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_l4"}).status_code == 409

    saved = json.loads(studio.gam_path.read_text())["completed_events"]
    assert "skip-m0_s6" in saved and "step-m0_s6" not in saved
    events = json.dumps(saved)
    districts = json.dumps(DISTRICTS)
    run_browser_js(rf"""
    state.data = {{ districts: {districts}, gamification: {{ completed_events: {events} }} }};
    const lessons = state.data.districts.flatMap(lessonsForDistrict);
    const m0l4 = lessons.find((l) => l.id === "m0_l4");
    const m1l1 = lessons.find((l) => l.id === "m1_l1");
    assert.ok(lessonDone(m0l4) && !lessonFullyDone(m0l4), "chest rules still count the skip");
    assert.deepEqual(findNextLesson(), {{ di: 1, li: 0, lesson: m1l1 }}, "the saved skip opens the next unit");
    assert.ok(canOpenLesson(1, 0), "the next lesson starts from Learn after the reload");
    assert.ok(canOpenLesson(0, 4, "m0_s6"), "the skipped exercise stays reachable");
    assert.equal(replayEligible({{ reviewing: true, freshStart: true, lesson: m0l4 }}), false);
    """)


def test_recall_pile_skips_cards_the_learner_cannot_rate():
    """The complaint fixture: a lab-and-code lesson finished by skips alone has locked cards.

    Locked cards cannot be rated (the server rejects them), and the recall pile used to include them
    anyway, so the lesson could never pass its last beats and the next lesson stayed closed.
    """
    run_browser_js(r"""
    state.course = null; // local studio shape
    const lesson = { id: "m4_l2", title: "Lab and code", step_ids: ["lab", "code"] };
    const storyLesson = { id: "m4_l1", title: "Story", step_ids: ["story", "code"] };
    const districts = [{ id: "M4", chapter: "PPO", steps: [
      { id: "story", kind: "story_concept" }, { id: "lab", kind: "live_lab" }, { id: "code", kind: "code" }] }];
    const cards = (unlocked) => [
      { card_id: "C1", lesson_step_ids: ["lab", "code"], unlocked, reviewed: false },
      { card_id: "C2", lesson_step_ids: ["lab", "code"], unlocked: true, reviewed: false },
    ];
    const beats = [{ kind: "code", stepId: "code", beatIndex: 0, isLastOfStep: true }];

    // The lab and the code were both skipped: no step passed, so C1 is still locked.
    state.data = { districts, srs: { all_cards: cards(false) }, gamification: { completed_events: ["skip-code"] } };
    assert.deepEqual(lessonAnkiCards(lesson).map((c) => c.card_id), ["C2"],
      "only the rateable card joins the pile");
    const pile = ankiBeats(lesson, beats);
    assert.deepEqual(pile.map((b) => b.kind), ["beat_anki_intro", "beat_anki"]);
    assert.equal(pile[1].card.card_id, "C2");
    assert.deepEqual(lessonAnkiCards(lesson, ["C1", "C2"]).map((c) => c.card_id), ["C1", "C2"],
      "a resumed pile keeps the cards the open session queued");

    // Every card still locked: no pile at all, so the lesson can finish on the skip.
    state.data = { districts, srs: { all_cards: cards(false).map((c) => ({ ...c, unlocked: false })) }, gamification: { completed_events: ["skip-code"] } };
    assert.deepEqual(lessonAnkiCards(lesson), []);
    assert.deepEqual(ankiBeats(lesson, beats), [], "nothing blocks the completion screen");

    // A first visit with a reading step still ahead keeps its pile: that step completes during
    // the lesson and unlocks the cards before the recall pages arrive.
    state.data = { districts, srs: { all_cards: [
      { card_id: "C3", lesson_step_ids: ["story", "code"], unlocked: false, reviewed: false }] },
      gamification: { completed_events: [] } };
    assert.deepEqual(lessonAnkiCards(storyLesson).map((c) => c.card_id), ["C3"]);
    assert.deepEqual(ankiBeats(storyLesson, beats).map((b) => b.kind), ["beat_anki_intro", "beat_anki"]);

    // The lab was run: its pass unlocked the lesson's cards, so the pile is whole again.
    state.data = { districts, srs: { all_cards: cards(true) }, gamification: { completed_events: ["step-lab", "skip-code"] } };
    assert.deepEqual(lessonAnkiCards(lesson).map((c) => c.card_id), ["C1", "C2"]);
    """)


def test_cloud_recall_pile_uses_the_saved_unlock_flags():
    run_browser_js(CLOUD_SETUP + r"""
    state.course.content.districts[0].steps = [{ id: "lab", kind: "live_lab" }, { id: "code", kind: "code" }];
    state.course.content.cards = [{ card_id: "C1", lesson_step_ids: ["lab", "code"], module: "M4" }];
    const lesson = { id: "m4_l2", title: "Lab and code", step_ids: ["lab", "code"] };
    const beats = [{ kind: "code", stepId: "code", beatIndex: 0, isLastOfStep: true }];

    // Skips alone never unlock a card on the cloud path either.
    state.progress.srs_state = {};
    state.data = cloudState(state.progress);
    assert.deepEqual(lessonAnkiCards(lesson), [], "a locked card stays out of the cloud pile");
    assert.deepEqual(ankiBeats(lesson, beats), []);

    // A passed step (the run lab) unlocks it and the pile returns.
    state.progress.srs_state = { C1: { unlocked: true } };
    state.data = cloudState(state.progress);
    assert.deepEqual(lessonAnkiCards(lesson).map((c) => c.card_id), ["C1"]);
    assert.deepEqual(ankiBeats(lesson, beats).map((b) => b.kind), ["beat_anki_intro", "beat_anki"]);
    """)

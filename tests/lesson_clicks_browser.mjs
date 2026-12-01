// Browser check for the lesson player's click flow (no artificial double-click blocking, gates hold, no
// double awards). Needs a running studio and playwright-core with a Chrome channel:
//   STUDIO_URL=http://127.0.0.1:8787 PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node tests/lesson_clicks_browser.mjs
// Run it against a scratch copy: it answers lesson steps and so writes progress.
// Without both variables it prints "skipped" and exits 0.
const { STUDIO_URL, PLAYWRIGHT_CORE } = process.env;
if (!STUDIO_URL || !PLAYWRIGHT_CORE) {
  console.log("skipped: set STUDIO_URL and PLAYWRIGHT_CORE to run the lesson click checks");
  process.exit(0);
}
const { chromium } = await import(PLAYWRIGHT_CORE);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
const check = (ok, label) => { console.log(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) failures.push(label); };

async function session() {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 760 } })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await page.goto(STUDIO_URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  // A real double click: the OS reports the second press with clickCount 2 (event.detail 2).
  const press = async (selector, clickCount) => {
    const box = await page.locator(selector).first().boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount });
  };
  const open = (di, li, stepId) => page.evaluate(([d, l, s]) => {
    window.canOpenLesson = () => true; // test only: open any lesson
    state.inFlight = false;
    openLesson(d, l, s);
  }, [di, li, stepId]);
  const beat = () => page.evaluate(() => ({ idx: state.beatIdx, kind: activeLessonBeat().kind, step: activeLessonBeat().stepId }));
  return { page, press, open, beat, errors };
}

// 1. Two quick Continue clicks on reading pages advance two pages; a third lands on a gated check and stops.
{
  const { page, press, open, beat, errors } = await session();
  await open(0, 0, "m0_s1");
  await page.waitForTimeout(900);
  const start = await beat();
  await press("#btn-primary-footer", 1);
  await page.waitForTimeout(250);
  await press("#btn-primary-footer", 2);
  await page.waitForTimeout(250);
  await press("#btn-primary-footer", 3);
  await page.waitForTimeout(400);
  const end = await beat();
  check(end.idx === start.idx + 2, `fast second Continue counts (beat ${start.idx} -> ${end.idx})`);
  check(end.kind === "beat_check", "a fast third click stops at the gated check");
  check(await page.evaluate(() => document.getElementById("btn-primary-footer").disabled), "Continue stays disabled on the unanswered check");
  check(!errors.length, `no page errors (${errors.join(" | ")})`);
  await page.close();
}

// 2. A double click on Check (typed answer) does not also press the Continue that replaces it.
{
  const { page, press, open, beat, errors } = await session();
  await open(2, 0, "m6_s1b");
  await page.waitForTimeout(900);
  const b = await beat();
  const answered = await page.evaluate(() => Boolean(state.stepFeedback[activeLessonBeat().stepId]?.correct));
  if (b.kind !== "numeric") {
    check(false, `expected the numeric step, got ${b.kind}`);
  } else if (answered) {
    console.log("skip Check double-click: this numeric step is already answered in the current progress");
  } else {
    await page.evaluate(() => {
      const input = document.getElementById("num-ans");
      if (!input.readOnly) { input.value = String(activeLessonBeat().step.expected); input.dispatchEvent(new Event("input")); }
    });
    await press("#btn-primary-footer", 1);
    await page.waitForTimeout(200);
    await press("#btn-primary-footer", 2);
    await page.waitForTimeout(400);
    check((await beat()).idx === b.idx, "second half of a double click on Check is not a Continue");
    await page.waitForTimeout(700);
    await press("#btn-primary-footer", 1);
    await page.waitForTimeout(400);
    check((await beat()).idx !== b.idx || (await page.evaluate(() => state.lesson.complete)), "a later single click continues");
  }
  check(!errors.length, `no page errors (${errors.join(" | ")})`);
  await page.close();
}

// 3. Opening bet: a double click on Continue saves the bet and claims the step once.
{
  const { page, press, open, beat, errors } = await session();
  await open(1, 0, "m1_bet");
  await page.waitForTimeout(900);
  const before = await page.evaluate(() => ({ xp: state.data.gamification.xp, done: isStepDone("m1_bet") }));
  await page.locator(".bet-tile").first().click();
  await press("#btn-primary-footer", 1);
  await page.waitForTimeout(200);
  await press("#btn-primary-footer", 2);
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => ({
    xp: state.data.gamification.xp,
    claims: state.data.gamification.completed_events.filter((e) => e === "step-m1_bet").length,
    beat: state.beatIdx,
  }));
  check(after.claims <= 1, `bet step claimed at most once (${after.claims})`);
  if (!before.done) check(after.claims === 1, "bet step claimed");
  check(after.beat >= 2, `second click moved on to the next reading page (beat ${after.beat})`);
  check(!errors.length, `no page errors (${errors.join(" | ")})`);
  await page.close();
}

// 4. Lesson recall: reveal then a quick rating (reported as a double click) is recorded once.
{
  const { page, press, open, errors } = await session();
  await open(0, 1, null);
  await page.waitForTimeout(900);
  // Walk the lesson honestly up to its recap (cards unlock as their steps finish).
  for (let n = 0; n < 60; n++) {
    const kind = await page.evaluate(() => state.lesson && !state.lesson.complete ? activeLessonBeat().kind : "end");
    if (kind === "beat_anki" || kind === "end") break;
    await page.evaluate(() => {
      const node = document.getElementById("active-beat");
      if (activeLessonBeat().kind === "beat_check") {
        for (const option of node.querySelectorAll("[data-check-option]")) {
          if (state.lesson.solvedChecks?.has(state.beatIdx)) break;
          if (!option.disabled) option.click();
        }
      }
      const primary = document.getElementById("btn-primary-footer");
      if (primary && !primary.disabled && !primary.hidden) primary.click();
    });
    await page.waitForTimeout(150);
  }
  const found = await page.evaluate(() => Boolean(state.lesson && !state.lesson.complete && activeLessonBeat().kind === "beat_anki"));
  if (!found) {
    console.log("skip recall check: this lesson has no unreviewed cards in the current progress");
  } else {
    await page.waitForTimeout(600);
    const card = await page.evaluate(() => activeLessonBeat().card.card_id);
    await press("#lesson-recall-reveal", 1);
    await page.waitForTimeout(180);
    await press('.rate-btn[data-q="4"]', 2);
    await page.waitForTimeout(1200);
    const state2 = await page.evaluate((id) => ({
      reviewed: state.lesson?.reviewedCardIds?.has(id) ?? false,
      recalled: state.lesson?.recalledCardIds?.has(id) ?? false,
      moved: state.lesson?.complete || activeLessonBeat().card?.card_id !== id,
    }), card);
    check(state2.reviewed && state2.recalled, "quick rating after reveal is recorded");
    check(state2.moved, "the deck moved to the next card");
  }
  check(!errors.length, `no page errors (${errors.join(" | ")})`);
  await page.close();
}

await browser.close();
if (failures.length) { console.log(`${failures.length} failed`); process.exit(1); }
console.log("all lesson click checks passed");

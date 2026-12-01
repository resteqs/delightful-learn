// Browser check for the shared recall deck (Anki Cards view, lesson recall piles). Verifies the
// pile on screen mirrors the real review queue: the front card plus every back edge carry the
// queue's card ids in order, a fail sends the card to the very end (behind all others), the front
// card is not oversized and shares the pile's border, fast repeated ratings all land, and reduced
// motion swaps instantly with the same order. Needs a running studio and playwright-core:
//   STUDIO_URL=http://127.0.0.1:8877 PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs node tests/anki_deck_browser.mjs
// Run it against a scratch copy: it rates cards and so writes progress.
// Without both variables it prints "skipped" and exits 0.
const { STUDIO_URL, PLAYWRIGHT_CORE } = process.env;
if (!STUDIO_URL || !PLAYWRIGHT_CORE) {
  console.log("skipped: set STUDIO_URL and PLAYWRIGHT_CORE to run the anki deck checks");
  process.exit(0);
}
const { chromium } = await import(PLAYWRIGHT_CORE);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
const check = (ok, label) => { console.log(`${ok ? "ok  " : "FAIL"} ${label}`); if (!ok) failures.push(label); };

async function session({ reduced = false } = {}) {
  const page = await (await browser.newContext({
    viewport: { width: 1440, height: 760 },
    reducedMotion: reduced ? "reduce" : "no-preference",
  })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(STUDIO_URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const tourSkip = await page.$(".course-tour[open] [data-tour-skip]");
  if (tourSkip) { await tourSkip.click(); await page.waitForTimeout(300); }
  return { page, errors };
}

// The pile on screen (front card plus back edges, in DOM order) must equal the queue slice.
const pile = (page) => page.evaluate(() => {
  const stack = document.querySelector(".recap-stack");
  const front = stack?.querySelector(".recap-front");
  return {
    dom: [front?.dataset.card, ...[...(stack?.querySelectorAll(".recap-card-edge") || [])].map((e) => e.dataset.card)],
    stack: stack?.dataset.stack,
    frontW: front?.getBoundingClientRect().width, stackW: stack?.getBoundingClientRect().width,
    frontBorder: front && getComputedStyle(front).borderColor,
    edgeBorders: [...(stack?.querySelectorAll(".recap-card-edge") || [])].map((e) => getComputedStyle(e).borderColor),
    ghosts: document.querySelectorAll(".recall-ghost").length,
  };
});
const drillQueue = (page) => page.evaluate(() => ({
  ids: state.drillCards.map((c) => c.card_id), idx: state.drillIdx,
}));
const lessonQueue = (page) => page.evaluate(() => {
  const pending = state.lesson.beats.slice(state.beatIdx)
    .filter((b) => b.kind === "beat_anki" && !state.lesson.recalledCardIds.has(b.card.card_id))
    .map((b) => b.card.card_id);
  return { ids: pending, queueAll: state.lesson.beats.filter((b) => b.kind === "beat_anki").map((b) => b.card.card_id) };
});

const matchesQueue = (p, q, idx = 0) => JSON.stringify(p.dom) === JSON.stringify(q.ids.slice(idx, idx + p.dom.length));

async function openDrill(page) {
  await page.click("#tab-drill");
  await page.waitForSelector(".recap-stack", { timeout: 8000 });
  await page.waitForTimeout(1200);
  const q = await drillQueue(page);
  if (!q.ids.length) return null;
  return q;
}
async function rate(page, q) {
  await page.click(".flashcard-actions .recall-reveal, #d-reveal, #lesson-recall-reveal");
  await page.waitForTimeout(160);
  await page.click(`.flashcard-actions .rate-btn[data-q="${q}"]`);
  await page.waitForTimeout(650);
}

// 1. Anki Cards view: DOM order equals queue order after fail and pass, and the failed card ends
// behind every other card in the real queue.
{
  const { page, errors } = await session();
  const start = await openDrill(page);
  if (!start || start.ids.length < 4) {
    console.log("skip drill order check: not enough due cards in the current progress");
  } else {
    const failed = start.ids[start.idx];
    await rate(page, 0); // Again
    const q1 = await drillQueue(page);
    const p1 = await pile(page);
    check(matchesQueue(p1, q1, q1.idx), `fail: pile mirrors the queue (${JSON.stringify(p1.dom)})`);
    check(q1.ids[q1.ids.length - 1] === failed, "fail: the rated card is last in the real queue");
    await rate(page, 4); // Easy
    const q2 = await drillQueue(page);
    const p2 = await pile(page);
    check(matchesQueue(p2, q2, q2.idx), `pass: pile mirrors the queue (${JSON.stringify(p2.dom)})`);
    check(Number(p2.stack) === Math.min(5, q2.ids.length - q2.idx), "pass: stack count matches the pile size");
    check(p2.edgeBorders.every((b) => b === p2.frontBorder), "pile: edges share the front card's border");
    check(Math.abs((p2.frontW || 0) - (p2.stackW || 0)) < 1, "pile: the front card is not oversized");
    check(!errors.length, `no page errors (${errors.join(" | ")})`);
  }
  await page.close();
}

// 2. Fast repeated ratings: reveal and rate back-to-back; every rating lands and the pile stays in
// queue order throughout.
{
  const { page, errors } = await session();
  const start = await openDrill(page);
  if (!start || start.ids.length < 5) {
    console.log("skip fast ratings check: not enough due cards in the current progress");
  } else {
    const qualities = [3, 0, 4, 3];
    let ok = true, last = null;
    for (const q of qualities) {
      await page.click("#d-reveal");
      await page.waitForTimeout(90);
      await page.click(`.flashcard-actions .rate-btn[data-q="${q}"]`);
      await page.waitForTimeout(240);
      const queue = await drillQueue(page);
      const p = await pile(page);
      if (!matchesQueue(p, queue, queue.idx)) { ok = false; last = JSON.stringify(p.dom); }
    }
    await page.waitForTimeout(900);
    const reviewed = await page.evaluate(() => state.drillFirstRatings.size);
    check(ok, `fast ratings: pile mirrors the queue after each rating${ok ? "" : ` (last ${last})`}`);
    check(reviewed >= 4, `fast ratings: all ${reviewed} ratings recorded`);
    check(await page.evaluate(() => document.querySelectorAll(".recall-ghost").length) === 0,
      "fast ratings: no ghost is left behind");
    check(!errors.length, `no page errors (${errors.join(" | ")})`);
  }
  await page.close();
}

// 3. Reduced motion: no ghost, no deck animation, instant swap, same queue order.
{
  const { page, errors } = await session({ reduced: true });
  const start = await openDrill(page);
  if (!start || start.ids.length < 4) {
    console.log("skip reduced-motion check: not enough due cards in the current progress");
  } else {
    await rate(page, 0);
    const q = await drillQueue(page);
    const p = await pile(page);
    check(p.ghosts === 0, "reduced motion: no exit ghost plays");
    check(matchesQueue(p, q, q.idx), `reduced motion: pile mirrors the queue instantly (${JSON.stringify(p.dom)})`);
    check(q.ids[q.ids.length - 1] === start.ids[start.idx], "reduced motion: fail still sends the card to the end");
    check(!errors.length, `no page errors (${errors.join(" | ")})`);
  }
  await page.close();
}

// 4. Lesson recall pile: the same deck mirrors the lesson's pending queue after pass and fail.
{
  const { page, errors } = await session();
  await page.evaluate(() => { window.canOpenLesson = () => true; state.inFlight = false; openLesson(0, 1, null); });
  await page.waitForTimeout(900);
  let reached = false;
  for (let n = 0; n < 80; n++) {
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
    await page.waitForTimeout(140);
  }
  reached = await page.evaluate(() => Boolean(state.lesson && !state.lesson.complete
    && activeLessonBeat().kind === "beat_anki"));
  if (!reached) {
    console.log("skip lesson pile check: this lesson has no unreviewed cards in the current progress");
  } else {
    const first = await page.evaluate(() => activeLessonBeat().card.card_id);
    await rate(page, 0); // Again: the card goes behind every other pending card
    const q1 = await lessonQueue(page);
    const p1 = await pile(page);
    check(matchesQueue(p1, q1), `lesson fail: pile mirrors the pending queue (${JSON.stringify(p1.dom)})`);
    check(q1.ids[q1.ids.length - 1] === first, "lesson fail: the rated card is last, behind all others");
    await rate(page, 3);
    const q2 = await lessonQueue(page);
    const p2 = await pile(page);
    check(matchesQueue(p2, q2), `lesson pass: pile mirrors the pending queue (${JSON.stringify(p2.dom)})`);
    check(!errors.length, `no page errors (${errors.join(" | ")})`);
  }
  await page.close();
}

console.log(failures.length ? `FAILURES: ${failures.length}` : "all anki deck checks passed");
process.exit(failures.length ? 1 : 0);

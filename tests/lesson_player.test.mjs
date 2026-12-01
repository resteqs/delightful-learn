// Unit checks for the lesson player's pure page logic, run with `node --test tests/lesson_player.test.mjs`.
// The functions are lifted from app.js by name and run in a small sandbox with a stub state.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const APP = fs.readFileSync(new URL("../course_lib/static/app.js", import.meta.url), "utf8");

function source(name) {
  const start = APP.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} not found in app.js`);
  let depth = 0;
  for (let i = APP.indexOf(") {", start) + 2; i < APP.length; i++) { // skip destructured parameters
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) return APP.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

function constant(name) {
  const match = new RegExp(`^const ${name} = [^;]*;`, "ms").exec(APP);
  assert.ok(match, `${name} not found in app.js`);
  return match[0];
}

function sandbox({ packs = {}, notes = true } = {}) {
  const context = {
    state: { data: { srs: { unit_packs: packs } }, lesson: null },
    showObsidianNotes: () => notes,
    esc: (v) => String(v ?? ""),
    mdToHtml: (v) => String(v ?? ""),
    mascotHtml: (mood, size) => `<span class="kubo-wrap mood-${mood}" data-size="${size}"></span>`,
  };
  vm.createContext(context);
  const names = ["splitMdIntoPages", "pagedTextBeats", "lessonPageStart", "debriefParts", "expandDebriefBeats",
    "lessonBeatTitle", "lessonTitleRowHtml", "crystalSvg", "applyPageTitles", "bridgeIsSubstantial", "placeBridges",
    "pageSteps", "pageDotsHtml"];
  vm.runInContext([
    constant("MAX_PARAGRAPHS_PER_PAGE"), constant("READING_BEATS"), constant("DEBRIEF_PAGE_TITLES"), constant("BRIDGE_ASIDE_MAX_CHARS"),
    constant("CRYSTAL_TONES"), ...names.map(source),
    `globalThis.api = { ${names.join(", ")} };`,
  ].join("\n"), context);
  return context;
}

const debriefStep = {
  id: "m0_s7", kind: "debrief", title: "RL Fundamentals debrief",
  bet_step_id: "m0_bet", bet_reveal_md: "**Yes.**", obsidian_concepts: ["Policy"],
};
const debriefBeat = { kind: "debrief", step: debriefStep, stepId: "m0_s7", beatIndex: 0, isLastOfStep: true };

test("a debrief becomes bet reveal, Anki and Obsidian pages, and only the last completes the step", () => {
  const ctx = sandbox({ packs: { M0: [{ card_id: "c1" }] } });
  const beats = ctx.api.expandDebriefBeats([debriefBeat], "M0");
  assert.deepEqual(beats.map((b) => b.debriefPart), ["bet", "cards", "notes"]);
  assert.deepEqual(beats.map((b) => b.beatIndex), [0, 1, 2]);
  assert.deepEqual(beats.map((b) => b.isLastOfStep), [false, false, true]);
  assert.deepEqual(beats.map((b) => b.debriefFirst), [true, false, false]);
});

test("debrief pages without content are left out", () => {
  const noCards = sandbox({ packs: {}, notes: false });
  assert.deepEqual(noCards.api.expandDebriefBeats([debriefBeat], "M0").map((b) => b.debriefPart), ["bet"]);
  const noBet = sandbox({ packs: { M0: [{}] } });
  const step = { ...debriefStep, bet_step_id: undefined };
  const beats = noBet.api.expandDebriefBeats([{ ...debriefBeat, step }], "M0");
  assert.deepEqual(beats.map((b) => b.debriefPart), ["cards", "notes"]);
  assert.equal(beats.at(-1).isLastOfStep, true);
});

test("other beats pass through untouched", () => {
  const ctx = sandbox();
  const beat = { kind: "beat_md", md: "x", step: { id: "s" }, beatIndex: 3 };
  assert.deepEqual(ctx.api.expandDebriefBeats([beat], "M0"), [beat]);
});

test("every fresh prose page has a title: authored first, else the step title", () => {
  const ctx = sandbox();
  const step = { id: "s1", kind: "story_concept", title: "Step title" };
  const md = (beatIndex, extra = {}) => ({ kind: "beat_md", md: "Text.", step, stepId: "s1", beatIndex, ...extra });
  const beats = [md(0), md(1), md(2), md(3, { title: "Transitions and episodes" }), md(4)];
  ctx.state.lesson = { beats };
  const titles = beats.map((beat, i) => ctx.api.lessonBeatTitle(beat, i));
  // Pages hold three reading beats: 0-2 share a page, 3 starts a fresh one.
  assert.deepEqual(titles, ["Step title", "", "", "Transitions and episodes", ""]);
  beats[3] = md(3);
  assert.equal(ctx.api.lessonBeatTitle(beats[3], 3), "Step title");
});

test("checks, callouts and recall pages carry no page title; debrief pages carry their own", () => {
  const ctx = sandbox();
  const step = { id: "s1", kind: "story_concept", title: "Step title" };
  const beats = [
    { kind: "beat_md", md: "a", step, beatIndex: 0 },
    { kind: "beat_check", check: {}, step, beatIndex: 1, fresh_page: true },
    { kind: "beat_callout", callout: {}, step, beatIndex: 2, fresh_page: true },
    { kind: "beat_anki_intro", step, beatIndex: 3 },
  ];
  ctx.state.lesson = { beats };
  assert.deepEqual(beats.map((b, i) => ctx.api.lessonBeatTitle(b, i)), ["Step title", "", "", ""]);
  const parts = sandbox({ packs: { M0: [{}] } }).api.expandDebriefBeats([debriefBeat], "M0");
  assert.deepEqual(parts.map((b) => ctx.api.lessonBeatTitle(b, 0)),
    ["RL Fundamentals debrief", "Practice with Anki cards", "Write Obsidian notes"]);
});

test("a split prose beat keeps its authored title on its first page only", () => {
  const ctx = sandbox();
  const long = ["One.", "Two.", "Three.", "Four."].join("\n\n");
  const pages = ctx.api.pagedTextBeats([{ kind: "beat_md", md: long, title: "Authored" }]);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].title, "Authored");
  assert.equal(pages[1].title, undefined);
  assert.equal(pages[1].fresh_page, true);
});

test("the title row puts Kubo after the title and a crystal before debrief titles", () => {
  const ctx = sandbox();
  const row = ctx.api.lessonTitleRowHtml({ kind: "bet" }, 4, "Who gets credit?");
  assert.ok(row.indexOf("<h2") < row.indexOf("title-kubo"), "Kubo follows the title, so a hidden Kubo never indents it");
  assert.match(row, /mood-thinking/);
  const debrief = ctx.api.lessonTitleRowHtml({ kind: "debrief", debriefPart: "notes" }, 1, "Write Obsidian notes");
  assert.ok(debrief.indexOf("title-crystal") < debrief.indexOf("<h2"));
  assert.match(ctx.api.crystalSvg("cards"), /aria-hidden="true"/);
  assert.doesNotMatch(ctx.api.crystalSvg("bet"), /gradient|opacity/i, "flat object rules: no gradients or opacity");
});

test("page_titles names the prose pages of a body_md-only step in order", () => {
  const ctx = sandbox();
  const step = { id: "v1", kind: "viz", title: "Playground", page_titles: ["What the cliff costs", "", "  Third  "] };
  const md = (beatIndex, extra = {}) => ({ kind: "beat_md", md: "x", step, stepId: "v1", beatIndex, ...extra });
  const out = ctx.api.applyPageTitles([{ kind: "viz", step, stepId: "v1", beatIndex: 0 }, md(1), md(2), md(3), md(4, { title: "Authored" })]);
  assert.deepEqual(out.map((b) => b.title), [undefined, "What the cliff costs", undefined, "Third", "Authored"]);
  const plain = { kind: "beat_md", md: "x", step: { id: "s" }, stepId: "s", beatIndex: 1 };
  assert.equal(ctx.api.applyPageTitles([plain])[0], plain);
});

const reading = (kind, extra = {}) => ({ kind, step: { id: "s1" }, stepId: "s1", ...extra });
const bridge = (body) => reading("beat_callout", { callout: { kind: "bridge", title: "Bridge", body } });

test("a short bridge becomes an aside; a substantial one gets a page to itself, text untouched", () => {
  const ctx = sandbox();
  const short = "A language model assigns probabilities to next tokens. A policy does the same for moves.";
  const long = "First paragraph of a bridge.\n\nSecond paragraph of the same bridge.";
  const warning = (body) => reading("beat_callout", { callout: { kind: "warning", title: "Watch Out", body } });
  const beats = ctx.api.placeBridges([reading("beat_md"), bridge(short), reading("beat_md"), bridge(long), reading("beat_md"),
    warning(short), warning(long)]);
  assert.deepEqual(beats.map((b) => [Boolean(b.aside), Boolean(b.fresh_page)]),
    [[false, false], [true, false], [false, false], [false, true], [false, true], [true, false], [false, true]]);
  assert.equal(beats[1].callout.body, short, "the authored text is kept in full");
  assert.equal(ctx.api.bridgeIsSubstantial({ body: "x".repeat(361) }), true);
  assert.equal(ctx.api.bridgeIsSubstantial({ body: "Display math $$x$$ belongs on its own page." }), true);
  assert.equal(ctx.api.bridgeIsSubstantial({ body: "x".repeat(300) }), false);
});

test("an aside beside text stays on that page and takes no reading slot", () => {
  const ctx = sandbox();
  const md = () => reading("beat_md");
  const aside = () => ({ ...bridge("short"), aside: true });
  const beats = [md(), md(), md(), aside(), md(), md(), md(), md()];
  assert.deepEqual(beats.map((_, i) => ctx.api.lessonPageStart(beats, i)), [0, 0, 0, 0, 4, 4, 4, 7]);
  // An aside that opens a page (after a check) counts like any reading beat.
  const opened = [md(), reading("beat_check"), aside(), md(), md(), md()];
  assert.deepEqual(opened.map((_, i) => ctx.api.lessonPageStart(opened, i)), [0, 0, 2, 2, 2, 5]);
  // Without asides the old rule holds: three reading beats per page, a check rides with its page.
  const plain = [md(), md(), md(), reading("beat_check"), md()];
  assert.deepEqual(plain.map((_, i) => ctx.api.lessonPageStart(plain, i)), [0, 0, 0, 0, 4]);
});

test("page dots count the steps of one logical page and only earlier steps go back", () => {
  const ctx = sandbox();
  const s1 = (kind, extra = {}) => ({ kind, step: { id: "s1" }, stepId: "s1", ...extra });
  const beats = [{ kind: "bet", step: { id: "b" }, stepId: "b" }, s1("beat_md"), s1("beat_md"), s1("beat_check"),
    s1("beat_md", { fresh_page: true }), s1("beat_md"), s1("beat_md", { fresh_page: true }),
    { kind: "beat_anki_intro", step: { id: "s1" }, stepId: "s1" }];
  // The dots stay inside the learner's current logical page: its incremental steps, never the whole part.
  assert.equal(JSON.stringify(ctx.api.pageSteps(beats, 2)), JSON.stringify({ start: 1, end: 3 }), "md, md and the riding check share one page");
  const html = ctx.api.pageDotsHtml(beats, 2);
  assert.equal((html.match(/<button/g) || []).length, 1, "one earlier step, one button");
  assert.match(html, /data-page-beat="1"/, "going back lands on that step's own beat");
  assert.match(html, /aria-current="step"[^]*Step 2 of 3 on this page/);
  assert.match(html, /is-ahead" aria-hidden="true"/);
  // The count resets when the page changes: the next page starts its own dots at step one.
  const next = ctx.api.pageDotsHtml(beats, 4);
  assert.match(next, /Step 1 of 2 on this page/, "a fresh page restarts the count");
  assert.equal((next.match(/<button/g) || []).length, 0, "nothing before the current step of a new page");
  // Single-step pages and recall pages show no dots.
  assert.equal(ctx.api.pageDotsHtml(beats, 0), "", "a lone bet beat is a single-step page");
  assert.equal(ctx.api.pageDotsHtml(beats, 6), "", "a fresh md alone shows no dots");
  assert.equal(ctx.api.pageDotsHtml(beats, 7), "", "recall pages keep their own progress bar");
});

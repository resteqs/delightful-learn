// Unit checks for XP-within-level math and boundaries (node --test tests/xp_progress.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const APP = fs.readFileSync(new URL("../course_lib/static/app.js", import.meta.url), "utf8");

function source(name) {
  const start = APP.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} not found in app.js`);
  let depth = 0;
  for (let i = APP.indexOf(") {", start) + 2; i < APP.length; i++) {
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

const context = {};
vm.createContext(context);
vm.runInContext([
  constant("DEFAULT_LEVEL_REWARDS"),
  source("rankLevel"),
  source("levelProgress"),
  "globalThis.api = { rankLevel, levelProgress };",
].join("\n"), context);
const api = context.api;
// Objects built inside the vm sandbox carry its prototypes, so comparisons go through JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));
const MAX = 20; // the last authored level
const MAX_THRESHOLD = 6500;

test("XP progress is earned XP inside the current level over that level's span", () => {
  assert.deepEqual(plain(api.levelProgress(0)), { level: 1, floor: 0, ceiling: 80, intoLevel: 0, span: 80 }, "a real zero at 0 XP");
  assert.deepEqual(plain(api.levelProgress(79)), { level: 1, floor: 0, ceiling: 80, intoLevel: 79, span: 80 });
  assert.deepEqual(plain(api.levelProgress(300)), { level: 4, floor: 300, ceiling: 440, intoLevel: 0, span: 140 });
});

test("a level-up boundary starts the next level at zero, never negative or over-full", () => {
  const atBoundary = api.levelProgress(80);
  assert.equal(atBoundary.level, 2, "exactly at the threshold the new level has begun");
  assert.equal(atBoundary.intoLevel, 0);
  assert.equal(atBoundary.span, 100);
});

test("the max level has no ceiling: no span and no next level", () => {
  assert.deepEqual(plain(api.levelProgress(MAX_THRESHOLD)), { level: MAX, floor: 6500, ceiling: null, intoLevel: 0, span: null },
    "at the final threshold the max level begins, full of nothing yet");
  assert.deepEqual(plain(api.levelProgress(6499)), { level: 19, floor: 5850, ceiling: 6500, intoLevel: 649, span: 650 },
    "one XP short of the final threshold the learner is still on level 19");
  const beyond = api.levelProgress(MAX_THRESHOLD + 5000);
  assert.equal(beyond.level, MAX, "XP past the last threshold stays on the max level");
  assert.equal(beyond.ceiling, null);
});

test("XP below the first threshold still reads as level one", () => {
  assert.equal(api.rankLevel(0), 1);
  assert.deepEqual(plain(api.levelProgress(1)), { level: 1, floor: 0, ceiling: 80, intoLevel: 1, span: 80 });
});

// Unit checks for the "Report an issue" dialog helpers, run with `node --test tests/issue_report.test.mjs`.
// The functions are lifted from app.js by name and run in a small sandbox with a stub esc().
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

const context = {
  esc: (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]),
};
vm.createContext(context);
vm.runInContext([
  constant("ISSUE_CATEGORIES"),
  constant("ISSUE_MESSAGE_MAX"),
  source("issueReportContext"),
  source("issueContextItems"),
  source("validateIssueDraft"),
  source("issueDialogHtml"),
  "globalThis.ISSUE_CATEGORIES = ISSUE_CATEGORIES; globalThis.ISSUE_MESSAGE_MAX = ISSUE_MESSAGE_MAX;",
  "globalThis.api = { issueReportContext, issueContextItems, validateIssueDraft, issueDialogHtml };",
].join("\n"), context);
const { issueReportContext, issueContextItems, validateIssueDraft, issueDialogHtml } = context.api;
// Order- and realm-insensitive compare for the flat context objects.
const flatJson = (value) => JSON.stringify(value, Object.keys(value).sort());

const snapshot = {
  course: "Reinforcement Learning & PPO",
  unit: "M0 The agent loop",
  lesson: "What is Reinforcement Learning? (m0_l1)",
  stepId: "m0_s1",
  beatIndex: 2,
  theme: "dark",
  appVersion: "2.0",
  viewport: "1440×760",
};

test("the five categories match the server's fixed set", () => {
  const cats = JSON.parse(JSON.stringify(context.ISSUE_CATEGORIES));
  assert.deepEqual(cats.map((c) => c.id), ["typo_wording", "wrong_answer", "confusing", "broken", "other"]);
  assert.deepEqual(cats.map((c) => c.label),
    ["Typo or wording", "Wrong answer or wrong check result", "Confusing explanation", "Something is broken", "Other"]);
});

test("a lesson snapshot becomes the small context object", () => {
  const ctx = issueReportContext(snapshot);
  assert.equal(flatJson(ctx), flatJson({
    course: "Reinforcement Learning & PPO",
    unit: "M0 The agent loop",
    lesson: "What is Reinforcement Learning? (m0_l1)",
    step_id: "m0_s1",
    beat_index: 2,
    theme: "dark",
    app_version: "2.0",
    viewport: "1440×760",
  }));
});

test("empty fields drop out and values are trimmed and capped", () => {
  const ctx = issueReportContext({
    course: "  RL & PPO  ", unit: "", lesson: null, stepId: undefined,
    beatIndex: null, theme: "light", appVersion: "2.0", viewport: "1280×800",
  });
  assert.equal(flatJson(ctx), flatJson({ course: "RL & PPO", theme: "light", app_version: "2.0", viewport: "1280×800" }));
  const long = issueReportContext({ ...snapshot, lesson: "x".repeat(500) });
  assert.equal(long.lesson.length, 200, "context fields are capped at 200 characters");
});

test("the context is a short labelled list, skipping what is missing", () => {
  const items = issueContextItems(issueReportContext(snapshot));
  assert.equal(JSON.stringify(items), JSON.stringify([
    { label: "Course", value: "Reinforcement Learning & PPO" },
    { label: "Unit", value: "M0 The agent loop" },
    { label: "Lesson", value: "What is Reinforcement Learning? (m0_l1)" },
    { label: "Step", value: "m0_s1" },
    { label: "Beat", value: "2" },
    { label: "Theme", value: "dark theme" },
    { label: "App version", value: "2.0" },
    { label: "Window", value: "1440×760" },
  ]), "one labelled row per fact");
  const sparse = issueContextItems(issueReportContext({ course: "RL & PPO", theme: "light", appVersion: "2.0", viewport: "1440×760" }));
  assert.equal(JSON.stringify(sparse.map((item) => item.label)), JSON.stringify(["Course", "Theme", "App version", "Window"]), "empty facts drop out");
  assert.equal(sparse[1].value, "light theme");
});

test("validation mirrors the server: other needs words, nothing over 1000", () => {
  assert.equal(validateIssueDraft("typo_wording", ""), null);
  assert.equal(validateIssueDraft("other", "   "), "Tell us briefly what happened.");
  assert.equal(validateIssueDraft("other", "The Anki button vanished mid lesson."), null);
  assert.equal(validateIssueDraft("nonsense", "hi"), "Pick what kind of issue this is.");
  assert.equal(validateIssueDraft(undefined, "hi"), "Pick what kind of issue this is.");
  assert.equal(validateIssueDraft("typo_wording", "x".repeat(1001)), "Keep the message under 1000 characters.");
  assert.equal(validateIssueDraft("broken", "x".repeat(1000)), null);
});

test("the dialog body has chips, a counted message field, the visible context line and a live status", () => {
  const html = issueDialogHtml(issueReportContext(snapshot));
  for (const label of ["Typo or wording", "Wrong answer or wrong check result", "Confusing explanation", "Something is broken", "Other"]) {
    assert.ok(html.includes(`>${label}<`), `chip label ${label}`);
  }
  assert.equal((html.match(/type="radio" name="issue-category"/g) || []).length, 5, "five radio chips in one group");
  assert.ok(/value="typo_wording" checked/.test(html), "first chip is checked by default");
  assert.ok(html.includes('id="issue-message"'), "message field");
  assert.ok(html.includes('maxlength="1000"'), "client side length cap");
  assert.ok(html.includes('id="issue-char-count"'), "character counter");
  assert.ok(html.includes("Sent along with your report"), "context line is visible before sending");
  assert.ok(html.includes("issue-context-list"), "the context is a labelled list");
  assert.ok(html.includes("<strong>Step:</strong> m0_s1") && html.includes("<strong>Beat:</strong> 2"), "context rows carry the position");
  assert.ok(html.includes("<strong>App version:</strong> 2.0"), "the app version row is labelled, not bare");
  assert.ok(html.includes('id="issue-status"') && html.includes('aria-live="polite"'), "aria-live status region");
  assert.ok(html.includes('id="issue-send"') && html.includes('id="issue-cancel"'), "send and cancel actions");
  // The context line is escaped, so a crafted lesson title cannot inject markup.
  const dirty = issueDialogHtml(issueReportContext({ ...snapshot, lesson: '<img src=x onerror=alert(1)>' }));
  assert.ok(!dirty.includes("<img src=x"), "context line is escaped");
});

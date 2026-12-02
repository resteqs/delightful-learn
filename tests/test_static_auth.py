"""Static shell guards and behavioral coverage for the browser course app."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

STATIC = Path(__file__).resolve().parents[1] / "course_lib" / "static"
APP = (STATIC / "app.js").read_text(encoding="utf-8")
CSS = (STATIC / "style.css").read_text(encoding="utf-8")
DELIGHT = (STATIC / "delight.js").read_text(encoding="utf-8")
ILLUSTRATIONS = (STATIC / "illustrations.js").read_text(encoding="utf-8")


def test_index_keeps_single_app_config_marker():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    assert html.count("<!-- APP_CONFIG -->") == 1
    assert '<footer id="lesson-footer-host"></footer>' in html
    assert 'class="course-loader startup-loader"' in html
    assert '<p role="status">Opening Delightful…</p>' in html


def test_password_recovery_blocks_auto_entering_the_app():
    assert 'event === "PASSWORD_RECOVERY"' in APP
    assert "if (state.sbUser && !state.passwordRecovery) await enterCloud();" in APP
    assert 'if (state.passwordRecovery && state.sbUser) return renderAuth("update-password");' in APP
    assert "auth.updateUser({ password: values.password })" in APP


def test_resend_cooldown_timer_is_torn_down():
    assert "function stopAuthTimer()" in APP
    close_modal = APP[APP.index("function closeModal()"):APP.index("function showDialog(")]
    clear_session = APP[APP.index("async function clearSession()"):]
    assert "stopAuthTimer();" in close_modal
    assert "stopAuthTimer();" in clear_session[:400]


def test_auth_styles_follow_motion_and_callout_rules():
    auth_css = CSS[CSS.index("/* ==================== AUTH:"):CSS.index("@media (prefers-reduced-motion: reduce)")]
    assert "transition: all" not in auth_css
    assert "ease-in " not in auth_css and "ease-in;" not in auth_css
    assert not re.search(r"border-left:\s*(?:[2-9]|\d{2,})px", auth_css)
    for duration in re.findall(r"(\d+)ms", auth_css):
        assert int(duration) <= 600

# Load the production script with browser primitives and Supabase supplied by each scenario.
NODE_HARNESS = r"""
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { app, delight, illustrations, bundle } = JSON.parse(fs.readFileSync(0, "utf8"));
const storage = () => {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
  };
};
const redirects = [];
const context = vm.createContext({
  assert, bundle, redirects, structuredClone, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  localStorage: storage(), sessionStorage: storage(), navigator: { platform: "" },
  window: {
    APP_CONFIG: { supabaseUrl: "https://example.test", supabaseAnonKey: "public-test" },
    location: new URL("https://example.test/course-studio"),
    addEventListener() {},
    scrollTo() {},
  },
  history: { replaceState: (_, __, url) => redirects.push(url) },
  document: { addEventListener() {}, documentElement: { setAttribute() {}, style: { setProperty() {} } } },
});
vm.runInContext(delight, context, { filename: "delight.js" });
vm.runInContext(illustrations, context, { filename: "illustrations.js" });
assert.match(app, /\ninit\(\);\s*$/);
vm.runInContext(app.replace(/\ninit\(\);\s*$/, ""), context, { filename: "app.js" });
"""


def run_browser_js(scenario, *, bundle=None):
    result = subprocess.run(
        [
            "node", "-e",
            NODE_HARNESS
            + "\nvm.runInContext(" + json.dumps("(async () => {" + scenario + "})()") + ", context)"
            + ".catch((error) => { console.error(error); process.exitCode = 1; });",
        ],
        input=json.dumps({"app": APP, "delight": DELIGHT, "illustrations": ILLUSTRATIONS, "bundle": bundle}),
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert result.returncode == 0, result.stderr


def test_home_reveals_the_current_lesson_after_the_layout_is_visible():
    run_browser_js(r"""
        let rect = { height: 0, top: 0, bottom: 0 };
        const row = {
            getBoundingClientRect: () => rect,
            closest: () => ({
                querySelector: () => ({ getBoundingClientRect: () => ({ top: 900 }) }),
            }),
        };
        document.querySelector = () => row;
        document.getElementById = () => ({ getBoundingClientRect: () => ({ bottom: 64 }) });
        const scrolls = [];
        window.scrollTo = ({ top }) => scrolls.push(top);
        window.innerHeight = 760;
        window.scrollY = 0;
        state.view = "map";
        setOnboardingStage("done"); // the auto-scroll waits for the welcome tour to finish

        revealCurrentPathLesson();
        assert.equal(homeScrolledOnce, false, "a hidden path can still be positioned after resize");

        rect = { height: 108, top: 1050, bottom: 1158 };
        revealCurrentPathLesson();
        assert.deepEqual(scrolls, [818], "show the unit banner as well as the current lesson");

        homeScrolledOnce = false;
        window.scrollY = 480;
        revealCurrentPathLesson();
        assert.deepEqual(scrolls, [818], "leave an existing scroll position alone");
    """)


def test_lesson_summary_keeps_peak_combo_and_counts_new_cards():
    run_browser_js(r"""
        state.view = "mission";
        state.lesson = { correctChecks: 0, bestCombo: 0, startingCards: 12, lesson: { step_ids: ["a", "b"] } };
        state.data = { srs: { unlocked_count: 15 } };
        const badgeClaims = [];
        claimAchievementXp = (def) => badgeClaims.push(def.id);
        for (const correct of [true, true, true, false, true]) recordLessonCheck(correct);
        assert.ok(state.achievements.includes("combo_3"));
        assert.deepEqual(badgeClaims, ["combo_3"]);
        assert.equal(state.lesson.correctChecks, 1);
        assert.equal(state.lesson.bestCombo, 3);
        assert.equal(lessonCardsEarned(), 3);
        assert.equal(lessonReviewSummary(), "3 cards unlocked");
        state.data.srs.unlocked_count = 11;
        assert.equal(lessonCardsEarned(), 0);
        assert.equal(lessonReviewSummary(), "");
    """)


def test_missed_multiple_choice_marks_the_tile_and_focuses_the_next_option():
    run_browser_js(r"""
        const step = { id: "quiz" };
        const focused = [];
        const options = Array.from({ length: 4 }, (_, index) => ({
          dataset: { opt: String(index) },
          classList: { add() {}, remove() {} },
          mark: "",
          setAttribute() {},
          querySelector: () => ({ remove() { options[index].mark = ""; } }),
          insertAdjacentHTML: (_, html) => { options[index].mark = html; },
          focus: () => focused.push(index),
        }));
        document.querySelectorAll = () => options;
        state.selectedMcq.quiz = 3;
        state.stepFeedback.quiz = { choice: 3, correct: false };
        triedWrong(step.id).add(0);
        triedWrong(step.id).add(3);
        updateMcqTileStates(step, 3);
        assert.deepEqual(focused, [1]);
        assert.ok(options[0].disabled);
        assert.match(options[0].mark, /Not this one/);
        assert.ok(options[3].disabled);
        assert.match(options[3].mark, /Not this one/);
        assert.equal(options[1].mark, "");

        state.selectedMcq.quiz = 1;
        state.stepFeedback.quiz = { choice: 1, correct: true };
        updateMcqTileStates(step);
        assert.ok(options.every((tile) => tile.disabled));
        assert.match(options[1].mark, /Correct answer/);
        assert.match(options[3].mark, /Not this one/);
        assert.deepEqual(focused, [1]);
    """)


def test_bandit_distinguishes_ties_and_pulls_by_hand_only():
    run_browser_js(r'''
        const createElement = () => ({
          style: { setProperty() {} },
          classList: { toggle() {} },
          setAttribute(name, value) { this[name] = value; },
        });
        const elements = new Map();
        const element = (selector) => {
          if (!elements.has(selector)) elements.set(selector, createElement());
          return elements.get(selector);
        };
        const choices = Array.from({ length: 3 }, () => ({ ...createElement(), querySelector: createElement }));
        const container = {
          isConnected: true,
          closest: () => null,
          querySelector: element,
          querySelectorAll: () => choices,
        };
        const rewards = [];
        animateBanditReward = (_, anchor, __, reward) => rewards.push([anchor, reward]);
        vizTiers = () => {};
        element(".viz-stage").dataset = { vizLevel: "1" };
        Math.random = () => 0;
        mountExploreExploit(container);
        // No autoplay toggle on the stage: the learner pulls by hand.
        assert.ok(!container.innerHTML.includes("data-auto"));
        choices[0].onclick();
        choices[1].onclick();
        assert.equal(element("[data-best]").textContent, "Tie");
        assert.equal(element("[data-best-hint]").hidden, false);
        assert.deepEqual(rewards, [[choices[0], 1], [choices[1], 1]]);
    ''')


def test_illustrations_cover_each_unit_and_authored_anchor():
    run_browser_js(r'''
        const { unitMotifSvg, lessonSceneSvg, restaurantSvg } = window.Illustrations;
        const motifs = new Set();
        for (let i = 0; i < 9; i++) {
          const motif = unitMotifSvg("M" + i);
          const bet = lessonSceneSvg("m" + i + "_bet", "bet");
          assert.ok(motif.includes('class="unit-motif"'));
          const objects = [...motif.matchAll(/href="#(go-[^"]+)"/g)];
          // Scene props vary per unit's story: any game object used must exist, but no fixed count.
          assert.ok(objects.length >= 2 && objects.length <= 4, "a scene carries 2-4 chunky props");
          for (const [, id] of objects) assert.ok(window.DL_GAME_OBJECTS.sprite.includes(`id="${id}"`));
          assert.ok(bet.includes('data-art-unit="M' + i + '"'));
          for (const svg of [motif, bet]) {
            assert.ok(svg.includes('aria-hidden="true"'));
            assert.ok(svg.includes('stroke="currentColor"'));
          }
          assert.equal(lessonSceneSvg("m" + i + (i === 2 ? "_s0" : "_s1"), "beat_md"), bet);
          motifs.add(motif);
        }
        assert.equal(motifs.size, 9);
        assert.equal(unitMotifSvg("M9"), "");
        assert.equal(lessonSceneSvg("m2_s1", "beat_md"), "");
        assert.equal(lessonSceneSvg("m0_bet", "viz"), "");
        for (const arm of ["cafe", "bistro", "diner"]) {
          assert.ok(restaurantSvg(arm).includes('data-storefront="' + arm + '"'));
        }
    ''')


def test_diner_drag_resolves_one_drop_and_clears_cancelled_hover():
    run_browser_js(r'''
        const node = () => {
          const classes = new Set();
          return {
            classList: { add: (key) => classes.add(key), remove: (key) => classes.delete(key),
              toggle: (key, value) => value ? classes.add(key) : classes.delete(key) },
            classes, style: { removeProperty(key) { delete this[key]; } },
            setPointerCapture(id) { this.captured = id; },
            focus() { this.focused = true; },
          };
        };
        const token = node(), choices = [node(), node(), node()], pulls = [];
        document.elementFromPoint = () => ({ closest: () => choices[1] });
        bindDinerDrag(token, choices, (index) => pulls.push(index));
        const event = { pointerId: 3, clientX: 5, clientY: 5, button: 0 };
        token.onpointerdown(event);
        assert.equal(token.captured, 3);
        token.onpointermove({ ...event, clientY: 70 });
        assert.ok(choices[1].classes.has("drop-hover"));
        token.onpointerup({ ...event, clientY: 70, type: "pointerup" });
        token.onclick({ detail: 1 });
        assert.deepEqual(pulls, [1]);
        assert.equal(token.style.transform, undefined);
        assert.equal(choices[1].classes.has("drop-hover"), false);
        token.onpointerdown(event);
        token.onpointermove({ ...event, clientY: 70 });
        token.onpointercancel({ ...event, type: "pointercancel" });
        assert.deepEqual(pulls, [1]);
        token.onclick({ detail: 0 });
        assert.equal(choices[0].focused, true);
    ''')


def test_bandit_reward_animates_three_coins_or_one_puff():
    run_browser_js(r'''
        const particles = [];
        const rect = (left, top) => ({ left, top, width: 24, height: 24 });
        const stage = { getBoundingClientRect: () => rect(0, 0), append: (node) => particles.push(node) };
        const choice = { querySelector: () => ({ getBoundingClientRect: () => rect(75, 50) }) };
        const total = { getBoundingClientRect: () => rect(50, 180) };
        document.createElement = () => ({
          style: {}, setAttribute() {},
          animate(frames, options) {
            this.frames = frames;
            this.options = options;
            this.animation = {};
            return this.animation;
          },
          remove() { this.removed = true; },
        });
        prefersReducedMotion = () => false;
        animateBanditReward(stage, choice, total, 1);
        assert.equal(particles.length, 3);
        for (const coin of particles) {
          assert.equal(coin.className, "bandit-coin");
          assert.ok(coin.innerHTML.includes('aria-hidden="true"'));
          assert.ok(coin.frames[1].transform.startsWith("translate3d("));
          assert.equal(coin.frames.at(-1).opacity, 0);
          coin.animation.onfinish();
          assert.ok(coin.removed);
        }
        animateBanditReward(stage, choice, total, 0);
        assert.equal(particles[3].className, "bandit-puff");
        prefersReducedMotion = () => true;
        animateBanditReward(stage, choice, total, 1);
        assert.equal(particles.length, 4);
    ''')


def test_bellman_tiles_apply_local_backups_and_update_trap_risk():
    run_browser_js(r'''
        const node = () => ({
          style: { setProperty() {} }, classList: { toggle() {} }, dataset: {}, addEventListener() {},
        });
        const elements = new Map();
        const find = (selector) => {
          if (!elements.has(selector)) elements.set(selector, node());
          return elements.get(selector);
        };
        const tiles = ["go", "safe", "hotel"].map((key) => ({
          ...node(), dataset: { bellmanTile: key }, querySelector: (part) => find(key + part),
        }));
        readRange = (_, id) => ({ "bb-gamma": .9, "bb-p": .3, "bb-alpha": .5 })[id];
        for (const id of ["bb-gamma", "bb-p"]) find(vizIdSelector(id)).value = readRange(null, id);
        prefersReducedMotion = () => true;
        updateVizChart = () => {};
        vizTiers = () => {};
        mountBellmanBackup({ querySelector: find, querySelectorAll: (selector) => selector === "input" ? [] : tiles });
        tiles[2].onclick();
        assert.equal(find("hotel[data-tile-action]").textContent, "Penalty −0.5");
        // The tipping point now lives in the math readout (and as a tick on the risk slider).
        assert.ok(find("[data-bellman-readout]").textContent.endsWith("p* = 1 / (1 + 0.5 γ) = 0.69."));
        tiles[1].onclick();
        assert.equal(find("safe[data-value]").textContent, fmtSigned(.565));
        assert.equal(find("go[data-value]").textContent, fmtSigned(0));
        tiles[2].onclick();
        tiles[1].onclick();
        assert.equal(find("safe[data-value]").textContent, fmtSigned(.43));
    ''')


def test_viz_tiers_reveal_one_tier_at_a_time_and_remember_progress():
    run_browser_js(r'''
        const store = new Map();
        prefGet = (key) => store.get(key) ?? null;
        prefSet = (key, value) => { store.set(key, value); return true; };
        prefersReducedMotion = () => true;
        const makeNode = (tier) => {
          const classes = new Set();
          const node = {
            dataset: tier ? { vizTier: String(tier) } : {},
            classList: {
              toggle(name, on) { on ? classes.add(name) : classes.delete(name); },
              add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
              contains: (name) => classes.has(name),
            },
            matches: () => true, focused: false, scrolled: false,
            focus() { this.focused = true; }, closest() { return node; },
            scrollIntoView() { this.scrolled = true; }, querySelector: () => null,
          };
          return node;
        };
        const mount = () => {
          const tierNodes = [makeNode(1), makeNode(2)];
          const stage = {
            dataset: {}, appended: [], append(child) { this.appended.push(child); },
            addEventListener() {}, querySelector: () => null, querySelectorAll: () => tierNodes,
          };
          document.createElement = () => ({ ...makeNode(0), hidden: false, innerHTML: "" });
          const changes = [];
          vizTiers({ querySelector: () => stage }, "demo", ["Sample step", "Math"], (level) => changes.push(level));
          return { stage, tierNodes, chip: stage.appended[0], changes };
        };

        const first = mount();
        assert.equal(first.stage.dataset.vizLevel, "0");
        assert.ok(first.tierNodes.every((node) => node.classList.contains("is-tier-locked")));
        assert.ok(first.chip.innerHTML.endsWith("Sample step"));
        first.chip.onclick();
        assert.equal(first.tierNodes[0].classList.contains("is-tier-locked"), false);
        assert.equal(first.tierNodes[1].classList.contains("is-tier-locked"), true);
        assert.equal(first.tierNodes[0].focused, true, "focus moves to the newly revealed control");
        assert.equal(first.tierNodes[0].scrolled, true);
        first.chip.onclick();
        assert.equal(first.chip.hidden, true);
        assert.deepEqual(first.changes, [1, 2]);
        assert.equal(store.get("viz-tier:demo"), "2");

        // A returning learner gets every tool at once and no chip.
        const again = mount();
        assert.equal(again.stage.dataset.vizLevel, "2");
        assert.ok(again.tierNodes.every((node) => !node.classList.contains("is-tier-locked")));
        assert.equal(again.chip.hidden, true);
    ''')


def test_landscape_shows_full_algorithm_names_and_plain_language():
    landscape = APP[APP.index("function mountRlLandscape("):APP.index("function updateVizChart(")]
    for name in ("Deep Q-Network", "Proximal Policy Optimization", "Soft Actor-Critic"):
        assert name in landscape
    assert "Plans ahead by simulating moves" in landscape


def test_lesson_celebration_reads_the_xp_before_the_transfer_and_honors_reduced_motion():
    run_browser_js(r"""
        const events = [];
        state.lesson = { boosted: true, gained: 25 };
        const xp = { textContent: "+25 XP", isConnected: true };
        const bolt = { tag: "tile bolt" };
        const card = {
          querySelector: (selector) => selector === ".lesson-xp" ? xp : selector === ".completion-tile.xp > span > svg" ? bolt : null,
          querySelectorAll: () => [],
        };
        const pillIcon = { tag: "top bar bolt" };
        const xpPill = { querySelector: (selector) => selector === ".lesson-stat-icon" ? pillIcon : null };
        document.querySelector = () => xpPill;
        window.Delight.playCompleteFanfare = () => events.push("fanfare");
        window.Delight.triggerHaptic = (kind) => events.push(kind);
        window.Delight.flyXp = (origin, target, options) => {
          // Bolts leave from the tile's bolt icon and land on the top bar's bolt, sized to match both.
          assert.equal(origin, bolt);
          assert.equal(target, pillIcon);
          assert.equal(options.matchScale, true);
          assert.equal(options.amount, 25);
          assert.equal(options.duration, 1100);
          assert.equal(options.golden, true);
          events.push("fly XP");
        };
        spawnConfetti = (_, count) => events.push(count);
        let launch;
        globalThis.setTimeout = (callback, delay) => { events.push(delay); launch = callback; };

        celebrateLesson(card);
        assert.equal(xp.textContent, "+25 XP");
        // The bolts leave after the result tiles have counted up.
        assert.deepEqual(events, ["fanfare", "complete", 18, 1500]);
        launch();
        assert.equal(events.at(-1), "fly XP");
        xp.isConnected = false;
        launch();
        assert.equal(events.length, 5);

        events.length = 0;
        window.matchMedia = () => ({ matches: true });
        celebrateLesson(card);
        assert.equal(xp.textContent, "+25 XP");
        assert.deepEqual(events, ["fanfare", "complete"]);
    """)


def test_auth_redirect_url_canonicalizes_directory_paths():
    run_browser_js(r"""
        for (const [path, expected] of [
          ["/course-studio?code=old#type=recovery", "/course-studio/"],
          ["/course-studio/", "/course-studio/"],
          ["/", "/"],
          ["/index.html", "/index.html"],
        ]) {
          window.location = new URL(path, "https://example.test");
          assert.equal(authRedirectUrl(), "https://example.test" + expected);
        }
    """)


def test_recovery_callback_validates_link_before_using_a_session():
    run_browser_js(r"""
        const recoverySession = { user: { id: "reset-user" } };
        let cachedReads = 0;
        let cached = recoverySession;
        let profileReads = 0;
        let otpResult = { data: { session: recoverySession } };
        window.supabase = { createClient: (_, __, options) => {
          assert.equal(options.auth.detectSessionInUrl, false);
          return {
            auth: {
              getSession: async () => { cachedReads++; return { data: { session: cached } }; },
              verifyOtp: async (params) => {
                assert.equal(params.token_hash, "test-token");
                assert.equal(params.type, "recovery");
                return otpResult;
              },
              exchangeCodeForSession: async () => { throw new Error("unavailable"); },
            },
          };
        }};
        loadCloudProfileAndFriends = async () => { profileReads++; };
        window.location = new URL("https://example.test/course-studio?token_hash=test-token&type=recovery");
        await initSupabase();
        assert.equal(cachedReads, 0);
        assert.equal(profileReads, 0);
        assert.equal(state.sbUser.id, "reset-user");
        assert.equal(state.passwordRecovery, true);
        assert.equal(recoveryFlagStored("reset-user"), true);
        assert.equal(recoveryFlagStored("other-user"), false);
        assert.equal(redirects.at(-1), "https://example.test/course-studio/");

        window.location = new URL(redirects.at(-1));
        await initSupabase();
        assert.equal(state.passwordRecovery, true);
        cached = { user: { id: "other-user" } };
        window.location.search = "?type=recovery";
        await initSupabase();
        assert.equal(state.sbUser.id, "other-user");
        assert.equal(state.passwordRecovery, false);
        assert.equal(profileReads, 1);

        state.sbUser = null;
        window.location.search = "?token_hash=test-token&type=recovery";
        otpResult = { error: { message: "expired" } };
        await initSupabase();
        assert.equal(state.sbUser, null);
        assert.equal(state.authNotice.mode, "reset");
        assert.equal(cachedReads, 2);
        window.location.search = "?code=bad&type=recovery";
        await initSupabase();
        assert.equal(state.sbUser, null);
        assert.ok(state.sbClient);
        assert.match(state.authNotice.text, /reset link/);
        assert.equal(cachedReads, 2);
    """)


def test_recovery_cancel_waits_and_keeps_marker_on_failed_sign_out():
    run_browser_js(r"""
        const button = { disabled: false, isConnected: true };
        let signOutCalls = 0;
        let cleared = 0;
        const messages = [];
        toast = (message) => messages.push(message);
        const user = { id: "reset-user" };
        state.sbUser = user;
        setRecoveryFlag(true, user.id);
        clearSession = async () => { cleared++; setRecoveryFlag(false); };
        state.sbClient = { auth: { signOut: async () => {
          signOutCalls++;
          return signOutCalls === 1 ? { error: new Error("Could not sign out") } : {};
        }} };
        state.inFlight = true;
        await cancelPasswordRecovery(button);
        assert.equal(signOutCalls, 0);
        assert.equal(recoveryFlagStored(user.id), true);

        state.inFlight = false;
        await cancelPasswordRecovery(button);
        assert.equal(signOutCalls, 1);
        assert.equal(cleared, 0);
        assert.equal(state.passwordRecovery, true);
        assert.equal(recoveryFlagStored(user.id), true);
        assert.equal(button.disabled, false);
        assert.equal(messages[0], "Could not sign out");

        await cancelPasswordRecovery(button);
        assert.equal(cleared, 1);
        assert.equal(recoveryFlagStored(user.id), false);
    """)


def test_reset_and_resend_use_the_submitted_email():
    run_browser_js(r"""
        const submitted = "submitted@example.test";
        const edited = "edited@example.test";
        const input = { value: submitted };
        const label = { innerHTML: "Resend email" };
        const alert = {};
        const button = {
          isConnected: true, disabled: false, querySelector: () => label,
          setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {} },
        };
        const host = {
          querySelector(selector) {
            if (selector === 'input[name="email"]') return input;
            if (selector === ".auth-resend") return button;
            if (selector === ".auth-alert-slot") return alert;
            return null;
          },
          querySelectorAll: () => [],
        };
        const requests = [];
        let respond;
        state.sbClient = { auth: { resetPasswordForEmail(email, opts) {
          requests.push({ email, opts });
          return new Promise((resolve) => { respond = resolve; });
        }} };
        const ctx = { host, mode: "reset", uid: "auth-test", email: "" };
        const reset = authRequestReset(ctx, { email: submitted });
        input.value = edited;
        respond({});
        await reset;
        assert.equal(ctx.mode, "check-email");
        assert.equal(ctx.email, submitted);
        assert.equal(button.disabled, true);
        assert.equal(cooldownLeft("recovery", edited), 0);
        assert.equal(requests[0].opts.redirectTo, "https://example.test/course-studio/");
        await resendAuthEmail(ctx, button);
        assert.equal(requests.length, 1);

        authEmailSentAt.clear();
        const resend = resendAuthEmail(ctx, button);
        input.value = "another@example.test";
        await resendAuthEmail(ctx, button);
        assert.equal(requests.length, 2);
        assert.equal(requests[1].email, submitted);
        respond({});
        await resend;
        assert.match(alert.innerHTML, /submitted@example.test/);
        assert.equal(button.disabled, true);
        stopAuthTimer();
    """)


def test_real_course_bundle_accepts_all_opening_bets():
    from course_lib.course_export import build_course_bundle

    run_browser_js(r"""
        validateCourse(bundle);
        const steps = bundle.districts.flatMap((district) => district.steps);
        assert.equal(steps.length, 109);
        assert.equal(steps.filter((step) => step.kind === "bet").length, 9);
        for (const { steps } of bundle.districts) {
          assert.equal(steps[0].kind, "bet");
          assert.equal(steps.at(-1).bet_step_id, steps[0].id);
        }
    """, bundle=build_course_bundle(include_labs=False))


def test_path_groups_legacy_steps_and_preserves_explicit_lessons():
    from course_lib.course_export import build_course_bundle

    run_browser_js(r"""
        const lessons = bundle.districts.flatMap(lessonsForDistrict);
        assert.equal(lessons.length, 36);
        assert.equal(lessons.flatMap((lesson) => lesson.step_ids).length, 109);
        const district = { id: "new", steps: [
          { id: "a", kind: "story_concept", title: "Alpha" },
          { id: "b", kind: "numeric", title: "Beta" },
          { id: "c", kind: "debrief", title: "Gamma" },
        ] };
        assert.equal(JSON.stringify(lessonsForDistrict(district).map((l) => l.step_ids)), '[["a"],["b"],["c"]]');
        district.lessons = [{ id: "first", title: "First lesson", kind: "interactive", est_minutes: 4,
          step_ids: ["b", "a", "missing", "b"] }];
        const grouped = lessonsForDistrict(district);
        assert.equal(grouped[0].title, "First lesson");
        assert.equal(grouped[0].est_minutes, 4);
        assert.equal(JSON.stringify(grouped.map((l) => l.step_ids)), '[["b","a"],["c"]]');
    """, bundle=build_course_bundle(include_labs=False))


def test_lesson_flattens_story_beats_and_retains_step_boundaries():
    run_browser_js(r"""
        const district = { steps: [
          { id: "bet", kind: "bet" },
          { id: "story", kind: "story_concept", beats: [
            { kind: "beat_md", md: "A concept" },
            { kind: "beat_callout", callout: { title: "A note" } },
            { kind: "beat_check", check: { options: ["Yes", "No"], correct_index: 1 } },
          ] },
          { id: "legacy", kind: "story_concept" }
        ] };
        const beats = flattenLessonBeats(district, { step_ids: ["bet", "story", "legacy"] });
        assert.equal(JSON.stringify(beats.map(({ kind, stepId, isLastOfStep }) => [kind, stepId, isLastOfStep])),
          '[["bet","bet",true],["beat_md","story",false],["beat_callout","story",false],["beat_check","story",true],["story_concept","legacy",true]]');
        assert.equal(beats[3].check.correct_index, 1);
        assert.equal(beats[1].stepIndex, beats[3].stepIndex);
    """)


def test_cloud_progress_updates_synchronously_while_saves_serialize():
    run_browser_js(r"""
        state.sbUser = { id: "student" };
        state.course = { id: "course", content: {
          districts: [{ id: "unit", steps: [
            { id: "bet", kind: "bet" },
            { id: "quiz", kind: "mcq", correct_index: 1, explanations: ["Try again", "Right"] },
          ] }],
          cards: [{ module: "unit", card_id: "card" }],
        } };
        state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {} };
        state.data = cloudState(state.progress);
        state.progressVersion = null;
        const writes = [], profileWrites = [];
        let release;
        state.sbClient = { from(table) {
          if (table === "profiles") return { update: (payload) => {
            profileWrites.push(payload);
            return { eq: async () => ({}) };
          } };
          const store = (payload) => {
            const call = { payload, filters: [] };
            writes.push(call);
            const builder = {
              eq(key, value) { call.filters.push([key, value]); return builder; },
              select() { return builder; },
              maybeSingle() {
                if (writes.length === 1) return new Promise((resolve) => { release = resolve; });
                return Promise.resolve({ data: { updated_at: "v2" } });
              },
            };
            return builder;
          };
          return { update: store, upsert: store };
        } };
        const claimCalls = [];
        state.sbClient.rpc = async (name, args) => {
          claimCalls.push([name, args]);
          return { data: { results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind, status: "ok" })),
            wallet: { xp: 30, streak_days: 1 }, course_xp: 30 } };
        };
        const bet = updateCloudProgress("/api/complete_step", { step_id: "bet" });
        assert.equal(bet.xp.gained, 10);
        assert.equal(state.data.gamification.xp, 10);
        assert.equal(isStepDone("bet"), true);
        assert.equal(state.progress.srs_state.card, undefined);
        assert.equal(writes.length, 0);

        await Promise.resolve();
        assert.equal(writes.length, 1);
        const quiz = updateCloudProgress("/api/quiz", { step_id: "quiz", choice: 1 });
        assert.equal(quiz.correct, true);
        assert.equal(state.progress.xp, 30);
        assert.equal(state.progress.srs_state.card.unlocked, true);
        assert.equal(writes.length, 1);
        release({ data: { updated_at: "v1" } });
        await progressQueue;
        assert.equal(writes.length, 2);
        // Rows carry learning state only; XP and the wallet are server-owned.
        for (const w of writes) {
          assert.deepEqual(Object.keys(w.payload).filter((k) => !["course_id", "user_id"].includes(k)).sort(),
            ["combo", "completed_events", "meta", "srs_state"]);
        }
        assert.equal(writes[1].payload.completed_events.length, 2);
        assert.equal(writes[1].payload.meta.gems, undefined);
        assert.equal(JSON.stringify(writes[1].filters.at(-1)), '["updated_at","v1"]');
        assert.equal(state.progressVersion, "v2");
        assert.equal(claimCalls.length, 2);
        const reward = claimCalls.find(([n]) => n === "claim_rewards");
        assert.deepEqual(reward[1].p_claims.map((c) => [c.kind, c.step_id]), [["step", "bet"], ["step", "quiz"]]);
        // Finishing the unit also tells the friend activity feed (migration 0016).
        const recorded = claimCalls.find(([n]) => n === "record_unit_completed");
        assert.deepEqual(recorded[1], { p_course_id: "course", p_unit_id: "unit", p_unit_title: "unit" });
        assert.equal(state.progress.claims.length, 0);
        assert.equal(state.progress.xp, 30);
        assert.equal(profileWrites.at(-1).xp, undefined);
        assert.equal(profileWrites.at(-1).gems, undefined);
        assert.equal(profileWrites.at(-1).achievements, undefined);
    """)


def test_pending_cloud_progress_survives_offline_close_and_scope_switch():
    run_browser_js(r"""
        state.sbUser = { id: "a" };
        state.course = { id: "c", content: {
          districts: [{ id: "M", steps: [{ id: "step", kind: "bet" }] }], cards: [],
        } };
        state.progressVersion = null;
        state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {} };
        state.data = cloudState(state.progress);
        navigator.onLine = false;
        updateCloudProgress("/api/complete_step", { step_id: "step" });
        const ownedKey = recoveryKey("progress");
        assert.equal(readRecovery(ownedKey).progress.xp, 10);
        assert.equal(readRecovery(ownedKey).progress.content, undefined);
        await progressQueue;
        assert.equal(progressSaveError, true);
        assert.equal(restorePendingProgress(null, state.course, "a").xp, 10);
        assert.equal(restorePendingProgress(null, state.course, "other"), null);
        assert.equal(restorePendingProgress(null, { id: "other-course" }, "a"), null);
        assert.throws(() => restorePendingProgress({ updated_at: "newer-version" }, state.course, "a"), /synced progress changed/);
        assert.equal(readRecovery(ownedKey).progress.xp, 10);
    """)


def test_cloud_retries_lost_write_response_and_profile_sync_without_awarding_twice():
    run_browser_js(r"""
        const course = state.course = { id: "course", content: {
          districts: [{ id: "M", steps: [{ id: "step", kind: "bet" }] }], cards: [],
        } };
        state.sbUser = { id: "student" };
        state.progressVersion = null;
        state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {} };
        state.data = cloudState(state.progress);
        let remote = null;
        let writes = 0, profiles = 0;
        state.sbClient = { from(table) {
          if (table === "profiles") return { update: () => ({ eq: async () => ({
            error: ++profiles === 1 ? new Error("connection gone during profile sync") : null,
          }) }) };
          let toSave;
          const b = {
            select() { return b; }, eq() { return b; },
            upsert(payload) { toSave = payload; return b; },
            async maybeSingle() {
              if (!toSave) return { data: remote };
              writes++;
              remote = { ...toSave, updated_at: "v1" };
              throw new Error("connection gone after server commit");
            },
          };
          return b;
        } };
        const claimIds = [];
        state.sbClient.rpc = async (name, args) => {
          args.p_claims.forEach((c) => claimIds.push(c.id));
          return { data: { results: args.p_claims.map((c) => ({ id: c.id, kind: c.kind, status: claimIds.indexOf(c.id) < claimIds.length - 1 ? "duplicate" : "ok" })),
            wallet: { xp: 10, streak_days: 1 }, course_xp: 10 } };
        };
        updateCloudProgress("/api/complete_step", { step_id: "step" });
        await progressQueue;
        const key = recoveryKey("progress");
        assert.ok(readRecovery(key).attemptedId);
        assert.equal(restorePendingProgress(remote, course, state.sbUser.id).xp, 10);
        queueCloudProgress();
        await progressQueue;
        assert.equal(writes, 1);
        assert.equal(profiles, 1);
        assert.equal(progressSaveError, true);
        assert.equal(readRecovery(key).progress.xp, 10);
        queueCloudProgress();
        await progressQueue;
        assert.equal(profiles, 2);
        assert.equal(writes, 1);
        assert.equal(readRecovery(key), null);
        assert.equal(progressSaveError, false);
        assert.equal(state.progress.xp, 10);
        // The step claim reached the server once, after the profile sync finally went through.
        assert.equal(claimIds.length, 1);
    """)


def test_interrupted_lesson_resumes_saved_micro_beat_without_leaking_to_other_account():
    run_browser_js(r"""
        state.sbUser = { id: "student" };
        const step = { id: "concept", title: "Concept", kind: "story_concept", beats: [
          { md: "First" }, { md: "Second" }, { md: "Third" },
        ] };
        const district = { id: "M", chapter: "Unit", steps: [step], lessons: [{ id: "lesson", title: "Lesson", step_ids: ["concept"] }] };
        state.course = { id: "course", content: { districts: [district], cards: [] } };
        state.data = { districts: [district], gamification: { completed_events: [] }, srs: { unlocked_count: 0 } };
        render = () => {};
        primeAudio = () => {};
        openLesson(0, 0);
        state.beatIdx = 1;
        storeLessonCursor();
        state.view = "map";
        state.lesson = null;
        state.sbUser = { id: "other" };
        assert.equal(resumeActiveLesson(), false);
        state.sbUser = { id: "student" };
        state.inFlight = true;  // Course opening wraps the restore in a guarded action.
        assert.equal(resumeActiveLesson(), true);
        assert.equal(state.beatIdx, 1);
        assert.equal(state.lesson.lesson.id, "lesson");
    """)


def test_local_startup_offers_a_working_retry_after_state_fetch_fails():
    run_browser_js(r"""
        let attempts = 0, renders = 0;
        const retry = {};
        const root = {
          innerHTML: "",
          replaceChildren() {},
          querySelector(selector) { return selector === "h1" ? { focus() {} } : retry; },
        };
        document.getElementById = () => root;
        render = () => renders++;
        request = async () => {
          if (++attempts === 1) throw new Error("backend unavailable");
          return { gamification: { combo: 0 }, districts: [] };
        };
        await init();
        assert.match(root.innerHTML, /Try again/);
        await retry.onclick();
        assert.equal(attempts, 2);
        assert.equal(renders, 1);
    """)


def test_browser_anki_deck_escapes_tsv_and_converts_math():
    run_browser_js(r"""
        // The DOM sanitizer is exercised by the browser. Stub its serialization in this Node VM.
        const sanitized = [];
        cardHtml = (value) => { sanitized.push(value); return value; };
        const front = 'Café "quoted"\t$\\alpha$';
        const back = 'First line\n$$x +\ny$$<br>\\(z\\)';
        const cards = [
          { card_id: "one", module: "unit", front, back, tags: ["lesson 1"] },
          { card_id: "two", module: "unit", front: "Locked", back: "Answer" }
        ];
        state.course = { title: "Example", content: { cards } };
        state.progress = { srs_state: { one: { unlocked: true } } };
        assert.equal(browserAnkiCards(false).length, 2);
        assert.equal(browserAnkiCards(true).length, 1);
        const deck = buildBrowserAnkiDeck("Example\nTitle", browserAnkiCards(true));
        assert.equal(sanitized.length, 2);
        const lines = deck.trimEnd().split("\n");
        assert.equal(lines.slice(0, 5).join("|"),
          "#separator:tab|#html:true|#notetype:Basic|#deck:Delightful Learn - Example Title|#tags column:3");
        assert.equal(lines.length, 6);
        const fields = lines[5].split("\t");
        assert.equal(fields[0], '"Café ""quoted""&#9;\\(\\alpha\\)"');
        assert.equal(fields[1], '"First line<br>\\[x + y\\]<br>\\(z\\)"');
        assert.equal(fields[2], "delightful-learn unit lesson-1");
    """)


def test_local_browser_export_uses_server_card_bank_without_embedding_cards():
    from course_lib.course_export import build_course_bundle

    assert "LOCAL_STUDIO_CARDS" not in APP
    assert "exploration vs. exploitation" not in APP
    bundle = build_course_bundle(include_labs=False)
    all_cards = [{**c, "unlocked": c["module"] == "M0"} for c in bundle["cards"]]
    run_browser_js(r"""
        state.data = { srs: { due_cards: [], all_cards: bundle.all_cards, by_module: { M0: { unlocked: 11, total: 11 } } } };
        assert.equal(browserAnkiCards(false).length, 77);
        const unlocked = browserAnkiCards(true);
        assert.equal(unlocked.length, 11);
        assert.ok(unlocked.every((card) => card.module === "M0"));
    """, bundle={"all_cards": all_cards})


def test_local_studio_lesson_progress_projects_before_the_fastapi_response():
    run_browser_js(r"""
        const step = { id: "exercise", kind: "numeric", expected: 0.81, explanation: "Correct." };
        state.view = "courses";
        state.data = { gamification: { xp: 0, completed_events: [] } };
        let release, requests = 0;
        request = () => {
          requests++;
          return new Promise((resolve) => { release = resolve; });
        };
        const result = applyLessonProgress("/api/quiz", { step_id: step.id, answer: 0.81 }, step);
        assert.equal(result.correct, true);
        assert.equal(result.xp.gained, 25);
        assert.equal(state.data.gamification.xp, 25);
        assert.equal(requests, 0);
        await Promise.resolve();
        assert.equal(requests, 1);
        release({ state: { gamification: { xp: 26, completed_events: ["step-exercise"] } } });
        await localProgressQueue;
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(state.data.gamification.xp, 26);
    """)


def test_courses_can_switch_and_return_to_the_loaded_course():
    run_browser_js(r"""
        const controls = new Map();
        const choices = [0, 1].map((index) => ({ dataset: { course: String(index) } }));
        const node = (key) => {
          if (!controls.has(key)) controls.set(key, {
            replaceChildren() {}, querySelector: node, querySelectorAll: (selector) => selector === "[data-course]" ? choices : [],
            elements: { code: {} },
          });
          return controls.get(key);
        };
        document.body = { classList: { remove() {} } };
        document.getElementById = node;
        state.sbUser = { id: "member" };
        state.course = { id: "course" };
        state.courses = [{ id: "course", title: "Current" }, { id: "other", title: "Other course" }];
        state.data = { gamification: { xp: 0 } };
        render = () => {};
        let opened;
        openCourse = (course) => { opened = course; };
        guarded = (button, act) => act();
        renderCourses();
        assert.doesNotMatch(node("app-root").innerHTML, /create-course|Create Course/);
        assert.match(node("app-root").innerHTML, /Other course/);
        assert.match(node("app-root").innerHTML, /id="btn-courses-back"/);
        assert.match(node("topbar").innerHTML, /<button[^>]*id="btn-brand" class="wordmark" aria-label="Delightful, Course Home" >/);
        choices[1].onclick();
        assert.equal(opened.id, "other");
        state.view = "courses";
        choices[0].onclick();
        assert.equal(state.view, "map");
        for (const selector of ["#btn-courses-back", "#btn-brand"]) {
          state.view = "courses";
          node(selector).onclick();
          assert.equal(state.view, "map");
        }
        state.sbUser = null;
        state.course = null;
        renderCourses();
        assert.match(node("app-root").innerHTML, /Local Studio/);
        assert.doesNotMatch(node("app-root").innerHTML, /Other course|join-course/);
    """)


def test_achievements_dialog_shows_progress_and_filters_badges():
    assert "achShowAll" not in APP
    run_browser_js(r"""
        state.achievements = ["first_step"];
        state.data = { districts: [], gamification: { completed_events: [] } };
        const trigger = {};
        const filters = ["all", "unlocked", "locked"].map((filter) => ({
          dataset: { achFilter: filter },
          setAttribute(_, value) { this.pressed = value; },
        }));
        const grid = {};
        showDialog = (title, html, source, classes) => {
          assert.equal(title, "Achievements");
          assert.equal(source, trigger);
          assert.equal(classes, "menu-screen wide trophy-dialog");
          assert.match(html, /1 of 48 badges earned/);
          assert.match(html, /role="progressbar" aria-label="Badge levels earned" aria-valuenow="1"/);
          assert.match(html, /Unlocked <span class="tabular">1/);
          assert.match(html, /0 \/ 10 cards/);
          assert.match(html, /<h3>Earned<\/h3>/);
          assert.match(html, /<h3>Still to earn<\/h3>/);
          assert.doesNotMatch(html, /class="ach-grid-wrap"/);
          assert.match(html, /class="ach-meter" style="--progress: 0"/);
          assert.doesNotMatch(html, /<progress\b/);
          assert.equal((html.match(/class="ach-row /g) ?? []).length, 16);
          assert.equal((html.match(/class="badge-level"/g) ?? []).length, 48);
          assert.match(html, /Silver.*10 steps/s);
          assert.match(html, /Gold.*30 steps/s);
          return { querySelector: () => grid, querySelectorAll: () => filters };
        };
        openAchievementsModal(trigger);
        filters[1].onclick();
        assert.match(grid.innerHTML, /<h3>Earned<\/h3>/);
        assert.match(grid.innerHTML, /First Move/);
        assert.doesNotMatch(grid.innerHTML, /PPO Master/);
        filters[2].onclick();
        assert.doesNotMatch(grid.innerHTML, /First Move/);
        assert.equal((grid.innerHTML.match(/class="ach-row /g) ?? []).length, 15);
        assert.equal(filters[2].pressed, "true");
        assert.equal((achievementRowsHtml("all", true).match(/aria-haspopup="dialog"/g) ?? []).length, 4);
        // A pre-upgrade Silver badge keeps its rank and claims only Gold when the new target is met.
        state.view = "mission";
        state.achievements = ["streak_7"];
        const claims = [];
        claimAchievementXp = ({ id }) => claims.push(id);
        checkBadge("streak", 20);
        checkBadge("streak", 21);
        checkBadge("streak", 22);
        assert.deepEqual(claims, ["streak_gold"]);
        const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "streak");
        assert.equal(badgeRank(badge), 2);
        const streakRow = achievementRowsHtml("unlocked");
        assert.equal((streakRow.match(/data-earned="true"/g) ?? []).length, 3);
    """)


def test_landscape_visualizer_follows_authored_beats_and_all_new_types_dispatch():
    from course_lib.course_export import build_course_bundle

    run_browser_js(r"""
        const unit = bundle.districts[0];
        const step = unit.steps.find(({ id }) => id === "m0_viz_landscape");
        const beats = flattenLessonBeats(unit, { step_ids: [step.id] });
        // The algorithm names are defined before the comparison opens.
        const playground = beats.findIndex((beat) => beat.kind === "viz");
        assert.ok(playground > 0);
        assert.equal(beats[playground].followsIntro, true);
        assert.match(beats.slice(0, playground).map((beat) => beat.md || "").join(" "), /Proximal Policy Optimization/);
        assert.ok(beats.length >= step.beats.length + 1);
        const check = beats.find((beat) => beat.kind === "beat_check");
        assert.equal(check.check.correct, 0);
        assert.equal(lessonPageStart(beats, beats.indexOf(check)), beats.indexOf(check));
        assert.ok(beats.slice(0, -1).every((beat) => !beat.isLastOfStep));
        assert.equal(beats.at(-1).isLastOfStep, true);
        // No page carries more than two prose paragraphs.
        for (const beat of beats.filter((b) => b.kind === "beat_md")) {
          const prose = beat.md.split(/\n\s*\n/).filter((b) => !/^(\$\$|```|[-*] |\d+\. |\|)/.test(b.trim()));
          assert.ok(prose.length <= 2, beat.md);
        }
        const calls = [], mount = {};
        mountAgentLoop = (node) => calls.push(["loop", node]);
        mountExploreExploit = (node) => calls.push(["bandit", node]);
        mountRlLandscape = (node) => calls.push(["landscape", node]);
        for (const type of ["agent_loop", "explore_exploit", "rl_landscape"]) mountViz(type, mount);
        assert.equal(calls.map(([name]) => name).join(","), "loop,bandit,landscape");
        assert.ok(calls.every(([, node]) => node === mount));
    """, bundle=build_course_bundle(include_labs=False))


def test_course_loader_escapes_titles_and_skips_instant_fetches():
    run_browser_js(r"""
        const mount = { replaceChildren() {} };
        document.body = { classList: { remove() {} } };
        document.getElementById = () => mount;
        const instant = beginCourseLoad("This should never render");
        await instant.finish();
        assert.equal(mount.innerHTML, undefined);
        renderCourseLoader("<img src=x onerror=alert(1)>");
        assert.match(mount.innerHTML, /Preparing your lessons/);
        assert.match(mount.innerHTML, /loader-kubo/);
        assert.match(mount.innerHTML, /&lt;img/);
        assert.doesNotMatch(mount.innerHTML, /<img/);
    """)


def test_lesson_confetti_respects_motion_preference_and_cleans_up():
    run_browser_js(r"""
        const pieces = [];
        document.getElementById = (id) => id === "fx-layer" ? { append: (piece) => pieces.push(piece) } : null;
        document.createElement = () => ({
          style: {}, animate() { return this.animation = {}; },
          remove() { this.removed = true; },
        });
        const origin = {
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
          animate() {},
        };
        window.matchMedia = () => ({ matches: true });
        spawnConfetti(origin);
        assert.equal(pieces.length, 0);
        window.matchMedia = () => ({ matches: false });
        spawnConfetti(origin);
        assert.equal(pieces.length, 28);
        pieces.forEach((piece) => piece.animation.onfinish());
        assert.ok(pieces.every((piece) => piece.removed));
    """)


def test_code_feedback_places_line_jump_in_the_first_failure():
    run_browser_js(r"""
        const checks = [
          { name: "Loads", passed: true },
          { name: "Shape", passed: false, detail: "<shape mismatch>" },
          { name: "Mask", passed: false },
        ];
        const stderr = 'File "solution.py", line 7\nValueError';
        const html = codeResultsHtml({ checks, stderr });
        assert.match(html, /code-summary-bar has-fail/);
        assert.match(html, /<li class="[^"]*first-failure[^"]*">[^]*?&lt;shape mismatch&gt;[^]*?Go to line <kbd>7<\/kbd>[^]*?<\/li>/);
        assert.equal((html.match(/data-code-line/g) ?? []).length, 1);
        assert.match(codeResultsHtml({ checks: checks.slice(0, 1) }), /all-passed[^]*?All 1 check passed!/);

        // Passing setup rows are hidden; unrun tests are neutral, not failures.
        const ran = codeResultsHtml({ checks: [
          { name: "Code compiles", passed: true }, { name: "Solution loads", passed: true },
          { name: "Shape", passed: false, detail: "NotImplementedError" },
          { name: "Resets", passed: false, detail: "Not run (an earlier check failed)" },
        ] });
        assert.doesNotMatch(ran, /Code compiles|Solution loads/);
        assert.match(ran, /0 of 2 checks passed, 1 not run/);
        assert.match(ran, /is-not-run[^]*?Resets[^]*?Not run: an earlier check failed/);
        assert.equal((ran.match(/check-icon fail/g) ?? []).length, 1);

        // A failed setup is one actionable card and every test reads "not run".
        const broken = codeResultsHtml({ checks: [
          { name: "Code compiles", passed: false, detail: "line 4: invalid syntax" },
        ] });
        assert.match(broken, /code-setup-failure[^]*?doesn't compile yet[^]*?line 4: invalid syntax[^]*?Go to line <kbd>4<\/kbd>/);
        assert.match(broken, /code-summary-bar not-run[^]*?Tests not run/);
        const offline = codeResultsHtml({ checks: [{ name: "Run could not finish", passed: false, detail: "Requires local PyTorch runner: uv run rl-studio" }] });
        assert.match(offline, /checks couldn't run[^]*?data-code-action="runner"/);
    """)


def test_lab_verdicts_and_sparklines_use_semantic_markup():
    run_browser_js(r"""
        const verdict = labVerdict({ lab_type: "gridworld", err_td: [0.1], err_mc: [0.3] });
        assert.match(verdict, /tone-success[^]*?TD\(0\) ended with less error/);
        assert.match(verdict, /TD\(0\) final RMSE<\/dt><dd class="is-winning">0.100/);
        assert.match(labVerdict({ lab_type: "gridworld", err_td: [0.3], err_mc: [0.3] }), /tone-info/);
        const chart = sparklineHtml([{ label: "TD(0)", data: [0.1, 0.2], color: "var(--go)" }], "Error");
        assert.match(chart, /sparkline-draw/);
        assert.match(chart, /class="sparkline-value"[^>]*>0\.20</);
        assert.match(chart, /Training progress/);
        assert.doesNotMatch(chart, /style=/);
    """)


def test_micro_check_advertises_numeric_shortcuts_only():
    run_browser_js(r"""
        const html = microCheckHtml({ question: "Choose", options: ["Roll", "Buy", "End"] }, 0);
        assert.deepEqual([...html.matchAll(/aria-keyshortcuts="([^"]+)"/g)].map((match) => match[1]), ["1", "2", "3"]);
    """)

def test_kubo_rig_preserves_layers_across_moods():
    run_browser_js(r"""
        for (const mood of ["idle", "thinking", "happy", "proud", "oops"]) {
            const kubo = mascotHtml(mood, 42, null, false, "", "none", "cube");
            for (const layer of ["body-group", "shadow", "face-group", "eyes", "pupils", "lids", "brows", "mouth", "cheeks"]) {
                assert.ok(kubo.includes('class="kubo-' + layer + '"'), mood + ": " + layer);
            }
        }
        assert.notEqual(mascotHtml("oops"), mascotHtml("happy"));
    """)


def test_view_transition_sync_fallback_and_cleanup():
    run_browser_js(r"""
        const { withViewTransition } = window.Delight;
        let updates = 0;
        const update = () => ++updates;
        assert.equal(withViewTransition(update), 1);
        let reduced = true;
        window.matchMedia = () => ({ matches: reduced });
        document.documentElement.dataset = {};
        let finish;
        document.startViewTransition = (callback) => {
            assert.equal(document.documentElement.dataset.vt, "enter-lesson");
            callback();
            return { finished: new Promise((_, reject) => { finish = reject; }) };
        };
        assert.equal(withViewTransition(update, "enter-lesson"), 2);
        assert.equal(document.documentElement.dataset.vt, undefined);
        reduced = false;
        withViewTransition(update, "enter-lesson");
        assert.equal(updates, 3);
        assert.equal(document.documentElement.dataset.vt, "enter-lesson");
        finish(new Error("skipped"));
        await Promise.resolve();
        assert.equal(document.documentElement.dataset.vt, undefined);
    """)


def test_delight_honors_sound_and_motion_preferences():
    run_browser_js(r"""
        const delight = window.Delight;
        let audioStarts = 0;
        window.AudioContext = function () { audioStarts++; throw new Error("blocked"); };
        assert.equal(await delight.playComboChime(3), false);
        assert.equal(audioStarts, 0);
        delight.setSoundEnabled(() => true);
        assert.equal(await delight.playCompleteFanfare(), false);
        assert.equal(audioStarts, 1);

        const vibrations = [];
        window.navigator = { vibrate: (value) => vibrations.push(JSON.stringify(value)) };
        delight.triggerHaptic("correct");
        delight.triggerHaptic("unknown");
        window.matchMedia = () => ({ matches: true });
        delight.triggerHaptic("wrong");
        assert.equal(JSON.stringify(vibrations), '["[12,24,16]"]');
    """)


def test_combo_chime_uses_pentatonic_notes_and_clamps_to_last_rung():
    run_browser_js(r"""
        const notes = [];
        const envelope = {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
        window.AudioContext = class {
          state = "running";
          currentTime = 1;
          createGain() { return envelope; }
          createOscillator() {
            return {
              frequency: {},
              connect() {},
              start() { if (this.type === "sine") notes.push(this.frequency.value); },
              stop() {},
            };
          }
        };
        window.Delight.setSoundEnabled(() => true);
        for (const combo of [1, 2, 3, 4, 5, 6, 7, 8, 20]) {
          assert.equal(await window.Delight.playComboChime(combo), true);
        }
        assert.deepEqual(notes, [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1318.51]);
    """)


def test_runner_requests_carry_the_stored_studio_pair_code():
    # A1: the Pages origin is shared by every repo under that account, so the studio only trusts
    # cross-origin mutations that prove the learner paired this install once.
    assert 'prefGet("studio_pair_code")' in APP
    assert 'request("/api/pairing")' in APP and 'id="pair-save"' in APP and 'id="pair-copy"' in APP
    assert '"X-Studio-Token"' in APP
    run_browser_js(r"""
        const seen = [];
        fetch = (url, opts) => {
          seen.push([String(url), opts?.headers || {}]);
          return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
        };
        localStorage.setItem("course_studio_studio_pair_code", "pair-token-abc123");
        assert.equal(studioPairCode(), "pair-token-abc123");
        await request("http://127.0.0.1:8787/api/run_code", { step_id: "m0_s6", challenge_id: "m0_returns", code: "x=1" });
        assert.equal(seen.at(-1)[1]["X-Studio-Token"], "pair-token-abc123", "runner calls prove the pairing");
        await request("/api/skip_step", { step_id: "m0_s6" });
        assert.equal(seen.at(-1)[1]["X-Studio-Token"], undefined, "same-origin studio calls never pair");
        localStorage.removeItem("course_studio_studio_pair_code");
        await request("http://127.0.0.1:8787/api/run_code", { step_id: "m0_s6", challenge_id: "m0_returns", code: "x=1" });
        assert.equal(seen.at(-1)[1]["X-Studio-Token"], undefined, "without a stored code no header is sent");
    """)


def test_pages_build_publishes_delight_without_private_files(tmp_path, monkeypatch):
    from scripts import build_gh_pages

    monkeypatch.setattr(build_gh_pages, "ROOT", tmp_path)
    output = tmp_path / "dist_pages"
    monkeypatch.setattr(build_gh_pages, "OUTPUT", output)
    monkeypatch.setenv("SUPABASE_URL", "https://example.test")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "sb_publishable_test")
    (tmp_path / ".env").write_text("SUPABASE_SERVICE_ROLE_KEY=private-test")
    (tmp_path / "curriculum.json").write_text("private curriculum")
    build_gh_pages.build()
    html = (output / "index.html").read_text()
    assert html.index('src="./delight.js"') < html.index('src="./squircle.js"') < html.index('src="./illustrations.js"') < html.index('src="./app.js"')
    assert (output / "squircle.js").read_bytes() == (STATIC / "squircle.js").read_bytes()
    assert (output / "delight.js").read_text() == DELIGHT
    assert (output / "illustrations.js").read_text() == ILLUSTRATIONS
    assert {path.name for path in output.iterdir()} == {
        ".nojekyll", "index.html", "404.html", "app-config.js", "theme-init.js", "style.css", "app.js", "delight.js", "squircle.js", "illustrations.js", "favicon.svg",
        "sfx", "sw.js", "vendor", "python-runner.html", "python-runner.js",
        "privacy.html", "privacy-content.html", "privacy.js", "fonts",
    }
    for asset in ("sw.js", "vendor/codemirror.bundle.mjs", "python-runner.html", "python-runner.js"):
        assert (output / asset).read_bytes() == (STATIC / asset).read_bytes()
    assert {path.name for path in (output / "vendor").iterdir()} == {
        "codemirror.bundle.mjs", "codemirror.LICENSE", "posthog-js.bundle.mjs", "posthog-js.LICENSE", "katex", "supabase-js",
    }
    assert {path.name for path in (output / "vendor/katex").iterdir()} == {"katex.min.css", "katex.min.js", "auto-render.min.js", "LICENSE", "fonts"}
    assert len(list((output / "vendor/katex/fonts").glob("KaTeX_*"))) == 60
    assert (output / "vendor/supabase-js/supabase.js").is_file() and (output / "vendor/supabase-js/LICENSE").is_file()
    assert "private-test" not in html
    assert "<script>" not in html and "window.APP_CONFIG" not in html
    assert '<script src="./app-config.js"></script>' in html
    assert html.index('src="./theme-init.js"') < html.index('src="./app-config.js"') < html.index('src="./app.js"')
    config_js = (output / "app-config.js").read_text()
    assert config_js.startswith("window.APP_CONFIG = {") and "private-test" not in config_js
    assert (output / "theme-init.js").read_bytes() == (STATIC / "theme-init.js").read_bytes()
    not_found = (output / "404.html").read_text()
    assert 'href="/course-studio/"' in not_found
    assert 'src="/course-studio/theme-init.js"' in not_found
    assert 'href="/course-studio/style.css"' in not_found
    assert 'src="/course-studio/favicon.svg"' in not_found
    assert "'unsafe-inline'" not in not_found and "app-config.js" not in not_found


def test_self_hosted_editor_and_strict_csp():
    html = (STATIC / "index.html").read_text()
    for path in (STATIC / "app.js", STATIC / "vendor" / "codemirror.bundle.mjs"):
        assert "esm.sh" not in path.read_text()
    assert 'import(ASSET_BASE + "/vendor/codemirror.bundle.mjs")' in APP
    policy = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)
    assert policy and policy.start() < html.index("<script")
    sources = dict(directive.strip().split(" ", 1) for directive in policy[1].split(";"))
    assert sources["default-src"] == "'self'"
    assert sources["script-src"] == "'self'"
    assert sources["form-action"] == "'self'"
    assert "'unsafe-inline'" not in sources["script-src"]
    # Every script is external, so the strict policy cannot block an inline block.
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", html)
    assert '<script src="/static/theme-init.js"></script>' in html
    assert html.index("theme-init.js") < html.index('rel="stylesheet"')
    sw = (STATIC / "sw.js").read_text()
    assert '"theme-init.js", "app-config.js"' in sw
    assert sources["frame-src"] == "'self' blob: data:"
    assert sources["object-src"] == "'none'"
    assert sources["base-uri"] == "'self'"


def test_login_and_small_window_shell_details():
    html = (STATIC / "index.html").read_text()
    sw = (STATIC / "sw.js").read_text()
    # The gate starts below 900 CSS px and tells zoomed learners how to zoom back out.
    assert '@media (max-width: 899px)' in CSS
    assert "hold Cmd on a Mac or Ctrl on Windows and press the minus key" in html
    # A page whose CSS never loads shows no pre-app copy: both static screens carry the hidden
    # attribute and only the stylesheet reveals them.
    assert '<section class="lost-page small-window" aria-labelledby="small-window-title" hidden>' in html
    assert '<section class="course-loader startup-loader" hidden>' in html
    assert ".startup-loader[hidden] { display: grid !important; }" in CSS
    assert ".small-window[hidden] { display: flex !important; }" in CSS
    # Offline, the shell is never served without its stylesheet: the cached index and CSS are
    # served together or a self-contained styled page takes over.
    assert 'CACHE_PREFIX + "v12"' in sw
    assert "offlinePage" in sw and "Never serve the shell without its stylesheet" in sw
    # The welcome replaces the feature tour: two steps, no guided-tour button in Settings.
    assert "pref-tour" not in APP and "Show guided tour" not in APP
    # The welcome fills the screen in live's own full-page sheet container, not a floating card.
    assert 'dialog.className = "studio-dialog menu-screen welcome-dialog"' in APP
    assert ".welcome-dialog.menu-screen[open]" in CSS


def test_auth_screen_paints_the_backdrop_and_the_kubo_hero():
    run_browser_js(r"""
        assert.match(authBackdropHtml(), /bd-landscape/);
        assert.match(authBackdropHtml(), /bd-float bd-gem/);
        const ctx = { host: null, modal: false, email: "", kind: "recovery", mode: "sign-in", uid: "auth-p" };
        const html = authViewHtml(ctx, "sign-in");
        assert.match(html, /data-mode="sign-in"/);
        assert.match(html, /has-kubo/, "Kubo peeks over the card's top edge");
        assert.match(html, /placeholder="Your password"/);
        assert.match(authViewHtml({ ...ctx, mode: "sign-up" }, "sign-up"), /placeholder="Create a password"/);
        const update = authViewHtml({ ...ctx, mode: "update-password" }, "update-password");
        assert.match(update, /placeholder="Your new password"/);
        assert.match(update, /placeholder="Repeat your new password"/);
    """)


def test_offline_math_replaces_delimiters_and_uses_text_nodes():
    run_browser_js(r"""
        const makeNode = (tag = "") => ({
          tag, children: [], classList: { add(name) { this[name] = true; } },
          append(child) { this.children.push(child); },
        });
        const source = {
          data: String.raw`before $\varepsilon_t^2$ \( \mathbb{E} \mid \gamma \) \[\theta \le \phi\] $$\lambda$$ after`,
          parentElement: { closest() { return null; } },
          replaceWith(fragment) { this.rendered = fragment; },
        };
        const code = { ...source, data: "$x$", parentElement: { closest() { return true; } } };
        globalThis.NodeFilter = { SHOW_TEXT: 4 };
        document.createTreeWalker = () => {
          const nodes = [source, code];
          return { nextNode() { return this.currentNode = nodes.shift(); } };
        };
        document.createElement = makeNode;
        document.createDocumentFragment = makeNode;
        renderMath({});
        const text = (node) => typeof node === "string" ? node : node.textContent ?? node.children.map(text).join("");
        const math = source.rendered.children.filter((node) => node.tag === "span");
        assert.deepEqual(math.map(text).map((value) => value.trim()), ["εt2", "E | γ", "θ ≤ φ", "λ"]);
        assert.deepEqual(math[0].children.filter((node) => node.tag).map((node) => node.tag), ["sub", "sup"]);
        assert.equal(math[2].classList["math-fallback-display"], true);
        assert.equal(math[3].classList["math-fallback-display"], true);
        assert.equal(code.rendered, undefined);
    """)


def test_progress_fills_keep_their_rounded_leading_edge_and_lesson_focus_ring():
    rule = re.search(r"\.progress-fill, \.xp-bar-fill \{([^}]+)\}", CSS)
    assert rule and "width: clamp(0%, calc(var(--progress, 0) * 100%), 100%);" in rule[1]
    assert "transition: width" in rule[1] and "transform" not in rule[1]
    meter = re.search(r"\.ach-meter-fill \{([^}]+)\}", CSS)
    assert meter and "translateX" in meter[1]
    focus = re.search(r"\.lesson-beat:focus-visible\s*\{([^}]+)\}", CSS)
    assert focus and "outline: none" in focus[1]


def test_lesson_progress_clips_its_fill_so_exit_stays_clickable():
    assert ".lesson-progress { overflow: visible; }" not in CSS
    assert re.search(r"\.lesson-progress \{[^}]*overflow: hidden;", CSS)
    rule = re.search(r"\.progress-fill, \.xp-bar-fill \{([^}]+)\}", CSS)
    assert rule and "pointer-events: none;" in rule[1]


def test_brand_button_keeps_an_accessible_name_when_the_wordmark_hides():
    assert 'id="btn-brand" class="wordmark" aria-label="Delightful, course home"' in APP
    assert APP.count('id="btn-brand" class="wordmark" aria-label="Delightful, Course Home"') == 1
    mobile = CSS[CSS.index("@media (max-width: 760px)"):]
    mobile = mobile[:mobile.index("\n}\n")]
    rule = mobile[mobile.index(".wordmark > span:not(.kubo-wrap)"):]
    assert "display: none" not in rule[:rule.index("}")]
    assert "clip-path: inset(50%)" in rule[:rule.index("}")]
    assert ".wordmark > span:not(.kubo-wrap) { display: none; }" not in CSS


def test_strict_csp_has_no_inline_scripts_and_ships_external_config(tmp_path, monkeypatch):
    html = (STATIC / "index.html").read_text()
    policy = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)[1]
    script_src = dict(directive.strip().split(" ", 1) for directive in policy.split(";"))["script-src"]
    assert "'unsafe-inline'" not in script_src and "https://cdn.jsdelivr.net " not in script_src + " "
    for src in re.findall(r'<script[^>]*\bsrc="(https://[^"]+)"', html):
        assert any(src.startswith(origin) for origin in script_src.split()[1:]), src
    # The init script sets the theme (dark by default; light or system when saved) before first paint.
    init = (STATIC / "theme-init.js").read_text()
    assert 'var DEFAULT_THEME = "dark";' in init and 'root.setAttribute("data-theme", resolved);' in init

    import scripts.build_gh_pages as build_gh_pages

    output = tmp_path / "dist_pages"
    monkeypatch.setattr(build_gh_pages, "ROOT", tmp_path)
    monkeypatch.setattr(build_gh_pages, "OUTPUT", output)
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "sb_publishable_test")
    build_gh_pages.build()
    built = (output / "index.html").read_text()
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", built)
    assert "'unsafe-inline'" not in re.search(r"script-src ([^;]+);", built)[1]
    assert "esm.sh" not in built
    assert (output / "app-config.js").read_text().startswith("window.APP_CONFIG = {")
    assert (output / "theme-init.js").is_file()


def test_single_key_shortcuts_reject_modifiers_and_respect_the_toggle():
    anki = APP[APP.index("// Anki Cards keyboard shortcuts"):]
    anki = anki[:anki.index("\n});\n")]
    assert "if (e.ctrlKey || e.metaKey || e.altKey) return;" in anki
    assert "!drillShortcutsOn()" in anki and "singleKeyShortcutBlocked(e)" in anki
    lesson = APP[APP.index('const optionIndex = ["1", "2", "3", "4"]') - 400:APP.index('const optionIndex = ["1", "2", "3", "4"]')]
    assert "if (event.ctrlKey || event.metaKey || event.altKey) return;" in lesson
    assert 'id="btn-anki-shortcuts"' in APP and 'aria-pressed="${on}"' in APP
    run_browser_js(r"""
        state.modalOpen = false;
        state.timer.popoverOpen = false;
        for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
          assert.ok(singleKeyShortcutBlocked({ key: "2", code: "Digit2", [mod]: true }));
        }
        assert.ok(singleKeyShortcutBlocked({ key: "2", repeat: true }));
        state.modalOpen = true;
        assert.ok(singleKeyShortcutBlocked({ key: "2" }));
        state.modalOpen = false;
        document.querySelector = () => null;
        const field = { closest: (selector) => selector.includes("textarea") ? {} : null };
        assert.ok(singleKeyShortcutBlocked({ key: "2", target: field }));
        assert.ok(!singleKeyShortcutBlocked({ key: "2", target: { closest: () => null } }));
        assert.equal(drillShortcutsOn(), true);
        prefSet("anki_shortcuts", "off");
        assert.equal(drillShortcutsOn(), false);
        assert.ok(!drillRevealButtonHtml().includes("aria-keyshortcuts"));
    """)


def test_m6_and_m8_visualizers_behave_accurately():
    run_browser_js(r"""
        const makeEl = () => {
          const listeners = {};
          return {
            dataset: {}, append() {}, querySelector() { return null; },
            style: { setProperty() {} },
            classList: { toggle() {}, add() {}, remove() {} },
            setAttribute(k, v) { this[k] = v; },
            querySelectorAll: () => [],
            addEventListener(k, fn) { listeners[k] = fn; },
          };
        };
        document.createElement = makeEl;
        const mountWith = () => {
          const map = new Map();
          const get = (sel) => {
            if (!map.has(sel)) map.set(sel, makeEl());
            return map.get(sel);
          };
          const container = {
            innerHTML: "",
            classList: { toggle() {}, add() {}, remove() {} },
            querySelector: get,
            querySelectorAll: (sel) => sel === "input" ? [] : [],
          };
          return { container, get, map };
        };

        // 1. DP Iteration: Sweep V then Improve pi, plus Value Iteration
        {
          const dp = mountWith();
          const evalBtn = dp.get("[data-dp-eval]"), impBtn = dp.get("[data-dp-improve]"), viBtn = dp.get("[data-dp-vi]");
          const modeBtns = [{ dataset: { dpMode: "pi" }, setAttribute() {} }, { dataset: { dpMode: "vi" }, setAttribute() {} }];
          dp.container.querySelectorAll = (sel) => sel === "[data-dp-mode]" ? modeBtns : [];
          updateVizChart = () => {};
          mountDpIteration(dp.container);
          assert.ok(dp.get(".viz-insight").textContent.includes("trap"));
          evalBtn.onclick();
          assert.ok(dp.get("[data-dp-stats]").textContent.includes("Sweeps: 1"));
          impBtn.onclick();
          assert.ok(dp.get("[data-dp-stats]").textContent.includes("Flips: 1"));
          modeBtns[1].onclick();
          assert.ok(dp.get("[data-dp-stats]").textContent.includes("Sweeps: 0"));
          viBtn.onclick();
          assert.ok(dp.get("[data-dp-stats]").textContent.includes("Sweeps: 1"));
        }

        // 2. Cliff Walking: epsilon=0 gives identical return, epsilon=0.10 frozen greedy yields -13.0 vs -11.0
        {
          const cw = mountWith();
          const slider = cw.get(vizIdSelector("cliff-eps"));
          const freezeChk = cw.get("[data-cliff-freeze]");
          slider.type = "range";
          slider.value = "0";
          cw.container.querySelectorAll = (sel) => sel === "input" ? [slider] : [];
          readRange = (_, id) => Number(cw.get(vizIdSelector(id)).value);
          let lastSvg = "";
          updateVizChart = (_, markup) => { lastSvg = markup; };
          mountSarsaVsQ(cw.container);
          assert.ok(cw.get("[data-cliff-pills]").textContent.includes("SARSA ret: -11.0 | Q ret: -11.0"));
          slider.value = "0.1";
          slider.oninput();
          const pills = cw.get("[data-cliff-pills]").textContent;
          const m = /SARSA ret: ([\-\d.]+) \| Q ret: ([\-\d.]+)/.exec(pills);
          assert.ok(m && Number(m[1]) > Number(m[2]), pills);
          freezeChk.checked = true;
          freezeChk.onchange();
          assert.equal(cw.get("[data-cliff-pills]").textContent, "SARSA ret: -13.0 | Q ret: -11.0");
          assert.ok(lastSvg.includes("polyline"));
        }

        // 3. Self-Play Simplex: latest-only drops worst matchup while pool + anchors lifts it
        {
          const sp = mountWith();
          const poolChk = sp.get("[data-sp-pool]"), ancChk = sp.get("[data-sp-anchor]");
          const stepBtn = sp.get("[data-sp-step]"), rstBtn = sp.get("[data-sp-reset]");
          poolChk.checked = false; ancChk.checked = false;
          updateVizChart = () => {};
          mountSelfPlayPool(sp.container);
          stepBtn.onclick();
          stepBtn.onclick();
          const latestWorst = Number(/Worst matchup: (\d+)%/.exec(sp.get("[data-sp-pills]").textContent)[1]);
          assert.ok(sp.get("[data-sp-pills]").textContent.includes("Self-play win: 50%"));
          rstBtn.onclick();
          poolChk.checked = true; poolChk.onchange();
          ancChk.checked = true; ancChk.onchange();
          for (let i = 0; i < 6; i++) stepBtn.onclick();
          const poolWorst = Number(/Worst matchup: (\d+)%/.exec(sp.get("[data-sp-pills]").textContent)[1]);
          assert.ok(poolWorst > latestWorst, `Expected poolWorst (${poolWorst}) > latestWorst (${latestWorst})`);
        }
    """)


# ---------------------------------------------------------------------------
# Social, boosters, streak ice and the expanded Kubo wardrobe
# ---------------------------------------------------------------------------

CLOUD_SETUP = r"""
    state.sbUser = { id: "student" };
    state.sbProfile = { username: "me", display_name: "Me" };
    state.course = { id: "course-1", invite_code: "TEST4X", title: "Reinforcement Learning & PPO", content: {
      districts: [
        { id: "M4", chapter: "PPO Deep Dive", steps: [{ id: "bet", kind: "bet" }, { id: "quiz", kind: "mcq", correct_index: 0 }] },
        { id: "M6", chapter: "Classical RL", steps: [{ id: "c1", kind: "bet" }] },
      ],
      cards: [],
    } };
    state.progress = { xp: 0, streak_days: 0, combo: 0, completed_events: [], srs_state: {} };
    state.data = cloudState(state.progress);
    state.progressVersion = "v1";
    const profileWrites = [];
    const rpcCalls = [];
    let rpcHandler = async () => null;
    state.sbClient = {
      rpc: async (name, args) => {
        rpcCalls.push([name, args]);
        try { return { data: await rpcHandler(name, args), error: null }; }
        catch (error) { return { data: null, error }; }
      },
      from(table) {
        if (table === "profiles") return { update: (payload) => { profileWrites.push(payload); return { eq: async () => ({}) }; } };
        const builder = { eq() { return builder; }, select() { return builder; }, maybeSingle: async () => ({ data: { updated_at: "v2" } }) };
        return { update: () => builder, upsert: () => builder };
      },
    };
    const toasts = [];
    toast = (message) => toasts.push(message);
"""


def test_invite_and_friend_links_are_parsed_persisted_and_cleaned_from_the_url():
    run_browser_js(r"""
        window.location = new URL("https://example.test/course-studio/?invite=test4x&friend=@Antoni&code=pkce#frag");
        const links = capturePendingLinks();
        assert.deepEqual({ invite: links.invite, friend: links.friend }, { invite: "TEST4X", friend: "antoni" });
        const stored = JSON.parse(localStorage.getItem("dl_pending_links"));
        assert.equal(stored.invite, "TEST4X");
        assert.equal(stored.friend, "antoni");
        assert.ok(stored.savedAt > 0);
        // Only invite parameters leave the address bar; the auth callback code stays for Supabase.
        assert.equal(redirects.at(-1), "https://example.test/course-studio/?code=pkce#frag");

        // Aliases, and invalid values are ignored without clobbering a valid stored half.
        assert.deepEqual(parsePendingLinkParams("?course=K7M9P2&add_friend=lena_99"), { invite: "K7M9P2", friend: "lena_99", friendToken: "" });
        const token = "0123456789abcdef0123456789abcdef";
        assert.equal(parsePendingLinkParams("?friend=lena&ft=" + token).friendToken, token);
        assert.equal(parsePendingLinkParams("?friend=lena&ft=not-a-token").friendToken, "");
        assert.equal(parsePendingLinkParams("?invite=K7M9P2&ft=" + token).friendToken, "", "a token without a friend means nothing");
        assert.equal(parsePendingLinkParams("?invite=O0O0O0&friend=x"), null);
        assert.equal(parsePendingLinkParams("?invite=abc"), null);
        window.location = new URL("https://example.test/course-studio/?invite=BAD!&friend=sofia");
        capturePendingLinks();
        assert.deepEqual(readPendingLinks().invite, "TEST4X");
        assert.deepEqual(readPendingLinks().friend, "sofia");

        // Share URLs are built from origin and path only.
        assert.equal(shareLinkUrl({ invite: "TEST4X", friend: "me" }), "https://example.test/course-studio/?invite=TEST4X&friend=me");
        assert.equal(shareLinkUrl({ friend: "me" }), "https://example.test/course-studio/?friend=me");
        assert.equal(shareLinkUrl({ invite: "TEST4X" }), "https://example.test/course-studio/?invite=TEST4X");
        assert.equal(shareLinkUrl({ friend: "me", token: "ab".repeat(16) }), "https://example.test/course-studio/?friend=me&ft=" + "ab".repeat(16));
        assert.equal(shareLinkUrl({ invite: "TEST4X", token: "ab".repeat(16) }), "https://example.test/course-studio/?invite=TEST4X");

        // Email redirects carry the invite only where the allow-list has a wildcard entry.
        assert.equal(authEmailRedirectUrl(), "https://example.test/course-studio/");
        window.location = new URL("https://resteqs.github.io/course-studio/");
        assert.equal(authEmailRedirectUrl(), "https://resteqs.github.io/course-studio/?invite=TEST4X&friend=sofia");
        assert.equal(authRedirectUrl(), "https://resteqs.github.io/course-studio/");

        // Expired entries are dropped.
        localStorage.setItem("dl_pending_links", JSON.stringify({ invite: "TEST4X", savedAt: Date.now() - 30 * 86400000 }));
        state.pendingLinks = null;
        assert.equal(readPendingLinks(), null);
        assert.equal(localStorage.getItem("dl_pending_links"), null);
    """)


def test_auth_card_shows_the_invite_banner_and_defaults_to_sign_up():
    run_browser_js(r"""
        const copy = (links) => inviteBannerText(links);
        assert.equal(copy({ invite: "TEST4X", friend: "antoni" }),
          "@antoni invited you to join course TEST4X and connect as friends. Sign in or create a free account to accept.");
        assert.equal(copy({ invite: "TEST4X", friend: "" }),
          "You have an invite to course TEST4X. Sign in or create a free account to join automatically.");
        assert.equal(copy({ invite: "", friend: "antoni" }),
          "@antoni sent you a friend link. Sign in or create a free account to connect.");

        savePendingLinks({ invite: "TEST4X", friend: "antoni" });
        const ctx = { modal: false, uid: "auth-p", email: "" };
        const html = authViewHtml(ctx, "sign-up");
        assert.match(html, /class="invite-banner" role="note"/);
        assert.match(html, /@antoni invited you to join course TEST4X/);
        assert.match(html, /mood-happy/);
        assert.doesNotMatch(authViewHtml({ ...ctx, modal: true }, "sign-in"), /invite-banner/);
        assert.doesNotMatch(authViewHtml(ctx, "reset"), /invite-banner/);

        let mounted;
        const root = { innerHTML: "", querySelector: () => ({}) };
        document.getElementById = (id) => id === "app-root" ? root : { innerHTML: "", replaceChildren() {}, querySelector: () => ({ onclick: null }) };
        document.body = { classList: { remove() {} } };
        globalThis.matchMedia = () => ({ matches: false });
        mountAuth = (_, options) => { mounted = options; };
        state.sbClient = {};
        renderAuth();
        assert.equal(mounted.mode, "sign-up");
        clearPendingLinks();
        renderAuth();
        assert.equal(mounted.mode, "sign-in");
    """)


def test_pending_links_ask_before_befriending_then_join_and_clear():
    run_browser_js(CLOUD_SETUP + r"""
        const unlocked = [];
        unlockAchievement = (id) => unlocked.push(id);
        const cards = [];
        notify = (item) => cards.push(item);
        loadCloudProfileAndFriends = async () => { state.friends = [{ id: "u-antoni" }]; };
        const prompts = [];
        let consent = true;
        confirmFriendLink = async (name, hasToken) => { prompts.push([name, hasToken]); return consent; };
        let opened = null;
        openCourse = async (course) => { opened = course; state.course = course; };
        const course = { id: "course-2", title: "Reinforcement Learning & PPO" };
        rpcHandler = async (name, args) => {
          if (name === "find_user_by_username") return { id: "u-" + args.p_username, username: args.p_username };
          if (name === "send_friend_request") return { status: "friends", username: "antoni", already_friends: false };
          if (name === "join_course_by_code") return { id: "course-2" };
          if (name === "list_my_courses") return [course];
        };
        state.course = null;
        state.view = "courses";
        savePendingLinks({ invite: "TEST4X", friend: "antoni" });
        const outcome = await processPendingInviteLinks();
        assert.deepEqual(prompts, [["antoni", false]]);
        assert.deepEqual(rpcCalls.find(([n]) => n === "send_friend_request"), ["send_friend_request", { p_username: "antoni" }]);
        assert.equal(rpcCalls.find(([n]) => n === "find_user_by_username"), undefined);
        assert.deepEqual(rpcCalls.find(([n]) => n === "join_course_by_code"), ["join_course_by_code", { p_code: "TEST4X" }]);
        assert.equal(opened, course);
        assert.equal(outcome.courseId, "course-2");
        assert.ok(toasts.includes("You and @antoni are now friends!"));
        assert.ok(toasts.includes("Joined Reinforcement Learning & PPO!"));
        assert.ok(unlocked.includes("social_butterfly"));
        assert.equal(localStorage.getItem("dl_pending_links"), null);
        assert.equal(prefGet("active_course_student"), "course-2");

        // Nothing pending: no network, no loop.
        rpcCalls.length = 0;
        await processPendingInviteLinks();
        assert.equal(rpcCalls.length, 0);

        // Already friends, and an existing membership, open smoothly.
        rpcHandler = async (name, args) => name === "find_user_by_username" ? { id: "u", username: args.p_username } : name === "send_friend_request" ? { status: "friends", already_friends: true } : name === "join_course_by_code" ? { id: "course-2" } : [course];
        savePendingLinks({ friend: "antoni" });
        await processPendingInviteLinks();
        assert.equal(toasts.at(-1), "You and @antoni are already friends.");

        // A link with the sender's token passes it on; without consent it is only a request.
        rpcCalls.length = 0;
        unlocked.length = 0;
        rpcHandler = async (name) => name === "accept_friend_link" ? { status: "friends", already_friends: false } : null;
        savePendingLinks({ friend: "lena", friendToken: "ab".repeat(16) });
        await processPendingInviteLinks();
        assert.deepEqual(prompts.at(-1), ["lena", true]);
        assert.deepEqual(rpcCalls[0], ["accept_friend_link", { p_username: "lena", p_token: "ab".repeat(16) }]);
        assert.equal(toasts.at(-1), "You and @lena are now friends!");

        // Without a tap on Accept nothing reaches the server, and the link is gone.
        rpcCalls.length = 0;
        unlocked.length = 0;
        consent = false;
        savePendingLinks({ friend: "lena", friendToken: "ab".repeat(16) });
        await processPendingInviteLinks();
        assert.equal(rpcCalls.length, 0);
        assert.equal(toasts.at(-1), "Friend link from @lena dismissed.");
        assert.deepEqual(unlocked, []);
        assert.equal(readPendingLinks(), null);
        consent = true;

        // Self links never hit the network or ask.
        rpcCalls.length = 0;
        prompts.length = 0;
        savePendingLinks({ friend: "me" });
        await processPendingInviteLinks();
        assert.equal(rpcCalls.length, 0);
        assert.equal(toasts.at(-1), "That's your own friend link.");
        assert.deepEqual(prompts, []);

        // Unknown users and invalid codes report, clear, and never throw.
        rpcHandler = async (name) => {
          if (name === "send_friend_request") throw { code: "P0002", message: "User not found" };
          throw { code: "22023", message: "Invalid invite code" };
        };
        savePendingLinks({ invite: "ZZZZZZ", friend: "ghost" });
        await processPendingInviteLinks();
        assert.ok(toasts.includes("We couldn't find @ghost."));
        assert.match(toasts.at(-1), /Invite code ZZZZZZ isn't valid anymore/);
        assert.equal(readPendingLinks(), null);

        // Signed-out sessions keep the links for after auth; offline studios drop them politely.
        state.sbUser = null;
        savePendingLinks({ friend: "antoni" });
        await processPendingInviteLinks();
        assert.equal(readPendingLinks().friend, "antoni");
        state.sbClient = null;
        await processPendingInviteLinks();
        assert.equal(readPendingLinks(), null);
        assert.match(toasts.at(-1), /Local Studio/);
    """)


def test_league_is_friends_only_and_weekly_through_the_rpc():
    run_browser_js(CLOUD_SETUP + r"""
        rpcHandler = async (name, args) => {
          assert.equal(name, "get_course_leaderboard");
          assert.equal(args.p_course_id, "course-1");
          const rows = [
            { id: "a", username: "ana", display_name: "Ana", xp: 900, weekly_xp: 40, streak_days: 9, streak_on_ice: true, is_friend: true },
            { id: "b", username: "ben", display_name: "Ben", xp: 100, weekly_xp: 300, streak_days: 2, is_friend: false },
            { id: "student", username: "me", display_name: "Me", xp: 0, weekly_xp: 0, is_me: true },
          ];
          return rows; // even if the server returned a stranger, the client keeps friends only
        };
        const bound = [];
        const body = { innerHTML: "", isConnected: true, setAttribute() {}, removeAttribute() {}, querySelectorAll: (sel) => { bound.push(sel); return []; } };
        await paintLeagueBoard(body);
        assert.deepEqual(rpcCalls.at(-1), ["get_course_leaderboard", { p_course_id: "course-1", p_scope: "friends", p_timeframe: "weekly" }]);
        const order = () => [...body.innerHTML.matchAll(/class="lb-name">([A-Za-z]+)/g)].map((m) => m[1]);
        assert.deepEqual(order(), ["Ana", "Me"]);
        assert.doesNotMatch(body.innerHTML, /Ben/);
        assert.match(body.innerHTML, /class="you-pill">You/);
        assert.match(body.innerHTML, /lb-streak iced/);
        assert.match(body.innerHTML, /You're <strong>#2<\/strong> of 2 this week/);
        // Friends open their profile; your own row is not a button.
        assert.match(body.innerHTML, /<button class="lb-row-body" type="button" data-friend-profile="a"/);
        assert.doesNotMatch(body.innerHTML, /data-friend-profile="student"/);
        assert.deepEqual(state.leaderboard.entries.map((e) => e.id), ["a", "student"]);
        // Profiles only open for accepted friends, never for strangers the server might return.
        assert.equal(socialPerson("a").username, "ana");
        assert.equal(socialPerson("b"), null);
        assert.equal(socialPerson("student"), null);
    """)


def test_weekly_reset_counts_down_to_monday_utc():
    run_browser_js(r"""
        assert.equal(weeklyResetLabel(new Date("2026-11-28T20:00:00Z")), "1d 4h");
        assert.equal(weeklyResetLabel(new Date("2026-11-29T23:30:00Z")), "30m");
        assert.equal(weeklyResetLabel(new Date("2026-11-30T00:00:00Z")), "7d 0h");
    """)


def test_social_tabs_are_separate_destinations():
    assert 'tab("league", "trophy", "League")' in APP
    assert 'tab("friends", "users", "Friends"' in APP
    assert 'else if (state.view === "league") renderLeaguePage();' in APP
    assert 'else if (state.view === "friends") renderFriendsPage();' in APP
    # The home rail's "Add a friend" opens the dialog, not the league.
    assert 'button.onclick = () => { playSound("tap"); openAddFriendModal(button); };' in APP
    assert "openLeaderboardModal" not in APP


def test_xp_booster_doubles_cloud_xp_and_the_countdown_tears_down():
    run_browser_js(CLOUD_SETUP + r"""
        unlockAchievement = () => {};
        // This test is about the booster countdown, not quests: today's tiers read as already
        // paid, so no quest boost can join the queue behind the token's 2x.
        const qDay = questDay();
        state.progress.meta = { ...state.progress.meta,
          quest_tiers_won: [qDay + ":bronze", qDay + ":silver", qDay + ":gold"] };
        const cards = [];
        notify = (item) => cards.push(item);
        assert.equal(state.data.gamification.xp_boost_tokens, 1);
        assert.equal(state.data.gamification.gems, 20);
        updateCloudProgress("/api/booster/activate", {});
        const g = state.data.gamification;
        assert.equal(g.xp_boost_tokens, 0);
        assert.equal(g.xp_boost_mult, 2);
        assert.ok(boostRemaining(g) > 14 * 60 && boostRemaining(g) <= 15 * 60);
        assert.throws(() => updateCloudProgress("/api/booster/activate", {}), /already active/);

        const bet = updateCloudProgress("/api/complete_step", { step_id: "bet" });
        assert.equal(bet.xp.gained, 20);
        assert.equal(bet.xp.boosted, true);
        assert.equal(state.data.gamification.weekly_xp, 20);
        assert.equal(state.data.gamification.daily_xp, 20);
        assert.equal(state.data.gamification.gems, 21);
        assert.equal(xpGainLabel(bet.xp), "+20 XP (2× Boost)");
        const quiz = updateCloudProgress("/api/quiz", { step_id: "quiz", choice: 0 });
        assert.equal(quiz.xp.gained, 40);
        // The daily goal pays gems. Finishing the unit earns the boost.
        assert.equal(quiz.xp.daily_goal_reached, true);
        assert.equal(quiz.xp.unit_token, true);
        assert.equal(state.data.gamification.xp_boost_tokens, 0);
        assert.ok(boostRemaining() > 900);
        assert.equal(state.data.gamification.gems, 32);
        await progressQueue;
        const synced = profileWrites.at(-1);
        for (const field of ["xp", "gems", "xp_boost_tokens", "xp_boost_mult", "xp_boost_until", "weekly_xp"]) {
          assert.equal(synced[field], undefined, field);
        }
        const claims = rpcCalls.find(([n]) => n === "claim_rewards")[1].p_claims;
        assert.deepEqual(claims.map((c) => c.kind), ["boost", "step", "step"]);

        // Countdown: one interval, every pill updated, cleared at 00:00 without leaking.
        const intervals = [];
        let cleared = 0;
        globalThis.setInterval = (fn, ms) => { intervals.push([fn, ms]); return intervals.length; };
        globalThis.clearInterval = (handle) => { if (handle) cleared++; };
        const pill = { textContent: "" };
        const bodyClasses = new Set();
        document.body = { classList: { toggle: (c, on) => (on ? bodyClasses.add(c) : bodyClasses.delete(c)), remove: (c) => bodyClasses.delete(c) } };
        document.querySelectorAll = () => [pill];
        renderTopbar = () => {};
        renderMap = () => {};
        // The pill shows the running segment's bottle; a quest payout can outrank the token's 2x.
        const flaskByPct = { 150: "bronze", 200: "silver", 300: "gold" };
        assert.match(boostPillHtml(), new RegExp("#go-flask-" + flaskByPct[boostPct(state.data.gamification)] + "-b"));
        assert.match(boostPillHtml(), /data-boost-countdown/);
        syncBoostTicker();
        syncBoostTicker();
        assert.equal(intervals.length, 1);
        assert.equal(intervals[0][1], 1000);
        assert.ok(bodyClasses.has("xp-boosted"));
        intervals[0][0]();
        assert.match(pill.textContent, /^(29|30):\d\d$/);
        const realNow = Date.now;
        Date.now = () => realNow() + 31 * 60000;
        intervals[0][0]();
        assert.equal(pill.textContent, "00:00");
        assert.equal(cleared, 1);
        assert.equal(boostTicker, null);
        assert.ok(!bodyClasses.has("xp-boosted"));
        assert.equal(cards.at(-1).tier, "boost");
        assert.match(cards.at(-1).title, /XP Boost ended\./);
        assert.equal(boostPillHtml(), "");
        assert.equal(boostMultiplier(), 1);
        Date.now = realNow;

        // clearSession tears the ticker down too.
        assert.match(String(clearSession), /stopBoostTicker\(\);/);
    """)
    assert "async function clearSession() {" in APP


def test_streak_on_ice_rescues_a_single_missed_day():
    run_browser_js(CLOUD_SETUP + r"""
        const today = day();
        let w = normalizeWallet({ last_active_date: day(-2), streak_freezes: 1 });
        let progress = { streak_days: 4 };
        const res = applyDailyActivity(w, progress, today);
        assert.equal(res.streak_saved_on_ice, true);
        assert.equal(progress.streak_days, 5);
        assert.equal(w.streak_freezes, 0);
        assert.deepEqual(w.streak_frozen_dates, [day(-1)]);
        assert.equal(w.last_active_date, today);
        assert.deepEqual(applyDailyActivity(w, progress, today), { streak_saved_on_ice: false, freeze_earned: false });
        assert.equal(progress.streak_days, 5);

        // No freeze left, or more missed days than freezes: the streak resets and keeps the stock.
        w = normalizeWallet({ last_active_date: day(-2), streak_freezes: 0 });
        progress = { streak_days: 9 };
        applyDailyActivity(w, progress, today);
        assert.equal(progress.streak_days, 1);
        w = normalizeWallet({ last_active_date: day(-4), streak_freezes: 2 });
        progress = { streak_days: 9 };
        applyDailyActivity(w, progress, today);
        assert.equal(progress.streak_days, 1);
        assert.equal(w.streak_freezes, 2);
        assert.deepEqual(w.streak_frozen_dates, []);

        // Next day extends, and milestones (3, 7, 14, 30) award a freeze up to the cap of 2.
        w = normalizeWallet({ last_active_date: day(-1), streak_freezes: 1 });
        progress = { streak_days: 2 };
        assert.equal(applyDailyActivity(w, progress, today).freeze_earned, true);
        assert.equal(progress.streak_days, 3);
        assert.equal(w.streak_freezes, 2);
        w = normalizeWallet({ last_active_date: day(-1), streak_freezes: 2 });
        progress = { streak_days: 6 };
        applyDailyActivity(w, progress, today);
        assert.equal(w.streak_freezes, 2);

        // Through a real award: the toast fires, ice_saver unlocks, and yesterday reads as ice.
        const unlocked = [];
        unlockAchievement = (id) => unlocked.push(id);
        const cards = [];
        notify = (item) => cards.push(item);
        state.progress = { ...state.progress, streak_days: 4, meta: { last_active_date: day(-2), streak_freezes: 1 } };
        const result = updateCloudProgress("/api/complete_step", { step_id: "bet" });
        assert.equal(result.xp.streak_saved_on_ice, true);
        noteXpRewards(result.xp);
        const rescue = cards.find((c) => c.key === "streak-ice");
        assert.ok(rescue, "the rescue earns the milestone card");
        assert.equal(rescue.tier, "milestone");
        assert.equal(rescue.title, "A Streak Freeze protected your streak.");
        assert.equal(rescue.detail, "It was saved while you were away.");
        assert.deepEqual(unlocked, ["ice_saver"]);
        const g = state.data.gamification;
        assert.equal(g.streak_on_ice, true);
        assert.equal(g.streak_days, 5);
        const week = streakWeek(g, today);
        assert.equal(week.find((d) => d.date === day(-1))?.status ?? "iced", "iced");
        assert.equal(week.find((d) => d.isToday).status, "done");
        assert.match(streakButtonHtml("btn-streak-top"), /class="streak-btn\s+iced"/);
    """)


def test_multi_day_streak_freeze_rescue_matches_dopamine():
    run_browser_js(CLOUD_SETUP + r"""
        const today = day();
        // Two missed days and two freezes (the cap): both are spent, both days are iced, the streak grows.
        let w = normalizeWallet({ last_active_date: day(-3), streak_freezes: 2 });
        let progress = { streak_days: 9 };
        assert.equal(applyDailyActivity(w, progress, today).streak_saved_on_ice, true);
        assert.equal(progress.streak_days, 10);
        assert.equal(w.streak_freezes, 0);
        assert.deepEqual(w.streak_frozen_dates, [day(-2), day(-1)]);
        assert.equal(w.last_active_date, today);
        const week = streakWeek({ ...w, streak_days: 10 }, today);
        for (const d of week) {
          if (d.date === day(-2) || d.date === day(-1)) assert.equal(d.status, "iced");
          if (d.date === today) assert.equal(d.status, "done");
          if (d.date === day(-3) && d.date >= weekStart(today)) assert.equal(d.status, "done");
        }
        // One freeze can't cover two missed days: the streak breaks and the freeze is kept.
        w = normalizeWallet({ last_active_date: day(-3), streak_freezes: 1 });
        progress = { streak_days: 4 };
        applyDailyActivity(w, progress, today);
        assert.equal(progress.streak_days, 1);
        assert.equal(w.streak_freezes, 1);
        // The month calendar shows a pending freeze day as iced before it is spent. Build yesterday's
        // month: on the 1st, yesterday belongs to the previous month's grid.
        const pending = streakMonthGrid({ last_active_date: day(-2), streak_days: 5, streak_freezes: 1, streak_frozen_dates: [] }, monthKeyOf(day(-1)), today);
        assert.equal(pending.weeks.length >= 5, true);
        assert.equal(pending.weeks.flat().find((c) => c?.date === day(-1)).status, "iced");
    """)


def test_streak_week_and_view_before_the_freeze_fires():
    run_browser_js(CLOUD_SETUP + r"""
        const today = day();
        // Active two days ago with a freeze in stock: that day and its run are done, yesterday is an
        // un-logged gap, and the streak still reads alive (on ice) until today's activity spends the freeze.
        const meta = { last_active_date: day(-2), streak_freezes: 1 };
        const g = walletView(meta, today, 4);
        assert.equal(g.streak_days, 4);
        assert.equal(g.streak_on_ice, true);
        const week = streakWeek(g, today);
        const status = (date) => week.find((d) => d.date === date)?.status;
        if (day(-2) >= weekStart(today)) assert.equal(status(day(-2)), "done");
        if (day(-3) >= weekStart(today)) assert.equal(status(day(-3)), "done");
        if (day(-1) >= weekStart(today)) assert.equal(status(day(-1)), "missed");
        assert.equal(status(today), "today");

        // Older than freezes + 1 days: the streak reads 0, and the past run still shows as history.
        const stale = walletView({ last_active_date: day(-3), streak_freezes: 1 }, today, 6);
        assert.equal(stale.streak_days, 0);
        assert.equal(stale.last_streak_days, 6);
        assert.equal(stale.streak_on_ice, false);
        if (day(-3) >= weekStart(today)) assert.equal(streakWeek(stale, today).find((d) => d.date === day(-3)).status, "done");

        // Through cloudState the topbar button shows the zero, not the stale count.
        state.progress = { ...state.progress, streak_days: 6, meta: { last_active_date: day(-5), streak_freezes: 0 } };
        state.data = cloudState(state.progress);
        assert.equal(state.data.gamification.streak_days, 0);
        assert.match(streakButtonHtml("btn-streak-top"), /aria-label="0-day streak/);
    """)


def test_cloud_xp_combo_bonus_and_fixed_daily_quest_claims_once():
    run_browser_js(CLOUD_SETUP + r"""
        const today = day();
        const w = normalizeWallet({ daily_goal: 150, daily_xp: 105, daily_xp_date: today });
        assert.equal(earnWalletXp(w, 20, today, Date.now(), 2).gained, 20);
        const combo = earnWalletXp(w, 20, today, Date.now(), 3);
        assert.equal(combo.gained, 25);
        assert.equal(combo.bonus, 5);
        assert.equal(combo.daily_goal_reached, true);
        assert.equal(w.daily_xp, 150);
        assert.equal(w.gems, 42);
        assert.equal(w.xp_boost_tokens, 1);
        assert.equal(w.daily_goal_claimed_date, today);
        assert.equal(earnWalletXp(w, 20, today).daily_goal_reached, false);
        const tomorrow = day(1);
        assert.equal(walletView(w, tomorrow).daily_goal, 50);
        assert.equal(walletView(w, tomorrow).daily_xp, 0);
        assert.equal(earnWalletXp(w, 50, tomorrow).daily_goal_reached, true);
        assert.equal(w.daily_goal, 50);
        assert.equal(normalizeWallet({ daily_goal_reward_date: today }).daily_goal_claimed_date, today);

        state.progress = { ...state.progress, meta: { daily_xp: 40, daily_xp_date: today, daily_goal: 100 } };
        assert.throws(() => updateCloudProgress("/api/daily-goal", { daily_goal: 30 }), /target is fixed/);
        assert.equal(state.progress.meta.daily_goal, 100);
        assert.equal(state.progress.meta.daily_xp, 40);
        assert.equal(typeof profileWalletPayload, "undefined", "the client no longer writes the wallet");
    """)


def test_invite_codes_reject_ambiguous_characters():
    run_browser_js(r"""
        for (const bad of ["INVALID", "O0O0O0", "ABC1EF", "K7M9P", "K7M9P2XYZ"]) {
          assert.equal(cleanInviteCode(bad), "", bad);
          assert.equal(parsePendingLinkParams("?invite=" + bad), null, bad);
        }
        assert.equal(cleanInviteCode("k7m9p2"), "K7M9P2");
        assert.equal(cleanInviteCode("TEST4X"), "TEST4X");
        assert.equal(INVITE_CODE_RE.source, "^[A-HJ-NP-Z2-9]{6,8}$");
    """)
    assert "/^[A-Z2-9]{6,8}$/" not in APP


def test_add_friend_needs_consent_and_reports_requests():
    run_browser_js(CLOUD_SETUP + r"""
        loadCloudProfileAndFriends = async () => { state.friends = [{ id: "u-lena" }]; };
        const unlocked = [];
        unlockAchievement = (id) => unlocked.push(id);
        const cards = [];
        notify = (item) => cards.push(item);
        rpcHandler = async (name, args) => {
          if (args?.p_username === "ghost") throw { code: "P0002", message: "User not found" };
          if (name === "send_friend_request") return { status: "requested", username: args.p_username };
          if (name === "accept_friend_link") {
            if (args.p_token !== "ab".repeat(16)) throw { code: "22023", message: "This friend link is no longer valid" };
            return { status: "friends", already_friends: false };
          }
          if (name === "cancel_friend_request" || name === "remove_friend") return null;
        };
        let res = await addFriendByUsername("@Lena");
        assert.equal(res.ok, true);
        assert.equal(res.requested, true);
        assert.equal(res.message, "Friend request sent. @lena needs to accept it.");
        assert.deepEqual(rpcCalls, [["send_friend_request", { p_username: "lena" }]]);
        assert.deepEqual(unlocked, []);

        res = await addFriendByUsername("lena", "AB".repeat(16));
        assert.equal(res.message, "You and @lena are now friends!");
        assert.deepEqual(rpcCalls.at(-1), ["accept_friend_link", { p_username: "lena", p_token: "ab".repeat(16) }]);
        assert.deepEqual(unlocked, ["social_butterfly"]);

        res = await addFriendByUsername("lena", "cd".repeat(16));
        assert.equal(res.message, "That friend link has expired. Ask @lena for a new one.");

        rpcCalls.length = 0;
        res = await addFriendByUsername("ghost");
        assert.equal(res.ok, false);
        assert.equal(res.message, "We couldn't find @ghost.");
        assert.equal(rpcCalls.length, 1);

        // Management goes through the 0009 RPCs, never direct table writes.
        rpcCalls.length = 0;
        await cancelFriendRequest("sofia");
        await removeFriend("lena");
        assert.deepEqual(rpcCalls, [["cancel_friend_request", { p_username: "sofia" }], ["remove_friend", { p_username: "lena" }]]);

        // Requests: accept and decline go through the RPC.
        rpcCalls.length = 0;
        rpcHandler = async () => ({ status: "friends" });
        await respondFriendRequest("max", true);
        await respondFriendRequest("sofia", false);
        assert.deepEqual(rpcCalls, [["respond_friend_request", { p_username: "max", p_accept: true }],
          ["respond_friend_request", { p_username: "sofia", p_accept: false }]]);
        state.friendRequests = { incoming: [{ username: "max", display_name: "Max <b>" }], outgoing: [{ username: "sofia" }] };
        const html = friendRequestsHtml();
        assert.match(html, /data-request-accept="max"/);
        assert.match(html, /Max &lt;b&gt;/);
        assert.match(html, /data-request-cancel="sofia"/);
        assert.match(html, /Request sent, waiting for them/);
    """)
    assert "find_user_by_username" not in APP
    assert "accept_friend_invite" not in APP
    assert 'from("friendships")' not in APP
    assert 'rpc("get_course_leaderboard", { p_course_id: state.course.id, p_scope: scope, p_timeframe })' in APP
    # Friends come from get_friend_profiles; no client query reads other learners' profile rows.
    assert '.in("id", friendIds)' not in APP and 'rpc("get_friend_profiles")' in APP


def test_local_leaderboard_reads_you_once_and_ranks_are_spoken():
    run_browser_js(r"""
        state.sbUser = null;
        state.sbProfile = null;
        state.data = { gamification: { xp: 10, weekly_xp: 5, streak_days: 1 }, districts: [], course_meta: { title: "Reinforcement Learning & PPO" } };
        const me = leaderboardMe();
        assert.equal(me.username, "");
        const html = leaderboardRowHtml(me, 1, "week");
        assert.doesNotMatch(html, /@you/);
        assert.doesNotMatch(html, /You\s*<span class="you-pill">You/);
        assert.equal(html.match(/>You</g).length, 1);
        assert.doesNotMatch(html, /Local Studio/);
        assert.match(html, /Reinforcement Learning &amp; PPO|Reinforcement Learning & PPO/);
        // The place is spoken once; the medal object carries the visible number on its face.
        assert.match(html, /<span class="sr-only">Rank 1<\/span><svg class="go go-medal-blank-gold"/);
        assert.match(html, /lb-rank-num" aria-hidden="true"[^>]*>1<\/span>/);
        const named = leaderboardRowHtml({ ...me, username: "me", display_name: "Me" }, 4, "week");
        assert.match(named, /Me <span class="you-pill">You<\/span>/);
        assert.match(named, /@me/);
        assert.match(named, /<span class="sr-only">Rank 4<\/span>/);
    """)


def test_league_rows_show_weekly_totals_and_medals_need_a_race():
    run_browser_js(r"""
        state.sbUser = { id: "me" };
        state.sbProfile = { username: "me", display_name: "Me" };
        state.data = { gamification: { xp: 10, weekly_xp: 50, streak_days: 1 }, districts: [], course_meta: { title: "RL" } };
        const leader = { id: "f1", username: "ada", display_name: "Ada", weekly_xp: 200, xp: 900, is_friend: true };
        const top = leaderboardRowHtml(leader, 1, "week", true);
        assert.match(top, /on-podium tier-gold/);
        assert.match(top, />200<span class="lb-xp-unit"> XP/);
        assert.match(top, /data-friend-profile="f1"/);
        const me = leaderboardRowHtml(leaderboardMe(), 2, "week", true);
        assert.match(me, /lb-row is-me/);
        assert.match(me, /aria-current="true"/);
        assert.match(me, />50<span class="lb-xp-unit"> XP/);
        const idle = leaderboardRowHtml({ ...leader, id: "f2", weekly_xp: 0 }, 3, "week", true);
        assert.doesNotMatch(idle, /on-podium/);
        const alone = leaderboardRowHtml(leaderboardMe(), 1, "week", false);
        assert.doesNotMatch(alone, /on-podium|lb-medal/);
        const board = [leader, { ...leaderboardMe(), weekly_xp: 50 }];
        assert.match(leagueStandingHtml(board, 2), /Earn <strong>151 XP<\/strong> to pass Ada/);
        assert.match(leagueStandingHtml(board.slice(0, 1).concat([]), 1), /only one here/);
    """)


def test_streak_days_join_only_inside_a_week_row():
    run_browser_js(r"""
        const row = (statuses, start = 0) => statuses.map((status, i) => ({ status, weekday: (start + i) % 7 }));
        const joins = (days) => days.map((_, i) => streakJoinClass(days, i).trim());
        assert.deepEqual(joins(row(["done", "iced", "done", "missed", "done", "done", "today"])),
            ["join-next next-iced", "join-prev join-next next-done", "join-prev", "", "join-next next-done", "join-prev", ""]);
        // Sunday never joins the next Monday, even when both are kept.
        assert.deepEqual(joins(row(["done", "done"], 6)), ["", ""]);
        // The completion strip passes plain Monday-first arrays; the index is the weekday.
        assert.deepEqual(joins([{ status: "upcoming" }, { status: "done" }, { status: "done" }]), ["", "join-next next-done", "join-prev"]);
    """)


def test_today_rail_is_quiet_and_never_offers_a_second_start():
    run_browser_js(r"""
        const until = (sec) => new Date(Date.now() + sec * 1000).toISOString();
        const today = day();
        let g = { daily_goal: 50, daily_xp: 20, streak_days: 0, xp_boost_tokens: 0, xp_boost_until: "" };
        state.data = { gamification: g };
        let html = todayRailHtml(g);
        assert.match(html, /<h2 class="today-title" id="today-title">Today’s quests<\/h2>/);
        assert.match(html, /20 \/ 50 XP/);
        assert.match(html, /Reward: <span class="gem-amount"><span class="tabular">10<\/span>/);
        assert.match(html, /gem-amount-icon" aria-hidden="true">[\s\S]*<span class="sr-only"> gems<\/span>/, "the gem icon replaces the word, which stays for screen readers");
        assert.match(html, /No streak yet/);
        assert.doesNotMatch(html, /data-use-boost|today-boost/);
        g = { ...g, daily_xp: 60, streak_days: 6, last_active_date: today, daily_goal_claimed_date: today, xp_boost_tokens: 2 };
        html = todayRailHtml(g);
        assert.match(html, /Daily XP goal/);
        assert.match(html, /aria-label="Daily XP goal"[^>]*aria-valuenow="50"[^>]*aria-valuetext="50 of 50 XP"/);
        assert.match(html, /Reward earned/);
        assert.match(html, /50 \/ 50 XP/);
        assert.match(html, /6 day streak/);
        assert.match(html, /You showed up today/);
        // Boosts use the menu-bar countdown, leaving the rail for quests.
        assert.doesNotMatch(html, /boosts ready|today-boost/);
        assert.doesNotMatch(html, /btn-tactile|>Start/);
        // The dialog copy has no heading and no ids that would clash with the rail.
        const dialogHtml = todayRailHtml(g, { inDialog: true });
        assert.doesNotMatch(dialogHtml, /id="/);
        assert.doesNotMatch(dialogHtml, /data-use-boost/);
        // An active boost renders its elixir and countdown in the menu bar.
        g = { ...g, xp_boost_until: until(600), xp_boost_mult: 2, xp_boost_tokens: 1 };
        state.data = { gamification: g };
        html = todayRailHtml(g);
        assert.doesNotMatch(html, /data-boost-countdown/);
        assert.match(boostPillHtml(), /go-flask/);
        assert.match(boostPillHtml(), /data-boost-countdown[^>]*>(09:59|10:00)<\/span>/);
        assert.equal(boostFraction(900), "1.0000");
        assert.equal(boostFraction(0), "0.0000");
        // Lesson complete only shows the boost when active.
        assert.match(boostOfferHtml(g), /2× XP Boost active<\/strong>.*left\. Keep going!/s);
        assert.equal(boostOfferHtml({ xp_boost_tokens: 2 }), "");
        assert.equal(boostOfferHtml({ xp_boost_tokens: 0 }), "");
        for (const out of [todayRailHtml(g), boostOfferHtml(g), boostOfferHtml({ xp_boost_tokens: 1 })]) {
          assert.ok(!out.includes("—") && !out.includes("·"));
        }
    """)


def test_continue_card_uses_lesson_checkpoints_not_xp():
    run_browser_js(r"""
        const lesson = { title: "Explore vs. Exploit", kind: "interactive", est_minutes: 5, step_ids: ["a", "b"] };
        state.data = { districts: [{ chapter: "RL Fundamentals" }], gamification: { xp: 300 }, progress: {} };
        isStepDone = (id) => false;
        let html = continueCardHtml({ di: 0, li: 0, lesson }, false);
        // XP from flashcards alone does not turn Start into Continue.
        assert.match(html, />Start lesson</);
        assert.match(html, /Interactive lesson, 5 min/);
        isStepDone = (id) => id === "a";
        html = continueCardHtml({ di: 0, li: 0, lesson }, false);
        assert.match(html, />Continue</);
        assert.match(html, /1 of 2 steps done, 5 min total/);
        assert.match(html, /Unit 1: RL Fundamentals/);
        assert.doesNotMatch(html, /keeps you going|—|·/);
    """)


def test_lesson_puck_follows_the_approved_proposal():
    run_browser_js(r"""
        const done = lessonPuckSvg("concept", "done");
        assert.match(done, /class="puck-face" cx="42" cy="38" rx="34" ry="24"/);
        assert.match(done, /class="puck-lip puck-side" x="8" y="38" width="68" height="8"/);
        assert.match(done, /m-9 0 6 6 12 -12/);
        assert.doesNotMatch(done, /puck-ring/);
        const current = lessonPuckSvg("code", "current");
        assert.doesNotMatch(current, /puck-ring/);
        assert.match(current, /m-5 -8 -8 8 8 8/);
        assert.match(lessonPuckSvg("concept", "locked"), /v-3 a5 5 0 0 1 10 0/);
        // The hard shadow is cast down-right: it reaches further right and lower than the base ellipse.
        const pts = puckShadowPoints(8).split(" ").map((p) => p.split(",").map(Number));
        assert.ok(Math.max(...pts.map((p) => p[0])) > 76 + 3 && Math.max(...pts.map((p) => p[1])) > 70 + 2.5);
        assert.ok(Math.min(...pts.map((p) => p[0])) >= 7.9 && Math.min(...pts.map((p) => p[1])) >= 21.9);
        const sunk = puckShadowPoints(2).split(" ").map((p) => p.split(",").map(Number));
        assert.ok(Math.max(...sunk.map((p) => p[0])) < Math.max(...pts.map((p) => p[0])));
        // The 45 degree hue gate: gold-like accents are near Done, blues and purples are not.
        assert.equal(rgbContrast([255, 194, 31], [255, 194, 31]), 1);
        const gap = (rgb) => Math.abs(((oklchHue(rgb) - oklchHue(PUCK_DONE_GOLD) + 540) % 360) - 180);
        assert.ok(gap([254, 128, 25]) < 45 && rgbContrast([254, 128, 25], PUCK_DONE_GOLD) < 1.7);
        assert.ok(gap([203, 166, 247]) >= 45);
    """)


def test_boost_ui_has_no_dashed_borders_and_animates_on_the_gpu():
    assert "dashed" not in CSS
    assert ".boost-ready" not in CSS and 'class="boost-ready"' not in APP
    social_css = CSS[CSS.index("/* ==================== SOCIAL, BOOSTERS"):]
    assert "transform: scaleX(var(--boost-left" in social_css
    assert "transform: scaleX(var(--progress" in social_css
    reduced = social_css[social_css.index("@media (prefers-reduced-motion: reduce)"):]
    for selector in (".boost-meter-fill", ".quest-fill", ".boost-banner.ready .boost-badge::after"):
        assert selector in reduced
    glow = re.search(r"@keyframes boostGlow \{(.*?)\n", social_css)[1]
    assert not re.search(r"\b(width|height|top|left|margin)\s*:", glow)


def test_boost_countdown_has_a_spoken_label_and_shop_toasts_are_crisp():
    run_browser_js(r"""
        assert.equal(boostSpokenLabel(2, 872), "2x XP boost active, 14 minutes 32 seconds remaining");
        assert.equal(boostSpokenLabel(2, 60), "2x XP boost active, 1 minute remaining");
        assert.equal(boostSpokenLabel(3, 5), "3x XP boost active, 5 seconds remaining");
        state.data = { gamification: { xp_boost_until: new Date(Date.now() + 90000).toISOString(), xp_boost_mult: 2 } };
        const pill = boostPillHtml();
        assert.match(pill, /role="timer"/);
        assert.match(pill, /aria-label="2x XP boost active, 1 minute (29|30) seconds remaining"/);
        assert.doesNotMatch(pill, /aria-live/);
        const freezeToast = shopToast("streak_freeze");
        assert.equal(freezeToast[0], "Added Streak Freeze (-");
        assert.equal(freezeToast[1].gemAmount, 45);
        assert.equal(freezeToast[2], ")");
        assert.match(messageHtml(freezeToast), /class="gem-amount"/);
        const hatToast = shopToast("chef_hat");
        assert.equal(hatToast.slice(0, 2).join(""), "Unlocked Chef Hat");
        assert.equal(hatToast[3].gemAmount, 105);
    """)


def test_light_mode_ice_and_flame_glyphs_clear_contrast_and_filters_are_44px():
    def luminance(hex_color):
        channels = [int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]

    def contrast(a, b):
        hi, lo = sorted((luminance(a), luminance(b)), reverse=True)
        return (hi + 0.05) / (lo + 0.05)

    light = CSS[CSS.index("/* ==================== SOCIAL, BOOSTERS, STREAK ICE & KUBO SHOP"):]
    light = light[light.index(":root {"):light.index("}")]
    token = lambda name: re.search(rf"--{name}: (#[0-9a-f]{{6}});", light)[1]
    for name in ("ice", "ice-ink"):
        for bg in ("#ffffff", "#f0f9ff", "#e0f2fe"):
            assert contrast(token(name), bg) >= 5.5, (name, bg)
    for bg in ("#ffffff", "#fef3c7"):
        assert contrast(token("flame"), bg) >= 4.5, bg
    for selector in (".streak-btn-icon", ".lb-streak > span:first-child"):
        rule = CSS[CSS.index(selector):]
        assert "var(--flame)" in rule[:rule.index("}")], selector
    assert contrast("#905000", "#fef3c7") >= 4.5
    assert contrast("#382207", "#ffbd46") >= 4.5
    assert contrast("#10364c", "#76d7f5") >= 4.5
    segmented = CSS[CSS.index(".segmented button {"):]
    assert "min-height: 44px" in segmented[:segmented.index("}")]
    # The Flame aura gets bold tongues animated with transform and opacity only.
    assert "fx-tongue" in APP and "@keyframes fxFlicker" in CSS
    flicker = CSS[CSS.index("@keyframes fxFlicker"):]
    flicker = flicker[:flicker.index("}\n")]
    assert set(re.findall(r"([a-z-]+):", flicker)) <= {"opacity", "transform"}


def test_python_runner_csp_has_no_inline_script_and_ships_external_js(tmp_path, monkeypatch):
    runner = (STATIC / "python-runner.html").read_text()
    policy = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', runner)[1]
    sources = dict(d.strip().split(" ", 1) for d in policy.split(";") if d.strip())
    assert "'unsafe-inline'" not in sources["script-src"]
    assert sources["script-src"] == "'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net/pyodide/v0.26.4/full/"
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", runner)
    assert '<script src="./python-runner.js"></script>' in runner
    js = (STATIC / "python-runner.js").read_text()
    assert 'self.origin === "null"' in js and 'pyodide/v0.26.4/full/' in js
    sw = (STATIC / "sw.js").read_text()
    assert '"python-runner.js"' in sw and 'CACHE_PREFIX + "v12"' in sw and "skipWaiting" in sw

    import scripts.build_gh_pages as build_gh_pages

    assert "python-runner.js" in build_gh_pages.ASSETS
    output = tmp_path / "dist_pages"
    monkeypatch.setattr(build_gh_pages, "ROOT", tmp_path)
    monkeypatch.setattr(build_gh_pages, "OUTPUT", output)
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "sb_publishable_test")
    build_gh_pages.build()
    assert (output / "python-runner.js").read_bytes() == (STATIC / "python-runner.js").read_bytes()
    pages = list(output.rglob("*.html"))
    assert {page.name for page in pages} == {"index.html", "404.html", "privacy.html", "privacy-content.html", "python-runner.html"}
    for page in pages:
        html = page.read_text()
        assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", html), page.name
        if "Content-Security-Policy" not in html:
            # privacy-content.html is a text fragment, not a document: no scripts, no policy needed.
            assert page.name == "privacy-content.html"
            continue
        script_src = re.search(r"script-src ([^;]+)", html)[1]
        assert "'unsafe-inline'" not in script_src, page.name


def test_expanded_ranks_cosmetics_shop_and_achievements_match_the_backend():
    from course_lib import dopamine

    backend = {
        "levels": [threshold for threshold, _ in dopamine.LEVELS],
        "names": [name.split(" ", 1)[1] for _, name in dopamine.LEVELS],
        "rewards": [dict(r) for r in dopamine.LEVEL_REWARDS],
        "shop": {k: v["cost"] for k, v in dopamine.SHOP_ITEMS.items()},
        "achievements": dopamine.ACHIEVEMENT_XP,
        "goals": list(dopamine.DAILY_GOALS),
    }
    run_browser_js(r"""
        const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
        assert.equal(DEFAULT_LEVEL_REWARDS.length, 20);
        same(DEFAULT_LEVEL_REWARDS.map((r) => r.threshold), bundle.levels);
        same(RANK_NAMES, bundle.names);
        bundle.rewards.forEach((r, i) => {
          const mine = DEFAULT_LEVEL_REWARDS[i];
          assert.equal(mine.accessory, r.accessory);
          same(mine.shapes, r.shapes);
          same(mine.colors, r.colors);
          same(mine.effects || [], r.effects || []);
          assert.equal(mine.level, i + 1);
        });
        same(Object.fromEntries(Object.entries(SHOP_ITEMS).map(([k, v]) => [k, v.cost])), bundle.shop);
        same(DAILY_GOALS, bundle.goals);
        same(Object.fromEntries(ACHIEVEMENT_DEFS.map((a) => [a.id, a.xp])), bundle.achievements);
        assert.equal(ACHIEVEMENT_DEFS.find((a) => a.id === "ppo_boss").metal, "gold");
        for (const { tiers } of ACHIEVEMENT_BADGES) {
          assert.deepEqual(tiers.map(t => t.metal), ["bronze", "silver", "gold"]);
          assert.ok(tiers[0].target < tiers[1].target && tiers[1].target < tiers[2].target);
          assert.ok(tiers[0].xp < tiers[1].xp && tiers[1].xp < tiers[2].xp);
        }

        const shapes = ["cube", "orb", "prism", "hexagon", "diamond", "star", "shield", "capsule"];
        assert.deepEqual(MASCOT_SHAPES.map((s) => s.id), shapes);
        shapes.forEach((id) => assert.ok(SHAPE_GEOMETRY[id], id));
        assert.equal(MASCOT_PALETTES.length, 22);
        // Every colour belongs to a rank, so none is accidentally free.
        MASCOT_PALETTES.forEach((p) => assert.ok(DEFAULT_LEVEL_REWARDS.some((r) => r.colors.includes(p.id)), p.id));
        assert.equal(paletteForColor("#38BDF8").id, "glacier");
        assert.equal(paletteForColor("#F472B6").id, "sakura");
        assert.equal(paletteForColor("#2DD4BF").id, "aurora");
        const accessories = ["none", "headphones", "glasses", "beanie", "gradcap", "bowtie", "visor", "wizard",
          "aura", "crown", "frost_scarf", "astronaut", "chef_hat", "detective", "halo", "flame_crown"];
        assert.deepEqual(Object.keys(ACCESSORY_NAMES), accessories);
        accessories.slice(1).forEach((id) => {
          const layers = accessoryLayers(id);
          assert.ok((layers.front + layers.back).includes("<"), id);
        });
        const effects = ["none", "sparkle", "frost", "flame", "orbit", "rainbow"];
        assert.deepEqual(MASCOT_EFFECTS.map((e) => e.id), effects);
        effects.slice(1).forEach((id) => {
          const fx = effectLayers(id);
          assert.ok((fx.front + fx.back).includes("<"), id);
          const kubo = mascotHtml("idle", 40, "#4F46E5", false, "", "halo", "star", id);
          assert.match(kubo, new RegExp(`fx-${id}`));
          assert.match(kubo, /shape-star/);
        });
        assert.match(mascotHtml("idle", 40, "#4F46E5", false, "", "none", "cube", "bogus"), /fx-none/);

        // Rank, Gems and shop ownership drive unlocks.
        state.data = { gamification: { xp: 1750, unlocked_cosmetics: ["chef_hat", "effect_frost"] } };
        assert.ok(isAccessoryUnlocked("frost_scarf"));
        assert.ok(isAccessoryUnlocked("chef_hat"));
        assert.ok(!isAccessoryUnlocked("astronaut"));
        assert.ok(isEffectUnlocked("frost"));
        assert.ok(!isEffectUnlocked("sparkle"));
        assert.ok(!isShapeUnlocked("star"));
        assert.equal(accessoryCatalog().length, 16);
        assert.equal(rankName(rankLevel(6500)), "Lv.20 RL Legend");
        assert.equal(rankName(rankLevel(0)), "Lv.1 Random Policy");

        // Gems shop, mirroring dopamine.buy_shop_item.
        const w = normalizeWallet({ gems: 330, streak_freezes: 1, xp_boost_tokens: 9 });
        buyWalletItem(w, "streak_freeze", 0);
        assert.equal(w.streak_freezes, 2);
        assert.equal(w.gems, 285);
        assert.throws(() => buyWalletItem(w, "streak_freeze", 0), /stock is full/);
        assert.throws(() => buyWalletItem(w, "xp_boost_15m", 0), /Unknown shop item/, "boosts are not sold any more");
        buyWalletItem(w, "effect_rainbow", 0);
        assert.deepEqual(w.unlocked_cosmetics, ["effect_rainbow"]);
        assert.equal(w.gems, 70);
        assert.throws(() => buyWalletItem(w, "chef_hat", 0), /Insufficient gems/);
        assert.throws(() => buyWalletItem(normalizeWallet({ gems: 500 }), "frost_scarf", 1750), /already unlocked/);
        assert.throws(() => buyWalletItem(w, "mystery", 0), /Unknown shop item/);

    """, bundle=backend)


def test_new_social_and_economy_copy_avoids_em_dashes_and_center_dots():
    start = APP.index("// Economy: gems, 2× XP boosters")
    end = APP.index("// Supabase Client, Auth & Friends")
    sections = [APP[start:end], APP[APP.index("// Wallet actions go through api()"):APP.index("// Settings: Account | Friends")]]
    sections.append(APP[APP.index("// Smart invite links"):APP.index("function stopAuthTimer() {")])
    for section in sections:
        assert "—" not in section and "·" not in section
    assert "esm.sh" not in APP and "LOCAL_STUDIO_CARDS" not in APP
    assert "onclick=" not in APP and "eval(" not in APP
    social_css = CSS[CSS.index("/* ==================== SOCIAL, BOOSTERS"):]
    assert "transition: all" not in social_css
    reduced = social_css[social_css.index("@media (prefers-reduced-motion: reduce)"):]
    for animated in (".fx-twinkle", ".fx-flake", ".fx-ember", ".fx-orbit-spin", ".fx-rainbow-spin", ".kubo-halo"):
        assert animated in reduced
    assert re.search(r"prefers-reduced-motion: no-preference\) \{\s*\.boost-particles i \{[^}]*animation: boostBubble", social_css)
    for keyframes in re.findall(r"@keyframes (?:fx\w+|boostShimmer) \{(.*?)\n", social_css):
        assert not re.search(r"\b(width|height|top|left|margin)\s*:", keyframes)


def test_lesson_pages_lock_future_lessons_and_keep_reading_with_an_embedded_check():
    run_browser_js(r"""
        const reading = (kind, fresh_page = false) => ({ kind, fresh_page });
        const beats = [
          reading("bet"), reading("beat_md"), reading("beat_md"), reading("beat_callout"),
          reading("beat_check"), reading("beat_md"), reading("beat_check", true),
        ];
        assert.equal(JSON.stringify(beats.map((_, i) => lessonPageStart(beats, i))), "[0,1,1,1,1,5,6]");
        const districts = [{ steps: ["a","b","c"].map((id) => ({ id, kind: "mcq" })),
          lessons: [{ id: "now", step_ids: ["a","b"] }, { id: "later", step_ids: ["c"] }] }];
        state.data = { districts, gamification: { completed_events: [] } };
        assert.ok(canOpenLesson(0, 0));
        assert.equal(canOpenLesson(0, 0, "b"), false);
        assert.equal(canOpenLesson(0, 1), false);
        state.data.gamification.completed_events.push("step-a", "step-b");
        assert.ok(canOpenLesson(0, 0));
        assert.ok(canOpenLesson(0, 1));
    """)


def test_finished_lesson_resumes_at_recap_intro_with_pending_cards():
    run_browser_js(r"""
        const step = { id: "read", kind: "story_concept", beats: [{ md: "Read" }] };
        const district = { id: "M", steps: [step], lessons: [{ id: "lesson", step_ids: ["read"] }] };
        const cards = ["one", "two"].map((card_id) => ({ card_id, lesson_step_ids: ["read"] }));
        state.data = { districts: [district], gamification: { xp: 10, completed_events: [] }, srs: { all_cards: cards } };
        render = () => {};
        primeAudio = () => {};
        openLesson(0, 0);
        state.data.gamification.completed_events.push("step-read");
        state.lesson.gained = 20;
        state.data.gamification.xp = 30;
        state.lesson.startingDailyXp = 5;
        state.beatIdx = 1;
        assert.equal(activeLessonBeat().kind, "beat_anki_intro");
        storeLessonCursor();
        assert.equal(JSON.stringify(readRecovery(recoveryKey("lesson")).pendingCards), '["one","two"]');
        state.lesson = null;
        state.view = "map";
        assert.ok(resumeActiveLesson());
        assert.equal(activeLessonBeat().kind, "beat_anki_intro");
        assert.equal(state.lesson.reviewing, false);
        assert.equal(state.lesson.gained, 20);
        assert.equal(state.lesson.startingDailyXp, 5);
    """)


def test_display_math_gets_a_separate_block_with_following_prose():
    run_browser_js(r"""
        assert.equal(mdToHtml("Before $$x + y$$ after."),
          '<p>Before</p><div class="lesson-equation">$$x + y$$</div><p>after.</p>');
        assert.equal(mdToHtml("Before $x$ after."), "<p>Before $x$ after.</p>");
    """)



def test_onboarding_preference_is_scoped_and_today_keeps_the_completed_quest_title():
    run_browser_js(r"""
        assert.equal(onboardingStage(), "theme", "a fresh local learner starts at the theme pick");
        assert.deepEqual(TOUR_STEPS.map((step) => step.id), ["theme", "anki"]);
        assert.equal(TOUR_STEPS[0].targets.length, 0, "the welcome does not point at the UI");
        assert.equal(TOUR_STEPS[0].title, "Choose how Delightful looks");
        state.sbUser = { id: "new-learner", user_metadata: { onboarding_version: 1 } };
        assert.equal(onboardingStage(), "anki");
        setOnboardingStage("done");
        assert.equal(onboardingStage(), "done");
        state.sbUser = { id: "another-learner" };
        assert.equal(onboardingStage(), "done", "a signed-in learner without the flag has already onboarded");
        state.sbUser = null;
        state.data = { districts: [{ lessons: [{ step_ids: ["a"] }] }, { lessons: [{ step_ids: ["b", "c"] }] }] };
        isStepDone = (id) => id !== "c";
        assert.deepEqual(firstWelcomeLesson(), { di: 1, li: 0 }, "the welcome ends in the next unfinished lesson");

        const today = day();
        const html = todayRailHtml({ daily_goal: 50, daily_xp: 25, daily_xp_date: today,
          quest_schema: QUEST_SCHEMA, quest_counts_date: today, quest_kinds: ["steps", "reviews", "xp"],
          quest_steps: 2, quest_reviews: 0, quest_lessons: 0, quest_replays: 0,
          quest_tiers_won: [today + ":bronze"] });
        assert.match(html, /aria-label="Finish 2 new lesson steps quest"[^>]*aria-valuemax="2"[^>]*aria-valuetext="2 of 2 steps"/);
        assert.match(html, /aria-label="Pass 3 Anki cards quest"[^>]*aria-valuemax="3"[^>]*aria-valuetext="0 of 3 reviews"/);
        assert.match(html, /aria-label="Earn 50 XP today quest"[^>]*aria-valuemax="50"[^>]*aria-valuetext="25 of 50 xp"/);
        assert.match(html, /today-task-status done/);
        assert.match(html, /<strong>Finish 2 new lesson steps<\/strong>/);
        assert.match(html, /aria-label="0 of 3 reviews"/);
        assert.match(html, /data-quest-tier="bronze"[\s\S]*?1\.5× XP for 15 min[\s\S]*?Completed/);
    """)


def test_receiving_a_boost_extends_an_existing_timer_once():
    run_browser_js(r"""
        const now = Date.now();
        const w = normalizeWallet({ xp_boost_tokens: 1, xp_boost_until: new Date(now + 60000).toISOString(), xp_boost_mult: 2 });
        assert.throws(() => activateWalletBoost(w, now), /already active/);
        activateWalletBoost(w, now, BOOST_MINUTES, 2, true);
        assert.equal(boostRemaining(w, now), 960);
        assert.equal(w.xp_boost_tokens, 0);
        assert.throws(() => activateWalletBoost(w, now, BOOST_MINUTES, 2, true), /No XP booster/);
    """)


def test_legacy_boost_token_activates_once_during_overlapping_study_actions():
    run_browser_js(r"""
        state.data = { gamification: normalizeWallet({ xp_boost_tokens: 2 }) };
        const now = Date.now();
        const submitted = [];
        let finishFirst;
        const wait = new Promise((resolve) => { finishFirst = resolve; });
        walletAction = async (path, { extend }) => {
          assert.equal(path, "/api/booster/activate");
          submitted.push(extend);
          if (submitted.length === 1) await wait;
          activateWalletBoost(state.data.gamification, now, BOOST_MINUTES, 2, extend);
          return {};
        };
        playSound = unlockAchievement = toast = () => {};
        document.querySelector = () => null;
        const first = maybeAutoBoost();
        await maybeAutoBoost();
        finishFirst();
        await first;
        assert.deepEqual(submitted, [false]);
        assert.equal(state.data.gamification.xp_boost_tokens, 1);
        assert.equal(boostRemaining(state.data.gamification, now), 900);
    """)


def test_xp_progress_uses_the_wallet_day_and_current_week():
    run_browser_js(r"""
        questDay = () => "2026-11-29";
        const g = { xp: 425, daily_xp: 41, daily_xp_date: "2026-11-29",
          weekly_xp: 171, weekly_xp_reset_date: "2026-11-23", daily_goal: 50 };
        const panel = xpProgressHtml(g);
        assert.match(panel, /15 XP to Level 5/);
        assert.doesNotMatch(panel, /Lv\.5/, "no rank title on the destination");
        assert.match(panel, /Daily goal<\/span><strong>41 XP \/ 50 XP/);
        assert.match(panel, /This week<\/span><strong>171 XP/);
        questDay = () => "2026-11-30";
        assert.doesNotMatch(xpProgressHtml(g), /41 XP|171 XP/);
    """)


def test_shop_is_a_page_with_gem_items_and_progression_and_keeps_entitlements():
    run_browser_js(CLOUD_SETUP + r"""
        const g = state.data.gamification;
        // Lv.1 colours stay free; colours added at later ranks start locked and open with XP.
        g.xp = 0;
        ["indigo", "emerald", "sky"].forEach((id) => assert.ok(isColorUnlocked(id), id));
        ["lime", "tangerine", "orchid", "sand", "copper", "lilac"].forEach((id) => assert.equal(isColorUnlocked(id), false, id));
        g.xp = 1450;
        assert.ok(isColorUnlocked("lime"));
        assert.equal(isColorUnlocked("tangerine"), false);
        // A colour bought or granted elsewhere keeps working.
        g.unlocked_cosmetics = ["frost_scarf"];
        state.data.gamification.unlocked_cosmetics = ["frost_scarf", "color_lilac"];
        assert.ok(isColorUnlocked("lilac"));

        // The default stays "#4F46E5" for profiles and the style badge, and renders brighter.
        const indigo = paletteForColor("#4F46E5");
        assert.equal(indigo.body, "#4F46E5");
        assert.equal(paletteFace(indigo), "#6366F1");
        assert.match(mascotHtml("idle", 40, "#4F46E5"), /--kb:#6366F1/);
        applyUserMascotColor("#4F46E5");
        assert.equal(state.mascotColor, "#4F46E5");

        // Gem items: molded buttons that say what they do and what is missing.
        g.gems = 60; g.xp = 0; g.unlocked_cosmetics = [];
        const cheap = shopButtonHtml("streak_freeze", "Buy");
        assert.match(cheap, /class="gem-buy"/);
        assert.doesNotMatch(cheap, /aria-disabled/);
        assert.match(cheap, /aria-label="Buy Streak Freeze for 45 Gems"/);
        const dear = shopButtonHtml("frost_scarf", "Unlock");
        assert.match(dear, /aria-disabled="true"/);
        assert.match(dear, /10 more Gems needed/);
        const card = gemLookCardHtml("frost_scarf");
        assert.match(card, /Free at Lv\.11/);
        assert.match(card, /data-buy="frost_scarf"/);
        g.unlocked_cosmetics = ["frost_scarf"];
        const owned = gemLookCardHtml("frost_scarf");
        assert.match(owned, /gem-look owned/);
        assert.doesNotMatch(owned, /data-buy=/, "an owned look offers no purchase the server would refuse");
        g.streak_freezes = 2;
        assert.doesNotMatch(consumableCardsHtml(), /data-buy="streak_freeze"/);
        assert.match(consumableCardsHtml(), /Stock full/);

        // Progression lives in the wardrobe without buy buttons.
        const wardrobe = wardrobeHtml();
        assert.doesNotMatch(wardrobe, /data-buy=/);
        assert.match(wardrobe, /data-acc="frost_scarf" aria-pressed="(?:true|false)" \n/, "a bought look can be worn");
        assert.match(wardrobe, /data-acc="chef_hat" aria-pressed="false" disabled/);
        assert.match(wardrobe, /3 of 22/);

        // Next unlock previews the actual reward on a bigger Kubo.
        g.xp = 420;
        assert.match(nextUnlockHtml(), /next-unlock-art[\s\S]*acc-gradcap/);
        assert.match(nextUnlockHtml(), /width="50"/);
        assert.match(shopKuboHtml(), /Next unlock, Lv\.5/);
        assert.match(shopKuboHtml(), /420 \/ 440 XP/);
        assert.doesNotMatch(shopKuboHtml(), /XP to go/);

        // Settings opens with Kubo, rank and the wallet in words.
        g.gems = 75;
        const profile = settingsKuboHtml();
        assert.match(profile, /kubo-wrap/);
        assert.match(profile, /id="settings-kubo-shop"/);
        assert.match(profile, /<strong class="tabular">75<\/strong> <span class="gem-amount-icon"/);
        assert.match(profile, /<span class="sr-only"> gems<\/span>/);

        // No tabs: the old studio dialog is gone and the page is routed.
        assert.equal(typeof openRewardsModal, "undefined");
        assert.equal(typeof renderShopPage, "function");
    """)


def test_courses_live_on_the_course_card_and_the_header_keeps_its_section():
    """V1: the Courses tab is gone from the menu bar, the course card's title is the switcher, and
    Settings is a surface over a section: the header keeps presenting that section (so the Today
    button stays hidden when Settings was opened from the path) instead of flipping its chrome."""
    assert 'id="tab-courses"' not in APP
    assert 'class="nav-tab courses-tab"' not in APP
    assert 'id="course-card-switch"' in APP
    assert 'aria-label="Switch course, currently' in APP
    assert "function headerSectionView() {" in APP
    assert 'state.viewBehindSettings = state.view;' in APP
    assert 'const headerView = headerSectionView();' in APP
    assert '${headerView === "map" ? "course-topbar-home" : ""}' in APP
    assert "${socialNavTabsHtml(headerView)}" in APP
    # The light/dark toggle sits in the menu bar between the quests and the gear.
    assert '${themeButtonHtml("btn-theme-top", "theme-top-button")}' in APP
    assert ".topbar .theme-top-button svg { width: var(--menu-object); height: var(--menu-object); flex: none; }" in CSS


def test_theme_toggle_icons_are_dimensional_and_distinct():
    """V1: the moon renders as a clear crescent object and the sun has its own rays + molded face,
    so neither reads like the settings gear's toothed ring."""
    assert "sun3d:" in APP and "moon3d:" in APP
    sun = APP[APP.index("sun3d:"):APP.index("moon3d:")]
    moon = APP[APP.index("moon3d:"):APP.index("eye:")]
    assert "M12 2.2v2.5M12 19.3v2.5" in sun, "eight short rays, not a ring"
    assert '#FBBF24' in sun and "#B45309" in sun, "molded gold face with its own outline"
    assert 'fill="#6366F1"' in moon and "a8.3 8.3 0 1 0 10.9 10.9" in moon, "a real crescent bite"
    assert "FDE68A" in moon, "the small star keeps the moon from reading as a gear"


def test_settings_keeps_the_header_of_the_section_it_covers():
    run_browser_js(r"""
        assert.equal(headerSectionView(), "map");
        state.view = "league";
        assert.equal(headerSectionView(), "league");
        // Settings remembers the section it was opened over (openSettingsModal) and presents it.
        state.view = "settings";
        state.viewBehindSettings = "league";
        assert.equal(headerSectionView(), "league");
        state.viewBehindSettings = null;
        assert.equal(headerSectionView(), "map", "an unknown backdrop falls back to the path");
        state.view = "map";
        assert.equal(headerSectionView(), "map");
    """)


def test_home_side_panels_path_and_kubo_get_the_tactile_language():
    """V3: the side panels borrow the buttons' 3D language (gloss, lip, rounded, never clickable),
    the current tile idles with a halo, chip shine and glowing sparkles, and Kubo beside it is
    alive: he aims at the tile from the live layout and his glance and hop follow it."""
    # Panels: inert 3D cards.
    assert "--panel-lip:" in CSS and "--panel-gloss:" in CSS
    assert ".continue-card,\n.path-sidebar .sidebar-panel," in CSS
    assert "0 5px 0 var(--panel-lip)," in CSS
    assert "background: linear-gradient(180deg, var(--panel-top), var(--surface) 72%);" in CSS
    # Current tile: larger idle puck, breathing halo, slow shine, edge sparkles.
    assert ".path-node-row.is-current .node-puck {" in CSS and "animation: tile-idle" in CSS
    assert ".node-halo {" in CSS and "animation: tile-halo" in CSS
    assert "animation: tile-shine" in CSS
    assert ".node-sparkles { position: absolute; inset: -2px;" in CSS
    assert "sparkle-twinkle" in CSS
    # Alive Kubo: measured gaze drives the glance and the never-mirrored hop.
    assert "function aimPathKubo() {" in APP and "aimPathKubo();" in APP
    assert '"--tile-side"' in APP and '"--gaze"' in APP
    assert "kubo-glance-pupils" in CSS and "kubo-hop-tile" in CSS and "kubo-bob" in CSS
    # Reduced motion: everything static, the pose stays aimed at the tile.
    assert ".node-kubo-side :is(.kubo-svg, .kubo-eyes-open, .kubo-lids, .kubo-pupils" in CSS
    assert ".node-halo { animation: none; opacity: .6; }" in CSS
    assert ".node-sparkles i { animation: none; opacity: .48; }" in CSS


def test_locked_lessons_retain_a_muted_lip_without_gloss():
    assert ".node-puck.locked { --puck-top: var(--stage); --puck-lip: color-mix(" in CSS
    assert ".node-puck.locked .puck-hi { display: none; }" in CSS
    assert ".path-node:not(:disabled):hover .node-label-title { color: var(--accent); }" in CSS
    assert ".path-node:hover .node-label-title { color: var(--accent); }" not in CSS


def test_unit_banners_share_one_layout_with_distinct_colors():
    assert 'class="unit-banner-art"' not in APP
    assert 'class="unit-banner" style="--unit-bg:' in APP
    assert ">${unitDone} / ${lessons.length}</span>" in APP
    # No two adjacent units share a banner colour (green, blue, gold, crimson, orange,
    # indigo, teal, pink, indigo - only the two indigos sit apart, not adjacent).
    run_browser_js(r"""
        const seen = [];
        const state0 = state.data;
        state.data = { districts: [
          { id: "M0", color: "#16A34A", chapter: "A", lessons: [] },
          { id: "M1", color: "#0284C7", chapter: "B", lessons: [] },
          { id: "M6", color: "#B78B19", chapter: "C", lessons: [] },
          { id: "M2", color: "#E11D48", chapter: "D", lessons: [] },
          { id: "M3", color: "#EA580C", chapter: "E", lessons: [] },
          { id: "M4", color: "#4F46E5", chapter: "F", lessons: [] },
          { id: "M5", color: "#0D9488", chapter: "G", lessons: [] },
          { id: "M7", color: "#EC4899", chapter: "H", lessons: [] },
          { id: "M8", color: "#6366F1", chapter: "I", lessons: [] },
        ], srs: { unlocked_count: 0 } };
        for (const d of state.data.districts) {
          const bg = bannerColor(unitColor(d));
          assert.ok(!seen.includes(bg), "two adjacent units share a banner colour");
          seen.push(bg);

        }
        state.data = state0;
    """)

"""Consent-first PostHog analytics: nothing runs before opt-in, EU hosts only, self-hosted fonts,
and a privacy policy page the learner can always reach."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

STATIC = Path(__file__).resolve().parents[1] / "course_lib" / "static"
APP = (STATIC / "app.js").read_text(encoding="utf-8")
HTML = (STATIC / "index.html").read_text(encoding="utf-8")
CSS = (STATIC / "style.css").read_text(encoding="utf-8")
SW = (STATIC / "sw.js").read_text(encoding="utf-8")
DELIGHT = (STATIC / "delight.js").read_text(encoding="utf-8")
ILLUSTRATIONS = (STATIC / "illustrations.js").read_text(encoding="utf-8")

# Loads the production app with browser primitives; every PostHog touchpoint is stubbed,
# so the suite can prove what happens before and after consent without any network.
NODE_HARNESS = r"""
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { app, delight, illustrations, config } = JSON.parse(fs.readFileSync(0, "utf8"));
const storage = () => {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
    key: (i) => [...entries.keys()][i] ?? null,
    get length() { return entries.size; },
  };
};
// A tiny cookie jar that honours the "expires=1970" clearing pattern.
const cookieDocument = {};
{
  const jar = new Map();
  Object.defineProperty(cookieDocument, "cookie", {
    get() { return [...jar.entries()].map(([k, v]) => k + "=" + v).join("; "); },
    set(entry) {
      const name = entry.split("=")[0].trim();
      if (/expires=Thu, 01 Jan 1970/.test(entry)) jar.delete(name);
      else jar.set(name, entry.split(";")[0]);
    },
  });
}
const banner = {
  html: "",
  replaced: 0,
  replaceChildren() { this.replaced += 1; this.html = ""; },
  querySelector(selector) {
    (this.buttons ||= {})[selector] ||= { onclick: null, focus() {} };
    return this.buttons[selector];
  },
};
Object.defineProperty(banner, "innerHTML", {
  get() { return this.html; },
  set(value) { this.html = value; },
});
const fetches = [];
const context = vm.createContext({
  assert, structuredClone, AbortSignal, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval,
  localStorage: storage(), sessionStorage: storage(),
  navigator: { platform: "", doNotTrack: "1" },
  fetch: (url) => { fetches.push(String(url)); return Promise.resolve({ ok: true, text: () => Promise.resolve("") }); },
  window: {
    APP_CONFIG: config,
    location: new URL("https://example.test/course-studio"),
    addEventListener() {}, scrollTo() {},
  },
  history: { replaceState() {} },
  document: Object.assign(cookieDocument, {
    addEventListener() {},
    getElementById: (id) => id === "consent-host" ? banner : null,
    querySelectorAll: () => [],
    documentElement: { setAttribute() {}, style: { setProperty() {} }, classList: { add() {}, remove() {} } },
    createElement: () => ({ setAttribute() {}, classList: { add() {} } }),
    body: {},
  }),
});
vm.runInContext(delight, context, { filename: "delight.js" });
vm.runInContext(illustrations, context, { filename: "illustrations.js" });
vm.runInContext(app.replace(/\ninit\(\);\s*$/, ""), context, { filename: "app.js" });
context.fetches = fetches;
context.banner = banner;
"""


def run_browser_js(scenario, config=None):
    harness = NODE_HARNESS.replace("APP_CONFIG: config,", "APP_CONFIG: " + json.dumps(config or {}) + ",")
    result = subprocess.run(
        [
            "node", "-e",
            harness + "\nvm.runInContext(" + json.dumps("(async () => {" + scenario + "})()")
            + ", context).catch((error) => { console.error(error); process.exitCode = 1; });",
        ],
        input=json.dumps({"app": APP, "delight": DELIGHT, "illustrations": ILLUSTRATIONS, "config": {}}),
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert result.returncode == 0, result.stderr


def csp_sources(html=HTML):
    policy = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)
    assert policy
    return dict(directive.strip().split(" ", 1) for directive in policy[1].split(";"))


def test_csp_keeps_scripts_self_hosted_and_adds_only_the_two_posthog_hosts():
    sources = csp_sources()
    assert "'unsafe-inline'" not in sources["script-src"]
    # KaTeX and supabase-js are vendored: no CDN is contacted before consent (Pyodide lives in the runner frame).
    assert sources["script-src"] == "'self'"
    assert sources["form-action"] == "'self'"
    assert "https://cdn.jsdelivr.net" not in sources["style-src"]
    assert "https://cdn.jsdelivr.net" not in sources["font-src"]
    connect = sources["connect-src"].split()
    assert "https://eu.i.posthog.com" in connect and "https://eu-assets.i.posthog.com" in connect
    posthog_hosts = [host for host in connect if "posthog" in host]
    assert posthog_hosts == ["https://eu.i.posthog.com", "https://eu-assets.i.posthog.com"]
    assert "fonts.googleapis.com" not in sources["style-src"]
    assert "fonts.gstatic.com" not in sources["font-src"]


def test_katex_and_supabase_are_vendored_with_licenses_and_matching_integrity():
    import base64
    import hashlib

    # No third-party CDN is contacted before consent: the only remaining CDN reference is the
    # Pyodide runtime of the sandboxed runner frame, fetched only for code exercises.
    assert "cdn.jsdelivr.net" not in HTML and "preconnect" not in HTML
    assert "cdn.jsdelivr.net/pyodide" in (STATIC / "python-runner.html").read_text(encoding="utf-8")

    vendored = {
        "/static/vendor/katex/katex.min.css": STATIC / "vendor/katex/katex.min.css",
        "/static/vendor/katex/katex.min.js": STATIC / "vendor/katex/katex.min.js",
        "/static/vendor/katex/auto-render.min.js": STATIC / "vendor/katex/auto-render.min.js",
        "/static/vendor/supabase-js/supabase.js": STATIC / "vendor/supabase-js/supabase.js",
    }
    for path, file_path in vendored.items():
        raw = file_path.read_bytes()
        digest = base64.b64encode(hashlib.sha384(raw).digest()).decode("ascii")
        assert f'integrity="sha384-{digest}"' in HTML, f"the integrity attribute on {path} must match the vendored bytes"
    assert (STATIC / "vendor/katex/LICENSE").read_text(encoding="utf-8").startswith("The MIT License")
    assert "MIT" in (STATIC / "vendor/supabase-js/LICENSE").read_text(encoding="utf-8")
    # The stylesheet ships with the glyph fonts it references, so math renders fully offline.
    fonts = sorted(path.name for path in (STATIC / "vendor/katex/fonts").glob("KaTeX_*"))
    assert len(fonts) == 60 and fonts[0].startswith("KaTeX_")
    css = (STATIC / "vendor/katex/katex.min.css").read_text(encoding="utf-8")
    for name in ("KaTeX_Main-Regular.woff2", "KaTeX_Math-Italic.woff2", "KaTeX_Size4-Regular.woff2"):
        assert f"fonts/{name}" in css and (STATIC / "vendor/katex/fonts" / name).is_file(), name
    # The shell cache precaches the vendored scripts so the app boots offline with math working.
    assert "vendor/katex/katex.min.js" in SW and "vendor/katex/auto-render.min.js" in SW
    assert "vendor/supabase-js/supabase.js" in SW and re.search(r"vendor\\/katex\\/fonts", SW)
    assert "npm/katex" not in SW and "supabase-js@2.49.4" not in SW, "sw.js keeps only the Pyodide CDN branch"


def test_no_posthog_script_tag_and_the_vendored_bundle_is_local():
    # A3: the shell cache carries the vendored bundle, so consented analytics still load offline,
    # and init() is wrapped so a rejected import can never replace the app with the boot-failure screen.
    assert "vendor/posthog-js.bundle.mjs" in SW, "the PostHog bundle belongs to the sw.js shell cache"
    assert re.search(r'CACHE = CACHE_PREFIX \+ "v\d+"', SW)
    assert APP.count("} catch (_) {\n    // Offline, a blocked CDN") == 1
    assert "posthog" not in csp_sources()["script-src"]
    assert not re.search(r"<script[^>]*posthog", HTML)
    assert "eu-assets.i.posthog.com/static" not in HTML
    assert APP.count('import(ASSET_BASE + "/vendor/posthog-js.bundle.mjs")') == 1
    bundle = (STATIC / "vendor" / "posthog-js.bundle.mjs").read_text(encoding="utf-8")
    assert re.search(r"export\{", bundle) and "i.posthog.com" in bundle
    license_file = (STATIC / "vendor" / "posthog-js.LICENSE").read_text(encoding="utf-8")
    assert "MIT" in license_file or "Apache" in license_file


def test_fonts_are_self_hosted_with_licenses_and_no_google_fonts_anywhere():
    fonts = sorted(path.name for path in (STATIC / "fonts").glob("*"))
    assert fonts == [
        "jetbrains-mono-OFL.txt", "jetbrains-mono-latin-500-normal.woff2", "jetbrains-mono-latin-600-normal.woff2",
        "plus-jakarta-sans-OFL.txt", "plus-jakarta-sans-latin-400-normal.woff2",
        "plus-jakarta-sans-latin-500-normal.woff2", "plus-jakarta-sans-latin-600-normal.woff2",
        "plus-jakarta-sans-latin-700-normal.woff2", "plus-jakarta-sans-latin-800-normal.woff2",
    ]
    faces = re.findall(r'font-family: "(Plus Jakarta Sans|JetBrains Mono)";[^}]*?font-weight: (\d+);', CSS)
    faces = [(family, int(weight)) for family, weight in faces]
    assert sorted(faces) == sorted([("Plus Jakarta Sans", w) for w in (400, 500, 600, 700, 800)]
                                   + [("JetBrains Mono", w) for w in (500, 600)])
    for source in (HTML, CSS, APP, SW):
        assert "fonts.googleapis.com" not in source and "fonts.gstatic.com" not in source


def test_consent_storage_shape_is_status_version_and_date():
    assert 'ANALYTICS_CONSENT_VERSION = 1' in APP
    assert 'prefGet("analytics_consent")' in APP
    assert "saveAnalyticsConsent" in APP and 'status, version: ANALYTICS_CONSENT_VERSION, date:' in APP


def test_custom_events_are_tracked_with_minimal_properties():
    for event in ("lesson_started", "lesson_completed", "step_skipped", "card_rated",
                  "quest_won", "streak_extended", "friend_invite_sent", "theme_changed"):
        assert f'trackEvent("{event}"' in APP, event


def test_privacy_page_is_reachable_styled_and_script_free():
    privacy = (STATIC / "privacy.html").read_text(encoding="utf-8")
    content = (STATIC / "privacy-content.html").read_text(encoding="utf-8")
    loader = (STATIC / "privacy.js").read_text(encoding="utf-8")
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", privacy)
    assert 'href="/static/style.css"' in privacy and 'src="/static/theme-init.js"' in privacy
    assert 'src="/static/privacy.js"' in privacy and 'id="privacy-content"' in privacy
    assert 'fetch("privacy-content.html")' in loader and "placeholder" in content.lower()
    assert "analyticsGranted" in APP and 'id: "privacy", label: "Privacy"' in APP
    assert 'renderPrivacyPanel' in APP and 'privacyPolicyHref()' in APP
    assert 'auth-foot-policy' in APP


def test_consent_gate_before_any_posthog_load_or_storage():
    run_browser_js(r"""
        let imports = 0;
        posthogBundleLoader = () => { imports += 1; throw new Error("PostHog must not load before consent"); };
        window.APP_CONFIG.posthogKey = "phc_consentgate0000000000";
        assert.equal(analyticsConfigured(), true);
        assert.equal(readAnalyticsConsent(), null, "no consent record exists yet");
        assert.equal(analyticsGranted(), false);
        await initAnalytics();
        assert.equal(imports, 0, "the vendored bundle is not imported without consent");
        trackEvent("lesson_started", { lesson_id: "m0_s1" });
        assert.equal(localStorage.getItem("ph_test"), null);
        renderConsentBanner();
        assert.match(banner.html, /Help us improve Delightful/);
        assert.match(banner.html, /Allow analytics/);
        assert.match(banner.html, /No thanks/);
        assert.match(banner.html, /privacy\.html/);
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_consentgate0000000000"})


def test_no_key_means_no_banner_and_nothing_loads():
    run_browser_js(r"""
        let imports = 0;
        posthogBundleLoader = () => { imports += 1; throw new Error("never"); };
        assert.equal(analyticsConfigured(), false);
        assert.equal(readAnalyticsConsent(), null);
        saveAnalyticsConsent("granted");
        await initAnalytics();
        assert.equal(imports, 0, "without a key analytics stays fully disabled");
        renderConsentBanner();
        assert.equal(banner.replaced, 1, "the banner is not shown without a key");
        assert.equal(banner.html, "");
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": ""})


def test_init_after_consent_uses_the_exact_eu_first_config():
    run_browser_js(r"""
        const seen = {};
        const client = {
          init(key, cfg) { seen.key = key; seen.cfg = cfg; },
          identify(id) { seen.identify = id; },
          reset() { seen.resets = (seen.resets || 0) + 1; },
          capture(name, props) { (seen.captures ||= []).push([name, props]); },
          opt_out_capturing() { seen.optedOut = true; },
          startSessionRecording() { seen.recording = "start"; },
          stopSessionRecording() { seen.recording = "stop"; },
        };
        posthogBundleLoader = async () => ({ default: client });
        window.APP_CONFIG.posthogKey = "phc_exactconfig00000000000";
        let imports = 0;
        const realLoader = posthogBundleLoader;
        posthogBundleLoader = async () => { imports += 1; return realLoader(); };

        saveAnalyticsConsent("granted");
        const record = JSON.parse(localStorage.getItem("course_studio_analytics_consent"));
        assert.equal(record.status, "granted");
        assert.equal(record.version, 1);
        assert.match(record.date, /^\d{4}-\d{2}-\d{2}$/);

        await initAnalytics();
        assert.equal(imports, 1);
        assert.equal(seen.key, "phc_exactconfig00000000000");
        const cfg = seen.cfg;
        assert.equal(cfg.api_host, "https://eu.i.posthog.com");
        assert.equal(cfg.ui_host, "https://eu.posthog.com");
        assert.equal(cfg.persistence, "localStorage+cookie");
        assert.equal(cfg.autocapture, true);
        assert.equal(cfg.capture_pageview, false, "the app emits $pageview itself on view changes");
        assert.equal(cfg.capture_pageleave, true);
        assert.equal(cfg.heatmaps, true);
        assert.equal(cfg.maskAllInputs, true);
        assert.equal(cfg.session_recording.maskAllInputs, true);
        assert.equal(cfg.session_recording.blockSelector, ".cm-editor");
        assert.deepEqual(cfg.property_denylist, ["$ip"]);
        assert.equal(cfg.respect_dnt, true);

        state.sbUser = { id: "00000000-0000-0000-0000-000000000001", email: "learner@example.test" };
        identifyAnalyticsUser();
        assert.equal(seen.identify, "00000000-0000-0000-0000-000000000001", "identify uses only the Supabase user id");

        state.view = "map";
        trackAnalyticsView();
        trackAnalyticsView();
        const pageviews = seen.captures.filter(([name]) => name === "$pageview");
        assert.equal(pageviews.length, 1, "one $pageview per view change");
        assert.equal(pageviews[0][1].$current_url, "https://example.test/course-studio");
        state.view = "settings";
        trackAnalyticsView();
        assert.equal(seen.captures.filter(([name]) => name === "$pageview").length, 2);

        trackEvent("lesson_completed", { lesson_id: "m0_s1" });
        assert.deepEqual(seen.captures.at(-1), ["lesson_completed", { lesson_id: "m0_s1" }]);

        setAnalyticsAuthScreens(true);
        assert.equal(seen.recording, "stop", "auth screens are never recorded");
        setAnalyticsAuthScreens(false);
        assert.equal(seen.recording, "start");

        resetAnalyticsUser();
        assert.equal(seen.resets, 1);
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_exactconfig00000000000"})


def test_withdrawing_consent_tears_the_client_down_and_clears_posthog_storage():
    run_browser_js(r"""
        const seen = {};
        const client = {
          init(key, cfg) {},
          identify() {}, reset() { seen.resets = (seen.resets || 0) + 1; },
          capture() {}, opt_out_capturing() { seen.optedOut = true; },
          startSessionRecording() {}, stopSessionRecording() { seen.recordingStopped = true; },
          set_config(cfg) { seen.config = cfg; },
          shutdown() { seen.shutdown = true; },
        };
        posthogBundleLoader = async () => ({ default: client });
        window.APP_CONFIG.posthogKey = "phc_withdrawtest000000000";
        saveAnalyticsConsent("granted");
        await initAnalytics();
        assert.ok(posthogClient, "analytics initialised");

        localStorage.setItem("ph_phc_withdrawtest000000000_posthog", "{}");
        localStorage.setItem("ph_phc_withdrawtest000000000_sessionRecording", "{}");
        localStorage.setItem("course_studio_analytics_consent_copy", "keep");
        document.cookie = "ph_phc_withdrawtest000000000=1; path=/";
        assert.match(document.cookie, /ph_phc_withdrawtest000000000=1/);

        await withdrawAnalyticsConsent();
        assert.equal(seen.optedOut, true, "withdrawal opts out before anything else");
        assert.equal(seen.recordingStopped, true, "withdrawal stops the session recorder");
        assert.equal(seen.config.disable_persistence, true, "withdrawal switches persistence off");
        assert.equal(seen.shutdown, true, "withdrawal shuts the client down so no timer can phone home");
        assert.equal(seen.resets, 1, "withdrawal resets the client");
        assert.equal(posthogClient, null);
        assert.equal(localStorage.getItem("ph_phc_withdrawtest000000000_posthog"), null, "posthog localStorage keys are removed");
        assert.equal(localStorage.getItem("ph_phc_withdrawtest000000000_sessionRecording"), null);
        assert.equal(localStorage.getItem("course_studio_analytics_consent_copy"), "keep", "unrelated keys survive");
        assert.equal(analyticsGranted(), false);
        const record = JSON.parse(localStorage.getItem("course_studio_analytics_consent"));
        assert.equal(record.status, "denied");
        assert.ok(!/ph_/.test(document.cookie), "posthog cookies are cleared");
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_withdrawtest000000000"})


def test_analytics_init_failure_never_blocks_boot():
    run_browser_js(r"""
        // Offline with consent already granted: the bundle import rejects, the app still boots.
        posthogBundleLoader = () => Promise.reject(new Error("offline: bundle fetch failed"));
        window.APP_CONFIG.posthogKey = "phc_bootguard0000000000000";
        saveAnalyticsConsent("granted");
        await initAnalytics();
        assert.equal(posthogClient, null, "no client survives a failed bundle load");
        await grantAnalyticsConsent();
        assert.equal(posthogClient, null, "re-granting offline still leaves no client and no crash");
        trackEvent("lesson_started", {});
        trackAnalyticsView();
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_bootguard0000000000000"})


def test_consent_banner_focuses_the_region_not_a_choice():
    run_browser_js(r"""
        window.APP_CONFIG.posthogKey = "phc_focusgate000000000000";
        const focused = [];
        const banner = document.getElementById("consent-host");
        let allowButton = null;
        banner.querySelector = (selector) => {
          if (selector === "#consent-allow") return (allowButton ||= { onclick: null, focus() { focused.push("allow"); } });
          if (selector === ".consent-banner") return { focus() { focused.push("region"); } };
          return { onclick: null, focus() { focused.push(selector); } };
        };
        renderConsentBanner();
        assert.match(banner.html, /tabindex="-1"/, "the dialog region is focusable");
        assert.deepEqual(focused, ["region"], "initial focus lands on the banner region, never a button");
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_focusgate000000000000"})


def test_denied_choice_stops_everything_until_the_learner_changes_it():
    run_browser_js(r"""
        let imports = 0;
        posthogBundleLoader = () => { imports += 1; throw new Error("denied means no PostHog"); };
        window.APP_CONFIG.posthogKey = "phc_deniedtest000000000000";
        saveAnalyticsConsent("denied");
        assert.equal(readAnalyticsConsent().status, "denied");
        await initAnalytics();
        assert.equal(imports, 0, "a denied learner never loads PostHog");
        renderConsentBanner();
        assert.equal(banner.replaced, 1, "an answered learner sees no banner");
    """, config={"staticMode": False, "assetBase": "/static", "posthogKey": "phc_deniedtest000000000000"})


def test_pages_build_carries_the_posthog_key_privacy_pages_fonts_and_vendor(tmp_path, monkeypatch):
    from scripts import build_gh_pages

    monkeypatch.setattr(build_gh_pages, "OUTPUT", tmp_path / "dist_pages")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "sb_publishable_test")
    monkeypatch.setenv("POSTHOG_KEY", "phc_buildcheck000000000000")
    build_gh_pages.build()
    output = tmp_path / "dist_pages"
    assert "phc_buildcheck000000000000" in (output / "app-config.js").read_text()
    for asset in ("privacy.html", "privacy-content.html", "privacy.js",
                  "vendor/posthog-js.bundle.mjs", "vendor/posthog-js.LICENSE",
                  "vendor/katex/katex.min.css", "vendor/katex/katex.min.js", "vendor/katex/auto-render.min.js",
                  "vendor/supabase-js/supabase.js",
                  "vendor/katex/fonts/KaTeX_Main-Regular.woff2", "vendor/katex/fonts/KaTeX_Size1-Regular.woff2"):
        assert (output / asset).is_file(), asset
    assert len(list((output / "fonts").glob("*.woff2"))) == 7
    assert len(list((output / "fonts").glob("*OFL.txt"))) == 2
    privacy = (output / "privacy.html").read_text()
    assert 'src="./privacy.js"' in privacy and 'href="./style.css"' in privacy
    for path in output.rglob("*"):
        if path.is_file() and path.suffix in {".html", ".js", ".css"}:
            assert "fonts.googleapis.com" not in path.read_text(encoding="utf-8"), path

    monkeypatch.delenv("POSTHOG_KEY")
    monkeypatch.setattr(build_gh_pages, "OUTPUT", tmp_path / "dist_empty")
    build_gh_pages.build()
    config_js = (tmp_path / "dist_empty" / "app-config.js").read_text()
    assert '"posthogKey": ""' in config_js


def test_build_rejects_broken_posthog_keys_and_leaky_csp(tmp_path, monkeypatch):
    import scripts.build_gh_pages as build_gh_pages

    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "sb_publishable_test")
    monkeypatch.setenv("POSTHOG_KEY", "not a posthog key")
    try:
        build_gh_pages.public_config()
        raise AssertionError("an invalid PostHog key must fail the build")
    except ValueError as error:
        assert "POSTHOG_KEY" in str(error)
    monkeypatch.setenv("POSTHOG_KEY", "")

    html = HTML.replace("https://eu-assets.i.posthog.com", "")
    try:
        build_gh_pages.check_public_shell_policy(html)
        raise AssertionError("a CSP without the EU assets host must fail the build")
    except ValueError as error:
        assert "eu-assets.i.posthog.com" in str(error)
    try:
        build_gh_pages.check_public_shell_policy(HTML.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"))
        raise AssertionError("unsafe-inline in script-src must fail the build")
    except ValueError as error:
        assert "unsafe-inline" in str(error)

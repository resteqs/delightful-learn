const CONFIG = window.APP_CONFIG || {};
const STATIC_MODE = CONFIG.staticMode === true;
const ASSET_BASE = CONFIG.assetBase || "/static";
const numberFormat = new Intl.NumberFormat();
// Kept in step with the Local Studio health payload (course_lib/studio_server.py /api/health).
const APP_VERSION = "2.0";

function esc(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character]);
}

function prefGet(key) {
  try {
    const current = localStorage.getItem("course_studio_" + key);
    if (current !== null) return current;
    const legacy = localStorage.getItem("schlossallee_" + key);
    if (legacy !== null) prefSet(key, legacy);
    return legacy;
  } catch (_) {
    return null;
  }
}

function prefSet(key, value) {
  try {
    localStorage.setItem("course_studio_" + key, value);
    return true;
  } catch (_) {
    return false;
  }
}

function prefRemove(key) {
  try {
    localStorage.removeItem("course_studio_" + key);
    localStorage.removeItem("schlossallee_" + key);
  } catch (_) {}
}

function userScope() {
  return state.sbUser?.id ? "u_" + encodeURIComponent(state.sbUser.id) : "local";
}

// Studio pairing: the course website may run code in this studio only after the learner pairs it
// once by pasting the code from the studio's Settings. Same-origin studio pages never need it.
function studioPairCode() {
  return (prefGet("studio_pair_code") || "").trim();
}

function studioPairHeaders(path, body) {
  if (!body || !/^https?:\/\//i.test(path)) return {};
  const code = studioPairCode();
  return code ? { "X-Studio-Token": code } : {};
}

// ---------------------------------------------------------------------------
// Analytics (PostHog, consent-first). Nothing loads, runs or stores before the
// learner taps Allow: the vendored bundle is only imported after consent, and
// withdrawal removes every PostHog key and cookie again.
// ---------------------------------------------------------------------------

const ANALYTICS_CONSENT_VERSION = 1;
const POSTHOG_API_HOST = "https://eu.i.posthog.com";
const POSTHOG_UI_HOST = "https://eu.posthog.com";

// Test seam: the vendored browser bundle (ESM) is imported lazily, only after consent.
let posthogBundleLoader = () => import(ASSET_BASE + "/vendor/posthog-js.bundle.mjs");
let posthogClient = null;
let analyticsAuthScreens = false;
let analyticsTrackedView = null;

function analyticsConfigured() {
  return typeof CONFIG.posthogKey === "string" && CONFIG.posthogKey.length > 0;
}

function readAnalyticsConsent() {
  if (!analyticsConfigured()) return null;
  try {
    const parsed = JSON.parse(prefGet("analytics_consent") || "null");
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version !== ANALYTICS_CONSENT_VERSION) return null;
    if (parsed.status !== "granted" && parsed.status !== "denied") return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function analyticsGranted() {
  return readAnalyticsConsent()?.status === "granted";
}

async function syncAnalyticsConsentToProfile(record) {
  if (!state.sbClient || !state.sbUser) return;
  const user = state.sbUser.id;
  try {
    const res = await timedQuery(state.sbClient.from("profiles").update({ meta: { analytics_consent: record } }).eq("id", user));
    if (!res?.error && state.sbUser?.id === user && state.sbProfile) {
      state.sbProfile.meta = { ...(state.sbProfile.meta || {}), analytics_consent: record };
    }
  } catch (_) {}
}

function saveAnalyticsConsent(status) {
  const record = { status, version: ANALYTICS_CONSENT_VERSION, date: new Date().toISOString().slice(0, 10) };
  prefSet("analytics_consent", JSON.stringify(record));
  void syncAnalyticsConsentToProfile(record);
  return record;
}

// The learner's own device stays the source of truth; the profile copy follows it.
function adoptProfileAnalyticsConsent() {
  if (!state.sbUser || !state.sbProfile) return;
  const fromProfile = state.sbProfile.meta?.analytics_consent;
  const local = readAnalyticsConsent();
  if (!local && fromProfile?.status && fromProfile.version === ANALYTICS_CONSENT_VERSION) {
    prefSet("analytics_consent", JSON.stringify(fromProfile));
  } else if (local) {
    void syncAnalyticsConsentToProfile(local);
  }
}

function analyticsPosthogConfig() {
  return {
    api_host: POSTHOG_API_HOST,
    ui_host: POSTHOG_UI_HOST,
    persistence: "localStorage+cookie",
    autocapture: true,
    // Delightful is a single-page app, so $pageview is emitted on view changes (see render()).
    capture_pageview: false,
    capture_pageleave: true,
    heatmaps: true,
    maskAllInputs: true,
    session_recording: {
      maskAllInputs: true,
      // The code editor is a blocked zone: recordings show a placeholder, never learner code.
      blockSelector: ".cm-editor",
    },
    // Ask the EU cloud to skip the IP address wherever the property would apply.
    property_denylist: ["$ip"],
    respect_dnt: true,
    disable_external_dependency_loading: true,
  };
}

async function initAnalytics() {
  if (!analyticsConfigured() || !analyticsGranted() || posthogClient) return;
  try {
    const mod = await posthogBundleLoader();
    const client = mod?.default || mod?.posthog;
    if (!client?.init) return;
    client.init(CONFIG.posthogKey, analyticsPosthogConfig());
    posthogClient = client;
    identifyAnalyticsUser();
    syncAnalyticsRecording();
  } catch (_) {
    // Offline, a blocked CDN, or a broken bundle: analytics fails alone, the app still boots.
    posthogClient = null;
  }
}

function identifyAnalyticsUser() {
  if (!posthogClient || !analyticsGranted()) return;
  // Only the Supabase user id. Never an email, never a name.
  if (state.sbUser?.id) {
    try { posthogClient.identify(state.sbUser.id); } catch (_) {}
  }
}

function resetAnalyticsUser() {
  if (!posthogClient) return;
  try { posthogClient.reset(); } catch (_) {}
}

function analyticsRecordingShouldRun() {
  return Boolean(posthogClient) && analyticsGranted() && !analyticsAuthScreens;
}

function syncAnalyticsRecording() {
  if (!posthogClient) return;
  try {
    if (analyticsRecordingShouldRun()) posthogClient.startSessionRecording?.();
    else posthogClient.stopSessionRecording?.();
  } catch (_) {}
}

function setAnalyticsAuthScreens(active) {
  if (analyticsAuthScreens === active) return;
  analyticsAuthScreens = active;
  syncAnalyticsRecording();
}

// Auth screens are never recorded: renderAuth() pauses the recorder.
function trackEvent(name, props = {}) {
  if (!posthogClient || !analyticsGranted()) return;
  try { posthogClient.capture(name, props); } catch (_) {}
}

function trackAnalyticsView() {
  if (!posthogClient || !analyticsGranted() || analyticsAuthScreens) return;
  if (state.view === analyticsTrackedView) return;
  analyticsTrackedView = state.view;
  try { posthogClient.capture("$pageview", { $current_url: window.location.href }); } catch (_) {}
}

function clearPostHogStorage() {
  try {
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("ph_")) doomed.push(key);
    }
    doomed.forEach((key) => localStorage.removeItem(key));
    document.cookie.split(";").forEach((entry) => {
      const name = entry.split("=")[0].trim();
      if (name.startsWith("ph_")) {
        document.cookie = name + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax";
      }
    });
  } catch (_) {}
}

async function withdrawAnalyticsConsent() {
  saveAnalyticsConsent("denied");
  const client = posthogClient;
  posthogClient = null;
  analyticsTrackedView = null;
  if (client) {
    // The client must stop, not just be forgotten: a live PostHog keeps its timers and
    // recreates ph_* storage seconds after we clear it. Opt out first so nothing queues,
    // stop the recorder, switch persistence off, then shut the client down before the sweep.
    try { client.opt_out_capturing(); } catch (_) {}
    try { client.stopSessionRecording?.(); } catch (_) {}
    try { client.set_config?.({ disable_persistence: true }); } catch (_) {}
    try { client.reset(); } catch (_) {}
    try { await client.shutdown?.(); } catch (_) {}
  }
  clearPostHogStorage();
  renderConsentBanner();
}

async function grantAnalyticsConsent() {
  saveAnalyticsConsent("granted");
  renderConsentBanner();
  await initAnalytics();
  trackAnalyticsView();
}

function privacyPolicyHref() {
  return ASSET_BASE + "/privacy.html";
}

function renderConsentBanner() {
  const host = document.getElementById("consent-host");
  if (!host) return;
  if (!analyticsConfigured() || readAnalyticsConsent()) {
    host.replaceChildren();
    return;
  }
  // One attention surface at a time: while the onboarding tour is open the banner waits
  // (the tour's close handler calls this again), so the two dialogs never cover each other.
  if (document.querySelectorAll(".course-tour[open]").length) {
    host.replaceChildren();
    return;
  }
  host.innerHTML = `<aside class="consent-banner" role="dialog" aria-labelledby="consent-title" aria-describedby="consent-text" tabindex="-1">
    <div class="consent-copy">
      <h2 id="consent-title">Help us improve Delightful</h2>
      <p id="consent-text">Allow product analytics? We would record which pages you open, your clicks, heatmaps and session replays (text fields and code are hidden), linked to your account ID, never your email. It runs on PostHog in the EU. Nothing loads until you say yes, and you can change your mind in Settings.</p>
      <a class="consent-policy-link" href="${privacyPolicyHref()}">Read our privacy policy</a>
    </div>
    <div class="consent-actions">
      <button type="button" class="btn-tactile pill consent-btn" id="consent-allow">Allow analytics</button>
      <button type="button" class="btn-tactile pill consent-btn" id="consent-deny">No thanks</button>
    </div>
  </aside>`;
  const allow = host.querySelector("#consent-allow");
  const deny = host.querySelector("#consent-deny");
  allow.onclick = () => { playSound("tap"); void grantAnalyticsConsent(); };
  deny.onclick = () => { playSound("tap"); saveAnalyticsConsent("denied"); renderConsentBanner(); };
  // Focus lands on the banner region itself, never on a choice: pressing Enter must not answer the question.
  host.querySelector(".consent-banner")?.focus({ preventScroll: true });
}

function clearUserStorage(purgeUserId = null) {
  ["achievements", "reviewed_cards", "mascot_color", "mascot_accessory", "mascot_shape", "mascot_effect"].forEach(prefRemove);
  if (!purgeUserId) return;
  const scope = "u_" + encodeURIComponent(purgeUserId) + "_";
  try {
    const recoveryScope = "course_studio_recovery:" + encodeURIComponent(purgeUserId) + ":";
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(recoveryScope) || k.startsWith("course_studio_draft_" + scope) || k.startsWith("course_studio_bet_" + scope) || k.startsWith("course_studio_beat_" + scope))) {
        localStorage.removeItem(k);
      }
    }
  } catch (_) {}
}

function loadAchievements() {
  try {
    const values = JSON.parse(prefGet("achievements") || "[]");
    return Array.isArray(values) ? values : [];
  } catch (_) {
    return [];
  }
}

function colorHex(value) {
  return /^#[a-f0-9]{6}$/i.test(value) ? value : "#4f46e5";
}

function unitColor(unit) {
  const color = colorHex(unit.color);
  // Older published copies of Classical RL used a second blue next to Bellman.
  return unit.id === "M2" && color.toLowerCase() === "#0ea5e9" ? "#B78B19" : color;
}

function bannerColor(value) {
  const hex = colorHex(value);
  const channels = hex.slice(1).match(/../g).map((part) => parseInt(part, 16));
  const linear = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const luminance = () => channels.reduce((sum, c, i) => sum + linear(c / 255) * [0.2126, 0.7152, 0.0722][i], 0);
  while (luminance() > 0.181) channels.forEach((c, i) => { channels[i] = Math.floor(c * 0.92); });
  return "#" + channels.map((c) => c.toString(16).padStart(2, "0")).join("");
}

// Recall cards already contain paragraph and line-break markup.
function cardHtml(value) {
  const template = document.createElement("template");
  template.innerHTML = String(value ?? "");
  const allowed = new Set(["P", "BR", "B", "STRONG", "I", "EM", "UL", "OL", "LI", "CODE", "PRE", "SUB", "SUP", "SPAN", "DIV", "BLOCKQUOTE", "HR"]);
  for (const node of template.content.querySelectorAll("*")) {
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || !allowed.has(node.tagName)) {
      node.replaceWith(document.createTextNode(node.textContent));
      continue;
    }
    for (const attr of [...node.attributes]) node.removeAttribute(attr.name);
  }
  return template.innerHTML;
}

function currentStepId() {
  return state.view === "mission" ? activeLessonBeat().stepId : null;
}

function renderPreserving(container, html, selector) {
  const previous = selector ? container.querySelector(selector) : null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = selector ? template.content.querySelector(selector) : null;
  let style;
  if (previous && next) {
    style = next.getAttribute("style");
    next.replaceWith(previous);
  }
  const oldTimer = container.querySelector('#timer-popover[data-open="true"]');
  const newTimer = template.content.querySelector('#timer-popover[data-open="true"]');
  if (oldTimer && newTimer) newTimer.replaceWith(oldTimer);
  container.replaceChildren(template.content);
  if (style && style !== previous.getAttribute("style")) requestAnimationFrame(() => {
    if (!previous.isConnected) return;
    const lessonProgress = previous.closest(".lesson-progress") && !prefersReducedMotion();
    previous.setAttribute("style", style);
    if (lessonProgress) {
      previous.classList.remove("progress-advance");
      requestAnimationFrame(() => previous.classList.add("progress-advance"));
    }
  });
}

const MASCOT_PALETTES = [
  // body is the stored identity (profiles.mascot_color, the style badge); face is how it renders.
  // The default reads brighter on dark surfaces without changing the stored "#4F46E5".
  { id: "indigo", name: "Indigo", body: "#4F46E5", face: "#6366F1", shade: "#4338CA", hi: "#C7D2FE" },
  { id: "emerald", name: "Emerald", body: "#10B981", shade: "#047857", hi: "#A7F3D0" },
  { id: "sky", name: "Sky", body: "#0EA5E9", shade: "#0369A1", hi: "#BAE6FD" },
  { id: "coral", name: "Coral", body: "#F43F5E", shade: "#BE123C", hi: "#FDA4AF" },
  { id: "amber", name: "Amber", body: "#F59E0B", shade: "#B45309", hi: "#FDE68A" },
  { id: "violet", name: "Violet", body: "#8B5CF6", shade: "#6D28D9", hi: "#DDD6FE" },
  { id: "teal", name: "Teal", body: "#14B8A6", shade: "#0F766E", hi: "#99F6E4" },
  { id: "rose", name: "Rose", body: "#EC4899", shade: "#BE185D", hi: "#FBCFE8" },
  { id: "mint", name: "Mint", body: "#6EE7B7", shade: "#10B981", hi: "#ECFDF5" },
  { id: "cobalt", name: "Cobalt", body: "#2563EB", shade: "#1E40AF", hi: "#BFDBFE" },
  { id: "gold", name: "Gold", body: "#EAB308", shade: "#A16207", hi: "#FEF08A" },
  { id: "crimson", name: "Crimson", body: "#DC2626", shade: "#991B1B", hi: "#FECACA" },
  { id: "obsidian", name: "Obsidian", body: "#334155", shade: "#0F172A", hi: "#94A3B8" },
  { id: "glacier", name: "Glacier", body: "#38BDF8", shade: "#0284C7", hi: "#E0F2FE" },
  { id: "sakura", name: "Sakura", body: "#F472B6", shade: "#DB2777", hi: "#FCE7F3" },
  { id: "aurora", name: "Aurora", body: "#2DD4BF", shade: "#0D9488", hi: "#CCFBF1" },
  // Later ranks: colours that were never free, so no existing unlock changes.
  { id: "lime", name: "Lime", body: "#84CC16", shade: "#4D7C0F", hi: "#D9F99D" },
  { id: "tangerine", name: "Tangerine", body: "#F97316", shade: "#C2410C", hi: "#FED7AA" },
  { id: "orchid", name: "Orchid", body: "#C026D3", shade: "#86198F", hi: "#F5D0FE" },
  { id: "sand", name: "Sand", body: "#C8A26B", shade: "#8A6A3B", hi: "#F3E3C3" },
  { id: "copper", name: "Copper", body: "#B45309", shade: "#78350F", hi: "#FCD34D" },
  { id: "lilac", name: "Lilac", body: "#C084FC", shade: "#9333EA", hi: "#F3E8FF" },
];

// Fallback rank rewards, mirroring dopamine.LEVEL_REWARDS (the local server sends the same list).
const DEFAULT_LEVEL_REWARDS = [
  { level: 1, threshold: 0, accessory: "none", shapes: ["cube"], colors: ["indigo", "emerald", "sky"], label: "Classic Cube (Indigo, Emerald & Sky)" },
  { level: 2, threshold: 80, accessory: "headphones", shapes: ["orb"], colors: ["coral", "amber"], label: "Headphones, Orb shape & Coral/Amber" },
  { level: 3, threshold: 180, accessory: "glasses", shapes: [], colors: ["violet", "teal"], label: "Cool Glasses & Violet/Teal" },
  { level: 4, threshold: 300, accessory: "beanie", shapes: ["prism"], colors: ["rose"], label: "Cozy Beanie, Triangle Prism & Rose" },
  { level: 5, threshold: 440, accessory: "gradcap", shapes: [], colors: ["mint"], label: "Graduation Cap & Mint" },
  { level: 6, threshold: 600, accessory: "bowtie", shapes: ["hexagon"], colors: ["cobalt"], label: "Bow Tie, Hexagon shape & Cobalt" },
  { level: 7, threshold: 780, accessory: "visor", shapes: [], colors: ["gold"], label: "Cyber Visor & Gold" },
  { level: 8, threshold: 980, accessory: "wizard", shapes: ["diamond"], colors: ["crimson"], label: "Wizard Hat, Diamond shape & Crimson" },
  { level: 9, threshold: 1200, accessory: "aura", shapes: [], colors: ["obsidian"], label: "Golden Sparkle Aura & Obsidian" },
  { level: 10, threshold: 1450, accessory: "crown", shapes: [], colors: ["lime"], label: "Royal Crown & Lime" },
  { level: 11, threshold: 1750, accessory: "frost_scarf", shapes: [], colors: ["tangerine"], label: "Frost Scarf & Tangerine" },
  { level: 12, threshold: 2100, accessory: "none", shapes: ["star"], colors: ["glacier"], label: "Star shape & Glacier" },
  { level: 13, threshold: 2500, accessory: "detective", shapes: [], colors: ["orchid"], effects: ["sparkle"], label: "Detective Hat, Sparkle & Orchid" },
  { level: 14, threshold: 2950, accessory: "chef_hat", shapes: [], colors: ["sakura"], label: "Chef Hat & Sakura" },
  { level: 15, threshold: 3450, accessory: "none", shapes: ["shield"], colors: [], effects: ["frost"], label: "Shield shape & Frost" },
  { level: 16, threshold: 4000, accessory: "halo", shapes: [], colors: ["sand"], label: "Halo & Sand" },
  { level: 17, threshold: 4600, accessory: "none", shapes: ["capsule"], colors: ["copper"], effects: ["flame"], label: "Capsule shape, Flame & Copper" },
  { level: 18, threshold: 5200, accessory: "astronaut", shapes: [], colors: ["aurora"], label: "Astronaut Helmet & Aurora" },
  { level: 19, threshold: 5850, accessory: "none", shapes: [], colors: ["lilac"], effects: ["orbit"], label: "Orbit & Lilac" },
  { level: 20, threshold: 6500, accessory: "flame_crown", shapes: [], colors: [], effects: ["rainbow"], label: "Flame Crown & Rainbow" },
];
// Rank names mirror dopamine.LEVELS.
const RANK_NAMES = [
  "Random Policy", "Bellman Explorer", "Gradient Tamer", "Advantage Hunter", "Critic Whisperer",
  "Mask Architect", "Trust Region Pilot", "PPO Tactician", "Self-Play Strategist", "Grandmaster",
  "Tabular Master", "Dyna Architect", "Deadly Triad Tamer", "DQN Pioneer", "Entropy Whisperer",
  "Alignment Sage", "Self-Play Titan", "League Champion", "Deep RL Virtuoso", "RL Legend",
];
const ACCESSORY_NAMES = {
  none: "Classic", headphones: "Headphones", glasses: "Cool Glasses", beanie: "Cozy Beanie", gradcap: "Grad Cap",
  bowtie: "Bow Tie", visor: "Cyber Visor", wizard: "Wizard Hat", aura: "Sparkle Aura", crown: "Royal Crown",
  frost_scarf: "Frost Scarf", astronaut: "Astronaut Helmet", chef_hat: "Chef Hat", detective: "Detective Hat",
  halo: "Halo", flame_crown: "Flame Crown",
};
const MASCOT_SHAPES = [
  { id: "cube", name: "Cube" },
  { id: "orb", name: "Orb" },
  { id: "prism", name: "Prism" },
  { id: "hexagon", name: "Hexagon" },
  { id: "diamond", name: "Diamond" },
  { id: "star", name: "Star" },
  { id: "shield", name: "Shield" },
  { id: "capsule", name: "Capsule" },
];
const MASCOT_EFFECTS = [
  { id: "none", name: "No aura" },
  { id: "sparkle", name: "Sparkle" },
  { id: "frost", name: "Frost" },
  { id: "flame", name: "Flame" },
  { id: "orbit", name: "Orbit" },
  { id: "rainbow", name: "Rainbow" },
];
// Mirrors dopamine.SHOP_ITEMS, DAILY_GOALS and the streak milestones exactly.
const SHOP_ITEMS = {
  streak_freeze: { cost: 45, label: "Streak Freeze" },
  frost_scarf: { cost: 70, label: "Frost Scarf" },
  chef_hat: { cost: 105, label: "Chef Hat" },
  astronaut: { cost: 165, label: "Astronaut Helmet" },
  flame_crown: { cost: 240, label: "Flame Crown" },
  effect_frost: { cost: 90, label: "Frost Effect" },
  effect_flame: { cost: 140, label: "Flame Effect" },
  effect_rainbow: { cost: 215, label: "Rainbow Effect" },
};
const DEFAULT_DAILY_GOAL = 50;
const DAILY_GOALS = [30, DEFAULT_DAILY_GOAL, 100, 150];
const DAILY_GOAL_TIERS = [[2100, 150], [600, 100], [0, DEFAULT_DAILY_GOAL]];
const STARTING_GEMS = 20;
const GEMS_PER_WIN = 1;

function dailyGoalForXp(xp) {
  return DAILY_GOAL_TIERS.find(([threshold]) => xp >= threshold)?.[1] ?? DEFAULT_DAILY_GOAL;
}

function dailyGoalGems(target) {
  return 10 + 5 * Number(target >= 100) + 5 * Number(target >= 150);
}
// Invite codes use generate_invite_code's alphabet: no 0/O or 1/I, so "INVALID" never parses.
const INVITE_CODE_RE = /^[A-HJ-NP-Z2-9]{6,8}$/;
const STREAK_MILESTONES = [3, 7, 14, 30];
const MAX_STREAK_FREEZES = 2;
const MAX_BOOST_TOKENS = 10;
const BOOST_MINUTES = 15;
const PREDICTION_MIN_LENGTH = 8;
const BOOST_PCTS = [150, 200, 300];  // Bronze 1.5x, Silver and token boosts 2x, Gold 3x
const PENDING_LINKS_KEY = "dl_pending_links";

const DEMO_SQUAD = [
  { id: "demo-1", username: "lena", display_name: "Lena", mascot_color: "#10B981", mascot_accessory: "headphones", mascot_shape: "orb", mascot_effect: "sparkle", xp: 145, weekly_xp: 95, streak_days: 4, streak_on_ice: false, current_step_id: "" },
  { id: "demo-2", username: "max", display_name: "Max", mascot_color: "#F43F5E", mascot_shape: "star", xp: 95, weekly_xp: 60, streak_days: 3, streak_on_ice: true, current_step_id: "" },
  { id: "demo-3", username: "jonas", display_name: "Jonas", mascot_color: "#F59E0B", mascot_accessory: "glasses", mascot_shape: "hexagon", mascot_effect: "flame", xp: 260, weekly_xp: 120, streak_days: 6, streak_on_ice: false, current_step_id: "" },
  { id: "demo-4", username: "sofia", display_name: "Sofia", mascot_color: "#38BDF8", mascot_accessory: "frost_scarf", mascot_shape: "capsule", mascot_effect: "frost", xp: 40, weekly_xp: 40, streak_days: 2, streak_on_ice: false, current_step_id: "" },
];

const state = {
  data: null,
  view: "map", // "map" | "mission" | "drill" | "settings" | "shop" | "league" | "friends" | "courses"
  // The section Settings was opened over. Settings is a surface on top of a section, so the header keeps
  // presenting that section (tabs, highlights, the Today button) while Settings is open.
  viewBehindSettings: null,
  districtIdx: 0,
  beatIdx: 0,
  lesson: null,
  selectedMcq: Object.create(null),
  hintState: Object.create(null),
  stepFeedback: Object.create(null),
  labCache: Object.create(null),
  // Anki Cards session state
  drillCards: [],
  drillIdx: 0,
  drillRevealed: false,
  drillSessionXp: 0,
  drillGoodCount: 0,
  drillCombo: 0,
  drillMood: "thinking",
  masteryOpen: false,
  // Inline End-of-Unit Recall Sprint state (per district id)
  unitSprint: Object.create(null),
  combo: 0,
  // theme-init.js owns the preference (light, dark or system) and sets data-theme before first paint.
  theme: window.DLTheme?.resolved() || "dark",
  mascotColor: prefGet("mascot_color") || "#4F46E5",
  mascotAccessory: prefGet("mascot_accessory") || "none",
  mascotShape: prefGet("mascot_shape") || "cube",
  mascotEffect: prefGet("mascot_effect") || "none",
  achievements: loadAchievements(),
  timer: { mode: "focus", total: 1500, left: 1500, running: false, interval: null, popoverOpen: false, cycle: 0 },
  sbClient: null,
  sbUser: null,
  sbProfile: null,
  passwordRecovery: false,
  authNotice: null,
  friends: [],
  friendRequests: { incoming: [], outgoing: [] },
  friendToken: "",
  demoSquadOn: prefGet("demo_squad") === "1",
  modalOpen: false,
  inFlight: false,
  course: null,
  courses: [],
  progress: null,
  pendingLinks: null,
  // Friends only, this week only: learners never see strangers from the course.
  leaderboard: { timeframe: "week", scope: "friends", entries: null, loading: false },
};

const BADGE_METALS = ["bronze", "silver", "gold"];
const ACHIEVEMENT_BADGES = [
  ["First Move", "Complete lesson steps", "star", "steps", "steps", [["first_step", 1, 15], ["first_move_silver", 10, 30], ["first_move_gold", 30, 60]]],
  ["On a Roll", "Get answers right in a row", "flame", "combo", "correct in a row", [["combo_3", 3, 20], ["combo_5", 5, 35], ["combo_gold", 8, 65]]],
  ["Code Cracker", "Pass code exercises", "code", "code", "exercises", [["code_cracker", 1, 30], ["code_cracker_silver", 3, 45], ["code_cracker_gold", 8, 75]]],
  ["Lab Explorer", "Complete hands-on labs", "sliders", "labs", "labs", [["lab_explorer", 1, 25], ["lab_explorer_silver", 3, 40], ["lab_explorer_gold", 5, 70]]],
  ["Card Shark", "Review different flashcards", "cards", "cards", "cards", [["card_shark", 10, 25], ["card_shark_silver", 30, 45], ["card_shark_gold", 60, 75]]],
  ["Style Icon", "Customize parts of your Kubo’s look", "gift", "style", "customized slots", [["style_icon", 1, 15], ["style_icon_silver", 2, 25], ["style_icon_gold", 4, 45]]],
  ["Unit Complete", "Finish course units", "crown", "units", "units", [["district_clear", 1, 40], ["district_clear_silver", 3, 55], ["district_clear_gold", 6, 85]]],
  ["Course Mastery", "Complete the course", "target", "course", "steps", [["course_bronze", 25, 25], ["halfway_hero", 50, 50], ["full_mastery", 100, 100]]],
  ["PPO Master", "Complete steps in PPO Deep Dive", "bolt", "M4", "steps", [["ppo_bronze", 25, 20], ["ppo_silver", 60, 40], ["ppo_boss", 100, 75]]],
  ["Study Streak", "Keep your study streak going", "flame", "streak", "days", [["streak_3", 3, 25], ["streak_7", 7, 50], ["streak_gold", 21, 90]]],
  ["Saved on Ice", "Protect missed days with Streak Freezes", "snow", "freezes", "days protected", [["ice_saver", 1, 30], ["ice_saver_silver", 3, 45], ["ice_saver_gold", 7, 70]]],
  ["Booster Pro", "Activate XP Boosts", "bolt", "boosts", "boosts", [["booster_pro", 1, 30], ["booster_pro_silver", 4, 45], ["booster_pro_gold", 10, 70]]],
  ["Social Butterfly", "Connect with friends", "users", "friends", "friends", [["social_butterfly", 1, 25], ["social_butterfly_silver", 3, 35], ["social_butterfly_gold", 6, 55]]],
  ["Classical Scholar", "Complete steps in Classical RL", "book", "M6", "steps", [["classical_bronze", 25, 15], ["classical_silver", 60, 30], ["classical_scholar", 100, 50]]],
  ["Beyond PPO", "Complete steps in Deep RL Evolution", "target", "M7", "steps", [["beyond_ppo_bronze", 25, 20], ["beyond_ppo_silver", 60, 35], ["beyond_ppo", 100, 60]]],
  ["Monopoly Scaler", "Complete steps in Scaling Monopoly", "crown", "M8", "steps", [["monopoly_bronze", 25, 20], ["monopoly_silver", 60, 40], ["monopoly_scaler", 100, 75]]],
].map(([title, desc, icon, metric, unit, tiers]) => ({
  title, desc, icon, metric, unit,
  tiers: tiers.map(([id, target, gems], rank) => ({ id, target, xp: gems, title, desc, metal: BADGE_METALS[rank] })),
}));
const ACHIEVEMENT_DEFS = ACHIEVEMENT_BADGES.flatMap((badge) => badge.tiers);
const ACHIEVEMENT_HIGHER = new Map(ACHIEVEMENT_BADGES.flatMap(({ tiers }) =>
  tiers.map((tier, index) => [tier.id, tiers.slice(index + 1).map(({ id }) => id)])));

function paletteForColor(hex) {
  return MASCOT_PALETTES.find((p) => p.body.toLowerCase() === String(hex || "").toLowerCase()) || MASCOT_PALETTES[0];
}

function paletteFace(p) {
  return p.face || p.body;
}

function applyUserMascotColor(hex) {
  const p = paletteForColor(hex);
  state.mascotColor = p.body;
  prefSet("mascot_color", p.body);
  document.documentElement.style.setProperty("--mascot-body", paletteFace(p));
  document.documentElement.style.setProperty("--mascot-shade", p.shade);
  document.documentElement.style.setProperty("--mascot-highlight", p.hi);
}
applyUserMascotColor(state.mascotColor);
// Follow theme changes from Settings, another tab or the OS (preference "system").
window.DLTheme?.onChange((resolved) => {
  state.theme = resolved;
  activeEditor?.setTheme();
  // The neutral Current face depends on the active accent, which differs between light and dark.
  document.querySelector(".path-layout")?.classList.toggle("cur-neutral", accentNearDoneGold());
  // The OS flipped while the preference is "system": swap the header toggle's icon in place.
  const themeTop = document.getElementById("btn-theme-top");
  if (themeTop) {
    themeTop.outerHTML = themeButtonHtml("btn-theme-top", "theme-top-button");
    document.getElementById("btn-theme-top").onclick = () => toggleTheme();
  }
});

// Rank Rewards: Levels Unlock Kubo Customizations (Gems can unlock shop cosmetics early)
function levelRewards() {
  const g = state.data && state.data.gamification;
  const served = g?.level_rewards?.filter((r) => Object.hasOwn(ACCESSORY_NAMES, r.accessory));
  return served?.length >= DEFAULT_LEVEL_REWARDS.length ? served : DEFAULT_LEVEL_REWARDS;
}

function currentXp() {
  return (state.data && state.data.gamification.xp) || 0;
}

function ownedCosmetics() {
  const owned = state.data?.gamification?.unlocked_cosmetics;
  return new Set(Array.isArray(owned) ? owned : []);
}

function rewardFor(kind, id) {
  return levelRewards().find((r) => (kind === "accessory" ? r.accessory === id : (r[kind] || []).includes(id))) || null;
}

function isAccessoryUnlocked(acc) {
  if (!Object.hasOwn(ACCESSORY_NAMES, acc)) return false;
  if (acc === "none") return true;
  if (ownedCosmetics().has(acc)) return true;
  const r = rewardFor("accessory", acc);
  return Boolean(r && currentXp() >= r.threshold);
}

function isShapeUnlocked(shapeId) {
  if (!MASCOT_SHAPES.some((x) => x.id === shapeId)) return false;
  if (ownedCosmetics().has(shapeId) || ownedCosmetics().has(`shape_${shapeId}`)) return true;
  const r = rewardFor("shapes", shapeId);
  return !r || currentXp() >= r.threshold;
}

function shapeUnlockReward(shapeId) {
  return rewardFor("shapes", shapeId) || levelRewards()[0];
}

function equippedShape() {
  return isShapeUnlocked(state.mascotShape) ? state.mascotShape : "cube";
}

function applyUserShape(shape) {
  state.mascotShape = MASCOT_SHAPES.some((x) => x.id === shape) ? shape : "cube";
  prefSet("mascot_shape", state.mascotShape);
}

function isColorUnlocked(paletteId) {
  if (ownedCosmetics().has(paletteId) || ownedCosmetics().has(`color_${paletteId}`)) return true;
  const r = rewardFor("colors", paletteId);
  return !r || currentXp() >= r.threshold;
}

function colorUnlockLevel(paletteId) {
  const r = rewardFor("colors", paletteId);
  return r ? r.level : 1;
}

function isEffectUnlocked(effectId) {
  if (!MASCOT_EFFECTS.some((x) => x.id === effectId)) return false;
  if (effectId === "none" || ownedCosmetics().has(`effect_${effectId}`) || ownedCosmetics().has(effectId)) return true;
  const r = rewardFor("effects", effectId);
  return Boolean(r && currentXp() >= r.threshold);
}

function effectUnlockReward(effectId) {
  return rewardFor("effects", effectId);
}

function equippedEffect() {
  return isEffectUnlocked(state.mascotEffect) ? state.mascotEffect : "none";
}

function applyUserEffect(effect) {
  state.mascotEffect = MASCOT_EFFECTS.some((x) => x.id === effect) ? effect : "none";
  prefSet("mascot_effect", state.mascotEffect);
}

// Every accessory once, in rank order, with the rank that unlocks it.
function accessoryCatalog() {
  const seen = new Set();
  return levelRewards().filter((r) => !seen.has(r.accessory) && seen.add(r.accessory));
}

function nextUnlock() {
  return levelRewards().find((r) => currentXp() < r.threshold) || null;
}

function equippedAccessory() {
  return isAccessoryUnlocked(state.mascotAccessory) ? state.mascotAccessory : "none";
}

function applyUserAccessory(acc) {
  const valid = Object.hasOwn(ACCESSORY_NAMES, acc) ? acc : "none";
  state.mascotAccessory = valid;
  prefSet("mascot_accessory", valid);
}

// Crisp Single-Weight Icons
const ICONS = {
  keyboard: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8"/></svg>`,
  close: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  check: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`,
  star: `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5 14.9 8.6l6.6.9-4.8 4.6 1.2 6.6L12 17.5l-5.9 3.2 1.2-6.6-4.8-4.6 6.6-.9L12 2.5Z"/></svg>`,
  play: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11-6.86a1 1 0 0 0 0-1.7l-11-6.86A1 1 0 0 0 8 5.14z"/></svg>`,
  pause: `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
  reset: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  settings: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="m10 3-.7 2.3-2 .9-2.2-1-1.9 3.2 1.7 1.7v2.3l-1.7 1.7 1.9 3.2 2.2-1 2 .9.7 2.3h4l.7-2.3 2-.9 2.2 1 1.9-3.2-1.7-1.7v-2.3l1.7-1.7-1.9-3.2-2.2 1-2-.9L14 3z" transform="translate(0 .6)"/><circle cx="12" cy="12" r="3"/></svg>`,
  flag: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 5c2.2-1.5 4.6-1.5 7 0s4.8 1.5 7 0v8.5c-2.2 1.5-4.6 1.5-7 0s-4.8-1.5-7 0"/></svg>`,
  target: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>`,
  lock: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`,
  gift: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="5" rx="1.5"/><path d="M5 13v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7M12 8v13M12 8S10.5 3 7.8 3.6C6 4 6.3 7 8 8M12 8s1.5-5 4.2-4.4C18 4 17.7 7 16 8"/></svg>`,
  flame: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"/></svg>`,
  bolt: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9z"/></svg>`,
  book: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>`,
  cards: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="14" height="14" rx="2.5"/><path d="M7 7V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-2"/></svg>`,
  code: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>`,
  sliders: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>`,
  flag: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22V4a2 2 0 0 1 2-2h11l-2.5 5L17 12H6"/></svg>`,
  crown: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 18 2-11 5 4 3-6 3 6 5-4 2 11H2Z"/></svg>`,
  clock: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  users: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  hint: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.7.5 1 1.3 1 2.3h6c0-1 .3-1.8 1-2.3A7 7 0 0 0 12 2z"/></svg>`,
  sun: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`,
  moon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>`,
  // Dimensional sun and moon for the theme controls: solid molded faces with an upper-left
  // highlight and a darker lower lip, the same treatment as the header's collectible objects.
  // The sun keeps eight clear tapered rays (never a toothed ring like the settings gear) and the
  // moon is a proper crescent with a small star.
  sun3d: `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><g stroke="#B45309" stroke-width="1.6" stroke-linecap="round"><path d="M12 2.2v2.5M12 19.3v2.5M2.2 12h2.5M19.3 12h2.5M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7"/></g><circle cx="12" cy="12" r="6.6" fill="#FBBF24" stroke="#B45309" stroke-width="1.6"/><path d="M5.9 14a6.6 6.6 0 0 0 12.6 1.7 6.6 6.6 0 0 1-12.6-1.7z" fill="#D97706"/><path d="M7.7 8.5a5.4 5.4 0 0 1 3.6-2.3" stroke="#FDE68A" stroke-width="1.9" fill="none" stroke-linecap="round"/></svg>`,
  moon3d: `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 14.3A9.2 9.2 0 0 1 9.7 3.4a8.3 8.3 0 1 0 10.9 10.9z" fill="#6366F1" stroke="#3730A3" stroke-width="1.6" stroke-linejoin="round"/><path d="M18.6 17.6a8.3 8.3 0 0 1-9.8 1.4 9.2 9.2 0 0 0 9.8-1.4z" fill="#4338CA"/><path d="M7.7 7.3a6.8 6.8 0 0 0-1.3 3" stroke="#C7D2FE" stroke-width="1.7" fill="none" stroke-linecap="round"/><path d="M17.6 4.6l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z" fill="#FDE68A"/></svg>`,
  eye: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.1 5.7A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.3 3.1"/><path d="M6.6 6.9C4 8.6 2.5 12 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/></svg>`,
  mail: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7.5 8 5.5 8-5.5"/></svg>`,
  alert: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.2M12 16.3v.2"/></svg>`,
  info: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7v.2"/></svg>`,
  checkCircle: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.3 12.3 2.6 2.6 4.9-5.3"/></svg>`,
  chevronDown: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  boostPotion: `<svg class="ico-potion" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path class="potion-glass" d="M9.2 2h5.6v2h-1v4.3l5.1 8.3A3.6 3.6 0 0 1 15.8 22H8.2a3.6 3.6 0 0 1-3.1-5.4l5.1-8.3V4h-1z"/><path class="potion-liquid" d="M7.2 14h9.6l1.4 2.4a2.2 2.2 0 0 1-1.9 3.3H7.7a2.2 2.2 0 0 1-1.9-3.3z"/><path class="potion-bolt" d="M12.9 9.2 9.8 14.3h2.3l-.8 4.2 3.4-5.4h-2.4z"/></svg>`,
  chest: `<svg class="ico-chest" width="34" height="34" viewBox="0 0 32 32" aria-hidden="true"><path class="chest-lid" d="M4 14v-3.5A5.5 5.5 0 0 1 9.5 5h13a5.5 5.5 0 0 1 5.5 5.5V14z"/><path class="chest-body" d="M4 14h24v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path class="chest-band" d="M4 14h24v3H4z"/><rect class="chest-lock" x="13.5" y="12" width="5" height="7" rx="1.5"/></svg>`,
  snow: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M4.3 6.5l15.4 11M4.3 17.5l15.4-11"/><path d="m9.5 3.5 2.5 2 2.5-2M9.5 20.5l2.5-2 2.5 2M3.6 10.2l3 .6-.9 3M20.4 13.8l-3-.6.9-3M3.6 13.8l3-.6-.9-3M20.4 10.2l-3 .6.9 3"/></svg>`,
  trophy: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4M12 14v4M8 21h8M9.5 18h5"/></svg>`,
  gem: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h11L22 9l-10 11.5L2 9l4.5-5.5Z"/><path d="M2 9h20M9.5 3.5 8 9l4 11.5L16 9l-1.5-5.5"/></svg>`,
  link: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13.5a4.5 4.5 0 0 0 6.4.4l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10.5a4.5 4.5 0 0 0-6.4-.4l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>`,
  chevronRight: `<svg class="unlock-chev" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>`,
  chevronLeft: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>`,
};

// Game objects from the approved style proposal (built into a sprite by illustrations.js). One camera, own-ink
// outlines, fixed colours. `full` adds the hard floor cast for large sizes; small and inline uses are body only.
// The line glyphs stay in ICON_GLYPHS for places that draw a glyph on a face (achievement medals).
const ICON_GLYPHS = { ...ICONS };
function gameObject(name, size = 16, { full = false, cls = "" } = {}) {
  return `<svg class="go go-${name}${cls ? " " + cls : ""}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="#go-${name}${full ? "" : "-b"}"/></svg>`;
}
// The lesson chest as one rigged object: shadow, open lid, base and closed lid are layers drawn in one shared frame
// (tests/objects_build.mjs), so the base never moves and only the lid swings on its back hinge. `open` shows the
// opened state without animation. Older sprites without the rig fall back to the two separate chest objects.
const CHEST_SPARKS = [[-.16, .34, 0], [.12, .44, 90], [-.03, .52, 190], [.2, .3, 300], [-.22, .26, 420], [.06, .38, 540]];
function chestRigHtml(size, { open = false, cls = "" } = {}) {
  const rig = window.DL_GAME_OBJECTS?.chestRig;
  if (!rig) {
    return `<span class="chest-rig chest-rig-fallback${open ? " is-open" : ""}${cls ? " " + cls : ""}" style="--rig-size:${size}px">${gameObject("chest", size, { full: true, cls: "go-chest-closed" })}${gameObject("chest-open", size, { full: true, cls: "go-chest-opened" })}</span>`;
  }
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  const layers = rig.parts.map((part) => `<svg class="rig-layer rig-${part}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="#go-chest-rig-${part}"/></svg>`).join("");
  const sparks = CHEST_SPARKS.map(([dx, rise, delay]) => `<i class="rig-spark" style="--dx:${dx};--rise:${rise};--delay:${delay}ms"></i>`).join("");
  return `<span class="chest-rig${open ? " is-open" : ""}${cls ? " " + cls : ""}" style="--rig-size:${size}px;--hinge-x:${pct(rig.hinge[0])};--hinge-y:${pct(rig.hinge[1])};--mouth-x:${pct(rig.mouth[0])};--mouth-y:${pct(rig.mouth[1])}" aria-hidden="true">${layers}<span class="rig-sparks">${sparks}</span></span>`;
}

// Opens a closed rig in place: the lid lifts and swings back on its hinge, then a few gold sparkles rise out of the
// chest. Resolves once the lid is open, so a reward can fly out of an already open chest.
function openChestRig(rig) {
  if (!rig || rig.classList.contains("is-open")) return Promise.resolve();
  rig.classList.add("is-open");
  if (prefersReducedMotion()) return Promise.resolve();
  rig.classList.add("is-opening");
  return new Promise((resolve) => setTimeout(resolve, 380));
}

if (window.DL_GAME_OBJECTS?.boxes) {
  // Reward icons everywhere they appear (header, stat pills, quests, shop, streak, buttons) become the objects.
  // sizedIcon() still resizes them through the width/height attributes.
  Object.assign(ICONS, {
    gem: gameObject("gem", 16), bolt: gameObject("bolt", 16), flame: gameObject("flame", 16), snow: gameObject("ice", 16),
    boostPotion: gameObject("flask", 22), chest: gameObject("chest", 34), trophy: gameObject("trophy", 16),
    book: gameObject("book", 18), cards: gameObject("cards", 18), users: gameObject("users", 18),
    settings: gameObject("gear", 22), clock: gameObject("clock", 16), sliders: gameObject("sliders", 18),
    star: gameObject("star", 18), target: gameObject("target", 20),
    code: gameObject("code", 18), hint: gameObject("hint", 17), gift: gameObject("chest", 18),
  });
}

// Expressive Kubo Mascot (Clean Mouth Swap + Rank Accessories)
function accessoryLayers(acc) {
  if (acc === "aura") {
    const spark = (cls, x, y, r) =>
      `<path class="kubo-aura-spark ${cls}" d="M${x} ${y - r}l${r * 0.3} ${r * 0.7} ${r * 0.7} ${r * 0.3}-${r * 0.7} ${r * 0.3}-${r * 0.3} ${r * 0.7}-${r * 0.3}-${r * 0.7}-${r * 0.7}-${r * 0.3} ${r * 0.7}-${r * 0.3}Z" fill="#FBBF24"/>`;
    return {
      back: `<g class="kubo-aura">
          <ellipse cx="32" cy="31" rx="31" ry="28" fill="#FBBF24" opacity="0.16"/>
          <ellipse cx="32" cy="31" rx="27.5" ry="24.5" stroke="#FBBF24" stroke-width="1.6" stroke-dasharray="2 4" stroke-linecap="round" opacity="0.8"/>
        </g>
        ${spark("s1", 5, 12, 3.4)}${spark("s2", 59, 15, 2.8)}${spark("s3", 58, 45, 3)}${spark("s4", 6, 44, 2.4)}`,
      front: "",
      head: false,
    };
  }
  if (acc === "headphones") {
    return {
      back: "",
      front: `<path d="M10.5 26C10.5 1.5 53.5 1.5 53.5 26" stroke="#71778a" stroke-width="5" stroke-linecap="round" fill="none"/><path d="M10.5 26C10.5 1.5 53.5 1.5 53.5 26" stroke="#27272A" stroke-width="3.4" stroke-linecap="round" fill="none"/>
        <rect x="4.5" y="21" width="8.5" height="15" rx="3.8" fill="#27272A"/>
        <rect x="6.6" y="23.4" width="4.3" height="10.2" rx="2.1" fill="#F43F5E"/>
        <rect x="51" y="21" width="8.5" height="15" rx="3.8" fill="#27272A"/>
        <rect x="53.1" y="23.4" width="4.3" height="10.2" rx="2.1" fill="#F43F5E"/>`,
      head: true,
    };
  }
  if (acc === "glasses") {
    return {
      back: "",
      front: `<g class="kubo-glasses">
          <path d="M16.5 28.4 10 26.6M47.5 28.4 54 26.6" stroke="#18181B" stroke-width="2" stroke-linecap="round"/>
          <rect x="16" y="24.6" width="15" height="11.4" rx="4.4" fill="#18181B" fill-opacity="0.82" stroke="#18181B" stroke-width="2"/>
          <rect x="33" y="24.6" width="15" height="11.4" rx="4.4" fill="#18181B" fill-opacity="0.82" stroke="#18181B" stroke-width="2"/>
          <path d="M31 28.6c.7-.9 1.3-.9 2 0" stroke="#18181B" stroke-width="2" stroke-linecap="round" fill="none"/>
          <path d="M19 27.6l4.2-.1M36 27.6l4.2-.1" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" opacity="0.75"/>
        </g>`,
      head: false,
    };
  }
  if (acc === "gradcap") {
    return {
      back: "",
      front: `<path d="M21 9.5v5.2c0 2.6 22 2.6 22 0V9.5" fill="#1F2937"/>
        <path d="M32 1 52.5 7.6 32 14.2 11.5 7.6Z" fill="#26324a" stroke="#8794af" stroke-width="1.3" stroke-linejoin="round"/>
        <path d="M32 7.6 50 8.4v8" stroke="#F59E0B" stroke-width="1.6" stroke-linecap="round" fill="none"/>
        <circle cx="50" cy="17.4" r="1.9" fill="#F59E0B"/>`,
      head: true,
    };
  }
  if (acc === "crown") {
    return {
      back: "",
      front: `<path d="M19.5 13.5 21.8 3.5 27.6 9 32 1.5 36.4 9 42.2 3.5 44.5 13.5Z" fill="#F59E0B" stroke="#B45309" stroke-width="1.5" stroke-linejoin="round"/>
        <circle cx="32" cy="9.6" r="1.6" fill="#F43F5E"/>
        <circle cx="25" cy="11" r="1.1" fill="#38BDF8"/>
        <circle cx="39" cy="11" r="1.1" fill="#38BDF8"/>`,
      head: true,
    };
  }
  if (acc === "beanie") {
    return {
      back: "",
      front: `<path d="M15 14C15 2.5 49 2.5 49 14Z" fill="#2563EB"/>
        <path d="M24 6.5c-.6 2.4-.8 4.8-.6 7.5M32 4.6v9.4M40 6.5c.6 2.4.8 4.8.6 7.5" stroke="#1E40AF" stroke-width="1.4" stroke-linecap="round" fill="none"/>
        <rect x="13" y="12" width="38" height="6.5" rx="3.25" fill="#1E40AF"/>
        <circle cx="32" cy="3.4" r="3.4" fill="#F8FAFC"/>`,
      head: true,
    };
  }
  if (acc === "bowtie") {
    return {
      back: "",
      front: `<path d="M31 47.4 22.6 42.8v9.2Z M33 47.4l8.4-4.6v9.2Z" fill="#E11D48" stroke="#9F1239" stroke-width="1.2" stroke-linejoin="round"/>
        <rect x="29.6" y="45.1" width="4.8" height="4.6" rx="1.4" fill="#9F1239"/>`,
      head: false,
    };
  }
  if (acc === "visor") {
    return {
      back: "",
      front: `<rect x="12" y="24.2" width="40" height="11.6" rx="5.8" fill="#0EA5E9" fill-opacity="0.55" stroke="#0369A1" stroke-width="1.6"/>
        <path d="M16.5 27.6h12" stroke="#E0F2FE" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/>`,
      head: false,
    };
  }
  if (acc === "wizard") {
    return {
      back: "",
      front: `<path d="M33 -5 46.5 13.2H17.5Z" fill="#6D28D9" stroke="#a688e4" stroke-width="1.3" stroke-linejoin="round"/>
        <ellipse cx="32" cy="13.4" rx="19" ry="3.3" fill="#553294" stroke="#a688e4" stroke-width="1"/>
        <path d="M30 3.6l.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3Z" fill="#FBBF24"/>`,
      head: true,
    };
  }
  if (acc === "frost_scarf") {
    return {
      back: "",
      front: `<g class="kubo-scarf">
          <path d="M11.5 42.6c12.4 5.4 28.6 5.4 41 0v5.8c-12.4 5.4-28.6 5.4-41 0Z" fill="#38BDF8" stroke="#0369A1" stroke-width="1.3" stroke-linejoin="round"/>
          <path d="M18 46.2v3.4M24 47.6v3.4M30 48.2v3.4M36 48.2v3.4M42 47.6v3.4M48 46.2v3.4" stroke="#E0F2FE" stroke-width="1.2" stroke-linecap="round" opacity="0.85"/>
          <path d="M40.5 48.6 43.4 58h5.4l-2.6-10.4Z" fill="#0EA5E9" stroke="#0369A1" stroke-width="1.3" stroke-linejoin="round"/>
          <path d="M44.6 58v1.6M47.4 58v1.6" stroke="#0369A1" stroke-width="1.1" stroke-linecap="round"/>
        </g>`,
      head: false,
    };
  }
  if (acc === "astronaut") {
    return {
      back: `<rect x="14.5" y="49" width="35" height="6.4" rx="3.2" fill="#CBD5E1" stroke="#64748B" stroke-width="1.2"/>`,
      front: `<g class="kubo-helmet">
          <circle cx="32" cy="29.5" r="27.5" fill="#BAE6FD" fill-opacity="0.16" stroke="#E2E8F0" stroke-width="2.6"/>
          <circle cx="32" cy="29.5" r="27.5" stroke="#64748B" stroke-width="0.8" opacity="0.55"/>
          <path d="M13.6 19.6C17.4 12 24 7.8 31.5 7.2" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round" fill="none" opacity="0.8"/>
          <path d="M51.4 37.6c-1 2.8-2.6 5.2-4.6 7.2" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" fill="none" opacity="0.55"/>
          <circle cx="50.5" cy="12.5" r="2.1" fill="#F43F5E"/>
        </g>`,
      head: false,
    };
  }
  if (acc === "chef_hat") {
    return {
      back: "",
      front: `<rect x="19.5" y="9.6" width="25" height="5.6" rx="1.6" fill="#F8FAFC" stroke="#94A3B8" stroke-width="1.2"/>
        <path d="M21 10.4c-5.6-.4-7.2-7.8-1.8-9.6 1.4-4.4 7.6-5 9.6-1.4 2.2-3.8 6.8-3.8 9 0 2.6-3.2 8.4-2 9 2.6 4.6 2.6 2.6 8.8-1.8 8.4Z" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.2" stroke-linejoin="round"/>
        <path d="M27 5.8v4.2M32 4.6v5.4M37 5.8v4.2" stroke="#CBD5E1" stroke-width="1.2" stroke-linecap="round"/>`,
      head: true,
    };
  }
  if (acc === "detective") {
    return {
      back: "",
      front: `<path d="M16 14.6C16 3.2 48 3.2 48 14.6Z" fill="#92400E" stroke="#78350F" stroke-width="1.3" stroke-linejoin="round"/>
        <path d="M20.5 9.6h23M27 6v8.4M37 6v8.4" stroke="#F59E0B" stroke-width="1" opacity="0.65"/>
        <path d="M9.5 15.6c4.4-2.8 10.4-2.4 14.6-.4M54.5 15.6c-4.4-2.8-10.4-2.4-14.6-.4" stroke="#78350F" stroke-width="3.2" stroke-linecap="round" fill="none"/>
        <path d="M19.4 14 17 22.6M44.6 14 47 22.6" stroke="#92400E" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="32" cy="3.8" r="1.9" fill="#78350F"/>`,
      head: true,
    };
  }
  if (acc === "halo") {
    return {
      back: "",
      front: `<g class="kubo-halo">
          <ellipse cx="32" cy="1.6" rx="13.5" ry="3.8" stroke="#F59E0B" stroke-width="3" fill="none"/>
          <ellipse cx="32" cy="1.6" rx="13.5" ry="3.8" stroke="#FEF3C7" stroke-width="1" fill="none"/>
        </g>`,
      head: true,
    };
  }
  if (acc === "flame_crown") {
    const flame = (x, y, fill) => `<path d="M${x} ${y}c-2.4-2.6-1.6-5.6.6-7.6.2 2.2 1.9 3.1 1.7 5.3-.2 1.5-1.2 2.3-2.3 2.3Z" fill="${fill}"/>`;
    return {
      back: "",
      front: `<path d="M19 14.2 20.8 5.6 26 9.6 29.4 2.6 32.6 8.4 35.8 2.6 39 9.6 43.2 5.6 45 14.2Z" fill="#F97316" stroke="#C2410C" stroke-width="1.4" stroke-linejoin="round"/>
        ${flame(20.2, 5.4, "#FDE047")}${flame(29, 2.6, "#FBBF24")}${flame(35.4, 2.6, "#FBBF24")}${flame(42.6, 5.4, "#FDE047")}
        <rect x="19" y="11.8" width="26" height="3" rx="1.5" fill="#C2410C"/>
        <circle cx="32" cy="10.6" r="1.6" fill="#FDE047"/>`,
      head: true,
    };
  }
  return { back: "", front: "", head: false };
}

// Auras: decorative layers whose motion is transform/opacity only (paused under reduced motion in CSS).
function effectLayers(effect) {
  if (effect === "sparkle") {
    const star = (cls, x, y, r) => `<path class="fx-twinkle ${cls}" d="M${x} ${y - r}l${r * 0.28} ${r * 0.72} ${r * 0.72} ${r * 0.28}-${r * 0.72} ${r * 0.28}-${r * 0.28} ${r * 0.72}-${r * 0.28}-${r * 0.72}-${r * 0.72}-${r * 0.28} ${r * 0.72}-${r * 0.28}Z" fill="#FDE047"/>`;
    return { back: "", front: `<g class="kubo-fx fx-sparkle">${star("t1", 4, 10, 3.6)}${star("t2", 60, 8, 3)}${star("t3", 61, 40, 2.6)}${star("t4", 3, 42, 3)}</g>` };
  }
  if (effect === "frost") {
    const flake = (cls, x, y, r) => `<g class="fx-flake ${cls}" transform="translate(${x} ${y})"><path d="M0 -${r}V${r}M-${r * 0.87} -${r / 2} ${r * 0.87} ${r / 2}M-${r * 0.87} ${r / 2} ${r * 0.87} -${r / 2}" stroke="#7DD3FC" stroke-width="1.3" stroke-linecap="round"/></g>`;
    return {
      back: `<ellipse class="fx-frost-glow" cx="32" cy="31" rx="30" ry="27" fill="#7DD3FC" opacity="0.14"/>`,
      front: `<g class="kubo-fx fx-frost">${flake("f1", 5, 16, 3.4)}${flake("f2", 59, 12, 2.8)}${flake("f3", 60, 42, 3.2)}${flake("f4", 4, 46, 2.6)}</g>`,
    };
  }
  if (effect === "flame") {
    const ember = (cls, x, y, s) => `<path class="fx-ember ${cls}" d="M${x} ${y}c-${s} -${s * 1.2}-${s * 0.7}-${s * 2.6} 0-${s * 3.4} ${s * 0.7} ${s * 0.8} ${s} ${s * 2.2} 0 ${s * 3.4}Z" fill="#FB923C"/>`;
    // Bold tongues behind the body keep the aura legible at 26-36px avatar sizes.
    const tongue = (cls, x, y, w, h, fill) => `<path class="fx-tongue ${cls}" d="M${x} ${y}c-${w * 0.6} 0-${w * 0.7}-${h * 0.5} 0-${h}c${w * 0.7} ${h * 0.5} ${w * 0.6} ${h} 0 ${h}Z" fill="${fill}"/>`;
    return {
      back: `<g class="kubo-fx fx-flame-back">
          <ellipse class="fx-flame-glow" cx="32" cy="46" rx="29" ry="14" fill="#F97316" opacity="0.32"/>
          ${tongue("k1", 9, 54, 9, 26, "#F97316")}${tongue("k2", 53, 54, 9, 26, "#F97316")}
          ${tongue("k3", 14, 52, 6, 17, "#FBBF24")}${tongue("k4", 49, 52, 6, 17, "#FBBF24")}
        </g>`,
      front: `<g class="kubo-fx fx-flame">${ember("e1", 6, 50, 3)}${ember("e2", 58, 48, 2.8)}${ember("e3", 10, 32, 2.4)}${ember("e4", 55, 28, 2.4)}</g>`,
    };
  }
  if (effect === "orbit") {
    return {
      back: `<g transform="translate(32 42) rotate(-14) scale(1 0.34)"><g class="fx-orbit-spin">
          <circle r="29" stroke="#A5B4FC" stroke-width="3.2" stroke-dasharray="5 7" fill="none"/>
          <circle cx="29" cy="0" r="7" fill="#818CF8"/>
        </g></g>`,
      front: `<path class="kubo-fx" d="M3.6 48.4c4 6 18.6 8.6 33.4 5.6 12.2-2.4 21.4-7.6 23.6-13.6" stroke="#A5B4FC" stroke-width="1.3" stroke-linecap="round" fill="none" opacity="0.85"/>`,
    };
  }
  if (effect === "rainbow") {
    const colors = ["#F43F5E", "#F59E0B", "#FDE047", "#22C55E", "#38BDF8", "#8B5CF6"];
    const arcs = colors.map((c, i) => `<circle r="29.5" stroke="${c}" stroke-width="3.4" stroke-dasharray="30.9 154.4" stroke-dashoffset="${(-30.9 * i).toFixed(1)}" fill="none"/>`).join("");
    return { back: `<g transform="translate(32 31)"><g class="fx-rainbow-spin" opacity="0.7">${arcs}</g></g>`, front: "" };
  }
  return { back: "", front: "" };
}

// Each shape: body path, its 3D shade (same path, lower), a specular highlight, and offsets
// that keep the face and head accessories seated on the silhouette.
const SHAPE_GEOMETRY = {
  cube: {
    body: (fill, dy) => `<rect x="9" y="${10 + dy}" width="46" height="40" rx="15" fill="${fill}"/>`,
    hi: "M17 15.5c4-2.5 26-2.5 30 0",
    face: 0, head: 0,
  },
  orb: {
    body: (fill, dy) => `<circle cx="32" cy="${31 + dy}" r="22.5" fill="${fill}"/>`,
    hi: "M20.5 16.5c6-4.6 17-4.6 23 0",
    face: 0, head: -0.5,
  },
  prism: {
    body: (fill, dy) => `<path d="M32 ${7.5 + dy} 57 ${50 + dy}H7Z" fill="${fill}" stroke="${fill}" stroke-width="7" stroke-linejoin="round"/>`,
    hi: "M27.6 15.4c2.4-3.4 6.4-3.4 8.8 0",
    face: 4, head: -3,
  },
  hexagon: {
    body: (fill, dy) => `<path d="M32 ${8 + dy} 51.5 ${19 + dy}v22L32 ${52 + dy} 12.5 ${41 + dy}v-22Z" fill="${fill}" stroke="${fill}" stroke-width="5" stroke-linejoin="round"/>`,
    hi: "M21.5 18.4 32 12.4l10.5 6",
    face: 0, head: -2,
  },
  diamond: {
    body: (fill, dy) => `<rect x="14" y="${13 + dy}" width="36" height="36" rx="10" transform="rotate(45 32 ${31 + dy})" fill="${fill}"/>`,
    hi: "M25.5 13.6c3-3.4 10-3.4 13 0",
    face: 1, head: -3,
  },
  star: {
    body: (fill, dy) => `<path d="${[[32, 8], [40.5, 20.3], [54.8, 24.6], [45.8, 36.5], [46.1, 51.4], [32, 46.5], [17.9, 51.4], [18.2, 36.5], [9.2, 24.6], [23.5, 20.3]]
      .map(([x, y], i) => `${i ? "L" : "M"}${x} ${(y + dy).toFixed(1)}`).join(" ")}Z" fill="${fill}" stroke="${fill}" stroke-width="6" stroke-linejoin="round"/>`,
    hi: "M28.6 15.2c2-2.6 4.8-2.6 6.8 0",
    face: 2, head: -3,
  },
  shield: {
    body: (fill, dy) => `<path d="M32 ${8 + dy} 52.5 ${14 + dy}V${28 + dy}C52.5 ${40 + dy} 44 ${48 + dy} 32 ${52 + dy}C20 ${48 + dy} 11.5 ${40 + dy} 11.5 ${28 + dy}V${14 + dy}Z" fill="${fill}" stroke="${fill}" stroke-width="4" stroke-linejoin="round"/>`,
    hi: "M20 16.4 32 12.6l12 3.8",
    face: 0, head: -2,
  },
  capsule: {
    body: (fill, dy) => `<rect x="13.5" y="${6 + dy}" width="37" height="46" rx="18.5" fill="${fill}"/>`,
    hi: "M22.5 12.6c4.4-3 14.6-3 19 0",
    face: 0, head: -4,
  },
};

function mascotHtml(mood = "idle", size = 56, customColor = null, speaking = false, idAttr = "", accessory = null, shape = null, effect = null, gazeX = 0) {
  // Gaze: -1 looks fully left, +1 fully right. The pupils carry most of the turn and the whole
  // face group leans a little, so Kubo reads as watching something beside him without a redraw.
  const gaze = Math.max(-1, Math.min(1, Number(gazeX) || 0));
  const pal = customColor ? paletteForColor(customColor) : null;
  const colorVars = pal ? `style="--kb:${paletteFace(pal)}; --ks:${pal.shade}; --kh:${pal.hi};"` : "";
  const acc = accessory !== null ? accessory : (customColor ? "none" : equippedAccessory());
  const layers = accessoryLayers(Object.hasOwn(ACCESSORY_NAMES, acc) ? acc : "none");
  const shapeId = shape !== null ? shape : (customColor ? "cube" : equippedShape());
  const geo = SHAPE_GEOMETRY[shapeId] || SHAPE_GEOMETRY.cube;
  const effectRaw = effect !== null ? effect : (customColor ? "none" : equippedEffect());
  const effectId = MASCOT_EFFECTS.some((x) => x.id === effectRaw) ? effectRaw : "none";
  const fx = effectLayers(effectId);
  const shapeFit = {
    cube: [1, 0], orb: [.92, 1], prism: [.84, 2], hexagon: [.91, 1],
    diamond: [.83, 1], star: [.86, 2], shield: [.91, 0], capsule: [.81, 1],
  };
  const [headWidth, headDrop] = shapeFit[shapeId] || shapeFit.cube;
  const headTransform = `translate(32 ${geo.head + headDrop}) scale(${headWidth} 1) translate(-32 0)`;
  const accessoryTransform = layers.head ? headTransform
    : acc === "frost_scarf" ? `translate(32 ${geo.face}) scale(${shapeId === "cube" ? 1 : .83} 1) translate(-32 0)`
    : `translate(0 ${acc === "astronaut" ? 0 : geo.face})`;
  const cubeFacets = shapeId === "cube" ? `<path d="M11 20Q13 10 26 10h15q10 0 13 9l-8-1H20Z" fill="var(--kubo-hi)" opacity=".27"/>
    <path d="M54 19q2 4 2 11v10q-2 12-13 13H26q-7 0-12-5h28q8-2 8-10V25Z" fill="var(--kubo-shade)" opacity=".8"/>` : "";

  const crown = mood === "proud" && !layers.head
    ? `<path d="M21 14 24 6l8 5 8-5 3 8H21Z" fill="#F59E0B" stroke="#B45309" stroke-width="1.6" stroke-linejoin="round"/>`
    : "";

  const restMouth = (mood === "happy" || mood === "proud")
    ? `<path class="kubo-mouth-smile" d="M26 37.5c2 3.2 10 3.2 12 0" stroke="#18181B" stroke-width="2.6" stroke-linecap="round" fill="none"/>`
    : mood === "oops"
      ? `<path class="kubo-mouth-smile" d="M27.5 39.6q2.2-1.6 4.5 0t4.5 0" stroke="#18181B" stroke-width="2.3" stroke-linecap="round" fill="none"/>`
      : mood === "thinking"
        ? `<path class="kubo-mouth-smile" d="M28.5 38.2c1.5 1.8 5.5 1.8 7 0" stroke="#18181B" stroke-width="2.4" stroke-linecap="round" fill="none"/>`
        : `<path class="kubo-mouth-smile" d="M27.5 38c1.6 2.2 7.4 2.2 9 0" stroke="#18181B" stroke-width="2.4" stroke-linecap="round" fill="none"/>`;

  const talkMouth = `<ellipse class="kubo-mouth-talk" cx="32" cy="39" rx="4.2" ry="3.0" fill="#18181B"/>`;

  const warm = mood === "happy" || mood === "proud";
  const eyeY = warm ? 30.6 : 30.2;
  const brows = mood === "oops" ? "M19 24.4q4-1.6 8-.6 M37 20.6q4.6-3.6 9 .2"
    : mood === "thinking" ? "M18 24q4-3 9-2 M37 23q5-4 9-2"
    : "M19 24q4-2 8-1 M37 23q4-1 8 1";
  const eyes = [23.5, 40.5];
  const eyesEl = `<g class="kubo-eyes">
    <g class="kubo-eyes-open">
      ${eyes.map((x) => `<ellipse cx="${x}" cy="${eyeY}" rx="5.2" ry="${warm ? 4.2 : 5.2}" fill="#fff"/>`).join("")}
      <g class="kubo-pupils" transform="translate(${(gaze * 2.4).toFixed(2)} 0)">${eyes.map((x) => `<circle cx="${x}" cy="${eyeY}" r="2.35" fill="#18181B"/>
        <circle cx="${x + 0.8}" cy="${eyeY - 1}" r=".8" fill="#fff"/>`).join("")}</g>
    </g>
    <path class="kubo-lids" d="M19 31q4.5 3 9 0 M36 31q4.5 3 9 0" stroke="#18181B" stroke-width="2.2" stroke-linecap="round"/>
  </g>`;
  const cheeks = `<g class="kubo-cheeks" fill="var(--mascot-cheek)" opacity="${warm ? 0.9 : 0.55}">
    <ellipse cx="18" cy="36.5" rx="${warm ? 3.2 : 2.6}" ry="1.7"/>
    <ellipse cx="46" cy="36.5" rx="${warm ? 3.2 : 2.6}" ry="1.7"/>
  </g>`;

  return `
    <span ${idAttr ? `id="${idAttr}"` : ""} class="kubo-wrap mood-${mood} acc-${acc} shape-${shapeId} fx-${effectId} ${speaking ? "speaking" : ""}" ${colorVars} aria-hidden="true">
      <svg class="kubo-svg" viewBox="0 0 64 60" width="${size}" height="${Math.round(size * 0.94)}" fill="none">
        <g class="kubo-body-group" transform="rotate(${(gaze * 3).toFixed(1)} 32 30)">
          <ellipse class="kubo-shadow" cx="32" cy="56" rx="18" ry="3.5" fill="currentColor" opacity="0.12"/>
          <g class="kubo-actor"><g class="kubo-breath">
          ${fx.back}
          ${layers.back}
          ${geo.body("var(--kubo-shade)", 3)}
          ${geo.body("var(--kubo-body)", 0)}
          ${cubeFacets}
          <path d="${geo.hi}" stroke="var(--kubo-hi)" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0.7"/>
          <g class="kubo-face-group" data-face-y="${geo.face}" transform="translate(${(gaze * 2.2).toFixed(2)} ${geo.face}) rotate(${(gaze * 7).toFixed(1)} 32 30)">
            ${cheeks}
            <path class="kubo-brows" d="${brows}" stroke="#18181B" stroke-width="1.55" stroke-linecap="round"/>
            ${eyesEl}
            <g class="kubo-mouth">${restMouth}${talkMouth}</g>
          </g>
          <g class="kubo-accessory" transform="${accessoryTransform}">${layers.front}</g>
          ${crown ? `<g transform="${headTransform}">${crown}</g>` : ""}
          ${fx.front}
          </g></g>
        </g>
      </svg>
    </span>`;
}

// Loud, Crisp, Always-Unlocked Web Audio Engine
let audioCtx = null;
let audioMaster = null;

window.Delight.setSoundEnabled(() => Boolean(state.data?.gamification.sound_enabled));

function primeAudio() {
  window.Delight.primeAudio();
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      audioCtx = new AC();
      const comp = audioCtx.createDynamicsCompressor();
      audioMaster = audioCtx.createGain();
      audioMaster.gain.value = 0.85;
      audioMaster.connect(comp);
      comp.connect(audioCtx.destination);
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
    return audioCtx;
  } catch (_) {
    return null;
  }
}

window.addEventListener("pointerdown", primeAudio, { passive: true });
window.addEventListener("keydown", primeAudio, { passive: true });

// Load each sound on its first actual use. Rapid repeats can share two players.
const SFX_NAMES = ["tap", "continue", "correct", "combo", "wrong", "code_pass", "achievement", "timer"];
const SFX_VOLUME = { tap: 0.55, continue: 0.75, correct: 0.85, combo: 0.85, wrong: 0.7, code_pass: 0.85, achievement: 0.9, timer: 0.85 };
const sfxPools = new Map();

function sfxNameFor(kind, comboBoost) {
  if (kind === "miss" || kind === "wrong") return "wrong";
  if (kind === "levelup" || kind === "achievement") return "achievement";
  if (kind === "win" || kind === "correct") return comboBoost >= 2 ? "combo" : "correct";
  return SFX_NAMES.includes(kind) ? kind : null;
}

async function playWav(name) {
  if (typeof Audio === "undefined") throw new Error("Audio unavailable");
  const pool = sfxPools.get(name) || [];
  let player = pool.find((audio) => audio.paused);
  if (!player && pool.length < 2) {
    player = new Audio(`${ASSET_BASE}/sfx/${name}.wav`);
    player.volume = SFX_VOLUME[name] ?? 0.8;
    pool.push(player);
    sfxPools.set(name, pool);
  }
  player ??= pool[0];
  try {
    player.currentTime = 0;
    await player.play();
  } catch (error) {
    // An offline or browser-blocked sound can be tried again on the next interaction.
    const index = pool.indexOf(player);
    if (index !== -1) pool.splice(index, 1);
    throw error;
  }
}

function playTone(ctx, freq, startOffset, dur, vol = 0.32, type = "sine", overtone = true) {
  const dest = audioMaster || ctx.destination;
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(vol, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(now);
  osc.stop(now + dur + 0.03);

  if (overtone) {
    const o2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    o2.type = "triangle";
    o2.frequency.setValueAtTime(freq * 2, now);
    g2.gain.setValueAtTime(0.0001, now);
    g2.gain.linearRampToValueAtTime(vol * 0.34, now + 0.009);
    g2.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.6);
    o2.connect(g2);
    g2.connect(dest);
    o2.start(now);
    o2.stop(now + dur * 0.65);
  }
}

// A 20ms filtered noise tick: the fallback tap must never sound like a beep.
function playClick(ctx) {
  const length = Math.round(ctx.sampleRate * 0.02);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  const source = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  source.buffer = buffer;
  filter.type = "lowpass";
  filter.frequency.value = 2400;
  gain.gain.value = 0.18;
  source.connect(filter);
  filter.connect(gain);
  gain.connect(audioMaster || ctx.destination);
  source.start();
}

function playSound(kind = "correct", comboBoost = 0) {
  const delight = window.Delight;
  if (kind === "tap") delight.triggerHaptic("tap");
  if (kind === "correct" || kind === "code_pass") delight.triggerHaptic("correct");
  const missed = kind === "miss" || kind === "wrong";
  if (missed) delight.triggerHaptic("wrong");
  if (state.data && !state.data.gamification.sound_enabled) return;
  if (comboBoost > 0 && (kind === "correct" || kind === "code_pass")) delight.playComboChime(comboBoost);
  const name = sfxNameFor(kind, comboBoost);
  if (!name) return;
  const fallback = () => playWav(name).catch(() => playSynth(kind, comboBoost));
  if (missed) delight.playSoftNudge().then((played) => {
    if (!played && state.data?.gamification.sound_enabled) fallback();
  });
  else fallback();
}

// Web Audio synth fallback (used only if a .wav cannot be played).
async function playSynth(kind = "correct", comboBoost = 0) {
  try {
    const ctx = primeAudio();
    if (!ctx) return;
    if (ctx.state === "suspended") await ctx.resume();
    const shift = Math.pow(1.06, Math.min(comboBoost, 5));

    if (kind === "tap") {
      playClick(ctx);
    } else if (kind === "continue") {
      playTone(ctx, 523.25, 0.00, 0.14, 0.22);
      playTone(ctx, 659.25, 0.06, 0.20, 0.24);
    } else if (kind === "correct" || kind === "win" || kind === "combo") {
      playTone(ctx, 523.25 * shift, 0.00, 0.22, 0.28);
      playTone(ctx, 659.25 * shift, 0.075, 0.26, 0.30);
      playTone(ctx, 783.99 * shift, 0.15, 0.38, 0.32);
    } else if (kind === "code_pass") {
      [523.25, 659.25, 783.99, 987.77, 1046.5].forEach((f, i) =>
        playTone(ctx, f, i * 0.065, 0.36, 0.28)
      );
    } else if (kind === "achievement" || kind === "levelup") {
      [392.0, 523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
        playTone(ctx, f, i * 0.075, i === 4 ? 0.56 : 0.25, 0.30)
      );
    } else if (kind === "timer") {
      [659.25, 880.0, 1046.5].forEach((f, i) => playTone(ctx, f, i * 0.11, 0.46, 0.28));
    } else if (kind === "miss" || kind === "wrong") {
      playTone(ctx, 250, 0.00, 0.15, 0.26, "triangle", false);
      playTone(ctx, 180, 0.095, 0.24, 0.28, "triangle", false);
    }
  } catch (_) {}
}

function prefersReducedMotion() {
  return window.Delight.prefersReducedMotion();
}

function spawnSparkles(anchorEl, count = 14, spread = 1) {
  if (prefersReducedMotion()) return;
  const layer = document.getElementById("fx-layer");
  if (!layer) return;
  const rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: window.innerWidth / 2, top: window.innerHeight - 120, width: 0, height: 0 };
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const colors = ["#22C55E", "#6366F1", "#F59E0B", "#38BDF8", "#F472B6"];

  for (let i = 0; i < count; i++) {
    const el = document.createElement("span");
    el.className = "fx-spark";
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    el.style.background = colors[i % colors.length];
    layer.appendChild(el);
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
    const dist = 42 + Math.random() * 58;
    const dx = Math.cos(angle) * dist * spread;
    const dy = (Math.sin(angle) * dist - 18) * spread;
    const anim = el.animate([
      { transform: "translate(-50%, -50%) scale(0.4) rotate(0deg)", opacity: 1 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1.1) rotate(${120 + i * 25}deg)`, opacity: 1, offset: 0.65 },
      { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + 22}px)) scale(0.2) rotate(${240 + i * 25}deg)`, opacity: 0 },
    ], { duration: 540 + Math.random() * 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" });
    anim.onfinish = () => el.remove();
  }
}

function spawnConfetti(originEl, count = 28) {
  const layer = document.getElementById("fx-layer");
  if (!layer || !originEl || prefersReducedMotion() || !originEl.animate) return;
  const { left, top, width, height } = originEl.getBoundingClientRect();
  const easing = window.Delight.springCurve("bouncy");
  const colors = ["#6366F1", "#22C55E", "#F59E0B", "#38BDF8", "#F472B6"];
  for (let i = 0; i < count; i++) {
    const piece = document.createElement("span");
    piece.className = `fx-confetti shape-${i % 3}`;
    piece.style.left = `${left + width / 2}px`;
    piece.style.top = `${top + height / 2}px`;
    piece.style.backgroundColor = colors[i % colors.length];
    const angle = (i / count) * Math.PI * 2;
    const dx = Math.cos(angle) * (90 + Math.random() * 120);
    const dy = Math.sin(angle) * 65;
    layer.append(piece);
    const animation = piece.animate([
      { transform: "translate(0, 0) scale(.45)", opacity: 1 },
      { transform: `translate(${dx * .7}px, ${dy - 90}px) rotate(180deg) scale(1)`, opacity: 1, offset: .45 },
      { transform: `translate(${dx}px, ${dy + 125}px) rotate(420deg)`, opacity: 0 },
    ], { duration: 700 + Math.random() * 300, easing });
    animation.onfinish = animation.oncancel = () => piece.remove();
  }
}

// First attempts are remembered per check across reopenings and reloads, so reopening a lesson
// can't erase a miss and replaying a check that was already answered earns no first-try credit.
function firstAttemptStore() {
  try {
    const stored = JSON.parse(prefGet(recoveryKey("first_attempts")));
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch (_) {
    return {};
  }
}

function attemptId(beat) {
  return `${beat.stepId}:${beat.beatIndex}`;
}

function isFirstAttempt(beat) {
  return !Object.hasOwn(firstAttemptStore(), attemptId(beat));
}

// fresh: the step wasn't already done before this check. quest: a step check the server can count
// (micro-checks inside a step never reach the server, so they don't move the first-try quest).
function recordLessonCheck(correct, { fresh = true, quest = false } = {}) {
  const lesson = state.lesson;
  const beat = lesson.beats?.[state.beatIdx];
  const id = beat ? attemptId(beat) : null;
  const store = id ? firstAttemptStore() : {};
  const first = !id || !Object.hasOwn(store, id);
  if (first && id) {
    store[id] = Boolean(correct) && fresh;
    prefSet(recoveryKey("first_attempts"), JSON.stringify(store));
  }
  if (first && correct && fresh && quest && !lesson.reviewing) questProgress("first_try");
  // Accuracy counts each check's first attempt only (the stored one, unless this is a review pass).
  lesson.firstAttempts ||= new Map();
  if (!lesson.firstAttempts.has(state.beatIdx)) {
    lesson.firstAttempts.set(state.beatIdx, first || lesson.reviewing ? Boolean(correct) : Boolean(store[id]));
  }
  lesson.correctChecks = correct ? lesson.correctChecks + 1 : 0;
  lesson.bestCombo = Math.max(lesson.bestCombo, lesson.correctChecks);
  // Count fresh checks across lessons so Gold is reachable. Retries and replays do not advance it.
  if (first && fresh && !lesson.reviewing) {
    const key = recoveryKey("badge_answer_streak");
    const streak = readRecovery(key) || { current: 0, best: 0 };
    streak.current = correct ? streak.current + 1 : 0;
    streak.best = Math.max(streak.best, streak.current);
    prefSet(key, JSON.stringify(streak));
    if (!cloudCourse()) checkBadge("combo", streak.best);
  }
}

function lessonComboHtml() {
  const combo = state.lesson.correctChecks;
  return combo >= 2 ? `<span class="lesson-combo">${ICONS.flame} ${numberFormat.format(combo)} correct in a row</span>` : "";
}

function actKubo(el, motion, mood) {
  if (!el) return;
  if (!el.classList.contains(`mood-${mood}`)) {
    const size = Number(el.querySelector(".kubo-svg").getAttribute("width"));
    const template = document.createElement("template");
    template.innerHTML = mascotHtml(mood, size);
    const replacement = template.content.firstElementChild;
    el.replaceWith(replacement);
    el = replacement;
  }
  el.classList.remove("kubo-jump", "kubo-shake", "kubo-react-happy", "kubo-react-oops");
  if (prefersReducedMotion()) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!el.isConnected) return;
    el.classList.add(motion);
    if (motion === "kubo-jump") setTimeout(() => el.isConnected && window.Delight.sparkleRing?.(el), 90);
  }));
}

function kuboJump(el) {
  actKubo(el, "kubo-jump", el?.classList.contains("mood-proud") ? "proud" : "happy");
}

function kuboShake(el) {
  actKubo(el, "kubo-shake", "oops");
}

// Lesson feedback keeps Kubo where it stands: the mood swaps in place and only the face reacts
// (grin and blush, or lifted brows). No hop, tilt or sparkle ring moves him off his spot.
function kuboReact(el, correct) {
  actKubo(el, correct ? "kubo-react-happy" : "kubo-react-oops", correct ? "happy" : "oops");
}

function animateLessonCheck(correct, target, sparkles = 14) {
  if (!target) return;
  const motionClass = correct ? "check-pop" : "nudge-shake";
  target.classList.remove("check-pop", "nudge-shake");
  if (!prefersReducedMotion()) requestAnimationFrame(() => target.classList.add(motionClass));
  kuboReact(target.closest(".lesson-beat")?.querySelector(".kubo-wrap"), correct);
  if (correct) spawnSparkles(target, sparkles);
}

function spawnXpFloat(label, anchorEl) {
  if (prefersReducedMotion()) return;
  const layer = document.getElementById("fx-layer");
  if (!layer) return;
  const rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: window.innerWidth / 2, top: window.innerHeight - 110, width: 0 };
  const el = document.createElement("div");
  el.className = "fx-xp-float";
  el.textContent = label;
  el.style.left = `${rect.left + rect.width / 2}px`;
  el.style.top = `${rect.top - 8}px`;
  layer.appendChild(el);
  const anim = el.animate([
    { transform: "translate(-50%, 6px) scale(0.88)", opacity: 0 },
    { transform: "translate(-50%, -18px) scale(1)", opacity: 1, offset: 0.25 },
    { transform: "translate(-50%, -48px) scale(0.96)", opacity: 0 },
  ], { duration: 920, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" });
  anim.onfinish = () => el.remove();
}

// Plain pills share the polite live region on #toast-container. Error pills carry role="alert"
// so a screen reader speaks them assertively, and stay a little longer to be heard in full.
// Plain pills and notification cards stay text, except gem amounts: those render the 3D gem
// where the word was. Only segments made by gemAmountPart() carry markup; every other segment
// is escaped, so no message can smuggle arbitrary HTML into a pill or a card.
function gemAmountPart(n) { return { gemAmount: n }; }

function messageHtml(parts) {
  return (Array.isArray(parts) ? parts : [parts]).map((part) =>
    part && typeof part === "object" && "gemAmount" in part ? gemAmountHtml(part.gemAmount) : esc(String(part ?? ""))).join("");
}

function toast(msg, kind = "info") {
  const el = document.createElement("div");
  el.className = "toast";
  if (kind === "error") el.setAttribute("role", "alert");
  if (Array.isArray(msg)) el.innerHTML = messageHtml(msg);
  else el.textContent = msg;
  document.getElementById("toast-container").appendChild(el);
  setTimeout(() => fadeToast(el), kind === "error" ? 4600 : 2900);
}

function fadeToast(element) {
  element.classList.add("is-exiting");
  setTimeout(() => element.remove(), 220);
}

// ==================== Delightful notifications ====================
// Cards for things that happened in the world: rewards, friends, timers. Errors, validation and
// confirmations stay plain toast() pills. At most three cards are visible; the rest wait in a
// FIFO queue. A card with the same key replaces the visible or queued one in place, so a boost
// ending while the next one starts is one card, not two.
const NOTIFY_MAX_VISIBLE = 3;
const NOTIFY_TIERS = {
  info: { dwell: 2900, sound: null },
  boost: { dwell: 5000, sound: null },
  milestone: { dwell: 6000, sound: "achievement" },
  social: { dwell: 8000, sound: null },
};

const notifyQueue = [];
const notifyShown = [];

// Icon slot names that exist as game objects. The full/shadow variants only exist for the core
// set; small objects render body only and stay centered in the same 44 px slot.
const NOTIFY_OBJECTS = new Set(["bolt", "gem", "flame", "flask", "trophy", "chest", "ice", "book", "cards",
  "users", "gear", "clock", "sliders", "star", "target", "code", "hint",
  "flask-bronze", "flask-silver", "flask-gold"]);
const NOTIFY_ICON_ALIASES = { crown: "trophy", snow: "ice", gift: "chest" };

function notifyIconName(name, fallback = "trophy") {
  const icon = NOTIFY_ICON_ALIASES[name] || name;
  return NOTIFY_OBJECTS.has(icon) ? icon : fallback;
}

function notifyIconHtml(name) {
  return gameObject(name, 30, { full: Boolean(window.DL_GAME_OBJECTS?.boxes?.[name]?.full) });
}

function notifyCardHtml(item) {
  return `<span class="notification-icon">${notifyIconHtml(item.icon)}</span>
    <span class="notification-copy">
      ${item.kicker ? `<span class="notification-kicker">${esc(item.kicker)}</span>` : ""}
      <span class="notification-title">${messageHtml(item.title)}</span>
      ${item.detail ? `<span class="notification-detail">${messageHtml(item.detail)}</span>` : ""}
    </span>
    ${item.xp ? `<span class="notification-xp">${item.xp}</span>` : ""}
    ${item.action ? `<span class="notification-actions"><button type="button" class="btn-tactile go small notification-action">${esc(item.action.label)}</button></span>` : ""}
    <button type="button" class="notification-close" aria-label="Dismiss notification">&times;</button>`;
}

function notify(item) {
  const tier = NOTIFY_TIERS[item.tier] ? item.tier : "info";
  const full = { dwell: NOTIFY_TIERS[tier].dwell, ...item, tier };
  if (full.key) {
    const shown = notifyShown.find((entry) => !entry.dismissed && entry.item.key === full.key);
    if (shown) return replaceNotify(shown, full);
    const queued = notifyQueue.findIndex((waiting) => waiting.key === full.key);
    if (queued >= 0) { notifyQueue[queued] = full; return; }
  }
  notifyQueue.push(full);
  pumpNotify();
}

function pumpNotify() {
  while (notifyShown.length < NOTIFY_MAX_VISIBLE && notifyQueue.length) showNotifyCard(notifyQueue.shift());
}

function showNotifyCard(item) {
  const host = document.getElementById?.("toast-container");
  if (!host) return false;
  const el = document.createElement("div");
  el.className = `notification tier-${item.tier}${prefersReducedMotion() ? " notification-still" : ""}`;
  el.setAttribute("role", "status");
  el.innerHTML = notifyCardHtml(item);
  host.appendChild(el);
  const entry = { item, el, remaining: item.dwell, timer: null, expiresAt: 0, paused: false, dismissed: false };
  notifyShown.push(entry);
  bindNotifyEntry(entry);
  armNotify(entry);
  if (item.sound) playSound(item.sound);
  if (item.sparkles && !prefersReducedMotion()) spawnSparkles(el, item.sparkles);
  return true;
}

function replaceNotify(entry, item) {
  entry.item = item;
  entry.el.className = `notification tier-${item.tier}${prefersReducedMotion() ? " notification-still" : ""}`;
  entry.el.innerHTML = notifyCardHtml(item);
  bindNotifyEntry(entry);
  entry.remaining = item.dwell;
  if (!entry.paused) armNotify(entry);
}

// Buttons rebind on every content swap; the card-level hooks (dwell pause, Escape) bind once.
function bindNotifyEntry(entry) {
  const el = entry.el;
  el.querySelector(".notification-close")?.addEventListener("click", () => dismissNotify(entry));
  const button = el.querySelector(".notification-action");
  if (button && entry.item.action) {
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await entry.item.action.run();
      } catch (err) {
        button.disabled = false;
        toast(err?.message || "That didn't work. Try again.", "error");
        return;
      }
      dismissNotify(entry);
    });
  }
  if (entry.hooksBound) return;
  entry.hooksBound = true;
  el.addEventListener("mouseenter", () => pauseNotify(entry));
  el.addEventListener("mouseleave", () => resumeNotify(entry));
  el.addEventListener("focusin", () => pauseNotify(entry));
  el.addEventListener("focusout", () => resumeNotify(entry));
  el.addEventListener("keydown", (event) => {
    if (event.key === "Escape") dismissNotify(entry);
  });
}

function armNotify(entry) {
  if (entry.dismissed) return;
  // A card that asks for a decision (Accept, Dismiss) never walks away on a timer. It stays
  // until the learner acts on it or closes it, so the buttons cannot vanish under a finger.
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.item.action) return;
  entry.expiresAt = Date.now() + entry.remaining;
  entry.timer = setTimeout(() => dismissNotify(entry), entry.remaining);
}

// The dwell clock stops while a pointer or keyboard focus is on the card, so it never
// disappears mid read. It resumes from the remaining time, not from the start.
function pauseNotify(entry) {
  if (entry.paused || !entry.timer) return;
  entry.paused = true;
  entry.remaining = Math.max(0, entry.expiresAt - Date.now());
  clearTimeout(entry.timer);
  entry.timer = null;
}

function resumeNotify(entry) {
  if (!entry.paused || entry.dismissed) return;
  entry.paused = false;
  armNotify(entry);
}

function dismissNotify(entry) {
  if (entry.dismissed) return;
  entry.dismissed = true;
  if (entry.timer) clearTimeout(entry.timer);
  entry.el.classList.add("is-exiting");
  setTimeout(() => {
    entry.el.remove();
    const index = notifyShown.indexOf(entry);
    if (index >= 0) notifyShown.splice(index, 1);
    pumpNotify();
  }, prefersReducedMotion() ? 160 : 220);
}

function unlockAchievement(id) {
  if (achievementClaimed(id)) return;
  const def = ACHIEVEMENT_DEFS.find((a) => a.id === id);
  if (!def) return;
  state.achievements.push(id);
  prefSet("achievements", JSON.stringify(state.achievements));
  if (state.view === "mission") {
    claimAchievementXp(def);
    return;
  }
  notify({
    tier: "milestone", key: `ach-${def.id}`, icon: notifyIconName(def.icon),
    kicker: "Achievement unlocked", title: `${def.title} (${badgeMetalLabel(def)})`,
    detail: def.desc, xp: `+${def.xp} ${ICONS.gem}`, sparkles: 18,
  });
  claimAchievementXp(def);
}

// The wallet awards each badge milestone once.
async function claimAchievementXp(def) {
  if (!state.data || state.data.gamification.completed_events.includes(`ach-${def.id}`)) {
    if (!cloudCourse()) syncProgressToSupabase();
    return;
  }
  const course = state.course;
  const user = userScope();
  try {
    const res = await api("/api/achievement/claim", { achievement_id: def.id });
    if (state.course !== course || userScope() !== user || !res?.state) return;
    if (!cloudCourse() && localLessonWrites === 0) state.data = res.state;
    if (state.data && !state.passwordRecovery && state.view !== "courses") {
      renderTopbar();
      if (state.view === "map") renderMap();
    }
  } catch (err) {
    if (state.course === course && userScope() === user) {
      state.achievements = state.achievements.filter((id) => id !== def.id);
      prefSet("achievements", JSON.stringify(state.achievements));
      toast(err.message || "Badge reward could not be saved.", "error");
    }
  }
  if (!cloudCourse()) syncProgressToSupabase();
}

function achievementClaimed(id) {
  return state.achievements.includes(id)
    || (!cloudCourse() && Boolean(state.data?.gamification?.completed_events?.includes(`ach-${id}`)));
}

function badgeRank(badge) {
  return badge.tiers.findLastIndex((tier) => achievementClaimed(tier.id));
}

function badgeTarget(badge, tier, total) {
  return total === null ? tier.target : Math.ceil(total * tier.target / 100);
}

function checkBadge(metric, count, total = null) {
  const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === metric);
  if (!badge || total === 0) return;
  for (const tier of badge.tiers.slice(badgeRank(badge) + 1)) {
    if (count >= badgeTarget(badge, tier, total)) unlockAchievement(tier.id);
  }
}

function checkProgressAchievements() {
  if (!state.data) return;
  for (const badge of ACHIEVEMENT_BADGES) {
    if (["combo", "cards", "style", "boosts", "friends"].includes(badge.metric)) continue;
    checkBadge(badge.metric, ...badgeProgress(badge));
  }
}

function countCardReview() {
  questProgress("cards");
  const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "cards");
  checkBadge("cards", ...badgeProgress(badge));
}

// Economy: gems, 2× XP boosters, streak freezes, daily goal (mirrors dopamine.award_xp exactly)
function dayGap(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "")) return 0;
  return Math.round((new Date(to + "T12:00:00") - new Date(from + "T12:00:00")) / 86400000);
}

function weekStart(today = day()) {
  const weekday = (new Date(today + "T12:00:00").getDay() + 6) % 7;
  return day(-weekday, today);
}

function defaultWallet() {
  return {
    gems: STARTING_GEMS, weekly_xp: 0, weekly_xp_reset_date: "", streak_freezes: 1, streak_frozen_dates: [],
    practice_dates: [], last_active_date: "", xp_boost_until: "", xp_boost_mult: 1, xp_boost_tokens: 1,
    xp_boost_pct: 0, xp_boost_queue: [],
    daily_xp: 0, daily_xp_date: "", daily_goal: DEFAULT_DAILY_GOAL, daily_goal_claimed_date: "",
    unlocked_cosmetics: [], unit_rewards: [], quest_wins_date: "", quest_wins: 0, quest_tiers_won: [],
    quest_schema: 1, quest_counts_date: "", quest_steps: 0, quest_reviews: 0, quest_sprints: 0,
    quest_lessons: 0, quest_replays: 0, quest_kinds: [],
  };
}

function normalizeWallet(raw) {
  const w = defaultWallet();
  const src = raw && typeof raw === "object" ? raw : {};
  const int = (value, lo, hi, fallback) => (Number.isInteger(value) ? Math.min(hi, Math.max(lo, value)) : fallback);
  const date = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value || "") ? value : "");
  const list = (value, ok) => (Array.isArray(value) ? [...new Set(value.filter(ok))] : []);
  w.gems = int(src.gems, 0, 1e9, w.gems);
  w.weekly_xp = int(src.weekly_xp, 0, 1e9, 0);
  w.weekly_xp_reset_date = date(src.weekly_xp_reset_date);
  w.streak_freezes = int(src.streak_freezes, 0, MAX_STREAK_FREEZES, w.streak_freezes);
  w.streak_frozen_dates = list(src.streak_frozen_dates, (d) => Boolean(date(d))).slice(-30);
  w.practice_dates = list(src.practice_dates, (d) => Boolean(date(d))).slice(-365);
  w.last_active_date = date(src.last_active_date);
  w.xp_boost_until = typeof src.xp_boost_until === "string" && Number.isFinite(Date.parse(src.xp_boost_until)) ? src.xp_boost_until : "";
  w.xp_boost_mult = int(src.xp_boost_mult, 1, 3, 1);
  w.xp_boost_tokens = int(src.xp_boost_tokens, 0, MAX_BOOST_TOKENS, w.xp_boost_tokens);
  w.xp_boost_pct = BOOST_PCTS.includes(src.xp_boost_pct) ? src.xp_boost_pct : 0;
  w.xp_boost_queue = cleanBoostQueue(src.xp_boost_queue);
  w.daily_xp = int(src.daily_xp, 0, 1e9, 0);
  w.daily_xp_date = date(src.daily_xp_date);
  w.daily_goal = DAILY_GOALS.includes(src.daily_goal) ? src.daily_goal : DEFAULT_DAILY_GOAL;
  // daily_goal_reward_date is the legacy name of the same field.
  w.daily_goal_claimed_date = date(src.daily_goal_claimed_date) || date(src.daily_goal_reward_date);
  w.unlocked_cosmetics = list(src.unlocked_cosmetics, (id) => typeof id === "string" && Object.hasOwn(SHOP_ITEMS, id));
  w.unit_rewards = list(src.unit_rewards, (id) => typeof id === "string");
  w.quest_date = date(src.quest_date);
  w.quest_progress = int(src.quest_progress, 0, 100, 0);
  w.quest_claimed_date = date(src.quest_claimed_date);
  w.quest_wins_date = date(src.quest_wins_date);
  w.quest_wins = int(src.quest_wins, 0, 1000, 0);
  w.quest_tiers_won = list(src.quest_tiers_won, (k) => typeof k === "string" && /^\d{4}-\d{2}-\d{2}:(bronze|silver|gold)$/.test(k));
  w.quest_schema = int(src.quest_schema, 1, QUEST_SCHEMA, 1);
  w.quest_counts_date = date(src.quest_counts_date);
  w.quest_steps = int(src.quest_steps, 0, 1000, 0);
  w.quest_reviews = int(src.quest_reviews, 0, 1000, 0);
  w.quest_sprints = int(src.quest_sprints, 0, 1000, 0);
  w.quest_lessons = int(src.quest_lessons, 0, 1000, 0);
  w.quest_replays = int(src.quest_replays, 0, 1000, 0);
  // The cloud path adopts the server's kinds for the day; the local path rotates deterministically.
  w.quest_kinds = list(src.quest_kinds, (k) => QUEST_KINDS.includes(k)).slice(0, 3);
  return w;
}

// Profile columns are the account-wide source of truth; course meta keeps the rest.
function walletFromProfile(prof) {
  if (!prof || typeof prof.gems !== "number") return {};
  return {
    gems: prof.gems, weekly_xp: prof.weekly_xp,
    weekly_xp_reset_date: typeof prof.weekly_xp_reset_at === "string" ? weekStart(prof.weekly_xp_reset_at.slice(0, 10)) : "",
    streak_freezes: prof.streak_freezes, streak_frozen_dates: prof.streak_frozen_dates,
    // The wallet from claim_rewards does not carry the log; keep the profile's copy then.
    ...(Array.isArray(prof.practice_dates) ? { practice_dates: prof.practice_dates } : {}),
    last_active_date: prof.last_active_date, xp_boost_until: prof.xp_boost_until || "",
    xp_boost_mult: prof.xp_boost_mult, xp_boost_tokens: prof.xp_boost_tokens,
    xp_boost_pct: prof.xp_boost_pct, xp_boost_queue: prof.xp_boost_queue,
    daily_xp: prof.daily_xp, daily_xp_date: prof.daily_xp_date, daily_goal: prof.daily_goal,
    unlocked_cosmetics: prof.unlocked_cosmetics,
  };
}

// Timed XP boosts (mirrors dopamine.grant_boost / settle_boost and SQL wallet_grant_boost).
// Legacy queues settle at their original expiry. New grants merge all remaining time.
// Boosted XP = (base * pct + 50) / 100 in integers (half up), the same formula as the server.

function boostedXp(base, pct) {
  return Math.floor((Math.max(0, Math.trunc(base)) * pct + 50) / 100);
}

function cleanBoostQueue(queue) {
  const merged = new Map();
  for (const seg of Array.isArray(queue) ? queue : []) {
    if (BOOST_PCTS.includes(seg?.pct) && Number.isInteger(seg?.seconds) && seg.seconds > 0) {
      merged.set(seg.pct, (merged.get(seg.pct) || 0) + seg.seconds);
    }
  }
  return [...merged].sort((a, b) => b[0] - a[0]).map(([pct, seconds]) => ({ pct, seconds }));
}

// Pre-0010 boosts only stored xp_boost_mult (2 or 3).
function boostPctOf(w) {
  if (BOOST_PCTS.includes(w?.xp_boost_pct)) return w.xp_boost_pct;
  const mult = Number(w?.xp_boost_mult);
  return Number.isInteger(mult) && mult > 1 ? Math.min(3, mult) * 100 : 200;
}

function settleBoost(w, now = Date.now()) {
  w.xp_boost_queue = cleanBoostQueue(w.xp_boost_queue);
  let until = Date.parse(w.xp_boost_until || "");
  if (!Number.isFinite(until) && w.xp_boost_queue.length) until = now;
  while (Number.isFinite(until) && until <= now && w.xp_boost_queue.length) {
    const seg = w.xp_boost_queue.shift();
    until += seg.seconds * 1000;
    w.xp_boost_until = new Date(until).toISOString();
    w.xp_boost_pct = seg.pct;
    w.xp_boost_mult = Math.floor(seg.pct / 100);
  }
  return w;
}

// What is running at `now`, without changing the wallet.
function boostView(g = state.data?.gamification, now = Date.now()) {
  const w = settleBoost({ xp_boost_until: g?.xp_boost_until, xp_boost_pct: g?.xp_boost_pct,
    xp_boost_mult: g?.xp_boost_mult, xp_boost_queue: g?.xp_boost_queue }, now);
  const until = Date.parse(w.xp_boost_until || "");
  const left = Number.isFinite(until) ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
  return { left, pct: left ? boostPctOf(w) : 100, queue: left ? w.xp_boost_queue : [] };
}

function boostRemaining(g = state.data?.gamification, now = Date.now()) {
  return boostView(g, now).left;
}

function boostPct(g = state.data?.gamification, now = Date.now()) {
  return boostView(g, now).pct;
}

// 1, 1.5, 2 or 3: shown as "1.5×".
function boostMultiplier(g = state.data?.gamification, now = Date.now()) {
  return boostPct(g, now) / 100;
}

function grantBoost(w, pct, seconds, now = Date.now()) {
  if (!BOOST_PCTS.includes(pct) || !Number.isInteger(seconds) || seconds <= 0) throw new Error("Invalid XP booster duration or multiplier");
  settleBoost(w, now);
  const until = Date.parse(w.xp_boost_until || "");
  const start = Number.isFinite(until) && until > now ? until : now;
  if (start > now) pct = Math.max(pct, boostPctOf(w));
  for (const segment of w.xp_boost_queue) {
    pct = Math.max(pct, segment.pct);
    seconds += segment.seconds;
  }
  w.xp_boost_queue = [];
  w.xp_boost_until = new Date(start + seconds * 1000).toISOString();
  w.xp_boost_pct = pct;
  w.xp_boost_mult = Math.floor(pct / 100);
  return w;
}

// Same-day keeps the streak, the next day extends it, and each missed day spends one freeze
// (mirrors dopamine.award_xp). Too few freezes for the gap resets the streak.
function applyDailyActivity(w, progress, today = day()) {
  const result = { streak_saved_on_ice: false, freeze_earned: false };
  if (w.last_active_date === today) return result;
  const gap = dayGap(w.last_active_date, today);
  const missed = gap - 1;
  if (gap === 1) {
    progress.streak_days += 1;
    trackEvent("streak_extended", { days: progress.streak_days });
  } else if (missed >= 1 && missed <= w.streak_freezes) {
    w.streak_freezes -= missed;
    const iced = Array.from({ length: missed }, (_, i) => day(i + 1, w.last_active_date));
    w.streak_frozen_dates = [...new Set([...w.streak_frozen_dates, ...iced])].slice(-30);
    progress.streak_days += 1;
    result.streak_saved_on_ice = true;
  } else progress.streak_days = 1;
  w.last_active_date = today;
  w.practice_dates = [...new Set([...(Array.isArray(w.practice_dates) ? w.practice_dates : []), today])].slice(-365);
  if (STREAK_MILESTONES.includes(progress.streak_days) && w.streak_freezes < MAX_STREAK_FREEZES) {
    w.streak_freezes += 1;
    result.freeze_earned = true;
  }
  return result;
}

// Daily quests: Bronze, Silver and Gold run at once and each pays an automatic 15-minute boost
// once per day. Each day the three tiers measure three DIFFERENT kinds of work drawn from a pool
// that is recorded reliably on both the local and the cloud path: new lesson steps, passing card
// reviews, lessons finished, finished lessons replayed and XP earned today. The trio rotates
// deterministically per learner and day, never repeats two days in a row, runs in ascending
// difficulty (Bronze the easiest), and its targets scale with the day's XP goal tier. A day that
// already started under an older definition keeps that definition until it ends (quest_schema 1 is
// the live baseline's pooled wins, 2 the fixed per-kind quests). No quest ever depends on a focus
// sprint. Mirrors dopamine.QUEST_KINDS / QUEST_KIND_TARGETS and SQL reward_quest_kinds /
// reward_quest_target; keep the three in step.
const QUEST_SCHEMA = 3;
const QUEST_KINDS = ["steps", "reviews", "lessons", "replays", "xp"];
const QUEST_KIND_COMBOS = [[0, 1, 2], [0, 1, 3], [0, 1, 4], [0, 2, 3], [0, 2, 4], [0, 3, 4],
  [1, 2, 3], [1, 2, 4], [1, 3, 4], [2, 3, 4]];
const QUEST_TIERS = [
  { id: "bronze", label: "Bronze", pct: 150 },
  { id: "silver", label: "Silver", pct: 200 },
  { id: "gold", label: "Gold", pct: 300 },
];
// The title IS the description: one short line, no second line.
const QUEST_KIND_TITLES = {
  steps: "Finish {n} new lesson step{s}",
  reviews: "Pass {n} Anki card{s}",
  lessons: "Finish {n} lesson{s}",
  replays: "Replay {n} finished lesson{s}",
  xp: "Earn {n} XP today",
};
const QUEST_KIND_TARGETS = {
  steps: { 50: 2, 100: 3, 150: 4 },
  reviews: { 50: 3, 100: 5, 150: 7 },
  lessons: { 50: 1, 100: 1, 150: 2 },
  replays: { 50: 1, 100: 1, 150: 2 },
  xp: { 50: 50, 100: 100, 150: 150 },
};
// The pooled "wins" quests of the live baseline (schema 1).
const LEGACY_QUEST_TARGETS = { 50: [3, 6, 10], 100: [4, 8, 14], 150: [5, 10, 18] };
// Migration 0013's fixed per-kind quests with migration 0021's copy (schema 2).
const LEGACY_QUEST_TIERS = [
  { id: "bronze", label: "Bronze", pct: 150, metric: "steps", title: "First Steps",
    description: "Finish {n} new lesson steps: read, answer or code." },
  { id: "silver", label: "Silver", pct: 200, metric: "reviews", title: "Memory Check",
    description: "Review cards and rate Good or Easy on {n} of them. Cards you rate Again don't count." },
  { id: "gold", label: "Gold", pct: 300, metric: "sprints", title: "Deep Focus",
    description: "Start a focus sprint and claim it when the timer ends." },
];
const LEGACY_QUEST_KIND_TARGETS = { 50: [2, 3, 1], 100: [3, 5, 2], 150: [4, 7, 2] };
// The local wallet has one learner; the cloud seeds the draw with the account id.
const QUEST_SEED = "local-studio";

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = (h ^ text.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// The day's three kinds: deterministic per learner and day, never the same trio two days in a row
// (a colliding draw takes the next combination), in ascending difficulty order.
function questKindTrio(seed, today) {
  const idx = fnv1a(`${seed}|${today}`) % QUEST_KIND_COMBOS.length;
  const prev = fnv1a(`${seed}|${day(-1, today)}`) % QUEST_KIND_COMBOS.length;
  const safe = idx === prev ? (idx + 1) % QUEST_KIND_COMBOS.length : idx;
  return QUEST_KIND_COMBOS[safe].map((i) => QUEST_KINDS[i]);
}

// The cloud counts quests on the server's UTC day; Local Studio on the computer's day.
function questDay() {
  return cloudCourse() ? new Date().toISOString().slice(0, 10) : day();
}

function formatMult(pct) {
  return `${pct / 100}×`;
}

function goalTier(goal) {
  return goal >= 150 ? 150 : goal >= 100 ? 100 : 50;
}

function questKindTarget(kind, goal) {
  return QUEST_KIND_TARGETS[kind][goalTier(goal)];
}

function questTitle(kind, target) {
  return QUEST_KIND_TITLES[kind].replace("{s}", target === 1 ? "" : "s").replace("{n}", numberFormat.format(target));
}

function legacyQuestDescription(tier, target) {
  return tier.description.replace("{s}", target === 1 ? "" : "s").replace("{n}", numberFormat.format(target));
}

function questDaySchema(g) {
  return Math.min(Number(g.quest_schema) || 1, QUEST_SCHEMA);
}

// A wallet from an older definition keeps that definition for the rest of its day.
function legacyQuestDay(g, today) {
  const schema = questDaySchema(g);
  return (schema === 1 && g.quest_wins_date === today) || (schema === 2 && g.quest_counts_date === today);
}

// The day's definition: three tiers, each with its metric, one-line title and target. The cloud
// path adopts the server's kinds for the day; the local path draws them deterministically.
function questDayDefinition(g = state.data?.gamification || {}, today = questDay()) {
  const goal = Number(g.daily_goal) || DEFAULT_DAILY_GOAL;
  const schema = questDaySchema(g);
  if (legacyQuestDay(g, today)) {
    if (schema === 1) {
      const targets = LEGACY_QUEST_TARGETS[goalTier(goal)];
      return QUEST_TIERS.map((tier, i) => ({ ...tier, metric: "wins", target: targets[i],
        title: "Earn wins today: finish steps or pass cards", description: "Earn wins today: finish steps or pass cards" }));
    }
    const targets = LEGACY_QUEST_KIND_TARGETS[goalTier(goal)];
    return LEGACY_QUEST_TIERS.map((tier, i) => ({ ...tier, target: targets[i],
      description: legacyQuestDescription(tier, targets[i]) }));
  }
  const kinds = (schema === QUEST_SCHEMA && Array.isArray(g.quest_kinds) && g.quest_kinds.length === 3
    && g.quest_counts_date === today) ? g.quest_kinds : questKindTrio(QUEST_SEED, today);
  return QUEST_TIERS.map((tier, i) => {
    const target = questKindTarget(kinds[i], goal);
    const title = questTitle(kinds[i], target);
    return { ...tier, metric: kinds[i], target, title, description: title };
  });
}

function questCounts(g = state.data?.gamification || {}, today = questDay()) {
  const counts = {
    steps: 0, reviews: 0, lessons: 0, replays: 0, sprints: 0,
    wins: g.quest_wins_date === today ? Math.max(0, Number(g.quest_wins) || 0) : 0,
    xp: g.daily_xp_date === today ? Math.max(0, Number(g.daily_xp) || 0) : 0,
  };
  if (g.quest_counts_date === today) {
    counts.steps = Math.max(0, Number(g.quest_steps) || 0);
    counts.reviews = Math.max(0, Number(g.quest_reviews) || 0);
    counts.lessons = Math.max(0, Number(g.quest_lessons) || 0);
    counts.replays = Math.max(0, Number(g.quest_replays) || 0);
    counts.sprints = Math.max(0, Number(g.quest_sprints) || 0);
  }
  return counts;
}

function dailyQuestsFor(g = state.data?.gamification || {}, today = questDay()) {
  const won = new Set(Array.isArray(g.quest_tiers_won) ? g.quest_tiers_won : []);
  const counts = questCounts(g, today);
  return questDayDefinition(g, today).map((tier) => ({
    ...tier, progress: Math.min(counts[tier.metric] || 0, tier.target), won: won.has(`${today}:${tier.id}`),
  }));
}

// The projection's day bookkeeping: a grandfathered day keeps its older definition, a fresh day
// moves to the rotation and resets the per-kind counters (the server's count replaces it).
function beginWalletQuestDay(w, today) {
  if (legacyQuestDay(w, today)) return questDaySchema(w);
  w.quest_schema = QUEST_SCHEMA;
  if (w.quest_counts_date !== today) {
    w.quest_counts_date = today;
    w.quest_steps = 0; w.quest_reviews = 0; w.quest_lessons = 0; w.quest_replays = 0; w.quest_sprints = 0;
  }
  return QUEST_SCHEMA;
}

function bumpWalletQuest(w, kind, today, amount = 1) {
  if (w.quest_counts_date !== today) {
    w.quest_counts_date = today;
    w.quest_steps = 0; w.quest_reviews = 0; w.quest_lessons = 0; w.quest_replays = 0; w.quest_sprints = 0;
  }
  w["quest_" + kind] = (Number(w["quest_" + kind]) || 0) + amount;
}

// Pays every tier the day's definition counts as reached and not yet paid.
function settleWalletQuestTiers(w, today = questDay(), now = Date.now()) {
  const counts = questCounts(w, today);
  const won = [];
  questDayDefinition(w, today).forEach((tier) => {
    const key = `${today}:${tier.id}`;
    if ((counts[tier.metric] || 0) < tier.target || w.quest_tiers_won.includes(key)) return;
    w.quest_tiers_won = [...w.quest_tiers_won, key];
    grantBoost(w, tier.pct, BOOST_MINUTES * 60, now);
    won.push(tier.id);
  });
  const cutoff = day(-7, today);
  w.quest_tiers_won = w.quest_tiers_won.filter((k) => k.slice(0, 10) >= cutoff);
  return won;
}

// Projection of one award event of one kind (the server's count replaces it): pays every tier it
// completes. The xp kind needs no counter; it reads the day's daily_xp directly.
function countWalletQuestEvent(w, event, lessonsFinished = 0, today = questDay(), now = Date.now()) {
  // An award feeds its own kind (a skip passes null: only the lessons it finishes count).
  const kind = event === null ? null : event.startsWith("step-") ? "steps"
    : event.startsWith("review-") ? "reviews" : event.startsWith("focus-") ? "sprints" : null;
  const schema = beginWalletQuestDay(w, today);
  if (schema === 1) {
    if (kind) {
      if (w.quest_wins_date !== today) { w.quest_wins_date = today; w.quest_wins = 0; }
      w.quest_wins += 1;
    }
  } else {
    if (kind && (schema === QUEST_SCHEMA ? ["steps", "reviews"] : ["steps", "reviews", "sprints"]).includes(kind)) {
      bumpWalletQuest(w, kind, today);
    }
    if (schema === QUEST_SCHEMA && lessonsFinished) bumpWalletQuest(w, "lessons", today, lessonsFinished);
  }
  return settleWalletQuestTiers(w, today, now);
}

// Older call sites still report lesson, card and first-try events. Quests are counted from
// rewarded wins now (server-owned), so there is nothing to send.
async function questProgress(_kind) {}

// Quest wins, split into the card's title and one-line detail.
function questWinNotify(ids) {
  const tiers = QUEST_TIERS.filter((tier) => ids.includes(tier.id));
  const names = tiers.map((tier) => tier.label);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const boosts = tiers.map((tier) => formatMult(tier.pct)).join(", ");
  return {
    title: `${list} quest${tiers.length > 1 ? "s" : ""} complete.`,
    detail: `${boosts} XP Boost${tiers.length > 1 ? "s" : ""} for ${BOOST_MINUTES} minutes${tiers.length > 1 ? " each" : ""}.`,
  };
}

// Existing quest feedback: inside a lesson the completion screen shows it; elsewhere a toast.
function celebrateQuestWins(ids) {
  if (!ids?.length) return;
  const lesson = state.lesson;
  if (lesson && state.view === "mission") {
    lesson.questTiersWon = [...new Set([...(lesson.questTiersWon || []), ...ids])];
    if (lesson.completionPhase === "quest") updateLessonQuest();
  } else {
    const quest = questWinNotify(ids);
    notify({ tier: "milestone", key: "quest-wins", icon: "trophy", kicker: "Daily quests", ...quest });
  }
  syncBoostTicker();
  refreshTodayDialog();
  const pill = document.querySelector?.("#topbar .boost-pill");
  if (pill) {
    pill.classList.add("boost-just-started");
  }
}

function claimWalletDailyGoal(w, today = day()) {
  if (w.daily_xp_date !== today || w.daily_xp < w.daily_goal || w.daily_goal_claimed_date === today) return false;
  w.gems += dailyGoalGems(w.daily_goal);
  w.daily_goal_claimed_date = today;
  return true;
}

// A combo of 3+ correct answers adds +5 before the boost multiplier, like dopamine.award_xp.
function earnWalletXp(w, points, today = day(), now = Date.now(), combo = 0, totalXp = 0) {
  const monday = weekStart(today);
  if (w.weekly_xp_reset_date !== monday) { w.weekly_xp = 0; w.weekly_xp_reset_date = monday; }
  if (w.daily_xp_date !== today) {
    w.daily_xp = 0;
    w.daily_xp_date = today;
    w.daily_goal = dailyGoalForXp(totalXp);
  }
  settleBoost(w, now);
  const pct = boostPct(w, now);
  const mult = pct / 100;
  const bonus = combo >= 3 ? 5 : 0;
  const gained = boostedXp(points + bonus, pct);
  w.weekly_xp += gained;
  w.daily_xp += gained;
  w.gems += GEMS_PER_WIN;
  const daily_goal_reached = claimWalletDailyGoal(w, today);
  const daily_goal_gems = daily_goal_reached ? dailyGoalGems(w.daily_goal) : 0;
  return { gained, mult, pct, bonus, daily_goal_reached, daily_goal_gems };
}

function activateWalletBoost(w, now = Date.now(), minutes = BOOST_MINUTES, mult = 2, extend = false) {
  settleBoost(w, now);
  const active = boostRemaining(w, now) > 0;
  if (active && !extend) throw new Error("An XP booster is already active");
  if (w.xp_boost_tokens < 1) throw new Error("No XP booster tokens available");
  grantBoost(w, mult * 100, minutes * 60, now);
  w.xp_boost_tokens -= 1;
  return w;
}

function cosmeticRankUnlocked(itemId, xp) {
  const effect = itemId.startsWith("effect_") ? itemId.slice(7) : null;
  const reward = DEFAULT_LEVEL_REWARDS.find((r) => (effect ? (r.effects || []).includes(effect) : r.accessory === itemId));
  return Boolean(reward && xp >= reward.threshold);
}

// Lesson chests: identical odds to dopamine.LESSON_CHEST_TABLE.
const LESSON_CHEST_TABLE = [[0.68, "gems", 5], [0.24, "gems", 10], [0.04, "gems", 40], [0.025, "boost", 1], [0.015, "freeze", 1]];
function rollLessonChest(roll, w) {
  let edge = 0;
  let [, kind, amount] = LESSON_CHEST_TABLE.at(-1);
  for (const [chance, k, a] of LESSON_CHEST_TABLE) {
    edge += chance;
    if (roll < edge) { kind = k; amount = a; break; }
  }
  if (kind === "freeze" && w.streak_freezes >= MAX_STREAK_FREEZES) [kind, amount] = ["gems", 10];
  if (kind === "boost" && w.xp_boost_tokens >= MAX_BOOST_TOKENS) [kind, amount] = ["gems", 10];
  return { kind, amount };
}

function buyWalletItem(w, itemId, xp = 0) {
  const item = Object.hasOwn(SHOP_ITEMS, itemId) ? SHOP_ITEMS[itemId] : null;
  if (!item) throw new Error("Unknown shop item");
  if (w.gems < item.cost) throw new Error("Insufficient gems");
  if (itemId === "streak_freeze") {
    if (w.streak_freezes >= MAX_STREAK_FREEZES) throw new Error("Streak freeze stock is full");
    w.streak_freezes += 1;
  } else {
    if (w.unlocked_cosmetics.includes(itemId) || cosmeticRankUnlocked(itemId, xp)) throw new Error("Cosmetic is already unlocked");
    w.unlocked_cosmetics = [...w.unlocked_cosmetics, itemId];
  }
  w.gems -= item.cost;
  return w;
}

// A streak survives while the freezes in stock can still cover every missed day.
function streakAlive(w, today = day()) {
  if (!w.last_active_date) return false;
  return dayGap(w.last_active_date, today) <= w.streak_freezes + 1;
}

// What the UI reads: stale daily/weekly counters read as zero, a streak the freezes can no
// longer cover reads as zero, and a freeze covering yesterday (or about to) shows as ice.
function walletView(meta, today = day(), streakDays, totalXp = 0) {
  const w = normalizeWallet(meta);
  const alive = streakAlive(w, today);
  const view = {
    ...w,
    weekly_xp: w.weekly_xp_reset_date === weekStart(today) ? w.weekly_xp : 0,
    daily_xp: w.daily_xp_date === today ? w.daily_xp : 0,
    daily_goal: w.daily_xp_date === today ? w.daily_goal : dailyGoalForXp(totalXp),
    streak_on_ice: w.streak_frozen_dates.includes(day(-1, today)) || (alive && dayGap(w.last_active_date, today) >= 2),
    shop_items: SHOP_ITEMS,
  };
  if (Number.isInteger(streakDays)) {
    view.last_streak_days = streakDays;
    view.streak_days = alive ? streakDays : 0;
  }
  return view;
}

function rankLevel(xp) {
  return Math.max(1, DEFAULT_LEVEL_REWARDS.filter((r) => xp >= r.threshold).length);
}

// XP inside the current level: how much was earned toward this level and the span it must fill. The ceiling is
// null at the max level, where there is no next numbered level to point to.
function levelProgress(xp) {
  const total = Math.max(0, Number(xp) || 0);
  const level = rankLevel(total);
  const floor = DEFAULT_LEVEL_REWARDS[level - 1]?.threshold ?? 0;
  const ceiling = DEFAULT_LEVEL_REWARDS[level]?.threshold ?? null;
  return { level, floor, ceiling, intoLevel: total - floor, span: ceiling === null ? null : ceiling - floor };
}

function rankName(level) {
  return `Lv.${level} ${RANK_NAMES[level - 1] || RANK_NAMES[0]}`;
}

// Rebuilds the calendar's data: the frozen dates, the practice log, the reconstructed current run
// (frozen days inside the run read as ice), and the days a pending freeze will cover on the next
// lesson, so a learner who missed yesterday sees it protected instead of an empty dot.
function streakCalendarSets(g, today = day()) {
  const frozen = new Set(Array.isArray(g?.streak_frozen_dates) ? g.streak_frozen_dates : []);
  const practice = new Set(Array.isArray(g?.practice_dates) ? g.practice_dates : []);
  const active = new Set();
  const last = /^\d{4}-\d{2}-\d{2}$/.test(g?.last_active_date || "") && g.last_active_date <= today ? g.last_active_date : "";
  let cursor = last;
  let left = cursor ? Math.max(1, Number(g.last_streak_days ?? g.streak_days) || 0) : 0;
  for (let guard = 0; cursor && left > 0 && guard < 400; guard++) {
    if (!frozen.has(cursor)) { active.add(cursor); left--; }
    cursor = day(-1, cursor);
  }
  const pending = new Set();
  if (last && Number(g.streak_days) > 0) {
    const gap = [];
    for (let d = day(1, last); d < today; d = day(1, d)) if (!frozen.has(d)) gap.push(d);
    if (gap.length && gap.length <= (Number(g.streak_freezes) || 0)) gap.forEach((d) => pending.add(d));
  }
  const logged = [...practice].filter((d) => d <= today).sort();
  return { frozen, practice, active, pending, firstLogged: logged[0] || "" };
}

function monthKeyOf(date = day()) {
  return date.slice(0, 7);
}

function shiftMonthKey(monthKey, delta) {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(monthKey) {
  return new Date(`${monthKey}-01T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

// What one calendar day is: practiced (the practice log, or the reconstructed run for months the
// log does not reach), iced (a spent or pending Streak Freeze), today, honestly missed, or ahead.
// Days with no data are never invented as practiced.
function streakDayStatus(date, sets, today) {
  if (sets.practice.has(date)) return "done";
  if (sets.frozen.has(date) || sets.pending.has(date)) return "iced";
  if ((!sets.firstLogged || date < sets.firstLogged) && sets.active.has(date)) return "done";
  if (date === today) return "today";
  return date > today ? "upcoming" : "missed";
}

// One calendar month, Monday-first like the rest of Delightful. Weeks are rows so the run's join
// band never crosses a week boundary. `practiced` and `frozenUsed` are the shown month's tiles.
function streakMonthGrid(g, monthKey, today = day()) {
  const sets = streakCalendarSets(g, today);
  const [y, m] = monthKey.split("-").map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = Array.from({ length: lead }, () => null).concat(Array.from({ length: lastDay }, (_, i) => {
    const date = `${monthKey}-${String(i + 1).padStart(2, "0")}`;
    return { date, day: i + 1, status: streakDayStatus(date, sets, today), isToday: date === today, weekday: (lead + i) % 7 };
  }));
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const first = monthKey + "-01";
  const fullWeeks = weeks.map((_, row) =>
    Array.from({ length: 7 }, (_, column) => day(row * 7 + column - lead, first))
      .every((date) => streakDayStatus(date, sets, today) === "done"));
  return {
    weeks, fullWeeks,
    practiced: cells.filter((c) => c?.status === "done").length,
    frozenUsed: cells.filter((c) => c?.status === "iced" && c.date <= today).length,
  };
}

// The next milestone from STREAK_MILESTONES, and the day the streak reaches it if the learner
// keeps practicing daily. The calendar pins the marker on that day.
function streakMilestone(g, today = day()) {
  const days = Number(g?.streak_days) || 0;
  const next = STREAK_MILESTONES.find((m) => m > days);
  if (!next) return null;
  const practicedToday = g?.last_active_date === today;
  return { days: next, toGo: next - days, date: day(Math.max(0, next - days - (practicedToday ? 0 : 1)), today), label: `${next}-day flame` };
}

// The marker shows only while the milestone's day is in the shown month and still ahead.
function streakMilestoneInMonth(milestone, monthKey, today = day()) {
  return milestone && milestone.date >= today && milestone.date.slice(0, 7) === monthKey ? milestone.date : "";
}

// The pager walks back to the earliest month the data can still say something about, and never
// past the current month.
function streakMonthRange(g, today = day()) {
  const sets = streakCalendarSets(g, today);
  const known = [...sets.practice, ...sets.frozen, ...sets.active].filter((d) => d <= today).sort();
  return { min: monthKeyOf(known[0] || today), max: monthKeyOf(today) };
}

function streakWeek(g, today = day()) {
  const frozen = new Set(Array.isArray(g?.streak_frozen_dates) ? g.streak_frozen_dates : []);
  const active = new Set();
  let cursor = /^\d{4}-\d{2}-\d{2}$/.test(g?.last_active_date || "") && g.last_active_date <= today ? g.last_active_date : "";
  let left = cursor ? Math.max(1, Number(g.last_streak_days ?? g.streak_days) || 0) : 0;
  for (let guard = 0; cursor && left > 0 && guard < 400; guard++) {
    if (!frozen.has(cursor)) { active.add(cursor); left--; }
    cursor = day(-1, cursor);
  }
  const monday = weekStart(today);
  return ["M", "T", "W", "T", "F", "S", "S"].map((label, i) => {
    const date = day(i, monday);
    const status = active.has(date) ? "done" : frozen.has(date) ? "iced" : date === today ? "today" : date > today ? "upcoming" : "missed";
    return { date, label, status, isToday: date === today };
  });
}

// Kept days (practiced or frozen) that follow each other inside one Monday-to-Sunday row join into a band,
// so a run reads as one shape. Rows never join across Sunday to Monday. Returns " join-prev join-next" style classes.
function streakJoinClass(days, i) {
  const kept = (d) => d && (d.status === "done" || d.status === "iced");
  const weekday = (d, at) => d.weekday ?? at % 7;
  if (!kept(days[i])) return "";
  const prev = weekday(days[i], i) !== 0 && kept(days[i - 1]) ? " join-prev" : "";
  const next = weekday(days[i], i) !== 6 && kept(days[i + 1]) ? ` join-next next-${days[i + 1].status}` : "";
  return prev + next;
}

// Supabase Client, Auth & Friends
function getSupabaseConfig() {
  const srv = (state.data && state.data.supabase) || {};
  return { url: CONFIG.supabaseUrl || srv.url || "", anonKey: CONFIG.supabaseAnonKey || srv.anon_key || "" };
}

async function initSupabase() {
  const cfg = getSupabaseConfig();
  if (!cfg.url || !cfg.anonKey || !window.supabase) {
    state.sbClient = null;
    return;
  }
  const callback = readAuthRedirect();
  try {
    // The URL callback is handled explicitly below, so a failed link never falls back to a cached session.
    state.sbClient = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { detectSessionInUrl: false } });
    state.sbClient.auth.onAuthStateChange?.((event, session) => {
      if (event === "PASSWORD_RECOVERY") setTimeout(() => enterPasswordRecovery(session), 0);
      if (event === "SIGNED_OUT" && state.sbUser) setTimeout(() => {
        if (state.sbUser) clearSession().catch((err) => toast(err.message, "error"));
      }, 0);
    });
    const { session, failed } = callback.present
      ? await consumeAuthCallback(callback).catch(() => ({ session: null, failed: true }))
      : await cachedSession();
    if (callback.present || callback.stray) history.replaceState(null, "", authRedirectUrl());
    if (failed) {
      setRecoveryFlag(false);
      state.authNotice = callbackFailureNotice(callback);
      return;
    }
    if (!session?.user) {
      setRecoveryFlag(false);
      return;
    }
    state.sbUser = session.user;
    if (callback.present && callback.recovery) setRecoveryFlag(true, session.user.id);
    else if (!callback.present && recoveryFlagStored(session.user.id)) state.passwordRecovery = true;
    else setRecoveryFlag(false);
    if (!state.passwordRecovery) await loadCloudProfileAndFriends();
  } catch (_) {
    state.sbClient = null;
  }
}

async function cachedSession() {
  const { data, error } = await state.sbClient.auth.getSession();
  return { session: error ? null : data?.session ?? null, failed: false };
}

// Establishes the session the email link carries. Any failure is reported, never papered over.
async function consumeAuthCallback(callback) {
  if (callback.error) return { session: null, failed: true };
  const auth = state.sbClient.auth;
  let result = null;
  if (callback.accessToken && callback.refreshToken) {
    result = await auth.setSession({ access_token: callback.accessToken, refresh_token: callback.refreshToken });
  } else if (callback.code && typeof auth.exchangeCodeForSession === "function") {
    result = await auth.exchangeCodeForSession(callback.code);
  } else if (callback.tokenHash) {
    result = await auth.verifyOtp({ token_hash: callback.tokenHash, type: callback.recovery ? "recovery" : callback.type || "email" });
  }
  const session = result?.data?.session ?? null;
  return { session, failed: Boolean(!result || result.error || !session?.user) };
}

function callbackFailureNotice(callback) {
  if (callback.recovery || /otp_expired|expired|invalid|access_denied/.test(callback.error)) {
    return { tone: "err", mode: "reset", text: "That reset link has expired or could not be verified. Enter your email to get a fresh one." };
  }
  return { tone: "err", mode: "sign-in", text: "We couldn't verify that email link. Sign in, or request a new link." };
}

async function loadCloudProfileAndFriends() {
  if (!state.sbClient || !state.sbUser) return;
  const { data: prof } = await state.sbClient.from("profiles").select("*").eq("id", state.sbUser.id).maybeSingle();
  if (prof) {
    state.sbProfile = prof;
    adoptProfileAnalyticsConsent();
    identifyAnalyticsUser();
    applyUserMascotColor(prof.mascot_color || "#4F46E5");
    applyUserAccessory(prof.mascot_accessory || "none");
    applyUserShape(prof.mascot_shape || "cube");
    applyUserEffect(prof.mascot_effect || "none");
    state.achievements = Array.isArray(prof.achievements) ? [...prof.achievements] : [];
    prefSet("achievements", JSON.stringify(state.achievements));
  }
  // Profiles are private (0009): accepted friends' display fields come only from these RPCs.
  const user = state.sbUser.id;
  const [friends, requests, token] = await Promise.all([
    rpc("get_friend_profiles").catch(() => []),
    rpc("list_friend_requests").catch(() => null),
    rpc("my_friend_token").catch(() => ""),
  ]);
  if (state.sbUser?.id !== user) return;
  state.friends = (Array.isArray(friends) ? friends : []).map((f) => ({
    id: f.id, username: f.username, display_name: f.display_name, mascot_color: f.mascot_color,
    mascot_accessory: f.mascot_accessory, mascot_shape: f.mascot_shape, mascot_effect: f.mascot_effect || "none",
    xp: f.xp || 0, weekly_xp: f.weekly_xp || 0, streak_days: f.streak_days || 0,
    current_step_id: f.current_step_id, streak_on_ice: Boolean(f.streak_on_ice),
  }));
  state.friendRequests = {
    incoming: Array.isArray(requests?.incoming) ? requests.incoming : [],
    outgoing: Array.isArray(requests?.outgoing) ? requests.outgoing : [],
  };
  state.friendToken = /^[a-f0-9]{32}$/.test(token || "") ? token : "";
  startFriendPoll();
  syncFriendWatch();
  void pollFriendFeed();
}

// ==================== Friend watch: request and activity notifications ====================
// Cloud sessions diff friend state on every load and on a 60 s poll (paused while the tab is
// hidden). Seen ids are persisted per account, so a reload never notifies twice for the same
// request or the same finished unit.
const FRIEND_POLL_MS = 60000;
let friendPollTimer = null;

function friendWatchKey(kind) {
  return `friends_watch_${userScope()}_${kind}`;
}

function readFriendWatch(kind, fallback = null) {
  try {
    const raw = prefGet(friendWatchKey(kind));
    return raw === null ? fallback : JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeFriendWatch(kind, value) {
  prefSet(friendWatchKey(kind), JSON.stringify(value));
}

function startFriendPoll() {
  if (friendPollTimer || !state.sbClient || !state.sbUser) return;
  friendPollTimer = setInterval(() => {
    if (!document.hidden) friendPollTick();
  }, FRIEND_POLL_MS);
  friendPollTimer.unref?.();
  document.addEventListener?.("visibilitychange", onFriendPollVisibility);
}

function stopFriendPoll() {
  clearInterval(friendPollTimer);
  friendPollTimer = null;
  document.removeEventListener?.("visibilitychange", onFriendPollVisibility);
}

// A catch-up pass as soon as the tab is visible again; hidden ticks are skipped above.
function onFriendPollVisibility() {
  if (!document.hidden && friendPollTimer) friendPollTick();
}

async function friendPollTick() {
  const user = state.sbUser?.id;
  if (!user || !state.sbClient) return stopFriendPoll();
  try {
    await loadCloudProfileAndFriends();
  } catch (_) { /* the next tick retries; the roster on screen stays as it was */ }
}

// Diffs the freshly loaded friend state against the stored snapshot and notifies for what
// changed: new incoming requests, and outgoing requests that turned into friendships.
function syncFriendWatch() {
  if (!state.sbUser) return;
  const incoming = state.friendRequests?.incoming || [];
  const seen = new Set(readFriendWatch("requests", []));
  for (const request of incoming) {
    if (seen.has(request.username)) continue;
    seen.add(request.username);
    notifyFriendRequest(request);
  }
  // Only usernames still pending stay marked seen, so a repeated request notifies again.
  writeFriendWatch("requests", incoming.map((request) => request.username));

  const circle = readFriendWatch("circle");
  const friends = state.friends.map((friend) => friend.username);
  const outgoing = (state.friendRequests?.outgoing || []).map((request) => request.username);
  if (circle && Array.isArray(circle.friends) && Array.isArray(circle.outgoing)) {
    const before = new Set(circle.friends);
    for (const friend of state.friends) {
      if (circle.outgoing.includes(friend.username) && !before.has(friend.username)) notifyFriendAccepted(friend);
    }
  }
  writeFriendWatch("circle", { friends, outgoing });
}

function notifyFriendRequest(request) {
  const name = request.display_name || `@${request.username}`;
  notify({
    tier: "social", key: `friend-request-${request.username}`, icon: "users", kicker: "Friend request",
    title: `${name} wants to be friends.`,
    detail: `@${request.username} is waiting for your answer.`,
    action: { label: "Accept", run: () => acceptFriendRequest(request.username) },
  });
}

function notifyFriendAccepted(friend) {
  playSound("correct");
  const name = friend.display_name || `@${friend.username}`;
  notify({
    tier: "social", key: `friend-${friend.username}`, icon: "users", kicker: "Friends",
    title: `${name} accepted your friend request.`, detail: "You are now friends.",
  });
}

// "A friend finished a unit" rows come from the friend_feed RPC (migration 0016); the feed cursor
// is persisted, so reloads and the 60 s poll never announce the same unit twice.
async function pollFriendFeed() {
  const user = state.sbUser?.id;
  if (!user || !state.sbClient) return;
  const since = readFriendWatch("feed_since");
  try {
    const rows = await rpc("friend_feed", { p_since: since || new Date().toISOString() });
    if (state.sbUser?.id !== user) return;
    const feed = Array.isArray(rows) ? rows : [];
    for (const row of feed) notifyFriendUnit(row);
    const newest = feed.map((row) => row.created_at || "").sort().pop();
    writeFriendWatch("feed_since", newest || since || new Date().toISOString());
  } catch (_) { /* best effort: an older backend without the feed simply stays quiet */ }
}

function notifyFriendUnit(row) {
  const name = row.display_name || `@${row.username}`;
  notify({
    tier: "social", key: `friend-unit-${row.username}-${row.unit_id}`, icon: "users", kicker: "Friends",
    title: `${name} finished ${row.unit_title || "a unit"}.`,
  });
}

// The actor records their own unit completion, idempotent per user and unit on the server.
async function recordFriendUnit(district) {
  const user = state.sbUser?.id;
  if (!user || !state.sbClient || !state.course?.id || !district?.id) return;
  try {
    await rpc("record_unit_completed", {
      p_course_id: state.course.id, p_unit_id: district.id, p_unit_title: district.chapter || district.id,
    });
  } catch (_) { /* best effort: friends simply miss the event if the write fails */ }
}

// The accepting side of a friend request, shared by the Friends page and the notification's
// Accept action.
async function acceptFriendRequest(username) {
  await respondFriendRequest(username, true);
  playSound("correct");
  notify({
    tier: "social", key: `friend-${username}`, icon: "users", kicker: "Friends",
    title: `You and @${username} are now friends!`,
  });
  state.leaderboard.entries = null;
  refreshSocialViews();
}

async function syncProgressToSupabase({ strict = false } = {}) {
  if (!state.sbClient || !state.sbUser || !state.data) return;
  const g = state.data.gamification;
  const next = findNextLesson()?.lesson.step_ids.find((id) => !isStepDone(id)) ?? null;
  const completedSteps = g.completed_events.filter((e) => e.startsWith("step-")).map((e) => e.slice(5));
  // Only the look and path position are client-writable. XP, streak, wallet and achievements change
  // through claim_rewards, so Local Studio progress no longer reaches the cloud leaderboard.
  const look = {
    mascot_color: state.mascotColor,
    mascot_accessory: state.mascotAccessory,
    mascot_shape: state.mascotShape,
    mascot_effect: state.mascotEffect,
    // NOT NULL in the schema: a finished course has no next step.
    current_step_id: next || "",
    completed_steps: completedSteps,
  };
  const user = state.sbUser.id;
  try {
    const res = await timedQuery(state.sbClient.from("profiles").update(look).eq("id", user));
    if (res?.error && strict) throw res.error;
    if (!res?.error && state.sbUser?.id === user && state.sbProfile) state.sbProfile = { ...state.sbProfile, ...look };
  } catch (error) {
    if (strict) throw error;
  }
}

function activeSquadList() {
  return state.sbUser ? state.friends : [];
}

function stepNameById(stepId) {
  if (!state.data) return "";
  for (const d of state.data.districts) {
    for (const s of d.steps) {
      if (s.id === stepId) return d.chapter;
    }
  }
  return "";
}

// Theme Toggle
function setThemePreference(pref) {
  if (!window.DLTheme) return false;
  document.documentElement.classList.add("theme-switching");
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("theme-switching")));
  const ok = window.DLTheme.set(pref);
  state.theme = window.DLTheme.resolved();
  trackEvent("theme_changed", { theme: pref });
  activeEditor?.setTheme();
  return ok;
}
function toggleTheme() {
  setThemePreference(state.theme === "dark" ? "light" : "dark");
  playSound("tap");
  const authTheme = document.getElementById("auth-theme");
  if (authTheme) {
    // Swap only the icon so anything typed into the auth form survives the theme change.
    authTheme.innerHTML = state.theme === "dark" ? ICONS.sun3d : ICONS.moon3d;
    authTheme.setAttribute("aria-label", state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
    return;
  }
  if (state.view === "courses") renderCourses();
  else if (state.data) renderTopbar();
}

// Markdown + KaTeX
function mdToHtml(md, inline = false) {
  if (!md) return "";
  const mathSlots = [];
  const displaySlots = new Set();
  let safe = String(md).replace(/\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\$[^$\n]+?\$|\\\([\s\S]+?\\\)/g, (m) => {
    const index = mathSlots.push(esc(m)) - 1;
    const token = `@@MATH${index}@@`;
    if (!inline && (m.startsWith("$$") || m.startsWith("\\["))) {
      displaySlots.add(token);
      return "\n" + token + "\n";
    }
    return token;
  });
  safe = esc(safe)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
  if (inline) {
    return safe.replace(/@@MATH(\d+)@@/g, (slot, i) => mathSlots[Number(i)] ?? slot);
  }
  safe = safe.replace(/^&gt;\s*(.+)$/gm, "<blockquote>$1</blockquote>");
  const lines = safe.split("\n");
  let out = "", inUl = false, inOl = false;
  for (const line of lines) {
    const t = line.trim();
    if (/^[-•]\s+/.test(t)) {
      if (!inUl) { out += "<ul>"; inUl = true; }
      out += `<li>${t.replace(/^[-•]\s+/, "")}</li>`;
    } else if (/^\d+\.\s+/.test(t)) {
      if (!inOl) { out += "<ol>"; inOl = true; }
      out += `<li>${t.replace(/^\d+\.\s+/, "")}</li>`;
    } else {
      if (inUl) { out += "</ul>"; inUl = false; }
      if (inOl) { out += "</ol>"; inOl = false; }
      if (t.startsWith("<blockquote>")) out += t;
      else if (displaySlots.has(t)) out += `<div class="lesson-equation">${t}</div>`;
      else if (t) out += `<p>${t}</p>`;
    }
  }
  if (inUl) out += "</ul>";
  if (inOl) out += "</ol>";
  return out.replace(/@@MATH(\d+)@@/g, (slot, i) => mathSlots[Number(i)] ?? slot);
}

const MATH_SYMBOLS = new Map(Object.entries({
  gamma: "γ", varepsilon: "ε", epsilon: "ε", lambda: "λ", pi: "π",
  theta: "θ", delta: "δ", phi: "φ", Phi: "Φ", alpha: "α", mu: "μ",
  sigma: "σ", pm: "±", le: "≤", leq: "≤", ge: "≥", geq: "≥", neq: "≠",
  approx: "≈", times: "×", cdot: "·", to: "→", rightarrow: "→", infty: "∞",
  sum: "∑", mid: "|", sim: "~", left: "", right: "",
}));

function appendFallbackMath(parent, expression) {
  const text = expression
    .replace(/\\(?:text|mathrm|mathbb|mathcal)\{([^{}]*)\}/g, "$1")
    .replace(/\\([a-zA-Z]+)/g, (_, command) => MATH_SYMBOLS.get(command) ?? command)
    .replace(/[ \t]+/g, " ")
    .replace(/\\[,;! ]/g, " ");
  let end = 0;
  for (const match of text.matchAll(/([_^])(?:\{([^{}]+)\}|([\p{L}\p{N}]))/gu)) {
    parent.append(text.slice(end, match.index).replace(/[{}]/g, ""));
    const script = document.createElement(match[1] === "_" ? "sub" : "sup");
    script.textContent = match[2] ?? match[3];
    parent.append(script);
    end = match.index + match[0].length;
  }
  parent.append(text.slice(end).replace(/[{}]/g, ""));
}

function fallbackMathInElement(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const pending = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest("script, noscript, style, textarea, pre, code, select, option, .math-fallback")) {
      pending.push(node);
    }
  }
  const delimiters = /(?<!\\)\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|(?<![\\$])\$(?!\$)((?:\\.|[^$\n])+?)\$(?!\$)/g;
  for (const node of pending) {
    let end = 0;
    const fragment = document.createDocumentFragment();
    for (const match of node.data.matchAll(delimiters)) {
      fragment.append(node.data.slice(end, match.index));
      const math = document.createElement("span");
      math.className = "math-fallback";
      if (match[1] || match[2]) math.classList.add("math-fallback-display");
      appendFallbackMath(math, match[1] ?? match[2] ?? match[3] ?? match[4]);
      fragment.append(math);
      end = match.index + match[0].length;
    }
    if (end) {
      fragment.append(node.data.slice(end));
      node.replaceWith(fragment);
    }
  }
}

function renderMath(el) {
  if (!el) return;
  if (window.renderMathInElement) {
    window.renderMathInElement(el, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\[", right: "\\]", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false },
      ],
      throwOnError: false,
    });
  } else fallbackMathInElement(el);
}

async function request(path, body = null, options = {}) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json", ...studioPairHeaders(path, body) }, body: JSON.stringify(body) }
    : {};
  const response = await fetch(path, { ...opts, ...options });
  if (!response.ok) {
    const json = await response.json().catch(() => null);
    const detail = typeof json?.detail === "string" ? json.detail : null;
    throw new Error(detail || `Request failed (${response.status}).`);
  }
  return response.json();
}

async function api(path, body = null) {
  if (!cloudCourse()) {
    const send = () => request(path, body, { signal: AbortSignal.timeout(path === "/api/run_lab" ? 120000 : 25000) });
    if (!body || path === "/api/run_lab") return send();
    const run = localProgressQueue.then(send);
    localProgressQueue = run.catch(() => {});
    return run;
  }
  if (path === "/api/sound") {
    prefSet("sound", body.enabled ? "on" : "off");
    return { sound_enabled: body.enabled };
  }
  return updateCloudProgress(path, body);
}

function isStepDone(stepId) {
  return state.data.gamification.completed_events.includes(`step-${stepId}`);
}

// A code exercise or a live lab can be skipped: the lesson counts as finished and the next one unlocks, but the
// exercise stays open (no XP, no "Done" tick) until its checks pass. The marker lives in
// completed_events as `skip-<id>`, so older clients simply ignore it.
const SKIPPABLE_KINDS = new Set(["code", "live_lab"]);
function isStepSkipped(stepId) {
  return !isStepDone(stepId) && state.data.gamification.completed_events.includes(`skip-${stepId}`);
}

function isStepFinished(stepId) {
  return isStepDone(stepId) || isStepSkipped(stepId);
}

function lessonOpenSteps(lesson) {
  const steps = new Map(state.data.districts.flatMap((d) => d.steps).map((step) => [step.id, step]));
  return (lesson?.step_ids || []).filter((id) => !isStepDone(id)).map((id) => steps.get(id)).filter(Boolean);
}

const LESSON_KIND_LABELS = { concept: "Concept", interactive: "Interactive", code: "Code", review: "Review" };

// The original course predates explicit lessons. These boundaries keep its related exercises together.
const LEGACY_RL_LESSON_STARTS = [
  ["m0_bet", "m0_s3", "m0_s4b", "m0_s7"],
  ["m1_bet", "m1_s1e", "m1_s5"],
  ["m2_bet", "m2_s1c", "m2_s2", "m2_s6"],
  ["m3_bet", "m3_s2", "m3_s5"],
  ["m4_bet", "m4_s4", "m4_s5", "m4_s7", "m4_s10"],
  ["m5_bet", "m5_s2b", "m5_s3"],
];

const districtLessons = new WeakMap();
const lessonBeats = new WeakMap();

function lessonsForDistrict(district) {
  const cached = districtLessons.get(district);
  if (cached && cached.authored === district.lessons && cached.steps === district.steps) return cached.lessons;
  const ids = new Set(district.steps.map((step) => step.id));
  const used = new Set();
  const lessons = [];
  for (const lesson of Array.isArray(district.lessons) ? district.lessons : []) {
    if (typeof lesson?.title !== "string" || typeof lesson.id !== "string") continue;
    const stepIds = Array.isArray(lesson?.step_ids)
      ? lesson.step_ids.filter((id) => ids.has(id) && !used.has(id) && used.add(id))
      : [];
    if (stepIds.length) lessons.push({ ...lesson, step_ids: stepIds });
  }

  const remaining = district.steps.filter((step) => !used.has(step.id));
  const starts = !lessons.length && LEGACY_RL_LESSON_STARTS.find((group) =>
    group[0] === remaining[0]?.id && group.every((id) => ids.has(id)));
  const groups = [];
  for (const step of remaining) {
    if (!groups.length || !starts || starts.includes(step.id)) groups.push([]);
    groups.at(-1).push(step);
  }
  const result = lessons.concat(groups.map((steps) => {
    const titleStep = steps.find((step) => step.kind !== "bet") || steps[0];
    const kind = steps.some((step) => step.kind === "code") ? "code"
      : steps.some((step) => LAB_KINDS.has(step.kind)) ? "interactive"
      : steps.some((step) => ["story_concept", "bet"].includes(step.kind)) ? "concept" : "review";
    const minutes = { bet: 1, story_concept: 2, viz: 3, numeric: 2, code: 5, live_lab: 3, debrief: 2 };
    return {
      id: steps[0].id, title: titleStep.title, kind,
      est_minutes: steps.reduce((sum, step) => sum + (minutes[step.kind] || 1), 0),
      step_ids: steps.map((step) => step.id),
    };
  }));
  districtLessons.set(district, { authored: district.lessons, steps: district.steps, lessons: result });
  return result;
}

// A page holds at most two paragraphs. Display math, lists and code blocks ride along with the
// paragraph before them, so a formula is never stranded on a page of its own.
const MAX_PARAGRAPHS_PER_PAGE = 2;
function splitMdIntoPages(md) {
  const blocks = String(md || "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const pages = [];
  let page = [];
  let prose = 0;
  for (const block of blocks) {
    const attached = /^(\$\$|```|[-*] |\d+\. |\|)/.test(block) && page.length > 0;
    if (!attached && prose >= MAX_PARAGRAPHS_PER_PAGE) { pages.push(page); page = []; prose = 0; }
    page.push(block);
    if (!attached) prose++;
  }
  if (page.length) pages.push(page);
  return pages.map((p) => p.join("\n\n"));
}

function pagedTextBeats(beats) {
  return beats.flatMap((beat) => {
    if (beat.kind !== "beat_md") return [beat];
    const pages = splitMdIntoPages(beat.md);
    // An authored page title names the first page of its beat only; later pages fall back to the step title.
    return pages.length > 1 ? pages.map((md, i) => ({
      ...beat, md, fresh_page: i > 0 || beat.fresh_page, story: i === 0 ? beat.story : undefined,
      title: i === 0 ? beat.title : undefined,
    })) : [beat];
  });
}

// ML/NLP bridges and Watch Out notes: a short one is a compact aside that sits beside the reading on wide
// screens and inline on narrow ones; a substantial one (long, several paragraphs, display math, code or a
// list) gets a page to itself. The authored text is never shortened either way.
const BRIDGE_ASIDE_MAX_CHARS = 360;
function bridgeIsSubstantial(callout) {
  const body = String(callout?.body ?? callout?.md ?? "").trim();
  return body.length > BRIDGE_ASIDE_MAX_CHARS || /\n\s*\n|\$\$|```|^\s*(?:[-*] |\d+\. |\|)/m.test(body);
}

function placeBridges(beats) {
  return beats.map((beat, i) => {
    const previous = beats[i - 1];
    if (previous?.kind === "beat_callout" && ["bridge", "warning"].includes(previous.callout?.kind) && bridgeIsSubstantial(previous.callout)) {
      return { ...beat, fresh_page: true };
    }
    if (beat.kind !== "beat_callout" || !["bridge", "warning"].includes(beat.callout?.kind)) return beat;
    return bridgeIsSubstantial(beat.callout) ? { ...beat, fresh_page: true } : { ...beat, aside: true };
  });
}

function flattenLessonBeats(district, lesson) {
  if (lessonBeats.has(lesson)) return lessonBeats.get(lesson);
  const steps = new Map(district.steps.map((step, index) => [step.id, { step, index }]));
  const result = lesson.step_ids.flatMap((stepId) => {
    const entry = steps.get(stepId);
    if (!entry) return [];
    const { step, index } = entry;
    const authored = ["story_concept", "viz"].includes(step.kind) && Array.isArray(step.beats)
      ? step.beats.flatMap((beat) => {
        const kind = beat?.kind ?? (beat?.check ? "beat_check" : beat?.callout ? "beat_callout" : beat?.md ? "beat_md" : null);
        return ["beat_md", "beat_callout", "beat_check"].includes(kind) ? [{ ...beat, kind }] : [];
      }) : [];
    // Steps without authored beats still get paged: Kubo's line opens the first page, callouts get their own.
    const synthesized = !authored.length && ["story_concept", "viz"].includes(step.kind) && step.body_md
      ? [
        ...splitMdIntoPages(step.body_md).map((md, i) => ({ kind: "beat_md", md, story: i === 0 && step.kind === "story_concept" ? step.story : undefined })),
        ...(Array.isArray(step.callouts) ? step.callouts.map((callout) => ({ kind: "beat_callout", callout })) : []),
      ] : [];
    const textBeats = placeBridges(pagedTextBeats(authored.length ? authored : synthesized));
    // Most playgrounds open with an experiment. Vocabulary-heavy ones teach before opening the controls.
    const beats = textBeats.length ? [...textBeats] : [{ kind: step.kind }];
    if (step.kind === "viz") {
      if (!textBeats.length) beats.length = 0;
      const firstCheck = beats.findIndex((beat) => beat.kind === "beat_check");
      const opening = step.teach_before_viz ? (firstCheck < 0 ? beats.length : firstCheck) : 0;
      beats.splice(opening, 0, { kind: "viz", vizFirst: true, followsIntro: opening > 0 });
    }
    return beats.map((beat, beatIndex) => ({
      ...beat, step, stepId, stepIndex: index, beatIndex, isLastOfStep: beatIndex === beats.length - 1,
    }));
  });
  lessonBeats.set(lesson, result);
  return result;
}

// Finished: every step done, or a code exercise or lab explicitly skipped. Finished lessons unlock the next one.
function lessonDone(lesson) {
  return lesson.step_ids.every(isStepFinished);
}

function lessonFullyDone(lesson) {
  return lesson.step_ids.every(isStepDone);
}

function findNextLesson() {
  const units = state.data.districts;
  for (const [di, district] of units.entries()) {
    const lessons = lessonsForDistrict(district);
    const li = lessons.findIndex((lesson) => !lessonDone(lesson));
    if (li >= 0) return { di, li, lesson: lessons[li] };
  }
  return null;
}

function canOpenLesson(di, li, stepId = null, next = findNextLesson()) {
  const district = state.data.districts[di];
  const lesson = district && lessonsForDistrict(district)[li];
  if (!lesson || (stepId && !lesson.step_ids.includes(stepId))) return false;
  if (lessonDone(lesson)) return true;
  if (di !== next?.di || li !== next?.li) return false;
  if (!stepId || isStepDone(stepId)) return true;
  return lesson.step_ids.find((id) => !isStepDone(id)) === stepId;
}

const READING_BEATS = new Set(["beat_md", "beat_callout"]);
function lessonPageStart(beats, index) {
  // A short reading sequence stays together. A check can close it or request a clean page.
  const canFollowReading = (beat) => !beat.fresh_page
    && (READING_BEATS.has(beat.kind) || beat.kind === "beat_check");
  if (!canFollowReading(beats[index])) return index;
  let start = index;
  while (start > 0 && READING_BEATS.has(beats[start - 1].kind) && !beats[start].fresh_page) start--;
  // A bridge aside sits beside the text it follows: it stays on that text's page and takes no reading slot.
  // An aside that opens a page has no text to sit beside, so it counts like any other reading beat.
  if (beats[index].aside && index > start) return lessonPageStart(beats, index - 1);
  const besideText = (i) => beats[i].aside && i > start;
  let counted = 0;
  for (let i = start; i < index; i++) if (!besideText(i)) counted++;
  const readingOffset = Math.max(0, counted - (beats[index].kind === "beat_check" ? 1 : 0));
  const slot = 3 * Math.floor(readingOffset / 3);
  for (let i = start, seen = 0; i <= index; i++) {
    if (besideText(i)) continue;
    if (seen === slot) return i;
    seen++;
  }
  return index;
}

// The footer dots count only the incremental steps of the learner's current logical page: the beats the
// pager keeps together on one screen, reached one Continue at a time. Recall cards keep their own progress
// bar and are left out.
function pageSteps(beats, index) {
  const beat = beats[index];
  if (!beat || beat.kind.startsWith("beat_anki")) return null;
  const start = lessonPageStart(beats, index);
  // The page runs to the last beat that still belongs to it: the same page start, the same lesson step,
  // never across a fresh page or a part that renders on its own.
  let end = index;
  while (end + 1 < beats.length) {
    const next = beats[end + 1];
    if (next.stepId !== beat.stepId || next.kind.startsWith("beat_anki")) break;
    if (lessonPageStart(beats, end + 1) !== start) break;
    end++;
  }
  // A single-step page shows no dots; a page change starts the count over.
  return end > start ? { start, end } : null;
}

// iPhone-style dots for the steps of this page. Earlier steps are buttons that go back, like Back a step; the
// current step and steps ahead are plain dots, so the dots never open a step the learner has not reached.
function pageDotsHtml(beats, index) {
  const steps = pageSteps(beats, index);
  if (!steps) return "";
  const total = steps.end - steps.start + 1;
  const current = index - steps.start;
  return Array.from({ length: total }, (_, i) => {
    const label = `Step ${i + 1} of ${total} on this page`;
    if (i < current) return `<button type="button" class="page-dot is-past" data-page-beat="${steps.start + i}" aria-label="Back to ${label.toLowerCase()}"><span aria-hidden="true"></span></button>`;
    if (i === current) return `<span class="page-dot is-current" aria-current="step"><span aria-hidden="true"></span><span class="sr-only">${label}</span></span>`;
    return `<span class="page-dot is-ahead" aria-hidden="true"><span></span></span>`;
  }).join("");
}

function lessonSources(beats) {
  const seen = new Set();
  return beats.flatMap(({ step }) => Array.isArray(step.sources) ? step.sources : []).filter((source) => {
    if (!source?.url || source.primary === false || seen.has(source.url)) return false;
    seen.add(source.url);
    return true;
  });
}

// Kinds that always complete when advanced past: quizzes block until correct, reading steps just
// need their Continue. Labs only complete when run and code exercises only when their checks pass
// (or via a skip marker, which is not a pass), so those two can be left open.
const PILE_UNLOCKING_KINDS = new Set(["bet", "story_concept", "viz", "mcq", "numeric", "poe", "debrief"]);

// Start with up to five new cards, or restore the pending cards from the saved recap.
function lessonAnkiCards(lesson, pendingIds) {
  const cards = cloudCourse()
    ? (state.course?.content?.cards || []).map((card) => {
      const progress = state.progress?.srs_state?.[card.card_id];
      return { ...card, reviewed: Boolean(progress && ((progress.repetitions || 0) > 0 || (progress.lapses || 0) > 0)) };
    })
    : state.data.srs.all_cards || [];
  if (Array.isArray(pendingIds)) {
    const byId = new Map(cards.map((card) => [card.card_id, card]));
    return [...new Set(pendingIds)].slice(0, 5).map((id) => byId.get(id)).filter((card) =>
      card?.lesson_step_ids?.some((id) => lesson.step_ids.includes(id)));
  }
  // A locked card joins the fresh pile only when something will unlock it in time: it is unlocked
  // already, or the lesson still holds a step ahead that always completes on advance. A lesson
  // finished by skips alone (a skipped lab plus a skipped code exercise) has neither, and its
  // locked cards accept no rating: piling them up wedged the lesson short of its completion
  // screen and kept the next lesson closed.
  const districts = cloudCourse() ? (state.course?.content?.districts || []) : (state.data?.districts || []);
  const kinds = new Map(districts.flatMap((d) => d.steps || []).map((s) => [s.id, s.kind]));
  const unlocksAhead = (lesson.step_ids || []).some((id) => !isStepDone(id) && PILE_UNLOCKING_KINDS.has(kinds.get(id)));
  const rateable = (card) => unlocksAhead || (cloudCourse()
    ? Boolean(state.progress?.srs_state?.[card.card_id]?.unlocked)
    : card.unlocked !== false);
  return cards.filter((card) => rateable(card) && !card.reviewed && Array.isArray(card.lesson_step_ids)
    && card.lesson_step_ids.some((id) => lesson.step_ids.includes(id))).slice(0, 5);
}

// The recap uses the final content step as its cursor anchor without awarding it again.
function ankiBeats(lesson, beats, pendingIds) {
  const last = beats.at(-1);
  if (!last) return [];
  const cards = lessonAnkiCards(lesson, pendingIds);
  if (!cards.length) return [];
  const common = { ...last, isLastOfStep: false, vizFirst: false, story: undefined };
  return [
    { ...common, kind: "beat_anki_intro", beatIndex: last.beatIndex + 1, count: cards.length },
    ...cards.map((card, index) => ({ ...common, kind: "beat_anki", card, beatIndex: last.beatIndex + 2 + index })),
  ];
}

// A unit debrief plays as successive pages: the opening bet reveal, then unit Anki practice, then Obsidian
// notes. Each page is its own beat of the debrief step, so Back and resume land on the right page and only
// the last page completes the step. Pages without content are left out.
const DEBRIEF_PAGE_TITLES = { cards: "Practice with Anki cards", notes: "Write Obsidian notes" };
function debriefParts(step, districtId) {
  const parts = [];
  if (step.bet_step_id && step.bet_reveal_md) parts.push("bet");
  if ((state.data.srs.unit_packs?.[districtId] || []).length) parts.push("cards");
  if (showObsidianNotes() && (step.obsidian_concepts?.length || step.obsidian_prompt)) parts.push("notes");
  return parts.length ? parts : ["bet"];
}

function expandDebriefBeats(beats, districtId) {
  return beats.flatMap((beat) => {
    if (beat.kind !== "debrief") return [beat];
    const parts = debriefParts(beat.step, districtId);
    return parts.map((debriefPart, index) => ({
      ...beat, debriefPart, debriefFirst: index === 0, beatIndex: beat.beatIndex + index,
      isLastOfStep: beat.isLastOfStep && index === parts.length - 1,
    }));
  });
}

// Steps that only author body_md are paged automatically, so they have no beats to title. Their optional
// page_titles list names the prose pages in order (one entry per page, "" or null for none).
function applyPageTitles(beats) {
  const pages = new Map();
  return beats.map((beat) => {
    if (beat.kind !== "beat_md" || !Array.isArray(beat.step.page_titles)) return beat;
    const page = pages.get(beat.stepId) || 0;
    pages.set(beat.stepId, page + 1);
    const title = beat.step.page_titles[page];
    return beat.title || typeof title !== "string" || !title.trim() ? beat : { ...beat, title: title.trim() };
  });
}

function nextRecallIndex(cards, index, quality) {
  if (quality !== 0) return index + 1;
  cards.push(...cards.splice(index, 1));
  return index;
}

// ==================== Shared recall deck (Anki Cards view, lesson recall, unit review) ====================
// One deck everywhere: Kubo + progress + streak + XP above, a stack of at most five cards (the front
// card plus up to four edges at equal steps), reveal in place, and a rating row with an interval on
// every button. The standalone Anki Cards view is the reference; lessons and unit review reuse it.
const RECALL_STACK_MAX = 5;
// Each edge stands for the real card at that queue position (data-card), so the pile on screen
// always mirrors the review queue behind it.
function cardStackEdges(count, upcoming = []) {
  return Array.from({ length: Math.max(0, Math.min(RECALL_STACK_MAX, count) - 1) }, (_, index) =>
    `<span class="recap-card-edge" style="--depth:${index + 1}"${upcoming[index]?.card_id ? ` data-card="${esc(upcoming[index].card_id)}"` : ""} aria-hidden="true"></span>`).join("");
}

function recallRevealButtonHtml(id, shortcuts = false) {
  return shortcuts
    ? `<button id="${id}" class="btn-tactile accent full pill recall-reveal" aria-keyshortcuts="Space">Show answer <kbd class="keycap" aria-hidden="true">Space</kbd></button>`
    : `<button id="${id}" class="btn-tactile accent full pill recall-reveal">Show answer</button>`;
}

function recallDeckHtml({ card, index, total, remaining, upcoming = [], revealed = false, combo = 0, xp = 0, mood = "thinking",
  ids = {}, tag = "", note = "", shortcuts = false, compact = false }) {
  const { reveal = "recall-reveal", slot = "recall-answer-slot", actions = "recall-actions" } = ids;
  return `<div class="recall-session${compact ? " is-compact" : ""}">
    <div class="drill-hud">
      <div class="drill-hud-left">
        ${mascotHtml(mood, 44)}
        ${progressBarHtml(index, total, "Cards reviewed", "session-progress")}
      </div>
      <div class="drill-hud-stats">
        <span class="drill-stat-pill" title="Correct answers in a row this session"><span class="rank-stat-icon go">${ICONS.target}</span> ${numberFormat.format(combo)} in a row</span>
        <span class="drill-stat-pill"><span class="rank-stat-icon accent">${ICONS.bolt}</span> +${numberFormat.format(xp)} XP</span>
      </div>
    </div>
    <div class="drill-deck recap-stack" data-stack="${Math.min(RECALL_STACK_MAX, remaining)}">${cardStackEdges(remaining, upcoming)}
      <div class="flashcard drill-card recap-front" data-card="${esc(card.card_id)}">
        <div class="flashcard-top">
          ${tag}
          <span class="card-counter">Card ${numberFormat.format(Math.min(index + 1, total))} of ${numberFormat.format(total)}</span>
          ${note}
        </div>
        <div class="flashcard-front">${cardHtml(card.front)}</div>
        <div id="${slot}" class="flashcard-answer-slot">${revealed ? `<div class="flashcard-back">${cardHtml(card.back)}</div>` : ""}</div>
        <div id="${actions}" class="flashcard-actions">${revealed ? ratingButtonsHtml(card, false) : recallRevealButtonHtml(reveal, shortcuts)}</div>
      </div>
    </div>
  </div>`;
}

// Reveal in place: the answer fills its reserved slot and the rating row swaps into the same action
// area, so the card never re-mounts or jumps.
function revealRecallCard(root, card, { slotId, actionsId, keyed = false, onRate }) {
  const slot = root.querySelector("#" + slotId);
  const actions = root.querySelector("#" + actionsId);
  const front = slot.closest(".drill-card");
  if (keyed) {
    const deck = front?.closest(".drill-deck");
    deck?.getAnimations().forEach((animation) => animation.finish());
    front?.getAnimations().forEach((animation) => animation.finish());
    deck?.classList.add("is-settled");
    front?.classList.remove("refill", "is-revealing");
  } else {
    front?.classList.add("is-revealing");
  }
  slot.innerHTML = `<div class="flashcard-back${keyed ? "" : " answer-enter"}">${cardHtml(card.back)}</div>`;
  actions.innerHTML = ratingButtonsHtml(card, false);
  renderMath(slot);
  actions.querySelectorAll(".rate-btn").forEach((button) => { button.onclick = (event) => onRate(button, event); });
  slot.tabIndex = -1;
  slot.focus({ preventScroll: true });
}

// The rated card leaves without holding up the review: a detached copy of it plays the exit while the next
// card is already live underneath. The fling is captured before the deck re-renders and played on the new
// deck afterwards, so the on-screen pile always equals the review queue. Passed cards (Hard/Good/Easy)
// swing away down-right with a real angle, fully opaque and on top until they have left the card area -
// only then do they fade, so they never ghost over the new front card. Again lifts the card slightly, then
// drops it behind the whole pile (z-index below every edge by mid-animation) so it lands as the last
// visible edge, or disappears behind the pile when more than five cards are waiting.
// remainingAfter is the queue length from the next front card (inclusive) after this rating.
// Reduced motion skips the ghost entirely; the queue swap itself is instant.
function captureRecallFling(front, quality, remainingAfter = 0) {
  if (!front || prefersReducedMotion() || !front.animate) return null;
  const box = front.getBoundingClientRect();
  if (!box.width) return null;
  const ghost = front.cloneNode(true);
  ghost.removeAttribute("id");
  ghost.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  ghost.classList.remove("refill", "is-revealing", "recap-front");
  ghost.classList.add("recall-ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.style.borderColor = getComputedStyle(front).borderColor;
  return {
    ghost, box, quality: Number(quality), remainingAfter,
    // Keep the deck's own descendant styles: the fixed copy sits in a box-less wrapper carrying the deck scope's classes.
    hostClass: front.closest(".recall-session, .anki-beat, .drill-stage")?.className || "",
  };
}

function playRecallFling(scope, fling) {
  if (!fling) return;
  const { ghost, box, quality, remainingAfter, hostClass } = fling;
  let holder = ghost;
  const detach = (animation) => { animation.onfinish = animation.oncancel = () => holder.remove(); };
  if (quality >= 3) {
    // Pass: on the effects layer above the deck. Opaque and on top while it swings clear of the card
    // area; the fade starts only once no part of the card can overlap the new front card any more.
    const layer = document.getElementById("fx-layer");
    if (!layer) return;
    ghost.classList.add("is-fixed");
    Object.assign(ghost.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const host = document.createElement("div");
    host.className = hostClass;
    host.style.display = "contents";
    host.append(ghost);
    layer.append(host);
    holder = host;
    detach(ghost.animate([
      { transform: "translate(0px, 0px) rotate(0deg) scale(1)", opacity: 1 },
      { transform: "translate(320px, 520px) rotate(13deg) scale(.96)", opacity: 1, offset: .8 },
      { transform: "translate(410px, 640px) rotate(15deg) scale(.93)", opacity: 0 },
    ], { duration: 460, easing: "cubic-bezier(.45,.05,.6,.6)", fill: "forwards" }));
    return;
  }
  // Again: into the new stack itself, so it can pass behind the pile. It lifts while still on top and
  // opaque, drops below every edge (z-index 0) by mid-animation, then settles exactly onto the requeued
  // card's real slot: the last visible edge, or behind the whole pile when more than five cards wait.
  const stack = scope?.querySelector(".recap-stack");
  if (!stack) return;
  ghost.classList.add("is-in-stack");
  ghost.style.transformOrigin = "50% 0"; // the edges scale from their top edge, so the ghost must too
  stack.append(ghost);
  const depth = Math.min(Math.max(remainingAfter - 1, 0), RECALL_STACK_MAX - 1);
  const beyond = remainingAfter > RECALL_STACK_MAX;
  const settleScale = (1 - .04 * depth).toFixed(3);
  detach(ghost.animate([
    { transform: "translate(0px, 0px) rotate(0deg) scale(1)", opacity: 1, zIndex: 6 },
    { transform: "translate(-6px, -16px) rotate(-2deg) scale(1.03)", opacity: 1, zIndex: 6, offset: .32 },
    { transform: "translate(-4px, -18px) rotate(-1deg) scale(1)", opacity: 1, zIndex: 0, offset: .48 },
    { transform: `translate(0px, ${-8 * depth}px) rotate(0deg) scale(${settleScale})`, opacity: beyond ? 0 : 1, zIndex: 0 },
  ], { duration: 480, easing: "cubic-bezier(.3,.6,.25,1)", fill: "forwards" }));
}

// The next card rises into the front slot (edge 1 grows into the front card) and every edge slides one
// step forward; while the pile is full, a fresh card refills in at the very back.
function markRecallRefill(root) {
  const front = root.querySelector(".recap-front");
  const stack = front?.closest(".recap-stack");
  if (!front || prefersReducedMotion()) return;
  front.classList.remove("refill");
  void front.offsetWidth;
  front.classList.add("refill");
  if (!stack) return;
  const edges = [...stack.querySelectorAll(".recap-card-edge")];
  const full = Number(stack.dataset.stack) >= RECALL_STACK_MAX;
  edges.forEach((edge, index) => {
    edge.classList.remove("edge-shift", "edge-refill");
    void edge.offsetWidth;
    edge.classList.add(full && index === edges.length - 1 ? "edge-refill" : "edge-shift");
  });
}

// Feedback shared by every deck: streak, Kubo's mood, sound, sparkles and the XP float.
function recallFeedback(session, button, quality, xp) {
  if (quality >= 3) {
    session.combo = (session.combo || 0) + 1;
    session.xp = (session.xp || 0) + (xp?.gained || 0);
    session.mood = session.combo >= 3 ? "proud" : "happy";
    playSound("correct", session.combo);
    spawnSparkles(button, 10);
    if (xp?.gained > 0) spawnXpFloat(xpGainLabel(xp), button);
  } else {
    session.combo = 0;
    session.mood = "oops";
    playSound("wrong");
  }
}

function lessonRecallSession() {
  const lesson = state.lesson;
  lesson.recall ||= { combo: 0, xp: 0, mood: "thinking" };
  return lesson.recall;
}

function ankiBeatHtml(beat) {
  const { card } = beat;
  const beats = state.lesson.beats;
  const recallBeats = beats.filter((item) => item.kind === "beat_anki");
  const pendingBeats = beats.slice(state.beatIdx).filter((item) => item.kind === "beat_anki"
    && !state.lesson.recalledCardIds?.has(item.card.card_id));
  const pending = pendingBeats.length;
  const session = lessonRecallSession();
  return `<div class="anki-beat">${recallDeckHtml({
    card, index: recallBeats.length - pending, total: recallBeats.length, remaining: pending,
    upcoming: pendingBeats.slice(1, RECALL_STACK_MAX).map((item) => item.card),
    combo: session.combo, xp: session.xp, mood: session.mood,
    ids: { reveal: "lesson-recall-reveal", slot: "lesson-recall-slot", actions: "lesson-recall-actions" },
    shortcuts: drillShortcutsOn(),
  })}</div>`;
}

// Moves to another recall card inside the same page so the stack refills instead of the page re-mounting.
function swapRecallBeat(node, idx) {
  state.beatIdx = idx;
  storeLessonCursor();
  const beat = activeLessonBeat();
  renderPreserving(node, ankiBeatHtml(beat), ".drill-hud .progress-fill");
  renderMath(node);
  bindAnkiBeat(node, beat, idx);
  markRecallRefill(node);
  renderTopbar();
  renderMissionFooter();
  node.querySelector(".recall-reveal")?.focus({ preventScroll: true });
}

function bindAnkiBeat(node, beat, idx) {
  const lesson = state.lesson;
  const card = beat.card;
  const cardId = card.card_id;
  // No click-count filter: the OS reports a quick reveal-then-rate as a double click (detail 2), which used to
  // drop the rating. ratingCard and the beat check already stop a second rating of the same card.
  const rate = async (button) => {
    if (state.beatIdx !== idx || lesson.ratingCard || state.lesson !== lesson) return;
    lesson.ratingCard = true;
    node.querySelectorAll(".rate-btn").forEach((control) => { control.disabled = true; });
    const quality = Number(button.dataset.q);
    const pendingAfter = lesson.beats.slice(idx).filter((item) => item.kind === "beat_anki"
      && !lesson.recalledCardIds.has(item.card.card_id)).length - (quality === 0 ? 0 : 1);
    let res;
    let fling = null;
    try {
      void maybeAutoBoost();
      res = await api("/api/srs/rate", { card_id: cardId, quality });
      if (state.lesson !== lesson || state.beatIdx !== idx) return;
      if (res?.state) state.data = res.state;
      if (!lesson.reviewedCardIds.has(cardId)) {
        lesson.reviewedCardIds.add(cardId);
        countCardReview();
      }
      if (quality >= 3) recordLessonXp(res?.xp);
      trackEvent("card_rated", { quality });
      recallFeedback(lessonRecallSession(), button, quality, res?.xp);
      fling = captureRecallFling(node.querySelector(".recap-front"), quality, Math.max(pendingAfter, 0));
    } catch (_) {
      if (state.lesson !== lesson) return;
      node.querySelectorAll(".rate-btn").forEach((control) => { control.disabled = false; });
      toast("That rating couldn't be saved. Try again.", "error");
      button.focus({ preventScroll: true });
      return;
    } finally {
      lesson.ratingCard = false;
    }
    if (state.lesson !== lesson || state.beatIdx !== idx) return;
    if (quality === 0) {
      // Again: the card goes to the back of the pile and the next one comes up.
      swapRecallBeat(node, nextRecallIndex(lesson.beats, idx, quality));
      playRecallFling(node, fling);
      return;
    }
    lesson.recalledCardIds.add(cardId);
    let next = idx + 1;
    while (lesson.beats[next]?.kind === "beat_anki" && lesson.recalledCardIds.has(lesson.beats[next].card.card_id)) next++;
    if (lesson.beats[next]?.kind === "beat_anki") {
      swapRecallBeat(node, next);
      playRecallFling(node, fling);
    } else {
      playRecallFling(node, fling);
      advanceLesson(idx === lesson.beats.length - 1);
    }
  };
  const reveal = node.querySelector("#lesson-recall-reveal");
  if (reveal) {
    reveal.onclick = () => {
      if (state.beatIdx !== idx || state.lesson !== lesson) return;
      primeAudio();
      playSound("tap");
      revealRecallCard(node, card, {
        slotId: "lesson-recall-slot", actionsId: "lesson-recall-actions", keyed: reveal.dataset.keyed === "true", onRate: rate,
      });
      node.querySelector('.rate-btn[data-q="4"]')?.focus({ preventScroll: true });
    };
  } else {
    node.querySelectorAll(".rate-btn").forEach((button) => { button.onclick = (event) => rate(button, event); });
  }
}

// A newly unlocked unit is celebrated once, on the home path: the unit's banner unlocks, Kubo cheers, and focus
// lands on the unit's first lesson. It is short and always plays (no dialog to dismiss); with reduced motion the
// banner just shows its unlocked state. The path is inert while it plays so a stray click can't skip past it.
let unitUnlockPlaying = false;

function pendingUnitUnlock() {
  const next = findNextLesson();
  if (!next || next.di < 1 || next.li !== 0) return null;
  const district = state.data.districts[next.di];
  const key = recoveryKey(`chapter_opened:${district.id}`);
  return prefGet(key) ? null : { di: next.di, district, key };
}

function celebrateUnitUnlock() {
  if (unitUnlockPlaying || state.view !== "map" || state.modalOpen || onboardingStage() !== "done") return;
  const pending = pendingUnitUnlock();
  const section = pending && document.getElementById(`unit-${pending.di}`);
  if (!section?.getBoundingClientRect().height) return;
  prefSet(pending.key, "1");
  unitUnlockPlaying = true;
  const reduced = prefersReducedMotion();
  const banner = section.querySelector(".unit-banner");
  const path = document.querySelector(".path-layout") || document.getElementById("app-root");
  const ribbon = document.createElement("div");
  ribbon.className = "unit-unlock-ribbon";
  ribbon.setAttribute("role", "status");
  ribbon.innerHTML = `${mascotHtml("proud", 54)}<span><strong>Unit ${pending.di + 1} unlocked</strong><span>${esc(pending.district.chapter)}</span></span>`;
  banner?.after(ribbon);
  section.classList.add("unit-unlocking");
  section.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "start" });
  if (!reduced) {
    path.inert = true;
    window.Delight.playCompleteFanfare?.();
    window.Delight.triggerHaptic?.("complete");
    setTimeout(() => {
      if (!ribbon.isConnected) return;
      kuboJump(ribbon.querySelector(".kubo-wrap"));
      spawnSparkles(banner, 14);
    }, 320);
  }
  setTimeout(() => {
    path.inert = false;
    unitUnlockPlaying = false;
    section.classList.remove("unit-unlocking");
    section.classList.add("unit-unlocked");
    if (state.view !== "map") return;
    section.querySelector(".path-node.current")?.focus({ preventScroll: true });
  }, reduced ? 0 : 1500);
}

function openLesson(di, li, stepId = null, resume = null) {
  if ((state.inFlight && !resume) || !canOpenLesson(di, li, stepId)) return;
  const district = state.data.districts[di];
  const lesson = lessonsForDistrict(district)[li];
  if (!stepId && !resume) {
    const saved = readRecovery(recoveryKey("lesson"));
    if (saved?.lessonId === lesson.id && (saved.recap || saved.cardId)) resume = saved;
  }
  const contentBeats = expandDebriefBeats(applyPageTitles(flattenLessonBeats(district, lesson)), district.id);
  const beats = [...contentBeats, ...ankiBeats(lesson, contentBeats, resume?.pendingCards)];
  if (!beats.length) return;
  let start = stepId ? beats.findIndex((beat) => beat.stepId === stepId)
    : beats.findIndex((beat) => !isStepDone(beat.stepId) && beat.beatIndex >= Number(prefGet(beatCheckpointKey(beat)) || 0));
  if (resume?.recap === "intro") {
    start = beats.findIndex((beat) => beat.kind === "beat_anki_intro");
  } else if (resume?.cardId) {
    // Recall pages: rated cards drop out of the list, so find the card itself, else the next unrated one.
    const recall = beats.findIndex((beat) => beat.kind === "beat_anki" && beat.card.card_id === resume.cardId);
    const firstRecall = beats.findIndex((beat) => beat.kind === "beat_anki");
    start = recall >= 0 ? recall : firstRecall >= 0 ? firstRecall : beats.length - 1;
  } else if (resume) {
    const restored = beats.findIndex((beat) => beat.stepId === resume.stepId && beat.beatIndex === resume.beatIndex);
    if (restored >= 0) {
      // Prefer the first unfinished step if a local save failed before the cursor moved.
      if (resume.reviewing || (resume.direct && !isStepDone(resume.stepId))) start = restored;
      else if (start < 0 || beats[start].stepId === resume.stepId) start = Math.max(start, restored);
    }
  }
  if (start < 0) start = 0;
  primeAudio();
  const enter = () => {
    // A lesson finished during this visit (reload during its recall pages) is not a review: it keeps its chest.
    const reviewing = resume ? Boolean(resume.reviewing) && lessonDone(lesson) : lessonDone(lesson);
    const totalXp = Number(state.data.gamification.xp) || 0;
    const startingTotalXp = resume?.startingTotalXp ?? totalXp;
    const recoveredXp = Math.min(Number(resume?.gained) || 0, Math.max(0, totalXp - startingTotalXp));
    state.districtIdx = di;
    state.beatIdx = start;
    // Locked wrong answers survive reopening; a review pass starts clean.
    if (reviewing || !state.triedWrong) state.triedWrong = {};
    state.lesson = {
      lesson, beats, checks: new Map(), correctChecks: 0, bestCombo: 0,
      gained: recoveredXp, startingTotalXp, boosted: Boolean(resume?.boosted),
      startingCards: resume?.startingCards ?? state.data.srs.unlocked_count, startedAt: Date.now(),
      startingActivity: resume?.startingActivity ?? state.data.gamification.last_active_date, reviewing,
      direct: Boolean(stepId || resume?.direct), complete: false, freshStart: !stepId && !resume,
      startingQuestWins: resume ? undefined : Object.fromEntries(dailyQuestsFor().map((q) => [q.id, q.progress])),
      startingDailyXp: resume?.startingDailyXp ?? (state.data.gamification.daily_xp || 0),
      startingDailyDate: resume?.startingDailyDate ?? state.data.gamification.daily_xp_date,
      startingQuestClaim: resume?.startingQuestClaim ?? state.data.gamification.quest_claimed_date,
      reviewedCardIds: new Set(resume?.reviewedCards || []), recalledCardIds: new Set(),
    };
    if (reviewing && !stepId) {
      for (const id of lesson.step_ids) {
        delete state.stepFeedback[id];
        delete state.selectedMcq[id];
      }
    }
    state.view = "mission";
    trackEvent("lesson_started", { lesson_id: lesson.id });
    storeLessonCursor();
    render();
    maybeAutoBoost();
  };
  if (resume) enter();
  else window.Delight.withViewTransition(enter, "enter-lesson");
}

function storeLessonCursor() {
  const {
    lesson, reviewing, direct, gained, boosted, startingCards, startingTotalXp,
    startingActivity, startingDailyXp, startingDailyDate, startingQuestClaim,
  } = state.lesson;
  const beat = activeLessonBeat();
  const { stepId, beatIndex } = beat;
  const cardId = beat.kind === "beat_anki" ? beat.card.card_id : undefined;
  const recap = beat.kind === "beat_anki_intro" ? "intro" : cardId ? "cards" : undefined;
  const pendingCards = recap ? state.lesson.beats.slice(state.beatIdx)
    .filter((item) => item.kind === "beat_anki" && !state.lesson.recalledCardIds?.has(item.card.card_id))
    .map((item) => item.card.card_id) : undefined;
  prefSet(recoveryKey("lesson"), JSON.stringify({
    lessonId: lesson.id, stepId, beatIndex, reviewing, direct, recap, cardId, pendingCards,
    gained, boosted, startingCards, startingTotalXp, startingActivity, startingDailyXp, startingDailyDate, startingQuestClaim,
    reviewedCards: recap && state.lesson.reviewedCardIds ? [...state.lesson.reviewedCardIds] : undefined,
  }));
}

function resumeActiveLesson() {
  const key = recoveryKey("lesson");
  const cursor = readRecovery(key);
  if (!cursor) return false;
  for (const [di, district] of state.data.districts.entries()) {
    const lessons = lessonsForDistrict(district);
    const li = lessons.findIndex((lesson) => lesson.id === cursor.lessonId && lesson.step_ids.includes(cursor.stepId));
    if (li < 0) continue;
    if (cursor.reviewing || cursor.recap || cursor.cardId || !lessonDone(lessons[li])) {
      openLesson(di, li, null, cursor);
      return state.view === "mission";
    }
    break;
  }
  prefRemove(key);
  return false;
}

function beatCheckpointKey(beat) {
  return "beat_" + draftKey(beat.step).slice("draft_".length);
}

function xpGainLabel(xp) {
  const boosted = xp?.boosted || (xp?.gained > 0 && boostMultiplier() > 1);
  const mult = xp?.mult > 1 ? xp.mult : boostMultiplier();
  return `+${numberFormat.format(xp?.gained || 0)} XP${boosted ? ` (${mult}× Boost)` : ""}`;
}

// Side effects every XP award can carry: streak rescues, daily goal bonuses, and free booster tokens.
function noteXpRewards(xp) {
  if (!xp) return;
  if (xp.streak_saved_on_ice) {
    notify({
      tier: "milestone", key: "streak-ice", icon: "ice", kicker: "Streak saved on ice",
      title: "A Streak Freeze protected your streak.", detail: "It was saved while you were away.",
    });
    window.Delight.playFrostChime?.();
    checkBadge("freezes", state.data.gamification.streak_frozen_dates?.length || 0);
  }
  if (state.view !== "mission" && xp.daily_goal_reached) {
    notify({
      tier: "milestone", key: "daily-goal", icon: "gem", kicker: "Daily goal",
      title: "Daily goal reached.", detail: ["+", gemAmountPart(xp.daily_goal_gems), "."],
    });
  }
  if (xp.unit_token) {
    notify({
      tier: "boost", key: "xp-boost", icon: "flask-silver", kicker: "Unit complete",
      title: "2× elixir added",
    });
    const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "boosts");
    checkBadge("boosts", ...badgeProgress(badge));
  }
  if (xp.quests_won?.length) celebrateQuestWins(xp.quests_won);
}

// Pomodoro focus timer
const TIMER_MODES = {
  focus: { tab: "Focus", title: "Focus session", minutes: 25 },
  short: { tab: "Short break", title: "Short break", minutes: 5 },
  long: { tab: "Long break", title: "Long break", minutes: 15 },
};
const TIMER_PRESETS = [5, 15, 25, 45];
const RING_RADIUS = 64;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
state.timer.durations = { focus: 25, short: 5, long: 15 };

function formatTime(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function stopTimerInterval() {
  clearInterval(state.timer.interval);
  state.timer.interval = null;
  state.timer.running = false;
}

function setTimerMode(mode) {
  stopTimerInterval();
  state.timer.mode = mode;
  state.timer.total = state.timer.durations[mode] * 60;
  state.timer.left = state.timer.total;
  patchTimerUi();
}

function setTimerMinutes(mins) {
  state.timer.durations[state.timer.mode] = Math.max(1, Math.min(180, Math.round(mins)));
  setTimerMode(state.timer.mode);
}

function claimFocusSprint(course, minutes) {
  if (state.course !== course || !state.data) return;
  if (state.inFlight) {
    setTimeout(() => claimFocusSprint(course, minutes), 150);
    return;
  }
  guarded(null, async () => {
    const res = await api("/api/sprint/claim", { minutes });
    if (state.course !== course) return;
    state.data = res.state;
    notify({
      tier: "milestone", key: "focus-sprint", icon: "bolt", kicker: "Focus session",
      title: "Focus session complete.", detail: `+${res.xp?.gained ?? 0} XP.`,
    });
    checkProgressAchievements();
    if (state.view !== "courses") renderTopbar();
  });
}

function finishTimerSession(course) {
  stopTimerInterval();
  if (state.timer.mode === "focus") {
    state.timer.cycle = Math.min(4, state.timer.cycle + 1);
    playSound("timer");
    claimFocusSprint(course, Math.round(state.timer.total / 60));
    setTimerMode(state.timer.cycle >= 4 ? "long" : "short");
  } else {
    playSound("continue");
    if (state.timer.mode === "long") state.timer.cycle = 0;
    setTimerMode("focus");
  }
}

function toggleTimer() {
  if (state.timer.running) {
    stopTimerInterval();
  } else {
    state.timer.running = true;
    const course = state.course;
    const endsAt = Date.now() + state.timer.left * 1000;
    state.timer.interval = setInterval(() => {
      state.timer.left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      if (state.timer.left <= 0) finishTimerSession(course);
      else patchTimerUi();
    }, 1000);
  }
  patchTimerUi();
}

function resetTimer() {
  stopTimerInterval();
  state.timer.left = state.timer.total;
  patchTimerUi();
}

function timerWidgetHtml() {
  const t = state.timer;
  const mode = TIMER_MODES[t.mode];
  const dots = Array.from({ length: 4 }, (_, i) => `<span class="pomo-dot ${i < t.cycle ? "done" : ""}"></span>`).join("");
  const popover = `<div id="timer-popover" class="timer-popover" data-open="${t.popoverOpen}" ${t.popoverOpen ? "" : "inert"} role="dialog" aria-label="Pomodoro timer">
      <div class="pomo-tabs" role="group" aria-label="Timer mode">
        ${Object.entries(TIMER_MODES).map(([id, m]) => `<button type="button" class="pomo-tab" data-mode="${id}" aria-pressed="${t.mode === id}">${m.tab}</button>`).join("")}
      </div>
      <div class="pomo-ring-wrap">
        <svg class="pomo-ring" viewBox="0 0 148 148" width="148" height="148" aria-hidden="true">
          <circle class="pomo-track" cx="74" cy="74" r="${RING_RADIUS}"/>
          <circle id="pomo-arc" class="pomo-arc ${t.mode === "focus" ? "" : "break"}" cx="74" cy="74" r="${RING_RADIUS}" transform="rotate(-90 74 74)"
            stroke-dasharray="${RING_LENGTH.toFixed(2)}" stroke-dashoffset="${(RING_LENGTH * (1 - t.left / t.total)).toFixed(2)}"/>
        </svg>
        <div class="pomo-readout">
          <span id="pomo-time" class="pomo-time">${formatTime(t.left)}</span>
          <span id="pomo-mode" class="pomo-mode">${esc(mode.title)}</span>
        </div>
      </div>
      <div class="pomo-controls">
        <button type="button" id="pomo-toggle" class="btn-tactile go pill">${t.running ? "Pause" : "Start"}</button>
        <button type="button" id="pomo-reset" class="btn-tactile secondary pill">Reset</button>
      </div>
      <div class="pomo-cycle">
        <span class="pomo-dots" aria-label="${t.cycle} of 4 focus sessions done">${dots}</span>
        <span id="pomo-note" class="pomo-note" ${t.mode === "focus" ? "" : "hidden"}>+25 XP on completion</span>
      </div>
      <details class="pomo-custom">
        <summary>Session length</summary>
        <div class="timer-presets">
          ${TIMER_PRESETS.map((m) => `<button type="button" class="timer-preset-btn" data-mins="${m}" aria-pressed="${t.durations[t.mode] === m}">${m}m</button>`).join("")}
        </div>
        <div class="timer-custom-row">
          <input id="timer-custom-in" aria-label="Custom session length in minutes" class="timer-custom-input" type="text" inputmode="numeric" placeholder="Minutes" value="${t.durations[t.mode]}"/>
          <button type="button" id="timer-custom-set" class="timer-set-btn">Set</button>
        </div>
      </details>
      <div id="timer-feedback" role="status" class="modal-msg"></div>
    </div>`;

  return `
    <div class="timer-anchor" id="timer-anchor">
      <div class="timer-capsule ${t.running ? "running" : ""}">
        <button id="timer-open-pop" class="timer-time-btn" aria-label="Open Pomodoro timer" aria-expanded="${t.popoverOpen}" aria-controls="timer-popover" aria-haspopup="dialog">
          ${ICONS.clock}
          <span id="timer-readout" class="timer-readout">${formatTime(t.left)}</span>
        </button>
        <button id="timer-toggle" class="timer-act-btn ${t.running ? "active" : ""}" aria-label="${t.running ? "Pause" : "Start"} timer">
          ${t.running ? ICONS.pause : ICONS.play}
        </button>
      </div>
      ${popover}
    </div>`;
}

// Updates the capsule and the open panel in place so focus and the open <details> survive every tick.
function patchTimerUi() {
  const t = state.timer;
  const readout = document.getElementById("timer-readout");
  if (readout) readout.textContent = formatTime(t.left);
  document.querySelector(".timer-capsule")?.classList.toggle("running", t.running);
  const tog = document.getElementById("timer-toggle");
  if (tog) {
    tog.classList.toggle("active", t.running);
    tog.setAttribute("aria-label", `${t.running ? "Pause" : "Start"} timer`);
    tog.innerHTML = t.running ? ICONS.pause : ICONS.play;
  }
  const pop = document.getElementById("timer-popover");
  if (!pop) return;
  pop.querySelector("#pomo-time").textContent = formatTime(t.left);
  pop.querySelector("#pomo-mode").textContent = TIMER_MODES[t.mode].title;
  const arc = pop.querySelector("#pomo-arc");
  arc.setAttribute("stroke-dashoffset", (RING_LENGTH * (1 - t.left / t.total)).toFixed(2));
  arc.classList.toggle("break", t.mode !== "focus");
  pop.querySelector("#pomo-toggle").textContent = t.running ? "Pause" : "Start";
  pop.querySelector("#pomo-note").hidden = t.mode !== "focus";
  pop.querySelectorAll(".pomo-tab").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === t.mode)));
  pop.querySelectorAll("[data-mins]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.mins) === t.durations[t.mode])));
  pop.querySelectorAll(".pomo-dot").forEach((d, i) => d.classList.toggle("done", i < t.cycle));
  pop.querySelector(".pomo-dots").setAttribute("aria-label", `${t.cycle} of 4 focus sessions done`);
  const input = pop.querySelector("#timer-custom-in");
  if (document.activeElement !== input) input.value = t.durations[t.mode];
}

function bindTimerControls() {
  const openBtn = document.getElementById("timer-open-pop");
  if (openBtn) {
    openBtn.onclick = (e) => {
      e.stopPropagation();
      state.timer.popoverOpen = !state.timer.popoverOpen;
      patchTimerPopover();
    };
  }
  const tog = document.getElementById("timer-toggle");
  if (tog) tog.onclick = (e) => { e.stopPropagation(); toggleTimer(); };

  const pop = document.getElementById("timer-popover");
  if (!pop) return;
  pop.onclick = (e) => e.stopPropagation();
  pop.querySelectorAll(".pomo-tab").forEach((b) => { b.onclick = () => setTimerMode(b.dataset.mode); });
  pop.querySelector("#pomo-toggle").onclick = toggleTimer;
  pop.querySelector("#pomo-reset").onclick = resetTimer;
  pop.querySelectorAll("[data-mins]").forEach((b) => { b.onclick = () => setTimerMinutes(Number(b.dataset.mins)); });
  const inp = pop.querySelector("#timer-custom-in");
  const feedback = pop.querySelector("#timer-feedback");
  inp.oninput = () => {
    inp.removeAttribute("aria-invalid");
    feedback.textContent = "";
  };
  const applyCustom = () => {
    const n = Number((inp.value || "").trim());
    if (Number.isInteger(n) && n >= 1 && n <= 180) {
      setTimerMinutes(n);
      return;
    }
    inp.setAttribute("aria-invalid", "true");
    feedback.textContent = "Enter a whole number from 1 to 180.";
    inp.focus();
  };
  pop.querySelector("#timer-custom-set").onclick = applyCustom;
  inp.onkeydown = (e) => { if (e.key === "Enter") applyCustom(); };
}

function patchTimerPopover(restoreFocus = false) {
  const pop = document.getElementById("timer-popover");
  const trigger = document.getElementById("timer-open-pop");
  if (!pop || !trigger) return;
  pop.dataset.open = String(state.timer.popoverOpen);
  pop.inert = !state.timer.popoverOpen;
  trigger.setAttribute("aria-expanded", String(state.timer.popoverOpen));
  if (state.timer.popoverOpen) pop.querySelector("button")?.focus({ preventScroll: true });
  else if (restoreFocus) trigger.focus();
}

document.addEventListener("click", () => {
  if (state.timer.popoverOpen) {
    state.timer.popoverOpen = false;
    patchTimerPopover();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || state.modalOpen) return;
  if (state.timer.popoverOpen) {
    state.timer.popoverOpen = false;
    patchTimerPopover(true);
  }
});

// Calm Top Bar
let lastPresentedStreak;

function showCoursePath(kind = "tab") {
  if (state.inFlight || state.view === "map") return;
  playSound("tap");
  const enter = () => {
    homeScrolledOnce = false;
    state.view = "map";
    window.scrollTo({ top: 0, behavior: "instant" });
    render();
  };
  if (state.view === "shop") enter();
  else window.Delight.withViewTransition(enter, kind);
}

// Kubo hops once when the pointer arrives, finishes the hop, then rests briefly.
// CSS :hover restarted the animation on every enter/leave, which stuttered when people swiped across the path.
function kuboHop(el) {
  if (!el || el.classList.contains("is-hopping") || prefersReducedMotion()) return;
  if (Date.now() - (Number(el.dataset.hopAt) || 0) < 900) return;
  el.dataset.hopAt = String(Date.now());
  el.classList.add("is-hopping");
  el.addEventListener("animationend", () => el.classList.remove("is-hopping"), { once: true });
}
function hopTargetFor(node) {
  const host = node?.closest?.(".path-node-row, #btn-rank-reward");
  return host ? { host, kubo: host.querySelector(".node-kubo-side > span, :scope > .kubo-wrap") } : null;
}
document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse") return;
  const target = hopTargetFor(event.target);
  if (target && !target.host.contains(event.relatedTarget)) kuboHop(target.kubo);
}, { passive: true });
document.addEventListener("focusin", (event) => kuboHop(hopTargetFor(event.target)?.kubo));

// The section the header presents. Settings is a modal surface over a section, not a section of its own:
// while it is open the header keeps the presentation of the section it was opened from, so opening
// Settings never flips tabs, highlights, or the Today button's visibility.
function headerSectionView() {
  if (state.view !== "settings") return state.view;
  return state.viewBehindSettings || "map";
}

function renderTopbar() {
  const bar = document.getElementById("topbar");
  const g = state.data.gamification;
  const streakIncreased = lastPresentedStreak?.course === state.course
    && lastPresentedStreak?.user === state.sbUser?.id
    && g.streak_days > lastPresentedStreak?.days;
  lastPresentedStreak = { course: state.course, user: state.sbUser?.id, days: g.streak_days };

  if (state.view === "mission") {
    const { beats } = state.lesson;
    // Count finished beats, so the bar only fills once the last beat is actually done. The value starts at a real
    // zero; the CSS start cap keeps a sliver of fill visible there (shared with the recall bar).
    const finished = state.lesson.complete ? beats.length : state.beatIdx;
    const ratio = finished / beats.length;
    const milestones = beats.slice(1).map((_, i) => {
      const at = (i + 1) / beats.length;
      return `<span class="progress-milestone ${at < ratio ? "passed" : ""}" style="left:${(at * 100).toFixed(2)}%"></span>`;
    }).join("");
    renderPreserving(bar, `
      <div class="lesson-topbar-inner">
        <div class="lesson-topbar-left">
          <button id="btn-exit-lesson" class="icon-ghost" aria-label="Exit lesson to course">${ICONS.close}</button>
          <button id="btn-report-issue" class="icon-ghost report-issue-btn" aria-label="Report an issue" title="Report an issue">${ICONS.flag}</button>
        </div>
        <div class="progress-track session-progress lesson-progress" role="progressbar" aria-label="Lesson progress" aria-valuemin="0" aria-valuemax="${beats.length}" aria-valuenow="${finished}">
          <div class="progress-fill" style="--progress: ${ratio.toFixed(4)}"></div>
          ${milestones}
        </div>
        <div class="lesson-topbar-right">
          ${boostPillHtml("compact")}
          <span class="lesson-stat ${g.streak_on_ice ? "iced" : ""}" title="Day streak"><span class="lesson-stat-icon warn ${streakIncreased ? "streak-lit" : ""}">${g.streak_on_ice ? ICONS.snow : ICONS.flame}</span><span class="tabular">${esc(g.streak_days)}</span><span class="sr-only"> day streak</span></span>
          <span class="lesson-stat" title="Gems">${gemsHtml()}<span class="sr-only"> gems</span></span>
          <span class="lesson-stat" title="Total XP" data-xp-total><span class="lesson-stat-icon accent">${ICONS.bolt}</span><span class="tabular">${numberFormat.format(g.xp)}</span><span class="sr-only"> XP</span></span>
        </div>
      </div>`, ".progress-fill");
    document.getElementById("btn-exit-lesson").onclick = leaveLesson;
    document.getElementById("btn-report-issue").onclick = () => { playSound("tap"); openIssueReport(); };
    syncBoostTicker();
    return;
  }

  const headerView = headerSectionView();
  renderPreserving(bar, `
    <div class="topbar-inner course-topbar ${headerView === "map" ? "course-topbar-home" : ""}">
      <div class="topbar-left">
        <button id="btn-brand" class="wordmark" aria-label="Delightful, course home">${mascotHtml("idle", 44)}<span class="brand-name">Delightful</span></button>
        <nav class="nav-tabs" aria-label="Sections">
          <button id="tab-map" class="nav-tab ${headerView === "map" ? "active" : ""}" title="Learn" ${headerView === "map" ? 'aria-current="page"' : ""}>${ICONS.book}<span>Learn</span></button>
          <button id="tab-drill" class="nav-tab ${headerView === "drill" ? "active" : ""}" title="Anki Cards" ${headerView === "drill" ? 'aria-current="page"' : ""}>${ICONS.cards}<span>Anki Cards</span><span class="tab-count" aria-label="${numberFormat.format(state.data.srs.due_count)} due">${numberFormat.format(state.data.srs.due_count)}</span></button>
          ${socialNavTabsHtml(headerView)}
        </nav>
      </div>
      <div class="topbar-right">
        <div class="topbar-wallet" role="group" aria-label="Learning progress">
          ${boostPillHtml()}
          ${streakButtonHtml("btn-streak-top", "topbar-streak")}
          <button type="button" id="btn-gems" class="wallet-stat wallet-shop ${headerView === "shop" ? "active" : ""}" ${headerView === "shop" ? 'aria-current="page"' : ""}
            aria-label="${numberFormat.format(Number(g.gems) || 0)} Gems. Shop">${gemsHtml()}</button>
          <button type="button" id="btn-xp-progress" class="wallet-stat wallet-xp" aria-haspopup="dialog" aria-label="${numberFormat.format(g.xp)} XP. View XP progress"><span class="lesson-stat-icon accent">${ICONS.bolt}</span><span>${numberFormat.format(g.xp)} <span class="wallet-xp-unit">XP</span></span></button>
        </div>
        <button type="button" id="btn-today-top" class="icon-ghost today-top-button" aria-label="Today's quests" aria-haspopup="dialog" title="Today's quests">${sizedIcon("target", 21)}</button>
        ${themeButtonHtml("btn-theme-top", "theme-top-button")}
        <button id="btn-account" type="button" class="avatar-btn gear-btn" aria-label="Settings" title="Settings">${ICONS.settings}</button>
      </div>
    </div>`);

  document.getElementById("btn-brand").onclick = () => {
    if (state.view === "map") {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "instant" : "smooth" });
      return;
    }
    showCoursePath();
  };
  document.getElementById("tab-map").onclick = () => showCoursePath();
  document.getElementById("tab-drill").onclick = () => { playSound("tap"); startDrillSession(); };
  const themeTop = document.getElementById("btn-theme-top");
  if (themeTop) themeTop.onclick = () => toggleTheme();
  bar.querySelectorAll("[data-social-tab]").forEach((tab) => { tab.onclick = () => showSocialView(tab.dataset.socialTab); });
  document.getElementById("btn-account").onclick = (event) => { playSound("tap"); openSettingsModal("account", event.currentTarget); };
  bindStreakButtons(bar);
  document.getElementById("btn-today-top").onclick = (event) => {
    playSound("tap");
    showMenuScreen("Today's quests", todayRailHtml(state.data.gamification, { inDialog: true }), event.currentTarget, "quest-dialog");
  };
  document.getElementById("btn-gems").onclick = () => showShopPage();
  const xpButton = document.getElementById("btn-xp-progress");
  if (xpButton) xpButton.onclick = (event) => {
    playSound("tap");
    showMenuScreen("XP progress", xpProgressHtml(state.data.gamification), event.currentTarget, "xp-progress-dialog");
  };
  syncBoostTicker();
}

function xpProgressHtml(wallet) {
  const today = questDay();
  const earnedToday = wallet.daily_xp_date === today ? Number(wallet.daily_xp) || 0 : 0;
  const earnedWeek = wallet.weekly_xp_reset_date === weekStart(today) ? Number(wallet.weekly_xp) || 0 : 0;
  const total = Number(wallet.xp) || 0;
  const { level, ceiling, intoLevel, span } = levelProgress(total);
  const formatXp = (xp) => `${numberFormat.format(xp)} XP`;
  const track = (value, max, tone) => `<div class="today-track xp-report-track" aria-hidden="true"><div class="today-fill ${tone}" style="--progress:${Math.min(1, value / Math.max(max, 1))}"></div></div>`;
  const goal = Number(wallet.daily_goal) || DEFAULT_DAILY_GOAL;
  return `<div class="xp-report">
    <section aria-label="Current level">
      <div class="xp-report-heading"><span>${esc(rankName(level))}</span><strong>${formatXp(total)} total</strong></div>
      ${ceiling === null ? "" : track(intoLevel, span, "xp")}
      <p class="today-sub">${ceiling === null ? "Max level reached" : `${formatXp(ceiling - total)} to Level ${level + 1}`}</p>
    </section>
    <section aria-label="Daily goal">
      <div class="xp-report-heading"><span>Daily goal</span><strong>${formatXp(earnedToday)} / ${formatXp(goal)}</strong></div>
      ${track(earnedToday, goal, "xp-daily")}
    </section>
    <figure aria-label="XP earned today and this week, shown on the same scale">
      <figcaption>XP earned</figcaption>
      ${[["Today", earnedToday], ["This week", earnedWeek]].map(([label, value]) => `<div class="xp-report-heading"><span>${label}</span><strong>${formatXp(value)}</strong></div>${track(value, Math.max(earnedToday, earnedWeek), "xp-earned")}`).join("")}
    </figure>
  </div>`;
}

function socialNavTabsHtml(sectionView = state.view) {
  const incoming = state.sbUser ? state.friendRequests?.incoming?.length || 0 : 0;
  const tab = (view, icon, label, extra = "") => `<button id="tab-${view}" class="nav-tab ${sectionView === view ? "active" : ""}" data-social-tab="${view}" title="${label}" ${sectionView === view ? 'aria-current="page"' : ""}>${sizedIcon(icon, 17)}<span>${label}</span>${extra}</button>`;
  return tab("league", "trophy", "League")
    + tab("friends", "users", "Friends", incoming ? `<span class="tab-count social-count" aria-label="${incoming} friend ${incoming === 1 ? "request" : "requests"}">${incoming}</span>` : "");
}

function streakButtonHtml(id, extraClass = "") {
  const g = state.data.gamification;
  const iced = Boolean(g.streak_on_ice);
  const days = Number(g.streak_days) || 0;
  return `<button type="button" id="${id}" class="streak-btn ${extraClass} ${iced ? "iced" : ""}" data-open-streak aria-haspopup="dialog"
      aria-label="${numberFormat.format(days)}-day streak${iced ? ", protected on ice" : ""}. Open streak details">
    <span class="streak-btn-icon" aria-hidden="true">${iced ? ICONS.snow : ICONS.flame}</span><span class="tabular">${numberFormat.format(days)}</span></button>`;
}

function bindStreakButtons(root) {
  root.querySelectorAll("[data-open-streak]").forEach((button) => {
    button.onclick = () => { playSound("tap"); openStreakModal(button); };
  });
}

// One interval updates every visible boost timer until the last boost ends.
let boostTicker = null;

function boostBottle(pct, size) {
  return gameObject(boostIconName(pct), size);
}

function boostIconName(pct) {
  return `flask-${pct >= 300 ? "gold" : pct >= 200 ? "silver" : "bronze"}`;
}

// One key for every boost state change: a card already on screen is replaced in place, so an
// end immediately followed by the next start reads as one event, not two.
function notifyBoostState(ended, next = null) {
  notify({
    tier: "boost", key: "xp-boost", icon: next ? boostIconName(next) : "flask", kicker: "XP Boost",
    title: `${formatMult(ended)} XP Boost ended.`,
    detail: next ? `${formatMult(next)} is running now.` : "",
  });
}

function boostPillHtml(extraClass = "") {
  const left = boostRemaining();
  if (!left) return "";
  const mult = boostMultiplier();
  return `<span class="boost-pill ${extraClass}" role="timer" data-boost-mult="${mult}" title="${formatMult(boostPct())} XP boost" aria-label="${boostSpokenLabel(mult, left)}">
    <span class="boost-pill-icon" aria-hidden="true">${boostBottle(boostPct(), 24)}</span>
    <span class="tabular" data-boost-countdown aria-hidden="true">${formatTime(left)}</span></span>`;
}

// Spoken form of the countdown. role="timer" is aria-live="off", so refreshing the label each
// tick is announced only when assistive tech reads the pill, never as a stream of updates.
function boostSpokenLabel(mult, left) {
  const minutes = Math.floor(left / 60), seconds = left % 60;
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [minutes ? unit(minutes, "minute") : "", seconds || !minutes ? unit(seconds, "second") : ""].filter(Boolean);
  return `${mult}x XP boost active, ${parts.join(" ")} remaining`;
}

function stopBoostTicker() {
  clearInterval(boostTicker);
  boostTicker = null;
}

function syncBoostTicker() {
  const active = boostRemaining() > 0;
  document.body?.classList?.toggle("xp-boosted", active);
  if (!active) return stopBoostTicker();
  boostTickerPct = boostPct();
  if (!boostTicker) boostTicker = setInterval(tickBoost, 1000);
}

let boostTickerPct = 0;

function tickBoost() {
  const { left, pct } = boostView();
  const handover = left > 0 && boostTickerPct && pct !== boostTickerPct;
  const ended = boostTickerPct || 200;
  boostTickerPct = pct;
  document.querySelectorAll("[data-boost-countdown]").forEach((el) => { el.textContent = formatTime(left); });
  document.querySelectorAll("[data-boost-meter]").forEach((el) => { el.style?.setProperty?.("--boost-left", boostFraction(left)); });
  document.querySelectorAll("[data-boost-mult]").forEach((el) => {
    const activeLabel = boostSpokenLabel(Number(el.dataset?.boostMult) || pct / 100, left);
    const readyLabel = el.dataset?.boostReady;
    el.setAttribute?.("aria-label", readyLabel ? `${activeLabel}, ${readyLabel}` : activeLabel);
  });
  if (handover && state.data && state.view !== "courses") {
    // The next queued boost took over: redraw the pills with its multiplier.
    notifyBoostState(ended, pct);
    renderTopbar();
    if (state.lesson?.completionPhase === "quest") updateLessonQuest();
    refreshTodayDialog();
  }
  if (left > 0) return;
  stopBoostTicker();
  boostTickerPct = 0;
  document.body?.classList?.remove("xp-boosted");
  if (!state.data || state.view === "courses" || (state.sbClient && !state.sbUser)) return;
  notifyBoostState(ended);
  if (state.lesson?.completionPhase === "quest") updateLessonQuest();
  renderTopbar();
  if (state.view === "map") renderMap();
  refreshTodayDialog();
}

async function toggleSound() {
  if (state.inFlight || !state.data) return;
  primeAudio();
  const next = !state.data.gamification.sound_enabled;
  try {
    await api("/api/sound", { enabled: next });
  } catch (err) {
    toast(err.message, "error");
    return;
  }
  state.data.gamification.sound_enabled = next;
  const pref = document.getElementById("pref-sound");
  if (pref) pref.setAttribute("aria-checked", String(next));
  if (next) playSound("correct");
}

// Dialog shell shared by Kubo Rewards, Settings and course dialogs
function closeModal() {
  const dialog = document.querySelector("#modal-host dialog[open]");
  if (!dialog) return;
  if (dialog.classList.contains("trophy-dialog") && !dialog.classList.contains("menu-screen") && !prefersReducedMotion()) {
    if (dialog.classList.contains("is-leaving")) return;
    dialog.classList.add("is-leaving");
    setTimeout(() => finishCloseModal(dialog), 210);
    return;
  }
  finishCloseModal(dialog);
}

function finishCloseModal(dialog) {
  if (!dialog.isConnected || !dialog.open) return;
  stopAuthTimer();
  dialog.close();
  setTimeout(() => dialog.remove(), 140);
  document.body.classList.remove("dialog-open");
  state.modalOpen = false;
  const trigger = state.modalTrigger;
  const target = trigger?.isConnected ? trigger : document.getElementById(trigger?.id || "btn-account");
  target?.focus?.();
  state.modalTrigger = null;
}

function showDialog(title, content, trigger = document.activeElement, extraClass = "") {
  const host = document.getElementById("modal-host");
  if (!state.modalOpen) state.modalTrigger = trigger;
  state.timer.popoverOpen = false;
  patchTimerPopover();
  host.innerHTML = `<dialog class="modal-card studio-dialog ${extraClass}" aria-labelledby="dialog-title">
    <div class="modal-head">
      <h2 id="dialog-title">${esc(title)}</h2>
      <button id="btn-close-modal" class="icon-ghost" aria-label="Close">${ICONS.close}</button>
    </div>${content}
  </dialog>`;
  const dialog = host.querySelector("dialog");
  state.modalOpen = true;
  document.body.classList.add("dialog-open");
  dialog.showModal();
  dialog.querySelector("#btn-close-modal").focus();
  dialog.oncancel = (event) => { event.preventDefault(); closeModal(); };
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeModal();
  };
  dialog.querySelector("#btn-close-modal").onclick = closeModal;
  dialog.onkeydown = (event) => {
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  return dialog;
}

function showMenuScreen(title, content, trigger, extraClass = "") {
  return showDialog(title, content, trigger, `menu-screen ${extraClass}`);
}

// Report an issue: a quiet flag in the lesson top bar and in Settings. Never a gate, never in the
// way of Continue. One compact dialog, one attached context line the learner can read before sending.
const ISSUE_CATEGORIES = [
  { id: "typo_wording", label: "Typo or wording" },
  { id: "wrong_answer", label: "Wrong answer or wrong check result" },
  { id: "confusing", label: "Confusing explanation" },
  { id: "broken", label: "Something is broken" },
  { id: "other", label: "Other" },
];
const ISSUE_MESSAGE_MAX = 1000;

// Pure: a live snapshot becomes the small context object sent with the report. No screenshots,
// no lesson code contents, only where the learner is and how the app is running.
function issueReportContext(snapshot) {
  const text = (value) => String(value ?? "").trim().slice(0, 200);
  const context = {
    course: text(snapshot.course),
    unit: text(snapshot.unit),
    lesson: text(snapshot.lesson),
    step_id: text(snapshot.stepId),
    theme: text(snapshot.theme),
    app_version: text(snapshot.appVersion),
    viewport: text(snapshot.viewport),
  };
  if (snapshot.beatIndex !== null && snapshot.beatIndex !== undefined) {
    context.beat_index = Math.max(0, Number(snapshot.beatIndex) || 0);
  }
  return Object.fromEntries(Object.entries(context).filter(([, value]) => value !== ""));
}

// Pure: the context as a short labelled list the learner can scan before sending.
function issueContextItems(context) {
  const rows = [
    ["Course", context.course],
    ["Unit", context.unit],
    ["Lesson", context.lesson],
    ["Step", context.step_id],
    ["Beat", context.beat_index === undefined ? "" : String(context.beat_index)],
    ["Theme", context.theme ? `${context.theme} theme` : ""],
    ["App version", context.app_version],
    ["Window", context.viewport],
  ];
  return rows.filter(([, value]) => value !== "" && value !== undefined)
    .map(([label, value]) => ({ label, value: String(value) }));
}

// Pure: the same checks the server runs, so the dialog can be honest before sending.
function validateIssueDraft(category, message) {
  if (!ISSUE_CATEGORIES.some((item) => item.id === category)) return "Pick what kind of issue this is.";
  const text = String(message ?? "").trim();
  if (text.length > ISSUE_MESSAGE_MAX) return "Keep the message under 1000 characters.";
  if (category === "other" && !text) return "Tell us briefly what happened.";
  return null;
}

// Pure: the dialog body. Radios keep the chip group keyboard-reachable (arrows move, space picks).
function issueDialogHtml(context) {
  const items = issueContextItems(context);
  const chips = ISSUE_CATEGORIES.map((item, index) => `
      <label class="issue-chip">
        <input type="radio" name="issue-category" value="${esc(item.id)}" ${index === 0 ? "checked" : ""}>
        <span>${esc(item.label)}</span>
      </label>`).join("");
  return `<div id="issue-body" class="issue-body">
      <fieldset class="issue-cat-field">
        <legend class="issue-legend">What kind of issue is it?</legend>
        <div class="issue-chips" role="presentation">${chips}</div>
      </fieldset>
      <label class="issue-message-label" for="issue-message">What happened?</label>
      <textarea id="issue-message" class="text-field issue-message" maxlength="${ISSUE_MESSAGE_MAX}" rows="3"
        aria-describedby="issue-context-line" placeholder="Describe what you saw. A sentence is plenty."></textarea>
      <div class="issue-counter" aria-hidden="true"><span id="issue-char-count">0</span>/${ISSUE_MESSAGE_MAX}</div>
      <span class="sr-only" id="issue-count-live" role="status" aria-live="polite"></span>
      <p class="issue-context" style="margin-bottom: 0">Sent along with your report, so we can find it:</p>
      <ul class="issue-context-list" id="issue-context-line">
        ${items.map(({ label, value }) => `<li><strong>${label}:</strong> ${esc(value)}</li>`).join("")}
      </ul>
      <div class="form-row issue-actions">
        <button type="button" id="issue-send" class="btn-tactile">Send report</button>
        <button type="button" id="issue-cancel" class="btn-ghost">Not now</button>
      </div>
    </div>
    <p id="issue-status" class="modal-msg" role="status" aria-live="polite"></p>`;
}

function issueSnapshot() {
  const lesson = state.view === "mission" ? state.lesson : null;
  const district = lesson ? state.data?.districts?.[state.districtIdx] : null;
  const lessonMeta = lesson?.lesson || null;
  return {
    course: state.data?.course_meta?.title || "",
    unit: district ? `${district.id} ${district.subtitle || district.chapter || ""}`.trim() : "",
    lesson: lessonMeta ? `${lessonMeta.title || lessonMeta.id} (${lessonMeta.id})` : "",
    stepId: lesson ? (activeLessonBeat()?.stepId || "") : "",
    beatIndex: lesson ? state.beatIdx : null,
    theme: state.theme || "",
    appVersion: APP_VERSION,
    viewport: `${window.innerWidth}×${window.innerHeight}`,
  };
}

async function submitIssueReport(category, message, context) {
  // Signed in: the cloud table (migration 0015). Otherwise: the Local Studio endpoint.
  if (state.sbClient && state.sbUser) {
    const { error } = await timedQuery(state.sbClient.from("issue_reports").insert({ category, message, context }));
    if (error) throw new Error(error.message || "Your report didn't go through.");
    return;
  }
  await request("/api/issues", { category, message, context }, { signal: AbortSignal.timeout(25000) });
}

function openIssueReport() {
  const context = issueReportContext(issueSnapshot());
  const dialog = showDialog("Report an issue", issueDialogHtml(context), document.activeElement, "issue-dialog");
  const body = dialog.querySelector("#issue-body");
  const status = dialog.querySelector("#issue-status");
  const message = dialog.querySelector("#issue-message");
  const send = dialog.querySelector("#issue-send");
  const firstChip = dialog.querySelector(".issue-chip input");
  const say = (text, isError) => {
    status.classList.toggle("err", Boolean(isError));
    status.textContent = text;
  };
  // The visible counter is instant and quiet; screen readers get a debounced spoken count, so
  // a long typing burst is one announcement, not one per keystroke.
  let countTimer = null;
  const announceCount = () => {
    const live = dialog.querySelector("#issue-count-live");
    if (live) live.textContent = `${message.value.length} of ${ISSUE_MESSAGE_MAX} characters`;
  };
  message.addEventListener("input", () => {
    dialog.querySelector("#issue-char-count").textContent = String(message.value.length);
    if (countTimer) clearTimeout(countTimer);
    countTimer = setTimeout(() => { countTimer = null; announceCount(); }, 600);
    if (status.textContent && !status.classList.contains("sent")) say("");
  });
  message.addEventListener("blur", () => {
    if (countTimer) { clearTimeout(countTimer); countTimer = null; announceCount(); }
  });
  dialog.querySelectorAll("input[name='issue-category']").forEach((radio) => {
    radio.addEventListener("change", () => { if (status.classList.contains("err")) say(""); });
  });
  dialog.querySelector("#issue-cancel").onclick = () => closeModal();
  const submit = async () => {
    const category = dialog.querySelector("input[name='issue-category']:checked")?.value;
    const error = validateIssueDraft(category, message.value);
    if (error) {
      say(error, true);
      (category === "other" ? message : firstChip)?.focus();
      return;
    }
    send.disabled = true;
    say("Sending your report...");
    try {
      await submitIssueReport(category, message.value.trim(), context);
    } catch (err) {
      send.disabled = false;
      say(`${err?.message || "Your report didn't go through."} Nothing was lost, tap Send report to try again.`, true);
      send.focus();
      return;
    }
    say("Thanks, we got it", false);
    status.classList.add("sent");
    body.innerHTML = `<div class="issue-success">
        ${mascotHtml("happy", 72)}
        <h3 class="issue-success-title">Thanks, we got it</h3>
        <p class="issue-success-copy">Your report is with the course team. If it happens again, the same flag is right here.</p>
        <button type="button" id="issue-done" class="btn-tactile">Done</button>
      </div>`;
    body.querySelector("#issue-done").onclick = () => closeModal();
    body.querySelector("#issue-done").focus();
  };
  send.onclick = submit;
  dialog.onkeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); submit(); }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex='0']")]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  (firstChip || send).focus();
}

function refreshAfterLookChange() {
  if (state.view !== "courses" && state.data) renderTopbar();
  if (state.view === "map" && state.data) renderMap();
}

// Wallet actions go through api(): FastAPI in Local Studio, the synced course wallet in the cloud.
async function walletAction(path, body = {}) {
  const res = await api(path, body);
  if (!cloudCourse() && res?.gamification && state.data) {
    state.data = { ...state.data, gamification: { ...state.data.gamification, ...res.gamification } };
  }
  syncProgressToSupabase();
  refreshAfterLookChange();
  syncBoostTicker();
  return res;
}

let autoBoostOwner = null;

async function maybeAutoBoost() {
  const course = state.course;
  const user = userScope();
  const g = state.data?.gamification;
  if (autoBoostOwner?.course === course && autoBoostOwner.user === user) return;
  if (!g || boostRemaining(g) > 0 || !(Number(g.xp_boost_tokens) > 0)) return;
  const owner = autoBoostOwner = { course, user };
  try {
    const result = await walletAction("/api/booster/activate", { extend: false });
    if (result?.claim_id && (await awaitClaim(result.claim_id))?.status !== "ok") return;
    if (state.course !== course || userScope() !== user) return;

    playSound("combo");
    const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "boosts");
    checkBadge("boosts", ...badgeProgress(badge));
    document.querySelector("#topbar .boost-pill")?.classList.add("boost-just-started");
    if (state.lesson?.completionPhase === "quest") updateLessonQuest();
    notify({ tier: "boost", key: "xp-boost", icon: "flask-silver", title: "2× elixir active" });
  } catch (_) {
    // A saved token can be retried on the next study action.
  } finally {
    if (autoBoostOwner === owner) autoBoostOwner = null;
  }
}

async function buyShopItem(itemId) {
  const item = SHOP_ITEMS[itemId];
  await walletAction("/api/shop/buy", { item_id: itemId });
  notify({
    tier: "milestone", key: `shop-${itemId}`, icon: notifyIconName({ streak_freeze: "snow" }[itemId], "chest"),
    kicker: "Shop", title: shopToast(itemId),
  });
}

// Consumables stack in stock; cosmetics unlock for good.
function shopToast(itemId) {
  const item = SHOP_ITEMS[itemId];
  if (itemId === "streak_freeze") return ["Added Streak Freeze (-", gemAmountPart(item.cost), ")"];
  return ["Unlocked ", item.label, " (-", gemAmountPart(item.cost), ")"];
}

function gemsHtml(extraClass = "") {
  const gems = Number(state.data?.gamification?.gems) || 0;
  return `<span class="gem-count ${extraClass}"><span class="gem-icon" aria-hidden="true">${ICONS.gem}</span><span class="tabular">${numberFormat.format(gems)}</span><span class="sr-only"> Gems</span></span>`;
}

// Gem amounts in copy: the number with the 3D gem where the word "gems" was, sized to the text.
// The icon is decoration; the word survives only as screen-reader text.
function gemAmountHtml(n) {
  return `<span class="gem-amount"><span class="tabular">${numberFormat.format(n)}</span>${gemIconHtml()}</span>`;
}

function gemIconHtml() {
  return `<span class="gem-amount-icon" aria-hidden="true">${ICONS.gem}</span><span class="sr-only"> gems</span>`;
}

// Gem prices sit on a molded gem button: the verb, then the price on its own gem plate.
// Owned looks and full stocks show their state in the card instead of a button the server would refuse.
function shopButtonHtml(itemId, verb = "Buy") {
  const item = SHOP_ITEMS[itemId];
  const short = Math.max(0, item.cost - (Number(state.data?.gamification?.gems) || 0));
  return `<button type="button" class="gem-buy" data-buy="${itemId}" ${short ? 'aria-disabled="true"' : ""}
      aria-label="${esc(verb)} ${esc(item.label)} for ${item.cost} Gems${short ? `, ${short} more Gems needed` : ""}">
    <span class="gem-buy-verb" aria-hidden="true">${esc(verb)}</span>
    <span class="gem-buy-price" aria-hidden="true">${ICONS.gem}<span class="tabular">${item.cost}</span></span>
  </button>`;
}

function gemShortHtml(itemId) {
  const short = Math.max(0, SHOP_ITEMS[itemId].cost - (Number(state.data?.gamification?.gems) || 0));
  return short ? `<span class="gem-short tabular" aria-hidden="true">${short} more needed</span>` : "";
}

function bindShopButtons(root, after) {
  root.querySelectorAll("[data-buy]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      const id = button.dataset.buy;
      const item = SHOP_ITEMS[id];
      if (!item) return;
      if ((Number(state.data?.gamification?.gems) || 0) < item.cost) {
        toast(["You need ", gemAmountPart(item.cost), ` for ${item.label}. Earn gems from quests, chests, and achievements.`], "error");
        return;
      }
      guarded(button, async () => { await buyShopItem(id); after?.(id); });
    };
  });
}

function boostFraction(left = boostRemaining()) {
  return Math.max(0, Math.min(1, left / (BOOST_MINUTES * 60))).toFixed(4);
}

// Lesson complete: keep the momentum of a running boost, or offer a stored one.
function boostOfferHtml(g = state.data?.gamification || {}) {
  const left = boostRemaining(g);
  if (left) {
    const mult = boostMultiplier(g);
    return `<div class="boost-offer active" role="timer" data-boost-mult="${mult}" title="${formatMult(boostPct())} XP boost" aria-label="${boostSpokenLabel(mult, left)}">
      <span class="boost-badge" aria-hidden="true">${gameObject("flask", 44, { full: true })}</span>
      <span class="boost-text" aria-hidden="true"><strong>${mult}× XP Boost active</strong><span class="boost-sub"><span class="tabular" data-boost-countdown>${formatTime(left)}</span> left. Keep going!</span></span>
    </div>`;
  }
  return "";
}

function lookTileHtml({ attr, id, name, unlocked, pressed, lockNote, level, art }) {
  return `<button type="button" class="look-tile ${unlocked ? "" : "locked"}" ${attr}="${esc(id)}" aria-pressed="${pressed}" ${unlocked ? "" : "disabled"}
      aria-label="${esc(name)}${unlocked ? "" : `, unlocks at ${lockNote}`}">
    ${art}
    <span class="look-tile-name">${esc(name)}</span>
    <span class="look-tile-lvl">${unlocked ? `Lv.${level}` : `${ICONS.lock} ${lockNote}`}</span>
  </button>`;
}

// Progression: everything ranks unlock. Gem-bought looks also show here once they are yours.
function wardrobeHtml() {
  const lockNote = (r) => (r ? `Lv.${numberFormat.format(r.level)}` : "Lv.1");
  const art = 58;
  const shapes = MASCOT_SHAPES.map((sh) => {
    const reward = shapeUnlockReward(sh.id);
    return lookTileHtml({
      attr: "data-shape", id: sh.id, name: sh.name, unlocked: isShapeUnlocked(sh.id), pressed: equippedShape() === sh.id,
      lockNote: lockNote(reward), level: reward.level, art: mascotHtml("idle", art, null, false, "", "none", sh.id, "none"),
    });
  }).join("");
  const swatches = MASCOT_PALETTES.map((p) => {
    const unlocked = isColorUnlocked(p.id);
    const active = state.mascotColor.toLowerCase() === p.body.toLowerCase();
    const level = colorUnlockLevel(p.id);
    return `<button type="button" class="color-swatch ${unlocked ? "" : "locked"}" data-color="${p.body}" aria-pressed="${active}" ${unlocked ? "" : "disabled"}
        aria-label="${p.name}${unlocked ? "" : `, unlocks at Level ${level}`}" title="${p.name}${unlocked ? "" : `, Lv.${level}`}"
        style="--sw:${paletteFace(p)}; --sw-lip:${p.shade};">${unlocked ? "" : `<span class="swatch-lock" aria-hidden="true">${ICONS.lock}<span class="tabular">${level}</span></span>`}</button>`;
  }).join("");
  const accessories = accessoryCatalog().map((r) => lookTileHtml({
    attr: "data-acc", id: r.accessory, name: ACCESSORY_NAMES[r.accessory], unlocked: isAccessoryUnlocked(r.accessory),
    pressed: equippedAccessory() === r.accessory, lockNote: lockNote(r), level: r.level,
    art: mascotHtml("idle", art, null, false, "", r.accessory, null, "none"),
  })).join("");
  const effects = MASCOT_EFFECTS.map((fx) => {
    const reward = effectUnlockReward(fx.id);
    return lookTileHtml({
      attr: "data-effect", id: fx.id, name: fx.name, unlocked: isEffectUnlocked(fx.id), pressed: equippedEffect() === fx.id,
      lockNote: lockNote(reward), level: reward?.level || 1, art: mascotHtml("idle", art, null, false, "", "none", null, fx.id),
    });
  }).join("");
  const colorsOwned = MASCOT_PALETTES.filter((p) => isColorUnlocked(p.id)).length;
  return `<div class="wardrobe-group"><h3 class="modal-label">Shape</h3><div class="look-grid">${shapes}</div></div>
    <div class="wardrobe-group"><h3 class="modal-label">Color <span class="wardrobe-count tabular">${colorsOwned} of ${MASCOT_PALETTES.length}</span></h3><div class="color-swatches">${swatches}</div></div>
    <div class="wardrobe-group"><h3 class="modal-label">Accessories</h3><div class="look-grid">${accessories}</div></div>
    <div class="wardrobe-group"><h3 class="modal-label">Auras</h3><div class="look-grid">${effects}</div></div>`;
}

// Kubo as it would look with a rank reward: the reward's own pieces over what Kubo wears now.
function rewardPreviewHtml(r, size, mood = "idle") {
  const color = MASCOT_PALETTES.find((p) => p.id === r.colors?.[0])?.body || state.mascotColor;
  const accessory = r.accessory !== "none" ? r.accessory : equippedAccessory();
  return mascotHtml(mood, size, color, false, "", accessory, r.shapes?.[0] || equippedShape(), r.effects?.[0] || equippedEffect());
}

const SHOP_CONSUMABLES = ["streak_freeze"];

function consumableCardsHtml() {
  const g = state.data?.gamification || {};
  const freezes = Number(g.streak_freezes) || 0;
  const buyRow = (id, stock, max) => `<div class="shop-buy-row" data-shop-card="${id}" tabindex="-1">
      <span class="shop-stock"><span class="tabular">${numberFormat.format(stock)} of ${numberFormat.format(max)}</span> in stock</span>
      ${stock >= max ? `<span class="shop-state">Stock full</span>` : `<span class="shop-buy-slot">${gemShortHtml(id)}${shopButtonHtml(id, "Buy")}</span>`}
    </div>`;
  return `<article class="shop-card ice">
      <div class="shop-card-head"><span class="ice-badge" aria-hidden="true">${gameObject("ice", 52, { full: true })}</span>
        <h4>Streak Freeze</h4></div>
      <p class="shop-copy">Covers a missed day so your streak survives.</p>
      ${buyRow("streak_freeze", freezes, MAX_STREAK_FREEZES)}
    </article>`;
}

function gemLookCardHtml(id) {
  const effect = id.startsWith("effect_") ? id.slice(7) : null;
  if (effect ? !MASCOT_EFFECTS.some((x) => x.id === effect) : !Object.hasOwn(ACCESSORY_NAMES, id)) return "";
  const unlocked = effect ? isEffectUnlocked(effect) : isAccessoryUnlocked(id);
  const reward = effect ? effectUnlockReward(effect) : rewardFor("accessory", id);
  const name = effect ? `${MASCOT_EFFECTS.find((x) => x.id === effect).name} aura` : ACCESSORY_NAMES[id];
  const art = effect ? mascotHtml("happy", 78, null, false, "", null, null, effect) : mascotHtml("happy", 78, null, false, "", id, null, "none");
  return `<article class="gem-look ${unlocked ? "owned" : ""}" data-shop-card="${id}" tabindex="-1">
    <div class="gem-look-art">${art}</div>
    <h4>${esc(name)}</h4>
    <p class="gem-look-meta">${unlocked ? `${ICONS.check} Yours to wear` : reward ? `Free at Lv.${reward.level}` : "Gem exclusive"}</p>
    ${unlocked ? "" : `<div class="gem-look-buy">${shopButtonHtml(id, "Unlock")}${gemShortHtml(id)}</div>`}
  </article>`;
}

function shopKuboHtml() {
  const xp = currentXp();
  const n = nextUnlock();
  const level = state.data?.gamification.level || rankName(1);
  const prev = [...levelRewards()].reverse().find((r) => xp >= r.threshold)?.threshold || 0;
  const nextHtml = n
    ? `<div class="shop-next">
        <div class="shop-next-art">${rewardPreviewHtml(n, 96, "proud")}</div>
        <div class="shop-next-copy">
          <span class="shop-kicker">Next unlock, Lv.${n.level}</span>
          <strong>${esc(n.label)}</strong>
        </div>
      </div>`
    : `<div class="shop-next"><div class="shop-next-copy"><strong>Every rank reward is yours.</strong><span>Mix and match anytime.</span></div></div>`;
  return `<div class="shop-kubo-stage" id="shop-preview">${mascotHtml("happy", 136)}</div>
    <p class="shop-rank">${esc(level)}</p>
    ${n ? `<div class="shop-xp"><span class="tabular">${numberFormat.format(xp)} / ${numberFormat.format(n.threshold)} XP</span>
      <div class="xp-bar-track" role="progressbar" aria-label="XP toward Lv.${n.level}" aria-valuemin="${prev}" aria-valuemax="${n.threshold}" aria-valuenow="${xp}">
        <div class="xp-bar-fill" style="--progress: ${((xp - prev) / Math.max(1, n.threshold - prev)).toFixed(4)}"></div></div></div>` : `<p class="shop-xp tabular">${numberFormat.format(xp)} XP</p>`}
    ${nextHtml}`;
}

// The shop is a page: gem items and rank progression side by side, nothing behind tabs.
function showShopPage(section = "") {
  if (state.inFlight || !state.data) return;
  if (state.modalOpen) closeModal();
  state.shopSection = section;
  if (state.view === "shop") return focusShopSection();
  playSound("tap");
  state.view = "shop";
  render();
}

function focusShopSection() {
  const root = document.getElementById("app-root");
  const target = state.shopSection && root.querySelector(`#shop-${state.shopSection}-title`);
  const heading = target || root.querySelector("#shop-title");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  if (target) target.closest("section").scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  else root.scrollTop = 0;
  state.shopSection = "";
}

function renderShopPage() {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host")?.replaceChildren();
  const root = document.getElementById("app-root");
  const lookIds = Object.keys(SHOP_ITEMS).filter((id) => !SHOP_CONSUMABLES.includes(id));
  const paint = () => {
    root.innerHTML = `<section class="shop-page" aria-labelledby="shop-title">
      <header class="shop-page-head">
        <button type="button" class="btn-ghost flush" id="shop-back">← Back to course</button>
        <h1 id="shop-title">Shop</h1>
      </header>
      <div class="shop-layout">
        <aside class="shop-kubo" aria-label="Your Kubo">${shopKuboHtml()}</aside>
        <div class="shop-main">
          <section class="shop-section" aria-labelledby="shop-gems-title">
            <div class="shop-section-head"><h2 id="shop-gems-title">Spend gems</h2>
              <p>Gems come from quests, chests and badges. Looks you unlock stay yours.</p></div>
            <div class="shop-consumables">${consumableCardsHtml()}</div>
            <div class="gem-looks">${lookIds.map(gemLookCardHtml).join("")}</div>
          </section>
          <section class="shop-section" aria-labelledby="shop-wardrobe-title">
            <div class="shop-section-head"><h2 id="shop-wardrobe-title">Wardrobe</h2>
              <p>Earn XP to rank up. Every rank unlocks new looks for Kubo.</p></div>
            ${wardrobeHtml()}
          </section>
        </div>
      </div>
    </section>`;
    bind();
  };
  const patchLook = () => {
    root.querySelector("#shop-preview").innerHTML = mascotHtml("happy", 136);
    const next = root.querySelector(".shop-next-art");
    if (next && nextUnlock()) next.innerHTML = rewardPreviewHtml(nextUnlock(), 96, "proud");
    root.querySelectorAll("[data-shape]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.shape === equippedShape())));
    root.querySelectorAll("[data-acc]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.acc === equippedAccessory())));
    root.querySelectorAll("[data-color]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.color === state.mascotColor)));
    root.querySelectorAll("[data-effect]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.effect === equippedEffect())));
    refreshAfterLookChange();
    const course = state.course, user = userScope();
    void syncProgressToSupabase({ strict: true }).then(() => {
      if (state.course !== course || userScope() !== user || !state.data) return;
      const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "style");
      checkBadge("style", ...badgeProgress(badge));
    }).catch(() => toast("Kubo’s look could not be synced.", "error"));
  };
  const bind = () => {
    root.querySelector("#shop-back").onclick = () => showCoursePath();
    root.querySelectorAll("[data-shape]").forEach((b) => { b.onclick = () => { playSound("tap"); applyUserShape(b.dataset.shape); patchLook(); }; });
    root.querySelectorAll("[data-acc]").forEach((b) => { b.onclick = () => { playSound("tap"); applyUserAccessory(b.dataset.acc); patchLook(); }; });
    root.querySelectorAll("[data-color]").forEach((b) => { b.onclick = () => { playSound("tap"); applyUserMascotColor(b.dataset.color); patchLook(); }; });
    root.querySelectorAll("[data-effect]").forEach((b) => { b.onclick = () => { playSound("tap"); applyUserEffect(b.dataset.effect); patchLook(); }; });
    bindShopButtons(root, (id) => {
      if (state.view !== "shop") return;
      const top = root.scrollTop, y = window.scrollY;
      paint();
      root.scrollTop = top;
      window.scrollTo(0, y);
      // Focus stays on the item just bought: its button, or the card once the button is gone.
      const again = root.querySelector(`[data-buy="${id}"]:not([aria-disabled])`);
      (again || root.querySelector(`[data-shop-card="${id}"]`))?.focus({ preventScroll: true });
    });
  };
  paint();
  focusShopSection();
}

// Streak & Ice: flame or frost hero, a month calendar with a pager and month tiles, and the
// freeze stock, all inside the same full-page sheet every menu uses. One gridcell per day with
// a single label, arrow-key navigation and today marked.
function streakDayStatusText(status) {
  return { done: "practiced", iced: "covered by a Streak Freeze", today: "today, not practiced yet",
    upcoming: "no practice yet", missed: "no practice recorded" }[status] || "";
}

function streakDayAriaLabel(cell, milestone) {
  const when = new Date(cell.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  return `${when}: ${streakDayStatusText(cell.status)}${milestone ? `, ${milestone.label} marker` : ""}`;
}

function openStreakModal(trigger) {
  const dialog = showMenuScreen("Streak", `<div id="streak-body"></div>`, trigger, "streak-dialog");
  const body = dialog.querySelector("#streak-body");
  const today = day();
  const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  let monthKey = monthKeyOf(today);

  const paint = (refocus = "") => {
    const g = state.data.gamification;
    const days = Number(g.streak_days) || 0;
    const iced = Boolean(g.streak_on_ice);
    const freezes = Number(g.streak_freezes) || 0;
    const { weeks, fullWeeks } = streakMonthGrid(g, monthKey, today);
    const range = streakMonthRange(g, today);
    const milestone = streakMilestone(g, today);
    const milestoneCell = streakMilestoneInMonth(milestone, monthKey, today);
    const anchor = weeks.flat().find((c) => c?.date === today) || weeks.flat().find((c) => c);
    body.innerHTML = `
      <div class="streak-hero ${iced ? "iced" : ""}${days === 0 ? " is-zero" : ""}">
        <div class="streak-hero-text">
          <span class="streak-hero-days tabular">${numberFormat.format(days)}</span>
          <span class="streak-hero-unit">${days === 1 ? "day" : "days"} in a row</span>
          <p class="streak-hero-copy">${iced ? "A Streak Freeze covered yesterday for you. Finish a lesson step today to keep your streak." : days ? "Practice every day to keep your streak going." : g.last_active_date ? "Your streak ended. Finish a lesson step today to start a new one." : "Finish a lesson step today to light your first flame."}</p>
        </div>
        <span class="streak-hero-icon" aria-hidden="true">${gameObject(iced ? "ice" : "flame", 92, { full: iced })}</span>
      </div>
      <div class="streak-cal${milestoneCell ? " has-milestone" : ""}">
        <div class="streak-pager">
          <button type="button" id="streak-prev" class="streak-pager-btn" aria-label="Previous month"${monthKey <= range.min ? " disabled" : ""}>${ICONS.chevronLeft}</button>
          <p class="streak-pager-label" aria-live="polite">${monthLabel(monthKey)}</p>
          <button type="button" id="streak-next" class="streak-pager-btn" aria-label="Next month"${monthKey >= range.max ? " disabled" : ""}>${ICONS.chevronRight}</button>
        </div>
        <div class="streak-month" role="grid" aria-label="${monthLabel(monthKey)} practice calendar">
          <div class="streak-week streak-week-head" role="row">
            ${WEEKDAYS.map((full, i) => `<div role="columnheader" aria-label="${full}"><span aria-hidden="true">${["M", "T", "W", "T", "F", "S", "S"][i]}</span></div>`).join("")}
          </div>
          ${weeks.map((week, row) => `<div class="streak-week${fullWeeks[row] ? " is-full" : ""}" role="row">
            ${week.map((cell) => cell ? `<div class="streak-day ${cell.status} ${cell.isToday ? "is-today" : ""}" role="gridcell" data-date="${cell.date}" data-col="${cell.weekday + 1}" tabindex="${cell.date === (anchor?.date ?? "") ? 0 : -1}"${cell.isToday ? ' aria-current="date"' : ""} aria-label="${streakDayAriaLabel(cell, milestoneCell && milestoneCell === cell.date ? milestone : null)}">
              <span class="streak-day-dot" aria-hidden="true"><span class="streak-day-num">${cell.day}</span></span>
              ${milestoneCell === cell.date ? `<span class="streak-day-milestone">${milestone.label}</span>` : ""}
            </div>` : `<div class="streak-day is-blank" role="gridcell" aria-hidden="true"></div>`).join("")}
          </div>`).join("")}
        </div>
      </div>
      <div class="ice-stock">
        <span class="ice-badge medallion" aria-hidden="true">${gameObject("ice", 44, { full: true })}</span>
        <div class="ice-stock-copy"><strong class="tabular">${freezes} / ${MAX_STREAK_FREEZES} Streak Freezes</strong>
          <span>Automatically protects your streak if you miss a day.</span></div>
        <div class="streak-actions">
        ${freezes >= MAX_STREAK_FREEZES
          ? '<p class="shop-copy">Your freeze stock is full.</p>'
          : `<button type="button" id="streak-buy-freeze" class="btn-tactile secondary pill" aria-label="Get a Streak Freeze for ${SHOP_ITEMS.streak_freeze.cost} gems">${ICONS.snow} Get a Freeze ${gemAmountHtml(SHOP_ITEMS.streak_freeze.cost)}</button>`}
        </div>
      </div>`;
    const prev = body.querySelector("#streak-prev");
    const next = body.querySelector("#streak-next");
    if (prev) prev.onclick = () => { monthKey = shiftMonthKey(monthKey, -1); paint("streak-prev"); };
    if (next) next.onclick = () => { monthKey = shiftMonthKey(monthKey, 1); paint("streak-next"); };
    const buy = body.querySelector("#streak-buy-freeze");
    if (buy) buy.onclick = () => {
      if ((Number(state.data.gamification.gems) || 0) < SHOP_ITEMS.streak_freeze.cost) return toast(["You need ", gemAmountPart(SHOP_ITEMS.streak_freeze.cost), " for a Streak Freeze."], "error");
      guarded(buy, async () => { await buyShopItem("streak_freeze"); paint(); });
    };
    // Arrow keys roam the one tabindex in the grid; the pager keeps its own focus.
    const cal = body.querySelector(".streak-month");
    cal.addEventListener("keydown", (event) => {
      const cells = [...cal.querySelectorAll('[role="gridcell"][data-date]')];
      const from = cells.indexOf(event.target.closest('[role="gridcell"]'));
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -cells.length, End: cells.length }[event.key];
      if (from < 0 || step === undefined) return;
      event.preventDefault();
      const to = Math.max(0, Math.min(cells.length - 1, from + step));
      cells[from].tabIndex = -1;
      cells[to].tabIndex = 0;
      cells[to].focus();
    });
    const restore = refocus && body.querySelector(`[data-date="${refocus}"]`);
    if (restore) restore.focus();
    else if (refocus === "streak-prev" || refocus === "streak-next") {
      const enabled = body.querySelector(`#${refocus}:enabled`) || body.querySelector(".streak-pager-btn:enabled");
      enabled?.focus();
    }
  };
  paint();
  return dialog;
}

// Share links: clean URLs from this page, without any auth or other parameters.
function shareLinkUrl({ invite = "", friend = "", token = "" } = {}) {
  const params = new URLSearchParams();
  if (invite) params.set("invite", invite);
  if (friend) params.set("friend", friend);
  // The token is this learner's consent: whoever opens the link becomes a friend without a request.
  if (friend && token) params.set("ft", token);
  const query = params.toString();
  return window.location.origin + window.location.pathname + (query ? "?" + query : "");
}

function myUsername() {
  return state.sbUser && /^[a-z0-9_]{2,24}$/.test(state.sbProfile?.username || "") ? state.sbProfile.username : "";
}

function myCourseCode() {
  const code = String(state.course?.invite_code || "").toUpperCase();
  return INVITE_CODE_RE.test(code) ? code : "";
}

async function copyText(text, button) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch (_) {}
  if (!copied) {
    toast(`Copy this link: ${text}`);
    return false;
  }
  if (button?.isConnected) {
    const label = button.querySelector(".copy-label");
    const original = button.dataset.label || label?.textContent || "";
    button.dataset.label = original;
    if (label) label.textContent = "Copied!";
    button.classList.add("copied");
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => {
      if (label) label.textContent = original;
      button.classList.remove("copied");
    }, 1800);
  }
  const live = document.getElementById("copy-live");
  if (live) live.textContent = "Link copied to clipboard.";
  playSound("tap");
  return true;
}

function shareBarHtml({ course = true, invite: inviteFor = null } = {}) {
  const friend = myUsername();
  const override = String(inviteFor || "").toUpperCase();
  const invite = inviteFor !== null ? (INVITE_CODE_RE.test(override) ? override : "") : course ? myCourseCode() : "";
  if (!friend && !invite) {
    return `<p class="share-empty">${state.sbUser ? "Invite links appear here once your course shares its code." : "Sign in to share invite links with friends."}</p>`;
  }
  const button = (kind, label, url, primary = false) => `<button type="button" class="share-btn ${primary ? "primary" : ""}" data-copy-link="${kind}" data-url="${esc(url)}">${ICONS.link}<span class="copy-label">${label}</span></button>`;
  return `<div class="share-bar" role="group" aria-label="Share invite links">
    ${invite && friend ? button("combo", "Copy Course + Friend Link", shareLinkUrl({ invite, friend, token: state.friendToken }), true) : ""}
    ${friend ? button("friend", "Copy Friend Link", shareLinkUrl({ friend, token: state.friendToken }), !invite) : ""}
    ${invite ? button("course", "Copy Course Link", shareLinkUrl({ invite })) : ""}
    <span id="copy-live" class="sr-only" aria-live="polite"></span>
  </div>`;
}

function bindShareBar(root) {
  root.querySelectorAll("[data-copy-link]").forEach((button) => {
    button.onclick = () => {
      if (button.dataset.url?.includes("friend=")) trackEvent("friend_invite_sent");
      copyText(button.dataset.url, button);
    };
  });
}

function friendLinkError(err, username, viaLink = true) {
  const msg = String(err?.message || "");
  if (err?.code === "P0002" || /not found/i.test(msg)) return `We couldn't find @${username}.`;
  if (/yourself/i.test(msg)) return viaLink ? "That's your own friend link." : "That's your own username.";
  if (/no longer valid/i.test(msg)) return `That friend link has expired. Ask @${username} for a new one.`;
  if (err?.code === "54000" || /too many/i.test(msg)) return "You have too many pending requests. Cancel some under Friends first.";
  if (err?.code === "22023" || /invalid username/i.test(msg)) return viaLink ? "That friend link isn't valid." : "Enter a valid username.";
  return viaLink ? "That friend link couldn't be accepted. Try again in a moment." : "That request couldn't be sent. Try again in a moment.";
}

// One code path for the Add a friend dialog and friend links. Friendship needs consent (0009):
// a link token from the other learner, accepted here only after a tap, or their acceptance of a request.
async function addFriendByUsername(raw, token = "") {
  const username = String(raw || "").trim().toLowerCase().replace(/^@/, "");
  if (!/^[a-z0-9_]{2,24}$/.test(username)) return { ok: false, message: "Enter a valid username." };
  if (!state.sbClient || !state.sbUser) return { ok: false, message: "Sign in to add friends." };
  if (username === state.sbProfile?.username) return { ok: false, message: "That's your own friend link." };
  const linkToken = cleanFriendToken(token);
  let res;
  try {
    res = linkToken
      ? await rpc("accept_friend_link", { p_username: username, p_token: linkToken })
      : await rpc("send_friend_request", { p_username: username });
  } catch (err) {
    return { ok: false, message: friendLinkError(err, username, Boolean(linkToken)) };
  }
  await loadCloudProfileAndFriends();
  state.leaderboard.entries = null;
  if (res?.status === "requested") {
    return { ok: true, requested: true, message: `Friend request sent. @${username} needs to accept it.` };
  }
  if (state.data) checkBadge("friends", state.friends.length);
  return {
    ok: true, already: Boolean(res?.already_friends),
    message: res?.already_friends ? `You and @${username} are already friends.` : `You and @${username} are now friends!`,
  };
}

async function respondFriendRequest(username, accept) {
  await rpc("respond_friend_request", { p_username: username, p_accept: accept });
  await loadCloudProfileAndFriends();
  state.leaderboard.entries = null;
  if (accept && state.data) checkBadge("friends", state.friends.length);
}

async function cancelFriendRequest(username) {
  await rpc("cancel_friend_request", { p_username: username });
  await loadCloudProfileAndFriends();
}

// remove_friend drops both edges and revokes earlier links between the pair, so reconnecting needs fresh consent.
async function removeFriend(username) {
  await rpc("remove_friend", { p_username: username });
  await loadCloudProfileAndFriends();
  state.leaderboard.entries = null;
}

// Repaints whichever screen shows friends after the roster changed.
function refreshSocialViews() {
  if (!state.data) return;
  if (state.view === "map") renderMap();
  else if (state.view === "league") renderLeaguePage();
  else if (state.view === "friends") renderFriendsPage();
  if (["map", "league", "friends", "drill", "settings", "shop"].includes(state.view)) renderTopbar();
}

function friendRequestsHtml() {
  const { incoming = [], outgoing = [] } = state.friendRequests || {};
  if (!incoming.length && !outgoing.length) return "";
  return `<section class="social-card friend-requests" aria-labelledby="requests-title">
    <h2 class="social-card-title" id="requests-title">Requests</h2>
    ${incoming.length ? `<ul class="request-list" aria-label="Waiting for you">${incoming.map((r) => `<li class="request-row">
      ${mascotHtml("idle", 30, r.mascot_color || "#4F46E5", false, "", "none", "cube", "none")}
      <span class="request-who"><strong>${esc(r.display_name || r.username)}</strong><span class="squad-handle">@${esc(r.username)} wants to be friends</span></span>
      <span class="request-actions">
        <button type="button" class="btn-tactile go small" data-request-accept="${esc(r.username)}">Accept</button>
        <button type="button" class="btn-ghost small" data-request-decline="${esc(r.username)}" aria-label="Decline @${esc(r.username)}">Decline</button>
      </span>
    </li>`).join("")}</ul>` : ""}
    ${outgoing.length ? `<ul class="request-list outgoing" aria-label="Sent by you">${outgoing.map((r) => `<li class="request-row">
      <span class="request-who"><strong>@${esc(r.username)}</strong><span class="squad-handle">Request sent, waiting for them</span></span>
      <button type="button" class="btn-ghost small" data-request-cancel="${esc(r.username)}" aria-label="Cancel request to @${esc(r.username)}">Cancel</button>
    </li>`).join("")}</ul>` : ""}
  </section>`;
}

function bindFriendRequests(panel, after) {
  panel.querySelectorAll("[data-request-accept], [data-request-decline], [data-request-cancel]").forEach((button) => {
    button.onclick = () => guarded(button, async () => {
      if (button.hasAttribute("data-request-cancel")) {
        await cancelFriendRequest(button.dataset.requestCancel);
        toast(`Request to @${button.dataset.requestCancel} cancelled.`);
      } else {
        const accept = button.hasAttribute("data-request-accept");
        const name = button.dataset.requestAccept || button.dataset.requestDecline;
        if (accept) await acceptFriendRequest(name);
        else await respondFriendRequest(name, false);
      }
      after();
    });
  });
}

// Leaderboard: friends and you, this week. The server ignores any other scope (0008/0009).
function leaderboardMe() {
  const g = state.data.gamification;
  const next = findNextLesson();
  return {
    // Local Studio has no handle: the row reads "You" once, with "Local Studio" as its meta line.
    id: state.sbUser?.id || "me", username: myUsername(),
    display_name: state.sbProfile?.display_name || "You",
    mascot_color: state.mascotColor, mascot_accessory: equippedAccessory(), mascot_shape: equippedShape(), mascot_effect: equippedEffect(),
    xp: g.xp || 0, weekly_xp: Number(g.weekly_xp) || 0, streak_days: Number(g.streak_days) || 0,
    streak_on_ice: Boolean(g.streak_on_ice), current_step_id: next?.lesson.step_ids.find((id) => !isStepDone(id)) || "", is_me: true,
  };
}

function demoLeaderboard() {
  const units = state.data.districts;
  return DEMO_SQUAD.map((profile, index) => ({
    ...profile, current_step_id: units[index % units.length]?.steps[0]?.id || "", is_friend: true, demo: true,
  }));
}

// The RPC ranks on the server, so it needs the timeframe: "weekly" or "all_time".
async function fetchLeaderboard(scope, timeframe = state.leaderboard?.timeframe) {
  if (cloudCourse() && state.sbClient && state.sbUser) {
    const p_timeframe = timeframe === "all" || timeframe === "all_time" ? "all_time" : "weekly";
    const rows = await rpc("get_course_leaderboard", { p_course_id: state.course.id, p_scope: scope, p_timeframe });
    const mine = leaderboardMe();
    // The local wallet is newer than the last profile sync, so the learner's own row uses it.
    return (Array.isArray(rows) ? rows : []).map((row) => (row.is_me ? { ...row, ...mine, display_name: row.display_name || mine.display_name, username: row.username || mine.username } : row));
  }
  const friends = state.sbUser ? state.friends.map((f) => ({ ...f, is_friend: true })) : [];
  return [...friends, leaderboardMe()];
}

function sortLeaderboard(entries, timeframe) {
  const key = timeframe === "week" ? "weekly_xp" : "xp";
  return [...entries].sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0)
    || (Number(b.xp) || 0) - (Number(a.xp) || 0) || String(a.username).localeCompare(String(b.username)));
}

// Server weeks start Monday 00:00 UTC (date_trunc('week') in friend_card), so the countdown does too.
function weeklyResetLabel(now = new Date()) {
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - sinceMonday + 7);
  const minutes = Math.max(1, Math.ceil((next - now.getTime()) / 60000));
  const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60), m = minutes % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function streakChipHtml(entry) {
  const days = Number(entry.streak_days) || 0;
  return `<span class="lb-streak ${entry.streak_on_ice ? "iced" : ""} ${days ? "" : "cold"}" title="${days}-day streak${entry.streak_on_ice ? ", on ice" : ""}">
    <span aria-hidden="true">${entry.streak_on_ice ? ICONS.snow : ICONS.flame}</span><span class="tabular">${days}d</span><span class="sr-only"> streak${entry.streak_on_ice ? " on ice" : ""}</span>
  </span>`;
}

function personMascot(entry, size, mood = "idle") {
  return mascotHtml(mood, size, entry.mascot_color || "#4F46E5", false, "", entry.mascot_accessory || "none", entry.mascot_shape || "cube", entry.mascot_effect || "none");
}

// The top three wear the medal object with their place on its face (same camera as achievement medals).
// Without the object sprite they fall back to the flat medal discs.
const RANK_METALS = ["gold", "silver", "bronze"];
function rankBadgeHtml(rank, metal = RANK_METALS[rank - 1] || "") {
  const objects = window.DL_GAME_OBJECTS, id = `medal-blank-${metal}`;
  const box = metal && objects?.boxes?.[id]?.body, face = objects?.medalFace;
  if (!box || !face) {
    return `<span class="lb-rank ${metal}"><span class="sr-only">Rank ${rank}</span><span class="${metal ? "lb-medal" : "tabular"}" aria-hidden="true">${rank}</span></span>`;
  }
  const pct = (v, from) => ((v - from) / box[2] * 100).toFixed(2);
  return `<span class="lb-rank lb-rank-medal tier-${metal}"><span class="sr-only">Rank ${rank}</span>${gameObject(id, 46)}
    <span class="go-medal-glyph lb-rank-num" aria-hidden="true" style="left:${pct(face.x, box[0])}%; top:${pct(face.y, box[1])}%; width:${(face.r * 1.25 / box[2] * 100).toFixed(2)}%; color:${MEDAL_INK[metal]}">${rank}</span>
  </span>`;
}

// A friend's row opens their profile. The learner's own row carries a You label.
function leaderboardRowHtml(entry, rank, timeframe, hasPeers = true) {
  const xp = Number(timeframe === "week" ? entry.weekly_xp : entry.xp) || 0;
  const medal = hasPeers && xp > 0 ? RANK_METALS[rank - 1] || "" : "";
  const name = entry.display_name || entry.username || (entry.is_me ? "You" : "Learner");
  const handle = entry.username ? "@" + entry.username : entry.is_me ? (state.course?.title || state.course?.content?.meta?.title || state.data?.course_meta?.title || "") : "";
  const tag = entry.is_me || entry.demo ? "div" : "button";
  const attrs = tag === "button" ? `type="button" data-friend-profile="${esc(entry.id)}" aria-haspopup="dialog"` : "";
  return `<li class="lb-row ${entry.is_me ? "is-me" : ""} ${medal ? `on-podium tier-${medal}` : ""}" ${entry.is_me ? 'aria-current="true"' : ""}>
    <${tag} class="lb-row-body" ${attrs}>
      ${rankBadgeHtml(rank, medal)}
      ${personMascot(entry, medal ? 60 : 52, entry.is_me ? "happy" : "idle")}
      <span class="lb-info">
        <span class="lb-name">${esc(name)}${entry.is_me && name !== "You" ? ' <span class="you-pill">You</span>' : ""}</span>
        <span class="lb-meta">${[handle, stepNameById(entry.current_step_id)].filter(Boolean).map(esc).join(", ")}</span>
      </span>
      <span class="lb-score">
        <span class="lb-xp tabular">${numberFormat.format(xp)}<span class="lb-xp-unit"> XP</span></span>
        ${streakChipHtml(entry)}
      </span>
    </${tag}>
  </li>`;
}

// ==================== Social destinations: League and Friends ====================
function showSocialView(view) {
  if (state.inFlight || !["league", "friends"].includes(view)) return;
  if (state.modalOpen) closeModal();
  if (state.view === view) return;
  playSound("tap");
  window.Delight.withViewTransition(() => {
    state.view = view;
    render();
  }, "tab");
}

// Friends come only from get_friend_profiles and the friends-only board, both built from friend_card.
function socialPerson(id) {
  return state.friends.find((f) => f.id === id)
    || (state.leaderboard.entries || []).find((e) => e.id === id && e.is_friend && !e.is_me && !e.demo)
    || null;
}

// `aside` empty gives a single centred column (Friends); League keeps its rules rail.
function socialPageShell(id, title, sub, headAction, main, aside) {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host")?.replaceChildren();
  const root = document.getElementById("app-root");
  root.innerHTML = `<section class="social-page ${id}-page ${aside ? "" : "is-centered"}" aria-labelledby="${id}-title">
    <header class="social-head">
      <div class="social-head-text">
        <h1 id="${id}-title" tabindex="-1">${esc(title)}</h1>
        <p class="social-sub">${sub}</p>
      </div>
      ${headAction}
    </header>
    <div class="social-layout ${aside ? "" : "single"}">
      <div class="social-main">${main}</div>
      ${aside ? `<aside class="social-aside">${aside}</aside>` : ""}
    </div>
  </section>`;
  root.scrollTop = 0;
  return root;
}

function socialSignedOutHtml(what) {
  return `<div class="social-empty">
    ${mascotHtml("thinking", 88)}
    <h2 class="social-empty-title">${state.sbClient ? "Sign in first" : "Friends need an online account"}</h2>
    <p>${state.sbClient ? `Sign in to ${what}.` : `This studio runs offline, so there are no friends to ${what === "see your league" ? "rank against" : "add"} here. Your lessons, XP and streak still work.`}</p>
    <button type="button" class="btn-tactile secondary small pill" data-go-learn>${sizedIcon("book", 16)}<span>Back to Learn</span></button>
  </div>`;
}

function addFriendButtonHtml(id, label = "Add a friend") {
  return `<button type="button" class="btn-tactile secondary pill social-add" id="${id}" data-add-friend aria-haspopup="dialog"><span class="friend-add-art" aria-hidden="true">${sizedIcon("users", 24)}<i></i></span><span>${label}</span></button>`;
}

function bindSocialCommon(root) {
  root.querySelectorAll("[data-add-friend]").forEach((button) => {
    button.onclick = () => { playSound("tap"); openAddFriendModal(button); };
  });
  root.querySelectorAll("[data-friend-profile]").forEach((button) => {
    button.onclick = () => { playSound("tap"); openFriendProfile(button.dataset.friendProfile, button); };
  });
  root.querySelectorAll("[data-show-view]").forEach((button) => {
    button.onclick = () => showSocialView(button.dataset.showView);
  });
  root.querySelectorAll("[data-go-learn]").forEach((button) => {
    button.onclick = () => showCoursePath();
  });
}

function focusSocialHeading(root) {
  if (state.modalOpen) return;
  root.querySelector(".social-head h1")?.focus({ preventScroll: true });
}

let leagueRequest = 0;

function renderLeaguePage() {
  const signedIn = Boolean(state.sbUser);
  const friendCount = activeSquadList().length;
  const aside = `<section class="social-card league-rules" aria-labelledby="league-rules-title">
      <h2 class="social-card-title" id="league-rules-title">How it works</h2>
      <ul class="league-rule-list">
        <li>${sizedIcon("users", 18)}<span>Only you and friends you've accepted. Nobody else sees this board.</span></li>
        <li>${sizedIcon("bolt", 18)}<span>Ranked by XP earned this week, then total XP.</span></li>
        <li>${sizedIcon("clock", 18)}<span>A new week starts every Monday (UTC).</span></li>
      </ul>
    </section>
    ${signedIn && friendCount ? `<section class="social-card league-invite">
      <p>More friends make a closer race.</p>
      ${addFriendButtonHtml("league-add-friend")}
      <button type="button" class="rail-link" data-show-view="friends">Manage friends</button>
    </section>` : ""}`;
  const main = `<div class="social-section-head"><h2>Rankings</h2><span>Weekly XP</span></div>
    <div id="league-body" class="league-body" aria-live="polite">
      ${signedIn || !state.sbClient ? '<p class="lb-pending">Loading rankings…</p>' : socialSignedOutHtml("see your league")}
    </div>`;
  const sub = `${sizedIcon("clock", 16)}<span>Week resets in <strong class="tabular">${esc(weeklyResetLabel())}</strong></span>`;
  const root = socialPageShell("league", "Friends League", sub, "", main, aside);
  bindSocialCommon(root);
  focusSocialHeading(root);
  if (signedIn || !state.sbClient) paintLeagueBoard(root.querySelector("#league-body"));
}

// One line about where you stand, with the next concrete step: the XP needed to pass the learner above you.
function leagueStandingHtml(sorted, rank) {
  if (!rank) return "";
  const me = sorted[rank - 1];
  const mine = Number(me.weekly_xp) || 0;
  let line;
  if (sorted.length < 2) line = "You're the only one here so far.";
  else if (rank === 1) {
    const lead = mine - (Number(sorted[1].weekly_xp) || 0);
    line = `You're <strong>#1</strong> of ${sorted.length} this week${lead > 0 ? `, ${numberFormat.format(lead)} XP ahead` : ""}.`;
  } else {
    const above = sorted[rank - 2];
    const need = Math.max(1, (Number(above.weekly_xp) || 0) - mine + 1);
    line = `You're <strong>#${rank}</strong> of ${sorted.length} this week. Earn <strong>${numberFormat.format(need)} XP</strong> to pass ${esc(above.display_name || above.username || "them")}.`;
  }
  return `<p class="league-standing">${sizedIcon("bolt", 18)}<span>${line}</span></p>`;
}

// Open seats for an empty league: two quiet stone rows that show where friends will line up.
function leagueEmptyHtml() {
  return `<div class="league-slots" aria-hidden="true">
      <div class="league-slot">${mascotHtml("idle", 52, "#6b7280")}<span></span></div>
      <div class="league-slot">${mascotHtml("idle", 52, "#6b7280")}<span></span></div>
    </div>
    <div class="social-empty compact">
      <h2 class="social-empty-title">Your league needs a rival</h2>
      <p>Add a friend and you both line up here, ranked by the XP you earn this week.</p>
      ${addFriendButtonHtml("league-empty-add")}
    </div>`;
}

async function paintLeagueBoard(body) {
  const ticket = ++leagueRequest;
  body.setAttribute("aria-busy", "true");
  let entries;
  try {
    entries = await fetchLeaderboard("friends", "week");
  } catch (_) {
    if (ticket !== leagueRequest || !body.isConnected) return;
    body.removeAttribute("aria-busy");
    body.innerHTML = `<div class="social-empty compact">${mascotHtml("oops", 56)}<p>The league couldn't load.</p>
      <button type="button" class="btn-tactile secondary small pill" data-lb-retry>Try again</button></div>`;
    body.querySelector("[data-lb-retry]").onclick = () => paintLeagueBoard(body);
    return;
  }
  if (ticket !== leagueRequest || !body.isConnected) return;
  // Even if the server returned a stranger, the client keeps friends only.
  const scoped = entries.filter((e) => e.is_me || e.is_friend);
  state.leaderboard.entries = scoped;
  const sorted = sortLeaderboard(scoped, "week");
  const rank = sorted.findIndex((e) => e.is_me) + 1;
  body.removeAttribute("aria-busy");
  body.innerHTML = `${leagueStandingHtml(sorted, rank)}
    <ol class="lb-list league-list" aria-label="Rankings this week">${sorted.map((entry, i) => leaderboardRowHtml(entry, i + 1, "week", sorted.length > 1)).join("")}</ol>
    ${sorted.length < 2 && state.sbUser ? leagueEmptyHtml() : ""}
    ${state.sbUser ? "" : socialSignedOutHtml("see your league").replace('class="social-empty"', 'class="social-empty compact"')}`;
  bindSocialCommon(body);
}

function friendCardHtml(f) {
  const week = Number(f.weekly_xp) || 0;
  return `<li><button type="button" class="friend-card" data-friend-profile="${esc(f.id)}" aria-haspopup="dialog">
    <span class="friend-card-kubo">${personMascot(f, 76)}</span>
    <span class="friend-card-name">${esc(f.display_name || f.username)}</span>
    <span class="friend-card-meta">@${esc(f.username)}</span>
    <span class="friend-card-stats">
      <span class="friend-card-xp tabular ${week ? "" : "quiet"}">${sizedIcon("bolt", 14)}${numberFormat.format(week)}<span class="lb-xp-unit"> XP this week</span></span>
      ${streakChipHtml(f)}
    </span>
  </button></li>`;
}

function renderFriendsPage() {
  const signedIn = Boolean(state.sbUser);
  const friends = [...activeSquadList()].sort((a, b) => String(a.display_name || a.username).localeCompare(String(b.display_name || b.username)));
  const incoming = state.friendRequests?.incoming?.length || 0;
  const sub = signedIn
    ? `${sizedIcon("users", 16)}<span><strong class="tabular">${friends.length}</strong> ${friends.length === 1 ? "friend" : "friends"}${incoming ? `, ${incoming} ${incoming === 1 ? "request" : "requests"} waiting` : ""}</span>`
    : `${sizedIcon("users", 16)}<span>Learn alongside people you know</span>`;
  const board = sortLeaderboard([...friends, leaderboardMe()], "week");
  const myRank = board.findIndex((e) => e.is_me) + 1;
  const leagueLink = friends.length ? `<button type="button" class="friends-league-link" data-show-view="league">
      ${sizedIcon("trophy", 28)}
      <span><strong>Friends League</strong><span>You're #${myRank} of ${board.length} this week</span></span>
      <span class="friend-card-go" aria-hidden="true">${ICONS.chevronRight}</span>
    </button>` : "";
  const main = !signedIn ? socialSignedOutHtml("add friends") : `${friendRequestsHtml()}
    <section aria-labelledby="roster-title">
      <div class="social-section-head"><h2 id="roster-title">Your friends</h2>${friends.length ? "<span>XP this week</span>" : ""}</div>
      ${friends.length
        ? `<ul class="friend-roster">${friends.map(friendCardHtml).join("")}</ul>`
        : `<div class="social-empty">${mascotHtml("happy", 88)}<h2 class="social-empty-title">No friends yet</h2><p>Share your friend link, or send a request by username. Friends appear here once they accept.</p>${addFriendButtonHtml("friends-empty-add")}</div>`}
    </section>
    ${leagueLink}`;
  // The empty roster carries its own Add a friend button, so the header doesn't repeat it.
  const root = socialPageShell("friends", "Friends", sub, signedIn && friends.length ? addFriendButtonHtml("friends-add-friend") : "", main, "");
  bindSocialCommon(root);
  bindFriendRequests(root, refreshSocialViews);
  focusSocialHeading(root);
}

// ==================== Add a friend (a real dialog, not the league) ====================
function friendLinkUrl() {
  const me = myUsername();
  return me ? shareLinkUrl({ friend: me, token: state.friendToken }) : "";
}

function addFriendLinkHtml() {
  const url = friendLinkUrl();
  if (!url) return `<p class="share-empty">Your friend link appears once your profile has a username.</p>`;
  return `<div class="friend-link-row">
      <input class="text-field friend-link-field" readonly value="${esc(url)}" aria-label="Your friend link">
      <button type="button" class="share-btn primary" data-copy-link="friend" data-url="${esc(url)}">${ICONS.link}<span class="copy-label">Copy link</span></button>
    </div>
    <span id="copy-live" class="sr-only" aria-live="polite"></span>
    <p class="add-friend-fine">Whoever opens this link can accept it and you're friends right away.
      <button type="button" class="link-btn" data-rotate-friend-link>Make a new link</button> to stop old ones working.</p>`;
}

function openAddFriendModal(trigger) {
  if (!state.sbUser) {
    showDialog("Add a friend", `<div class="add-friend-modal">${socialSignedOutHtml("add friends")}</div>`, trigger, "add-friend-dialog");
    return null;
  }
  const dialog = showDialog("Add a friend", `<div class="add-friend-modal">
      <div class="add-friend-hero">${mascotHtml("happy", 56)}<p>Friends see each other's Kubo, XP, streak and current chapter, and race on the weekly league.</p></div>
      <section class="add-friend-option" aria-labelledby="add-link-title">
        <h3 class="modal-label" id="add-link-title">Share your friend link</h3>
        <div data-friend-link>${addFriendLinkHtml()}</div>
      </section>
      <div class="add-friend-or" aria-hidden="true"><span>or</span></div>
      <section class="add-friend-option" aria-labelledby="add-handle-title">
        <h3 class="modal-label" id="add-handle-title">Send a request by username</h3>
        <form id="add-friend-form" class="form-row add-friend">
          <label class="sr-only" for="add-friend-handle">Friend username</label>
          <input id="add-friend-handle" class="text-field" placeholder="@username" autocomplete="off" autocapitalize="off" spellcheck="false" required>
          <button type="submit" class="btn-tactile go">Send request</button>
        </form>
        <p class="add-friend-fine">They'll find it under Friends and decide. Nothing is shared until they accept.</p>
        <div class="modal-msg" role="status"></div>
      </section>
    </div>`, trigger, "add-friend-dialog");
  const bindLink = () => {
    bindShareBar(dialog);
    const rotate = dialog.querySelector("[data-rotate-friend-link]");
    if (rotate) rotate.onclick = () => guarded(rotate, async () => {
      const token = await rpc("rotate_friend_token");
      state.friendToken = /^[a-f0-9]{32}$/.test(token || "") ? token : "";
      dialog.querySelector("[data-friend-link]").innerHTML = addFriendLinkHtml();
      bindLink();
      toast("New friend link ready. Old links no longer work.");
      dialog.querySelector("[data-copy-link]")?.focus();
    });
  };
  bindLink();
  const form = dialog.querySelector("#add-friend-form");
  const input = form.querySelector("input");
  form.onsubmit = (event) => {
    event.preventDefault();
    guarded(form.querySelector("button"), async () => {
      const res = await addFriendByUsername(input.value);
      panelMessage(form.parentElement)(res.message, !res.ok);
      if (!res.ok) return input.focus();
      input.value = "";
      playSound("correct");
      refreshSocialViews();
    });
  };
  return dialog;
}

// ==================== Friend profile ====================
function openFriendProfile(id, trigger) {
  const f = socialPerson(id);
  if (!f) return null;
  const board = sortLeaderboard([...activeSquadList(), leaderboardMe()], "week");
  const rank = board.findIndex((m) => m.id === f.id) + 1;
  const chapter = stepNameById(f.current_step_id);
  const days = Number(f.streak_days) || 0;
  const name = f.display_name || f.username;
  const dialog = showDialog(name, `<div class="friend-profile">
      <div class="friend-profile-hero">
        ${personMascot(f, 96, "happy")}
        <div class="friend-profile-id">
          <p class="friend-profile-handle">@${esc(f.username)}</p>
          <p class="friend-profile-now">${chapter ? `Working on <strong>${esc(chapter)}</strong>` : "Not in this course's path yet"}</p>
        </div>
      </div>
      <dl class="friend-stats">
        <div><dt>This week</dt><dd class="tabular">${numberFormat.format(Number(f.weekly_xp) || 0)} XP</dd></div>
        <div><dt>League</dt><dd class="tabular">${rank ? `#${rank} of ${board.length}` : "Not ranked"}</dd></div>
        <div><dt>Streak</dt><dd class="tabular ${f.streak_on_ice ? "iced" : ""}"><span aria-hidden="true">${f.streak_on_ice ? ICONS.snow : ICONS.flame}</span>${numberFormat.format(days)} ${days === 1 ? "day" : "days"}${f.streak_on_ice ? '<span class="friend-stat-note">on ice</span>' : ""}</dd></div>
        <div><dt>Total XP</dt><dd class="tabular">${numberFormat.format(Number(f.xp) || 0)}</dd></div>
      </dl>
      <p class="add-friend-fine">Only friends see this card: look, XP, streak and current chapter.</p>
      <div class="friend-profile-actions">
        <button type="button" class="btn-tactile secondary small pill" data-profile-league>${sizedIcon("trophy", 16)}<span>See league</span></button>
        <button type="button" class="btn-ghost danger small" data-friend-remove>Remove friend</button>
      </div>
      <div class="friend-remove-confirm" role="group" aria-labelledby="remove-confirm-copy" hidden>
        <p id="remove-confirm-copy">Remove @${esc(f.username)}? You leave each other's league, and reconnecting needs a new link or an accepted request.</p>
        <div class="form-row">
          <button type="button" class="btn-tactile danger small" data-friend-remove-yes>Remove</button>
          <button type="button" class="btn-ghost small" data-friend-remove-no>Keep friend</button>
        </div>
      </div>
    </div>`, trigger, "friend-profile-dialog");
  const confirmBox = dialog.querySelector(".friend-remove-confirm");
  const ask = dialog.querySelector("[data-friend-remove]");
  dialog.querySelector("[data-profile-league]").onclick = () => showSocialView("league");
  ask.onclick = () => { confirmBox.hidden = false; ask.hidden = true; dialog.querySelector("[data-friend-remove-no]").focus(); };
  dialog.querySelector("[data-friend-remove-no]").onclick = () => { confirmBox.hidden = true; ask.hidden = false; ask.focus(); };
  const yes = dialog.querySelector("[data-friend-remove-yes]");
  yes.onclick = () => guarded(yes, async () => {
    await removeFriend(f.username);
    closeModal();
    toast(`Removed @${f.username} from your friends.`);
    refreshSocialViews();
  });
  return dialog;
}

// ==================== Friend links: ask before accepting ====================
// Opening a link never befriends anyone by itself. The recipient sees who sent it and chooses.
function confirmFriendLink(username, hasToken) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const dialog = showDialog("Friend link", `<div class="friend-link-confirm">
        ${mascotHtml("happy", 64)}
        <p><strong>@${esc(username)}</strong> ${hasToken ? "shared their friend link with you." : "wants to connect."}
          ${hasToken ? "Accept to become friends and join each other's weekly league." : "Send a request, and you're friends once they accept."}</p>
        <div class="form-row">
          <button type="button" class="btn-tactile go" data-link-accept>${hasToken ? "Accept and add friend" : "Send friend request"}</button>
          <button type="button" class="btn-ghost" data-link-skip>Not now</button>
        </div>
      </div>`, document.activeElement, "friend-link-dialog");
    if (!dialog) return finish(false);
    const close = dialog.querySelector("#btn-close-modal");
    const decline = () => { finish(false); closeModal(); };
    dialog.querySelector("[data-link-accept]").onclick = () => { finish(true); closeModal(); };
    dialog.querySelector("[data-link-skip]").onclick = decline;
    if (close) close.onclick = decline;
    dialog.oncancel = (event) => { event.preventDefault(); decline(); };
    dialog.addEventListener?.("close", () => finish(false), { once: true });
  });
}

// Settings: Account | Friends | Anki Sync | Preferences
const SETTINGS_TABS = [
  { id: "account", label: "Account" },
  { id: "friends", label: "Friends" },
  { id: "anki", label: "AnkiWeb" },
  { id: "prefs", label: "Preferences" },
  { id: "privacy", label: "Privacy" },
];

function switchHtml(id, label, on) {
  return `<div class="pref-row"><span id="${id}-label">${label}</span>
    <button type="button" id="${id}" class="switch" role="switch" aria-checked="${on}" aria-labelledby="${id}-label"><span class="switch-knob"></span></button></div>`;
}

// Settings is a page, not a modal. The old name stays because many places open it.
function openSettingsModal(initialTab = "account") {
  state.settingsTab = SETTINGS_TABS.some((t) => t.id === initialTab) ? initialTab : "account";
  if (state.inFlight) return;
  closeModal();
  window.Delight.withViewTransition(() => {
    // Remember the section Settings opens over so the header keeps presenting it (see headerSectionView).
    if (state.view !== "settings") state.viewBehindSettings = state.view;
    state.view = "settings";
    render();
  }, "tab");
}

function renderSettingsPage() {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host")?.replaceChildren();
  const tab = state.settingsTab || "account";
  const root = document.getElementById("app-root");
  root.innerHTML = `<section class="settings-page" aria-labelledby="settings-title">
    <header class="settings-page-head">
      <button type="button" class="btn-ghost flush" id="settings-back">← Back to course</button>
      <h1 id="settings-title">Settings</h1>
    </header>
    ${settingsKuboHtml()}
    <div class="settings-layout">
      <nav class="settings-nav" role="tablist" aria-orientation="vertical" aria-label="Settings sections">
        ${SETTINGS_TABS.map((t) => `<button type="button" role="tab" id="stab-${t.id}" class="settings-nav-item" aria-selected="${t.id === tab}" aria-controls="spanel-${t.id}" tabindex="${t.id === tab ? 0 : -1}">${t.label}</button>`).join("")}
      </nav>
      <div class="settings-content">
        ${SETTINGS_TABS.map((t) => `<section role="tabpanel" id="spanel-${t.id}" class="settings-panel" aria-labelledby="stab-${t.id}" ${t.id === tab ? "" : "hidden"}><h2>${t.label}</h2><div class="settings-panel-body"></div></section>`).join("")}
      </div>
    </div>
  </section>`;
  root.scrollTop = 0;
  const heading = root.querySelector("#settings-title");
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  root.querySelector("#settings-back").onclick = () => showCoursePath();
  const kubo = root.querySelector("#settings-kubo-shop");
  if (kubo) kubo.onclick = () => showShopPage("wardrobe");
  const renderers = { account: renderAccountPanel, friends: renderFriendsPanel, anki: renderAnkiPanel, prefs: renderPrefsPanel, privacy: renderPrivacyPanel };
  const select = (id, focus = false) => {
    state.settingsTab = id;
    root.querySelectorAll(".settings-nav-item").forEach((b) => {
      const on = b.id === `stab-${id}`;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    root.querySelectorAll(".settings-panel").forEach((panel) => { panel.hidden = panel.id !== `spanel-${id}`; });
    renderers[id](root.querySelector(`#spanel-${id} .settings-panel-body`));
  };
  const tabs = [...root.querySelectorAll(".settings-nav-item")];
  tabs.forEach((b, i) => {
    b.onclick = () => { playSound("tap"); select(b.id.slice(5)); };
    b.onkeydown = (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      select(tabs[(i + step + tabs.length) % tabs.length].id.slice(5), true);
    };
  });
  select(tab);
}

// Who you are here: Kubo as it looks now, with rank and the wallet in words.
function settingsKuboHtml() {
  const g = state.data?.gamification;
  if (!g) return "";
  const name = state.sbProfile?.display_name || (state.sbProfile?.username ? `@${state.sbProfile.username}` : "You");
  const handle = state.sbProfile?.display_name && state.sbProfile?.username ? `@${state.sbProfile.username}` : "";
  const streak = Number(g.streak_days) || 0;
  const badges = ACHIEVEMENT_BADGES.reduce((total, badge) => total + badgeRank(badge) + 1, 0);
  const stat = (icon, value, label) => `<li><span class="settings-kubo-icon" aria-hidden="true">${icon}</span><span><strong class="tabular">${value}</strong> ${label}</span></li>`;
  return `<section class="settings-kubo" aria-label="Your profile">
    <div class="settings-kubo-art">${mascotHtml("happy", 96)}</div>
    <div class="settings-kubo-copy">
      <p class="settings-kubo-name">${esc(name)}${handle ? ` <span>${esc(handle)}</span>` : ""}</p>
      <p class="settings-kubo-rank">${esc(g.level || rankName(1))}</p>
      <ul class="settings-kubo-stats">
        ${stat(ICONS.bolt, numberFormat.format(Number(g.xp) || 0), "XP")}
        ${stat(ICONS.gem, numberFormat.format(Number(g.gems) || 0), gemIconHtml())}
        ${stat(ICONS.flame, numberFormat.format(streak), "day streak")}
        ${stat(ICONS.star, `${badges} of ${ACHIEVEMENT_BADGES.length * 3}`, "badges")}
      </ul>
    </div>
    <button type="button" id="settings-kubo-shop" class="btn-tactile secondary">Customize Kubo</button>
  </section>`;
}

function panelMessage(panel) {
  const msg = panel.querySelector(".modal-msg");
  return (text, err = false) => {
    msg.textContent = text;
    msg.classList.toggle("err", err);
  };
}

function renderAccountPanel(panel) {
  if (!state.sbClient || !state.sbUser) {
    panel.innerHTML = `<p class="settings-copy">Accounts are offline. This studio isn't linked to Supabase, so your progress stays on this device.</p>
      <div class="settings-block">
        <h3 class="modal-label">Saved on this device</h3>
        <p class="settings-copy">XP, gems, lesson progress and card reviews live in Local Studio's progress folder. Kubo's look is saved in this browser.</p>
      </div>`;
    return;
  }
  const email = state.sbUser.email || "";
  panel.innerHTML = `
    <div class="account-summary">
      <div class="account-summary-copy">
        <h3 class="modal-label">Signed in as</h3>
        <div class="account-name">@${esc(state.sbProfile?.username || email)}</div>
        <div class="account-email">${esc(email)}</div>
      </div>
    </div>
    <div class="settings-block">
      <h3 class="modal-label">Password</h3>
      <p class="settings-copy">We'll email you a link to choose a new password.</p>
      <button type="button" id="acct-reset" class="btn-tactile secondary">Send password reset link</button>
    </div>
    <div class="settings-block">
      <div class="form-row wrap">
        <button type="button" id="acct-courses" class="btn-tactile secondary">Switch course</button>
        <button type="button" id="acct-signout" class="btn-tactile secondary">Sign out</button>
      </div>
    </div>
    <div class="settings-block danger-zone">
      <h3 class="modal-label">Delete account</h3>
      <p class="settings-copy">This permanently deletes your profile, friends and course progress. It can't be undone.</p>
      <button type="button" id="acct-delete" class="btn-ghost danger flush" aria-expanded="false" aria-controls="acct-delete-confirm">Delete account…</button>
      <div id="acct-delete-confirm" class="form-stack" hidden>
        <label for="acct-delete-input">Type DELETE to confirm</label>
        <input id="acct-delete-input" class="text-field" placeholder="Type DELETE" autocomplete="off" autocapitalize="characters" spellcheck="false">
        <div class="form-row">
          <button type="button" id="acct-delete-go" class="btn-tactile danger" disabled>Delete my account</button>
          <button type="button" id="acct-delete-cancel" class="btn-ghost">Cancel</button>
        </div>
      </div>
    </div>
    <div class="modal-msg" role="status"></div>`;
  const say = panelMessage(panel);
  const reset = panel.querySelector("#acct-reset");
  reset.onclick = () => guarded(reset, async () => {
    const left = cooldownLeft("recovery", email);
    if (left > 0) return say(`A link was just sent. You can send another in ${left} seconds.`);
    const { error } = await state.sbClient.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl() });
    if (error) return say(friendlyAuthError(error, "reset").text, true);
    markEmailSent("recovery", email);
    say(`Reset link sent to ${email}.`);
  });
  const signOutBtn = panel.querySelector("#acct-signout");
  signOutBtn.onclick = () => guarded(signOutBtn, signOut);
  panel.querySelector("#acct-courses").onclick = () => { closeModal(); showCourses(); };

  const del = panel.querySelector("#acct-delete");
  const confirmBox = panel.querySelector("#acct-delete-confirm");
  const input = panel.querySelector("#acct-delete-input");
  const go = panel.querySelector("#acct-delete-go");
  const showConfirm = (open) => {
    confirmBox.hidden = !open;
    del.hidden = open;
    del.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
    else { input.value = ""; go.disabled = true; del.focus(); }
  };
  del.onclick = () => showConfirm(true);
  panel.querySelector("#acct-delete-cancel").onclick = () => showConfirm(false);
  input.oninput = () => { go.disabled = input.value.trim() !== "DELETE"; };
  go.onclick = () => guarded(go, async () => {
    if (input.value.trim() !== "DELETE") return;
    const deletedId = state.sbUser?.id || null;
    await rpc("delete_my_account");
    await state.sbClient.auth.signOut({ scope: "local" });
    clearUserStorage(deletedId);
    await clearSession();
    toast("Your account was deleted.");
  });
}

// Friends live on their own page now; Settings only points there.
function renderFriendsPanel(panel) {
  if (!state.sbUser) {
    panel.innerHTML = `
      <p class="settings-copy">Friends need an account. Sign in to add friends and race them on the weekly league.</p>`;
    return;
  }
  const count = state.friends.length;
  panel.innerHTML = `
    <p class="settings-copy">You have ${count} ${count === 1 ? "friend" : "friends"}. Add friends, answer requests and open their profiles on the Friends page.</p>
    <div class="form-row">
      <button type="button" class="btn-tactile secondary small pill" data-show-view="friends">${sizedIcon("users", 16)}<span>Open Friends</span></button>
      <button type="button" class="btn-ghost small" data-add-friend aria-haspopup="dialog">Add a friend</button>
    </div>`;
  bindSocialCommon(panel);
}

function ankiBase() {
  return STATIC_MODE ? RUNNER_URL : "";
}

function adoptLocalState(res) {
  if (res?.state && !cloudCourse()) state.data = res.state;
}

function buildBrowserAnkiDeck(title, cards) {
  const field = (value) => {
    const math = String(value ?? "").replace(
      /(?<!\\)\$\$([\s\S]+?)\$\$|(?<!\\)\$([^$\n]+?)\$/g,
      (_, display, inline) => {
        const tex = (display ?? inline).replace(/\s+/g, " ").replace(/</g, "&lt;");
        return display !== undefined ? `\\[${tex}\\]` : `\\(${tex}\\)`;
      },
    );
    const html = cardHtml(math).replace(/\r\n?|\n/g, "<br>").replace(/\t/g, "&#9;");
    return '"' + html.replace(/"/g, '""') + '"';
  };
  const headerTitle = String(title).replace(/[\r\n\t]+/g, " ").trim();
  const lines = ["#separator:tab", "#html:true", "#notetype:Basic",
    `#deck:Delightful Learn - ${headerTitle}`, "#tags column:3"];
  for (const card of cards) {
    const tags = ["delightful-learn", card.module, ...(Array.isArray(card.tags) ? card.tags : [])]
      .filter(Boolean).map((tag) => String(tag).replace(/[^\p{L}\p{N}_:-]+/gu, "-")).join(" ");
    lines.push([field(card.front), field(card.back), tags].join("\t"));
  }
  return lines.join("\n") + "\n";
}

function browserAnkiCards(onlyUnlocked) {
  if (cloudCourse()) {
    return state.course.content.cards.filter((card) => !onlyUnlocked || state.progress.srs_state[card.card_id]?.unlocked);
  }
  const srs = state.data?.srs || {};
  if (Array.isArray(srs.all_cards) && srs.all_cards.length) {
    return srs.all_cards.filter((card) => !onlyUnlocked || card.unlocked);
  }
  const seen = new Map();
  for (const card of [...(srs.due_cards || []), ...Object.values(srs.unit_packs || {}).flat()]) {
    if (card?.card_id && !seen.has(card.card_id)) seen.set(card.card_id, card);
  }
  return [...seen.values()];
}

function downloadBrowserAnkiDeck(onlyUnlocked) {
  const meta = state.course?.content.meta || state.data.course_meta || {};
  const title = state.course?.title || meta.title || "Reinforcement Learning & PPO";
  const slug = (state.course?.slug || meta.slug || (cloudCourse() ? title : "slopoly-rl-ppo"))
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "course";
  const cards = browserAnkiCards(onlyUnlocked);
  if (!cards.length) return false;
  const blob = new Blob([buildBrowserAnkiDeck(title, cards)], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${slug}-anki.txt`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function canUseAnkiCompanion() {
  return !cloudCourse() || (state.course.slug || state.course.content.meta?.slug) === "slopoly-rl-ppo";
}

function ankiCompanionAllowed() {
  return !cloudCourse() || prefGet(userScope() + "_anki_companion") === "on";
}

// Review cards in the app with or without an AnkiWeb connection.
function renderAnkiPanel(panel) {
  panel.innerHTML = `
    <section class="anki-settings-section">
      <div id="anki-live-panel"></div>
    </section>`;
  renderAnkiLivePanel(panel.querySelector("#anki-live-panel"), document.createElement("span"), { checked: false });
}

async function readAnkiCompanionStatus() {
  try {
    return await request(ankiBase() + "/api/anki/status", null, { signal: AbortSignal.timeout(2500) });
  } catch (_) {
    return null;
  }
}

function adoptAnkiStatus(status) {
  const connected = ankiCompanionAllowed() && Boolean(status?.connected);
  state.data.anki_connected = connected;
  if (state.view !== "drill") return;
  const root = document.getElementById("app-root");
  const old = root.querySelector(".anki-setup, .anki-auto-status");
  if (old && document.activeElement !== old && old.classList.contains("anki-auto-status") !== connected) {
    old.outerHTML = ankiStatusHtml();
    bindDrillChrome(root);
  }
}

async function renderAnkiLivePanel(panel, packageSlot, all) {
  const supported = canUseAnkiCompanion();
  const course = state.course;
  if (supported) panel.innerHTML = `<p class="settings-copy" role="status">Checking local sync availability…</p>`;
  const status = supported ? await readAnkiCompanionStatus() : null;
  if (!panel.isConnected || state.course !== course) return;
  adoptAnkiStatus(status);
  packageSlot.innerHTML = status ? `<a class="settings-link" href="${esc(ankiBase())}/api/anki/download${all.checked ? "?all_cards=true" : ""}" download>Download .apkg</a>` : "";
  if (!status) {
    panel.innerHTML = supported ? `
      <p class="settings-copy">Start Local Studio on this device, then check the connection to set up AnkiWeb.</p>
      <pre class="settings-code"><code>uv run rl-studio</code></pre>
      <button type="button" id="anki-check" class="btn-tactile secondary">Check connection</button>`
      : `<p class="settings-copy">Cards for this course stay in Delightful.</p>`;
    const check = panel.querySelector("#anki-check");
    if (check) check.onclick = () => renderAnkiLivePanel(panel, packageSlot, all);
    return;
  }
  if (status.connected && !ankiCompanionAllowed()) {
    panel.innerHTML = `<p class="settings-copy">Local Studio has an AnkiWeb connection for cards unlocked in Studio.</p>
      <button type="button" id="anki-use-companion" class="btn-tactile go">Use this connection</button>`;
    panel.querySelector("#anki-use-companion").onclick = () => {
      prefSet(userScope() + "_anki_companion", "on");
      renderAnkiLivePanel(panel, packageSlot, all);
    };
    return;
  }
  if (status.connected) {
    const via = "AnkiWeb";
    panel.innerHTML = `
      <p class="status-badge ok"><span class="status-dot online"></span>Connected via ${via}</p>
      <p class="settings-copy">${cloudCourse() ? "This connection syncs cards unlocked in Local Studio." : "Newly unlocked cards sync to Anki automatically as you study."}</p>
      <div class="form-row wrap">
        <button type="button" id="anki-sync" class="btn-tactile go">Sync now</button>
        ${status.backend === "headless" ? `<button type="button" id="anki-logout" class="btn-tactile secondary">Sign out of AnkiWeb</button>` : ""}
      </div>
      <div class="modal-msg" role="status"></div>
`;
    const say = panelMessage(panel);
    const sync = panel.querySelector("#anki-sync");
    sync.onclick = () => guarded(sync, async () => {
      const res = await request(ankiBase() + "/api/anki/sync", {});
      if (!res.ok) return say(res.error || "Anki sync failed.", true);
      adoptLocalState(res);
      say("Synced with Anki.");
    });
    const logout = panel.querySelector("#anki-logout");
    if (logout) logout.onclick = () => guarded(logout, async () => {
      adoptLocalState(await request(ankiBase() + "/api/anki/logout", {}));
      if (cloudCourse()) prefSet(userScope() + "_anki_companion", "off");
      await renderAnkiLivePanel(panel, packageSlot, all);
    });
    return;
  }
  panel.innerHTML = `
    <form id="anki-login" class="form-stack">
      <label for="anki-user">AnkiWeb email</label>
      <input id="anki-user" name="username" class="text-field" type="email" autocomplete="username" placeholder="you@example.com" required>
      <label for="anki-pass">AnkiWeb password</label>
      <input id="anki-pass" name="password" class="text-field" type="password" autocomplete="current-password" placeholder="Enter your AnkiWeb password" required>
      <button type="submit" class="btn-tactile go">Connect AnkiWeb</button>
    </form>
    <div class="modal-msg" role="status"></div>
`;
  const say = panelMessage(panel);
  const form = panel.querySelector("#anki-login");
  form.onsubmit = (event) => {
    event.preventDefault();
    const submit = form.querySelector("button");
    guarded(submit, async () => {
      submit.textContent = "Connecting…";
      try {
        const res = await request(ankiBase() + "/api/anki/login", { username: form.elements.username.value.trim(), password: form.elements.password.value });
        adoptLocalState(res);
        if (cloudCourse()) prefSet(userScope() + "_anki_companion", "on");
        toast("AnkiWeb connected.");
        await renderAnkiLivePanel(panel, packageSlot, all);
      } catch (err) {
        if (submit.isConnected) submit.textContent = "Connect AnkiWeb";
        say(err.message, true);
      }
    });
  };
}

function obsidianNotesPref() {
  return userScope() + "_obsidian_notes";
}

function showObsidianNotes() {
  return prefGet(obsidianNotesPref()) !== "off";
}

const THEME_LABELS = { dark: "Dark", light: "Light", system: "Match system" };

// Privacy: the analytics consent choice, restated in plain words with the policy one tap away.
function renderPrivacyPanel(panel) {
  const granted = analyticsGranted();
  const decided = Boolean(readAnalyticsConsent());
  panel.innerHTML = `
    <div class="settings-block">
      ${switchHtml("privacy-analytics", "Product analytics", granted)}
      <p class="settings-copy">Analytics (PostHog, hosted in the EU) helps us see which lessons and exercises work. It never runs before you allow it, records no typing on auth screens, and stores no IP address. You can change your mind any time.</p>
      <p class="settings-copy">${decided ? "Your choice is saved on this device and in your profile." : "You haven't chosen yet on this device."}</p>
      <div class="modal-msg" role="status"></div>
    </div>
    <div class="settings-block">
      <a class="btn-tactile secondary" href="${privacyPolicyHref()}">Read the privacy policy</a>
    </div>`;
  const toggle = panel.querySelector("#privacy-analytics");
  if (!toggle) return;
  toggle.onclick = () => {
    playSound("tap");
    const turningOn = !analyticsGranted();
    if (!turningOn) void withdrawAnalyticsConsent();
    renderPrivacyPanel(panel);
    const sayNow = panelMessage(panel);
    if (!turningOn) {
      sayNow("Analytics are off and their stored data is removed from this device.");
    } else {
      void grantAnalyticsConsent().then(() => {
        sayNow(analyticsGranted() ? "Analytics are on. Thank you for helping us improve Delightful." : "Analytics couldn't be turned on right now.");
      });
    }
  };
}

function renderPrefsPanel(panel) {
  const theme = window.DLTheme?.get() || "dark";
  const themeMark = (value) => value === "light" ? sizedIcon("sun3d", 18) : value === "dark" ? sizedIcon("moon3d", 18) : "";
  const themeOption = (value) => `
      <button type="button" role="option" class="theme-select-option" data-theme-opt="${value}" aria-selected="${theme === value}">
        <span class="opt-label">${themeMark(value)}<span>${THEME_LABELS[value]}</span></span><span class="opt-check">${sizedIcon("check", 15, 2.6)}</span>
      </button>`;
  panel.innerHTML = `<div class="pref-row">
      <span id="pref-theme-label">Appearance</span>
      <div class="theme-select" data-open="false">
        <button type="button" id="pref-theme" class="theme-select-btn theme-choice" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="pref-theme-label">
          <span class="theme-select-value">${THEME_LABELS[theme]}</span><span class="chev">${ICONS.chevronDown}</span>
        </button>
        <div class="theme-select-menu" role="listbox" aria-labelledby="pref-theme-label" data-open="false" inert>
          ${["dark", "light", "system"].map(themeOption).join("")}
        </div>
      </div>
    </div>
    ${state.data ? switchHtml("pref-sound", "Sound effects", Boolean(state.data.gamification.sound_enabled)) : ""}
    ${switchHtml("pref-obsidian", "Obsidian note prompts", showObsidianNotes())}
    <div class="settings-block">
      <h3 class="modal-label">Code drafts</h3>
      <p class="settings-copy">Your code exercise drafts are saved in this browser.</p>
      <button type="button" id="pref-drafts" class="btn-tactile secondary">Reset local code drafts</button>
      <div id="pref-drafts-confirm" class="form-row wrap" hidden>
        <span class="settings-copy">Delete every saved draft?</span>
        <button type="button" id="pref-drafts-go" class="btn-tactile danger small">Delete drafts</button>
        <button type="button" id="pref-drafts-cancel" class="btn-ghost">Cancel</button>
      </div>
      <div class="modal-msg" role="status"></div>
    </div>
    <div class="settings-block" id="pair-block"></div>
    <div class="settings-block">
      <h3 class="modal-label">Something off anywhere?</h3>
      <p class="settings-copy">Tell the course team what happened. Your report carries where you were, so no need to explain the app itself.</p>
      <button type="button" id="pref-report" class="btn-tactile secondary">${ICONS.flag}<span>Report an issue</span></button>
    </div>`;
  // Appearance listbox: a tactile dropdown. Arrows choose and move (like the old palette radio
  // group), Escape closes, focus leaving the control closes it, and the label stays in sync everywhere.
  const themeWrap = panel.querySelector(".theme-select");
  const themeBtn = panel.querySelector("#pref-theme");
  const themeMenu = panel.querySelector(".theme-select-menu");
  const themeOptions = [...themeMenu.querySelectorAll("[data-theme-opt]")];
  const setMenuOpen = (open, focusBtn) => {
    themeWrap.dataset.open = String(open);
    themeMenu.dataset.open = String(open);
    themeMenu.inert = !open;
    themeBtn.setAttribute("aria-expanded", String(open));
    if (open) (themeMenu.querySelector('[aria-selected="true"]') || themeOptions[0]).focus();
    else if (focusBtn) themeBtn.focus();
  };
  const chooseTheme = (option, { close = true } = {}) => {
    const pref = option.dataset.themeOpt;
    setThemePreference(pref);
    playSound("tap");
    themeBtn.querySelector(".theme-select-value").textContent = THEME_LABELS[pref];
    themeOptions.forEach((other) => other.setAttribute("aria-selected", String(other === option)));
    if (close) setMenuOpen(false, true);
    else option.focus();
  };
  themeBtn.onclick = () => setMenuOpen(themeMenu.dataset.open !== "true", false);
  themeOptions.forEach((option, i) => {
    option.onclick = () => chooseTheme(option);
    option.onkeydown = (event) => {
      if (event.key === "Escape") { event.preventDefault(); setMenuOpen(false, true); return; }
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      const to = step ? (i + step + themeOptions.length) % themeOptions.length : event.key === "Home" ? 0 : event.key === "End" ? themeOptions.length - 1 : -1;
      if (to < 0) return;
      event.preventDefault();
      // Arrows apply the focused choice and keep the listbox open for browsing; Enter, a click,
      // or Escape closes it.
      chooseTheme(themeOptions[to], { close: !step });
    };
  });
  themeWrap.addEventListener("focusout", (event) => {
    if (!themeWrap.contains(event.relatedTarget)) setMenuOpen(false, false);
  });
  const sound = panel.querySelector("#pref-sound");
  if (sound) sound.onclick = toggleSound;
  const say = panelMessage(panel);
  const obsidian = panel.querySelector("#pref-obsidian");
  obsidian.onclick = () => {
    const enabled = !showObsidianNotes();
    if (!prefSet(obsidianNotesPref(), enabled ? "on" : "off")) return say("Browser storage is unavailable.", true);
    obsidian.setAttribute("aria-checked", String(enabled));
  };
  const open = panel.querySelector("#pref-drafts");
  const confirmRow = panel.querySelector("#pref-drafts-confirm");
  const show = (on) => { confirmRow.hidden = !on; open.hidden = on; (on ? panel.querySelector("#pref-drafts-go") : open).focus(); };
  open.onclick = () => show(true);
  panel.querySelector("#pref-report").onclick = () => { playSound("tap"); openIssueReport(); };
  panel.querySelector("#pref-drafts-cancel").onclick = () => show(false);
  panel.querySelector("#pref-drafts-go").onclick = () => {
    let removed = 0;
    try {
      for (const key of Object.keys(localStorage)) {
        if ((key.startsWith("course_studio_draft_") || key.startsWith("schlossallee_draft_")) && !key.endsWith("_notes")) {
          localStorage.removeItem(key);
          removed++;
        }
      }
    } catch (_) {
      return say("Browser storage is unavailable.", true);
    }
    show(false);
    say(removed ? `Deleted ${removed} saved draft${removed === 1 ? "" : "s"}.` : "There were no saved drafts.");
  };
  mountPairingBlock(panel.querySelector("#pair-block"));
}

// Pairing in plain words: the website may run its code checks in the studio on this computer only
// after the learner connects the two once. The studio shows its code, the website stores the pasted copy.
function mountPairingBlock(block) {
  if (!block) return;
  const say = panelMessage(block);
  if (STATIC_MODE) {
    block.innerHTML = `
      <h3 class="modal-label">Pair with the studio on this computer</h3>
      <p class="settings-copy">Code checks need the studio app running on this computer (uv run rl-studio). Copy its pair code from Settings in the studio and paste it here once.</p>
      <div class="form-row wrap">
        <input class="text-field pair-code-input" id="pair-input" value="${esc(studioPairCode())}" autocomplete="off" spellcheck="false" aria-label="Studio pair code">
        <button type="button" id="pair-save" class="btn-tactile secondary small">Save pair code</button>
      </div>
      <div class="modal-msg" role="status"></div>`;
    const input = block.querySelector("#pair-input");
    block.querySelector("#pair-save").onclick = () => {
      playSound("tap");
      const code = input.value.trim();
      if (!code) return say("Paste the pair code from the studio's Settings first.", true);
      prefSet("studio_pair_code", code);
      say("Paired. Code checks on this website now run in your studio.");
    };
    return;
  }
  block.innerHTML = `
      <h3 class="modal-label">Pair with the course website</h3>
      <p class="settings-copy">The course website can run its code checks in the studio on this computer. To allow that, copy this pair code and paste it into Settings on the website, once.</p>
      <div class="form-row wrap">
        <code class="pair-code" id="pair-code">Loading…</code>
        <button type="button" id="pair-copy" class="btn-tactile secondary small">Copy pair code</button>
      </div>
      <div class="modal-msg" role="status"></div>`;
  const codeEl = block.querySelector("#pair-code");
  const copyBtn = block.querySelector("#pair-copy");
  copyBtn.disabled = true;
  request("/api/pairing")
    .then((res) => {
      const code = String(res?.pair_code || "");
      if (!code) throw new Error("empty pair code");
      codeEl.textContent = code;
      copyBtn.disabled = false;
      copyBtn.onclick = async () => {
        playSound("tap");
        try {
          await navigator.clipboard.writeText(code);
          say("Copied. Paste it into Settings on the course website.");
        } catch (_) {
          codeEl.setAttribute("tabindex", "-1");
          codeEl.focus();
          codeEl.select?.();
          say("Select the code and copy it with Cmd or Ctrl and C.");
        }
      };
    })
    .catch(() => {
      codeEl.textContent = "Pair code unavailable";
      say("The pair code could not load. Restart the studio and open Settings again.", true);
    });
}

// VIEW 1: Centered Course Path
const STEP_KIND_LABELS = {
  bet: "Intuition Bet",
  story_concept: "Concept",
  viz: "Interactive Lab",
  mcq: "Check",
  numeric: "Hand-Check",
  poe: "Predict",
  live_lab: "PyTorch Lab",
  code: "Code Exercise",
  debrief: "Unit Review",
};
const LAB_KINDS = new Set(["viz", "live_lab", "code"]);

// A lab only counts as explored once the learner touched it, not when they pressed Continue past it.
function labTriedKey(step) { return recoveryKey("lab-tried:" + encodeURIComponent(step.id)); }
function markLabTried(step) { if (step?.id) prefSet(labTriedKey(step), "1"); }
function labTried(step) {
  if (step.kind === "code") return isStepDone(step.id);
  if (step.kind === "live_lab" && state.labCache[step.id]) return true;
  return prefGet(labTriedKey(step)) === "1";
}

function sizedIcon(name, size, stroke = null) {
  let svg = ICONS[name].replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);
  if (stroke) svg = svg.replace(/stroke-width="[\d.]+"/, `stroke-width="${stroke}"`);
  return svg;
}

// Lesson nodes from the approved style proposal (round 5): a 34 by 24 puck top over an 8-unit lip, seen from above.
// Its hard shadow is the base ellipse swept down-right along the one scene light (0.4 units of throw per unit of
// height). A press sinks only the top onto a 2-unit lip, so the shadow shortens and the base stays put.
const PUCK = { rx: 34, ry: 24, lip: 8, pressedLip: 2, base: 46, cx: 42 };
const PUCK_GLYPHS = {
  check: '<path d="m-9 0 6 6 12 -12" stroke="currentColor" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  play: '<rect x="-10" y="-1" width="5" height="9" rx="2" fill="currentColor"/><rect x="-2.5" y="-7" width="5" height="15" rx="2" fill="currentColor"/><rect x="5" y="-11" width="5" height="19" rx="2" fill="currentColor"/>',
  book: '<path d="M-10 -9 h12 a6 6 0 0 1 6 6 v14 h-12 a6 6 0 0 1 -6 -6 z" fill="currentColor"/>',
  code: '<path d="m-5 -8 -8 8 8 8 M5 -8 l8 8 -8 8" stroke="currentColor" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  star: '<polygon points="0,-12 3.5,-4 12,-3.7 5.5,2 7.4,10.5 0,6 -7.4,10.5 -5.5,2 -12,-3.7 -3.5,-4" fill="currentColor"/>',
  lock: '<rect x="-8" y="-2" width="16" height="12" rx="3" fill="currentColor"/><path d="M-5 -2 v-3 a5 5 0 0 1 10 0 v3" stroke="currentColor" stroke-width="3" fill="none"/>',
};
const PUCK_KIND_GLYPH = { concept: "book", interactive: "play", code: "code", review: "star" };

function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => list.reduce((h, pt) => {
    while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], pt) <= 0) h.pop();
    h.push(pt);
    return h;
  }, []);
  const lower = half(p), upper = half([...p].reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

const PUCK_SHADOWS = {};
function puckShadowPoints(lip) {
  if (PUCK_SHADOWS[lip]) return PUCK_SHADOWS[lip];
  const { rx, ry, base, cx } = PUCK;
  const height = lip / Math.cos(Math.asin(ry / rx)), len = Math.hypot(5, 4.2);
  const [tx, ty] = [5 / len, 4.2 / len].map((d) => d * 0.4 * height);
  const ring = Array.from({ length: 72 }, (_, i) => [cx + rx * Math.cos(i * Math.PI / 36), base + ry * Math.sin(i * Math.PI / 36)]);
  PUCK_SHADOWS[lip] = convexHull([...ring, ...ring.map(([x, y]) => [x + tx, y + ty])])
    .map((pt) => pt.map((n) => n.toFixed(1)).join(",")).join(" ");
  return PUCK_SHADOWS[lip];
}

// puckState: "done" | "current" | "upcoming" | "locked". Colours come from CSS classes on the button.
function lessonPuckSvg(kind, puckState) {
  const { rx, ry, lip, base, cx } = PUCK;
  const top = base - lip;
  const glyph = puckState === "done" ? "check" : puckState === "locked" ? "lock" : (PUCK_KIND_GLYPH[kind] || "book");
  return `<svg class="puck-svg" viewBox="-6 0 96 80" width="96" height="80" aria-hidden="true" focusable="false">
    <polygon class="puck-shadow rest" points="${puckShadowPoints(lip)}"/>
    <polygon class="puck-shadow sunk" points="${puckShadowPoints(PUCK.pressedLip)}"/>
    <ellipse class="puck-lip" cx="${cx}" cy="${base}" rx="${rx}" ry="${ry}"/>
    <rect class="puck-lip puck-side" x="${cx - rx}" y="${top}" width="${2 * rx}" height="${lip}"/>
    <g class="puck-top">
      <ellipse class="puck-face" cx="${cx}" cy="${top}" rx="${rx}" ry="${ry}"/>
      <line class="puck-hi" x1="23" y1="${top - 12}" x2="29" y2="${top - 15}"/>
      <line class="puck-hi" x1="32.5" y1="${top - 16.4}" x2="35" y2="${top - 17.1}"/>
      <g class="puck-glyph" transform="translate(${cx} ${top}) scale(1 .82)">${PUCK_GLYPHS[glyph]}</g>
    </g>
  </svg>`;
}

// The current node wears the accent, unless the accent is close to Done gold in both lightness and hue
// (under 1.7:1 contrast and within 45 degrees of OKLCH hue). Then it gets a neutral face with an accent ring.
// Palettes ship this decision as --current-* tokens; the check here only covers pages without them.
const PUCK_DONE_GOLD = [255, 194, 31];
let puckColorCtx = null;
function cssColorRgb(value) {
  try {
    puckColorCtx ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    puckColorCtx.clearRect(0, 0, 1, 1);
    puckColorCtx.fillStyle = "#000";
    puckColorCtx.fillStyle = value;
    puckColorCtx.fillRect(0, 0, 1, 1);
    return [...puckColorCtx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  } catch { return null; }
}
function rgbLinear(rgb) { return rgb.map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); }
function rgbContrast(a, b) {
  const lum = (rgb) => rgbLinear(rgb).reduce((t, c, i) => t + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function oklchHue(rgb) {
  const [r, g, b] = rgbLinear(rgb);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return (Math.atan2(B, A) * 180 / Math.PI + 360) % 360;
}
function accentNearDoneGold() {
  const styles = getComputedStyle(document.documentElement);
  if (styles.getPropertyValue("--current-face").trim()) return false; // the palette already decided, see style.css
  const raw = styles.getPropertyValue("--accent-solid").trim();
  const accent = raw ? cssColorRgb(raw) : null;
  if (!accent) return false;
  const hueGap = Math.abs(((oklchHue(accent) - oklchHue(PUCK_DONE_GOLD) + 540) % 360) - 180);
  return rgbContrast(accent, PUCK_DONE_GOLD) < 1.7 && hueGap < 45;
}

function stepKindLabel(kind) {
  return Object.hasOwn(STEP_KIND_LABELS, kind) ? STEP_KIND_LABELS[kind] : esc(kind);
}

function nextUnlockHtml() {
  const n = nextUnlock();
  if (!n) {
    return `<button id="btn-rank-reward" class="next-unlock">
      <span class="next-unlock-art">${mascotHtml("proud", 50)}</span><span><strong>Every Kubo reward unlocked.</strong> Change your look in the shop.</span>${ICONS.chevronRight}</button>`;
  }
  return `<button id="btn-rank-reward" class="next-unlock" aria-label="Next unlock at Lv.${n.level}: ${esc(n.label)}. Open shop">
    <span class="next-unlock-art">${rewardPreviewHtml(n, 50)}</span>
    <span><strong class="tabular">Next unlock</strong> ${esc(n.label)}</span>${ICONS.chevronRight}</button>`;
}

function progressBarHtml(value, max, label, cls = "") {
  return `<div class="progress-track${cls ? " " + cls : ""}" role="progressbar" aria-label="${esc(label)}" aria-valuenow="${value}" aria-valuemax="${max}">
    <div class="progress-fill" style="--progress: ${max ? value / max : 0}"></div>
  </div>`;
}

function badgeProgress(badge) {
  const districts = state.data.districts || [];
  const g = state.data.gamification;
  const completed = new Set(g.completed_events);
  const countDone = (steps) => steps.filter((step) => completed.has(`step-${step.id}`)).length;
  const steps = districts.flatMap((unit) => unit.steps);
  const unit = districts.find((district) => district.id === badge.metric);
  if (unit) return [countDone(unit.steps), unit.steps.length];

  switch (badge.metric) {
    case "steps": return [countDone(steps)];
    case "combo": return [readRecovery(recoveryKey("badge_answer_streak"))?.best || 0];
    case "code": return [countDone(steps.filter((step) => step.kind === "code"))];
    case "labs": return [countDone(steps.filter((step) => step.kind === "live_lab"))];
    case "cards": {
      const reviews = cloudCourse()
        ? Object.values(state.progress?.srs_state || {}).filter((card) => card.last_reviewed)
        : state.data.srs?.all_cards?.filter((card) => card.reviewed);
      return [reviews?.length || 0];
    }
    case "style": return [[state.mascotColor.toLowerCase() !== "#4f46e5", equippedShape() !== "cube",
      equippedAccessory() !== "none", equippedEffect() !== "none"].filter(Boolean).length];
    case "units": return [districts.filter((district) => district.steps.length && countDone(district.steps) === district.steps.length).length];
    case "course": return [countDone(steps), steps.length];
    case "streak": return [Number(g.streak_days) || 0];
    case "freezes": return [g.streak_frozen_dates?.length || 0];
    case "boosts": return [Number(cloudCourse() ? state.sbProfile?.badge_boost_uses : g.badge_boost_uses) || 0];
    case "friends": return [state.friends.length];
    default: return [0, 0];
  }
}

function badgeMetalLabel(tier) {
  return tier.metal[0].toUpperCase() + tier.metal.slice(1);
}

// Medals are the proposal's medal object, with the badge's own glyph laid flat on the coin face through the same
// camera (turned 25°, looking down 36°) and inked in the medal's darkest colour. Earned medals wear their tier's
// metal; locked ones are the same medal in fixed stone grey. Progress shows as the bar under the text.
const MEDAL_INK = { bronze: "#5c2f0c", silver: "#3f4a5c", gold: "#6e4b00", stone: "#3b4048" };
function objectMedalHtml(badge, tier, earned) {
  const metal = earned ? tier : "stone";
  const objects = window.DL_GAME_OBJECTS, id = `medal-blank-${metal}`;
  const box = objects?.boxes?.[id]?.body, face = objects?.medalFace;
  if (!box || !face) return "";
  const pct = (v, from) => ((v - from) / box[2] * 100).toFixed(2);
  return `<span class="ach-medal go-medal tier-${tier} ${earned ? "earned" : "locked"}" aria-hidden="true">${gameObject(id, 52)}
    <span class="go-medal-glyph" style="left:${pct(face.x, box[0])}%; top:${pct(face.y, box[1])}%; width:${(face.r * 1.25 / box[2] * 100).toFixed(2)}%; color:${MEDAL_INK[metal]}">${ICON_GLYPHS[badge.icon] || ICON_GLYPHS.star}</span>
  </span>`;
}
function achievementMedalHtml(badge, tier, earned, progress = null) {
  const objectHtml = objectMedalHtml(badge, tier, earned);
  if (objectHtml) return objectHtml;
  const ratio = progress ? Math.min(1, progress[0] / (progress[1] || 1)) : 0;
  return `<span class="ach-medal tier-${tier} ${earned ? "earned" : "locked"}" style="--ring: ${ratio.toFixed(3)}" aria-hidden="true">
    <span class="ach-medal-ribbon"></span>
    <span class="ach-medal-face">${ICON_GLYPHS[badge.icon] || ICON_GLYPHS.star}</span>
  </span>`;
}

function achievementRowsHtml(filter = "all", preview = false) {
  const earned = ACHIEVEMENT_BADGES.filter((badge) => badgeRank(badge) >= 0);
  const locked = ACHIEVEMENT_BADGES.filter((badge) => badgeRank(badge) < 0);
  const tag = preview ? "button" : "article";
  const rows = (badges) => badges.map((badge) => {
    const rank = badgeRank(badge);
    const tier = badge.tiers[Math.max(rank, 0)];
    const next = badge.tiers[rank + 1];
    const [rawValue, total = null] = badgeProgress(badge);
    const goal = next ? badgeTarget(badge, next, total) : 0;
    const value = Math.min(badge.metric === "combo" && rank >= 0 ? Math.max(rawValue, tier.target) : rawValue, goal);
    const progress = goal ? [value, goal] : null;
    const unitLabel = (amount) => amount === 1 ? badge.unit.replace(/^(\w+)s\b/, "$1") : badge.unit;
    const progressHtml = !preview && progress ? `<span class="ach-progress tabular"><strong>${badgeMetalLabel(next)}</strong> ${value} / ${goal} ${unitLabel(goal)}</span>
      <span class="ach-meter" style="--progress: ${value / goal}" aria-hidden="true"><span class="ach-meter-fill"></span></span>` : "";
    const levels = preview ? "" : `<ul class="badge-levels" aria-label="${esc(badge.title)} levels">
      ${badge.tiers.map((milestone, i) => {
        const reached = i <= rank;
        const amount = badgeTarget(badge, milestone, total);
        const target = total === 0 ? `${milestone.target}%` : `${amount} ${unitLabel(amount)}`;
        return `<li class="badge-level" data-earned="${reached}">
          ${achievementMedalHtml(badge, milestone.metal, reached)}
          <span class="badge-level-name">${badgeMetalLabel(milestone)}${reached ? ' <span aria-hidden="true">✓</span><span class="sr-only"> earned</span>' : ""}</span>
          <span class="badge-level-target">${target}</span>
          ${reached ? "" : `<span class="badge-level-reward">+${milestone.xp} <span aria-hidden="true">${ICONS.gem}</span><span class="sr-only"> gems</span></span>`}
        </li>`;
      }).join("")}
    </ul>`;
    return `
    <${tag} ${preview ? 'type="button" aria-haspopup="dialog"' : ""} class="ach-row ${rank >= 0 ? "unlocked" : ""}">
      ${achievementMedalHtml(badge, tier.metal, rank >= 0, progress)}
      <span class="ach-info">
        <span class="ach-name">${esc(badge.title)}</span>
        <span class="ach-desc">${esc(badge.desc)}</span>
        ${progressHtml}
      </span>
      ${rank >= 0 ? `<span class="ach-xp">${badgeMetalLabel(tier)}</span>` : ""}
      ${levels}
    </${tag}>`;
  }).join("");
  if (preview) return rows([...earned, ...locked].slice(0, 4));
  const section = (title, badges, empty) => `<section class="ach-group">
    <h3>${title}</h3>
    ${badges.length ? rows(badges) : `<p class="ach-empty">${empty}</p>`}
  </section>`;
  const earnedHtml = filter !== "locked" && (earned.length || filter === "unlocked")
    ? section("Earned", earned, "Your earned badges will appear here.") : "";
  const lockedHtml = filter !== "unlocked" && (locked.length || filter === "locked")
    ? section("Still to earn", locked, "You’ve collected every badge.") : "";
  return earnedHtml + lockedHtml;
}

function openAchievementsModal(trigger) {
  const ranks = ACHIEVEMENT_BADGES.map(badgeRank);
  const unlocked = ranks.filter((rank) => rank >= 0).length;
  const max = ACHIEVEMENT_BADGES.length;
  const tiersEarned = ranks.reduce((total, rank) => total + rank + 1, 0);
  const filters = [["All", max], ["Unlocked", unlocked], ["Locked", max - unlocked]];
  const dialog = showMenuScreen("Achievements", `
    <div class="ach-summary">
      <span class="trophy-kubo" aria-hidden="true">${mascotHtml("proud", 70, null, false, "", "crown")}</span>
      <div class="ach-summary-copy">
        <strong>${tiersEarned} of ${max * 3} badges earned</strong>
        ${progressBarHtml(tiersEarned, max * 3, "Badge levels earned")}
      </div>
    </div>
    <div class="segmented achievement-filters" role="group" aria-label="Filter achievements">
      ${filters.map(([label, count], i) => `<button type="button" data-ach-filter="${label.toLowerCase()}" aria-pressed="${i === 0}">${label} <span class="tabular">${count}</span></button>`).join("")}
    </div>
    <div class="ach-grid">${achievementRowsHtml()}</div>`, trigger, "wide trophy-dialog");
  const buttons = [...dialog.querySelectorAll("[data-ach-filter]")];
  const grid = dialog.querySelector(".ach-grid");
  buttons.forEach((button) => {
    button.onclick = () => {
      buttons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
      grid.innerHTML = achievementRowsHtml(button.dataset.achFilter);
    };
  });
}

function openCourseDirectory(kind, trigger) {
  const next = findNextLesson();
  const isLabs = kind === "labs";
  const groups = state.data.districts.map((district, di) => {
    const lessons = lessonsForDistrict(district);
    if (!isLabs) {
      const done = lessons.filter(lessonDone).length;
      return `<li><button type="button" class="jump-item" data-jump-unit="${di}">
        <span class="jump-dot" style="background:${bannerColor(unitColor(district))}"></span>
        <span class="jump-copy"><span class="jump-title">${esc(district.chapter)}</span>
          <span class="jump-meta">Unit ${di + 1}, ${done} of ${lessons.length} lessons complete</span></span>
      </button></li>`;
    }
    const items = district.steps.filter((step) => LAB_KINDS.has(step.kind));
    if (!items.length) return "";
    return `<section class="jump-group"><h3 class="jump-group-name">Unit ${di + 1}: ${esc(district.chapter)}</h3><ul class="jump-list">
      ${items.map((step) => {
        const done = isStepDone(step.id);
        const li = lessons.findIndex((lesson) => lesson.step_ids.includes(step.id));
        return `<li><button type="button" class="jump-item" data-di="${di}" data-li="${li}" data-step-id="${esc(step.id)}" ${canOpenLesson(di, li, step.id, next) ? "" : "disabled"}>
          <span class="jump-icon ${done ? "done" : ""}" aria-hidden="true">${sizedIcon(step.kind === "code" ? "code" : "sliders", 16)}</span>
          <span class="jump-copy"><span class="jump-title">${mdToHtml(step.title, true)}</span>
            <span class="jump-meta">${stepKindLabel(step.kind)}${done ? ", complete" : ""}</span></span>
        </button></li>`;
      }).join("")}
    </ul></section>`;
  }).join("");
  playSound("tap");
  const dialog = showMenuScreen(isLabs ? "Course labs" : "Course units",
    isLabs ? groups : `<ul class="jump-list">${groups}</ul>`, trigger, "wide directory-dialog");
  renderMath(dialog);
  dialog.querySelectorAll("[data-jump-unit]").forEach((item) => {
    item.onclick = () => {
      closeModal();
      const target = document.getElementById(`unit-${item.dataset.jumpUnit}`);
      target?.scrollIntoView({ behavior: prefersReducedMotion() ? "instant" : "smooth", block: "start" });
      target?.querySelector(".path-node")?.focus({ preventScroll: true });
    };
  });
  dialog.querySelectorAll("[data-step-id]").forEach((item) => {
    item.onclick = () => {
      closeModal();
      openLesson(Number(item.dataset.di), Number(item.dataset.li), item.dataset.stepId);
    };
  });
}

// Calm home: one primary action (continue the current lesson), a quiet "Today" rail, and the path as the hero.
function continueCardHtml(next, sheen) {
  if (!next) {
    return `<section class="continue-card" aria-labelledby="continue-title">
      <p class="continue-eyebrow">You finished every lesson</p>
      <p class="continue-title" id="continue-title">Revisit any lesson on the path.</p>
      <button id="btn-sidebar-start" class="btn-tactile go full pill ${sheen ? "sheen-once" : ""}">Replay the first lesson</button>
    </section>`;
  }
  const lesson = next.lesson;
  const unit = state.data.districts[next.di];
  // Start vs Continue comes from this lesson's checkpoints, not XP (flashcards also earn XP).
  const doneSteps = lesson.step_ids.filter(isStepDone).length;
  const minutes = Number(lesson.est_minutes) || 0;
  const kind = LESSON_KIND_LABELS[lesson.kind] || "Lesson";
  const timeText = minutes ? `${minutes} min total` : "";
  const metaText = doneSteps
    ? [`${doneSteps} of ${lesson.step_ids.length} steps done`, timeText].filter(Boolean).join(", ")
    : [`${kind} lesson`, minutes ? `${minutes} min` : ""].filter(Boolean).join(", ");
  return `<section class="continue-card" aria-labelledby="continue-title">
    <p class="continue-eyebrow">Unit ${next.di + 1}: ${esc(unit?.chapter || "")}</p>
    <p class="continue-title" id="continue-title">${mdToHtml(lesson.title, true)}</p>
    <p class="continue-meta">${esc(metaText)}</p>
    <button id="btn-sidebar-start" class="btn-tactile go full pill continue-action ${sheen ? "sheen-once" : ""}">${doneSteps ? "Continue" : "Start lesson"}</button>
  </section>`;
}

// The same card renders in the right rail and, on narrower windows, in the Today dialog (no heading or ids there).
function todayRailHtml(g, { inDialog = false } = {}) {
  const today = questDay();
  const goal = Number(g.daily_goal) || DEFAULT_DAILY_GOAL;
  const xp = Math.max(0, Math.min(Number(g.daily_xp) || 0, goal));
  const rewardText = g.daily_goal_claimed_date === today
    ? "Reward earned"
    : `Reward: ${gemAmountHtml(dailyGoalGems(goal))}`;
  const streak = Number(g.streak_days) || 0;
  const learnedToday = g.last_active_date === today;
  const streakText = streak ? `${numberFormat.format(streak)} day streak` : "No streak yet";
  const streakSub = !streak ? "Finish a lesson to start one"
    : learnedToday ? "You showed up today" : "Learn today to keep it going";
  const questStatus = (done) => `<span class="today-task-status ${done ? "done" : ""}">${done ? sizedIcon("check", 13, 2.5) + "Completed" : "To do"}</span>`;

  return `<section class="today-card" ${inDialog ? 'aria-label="Today"' : 'aria-labelledby="today-title"'}>
    ${inDialog ? "" : '<h2 class="today-title" id="today-title">Today’s quests</h2>'}
    ${dailyQuestRowsHtml(g, questStatus)}
    <div class="today-xp-footer">
      <div class="today-goal-caption"><span>Daily XP goal</span><strong class="tabular">${numberFormat.format(xp)} / ${numberFormat.format(goal)} XP</strong></div>
      <div class="today-track" role="progressbar" aria-label="Daily XP goal" aria-valuemin="0" aria-valuenow="${xp}" aria-valuemax="${goal}" aria-valuetext="${xp} of ${goal} XP"><div class="today-fill xp" style="--progress: ${(xp / goal).toFixed(4)}"></div></div>
      <span class="today-sub">${rewardText}</span>
    </div>
    <div class="today-row today-streak-row">
      <span class="today-icon streak ${streak ? "lit" : ""}" aria-hidden="true">${ICONS.flame}</span>
      <span class="today-text"><strong class="tabular">${streakText}</strong><span class="today-sub">${streakSub}</span></span>
    </div>
  </section>`;
}

// Bronze, Silver and Gold: one row each with its one-line quest text (the title IS the
// description), its progress toward the target and its boost reward.
function dailyQuestRowsHtml(g, questStatus) {
  return dailyQuestsFor(g).map((q) => {
    const reward = `${formatMult(q.pct)} XP for ${BOOST_MINUTES} min`;
    const goal = `${numberFormat.format(q.progress)} / ${numberFormat.format(q.target)}`;
    return `<div class="today-row today-task today-quest" data-quest-tier="${q.id}">
      <span class="today-icon quest tier-${q.id} ${q.won ? "won" : ""}" role="img" aria-label="${q.label} quest, ${reward}" title="${reward}">${boostBottle(q.pct, 28)}</span>
      <div class="today-quest-body">
        <div class="today-quest-line"><strong>${esc(q.title)}</strong>
          ${q.won ? questStatus(true) : `<span class="today-task-status tabular" aria-label="${q.progress} of ${q.target} ${q.metric}">${goal}</span>`}
        </div>
        <div class="today-track" role="progressbar" aria-label="${esc(q.title)} quest" aria-valuemin="0" aria-valuenow="${q.progress}" aria-valuemax="${q.target}" aria-valuetext="${q.progress} of ${q.target} ${q.metric}"><div class="today-fill quest tier-${q.id}" style="--progress: ${(q.progress / q.target).toFixed(4)}"></div></div>
      </div>
    </div>`;
  }).join("");
}

function refreshTodayDialog() {
  const card = document.querySelector?.("#modal-host dialog[open].quest-dialog .today-card");
  if (!card || !state.data) return;
  const template = document.createElement("template");
  template.innerHTML = todayRailHtml(state.data.gamification, { inDialog: true }).trim();
  card.replaceWith(template.content.firstElementChild);
}

// Home rerenders replace the DOM; remember what had focus by a stable key and put focus back afterwards.
function homeFocusKey(root) {
  const el = document.activeElement;
  if (!el || el === document.body || !root.contains(el)) return null;
  if (el.matches(".path-node")) return `.path-node[data-di="${el.dataset.di}"][data-li="${el.dataset.li}"]`;
  return el.id ? `#${CSS.escape(el.id)}` : null;
}
function restoreHomeFocus(root, key) {
  if (!key || (document.activeElement && document.activeElement !== document.body)) return;
  const target = root.querySelector(key);
  target?.focus({ preventScroll: true });
}

// The welcome is minimal and fills the screen: pick a theme, pick where your cards live, then
// straight into the first lesson. No feature tour, nothing points at the UI, and no part of the
// home page shows behind it.
const TOUR_STEPS = [
  { id: "theme", title: "Choose how Delightful looks", detail: "Light or dark? You can change this later in Settings or with the sun and moon button.", targets: [] },
  { id: "anki", title: "Where should your cards go?", detail: "Connect AnkiWeb to review your cards anywhere, or keep them in the app.", targets: [] },
];

// The onboarding theme step: two large tactile preview cards, each a small original rendering
// of the app in that theme (window, prose lines, Continue pill and Kubo). Choosing applies the
// theme instantly through the same preference the Settings dropdown and the header toggle use.
function tourThemePickHtml() {
  const current = window.DLTheme?.resolved() === "light" ? "light" : "dark";
  const card = (value, name, icon) => {
    const on = value === current;
    // The green fill is the shared collectible green in both themes, with black label ink.
    const preview = value === "light"
      ? { bg: "#ffffff", line: "#e5e7eb", accent: "#1289e7", go: "#4bc957", goInk: "#000000" }
      : { bg: "#11161f", line: "#263244", accent: "#1289e7", go: "#4bc957", goInk: "#000000" };
    return `<button type="button" role="radio" class="theme-pick-card" data-pick-theme="${value}"
        aria-checked="${on}" tabindex="${on ? 0 : -1}">
        <span class="tp-window" aria-hidden="true" style="--tp-bg:${preview.bg}; --tp-line:${preview.line}; --tp-accent:${preview.accent}; --tp-go:${preview.go}; --tp-go-ink:${preview.goInk}">
          <span class="tp-bar"><i class="tp-dot"></i><i class="tp-dot"></i><i class="tp-pill"></i></span>
          <span class="tp-line"></span><span class="tp-line short"></span>
          <span class="tp-row">${mascotHtml("happy", 30)}<span class="tp-continue">Continue</span></span>
        </span>
        <span class="theme-pick-name">${icon}${name}</span>
      </button>`;
  };
  return `<div class="theme-pick" role="radiogroup" aria-label="Light or Dark">
      ${card("light", "Light", sizedIcon("sun3d", 18))}
      ${card("dark", "Dark", sizedIcon("moon3d", 18))}
    </div>`;
}

function bindTourThemePick(dialog) {
  const cards = [...dialog.querySelectorAll("[data-pick-theme]")];
  const apply = (value, focus) => {
    setThemePreference(value);
    playSound("tap");
    cards.forEach((c) => {
      const on = c.dataset.pickTheme === value;
      c.setAttribute("aria-checked", String(on));
      c.tabIndex = on ? 0 : -1;
    });
    if (focus) cards.find((c) => c.dataset.pickTheme === value)?.focus({ preventScroll: true });
  };
  cards.forEach((card, i) => {
    card.onclick = () => apply(card.dataset.pickTheme, false);
    card.onkeydown = (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      apply(cards[(i + step + cards.length) % cards.length].dataset.pickTheme, true);
    };
  });
}

// The full-screen welcome: live's own sheet container (fixed, viewport-sized, --bg) with a
// centred reading column, so the app behind it never shows. Each step is one plain choice.
function showWelcomeTour() {
  const dialog = document.createElement("dialog");
  dialog.className = "studio-dialog menu-screen welcome-dialog";
  dialog.setAttribute("aria-labelledby", "welcome-title");
  document.body.append(dialog);
  const done = () => { setOnboardingStage("done"); dialog.close(); };
  dialog.oncancel = (event) => { event.preventDefault(); done(); };
  let index = TOUR_STEPS.findIndex(({ id }) => id === onboardingStage());
  if (index < 0) index = 0;
  const draw = () => {
    const step = TOUR_STEPS[index];
    setOnboardingStage(step.id);
    const isAnki = step.id === "anki";
    const canConnect = canUseAnkiCompanion();
    // Offline (no companion available) "Keep cards in the app" is the only choice, so it takes
    // the primary green; with AnkiWeb available Connect is primary and Keep stays secondary.
    const keepClass = canConnect ? "secondary" : "go";
    dialog.innerHTML = `
      <div class="welcome-body">
        <div class="welcome-hero" aria-hidden="true">${mascotHtml("happy", 96)}</div>
        <h2 id="welcome-title" tabindex="-1">${step.title}</h2>
        <p class="welcome-sub">${step.detail}</p>
        ${step.id === "theme" ? tourThemePickHtml() : ""}
        <div class="welcome-actions">
          ${!isAnki ? '<button type="button" class="btn-tactile go pill" data-tour-next>Continue</button>' : ""}
          ${isAnki && canConnect ? '<button type="button" class="btn-tactile go pill" data-tour-connect>Connect AnkiWeb</button>' : ""}
          ${isAnki ? `<button type="button" class="btn-tactile ${keepClass} pill" data-tour-skip>Keep cards in the app</button>` : ""}
        </div>
        <p class="modal-msg" data-tour-status role="status" hidden></p>
      </div>`;
    const next = dialog.querySelector("[data-tour-next]");
    if (next) next.onclick = () => { playSound("tap"); index += 1; draw(); };
    if (step.id === "theme") bindTourThemePick(dialog);
    const connect = dialog.querySelector("[data-tour-connect]");
    if (connect) connect.onclick = () => { playSound("tap"); done(); openSettingsModal("anki"); };
    const skip = dialog.querySelector("[data-tour-skip]");
    if (skip) skip.onclick = () => {
      if (!isAnki) return done();
      guarded(skip, async () => {
        try {
          if (cloudCourse()) {
            prefSet(userScope() + "_anki_companion", "off");
            adoptAnkiStatus(null);
          } else {
            adoptLocalState(await request("/api/anki/pause", {}));
          }
          if (dialog.open) done();
        } catch (error) {
          const status = dialog.querySelector("[data-tour-status]");
          status.textContent = error.message;
          status.hidden = false;
        }
      });
    };
    dialog.querySelector("#welcome-title").focus();
  };
  dialog.onclose = () => {
    dialog.remove();
    // Straight into the first lesson: the welcome ends where the learning starts.
    const first = firstWelcomeLesson();
    if (first) openLesson(first.di, first.li);
    else document.getElementById("btn-sidebar-start")?.focus({ preventScroll: true });
    revealCurrentPathLesson();
  };
  dialog.showModal();
  draw();
}

function onboardingStage() {
  const scope = userScope();
  const saved = state.onboarding?.scope === scope ? state.onboarding.stage : prefGet(scope + "_onboarding");
  if (saved) return saved;
  if (state.sbUser?.user_metadata?.onboarding_version === 1) return "anki";
  // A signed-in learner who already onboarded keeps "done". A brand-new local learner starts
  // at the theme step, so the welcome works on the local path too.
  return state.sbUser ? "done" : "theme";
}

function setOnboardingStage(stage) {
  const scope = userScope();
  state.onboarding = { scope, stage };
  prefSet(scope + "_onboarding", stage);
}

// The first lesson the welcome drops the learner into: the path's next lesson, or the first
// lesson of the course when everything is already done.
function firstWelcomeLesson() {
  const districts = state.data?.districts || [];
  for (let di = 0; di < districts.length; di++) {
    const lessons = districts[di].lessons || [];
    for (let li = 0; li < lessons.length; li++) {
      const lesson = lessons[li];
      const done = lesson.step_ids.filter(isStepDone).length;
      if (done < lesson.step_ids.length) return { di, li };
    }
  }
  return districts.length && districts[0].lessons?.length ? { di: 0, li: 0 } : null;
}

function showOnboardingTour() {
  const hub = state.view === "courses";
  if ((!hub && state.view !== "map") || state.modalOpen || document.querySelector(".course-tour[open], .welcome-dialog[open]")) return;
  const start = TOUR_STEPS.findIndex(({ id }) => id === onboardingStage());
  if (start < 0 || (hub && (start !== 0 || state.tourHubScope === userScope()))) return;
  if (!hub) return showWelcomeTour();
  // A learner without a course still gets the one hub note: pick a course to start. It is not a
  // feature tour; everything it points at works.
  const hubTargets = ["[data-course]", "#join-course input"];
  const steps = hub
    ? [{ id: "hub", title: "Choose your first course", detail: "Open a course or enter an invite code to get started.", targets: hubTargets }]
    : TOUR_STEPS;
  const shownTarget = (targets) => targets.map((selector) => document.querySelector(selector))
    .find((element) => element?.getClientRects().length);
  const dialog = document.createElement("dialog");
  dialog.className = "course-tour";
  dialog.setAttribute("aria-labelledby", "course-tour-title");
  document.body.append(dialog);
  window.scrollTo({ top: 0, behavior: "instant" });
  let index = start;
  let position = () => {};
  const done = () => {
    setOnboardingStage("done");
    dialog.close();
  };
  dialog.oncancel = (event) => { event.preventDefault(); done(); };
  const resize = () => position();
  window.addEventListener("resize", resize);
  dialog.onclose = () => {
    window.removeEventListener("resize", resize);
    dialog.remove();
    if (hub) shownTarget(hubTargets)?.focus({ preventScroll: true });
    else {
      // Straight into the first lesson: the welcome ends where the learning starts.
      const first = firstWelcomeLesson();
      if (first) openLesson(first.di, first.li);
      else document.getElementById("btn-sidebar-start")?.focus({ preventScroll: true });
    }
    revealCurrentPathLesson();
    // The consent banner (if consent is still pending) surfaces only now that the tour is gone.
    renderConsentBanner();
  };

  const draw = () => {
    const step = steps[index];
    const isEnd = !hub && index === steps.length - 1;
    const canConnect = isEnd && canUseAnkiCompanion();
    dialog.innerHTML = `
      <button type="button" class="tour-spotlight" aria-label="Show the next tour step" hidden></button>
      <section class="tour-card">
        <div class="tour-card-icon" aria-hidden="true">${mascotHtml("happy", 56)}</div>
        ${hub ? "" : `<p class="tour-count">Step ${index + 1} of ${steps.length}</p>`}
        <h2 id="course-tour-title" tabindex="-1">${step.title}</h2>
        <p>${step.detail}</p>
        ${step.id === "theme" ? tourThemePickHtml() : ""}
        <div class="tour-actions">
          ${index > 0 ? '<button type="button" class="btn-ghost" data-tour-back>Back</button>' : ""}
          ${!isEnd ? `<button type="button" class="btn-tactile go pill" data-tour-next>${hub ? "Choose a course" : "Next"}</button>` : ""}
          ${canConnect ? '<button type="button" class="btn-tactile go pill" data-tour-connect>Connect AnkiWeb</button>' : ""}
          ${isEnd ? '<button type="button" class="btn-tactile go pill" data-tour-skip>Keep cards in the app</button>'
            : '<button type="button" class="btn-ghost" data-tour-skip>Skip</button>'}
        </div>
        <p class="modal-msg" data-tour-status role="status" hidden></p>
      </section>`;
    const hotspot = dialog.querySelector(".tour-spotlight");
    position = () => {
      const target = shownTarget(step.targets);
      hotspot.hidden = !target;
      if (!target) return;
      const box = target.getBoundingClientRect();
      const x = Math.max(0, box.left - 8), y = Math.max(0, box.top - 8);
      Object.assign(hotspot.style, {
        left: `${x}px`, top: `${y}px`,
        width: `${Math.min(innerWidth - x, box.right + 8 - x)}px`,
        height: `${Math.min(innerHeight - y, box.bottom + 8 - y)}px`,
      });
    };
    const move = (delta) => {
      if (hub) {
        state.tourHubScope = userScope();
        dialog.close();
        return;
      }
      index += delta;
      setOnboardingStage(TOUR_STEPS[index].id);
      draw();
    };
    hotspot.onclick = () => move(1);
    const next = dialog.querySelector("[data-tour-next]");
    if (next) next.onclick = () => move(1);
    const back = dialog.querySelector("[data-tour-back]");
    if (back) back.onclick = () => move(-1);
    if (step.id === "theme") bindTourThemePick(dialog);
    const connect = dialog.querySelector("[data-tour-connect]");
    if (connect) connect.onclick = () => { done(); openSettingsModal("anki"); };
    const skip = dialog.querySelector("[data-tour-skip]");
    skip.onclick = () => {
      if (!isEnd) return done();
      guarded(skip, async () => {
        try {
          if (cloudCourse()) {
            prefSet(userScope() + "_anki_companion", "off");
            adoptAnkiStatus(null);
          } else {
            adoptLocalState(await request("/api/anki/pause", {}));
          }
          if (dialog.open) done();
        } catch (error) {
          const status = dialog.querySelector("[data-tour-status]");
          status.textContent = error.message;
          status.hidden = false;
        }
      });
    };
    position();
    dialog.querySelector("#course-tour-title").focus();
  };
  dialog.showModal();
  draw();
}

// Banner Kubo per unit: [mood, colour, silhouette shape]. Colours avoid the unit's own banner colour
// and both neighbours' banner colours, so no two adjacent banners share a hue and Kubo never melts
// into his own street. Silhouettes rotate so each chapter reads as a different moment of the mascot.
let homeScrolledOnce = false;

function revealCurrentPathLesson() {
  if (homeScrolledOnce || state.view !== "map" || onboardingStage() !== "done") return;
  const row = document.querySelector(".path-node-row.is-current");
  const rect = row?.getBoundingClientRect();
  if (!rect?.height) return; // A narrow-window screen can keep the entire path hidden until resize.
  homeScrolledOnce = true;
  if (window.scrollY !== 0) return; // Keep a restored or deliberately chosen position.

  const top = (document.getElementById("topbar")?.getBoundingClientRect().bottom || 0) + 18;
  const bottom = window.innerHeight - 24;
  if (rect.top >= top && rect.bottom <= bottom) return;
  const banner = row.closest(".district-section")?.querySelector(".unit-banner")?.getBoundingClientRect();
  const anchor = banner && rect.bottom - banner.top <= bottom - top
    ? banner.top - top : rect.top - Math.max(top, window.innerHeight * .34);
  window.scrollTo({ top: Math.max(0, anchor), behavior: "instant" });
}

window.addEventListener("resize", () => {
  revealCurrentPathLesson();
  aimPathKubo();
  if (state.view === "map" && state.data) celebrateUnitUnlock();
});

// Kubo beside the current lesson tile looks at it: a silent hint to start. The gaze is measured
// from the live layout, so it re-aims after the tile changes or the window resizes. The measured
// pose is baked in as attributes (reduced motion keeps exactly this) and published as CSS
// variables, which the life animation in style.css builds on: the glance back to the learner
// and the tiny hop toward the tile always follow the real direction of the tile, never mirrored.
function aimPathKubo() {
  const row = document.querySelector(".path-node-row.is-current");
  const side = row?.querySelector(".node-kubo-side");
  const kuboSvg = side?.querySelector(".kubo-svg");
  const puck = row?.querySelector(".node-puck");
  if (!side || !kuboSvg || !puck) return;
  const k = kuboSvg.getBoundingClientRect();
  const p = puck.getBoundingClientRect();
  const dx = (p.left + p.width / 2) - (k.left + k.width / 2);
  // The Kubo sits a small hop from his tile, so a short divisor saturates the look quickly.
  const gaze = Math.max(-1, Math.min(1, dx / 70));
  side.style.setProperty("--gaze", gaze.toFixed(3));
  side.style.setProperty("--tile-side", dx >= 0 ? "1" : "-1");
  // Same formula mascotHtml bakes in: pupils to the edge of the whites, a head tilt and a
  // small body lean. The shape's vertical face offset rides along in data-face-y.
  row.querySelectorAll(".node-kubo-side .kubo-pupils")
    .forEach((g) => g.setAttribute("transform", `translate(${(gaze * 2.4).toFixed(2)} 0)`));
  row.querySelectorAll(".node-kubo-side .kubo-face-group").forEach((g) => {
    g.setAttribute("transform", `translate(${(gaze * 2.2).toFixed(2)} ${g.dataset.faceY || 0}) rotate(${(gaze * 7).toFixed(1)} 32 30)`);
    side.style.setProperty("--face-y", `${Number(g.dataset.faceY) || 0}px`);
  });
  row.querySelectorAll(".node-kubo-side .kubo-body-group")
    .forEach((g) => g.setAttribute("transform", `rotate(${(gaze * 3).toFixed(1)} 32 30)`));
}

function renderMap({ sheen = false } = {}) {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host").innerHTML = "";
  const root = document.getElementById("app-root");
  const focusKey = homeFocusKey(root);
  const g = state.data.gamification;
  const next = findNextLesson();
  const allLessons = state.data.districts.flatMap(lessonsForDistrict);
  const totalLessons = allLessons.length;
  const doneLessons = allLessons.filter(lessonDone).length;
  const totalLabs = state.data.districts.reduce((acc, d) => acc + d.steps.filter((s) => LAB_KINDS.has(s.kind)).length, 0);
  const squad = activeSquadList();
  const meta = state.data.course_meta || {};
  const title = state.course?.title || meta.title || "Reinforcement Learning & PPO";
  const offsets = [0, 34, 0, -30, 0, 32, 0, -28, 0, 26];

  const pathHtml = state.data.districts.map((d, di) => {
    const lessons = lessonsForDistrict(d);
    const unitDone = lessons.filter(lessonDone).length;
    const bg = unitColor(d);
    const nodes = lessons.map((s, li) => {
      const completed = s.step_ids.filter(isStepDone).length;
      const done = lessonDone(s);
      const openCode = done && completed < s.step_ids.length;
      const isCurrent = di === next?.di && li === next?.li;
      const cls = isCurrent ? "current" : (done ? "done" : "upcoming locked");
      const hereFriends = squad.filter((f) => s.step_ids.includes(f.current_step_id));
      const friendPinsHtml = hereFriends.length
        ? `<div class="friend-pins">${hereFriends.map((f) =>
            `<span class="friend-pin" title="${esc(f.display_name)}, ${numberFormat.format(f.xp)} XP">${mascotHtml("idle", 18, f.mascot_color, false, "", f.mascot_accessory || "none", f.mascot_shape || "cube")}<span>${esc(f.display_name)}</span></span>`
          ).join("")}</div>`
        : "";
      const shift = offsets[(li + 1) % offsets.length] - offsets[li % offsets.length];

      // One named button spans the puck and the title, so pointer, keyboard and screen readers share one target.
      return `
        <div class="path-node-row ${isCurrent ? "is-current" : ""}">
          <button type="button" class="path-node ${cls}" ${isCurrent ? 'aria-current="step"' : ""} data-di="${di}" data-li="${li}" ${done || isCurrent ? "" : "disabled"}>
            <span class="node-slot" style="--offset:${offsets[li % offsets.length]}px;">
              <span class="node-wrap">
                ${li < lessons.length - 1 ? `<svg class="node-connector" width="120" height="114" viewBox="0 0 120 114" aria-hidden="true">
                  <path d="M 60 0 C 60 74 ${60 + shift} 40 ${60 + shift} 114"/>
                </svg>` : ""}
                ${isCurrent ? `<span class="node-kubo-side" aria-hidden="true"><span>${mascotHtml("happy", 46, null, false, "", null, null, null, 0.7)}</span></span>` : ""}
                ${isCurrent ? `<span class="node-halo" aria-hidden="true"></span>` : ""}
                <span class="node-puck ${cls} kind-${esc(s.kind || "concept")}">${lessonPuckSvg(s.kind, done || isCurrent ? cls : "locked")}</span>
                ${isCurrent ? `<span class="node-sparkles" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>` : ""}
              </span>
            </span>
            <span class="node-label-col">
              <span class="node-label ${cls.includes("upcoming") ? "muted" : ""}">
                <span class="node-label-title">${mdToHtml(s.title, true)}</span>
                <span class="node-label-kind">${esc(LESSON_KIND_LABELS[s.kind] || "Lesson")}${Number(s.est_minutes) > 0 ? `, ${esc(s.est_minutes)} min` : ""}</span>
                ${openCode ? `<span class="node-status code-open">${sizedIcon("code", 12, 2.6)} Code exercise open</span>`
                  : done ? `<span class="node-status done">${sizedIcon("check", 12, 3)} Done</span>`
                  : isCurrent ? `<span class="node-status next">${completed ? `${completed} of ${s.step_ids.length} steps done` : "You are here"}</span>`
                  : '<span class="node-status locked-status">Locked</span>'}
              </span>
            </span>
          </button>
          ${friendPinsHtml}
        </div>`;
    }).join("");

    return `
      <section class="district-section" id="unit-${di}" aria-labelledby="unit-title-${di}">
        <div class="unit-banner" style="--unit-bg:${bg};">
          <div class="unit-banner-text">
            <h2 class="unit-title" id="unit-title-${di}"><span class="unit-kicker">Unit ${di + 1}</span> ${esc(d.chapter)}</h2>
          </div>
          <span class="unit-banner-relief" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="unit-progress-pill" aria-label="${unitDone} of ${lessons.length} lessons done">${unitDone} / ${lessons.length}</span>
        </div>
        <div class="nodes-track">${nodes}</div>
      </section>`;
  }).join("");

  const me = leaderboardMe();
  const board = sortLeaderboard([...squad, me], "week");
  const myRank = Math.max(1, board.findIndex((m) => m.is_me) + 1);
  const podium = board.slice(0, 3);
  if (!podium.some((m) => m.is_me)) podium.push(me);
  // No fake standing: with no friends there is nobody to rank against, so offer to add one instead.
  const friendsHtml = squad.length
    ? `<section class="squad-card" aria-labelledby="squad-title">
        <div class="rail-head">
          <h2 id="squad-title">Friends this week</h2>
          <button id="btn-manage-squad" class="rail-link" data-open-squad aria-label="See all, open the Friends League">See all</button>
        </div>
        <ol class="rail-board">${podium.map((m) => {
          const rank = board.indexOf(m) + 1;
          return `<li class="squad-row ${m.is_me ? "is-me" : ""}">
            <span class="lb-rank small ${rank <= 3 ? ["gold", "silver", "bronze"][rank - 1] : ""}"><span class="sr-only">Rank ${rank}</span><span aria-hidden="true">${rank}</span></span>
            ${mascotHtml("idle", 26, m.mascot_color, false, "", m.mascot_accessory || "none", m.mascot_shape || "cube", m.mascot_effect || "none")}
            <div class="squad-info">
              <div class="squad-name">${esc(m.is_me ? "You" : m.display_name)}</div>
              <div class="squad-meta">${esc(stepNameById(m.current_step_id))}</div>
            </div>
            <span class="squad-xp">${numberFormat.format(Number(m.weekly_xp) || 0)} XP</span>
          </li>`;
        }).join("")}</ol>
      </section>`
    : `<button type="button" class="rail-entry" id="rail-add-friend" data-add-friend aria-haspopup="dialog">
        <span class="today-icon friends friend-add-art" aria-hidden="true">${ICONS.users}<i></i></span>
        <span class="today-text"><strong>Add a friend</strong><span class="today-sub">Send an invite link</span></span>
        ${ICONS.chevronRight}
      </button>`;
  const unitCount = state.data.districts.length;
  const unlockedCards = Number(state.data.srs?.unlocked_count) || 0;

  renderPreserving(root, `
    <div class="path-layout ${accentNearDoneGold() ? "cur-neutral" : ""}">
      <aside class="path-sidebar" aria-label="Your next lesson and course progress">
        ${continueCardHtml(next, sheen)}
        <div class="path-quick-actions">
          ${squad.length
            ? `<button type="button" class="stat-pill" id="quick-squad" data-open-squad>${ICONS.trophy} League <span class="tabular">#${myRank}</span></button>`
            : `<button type="button" class="stat-pill" id="quick-squad" data-add-friend aria-haspopup="dialog"><span class="friend-add-art" aria-hidden="true">${ICONS.users}<i></i></span> Add a friend</button>`}
        </div>
        <div class="sidebar-panel course-card">
          <section class="sidebar-section">
            <h1 class="course-title"><button type="button" id="course-card-switch" class="course-switch-title" aria-haspopup="page" title="Switch course" aria-label="Switch course, currently ${esc(title)}"><span class="course-switch-name">${esc(title)}</span>${ICONS.chevronDown}</button></h1>
            <div class="rank-header">
              <span class="rank-name">${esc(g.level)}</span>
              <span class="rank-xp">${g.xp >= g.next_threshold && !nextUnlock() ? `${numberFormat.format(g.xp)} XP, top rank` : `${numberFormat.format(g.xp)} / ${numberFormat.format(g.next_threshold)} XP`}</span>
            </div>
            <div class="xp-bar-track"><div class="xp-bar-fill" style="--progress: ${(g.pct / 100).toFixed(4)}"></div></div>
            <p class="course-progress-line tabular">${doneLessons} of ${totalLessons} lessons done, ${numberFormat.format(unlockedCards)} ${unlockedCards === 1 ? "card" : "cards"} unlocked</p>
            ${nextUnlockHtml()}
            <div class="course-links" aria-label="Browse the course">
              <button type="button" class="course-link" id="pill-units" aria-haspopup="dialog">${ICONS.book} ${unitCount} units</button>
              ${totalLabs ? `<button type="button" class="course-link" id="pill-labs" aria-haspopup="dialog">${ICONS.sliders} ${totalLabs} labs</button>` : ""}
              <button type="button" class="course-link" id="pill-cards">${ICONS.cards} ${numberFormat.format(state.data.srs.total_cards)} cards</button>
              <button type="button" class="course-link" id="quick-achievements" aria-haspopup="dialog">${ICONS.star} ${ACHIEVEMENT_BADGES.reduce((total, badge) => total + badgeRank(badge) + 1, 0)} of ${ACHIEVEMENT_BADGES.length * 3} badges</button>
            </div>
          </section>
        </div>
      </aside>

      <div class="path-column">${pathHtml}</div>

      <aside class="path-right-rail" aria-label="Today">
        ${todayRailHtml(g)}
        ${friendsHtml}
      </aside>
    </div>`, ".sidebar-panel .xp-bar-fill");

  renderMath(root);
  root.querySelectorAll("[data-di]").forEach((el) => {
    el.onclick = () => openLesson(Number(el.dataset.di), Number(el.dataset.li), el.dataset.stepId);
  });
  document.getElementById("pill-units").onclick = (event) => openCourseDirectory("units", event.currentTarget);
  document.getElementById("course-card-switch").onclick = () => { playSound("tap"); showCourses(); };
  const labs = document.getElementById("pill-labs");
  if (labs) labs.onclick = (event) => openCourseDirectory("labs", event.currentTarget);
  document.getElementById("pill-cards").onclick = () => { playSound("tap"); startDrillSession(); };
  document.getElementById("btn-sidebar-start").onclick = () => openLesson(next?.di ?? 0, next?.li ?? 0);
  document.getElementById("btn-rank-reward").onclick = () => showShopPage();
  // The rail previews the league and opens it; "Add a friend" opens the Add a friend dialog.
  root.querySelectorAll("[data-open-squad]").forEach((button) => {
    button.onclick = () => showSocialView("league");
  });
  root.querySelectorAll("[data-add-friend]").forEach((button) => {
    button.onclick = () => { playSound("tap"); openAddFriendModal(button); };
  });
  syncBoostTicker();
  document.getElementById("quick-achievements").onclick = (event) => openAchievementsModal(event.currentTarget);
  restoreHomeFocus(root, focusKey);

  requestAnimationFrame(revealCurrentPathLesson);
  aimPathKubo();
  // A unit unlocked on another device or before a reload still gets its celebration, once.
  if (!unitUnlockPlaying && pendingUnitUnlock()) requestAnimationFrame(() => setTimeout(celebrateUnitUnlock, 200));
  if (onboardingStage() !== "done") requestAnimationFrame(showOnboardingTour);
}

// Theme-Aware Interactive Visualizers
function vizIdSelector(id) {
  return "#" + id + ', [data-viz-id="' + id + '"]';
}

function setRangeFill(el) {
  const pct = ((Number(el.value) - Number(el.min)) / (Number(el.max) - Number(el.min))) * 100;
  el.style.setProperty("--fill", `${pct.toFixed(1)}%`);
}

function mountAgentLoop(container) {
  const phases = ["Observe sₜ", "Pick <span>action aₜ</span>", "World reacts", "Get <span>reward rₜ</span>", "Learn &amp; repeat"];
  const scenarios = {
    "Board Game": [
      "The agent sees its position, cash, and the properties it can buy.",
      "The policy chooses to buy the property where the player landed.",
      "The board registers the new owner and deducts the price from the player's cash.",
      "The environment reports the new ownership and a reward under the game's scoring rule.",
      "The agent uses the outcome to improve how it chooses between buying and saving.",
    ],
    "Robot Grid": [
      "The robot sees its grid position, a wall, and the goal.",
      "The policy chooses to move one square east.",
      "The grid checks the move and updates the robot's position.",
      "The robot receives its new position and a reward for reaching the goal.",
      "The agent uses that experience to favor moves that help it reach future goals.",
    ],
  };
  // The phase progress sits directly under the phase buttons: five glossy tracks, one per button.
  container.innerHTML = `<div class="viz-stage discovery-viz agent-loop">
    <div class="viz-actions" role="group" aria-label="Scenario">
      ${Object.keys(scenarios).map((name) => `<button type="button" class="btn-ghost pill" data-scenario="${name}">${name}</button>`).join("")}
    </div>
    <svg class="loop-diagram" viewBox="0 0 520 200" role="img" aria-label="The agent sends an action to the environment, which returns the next state and reward.">
      <path class="loop-arc" data-action d="M143 81 C200 23 320 23 377 81"/>
      <path class="loop-arc" data-outcome d="M377 119 C320 177 200 177 143 119"/>
      <path class="loop-arrow" data-action-head d="m367 78 10 3-3-10"/>
      <path class="loop-arrow" data-outcome-head d="m153 122-10-3 3 10"/>
      <text x="260" y="24">Action aₜ</text>
      <text x="260" y="181">Next state sₜ₊₁ &amp; reward rₜ</text>
      <rect class="loop-node" data-agent x="8" y="43" width="135" height="114" rx="14"/>
      <rect class="loop-node" data-world x="377" y="43" width="135" height="114" rx="14"/>
      <text x="75.5" y="67">Agent</text>
      <text x="444.5" y="67">Environment</text>
      <foreignObject x="14" y="69" width="123" height="80"><div class="loop-actor-art" data-loop-actor aria-hidden="true"></div></foreignObject>
      <foreignObject x="382" y="73" width="125" height="74"><div class="loop-world-art" data-board-art>${window.Illustrations.boardTrackSvg()}</div><div class="loop-world-art" data-robot-art hidden>${window.Illustrations.robotGridSvg()}</div></foreignObject>
    </svg>
    <ol class="loop-phases">${phases.map((phase, i) => `<li><button type="button" class="loop-phase-btn" aria-pressed="false">${i + 1}. ${phase}</button></li>`).join("")}</ol>
    <div class="loop-progress" data-loop-progress aria-hidden="true">
      <span class="loop-progress-segments">${phases.map(() => '<span class="loop-progress-track"><span></span></span>').join("")}</span>
    </div>
    <p class="viz-insight" role="status" aria-live="polite"></p>
    <div class="viz-actions">
      <button type="button" class="btn-tactile go pill" data-next>Next step</button>
      <button type="button" class="btn-ghost pill" data-reset>Reset</button>
    </div>
  </div>`;
  const find = (selector) => selector.startsWith("#")
    ? container.querySelector(vizIdSelector(selector.slice(1))) : container.querySelector(selector);
  const scenarioButtons = [...container.querySelectorAll("[data-scenario]")];
  const phaseButtons = [...container.querySelectorAll(".loop-phase-btn")];
  const insight = find(".viz-insight");
  const segments = [...container.querySelectorAll(".loop-progress-track > span")];
  let scenario = "Board Game", phase = 0, movement = null, nod = null, standing = null;
  const hop = (piece, height) => piece?.animate?.([
    { transform: "translateY(0) scale(1)" },
    { transform: "translateY(2px) scale(1.12, .86)", offset: .14 },
    { transform: `translateY(-${height}px) scale(.94, 1.08)`, offset: .5 },
    { transform: "translateY(0) scale(1.1, .9)", offset: .82 },
    { transform: "translateY(0) scale(1)" },
  ], { duration: 440, easing: "cubic-bezier(.33, 0, .25, 1)" });
  function draw() {
    scenarioButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.scenario === scenario)));
    phaseButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === phase)));
    // Five tracks fill left to right: one per phase button, full once that phase is behind the learner.
    segments.forEach((segment, i) => { segment.style.transform = `scaleX(${i < phase ? 1 : 0})`; });
    const board = find("[data-board-art]");
    const robot = find("[data-robot-art]");
    const actor = find("[data-loop-actor]");
    board.hidden = scenario !== "Board Game";
    robot.hidden = !board.hidden;
    board.style.setProperty("--pawn-x", `${phase < 2 ? 22 : 86}px`);
    robot.style.setProperty("--robot-x", `${phase < 2 ? 63 : 87}px`);
    const spot = `${scenario}:${phase < 2 ? 0 : 1}`;
    const moving = standing !== null && standing !== spot && !prefersReducedMotion();
    if (moving) hop((board.hidden ? robot : board).querySelector(".pawn-hop"), board.hidden ? 9 : 16);
    if (phase === 2 && !board.hidden && !prefersReducedMotion()) board.querySelector(".board-die")?.animate?.([
      { transform: "translateY(0) rotate(0deg)" },
      { transform: "translateY(-10px) rotate(200deg) scale(1.08)", offset: .45 },
      { transform: "translateY(0) rotate(352deg) scale(.96, 1.04)", offset: .8 },
      { transform: "translateY(0) rotate(360deg)" },
    ], { duration: 560, easing: "cubic-bezier(.33, 0, .25, 1)" });
    standing = spot;
    const mood = phase === 3 ? "happy" : "idle";
    if (actor.dataset.mood !== mood) {
      actor.innerHTML = mascotHtml(mood, 72);
      actor.dataset.mood = mood;
      if (mood === "happy") kuboJump(actor.firstElementChild);
    }
    insight.textContent = scenarios[scenario][phase];
    find("[data-agent]").classList.toggle("is-active", [0, 1, 4].includes(phase));
    find("[data-world]").classList.toggle("is-active", [2, 3].includes(phase));
    const action = find("[data-action]"), outcome = find("[data-outcome]");
    action.classList.toggle("is-active", phase === 1);
    outcome.classList.toggle("is-active", phase === 3);
    find("[data-action-head]").classList.toggle("is-active", phase === 1);
    find("[data-outcome-head]").classList.toggle("is-active", phase === 3);
    // The arc lights up instantly via .is-active; one short transform pop on the arrow head
    // marks the direction, and the pawn, die or Kubo above carries the meaning.
    movement?.cancel();
    nod?.cancel();
    if ((phase !== 1 && phase !== 3) || prefersReducedMotion()) return;
    movement = find(phase === 1 ? "[data-action-head]" : "[data-outcome-head]").animate?.([
      { transform: "scale(1)" },
      { transform: "scale(1.5)", offset: .35 },
      { transform: "scale(1)" },
    ], { duration: 240, easing: "cubic-bezier(.23, 1, .32, 1)" });
    if (phase === 1) nod = actor.firstElementChild?.animate?.([
      { transform: "translateY(0) rotate(0deg)" },
      { transform: "translateY(-4px) rotate(-4deg)", offset: .4 },
      { transform: "translateY(0) rotate(0deg)" },
    ], { duration: 260, easing: "cubic-bezier(.23, 1, .32, 1)" });
  }
  const next = () => { phase = (phase + 1) % phases.length; draw(); };
  phaseButtons.forEach((button, i) => {
    button.onclick = () => { phase = i; draw(); };
  });
  find("[data-next]").onclick = () => next();
  find("[data-reset]").onclick = () => { phase = 0; draw(); };
  scenarioButtons.forEach((button) => {
    button.onclick = () => {
      scenario = button.dataset.scenario;
      phase = 0;
      draw();
    };
  });
  draw();
}

// Settle bump on the running total, once the last coin of a winning pull lands.
function bumpBanditTotal(total, track = (animation) => animation) {
  if (prefersReducedMotion() || !total.animate) return;
  total.getAnimations?.().forEach((bump) => bump.cancel());
  track(total.animate([
    { transform: "translateY(0) scale(1)" },
    { transform: "translateY(-3px) scale(1.2)", offset: .35 },
    { transform: "translateY(0) scale(1)" },
  ], { duration: 320, easing: "cubic-bezier(.23, 1, .32, 1)" }));
}

function animateBanditReward(stage, choice, total, reward, { track = (animation) => animation } = {}) {
  if (prefersReducedMotion()) return;
  const frame = stage.getBoundingClientRect();
  const from = choice.querySelector(".restaurant-art").getBoundingClientRect();
  const to = total.getBoundingClientRect();
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - from.top;
  const flights = reward ? 3 : 1;
  for (let i = 0; i < flights; i++) {
    const particle = document.createElement("span");
    particle.className = reward ? "bandit-coin" : "bandit-puff";
    particle.setAttribute("aria-hidden", "true");
    particle.style.left = `${from.left + from.width / 2 - frame.left}px`;
    particle.style.top = `${from.top - frame.top}px`;
    if (reward) particle.innerHTML = window.Illustrations.rewardCoinSvg();
    stage.append(particle);
    const animation = particle.animate(Array.from({ length: 15 }, (_, n) => {
      const t = n / 14;
      const arc = t * (1 - t);
      return reward
        ? { transform: `translate3d(${dx * t + (i - 1) * 105 * arc}px, ${dy * t - (220 + i * 38) * arc}px, 0) rotate(${(i - 1) * 100 * t}deg) scale(${1 - .6 * t})`, opacity: Math.min(1, (1 - t) * 7) }
        : { transform: `translateY(${-25 * t}px) scale(${.4 + 1.4 * t})`, opacity: .55 * (1 - t) };
    }), { duration: reward ? 640 : 380, delay: i * 55 });
    track(animation);
    animation.oncancel = () => particle.remove();
    animation.onfinish = () => {
      particle.remove();
      if (reward && i === 2) bumpBanditTotal(total, track);
    };
  }
}

function bindDinerDrag(token, choices, pull, track = (animation) => animation) {
  let drag = null;
  let suppressClick = false;
  let returning = null;
  const choiceAt = (event) => document.elementFromPoint(event.clientX, event.clientY)?.closest(".bandit-arm");
  token.onpointerdown = (event) => {
    if (drag || event.button !== 0) return;
    // Grabbing the token mid-return hands it straight to the pointer: no tug-of-war with the spring.
    returning?.cancel();
    returning = null;
    token.setPointerCapture(event.pointerId);
    token.classList.remove("is-beckoning");
    const box = token.getBoundingClientRect?.();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, at: [0, 0],
      home: box ? [box.left + box.width / 2, box.top + box.height / 2] : null };
    suppressClick = false;
  };
  // Offset from the token's home to the centre of a storefront's illustration.
  const centreOf = (choice) => {
    const box = (choice?.querySelector?.(".restaurant-art") ?? choice)?.getBoundingClientRect?.();
    return box && drag?.home ? [box.left + box.width / 2 - drag.home[0], box.top + box.height / 2 - drag.home[1]] : null;
  };
  token.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    token.classList.add("is-dragging");
    const target = choiceAt(event);
    const magnet = centreOf(target);
    // Over a storefront the token is pulled a quarter of the way toward it, so the drop feels magnetic.
    drag.at = magnet ? [dx + (magnet[0] - dx) * .25, dy + (magnet[1] - dy) * .25] : [dx, dy];
    token.style.transform = `translate3d(${drag.at[0]}px, ${drag.at[1]}px, 0) scale(1.1) rotate(${Math.max(-8, Math.min(8, dx / 12))}deg)`;
    choices.forEach((choice) => choice.classList.toggle("drop-hover", choice === target));
  };
  const finish = (event) => {
    if (drag?.id !== event.pointerId) return;
    const target = drag.moved && event.type === "pointerup" ? choices.indexOf(choiceAt(event)) : -1;
    const snap = target !== -1 ? centreOf(choices[target]) : null;
    const [atX, atY] = drag.at;
    suppressClick = drag.moved;
    drag = null;
    token.classList.remove("is-dragging");
    token.style.removeProperty("transform");
    if (snap && token.animate && !prefersReducedMotion()) {
      const animation = track(token.animate([
        { transform: `translate3d(${atX}px, ${atY}px, 0) scale(1.1)` },
        { transform: `translate3d(${snap[0]}px, ${snap[1]}px, 0) scale(.88)`, offset: .3 },
        { transform: `translate3d(${snap[0]}px, ${snap[1]}px, 0) scale(.94)`, offset: .42 },
        { transform: "translate3d(0, 0, 0) scale(1)" },
      ], { duration: 640, easing: "cubic-bezier(.23, 1, .32, 1)" }));
      returning = animation;
      const done = () => { if (returning === animation) returning = null; };
      animation.addEventListener("finish", done);
      animation.addEventListener("cancel", done);
    }
    choices.forEach((choice) => choice.classList.remove("drop-hover"));
    if (target !== -1) pull(target);
  };
  token.onpointerup = token.onpointercancel = token.onlostpointercapture = finish;
  token.onclick = (event) => {
    if (!suppressClick || event.detail === 0) choices[0].focus();
    suppressClick = false;
  };
}

function mountExploreExploit(container) {
  const arms = [
    { name: "Neighborhood Café", shortName: "Café", chance: .45, storefront: "cafe" },
    { name: "New Bistro", shortName: "Bistro", chance: .78, storefront: "bistro" },
    { name: "Corner Diner", shortName: "Diner", chance: .30, storefront: "diner" },
  ];
  const bestArm = arms.reduce((best, arm, i) => arm.chance > arms[best].chance ? i : best, 0);
  container.innerHTML = `<div class="viz-stage discovery-viz bandit-playground">
    <p>Each restaurant serves a great meal (+1) with its own hidden probability. Which would you keep visiting?</p>
    <div class="bandit-stage">
    <div class="diner-home">
      <button type="button" class="diner-token is-beckoning" aria-label="Diner token" aria-describedby="diner-hint">${mascotHtml("idle", 46)}</button>
      <span id="diner-hint">Drag onto a restaurant, or tap any storefront</span>
    </div>
    <div class="bandit-choices">
      ${arms.map((arm, i) => `<button type="button" class="bandit-arm" data-arm="${i}">
        ${window.Illustrations.restaurantSvg(arm.storefront)}
        <strong><span class="bandit-name">${arm.name}</span><span class="bandit-short-name" aria-hidden="true">${arm.shortName}</span></strong><span data-sample>No visits yet</span>
        <span class="viz-meter" aria-hidden="true"><span></span><i class="viz-target" style="--at:${arm.chance}"></i></span>
        <span class="bandit-reward" data-reward aria-hidden="true"></span>
      </button>`).join("")}
    </div>
    </div>
    <dl class="viz-stats bandit-stats">
      <div><dt>Pulls</dt><dd data-pulls>0</dd></div>
      <div><dt>Total reward</dt><dd data-total>0</dd></div>
      <div><dt>Estimated best</dt><dd><span data-best>Pending</span><span class="viz-stat-sub" data-best-hint>Keep sampling</span></dd></div>
      <div data-viz-tier="1"><dt>True best</dt><dd data-true>Hidden</dd></div>
      <div data-viz-tier="1"><dt>Optimal picks</dt><dd data-optimal>0%</dd></div>
    </dl>
    <div class="range-group" data-viz-tier="1">
      <label for="bandit-epsilon"><span>Exploration rate ε</span><output id="bandit-epsilon-value" for="bandit-epsilon">15%</output></label>
      <input id="bandit-epsilon" class="slider-range" type="range" min="0" max="100" step="1" value="15">
      <div class="bandit-range-labels"><span>0% Greedy</span><span>100% Random</span></div>
    </div>
    <p class="viz-insight" role="status"></p>
    <div class="viz-actions" data-viz-chip-slot>
      <button type="button" class="btn-ghost pill" data-reveal aria-pressed="false" data-viz-tier="1">Reveal true averages</button>
      <button type="button" class="btn-ghost pill" data-reset>Reset</button>
    </div>
  </div>`;
  const find = (selector) => selector.startsWith("#")
    ? container.querySelector(vizIdSelector(selector.slice(1))) : container.querySelector(selector);
  const choices = [...container.querySelectorAll("[data-arm]")];
  const slider = find("input");
  const reveal = find("[data-reveal]");
  const stage = find(".bandit-playground");
  const total = find("[data-total]");
  let counts, totals, last = null, shown = false;
  // Every transient animation on this stage (coins, recoil, token return), so Reset can stop them all.
  const motion = new Set();
  const track = (animation) => {
    if (!animation) return animation;
    motion.add(animation);
    const forget = () => motion.delete(animation);
    animation.addEventListener?.("finish", forget);
    animation.addEventListener?.("cancel", forget);
    return animation;
  };
  const average = (i) => counts[i] ? totals[i] / counts[i] : 0;
  const leaders = () => {
    const highest = Math.max(...counts.map((count, i) => count ? average(i) : -1));
    return counts.flatMap((count, i) => count && average(i) === highest ? [i] : []);
  };
  function draw() {
    const pulls = counts.reduce((total, count) => total + count);
    const best = leaders();
    choices.forEach((choice, i) => {
      choice.querySelector("[data-sample]").textContent = [
        counts[i] ? `${counts[i]} visit${counts[i] === 1 ? "" : "s"}, ${Math.round(average(i) * 100)}% great meals` : "No visits yet",
        shown ? `${Math.round(arms[i].chance * 100)}% true chance` : "",
      ].filter(Boolean).join(". ");
      choice.classList.toggle("shows-target", shown);
      choice.querySelector(".viz-meter > span").style.setProperty("--amount", average(i));
    });
    setRangeFill(slider);
    find("#bandit-epsilon-value").textContent = slider.value + "%";
    find("[data-pulls]").textContent = pulls;
    find("[data-total]").textContent = totals.reduce((total, reward) => total + reward);
    const leader = best.length === 1 ? arms[best[0]] : null;
    const bestValue = find("[data-best]");
    bestValue.textContent = leader?.shortName ?? (best.length ? "Tie" : "Pending");
    bestValue.title = leader?.name ?? "";
    find("[data-best-hint]").hidden = Boolean(leader);
    const optimal = pulls ? counts[bestArm] / pulls : 0;
    find("[data-optimal]").textContent = `${Math.round(optimal * 100)}%`;
    find("[data-optimal]").classList.toggle("is-winning", optimal >= .6);
    const trueValue = find("[data-true]");
    trueValue.textContent = shown ? arms[bestArm].shortName : "Hidden";
    trueValue.title = shown ? arms[bestArm].name : "";
    reveal.setAttribute("aria-pressed", String(shown));
    reveal.textContent = shown ? "Hide true averages" : "Reveal true averages";
    const lesson = container.querySelector(".viz-stage").dataset.vizLevel === "0"
      ? "Tap each storefront a few times. Which one looks best so far, and how sure are you?"
      : Number(slider.value) === 0
      ? "A lucky first meal can make a greedy policy stick with a mediocre restaurant and leave better choices untested."
      : "Try 10–20% exploration. Occasional visits to alternatives can uncover a better restaurant while most visits go to the current favorite.";
    find(".viz-insight").textContent = (last ? `${last.name} just earned +${last.reward}. ` : "") + lesson;
  }
  function pull(i) {
    find(".diner-token")?.classList.toggle("is-beckoning", false);
    const arm = arms[i];
    const reward = Number(Math.random() < arm.chance);
    counts[i]++;
    totals[i] += reward;
    last = { name: arm.name, reward };
    choices.forEach((choice, index) => choice.classList.toggle("has-latest-reward", index === i));
    const pop = choices[i].querySelector("[data-reward]");
    pop.textContent = `+${reward}`;
    if (reward) window.Delight.playComboChime(1);
    pop.classList.toggle("is-winning", reward === 1);
    choices[i].getAnimations?.().forEach((animation) => animation.cancel());
    if (!prefersReducedMotion()) track(choices[i].animate?.(
      [{ transform: "scale(1.03)" }, { transform: "scale(1)" }], { duration: 160, easing: "ease-out" }));
    pop.getAnimations?.().forEach((animation) => animation.cancel());
    if (!prefersReducedMotion()) track(pop.animate?.([
      { transform: "translateY(5px) scale(.8)", opacity: 0 },
      { transform: "translateY(-6px) scale(1.12)", opacity: 1, offset: .3 },
      { transform: "translateY(-18px) scale(1)", opacity: 0 },
    ], { duration: 600, easing: "ease-out" }));
    draw();
    animateBanditReward(stage, choices[i], total, reward, { track });
  }
  function reset() {
    [...motion].forEach((animation) => animation.cancel());
    motion.clear();
    stage?.querySelectorAll?.(".bandit-coin, .bandit-puff").forEach((node) => node.remove());
    counts = arms.map(() => 0);
    totals = arms.map(() => 0);
    choices.forEach((choice) => {
      choice.classList.toggle("has-latest-reward", false);
      choice.querySelector("[data-reward]").getAnimations?.().forEach((animation) => animation.cancel());
    });
    last = null;
    shown = false;
    slider.value = "15";
    draw();
  }
  choices.forEach((choice, i) => { choice.onclick = () => pull(i); });
  bindDinerDrag(find(".diner-token"), choices, pull, track);
  slider.oninput = draw;
  reveal.onclick = () => { shown = !shown; draw(); };
  find("[data-reset]").onclick = reset;
  vizTiers(container, "explore_exploit", ["Explore less often"], draw);
  reset();
}

function mountRlLandscape(container) {
  const approaches = {
    PPO: { name: "Proximal Policy Optimization", icon: "sliders", caption: "Make small changes to the move odds after fresh games.", scene: "small" },
    SAC: { name: "Soft Actor-Critic", icon: "target", caption: "Reuse practice to learn how far to move.", scene: "range" },
    AlphaZero: { name: "AlphaZero", icon: "crown", caption: "Plans ahead by simulating moves.", scene: "tree" },
    DQN: { name: "Deep Q-Network", icon: "bolt", caption: "Score each available move using earlier practice.", scene: "scores" },
    REINFORCE: { name: "REINFORCE", icon: "flag", caption: "Use the result of a game to make its moves more or less likely.", scene: "large" },
  };
  const scenarios = [
    ["Board game", "PPO"], ["Robot arm", "SAC"], ["Chess / Go", "AlphaZero"], ["Arcade", "DQN"],
  ];
  const scenes = {
    small: '<path class="land-hint" d="M43 98h234M43 98V24"/><path class="land-line" d="M60 75l60-13 66-14 72-10"/><path class="land-ghost" d="M60 80l60-10 66-12 72-8"/><circle class="land-dot" cx="258" cy="38" r="6"/>',
    large: '<path class="land-hint" d="M43 98h234M43 98V24"/><path class="land-line" d="M58 82l64-58 65 47 72-26"/><circle class="land-dot" cx="259" cy="45" r="6"/>',
    range: '<path class="land-hint" d="M49 90h222"/><path class="land-ghost" d="M81 83h154"/><path class="land-line" d="M105 91l46-51 35 9"/><circle class="land-dot" cx="151" cy="40" r="7"/><circle class="land-dot" cx="186" cy="49" r="7"/><path class="land-line" d="m197 40-11 9 11 9"/>',
    scores: '<path class="land-hint" d="M43 98h234"/><rect class="land-soft" x="77" y="59" width="39" height="38" rx="7"/><rect class="land-bar" x="141" y="27" width="39" height="70" rx="7"/><rect class="land-soft" x="205" y="71" width="39" height="26" rx="7"/>',
    tree: '<path class="land-hint" d="M160 27L88 60l-35 32m35-32 35 32m109-32-35 32m35-32 35 32"/><path class="land-line" d="M160 27l72 33 35 32"/><circle class="land-dot" cx="160" cy="27" r="8"/><circle class="land-soft" cx="88" cy="60" r="7"/><circle class="land-dot" cx="232" cy="60" r="7"/><circle class="land-dot" cx="267" cy="92" r="7"/>',
  };
  container.innerHTML = `<div class="viz-stage algorithm-explorer">
    <div class="algorithm-scenarios" role="group" aria-label="Practice scenario">
      ${scenarios.map(([name], i) => `<button type="button" class="btn-ghost pill" data-preset="${i}">${name}</button>`).join("")}
    </div>
    <div class="algorithm-scene" aria-hidden="true"><svg viewBox="0 0 320 116" focusable="false"></svg></div>
    <div class="algorithm-caption" aria-live="polite">
      <strong data-algorithm-name></strong><p data-algorithm-caption></p>
    </div>
    <div class="algorithm-methods" role="group" aria-label="Compare approaches">
      ${Object.entries(approaches).map(([id, a]) => `<button type="button" class="btn-ghost pill" data-algorithm="${id}">${sizedIcon(a.icon, 16)}${id}</button>`).join("")}
    </div>
  </div>`;
  const buttons = [...container.querySelectorAll("[data-algorithm]")];
  const presets = [...container.querySelectorAll("[data-preset]")];
  const diagram = container.querySelector(".algorithm-scene svg");
  const name = container.querySelector("[data-algorithm-name]");
  const caption = container.querySelector("[data-algorithm-caption]");
  let scenario = 0, selected = scenarios[0][1];
  function draw() {
    const approach = approaches[selected];
    name.textContent = approach.name;
    caption.textContent = approach.caption;
    diagram.innerHTML = scenes[approach.scene];
    if (!prefersReducedMotion()) {
      diagram.getAnimations?.().forEach((animation) => animation.cancel());
      diagram.animate?.([{ opacity: .62, transform: "translateY(3px)" }, { opacity: 1, transform: "translateY(0)" }],
        { duration: 210, easing: "ease-out" });
    }
    presets.forEach((button, i) => button.setAttribute("aria-pressed", String(i === scenario)));
    buttons.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.algorithm === selected));
    });
  }
  presets.forEach((button, i) => { button.onclick = () => { scenario = i; selected = scenarios[i][1]; draw(); }; });
  buttons.forEach((button) => { button.onclick = () => { selected = button.dataset.algorithm; draw(); }; });
  draw();
}


// Chart draws keep the same element order. Reuse those nodes so changes to SVG
// geometry can transition and the chart remains mounted during direct manipulation.
function updateVizChart(svg, markup) {
  const next = document.createElementNS(svg.namespaceURI, "svg");
  next.innerHTML = markup;
  function update(parent, source) {
    [...source.children].forEach((child, index) => {
      const node = parent.children[index];
      if (!node) {
        parent.append(child);
        return;
      }
      for (const { name, value } of child.attributes) {
        if (node.getAttribute(name) !== value) node.setAttribute(name, value);
      }
      if (child.childElementCount) update(node, child);
      else if (node.textContent !== child.textContent) node.textContent = child.textContent;
    });
  }
  update(svg, next);
}

function bindVizInputs(container, draw) {
  container.querySelectorAll("input").forEach((input) => {
    if (input.type === "range") {
      input.oninput = () => {
        container.classList.add("viz-dragging");
        draw();
      };
      input.onchange = input.onblur = () => container.classList.remove("viz-dragging");
    } else {
      input.onchange = draw;
    }
  });
}

function setVizInsight(container, message) {
  const insight = container.querySelector(".viz-insight");
  if (insight.textContent !== message) insight.textContent = message;
}

// First-run progressive disclosure for playgrounds. A learner first meets the picture plus one
// manipulation; elements marked data-viz-tier="n" stay out of the way until they ask for tier n with
// the single "next" chip. Tiers hide through a class, not `hidden`, so mounts that toggle `hidden`
// for their own modes never re-expose a locked tier. The reached tier is remembered per playground,
// so a returning learner sees every tool at once.
function vizTiers(container, key, labels, onChange = null) {
  const stage = container.querySelector(".viz-stage");
  const prefKey = `viz-tier:${key}`;
  let level = Math.min(labels.length, Math.max(0, Number(prefGet(prefKey)) || 0));
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "viz-next-chip";
  (stage.querySelector("[data-viz-chip-slot]") ?? stage).append(chip);
  const apply = (focusNew = false) => {
    let firstNew = null;
    stage.querySelectorAll("[data-viz-tier]").forEach((node) => {
      const locked = Number(node.dataset.vizTier) > level;
      if (!locked && focusNew && !firstNew && node.classList.contains("is-tier-locked")) {
        firstNew = node.matches("button, input") ? node : node.querySelector("button, input");
      }
      node.classList.toggle("is-tier-locked", locked);
    });
    stage.dataset.vizLevel = String(level);
    chip.hidden = level >= labels.length;
    if (!chip.hidden) chip.innerHTML = `<span aria-hidden="true">+</span> ${labels[level]}`;
    if (!firstNew) return;
    firstNew.focus({ preventScroll: true });
    firstNew.closest("[data-viz-tier]")?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };
  chip.onclick = () => {
    level = Math.min(labels.length, level + 1);
    prefSet(prefKey, String(level));
    chip.classList.remove("is-ready");
    apply(true);
    onChange?.(level);
  };
  // After the first real interaction the chip gives one soft pulse: there is more to try.
  const ready = (event) => {
    if (event.target.closest?.(".viz-next-chip") || chip.hidden) return;
    chip.classList.add("is-ready");
  };
  stage.addEventListener("input", ready);
  stage.addEventListener("click", ready);
  apply();
}

function mountDpIteration(container) {
  const TERMINAL = { 2: 1.0, 5: -1.0 }; // (0,2) Goal +1.0, (1,2) Trap -1.0
  const DIRS = [[-1, 0, "↑", "Up"], [0, 1, "→", "Right"], [1, 0, "↓", "Down"], [0, -1, "←", "Left"]];
  const GAMMA = 0.9;
  const STEP_R = -0.04;
  const INIT_PI = [2, 2, 0, 1, 1, 0, 1, 1, 3]; // Non-cyclic initial policy (1,1) walks into Trap

  let mode = "pi"; // "pi" | "vi"
  let V = Array(9).fill(0);
  let pi = [...INIT_PI];
  let changedV = Array(9).fill(false);
  let changedPi = Array(9).fill(false);
  let selected = 4; // Start focused on (1, 1) next to Trap
  let sweeps = 0;
  let flips = 0;
  let lastDelta = 0;

  const stepNext = (idx, a) => {
    const r = Math.floor(idx / 3), c = idx % 3;
    const nr = Math.max(0, Math.min(2, r + DIRS[a][0]));
    const nc = Math.max(0, Math.min(2, c + DIRS[a][1]));
    const nIdx = nr * 3 + nc;
    const reward = Object.hasOwn(TERMINAL, nIdx) ? TERMINAL[nIdx] : STEP_R;
    const nextV = Object.hasOwn(TERMINAL, nIdx) ? 0 : V[nIdx];
    return { nIdx, reward, q: reward + GAMMA * nextV };
  };

  container.innerHTML = `
    <div class="viz-stage dp-playground">
      <div class="viz-pills-row" data-viz-tier="1">
        <div class="viz-actions viz-seg" role="group" aria-label="Dynamic Programming mode">
          <button type="button" class="btn-ghost pill" data-dp-mode="pi" aria-pressed="true">Policy Iteration</button>
          <button type="button" class="btn-ghost pill" data-dp-mode="vi" aria-pressed="false">Value Iteration</button>
        </div>
        <span class="viz-pill" data-dp-stats>Sweeps: 0 · Δmax: 0.000</span>
      </div>
      <div class="viz-actions">
        <button type="button" class="btn-tactile go pill" data-dp-eval>Sweep values</button>
        <button type="button" class="btn-tactile secondary" data-dp-improve>Improve arrows</button>
        <button type="button" class="btn-tactile go" data-dp-vi hidden>Optimality Step (max)</button>
        <button type="button" class="btn-ghost pill" data-dp-reset data-viz-tier="1">Reset</button>
      </div>
      <div class="dp-grid" role="group" aria-label="3 by 3 gridworld"></div>
      <div class="dp-readout" data-dp-readout data-viz-tier="1"></div>
      <p class="viz-insight" role="status"></p>
    </div>`;

  const gridEl = container.querySelector(".dp-grid");
  const statsEl = container.querySelector("[data-dp-stats]");
  const readoutEl = container.querySelector("[data-dp-readout]");
  const evalBtn = container.querySelector("[data-dp-eval]");
  const impBtn = container.querySelector("[data-dp-improve]");
  const viBtn = container.querySelector("[data-dp-vi]");

  let inspect = false;
  const render = () => {
    container.querySelectorAll("[data-dp-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.dpMode === mode)));
    evalBtn.hidden = mode !== "pi";
    impBtn.hidden = mode !== "pi" || (!inspect && sweeps === 0);
    viBtn.hidden = mode !== "vi";
    statsEl.textContent = `Sweeps: ${sweeps}${mode === "pi" ? ` · Flips: ${flips}` : ""} · Δmax: ${lastDelta.toFixed(3)}`;

    gridEl.innerHTML = V.map((v, idx) => {
      const r = Math.floor(idx / 3), c = idx % 3;
      const isGoal = idx === 2, isTrap = idx === 5;
      const cls = ["dp-tile", isGoal ? "is-goal" : isTrap ? "is-trap" : "", inspect && idx === selected ? "is-selected" : "", (changedV[idx] || changedPi[idx]) ? "is-changed" : ""].filter(Boolean).join(" ");
      const arrow = isGoal ? "Goal +1" : isTrap ? "Trap −1" : DIRS[pi[idx]][2];
      const valText = (isGoal || isTrap) ? "Terminal" : v.toFixed(2);
      const tile = `<span class="dp-tile-arrow">${arrow}</span>${isGoal || isTrap ? "" : `<span class="dp-tile-val">${valText}</span>`}`;
      return inspect ? `<button type="button" class="${cls}" data-dp-tile="${idx}" aria-label="Row ${r + 1}, column ${c + 1}: ${arrow}${isGoal || isTrap ? "" : `, value ${valText}`}">${tile}</button>`
        : `<div class="${cls} dp-tile-still">${tile}</div>`;
    }).join("");

    gridEl.querySelectorAll("[data-dp-tile]").forEach((btn) => {
      btn.onclick = () => { selected = Number(btn.dataset.dpTile); changedV.fill(false); changedPi.fill(false); render(); };
    });

    if (Object.hasOwn(TERMINAL, selected)) {
      readoutEl.textContent = selected === 2 ? "Goal (0,2): entering gives +1.00 and ends the episode." : "Trap (1,2): entering gives −1.00 and ends the episode.";
    } else {
      const sr = Math.floor(selected / 3), sc = selected % 3;
      const opts = DIRS.map((d, a) => `${d[2]} ${stepNext(selected, a).q.toFixed(2)}`).join("  |  ");
      readoutEl.textContent = `(${sr},${sc}) lookahead r + γV(s'):  ${opts}`;
    }

    if (sweeps === 0 && flips === 0) {
      setVizInsight(container, mode === "pi" ? "Sweep values to see what happens to the square pointing into the trap." : "In Value Iteration, each Optimality Step takes max over all 4 actions at once without waiting for full evaluation.");
    } else if (lastDelta < 1e-4 && !changedPi.some(Boolean) && sweeps > 0) {
      setVizInsight(container, mode === "vi" ? "Value Iteration converged: both V(s) and the greedy arrows settled." : "Policy evaluation step reached Δmax < 0.001; click Improve π to verify no arrows flip.");
    } else if (mode === "pi" && changedPi.some(Boolean)) {
      setVizInsight(container, "The arrows now favour safer squares. Sweep again to update their values.");
    } else {
      setVizInsight(container, sweeps === 0 ? "Arrows changed while V is still zero. Run Sweep V (1 Eval Step) to evaluate the updated policy." : (inspect ? "Pick a square to see what each arrow is worth." : "Improve the arrows to steer away from the trap."));
    }
  };

  evalBtn.onclick = () => {
    const nextV = [...V];
    let dmax = 0;
    changedV = Array(9).fill(false);
    changedPi = Array(9).fill(false);
    for (let i = 0; i < 9; i++) {
      if (Object.hasOwn(TERMINAL, i)) continue;
      nextV[i] = stepNext(i, pi[i]).q;
      const diff = Math.abs(nextV[i] - V[i]);
      if (diff > 1e-4) changedV[i] = true;
      if (diff > dmax) dmax = diff;
    }
    V = nextV; sweeps++; lastDelta = dmax; render();
  };

  impBtn.onclick = () => {
    const nextPi = [...pi];
    changedV = Array(9).fill(false);
    changedPi = Array(9).fill(false);
    let flipped = false;
    for (let i = 0; i < 9; i++) {
      if (Object.hasOwn(TERMINAL, i)) continue;
      let bestA = pi[i], bestQ = stepNext(i, pi[i]).q;
      for (let a = 0; a < 4; a++) {
        const q = stepNext(i, a).q;
        if (q > bestQ + 1e-6) { bestQ = q; bestA = a; }
      }
      if (bestA !== pi[i]) { nextPi[i] = bestA; changedPi[i] = true; flipped = true; }
    }
    pi = nextPi; if (flipped) flips++; render();
  };

  viBtn.onclick = () => {
    const nextV = [...V], nextPi = [...pi];
    let dmax = 0;
    changedV = Array(9).fill(false);
    changedPi = Array(9).fill(false);
    for (let i = 0; i < 9; i++) {
      if (Object.hasOwn(TERMINAL, i)) continue;
      let bestA = 0, bestQ = -Infinity;
      for (let a = 0; a < 4; a++) {
        const q = stepNext(i, a).q;
        if (q > bestQ + 1e-9) { bestQ = q; bestA = a; }
      }
      nextV[i] = bestQ;
      const diff = Math.abs(bestQ - V[i]);
      if (diff > 1e-4) changedV[i] = true;
      if (bestA !== pi[i]) changedPi[i] = true;
      if (diff > dmax) dmax = diff;
      nextPi[i] = bestA;
    }
    V = nextV; pi = nextPi; sweeps++; lastDelta = dmax; render();
  };

  container.querySelectorAll("[data-dp-mode]").forEach((b) => {
    b.onclick = () => {
      mode = b.dataset.dpMode;
      V = Array(9).fill(0); pi = [...INIT_PI]; sweeps = 0; flips = 0; lastDelta = 0;
      changedV.fill(false); changedPi.fill(false); render();
    };
  });
  container.querySelector("[data-dp-reset]").onclick = () => {
    V = Array(9).fill(0); pi = [...INIT_PI]; sweeps = 0; flips = 0; lastDelta = 0;
    changedV.fill(false); changedPi.fill(false); render();
  };
  vizTiers(container, "dp_iteration", ["Inspect moves and compare methods"], (tier) => { inspect = tier > 0; render(); });
  inspect = Number(container.querySelector(".dp-playground").dataset.vizLevel) > 0;
  render();
}

function mountSarsaVsQ(container) {
  const H = 4, W = 10, START = 30, GOAL = 39;
  const DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];
  const isCliff = (r, c) => r === 3 && c >= 1 && c <= 8;
  const stepGrid = (idx, a) => {
    const r = Math.floor(idx / W), c = idx % W;
    const nr = Math.max(0, Math.min(H - 1, r + DIRS[a][0]));
    const nc = Math.max(0, Math.min(W - 1, c + DIRS[a][1]));
    if (isCliff(nr, nc)) return { next: START, rew: -100, done: false, fell: true };
    const nIdx = nr * W + nc;
    return { next: nIdx, rew: -1, done: nIdx === GOAL, fell: false };
  };
  const cache = new Map();
  const solveForEps = (eps) => {
    const key = Math.round(eps * 100);
    if (cache.has(key)) return cache.get(key);
    const Qs = Array.from({ length: 40 }, () => [0, 0, 0, 0]);
    const Qq = Array.from({ length: 40 }, () => [0, 0, 0, 0]);
    for (let it = 0; it < 260; it++) {
      for (let s = 0; s < 40; s++) {
        const r = Math.floor(s / W), c = s % W;
        if (s === GOAL || isCliff(r, c)) continue;
        for (let a = 0; a < 4; a++) {
          const tr = stepGrid(s, a);
          if (tr.done) { Qs[s][a] = tr.rew; Qq[s][a] = tr.rew; continue; }
          let best = 0;
          for (let k = 1; k < 4; k++) if (Qs[tr.next][k] > Qs[tr.next][best]) best = k;
          let expS = 0;
          for (let k = 0; k < 4; k++) expS += ((k === best ? 1 - eps : 0) + eps / 4) * Qs[tr.next][k];
          Qs[s][a] = tr.rew + expS;
          Qq[s][a] = tr.rew + Math.max(...Qq[tr.next]);
        }
      }
    }
    const greedyPath = (Q) => {
      let cur = START;
      const seen = new Set([cur]), path = [cur];
      for (let t = 0; t < 24; t++) {
        let best = 0;
        for (let k = 1; k < 4; k++) if (Q[cur][k] > Q[cur][best]) best = k;
        const tr = stepGrid(cur, best);
        path.push(tr.next);
        if (tr.done || seen.has(tr.next)) break;
        seen.add(tr.next);
        cur = tr.next;
      }
      return path;
    };
    const evalPolicy = (Q, evalEps) => {
      let V = Array(40).fill(0), F = Array(40).fill(0);
      for (let it = 0; it < 120; it++) {
        const nV = [...V], nF = [...F];
        for (let s = 0; s < 40; s++) {
          const r = Math.floor(s / W), c = s % W;
          if (s === GOAL || isCliff(r, c)) continue;
          let best = 0;
          for (let k = 1; k < 4; k++) if (Q[s][k] > Q[s][best]) best = k;
          let vs = 0, fs = 0;
          for (let a = 0; a < 4; a++) {
            const p = (a === best ? 1 - evalEps : 0) + evalEps / 4;
            const tr = stepGrid(s, a);
            vs += p * (tr.rew + (tr.done ? 0 : V[tr.next]));
            fs += p * (tr.fell ? 1 : (tr.done ? 0 : F[tr.next]));
          }
          nV[s] = vs; nF[s] = fs;
        }
        V = nV; F = nF;
      }
      return { avgReturn: V[START], fallProb: Math.min(1, F[START]) };
    };
    const out = {
      pathS: greedyPath(Qs), pathQ: greedyPath(Qq),
      evalTrainS: evalPolicy(Qs, eps), evalTrainQ: evalPolicy(Qq, eps),
      evalTestS: evalPolicy(Qs, 0), evalTestQ: evalPolicy(Qq, 0),
    };
    cache.set(key, out);
    return out;
  };

  let mode = "both"; // "sarsa" | "q" | "both"
  let freezeEval = false;
  container.innerHTML = `
    <div class="viz-stage">
      <div class="viz-pills-row" data-viz-tier="1">
        <div class="viz-actions viz-seg" role="group" aria-label="Control algorithm">
          <button type="button" class="btn-ghost pill" data-cliff-mode="sarsa" aria-pressed="false">Expected SARSA</button>
          <button type="button" class="btn-ghost pill" data-cliff-mode="q" aria-pressed="false">Q-Learning</button>
          <button type="button" class="btn-ghost pill" data-cliff-mode="both" aria-pressed="true">Compare Both</button>
        </div>
        <span class="viz-pill" data-cliff-pills></span>
      </div>
      <div class="viz-controls">
        ${rangeHtml("cliff-eps", "Exploration when learning", 0, 0.3, 0.02, 0.1, 2)}
        <label class="simplex-toggle" data-viz-tier="1"><input type="checkbox" data-cliff-freeze/> Test without exploration</label>
      </div>
      <svg id="svg-cliff" viewBox="0 0 420 184" width="100%" role="img" aria-label="4 by 10 Cliff Walking grid"></svg>
      <div class="viz-legend">
        <span class="viz-legend-item"><svg width="16" height="4"><line x1="0" y1="2" x2="16" y2="2" stroke="var(--go)" stroke-width="3"/></svg>Expected SARSA (on-policy)</span>
        <span class="viz-legend-item"><svg width="16" height="4"><line x1="0" y1="2" x2="16" y2="2" stroke="var(--danger)" stroke-width="3"/></svg>Q-Learning (off-policy)</span>
      </div>
      <p class="viz-insight" role="status"></p>
    </div>`;

  const pillsEl = container.querySelector("[data-cliff-pills]");
  const freezeChk = container.querySelector("[data-cliff-freeze]");
  const svgEl = container.querySelector(vizIdSelector("svg-cliff"));

  const draw = () => {
    container.querySelectorAll("[data-cliff-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cliffMode === mode)));
    const eps = readRange(container, "cliff-eps", 2);
    const sol = solveForEps(eps);
    const evS = freezeEval ? sol.evalTestS : sol.evalTrainS;
    const evQ = freezeEval ? sol.evalTestQ : sol.evalTrainQ;

    const cellW = 38, cellH = 38, ox = 20, oy = 14;
    let markup = "";
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        const x = ox + c * cellW, y = oy + r * cellH;
        const cliff = isCliff(r, c);
        const fill = cliff ? "var(--danger-tint)" : idx === GOAL ? "var(--go-tint)" : idx === START ? "var(--accent-tint)" : "var(--surface)";
        markup += `<rect x="${x}" y="${y}" width="${cellW - 2}" height="${cellH - 2}" rx="5" fill="${fill}" stroke="var(--line)"/>`;
        if (idx === START) markup += `<text x="${x + 18}" y="${y + 23}" font-size="13" font-weight="800" fill="var(--accent)" text-anchor="middle">S</text>`;
        else if (idx === GOAL) markup += `<text x="${x + 18}" y="${y + 23}" font-size="13" font-weight="800" fill="var(--go)" text-anchor="middle">G</text>`;
        
      }
    }

    const poly = (path, dy, color, dashed = false) => {
      const pts = path.map((idx) => {
        const r = Math.floor(idx / W), c = idx % W;
        return `${(ox + c * cellW + 18).toFixed(1)},${(oy + r * cellH + 18 + dy).toFixed(1)}`;
      }).join(" ");
      return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${dashed ? 2.2 : 3.4}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${dashed ? "5 4" : "none"}" opacity="${dashed ? ".65" : "1"}"/>`;
    };
    if (mode === "both" || mode === "q") markup += poly(sol.pathQ, mode === "both" ? 3 : 0, "var(--danger)", false);
    else markup += poly(sol.pathQ, 3, "var(--danger)", true);
    if (mode === "both" || mode === "sarsa") markup += poly(sol.pathS, mode === "both" ? -3 : 0, "var(--go)", false);
    else markup += poly(sol.pathS, -3, "var(--go)", true);

    markup += `<text x="${ox + W * cellW / 2}" y="${oy + 4 * cellH - 12}" font-size="11" font-weight="750" fill="var(--danger)" text-anchor="middle">Cliff −100</text>`;

    updateVizChart(svgEl, markup);
    if (mode === "both") {
      pillsEl.textContent = `SARSA ret: ${evS.avgReturn.toFixed(1)} | Q ret: ${evQ.avgReturn.toFixed(1)}`;
    } else if (mode === "sarsa") {
      pillsEl.textContent = `Avg return: ${evS.avgReturn.toFixed(1)} · Fall risk: ${(evS.fallProb * 100).toFixed(0)}%`;
    } else {
      pillsEl.textContent = `Avg return: ${evQ.avgReturn.toFixed(1)} · Fall risk: ${(evQ.fallProb * 100).toFixed(0)}%`;
    }


    setVizInsight(container, eps === 0
      ? (freezeEval ? "Trained at ε = 0.00 and tested greedily (ε_test = 0.00): both paths coincide along the cliff edge (−11.0)." : "Without exploration, both paths hug the cliff.")
      : freezeEval
        ? "Tested without exploration, the shorter edge route avoids slips. The safer route still takes a detour."
        : "With exploration, Expected SARSA detours. Q-Learning still takes the edge and risks a fall.");
  };

  freezeChk.onchange = () => { freezeEval = freezeChk.checked; draw(); };
  container.querySelectorAll("[data-cliff-mode]").forEach((b) => { b.onclick = () => { mode = b.dataset.cliffMode; draw(); }; });
  bindVizInputs(container, draw);
  vizTiers(container, "sarsa_vs_q", ["Compare outcomes and test without exploration"]);
  draw();
}

function mountSelfPlayPool(container) {
  const A = [[0, -0.45, 0.45], [0.45, 0, -0.45], [-0.45, 0.45, 0]];
  const ANCHORS = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const NAMES = ["Greedy", "Trap-Hunter", "Cautious"];
  const V = [[190, 42], [68, 224], [312, 224]];
  const toXY = (p) => [p[0] * V[0][0] + p[1] * V[1][0] + p[2] * V[2][0], p[0] * V[0][1] + p[1] * V[1][1] + p[2] * V[2][1]];
  const matVec = (M, v) => M.map((row) => row.reduce((s, val, j) => s + val * v[j], 0));
  const dot = (a, b) => a.reduce((s, val, i) => s + val * b[i], 0);

  let poolOn = false, anchorOn = false;
  let x = [0.58, 0.28, 0.14];
  let pool = [[...x]];
  let trail = [[...x]];
  let updates = 0;

  container.innerHTML = `
    <div class="viz-stage selfplay-stage">
      <div class="viz-pills-row">
        <div class="simplex-toggles">
          <label class="simplex-toggle"><input type="checkbox" data-sp-pool/> Checkpoint Pool (FSP)</label>
          <label class="simplex-toggle"><input type="checkbox" data-sp-anchor/> PFSP Anchor Bots</label>
        </div>
        <span class="viz-pill" data-sp-pills></span>
      </div>
      <div class="viz-actions">
        <button type="button" class="btn-tactile go" data-sp-step>Train +10 Updates</button>
        <button type="button" class="btn-ghost pill" data-sp-reset>Reset</button>
        <span class="viz-pill" data-sp-upd>Updates: 0</span>
      </div>
      <svg id="svg-simplex" viewBox="0 0 380 264" width="100%" role="img" aria-label="Illustrative Rock Paper Scissors strategy simplex"></svg>
      <p class="viz-insight" role="status"></p>
    </div>`;

  const poolChk = container.querySelector("[data-sp-pool]");
  const anchorChk = container.querySelector("[data-sp-anchor]");
  const pillsEl = container.querySelector("[data-sp-pills]");
  const updEl = container.querySelector("[data-sp-upd]");
  const svgEl = container.querySelector(vizIdSelector("svg-simplex"));

  const pickOpp = (cur) => {
    const opps = [], weights = [];
    if (poolOn) {
      pool.forEach((p) => { opps.push(p); weights.push(1 / pool.length); });
    } else {
      opps.push(cur); weights.push(1);
    }
    const baseOpp = [0, 1, 2].map((k) => opps.reduce((s, o, idx) => s + weights[idx] * o[k], 0));
    if (!anchorOn) return { opp: baseOpp, anchorWeights: [0, 0, 0] };
    const aw = ANCHORS.map((a) => {
      const wp = 0.5 + dot(cur, matVec(A, a));
      return (1 - wp) ** 2 + 0.05;
    });
    const awSum = aw.reduce((s, v) => s + v, 0);
    const normAw = aw.map((v) => v / awSum);
    const ancOpp = [0, 1, 2].map((k) => ANCHORS.reduce((s, a, idx) => s + normAw[idx] * a[k], 0));
    return { opp: [0, 1, 2].map((k) => 0.5 * baseOpp[k] + 0.5 * ancOpp[k]), anchorWeights: normAw };
  };

  const stepUpdates = (n) => {
    const lr = 0.30;
    for (let i = 0; i < n; i++) {
      const { opp } = pickOpp(x);
      const grad = matVec(A, opp);
      const raw = x.map((v, k) => v * Math.exp(lr * grad[k]));
      const z = raw.reduce((s, v) => s + v, 0);
      x = raw.map((v) => v / z);
      pool.push([...x]);
      trail.push([...x]);
      if (trail.length > 45) trail.shift();
      updates++;
    }
  };

  const draw = () => {
    const { opp, anchorWeights } = pickOpp(x);
    const vs = [0, 1, 2].map((j) => 0.5 + dot(x, matVec(A, ANCHORS[j])));
    const worst = Math.min(...vs);
    const grad = matVec(A, opp);
    const nextRaw = x.map((v, k) => v * Math.exp(0.30 * grad[k]));
    const nextZ = nextRaw.reduce((s, v) => s + v, 0);
    const nextX = nextRaw.map((v) => v / nextZ);
    const [cx, cy] = toXY(x);
    const [nx, ny] = toXY(nextX);

    pillsEl.textContent = `Self-play win: 50% · Worst matchup: ${(worst * 100).toFixed(0)}%`;
    updEl.textContent = `Updates: ${updates}`;

    const trailPts = trail.map((p) => toXY(p).map((v) => v.toFixed(1)).join(",")).join(" ");
    const recentPool = pool.slice(-18);
    const poolDots = Array.from({ length: 18 }, (_, i) => {
      const p = recentPool[i];
      if (!poolOn || !p) return `<circle cx="190" cy="160" r="3.2" fill="var(--ink-3)" opacity="0" visibility="hidden"/>`;
      const [px, py] = toXY(p);
      return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.2" fill="var(--ink-3)" opacity=".38" visibility="visible"/>`;
    }).join("");
    const anchorRings = ANCHORS.map((_, j) => {
      const [vx, vy] = V[j];
      const ring = `<circle cx="${vx}" cy="${vy}" r="${(10 + anchorWeights[j] * 14).toFixed(1)}" fill="none" stroke="var(--warn)" stroke-width="2" opacity=".7" visibility="${anchorOn ? "visible" : "hidden"}"/>`;
      const ly = j === 0 ? vy - 18 : vy + 22;
      const anchor = j === 0 ? "middle" : j === 1 ? "start" : "end";
      const lx = j === 0 ? vx : j === 1 ? vx - 28 : vx + 28;
      return `${ring}<circle cx="${vx}" cy="${vy}" r="7" fill="var(--surface)" stroke="var(--line-strong)" stroke-width="2"/>
        <text x="${lx}" y="${ly}" font-size="12" font-weight="700" fill="var(--ink)" text-anchor="${anchor}">${NAMES[j]} (${(vs[j] * 100).toFixed(0)}%)</text>`;
    }).join("");

    updateVizChart(svgEl, `
      <polygon points="${V.map((p) => p.join(",")).join(" ")}" fill="var(--accent-tint)" stroke="var(--line-strong)" stroke-width="1.8"/>
      <circle cx="190" cy="${((42 + 224 + 224) / 3).toFixed(1)}" r="4" fill="var(--go)" opacity=".55"/>
      ${poolDots}
      <polyline points="${trailPts}" fill="none" stroke="var(--accent)" stroke-width="2.2" opacity=".75"/>
      <line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="var(--accent-solid)" stroke-width="2.4"/>
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="var(--accent-solid)" stroke="var(--surface)" stroke-width="2"/>
      ${anchorRings}`);

    const worstPct = (worst * 100).toFixed(0);
    setVizInsight(container, (!poolOn && !anchorOn)
      ? `Illustrative fixed RPS payoff (±0.45): Latest-only self-play orbits the triangle (worst matchup ${worstPct}%) while self-play win rate stays 50%.`
      : (poolOn && !anchorOn)
        ? `Checkpoint Pool (FSP) averages past snapshots (worst matchup ${worstPct}%). Early pools clustered near one corner still overshoot slowly without diverse anchors.`
        : `PFSP-weighted anchors${poolOn ? " + checkpoint pool" : ""} pull toward the balanced center (green dot), stabilizing worst matchup at ${worstPct}%.`);
  };

  poolChk.onchange = () => { poolOn = poolChk.checked; draw(); };
  anchorChk.onchange = () => { anchorOn = anchorChk.checked; draw(); };
  container.querySelector("[data-sp-step]").onclick = () => { stepUpdates(10); draw(); };
  container.querySelector("[data-sp-reset]").onclick = () => {
    x = [0.58, 0.28, 0.14]; pool = [[...x]]; trail = [[...x]]; updates = 0; draw();
  };
  draw();
}

function mountViz(vizType, container) {
  const mounts = {
    agent_loop: mountAgentLoop,
    explore_exploit: mountExploreExploit,
    rl_landscape: mountRlLandscape,
    bellman_backup: mountBellmanBackup,
    policy_baseline: mountPolicyBaseline,
    reward_shaping: mountRewardShaping,
    dp_iteration: mountDpIteration,
    sarsa_vs_q: mountSarsaVsQ,
    self_play_pool: mountSelfPlayPool,
  };
  if (Object.hasOwn(mounts, vizType)) return mounts[vizType](container);
  if (vizType === "gamma_horizon") {
    container.innerHTML = `
      <div class="viz-stage">
        <div class="viz-controls">
          <div class="range-group">
            <label for="s-gamma"><span>Discount factor γ</span><span id="v-gamma" class="range-val">0.950</span></label>
            <input class="slider-range" type="range" id="s-gamma" min="0.50" max="0.995" step="0.005" value="0.95" />
          </div>
          <div class="range-group" data-viz-tier="1">
            <label for="s-win"><span>Sparse +1 Win Step</span><span id="v-win" class="range-val">40</span></label>
            <input class="slider-range" type="range" id="s-win" min="5" max="90" step="5" value="40" />
          </div>
        </div>
        <div class="viz-grid">
          <div class="viz-cell" data-viz-tier="2">
            <div class="viz-cell-header"><span class="viz-cell-name">Discount weight γᵏ</span><span id="t-hor" class="viz-pill">Horizon ≈ 20</span></div>
            <svg id="svg-decay" viewBox="0 0 340 192" width="100%"></svg>
          </div>
          <div class="viz-cell">
            <div class="viz-cell-header"><span class="viz-cell-name">Return Gₜ back to step 0</span><span id="t-g0" class="viz-pill">G₀ = 0.129</span></div>
            <svg id="svg-ret" viewBox="0 0 340 192" width="100%"></svg>
          </div>
        </div>
        <p class="viz-insight" role="status"></p>
      </div>`;
    const draw = () => {
      const sg = container.querySelector(vizIdSelector("s-gamma")), sw = container.querySelector(vizIdSelector("s-win"));
      setRangeFill(sg); setRangeFill(sw);
      const g = Number(sg.value), w = Number(sw.value);
      container.querySelector(vizIdSelector("v-gamma")).textContent = g.toFixed(3);
      container.querySelector(vizIdSelector("v-win")).textContent = w;
      const hor = (1 / Math.max(1 - g, 1e-4)).toFixed(0);
      const g0 = Math.pow(g, w);
      container.querySelector(vizIdSelector("t-hor")).textContent = `Horizon ≈ ${hor} steps`;
      container.querySelector(vizIdSelector("t-g0")).textContent = `G₀ = ${g0.toFixed(3)}`;

      const pts1 = [];
      for (let k = 0; k <= 95; k += 2) pts1.push(`${(32 + (k / 95) * 292).toFixed(1)},${(156 - Math.pow(g, k) * 132).toFixed(1)}`);
      const wx = 32 + (w / 95) * 292, wy = 156 - g0 * 132;
      updateVizChart(container.querySelector(vizIdSelector("svg-decay")), `
        <line x1="32" y1="24" x2="324" y2="24" stroke="var(--line)"/>
        <line x1="32" y1="90" x2="324" y2="90" stroke="var(--line)"/>
        <line x1="32" y1="156" x2="324" y2="156" stroke="var(--line-strong)"/>
        <polygon points="32,156 ${pts1.join(" ")} 324,156" fill="var(--accent-tint)"/>
        <polyline points="${pts1.join(" ")}" fill="none" stroke="var(--accent-solid)" stroke-width="2.6"/>
        <line transform="translate(${wx} 0)" x1="0" y1="24" x2="0" y2="156" stroke="var(--go)" stroke-dasharray="4 3" stroke-width="1.6"/>
        <circle cx="${wx}" cy="${wy}" r="5.5" fill="var(--go)" stroke="var(--surface)" stroke-width="2"/>
        <text x="178" y="182" font-size="13" fill="var(--ink-2)" text-anchor="middle">Future steps k (0 → 95)</text>`);

      const pts2 = [];
      for (let t = 0; t <= w; t++) pts2.push(`${(32 + (t / Math.max(w, 1)) * 292).toFixed(1)},${(156 - Math.pow(g, w - t) * 132).toFixed(1)}`);
      updateVizChart(container.querySelector(vizIdSelector("svg-ret")), `
        <line x1="32" y1="24" x2="324" y2="24" stroke="var(--line)"/>
        <line x1="32" y1="90" x2="324" y2="90" stroke="var(--line)"/>
        <line x1="32" y1="156" x2="324" y2="156" stroke="var(--line-strong)"/>
        <polygon points="32,156 ${pts2.join(" ")} 324,156" fill="var(--go-tint)"/>
        <polyline points="${pts2.join(" ")}" fill="none" stroke="var(--go)" stroke-width="2.6"/>
        <circle cx="32" cy="${(156 - g0 * 132).toFixed(1)}" r="5.5" fill="var(--accent-solid)" stroke="var(--surface)" stroke-width="2"/>
        <text x="178" y="182" font-size="13" fill="var(--ink-2)" text-anchor="middle">Decision step t (0 → ${w})</text>`);
      setVizInsight(container, `A win ${w} steps away contributes ${g0.toFixed(3)} to the return now. ${g0 < .1 ? "Raise γ to give distant rewards more weight." : "Lower γ to give distant rewards less weight."}`);
    };
    bindVizInputs(container, draw);
    vizTiers(container, "gamma_horizon", ["Move the win", "Show the weight curve γᵏ"]);
    draw();
  }

  if (vizType === "action_masking") {
    const names = ["ROLL", "BUY", "BUILD", "END"];
    const initL = [1.2, 2.5, -0.3, 0.8];
    const initM = [true, false, true, true];
    container.innerHTML = `
      <div class="viz-stage">
        <div class="viz-controls">
          ${names.map((n, i) => `
            <div class="range-group">
              <label for="m-log-${i}"><span>${n}</span><span id="m-val-${i}" class="range-val" data-viz-tier="1">${initL[i].toFixed(1)}</span></label>
              <label class="mask-legality"><input type="checkbox" id="m-leg-${i}" aria-label="${n} legal" ${initM[i] ? "checked" : ""}/> Legal</label>
              <input class="slider-range" type="range" data-viz-tier="1" id="m-log-${i}" min="-3" max="4" step="0.1" value="${initL[i]}"/>
            </div>`).join("")}
        </div>
        <div class="viz-grid">
          <div class="viz-cell">
            <div class="viz-cell-header"><span class="viz-cell-name">Unmasked vs. masked (−∞)</span><span class="viz-pill">Exact 0 illegal</span></div>
            <svg id="svg-mask-p" viewBox="0 0 340 192" width="100%"></svg>
          </div>
          <div class="viz-cell" data-viz-tier="2">
            <div class="viz-cell-header"><span class="viz-cell-name">Policy entropy</span><span id="t-ent" class="viz-pill">H = 0.000 nats</span></div>
            <svg id="svg-mask-h" viewBox="0 0 340 192" width="100%"></svg>
          </div>
        </div>
        <p class="viz-insight" role="status"></p>
      </div>`;
    const sm = (a) => { const m = Math.max(...a), e = a.map((v) => Math.exp(v - m)), s = e.reduce((x, y) => x + y, 0); return e.map((v) => v / s); };
    const ent = (ps) => -ps.reduce((a, p) => (p > 1e-12 ? a + p * Math.log(p) : a), 0);
    const draw = () => {
      const logits = names.map((_, i) => { const el = container.querySelector(vizIdSelector(`m-log-${i}`)); setRangeFill(el); return Number(el.value); });
      const legal = names.map((_, i) => container.querySelector(vizIdSelector(`m-leg-${i}`)).checked);
      logits.forEach((v, i) => (container.querySelector(vizIdSelector(`m-val-${i}`)).textContent = v.toFixed(1)));
      if (!legal.some(Boolean)) { legal[0] = true; container.querySelector(vizIdSelector("m-leg-0")).checked = true; }
      const rawP = sm(logits);
      const mP = sm(logits.map((v, i) => (legal[i] ? v : -1e9))).map((p, i) => (legal[i] ? p : 0));
      const hRaw = ent(rawP), hMask = ent(mP), k = legal.filter(Boolean).length, hMax = Math.log(Math.max(k, 1));
      container.querySelector(vizIdSelector("t-ent")).textContent = `H = ${hMask.toFixed(3)} nats`;

      let bars = `<line x1="20" y1="154" x2="326" y2="154" stroke="var(--line-strong)"/>`;
      names.forEach((n, i) => {
        const bx = 34 + i * 74, h1 = rawP[i] * 120, h2 = mP[i] * 120;
        bars += `<rect x="${bx}" y="${154 - h1}" width="22" height="${h1}" rx="4" fill="var(--line)"/>`;
        bars += `<rect x="${bx + 24}" y="${154 - h2}" width="22" height="${h2}" rx="4" fill="${legal[i] ? "var(--go)" : "var(--danger)"}"/>`;
        bars += `<text x="${bx + 35}" y="${147 - h2}" font-size="12.5" font-weight="700" fill="var(--ink)" text-anchor="middle">${mP[i].toFixed(2)}</text>`;
        bars += `<text x="${bx + 23}" y="178" font-size="12.5" font-weight="700" fill="${legal[i] ? "var(--ink)" : "var(--danger)"}" text-anchor="middle">${n}</text>`;
      });
      updateVizChart(container.querySelector(vizIdSelector("svg-mask-p")), bars);

      const maxH = Math.max(hRaw, hMax, 1.45);
      const items = [["Unmasked", hRaw, "var(--line-strong)"], ["Masked", hMask, "var(--accent-solid)"], [`Max ln(${k})`, hMax, "var(--go)"]];
      let hb = `<line x1="20" y1="154" x2="326" y2="154" stroke="var(--line-strong)"/>`;
      items.forEach(([lbl, val, col], i) => {
        const bx = 40 + i * 96, bh = (val / maxH) * 116;
        hb += `<rect x="${bx}" y="${154 - bh}" width="56" height="${bh}" rx="6" fill="${col}"/>`;
        hb += `<text x="${bx + 28}" y="${146 - bh}" font-size="13" font-weight="700" fill="var(--ink)" text-anchor="middle">${val.toFixed(3)}</text>`;
        hb += `<text x="${bx + 28}" y="178" font-size="12.5" font-weight="700" fill="var(--ink-2)" text-anchor="middle">${lbl}</text>`;
      });
      updateVizChart(container.querySelector(vizIdSelector("svg-mask-h")), hb);
      setVizInsight(container, `${names.length - k} of ${names.length} actions are masked. ${k === 1 ? "The only legal action gets all the probability." : "The legal actions share all the probability."}`);
    };
    bindVizInputs(container, draw);
    vizTiers(container, "action_masking", ["Drag the logits", "Show policy entropy"]);
    draw();
  }

  if (vizType === "gae_weights") {
    const deltas = [0.1, -0.2, 0.3, 0.9, -0.5, 0.4, 0.6, -0.3];
    container.innerHTML = `
      <div class="viz-stage">
        <div class="viz-controls">
          <div class="range-group" data-viz-tier="2"><label for="sg-g"><span>γ (discount)</span><span id="g-g" class="range-val">0.95</span></label><input class="slider-range" type="range" id="sg-g" min="0.50" max="0.99" step="0.01" value="0.95"/></div>
          <div class="range-group"><label for="sg-l"><span>λ (TD=0 ↔ MC=1)</span><span id="g-l" class="range-val">0.90</span></label><input class="slider-range" type="range" id="sg-l" min="0.00" max="1.00" step="0.05" value="0.90"/></div>
          <div class="range-group" data-viz-tier="1"><label for="sg-r"><span>Episode reset at t =</span><span id="g-r" class="range-val">4</span></label><input class="slider-range" type="range" id="sg-r" min="0" max="7" step="1" value="4"/></div>
        </div>
        <div class="viz-grid">
          <div class="viz-cell">
            <div class="viz-cell-header"><span class="viz-cell-name">GAE weights (γλ)^lag</span><span class="viz-pill clipped">Reset blocks leak</span></div>
            <svg id="svg-gae-w" viewBox="0 0 340 192" width="100%"></svg>
          </div>
          <div class="viz-cell" data-viz-tier="2">
            <div class="viz-cell-header"><span class="viz-cell-name">Contribution to A₀</span><span id="t-gae-sum" class="viz-pill">A₀ = +0.000</span></div>
            <svg id="svg-gae-c" viewBox="0 0 340 192" width="100%"></svg>
          </div>
        </div>
        <p class="viz-insight" role="status"></p>
      </div>`;
    const draw = () => {
      const sg = container.querySelector(vizIdSelector("sg-g")), sl = container.querySelector(vizIdSelector("sg-l")), sr = container.querySelector(vizIdSelector("sg-r"));
      setRangeFill(sg); setRangeFill(sl); setRangeFill(sr);
      const g = Number(sg.value), l = Number(sl.value), rIdx = Number(sr.value);
      container.querySelector(vizIdSelector("g-g")).textContent = g.toFixed(2);
      container.querySelector(vizIdSelector("g-l")).textContent = l.toFixed(2);
      container.querySelector(vizIdSelector("g-r")).textContent = rIdx;
      let wS = `<line x1="20" y1="154" x2="326" y2="154" stroke="var(--line-strong)"/>`;
      let cS = `<line x1="20" y1="92" x2="326" y2="92" stroke="var(--line-strong)"/>`;
      let sum = 0;
      const wallX = 28 + (rIdx + 0.85) * 37;
      deltas.forEach((d, lag) => {
        const bx = 28 + lag * 37, rw = Math.pow(g * l, lag), ew = lag <= rIdx ? rw : 0, contrib = ew * d;
        sum += contrib;
        const h = rw * 124;
        wS += `<rect x="${bx}" y="${154 - h}" width="24" height="${h}" rx="4" fill="${lag <= rIdx ? "var(--accent-solid)" : "var(--danger-tint)"}" stroke="${lag <= rIdx ? "none" : "var(--danger)"}" stroke-dasharray="${lag <= rIdx ? "" : "3 2"}"/>`;
        wS += `<text x="${bx + 12}" y="178" font-size="12.5" fill="var(--ink-2)" text-anchor="middle">${lag}</text>`;
        const dh = Math.abs(d) * 66, dy = d >= 0 ? 92 - dh : 92;
        cS += `<rect x="${bx}" y="${dy}" width="24" height="${dh}" rx="4" fill="var(--line)"/>`;
        const ch = Math.abs(contrib) * 66, cy = contrib >= 0 ? 92 - ch : 92;
        cS += `<rect x="${bx + 4}" y="${cy}" width="16" height="${ch}" rx="3" fill="${contrib >= 0 ? "var(--go)" : "var(--danger)"}"/>`;
        cS += `<text x="${bx + 12}" y="178" font-size="12.5" fill="var(--ink-2)" text-anchor="middle">${lag}</text>`;
      });
      {
        wS += `<line visibility="${rIdx < 7 ? "visible" : "hidden"}" transform="translate(${wallX} 0)" x1="0" y1="16" x2="0" y2="158" stroke="var(--danger)" stroke-width="2" stroke-dasharray="4 3"/>`;
        cS += `<line visibility="${rIdx < 7 ? "visible" : "hidden"}" transform="translate(${wallX} 0)" x1="0" y1="16" x2="0" y2="158" stroke="var(--danger)" stroke-width="2" stroke-dasharray="4 3"/>`;
      }
      updateVizChart(container.querySelector(vizIdSelector("svg-gae-w")), wS);
      updateVizChart(container.querySelector(vizIdSelector("svg-gae-c")), cS);
      container.querySelector(vizIdSelector("t-gae-sum")).textContent = `A₀ = ${sum >= 0 ? "+" : ""}${sum.toFixed(3)}`;
      setVizInsight(container, `${rIdx === 7 ? "No reset blocks the residuals shown." : "Residuals after step " + rIdx + " belong to the next episode."} The remaining weighted residuals sum to ${fmtSigned(sum)}.`);
    };
    bindVizInputs(container, draw);
    vizTiers(container, "gae_weights", ["Move the reset wall", "Show contributions and γ"]);
    draw();
  }

  if (vizType === "ppo_clip") {
    container.innerHTML = `
      <div class="viz-stage">
        <div class="viz-controls">
          <div class="range-group" data-viz-tier="1"><label for="sp-eps"><span>Clip ε</span><span id="p-eps" class="range-val">0.20</span></label><input class="slider-range" type="range" id="sp-eps" min="0.05" max="0.45" step="0.05" value="0.20"/></div>
          <div class="range-group"><label for="sp-r"><span>Test ratio r(θ)</span><span id="p-r" class="range-val">1.30</span></label><input class="slider-range" type="range" id="sp-r" min="0.40" max="1.60" step="0.05" value="1.30"/></div>
        </div>
        <div class="viz-grid">
          <div class="viz-cell">
            <div class="viz-cell-header"><span class="viz-cell-name">Advantage A = +1</span><span id="b-pos" class="viz-pill">L = 1.20</span></div>
            <svg id="svg-ppo-pos" viewBox="0 0 340 202" width="100%"></svg>
          </div>
          <div class="viz-cell">
            <div class="viz-cell-header"><span class="viz-cell-name">Advantage A = −1</span><span id="b-neg" class="viz-pill">L = −1.30</span></div>
            <svg id="svg-ppo-neg" viewBox="0 0 340 202" width="100%"></svg>
          </div>
        </div>
        <div class="viz-legend">
          <span class="viz-legend-item"><svg width="18" height="4"><line x1="0" y1="2" x2="18" y2="2" stroke="var(--accent-solid)" stroke-width="2.8"/></svg>Clipped surrogate</span>
          <span class="viz-legend-item"><svg width="18" height="4"><line x1="0" y1="2" x2="18" y2="2" stroke="var(--ink-3)" stroke-width="1.8" stroke-dasharray="4 3"/></svg>Unclipped r × A</span>
          <span class="viz-legend-item"><svg width="10" height="10"><circle cx="5" cy="5" r="4.5" fill="var(--go)"/></svg>Current r(θ)</span>
        </div>
        <p class="viz-insight" role="status"></p>
      </div>`;
    const drawOne = (svgId, badgeId, A, eps, rMark) => {
      const toX = (r) => 28 + ((r - 0.3) / 1.4) * 284;
      const toY = (v) => (A > 0 ? 166 - ((v - 0.2) / 1.6) * 142 : 24 + ((-v - 0.2) / 1.6) * 142);
      const clip = (r) => Math.max(1 - eps, Math.min(1 + eps, r));
      const surr = (r) => Math.min(r * A, clip(r) * A);
      const pRaw = [], pSur = [];
      for (let i = 0; i <= 140; i++) {
        const r = 0.3 + (i / 140) * 1.4;
        pRaw.push(`${toX(r).toFixed(1)},${toY(r * A).toFixed(1)}`);
        pSur.push(`${toX(r).toFixed(1)},${toY(surr(r)).toFixed(1)}`);
      }
      const xL = toX(1 - eps), xR = toX(1 + eps), x1 = toX(1.0);
      const yM = surr(rMark);
      const flat = (A > 0 && rMark > 1 + eps) || (A < 0 && rMark < 1 - eps);
      const b = container.querySelector(vizIdSelector(`${badgeId}`));
      b.className = "viz-pill" + (flat ? " clipped" : "");
      b.textContent = `L = ${yM.toFixed(2)} (${flat ? "grad = 0" : "active"})`;

      const lblOffset = eps <= 0.12 ? 14 : 0;
      updateVizChart(container.querySelector(vizIdSelector(`${svgId}`)), `
        <rect x="${xL}" y="18" width="${xR - xL}" height="148" fill="var(--accent-tint)"/>
        <line x1="28" y1="166" x2="312" y2="166" stroke="var(--line-strong)"/>
        <line x1="${x1}" y1="18" x2="${x1}" y2="166" stroke="var(--line-strong)" stroke-dasharray="3 3"/>
        <polyline points="${pRaw.join(" ")}" fill="none" stroke="var(--ink-3)" stroke-width="1.8" stroke-dasharray="4 4"/>
        <polyline points="${pSur.join(" ")}" fill="none" stroke="${A > 0 ? "var(--accent-solid)" : "var(--danger)"}" stroke-width="2.8"/>
        <circle cx="${toX(rMark)}" cy="${toY(yM)}" r="6" fill="var(--go)" stroke="var(--surface)" stroke-width="2.2"/>
        <text x="${xL - lblOffset}" y="190" font-size="14" font-weight="700" fill="var(--ink-2)" text-anchor="middle">1−ε</text>
        <text x="${x1}" y="190" font-size="14" font-weight="700" fill="var(--ink)" text-anchor="middle">1.0</text>
        <text x="${xR + lblOffset}" y="190" font-size="14" font-weight="700" fill="var(--ink-2)" text-anchor="middle">1+ε</text>`);
    };
    const draw = () => {
      const se = container.querySelector(vizIdSelector("sp-eps")), sr = container.querySelector(vizIdSelector("sp-r"));
      setRangeFill(se); setRangeFill(sr);
      const eps = Number(se.value), r = Number(sr.value);
      container.querySelector(vizIdSelector("p-eps")).textContent = eps.toFixed(2);
      container.querySelector(vizIdSelector("p-r")).textContent = r.toFixed(2);
      drawOne("svg-ppo-pos", "b-pos", +1, eps, r);
      drawOne("svg-ppo-neg", "b-neg", -1, eps, r);
      setVizInsight(container, `At ratio ${r.toFixed(2)}, clipping ${r > 1 + eps ? "caps the gain for the positive advantage" : r < 1 - eps ? "caps the gain for the negative advantage" : "leaves both objectives active"}.`);
    };
    bindVizInputs(container, draw);
    vizTiers(container, "ppo_clip", ["Change the clip ε"]);
    draw();
  }
}

// Seeded PRNG so every learner sees the same first render and "Resample" is reproducible per session.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rangeHtml(id, label, min, max, step, value, digits) {
  return `<div class="range-group" id="${id}-group">
    <label for="${id}"><span>${label}</span><span id="${id}-val" class="range-val">${Number(value).toFixed(digits)}</span></label>
    <input class="slider-range" type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}"/>
  </div>`;
}

function readRange(container, id, digits) {
  const el = container.querySelector(vizIdSelector(`${id}`));
  setRangeFill(el);
  const v = Number(el.value);
  container.querySelector(vizIdSelector(`${id}-val`)).textContent = v.toFixed(digits);
  return v;
}

const fmtSigned = (v) => (v < 0 ? "−" : "") + Math.abs(v).toFixed(2);

function mountBellmanBackup(container) {
  // First run: the board, one slider (risk p) and one action (Bellman sweep). The sampled TD step and
  // the math/γ controls arrive through the "next" chip (see vizTiers) without losing their lesson.
  container.innerHTML = `
    <div class="viz-stage bellman-lab">
      <div class="bellman-board" role="group" aria-label="Three board squares with learned values">
        ${[["go", "Go"], ["safe", "Safe Street"], ["hotel", "Hotel Trap"]].map(([tile, name]) => `<button type="button" class="bellman-tile" data-bellman-tile="${tile}">
          ${window.Illustrations.bellmanTileSvg(tile)}
          <strong>${name}</strong><span class="bellman-value" data-value></span>
          <span class="bellman-track" aria-hidden="true"><span></span><i></i></span>
          <small data-tile-action></small>
        </button>`).join("")}
      </div>
      <div class="bellman-branch" aria-hidden="true">
        <span class="bellman-branch-from">From Safe Street</span>
        <span class="bellman-branch-bar"><span data-branch-win>Win +1</span><span data-branch-hotel>Hotel</span></span>
      </div>
      <div class="bellman-primary">
        <div class="bellman-risk">
          ${rangeHtml("bb-p", "Risk p of landing on the hotel", 0, 1, 0.05, 0.3, 2)}
          <span class="bellman-tip" data-bellman-tip aria-hidden="true"><i></i><span>tipping point</span></span>
        </div>
        <button type="button" id="bb-sweep" class="btn-tactile go pill">Bellman sweep</button>
      </div>
      <p class="viz-insight" role="status"></p>
      <div class="bellman-sample viz-cell" data-viz-tier="1">
        <div class="bellman-sample-row">
          <button type="button" id="bb-td" class="btn-ghost pill">Sample TD step</button>
          ${rangeHtml("bb-alpha", "TD step size α", 0.05, 1, 0.05, 0.5, 2)}
        </div>
        <svg id="bb-targets" viewBox="0 0 340 192" width="100%" role="img" aria-label="Number line of TD and Bellman targets"></svg>
        <div class="viz-legend">
          <span class="viz-legend-item"><svg width="12" height="12"><circle cx="6" cy="6" r="4.5" fill="var(--ink-3)"/></svg>One-sample TD targets (size = probability)</span>
          <span class="viz-legend-item"><svg width="12" height="12"><path d="M6 1 11 6 6 11 1 6Z" fill="var(--accent-solid)"/></svg>Bellman target</span>
          <span class="viz-legend-item"><svg width="12" height="12"><circle cx="6" cy="6" r="4.5" fill="var(--go)"/></svg>V(Safe)</span>
        </div>
      </div>
      <div class="bellman-math viz-cell" data-viz-tier="2">
        ${rangeHtml("bb-gamma", "Discount γ", 0.5, 1, 0.01, 0.9, 2)}
        <p class="bellman-readout tabular" data-bellman-readout></p>
      </div>
      <div class="viz-actions bellman-footer" data-viz-chip-slot>
        <button type="button" id="bb-reset" class="btn-ghost pill" hidden>Reset to 0</button>
      </div>
    </div>`;

  const rng = mulberry32(20261126);
  let V = { go: 0, safe: 0, hotel: 0 };
  let sweeps = 0;
  let token = "go";
  let lastTarget = null;
  let lastAction = "start";
  let goDelta = 0;
  let penalty = -1;
  const tiles = [...container.querySelectorAll("[data-bellman-tile]")];

  const draw = () => {
    const gamma = readRange(container, "bb-gamma", 2);
    const p = readRange(container, "bb-p", 2);
    readRange(container, "bb-alpha", 2);
    const exact = { hotel: penalty, safe: 1 - p + gamma * p * penalty };
    exact.go = gamma * exact.safe;
    const tipping = 1 / (1 - gamma * penalty);
    // The slider's immediate effect lives on the board: the branch split, the tipping tick, and
    // Safe Street's settle marker and tint all move while values only change when you back up.
    container.querySelector("[data-bellman-tip]").style.setProperty("--at", Math.min(1, tipping));
    const branch = container.querySelector(".bellman-branch-bar");
    branch.style.setProperty("--p", p);
    container.querySelector("[data-branch-win]").textContent = p > .85 ? "" : `Win ${Math.round((1 - p) * 100)}%`;
    container.querySelector("[data-branch-hotel]").textContent = p < .15 ? "" : `Hotel ${Math.round(p * 100)}%`;
    container.querySelector(".bellman-lab").dataset.safe = exact.safe >= 0 ? "good" : "bad";
    container.querySelector(vizIdSelector("bb-reset")).hidden = !sweeps && lastTarget === null && lastAction !== "tile"
      && V.go === 0 && V.safe === 0 && V.hotel === 0 && penalty === -1;

    tiles.forEach((tile) => {
      const key = tile.dataset.bellmanTile;
      const value = V[key];
      const track = tile.querySelector(".bellman-track");
      tile.querySelector("[data-value]").textContent = fmtSigned(value);
      tile.querySelector("[data-tile-action]").textContent = {
        go: "Back up Go", safe: "Back up V(Safe)", hotel: penalty === -1 ? "Penalty −1" : "Penalty −0.5",
      }[key];
      tile.classList.toggle("has-token", token === key);
      track.style.setProperty("--amount", Math.abs(value) / 2);
      track.style.setProperty("--at", (exact[key] + 1) / 2);
      track.classList.toggle("is-negative", value < 0);
    });

    const toX = (v) => 24 + ((Math.max(-1.2, Math.min(1.2, v)) + 1.2) / 2.4) * 292;
    const hotelTarget = gamma * V.hotel;
    const bellman = p * gamma * V.hotel + (1 - p);
    const verdict = exact.safe >= 0 ? "worth visiting" : "worse than nothing";
    // One status line carries the diagnostics that used to repeat across two pills and a readout.
    setVizInsight(container, lastAction === "td" && lastTarget !== null
      ? `The sampled outcome gave a TD target of ${fmtSigned(lastTarget)}. The Bellman target averages both outcomes at ${fmtSigned(bellman)}.`
      : lastAction === "tile"
        ? `${{ go: "Go backed up", safe: "Safe Street backed up", hotel: "Hotel penalty changed" }[token]}. The Bellman target for Safe Street is ${fmtSigned(bellman)}.`
        : lastAction === "sweep" && sweeps
          ? `Sweep ${sweeps}: ${goDelta > .005 ? `Go moved by ${goDelta.toFixed(2)}`
            // A synchronous sweep reads last sweep's values, so Go can sit still for one sweep before it moves.
            : Math.abs(V.go - exact.go) < .005 && Math.abs(V.safe - exact.safe) < .005 ? "Go has stopped changing" : "Go has not moved yet, it waits for Safe Street's new value"}. Safe Street is settling at ${fmtSigned(exact.safe)}, ${verdict}.`
          : lastAction === "risk" || lastAction === "gamma"
            ? `At p = ${p.toFixed(2)}, Safe Street settles at ${fmtSigned(exact.safe)}, ${verdict}. It flips at p* = ${tipping.toFixed(2)}.`
            : "All values start at 0. Press Bellman sweep and watch each square back up from its neighbors.");
    // Plain-text twin of the chart and the update rule, so nobody has to read numbers off the SVG.
    container.querySelector("[data-bellman-readout]").textContent =
      `V(Safe) ← (1 − p)(+1) + p γ V(Hotel) = ${(1 - p).toFixed(2)} + ${(p * gamma).toFixed(2)} × ${fmtSigned(V.hotel)} = ${fmtSigned(bellman)}. `
      + `Now V(Safe Street) = ${V.safe.toFixed(2)}. Tipping risk p* = 1 / (1 + ${penalty === -1 ? "" : "0.5 "}γ) = ${tipping.toFixed(2)}.`;
    updateVizChart(container.querySelector(vizIdSelector("bb-targets")), `
      <text x="24" y="28" font-size="16" font-weight="700" fill="var(--accent)">Bellman target ${fmtSigned(bellman)}</text>
      <text x="24" y="52" font-size="16" font-weight="700" fill="var(--go-ink)">V(Safe) ${fmtSigned(V.safe)}</text>
      <line x1="24" y1="112" x2="316" y2="112" stroke="var(--line-strong)" stroke-width="1.5"/>
      ${[-1, 0, 1].map((t) => `<line x1="${toX(t)}" y1="106" x2="${toX(t)}" y2="118" stroke="var(--line-strong)"/>
        <text x="${toX(t)}" y="140" font-size="15" font-weight="600" fill="var(--ink-2)" text-anchor="middle">${t === 0 ? "0" : fmtSigned(t).replace(".00", "")}</text>`).join("")}
      <line visibility="${lastTarget !== null ? "visible" : "hidden"}" x1="${toX(lastTarget ?? 0)}" y1="76" x2="${toX(lastTarget ?? 0)}" y2="148" stroke="var(--warn)" stroke-width="2.5" stroke-linecap="round"/>
      <circle cx="${toX(hotelTarget)}" cy="112" r="${3 + 7 * p}" fill="var(--ink-3)" opacity="0.8"/>
      <circle cx="${toX(1)}" cy="112" r="${3 + 7 * (1 - p)}" fill="var(--ink-3)" opacity="0.8"/>
      <path d="M0 -9 9 0 0 9 -9 0Z" transform="translate(${toX(bellman)} 112)" fill="var(--accent-solid)" stroke="var(--surface)" stroke-width="1.5"/>
      <circle cx="${toX(V.safe)}" cy="112" r="5.5" fill="var(--go)" stroke="var(--surface)" stroke-width="2"/>
      <text x="170" y="178" font-size="15" fill="var(--ink-2)" text-anchor="middle">Value scale (−1.2 to +1.2)</text>`);
  };

  const backUp = (old) => {
    const gamma = Number(container.querySelector(vizIdSelector("bb-gamma")).value);
    const p = Number(container.querySelector(vizIdSelector("bb-p")).value);
    return { hotel: penalty, safe: p * gamma * old.hotel + 1 - p, go: gamma * old.safe };
  };
  container.querySelector(vizIdSelector("bb-sweep")).onclick = () => {
    const before = V.go;
    V = backUp(V);
    goDelta = Math.abs(V.go - before);
    sweeps++;
    lastAction = "sweep";
    draw();
  };
  tiles.forEach((tile) => {
    const key = tile.dataset.bellmanTile;
    tile.onclick = () => {
      if (key === "hotel") penalty = penalty === -1 ? -.5 : -1;
      V[key] = backUp(V)[key];
      token = key;
      lastAction = "tile";
      lastTarget = null;
      draw();
      if (prefersReducedMotion()) return;
      tile.querySelectorAll(".bellman-ripple").forEach((ripple) => ripple.remove());
      const ripple = document.createElement("span");
      ripple.className = "bellman-ripple";
      ripple.setAttribute("aria-hidden", "true");
      // The delayed outer ring (::after) finishes last, so it owns the cleanup.
      ripple.addEventListener("animationend", (event) => { if (event.pseudoElement === "::after") ripple.remove(); });
      setTimeout(() => ripple.remove(), 1000);
      tile.append(ripple);
      const value = tile.querySelector("[data-value]");
      value.getAnimations?.().forEach((animation) => animation.cancel());
      value.animate?.([{ transform: "scale(1.16)" }, { transform: "scale(1)" }],
        { duration: 320, easing: getComputedStyle(tile).getPropertyValue("--spring-snappy").trim() || "ease-out" });
    };
  });
  container.querySelector(vizIdSelector("bb-td")).onclick = () => {
    const gamma = Number(container.querySelector(vizIdSelector("bb-gamma")).value);
    const p = Number(container.querySelector(vizIdSelector("bb-p")).value);
    const alpha = Number(container.querySelector(vizIdSelector("bb-alpha")).value);
    const sq = token;
    let target;
    if (sq === "go") {
      target = 0 + gamma * V.safe;
      token = "safe";
    } else if (sq === "safe") {
      if (rng() < p) {
        target = 0 + gamma * V.hotel;
        token = "hotel";
      } else {
        target = 1;
        token = "go";
      }
    } else {
      target = penalty;
      token = "go";
    }
    V[sq] += alpha * (target - V[sq]);
    lastTarget = target;
    lastAction = "td";
    draw();
  };
  container.querySelector(vizIdSelector("bb-reset")).onclick = () => {
    V = { go: 0, safe: 0, hotel: 0 };
    penalty = -1;
    sweeps = 0;
    token = "go";
    lastTarget = null;
    lastAction = "start";
    draw();
  };
  // Registered before bindVizInputs sets oninput, so the status line knows which slider moved first.
  container.querySelector(vizIdSelector("bb-p")).addEventListener("input", () => { lastAction = "risk"; });
  container.querySelector(vizIdSelector("bb-gamma")).addEventListener("input", () => { lastAction = "gamma"; });
  bindVizInputs(container, draw);
  vizTiers(container, "bellman_backup", ["Try one sampled move", "Show the math and γ"]);
  draw();
}

function mountPolicyBaseline(container) {
  const N = 20, MU_BUY = 3, MU_PASS = 2;
  container.innerHTML = `
    <div class="viz-stage">
      <div class="viz-controls">
        ${rangeHtml("pb-b", "Baseline b", 0, 4, 0.1, 0, 1)}
        <div class="viz-tier-group" data-viz-tier="2">${rangeHtml("pb-pi", "π(BUY) right now", 0.1, 0.9, 0.05, 0.5, 2)}</div>
        <div class="viz-tier-group" data-viz-tier="2">${rangeHtml("pb-sig", "Return noise σ", 0, 2, 0.1, 0.5, 1)}</div>
      </div>
      <div class="viz-actions" data-viz-chip-slot>
        <button type="button" id="pb-snap" class="btn-tactile go pill">Snap b to E[R]</button>
        <button type="button" id="pb-resample" class="btn-ghost pill" data-viz-tier="2">Resample 20 games</button>
      </div>
      <div class="viz-grid">
        <div class="viz-cell">
          <div class="viz-cell-header"><span class="viz-cell-name">20 sampled gradients</span><span id="pb-pill1" class="viz-pill">wrong way: 0 / 20</span></div>
          <svg id="pb-arrows" viewBox="0 0 340 192" width="100%" role="img" aria-label="One gradient arrow per sampled game"></svg>
        </div>
        <div class="viz-cell" data-viz-tier="1">
          <div class="viz-cell-header"><span class="viz-cell-name">Spread vs. baseline</span><span id="pb-pill2" class="viz-pill">std = 1.27</span></div>
          <svg id="pb-curve" viewBox="0 0 340 192" width="100%" role="img" aria-label="Gradient standard deviation as the baseline changes"></svg>
        </div>
      </div>
      <div class="viz-legend">
        <span class="viz-legend-item"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" stroke="var(--go)" stroke-width="3"/></svg>BUY game</span>
        <span class="viz-legend-item"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" stroke="var(--danger)" stroke-width="3"/></svg>PASS game</span>
        <span class="viz-legend-item"><svg width="18" height="6"><line x1="0" y1="3" x2="18" y2="3" stroke="var(--accent-solid)" stroke-width="5"/></svg>Sample mean</span>
      </div>
      <p class="viz-insight" role="status"></p>
    </div>`;

  let seed = 7;
  let draws = [];
  const resample = () => {
    const rng = mulberry32(seed);
    draws = Array.from({ length: N }, () => ({ ua: rng(), u1: rng(), u2: rng() }));
  };

  const draw = () => {
    const b = readRange(container, "pb-b", 1);
    const pi = readRange(container, "pb-pi", 2);
    const sig = readRange(container, "pb-sig", 1);
    const Eg = pi * (1 - pi) * (MU_BUY - MU_PASS);
    const stdAt = (base) => {
      const Eg2 = pi * (1 - pi) ** 2 * (sig ** 2 + (MU_BUY - base) ** 2) + (1 - pi) * pi ** 2 * (sig ** 2 + (MU_PASS - base) ** 2);
      return Math.sqrt(Math.max(0, Eg2 - Eg * Eg));
    };
    const ER = pi * MU_BUY + (1 - pi) * MU_PASS;
    const bStar = (1 - pi) * MU_BUY + pi * MU_PASS;
    setVizInsight(container, `The expected gradient stays at ${Eg.toFixed(2)} as you change the baseline. The spread is smallest at b = ${bStar.toFixed(2)}.`);

    const games = draws.map(({ ua, u1, u2 }) => {
      const buy = ua < pi;
      const z = Math.sqrt(-2 * Math.log(u1 || 1e-12)) * Math.cos(2 * Math.PI * u2);
      const R = (buy ? MU_BUY : MU_PASS) + sig * z;
      return { buy, g: buy ? (1 - pi) * (R - b) : -pi * (R - b) };
    });
    const wrong = games.filter((x) => Math.sign(x.g) === -Math.sign(Eg) && x.g !== 0).length;
    const mean = games.reduce((acc, x) => acc + x.g, 0) / N;
    container.querySelector(vizIdSelector("pb-pill1")).textContent = `wrong way: ${wrong} / ${N}`;
    container.querySelector(vizIdSelector("pb-pill2")).textContent = `std = ${stdAt(b).toFixed(2)}`;

    const ZERO = 170, SCALE = 48, MAXLEN = 150;
    const len = (g) => Math.max(-MAXLEN, Math.min(MAXLEN, g * SCALE));
    let arrows = `<line x1="${ZERO}" y1="10" x2="${ZERO}" y2="168" stroke="var(--line-strong)" stroke-width="1.5"/>`;
    games.forEach((x, i) => {
      const y = 16 + i * 6.4;
      const l = len(x.g);
      const isWrong = Math.sign(x.g) === -Math.sign(Eg) && x.g !== 0;
      const color = x.buy ? "var(--go)" : "var(--danger)";
      const end = ZERO + l, dir = Math.sign(l) || 1;
      arrows += `<g opacity="${isWrong ? 0.4 : 1}">
        <line x1="${ZERO}" y1="${y}" x2="${end - dir * 3}" y2="${y}" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>
        <path visibility="${Math.abs(l) > 4 ? "visible" : "hidden"}" d="M${end} ${y} ${end - dir * 5} ${y - 3} ${end - dir * 5} ${y + 3}Z" fill="${color}"/>
        <path visibility="${isWrong ? "visible" : "hidden"}" d="M${end + dir * 6 - 2.5} ${y - 2.5}l5 5m0 -5l-5 5" stroke="var(--ink-3)" stroke-width="1.4" stroke-linecap="round"/>
      </g>`;
    });
    const mEnd = ZERO + len(mean), mDir = Math.sign(len(mean)) || 1;
    arrows += `
      <line x1="${ZERO}" y1="160" x2="${mEnd - mDir * 4}" y2="160" stroke="var(--accent-solid)" stroke-width="5" stroke-linecap="round"/>
      <path visibility="${Math.abs(len(mean)) > 6 ? "visible" : "hidden"}" d="M${mEnd + mDir * 2} 160 ${mEnd - mDir * 7} 154 ${mEnd - mDir * 7} 166Z" fill="var(--accent-solid)"/>
      <line x1="${ZERO + len(Eg)}" y1="151" x2="${ZERO + len(Eg)}" y2="169" stroke="var(--ink)" stroke-width="1.6" stroke-dasharray="3 2"/>
      <text x="170" y="186" font-size="12.5" fill="var(--ink-2)" text-anchor="middle">mean ${fmtSigned(mean)}, E[g] ${fmtSigned(Eg)} (dashed)</text>`;
    updateVizChart(container.querySelector(vizIdSelector("pb-arrows")), arrows);

    const toX = (base) => 30 + (base / 4) * 290;
    const samples = Array.from({ length: 81 }, (_, i) => (i / 80) * 4);
    const maxStd = Math.max(0.5, ...samples.map(stdAt), Eg);
    const toY = (v) => 158 - (v / maxStd) * 126;
    const pts = samples.map((base) => `${toX(base).toFixed(1)},${toY(stdAt(base)).toFixed(1)}`);
    const sameLine = Math.abs(toX(ER) - toX(bStar)) < 22;
    updateVizChart(container.querySelector(vizIdSelector("pb-curve")), `
      <line x1="30" y1="158" x2="320" y2="158" stroke="var(--line-strong)" stroke-width="1.5"/>
      <polygon points="30,158 ${pts.join(" ")} 320,158" fill="var(--accent-tint)"/>
      <polyline points="${pts.join(" ")}" fill="none" stroke="var(--accent-solid)" stroke-width="2.6"/>
      <line x1="30" y1="${toY(Eg)}" x2="320" y2="${toY(Eg)}" stroke="var(--ink-2)" stroke-width="1.4" stroke-dasharray="5 4"/>
      <text x="316" y="${toY(Eg) - 6}" font-size="12" fill="var(--ink-2)" text-anchor="end">mean step, unchanged</text>
      <line x1="${toX(ER)}" y1="24" x2="${toX(ER)}" y2="158" stroke="var(--ink)" stroke-width="1.4" stroke-dasharray="4 3"/>
      <text x="${toX(ER)}" y="18" font-size="13" font-weight="700" fill="var(--ink)" text-anchor="middle">E[R]</text>
      <line x1="${toX(bStar)}" y1="${sameLine ? 38 : 24}" x2="${toX(bStar)}" y2="158" stroke="var(--ink-3)" stroke-width="1.4" stroke-dasharray="2 3"/>
      <text x="${toX(bStar)}" y="${sameLine ? 34 : 18}" font-size="13" font-weight="700" fill="var(--ink-3)" text-anchor="middle">b*</text>
      <circle cx="${toX(b)}" cy="${toY(stdAt(b))}" r="6" fill="var(--go)" stroke="var(--surface)" stroke-width="2"/>
      <text x="30" y="176" font-size="13" fill="var(--ink-2)" text-anchor="middle">0</text>
      <text x="320" y="176" font-size="13" fill="var(--ink-2)" text-anchor="middle">4</text>
      <text x="175" y="186" font-size="13" fill="var(--ink-2)" text-anchor="middle">Baseline b</text>`);
  };

  container.querySelector(vizIdSelector("pb-resample")).onclick = () => { seed++; resample(); draw(); };
  container.querySelector(vizIdSelector("pb-snap")).onclick = () => {
    const pi = Number(container.querySelector(vizIdSelector("pb-pi")).value);
    container.querySelector(vizIdSelector("pb-b")).value = (Math.round((pi * MU_BUY + (1 - pi) * MU_PASS) * 10) / 10).toFixed(1);
    draw();
  };
  bindVizInputs(container, draw);
  vizTiers(container, "policy_baseline", ["Show the spread curve", "Change the policy and noise"]);
  resample();
  draw();
}

function mountRewardShaping(container) {
  const PLANS = {
    A: { name: "Plan A: Buy then win", cash: [8, 2, 3, 5, 7], nw: [8, 8, 9, 11, 14], outcome: 1 },
    B: { name: "Plan B: Hoard cash", cash: [8, 8, 9, 9, 8], nw: [8, 8, 9, 9, 8], outcome: -1 },
  };
  const MODES = [["sparse", "Sparse"], ["naive", "Naive cash bonus"], ["potential", "Potential shaping"]];
  let mode = "naive";
  let preferred;
  container.innerHTML = `
    <div class="viz-stage">
      <div class="viz-actions viz-seg" role="group" aria-label="Reward design">
        ${MODES.map(([id, label]) => `<button type="button" class="btn-ghost pill" data-rs-mode="${id}" aria-pressed="${id === mode}">${label}</button>`).join("")}
      </div>
      <div class="viz-controls">
        ${rangeHtml("rs-c", "Cash bonus c per step", 0, 1, 0.05, 0.6, 2)}
        ${rangeHtml("rs-k", "Potential scale k", 0, 2, 0.1, 0.5, 1)}
        <div class="viz-tier-group" data-viz-tier="1">${rangeHtml("rs-gamma", "Discount γ", 0.8, 1, 0.01, 0.95, 2)}</div>
      </div>
      <div class="viz-grid">
        <div class="viz-cell" data-viz-tier="1">
          <div class="viz-cell-header"><span class="viz-cell-name">Reward per step</span><span class="viz-pill-row"><span id="rs-ga" class="viz-pill">Plan A G₀ = 1.41</span><span id="rs-gb" class="viz-pill">Plan B G₀ = 1.90</span></span></div>
          <svg id="rs-steps" viewBox="0 0 340 192" width="100%" role="img" aria-label="Per-step rewards for both plans"></svg>
        </div>
        <div class="viz-cell">
          <div class="viz-cell-header"><span class="viz-cell-name">Which plan does the bot prefer?</span><span id="rs-prefer" class="viz-pill">Prefers: Plan A</span></div>
          <svg id="rs-compare" viewBox="0 0 340 192" width="100%" role="img" aria-label="Discounted return of each plan"></svg>
        </div>
      </div>
      <div class="viz-legend" data-viz-tier="1">
        <span class="viz-legend-item"><svg width="12" height="12"><rect width="12" height="12" rx="3" fill="var(--ink-3)"/></svg>Sparse win/loss</span>
        <span class="viz-legend-item"><svg width="12" height="12"><rect width="12" height="12" rx="3" fill="var(--warn)"/></svg>Cash bonus</span>
        <span class="viz-legend-item"><svg width="12" height="12"><rect width="12" height="12" rx="3" fill="var(--accent-solid)"/></svg>Potential shaping F</span>
        <span class="viz-legend-item" data-viz-tier="1">Numbers under bars: cash / net worth</span>
      </div>
      <p class="viz-insight" role="status"></p>
    </div>`;

  const rewardsFor = (plan, c, k, gamma) => {
    const phi = plan.nw.map((n) => (k * n) / 10).concat(0);
    return plan.cash.map((cash, t) => {
      const sparse = t < 4 ? 0 : plan.outcome;
      let extra = 0;
      if (mode === "naive" && cash >= 8) extra = c;
      if (mode === "potential") extra = gamma * phi[t + 1] - phi[t];
      return { sparse, extra };
    });
  };
  const discounted = (steps, gamma, withExtra = true) => steps.reduce((acc, r, t) => acc + gamma ** t * (r.sparse + (withExtra ? r.extra : 0)), 0);

  const draw = () => {
    const c = readRange(container, "rs-c", 2);
    const k = readRange(container, "rs-k", 1);
    const gamma = readRange(container, "rs-gamma", 2);
    container.querySelector(vizIdSelector("rs-c-group")).hidden = mode !== "naive";
    container.querySelector(vizIdSelector("rs-k-group")).hidden = mode !== "potential";
    container.querySelectorAll("[data-rs-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.rsMode === mode)));

    const steps = { A: rewardsFor(PLANS.A, c, k, gamma), B: rewardsFor(PLANS.B, c, k, gamma) };
    const G = { A: discounted(steps.A, gamma), B: discounted(steps.B, gamma) };
    const sparseG = { A: discounted(steps.A, gamma, false), B: discounted(steps.B, gamma, false) };
    container.querySelector(vizIdSelector("rs-ga")).textContent = `Plan A G₀ = ${G.A.toFixed(2)}`;
    container.querySelector(vizIdSelector("rs-gb")).textContent = `Plan B G₀ = ${G.B.toFixed(2)}`;
    const winner = Math.abs(G.B - G.A) < 1e-9 ? "tie" : G.B > G.A ? "B" : "A";
    const explanation = winner === "tie" ? "Both plans earn the same discounted return at these settings."
      : mode === "potential" ? "Potential shaping shifts both returns by the same amount, so the plan that wins still leads."
      : winner === "B" ? "The cash bonus makes hoarding score higher even though that plan loses the game."
      : "The plan that wins also earns the higher discounted return.";
    setVizInsight(container, explanation);
    const pill = container.querySelector(vizIdSelector("rs-prefer"));
    pill.textContent = winner === "tie" ? "Plans tie" : winner === "B" ? "Prefers: Plan B (reward hack)" : "Prefers: Plan A";
    pill.classList.toggle("danger", winner === "B");
    pill.classList.toggle("go", winner === "A");
    if (preferred && winner !== preferred) {
      pill.classList.remove("check-pop");
      void pill.offsetWidth;
      pill.classList.add("check-pop");
    }
    preferred = winner;

    const extraColor = mode === "potential" ? "var(--accent-solid)" : "var(--warn)";
    const UNIT = 16, CLAMP = 26;
    const h = (v) => Math.min(CLAMP, Math.abs(v) * UNIT);
    let svg = "";
    [["A", 38, 78], ["B", 114, 154]].forEach(([key, base, numY]) => {
      const plan = PLANS[key];
      svg += `<text x="6" y="${base + 5}" font-size="14" font-weight="700" fill="var(--ink-2)">${key}</text>
        <line x1="24" y1="${base}" x2="330" y2="${base}" stroke="var(--line-strong)"/>`;
      steps[key].forEach((r, t) => {
        const x = 48 + t * 56;
        let up = base, down = base, bars = "";
        [[r.sparse, "var(--ink-3)"], [r.extra, extraColor]].forEach(([v, color]) => {
          const hh = h(v);
          if (v > 0) { up -= hh; bars += `<rect x="${x}" y="${up}" width="22" height="${hh}" rx="3" fill="${color}"/>`; }
          else { bars += `<rect x="${x}" y="${down}" width="22" height="${hh}" rx="3" fill="${color}"/>`; down += hh; }
        });
        const tip = mode === "potential" && key === "A" && t === 4
          ? `The ${fmtSigned(r.extra)} here is the potential being paid back when the game ends. That's the telescoping in action.` : "";
        svg += `<g><title>${tip}</title><rect x="${x - 4}" y="${base - CLAMP - 4}" width="30" height="${2 * CLAMP + 8}" fill="transparent"/>${bars}</g>`;
        svg += `<text x="${x + 11}" y="${numY}" font-size="11" fill="var(--ink-2)" text-anchor="middle">${plan.cash[t]} / ${plan.nw[t]}</text>`;
        if (t === 4) {
          const fy = r.sparse > 0 ? up - 4 : base - 6;
          const fx = x + 26;
          svg += `<path d="M${fx} ${fy}v-14l9 3.5-9 3.5" stroke="${r.sparse > 0 ? "var(--go)" : "var(--danger)"}" stroke-width="1.8" stroke-linejoin="round" fill="${r.sparse > 0 ? "var(--go)" : "var(--danger)"}"/>`;
        }
      });
    });
    [0, 1, 2, 3, 4].forEach((t) => { svg += `<text x="${59 + t * 56}" y="178" font-size="12" fill="var(--ink-2)" text-anchor="middle">t=${t}</text>`; });
    updateVizChart(container.querySelector(vizIdSelector("rs-steps")), svg);

    const toX = (v) => 30 + ((Math.max(-2, Math.min(4, v)) + 2) / 6) * 290;
    const zero = toX(0);
    const bar = (key, y, color) => {
      const x0 = Math.min(zero, toX(G[key])), w = Math.abs(toX(G[key]) - zero);
      const gx0 = Math.min(zero, toX(sparseG[key])), gw = Math.abs(toX(sparseG[key]) - zero);
      const labelX = G[key] >= 0 ? Math.min(toX(G[key]) + 6, 300) : Math.max(toX(G[key]) - 6, 40);
      return `<text x="30" y="${y - 8}" font-size="12.5" font-weight="700" fill="var(--ink-2)">${PLANS[key].name}</text>
        <rect x="${gx0}" y="${y}" width="${gw}" height="24" rx="5" fill="var(--line)"/>
        <rect x="${x0}" y="${y + 5}" width="${w}" height="14" rx="4" fill="${color}"/>
        <text x="${labelX}" y="${y + 17}" font-size="14" font-weight="700" fill="var(--ink)" text-anchor="${G[key] >= 0 ? "start" : "end"}">${fmtSigned(G[key])}</text>`;
    };
    const SB = [0, 1, 2, 3, 4].reduce((acc, t) => acc + gamma ** t, 0);
    const modeLine = mode === "naive"
      ? `Flips when c > ${((2 * gamma ** 4) / (SB - 1)).toFixed(2)}`
      : mode === "potential"
        ? `Shaping adds −Φ(s₀) = −${((k * 8) / 10).toFixed(2)} to both plans`
        : "Only the final win or loss counts.";
    updateVizChart(container.querySelector(vizIdSelector("rs-compare")), `
      ${bar("A", 30, "var(--go)")}
      ${bar("B", 84, "var(--warn)")}
      <line x1="${zero}" y1="18" x2="${zero}" y2="128" stroke="var(--line-strong)" stroke-dasharray="3 3"/>
      <line x1="30" y1="128" x2="320" y2="128" stroke="var(--line-strong)" stroke-width="1.5"/>
      ${[-2, -1, 0, 1, 2, 3, 4].map((v) => `<line x1="${toX(v)}" y1="124" x2="${toX(v)}" y2="132" stroke="var(--line-strong)"/>
        <text x="${toX(v)}" y="146" font-size="13" fill="var(--ink-2)" text-anchor="middle">${v < 0 ? "−" + Math.abs(v) : v}</text>`).join("")}
      <text x="175" y="176" font-size="13" font-weight="700" fill="var(--ink)" text-anchor="middle">${modeLine}</text>`);
  };

  container.querySelectorAll("[data-rs-mode]").forEach((b) => { b.onclick = () => { mode = b.dataset.rsMode; draw(); }; });
  bindVizInputs(container, draw);
  vizTiers(container, "reward_shaping", ["See each step and change the discount"]);
  draw();
}

// Live PyTorch Backend Labs
function chartColor(token) {
  return /^(?:#[0-9a-f]{6}|var\(--[a-z-]+\))$/i.test(token) ? token : "var(--accent-solid)";
}

let sparklineSequence = 0;
function sparklineHtml(seriesList, title, axisCaption = "Training progress") {
  const all = seriesList.flatMap((series) => series.data);
  const min = Math.min(...all, 0), max = Math.max(...all, .01);
  const toY = (value) => 110 - (value - min) / (max - min) * 86;
  const series = seriesList.filter(({ data }) => data.length).map(({ data, color, ...rest }) => ({
    ...rest, color: chartColor(color),
    points: data.map((value, i) => `${(data.length === 1 ? 246 : 18 + i / (data.length - 1) * 228).toFixed(1)},${toY(value).toFixed(1)}`).join(" "),
    end: data.at(-1), y: toY(data.at(-1)),
  }));
  const badges = [...series].sort((a, b) => a.y - b.y);
  badges.forEach((item, i) => {
    item.badgeY = Math.min(110 - (badges.length - i - 1) * 18,
      Math.max(item.y, (badges[i - 1]?.badgeY ?? 6) + 18));
  });
  const lines = series.map(({ points, color, dash, end, y, badgeY }) => {
    const maskId = `sparkline-mask-${++sparklineSequence}`;
    const dashAttr = /^[0-9 ]+$/.test(dash || "") ? `stroke-dasharray="${dash}"` : "";
    return `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="0" y="0" width="300" height="135">
        <polyline class="sparkline-draw" points="${points}" pathLength="1" fill="none" stroke="white" stroke-width="5" stroke-linecap="round"/>
      </mask>
      <polyline points="${points}" mask="url(#${maskId})" fill="none" stroke="${color}" stroke-width="2.3" ${dashAttr}/>
      <circle cx="246" cy="${y}" r="2.8" fill="${color}"/>
      <path d="M246 ${y} L254 ${badgeY}" fill="none" stroke="${color}"/>
      <rect x="254" y="${badgeY - 8}" width="45" height="16" rx="5" fill="var(--surface)" stroke="${color}"/>
      <text class="sparkline-value" x="276.5" y="${badgeY + 3.5}" text-anchor="middle" fill="var(--ink)">${end.toFixed(2)}</text>`;
  }).join("");
  const legend = series.map(({ label, color, dash }) => `<span class="viz-legend-item">
    <svg width="16" height="6" aria-hidden="true"><line x1="0" y1="3" x2="16" y2="3" stroke="${color}" stroke-width="2" ${dash ? 'stroke-dasharray="5 3"' : ""}/></svg>${esc(label)}</span>`).join("");
  return `<div class="viz-cell"><div class="viz-cell-header"><span class="viz-cell-name">${esc(title)}</span></div>
    <svg class="sparkline" viewBox="0 0 300 134" width="100%" role="img" aria-label="${esc(title)}">
      <line x1="18" y1="110" x2="246" y2="110" stroke="var(--line-strong)"/>
      <line x1="18" y1="67" x2="246" y2="67" stroke="var(--line-strong)" stroke-dasharray="3 4" opacity=".6"/>
      ${lines}
      <text x="18" y="16" font-size="11.5" fill="var(--ink-2)">${max.toFixed(2)}</text>
      <text x="18" y="127" font-size="11.5" fill="var(--ink-2)">${min.toFixed(2)}</text>
      <text x="132" y="127" text-anchor="middle" font-size="11.5" fill="var(--ink-2)">${esc(axisCaption)}</text>
    </svg><div class="viz-legend">${legend}</div></div>`;
}

function labVerdict(data) {
  const fixed = (value) => Number.isFinite(value) ? value.toFixed(3) : "Unavailable";
  const percent = (value) => Number.isFinite(value) ? (value * 100).toFixed(1) + "%" : "Unavailable";
  const final = (series) => series?.at(-1);
  let headline, stats, takeaway, winner;
  let tone = "info";
  switch (data.lab_type) {
    case "gridworld": {
      const td = final(data.err_td), mc = final(data.err_mc);
      const result = td < mc ? "TD(0) ended with less error" : mc < td ? "Monte Carlo ended with less error" : "Both methods ended with the same error";
      stats = [["TD(0) final RMSE", fixed(td)], ["Monte Carlo final RMSE", fixed(mc)]];
      headline = Number.isFinite(td) && Number.isFinite(mc) ? result : "Final error comparison";
      winner = td < mc ? 0 : mc < td ? 1 : undefined;
      tone = winner === undefined ? "info" : "success";
      takeaway = "Lower RMSE means the estimate is closer to the true value.";
      break;
    }
    case "probes_4_5":
      headline = "How close did the probes get to +1?";
      stats = [["Probe 4 final reward", fixed(final(data.probe4))], ["Probe 5 final reward", fixed(final(data.probe5))]];
      takeaway = "Compare the two final rewards to the +1 optimum, then check whether Probe 5 favors a different action in each state.";
      break;
    case "ppo_epoch_drift": {
      const peak = (epochs) => Math.max(...epochs.map((epoch) => epoch.max_r));
      const clipped = peak(data.runs.clipped), unclipped = peak(data.runs.unclipped);
      stats = [["Clipped peak ratio", fixed(clipped)], ["Unclipped peak ratio", fixed(unclipped)]];
      headline = clipped < unclipped ? "Clipping reduced the peak ratio" : "Clipping did not reduce the peak ratio";
      winner = clipped < unclipped ? 0 : undefined;
      tone = winner === undefined ? "info" : "success";
      takeaway = clipped < unclipped
        ? "Clipping kept the largest increase in action probability smaller across these epochs."
        : "In this run the clipped policy reached a peak ratio at least as high as the unclipped policy.";
      break;
    }
    case "ppo_bug_lab": {
      tone = "warn";
      headline = "What the PPO bug changes";
      stats = [["Healthy final return", fixed(final(data.healthy.mean_return))], ["Bugged final return", fixed(final(data.broken.mean_return))]];
      const explanations = {
        bug_same_logp: "Comparing the policy to itself keeps the probability ratio at one and hides how much the policy changed.",
        bug_no_mask_recompute: "Dropping the legal-action mask changes the action probabilities used for the update.",
        bug_flipped_entropy: "Reversing the entropy bonus encourages the policy to narrow its choices.",
        bug_zero_trunc_bootstrap: "Treating a time limit like a terminal state drops the value of rewards the agent could still earn.",
      };
      takeaway = explanations[data.bug] || "Compare the healthy and bugged runs to see how the change affects training.";
      break;
    }
    case "rent_race": {
      const matches = Object.entries(data.evals).filter(([name]) => name.endsWith(" vs Random"));
      matches.sort(([, a], [, b]) => b.mean - a.mean);
      if (!matches.length) return "";
      const [[name, best], runnerUp] = matches;
      const displayName = (match) => match.split(" vs ")[0].replaceAll("_", " ");
      stats = [[displayName(name) + " vs Random", percent(best.mean)]];
      if (runnerUp) stats.push([displayName(runnerUp[0]) + " vs Random", percent(runnerUp[1].mean)]);
      const tied = runnerUp?.[1].mean === best.mean;
      headline = tied ? "Strategies tied against Random" : `${displayName(name)} led against Random`;
      winner = tied ? undefined : 0;
      tone = tied ? "info" : "success";
      takeaway = tied ? "The two strategies tied against the same random opponent."
        : "The leading strategy won the largest share of held-out games against the random opponent.";
      break;
    }
    default:
      return "";
  }
  const icon = { success: "checkCircle", warn: "alert", info: "info" }[tone];
  return `<section class="lab-verdict tone-${tone}" aria-label="${esc(headline)}">
    <strong class="verdict-headline"><span aria-hidden="true">${sizedIcon(icon, 20)}</span>${esc(headline)}</strong>
    <dl class="viz-stats">${stats.map(([label, value], i) => `<div><dt>${esc(label)}</dt><dd${i === winner ? ' class="is-winning"' : ""}>${esc(value)}</dd></div>`).join("")}</dl>
    <p>${esc(takeaway)}</p>
  </section>`;
}

function renderLabResult(data, outEl) {
  if (data.lab_type === "gridworld") {
    const arrows = ["↑", "→", "↓", "←"];
    const heatTone = (v) => v >= .7 ? "pos-2" : v >= .25 ? "pos-1" : v >= -.1 ? "zero" : v >= -.6 ? "neg-1" : "neg-2";
    const grids = ["10", "50", "400"].map((ep) => {
      const snap = data.snapshots[ep];
      const cells = snap.V.map((v, i) => {
        const lbl = i === 15 ? "GOAL" : (i === 5 || i === 11 ? "TRAP" : arrows[snap.arrows[i]]);
        return `<div class="gw-tile" style="background:${bg(v)}; color:${fg};"><span>${lbl}</span><small>${v.toFixed(2)}</small></div>`;
      }).join("");
      return `<div class="viz-cell"><div class="viz-cell-header"><span class="viz-cell-name">Episode ${ep}</span></div><div class="gw-grid">${cells}</div></div>`;
    }).join("");
    outEl.innerHTML = `<div class="gw-row">${grids}</div><div class="lab-chart-followup">${sparklineHtml([
      { label: "Monte Carlo RMSE", data: data.err_mc, color: "var(--warn)" },
      { label: "TD(0) RMSE", data: data.err_td, color: "var(--accent-solid)" },
    ], "Random walk RMSE: MC vs. TD(0)")}</div>`;
  }
  if (data.lab_type === "probes_4_5") {
    outEl.innerHTML = `<div class="viz-grid">
      ${sparklineHtml([{ label: "Probe 4", data: data.probe4, color: "var(--accent-solid)" }, { label: "Probe 5", data: data.probe5, color: "var(--go)" }], "REINFORCE + baseline (optimal = +1.0)")}
      <div class="viz-cell"><div class="viz-cell-header"><span class="viz-cell-name">Probe 5 policy by state</span></div>
        <p class="lab-probe-policy"><code>obs = -1</code> → <strong>P(a₀) = ${esc(data.p_neg[0])}</strong>, P(a₁) = ${esc(data.p_neg[1])}</p>
        <p class="lab-probe-policy"><code>obs = +1</code> → P(a₀) = ${esc(data.p_pos[0])}, <strong>P(a₁) = ${esc(data.p_pos[1])}</strong></p>
      </div></div>`;
  }
  if (data.lab_type === "ppo_epoch_drift") {
    const block = (title, epochs, col) => {
      const mx = Math.max(...epochs.flatMap((e) => e.counts), 1);
      const cols = epochs.map((ep, idx) => {
        const bars = ep.counts.map((c, bi) => { const h = (c / mx) * 68; return `<rect x="${4 + bi * 9}" y="${76 - h}" width="7" height="${h}" rx="2" fill="${chartColor(col)}"/>`; }).join("");
        return `<div class="viz-cell"><div class="viz-cell-header"><span class="viz-cell-name">Epoch ${idx + 1}</span><span class="viz-pill ${ep.clipfrac > 0.25 ? "clipped" : ""}">clip ${esc(ep.clipfrac)}</span></div><svg viewBox="0 0 152 82" width="100%">${bars}<line x1="76" y1="0" x2="76" y2="78" stroke="var(--ink)" stroke-dasharray="3 2"/></svg></div>`;
      }).join("");
      return `<p class="lab-epoch-heading">${esc(title)}</p><div class="lab-epoch-grid">${cols}</div>`;
    };
    outEl.innerHTML = block("Unclipped policy gradient (ratios drift off-policy)", data.runs.unclipped, "var(--danger)") +
                      block(`PPO clipped (ε = ${data.eps}, anchored near r = 1)`, data.runs.clipped, "var(--accent-solid)");
  }
  if (data.lab_type === "ppo_bug_lab") {
    const keys = [
      ["mean_return", "Episode return (truth)"],
      ["approx_kl", "Approx KL"],
      ["clip_fraction", "Clip fraction"],
      ["entropy", "Policy entropy"],
      ["value_loss", "Value loss"],
      ["explained_variance", "Explained variance"],
    ];
    outEl.innerHTML = `<div class="diag-grid">${keys.map(([k, t]) =>
      sparklineHtml([{ label: "Healthy", data: data.healthy[k], color: "var(--go)" }, { label: data.bug, data: data.broken[k], color: "var(--danger)", dash: "5 3" }], t)
    ).join("")}</div>`;
  }
  if (data.lab_type === "rent_race") {
    const rows = Object.entries(data.evals).map(([name, ev]) =>
      `<tr><td><strong>${esc(name)}</strong></td><td><strong>${(ev.mean * 100).toFixed(1)}% ± ${(ev.ci * 100).toFixed(1)}%</strong></td><td>${(ev.seat0 * 100).toFixed(1)}%</td><td>${(ev.seat1 * 100).toFixed(1)}%</td></tr>`
    ).join("");
    outEl.innerHTML = `
      <div class="viz-grid">
        ${sparklineHtml([
          { label: "sparse", data: data.curves.sparse.shaped_return, color: "var(--accent-solid)" },
          { label: "naive_hoard", data: data.curves.naive_hoard.shaped_return, color: "var(--danger)" },
          { label: "potential_nw", data: data.curves.potential_nw.shaped_return, color: "var(--go)" },
        ], "Shaped training return")}
        ${sparklineHtml([
          { label: "sparse", data: data.curves.sparse.win_rate, color: "var(--accent-solid)" },
          { label: "naive_hoard", data: data.curves.naive_hoard.win_rate, color: "var(--danger)" },
          { label: "potential_nw", data: data.curves.potential_nw.win_rate, color: "var(--go)" },
        ], "True win rate vs. random")}
      </div>
      <div class="viz-cell lab-chart-followup">
        <div class="viz-cell-header"><span class="viz-cell-name">Held-out tournament (160 games, swapped seats)</span></div>
        <table class="eval-table">
          <thead><tr><th>Matchup</th><th>Win rate (95% CI)</th><th>Seat 0</th><th>Seat 1</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }
  outEl.insertAdjacentHTML("afterbegin", labVerdict(data));
}

function ratingButtonsHtml(card, withPrompt = true) {
  const p = { "0": "<10m", "3": "1d", "4": "1d", "5": "4d", ...(card.interval_previews || {}) };
  const items = [
    ["0", "Again", p["0"]],
    ["3", "Hard", p["3"]],
    ["4", "Good", p["4"]],
    ["5", "Easy", p["5"]],
  ];
  // Every button names its next interval, Good included, even when two buttons share one.
  const previews = items;
  return `
    ${withPrompt ? `<p class="rate-prompt">How well did you recall this?</p>` : ""}
    <div class="rate-grid" role="group" aria-label="How well did you recall this?">
      ${previews.map(([q, lbl, iv]) => `
        <button class="rate-btn" data-q="${q}">
          <span class="rate-btn-label">${lbl}</span>
          <span class="rate-btn-int">${esc(iv)}</span>
        </button>`).join("")}
    </div>`;
}

// VIEW 2: Distraction-Free Lesson Player
function renderHints(stepId, hints) {
  const n = state.hintState[stepId] || 0;
  const shown = hints.slice(0, n).map(([lbl, txt], i) =>
    `<div class="hint-item"><strong>Hint ${i + 1}</strong> ${txt.includes("\n") ? `<pre>${esc(txt)}</pre>` : mdToHtml(txt, true)}</div>`
  ).join("");
  const btn = n < hints.length
    ? `<button id="btn-next-hint" class="btn-ghost flush">${ICONS.hint} Hint ${n + 1} of ${hints.length}</button>`
    : "";
  return `<div class="hint-block">${btn}${shown}</div>`;
}

function renderUnitSprintHtml(districtId) {
  const pack = (state.data.srs.unit_packs && state.data.srs.unit_packs[districtId]) || [];
  if (!pack.length) return "";
  if (!state.unitSprint[districtId]) {
    state.unitSprint[districtId] = { idx: 0, revealed: false, done: false, cards: [...pack], reviewed: new Set() };
  }
  const sp = state.unitSprint[districtId];
  if (sp.done || sp.idx >= pack.length) {
    return `
      <div class="unit-sprint-box">
        <div style="display:flex; align-items:center; gap:12px;">
          ${mascotHtml("proud", 44)}
          <div>
            <div class="unit-sprint-title">Unit card review complete</div>
            <div style="font-size:13.5px; color:var(--ink-2);">All ${pack.length} cards scheduled.</div>
          </div>
        </div>
      </div>`;
  }
  const c = sp.cards[sp.idx];
  const isInterleaved = c.module !== districtId;
  return `
    <div class="unit-sprint-box" id="unit-sprint-box">
      <div class="unit-sprint-head">
        <span class="unit-sprint-title">${isInterleaved ? "Mixed review" : "Quick card review"}</span>
      </div>
      ${recallDeckHtml({
        card: c, index: sp.idx, total: sp.cards.length, remaining: sp.cards.length - sp.idx,
        upcoming: sp.cards.slice(sp.idx + 1, sp.idx + RECALL_STACK_MAX), revealed: sp.revealed,
        combo: sp.combo || 0, xp: sp.xp || 0, mood: sp.mood || "thinking", compact: true,
        ids: { reveal: "btn-unit-sprint-reveal", slot: "unit-sprint-slot", actions: "unit-sprint-actions" },
        tag: `<span class="street-tag"><span class="street-dot" style="background:${colorHex(c.unit_color)};"></span>${esc(c.chapter || c.street)}</span>`,
      })}
    </div>`;
}

function bindUnitSprint(districtId) {
  const box = document.getElementById("unit-sprint-box");
  if (!box) return;
  const sp = state.unitSprint[districtId];
  const card = sp.cards[sp.idx];
  const rerender = (focus) => {
    const host = document.getElementById("unit-sprint-host");
    if (!host) return;
    renderPreserving(host, renderUnitSprintHtml(districtId), ".drill-hud .progress-fill");
    renderMath(host);
    bindUnitSprint(districtId);
    markRecallRefill(host);
    if (focus) host.querySelector("#btn-unit-sprint-reveal")?.focus({ preventScroll: true });
  };
  const rate = (b, event) => guarded(b, async () => {
    primeAudio();
    const q = Number(b.dataset.q);
    const res = await api("/api/srs/rate", { card_id: card.card_id, quality: q });
    state.data = res.state;
    if (!sp.reviewed.has(card.card_id)) {
      sp.reviewed.add(card.card_id);
      countCardReview();
    }
    if (q >= 3) recordLessonXp(res.xp);
    recallFeedback(sp, b, q, res.xp);
    const fling = captureRecallFling(b.closest(".recap-front"), q, q === 0 ? sp.cards.length - sp.idx : sp.cards.length - sp.idx - 1);
    sp.idx = nextRecallIndex(sp.cards, sp.idx, q);
    sp.revealed = false;
    if (sp.idx >= sp.cards.length) sp.done = true;
    rerender(true);
    playRecallFling(document.getElementById("unit-sprint-host"), fling);
    renderTopbar();
    syncProgressToSupabase();
  });
  const rev = document.getElementById("btn-unit-sprint-reveal");
  if (rev) {
    rev.onclick = () => {
      if (state.inFlight) return;
      primeAudio();
      playSound("tap");
      sp.revealed = true;
      revealRecallCard(box, card, { slotId: "unit-sprint-slot", actionsId: "unit-sprint-actions", onRate: rate });
    };
  } else {
    box.querySelectorAll(".rate-btn").forEach((b) => { b.onclick = (event) => rate(b, event); });
  }
}

function betKey(stepId) {
  return "bet_" + draftKey({ id: stepId }).slice("draft_".length);
}

function readBet(stepId) {
  try {
    const bet = JSON.parse(prefGet(betKey(stepId)));
    return typeof bet?.choice === "string" && typeof bet.reason === "string" ? bet : null;
  } catch (_) {
    return null;
  }
}

// A finished bet stays editable: changes save in this browser and the step is not completed again, so no XP.
function betHtml(step) {
  const saved = readBet(step.id);
  const done = isStepDone(step.id);
  return `
    <fieldset id="bet-options" class="bet-options" ${done ? 'aria-describedby="bet-edit-note"' : ""}>
      <legend class="bet-prompt">${mdToHtml(step.prompt, true)}</legend>
      <div class="choice-list bet-choices">${step.options.map((option, i) => `
        <label class="choice-tile bet-tile">
          <input class="bet-radio" type="radio" name="opening-bet" value="${i}" ${option === saved?.choice ? "checked" : ""}>
          <span class="bet-tile-text">${esc(option)}</span>
        </label>`).join("")}</div>
      <details class="bet-reason-wrap" ${saved?.reason ? "open" : ""}>
        <summary>Add a reason</summary>
        <input id="bet-reason" class="text-field bet-reason" type="text" maxlength="200"
          aria-label="Your reason" placeholder="We’ll show it to you at the end of the unit"
          value="${esc(saved?.reason)}">
      </details>
    </fieldset>`;
}

function saveBet(step, options) {
  const selected = options.querySelector('input[type="radio"]:checked');
  if (!selected) return false;
  const choice = step.options[Number(selected.value)];
  const reason = (options.querySelector("#bet-reason")?.value || "").trim().slice(0, 200);
  if (!prefSet(betKey(step.id), JSON.stringify({ choice, reason }))) {
    toast("Your browser couldn't save this bet. Enable local storage and try again.", "error");
    return false;
  }
  return true;
}

// Editing a finished bet: every change is saved on the spot and confirmed in the status line under the choices.
function bindBetEditing(step, options) {
  const ack = document.getElementById("bet-ack");
  const saved = () => {
    if (!saveBet(step, options) || !ack) return;
    ack.textContent = "Bet updated.";
    ack.hidden = false;
  };
  options.querySelectorAll(".bet-radio").forEach((radio) => { radio.onchange = saved; });
  const reason = options.querySelector("#bet-reason");
  if (reason) reason.onchange = saved;
}

function betRevealHtml(step) {
  if (!step.bet_step_id || !step.bet_reveal_md) return "";
  const bet = readBet(step.bet_step_id);
  // The page heading names the debrief; the card carries a label, not a second heading.
  return `<section class="bet-reveal" aria-label="Opening bet reveal">
    <p class="bet-reveal-label">Your opening bet</p>
    ${bet
      ? `<div class="bet-reveal-summary"><p>At the start of this unit you bet: <strong>${esc(bet.choice)}</strong></p>
        <span class="bet-answer">Answer: ${esc(step.bet_answer)}</span></div>
        ${bet.reason ? `<blockquote>${esc(bet.reason)}</blockquote>` : ""}`
      : `<p>Opening bet answer: <strong>${esc(step.bet_answer)}</strong></p>`}
    <div class="prose">${mdToHtml(step.bet_reveal_md)}</div>
  </section>`;
}

// Decorative emerald-cut crystal that marks each debrief page. Fixed colours per page (game objects never
// follow the palette), ink outline in its own darkest tone, one hard shadow down-right, one highlight.
const CRYSTAL_TONES = {
  bet: { hi: "#ffd98a", base: "#f4b23e", side: "#d98a12", deep: "#b86d06", ink: "#7a4304" },
  cards: { hi: "#a8e0ff", base: "#4fb4ee", side: "#2389c9", deep: "#176da6", ink: "#0b4166" },
  notes: { hi: "#d9ccff", base: "#a585f7", side: "#7c56e6", deep: "#6240c8", ink: "#36198a" },
};
function crystalSvg(tone = "bet", size = 40) {
  const c = CRYSTAL_TONES[tone] || CRYSTAL_TONES.bet;
  const outer = "14,6 34,6 42,14 42,34 34,42 14,42 6,34 6,14";
  const band = (points, fill) => `<polygon points="${points}" fill="${fill}"/>`;
  return `<svg class="crystal-svg" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <polygon points="${outer}" transform="translate(3 3)" fill="${c.ink}"/>
    ${band("14,6 34,6 31,13 17,13", c.hi)}${band("34,6 42,14 35,17 31,13", c.hi)}${band("6,14 14,6 17,13 13,17", c.hi)}
    ${band("6,34 6,14 13,17 13,31", c.base)}${band("42,14 42,34 35,31 35,17", c.side)}${band("42,34 34,42 31,35 35,31", c.side)}
    ${band("34,42 14,42 17,35 31,35", c.deep)}${band("14,42 6,34 13,31 17,35", c.deep)}
    <polygon points="17,13 31,13 35,17 35,31 31,35 17,35 13,31 13,17" fill="${c.base}"/>
    <path d="M17 13 14 6M31 13 34 6M35 17 42 14M35 31 42 34M31 35 34 42M17 35 14 42M13 31 6 34M13 17 6 14" stroke="${c.ink}" stroke-width="1.2" stroke-linecap="round"/>
    <polygon points="17,13 31,13 35,17 35,31 31,35 17,35 13,31 13,17" fill="none" stroke="${c.ink}" stroke-width="1.2" stroke-linejoin="round"/>
    <polygon points="${outer}" fill="none" stroke="${c.ink}" stroke-width="2" stroke-linejoin="round"/>
    <path d="M18 18.5h4M18 22v3" stroke="${c.hi}" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function debriefPageHtml(s, part, districtId) {
  if (part === "bet") return betRevealHtml(s) || `<div class="prose"><p>${esc(s.story || "")}</p></div>`;
  if (part === "cards") {
    const review = renderUnitSprintHtml(districtId);
    return review
      ? `<div id="unit-sprint-host" class="debrief-cards">${review}</div>`
      : `<p class="debrief-empty">No unit cards are waiting right now. They come back on your Anki Cards tab.</p>`;
  }
  const items = (s.obsidian_concepts || []).map((c) => `<li>${mdToHtml(c, true)}</li>`).join("");
  return `<section class="debrief-notes" aria-label="Obsidian notes">
    ${items ? `<ul class="debrief-concepts">${items}</ul>` : ""}
    <label class="notes-checkbox"><input id="obsidian-written" type="checkbox" ${prefGet(draftKey(s) + "_notes") === "1" ? "checked" : ""}>I wrote my Obsidian notes</label>
  </section>`;
}

function sourcesHtml(sources) {
  if (!Array.isArray(sources) || !sources.length) return "";
  const items = sources.map((src) => {
    if (!src || typeof src.url !== "string" || !/^https:\/\//i.test(src.url)) return "";
    let url;
    try { url = new URL(src.url); } catch (_) { return ""; }
    if (!url.hostname || url.username || url.password) return "";
    return `<li><a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(src.label)}</a>
      ${src.why ? `<p>${esc(src.why)}</p>` : ""}</li>`;
  }).filter(Boolean);
  if (!items.length) return "";
  return `<details class="sources-box">
    <summary>Go deeper (${items.length} primary ${items.length === 1 ? "source" : "sources"})</summary>
    <ul>${items.join("")}</ul>
  </details>`;
}

function leaveLesson() {
  if (state.inFlight || state.lesson?.ratingCard) return;
  playSound("tap");
  const recap = state.lesson && !state.lesson.complete && activeLessonBeat().kind.startsWith("beat_anki");
  if (!recap && !state.lesson?.localSaveFailed && !state.lesson?.localWrite) prefRemove(recoveryKey("lesson"));
  const unlockedNextUnit = state.lesson?.complete && (findNextLesson()?.di ?? -1) > state.districtIdx;
  window.Delight.withViewTransition(() => {
    homeScrolledOnce = !unlockedNextUnit;
    state.view = "map";
    state.lesson = null;
    if (unlockedNextUnit) window.scrollTo({ top: 0, behavior: "instant" });
    render();
    if (!unlockedNextUnit) {
      document.getElementById(`unit-${state.districtIdx}`)?.scrollIntoView({ behavior: "instant", block: "start" });
    }
  }, "leave-lesson");
  if (unlockedNextUnit) setTimeout(celebrateUnitUnlock, prefersReducedMotion() ? 0 : 260);
}

function applyLessonProgress(path, body, step) {
  if (cloudCourse()) return updateCloudProgress(path, body);

  // FastAPI remains authoritative. Project the result until the queued responses arrive.
  const result = path === "/api/quiz" ? quizFeedback(step, body) : {};
  const points = path === "/api/quiz" ? ({ mcq: 20, numeric: 25, poe: 15 })[step.kind]
    : step.kind === "debrief" ? 30 : 10;
  const skip = path === "/api/skip_step";
  const gained = skip || result.correct === false || isStepDone(step.id) ? 0 : boostedXp(points, boostPct());
  if (skip && !isStepFinished(step.id)) {
    const g = state.data.gamification;
    state.data = { ...state.data, gamification: { ...g, completed_events: [...g.completed_events, "skip-" + step.id] } };
  }
  if (gained) {
    const g = state.data.gamification;
    state.data = { ...state.data, gamification: {
      ...g, xp: g.xp + gained, completed_events: [...g.completed_events, "step-" + step.id],
    } };
  }

  const user = userScope();
  const lesson = state.lesson;
  localLessonWrites++;
  const write = api(path, body).then((res) => {
    if (lesson && Number.isFinite(res.xp?.gained)) lesson.gained += res.xp.gained - gained;
    if (res.xp?.unit_token) localBoostReceipts.set(user, (localBoostReceipts.get(user) || 0) + 1);
    if (localLessonWrites !== 1 || cloudCourse() || userScope() !== user || !res.state) return;
    state.data = res.state;
    if (res.xp?.daily_goal_reached || res.xp?.streak_saved_on_ice || res.xp?.quests_won?.length) noteXpRewards({ ...res.xp, unit_token: false });
    if (res.xp?.gained) checkProgressAchievements();
    const receipts = localBoostReceipts.get(user) || 0;
    localBoostReceipts.delete(user);
    for (let i = 0; i < receipts; i++) noteXpRewards({ unit_token: true });
    if (state.view === "mission") {
      renderTopbar();
      const tile = document.querySelector(".lesson-completion-stage .lesson-review-tile");
      if (tile && state.lesson === lesson) tile.textContent = lessonReviewSummary();
      if (state.lesson === lesson && lesson.completionPhase === "quest") updateLessonQuest();
    } else if (state.view === "map") { renderTopbar(); renderMap(); }
    syncProgressToSupabase();
  }).catch(() => {
    if (lesson) {
      lesson.gained -= gained;
      lesson.localSaveFailed = true;
    }
    if (!cloudCourse() && userScope() === user) toast("Progress could not be saved. Try this step again after reconnecting.", "error");
  }).finally(() => {
    localLessonWrites--;
    if (lesson?.localWrite === write) lesson.localWrite = null;
  });
  if (lesson) lesson.localWrite = write;
  return { ...result, xp: { gained, boosted: gained > 0 && boostMultiplier() > 1, mult: boostMultiplier() }, state: state.data };
}

function activeLessonBeat() {
  return state.lesson.beats[state.beatIdx];
}

function recordLessonXp(xp) {
  state.lesson.gained += xp?.gained || 0;
  if (xp?.gained > 0 && (xp.boosted || boostMultiplier() > 1)) state.lesson.boosted = true;
  noteXpRewards(xp);
  checkProgressAchievements();
  if (cloudCourse()) checkBadge("combo", readRecovery(recoveryKey("badge_answer_streak"))?.best || 0);
}

function pulseLessonFooter() {
  const primary = document.getElementById("btn-primary-footer");
  primary.classList.remove("sheen-once");
  void primary.offsetWidth;
  primary.classList.add("sheen-once");
}

// Answers already checked and found wrong for a step, so Check can't resubmit the same miss.
function triedWrong(stepId) {
  state.triedWrong ||= {};
  return (state.triedWrong[stepId] ||= new Set());
}

function numericAnswerValue() {
  const inp = document.getElementById("num-ans");
  if (!inp) return null;
  const raw = inp.value.trim().replace(",", ".");
  return raw && Number.isFinite(Number(raw)) ? raw : "";
}

// Check needs a real, new answer: something selected or typed that wasn't already marked wrong.
function checkBlocked(s) {
  if (s.kind === "mcq") {
    const picked = state.selectedMcq[s.id];
    return picked === undefined || triedWrong(s.id).has(picked);
  }
  if (s.kind === "numeric") {
    const val = numericAnswerValue();
    return val === "" || (val !== null && triedWrong(s.id).has(Number(val)));
  }
  return false;
}

// Submits the active quiz step. Multiple choice calls this straight from a tap (tap = answer);
// typed answers (numeric, predictions) call it from the footer's Check button.
function submitLessonCheck(s) {
  const primary = document.getElementById("btn-primary-footer");
  if (state.inFlight || state.stepFeedback[s.id]?.correct || checkBlocked(s)) return;
  const body = { step_id: s.id };
  const answer = {};
  if (s.kind === "mcq") body.choice = answer.choice = state.selectedMcq[s.id];
  if (s.kind === "numeric") {
    answer.val = document.getElementById("num-ans").value.trim().replace(",", ".");
    body.answer = Number(answer.val);
    if (!answer.val || !Number.isFinite(body.answer)) {
      document.getElementById("num-ans").focus();
      return;
    }
  }
  if (s.kind === "poe") body.prediction = answer.pred = document.getElementById("poe-input").value;
  void maybeAutoBoost();
  const fresh = !isStepDone(s.id);
  // The server records it with the step claim; it still only trusts the client on this.
  body.first_try = fresh && ["mcq", "numeric"].includes(s.kind) && isFirstAttempt(activeLessonBeat());
  const res = applyLessonProgress("/api/quiz", body, s);
  state.stepFeedback[s.id] = { ...answer, correct: res.correct, explanation: res.explanation, reveal_md: res.reveal_md };
  if (!res.correct && s.kind === "mcq") triedWrong(s.id).add(answer.choice);
  if (!res.correct && s.kind === "numeric") triedWrong(s.id).add(body.answer);
  state.combo = res.correct ? state.combo + 1 : 0;
  playSound(res.correct ? "correct" : "miss", state.combo);
  recordLessonXp(res.xp);
  if (s.kind === "mcq") updateMcqTileStates(s, res.correct ? null : answer.choice);
  if (res.correct && s.kind === "poe") document.getElementById("poe-input").disabled = true;
  if (res.correct && s.kind === "numeric") document.getElementById("num-ans").readOnly = true;
  if (["mcq", "numeric"].includes(s.kind)) recordLessonCheck(res.correct, { fresh, quest: true });
  patchQuizFeedback(s);
  if (["mcq", "numeric"].includes(s.kind)) {
    const target = s.kind === "mcq" && res.correct
      ? document.querySelector("#active-beat .choice-tile.correct")
      : document.querySelector("#active-beat .beat-feedback");
    animateLessonCheck(res.correct, target);
  } else {
    kuboReact(document.querySelector("#active-beat .kubo-wrap"), res.correct);
  }
  renderTopbar();
  if (res.correct && s.kind !== "mcq") state.lesson.checkedAt = state.beatIdx;
  renderMissionFooter({ focus: res.correct || document.activeElement === primary });
  if (res.correct) pulseLessonFooter();
  revealLessonFeedback(document.getElementById("active-beat").querySelector(".beat-feedback"));
}

function renderMissionFooter({ focus = false } = {}) {
  const host = document.getElementById("lesson-footer-host");
  if (state.lesson.complete) { host.replaceChildren(); return; }
  const beat = activeLessonBeat();
  const s = beat.step;
  const fb = state.stepFeedback[s.id];
  const hasQuiz = ["mcq", "numeric", "poe"].includes(beat.kind);
  const needsCheck = hasQuiz && !fb?.correct;
  const needsBet = beat.kind === "bet" && !isStepDone(s.id);
  const betOptions = document.getElementById("bet-options");
  const checkedBet = () => betOptions?.querySelector('input[type="radio"]:checked');
  // Multiple choice has no Check button: a tap is the answer, and Continue waits for the right one.
  const tapToAnswer = needsCheck && s.kind === "mcq";
  const disabled = (needsCheck && (tapToAnswer || checkBlocked(s)))
    || (needsBet && !checkedBet())
    || (beat.kind === "beat_check" && microCheckOptions(beat.check).length > 0 && !state.lesson.solvedChecks?.has(state.beatIdx))
    || beat.kind === "beat_anki";
  const isLast = state.beatIdx === state.lesson.beats.length - 1;
  const untried = (beat.kind === "code" && !fb?.passed && !isStepDone(s.id))
    || (beat.kind === "live_lab" && !state.labCache[s.id] && !isStepDone(s.id));
  const label = beat.kind === "beat_anki_intro" ? "Start recall" : tapToAnswer ? (isLast ? "Finish lesson" : "Continue") : needsCheck ? "Check"
    : untried ? (isLast && beat.kind === "code" ? "Skip and finish" : "Skip for now") : isLast ? "Finish lesson" : "Continue";
  const variant = untried ? "secondary" : "go";

  if (!host.firstElementChild) {
    host.innerHTML = `<div class="lesson-footer-bar"><div class="footer-actions">
      <button type="button" id="btn-prev" class="btn-ghost flush">← Back a step</button>
      <nav id="lesson-page-dots" class="page-dots" aria-label="Steps on this page"></nav>
      <button type="button" id="btn-primary-footer"></button>
    </div></div>`;
    document.getElementById("lesson-page-dots").onclick = (event) => {
      const dot = event.target.closest("[data-page-beat]");
      const target = Number(dot?.dataset.pageBeat);
      // Only pages before the current one are buttons, so this can only go back.
      if (!dot || state.inFlight || state.lesson.ratingCard || !(target < state.beatIdx)) return;
      state.beatIdx = target;
      playSound("tap");
      renderTopbar();
      renderMission();
    };
    document.getElementById("btn-prev").onclick = () => {
      if (state.inFlight || state.lesson.ratingCard || !state.beatIdx) return;
      const steps = state.lesson.beats;
      do { state.beatIdx--; } while (state.beatIdx > 0 && steps[state.beatIdx].kind === "beat_anki");
      if (activeLessonBeat().kind === "beat_anki_intro") storeLessonCursor();
      playSound("tap");
      renderTopbar();
      renderMission();
    };
  }
  document.getElementById("btn-prev").disabled = state.beatIdx === 0;
  const dots = document.getElementById("lesson-page-dots");
  dots.innerHTML = pageDotsHtml(state.lesson.beats, state.beatIdx);
  dots.hidden = !dots.firstElementChild;
  const primary = document.getElementById("btn-primary-footer");
  primary.className = "btn-tactile pill sheen-once " + variant;
  primary.textContent = label;
  primary.disabled = disabled;
  primary.hidden = beat.kind === "beat_anki";
  if (needsBet) betOptions.onchange = () => { primary.disabled = !checkedBet(); };
  else if (beat.kind === "bet" && betOptions && betOptions.dataset.editing !== "true") {
    betOptions.dataset.editing = "true";
    bindBetEditing(s, betOptions);
  }
  if (focus && !disabled) primary.focus({ preventScroll: true });

  // Every click counts, including a second click inside the OS double-click window (event.detail 2), which
  // used to be dropped for 300 to 500 ms after each page. A click acts on the beat it was bound for; gated
  // pages keep the button disabled, and step completion is claimed once because the beat has moved on.
  // The one exception: when Check turns into Continue on the same page, the second half of a double click on
  // Check is not a Continue, so the feedback stays readable.
  primary.onclick = (event) => {
    if (primary.disabled || state.inFlight || activeLessonBeat() !== beat) return;
    if (state.lesson.checkedAt === state.beatIdx) {
      state.lesson.checkedAt = null;
      if (event.detail > 1) return;
    }
    void maybeAutoBoost();
    if (needsCheck) {
      if (s.kind !== "mcq") submitLessonCheck(s);
      return;
    }

    if (needsBet) {
      if (!checkedBet() || !saveBet(s, betOptions)) return;
      betOptions.disabled = true;
      const ack = document.getElementById("bet-ack");
      ack.innerHTML = mdToHtml(s.ack || "Interesting guess. Let's find out.", true);
      ack.hidden = false;
      renderMath(ack);
    }

    if (untried && SKIPPABLE_KINDS.has(s.kind) && !isStepFinished(s.id)) {
      // Skipping finishes the lesson for unlocking purposes; the exercise stays open on the path.
      trackEvent("step_skipped", { step_id: s.id });
      applyLessonProgress("/api/skip_step", { step_id: s.id }, s);
      state.lesson.skippedSteps ||= new Set();
      state.lesson.skippedSteps.add(s.id);
    }
    const skippedLab = s.kind === "live_lab" && !state.labCache[s.id];
    if (beat.isLastOfStep && ["bet", "story_concept", "viz", "live_lab", "debrief"].includes(s.kind) && !isStepDone(s.id) && !skippedLab) {
      const res = applyLessonProgress("/api/complete_step", { step_id: s.id }, s);
      prefRemove(beatCheckpointKey(beat));
      recordLessonXp(res.xp);
    } else if (!beat.isLastOfStep && !isStepDone(s.id)) {
      prefSet(beatCheckpointKey(beat), beat.beatIndex + 1);
    }
    if (!isLast) playSound("continue");
    if (hasQuiz && (cloudCourse() || !state.lesson.localWrite) && !state.lesson.localSaveFailed) prefRemove(lessonAnswerKey(s));
    advanceLesson(isLast);
  };
}

function lessonAnswerKey(step) {
  return recoveryKey("answer:" + encodeURIComponent(step.id));
}

function updateMcqTileStates(s, missedChoice = null) {
  const fb = state.stepFeedback[s.id];
  const picked = state.selectedMcq[s.id];
  const options = [...document.querySelectorAll("#active-beat .choice-tile")];
  options.forEach((tile) => {
    const i = Number(tile.dataset.opt);
    tile.classList.remove("selected", "correct", "wrong");
    tile.setAttribute("aria-pressed", String(picked === i));
    const missed = triedWrong(s.id).has(i);
    const correct = fb?.correct && fb.choice === i;
    tile.disabled = Boolean(fb?.correct) || missed;
    if (correct || missed) {
      tile.classList.add(correct ? "correct" : "wrong");
      markGradedTile(tile, correct);
    } else tile.querySelector(".choice-mark")?.remove();
  });
  if (missedChoice !== null) {
    const index = options.findIndex((tile) => Number(tile.dataset.opt) === missedChoice);
    const next = [...options.slice(index + 1), ...options.slice(0, index)].find((tile) => !tile.disabled);
    next?.focus({ preventScroll: true });
  }
}

function quizFeedbackHtml(s, showCombo = false) {
  const fb = state.stepFeedback[s.id];
  if (!fb) return "";
  const label = s.kind === "poe" && fb.correct ? "Takeaway" : fb.correct ? "Correct" : "Try again";
  const detail = fb.reveal_md || fb.explanation || "";
  return `<strong>${label}</strong>${detail ? `<div>${mdToHtml(detail)}</div>` : ""}${showCombo && fb.correct ? lessonComboHtml() : ""}`;
}

function patchQuizFeedback(step) {
  const feedback = document.querySelector("#active-beat .beat-feedback");
  const fb = state.stepFeedback[step.id];
  feedback.innerHTML = quizFeedbackHtml(step, ["mcq", "numeric"].includes(step.kind));
  feedback.hidden = !fb;
  feedback.classList.toggle("ok", Boolean(fb?.correct));
  feedback.classList.toggle("err", Boolean(fb && !fb.correct));
  renderMath(feedback);
}

function calloutHtml(c) {
  const labels = { bridge: "ML / NLP Bridge", warning: "Watch Out", misconception: "Common Myth", obsidian: "Obsidian Notes" };
  // The bridge and Watch Out share one compact editorial voice: the same head (a small tactile 3D object,
  // the label), the same title and text proportions, close to the reading it explains and with no molded
  // box around it. Only the accent changes: the bridge carries the lesson blue, Watch Out the warning amber.
  // A substantial bridge has a page to itself and the same treatment on a wider column.
  if (c.kind === "bridge" || c.kind === "warning") {
    return `<aside class="note-aside ${c.kind}${c.kind === "bridge" && bridgeIsSubstantial(c) ? " is-standalone" : ""}">
      <p class="note-aside-head"><span class="note-aside-icon" aria-hidden="true">${gameObject(c.kind === "bridge" ? "code" : "bolt", 20)}</span><span class="note-badge">${labels[c.kind]}</span></p>
      <strong class="note-aside-title">${esc(c.title)}</strong>
      <div class="prose">${mdToHtml(c.body || c.md)}</div>
    </aside>`;
  }
  return `<div class="note-surface ${esc(c.kind)}">
    <div class="note-surface-head">
      <div class="note-heading-copy">
        <span class="note-badge">${Object.hasOwn(labels, c.kind) ? labels[c.kind] : "Note"}</span>
        <strong class="note-surface-title">${esc(c.title)}</strong>
      </div>
    </div>
    <div class="prose">${mdToHtml(c.body || c.md)}</div>
  </div>`;
}

function microCheckOptions(check) {
  const options = check?.options ?? check?.choices;
  return Array.isArray(options) ? options : [];
}

// One renderer for a check in every state: open, mid-answer, solved, or revisited with Back or after a
// reload. Revisits keep the full question, every choice, the marks and the explanation, and Kubo
// stays beside the question whatever the result.
function microCheckHtml(check, idx, record = null, readOnly = false) {
  const options = microCheckOptions(check);
  const wrong = record?.wrong || new Set();
  const solved = Boolean(record?.correct);
  const picked = record?.picked;
  const mood = solved ? "happy" : picked !== undefined && wrong.has(picked) ? "oops" : "thinking";
  const feedback = picked === undefined ? "" : check.feedback?.[picked] || (solved ? "That's right." : "Not this one. Try another.");
  return `<div class="micro-check${readOnly ? " is-readonly" : ""}" role="group" aria-labelledby="micro-prompt-${idx}">
    <div class="kubo-speech-row micro-prompt-row">
      <span class="micro-kubo">${mascotHtml(mood, 42)}</span>
      <div id="micro-prompt-${idx}" class="kubo-speech-bubble">${mdToHtml(check.question || check.prompt, true)}</div>
    </div>
    <div class="micro-options">${options.map((opt, i) => {
      const isRight = solved && picked === i;
      const isWrong = wrong.has(i);
      const mark = isRight || isWrong
        ? `<span class="choice-mark ${isRight ? "ok" : "miss"}">${sizedIcon(isRight ? "check" : "close", 16, 3)}<span class="sr-only">${isRight ? "Correct answer" : "Not this one"}</span></span>` : "";
      return `<button type="button" class="choice-tile${isRight ? " correct" : isWrong ? " wrong" : ""}"
      data-check-option="${i}" aria-pressed="${picked === i}" ${readOnly || solved || isWrong ? "disabled" : ""} ${i < 3 && !readOnly ? `aria-keyshortcuts="${i + 1}"` : ""}>
      <span class="choice-key" aria-hidden="true">${"ABCD"[i]}</span>
      <span class="micro-option-text">${mdToHtml(opt, true)}</span>${mark}</button>`;
    }).join("")}</div>
    <div class="micro-feedback-row" ${feedback ? "" : "hidden"}><div class="beat-feedback ${solved ? "ok" : feedback ? "err" : ""}" role="status">${feedback ? mdToHtml(feedback, true) : ""}</div></div>
  </div>`;
}

// What the learner answered on a check: this visit first, then the saved answer (not in a fresh review pass).
function checkRecord(beat, idx) {
  const lesson = state.lesson;
  const wrong = lesson.wrongChecks?.get(idx);
  if (lesson.checks.has(idx) || wrong?.size) {
    const picked = lesson.checks.get(idx);
    return { picked, correct: Boolean(lesson.solvedChecks?.has(idx)), wrong: new Set(wrong || []) };
  }
  if (lesson.reviewing && !lesson.direct) return null;
  const saved = (prefGet(checkAnswerKey(beat)) || "").match(/^(\d+):([01])(?::([\d,]*))?$/);
  if (!saved) return null;
  const count = microCheckOptions(beat.check).length;
  const ids = (saved[3] || "").split(",").filter(Boolean).map(Number).filter((n) => n < count);
  return { picked: Number(saved[1]) < count ? Number(saved[1]) : undefined, correct: saved[2] === "1", wrong: new Set(ids) };
}

function storeCheckRecord(beat, idx) {
  const record = checkRecord(beat, idx);
  if (record?.picked === undefined) return;
  prefSet(checkAnswerKey(beat), `${record.picked}:${Number(record.correct)}:${[...record.wrong].join(",")}`);
}

// Graded answers carry a check or a cross plus spoken result text, so the result never relies on colour alone.
function markGradedTile(tile, correct) {
  tile.querySelector(".choice-mark")?.remove();
  tile.insertAdjacentHTML("beforeend", `<span class="choice-mark ${correct ? "ok" : "miss"}">${sizedIcon(correct ? "check" : "close", 16, 3)}<span class="sr-only">${correct ? "Correct answer" : "Not this one"}</span></span>`);
}

function bindMicroCheck(node, beat, idx) {
  const options = [...node.querySelectorAll("[data-check-option]")];
  const kubo = node.querySelector(".micro-kubo");
  const feedbackRow = node.querySelector(".micro-feedback-row");
  const feedback = feedbackRow.querySelector(".beat-feedback");
  const answer = beat.check.correct_index ?? beat.check.correctIndex ?? beat.check.correct;
  const rightOption = typeof answer === "string" && !/^\d+$/.test(answer)
    ? options.findIndex((item) => item.querySelector(".micro-option-text").textContent.trim() === answer)
    : Number(answer);
  const wrongByBeat = state.lesson.wrongChecks ||= new Map();
  if (!wrongByBeat.has(idx)) wrongByBeat.set(idx, new Set(checkRecord(beat, idx)?.wrong || []));
  const wrong = wrongByBeat.get(idx);
  options.forEach((option, i) => {
    option.onclick = () => {
      if (state.beatIdx !== idx || state.lesson.complete || state.lesson.checks.get(idx) === rightOption) return;
      const correct = i === rightOption;
      state.lesson.checks.set(idx, i);
      if (correct) (state.lesson.solvedChecks ||= new Set()).add(idx);
      else wrong.add(i);
      storeCheckRecord(beat, idx);
      void maybeAutoBoost();
      recordLessonCheck(correct);
      primeAudio();
      playSound(correct ? "correct" : "miss", state.lesson.correctChecks);
      options.forEach((item) => {
        if (correct) item.disabled = true;
        if (item === option) {
          item.classList.add(correct ? "correct" : "wrong");
          markGradedTile(item, correct);
          if (!correct) { item.disabled = true; item.classList.add("nudge-shake"); setTimeout(() => item.classList.remove("nudge-shake"), 420); }
        }
        item.setAttribute("aria-pressed", String(item === option));
      });
      // A missed answer is disabled; move focus to the next answer still open so keyboard users are not dropped.
      if (!correct) {
        const after = [...options.slice(i + 1), ...options.slice(0, i)].find((item) => !item.disabled);
        after?.focus({ preventScroll: true });
      }
      feedback.classList.toggle("ok", correct);
      feedback.classList.toggle("err", !correct);
      feedback.innerHTML = mdToHtml(beat.check.feedback?.[i] || (correct ? "That's right." : "Not this one. Try another."), true);
      feedbackRow.hidden = false;
      // Kubo stays beside the question, stationary; only his mood and face answer.
      kuboReact(kubo.firstElementChild, correct);
      if (correct) {
        feedback.insertAdjacentHTML("beforeend", lessonComboHtml());
        option.classList.add("check-pop");
        spawnSparkles(option, 14);
      }
      renderMath(feedback);
      renderTopbar();
      revealLessonFeedback(feedbackRow);
      if (correct) {
        const primary = document.getElementById("btn-primary-footer");
        primary.disabled = false;
        primary.focus({ preventScroll: true });
        pulseLessonFooter();
      }
    };
  });
}

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (state.view !== "mission" || singleKeyShortcutBlocked(event)) return;
  const key = event.key.toLowerCase();
  const optionIndex = ["1", "2", "3", "4"].includes(key) ? Number(key) - 1 : ["a", "b", "c", "d"].indexOf(key);
  if (optionIndex < 0) return;
  const option = document.querySelector(`#active-beat .micro-options [data-check-option="${optionIndex}"]:enabled, #active-beat .choice-tile[data-opt="${optionIndex}"]:enabled`);
  if (option) {
    event.preventDefault();
    option.click();
  }
});

// A quiz step finished in an earlier visit has no feedback in memory after a reload. Its stored
// completion means the right answer was given, so rebuild that view instead of asking again.
function seedQuizFeedback(s) {
  if (state.stepFeedback[s.id] || !isStepDone(s.id) || (state.lesson?.reviewing && !state.lesson?.direct)) return;
  if (s.kind === "mcq" && Number.isInteger(s.correct_index)) {
    state.stepFeedback[s.id] = { choice: s.correct_index, correct: true, explanation: s.explanations?.[s.correct_index] };
    state.selectedMcq[s.id] = s.correct_index;
  } else if (s.kind === "numeric" && Number.isFinite(s.expected)) {
    state.stepFeedback[s.id] = { val: String(s.expected), correct: true, explanation: s.explanation };
  } else if (s.kind === "poe" && s.reveal_md) {
    state.stepFeedback[s.id] = { pred: prefGet(lessonAnswerKey(s)) || "", correct: true, reveal_md: s.reveal_md };
  }
}

// Kubo sits beside every graded question (multiple choice and numeric) and stays there through
// right and wrong feedback; only his mood changes.
function quizPromptHtml(s, question, mood = "thinking") {
  return `<div class="kubo-speech-row quiz-prompt-row">
    <span class="quiz-kubo">${mascotHtml(mood, 44)}</span>
    <div class="prose quiz-prompt"><p class="stem">${mdToHtml(question, true)}</p></div>
  </div>`;
}

function quizMood(s) {
  const fb = state.stepFeedback[s.id];
  return fb?.correct ? "happy" : fb ? "oops" : "thinking";
}

// Earlier quiz steps on the page keep their full form, read-only: choices with marks, the typed answer and feedback.
function priorQuizHtml(s) {
  const fb = state.stepFeedback[s.id];
  let body = "";
  if (s.kind === "mcq") {
    const missed = triedWrong(s.id);
    body += quizPromptHtml(s, s.question, quizMood(s)) + `<div class="choice-list">${s.options.map((opt, i) => {
      const right = fb?.correct && fb.choice === i;
      const wrong = missed.has(i) || (fb && !fb.correct && fb.choice === i);
      const mark = right || wrong ? `<span class="choice-mark ${right ? "ok" : "miss"}">${sizedIcon(right ? "check" : "close", 16, 3)}<span class="sr-only">${right ? "Correct answer" : "Not this one"}</span></span>` : "";
      return `<button type="button" class="choice-tile ${right ? "correct" : wrong ? "wrong" : ""}" disabled aria-pressed="${fb?.choice === i}"><span class="choice-key">${"ABCD"[i]}</span><span>${mdToHtml(opt, true)}</span>${mark}</button>`;
    }).join("")}</div>`;
  } else if (s.kind === "numeric") {
    body += quizPromptHtml(s, s.question, quizMood(s))
      + `<div class="num-answer-row"><input aria-label="Numeric answer" type="text" class="num-field" readonly value="${esc(fb?.val ?? "")}"></div>`;
  } else {
    body += `<div class="prose"><p class="stem">Predict before observing: ${mdToHtml(s.prompt, true)}</p></div>
      <textarea aria-label="Your prediction" class="poe-field" disabled>${esc(fb?.pred ?? "")}</textarea>`;
  }
  return body + (fb ? `<div class="beat-feedback ${fb.correct ? "ok" : "err"}" role="status">${quizFeedbackHtml(s)}</div>` : "");
}

function priorBeatHtml(beat) {
  const s = beat.step;
  if (["mcq", "numeric", "poe"].includes(beat.kind)) return priorQuizHtml(s);
  if (beat.kind === "bet") {
    const saved = readBet(s.id);
    return `<p>${mdToHtml(s.prompt, true)}</p>${saved ? `<p><strong>${esc(saved.choice)}</strong>${saved.reason ? `, ${esc(saved.reason)}` : ""}</p>
      <p class="bet-ack">${mdToHtml(s.ack || "Interesting guess. Let's find out.", true)}</p>` : ""}`;
  }
  const question = s.question || s.prompt || s.prompt_md;
  const feedback = quizFeedbackHtml(s);
  return `${question ? `<div class="prose">${mdToHtml(question)}</div>` : ""}
    ${feedback ? `<div class="beat-feedback">${feedback}</div>` : ""}`;
}

function checkAnswerKey(beat) {
  return beatCheckpointKey(beat) + "_check_" + beat.beatIndex;
}

function bindKuboGaze(beat) {
  const selector = ".choice-tile, .bandit-arm, .algorithm-card";
  if (!beat.querySelector(selector)) return;
  if (!beat.querySelector(".kubo-wrap")) {
    beat.insertAdjacentHTML("afterbegin", `<span class="beat-kubo">${mascotHtml("thinking", 44)}</span>`);
  }

  let hovered = null;
  let focused = null;
  const pointAt = () => {
    const pupils = beat.querySelector(".kubo-pupils");
    if (!pupils) return;
    const control = hovered || focused;
    if (!control || prefersReducedMotion() || beat.id !== "active-beat") {
      pupils.style.removeProperty("transform");
      return;
    }
    const target = control.getBoundingClientRect();
    const face = pupils.getBoundingClientRect();
    const dx = (target.left + target.width / 2 - face.left - face.width / 2) / 30;
    const dy = (target.top + target.height / 2 - face.top - face.height / 2) / 30;
    const scale = 1 / Math.max(1, Math.hypot(dx / 2.5, dy / 1.8));
    pupils.style.transform = `translate(${dx * scale}px, ${dy * scale}px)`;
  };

  beat.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    hovered = event.target.closest(selector);
    pointAt();
  });
  beat.addEventListener("pointerout", (event) => {
    if (event.pointerType === "touch") return;
    hovered = beat.contains(event.relatedTarget) ? event.relatedTarget.closest(selector) : null;
    pointAt();
  });
  beat.addEventListener("focusin", (event) => {
    focused = event.target.closest(selector);
    pointAt();
  });
  beat.addEventListener("focusout", (event) => {
    focused = beat.contains(event.relatedTarget) ? event.relatedTarget.closest(selector) : null;
    pointAt();
  });
}

// The title a beat's page shows, or "" for none. Fresh prose pages are always titled.
function lessonBeatTitle(beat, i) {
  const { kind, step } = beat;
  if (kind.startsWith("beat_anki") || beat.followsIntro) return "";
  if (kind === "debrief") return beat.debriefFirst ? step.title : DEBRIEF_PAGE_TITLES[beat.debriefPart] || step.title;
  if (!kind.startsWith("beat_") || beat.beatIndex === 0) return step.title;
  if (kind === "beat_md" && state.lesson && lessonPageStart(state.lesson.beats, i) === i) return beat.title || step.title;
  return "";
}

// Kubo stands beside the title unless the page already has its own Kubo (a speech bubble, a question or a
// deck); settleTitleKubo removes the spare, so a page never shows two.
function lessonTitleRowHtml(beat, i, title) {
  const mood = ["bet", "mcq", "numeric", "poe", "code", "live_lab"].includes(beat.kind) ? "thinking" : "idle";
  const crystal = beat.kind === "debrief" ? `<span class="title-crystal">${crystalSvg(beat.debriefPart, 38)}</span>` : "";
  return `<div class="beat-title-row">${crystal}<h2 id="lesson-beat-title-${i}">${mdToHtml(title, true)}</h2>
    <span class="title-kubo">${mascotHtml(mood, 40)}</span></div>`;
}

function settleTitleKubo(node) {
  const slot = node.querySelector(".title-kubo");
  if (slot && [...node.querySelectorAll(".kubo-wrap")].some((kubo) => !slot.contains(kubo))) slot.remove();
}

// One Kubo on the page at a time: the newest beat that brings one (a title, a question, a speech bubble)
// takes over and the earlier ones step away. A reading beat without its own Kubo leaves him where he is.
// Hidden Kubos keep their space, so no text moves.
function handoffKubo(thread) {
  const kubos = [...thread.querySelectorAll(":scope > .lesson-beat .kubo-wrap")];
  kubos.forEach((kubo, index) => kubo.classList.toggle("kubo-away", index < kubos.length - 1));
}

function recapIntroHtml(count) {
  return `<section class="recap-intro">
    <div class="recap-intro-scene" aria-hidden="true">
      <span class="recap-intro-cards">${gameObject("recall-cards", 144)}</span>
      <span class="recap-intro-kubo">${mascotHtml("happy", 78)}</span>
    </div>
    <h2>Time for a quick recall</h2>
    <p>Try ${count} ${count === 1 ? "card" : "cards"} from this lesson. Say the answer, then turn the card over.</p>
  </section>`;
}

function mountBeat(thread, beat, i, active) {
  const node = document.createElement("article");
  node.className = active ? "lesson-beat beat-enter" : "lesson-beat";
  node.dataset.beatKind = beat.kind;
  if (beat.kind === "viz") node.classList.add("viz-beat");
  node.tabIndex = -1;
  if (active) {
    node.id = "active-beat";
    node.setAttribute("aria-current", "step");
    // Reading pages start near the top of the screen; questions and playgrounds keep their optical centre.
    const first = state.lesson.beats[lessonPageStart(state.lesson.beats, i)];
    thread.classList.toggle("is-reading-page", READING_BEATS.has(first?.kind));
  }
  const { step: s, kind } = beat;
  if (["mcq", "numeric", "poe"].includes(kind)) seedQuizFeedback(s);
  // Each step names itself on its first page (the lesson title stays for screen readers only). A prose page
  // that starts fresh later in the step is titled too: its authored page title, else the step title.
  // Debrief pages each carry their own title and crystal marker.
  const titleText = lessonBeatTitle(beat, i);
  const heading = titleText ? lessonTitleRowHtml(beat, i, titleText) : "";
  if (titleText) node.setAttribute("aria-labelledby", "lesson-beat-title-" + i);
  const interactive = ["bet", "mcq", "numeric", "poe", "code", "live_lab", "debrief"].includes(kind);
  const beatBody = {
    beat_md: () => `${beat.story ? `<div class="kubo-speech-row">${mascotHtml("idle", 50)}<div class="kubo-speech-bubble">${mdToHtml(beat.story, true)}</div></div>` : ""}<div class="prose">${mdToHtml(beat.md)}</div>`,
    beat_callout: () => calloutHtml(beat.callout || {}),
    beat_check: () => {
      const record = checkRecord(beat, i);
      // A check answered earlier (Back, or reopened after a reload) counts as solved: Continue stays open.
      if (active && record?.correct) (state.lesson.solvedChecks ||= new Set()).add(i);
      return microCheckHtml(beat.check || {}, i, record, !active || Boolean(record?.correct));
    },
    beat_anki_intro: () => recapIntroHtml(beat.count),
    beat_anki: () => ankiBeatHtml(beat),
  };
  // Pages open on their title: no decorative banner above it, so the reading starts high on the screen.
  node.innerHTML = heading + (Object.hasOwn(beatBody, kind) ? beatBody[kind]()
    : !active && interactive ? priorBeatHtml(beat) : missionBeatHtml(s, beat.followsIntro, beat.vizFirst, beat.debriefPart));
  settleTitleKubo(node);
  const bench = node.querySelector(":scope > .code-bench");
  if (bench) {
    // Desktop splits the brief (heading, prompt, hints) from the editor workbench into two columns.
    const brief = document.createElement("div");
    brief.className = "code-brief";
    brief.append(...[...node.children].filter((child) => child !== bench));
    node.prepend(brief);
    node.classList.add("code-beat");
  }
  // A compact aside floats beside a normal text paragraph only: when the beat before it is itself an
  // aside or a callout (or the page has no reading text), it stays in the reading column instead of
  // drifting into the margin next to another aside.
  if (beat.aside && node.querySelector(".note-aside") && thread.lastElementChild?.dataset.beatKind === "beat_md") {
    node.classList.add("bridge-aside-beat");
  }
  thread.append(node);
  if (node.classList.contains("bridge-aside-beat")) placeBridgeAsides(thread);
  if (kind === "viz") {
    const vizMount = node.querySelector("#viz-mount");
    mountViz(s.viz_type, vizMount);
    if (active && vizMount && prefGet(labTriedKey(s)) !== "1") {
      const tried = (event) => {
        if (event.type === "keydown" && !["Enter", " ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        markLabTried(s);
        ["pointerdown", "input", "keydown"].forEach((type) => vizMount.removeEventListener(type, tried, true));
      };
      ["pointerdown", "input", "keydown"].forEach((type) => vizMount.addEventListener(type, tried, true));
    }
    if (!active) namespaceBeatIds(node, i);
  } else if (active && kind === "beat_check" && !state.lesson.solvedChecks?.has(i)) {
    bindMicroCheck(node, { ...beat, check: beat.check || {} }, i);
  }
  else if (active && kind === "beat_anki") bindAnkiBeat(node, beat, i);
  else if (active && !kind.startsWith("beat_")) bindMissionBeat(node, s);
  if (active) bindKuboGaze(node);
  settleTitleKubo(node); // again: a playground can bring its own Kubo
  if (active) handoffKubo(thread);
  renderMath(node);
  return node;
}

// Wide screens lift each bridge aside into the right margin, level with the text it follows. Narrow screens keep it
// inline (the CSS decides; --aside-top is ignored there). Re-measured when the thread reflows.
let bridgeAsideObserver = null;
function placeBridgeAsides(thread) {
  const place = () => {
    const reading = thread.querySelector(':scope > [data-beat-kind="beat_md"] .prose');
    const anchor = reading?.querySelector("p") || reading;
    const top = thread.getBoundingClientRect().top;
    thread.querySelectorAll(":scope > .bridge-aside-beat").forEach((aside) => {
      const before = anchor || aside.previousElementSibling;
      if (before) aside.style.setProperty("--aside-top", `${before.getBoundingClientRect().top - top}px`);
    });
  };
  place();
  if (typeof ResizeObserver !== "function") return;
  bridgeAsideObserver?.disconnect();
  bridgeAsideObserver = new ResizeObserver(() => {
    if (!thread.isConnected) { bridgeAsideObserver.disconnect(); return; }
    place();
  });
  bridgeAsideObserver.observe(thread);
}

function revealLessonFeedback(feedback) {
  if (!feedback) return;
  requestAnimationFrame(() => {
    if (!feedback.isConnected || feedback.hidden) return;
    const root = document.getElementById("app-root");
    const footer = document.getElementById("lesson-footer-host");
    const bottom = Math.min(root.getBoundingClientRect().bottom, footer.getBoundingClientRect().top);
    const cutoff = feedback.getBoundingClientRect().bottom - bottom + 16;
    if (cutoff > 0) root.scrollBy({ top: cutoff, behavior: prefersReducedMotion() ? "instant" : "smooth" });
  });
}

function showLessonBeat(node, block = "start") {
  const root = document.getElementById("app-root");
  const beat = node.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
  const offset = block === "center" ? Math.max(inset, (root.clientHeight - beat.height) / 2) : inset;
  const rootTop = root.getBoundingClientRect().top;
  let top = root.scrollTop + beat.top - rootTop - offset;
  // When a playground or code workbench beat is taller than the viewport, slide just far enough that
  // the whole interactive surface (canvas plus its controls) is visible, keeping its top edge in view.
  const stage = block === "start" && node.querySelector("#viz-mount > .viz-stage, .code-bench");
  if (stage) {
    const box = stage.getBoundingClientRect();
    const stageTop = root.scrollTop + box.top - rootTop;
    const stageBottom = root.scrollTop + box.bottom - rootTop;
    top = Math.max(top, Math.min(stageBottom - root.clientHeight + 12, stageTop - 12));
  }
  node.focus({ preventScroll: true });
  root.scrollTo({
    top,
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

function namespaceBeatIds(node, index) {
  const ids = new Map();
  node.querySelectorAll("[id]").forEach((element) => {
    if (element.parentElement?.closest("svg") || element.id.startsWith("lesson-beat-title-")) return;
    if (element.closest(".viz-stage")) element.dataset.vizId = element.id;
    ids.set(element.id, `beat-${index}-${element.id}`);
    element.id = ids.get(element.id);
  });
  const refAttrs = ["for", "aria-describedby", "aria-controls", "aria-labelledby"];
  node.querySelectorAll(refAttrs.map((attr) => `[${attr}]`).join(",")).forEach((reference) => {
    for (const attr of refAttrs) {
      const id = reference.getAttribute(attr);
      if (ids.has(id)) reference.setAttribute(attr, ids.get(id));
    }
  });
}

function lessonCardsEarned() {
  return Math.max(0, state.data.srs.unlocked_count - state.lesson.startingCards);
}

function lessonReviewSummary() {
  const cards = lessonCardsEarned();
  if (cards) return `${numberFormat.format(cards)} ${cards === 1 ? "card" : "cards"} unlocked`;
  return "";
}

function chestRewardText(reward) {
  if (reward.kind === "boost") return "A 2× XP Boost!";
  if (reward.kind === "freeze") return "A Streak Freeze!";
  return ["+", gemAmountPart(reward.amount)];
}

function chestRewardHtml(reward) {
  const icon = reward.kind === "boost" ? boostBottle(200, 32)
    : gameObject(reward.kind === "freeze" ? "ice" : "gem", 32);
  return `<span class="chest-reward-label">${icon}${messageHtml(chestRewardText(reward))}</span>`;
}

function completionTilesHtml(lesson, gained, boosted) {
  const attempts = [...(lesson.firstAttempts?.values() || [])];
  const accuracy = attempts.length ? Math.round((attempts.filter(Boolean).length / attempts.length) * 100) : null;
  const seconds = Math.max(1, Math.round((Date.now() - (lesson.startedAt || Date.now())) / 1000));
  lesson.elapsedSeconds ??= seconds;
  const time = `${Math.floor(lesson.elapsedSeconds / 60)}:${String(lesson.elapsedSeconds % 60).padStart(2, "0")}`;
  const tile = (cls, label, value, extra = "") => `<div class="completion-tile ${cls}"><b>${label}</b><span>${value}</span>${extra}</div>`;
  return `<div class="completion-tiles" role="status">
    ${tile(boosted ? "xp is-boosted" : "xp", boosted ? 'Total XP<span class="sr-only"> (boosted)</span>' : "Total XP", `${ICONS.bolt}<span class="lesson-xp tabular" data-count-to="${gained}">${numberFormat.format(gained)}</span>`)}
    ${accuracy === null ? "" : tile("accuracy", "Accuracy", `<span class="tabular"><span data-count-to="${accuracy}">${accuracy}</span>%</span>`)}
    ${tile("time", "Time", `<span class="tabular">${time}</span>`)}
  </div>`;
}

// Total XP fills from where it stood before the lesson to where it is now, inside the current rank.
// Total XP fills from where it stood before the lesson to where it is now, inside the current level.
function completionLevelHtml(completed) {
  const now = Number(state.data.gamification.xp) || 0;
  const before = Math.min(now, Math.max(0, Number(completed.startingTotalXp ?? now)));
  const { level, floor, ceiling, span } = levelProgress(now);
  const at = (xp) => (ceiling === null ? 1 : Math.min(1, Math.max(0, (xp - floor) / span))).toFixed(4);
  return `<div class="completion-level" data-from="${at(before)}" data-to="${at(now)}">
    <div class="completion-level-head"><strong>${esc(rankName(level))}</strong>
      <span class="tabular"><span class="completion-level-xp" data-count-from="${before}" data-count-to="${now}">${numberFormat.format(now)}</span> XP</span></div>
    <div class="today-track completion-xp-track" role="progressbar" aria-label="XP toward ${ceiling === null ? "the max level" : `Level ${level + 1}`}"
      aria-valuemin="${floor}" aria-valuenow="${now}" aria-valuemax="${ceiling ?? now}"><div class="today-fill xp" style="--progress:${prefersReducedMotion() ? at(now) : at(before)}"></div></div>
    <span class="today-sub">${ceiling === null ? "Max level reached" : `${numberFormat.format(ceiling - now)} XP to Level ${level + 1}`}</span>
  </div>`;
}

function fillCompletionLevel(card, delay = 0) {
  const host = card.querySelector(".completion-level");
  if (!host || prefersReducedMotion()) return;
  const fill = host.querySelector(".today-fill");
  const counter = host.querySelector(".completion-level-xp");
  const from = Number(counter.dataset.countFrom) || 0;
  const to = Number(counter.dataset.countTo) || 0;
  counter.textContent = numberFormat.format(from);
  setTimeout(() => {
    if (!host.isConnected) return;
    fill.style.setProperty("--progress", host.dataset.to);
    const t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / 780);
      counter.textContent = numberFormat.format(Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3))));
      if (p < 1 && counter.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, delay);
}

function celebrateLesson(card) {
  const xpDisplay = card.querySelector(".lesson-xp");
  window.Delight.playCompleteFanfare();
  window.Delight.triggerHaptic("complete");
  kuboJump(card.querySelector(".kubo-wrap"));
  if (!xpDisplay || prefersReducedMotion()) return;
  spawnConfetti(card.querySelector(".completion-kubo"), 18);
  fillCompletionLevel(card, 900);
  card.querySelectorAll(".completion-tile").forEach((tileEl, i) => {
    tileEl.style.animationDelay = `${180 + i * 220}ms`;
    tileEl.classList.add("tile-in");
    const counter = tileEl.querySelector("[data-count-to]");
    if (!counter) return;
    const to = Number(counter.dataset.countTo) || 0;
    counter.textContent = "0";
    setTimeout(() => {
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / 650);
        counter.textContent = numberFormat.format(Math.round(to * (1 - Math.pow(1 - p, 3))));
        if (p < 1 && counter.isConnected) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, 180 + i * 220);
  });
  // Let the earned amount settle on screen before the stream travels to Total XP. The bolts leave from
  // the tile's own bolt icon at its size and shrink to the top bar's bolt as they land.
  const golden = state.lesson.boosted;
  const gained = state.lesson.gained;
  setTimeout(() => {
    if (!xpDisplay.isConnected || gained <= 0) return;
    const badge = document.querySelector("#topbar .lesson-stat[data-xp-total]");
    const bolt = card.querySelector(".completion-tile.xp > span > svg") || xpDisplay;
    window.Delight.flyXp(bolt, badge?.querySelector(".lesson-stat-icon") || badge, {
      golden, duration: 1100, amount: gained, matchScale: true,
      counter: badge?.querySelector?.(".tabular"), format: (n) => numberFormat.format(n),
    });
  }, 1500);
}

// Bronze, Silver and Gold progress on the completion screen, each filling from today's wins before the lesson.
function completionQuestTiersHtml(lesson, g, shown = {}) {
  const quests = dailyQuestsFor(g);
  // The per-tier progress when the lesson began (a number is the pre-schema-2 pooled count).
  const beforeAll = lesson.startingQuestWins;
  const before = (q) => Number.isFinite(beforeAll) ? beforeAll
    : Number.isFinite(beforeAll?.[q.id]) ? beforeAll[q.id] : null;
  return `<ul class="completion-quest-tiers" aria-label="Daily quests">${quests.map((q) => {
    // A re-render (a quest settling late) continues from what is on screen instead of replaying the fill.
    const start = before(q);
    const from = Math.min(q.progress, shown[q.id] ?? (start === null ? q.progress : start));
    const ratio = (n) => (n / q.target).toFixed(4);
    return `<li data-quest-tier="${q.id}" class="${q.won ? "won" : ""}">
      <span class="today-icon quest tier-${q.id} ${q.won ? "won" : ""}" aria-hidden="true">${boostBottle(q.pct, 25)}</span>
      <span class="completion-quest-tier-text"><strong>${esc(q.title)}</strong><span class="tabular">${q.won ? "Completed" : `${numberFormat.format(q.progress)} / ${numberFormat.format(q.target)}`}</span></span>
      <div class="today-track" role="progressbar" aria-label="${esc(q.label)} quest" aria-valuemin="0" aria-valuenow="${q.progress}" aria-valuemax="${q.target}">
        <div class="today-fill quest tier-${q.id}" data-to="${ratio(q.progress)}" style="--progress:${prefersReducedMotion() ? ratio(q.progress) : ratio(from)}"></div></div>
    </li>`;
  }).join("")}</ul>`;
}

function updateLessonQuest() {
  const host = document.getElementById("lesson-quest-progress");
  if (!host || !state.lesson) return;
  const lesson = state.lesson;
  const g = state.data.gamification;
  const today = questDay();
  const target = Number(g.daily_goal) || DEFAULT_DAILY_GOAL;
  const earned = g.daily_xp_date === today ? Math.min(Number(g.daily_xp) || 0, target) : 0;
  const track = host.querySelector("[role=progressbar]");
  const previous = track ? Number(track.getAttribute("aria-valuenow")) : undefined;
  const start = Math.min(earned, previous === undefined && lesson.startingDailyDate === today
    ? lesson.startingDailyXp : Number(previous) || 0);
  const wonTiers = QUEST_TIERS.filter((tier) => lesson.questTiersWon?.includes(tier.id));
  const claimed = wonTiers.length > 0;
  const reveal = claimed && lesson.questTiersCelebrated !== wonTiers.length;
  const shownTiers = Object.fromEntries([...host.querySelectorAll(".completion-quest-tiers li")]
    .map((li) => [li.dataset.questTier, Number(li.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")) || 0]));
  const questIcon = host.parentElement.querySelector(".completion-quest-icon");
  if (questIcon) questIcon.dataset.done = String(claimed || dailyQuestsFor(g).some((q) => q.won));
  host.innerHTML = `<div class="completion-quest-count"><strong>${numberFormat.format(earned)} / ${numberFormat.format(target)} XP</strong>
      <span>${earned >= target ? "Goal reached" : "Daily XP goal"}</span></div>
    <div class="today-track completion-xp-track" role="progressbar" aria-label="Daily XP goal" aria-valuenow="${earned}" aria-valuemax="${target}" aria-valuetext="${earned} of ${target} XP">
      <div class="today-fill xp" style="--progress:${(prefersReducedMotion() ? earned : start) / target}"></div></div>
    ${earned >= target && g.daily_goal_claimed_date === today && (lesson.startingDailyDate !== today || lesson.startingDailyXp < target)
      ? `<span class="today-sub">Daily goal reward: +${gemAmountHtml(dailyGoalGems(target))}</span>` : ""}
    ${claimed ? `<div class="bonus-quest-reward" role="status">
      ${boostBottle(wonTiers.at(-1).pct, 62)}
      <div><strong>${wonTiers.map((tier) => tier.label).join(", ")} quest${wonTiers.length > 1 ? "s" : ""} complete!</strong>
        <span>${wonTiers.map((tier) => `${formatMult(tier.pct)} XP Boost`).join(", ")}, ${BOOST_MINUTES} min${wonTiers.length > 1 ? " each" : ""}</span></div>
    </div>` : ""}`;
  host.insertAdjacentHTML("beforeend", completionQuestTiersHtml(lesson, g, shownTiers));
  const fill = host.querySelector(".completion-xp-track .today-fill");
  if (start < earned && !prefersReducedMotion()) {
    requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty("--progress", earned / target)));
  }
  if (!prefersReducedMotion()) {
    const tiers = [...host.querySelectorAll(".completion-quest-tiers .today-fill[data-to]")];
    if (Object.keys(shownTiers).length === 0) host.querySelector(".completion-quest-tiers").classList.add("is-revealing");
    requestAnimationFrame(() => requestAnimationFrame(() => tiers.forEach((tierFill, i) => {
      tierFill.style.transitionDelay = `${240 + i * 120}ms`;
      tierFill.style.setProperty("--progress", tierFill.dataset.to);
    })));
  }
  const boost = host.parentElement.querySelector("#completion-active-boost");
  if (boost) boost.innerHTML = boostOfferHtml(g);
  if (reveal) {
    lesson.questTiersCelebrated = wonTiers.length;
    const reward = host.querySelector(".bonus-quest-reward");
    reward.classList.add("bonus-quest-celebrating");
    // The row of the quest that was just met settles with one restrained bounce; the particles stay on the
    // reward block, so the two never double up. Nothing replays on a re-render.
    const row = host.querySelector(`.completion-quest-tiers li[data-quest-tier="${wonTiers.at(-1).id}"]`);
    if (row) row.classList.add("quest-tier-met");
    playSound("achievement");
    if (!prefersReducedMotion()) {
      spawnSparkles(reward, 18);
      const pill = document.querySelector("#topbar .boost-pill");
      if (pill) window.Delight.flyXp?.(reward, pill, { golden: true, duration: 850 });
    }
  }
}

// Finishing a fully passed lesson again (opened from its start and played to its end) pays REPLAY_XP once per lesson
// per day. Local Studio and the cloud server decide; a reopened page, Back, or a lesson finished by skipping its
// code exercise never pays, and a replay is never a quest win.
const REPLAY_XP = 5;

function replayEligible(completed) {
  return Boolean(completed.reviewing && completed.freshStart && !completed.localSaveFailed && lessonFullyDone(completed.lesson));
}

function replayNoteText(replay) {
  if (!replay) return "";
  if (replay.status === "pending") return "Checking your replay bonus…";
  if (replay.gained > 0) return `Replay bonus: +${numberFormat.format(replay.gained)} XP`;
  if (replay.status === "duplicate") return "Replay bonus already earned for this lesson today";
  if (replay.status === "offline") return "Your replay bonus is saved. It arrives when you're back online.";
  return "";
}

async function claimLessonReplay(completed) {
  if (completed.replay || !replayEligible(completed)) return;
  completed.replay = { status: "pending", gained: 0 };
  let xp = null;
  try {
    const res = await walletAction("/api/lesson/replay", { lesson_id: completed.lesson.id });
    xp = res?.claim_id ? await awaitClaim(res.claim_id) : res?.xp;
  } catch (_) {
    xp = { status: "failed", gained: 0 };
  }
  const gained = Math.max(0, Number(xp?.gained) || 0);
  completed.replay = { status: xp ? xp.status || "ok" : "offline", gained };
  if (gained > 0) {
    completed.gained += gained;
    noteXpRewards({ ...xp, quests_won: [], unit_token: false });
    renderTopbar();
  }
  if (state.lesson !== completed || completed.completionPhase !== "reward") return;
  const stage = document.querySelector(".lesson-completion-stage.completion-phase-reward");
  const note = stage?.querySelector("#completion-replay");
  if (note) note.textContent = replayNoteText(completed.replay);
  const counter = stage?.querySelector(".lesson-xp");
  if (counter && gained > 0) {
    counter.dataset.countTo = String(completed.gained);
    counter.textContent = numberFormat.format(completed.gained);
    const level = stage.querySelector(".completion-level");
    if (level) {
      level.outerHTML = completionLevelHtml(completed);
      fillCompletionLevel(stage, 0);
    }
  }
}

function renderLessonCompletion(phase, animate = false) {
  const completed = state.lesson;
  const { gained, boosted, bestCombo, lesson } = completed;
  const g = state.data.gamification;
  const root = document.getElementById("app-root");
  const rootStage = document.createElement("section");
  state.lesson.completionPhase = phase;
  // Not `completion-${phase}`: the reward phase would collide with the .completion-reward paragraph style (margin: 0).
  rootStage.className = `lesson-completion-stage completion-phase-${phase}`;
  rootStage.setAttribute("aria-labelledby", "lesson-complete-title");
  rootStage.tabIndex = -1;

  if (phase === "reward") {
    const pending = completed.localWrite;
    const openSteps = lessonOpenSteps(lesson);
    const skipped = openSteps.filter((step) => isStepSkipped(step.id));
    const blocking = openSteps.filter((step) => !isStepSkipped(step.id));
    if (!openSteps.length && !completed.analyticsTrackedComplete) {
      completed.analyticsTrackedComplete = true;
      trackEvent("lesson_completed", { lesson_id: lesson.id });
    }
    // A skipped code exercise does not block the next lesson, but it stays one tap away.
    rootStage.innerHTML = `<div class="completion-kubo">${mascotHtml(openSteps.length ? "happy" : "proud", 84)}</div>
      <h2 id="lesson-complete-title">${openSteps.length ? "Lesson finished" : "Lesson complete!"}</h2>
      ${blocking.length ? `<p class="completion-subtitle">${blocking.length === 1 ? "One step is" : `${numberFormat.format(blocking.length)} steps are`} still open: ${blocking.map((step) => mdToHtml(step.title, true)).join(", ")}. Come back to it from the path.</p>` : ""}
      ${skipped.length ? `<div class="completion-open-work" role="note">
        <span class="completion-open-icon" aria-hidden="true">${sizedIcon("code", 20, 2)}</span>
        <div><strong>${skipped.length === 1 ? "Code exercise left open" : `${numberFormat.format(skipped.length)} code exercises left open`}</strong>
          <span>${skipped.map((step) => mdToHtml(step.title, true)).join(", ")}. The next lesson is unlocked. Its XP is waiting when your checks pass.</span></div>
        <button type="button" class="btn-ghost pill" id="completion-open-code" data-step-id="${esc(skipped[0].id)}">Open exercise</button>
      </div>` : ""}
      ${pending ? '<p class="completion-reward" role="status">Saving progress…</p>'
        : completed.localSaveFailed ? '<p class="completion-reward" role="status">Progress could not be saved</p>'
        : completionTilesHtml(completed, gained, boosted) + completionLevelHtml(completed)}
      <div class="completion-details">
        ${completed.replay || replayEligible(completed) ? `<span id="completion-replay" role="status">${replayNoteText(completed.replay || { status: "pending" })}</span>` : ""}
        ${bestCombo >= 2 ? `<span>${numberFormat.format(bestCombo)} correct in a row</span>` : ""}
        <span class="lesson-review-tile">${lessonReviewSummary()}</span>
      </div>
      ${sourcesHtml(lessonSources(completed.beats || []))}
      ${!pending && completed.localSaveFailed ? '<p class="completion-subtitle">Some steps couldn’t be saved. Reconnect to check which steps need another try.</p>' : ""}
      <button type="button" id="completion-continue" class="btn-tactile go pill" ${pending ? "disabled" : ""}>${completed.localSaveFailed ? "Recover progress" : "Continue"}</button>`;
    if (pending) {
      pending.then(() => {
        if (rootStage.isConnected && state.lesson === completed) renderLessonCompletion("reward", animate);
      });
    }
    const openCode = rootStage.querySelector("#completion-open-code");
    if (openCode) openCode.onclick = () => {
      if (!rootStage.isConnected) return;
      const di = state.data.districts.findIndex((d) => d.steps.some((step) => step.id === openCode.dataset.stepId));
      const li = di < 0 ? -1 : lessonsForDistrict(state.data.districts[di]).findIndex((l) => l.id === lesson.id);
      if (li >= 0) openLesson(di, li, openCode.dataset.stepId);
    };
    rootStage.querySelector("#completion-continue").onclick = (event) => {
      if (!rootStage.isConnected) return;
      if (completed.localSaveFailed) {
        guarded(event.currentTarget, openLocalStudio);
        return;
      }
      const live = state.data.gamification;
      const today = day();
      const showStreak = live.last_active_date === today && completed.startingActivity !== today && gained > 0;
      renderLessonCompletion(showStreak ? "streak" : "quest", true);
    };
  } else if (phase === "streak") {
    const streakDays = Number(g.streak_days) || 1;
    rootStage.innerHTML = `<div class="completion-streak-icon" aria-hidden="true">${gameObject("flame", 76, { full: true })}</div>
      <h2 id="lesson-complete-title">${numberFormat.format(streakDays)}-day streak</h2>
      <p class="completion-subtitle">You kept your learning streak going today.</p>
      <ul class="completion-week" aria-label="This week's activity">${streakWeek(g).map(({ label, status, date, isToday }, index, week) =>
        `<li aria-current="${isToday ? "date" : "false"}" data-status="${status}" class="${streakJoinClass(week, index).trim()}"><span aria-hidden="true">${label}</span>
        <span class="sr-only">${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][index]}, ${date}: ${{ done: "practiced", iced: "protected by a streak freeze", today: "today", missed: "missed", upcoming: "upcoming" }[status]}</span>
        <span aria-hidden="true">${status === "done" ? ICONS.flame : status === "iced" ? ICONS.snow : ""}</span></li>`).join("")}</ul>
      <button type="button" id="completion-continue" class="btn-tactile go pill">Continue</button>`;
    rootStage.querySelector("#completion-continue").onclick = () => {
      if (rootStage.isConnected) renderLessonCompletion("quest", true);
    };
  } else {
    const next = findNextLesson();
    const chestReady = !completed.localSaveFailed && lessonDone(lesson)
      && !(g.completed_events || []).includes(`chest-${lesson.id}`) && !completed.chestReward;
    rootStage.innerHTML = `${chestReady || completed.chestReward
      ? `<button type="button" class="lesson-chest ${completed.chestReward ? "open" : "ready"}" id="lesson-chest" ${completed.chestReward ? "disabled" : ""} aria-label="${completed.chestReward ? "Lesson chest, opened" : "Open your lesson chest"}">${chestRigHtml(176, { open: Boolean(completed.chestReward) })}</button>
        <h2 id="lesson-complete-title">${completed.chestReward ? chestRewardHtml(completed.chestReward) : "You earned a chest"}</h2>
        <p class="completion-subtitle" id="chest-hint">${completed.chestReward ? "" : "Tap it to see what’s inside."}</p>`
      : `<div class="completion-quest-icon" aria-hidden="true">${chestRigHtml(132)}</div><h2 id="lesson-complete-title">Daily quest</h2>`}
      <div id="lesson-quest-progress"></div>
      <div id="completion-active-boost" class="completion-boost"></div>
      ${next ? `<button type="button" id="next-lesson" class="btn-tactile go pill">${next.lesson.id === lesson.id && next.di === state.districtIdx ? "Resume lesson" : pendingUnitUnlock()?.di === next.di ? "Next unit" : "Next lesson"}</button>` : ""}
      <button type="button" id="course-from-lesson" class="${next ? "btn-ghost" : "btn-tactile go pill"}">Back to course</button>`;
    if (next) rootStage.querySelector("#next-lesson").onclick = () => {
      if (!rootStage.isConnected) return;
      // A new unit is celebrated on the home path, where its first lesson then has focus.
      if (pendingUnitUnlock()?.di === next.di) leaveLesson();
      else openLesson(next.di, next.li);
    };
    rootStage.querySelector("#course-from-lesson").onclick = () => {
      if (rootStage.isConnected) leaveLesson();
    };
    const chest = rootStage.querySelector("#lesson-chest.ready");
    if (chest) chest.onclick = () => guarded(chest, async () => {
      if (!rootStage.isConnected || completed.chestReward) return;
      primeAudio();
      let res;
      try { res = await walletAction("/api/chest/open", { lesson_id: lesson.id }); } catch (err) { toast(err.message || "The chest wouldn't open.", "error"); return; }
      if (res?.claim_id) {
        // Cloud courses: the server rolls the chest once per finished lesson.
        const settled = await awaitClaim(res.claim_id);
        if (!settled) {
          chest.disabled = true;
          rootStage.querySelector("#chest-hint").textContent = "Your chest is saved. It opens when you're back online.";
          return;
        }
        if (settled.status === "rejected") { toast(settled.reason || "The chest wouldn't open.", "error"); return; }
        res = { reward: settled.reward };
      }
      completed.chestReward = res?.reward || { kind: "gems", amount: 0 };
      if (completed.chestReward.kind === "boost") {
        const badge = ACHIEVEMENT_BADGES.find((item) => item.metric === "boosts");
        checkBadge("boosts", ...badgeProgress(badge));
      }
      chest.classList.remove("ready");
      chest.classList.add("open");
      chest.disabled = true;
      chest.setAttribute("aria-label", "Lesson chest, opened");
      playSound("achievement");
      await openChestRig(chest.querySelector(".chest-rig"));
      if (!chest.isConnected) return;
      if (completed.chestReward.kind === "gems") {
        const gemBadge = document.querySelector("#topbar .lesson-stat[title='Gems']");
        // Gems fly as gems (bolts always mean XP) and the counter climbs as they land.
        window.Delight.flyXp?.(chest, gemBadge || chest, {
          duration: 900, icon: "gem", amount: completed.chestReward.amount,
          counter: gemBadge?.querySelector?.(".tabular"), format: (n) => numberFormat.format(n),
        });
      }
      rootStage.querySelector("#lesson-complete-title").innerHTML = chestRewardHtml(completed.chestReward);
      rootStage.querySelector("#chest-hint").textContent = "";
      setTimeout(renderTopbar, 1500);
    });
  }

  root.replaceChildren(rootStage);
  root.scrollTop = 0;
  rootStage.focus({ preventScroll: true });
  if (phase === "quest") updateLessonQuest();
  if (animate && phase === "reward" && !completed.localWrite) celebrateLesson(rootStage);
  if (animate && phase === "streak") {
    rootStage.classList.add("streak-celebrating");
    if (!prefersReducedMotion()) window.Delight.sparkleRing?.(rootStage.querySelector(".completion-streak-icon"), 10);
  }
  syncBoostTicker();
}

function advanceLesson(isLast) {
  const current = document.getElementById("active-beat");
  const beat = activeLessonBeat();
  current.removeAttribute("aria-current");
  current.removeAttribute("id");
  current.querySelector(".kubo-pupils")?.style.removeProperty("transform");
  disposeEditor();
  namespaceBeatIds(current, state.beatIdx);
  current.querySelectorAll("button, input, textarea, select").forEach((control) => {
    if (!control.closest(".viz-stage")) control.disabled = true;
  });
  // Answered checks stay on the page as they were: question, every choice, marks and explanation.
  if (beat.kind === "beat_check") {
    storeCheckRecord(beat, state.beatIdx);
    current.querySelector(".micro-check")?.classList.add("is-readonly");
  }
  if (beat.kind === "code" && current.querySelector(".code-bench")) {
    current.querySelector(".code-bench").hidden = true;
    current.classList.remove("code-beat");
  }

  const thread = current.parentElement;
  if (isLast) {
    const lesson = state.lesson;
    const key = recoveryKey("lesson");
    const cursor = prefGet(key);
    const clearCursor = () => {
      if (!lesson.localSaveFailed && prefGet(key) === cursor) prefRemove(key);
    };
    if (lesson.localWrite) lesson.localWrite.then(clearCursor);
    else clearCursor();
    lesson.complete = true;
    if (!lesson.reviewing && lessonDone(lesson.lesson)) void questProgress("lessons");
    renderTopbar();
    renderMissionFooter();
    renderLessonCompletion("reward", true);
    void claimLessonReplay(lesson);
    return;
  }
  const nextBeats = state.lesson.beats;
  do { state.beatIdx++; } while (nextBeats[state.beatIdx]?.kind === "beat_anki"
    && state.lesson.recalledCardIds?.has(nextBeats[state.beatIdx].card.card_id));
  storeLessonCursor();
  const pageStart = lessonPageStart(state.lesson.beats, state.beatIdx);
  if (pageStart === state.beatIdx) {
    thread.querySelectorAll(":scope > .lesson-beat").forEach((el) => el.remove());
    document.getElementById("app-root").scrollTop = 0;
  }
  const node = mountBeat(thread, activeLessonBeat(), state.beatIdx, true);
  renderTopbar();
  renderMissionFooter();
  showLessonBeat(node);
}

function renderMission() {
  disposeEditor();
  document.body.classList.add("mode-mission");
  if (state.lesson.complete) {
    renderMissionFooter();
    renderLessonCompletion(state.lesson.completionPhase || "reward");
    return;
  }
  const root = document.getElementById("app-root");
  const { lesson, beats } = state.lesson;
  // Restore the current page, including any previously revealed text.
  root.innerHTML = `<section class="lesson-stage lesson-thread" aria-labelledby="lesson-title"><h1 id="lesson-title" class="sr-only">${mdToHtml(lesson.title, true)}</h1></section>`;
  const thread = root.firstElementChild;
  renderMath(thread.firstElementChild);
  const start = lessonPageStart(beats, state.beatIdx);
  for (let i = start; i < state.beatIdx; i++) mountBeat(thread, beats[i], i, false);
  const node = mountBeat(thread, activeLessonBeat(), state.beatIdx, true);
  renderMissionFooter();
  root.scrollTop = 0;
  if (state.beatIdx) showLessonBeat(node);
  else {
    thread.firstElementChild.tabIndex = -1;
    thread.firstElementChild.focus({ preventScroll: true });
  }
}

function missionBeatHtml(s, followsIntro = false, vizFirst = false, debriefPart = null) {
  const d = state.data.districts[state.districtIdx];
  const fb = state.stepFeedback[s.id];
  const cueMood = s.kind === "debrief" ? "proud" : (["code", "mcq", "poe", "numeric"].includes(s.kind) ? "thinking" : "idle");

  // Kubo only speaks when a step has something of its own to say; generic filler lines read as robotic.
  const prompts = {
    poe: "Write down what you expect to happen.",
  };
  // Debrief pages: Kubo recaps on the bet page, asks for notes on the notes page, and leaves the card page to
  // the deck's own Kubo, so each page has exactly one.
  const debriefStory = { bet: s.story, cards: "", notes: s.obsidian_prompt || "Write a short note in your own words for each concept below." };
  const story = followsIntro && !vizFirst ? ""
    : debriefPart ? debriefStory[debriefPart] || ""
    : s.story || (Object.hasOwn(prompts, s.kind) ? prompts[s.kind] : "");
  let body = "";
  const graded = ["mcq", "numeric"].includes(s.kind);
  if (story && graded) {
    // Graded steps keep one Kubo, beside the question below; his intro line stays as a plain lead-in.
    body += `<div class="prose quiz-lead">${mdToHtml(story)}</div>`;
  } else if (story) {
    body += `
      <div class="kubo-speech-row">
        ${mascotHtml(cueMood, 50)}
        <div class="kubo-speech-bubble">${mdToHtml(story, true)}</div>
      </div>`;
  }
  // A playground page shows only Kubo's prompt and the playground; its text follows on later pages.
  if (!followsIntro && !vizFirst && s.body_md) body += `<div class="prose">${mdToHtml(s.body_md)}</div>`;
  if (!followsIntro && !vizFirst && s.callouts) body += s.callouts.map(calloutHtml).join("");

  if (s.kind === "bet") {
    // The acknowledgement answers a real choice: a finished bet with no saved choice in this browser (an older
    // save, or another device) stays neutral instead of showing feedback next to empty radios.
    const savedChoice = isStepDone(s.id) && s.options.includes(readBet(s.id)?.choice);
    body += betHtml(s) + `<div id="bet-ack" class="bet-ack" role="status" ${savedChoice ? "" : "hidden"}>${savedChoice ? mdToHtml(s.ack || "Interesting guess. Let's find out.", true) : ""}</div>`;
  }

  if (s.kind === "viz") body += `<div id="viz-mount"></div>`;

  if (s.kind === "mcq") {
    const letters = "ABCD";
    const saved = prefGet(lessonAnswerKey(s));
    if (state.selectedMcq[s.id] === undefined && /^[0-9]+$/.test(saved || "") && Number(saved) < s.options.length) {
      state.selectedMcq[s.id] = Number(saved);
    }
    const picked = state.selectedMcq[s.id];
    body += `${quizPromptHtml(s, s.question, quizMood(s))}
      <div class="choice-list">${s.options.map((opt, i) => {
        let cls = "";
        if (fb && fb.choice === i) cls = fb.correct ? "correct" : "wrong";
        else if (picked === i) cls = "selected";
        return `<button class="choice-tile ${cls}" data-opt="${i}" aria-pressed="${picked === i}"><span class="choice-key">${letters[i]}</span><span>${mdToHtml(opt, true)}</span></button>`;
      }).join("")}</div>`;
    if (s.hints && s.hints.length) body += `<div id="hints-mount">${renderHints(s.id, s.hints)}</div>`;
  }

  if (s.kind === "numeric") {
    body += `${quizPromptHtml(s, s.question, quizMood(s))}
      <div class="num-answer-row"><input aria-label="Numeric answer" type="text" inputmode="decimal" autocomplete="off" id="num-ans" class="num-field" placeholder="Your answer" ${fb?.correct ? "readonly" : ""} value="${esc(fb?.val ?? prefGet(lessonAnswerKey(s)) ?? "")}"/></div>`;
    if (s.hints && s.hints.length) body += `<div id="hints-mount">${renderHints(s.id, s.hints)}</div>`;
  }

  if (s.kind === "poe") {
    body += `<div class="prose"><p class="stem">Predict before observing: ${mdToHtml(s.prompt, true)}</p></div>
      <textarea aria-label="Your prediction" id="poe-input" class="poe-field" aria-describedby="poe-minimum" placeholder="Write a 1–2 sentence prediction..." ${fb && fb.correct ? "disabled" : ""}>${esc(fb?.pred ?? prefGet(lessonAnswerKey(s)))}</textarea>
      <small id="poe-minimum" class="poe-minimum">At least ${PREDICTION_MIN_LENGTH} characters</small>`;
  }

  if (s.kind === "code") {
    body += `<div class="prose">${mdToHtml(s.prompt_md)}</div>
      <div class="code-bench">
      <p class="editor-help" id="editor-help">Press Esc, then Tab to leave the editor.</p>
      <div class="code-frame">
        <div id="code-shell" class="code-shell" style="--editor-height:${state.editorHeight}px">
          <div id="code-gutter" class="code-gutter" aria-hidden="true"></div>
          <textarea id="code-editor" class="code-editor" wrap="soft" aria-label="Python code editor" aria-describedby="editor-help" spellcheck="false"></textarea>
        </div>
        <div id="code-resize" class="code-resize-handle" role="separator" aria-orientation="horizontal" aria-label="Resize code editor" aria-valuemin="${EDITOR_MIN}" aria-valuemax="${EDITOR_MAX}" aria-valuenow="${state.editorHeight}" tabindex="0"></div>
      </div>
      <div id="runner-card" class="runner-card" hidden>
        <p>Requires local PyTorch runner: <code>uv run rl-studio</code></p>
        <button id="check-runner" class="btn-tactile secondary">Check Local Runner</button>
      </div>
      <div class="code-toolbar">
        <button id="btn-run-code" class="btn-tactile go">${RUN_LABEL}</button>
        <button id="btn-reset-code" class="btn-ghost">${ICONS.reset} Reset</button>
        <button id="btn-editor-size" class="btn-ghost" aria-pressed="${state.editorHeight >= EDITOR_EXPANDED}">${state.editorHeight >= EDITOR_EXPANDED ? "Compact" : "Expand"}</button>
        <div id="confirm-reset" class="reset-confirm" hidden>
          <span>Reset starter code?</span><button id="btn-reset-confirm" class="btn-ghost">Confirm</button>
          <button id="btn-reset-cancel" class="btn-ghost">Cancel</button>
        </div>
        <span id="draft-status" class="draft-status" role="status">${prefGet(draftKey(s)) === null ? "" : "Saved"}</span>
      </div>
      <span id="code-run-status" class="sr-only" role="status"></span>
      <div id="code-logs" role="region" aria-label="Code verification" aria-live="polite">${codeResultsHtml(fb)}</div>
      </div>`;
    if (s.hints?.length) body += `<div id="hints-mount">${renderHints(s.id, s.hints)}</div>`;
  }

  if (s.kind === "live_lab") {
    let sel = "";
    if (s.lab_type === "ppo_bug_lab") {
      sel = `<select id="lab-bug-select" aria-label="Bug scenario" class="select-field">
        <option value="bug_same_logp">Scenario 1: old_log_probs == live new_log_probs (r ≡ 1)</option>
        <option value="bug_no_mask_recompute">Scenario 2: Missing legal_mask on PPO recompute</option>
        <option value="bug_flipped_entropy">Scenario 3: Flipped entropy sign (+c₂ × H)</option>
        <option value="bug_zero_trunc_bootstrap">Scenario 4: Zeroed bootstrap at timeout</option>
      </select>`;
    }
    body += `<div class="viz-stage">
      <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:12px;">
        ${sel}
        <button id="btn-run-lab" class="btn-tactile go">${ICONS.play} Run PyTorch Simulation</button>
      </div>
      <p id="lab-status" class="editor-help" role="status"></p><div id="lab-output"></div>
    </div>`;
  }

  if (s.kind === "debrief") body += debriefPageHtml(s, debriefPart || "bet", d.id);

  if (["mcq", "numeric", "poe"].includes(s.kind)) {
    body += `<div class="beat-feedback ${fb?.correct ? "ok" : "err"}" role="status" ${fb ? "" : "hidden"}>${quizFeedbackHtml(s)}</div>`;
  }
  return body;
}

function bindMissionBeat(root, s) {
  const d = state.data.districts[state.districtIdx];
  if (s.kind === "debrief") {
    bindUnitSprint(d.id);
    const notes = document.getElementById("obsidian-written");
    if (notes) notes.onchange = (e) => prefSet(draftKey(s) + "_notes", e.target.checked ? "1" : "0");
  }

  if (s.kind === "numeric") {
    const inp = document.getElementById("num-ans");
    if (inp) inp.onkeydown = (e) => { if (e.key === "Enter" && !e.repeat) document.getElementById("btn-primary-footer").click(); };
  }

  const typedAnswer = document.getElementById(s.kind === "numeric" ? "num-ans" : "poe-input");
  typedAnswer?.addEventListener("input", () => {
    prefSet(lessonAnswerKey(s), typedAnswer.value.slice(0, 4000));
    if (s.kind === "numeric" && !state.stepFeedback[s.id]?.correct) {
      const primary = document.getElementById("btn-primary-footer");
      if (primary) primary.disabled = checkBlocked(s);
    }
  });
  if (s.kind === "mcq") {
    root.querySelectorAll(".choice-tile").forEach((btn) => {
      btn.onclick = () => {
        const choice = Number(btn.dataset.opt);
        if (state.stepFeedback[s.id]?.correct || triedWrong(s.id).has(choice) || state.inFlight) return;
        primeAudio();
        state.selectedMcq[s.id] = choice;
        prefSet(lessonAnswerKey(s), btn.dataset.opt);
        submitLessonCheck(s);
      };
    });
  }

  if (s.kind === "mcq") updateMcqTileStates(s);
  if (s.kind === "code") mountCodeEditor(s);
  if (s.kind === "live_lab") mountLab(s);

  const bindHint = () => {
    const hBtn = document.getElementById("btn-next-hint");
    if (hBtn) {
      hBtn.onclick = () => {
        playSound("tap");
        state.hintState[s.id] = (state.hintState[s.id] || 0) + 1;
        const mount = document.getElementById("hints-mount");
        if (mount) {
          mount.innerHTML = renderHints(s.id, s.hints);
          renderMath(mount);
          bindHint();
        }
      };
    }
  };
  bindHint();
}

// VIEW 3: Anki Cards (spaced-repetition review)
function startDrillSession() {
  if (state.inFlight) return;
  const begin = () => {
    state.view = "drill";
    state.drillCards = [...(state.data.srs.due_cards || [])];
    state.drillIdx = 0;
    state.drillRevealed = false;
    state.drillSessionXp = 0;
    state.drillGoodCount = 0;
    state.drillFirstRatings = new Set();
    state.drillCombo = 0;
    state.drillMood = "thinking";
    render();
    if (state.drillCards.length) void maybeAutoBoost();
  };
  if (state.view === "drill") begin();
  else window.Delight.withViewTransition(begin, "tab");
  if (cloudCourse() && canUseAnkiCompanion() && ankiCompanionAllowed()) {
    const course = state.course, user = userScope();
    readAnkiCompanionStatus().then((status) => {
      if (state.course === course && userScope() === user) adoptAnkiStatus(status);
    });
  }
}

function drillShortcutsOn() {
  return prefGet("anki_shortcuts") !== "off";
}

function drillRevealButtonHtml() {
  return recallRevealButtonHtml("d-reveal", drillShortcutsOn());
}

function drillShortcutsToggleHtml() {
  const on = drillShortcutsOn();
  return `<button type="button" id="btn-anki-shortcuts" class="btn-ghost small shortcuts-toggle" aria-pressed="${on}" title="Space reveals, 1 to 4 rate">${ICONS.keyboard}<span>Shortcuts</span></button>`;
}

function masteryPanelHtml() {
  const mods = Object.values(state.data.srs.by_module || {});
  return `
    <div class="mastery-wrap">
      <button type="button" id="btn-mastery" class="btn-ghost mastery-toggle" aria-expanded="${state.masteryOpen}" aria-controls="mastery-panel">
        ${ICONS.cards} Chapter mastery
      </button>
      <div id="mastery-panel" class="mastery-panel" ${state.masteryOpen ? "" : "hidden"}>
        <p class="deck-section-sub">Cards unlock as you complete each chapter. Open a chapter to see its progress.</p>
        ${mods.map((m) => {
          const pct = m.total ? Math.round((m.mastered / m.total) * 100) : 0;
          return `<details class="mastery-row">
            <summary>
              <span class="deck-mini-name"><span class="street-dot" style="background:${colorHex(m.color)};"></span>${esc(m.chapter || m.street)}</span>
              <span class="deck-mini-count">${pct}% mastered</span>
            </summary>
            <div class="mastery-detail">
              <div class="xp-bar-track"><div class="xp-bar-fill" style="background:${colorHex(m.color)}; --progress: ${(pct / 100).toFixed(3)}"></div></div>
              <div class="mastery-stats tabular"><span>${esc(m.unlocked)} of ${esc(m.total)} unlocked</span><span>${esc(m.mastered)} mastered</span></div>
            </div>
          </details>`;
        }).join("")}
      </div>
    </div>`;
}

function ankiStatusHtml() {
  return state.data.anki_connected
    ? `<span class="status-badge ok anki-auto-status"><span class="status-dot online"></span>AnkiWeb connected</span>`
    : `<button type="button" id="btn-anki-setup" class="btn-ghost small anki-setup">Sync with AnkiWeb</button>`;
}

function bindDrillChrome(root) {
  const setup = root.querySelector("#btn-anki-setup");
  if (setup) setup.onclick = () => { playSound("tap"); openSettingsModal("anki", setup); };
  const shortcuts = root.querySelector("#btn-anki-shortcuts");
  if (shortcuts) shortcuts.onclick = () => {
    const on = !drillShortcutsOn();
    prefSet("anki_shortcuts", on ? "on" : "off");
    shortcuts.setAttribute("aria-pressed", String(on));
    const rev = root.querySelector("#d-reveal");
    if (rev) {
      rev.toggleAttribute("aria-keyshortcuts", on);
      if (on) rev.setAttribute("aria-keyshortcuts", "Space");
      rev.querySelector(".keycap")?.toggleAttribute("hidden", !on);
      if (on && !rev.querySelector(".keycap")) rev.insertAdjacentHTML("beforeend", ` <kbd class="keycap" aria-hidden="true">Space</kbd>`);
    }
    playSound("tap");
  };
  const toggle = root.querySelector("#btn-mastery");
  toggle.onclick = () => {
    state.masteryOpen = !state.masteryOpen;
    toggle.setAttribute("aria-expanded", String(state.masteryOpen));
    root.querySelector("#mastery-panel").hidden = !state.masteryOpen;
  };
}

function renderDrill() {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host").innerHTML = "";
  const root = document.getElementById("app-root");
  const cards = state.drillCards;
  if (!cards.length && state.data.srs.unlocked_count === 0) {
    root.innerHTML = `<section class="drill-stage">
      <h1 class="drill-title">Anki Cards</h1>
      <div class="flashcard drill-done">
        ${mascotHtml("happy", 68)}
        <h2>Your first cards are waiting</h2>
        <p>Finish your first lesson to unlock spaced-repetition cards.</p>
        <button id="drill-first-lesson" class="btn-tactile go pill">Start Lesson 1</button>
      </div>
    </section>`;
    root.querySelector("#drill-first-lesson").onclick = () => openLesson(0, 0);
    return;
  }

  if (!cards.length || state.drillIdx >= cards.length) {
    const reviewed = cards.length;
    const acc = reviewed ? Math.round((state.drillGoodCount / reviewed) * 100) : 100;
    root.innerHTML = `
      <div class="drill-stage">
        <div class="drill-head"><h1 class="drill-title">Anki Cards</h1>${ankiStatusHtml()}</div>
        <div class="flashcard drill-done">
          ${mascotHtml("proud", 68)}
          <h2>Review complete</h2>
          <p>${reviewed ? "Your reviews are scheduled." : "No cards due right now. Great work staying on top of reviews."}</p>
          <div class="drill-summary-grid">
            <div class="summary-tile"><div class="summary-val">${reviewed}</div><div class="summary-lbl">Cards reviewed</div></div>
            <div class="summary-tile"><div class="summary-val">${acc}%</div><div class="summary-lbl">Recalled</div></div>
            <div class="summary-tile"><div class="summary-val">+${state.drillSessionXp}</div><div class="summary-lbl">Session XP</div></div>
          </div>
          <div class="drill-done-actions">
            <button id="d-home" class="btn-tactile go pill">Back to course</button>
            <button id="d-again" class="btn-tactile secondary pill">Practice more cards</button>
          </div>
        </div>
        ${masteryPanelHtml()}
      </div>`;
    bindDrillChrome(root);
    document.getElementById("d-home").onclick = () => showCoursePath();
    document.getElementById("d-again").onclick = () => { playSound("tap"); startDrillSession(); };
    return;
  }

  const c = cards[state.drillIdx];
  const session = { combo: state.drillCombo, xp: state.drillSessionXp, mood: state.drillMood };

  renderPreserving(root, `
    <div class="drill-stage">
      <div class="drill-head"><h1 class="drill-title">Anki Cards</h1><div class="drill-head-actions">${drillShortcutsToggleHtml()}${ankiStatusHtml()}</div></div>
      ${recallDeckHtml({
        card: c, index: state.drillIdx, total: cards.length, remaining: cards.length - state.drillIdx,
        upcoming: cards.slice(state.drillIdx + 1, state.drillIdx + RECALL_STACK_MAX),
        revealed: state.drillRevealed, combo: session.combo, xp: session.xp, mood: session.mood,
        ids: { reveal: "d-reveal", slot: "d-answer-slot", actions: "d-actions" }, shortcuts: drillShortcutsOn(),
        note: state.data.srs.due_count === 0 ? `<span class="practice-pill">Practice review (0 due)</span>` : "",
      })}
      ${masteryPanelHtml()}
    </div>`, ".drill-hud .progress-fill");

  renderMath(root);
  bindDrillChrome(root);
  if (state.drillRefill) {
    state.drillRefill = false;
    markRecallRefill(root);
  }

  const rate = (b, event) => guarded(b, async () => {
    primeAudio();
    const q = Number(b.dataset.q);
    void maybeAutoBoost();
    const res = await api("/api/srs/rate", { card_id: c.card_id, quality: q });
    state.data = res.state;
    const firstRating = !state.drillFirstRatings.has(c.card_id);
    if (firstRating) {
      state.drillFirstRatings.add(c.card_id);
      countCardReview();
      if (q >= 3) state.drillGoodCount++;
    }
    recallFeedback(session, b, q, res.xp);
    state.drillCombo = session.combo;
    state.drillSessionXp = session.xp;
    state.drillMood = session.mood;
    if (q >= 3) noteXpRewards(res.xp);
    const fling = captureRecallFling(b.closest(".recap-front"), q, q === 0 ? state.drillCards.length - state.drillIdx
      : state.drillCards.length - state.drillIdx - 1);
    state.drillIdx = nextRecallIndex(state.drillCards, state.drillIdx, q);
    state.drillRevealed = false;
    state.drillRefill = true;
    if (state.drillIdx >= state.drillCards.length) playSound("achievement");
    renderTopbar();
    renderDrill();
    playRecallFling(root, fling);
    if (event.detail === 0) root.querySelector("#d-reveal, #d-home")?.focus({ preventScroll: true });
    syncProgressToSupabase();
  });

  const rev = document.getElementById("d-reveal");
  if (rev) {
    rev.onclick = () => {
      if (state.inFlight) return;
      primeAudio();
      playSound("tap");
      state.drillRevealed = true;
      revealRecallCard(root, c, { slotId: "d-answer-slot", actionsId: "d-actions", keyed: rev.dataset.keyed === "true", onRate: rate });
    };
  } else {
    root.querySelectorAll(".rate-btn").forEach((b) => { b.onclick = (event) => rate(b, event); });
  }
}

function overlayOpen() {
  if (document.querySelector('dialog[open], #timer-popover[data-open="true"]')) return true;
  try { return Boolean(document.querySelector(":popover-open")); } catch (_) { return false; }
}

// Single-key shortcuts must never fire with modifiers, inside fields, or while an
// overlay is open (WCAG 2.1.4). Lesson micro-checks and Anki both use this guard.
function singleKeyShortcutBlocked(e) {
  return e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey
    || state.modalOpen || state.timer.popoverOpen
    || overlayOpen()
    || e.target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), .cm-editor");
}

// Anki Cards keyboard shortcuts: Space reveals, 1-4 rate
// The same keys work on a lesson's recall cards.
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const lessonRecall = state.view === "mission" && state.lesson && !state.lesson.complete
    && activeLessonBeat()?.kind === "beat_anki";
  if (state.inFlight || (state.view !== "drill" && !lessonRecall) || !drillShortcutsOn() || singleKeyShortcutBlocked(e)) return;
  if (document.activeElement?.matches("button") && e.code === "Space") return;
  const scope = lessonRecall ? document.getElementById("active-beat") : document;
  const revealed = lessonRecall ? Boolean(scope?.querySelector(".rate-btn")) : state.drillRevealed;
  if (e.code === "Space" && !revealed) {
    e.preventDefault();
    const rev = scope?.querySelector("#d-reveal, #lesson-recall-reveal");
    if (rev) {
      rev.dataset.keyed = "true";
      rev.click();
    }
  } else if (revealed) {
    const map = { Digit1: "0", Digit2: "3", Digit3: "4", Digit4: "5" };
    if (map[e.code]) {
      const btn = scope?.querySelector(`.rate-btn[data-q="${map[e.code]}"]:enabled`);
      if (btn) btn.click();
    }
  }
});

function disposeEditor() {
  activeEditor?.view.destroy();
  activeEditor = null;
}

function render() {
  if (state.view !== "mission" || state.passwordRecovery) disposeEditor();
  if (state.passwordRecovery && state.sbUser) return renderAuth("update-password");
  // Whenever accounts are configured, nobody browses signed out. Without Supabase, local studio opens offline.
  if ((state.sbClient || STATIC_MODE) && !state.sbUser) return renderAuth();
  setAnalyticsAuthScreens(false);
  trackAnalyticsView();
  if (state.view === "courses") return renderCourses();
  renderTopbar();
  if (state.view === "map") renderMap({ sheen: true });
  else if (state.view === "mission") renderMission();
  else if (state.view === "settings") renderSettingsPage();
  else if (state.view === "shop") renderShopPage();
  else if (state.view === "league") renderLeaguePage();
  else if (state.view === "friends") renderFriendsPage();
  else renderDrill();
}

async function init() {
  try {
    renderConsentBanner();
    if (analyticsGranted()) await initAnalytics();
    capturePendingLinks();
    if (!STATIC_MODE) {
      state.data = await request("/api/state", null, { signal: AbortSignal.timeout(15000) });
      state.combo = state.data.gamification.combo;
    }
    await initSupabase();
    if (state.sbUser && !state.passwordRecovery) await enterCloud();
    else {
      if (STATIC_MODE || state.passwordRecovery || !state.data || !resumeActiveLesson()) render();
      if (!state.sbClient && !STATIC_MODE) processPendingInviteLinks();
    }
  } catch (_) {
    showStartupRecovery();
  }
}

function showStartupRecovery() {
  setAnalyticsAuthScreens(true);
  const root = document.getElementById("app-root");
  root.innerHTML = `<section class="auth-screen"><div class="auth-backdrop" aria-hidden="true">${authBackdropHtml()}</div><div class="auth-card">
    <div class="auth-hero has-kubo">
      <div class="auth-kubo">${mascotHtml("oops", 132)}</div>
      <h1 class="auth-title" tabindex="-1">Delightful couldn’t load</h1>
      <p class="auth-sub">Check your connection and try again.</p>
    </div>
    <button type="button" class="btn-tactile secondary full" data-startup-retry>Try again</button>
  </div></section>`;
  root.querySelector("h1").focus();
  const retry = root.querySelector("[data-startup-retry]");
  retry.onclick = () => guarded(retry, init);
}

function cloudCourse() {
  return state.course !== null;
}

async function rpc(name, args) {
  const { data, error } = await timedQuery(state.sbClient.rpc(name, args));
  if (error) throw error;
  return data;
}

async function listCourses() {
  const user = state.sbUser?.id;
  const courses = await rpc("list_my_courses");
  if (state.sbUser?.id === user) state.courses = Array.isArray(courses) ? courses : [];
}

function validateCourse(content) {
  const districts = content?.districts;
  if (content?.schema_version !== 1 || !Array.isArray(districts) || !districts.length || !Array.isArray(content.cards)) {
    throw new Error("Use a version 1 course JSON with lesson units and a cards array.");
  }
  const allowedKinds = new Set(["bet", "story_concept", "viz", "mcq", "numeric", "poe", "code", "live_lab", "debrief"]);
  const unitIds = new Set();
  const stepIds = new Set();
  for (const unit of districts) {
    if (!unit?.id || typeof unit.id !== "string" || unitIds.has(unit.id) || !Array.isArray(unit.steps) || !unit.steps.length) {
      throw new Error("Each unit needs a unique ID and at least one step.");
    }
    unitIds.add(unit.id);
    for (const step of unit.steps) {
      if (!step?.id || typeof step.id !== "string" || stepIds.has(step.id) || !allowedKinds.has(step.kind)) {
        throw new Error("Each step needs a unique ID and a supported lesson type.");
      }
      if (step.kind === "bet" && (typeof step.prompt !== "string" ||
          !Array.isArray(step.options) || step.options.length < 2 ||
          step.options.some((option) => typeof option !== "string" || !option.trim()) ||
          new Set(step.options).size !== step.options.length)) {
        throw new Error("Each intuition bet needs a prompt and distinct choices.");
      }
      if ((step.kind === "mcq" && (!Array.isArray(step.options) || !Number.isInteger(step.correct_index) ||
          step.correct_index < 0 || step.correct_index >= step.options.length)) ||
          (step.kind === "numeric" && !Number.isFinite(step.expected))) {
        throw new Error("Each quiz needs a valid answer.");
      }
      if ((step.callouts && (!Array.isArray(step.callouts) || step.callouts.some((c) => !c || typeof c !== "object"))) ||
          (step.hints && (!Array.isArray(step.hints) || step.hints.some((hint) => !Array.isArray(hint) || typeof hint[1] !== "string"))) ||
          (step.obsidian_concepts && !Array.isArray(step.obsidian_concepts))) {
        throw new Error("Use arrays for callouts, hints, and Obsidian concepts.");
      }
      stepIds.add(step.id);
    }
  }
  const cardIds = new Set();
  for (const card of content.cards) {
    if (!card?.card_id || typeof card.card_id !== "string" || cardIds.has(card.card_id) ||
        !unitIds.has(card.module) || typeof card.front !== "string" || typeof card.back !== "string") {
      throw new Error("Each recall card needs a unique ID, a valid unit ID, and text on both sides.");
    }
    cardIds.add(card.card_id);
  }
}

function renderCourseLoader(title, subtitle = "Preparing your lessons…") {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host").replaceChildren();
  document.getElementById("app-root").innerHTML = `<section class="course-loader">
    <div class="course-loader-card">
      <div class="loader-scene" aria-hidden="true">
        <span class="loader-kubo">${mascotHtml("happy", 76)}</span>
        <span class="loader-stones"><i></i><i></i><i></i></span>
      </div>
      <h1>${esc(title)}</h1><p role="status">${esc(subtitle)}</p>
    </div>
  </section>`;
}

function beginCourseLoad(title) {
  const user = state.sbUser?.id;
  let element;
  const timer = setTimeout(() => {
    if (state.sbUser?.id !== user) return;
    renderCourseLoader(title);
    element = document.querySelector(".course-loader");
  }, 120);
  return {
    retitle(nextTitle) {
      title = nextTitle;
      const heading = element?.querySelector("h1");
      if (heading && state.sbUser?.id === user) heading.textContent = nextTitle;
    },
    finish() {
      clearTimeout(timer);
    },
  };
}

async function openCourse(course, pendingLoader = null) {
  if (!course) throw new Error("Course is unavailable. Reload your course list and try again.");
  validateCourse(course.content);
  const user = state.sbUser.id;
  const loader = pendingLoader || beginCourseLoad(course.title);
  if (pendingLoader) loader.retitle(course.title);
  let data, recovered;
  try {
    await Promise.all([progressQueue, localProgressQueue]);
    if (state.sbUser?.id !== user) return;
    const progress = await courseProgressQuery(course, user);
    if (progress.error) throw progress.error;
    data = progress.data;
    if (state.sbUser?.id !== user) return;
    recovered = restorePendingProgress(data, course, user);
  } catch (error) {
    if (pendingLoader || state.sbUser?.id !== user) throw error;
    showCourseLoadFailure(error, () => openCourse(course));
    return;
  } finally {
    if (!pendingLoader) loader.finish();
  }
  if (state.sbUser?.id !== user) return;
  clearInterval(state.timer.interval);
  state.timer.running = false;
  state.timer.left = state.timer.total;
  state.course = course;
  state.progressVersion = data?.updated_at ?? null;
  savedCloudProgress = null;
  progressAttempt = null;
  progressSaveError = false;
  showProgressSyncNotice(false);
  state.progress = recovered || {
    xp: data?.xp ?? 0,
    streak_days: data?.streak_days ?? 0,
    combo: data?.combo ?? 0,
    completed_events: data?.completed_events ?? [],
    srs_state: Object.assign(Object.create(null), data?.srs_state),
    meta: courseWallet(data, state.sbProfile),
  };
  if (!recovered && state.sbProfile && typeof state.sbProfile.gems === "number"
      && (state.sbProfile.last_active_date || "") >= state.progress.meta.last_active_date
      && Number.isInteger(state.sbProfile.streak_days)) {
    state.progress.streak_days = state.sbProfile.streak_days;
  }
  state.combo = state.progress.combo;
  resetCourseView();
  state.data = cloudState(state.progress);
  prefSet("active_course_" + user, course.id);
  closeModal();
  if (!resumeActiveLesson()) render();
  walletStale = true;
  if (recovered) {
    progressRecoveryStored = storePendingProgress(course, user);
  } else {
    savedCloudProgress = state.progress;
  }
  queueCloudProgress();
  checkBadge("friends", state.friends.length);
  probeRunner();
}

// Merges course meta with the account-wide profile wallet. Older progress derives its last active day.
function courseWallet(row, profile) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta : {};
  const wallet = normalizeWallet({ ...meta, ...walletFromProfile(profile) });
  if (!wallet.last_active_date) {
    const studied = (row?.completed_events || []).filter((e) => /^study-\d{4}-\d{2}-\d{2}$/.test(e)).map((e) => e.slice(6)).sort();
    wallet.last_active_date = studied.at(-1) || "";
  }
  return wallet;
}

function resetCourseView() {
  homeScrolledOnce = false;
  state.view = "map";
  state.lesson = null;
  for (const key of ["selectedMcq", "hintState", "stepFeedback", "labCache", "unitSprint"]) {
    state[key] = Object.create(null);
  }
  state.drillCards = [];
}

async function openLocalStudio() {
  await Promise.all([progressQueue, localProgressQueue]);
  state.data = await request("/api/state", null, { signal: AbortSignal.timeout(15000) });
  state.course = null;
  state.progress = null;
  showProgressSyncNotice(false);
  state.combo = state.data.gamification.combo;
  if (state.sbUser) prefSet("active_course_" + state.sbUser.id, "");
  checkProgressAchievements();
  resetCourseView();
  closeModal();
  if (!resumeActiveLesson()) render();
}

function day(offset = 0, base) {
  const d = base ? new Date(base + "T12:00:00") : new Date();
  d.setDate(d.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

function sm2(progress, quality, today = day()) {
  const { repetitions = 0, ease_factor = 2.5, interval_days = 0, lapses = 0 } = progress;
  if (quality >= 3 && repetitions >= 1 && progress.last_reviewed === today && progress.due_date > today) {
    return progress;
  }
  let interval = 0;
  if (quality >= 3) {
    if (!repetitions) interval = 1;
    else if (repetitions === 1) interval = quality === 3 ? 3 : 6;
    else interval = Math.max(1, Math.round(interval_days * (quality === 3 ? 1.2 : ease_factor * (quality === 5 ? 1.3 : 1))));
  }
  const missed = 5 - quality;
  return {
    unlocked: true,
    repetitions: quality < 3 ? 0 : repetitions + 1,
    ease_factor: Math.max(1.3, Math.round((ease_factor + 0.1 - missed * (0.08 + missed * 0.02)) * 1000) / 1000),
    interval_days: interval,
    lapses: lapses + Number(quality < 3),
    due_date: interval ? day(interval, today) : today,
    last_reviewed: today,
  };
}

function cloudState(progress) {
  const { districts, cards } = state.course.content;
  const today = day();
  const byModule = Object.create(null);
  const unitPacks = Object.create(null);
  const unlocked = [];
  const due = [];
  districts.forEach((district) => {
    const available = cards.filter((card) => card.module === district.id).map((card) => {
      const p = progress.srs_state[card.card_id] || {};
      const previews = Object.fromEntries([0, 3, 4, 5].map((q) => {
        const interval = sm2(p, q, today).interval_days;
        return [q, interval ? interval + "d" : "Today"];
      }));
      return { ...card, chapter: district.chapter, unit_color: district.color, interval_previews: previews };
    });
    const studied = available.filter((card) => progress.srs_state[card.card_id]?.unlocked);
    unitPacks[district.id] = [...available.slice(0, 3), ...unlocked.slice(-1)];
    unlocked.push(...studied);
    due.push(...studied.filter((card) => (progress.srs_state[card.card_id]?.due_date || today) <= today));
    byModule[district.id] = {
      chapter: district.chapter,
      color: district.color,
      unlocked: studied.length,
      total: available.length,
      mastered: studied.filter((card) => progress.srs_state[card.card_id].repetitions >= 2).length,
    };
  });
  const rank = [...DEFAULT_LEVEL_REWARDS].reverse().find((r) => progress.xp >= r.threshold) || DEFAULT_LEVEL_REWARDS[0];
  const next = DEFAULT_LEVEL_REWARDS[rank.level];
  return {
    districts,
    gamification: {
      ...progress,
      ...walletView(progress.meta, questDay(), progress.streak_days, state.sbProfile?.xp ?? progress.xp),
      level_rewards: DEFAULT_LEVEL_REWARDS,
      level: rankName(rank.level),
      next_threshold: next?.threshold ?? rank.threshold,
      pct: next ? ((progress.xp - rank.threshold) / (next.threshold - rank.threshold)) * 100 : 100,
      sound_enabled: prefGet("sound") !== "off",
    },
    srs: {
      due_count: due.length,
      total_cards: cards.length,
      unlocked_count: unlocked.length,
      due_cards: due.length ? due.slice(0, 12) : unlocked.slice(0, 8),
      unit_packs: unitPacks,
      by_module: byModule,
    },
    anki_connected: canUseAnkiCompanion() && ankiCompanionAllowed() && Boolean(state.data?.anki_connected),
  };
}

// The UI applies mutations immediately. The queues only serialize persistence.
let progressQueue = Promise.resolve();
let progressQueueActive = false;
let localProgressQueue = Promise.resolve();
let localLessonWrites = 0;
const localBoostReceipts = new Map();
let savedCloudProgress = null;
let progressSaveError = false;
let progressAttempt = null;
let progressRecoveryStored = false;
const PAGE_PROGRESS_OWNER = newProgressId();

function newProgressId() {
  return globalThis.crypto?.randomUUID?.() || Date.now() + "-" + Math.random().toString(36).slice(2);
}

function recoveryKey(kind, user = state.sbUser?.id, course = state.course?.id) {
  return ["recovery", encodeURIComponent(user || "local"), encodeURIComponent(course || "local"), kind].join(":");
}

function readRecovery(key) {
  try { return JSON.parse(prefGet(key)); } catch (_) { return null; }
}

function courseProgressQuery(course, user) {
  const query = state.sbClient.from("course_progress").select("*")
    .eq("course_id", course.id).eq("user_id", user);
  return timedQuery(query).maybeSingle();
}

function timedQuery(query) {
  return query.abortSignal?.(AbortSignal.timeout(15000)) || query;
}

// A pending wallet/step snapshot contains progress only. Course content always comes from Supabase.
function storePendingProgress(course = state.course, user = state.sbUser?.id) {
  const key = recoveryKey("progress", user, course.id);
  const existing = readRecovery(key);
  if (existing && existing.owner !== PAGE_PROGRESS_OWNER) return false;
  return prefSet(key, JSON.stringify({
    owner: PAGE_PROGRESS_OWNER, version: state.progressVersion ?? null, progress: state.progress,
    attemptedId: progressAttempt?.id ?? null,
  }));
}

function restorePendingProgress(row, course, user) {
  const key = recoveryKey("progress", user, course.id);
  const stored = prefGet(key);
  const pending = readRecovery(key);
  const progress = pending?.progress;
  if (!progress || !Number.isFinite(progress.xp) || !Array.isArray(progress.completed_events)
      || !progress.srs_state || typeof progress.srs_state !== "object") return null;
  const landed = pending.attemptedId && row?.meta?.client_save_id === pending.attemptedId;
  if (!landed && pending.version !== (row?.updated_at ?? null)) {
    throw Object.assign(new Error("Your synced progress changed while this device had progress waiting to upload."), {
      discardPending: () => {
        if (prefGet(key) === stored) prefRemove(key);
      },
    });
  }
  prefSet(key, JSON.stringify({ ...pending, owner: PAGE_PROGRESS_OWNER }));
  return progress;
}

function showProgressSyncNotice(needsRetry) {
  const host = document.getElementById?.("toast-container");
  if (!host) return;
  host.querySelector("#progress-sync-notice")?.remove();
  if (!needsRetry) return;
  const note = document.createElement("div");
  note.id = "progress-sync-notice";
  note.className = "toast sync-notice";
  note.innerHTML = `<span>${progressRecoveryStored ? "Progress saved here. Sync is paused." : "Progress is still in this tab. Keep it open to retry."}</span>
    <button type="button" class="btn-ghost">Retry sync</button>
    <button type="button" class="notification-close" aria-label="Dismiss sync notification">&times;</button>`;
  note.querySelector(".notification-close").onclick = () => fadeToast(note);
  note.querySelector("button").onclick = (event) => {
    const button = event.currentTarget;
    if (button.disabled) return;
    button.disabled = true;
    queueCloudProgress();
  };
  host.appendChild(note);
  if (progressRecoveryStored) setTimeout(() => {
    const dismissWhenIdle = () => {
      if (!note.matches(":hover, :focus-within")) fadeToast(note);
    };
    note.addEventListener("mouseleave", dismissWhenIdle);
    note.addEventListener("focusout", () => setTimeout(dismissWhenIdle, 0));
    dismissWhenIdle();
  }, 6500);
}


function updateCloudProgress(path, body) {
  const result = applyLocalProgressMutation(path, body);
  progressRecoveryStored = storePendingProgress();
  queueCloudProgress();
  return result;
}

function queueCloudProgress() {
  if (progressQueueActive) return;
  const course = state.course;
  const user = state.sbUser.id;
  progressQueueActive = true;
  progressQueue = Promise.resolve().then(async () => {
    while (state.course === course && state.sbUser?.id === user
        && (state.progress !== savedCloudProgress || progressAttempt || pendingClaims().length || walletStale)) {
      await flushCloudProgress(course, user);
    }
  }).catch((err) => {
    if (state.course !== course || state.sbUser?.id !== user) return;
    if (!progressSaveError && err.syncConflict) toast(err.message, "error");
    progressSaveError = true;
    showProgressSyncNotice(true);
  }).finally(() => {
    progressQueueActive = false;
  });
}

window.addEventListener("online", () => {
  if (state.course && state.sbUser && progressSaveError) queueCloudProgress();
});

function quizFeedback(step, body) {
  if (step.kind === "mcq") {
    return { correct: body.choice === step.correct_index, explanation: step.explanations?.[body.choice] };
  }
  if (step.kind === "numeric") {
    const tol = step.tol ?? 0.01;
    const correct = Math.abs(body.answer - step.expected) <= tol;
    return { correct, explanation: correct ? step.explanation : `Check your calculation. The tolerance is ±${tol}.` };
  }
  if ((body.prediction || "").trim().length < PREDICTION_MIN_LENGTH) {
    return { correct: false, explanation: "Write a brief prediction before revealing the outcome." };
  }
  return { correct: true, reveal_md: step.reveal_md };
}

function applyLocalProgressMutation(path, body) {
  const course = state.course;
  const progress = structuredClone(state.progress);
  progress.srs_state = Object.assign(Object.create(null), progress.srs_state);
  const today = day();
  const wallet = progress.meta = normalizeWallet(progress.meta);
  // Rewards are only previewed here. Each one queues a claim that claim_rewards checks, prices and
  // records once on the server; the server's wallet then replaces this preview.
  const claims = progress.claims = Array.isArray(progress.claims) ? [...progress.claims] : [];
  const claim = (kind, fields = {}) => {
    const entry = { id: newProgressId(), kind, ...fields };
    claims.push(entry);
    return entry.id;
  };
  const award = (event, points, lessonsFinished = 0) => {
    const activity = applyDailyActivity(wallet, progress, today);
    if (progress.completed_events.includes(event)) return { gained: 0, ...activity };
    progress.completed_events.push(event);
    const oldRank = rankLevel(progress.xp);
    const earned = earnWalletXp(wallet, points, today, Date.now(), progress.combo, state.sbProfile?.xp ?? progress.xp);
    progress.xp += earned.gained;
    const level = rankLevel(progress.xp);
    // Steps, passing reviews and lessons finished each feed their own quest kind, and every award
    // moves the day's XP (the server recounts all of it from its ledger).
    const quests_won = countWalletQuestEvent(wallet, event, lessonsFinished, questDay(), Date.now());
    if (quests_won.length) trackEvent("quest_won", { quests: quests_won.length });
    return {
      gained: earned.gained, xp: progress.xp, level: rankName(level), leveled_up: level > oldRank,
      mult: earned.mult, boosted: earned.mult > 1, daily_goal_reached: earned.daily_goal_reached,
      daily_goal_gems: earned.daily_goal_gems, quests_won, ...activity,
    };
  };
  // A card unlocks with the lesson that teaches it (older bundles without lesson_step_ids fall back to the unit).
  const unlock = (unit, stepId) => {
    for (const card of course.content.cards) {
      const teaches = Array.isArray(card.lesson_step_ids) ? card.lesson_step_ids.includes(stepId) : card.module === unit;
      if (teaches) progress.srs_state[card.card_id] = { ...progress.srs_state[card.card_id], unlocked: true };
    }
  };

  let result = {};
  if (path === "/api/booster/activate") {
    const extend = body?.extend === true;
    activateWalletBoost(wallet, Date.now(), BOOST_MINUTES, 2, extend);
    result.claim_id = claim("boost", extend ? { extend: true } : {});
  } else if (path === "/api/shop/buy") {
    buyWalletItem(wallet, body?.item_id, progress.xp);
    result.claim_id = claim("shop", { item_id: body.item_id });
  } else if (path === "/api/quest/progress") {
    // Retired: quests settle with each step, review and sprint claim on the server.
    result = { quest_claimed: false, claim_id: null };
  } else if (path === "/api/chest/open") {
    const event = `chest-${body?.lesson_id || ""}`;
    if (!body?.lesson_id || progress.completed_events.includes(event)) throw new Error("This lesson's chest is already open");
    const lessonSteps = course.content.districts.flatMap((d) => d.lessons || [])
      .find((l) => l.id === body.lesson_id || l.step_ids?.[0] === body.lesson_id)?.step_ids;
    if (!lessonSteps?.length) throw new Error("Unknown lesson");
    const codeSteps = new Set(course.content.districts.flatMap((d) => d.steps).filter((s) => SKIPPABLE_KINDS.has(s.kind)).map((s) => s.id));
    const finished = (id) => progress.completed_events.includes(`step-${id}`)
      || (codeSteps.has(id) && progress.completed_events.includes(`skip-${id}`));
    if (!lessonSteps.every(finished)) throw new Error("Finish every step of the lesson to open its chest");
    // The server rolls the chest; the caller waits for that claim's result.
    progress.completed_events.push(event);
    result = { claim_id: claim("chest", { lesson_id: body.lesson_id }) };
  } else if (path === "/api/lesson/replay") {
    // No preview: claim_lesson_replay (migration 0012) decides and pays; the caller waits for its result.
    const lesson = course.content.districts.flatMap((d) => d.lessons || [])
      .find((l) => l.id === body?.lesson_id || l.step_ids?.[0] === body?.lesson_id);
    if (!lesson?.step_ids?.length) throw new Error("Unknown lesson");
    if (!lesson.step_ids.every((id) => progress.completed_events.includes(`step-${id}`))) {
      throw new Error("Pass every step of the lesson before replaying it for XP");
    }
    result = { claim_id: claim("replay", { lesson_id: lesson.id }) };
  } else if (path === "/api/skip_step") {
    // No claim: a skip pays nothing. The marker lets the lesson count as finished (and its chest open).
    const step = course.content.districts.flatMap((d) => d.steps).find((s) => s.id === body?.step_id);
    if (!step || !SKIPPABLE_KINDS.has(step.kind)) throw new Error("Only code exercises and labs can be skipped.");
    const event = "skip-" + step.id;
    if (!progress.completed_events.includes("step-" + step.id) && !progress.completed_events.includes(event)) {
      progress.completed_events.push(event);
      // Not a reward claim: the queue sends it to record_code_skip (lesson-level record, pays nothing).
      claim("skip", { step_id: step.id });
      // A skip pays nothing, but a lesson it finishes still counts toward today's quests.
      const district = course.content.districts.find((d) => d.steps.some((x) => x.id === step.id));
      const finished = (district?.lessons || []).filter((l) => l.step_ids.includes(step.id)
        && l.step_ids.every((sid) => progress.completed_events.includes(`step-${sid}`)
          || progress.completed_events.includes(`skip-${sid}`))).length;
      if (finished) countWalletQuestEvent(wallet, null, finished, questDay(), Date.now());
    }
    result = { skipped: true };
  } else if (path === "/api/daily-goal") {
    throw new Error("The daily quest target is fixed.");
  } else if (path === "/api/srs/rate") {
    const card = course.content.cards.find((c) => c.card_id === body.card_id);
    if (!card || ![0, 3, 4, 5].includes(body.quality)) throw new Error("Invalid recall rating.");
    if (!progress.srs_state[card.card_id]?.unlocked) throw new Error("That card is still locked.");
    const prior = progress.srs_state[card.card_id] || {};
    progress.srs_state[card.card_id] = sm2(prior, body.quality, today);
    if (body.quality >= 3) result.xp = award(`review-${today}-${card.card_id}`, 10);
    claim("review", { card_id: card.card_id, quality: body.quality });
  } else if (path === "/api/sprint/claim") {
    result.xp = award("focus-" + new Date().toISOString().slice(0, 16), 25);
    claim("sprint");
  } else if (path === "/api/achievement/claim") {
    const def = ACHIEVEMENT_DEFS.find((a) => a.id === body.achievement_id);
    if (!def) throw new Error("Unknown achievement.");
    // Achievements pay gems once (they no longer add XP).
    const event = "ach-" + def.id;
    result.gems = 0;
    const claimed = (id) => progress.completed_events.includes("ach-" + id) || state.sbProfile?.achievements?.includes(id);
    if (!claimed(def.id) && !ACHIEVEMENT_HIGHER.get(def.id).some(claimed)) {
      progress.completed_events.push(event);
      wallet.gems += def.xp;
      result.gems = def.xp;
      result.claim_id = claim("achievement", { achievement_id: def.id });
    }
  } else {
    const district = course.content.districts.find((d) => d.steps.some((s) => s.id === body.step_id));
    const step = district?.steps.find((s) => s.id === body.step_id);
    if (!step) throw new Error("That lesson step is unavailable.");
    let points = ({ bet: 10, story_concept: 10, viz: 15, live_lab: 20, debrief: 30 })[step.kind] ?? 10;
    if (path === "/api/quiz") {
      result = quizFeedback(step, body);
      if (step.kind === "poe" && !result.correct) return { ...result, state: state.data };
      points = ({ mcq: 20, numeric: 25, poe: 15 })[step.kind];
    } else if (path === "/api/run_code") {
      points = Math.min(50, step.xp ?? 35);
      result = { passed: body.passed };
    }
    if (step.kind !== "bet" && result.correct !== false && result.passed !== false) unlock(district.id, step.id);
    if (result.correct === false || result.passed === false) {
      progress.combo = 0;
    } else {
      if (result.correct || result.passed) progress.combo++;
      // The lessons this step finishes (every other step already passed or skipped) count too.
      const finishedLessons = (district.lessons || []).filter((l) => l.step_ids.includes(step.id)
        && l.step_ids.every((sid) => sid === step.id || progress.completed_events.includes(`step-${sid}`)
          || progress.completed_events.includes(`skip-${sid}`))).length;
      result.xp = award("step-" + step.id, points, finishedLessons);
      if (result.xp.gained > 0) {
        claim("step", { step_id: step.id, combo: progress.combo, first_try: Boolean(body.first_try && result.correct === true) });
      }
      const unitDone = district.steps.every((s) => progress.completed_events.includes("step-" + s.id));
      if (unitDone && result.xp.gained > 0 && !wallet.unit_rewards.includes(district.id)) {
        wallet.unit_rewards = [...wallet.unit_rewards, district.id];
        // Friends learn about the finished unit through the friend_activity feed (migration 0016).
        void recordFriendUnit(district);
        grantBoost(wallet, 200, BOOST_MINUTES * 60);
        wallet.badge_boost_uses += 1;
        result.xp.unit_token = true;
      }
    }
  }
  state.progress = progress;
  state.data = cloudState(progress);
  return { ...result, state: state.data };
}

// course_progress keeps learning state only. XP, streak and the wallet are server-owned (0009), and
// the database strips wallet keys from meta anyway.
const WALLET_META_KEYS = ["gems", "weekly_xp", "weekly_xp_reset_date", "streak_freezes", "streak_frozen_dates",
  "last_active_date", "xp_boost_until", "xp_boost_mult", "xp_boost_tokens", "daily_xp", "daily_xp_date", "daily_goal",
  "daily_goal_claimed_date", "daily_goal_reward_date", "unlocked_cosmetics", "unit_rewards", "quest_date",
  "quest_progress", "quest_claimed_date", "xp_boost_pct", "xp_boost_queue", "quest_wins_date", "quest_wins",
  "quest_tiers_won", "quest_schema", "quest_counts_date", "quest_steps", "quest_reviews", "quest_sprints",
  "quest_lessons", "quest_replays", "quest_kinds"];

function progressRowPayload(progress, saveId) {
  const meta = { ...progress.meta, client_save_id: saveId };
  WALLET_META_KEYS.forEach((key) => delete meta[key]);
  return { combo: progress.combo, completed_events: progress.completed_events, srs_state: progress.srs_state, meta };
}

let walletStale = false;
const claimWaiters = new Map();
const replayOutcomes = new Map();

function pendingClaims(progress = state.progress) {
  return Array.isArray(progress?.claims) ? progress.claims.slice(0, 100) : [];
}

// Resolves with the server's result for one claim, or null if it hasn't settled in time
// (offline: the claim stays queued and still pays once when it reaches the server).
function awaitClaim(id, ms = 20000) {
  if (!id) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { claimWaiters.delete(id); resolve(null); }, ms);
    claimWaiters.set(id, (result) => { clearTimeout(timer); resolve(result); });
  });
}

// Replaces the local preview with the server's wallet, course XP, quest and claim markers.
function adoptServerWallet(progress, res) {
  const w = res?.wallet;
  if (!w) return progress;
  const quests = res.quests && Array.isArray(res.quests.tiers) ? res.quests : null;
  // The server counts today's quests itself: adopt its kinds for the day and its per-kind
  // progress (the xp kind reads the adopted daily_xp directly).
  const questByMetric = quests
    ? Object.fromEntries(quests.tiers.map((t) => [t.metric, Math.max(0, Number(t.progress) || 0)])) : {};
  const meta = normalizeWallet({
    ...progress.meta, ...walletFromProfile(w),
    daily_goal_claimed_date: w.daily_goal_claimed_date,
    ...(quests ? {
      quest_schema: QUEST_SCHEMA, quest_counts_date: quests.date || "",
      quest_kinds: quests.tiers.map((t) => t.metric),
      quest_steps: questByMetric.steps ?? 0, quest_reviews: questByMetric.reviews ?? 0,
      quest_lessons: questByMetric.lessons ?? 0, quest_replays: questByMetric.replays ?? 0,
      quest_sprints: questByMetric.sprints ?? 0,
      quest_wins_date: quests.date || "", quest_wins: Number(quests.wins) || 0,
      quest_tiers_won: quests.tiers.filter((t) => t.won).map((t) => `${quests.date}:${t.id}`),
    } : {}),
  });
  const queued = pendingClaims(progress);
  const markers = [
    ...(res.claimed_achievements || []).map((id) => "ach-" + id),
    ...(res.opened_chests || []).map((id) => "chest-" + id),
    ...queued.filter((c) => c.kind === "achievement").map((c) => "ach-" + c.achievement_id),
    ...queued.filter((c) => c.kind === "chest").map((c) => "chest-" + c.lesson_id),
  ];
  const events = [...new Set([...progress.completed_events.filter((e) => !/^(ach|chest)-/.test(e)), ...markers])];
  return {
    ...progress, meta, completed_events: events,
    xp: Number.isInteger(res.course_xp) ? res.course_xp : progress.xp,
    streak_days: Number.isInteger(w.streak_days) ? w.streak_days : progress.streak_days,
  };
}

function settleClaims(res, sent) {
  const before = state.progress;
  const sentIds = new Set(sent.map((c) => c.id));
  const next = adoptServerWallet({ ...before, claims: pendingClaims(before).filter((c) => !sentIds.has(c.id)) }, res);
  const sameRow = next.completed_events.length === before.completed_events.length
    && next.completed_events.every((e, i) => e === before.completed_events[i]);
  state.progress = next;
  if (savedCloudProgress === before && sameRow) savedCloudProgress = next;
  if (state.sbProfile && res?.wallet) state.sbProfile = { ...state.sbProfile, ...res.wallet };
  const results = Array.isArray(res?.results) ? res.results : [];
  for (const r of results) {
    if (r.status === "rejected" && r.kind === "achievement") {
      const id = sent.find((c) => c.id === r.id)?.achievement_id;
      state.achievements = state.achievements.filter((a) => a !== id);
    }
    if (r.status === "rejected" && (r.kind === "shop" || r.kind === "boost")) toast(r.reason || "The server didn't accept that purchase.", "error");
  }
  if (Array.isArray(res?.wallet?.achievements)) {
    state.achievements = [...new Set([...state.achievements, ...res.wallet.achievements])];
  }
  prefSet("achievements", JSON.stringify(state.achievements));
  state.data = cloudState(next);
  for (const r of results) {
    claimWaiters.get(r.id)?.(r);
    claimWaiters.delete(r.id);
  }
  // A render problem must never turn a settled claim into a failed save.
  try {
    if (!state.passwordRecovery && state.view !== "courses") {
      renderTopbar();
      if (state.view === "map") renderMap();
    }
  } catch (_) {}
}

async function flushCloudProgress(course = state.course, user = state.sbUser?.id) {
  if (!course || state.course !== course || state.sbUser?.id !== user) return;
  const progress = state.progress;
  if (navigator.onLine === false) throw new Error("Offline");
  if (progressAttempt && progressAttempt.progress !== savedCloudProgress) {
    const latest = await courseProgressQuery(course, user);
    if (latest.error) throw latest.error;
    if (state.course !== course || state.sbUser?.id !== user) return;
    if (latest.data?.meta?.client_save_id === progressAttempt.id) {
      state.progressVersion = latest.data.updated_at;
      savedCloudProgress = progressAttempt.progress;
    } else if ((latest.data?.updated_at ?? null) !== state.progressVersion) {
      throw Object.assign(new Error("Another session saved first. Reopen this course to review the sync conflict."), { syncConflict: true });
    } else {
      progressAttempt = null;
    }
  }
  if (progress !== savedCloudProgress) {
    progressAttempt = { id: newProgressId(), progress };
    progressRecoveryStored = storePendingProgress(course, user);
    const payload = progressRowPayload(progress, progressAttempt.id);
    const table = state.sbClient.from("course_progress");
    const save = state.progressVersion
      ? table.update(payload).eq("course_id", course.id).eq("user_id", user).eq("updated_at", state.progressVersion)
      : table.upsert({ course_id: course.id, user_id: user, ...payload }, { onConflict: "course_id,user_id", ignoreDuplicates: true });
    const { data, error } = await timedQuery(save.select("updated_at")).maybeSingle();
    if (error) throw error;
    if (!data) throw Object.assign(new Error("Another session saved first. Reopen this course to review the sync conflict."), { syncConflict: true });
    if (state.course !== course || state.sbUser?.id !== user) return;
    state.progressVersion = data.updated_at;
    savedCloudProgress = progress;
  }
  if (state.progress !== savedCloudProgress) {
    progressRecoveryStored = storePendingProgress(course, user);
    return;
  }
  await syncProgressToSupabase({ strict: true });
  if (state.course !== course || state.sbUser?.id !== user) return;
  const claims = pendingClaims();
  // Code skips go first, so a lesson finished by a skip is on record before this flush's quest claim.
  const skips = claims.filter((c) => c.kind === "skip");
  for (const skip of skips) {
    try {
      await rpc("record_code_skip", { p_course_id: course.id, p_step_id: skip.step_id });
    } catch (err) {
      // Before migration 0011 is applied the function is missing; the skip marker still saved, so go on.
      // A permanently invalid skip (22023, e.g. the step changed kind) is dropped too, so the queue never wedges.
      if (!["PGRST202", "42883", "22023"].includes(err?.code)) throw err;
    }
    if (state.course !== course || state.sbUser?.id !== user) return;
  }
  // Replays pay through claim_lesson_replay (0012). Each runs once even if this flush fails later, and the wallet
  // then refreshes through claim_rewards below.
  const replays = claims.filter((c) => c.kind === "replay");
  for (const replay of replays) {
    if (replayOutcomes.has(replay.id)) continue;
    let outcome;
    try {
      outcome = await rpc("claim_lesson_replay", { p_course_id: course.id, p_lesson_id: replay.lesson_id });
    } catch (err) {
      // Before 0012 is applied the function is missing; an invalid lesson (22023) is dropped. Neither pays.
      if (!["PGRST202", "42883", "22023"].includes(err?.code)) throw err;
      outcome = { status: "unavailable", gained: 0 };
    }
    replayOutcomes.set(replay.id, { ...outcome, id: replay.id, kind: "replay" });
    walletStale = true;
    if (state.course !== course || state.sbUser?.id !== user) return;
  }
  if (claims.length || walletStale) {
    const res = await rpc("claim_rewards", { p_course_id: course.id, p_claims: claims.filter((c) => c.kind !== "skip" && c.kind !== "replay") });
    if (state.course !== course || state.sbUser?.id !== user) return;
    settleClaims(res, claims);
    walletStale = false;
    for (const replay of replays) {
      const outcome = replayOutcomes.get(replay.id);
      replayOutcomes.delete(replay.id);
      claimWaiters.get(replay.id)?.(outcome);
      claimWaiters.delete(replay.id);
    }
  }
  progressAttempt = null;
  const key = recoveryKey("progress", user, course.id);
  if (state.progress !== savedCloudProgress) {
    progressRecoveryStored = storePendingProgress(course, user);
  } else if (readRecovery(key)?.owner === PAGE_PROGRESS_OWNER) {
    prefRemove(key);
    progressRecoveryStored = false;
  }
  progressSaveError = false;
  showProgressSyncNotice(false);
}

async function guarded(button, action) {
  if (state.inFlight || button?.disabled) return;
  state.inFlight = true;
  if (button) button.disabled = true;
  try {
    await action();
  } catch (err) {
    toast(err.message || "Try again.", "error");
  } finally {
    state.inFlight = false;
    if (button?.isConnected) button.disabled = false;
  }
}

// ==================== Auth: sign in, sign up, reset, check email, recovery ====================
const AUTH_COOLDOWN_SECONDS = 60;
const RECOVERY_FLAG_KEY = "course_studio_pw_recovery";
const authEmailSentAt = new Map();
let authTimer = null;

const AUTH_VIEWS = {
  "sign-in": { mood: "happy", title: "Welcome back", sub: "Sign in to pick up your streak right where you left off.", submit: "Sign in", busy: "Signing in…" },
  "sign-up": { mood: "proud", title: "Create your account", sub: "Save your progress and learn alongside your squad.", submit: "Create account", busy: "Creating account…" },
  reset: { mood: "thinking", title: "Reset password", sub: "Enter your email and we'll send you a link to choose a new one.", submit: "Send reset link", busy: "Sending reset link…" },
  "check-email": { mood: "proud", title: "Check your email" },
  "update-password": { mood: "happy", title: "Set a new password", sub: "Choose a new password to finish signing in.", submit: "Update password", busy: "Updating password…" },
};

// Where Supabase should send people back to: this page's canonical URL (directories end in "/"),
// matching the redirect allow-list in supabase/config.toml.
function authRedirectUrl() {
  let path = window.location.pathname;
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path.slice(path.lastIndexOf("/") + 1))) path += "/";
  return window.location.origin + path;
}

// Smart invite links: ?invite=CODE, ?friend=USERNAME, or both. They wait in localStorage across
// sign-up, sign-in and email confirmation, and are accepted once a session exists.
const PENDING_LINK_MAX_AGE = 14 * 86400000;

function cleanInviteCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return INVITE_CODE_RE.test(code) ? code : "";
}

function cleanFriendName(value) {
  const name = String(value || "").trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_]{2,24}$/.test(name) ? name : "";
}

function cleanFriendToken(value) {
  const token = String(value || "").trim().toLowerCase();
  return /^[a-f0-9]{32}$/.test(token) ? token : "";
}

function parsePendingLinkParams(search = window.location.search) {
  const query = new URLSearchParams(search);
  const invite = cleanInviteCode(query.get("invite") ?? query.get("course"));
  const friend = cleanFriendName(query.get("friend") ?? query.get("add_friend"));
  const friendToken = friend ? cleanFriendToken(query.get("ft")) : "";
  return invite || friend ? { invite, friend, friendToken } : null;
}

function readPendingLinks(now = Date.now()) {
  let stored = null;
  try { stored = JSON.parse(localStorage.getItem(PENDING_LINKS_KEY) || "null"); } catch (_) {}
  const source = stored && typeof stored === "object" ? stored : state.pendingLinks;
  if (!source) return null;
  const invite = cleanInviteCode(source.invite);
  const friend = cleanFriendName(source.friend);
  if ((!invite && !friend) || !(now - Number(source.savedAt || 0) < PENDING_LINK_MAX_AGE)) {
    clearPendingLinks();
    return null;
  }
  return { invite, friend, friendToken: friend ? cleanFriendToken(source.friendToken) : "", savedAt: Number(source.savedAt) };
}

function savePendingLinks(links) {
  const entry = { invite: links.invite || "", friend: links.friend || "", friendToken: links.friendToken || "", savedAt: Date.now() };
  state.pendingLinks = entry;
  try {
    localStorage.setItem(PENDING_LINKS_KEY, JSON.stringify(entry));
    return true;
  } catch (_) {
    return false;
  }
}

function clearPendingLinks() {
  state.pendingLinks = null;
  try { localStorage.removeItem(PENDING_LINKS_KEY); } catch (_) {}
}

// Runs at boot, before auth. Only the invite parameters leave the address bar; auth callbacks stay.
function capturePendingLinks() {
  const links = parsePendingLinkParams();
  const query = new URLSearchParams(window.location.search);
  const aliases = ["invite", "course", "friend", "add_friend", "ft"];
  if (!aliases.some((key) => query.has(key))) return readPendingLinks();
  if (links) {
    const prior = readPendingLinks();
    const friend = links.friend || prior?.friend || "";
    const friendToken = links.friend ? links.friendToken : prior?.friendToken || "";
    savePendingLinks({ invite: links.invite || prior?.invite || "", friend, friendToken });
  }
  aliases.forEach((key) => query.delete(key));
  const rest = query.toString();
  history.replaceState(null, "", window.location.origin + window.location.pathname + (rest ? "?" + rest : "") + window.location.hash);
  return readPendingLinks();
}

// Email links carry the invite too when the redirect allow-list accepts query strings (a "**" entry).
function authEmailRedirectUrl() {
  const base = authRedirectUrl();
  const pending = readPendingLinks();
  const wildcard = CONFIG.redirectAllowsQuery === true || /\.github\.io$/i.test(window.location.hostname || "");
  if (!pending || !wildcard) return base;
  const params = new URLSearchParams();
  if (pending.invite) params.set("invite", pending.invite);
  if (pending.friend) params.set("friend", pending.friend);
  if (pending.friend && pending.friendToken) params.set("ft", pending.friendToken);
  return base + "?" + params.toString();
}

function inviteBannerText(links) {
  if (!links) return "";
  if (links.invite && links.friend) return `@${links.friend} invited you to join course ${links.invite} and connect as friends. Sign in or create a free account to accept.`;
  if (links.invite) return `You have an invite to course ${links.invite}. Sign in or create a free account to join automatically.`;
  return `@${links.friend} sent you a friend link. Sign in or create a free account to connect.`;
}

function inviteBannerHtml() {
  const text = inviteBannerText(readPendingLinks());
  return text ? `<div class="invite-banner" role="note">${mascotHtml("happy", 40)}<p>${esc(text)}</p></div>` : "";
}

let pendingLinksRun = null;

// Accepts stored links once per session. The entry is cleared before any network call, so a failure never loops.
function processPendingInviteLinks(options = {}) {
  pendingLinksRun ??= acceptPendingLinks(options).finally(() => { pendingLinksRun = null; });
  return pendingLinksRun;
}

async function acceptPendingLinks({ openJoined = true } = {}) {
  const links = readPendingLinks();
  const outcome = { courseId: null, friend: null };
  if (!links) return outcome;
  if (!state.sbClient) {
    clearPendingLinks();
    toast("Invite links need an online account, so this one was skipped in Local Studio.");
    return outcome;
  }
  if (!state.sbUser || state.passwordRecovery) return outcome;
  clearPendingLinks();
  if (links.friend) {
    // Self links fail fast without a prompt; everyone else gets asked first (0009 consent).
    const self = links.friend === state.sbProfile?.username;
    const accepted = self || await confirmFriendLink(links.friend, Boolean(links.friendToken));
    if (accepted) {
      const res = await addFriendByUsername(links.friend, links.friendToken).catch(() => ({ ok: false, message: friendLinkError(null, links.friend) }));
      toast(res.message);
      if (res.ok && !res.requested) {
        outcome.friend = links.friend;
        playSound("correct");
      }
    } else {
      toast(`Friend link from @${links.friend} dismissed.`);
    }
  }
  if (links.invite) {
    try {
      const joined = await rpc("join_course_by_code", { p_code: links.invite });
      await listCourses();
      const course = state.courses.find((c) => c.id === joined?.id);
      if (course) {
        outcome.courseId = course.id;
        prefSet("active_course_" + state.sbUser.id, course.id);
        if (openJoined && state.course?.id !== course.id) await openCourse(course);
        toast(`Joined ${course.title}!`);
      }
    } catch (err) {
      toast(err?.code === "22023" || /invalid invite/i.test(err?.message || "")
        ? `Invite code ${links.invite} isn't valid anymore. Ask for a fresh link.`
        : "That course invite couldn't be accepted. Try again in a moment.", "error");
    }
  }
  if (state.data) refreshSocialViews();
  return outcome;
}

function stopAuthTimer() {
  clearInterval(authTimer);
  authTimer = null;
}

// The recovery marker is bound to the user the reset link signed in, so it can't leak onto another session.
function setRecoveryFlag(on, uid = null) {
  state.passwordRecovery = on;
  try {
    if (on && uid) sessionStorage.setItem(RECOVERY_FLAG_KEY, JSON.stringify({ uid }));
    else if (!on) sessionStorage.removeItem(RECOVERY_FLAG_KEY);
  } catch (_) {}
}

function recoveryFlagStored(uid) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(RECOVERY_FLAG_KEY) || "null");
    return Boolean(uid) && stored?.uid === uid;
  } catch (_) {
    return false;
  }
}

// Reads Supabase redirect parameters before anything touches the URL.
function readAuthRedirect() {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(window.location.search);
  const param = (key) => hash.get(key) ?? query.get(key);
  const errorCode = param("error") || param("error_code");
  const error = errorCode ? `${param("error_code") || ""} ${param("error") || ""} ${param("error_description") || ""}`.toLowerCase() : "";
  const accessToken = hash.get("access_token");
  const code = query.get("code");
  const tokenHash = query.get("token_hash");
  const type = param("type");
  return {
    present: Boolean(error || accessToken || code || tokenHash),
    stray: Boolean(type || hash.has("refresh_token")),
    error,
    accessToken,
    refreshToken: hash.get("refresh_token"),
    code,
    tokenHash,
    type,
    recovery: type === "recovery",
  };
}

// PASSWORD_RECOVERY can arrive after init has already started entering the app.
function enterPasswordRecovery(session) {
  if (!session?.user) return;
  const showing = document.querySelector('.auth-view[data-mode="update-password"]');
  setRecoveryFlag(true, session.user.id);
  state.sbUser = session.user;
  if (showing) return;
  closeModal();
  render();
}

function friendlyAuthError(err, mode) {
  const raw = `${err?.code || ""} ${err?.message || ""} ${err?.status || ""}`.toLowerCase();
  const wait = raw.match(/after (\d+) seconds?/);
  if (/invalid login credentials|invalid_credentials/.test(raw)) {
    return { tone: "err", text: "Incorrect email or password. Double-check your details or reset your password.", action: { label: "Reset password", mode: "reset" } };
  }
  if (/email not confirmed|email_not_confirmed/.test(raw)) {
    return { tone: "err", text: "Confirm your email before signing in. Need a new confirmation link?", action: { label: "Send a new link", send: "signup" } };
  }
  if (/already registered|already been registered|user_already_exists|email_exists/.test(raw)) {
    return { tone: "err", text: "An account with this email already exists. Sign in instead, or reset your password if you forgot it.", action: { label: "Sign in instead", mode: "sign-in" } };
  }
  if (wait || /rate limit|rate_limit|too many|429|for security purposes/.test(raw)) {
    const seconds = wait ? Number(wait[1]) : 0;
    return { tone: "err", text: seconds ? `Too many attempts. Wait ${seconds} seconds, then try again.` : "Too many attempts. Wait a minute, then try again." };
  }
  if (/same_password|different from the old|same as the old/.test(raw)) {
    return { tone: "err", text: "Your new password must be different from your current one." };
  }
  if (/weak_password|password should|at least 6/.test(raw)) {
    return { tone: "err", text: "Choose a stronger password with at least 6 characters." };
  }
  if (/unable to validate email|invalid email|email_address_invalid|invalid format/.test(raw)) {
    return { tone: "err", text: "Enter a valid email address, like name@example.com." };
  }
  if (/signups not allowed|signup_disabled/.test(raw)) {
    return { tone: "err", text: "New sign-ups are turned off right now. Ask your course admin for access." };
  }
  if (/database error saving new user|duplicate key|unique/.test(raw)) {
    return { tone: "err", text: "That username is already taken. Try a different one." };
  }
  if (mode === "update-password" && /session|jwt|expired|not authenticated/.test(raw)) {
    return { tone: "err", text: "Your reset link has expired. Request a new one to choose a password.", action: { label: "Send a new link", mode: "reset" } };
  }
  if (/failed to fetch|network|load failed/.test(raw)) {
    return { tone: "err", text: "We can't reach the account service. Check your connection and try again." };
  }
  if (err?.userFacing) return { tone: "err", text: err.message };
  return { tone: "err", text: "Something went wrong on our side. Try again in a moment." };
}

function themeButtonHtml(id, extraClass = "") {
  const dark = state.theme === "dark";
  return `<button id="${id}" class="icon-ghost${extraClass ? " " + extraClass : ""}" type="button" aria-label="${dark ? "Switch to light theme" : "Switch to dark theme"}" title="${dark ? "Switch to light theme" : "Switch to dark theme"}">${dark ? ICONS.sun3d : ICONS.moon3d}</button>`;
}

function authFieldHtml(ctx, { name, label, type = "text", autocomplete, hint = "", attrs = "", value = "", toggleLabel = "password", placeholder = "" }) {
  const id = `${ctx.uid}-${name}`;
  const hintId = hint ? `${id}-hint` : "";
  const ph = placeholder || (type === "email" ? "you@example.com" : type === "password" ? "Enter a password" : "Enter " + label.toLowerCase());
  const input = `<input placeholder="${esc(ph)}" id="${id}" class="text-field auth-input" name="${name}" type="${type}" autocomplete="${autocomplete}"${hintId ? ` aria-describedby="${hintId}"` : ""}${value ? ` value="${esc(value)}"` : ""} ${attrs} required>`;
  const control = type === "password"
    ? `<div class="pw-wrap">${input}<button type="button" class="pw-toggle" aria-label="Show ${toggleLabel}" data-label="${toggleLabel}" aria-pressed="false" aria-controls="${id}">${ICONS.eye}</button></div>`
    : input;
  return `<div class="auth-field"><label for="${id}">${label}</label>${control}${hint ? `<p class="auth-hint" id="${hintId}">${hint}</p>` : ""}</div>`;
}

function authEmailField(ctx) {
  return authFieldHtml(ctx, {
    name: "email", label: "Email", type: "email", autocomplete: "email", value: ctx.email,
    attrs: 'inputmode="email" autocapitalize="off" spellcheck="false"',
  });
}

function authSubmitHtml(label, extraClass = "go pill auth-submit sheen-once", type = "submit") {
  return `<button class="btn-tactile full ${extraClass}" type="${type}"><span class="auth-spinner" aria-hidden="true"></span><span class="auth-submit-label">${label}</span></button>`;
}

function authViewHtml(ctx, mode) {
  const view = AUTH_VIEWS[mode];
  const heading = ctx.modal ? "h3" : "h1";
  const signup = ctx.kind === "signup";
  const sub = mode === "check-email"
    ? `We sent a ${signup ? "confirmation" : "password reset"} link to <strong class="auth-email">${esc(ctx.email)}</strong>. Open the link in your inbox to ${signup ? "finish creating your account" : "choose a new password"}.`
    : mode === "update-password" && state.sbUser?.email
      ? `Choose a new password for <strong class="auth-email">${esc(state.sbUser.email)}</strong>.`
      : view.sub;
  const badge = mode === "check-email" ? `<span class="auth-badge${ctx.modal ? " solo" : ""}" aria-hidden="true">${ICONS.mail}</span>` : "";
  const banner = !ctx.modal && ["sign-in", "sign-up"].includes(mode) ? inviteBannerHtml() : "";
  // Kubo peeks over the card's top edge, one mood per mode. The invite banner already carries a
  // mascot, so the two never stack and the note stays uncovered.
  const kubo = ctx.modal || banner ? "" : `<div class="auth-kubo">${mascotHtml(view.mood, 132)}${badge}</div>`;
  const hero = `${banner}<div class="auth-hero${kubo ? " has-kubo" : ""}">
      ${ctx.modal ? badge : ""}
      ${kubo}
      <${heading} class="auth-title" tabindex="-1">${esc(view.title)}</${heading}>
      <p class="auth-sub">${sub}</p>
    </div>
    <div class="auth-alert-slot"></div>`;

  if (mode === "check-email") {
    return `<div class="auth-view${ctx.modal ? " compact" : ""}" data-mode="${mode}">
      ${hero}
      <p class="auth-hint auth-center">Didn't see it? Check your spam folder or send another link.</p>
      <div class="auth-actions">
        ${authSubmitHtml("Resend email", "secondary auth-resend", "button")}
        <button type="button" class="btn-ghost auth-back" data-auth-go="sign-in">Back to sign in</button>
      </div>
    </div>`;
  }

  let fields = "";
  let foot = "";
  if (mode === "sign-in") {
    fields = authEmailField(ctx) + authFieldHtml(ctx, { name: "password", label: "Password", type: "password", autocomplete: "current-password", placeholder: "Your password" });
    foot = `<p class="auth-foot">New here? <button type="button" class="auth-link strong" data-auth-go="sign-up">Create an account</button></p>
      <p class="auth-foot"><button type="button" class="auth-link" data-auth-go="reset">Reset password</button></p>`;
  } else if (mode === "sign-up") {
    fields = authFieldHtml(ctx, {
      name: "username", label: "Username", autocomplete: "username", hint: "Letters, numbers, and underscores",
      attrs: 'minlength="2" maxlength="24" pattern="[A-Za-z0-9_]{2,24}" autocapitalize="off" spellcheck="false"',
    }) + authEmailField(ctx) + authFieldHtml(ctx, {
      name: "password", label: "Password", type: "password", autocomplete: "new-password", hint: "At least 6 characters", attrs: 'minlength="6"', placeholder: "Create a password",
    });
    foot = `<p class="auth-foot">Already have an account? <button type="button" class="auth-link strong" data-auth-go="sign-in">Sign in</button></p>`;
  } else if (mode === "reset") {
    fields = authEmailField(ctx);
    foot = `<p class="auth-foot"><button type="button" class="auth-link" data-auth-go="sign-in">Back to sign in</button></p>`;
  } else {
    fields = authFieldHtml(ctx, { name: "password", label: "New password", type: "password", autocomplete: "new-password", hint: "At least 6 characters", attrs: 'minlength="6"', toggleLabel: "new password", placeholder: "Your new password" })
      + authFieldHtml(ctx, { name: "confirm", label: "Confirm new password", type: "password", autocomplete: "new-password", attrs: 'minlength="6"', toggleLabel: "confirm password", placeholder: "Repeat your new password" });
    foot = `<p class="auth-foot"><button type="button" class="auth-link" data-auth-action="cancel-recovery">Cancel and sign out</button></p>`;
  }
  // The login screen always links the privacy policy, next to the analytics choice it explains.
  foot += `<p class="auth-foot auth-foot-policy"><a class="auth-link" href="${privacyPolicyHref()}">Privacy policy</a></p>`;

  return `<div class="auth-view${ctx.modal ? " compact" : ""}" data-mode="${mode}">
    ${hero}
    <form class="auth-form" novalidate>
      ${fields}
      ${authSubmitHtml(view.submit)}
    </form>
    <div class="auth-foots">${foot}</div>
  </div>`;
}

function setAuthMood(ctx, mood) {
  const wrap = ctx.host.querySelector(".auth-kubo .kubo-wrap");
  if (!wrap || (mood !== "oops" && wrap.classList.contains(`mood-${mood}`))) return;
  wrap.outerHTML = mascotHtml(mood, 132);
}

function showAuthAlert(ctx, alert) {
  const slot = ctx.host.querySelector(".auth-alert-slot");
  if (!slot) return;
  if (!alert) {
    ctx.host.querySelectorAll("[aria-describedby]").forEach((input) => describeWithAlert(ctx, input, false));
    if (slot.firstChild) {
      slot.replaceChildren();
      setAuthMood(ctx, AUTH_VIEWS[ctx.mode].mood);
    }
    return;
  }
  const icon = alert.tone === "err" ? ICONS.alert : alert.tone === "ok" ? ICONS.checkCircle : ICONS.info;
  const action = !alert.action ? ""
    : alert.action.send
      ? `<button type="button" class="auth-link" data-auth-action="resend-confirmation">${esc(alert.action.label)}</button>`
      : `<button type="button" class="auth-link" data-auth-go="${esc(alert.action.mode)}">${esc(alert.action.label)}</button>`;
  slot.innerHTML = `<div class="auth-alert ${alert.tone}" role="${alert.tone === "err" ? "alert" : "status"}">
    <span class="auth-alert-icon" aria-hidden="true">${icon}</span>
    <div class="auth-alert-body"><p id="${ctx.uid}-alert">${esc(alert.text)}</p>${action}</div>
  </div>`;
  if (alert.tone === "err") setAuthMood(ctx, "oops");
  else if (alert.tone === "ok") setAuthMood(ctx, "happy");
}

function describeWithAlert(ctx, input, on) {
  const alertId = `${ctx.uid}-alert`;
  const ids = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== alertId);
  if (on) ids.push(alertId);
  if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
  else input.removeAttribute("aria-describedby");
}

function togglePasswordVisibility(button) {
  const input = document.getElementById(button.getAttribute("aria-controls"));
  if (!input) return;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  button.setAttribute("aria-pressed", String(show));
  button.setAttribute("aria-label", `${show ? "Hide" : "Show"} ${button.dataset.label || "password"}`);
  button.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
}

function validateAuthForm(ctx, form) {
  const field = (name) => form.querySelector(`[name="${name}"]`);
  const fail = (input, text) => {
    showAuthAlert(ctx, { tone: "err", text });
    input.setAttribute("aria-invalid", "true");
    describeWithAlert(ctx, input, true);
    input.focus();
    return false;
  };
  form.querySelectorAll('[aria-invalid="true"]').forEach((input) => input.removeAttribute("aria-invalid"));
  const username = field("username"), email = field("email"), password = field("password"), confirm = field("confirm");
  if (username && !/^[A-Za-z0-9_]{2,24}$/.test(username.value.trim())) {
    return fail(username, "Pick a username with 2–24 letters, numbers, or underscores.");
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) {
    return fail(email, email.value.trim() ? "Enter a valid email address, like name@example.com." : "Enter your email address.");
  }
  if (password && !password.value) return fail(password, ctx.mode === "sign-in" ? "Enter your password." : "Choose a password.");
  if (password && ctx.mode !== "sign-in" && password.value.length < 6) return fail(password, "Use at least 6 characters for your password.");
  if (confirm && confirm.value !== password.value) return fail(confirm, "Passwords don't match.");
  return true;
}

// Shows immediate loading feedback on the pressed button; returns true when the action succeeded.
async function authBusy(ctx, button, busyLabel, action) {
  if (state.inFlight) return false;
  state.inFlight = true;
  const label = button.querySelector(".auth-submit-label");
  const idle = label.innerHTML;
  // Navigation and "Cancel" stay disabled until the request settles.
  const peers = [...ctx.host.querySelectorAll("[data-auth-go], [data-auth-action]")];
  peers.forEach((el) => { el.disabled = true; });
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  label.textContent = busyLabel;
  try {
    await action();
    return true;
  } catch (err) {
    showAuthAlert(ctx, friendlyAuthError(err, ctx.mode));
    return false;
  } finally {
    state.inFlight = false;
    peers.forEach((el) => { el.disabled = false; });
    if (button.isConnected) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      label.innerHTML = idle;
    }
  }
}

function emailKey(kind, email) {
  return `${kind}:${String(email).trim().toLowerCase()}`;
}

function markEmailSent(kind, email) {
  authEmailSentAt.set(emailKey(kind, email), Date.now());
}

function cooldownLeft(kind, email) {
  const sentAt = authEmailSentAt.get(emailKey(kind, email));
  if (!sentAt) return 0;
  return Math.max(0, Math.ceil((AUTH_COOLDOWN_SECONDS * 1000 - (Date.now() - sentAt)) / 1000));
}

function startResendCooldown(ctx) {
  stopAuthTimer();
  const button = ctx.host.querySelector(".auth-resend");
  if (!button) return;
  const label = button.querySelector(".auth-submit-label");
  let shown = null;
  const tick = () => {
    if (!button.isConnected) return stopAuthTimer();
    const left = cooldownLeft(ctx.kind, ctx.email);
    if (left !== shown) {
      shown = left;
      button.disabled = left > 0;
      label.innerHTML = left > 0 ? `Resend email <span class="auth-count">(${left}s)</span>` : "Resend email";
    }
    if (!left) stopAuthTimer();
  };
  tick();
  if (shown > 0) authTimer = setInterval(tick, 250);
}

function focusAuthView(ctx) {
  const target = ctx.host.querySelector(".auth-input") || ctx.host.querySelector(".auth-title");
  target?.focus({ preventScroll: ctx.modal });
}

// `email` is the address a request was actually sent to; it always wins over whatever is typed now.
function showAuthMode(ctx, mode, { notice = null, focus = true, kind, email } = {}) {
  stopAuthTimer();
  const typed = ctx.host.querySelector('input[name="email"]')?.value.trim();
  if (email) ctx.email = email;
  else if (typed) ctx.email = typed;
  if (kind) ctx.kind = kind;
  ctx.mode = AUTH_VIEWS[mode] ? mode : "sign-in";
  ctx.host.innerHTML = authViewHtml(ctx, ctx.mode);
  bindAuthView(ctx);
  if (notice) showAuthAlert(ctx, notice);
  if (ctx.mode === "check-email") startResendCooldown(ctx);
  if (focus) focusAuthView(ctx);
}

function mountAuth(host, { mode = "sign-in", modal = false, after, notice = null, focus = true } = {}) {
  const ctx = { host, modal, after, email: "", kind: "recovery", mode, uid: modal ? "auth-m" : "auth-p" };
  host.onclick = (event) => {
    const toggle = event.target.closest(".pw-toggle");
    if (toggle) return togglePasswordVisibility(toggle);
    const go = event.target.closest("[data-auth-go]");
    if (go && !state.inFlight) {
      playSound("tap");
      // detail === 0 means the click came from the keyboard: swap views without the entry fade.
      host.toggleAttribute("data-instant", event.detail === 0);
      return showAuthMode(ctx, go.dataset.authGo);
    }
    const resend = event.target.closest('[data-auth-action="resend-confirmation"]');
    if (resend) return resendConfirmation(ctx, resend);
    const cancel = event.target.closest('[data-auth-action="cancel-recovery"]');
    if (cancel) cancelPasswordRecovery(cancel);
  };
  showAuthMode(ctx, mode, { notice, focus });
  return ctx;
}

function bindAuthView(ctx) {
  const resend = ctx.host.querySelector(".auth-resend");
  if (resend) resend.onclick = () => resendAuthEmail(ctx, resend);
  const form = ctx.host.querySelector(".auth-form");
  if (!form) return;
  form.oninput = (event) => {
    if (event.target.getAttribute?.("aria-invalid") !== "true") return;
    event.target.removeAttribute("aria-invalid");
    describeWithAlert(ctx, event.target, false);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (state.inFlight) return;
    showAuthAlert(ctx, null);
    if (!validateAuthForm(ctx, form)) return;
    const values = Object.fromEntries(new FormData(form));
    const handler = { "sign-in": authSignIn, "sign-up": authSignUp, reset: authRequestReset, "update-password": authUpdatePassword }[ctx.mode];
    authBusy(ctx, form.querySelector(".auth-submit"), AUTH_VIEWS[ctx.mode].busy, () => handler(ctx, values));
  };
}

async function finishAuth(ctx, session) {
  if (!session?.user) throw Object.assign(new Error("We couldn't start your session. Try signing in again."), { userFacing: true });
  setRecoveryFlag(false);
  state.sbUser = session.user;
  await loadCloudProfileAndFriends();
  await ctx.after();
  await processPendingInviteLinks();
}

async function authSignIn(ctx, values) {
  const email = values.email.trim();
  ctx.submittedEmail = email;
  const { data, error } = await state.sbClient.auth.signInWithPassword({ email, password: values.password });
  if (error) throw error;
  await finishAuth(ctx, data.session);
}

async function authSignUp(ctx, values) {
  const email = values.email.trim();
  const username = values.username.trim().toLowerCase();
  const { data, error } = await state.sbClient.auth.signUp({
    email,
    password: values.password,
    options: { emailRedirectTo: authEmailRedirectUrl(), data: { username, display_name: username, onboarding_version: 1 } },
  });
  if (error) throw error;
  if (data.session) return finishAuth(ctx, data.session);
  // Supabase obfuscates existing accounts here; the confirmation screen stays generic on purpose.
  markEmailSent("signup", email);
  showAuthMode(ctx, "check-email", { kind: "signup", email });
}

async function authRequestReset(ctx, values) {
  const email = values.email.trim();
  if (cooldownLeft("recovery", email) === 0) {
    const { error } = await state.sbClient.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl() });
    if (error) throw error;
    markEmailSent("recovery", email);
  }
  showAuthMode(ctx, "check-email", { kind: "recovery", email });
}

async function resendAuthEmail(ctx, button) {
  if (state.inFlight || cooldownLeft(ctx.kind, ctx.email) > 0) return;
  showAuthAlert(ctx, null);
  const { kind, email } = ctx;
  const sent = await authBusy(ctx, button, "Sending…", async () => {
    const { error } = kind === "signup"
      ? await state.sbClient.auth.resend({ type: "signup", email, options: { emailRedirectTo: authEmailRedirectUrl() } })
      : await state.sbClient.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl() });
    if (error) throw error;
    markEmailSent(kind, email);
  });
  if (!button.isConnected) return;
  if (sent) showAuthAlert(ctx, { tone: "ok", text: `Sent! A new link is on its way to ${email}.` });
  startResendCooldown(ctx);
}

// "Send a new link" on the unconfirmed-email error: sends first, then shows the check-email screen.
async function resendConfirmation(ctx, button) {
  const email = ctx.submittedEmail;
  if (!email || state.inFlight) return;
  if (cooldownLeft("signup", email) > 0) return showAuthMode(ctx, "check-email", { kind: "signup", email });
  state.inFlight = true;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "Sending a new link…";
  let failure = null;
  try {
    const { error } = await state.sbClient.auth.resend({ type: "signup", email, options: { emailRedirectTo: authEmailRedirectUrl() } });
    if (error) throw error;
    markEmailSent("signup", email);
  } catch (err) {
    failure = err;
  } finally {
    state.inFlight = false;
  }
  if (!ctx.host.isConnected) return;
  if (failure) showAuthAlert(ctx, friendlyAuthError(failure, ctx.mode));
  else showAuthMode(ctx, "check-email", { kind: "signup", email });
}

async function authUpdatePassword(ctx, values) {
  const { data, error } = await state.sbClient.auth.updateUser({ password: values.password });
  if (error) throw error;
  setRecoveryFlag(false);
  history.replaceState(null, "", authRedirectUrl());
  if (data?.user) state.sbUser = data.user;
  setAuthMood(ctx, "happy");
  toast("Password updated! Welcome back.");
  playSound("correct");
  await loadCloudProfileAndFriends();
  await enterCloud();
}

// The recovery flag is cleared by clearSession() once signOut() succeeds, never before.
function cancelPasswordRecovery(button) {
  if (state.inFlight) return;
  return guarded(button, signOut);
}

// The illustrated welcome scene behind the card: quiet hills, the winding learning path with a few
// lesson tiles, and hovering collectibles. Decorative only, fully aria-hidden, no curriculum copy.
function authBackdropHtml() {
  const tile = (x, y, cls, glyph) => `
    <g transform="translate(${x} ${y})">
      <rect class="bd-tile-lip ${cls}-lip" x="-17" y="9" width="34" height="8" rx="4"/>
      <rect class="bd-tile ${cls}" x="-17" y="-17" width="34" height="34" rx="11"/>
      <svg class="bd-glyph" x="-9.5" y="-9.5" width="19" height="19" aria-hidden="true" focusable="false">${glyph}</svg>
    </g>`;
  const float = (cls, name, size) => `<span class="bd-float ${cls}" aria-hidden="true"><i class="bd-obj">${gameObject(name, size)}</i></span>`;
  return `${float("bd-gem", "gem", 34)}${float("bd-bolt", "bolt", 28)}${float("bd-flame", "flame", 30)}${float("bd-flask", "flask", 36)}
    <svg class="bd-landscape" viewBox="0 0 1440 340" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <path class="bd-hill-far" d="M0 340V182C150 122 330 132 520 170 720 210 920 132 1100 154 1260 173 1370 142 1440 174V340Z"/>
      <path class="bd-hill-near" d="M0 340V256C210 208 400 248 620 248 860 248 1050 208 1270 236 1340 245 1400 248 1440 256V340Z"/>
      <path class="bd-path" d="M120 336C240 296 360 320 470 300 590 278 640 312 760 296 900 277 1000 306 1140 288 1230 276 1310 292 1380 280"/>
      ${tile(470, 300, "bd-tile-accent", '<use href="#go-bolt-b"/>')}
      ${tile(760, 296, "bd-tile-go", '<use href="#go-flame-b"/>')}
      ${tile(1140, 288, "bd-tile-warn", '<use href="#go-flask-b"/>')}
    </svg>`;
}

function renderAuth(mode) {
  stopAuthTimer();
  // Auth screens are never recorded, and the recorder stays paused while one is visible.
  setAnalyticsAuthScreens(true);
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host").replaceChildren();
  const bar = document.getElementById("topbar");
  bar.innerHTML = `<div class="topbar-inner auth-topbar">
    <span class="auth-wordmark">${mascotHtml("idle", 30)}<span class="brand-name">Delightful</span></span>
  </div>`;
  const root = document.getElementById("app-root");
  if (!state.sbClient) {
    root.innerHTML = `<section class="auth-screen"><div class="auth-backdrop" aria-hidden="true">${authBackdropHtml()}</div><div class="auth-card"><div class="auth-view" data-mode="offline">
      <div class="auth-hero has-kubo">
        <div class="auth-kubo">${mascotHtml("oops", 132)}</div>
        <h1 class="auth-title">Accounts are offline</h1>
        <p class="auth-sub">We can't reach the account service right now. Reload the page to try again.</p>
      </div>
      <button id="auth-reload" class="btn-tactile secondary full" type="button">Reload</button>
    </div></div></section>`;
    root.querySelector("#auth-reload").onclick = () => window.location.reload();
    return;
  }
  root.innerHTML = `<section class="auth-screen"><div class="auth-backdrop" aria-hidden="true">${authBackdropHtml()}</div><div class="auth-card" id="auth-panel"></div></section>`;
  const notice = state.authNotice;
  state.authNotice = null;
  const recovering = state.passwordRecovery && state.sbUser;
  mountAuth(root.querySelector("#auth-panel"), {
    mode: recovering ? "update-password" : mode || notice?.mode || (readPendingLinks() ? "sign-up" : "sign-in"),
    notice,
    after: enterCloud,
    focus: recovering || Boolean(notice) || matchMedia("(pointer: fine)").matches,
  });
}

function showCourseLoadFailure(error, retry) {
  state.view = "courses";
  render();
  const notice = document.getElementById("course-load-notice");
  if (!notice) return;
  notice.hidden = false;
  notice.innerHTML = error.discardPending
    ? '<p role="status">Sync conflict. Your offline changes are still on this device. Use the synced version to open this course without those changes.</p><button type="button" data-use-synced class="btn-tactile secondary small">Use synced version</button>'
    : '<p role="status">We couldn’t load your course. Check your connection and try again.</p>';
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn-tactile secondary small";
  button.textContent = "Try again";
  button.onclick = () => guarded(button, retry);
  notice.appendChild(button);
  const synced = notice.querySelector("[data-use-synced]");
  if (synced) synced.onclick = () => guarded(synced, () => {
    error.discardPending();
    return retry();
  });
  button.focus();
}

async function enterCloud() {
  state.view = "courses";
  const user = state.sbUser.id;
  const loader = beginCourseLoad("Delightful");
  let course;
  try {
    await listCourses();
    if (state.sbUser?.id !== user) return;
    if (readPendingLinks()) await processPendingInviteLinks({ openJoined: false });
    if (state.sbUser?.id !== user) return;
    const saved = prefGet("active_course_" + user);
    course = state.courses.find((c) => c.id === saved) || (STATIC_MODE ? state.courses[0] : null);
    if (course) return await openCourse(course, loader);
    if (!STATIC_MODE && state.data) {
      state.view = "map";
      syncProgressToSupabase();
    }
  } catch (err) {
    if (state.sbUser?.id === user) showCourseLoadFailure(err, course ? () => openCourse(course) : enterCloud);
    return;
  } finally {
    loader.finish();
  }
  if (state.sbUser?.id === user && (state.view !== "map" || !resumeActiveLesson())) render();
  if (state.sbUser?.id === user && state.view === "courses") {
    loadCourseHubProgress(user).catch((err) => toast(err.message, "error"));
  }
}

let courseHubProgress = new Map();

function showCourses() {
  if (state.inFlight || state.view === "courses" || (!state.sbUser && !state.data)) return;
  const user = state.sbUser?.id;
  if (state.modalOpen) closeModal();
  window.Delight.withViewTransition(() => {
    if (state.sbUser?.id !== user) return;
    state.view = "courses";
    render();
    window.scrollTo(0, 0);
    document.getElementById("courses-title")?.focus({ preventScroll: true });
    if (user) refreshCourseHub(user);
  }, "hub");
}

async function refreshCourseHub(user) {
  try {
    await listCourses();
    if (state.view !== "courses" || state.sbUser?.id !== user) return;
    renderCourses();
    await loadCourseHubProgress(user);
  } catch (error) {
    if (state.view === "courses" && state.sbUser?.id === user) {
      showCourseLoadFailure(error, () => refreshCourseHub(user));
    }
  }
}

async function loadCourseHubProgress(user) {
  const { data, error } = await timedQuery(state.sbClient.from("course_progress")
    .select("course_id, completed_events").eq("user_id", user));
  if (error) throw error;
  if (state.sbUser?.id !== user || state.view !== "courses") return;
  courseHubProgress = new Map((data || []).map((row) => [row.course_id, new Set(row.completed_events)]));
  document.querySelectorAll("[data-course-progress]").forEach((slot) => {
    slot.innerHTML = courseHubProgressHtml(state.courses[Number(slot.dataset.courseProgress)]);
  });
}

function courseHubProgressHtml(course) {
  const lessons = (course.content?.districts || []).flatMap(lessonsForDistrict);
  if (!lessons.length) return "";
  const events = state.course?.id === course.id
    ? new Set(state.data?.gamification?.completed_events) : courseHubProgress.get(course.id);
  const done = lessons.filter((lesson) => lesson.step_ids.every((id) => events?.has(`step-${id}`))).length;
  return `<span class="tabular">${done} / ${lessons.length} lessons</span>${progressBarHtml(done, lessons.length, "Lessons completed")}`;
}

function renderCourses() {
  document.body.classList.remove("mode-mission");
  document.getElementById("lesson-footer-host").replaceChildren();
  const bar = document.getElementById("topbar");
  const canReturn = Boolean(state.data);
  const signedIn = Boolean(state.sbUser);
  bar.innerHTML = `<div class="topbar-inner courses-topbar">
    <button type="button" id="btn-brand" class="wordmark" aria-label="Delightful, Course Home" ${canReturn ? "" : "disabled"}>${mascotHtml("idle", 44)}<span class="brand-name">Delightful</span></button>
    ${state.sbProfile ? `<button type="button" id="hub-account" class="avatar-btn gear-btn" aria-label="Settings" title="Settings">${ICONS.settings}</button>` : ""}
    ${signedIn ? '<button id="hub-signout" class="btn-ghost">Sign out</button>' : ""}
  </div>`;
  const account = bar.querySelector("#hub-account");
  if (account) account.onclick = () => openSettingsModal("account", account);
  if (signedIn) bar.querySelector("#hub-signout").onclick = (e) => guarded(e.currentTarget, signOut);
  const root = document.getElementById("app-root");
  root.innerHTML = `<section class="courses-hub">
    ${canReturn ? '<button type="button" id="btn-courses-back" class="btn-ghost flush">← Back to course</button>' : ""}
    <div class="courses-heading"><h1 id="courses-title" tabindex="-1">Your courses</h1></div>
    <div id="course-load-notice" class="course-load-notice" hidden></div>
    ${signedIn ? `${!STATIC_MODE ? '<button id="open-local" class="btn-ghost">Open Local Studio</button>' : ""}
    <ul class="course-list">
      ${state.courses.map((course, index) => `<li class="course-row">
        <div class="course-row-main"><span class="course-icon" style="--course-accent:${bannerColor(course.content?.districts?.[0]?.color)}" aria-hidden="true">${ICONS.book}</span>
          <div><h2>${esc(course.title)}</h2><p>${esc(course.description)}</p>
            ${state.course?.id === course.id ? '<p class="course-current">Current course</p>' : ""}
            <div class="course-progress" data-course-progress="${index}">${courseHubProgressHtml(course)}</div>
          </div>
        </div>
        <div class="form-row"><button class="btn-tactile go pill" data-course="${index}">${state.course?.id === course.id ? "Continue" : "Open"}</button>
          <button class="btn-tactile secondary small pill" id="course-settings-${index}" data-settings="${index}" aria-label="Settings for ${esc(course.title)}">Settings</button></div>
      </li>`).join("")}
    </ul>
    ${state.courses.length ? "" : "<p>Enter an invite code to join your first course.</p>"}
    <div class="course-join">
    <form id="join-course" class="join-course" aria-describedby="invite-help">
      <label>Invite code<input name="code" class="text-field invite-input" pattern="[A-HJ-NP-Za-hj-np-z2-9]{6,8}" maxlength="8" autocapitalize="characters" autocomplete="off" placeholder="e.g. K7M9P2" required></label>
      <button type="submit" class="btn-tactile secondary pill">Join Course</button>
    </form>
    <p id="invite-help" class="invite-help">${mascotHtml("idle", 34)}<span>Have a teammate's invite code? Join their course anytime.</span></p>
    </div>` : `
    <ul class="course-list"><li class="course-row">
      <div class="course-row-main"><span class="course-icon" aria-hidden="true">${ICONS.book}</span>
        <div><h2>${esc(state.data?.course_meta?.title || "Reinforcement Learning & PPO")}</h2><p class="course-current">Local Studio</p></div>
      </div>
      <button id="continue-local" type="button" class="btn-tactile go pill">Continue</button>
    </li></ul>`}
  </section>`;
  const backToCourse = () => {
    if (!state.data) return;
    showCoursePath("hub");
  };
  bar.querySelector("#btn-brand").onclick = backToCourse;
  const back = root.querySelector("#btn-courses-back");
  if (back) back.onclick = backToCourse;
  if (!signedIn) {
    root.querySelector("#continue-local").onclick = backToCourse;
    return;
  }
  const local = root.querySelector("#open-local");
  if (local) local.onclick = () => guarded(local, openLocalStudio);
  root.querySelectorAll("[data-course]").forEach((button) => {
    button.onclick = () => {
      const course = state.courses[Number(button.dataset.course)];
      if (state.data && course?.id === state.course?.id) backToCourse();
      else guarded(button, () => openCourse(course));
    };
  });
  root.querySelectorAll("[data-settings]").forEach((button) => {
    button.onclick = () => courseSettings(state.courses[Number(button.dataset.settings)], button);
  });
  const form = root.querySelector("#join-course");
  form.elements.code.oninput = (e) => {
    const code = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    e.target.value = code;
    const button = form.querySelector("button");
    button.classList.toggle("go", code.length >= 6);
    button.classList.toggle("secondary", code.length < 6);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    guarded(form.querySelector("button"), async () => {
      const joined = await rpc("join_course_by_code", { p_code: form.elements.code.value });
      await listCourses();
      await openCourse(state.courses.find((c) => c.id === joined.id));
    });
  };
  if (onboardingStage() !== "done") requestAnimationFrame(showOnboardingTour);
}

function courseSettings(course, trigger) {
  showMenuScreen(course.title, `<div class="form-stack">
    ${course.role === "owner" && course.invite_code ? `<label>Invite code<input id="course-invite" class="text-field invite-input" readonly value="${esc(course.invite_code)}"></label>
      <div class="form-row"><button id="copy-invite" class="btn-tactile secondary">Copy Code</button>
      <button id="rotate-invite" class="btn-ghost">Rotate Invite Code</button></div>` : ""}
    ${state.sbUser ? `<div class="settings-block share-block"><h3 class="modal-label">Share links</h3>${shareBarHtml({ invite: course.invite_code || "" })}</div>` : ""}
    <button id="leave-course" class="btn-ghost">Leave Course</button>
    <div id="leave-confirm" class="form-stack" hidden><p>Leave this course? You’ll need an invite to rejoin.</p>
      <div class="form-row"><button id="confirm-leave" class="btn-tactile secondary">Leave Course</button>
      <button id="cancel-leave" class="btn-ghost">Cancel</button></div></div>
  </div>`, trigger);
  bindShareBar(document.getElementById("modal-host"));
  const invite = document.getElementById("course-invite");
  if (invite) {
    document.getElementById("copy-invite").onclick = async () => {
      try { await navigator.clipboard.writeText(invite.value); toast("Invite code copied."); }
      catch (_) { invite.select(); toast("Copy the selected invite code."); }
    };
    const rotate = document.getElementById("rotate-invite");
    rotate.onclick = () => guarded(rotate, async () => {
      course.invite_code = await rpc("rotate_invite_code", { p_course_id: course.id });
      invite.value = course.invite_code;
      toast("Invite code rotated.");
    });
  }
  const leave = document.getElementById("leave-course");
  const confirmation = document.getElementById("leave-confirm");
  const confirm = document.getElementById("confirm-leave");
  leave.onclick = () => { confirmation.hidden = false; leave.hidden = true; confirm.focus(); };
  document.getElementById("cancel-leave").onclick = () => {
    confirmation.hidden = true; leave.hidden = false; leave.focus();
  };
  confirm.onclick = () => guarded(confirm, async () => {
    await rpc("leave_course", { p_course_id: course.id });
    if (state.course?.id === course.id) {
      state.course = null;
      state.data = null;
      state.progress = null;
      resetCourseView();
    }
    state.view = "courses";
    state.courses = state.courses.filter((entry) => entry.id !== course.id);
    closeModal();
    render();
    document.querySelector("#btn-courses-back, #join-course input")?.focus();
    await listCourses();
  });
}

async function signOut() {
  await Promise.all([progressQueue, localProgressQueue]);
  const { error } = await state.sbClient.auth.signOut();
  if (error) throw error;
  await clearSession();
}

async function clearSession() {
  clearInterval(state.timer.interval);
  stopBoostTicker();
  stopFriendPoll();
  // The PostHog identity leaves with the session; the consent choice itself stays.
  resetAnalyticsUser();
  setAnalyticsAuthScreens(true);
  state.timer.running = false;
  state.timer.left = state.timer.total;
  stopAuthTimer();
  setRecoveryFlag(false);
  state.sbUser = null;
  state.sbProfile = null;
  state.friends = [];
  state.courses = [];
  courseHubProgress.clear();
  state.course = null;
  state.progress = null;
  state.data = null;
  showProgressSyncNotice(false);
  state.achievements = [];
  state.mascotColor = "#4F46E5";
  state.mascotAccessory = "none";
  state.mascotShape = "cube";
  state.mascotEffect = "none";
  state.leaderboard.entries = null;
  clearUserStorage();
  resetCourseView();
  closeModal();
  if (STATIC_MODE) renderAuth();
  else await openLocalStudio();
}

const RUN_LABEL = `${ICONS.play} Run &amp; Verify (${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘Enter" : "Ctrl+Enter"})`;
const NUMPY_CHALLENGES = new Set(["m0_returns", "m3_gae", "m8_set_encoder"]);
const RUNNER_URL = /^https?:\/\//i.test(CONFIG.localRunnerUrl || "")
  ? CONFIG.localRunnerUrl.replace(/\/+$/, "")
  : "http://127.0.0.1:8787";

const EDITOR_MIN = 220;
const EDITOR_MAX = 680;
const EDITOR_COMPACT = 280;
const EDITOR_EXPANDED = 520;
state.editorHeight = EDITOR_COMPACT;

let runnerAvailable = false;
let runnerProbe = null;
let editorModules = null;
let activeEditor = null;

function probeRunner() {
  if (!runnerProbe) {
    runnerProbe = request(RUNNER_URL + "/api/health", null, { signal: AbortSignal.timeout(500) })
      .then((data) => data.ok === true && data.pytorch === true, () => false)
      .then((available) => { runnerAvailable = available; return available; })
      .finally(() => { runnerProbe = null; });
  }
  return runnerProbe;
}

function draftKey(step) {
  return "draft_" + userScope() + "_" + encodeURIComponent(state.course?.id || "local") + "_" + encodeURIComponent(step.id);
}

// Setup rows (compile, load) are plumbing: hidden when they pass, shown as one actionable card when
// they fail. Tests that never ran are marked "Not run", never as failures.
const CODE_SETUP_CHECKS = new Set(["Code compiles", "Solution loads", "Loads without errors"]);
const CODE_RUN_FAILURE = "Run could not finish";

function codeCheckNotRun(check) {
  return !check.passed && (check.not_run === true || /^Not run\b/.test(String(check.detail || "")));
}

function codeSetupFailureHtml(check, line) {
  const detail = String(check.detail || "");
  const runner = /runner|rl-studio|PyTorch/i.test(detail);
  const copy = check.name === "Code compiles"
    ? ["Your code doesn't compile yet", "Fix the syntax error, then run the checks again."]
    : check.name === CODE_RUN_FAILURE
      ? ["The checks couldn't run", runner ? "Start Local Studio with uv run rl-studio, then check the runner again." : "Nothing was graded. Try running the checks again."]
      : ["Your code stopped while loading", "Python stopped before any test ran. Fix the error, then run the checks again."];
  const action = line
    ? `<button type="button" class="btn-ghost pill code-line-jump" data-code-line="${line}">Go to line <kbd>${line}</kbd></button>`
    : check.name === CODE_RUN_FAILURE
      ? `<button type="button" class="btn-ghost pill" data-code-action="${runner ? "runner" : "retry"}">${runner ? "Check local runner" : "Run checks again"}</button>`
      : "";
  return `<div class="code-setup-failure" role="alert">
    <span class="code-setup-icon" aria-hidden="true">${sizedIcon("alert", 22, 2.2)}</span>
    <div class="code-setup-copy">
      <strong>${copy[0]}</strong>
      ${detail ? `<p class="code-setup-detail">${esc(detail)}</p>` : ""}
      <p>${copy[1]}</p>
      ${action ? `<div class="code-setup-actions">${action}</div>` : ""}
    </div>
  </div>`;
}

function codeResultsHtml(res) {
  if (!res) return "";
  const line = String(res.stderr ?? "").match(/File "[^"\n]*solution\.py", line (\d+)/)?.[1]
    || String(res.checks?.find((check) => check.name === "Code compiles" && !check.passed)?.detail || "").match(/^line (\d+)/)?.[1];
  const all = res.checks?.length ? res.checks : [{ name: "Verification", passed: res.passed }];
  const setupFailure = all.find((check) => (CODE_SETUP_CHECKS.has(check.name) || check.name === CODE_RUN_FAILURE) && !check.passed);
  const tests = all.filter((check) => !CODE_SETUP_CHECKS.has(check.name) && check.name !== CODE_RUN_FAILURE);
  const ran = setupFailure ? [] : tests.filter((check) => !codeCheckNotRun(check));
  const passed = ran.filter((check) => check.passed).length;
  const firstFailure = setupFailure ? -1 : tests.findIndex((check) => !check.passed && !codeCheckNotRun(check));
  const allPassed = !setupFailure && (tests.length ? passed === tests.length : Boolean(res.passed));
  const notRun = tests.length - ran.length;
  const summary = setupFailure
    ? (tests.length ? `Tests not run: ${tests.length} waiting` : "Tests not run")
    : allPassed ? (tests.length ? `All ${tests.length} ${tests.length === 1 ? "check" : "checks"} passed!` : "All checks passed!")
    : `${passed} of ${tests.length} checks passed${notRun ? `, ${notRun} not run` : ""}`;
  const row = (check, index) => {
    const skipped = setupFailure || codeCheckNotRun(check);
    const status = check.passed ? "pass" : skipped ? "not-run" : "fail";
    const icon = check.passed ? sizedIcon("check", 16, 2.8) : skipped ? sizedIcon("pause", 14) : sizedIcon("close", 16, 2.4);
    const detail = skipped ? (setupFailure ? "Not run yet: fix the problem above first." : "Not run: an earlier check failed.") : check.detail;
    return `<li class="check-row is-${status}${index === firstFailure ? " first-failure" : ""}"><span class="check-icon ${status}" aria-hidden="true">${icon}</span>
      <div><strong>${esc(check.name)}</strong><span class="sr-only">${check.passed ? " passed" : skipped ? " not run" : " failed"}</span>
      ${detail ? `<p>${esc(detail)}</p>` : ""}
      ${index === firstFailure && line ? `<button type="button" class="btn-ghost pill code-line-jump" data-code-line="${line}">Go to line <kbd>${line}</kbd></button>` : ""}</div></li>`;
  };
  return `${setupFailure ? codeSetupFailureHtml(setupFailure, line) : ""}
    <div class="code-summary-bar ${allPassed ? "all-passed" : setupFailure ? "not-run" : "has-fail"}">
    <strong>${summary}</strong>
    ${progressBarHtml(passed, Math.max(1, tests.length), "Passing checks")}
  </div>${tests.length ? `<ul class="checks-list" aria-label="Verification results">${tests.map(row).join("")}</ul>` : ""}
    ${res.stdout ? `<details><summary>Program output</summary><pre class="terminal-log">${esc(res.stdout)}</pre></details>` : ""}
    ${res.stderr ? `<details><summary>Traceback</summary><pre class="terminal-log err">${esc(res.stderr)}</pre></details>` : ""}`;
}

// Run student code in a worker owned by an opaque-origin frame. The worker has
// no access to this page's account, browser storage, or loopback runner.
function runInBrowser(code, checks, onReady) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.sandbox = "allow-scripts";
    const channel = new MessageChannel();
    frame.src = ASSET_BASE + "/python-runner.html";
    let timeout = setTimeout(() => finish(new Error("Browser Python took too long to load.")), 60000);
    function finish(err, result) {
      clearTimeout(timeout);
      channel.port1.close();
      frame.remove();
      if (err) reject(err);
      else resolve(result);
    }
    frame.onload = () => frame.contentWindow.postMessage({ code, checks }, "*", [channel.port2]);
    channel.port1.onmessage = ({ data }) => {
      if (data.ready) {
        onReady?.();
        clearTimeout(timeout);
        timeout = setTimeout(() => finish(new Error("Python took more than 15 seconds to finish.")), 15000);
      } else {
        finish(data.error ? new Error(data.error) : null, data);
      }
    };
    document.body.appendChild(frame);
  });
}

async function verifyCode(step, code, onStatus) {
  const body = { step_id: step.id, challenge_id: step.challenge_id, code };
  if (!cloudCourse()) return api("/api/run_code", body);
  let result;
  if (await probeRunner()) {
    onStatus?.("Running checks…");
    result = await request(RUNNER_URL + "/api/run_code", body, { signal: AbortSignal.timeout(25000) });
  } else {
    const checks = state.course.content.browser_checks?.[step.challenge_id];
    if (!NUMPY_CHALLENGES.has(step.challenge_id)) throw new Error("Requires local PyTorch runner: uv run rl-studio");
    if (!Array.isArray(checks) || !checks.length) throw new Error("Browser verification tests are missing for this course.");
    onStatus?.("Starting browser Python…");
    result = await runInBrowser(code, checks, () => onStatus?.("Running checks…"));
  }
  const progress = updateCloudProgress("/api/run_code", { step_id: step.id, passed: result.passed });
  return { ...result, ...progress };
}

function patchRunnerCard(step) {
  const panel = document.getElementById("runner-card");
  const button = document.getElementById("btn-run-code");
  if (!panel || !button) return;
  const requiresRunner = cloudCourse() && !NUMPY_CHALLENGES.has(step.challenge_id) && !runnerAvailable;
  panel.hidden = !requiresRunner;
  button.disabled = requiresRunner;
}

function loadEditorModules() {
  editorModules ??= import(ASSET_BASE + "/vendor/codemirror.bundle.mjs").catch(() => {
    editorModules = null;
    return null;
  });
  return editorModules;
}

function mountCodeEditor(step) {
  const shell = document.getElementById("code-shell");
  const ed = document.getElementById("code-editor");
  const gutter = document.getElementById("code-gutter");
  const status = document.getElementById("draft-status");
  const logs = document.getElementById("code-logs");
  const run = document.getElementById("btn-run-code");
  const runStatus = document.getElementById("code-run-status");
  let cm = null;
  let tabReleased = false;
  const save = (code) => {
    status.textContent = prefSet(draftKey(step), code) ? "Saved" : "Draft storage unavailable";
  };
  const syncGutter = () => {
    const lines = ed.value.split("\n").length;
    gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
    gutter.scrollTop = ed.scrollTop;
  };
  logs.onclick = (event) => {
    const codeAction = event.target.closest("[data-code-action]")?.dataset.codeAction;
    if (codeAction === "runner") { document.getElementById("check-runner")?.click(); return; }
    if (codeAction === "retry") { run.click(); return; }
    const line = Number(event.target.closest("[data-code-line]")?.dataset.codeLine);
    if (!line) return;
    if (cm) {
      if (line > cm.state.doc.lines) return;
      cm.dispatch({ selection: { anchor: cm.state.doc.line(line).from }, scrollIntoView: true });
      cm.focus();
    } else {
      const lines = ed.value.split("\n");
      if (line > lines.length) return;
      const start = line === 1 ? 0 : lines.slice(0, line - 1).join("\n").length + 1;
      ed.focus();
      ed.setSelectionRange(start, start + lines[line - 1].length);
      ed.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(ed).lineHeight));
    }
  };
  ed.value = prefGet(draftKey(step)) ?? step.starter_code ?? "";
  syncGutter();
  ed.onscroll = () => { gutter.scrollTop = ed.scrollTop; };
  ed.oninput = () => { save(ed.value); syncGutter(); };
  ed.onblur = () => { tabReleased = false; };
  ed.onkeydown = (event) => {
    if (event.key === "Escape") { tabReleased = true; return; }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      run.click();
      return;
    }
    const a = ed.selectionStart, b = ed.selectionEnd;
    const lineStart = a === 0 ? 0 : ed.value.lastIndexOf("\n", a - 1) + 1;
    const left = ed.value.slice(lineStart, a);
    if (event.key === "Tab" && !tabReleased) {
      event.preventDefault();
      if (event.shiftKey || ed.value.slice(a, b).includes("\n")) {
        const end = b > a && ed.value[b - 1] === "\n" ? b - 1 : b;
        const nextBreak = ed.value.indexOf("\n", end);
        const lineEnd = nextBreak < 0 ? ed.value.length : nextBreak;
        const affected = ed.value.slice(lineStart, lineEnd);
        const changed = event.shiftKey ? affected.replace(/^(?: {1,4}|\t)/gm, "") : affected.replace(/^/gm, "    ");
        if (affected === changed) return;
        ed.setSelectionRange(lineStart, lineEnd);
        document.execCommand("insertText", false, changed);
        if (a === b) ed.setSelectionRange(Math.max(lineStart, a + changed.length - affected.length), Math.max(lineStart, a + changed.length - affected.length));
        else ed.setSelectionRange(lineStart, lineStart + changed.length);
      } else {
        document.execCommand("insertText", false, "    ");
      }
    }
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      const indent = left.match(/^\s*/)[0] + (left.trimEnd().endsWith(":") ? "    " : "");
      document.execCommand("insertText", false, "\n" + indent);
    }
  };

  bindEditorSizing(shell);

  const reset = document.getElementById("btn-reset-code");
  const confirmation = document.getElementById("confirm-reset");
  const confirm = document.getElementById("btn-reset-confirm");
  reset.onclick = () => { confirmation.hidden = false; reset.hidden = true; confirm.focus(); };
  const cancel = () => { confirmation.hidden = true; reset.hidden = false; reset.focus(); };
  document.getElementById("btn-reset-cancel").onclick = cancel;
  confirm.onclick = () => {
    if (state.inFlight) return;
    const starter = step.starter_code || "";
    if (cm) cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: starter } });
    else {
      ed.focus();
      ed.select();
      if (!document.execCommand("insertText", false, starter)) ed.value = starter;
      syncGutter();
    }
    save(starter);
    delete state.stepFeedback[step.id];
    logs.replaceChildren();
    renderMissionFooter();
    cancel();
  };

  const checkRunner = document.getElementById("check-runner");
  checkRunner.onclick = () => guarded(checkRunner, async () => {
    if (await probeRunner()) toast("Local runner connected.");
    else toast("Start Local Studio with uv run rl-studio, then check again.", "error");
    if (shell.isConnected) patchRunnerCard(step);
  });
  if (cloudCourse()) {
    patchRunnerCard(step);
    probeRunner().then(() => { if (shell.isConnected && currentStepId() === step.id && !state.inFlight) patchRunnerCard(step); });
  }
  run.onclick = () => guarded(run, async () => {
    const expectedStepId = step.id;
    primeAudio();
    const showRunStatus = (message) => {
      if (!shell.isConnected) return;
      run.innerHTML = '<span class="auth-spinner" aria-hidden="true"></span>' + esc(message);
      runStatus.textContent = message;
    };
    run.classList.add("is-loading");
    showRunStatus(cloudCourse() ? "Preparing checks…" : "Running checks…");
    try {
      const res = await verifyCode(step, cm ? cm.state.doc.toString() : ed.value, showRunStatus);
      if (!shell.isConnected || currentStepId() !== expectedStepId) return;
      const alreadyPassed = state.stepFeedback[step.id]?.passed === true;
      state.stepFeedback[step.id] = res;
      state.data = res.state;
      if (res.passed) {
        state.combo++;
        playSound("code_pass", state.combo);
        recordLessonXp(res.xp);
      } else {
        state.combo = 0;
        playSound("miss");
      }
      logs.innerHTML = codeResultsHtml(res);
      animateLessonCheck(res.passed, logs.querySelector(".code-summary-bar"), 10);
      renderTopbar();
      renderMissionFooter();
      if (res.passed && !alreadyPassed) pulseLessonFooter();
    } catch (err) {
      if (!shell.isConnected || currentStepId() !== expectedStepId) return;
      logs.innerHTML = codeResultsHtml({ passed: false, checks: [{ name: CODE_RUN_FAILURE, passed: false, detail: err.message }] });
    } finally {
      run.classList.remove("is-loading");
      run.innerHTML = RUN_LABEL;
      runStatus.textContent = "";
      if (logs.isConnected) logs.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "instant" : "smooth" });
    }
  }).finally(() => { if (cloudCourse() && shell.isConnected && !state.inFlight) patchRunnerCard(step); });

  function upgradeEditor(modules) {
    if (!modules || !shell.isConnected || currentStepId() !== step.id) return;
    if (document.activeElement === ed) {
      ed.addEventListener("blur", () => upgradeEditor(modules), { once: true });
      return;
    }
    const { basicSetup, python, oneDark, EditorView, keymap, indentMore, indentLess, Compartment } = modules;
    const theme = new Compartment();
    try {
      cm = new EditorView({
        doc: ed.value,
        parent: shell,
        extensions: [
          // Long lines wrap instead of scrolling sideways, so the whole function stays readable.
          basicSetup, python(), EditorView.lineWrapping, theme.of(state.theme === "dark" ? oneDark : []),
          EditorView.contentAttributes.of({ "aria-label": "Python code editor", "aria-describedby": "editor-help", spellcheck: "false" }),
          EditorView.updateListener.of((update) => { if (update.docChanged) save(update.state.doc.toString()); }),
          keymap.of([
            { key: "Mod-Enter", run: () => { run.click(); return true; } },
            { key: "Tab", run: (view) => tabReleased ? false : indentMore(view), shift: (view) => tabReleased ? false : indentLess(view) },
          ]),
          EditorView.domEventHandlers({
            keydown(event) { if (event.key === "Escape") tabReleased = true; },
            blur() { tabReleased = false; },
          }),
        ],
      });
      shell.classList.add("cm-ready");
      activeEditor = { view: cm, setTheme: () => cm.dispatch({ effects: theme.reconfigure(state.theme === "dark" ? oneDark : []) }) };
    } catch (_) {
      shell.querySelector(".cm-editor")?.remove();
      cm = null;
    }
  }

  loadEditorModules().then(upgradeEditor);
}

// Write height directly to the editor scroll surfaces to avoid parent custom-property recalcs during drag.
function bindEditorSizing(shell) {
  const handle = document.getElementById("code-resize");
  const toggle = document.getElementById("btn-editor-size");
  const apply = (height) => {
    state.editorHeight = Math.round(Math.max(EDITOR_MIN, Math.min(EDITOR_MAX, height)));
    const px = `${state.editorHeight}px`;
    const scroller = shell.querySelector(".cm-scroller");
    if (scroller) scroller.style.height = px;
    const ta = shell.querySelector(".code-editor");
    const gutter = shell.querySelector(".code-gutter");
    if (ta) ta.style.height = px;
    if (gutter) gutter.style.height = px;
    handle.setAttribute("aria-valuenow", String(state.editorHeight));
    const expanded = state.editorHeight >= EDITOR_EXPANDED;
    toggle.textContent = expanded ? "Compact" : "Expand";
    toggle.setAttribute("aria-pressed", String(expanded));
  };
  toggle.onclick = () => apply(state.editorHeight >= EDITOR_EXPANDED ? EDITOR_COMPACT : EDITOR_EXPANDED);
  handle.onpointerdown = (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const startY = event.clientY, startH = state.editorHeight;
    handle.classList.add("dragging");
    handle.onpointermove = (move) => apply(startH + move.clientY - startY);
    handle.onpointerup = handle.onpointercancel = () => {
      handle.classList.remove("dragging");
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
    };
  };
  handle.onkeydown = (event) => {
    const delta = { ArrowUp: -20, ArrowDown: 20 }[event.key];
    if (!delta) return;
    event.preventDefault();
    apply(state.editorHeight + delta);
  };
}

function mountLab(step) {
  const out = document.getElementById("lab-output");
  const status = document.getElementById("lab-status");
  const run = document.getElementById("btn-run-lab");
  const select = document.getElementById("lab-bug-select");
  const showSnapshot = () => {
    const snapshots = state.course?.content.lab_snapshots;
    const entry = (select && snapshots?.[step.lab_type + ":" + select.value]) || snapshots?.[step.lab_type];
    const snapshot = entry?.result || (entry?.lab_type && !entry.error ? entry : null);
    if (!snapshot) {
      out.replaceChildren();
      status.textContent = "No precomputed run is available. Start Local Studio to run this lab.";
      return false;
    }
    try {
      renderLabResult(snapshot, out);
      status.textContent = "Showing precomputed PyTorch run. Run uv run rl-studio locally for live custom params";
      return true;
    } catch (_) {
      status.textContent = "The precomputed run could not be displayed.";
      return false;
    }
  };
  if (state.labCache[step.id]?.lab_type) renderLabResult(state.labCache[step.id], out);
  else if (cloudCourse()) showSnapshot();
  if (select) select.onchange = () => {
    if (cloudCourse() && !runnerAvailable) showSnapshot();
  };
  run.onclick = () => guarded(run, async () => {
    const expectedStepId = step.id;
    primeAudio();
    run.classList.add("is-loading");
    run.innerHTML = '<span class="auth-spinner" aria-hidden="true"></span>Simulating…';
    status.textContent = "Running PyTorch simulation…";
    try {
      if (cloudCourse() && !(await probeRunner())) {
        if (out.isConnected && currentStepId() === expectedStepId && showSnapshot()) {
          state.labCache[step.id] = { snapshot: true };
          renderMissionFooter();
        }
        return;
      }
      const params = select ? { bug: select.value } : {};
      const body = { lab_type: step.lab_type, params };
      const res = cloudCourse()
        ? await request(RUNNER_URL + "/api/run_lab", body, { signal: AbortSignal.timeout(120000) })
        : await api("/api/run_lab", body);
      if (!out.isConnected || currentStepId() !== expectedStepId) return;
      renderLabResult(res, out);
      state.labCache[step.id] = res;
      markLabTried(step);
      status.textContent = "";
      playSound("correct");
      renderMissionFooter();
    } catch (err) {
      if (out.isConnected && currentStepId() === expectedStepId) status.textContent = err.message;
    } finally {
      run.classList.remove("is-loading");
      run.innerHTML = `${ICONS.play} Run PyTorch Simulation`;
    }
  });
}

async function registerServiceWorker() {
  if (!STATIC_MODE && window.location.protocol !== "https:") return;
  try {
    await navigator.serviceWorker?.register(ASSET_BASE + (STATIC_MODE ? "/sw.js" : "/sw.js?studio"));
  } catch (_) {
    // The app still works when the browser or hosting environment disables workers.
  }
}

void registerServiceWorker();
init();

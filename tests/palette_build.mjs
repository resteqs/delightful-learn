// Builds the app's palette table from the approved style proposal (design/style-proposal/index.html).
//
//   node tests/palette_build.mjs --write   regenerate the table inside course_lib/static/theme-init.js
//   node tests/palette_build.mjs --check   exit 1 if theme-init.js is stale
//   node tests/palette_build.mjs --json    print the table as JSON (used by tests/test_palettes.py)
//
// The colour maths (OKLCH, ensure, on-colour rule, hue gate) is the proposal's, unchanged. The table is precomputed
// to static hex so theme-init.js can apply it before first paint without inline script or 'unsafe-inline'.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const THEME_INIT = join(dirname(fileURLToPath(import.meta.url)), "..", "course_lib", "static", "theme-init.js");
const BEGIN = "// BEGIN GENERATED PALETTES (tests/palette_build.mjs --write)";
const END = "// END GENERATED PALETTES";

/* ---------------- Colour maths, as in the proposal ---------------- */
function oklch(L, C, h) {
  const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180);
  const l_ = L + .3963377774 * a + .2158037573 * b, m_ = L - .1055613458 * a - .0638541728 * b, s_ = L - .0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
  return "#" + rgb.map((x) => { x = Math.min(1, Math.max(0, x)); x = x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055; return Math.round(x * 255).toString(16).padStart(2, "0"); }).join("");
}
const lin = (hx) => [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16) / 255).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
function toOklch(hx) {
  const [r, g, b] = lin(hx);
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  const L = .2104542553 * l + .793617785 * m - .0040720468 * s, A = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, B = .0259040371 * l + .7827717662 * m - .808675766 * s;
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
}
const shade = (hx, dL) => { const [L, C, h] = toOklch(hx); return oklch(Math.max(0, Math.min(1, L + dL)), C, h); };
const mixL = (a, b, t) => { const [L1, C1, h1] = toOklch(a), [L2, C2] = toOklch(b); return oklch(L1 + (L2 - L1) * t, C1 + (C2 - C1) * t, h1); };
function lum(hx) { return lin(hx).reduce((t, c, i) => t + c * [.2126, .7152, .0722][i], 0); }
function contrast(a, b) { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); }
function ensure(fg, bg, min = 4.5) {
  if (contrast(fg, bg) >= min) return fg;
  const [L, C, h] = toOklch(fg), up = lum(bg) < .18;
  for (let k = 1; k <= 80; k++) { const c = oklch(Math.min(1, Math.max(0, L + (up ? k : -k) * .01)), C, h); if (contrast(c, bg) >= min) return c; }
  return up ? "#ffffff" : "#000000";
}
// Lift until the colour passes on every background in the list.
const ensureAll = (fg, bgs, min = 4.5) => { let c = fg; for (let i = 0; i < 4; i++) for (const bg of bgs) c = ensure(c, bg, min); return c; };
const onColour = (fill, darkest) => ["#ffffff", darkest, "#000000"].reduce((best, c) => contrast(c, fill) > contrast(best, fill) + 1e-9 ? c : best);
// A solid tint: `t` of the colour over the surface, mixed in sRGB (no transparency, so contrast is checkable).
const tint = (hx, over, t) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(hx.slice(i, i + 2), 16) * t + parseInt(over.slice(i, i + 2), 16) * (1 - t)).toString(16).padStart(2, "0")).join("");
const hueGap = (a, b) => Math.abs(((toOklch(a)[2] - toOklch(b)[2] + 540) % 360) - 180);

/* ---------------- Presets, as in the proposal ---------------- */
const N_L = [.165, .2, .235, .275, .32, .385, .47, .64, .72, .81, .89, .965];
const GROUPS = [
  // Only the default Delightful palette ships (Light and Dark themes stay); the extra recipe,
  // radix and developer palettes were removed. The colour maths below is unchanged so the
  // proposal can still be used to tune the default.
  { id: "default", name: "Default", items: {
    default: { name: "Default", note: "Slate greys with a calm blue, chosen for this course.", nh: 255, nc: .005, ah: 250, al: .62, ac: .17, ct: .89 },
  } },
];

function buildRecipe(p) {
  const L = (x) => Math.min(.99, Math.max(.05, .5 + (x - .5) * p.ct));
  const scale = N_L.map((l, i) => oklch(L(l), p.nc * (i > 8 ? .7 : 1), p.nh));
  const al = p.al ?? .545, ac = p.ac ?? .21;
  const t = {
    bg: scale[0], surface: scale[1], raised: scale[2], overlay: scale[3], line: scale[4], "line-strong": scale[5], "ink-3": scale[7], "ink-2": scale[9], ink: scale[11],
    accent: oklch(al, ac, p.ah), "accent-text": oklch(Math.max(.78, al), .12, p.ah),
    go: oklch(.74, .19, 145), "go-lip": oklch(.6, .16, 145), "go-text": oklch(.84, .14, 145),
    danger: oklch(.68, .19, 22), "danger-lip": oklch(.55, .18, 22), "danger-text": oklch(.8, .11, 22),
  };
  for (const k of ["ink-3", "ink-2"]) t[k] = ensure(t[k], t.surface);
  t.accent = ensure(t.accent, t.surface, 3);
  t["accent-lip"] = shade(t.accent, -.105);
  return t;
}
/* ---------------- Proposal tokens onto the app's CSS variables ---------------- */
// The Done node is the proposal's fixed gold puck (a game object), so the hue gate compares the accent with it.
// app.js (accentNearDoneGold) applies the same gate at render time; `nearDone` here is for the audit and docs.
const DONE_FACE = "#ffc21f";
const WARN = "#fbbf24", WARN_INK = "#fde68a";
function appVars(t) {
  const v = {};
  v["--bg"] = t.bg; v["--surface"] = t.surface; v["--stage"] = t.raised; v["--line"] = t.line; v["--line-strong"] = t["line-strong"];
  // Text sits on bg, surface and stage (raised, the lightest of the three), so lift against all of them.
  v["--ink"] = ensureAll(t.ink, [t.bg, t.surface, t.raised]);
  v["--ink-2"] = ensureAll(t["ink-2"], [t.bg, t.surface, t.raised]);
  v["--ink-3"] = ensureAll(t["ink-3"], [t.bg, t.surface, t.raised]);
  // Field and control edges: 3:1 on the page and on the field fill.
  v["--field-border"] = ensureAll(t["line-strong"], [t.bg, t.surface, t.raised], 3);
  // Accent: --accent is the text tone, --accent-solid the fill.
  v["--accent-solid"] = ensureAll(t.accent, [t.bg, t.surface], 3);
  v["--accent-lip"] = t["accent-lip"]; v["--accent-border"] = v["--accent-solid"];
  v["--accent-tint"] = tint(v["--accent-solid"], t.surface, .18);
  v["--accent"] = ensureAll(t["accent-text"], [t.bg, t.surface, t.raised, v["--accent-tint"]]);
  v["--on-accent"] = onColour(v["--accent-solid"], t.bg);
  // Success and danger. The green fill itself (--go, --go-hover, --go-lip, --primary-ink) is a
  // collectible colour shared verbatim with the light theme, so it is defined once in style.css
  // and the table does not emit it. Only the tint and text tone follow the surface.
  v["--go-tint"] = tint(t.go, t.surface, .14);
  v["--go-ink"] = ensureAll(t["go-text"], [t.bg, t.surface, t.raised, v["--go-tint"]]);
  v["--danger"] = t.danger; v["--danger-lip"] = t["danger-lip"];
  v["--danger-tint"] = tint(t.danger, t.surface, .14);
  v["--danger-ink"] = ensureAll(t["danger-text"], [t.bg, t.surface, t.raised, v["--danger-tint"]]);
  v["--danger-ink-solid"] = onColour(t.danger, t.bg);
  // Warning keeps its amber in every palette; only the tint follows the surface.
  v["--warn"] = WARN; v["--warn-tint"] = tint(WARN, t.surface, .16);
  v["--warn-ink"] = ensureAll(WARN_INK, [t.surface, v["--warn-tint"]]);
  // Lesson stones and disabled controls (proposal: overlay face, raised lip, lock glyph 3:1).
  v["--stone-face"] = t.overlay; v["--stone-lip"] = t.raised;
  v["--stone-glyph"] = ensure(t["ink-3"], t.overlay, 3);
  v["--disabled-ink"] = ensure(t["ink-3"], t.overlay);
  v["--heat-0"] = t.raised;
  // Lesson-node ground shadow: one OKLCH step (0.09) below the page, as in the proposal.
  v["--node-shadow"] = shade(t.bg, -.09);
  // Game-object floor casts: a smaller step below the page (the proposal's object shadow), darker than every surface.
  v["--object-shadow"] = shade(t.bg, -.05);
  // Current node: accent face, unless the accent sits next to the Done green in lightness and hue (the proposal's
  // 45° gate). Then it gets a neutral face with an accent ring, so Done and Current stay apart.
  const nearDone = contrast(v["--accent-solid"], DONE_FACE) < 1.7 && hueGap(v["--accent-solid"], DONE_FACE) < 45;
  v["--current-face"] = nearDone ? t["line-strong"] : v["--accent-solid"];
  v["--current-lip"] = nearDone ? t.overlay : t["accent-lip"];
  v["--current-glyph"] = nearDone ? ensure(t.ink, t["line-strong"]) : v["--on-accent"];
  v["--current-ring"] = nearDone ? ensure(v["--accent-solid"], t["line-strong"], 3) : v["--on-accent"];
  return { vars: v, nearDone, collide: contrast(v["--accent-solid"], t.go) < 1.7 };
}

export function buildTable() {
  const palettes = {}, groups = [];
  for (const g of GROUPS) {
    groups.push({ id: g.id, name: g.name, items: Object.keys(g.items) });
    for (const [id, p] of Object.entries(g.items)) {
      const t = buildRecipe(p);
      const { vars, nearDone, collide } = appVars(t);
      palettes[id] = { name: p.name, group: g.id, swatch: [t.bg, t.surface, vars["--ink-3"], vars["--accent-solid"]], nearDone, collide, vars };
    }
  }
  return { version: 1, fallback: "default", groups, palettes };
}

// The pairs the app actually renders. [label, foreground var, background var, threshold]
export const PAIRS = [
  ["body text on page", "--ink", "--bg", 4.5], ["body text on cards", "--ink", "--surface", 4.5], ["body text on raised panels", "--ink", "--stage", 4.5],
  ["secondary text on page", "--ink-2", "--bg", 4.5], ["secondary text on cards", "--ink-2", "--surface", 4.5], ["secondary text on raised panels", "--ink-2", "--stage", 4.5],
  ["muted text on page", "--ink-3", "--bg", 4.5], ["muted text on cards", "--ink-3", "--surface", 4.5], ["muted text on raised panels", "--ink-3", "--stage", 4.5],
  ["accent text on cards", "--accent", "--surface", 4.5], ["accent text on page", "--accent", "--bg", 4.5], ["accent text on raised panels", "--accent", "--stage", 4.5],
  ["accent text on accent tint (info notes)", "--accent", "--accent-tint", 4.5], ["body text on accent tint (selected rows)", "--ink", "--accent-tint", 4.5],
  ["label on accent buttons", "--on-accent", "--accent-solid", 4.5],
  ["label on danger buttons", "--danger-ink-solid", "--danger", 4.5],
  // The go fill and its label ink are shared with the light theme and are checked in
  // tests/test_light_theme.py against the single style.css definition.
  ["success text on success tint", "--go-ink", "--go-tint", 4.5], ["success text on cards", "--go-ink", "--surface", 4.5], ["body text on success tint", "--ink", "--go-tint", 4.5],
  ["error text on error tint", "--danger-ink", "--danger-tint", 4.5], ["error text on cards", "--danger-ink", "--surface", 4.5], ["body text on error tint", "--ink", "--danger-tint", 4.5],
  ["warning text on warning tint", "--warn-ink", "--warn-tint", 4.5], ["warning text on cards", "--warn-ink", "--surface", 4.5],
  ["disabled button label", "--disabled-ink", "--stone-face", 4.5], ["Current node glyph", "--current-glyph", "--current-face", 4.5],
  ["field and control edges on page", "--field-border", "--bg", 3], ["field and control edges on cards", "--field-border", "--surface", 3],
  ["accent fill and focus ring on page", "--accent-solid", "--bg", 3], ["accent fill and focus ring on cards", "--accent-solid", "--surface", 3],
  ["danger fill on cards", "--danger", "--surface", 3],
  ["locked node glyph", "--stone-glyph", "--stone-face", 3], ["Current node ring on its face", "--current-ring", "--current-face", 3],
  ["node glyph on neutral pucks", "--ink", "--line-strong", 3],
  ["glyph on the Current puck", "--on-accent", "--accent-solid", 3], ["locked puck glyph", "--ink-3", "--stage", 3],
];
export { contrast };

function render(table) {
  return `${BEGIN}\n// Precomputed from the approved style proposal. Do not edit by hand.\nwindow.DL_PALETTES = ${JSON.stringify(table)};\n${END}`;
}
const mode = process.argv[2];
if (mode === "--json") process.stdout.write(JSON.stringify({ table: buildTable(), pairs: PAIRS }));
else if (mode === "--write" || mode === "--check") {
  const src = readFileSync(THEME_INIT, "utf8"), a = src.indexOf(BEGIN), b = src.indexOf(END);
  if (a < 0 || b < 0) throw new Error("theme-init.js has no generated palette markers");
  const next = src.slice(0, a) + render(buildTable()) + src.slice(b + END.length);
  if (mode === "--write") { writeFileSync(THEME_INIT, next); console.log("wrote", THEME_INIT); }
  else if (next !== src) { console.error("theme-init.js palette table is stale: run node tests/palette_build.mjs --write"); process.exit(1); }
  else console.log("palette table up to date");
}

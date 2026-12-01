// BEGIN GENERATED PALETTES (tests/palette_build.mjs --write)
// Precomputed from the approved style proposal. Do not edit by hand.
window.DL_PALETTES = {"version":1,"fallback":"default","groups":[{"id":"default","name":"Default","items":["default"]}],"palettes":{"default":{"name":"Default","group":"default","swatch":["#151719","#1c1e20","#8b8e90","#1289e7"],"nearDone":false,"collide":false,"vars":{"--bg":"#151719","--surface":"#1c1e20","--stage":"#232527","--line":"#36383a","--line-strong":"#45474a","--ink":"#e1e3e5","--ink-2":"#b4b6b8","--ink-3":"#8b8e90","--field-border":"#6c6e72","--accent-solid":"#1289e7","--accent-lip":"#0068c3","--accent-border":"#1289e7","--accent-tint":"#1a3144","--accent":"#7abdff","--on-accent":"#000000","--go-tint":"#233628","--go-ink":"#8de390","--danger":"#f75c61","--danger-lip":"#c5353e","--danger-tint":"#3b2729","--danger-ink":"#fda19e","--danger-ink-solid":"#000000","--warn":"#fbbf24","--warn-tint":"#403821","--warn-ink":"#fde68a","--stone-face":"#2c2e30","--stone-lip":"#232527","--stone-glyph":"#85888a","--disabled-ink":"#949799","--heat-0":"#232527","--node-shadow":"#040506","--object-shadow":"#0a0c0e","--current-face":"#1289e7","--current-lip":"#0068c3","--current-glyph":"#000000","--current-ring":"#000000"}}}};
// END GENERATED PALETTES

(function () {
  // Theme: "dark" (default), "light" or "system", stored as course_studio_theme. Light mode uses positive polarity
  // (dark ink on a bright page), which reads better for small text; dark stays the default reading surface.
  // Palettes are tuned for the dark surface, so they apply only there. Game-object colours are part of neither.
  var root = document.documentElement;
  var THEME_KEY = "course_studio_theme";
  var DEFAULT_THEME = "dark";
  var table = window.DL_PALETTES;
  var paletteId = null;
  var resolvedTheme = null;
  var media = null;
  try { media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null; } catch (_) {}
  var listeners = [];

  function validTheme(pref) { return pref === "light" || pref === "dark" || pref === "system"; }
  function readTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) {}
    return validTheme(saved) ? saved : DEFAULT_THEME;
  }
  function resolveTheme(pref) {
    if (pref !== "system") return pref;
    return media && media.matches ? "light" : "dark";
  }
  var themePref = readTheme();

  function paletteVarNames() {
    var p = table && table.palettes && table.palettes[table.fallback];
    return p ? Object.keys(p.vars) : [];
  }
  // Apply the default palette before first paint; it is the only one that ships. In light mode the
  // dark-tuned variables are cleared so the bright :root tokens paint instead.
  function applyPalette(id) {
    if (!table || !table.palettes) return null;
    if (!Object.prototype.hasOwnProperty.call(table.palettes, id)) id = table.fallback;
    var palette = table.palettes[id];
    paletteId = id;
    if (resolvedTheme === "light") {
      var names = paletteVarNames();
      for (var i = 0; i < names.length; i++) root.style.removeProperty(names[i]);
      root.removeAttribute("data-accent-collide");
      return id;
    }
    for (var name in palette.vars) root.style.setProperty(name, palette.vars[name]);
    if (palette.collide) root.setAttribute("data-accent-collide", ""); else root.removeAttribute("data-accent-collide");
    return id;
  }

  function applyTheme() {
    var resolved = resolveTheme(themePref);
    var changed = resolvedTheme !== resolved;
    resolvedTheme = resolved;
    root.setAttribute("data-theme", resolved);
    root.setAttribute("data-theme-pref", themePref);
    if (paletteId !== null) applyPalette(paletteId);
    if (changed) for (var i = 0; i < listeners.length; i++) { try { listeners[i](resolved, themePref); } catch (_) {} }
    return resolved;
  }

  function setTheme(pref) {
    if (!validTheme(pref)) return false;
    themePref = pref;
    try { localStorage.setItem(THEME_KEY, pref); } catch (_) {}
    applyTheme();
    return true;
  }

  // Follow the OS while the preference is "system".
  function onSystemChange() { if (themePref === "system") applyTheme(); }
  if (media) {
    if (media.addEventListener) media.addEventListener("change", onSystemChange);
    else if (media.addListener) media.addListener(onSystemChange);
  }
  // Another tab changed the preference.
  if (window.addEventListener) window.addEventListener("storage", function (event) {
    if (event.key !== THEME_KEY) return;
    themePref = validTheme(event.newValue) ? event.newValue : DEFAULT_THEME;
    applyTheme();
  });

  window.DLApplyPalette = applyPalette;
  // For Settings and app.js: get()/set("light"|"dark"|"system"), resolved() and onChange(fn(resolved, pref)).
  window.DLTheme = {
    get: function () { return themePref; },
    set: setTheme,
    resolved: function () { return resolveTheme(themePref); },
    onChange: function (fn) { if (typeof fn === "function") listeners.push(fn); },
  };

  applyTheme();
  // Only the Default palette exists. A learner who stored another palette earlier falls back to
  // Default silently, before first paint, and the stale key is cleared.
  try {
    if (localStorage.getItem("course_studio_palette") !== table.fallback) localStorage.removeItem("course_studio_palette");
  } catch (_) {}
  applyPalette(table.fallback);
})();

// This can still offer a way back if app.js never runs.
(function () {
  function showSlowStartup() {
    var loader = document.querySelector(".startup-loader");
    if (!loader) return;
    loader.setAttribute("data-stalled", "");
    loader.querySelector('[role="status"]').textContent = "Still trying to connect…";
    var button = loader.querySelector("[data-startup-reload]");
    button.hidden = false;
    button.onclick = function () { window.location.reload(); };
  }
  var watchdog = window.setTimeout(showSlowStartup, 18000);
  document.addEventListener("error", function (event) {
    var src = event.target.getAttribute && event.target.getAttribute("src");
    if (!src || !src.endsWith("/app.js")) return;
    window.clearTimeout(watchdog);
    showSlowStartup();
  }, true);
})();

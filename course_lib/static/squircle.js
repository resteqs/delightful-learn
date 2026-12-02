/* Squircle corners where CSS can't draw them.
 *
 * 1. SVG: CSS corner-shape never reaches SVG, so rounded boxes in lesson pictures (rect with rx >= 8) are redrawn as
 *    superellipse paths in every browser. Small chart bars (rx < 8) stay rects: updateVizChart() reuses them by index.
 * 2. Browsers without CSS `corner-shape` (Safari, Firefox, older Chromium; force with ?squircles=fallback):
 *    for each listed component this draws background (colours and linear gradients), border and the 3D lip
 *    (a "0 Npx 0 colour" box-shadow) as one squircle SVG in a pseudo-element behind the content, and hides the
 *    element's own background, border and outer shadow. It redraws on resize, DOM and class changes, hover, focus,
 *    press and theme changes. True circles and percentage radii stay round.
 * Matches the CSS block from scripts/squircle_css.py: superellipse exponent 4 (corner-shape: squircle), radii +40%.
 */
(function () {
  "use strict";
  var EXPONENT = 4;
  var BOOST = 1.4;
  var SVG_NS = "http://www.w3.org/2000/svg";

  function superPoints(x, y, w, h, R, n, steps) {
    var pts = [];
    R = Math.max(0, Math.min(R, w / 2, h / 2));
    [[x + w - R, y + R, -Math.PI / 2], [x + w - R, y + h - R, 0], [x + R, y + h - R, Math.PI / 2], [x + R, y + R, Math.PI]].forEach(function (c) {
      for (var i = 0; i <= steps; i++) {
        var t = c[2] + (i / steps) * Math.PI / 2, ct = Math.cos(t), st = Math.sin(t);
        pts.push((c[0] + R * Math.sign(ct) * Math.pow(Math.abs(ct), 2 / n)).toFixed(2) + " " + (c[1] + R * Math.sign(st) * Math.pow(Math.abs(st), 2 / n)).toFixed(2));
      }
    });
    return "M" + pts.join(" L") + " Z";
  }

  // ---------- 1. SVG boxes in lesson pictures ----------
  var SVG_SCOPE = ".lesson-thread svg, #viz-mount svg, .lesson-stage svg";
  function squircleRects(root) {
    if (!root.querySelectorAll) return;
    var rects = root.matches && root.matches("rect") ? [root] : root.querySelectorAll("rect[rx], rect[ry]");
    Array.prototype.forEach.call(rects, function (r) {
      var svg = r.ownerSVGElement;
      if (!svg || !svg.closest || !svg.closest(".lesson-thread, #viz-mount, .lesson-stage")) return;
      var rx = parseFloat(r.getAttribute("rx") || r.getAttribute("ry") || "0");
      var x = parseFloat(r.getAttribute("x") || "0"), y = parseFloat(r.getAttribute("y") || "0");
      var w = parseFloat(r.getAttribute("width")), h = parseFloat(r.getAttribute("height"));
      if (!(rx >= 8) || !(w >= 24 && h >= 24)) return;
      var path = document.createElementNS(SVG_NS, "path");
      Array.prototype.forEach.call(r.attributes, function (a) {
        if (["x", "y", "width", "height", "rx", "ry"].indexOf(a.name) < 0) path.setAttribute(a.name, a.value);
      });
      path.setAttribute("d", superPoints(x, y, w, h, rx * BOOST, EXPONENT, 12));
      r.parentNode.replaceChild(path, r);
    });
  }

  // ---------- 2. HTML boxes in browsers without corner-shape ----------
  var supported = !!(window.CSS && CSS.supports && CSS.supports("corner-shape", "squircle"));
  var forced = /[?&]squircles=fallback\b/.test(location.search);
  var active = forced || !supported;
  // Where corner-shape works, the CSS block has already made the radii 40% larger (only matters when forced).
  var boost = supported ? 1 : BOOST;

  // Components that get drawn squircles. Not listed on purpose: circles, Kubo, avatars, path nodes, inputs.
  var SELECTOR = [
    // lesson
    ".choice-tile", ".choice-key", ".kubo-speech-bubble", ".beat-feedback", ".lesson-equation", ".lesson-scene",
    ".note-aside", ".viz-stage", ".viz-cell", ".viz-insight", ".check-summary", ".completion-tile", ".summary-tile",
    ".anki-beat-card", ".hint-item", ".bet-reveal", ".bet-ack", ".lesson-chest", ".code-shell", ".lab-verdict",
    // home and path
    ".sidebar-panel", ".today-card", ".continue-card", ".rail-entry", ".unit-banner", ".next-unlock", ".daily-card",
    ".unit-sprint-box", ".invite-banner", ".boost-banner", ".boost-offer", ".unit-progress-pill",
    // cards, sheets, dialogs
    ".modal-card", ".auth-card", ".tour-card", ".toast", ".flashcard", ".friend-card", ".social-card", ".squad-card",
    ".ach-card", ".shop-card", ".theme-pick-card", ".course-row", ".studio-dialog", ".consent-banner", ".notification",
    ".streak-cal", ".league-standing", ".rewards-preview", ".friend-profile-hero", ".add-friend-hero",
    // buttons and pills
    ".btn-tactile", ".nav-tab", ".rate-btn", ".progress-track", ".xp-bar-track", ".today-track"
  ].join(", ");

  var tracked = new Set();
  var painted = new WeakMap();
  var modes = new WeakMap();
  var dirty = new Set();
  var scheduled = false;
  var ro = null;
  var mo = null;

  function lipAndShadows(shadow) {
    // Split the computed box-shadow into the lip (no blur, downward), soft outer shadows (as drop-shadow filters)
    // and inset shadows (drawn inside the shape).
    var res = { lip: null, drops: [], insets: [] };
    if (!shadow || shadow === "none") return res;
    var cre = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)|#[0-9a-f]{3,8}|transparent/i;
    splitTop(shadow).forEach(function (part) {
      var s = part.trim();
      var color = (s.match(cre) || [])[0];
      var nums = (s.replace(cre, "").match(/-?\d*\.?\d+px/g) || []).map(parseFloat);
      var dx = nums[0] || 0, dy = nums[1] || 0, blur = nums[2] || 0, spread = nums[3] || 0;
      if (!color || /rgba\([^)]*,\s*0\)|transparent/.test(color)) return;
      if (/inset/.test(s)) { res.insets.push({ color: color, dx: dx, dy: dy, blur: blur, spread: spread }); return; }
      if (!res.lip && dy > 0 && blur === 0 && dx === 0) res.lip = { color: color, dy: dy };
      else if (blur > 0) res.drops.push("drop-shadow(" + dx + "px " + dy + "px " + (blur / 2) + "px " + color + ")");
    });
    return res;
  }

  // Split on commas outside parentheses: "linear-gradient(rgb(1, 2, 3), red), url(x)" -> 2 items.
  function splitTop(value) {
    var out = [], depth = 0, buf = "";
    for (var i = 0; i < value.length; i++) {
      var ch = value[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (ch === "," && depth === 0) { out.push(buf.trim()); buf = ""; } else buf += ch;
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  // Linear gradients become SVG gradients over the element box. Other gradient types fall back to the colour.
  function svgGradient(image, w, h, id) {
    var m = /^linear-gradient\((.*)\)$/.exec(image.trim());
    if (!m) return null;
    var args = splitTop(m[1]), angle = 180;
    var first = args[0];
    if (/^-?\d*\.?\d+(deg|turn|rad)$/.test(first)) {
      var v = parseFloat(first);
      angle = /turn/.test(first) ? v * 360 : /rad/.test(first) ? v * 180 / Math.PI : v;
      args.shift();
    } else if (/^to /.test(first)) {
      var map = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45,
        "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
      angle = map[first] !== undefined ? map[first] : 180;
      args.shift();
    }
    var a = angle * Math.PI / 180, sx = Math.sin(a), sy = -Math.cos(a);
    var len = Math.abs(w * sx) + Math.abs(h * sy);
    var cx = w / 2, cy = h / 2;
    var stops = [];
    args.forEach(function (arg) {
      var cm = /^((?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)|#[0-9a-f]{3,8}|transparent|[a-z]+)\s*(.*)$/i.exec(arg);
      if (!cm) return;
      var color = cm[1], positions = cm[2].trim() ? cm[2].trim().split(/\s+/) : [null];
      positions.forEach(function (p) {
        var off = p === null ? null : /%$/.test(p) ? parseFloat(p) / 100 : /px$/.test(p) ? parseFloat(p) / len : null;
        stops.push({ color: color, off: off });
      });
    });
    if (stops.length < 2) return null;
    if (stops[0].off === null) stops[0].off = 0;
    if (stops[stops.length - 1].off === null) stops[stops.length - 1].off = 1;
    for (var i = 1; i < stops.length - 1; i++) {
      if (stops[i].off !== null) continue;
      var j = i; while (stops[j].off === null) j++;
      var from = stops[i - 1].off, to = stops[j].off;
      for (var k = i; k < j; k++) stops[k].off = from + (to - from) * (k - i + 1) / (j - i + 1);
    }
    var last = 0;
    var body = stops.map(function (s) {
      last = Math.max(last, s.off);
      return '<stop offset="' + last.toFixed(4) + '" stop-color="' + s.color + '"/>';
    }).join("");
    return '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + (cx - sx * len / 2).toFixed(2) + '" y1="' + (cy - sy * len / 2).toFixed(2)
      + '" x2="' + (cx + sx * len / 2).toFixed(2) + '" y2="' + (cy + sy * len / 2).toFixed(2) + '">' + body + "</linearGradient>";
  }

  function pseudoFree(el, which) {
    var c = getComputedStyle(el, which).content;
    return !c || c === "none" || c === "normal";
  }

  function read(el) {
    var cs = getComputedStyle(el);
    var w = el.offsetWidth, h = el.offsetHeight;
    var rawR = cs.borderTopLeftRadius;
    if (!w || !h || !rawR || rawR === "0px" || /%/.test(rawR) || cs.display === "none") return null;
    var r = parseFloat(rawR);
    if (!(r > 0)) return null;
    if (r >= Math.min(w, h) / 2 - 0.5 && Math.abs(w - h) < 2) return null; // a true circle stays round
    var images = cs.backgroundImage && cs.backgroundImage !== "none" ? splitTop(cs.backgroundImage) : [];
    return {
      w: w, h: h, r: r,
      bw: parseFloat(cs.borderTopWidth) || 0,
      bc: cs.borderTopColor,
      bg: cs.backgroundColor,
      images: images,
      shadows: lipAndShadows(cs.boxShadow),
      clips: /hidden|clip/.test(cs.overflowX + " " + cs.overflowY),
      position: cs.position
    };
  }

  function paint(el, s) {
    var R = Math.min(s.r * boost, s.w / 2, s.h / 2);
    var lip = s.shadows.lip, dy = lip ? lip.dy : 0;
    var defs = "", fills = "";
    var inner = superPoints(s.bw / 2, s.bw / 2, s.w - s.bw, s.h - s.bw, Math.max(0, R - s.bw / 2), EXPONENT, 14);
    s.images.slice().reverse().forEach(function (img, i) {
      var g = svgGradient(img, s.w, s.h, "g" + i);
      if (!g) return;
      defs += g;
      fills += '<path d="' + inner + '" fill="url(#g' + i + ')"/>';
    });
    // Inset shadows: the inside of the shape minus the shape moved by the offset (grown by -spread), blurred.
    if (s.shadows.insets.length) defs += '<clipPath id="ci"><path d="' + inner + '"/></clipPath>';
    s.shadows.insets.forEach(function (sh, i) {
      var g = sh.spread, hole = superPoints(s.bw / 2 + sh.dx + g, s.bw / 2 + sh.dy + g, s.w - s.bw - 2 * g, s.h - s.bw - 2 * g, Math.max(0, R - s.bw / 2 - g), EXPONENT, 14);
      var ring = "M-200 -200 H" + (s.w + 200) + " V" + (s.h + 200) + " H-200 Z " + hole;
      if (sh.blur > 0) defs += '<filter id="fi' + i + '" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="' + (sh.blur / 2) + '"/></filter>';
      fills += '<g clip-path="url(#ci)"><path d="' + ring + '" fill-rule="evenodd" fill="' + sh.color + '"' + (sh.blur > 0 ? ' filter="url(#fi' + i + ')"' : "") + "/></g>";
    });
    var hasBorder = s.bw > 0 && !/rgba\([^)]*,\s*0\)|transparent/.test(s.bc);
    var svg = '<svg xmlns="' + SVG_NS + '" width="' + s.w + '" height="' + (s.h + dy) + '" viewBox="0 0 ' + s.w + " " + (s.h + dy) + '">'
      + (defs ? "<defs>" + defs + "</defs>" : "")
      + (lip ? '<path d="' + superPoints(0, dy, s.w, s.h, R, EXPONENT, 14) + '" fill="' + lip.color + '"/>' : "")
      + '<path d="' + inner + '" fill="' + s.bg + '"/>'
      + fills
      + (hasBorder ? '<path d="' + inner + '" fill="none" stroke="' + s.bc + '" stroke-width="' + s.bw + '"/>' : "")
      + "</svg>";
    if (s.position === "static") el.classList.add("dl-sq-pos");
    var key = svg + "|" + s.bw + "|" + s.shadows.drops.join() + "|" + s.clips;
    var mode = modes.get(el) || "dl-sq-b";
    el.classList.add(mode);
    if (mode === "dl-sq-c" && !el.querySelector(":scope > .dl-sq-skin")) {
      var skin = document.createElement("span");
      skin.className = "dl-sq-skin";
      skin.setAttribute("aria-hidden", "true");
      el.insertBefore(skin, el.firstChild);
    }
    if (painted.get(el) === key && el.style.getPropertyValue("--dl-sq-img")) { el.classList.add("dl-sq-on"); return; }
    painted.set(el, key);
    var st = el.style;
    st.setProperty("--dl-sq-img", 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")');
    st.setProperty("--dl-sq-off", (-s.bw) + "px");
    st.setProperty("--dl-sq-w", s.w + "px");
    st.setProperty("--dl-sq-h", (s.h + dy) + "px");
    st.setProperty("--dl-sq-filter", s.shadows.drops.length ? s.shadows.drops.join(" ") : "none");
    // An element that clips its overflow would clip the skin to its round corners. It gets clip-path instead:
    // the squircle plus the lip, and a ring 5px wider while keyboard focus shows the outline.
    if (s.clips) {
      var shape = superPoints(0, 0, s.w, s.h, R, EXPONENT, 14) + (lip ? " " + superPoints(0, dy, s.w, s.h, R, EXPONENT, 14) : "");
      st.setProperty("--dl-sq-clip", 'path("' + shape + '")');
      st.setProperty("--dl-sq-clip-focus", 'path("' + superPoints(-5, -5, s.w + 10, s.h + 10, R + 5, EXPONENT, 14) + (lip ? " " + superPoints(0, dy, s.w, s.h, R, EXPONENT, 14) : "") + '")');
      el.classList.add("dl-sq-clip");
    } else el.classList.remove("dl-sq-clip");
    el.classList.add("dl-sq-on");
  }

  function unpaint(el) {
    painted.delete(el);
    el.classList.remove("dl-sq-on", "dl-sq-pos", "dl-sq-clip");
    var skin = el.querySelector(":scope > .dl-sq-skin");
    if (skin) skin.remove();
    ["--dl-sq-img", "--dl-sq-off", "--dl-sq-w", "--dl-sq-h", "--dl-sq-filter", "--dl-sq-clip", "--dl-sq-clip-focus"].forEach(function (p) { el.style.removeProperty(p); });
  }

  function track(el) {
    if (tracked.has(el)) return;
    // The skin lives in a free pseudo-element, so the app's DOM stays untouched. Both busy: an empty first child.
    // The mode is kept here too, because the app often replaces an element's whole className or contents.
    if (!modes.has(el)) modes.set(el, pseudoFree(el, "::before") ? "dl-sq-b" : pseudoFree(el, "::after") ? "dl-sq-a" : "dl-sq-c");
    el.classList.add(modes.get(el));
    tracked.add(el);
    if (ro) ro.observe(el);
    dirty.add(el);
  }

  function collect(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches(SELECTOR)) track(node);
    node.querySelectorAll(SELECTOR).forEach(track);
  }

  function markTree(node) {
    // The node and every tracked element inside it may have changed colour.
    if (!node || node.nodeType !== 1) return;
    if (tracked.has(node)) dirty.add(node);
    if (tracked.size) tracked.forEach(function (el) { if (node !== el && node.contains(el)) dirty.add(el); });
    schedule();
  }

  function markUp(node) {
    // Hover, focus and press change the target and its ancestors (and the descendants of those).
    for (var n = node; n && n.nodeType === 1; n = n.parentElement) {
      if (tracked.has(n)) markTree(n);
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(flush);
  }

  function flush() {
    scheduled = false;
    if (mo) handle(mo.takeRecords());
    var list = [];
    dirty.forEach(function (el) {
      if (!el.isConnected) { tracked.delete(el); if (ro) ro.unobserve(el); return; }
      list.push(el);
    });
    dirty.clear();
    if (!list.length) return;
    // Read every element's real paint in one pass: drop the hiding class (with transitions off, so the read is
    // the final colour), read, then put it back.
    list.forEach(function (el) { el.classList.add("dl-sq-read"); el.classList.remove("dl-sq-on"); });
    var specs = list.map(read);
    list.forEach(function (el, i) {
      el.classList.remove("dl-sq-read");
      if (specs[i]) paint(el, specs[i]); else unpaint(el);
    });
    if (mo) mo.takeRecords(); // our own class and style writes
  }

  var OWN = /\bdl-sq-(on|read|b|a|c|pos|clip)\b/g;
  var lastClass = new WeakMap();
  function handle(records) {
    records.forEach(function (rec) {
      if (rec.type === "childList") {
        rec.addedNodes.forEach(function (n) { if (n.nodeType === 1 && !n.classList.contains("dl-sq-skin")) { collect(n); squircleRects(n); markTree(n); } });
        if (rec.target.nodeType === 1 && tracked.has(rec.target)) dirty.add(rec.target);
        return;
      }
      var t = rec.target;
      if (rec.attributeName === "class") {
        var real = (t.getAttribute("class") || "").replace(OWN, "").replace(/\s+/g, " ").trim();
        if (lastClass.get(t) === real) return;
        lastClass.set(t, real);
        if (t.matches && t.matches(SELECTOR)) track(t);
      }
      if (t === document.documentElement || t === document.body) { tracked.forEach(function (el) { dirty.add(el); }); schedule(); return; }
      markTree(t);
    });
    schedule();
  }

  function startFallback() {
    var style = document.createElement("style");
    style.textContent = [
      // Hide the element's own box paint; keep motion transitions, drop colour ones (the skin redraws at once).
      ".dl-sq-on { background-color: transparent !important; background-image: none !important; border-color: transparent !important;",
      "  box-shadow: none !important; isolation: isolate;",
      "  transition-property: transform, translate, scale, rotate, opacity, filter !important; }",
      ".dl-sq-read { transition: none !important; }",
      ".dl-sq-pos { position: relative; }",
      ".dl-sq-on.dl-sq-clip { overflow: visible !important; clip-path: var(--dl-sq-clip) !important; }",
      ".dl-sq-on.dl-sq-clip:focus-visible { clip-path: var(--dl-sq-clip-focus) !important; }",
      ".dl-sq-skin { display: none; }",
      ".dl-sq-on.dl-sq-b::before, .dl-sq-on.dl-sq-a::after, .dl-sq-on.dl-sq-c > .dl-sq-skin { content: \"\" !important; position: absolute !important;",
      "  left: var(--dl-sq-off) !important; top: var(--dl-sq-off) !important; right: auto !important; bottom: auto !important;",
      "  width: var(--dl-sq-w) !important; height: var(--dl-sq-h) !important; margin: 0 !important; padding: 0 !important;",
      "  border: 0 !important; border-radius: 0 !important; box-shadow: none !important; opacity: 1 !important; transform: none !important;",
      "  background: var(--dl-sq-img) no-repeat 0 0 / 100% 100% !important; filter: var(--dl-sq-filter) !important;",
      "  z-index: -1 !important; pointer-events: none !important; display: block !important; animation: none !important; }"
    ].join("\n");
    document.head.appendChild(style);
    if (window.ResizeObserver) ro = new ResizeObserver(function (entries) { entries.forEach(function (e) { dirty.add(e.target); }); schedule(); });
    var onPointer = function (e) { markUp(e.target); };
    ["mouseover", "mouseout", "pointerdown", "pointerup", "pointercancel", "focusin", "focusout", "transitionend", "animationend"].forEach(function (type) {
      document.addEventListener(type, onPointer, true);
    });
    window.addEventListener("resize", function () { tracked.forEach(function (el) { dirty.add(el); }); schedule(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { tracked.forEach(function (el) { dirty.add(el); }); schedule(); });
  }

  function start() {
    if (active) startFallback();
    mo = new MutationObserver(function (records) {
      if (active) handle(records);
      else records.forEach(function (rec) { rec.addedNodes.forEach(function (n) { if (n.nodeType === 1) squircleRects(n); }); });
    });
    mo.observe(document.documentElement, active
      ? { childList: true, subtree: true, attributes: true,
          attributeFilter: ["class", "style", "data-theme", "open", "disabled", "aria-pressed", "aria-checked", "aria-selected", "aria-expanded"] }
      : { childList: true, subtree: true });
    squircleRects(document.body);
    if (active) { collect(document.body); schedule(); }
  }

  window.DLSquircle = { active: active, supported: supported, superPoints: superPoints, redraw: function () { tracked.forEach(function (el) { dirty.add(el); }); schedule(); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

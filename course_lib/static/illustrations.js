// BEGIN GENERATED GAME OBJECTS (tests/objects_build.mjs --write)
// The approved style proposal's object code (design/style-proposal/index.html, round 5), run once on load to build
// an SVG sprite. Do not edit by hand: change the proposal, then run node tests/objects_build.mjs --write.
window.DL_GAME_OBJECTS = (function () {
  "use strict";
  const KEEP = ["bolt","gem","flame","flask","trophy","chest","chest-open","ice","medal-blank-bronze","medal-blank-silver","medal-blank-gold","medal-blank-stone"];
  const BOXES = {"bolt":{"full":[-22.17,-21.75,58.04,58.04],"body":[-18.36,-21.55,39.27,39.27]},"gem":{"full":[-21.17,-20.58,54.17,54.17],"body":[-17.98,-20.63,38.49,38.49]},"flame":{"full":[-23.45,-23.13,57.69,57.69],"body":[-19.59,-22.93,41.7,41.7]},"flask":{"full":[-25.12,-24.8,59.67,59.67],"body":[-20.54,-24.6,43.61,43.61]},"trophy":{"full":[-21.99,-23.28,55.61,55.61],"body":[-19.59,-23.08,40.96,40.96]},"chest":{"full":[-2.25,-31.01,46.64,46.64],"body":[-2.63,-30.81,40.06,40.06]},"chest-open":{"full":[-3.84,-43.08,56.39,56.39],"body":[-6.76,-42.88,52.13,52.13]},"ice":{"full":[-4.34,-31.52,44.65,44.65],"body":[-4.67,-31.32,38.58,38.58]},"medal-blank-bronze":{"full":[-23.12,-21.7,59.13,59.13],"body":[-20.83,-21.5,43.77,43.77]},"medal-blank-silver":{"full":[-23.12,-21.7,59.13,59.13],"body":[-20.83,-21.5,43.77,43.77]},"medal-blank-gold":{"full":[-23.12,-21.7,59.13,59.13],"body":[-20.83,-21.5,43.77,43.77]},"medal-blank-stone":{"full":[-23.12,-21.7,59.13,59.13],"body":[-20.83,-21.5,43.77,43.77]}};
  const { SYMBOLS, RIG, SMALL_OBJECTS } = (function () {
const TH = -25 * Math.PI / 180, PH = 36 * Math.PI / 180;
const cT = Math.cos(TH), sT = Math.sin(TH), cP = Math.cos(PH), sP = Math.sin(PH);
const cam = (x, y, z) => { const x1 = x * cT - y * sT, y1 = x * sT + y * cT; return [x1, -(z * cP + y1 * sP)]; };
const SHADOW_INK = "#10121a";          // fallback only; the live colour is the palette's --shadow token, a solid step below the ground
const f2 = (n) => n.toFixed(2);
const pts = (list) => list.map((p) => p.map(f2).join(",")).join(" ");
// The light: one screen direction, LIGHT_LEN screen units of throw per world unit of height.
const LIGHT_DIR = (() => { const l = Math.hypot(5, 4.2); return [5 / l, 4.2 / l]; })(), LIGHT_LEN = .40;
const GROUND = (() => { const u = LIGHT_LEN * LIGHT_DIR[0], w = -LIGHT_LEN * LIGHT_DIR[1] / sP; return [cT * u + sT * w, -sT * u + cT * w]; })(); // world (dx, dy) per unit of height
const FLOAT_LIFT = 4;                  // collectibles hover this many units above the floor (4 below their lowest point)
const S = .85;                         // plate scale
const shadowPoly = (list) => `<polygon points="${pts(list)}" style="fill:var(--shadow,${SHADOW_INK});stroke:var(--shadow,${SHADOW_INK})" stroke-width=".8" stroke-linejoin="round"/>`;
function hull(P) {                      // convex hull, monotone chain
  const p = [...P].sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
const castPt = (o, [x, y, z], zf = 0) => { const dz = z - zf, [X, Y] = cam(x + GROUND[0] * dz, y + GROUND[1] * dz, zf); return [o[0] + X, o[1] + Y]; };
const castBox = (o, corners) => shadowPoly(hull(corners.map((c) => castPt(o, c))));

// A plate: a 2D outline in the front plane (u right, v up), extruded `depth` away from the viewer.
function plate(outline, { depth = 6, front, top, side, ink, origin = [0, 0], scale = S, floor, extra = () => "" }) {
  const [ox, oy] = origin;
  const at = (u, v, y = 0) => { const [X, Y] = cam(u * scale, y, v * scale); return [ox + X, oy + Y]; };
  let O = outline;
  const area = O.reduce((s, [u, v], i) => { const [u2, v2] = O[(i + 1) % O.length]; return s + u * v2 - u2 * v; }, 0);
  if (area < 0) O = [...O].reverse();
  const n = O.length, walls = [];
  for (let i = 0; i < n; i++) {
    const p = O[i], q = O[(i + 1) % n], du = q[0] - p[0], dv = q[1] - p[1], len = Math.hypot(du, dv) || 1;
    const nu = dv / len, nv = -du / len;
    walls.push({ p, q, vis: nu * -sT + nv * (sP / cP) > 1e-6, tone: nv >= nu * .75 ? "top" : "side", depthKey: ((p[0] + q[0]) / 2) * sT - ((p[1] + q[1]) / 2) * (sP / cP) });
  }
  const quad = (w) => pts([at(...w.p), at(...w.q), at(w.q[0], w.q[1], depth), at(w.p[0], w.p[1], depth)]);
  const vis = walls.filter((w) => w.vis).sort((a, b) => b.depthKey - a.depthKey);
  const frontPts = pts(O.map(([u, v]) => at(u, v))), backPts = pts(O.map(([u, v]) => at(u, v, depth)));
  const zf = floor ?? Math.min(...O.map(([, v]) => v * scale)) - FLOAT_LIFT;
  const cp = (u, v, y) => castPt([ox, oy], [u * scale, y, v * scale], zf);
  const shadow = shadowPoly(O.map(([u, v]) => cp(u, v, depth))) + shadowPoly(O.map(([u, v]) => cp(u, v, 0)))
    + walls.map((w) => shadowPoly([cp(...w.p, 0), cp(...w.q, 0), cp(...w.q, depth), cp(...w.p, depth)])).join("");
  const solidFill = (fill, sw) => `<polygon points="${backPts}" fill="${fill}" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`
    + vis.map((w) => `<polygon points="${quad(w)}" fill="${fill}" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`).join("")
    + `<polygon points="${frontPts}" fill="${fill}" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  let body = solidFill(ink, 2.6);
  body += vis.map((w) => { const c = w.tone === "top" ? top : side; return `<polygon points="${quad(w)}" fill="${c}" stroke="${c}" stroke-width=".7" stroke-linejoin="round"/>`; }).join("");
  for (let i = 0; i < n; i++) {
    const a = walls[(i - 1 + n) % n], b = walls[i];
    if (a.vis && b.vis && a.tone !== b.tone) { const [x1, y1] = at(...O[i]), [x2, y2] = at(O[i][0], O[i][1], depth);
      body += `<line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(x2)}" y2="${f2(y2)}" stroke="${ink}" stroke-width="1" stroke-linecap="round"/>`; }
  }
  body += `<polygon points="${frontPts}" fill="${front}" stroke="${ink}" stroke-width="1.3" stroke-linejoin="round"/>` + extra(at);
  const [, contactY] = cam(0, 0, zf);     // screen y of the floor directly under the plate
  return { shadow, body, contact: oy + contactY };
}
const solo = (p) => ({ shadow: p.shadow, body: p.body, contact: p.contact });
const group = (...ps) => ({ shadow: ps.map((p) => p.shadow).join(""), body: ps.map((p) => p.body).join(""), contact: Math.max(...ps.map((p) => p.contact)) });
const circle = (cx, cy, r, n = 40) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos(2 * Math.PI * i / n), cy + r * Math.sin(2 * Math.PI * i / n)]);
function bezierPath(segments, n = 14) {
  const out = [];
  for (const [p0, c1, c2, p3] of segments) for (let i = 0; i < n; i++) {
    const t = i / n, mt = 1 - t;
    out.push([0, 1].map((k) => mt ** 3 * p0[k] + 3 * mt * mt * t * c1[k] + 3 * mt * t * t * c2[k] + t ** 3 * p3[k]));
  }
  return out;
}
const onFront = (at, list) => pts(list.map(([u, v]) => at(u, v)));
function streak(at, [u, v], [du, dv], len, color, w = 2.2) {
  const l = Math.hypot(du, dv), d = [du / l, dv / l], P = (s) => at(u + d[0] * s, v + d[1] * s);
  const seg = (s0, s1) => { const [a, b] = [P(s0), P(s1)]; return `<line x1="${f2(a[0])}" y1="${f2(a[1])}" x2="${f2(b[0])}" y2="${f2(b[1])}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`; };
  return seg(0, len) + seg(len + 3, len + 5);
}
function solidBox(o, w, d, z0, h, [top, front, right], ink, y0 = 0) {
  const P = (x, y, z) => { const [X, Y] = cam(x, y, z); return [o[0] + X, o[1] + Y]; };
  const q = (list) => pts(list.map((p) => P(...p)));
  const face = (list, c) => `<polygon points="${q(list)}" fill="${c}" stroke="${ink}" stroke-width="1.2" stroke-linejoin="round"/>`;
  const faces = {
    top: face([[0, y0, z0 + h], [w, y0, z0 + h], [w, y0 + d, z0 + h], [0, y0 + d, z0 + h]], top),
    front: face([[0, y0, z0], [w, y0, z0], [w, y0, z0 + h], [0, y0, z0 + h]], front),
    right: face([[w, y0, z0], [w, y0 + d, z0], [w, y0 + d, z0 + h], [w, y0, z0 + h]], right),
  };
  const corners = [];
  for (const x of [0, w]) for (const y of [y0, y0 + d]) for (const z of [z0, z0 + h]) corners.push([x, y, z]);
  const silhouette = `<polygon points="${pts(hull(corners.map((c) => P(...c))))}" fill="${ink}" stroke="${ink}" stroke-width="2.4" stroke-linejoin="round"/>`;
  return { P, q, faces, corners, silhouette, svg: silhouette + faces.top + faces.front + faces.right };
}

const SYMBOLS = {};
SYMBOLS["o-bolt"] = solo(plate([[3, 25], [-13, -1], [-2.5, -1], [-6, -25], [13, 5], [2.5, 5], [9, 25]],
  { front: "#ffd23f", top: "#ffe88a", side: "#e09f00", ink: "#7a5200", extra: (at) => streak(at, [3.4, 19.5], [-16, -26], 4.5, "#fff6c4", 2) }));
SYMBOLS["o-gem"] = solo(plate([[-21, 8], [-11, 19], [11, 19], [21, 8], [0, -23]],
  { front: "#ff7ab8", top: "#ffb0d4", side: "#c62f78", ink: "#6e1543", extra: (at) =>
    `<polygon points="${onFront(at, [[-11, 19], [11, 19], [5.5, 8], [-5.5, 8]])}" fill="#ffc6df" stroke="#6e1543" stroke-width="1" stroke-linejoin="round"/>
     <polygon points="${onFront(at, [[5.5, 8], [21, 8], [0, -23]])}" fill="#ea4f98" stroke="#6e1543" stroke-width="1" stroke-linejoin="round"/>
     <polyline points="${onFront(at, [[-21, 8], [-5.5, 8], [0, -23]])}" fill="none" stroke="#6e1543" stroke-width="1" stroke-linejoin="round"/>
     <polyline points="${onFront(at, [[-11, 19], [-5.5, 8]])}" fill="none" stroke="#6e1543" stroke-width="1"/>
     ${streak(at, [-15, 9.5], [1, 1.1], 4, "#ffe0ee", 2)}` }));
const flameOut = bezierPath([
  [[3, 27], [9, 19], [17, 12], [17, -3]], [[17, -3], [17, -16], [9, -24], [0, -24]], [[0, -24], [-10, -24], [-17, -16], [-17, -5]],
  [[-17, -5], [-17, 3], [-14, 10], [-10, 15]], [[-10, 15], [-8, 10], [-5, 7], [-2.5, 9]], [[-2.5, 9], [-1, 15], [0, 21], [3, 27]]]);
const flameIn = bezierPath([[[1, 7], [4, 2], [8, -4], [8, -11]], [[8, -11], [8, -17], [4, -20], [0, -20]], [[0, -20], [-4, -20], [-8, -17], [-8, -11]], [[-8, -11], [-8, -5], [-3, 0], [1, 7]]]);
SYMBOLS["o-flame"] = solo(plate(flameOut, { front: "#ff9a2e", top: "#ffc078", side: "#d96a00", ink: "#7a3500", extra: (at) =>
  `<polygon points="${onFront(at, flameIn)}" fill="#ffd44d" stroke="#7a3500" stroke-width="1" stroke-linejoin="round"/>${streak(at, [-13.5, -3], [0, 1], 4, "#ffd9ad", 2)}` }));
const heartOut = bezierPath([[[0, -22], [-6, -16], [-22, -6], [-22, 6]], [[-22, 6], [-22, 16], [-12, 21], [-6, 19]], [[-6, 19], [-3, 18], [-1, 15], [0, 13]], [[0, 13], [1, 15], [3, 18], [6, 19]], [[6, 19], [12, 21], [22, 16], [22, 6]], [[22, 6], [22, -6], [6, -16], [0, -22]]]);
SYMBOLS["o-heart"] = solo(plate(heartOut, { front: "#ff5a5f", top: "#ff9497", side: "#c42d33", ink: "#6b1216", extra: (at) => streak(at, [-17, 9], [.6, 1], 4, "#ffc7c9") }));
const MEDALS = { bronze: ["#e39a5b", "#f2bd8c", "#a95f22", "#5c2f0c", "#f9d5b3"], silver: ["#dfe6ef", "#f6f9fc", "#8f9db1", "#3f4a5c", "#ffffff"], gold: ["#ffcc2e", "#ffe17a", "#d18f00", "#6e4b00", "#fff1a8"] };
for (const [tier, [front, top, side, ink, lit]] of Object.entries(MEDALS)) {
  const floor = -27 * S - FLOAT_LIFT;
  const rib = { top: "#8789ff", side: "#3a3ab8", ink: "#1d1d66", depth: 2.6, floor };
  const left = plate([[-13, -4], [-4, -4], [-9, -27], [-12, -22], [-17, -24]], { ...rib, front: "#5d5ff0" });
  const right = plate([[4, -4], [13, -4], [17, -24], [12, -22], [9, -27]], { ...rib, front: "#4a4cd9" });
  const coin = plate(circle(0, 7, 17, 48), { front, top, side, ink, depth: 5, floor, extra: (at) =>
    `<polygon points="${onFront(at, circle(0, 7, 12.5))}" fill="none" stroke="${lit}" stroke-width="1.4"/>
     <polygon points="${onFront(at, Array.from({ length: 10 }, (_, i) => { const r = i % 2 ? 4 : 9, t = Math.PI / 2 + i * Math.PI / 5; return [r * Math.cos(t), 7 + r * Math.sin(t)]; }))}" fill="${lit}" stroke="${ink}" stroke-width="1" stroke-linejoin="round"/>
     ${streak(at, [-14.5, 10], [.5, 1], 2.5, lit, 1.8)}` });
  SYMBOLS[`o-medal-${tier}`] = group(left, right, coin);
}
const handle = (s) => { const c = [s * 14, 12], o = [], i = [];
  for (let k = 0; k <= 12; k++) { const t = -Math.PI / 2 + k * Math.PI / 12; o.push([c[0] + s * 8 * Math.cos(t), c[1] + 7.5 * Math.sin(t)]); i.push([c[0] + s * 4 * Math.cos(t), c[1] + 3.6 * Math.sin(t)]); }
  return [...o, ...i.reverse()]; };
const gold = { front: "#ffcc2e", top: "#ffe17a", side: "#d18f00", ink: "#6e4b00", floor: -20 * S - FLOAT_LIFT };
SYMBOLS["o-trophy"] = group(plate(handle(-1), { ...gold, depth: 4.2 }), plate(handle(1), { ...gold, depth: 4.2 }),
  plate([[-14, 22], [14, 22], [14, 12], [11, 2], [4, -4], [4, -12], [11, -12], [11, -20], [-11, -20], [-11, -12], [-4, -12], [-4, -4], [-11, 2], [-14, 12]],
    { ...gold, extra: (at) => `<polygon points="${onFront(at, [[-11, -14], [11, -14], [11, -20], [-11, -20]])}" fill="#a86a12" stroke="#6e4b00" stroke-width="1"/>
      <polygon points="${onFront(at, [[-4, -15.5], [4, -15.5], [4, -18.5], [-4, -18.5]])}" fill="#ffe17a" stroke="#6e4b00" stroke-width=".9"/>${streak(at, [-10, 18], [1, 0], 4, "#fff4bf")}` }));
const flaskOut = [[-4.5, 27], [4.5, 27], [4.5, 14], ...bezierPath([[[4.5, 14], [14, 10], [18, 2], [18, -6]], [[18, -6], [18, -18], [10, -24], [0, -24]], [[0, -24], [-10, -24], [-18, -18], [-18, -6]], [[-18, -6], [-18, 2], [-14, 10], [-4.5, 14]]], 10)];
SYMBOLS["o-flask"] = solo(plate(flaskOut, { front: "#efe2ff", top: "#ffffff", side: "#b79be0", ink: "#4a2a7a", extra: (at) =>
  `<polygon points="${onFront(at, [[-17, -4], [17, -4], ...bezierPath([[[17, -4], [16, -16], [9, -23], [0, -23]], [[0, -23], [-9, -23], [-16, -16], [-17, -4]]], 10)])}" fill="#b45cf6" stroke="#4a2a7a" stroke-width="1" stroke-linejoin="round"/>
   <polygon points="${onFront(at, [[-7, 31], [7, 31], [7, 26], [-7, 26]])}" fill="#c8945a" stroke="#4a2a7a" stroke-width="1"/>
   <polygon points="${onFront(at, circle(6, -13, 2.4, 14))}" fill="#d9a4ff"/><polygon points="${onFront(at, circle(-4, -17, 1.6, 12))}" fill="#d9a4ff"/>
   ${streak(at, [-13, 8], [.55, 1], 4, "#ffffff")}` }));
const rr = (w, h, r) => { const o = []; const corner = (cx, cy, a0) => { for (let i = 0; i <= 6; i++) { const t = a0 + i * Math.PI / 12; o.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } };
  corner(w / 2 - r, h / 2 - r, 0); corner(-w / 2 + r, h / 2 - r, Math.PI / 2); corner(-w / 2 + r, -h / 2 + r, Math.PI); corner(w / 2 - r, -h / 2 + r, 1.5 * Math.PI); return o; };


// Chest, open chest and ice stand on the floor (z = 0), so their shadows touch their base.
{
  const o = [0, 0], W = 30, D = 18, H = 15, L = 9, ink = "#5c2f0c";
  const wood = ["#e9a352", "#d4873a", "#9a5718"], lidWood = ["#f6bf78", "#e3954a", "#a96222"];
  const body = solidBox(o, W, D, 0, H, wood, ink), lid = solidBox(o, W, D, H, L, lidWood, ink);
  const onBody = (list, col, sw = 1) => `<polygon points="${body.q(list)}" fill="${col}" stroke="${ink}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  const band = (z0, z1, x0, x1, col) => onBody([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], col);
  const bandR = (z0, z1, col) => onBody([[W, 0, z0], [W, D, z0], [W, D, z1], [W, 0, z1]], col);
  const bandT = (x0, x1, col) => onBody([[x0, 0, H + L], [x1, 0, H + L], [x1, D, H + L], [x0, D, H + L]], col);
  const silo = `<polygon points="${pts(hull([...body.corners, ...lid.corners].map((c) => body.P(...c))))}" fill="${ink}" stroke="${ink}" stroke-width="2.4" stroke-linejoin="round"/>`;
  const contact = body.P(W, 0, 0)[1];
  SYMBOLS["o-chest"] = { contact, shadow: castBox(o, [...body.corners, ...lid.corners]), body: silo
    + body.faces.front + body.faces.right + lid.faces.top + lid.faces.front + lid.faces.right
    + band(H - 1.6, H + 1.6, 0, W, "#ffd23f") + bandR(H - 1.6, H + 1.6, "#d9a800") + bandT(W / 2 - 2.5, W / 2 + 2.5, "#ffe27a")
    + band(H - 1.6, H + L, W / 2 - 2.5, W / 2 + 2.5, "#ffd23f") + band(H - 7.5, H + 2.5, W / 2 - 4, W / 2 + 4, "#ffd23f") + band(H - 5, H - 2, W / 2 - 1, W / 2 + 1, ink)
    + streak((u, v) => body.P(u, 0, v), [3, H + L - 3], [1, 0], 5, "#ffe0b8") };

  const lidO = solidBox(o, W, L, H, D, ["#a96222", "#c4772f", "#8a4c17"], ink, D);
  const rim = 2.2, IN = "#4a2408", FLOORZ = 4;
  const P = body.P, q = body.q;
  const innerFace = (list) => `<polygon points="${q(list)}" fill="${IN}" stroke="${ink}" stroke-width=".9" stroke-linejoin="round"/>`;
  const interior = innerFace([[rim, rim, H], [W - rim, rim, H], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, D - rim, FLOORZ], [W - rim, D - rim, FLOORZ], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, rim, FLOORZ], [rim, D - rim, FLOORZ], [rim, D - rim, H], [rim, rim, H]]);
  const disc = (x, y, z, fill) => { const top = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z)), bot = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z - 1.3));
    return `<polygon points="${pts(hull([...top, ...bot]))}" fill="#c99400" stroke="#6e4b00" stroke-width=".8" stroke-linejoin="round"/><polygon points="${pts(top)}" fill="${fill}" stroke="#6e4b00" stroke-width=".8"/>`; };
  const stack = (x, y, z0, k) => Array.from({ length: k }, (_, i) => disc(x, y, z0 + 1.3 * (i + 1), i === k - 1 ? "#ffe27a" : "#ffd23f")).join("");
  const coins = [disc(8, 12, H - 1, "#ffd23f"), disc(23, 13, H - 1.2, "#ffd23f"), stack(21.5, 10, H - 2.5, 5), disc(14, 9, H - .6, "#ffe27a"), stack(9, 6.5, H - 3.5, 6), disc(24, 5.5, H - .8, "#ffd23f"), disc(16, 4.8, H - .5, "#ffe27a")].join("");
  const lip = onBody([[0, 0, H], [W, 0, H], [W, rim, H], [0, rim, H]], wood[0], 1.2) + onBody([[W - rim, rim, H], [W, rim, H], [W, D - rim, H], [W - rim, D - rim, H]], wood[0], 1.2)
    + onBody([[0, rim, H], [rim, rim, H], [rim, D - rim, H], [0, D - rim, H]], wood[0], 1.2) + onBody([[0, D - rim, H], [W, D - rim, H], [W, D, H], [0, D, H]], wood[0], 1.2);
  SYMBOLS["o-chest-open"] = { contact, shadow: castBox(o, lidO.corners) + castBox(o, body.corners), body: lidO.silhouette + body.silhouette
    + lidO.faces.top + lidO.faces.front + lidO.faces.right
    + `<polygon points="${q([[W / 2 - 2.5, D, H + 3], [W / 2 + 2.5, D, H + 3], [W / 2 + 2.5, D, H + D], [W / 2 - 2.5, D, H + D]])}" fill="#d9a800" stroke="${ink}" stroke-width="1"/>`
    + interior + coins + lip + body.faces.front + body.faces.right
    + band(H - 3.2, H, 0, W, "#ffd23f") + bandR(H - 3.2, H, "#d9a800") + band(H - 8, H - 1.5, W / 2 - 3.5, W / 2 + 3.5, "#ffd23f") + band(H - 6, H - 3.5, W / 2 - 1, W / 2 + 1, ink)
    + streak((u, v) => P(u, 0, v), [3, H - 6], [1, 0], 5, "#ffe0b8") };

  const Si = 22, iceInk = "#14567d";
  const cube = solidBox(o, Si, Si, 0, Si, ["#e3f7ff", "#8fdcff", "#3faee6"], iceInk);
  const onF = (list) => pts(list.map(([x, z]) => cube.P(x, 0, z)));
  const c = [Si / 2 + .5, Si / 2 - 1];
  const ray = (t, r) => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  const flake = Array.from({ length: 6 }, (_, k) => `<polyline points="${onF([c, ray(k * Math.PI / 3 + Math.PI / 2, 6.5)])}" fill="none" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>`).join("")
    + [0, 2, 4].map((k) => { const t = k * Math.PI / 3 + Math.PI / 2, m = ray(t, 4);
      return [1, -1].map((s) => `<polyline points="${onF([m, [m[0] + 2.2 * Math.cos(t + s * .8), m[1] + 2.2 * Math.sin(t + s * .8)]])}" fill="none" stroke="#ffffff" stroke-width=".9" stroke-linecap="round"/>`).join(""); }).join("");
  const crack = `<polyline points="${pts([[Si, 5, 4], [Si, 10, 9], [Si, 8, 15]].map((p) => cube.P(...p)))}" fill="none" stroke="#a8e2ff" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"/>`;
  SYMBOLS["o-ice"] = { contact: cube.P(Si, 0, 0)[1], shadow: castBox(o, cube.corners), body: cube.svg + flake + crack + streak((u, v) => cube.P(u, 0, v), [2.5, Si - 3], [1, 0], 4.5, "#ffffff") };
}


// Locked medals: the same medal in a desaturated stone metal with a slate ribbon (fixed colours, not the palette).
const RIBBONS = { stone: { top: "#a3a9b3", side: "#5b616b", ink: "#2c3038", front: "#7c838e", back: "#6e7580" } };
MEDALS.stone = ["#9aa1ab", "#bcc2ca", "#6b727c", "#3b4048", "#d6dadf"];
for (const [tier, [front, top, side, ink, lit]] of Object.entries(MEDALS)) {
  const floor = -27 * S - FLOAT_LIFT;
  const r = RIBBONS[tier] || { top: "#8789ff", side: "#3a3ab8", ink: "#1d1d66", front: "#5d5ff0", back: "#4a4cd9" };
  const rib = { top: r.top, side: r.side, ink: r.ink, depth: 2.6, floor };
  const left = plate([[-13, -4], [-4, -4], [-9, -27], [-12, -22], [-17, -24]], { ...rib, front: r.front });
  const right = plate([[4, -4], [13, -4], [17, -24], [12, -22], [9, -27]], { ...rib, front: r.back });
  const coin = plate(circle(0, 7, 17, 48), { front, top, side, ink, depth: 5, floor, extra: (at) =>
    `<polygon points="${onFront(at, circle(0, 7, 12.5))}" fill="none" stroke="${lit}" stroke-width="1.4"/>${streak(at, [-14.5, 10], [.5, 1], 2.5, lit, 1.8)}` });
  SYMBOLS[`o-medal-blank-${tier}`] = group(left, right, coin);
}
// Chest rig for the lesson chest animation: the proposal's chest, split into layers that share one frame, so the
// base never moves and only the lid swings. Same geometry, camera and colours as o-chest / o-chest-open above.
const RIG = {};
{
  const o = [0, 0], W = 30, D = 18, H = 15, L = 9, ink = "#5c2f0c";
  const wood = ["#e9a352", "#d4873a", "#9a5718"], lidWood = ["#f6bf78", "#e3954a", "#a96222"];
  const body = solidBox(o, W, D, 0, H, wood, ink), lid = solidBox(o, W, D, H, L, lidWood, ink);
  const lidO = solidBox(o, W, L, H, D, ["#a96222", "#c4772f", "#8a4c17"], ink, D);
  const P = body.P, q = body.q;
  const onBody = (list, col, sw = 1) => `<polygon points="${q(list)}" fill="${col}" stroke="${ink}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  const band = (z0, z1, x0, x1, col) => onBody([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], col);
  const bandR = (z0, z1, col) => onBody([[W, 0, z0], [W, D, z0], [W, D, z1], [W, 0, z1]], col);
  const bandT = (x0, x1, col) => onBody([[x0, 0, H + L], [x1, 0, H + L], [x1, D, H + L], [x0, D, H + L]], col);
  const rim = 2.2, IN = "#4a2408", FLOORZ = 4;
  const innerFace = (list) => `<polygon points="${q(list)}" fill="${IN}" stroke="${ink}" stroke-width=".9" stroke-linejoin="round"/>`;
  const interior = innerFace([[rim, rim, H], [W - rim, rim, H], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, D - rim, FLOORZ], [W - rim, D - rim, FLOORZ], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, rim, FLOORZ], [rim, D - rim, FLOORZ], [rim, D - rim, H], [rim, rim, H]]);
  const disc = (x, y, z, fill) => { const top = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z)), bot = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z - 1.3));
    return `<polygon points="${pts(hull([...top, ...bot]))}" fill="#c99400" stroke="#6e4b00" stroke-width=".8" stroke-linejoin="round"/><polygon points="${pts(top)}" fill="${fill}" stroke="#6e4b00" stroke-width=".8"/>`; };
  const stack = (x, y, z0, k) => Array.from({ length: k }, (_, i) => disc(x, y, z0 + 1.3 * (i + 1), i === k - 1 ? "#ffe27a" : "#ffd23f")).join("");
  const coins = [disc(8, 12, H - 1, "#ffd23f"), disc(23, 13, H - 1.2, "#ffd23f"), stack(21.5, 10, H - 2.5, 5), disc(14, 9, H - .6, "#ffe27a"), stack(9, 6.5, H - 3.5, 6), disc(24, 5.5, H - .8, "#ffd23f"), disc(16, 4.8, H - .5, "#ffe27a")].join("");
  const lip = onBody([[0, 0, H], [W, 0, H], [W, rim, H], [0, rim, H]], wood[0], 1.2) + onBody([[W - rim, rim, H], [W, rim, H], [W, D - rim, H], [W - rim, D - rim, H]], wood[0], 1.2)
    + onBody([[0, rim, H], [rim, rim, H], [rim, D - rim, H], [0, D - rim, H]], wood[0], 1.2) + onBody([[0, D - rim, H], [W, D - rim, H], [W, D, H], [0, D, H]], wood[0], 1.2);
  // Base: the open chest without its lid, banded like the closed chest so the two states read as one object.
  RIG.base = body.silhouette + interior + coins + lip + body.faces.front + body.faces.right
    + band(H - 3.2, H, 0, W, "#ffd23f") + bandR(H - 3.2, H, "#d9a800") + band(H - 8, H - 1.5, W / 2 - 3.5, W / 2 + 3.5, "#ffd23f") + band(H - 6, H - 3.5, W / 2 - 1, W / 2 + 1, ink)
    + streak((u, v) => P(u, 0, v), [3, H - 6], [1, 0], 5, "#ffe0b8");
  // Closed lid: sits on the base and covers the opening completely (its hull contains the base's top face).
  RIG.lid = lid.silhouette + lid.faces.top + lid.faces.front + lid.faces.right
    + band(H, H + 1.6, 0, W, "#ffd23f") + bandR(H, H + 1.6, "#d9a800") + bandT(W / 2 - 2.5, W / 2 + 2.5, "#ffe27a")
    + band(H, H + L, W / 2 - 2.5, W / 2 + 2.5, "#ffd23f") + band(H, H + 2.5, W / 2 - 4, W / 2 + 4, "#ffd23f")
    + streak((u, v) => P(u, 0, v), [3, H + L - 3], [1, 0], 5, "#ffe0b8");
  // Open lid: stands behind the base on the same back hinge.
  RIG.openLid = lidO.silhouette + lidO.faces.top + lidO.faces.front + lidO.faces.right
    + `<polygon points="${q([[W / 2 - 2.5, D, H + 3], [W / 2 + 2.5, D, H + 3], [W / 2 + 2.5, D, H + D], [W / 2 - 2.5, D, H + D]])}" fill="#d9a800" stroke="${ink}" stroke-width="1"/>`;
  RIG.shadowClosed = castBox(o, [...body.corners, ...lid.corners]);
  RIG.shadowOpen = castBox(o, lidO.corners) + castBox(o, body.corners);
  const [hx0, hy0] = P(0, D, H), [hx1, hy1] = P(W, D, H);
  RIG.hinge = [(hx0 + hx1) / 2, (hy0 + hy1) / 2];
  RIG.mouth = P(W / 2, D / 2, H);
}

// Static interface objects share the same projected depth, lighting and face reflections as the wallet.
const SMALL_OBJECTS = {};
{
  const slab = (points, colors, depth, extra) => plate(points, {
    front: colors[0], top: colors[1], side: colors[2], ink: colors[3], depth, extra,
  });
  const roundRect = (x, y, w, h, c) => [
    [x+c,y],[x+w-c,y],[x+w,y+c],[x+w,y+h-c],[x+w-c,y+h],[x+c,y+h],[x,y+h-c],[x,y+c],
  ];
  const stripe = (at, path, fill) => `<polygon points="${onFront(at, path)}" fill="${fill}"/>`;
  const paper = ["#d6eaff","#f2f8ff","#7da4c7","#344e78"];
  const blue = ["#4d8aca","#a5daff","#245490","#233d68"];
  const violet = ["#a286eb","#dfceff","#5e41aa","#413171"];
  const lilac = ["#c4adf8","#e8ddff","#8056c3","#4e3c85"];
  const silver = ["#9bb3cb","#edf6ff","#536685","#354760"];
  const gold = ["#ffc852","#fff0a1","#b57a24","#754a12"];
  const jade = ["#64bfb6","#b1f7e0","#2d7778","#255361"];
  const diePips = [[-8,-8],[8,-8],[0,0],[-8,8],[8,8]];
  SMALL_OBJECTS["unit-die"] = slab(roundRect(-18,-18,36,36,7),
    ["#ffc531","#ffd766","#e89a18","#4a2c05"], 10, at =>
      diePips.map(([x,y]) => stripe(at,circle(x,y,3,24),"#5c3708")).join("") +
      streak(at,[-13,13],[1,0],8,"#fff3a6",2));
  const tileColors = ["#79bcff","#84db9f","#baa4fd"];
  SMALL_OBJECTS["unit-board"] = slab(roundRect(-18,-15,36,30,5),
    ["#18b7ad","#5ad4ca","#0c8d88","#073f3f"], 8, at =>
      [-11,-3,5].map((y,row) => [-15,1].map((x,col) =>
        stripe(at,roundRect(x,y,14,7,1.8),"#073f3f") +
        stripe(at,roundRect(x+.8,y+.8,12.4,5.4,1.2),tileColors[(row+col)%3])
      ).join("")).join("") + streak(at,[-13,13],[1,0],8,"#d4fff7",1.3));
  const chartBar = (x, h, color) => slab(roundRect(x,-18,10,h,1), color, 8);
  SMALL_OBJECTS["unit-bars"] = group(
    chartBar(-17,16,["#4cc3ff","#9be4ff","#2a9be8","#083d66"]),
    chartBar(-5,24,["#65d2ff","#a9e9ff","#35a7ef","#083d66"]),
    chartBar(7,36,["#7adcff","#b9efff","#41b4f5","#083d66"]));
  SMALL_OBJECTS.book = group(
    slab(roundRect(-15,-18,30,34,2), paper, 7),
    slab(roundRect(-16,-14,31,34,2), blue, 4, at =>
      stripe(at, [[-12,-13],[-8,-13],[-8,18],[-12,18]], "#285b9b") +
      streak(at, [-4,12],[1,0],8,"#d6eeff",1.65) +
      streak(at, [-4,6],[1,0],5,"#90bdf0",1.1)));
  SMALL_OBJECTS.cards = group(
    slab(roundRect(-5,-11,25,30,4), violet, 5),
    slab(roundRect(-18,-18,25,30,4), lilac, 5, at =>
      streak(at, [-13,5],[1,0],7,"#fbf2ff",1.6) +
      streak(at, [-13,-1],[1,0],5,"#6c52a8",1.2)));
  // Recall intro: three flash cards fanned on the shared camera, the front one face up with a question mark.
  // Back cards sit further back in depth (a screen offset along the camera's y axis), so painting back to front
  // keeps every wall behind the card in front of it. Presentation size, so the floor cast is part of the body.
  const turn = (list, deg, [cu, cv]) => {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return list.map(([u, v]) => [cu + u*c - v*s, cv + u*s + v*c]);
  };
  const behind = (k) => [k * Math.sin(25 * Math.PI / 180), -k * Math.cos(25 * Math.PI / 180) * Math.sin(36 * Math.PI / 180)];
  const flash = roundRect(-12,-16,24,32,3.5);
  const fanCard = (deg, centre, k, colors, extra) => plate(turn(flash, deg, centre), {
    front: colors[0], top: colors[1], side: colors[2], ink: colors[3], depth: 3.2, origin: behind(k), extra,
  });
  const ask = [...Array.from({length:9}, (_,i) => {
    const a=(160 - i*27)*Math.PI/180;
    return [4.6*Math.cos(a), 6.5 + 4.6*Math.sin(a)];
  }), [0,-.8], [0,-2.6]];
  const fan = group(
    fanCard(24, [-13,1], 12, violet),
    fanCard(8, [-3,1.5], 6, lilac, at => streak(at, turn([[-8,10]], 8, [-3,1.5])[0], [.3,1], 5, "#fbf2ff", 1.5)),
    fanCard(-10, [8,-1], 0, paper, at => {
      const face = (list) => turn(list, -10, [8,-1]);
      return `<polyline points="${onFront(at, face(ask))}" fill="none" stroke="#5e41aa" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/>`
        + `<polygon points="${onFront(at, face(circle(0,-7.4,1.9,14)))}" fill="#5e41aa" stroke="#5e41aa" stroke-width=".6"/>`
        + streak(at, face([[-8,-8]])[0], [.17,1], 6, "#ffffff", 1.6);
    }));
  SMALL_OBJECTS["recall-cards"] = { body: fan.shadow.replace(/var\(--shadow,#[0-9a-f]{6}\)/g, "var(--object-shadow,#0a0c13)") + fan.body };
  const person = (x, z, colors) => group(
    slab(roundRect(x-10,z-15,20,12,4), colors, 5),
    slab(circle(x,z+4,7.5,24), colors, 5, at => streak(at,[x-4,z+8],[1,.3],3,"#d8ecff",1.15)));
  SMALL_OBJECTS.users = group(person(10,6,violet),person(-9,0,blue));
  const tooth = Array.from({length:24}, (_,i) => {
    const a=i*Math.PI/12, q=i%4===0 || i%4===3 ? 12.5 : 17.5;
    return [q*Math.cos(a),q*Math.sin(a)];
  });
  SMALL_OBJECTS.gear = slab(tooth,silver,6,at =>
    stripe(at,circle(0,0,7.25,28),"#3d506a") + stripe(at,circle(0,-.6,5,24),"#263750") +
    streak(at,[-5,10],[1,.15],4,"#ffffff",1.6));
  SMALL_OBJECTS.clock = slab(circle(0,0,17.5,38),silver,5,at =>
    stripe(at,circle(0,0,12.7,34),"#d7ebfb") +
    stripe(at,[[-1,8],[1,8],[1,1],[7,-4],[5.5,-5.5],[-1,0]],"#345675") +
    streak(at,[-10,11],[1,.5],4,"#ffffff",1.5));
  SMALL_OBJECTS.sliders = slab(roundRect(-19,-14,38,28,4), jade, 6, at =>
    [-10,0,10].map((x,i) => {
      const center=[5,-4,2][i];
      return stripe(at,roundRect(x-1.5,-10,3,20,.9),"#28646f") +
        stripe(at,roundRect(x-4,center-2,8,4,1),"#c3faec");
    }).join(""));
  const star = Array.from({length:10}, (_,i) => {
    const a=Math.PI/2+i*Math.PI/5, q=i%2 ? 8.3 : 19;
    return [q*Math.cos(a),q*Math.sin(a)];
  });
  SMALL_OBJECTS.star = slab(star,gold,5,at =>
    stripe(at,[[0,19],[-5,6],[0,0]],"#fff0ab") + stripe(at,[[0,0],[11,-15],[4,-7]],"#eaa638"));
  SMALL_OBJECTS.target = slab(circle(0,0,17,36),jade,5,at =>
    stripe(at,circle(0,0,12.5,32),"#2f7978") + stripe(at,circle(0,0,8.1,28),"#a1e6d2") +
    stripe(at,circle(0,0,3.6,22),"#3f7e7c") + streak(at,[-11,10],[1,.7],4,"#ddffef",1.5));
  SMALL_OBJECTS.code = slab(roundRect(-19,-14,38,28,4),blue,6,at =>
    stripe(at,[[-4,6],[-7,7],[-15,0],[-7,-7],[-4,-6],[-11,0]],"#e5f7ff") +
    stripe(at,[[4,6],[7,7],[15,0],[7,-7],[4,-6],[11,0]],"#e5f7ff"));
  SMALL_OBJECTS.hint = group(slab(roundRect(-5,-18,10,10,2),silver,5),
    slab(circle(0,2,12,30),gold,5,at => streak(at,[-7,8],[.7,1],4,"#fffbe3",1.8)));
  const bottles = [
    ["bronze", [[-5,14],[5,14],[5,7],[12,2],[14,-6],[11,-14],[4,-18],[-4,-18],[-11,-14],[-14,-6],[-12,2],[-5,7]], ["#d38d62","#ffdbc4","#92523a","#613722"]],
    ["silver", [[-5,14],[5,14],[5,7],[16,-12],[15,-17],[-15,-17],[-16,-12],[-5,7]], silver],
    ["gold", [[-5,14],[5,14],[5,7],[17,1],[16,-9],[8,-17],[-8,-17],[-16,-9],[-17,1],[-5,7]], gold],
  ];
  const glass = ["#d7b5f7","#f4e3ff","#8855be","#4d296c"];
  for (const [tier, silhouette, stopper] of bottles) {
    const flask = group(slab(silhouette, glass, 7, at =>
      stripe(at,[[-8,-4],[0,-7],[9,-4],[10,-10],[5,-14],[-5,-14],[-9,-10]],"#9b52df") +
      streak(at,[-7,-3],[.3,1],4,"#fff0ff",1.8) +
      stripe(at,circle(4,-9,1.1,12),"#f7dcff")),
      slab(roundRect(-6,13,12,5,1),stopper,5));
    // Bronze uses the same frame, with a smaller physical bottle centered inside.
    SMALL_OBJECTS["flask-"+tier] = tier === "bronze"
      ? { ...flask, body: '<g transform="translate(0 1.5) scale(.79)">' + flask.body + '</g>' }
      : flask;
  }
}
return { SYMBOLS, RIG, SMALL_OBJECTS, medalFace: { x: cam(0, 0, 7 * S)[0], y: cam(0, 0, 7 * S)[1], r: 12.5 * S } };
  })();
  const CHEST_RIG = {"box":[-5,-43.08,58.71,58.71],"parts":["shadow-closed","shadow-open","open-lid","base","lid"],"hinge":[0.45,0.43],"mouth":[0.38,0.51]};
  const RIG_SVG = { "shadow-closed": RIG.shadowClosed, "shadow-open": RIG.shadowOpen, "open-lid": RIG.openLid, base: RIG.base, lid: RIG.lid };
  const rigSprite = CHEST_RIG.parts.map((part) => `<symbol id="go-chest-rig-${part}" viewBox="${CHEST_RIG.box.join(" ")}">${RIG_SVG[part].replace(/var\(--shadow,#[0-9a-f]{6}\)/g, "var(--object-shadow,#0a0c13)")}</symbol>`).join("").replace(/\s*\n\s*/g, "");
  const sprite = KEEP.map((name) => {
    const s = SYMBOLS["o-" + name], shadow = s.shadow.replace(/var\(--shadow,#[0-9a-f]{6}\)/g, "var(--object-shadow,#0a0c13)");
    return `<symbol id="go-${name}" viewBox="${BOXES[name].full.join(" ")}">${shadow}${s.body}</symbol><symbol id="go-${name}-b" viewBox="${BOXES[name].body.join(" ")}">${s.body}</symbol>`;
  }).join("").replace(/\s*\n\s*/g, "");

  const objectBounds = function bounds(svg, pad) {
  const xs = [], ys = [];
  for (const m of svg.matchAll(/points="([^"]+)"/g)) for (const pair of m[1].trim().split(/\s+/)) { const [x, y] = pair.split(",").map(Number); xs.push(x); ys.push(y); }
  for (const m of svg.matchAll(/\b([xy])([12])="(-?[\d.]+)"/g)) (m[1] === "x" ? xs : ys).push(Number(m[3]));
  return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, r: Math.max(...xs) + pad, b: Math.max(...ys) + pad };
};
  const squareView = (body) => {
    const box = objectBounds(body, 1.7);
    const side = Math.max(2 * Math.max(Math.abs(box.x), Math.abs(box.r)), box.b - box.y);
    return [-side / 2, (box.y + box.b - side) / 2, side, side].map((n) => n.toFixed(2)).join(" ");
  };

  const smallSprite = Object.entries(SMALL_OBJECTS).map(([id, object]) =>
    `<symbol id="go-${id}-b" viewBox="${squareView(object.body)}">${object.body}</symbol>`).join("");

  return Object.freeze({ ids: KEEP, boxes: BOXES, chestRig: CHEST_RIG, medalFace: {"x":0,"y":-4.81,"r":10.63}, sprite: sprite + rigSprite + smallSprite });
})();
// END GENERATED GAME OBJECTS

// Game objects (gems, XP bolts, chests, medals, freezes, flasks, trophies) as one SVG sprite. Object colours are fixed;
// only the floor shadow (--object-shadow) follows the palette. app.js draws them with gameObject(name, size).
(() => {
  const objects = window.DL_GAME_OBJECTS;
  // Headless test harnesses supply only part of `document`; the sprite is a browser-only extra.
  if (!objects || typeof document.getElementById !== "function" || typeof document.body?.insertAdjacentHTML !== "function") return;
  if (document.getElementById("dl-game-objects")) return;
  document.body.insertAdjacentHTML("afterbegin", `<svg id="dl-game-objects" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>${objects.sprite}</defs></svg>`);
})();

(() => {
  "use strict";

  const fill = 'fill="var(--art-fill, var(--accent-tint))"';
  const paper = 'fill="var(--surface)"';
  const svg = (viewBox, art, attributes = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" aria-hidden="true" focusable="false" ${attributes} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${art}</svg>`;
  const dots = (x, y) => `<g class="art-halftone" stroke-dasharray="0 7" opacity=".34">${[2.6, 2, 1.4, .9].map((width, row) => `<path d="M${x + (row % 2) * 3.5} ${y + row * 7}h42" stroke-width="${width}"/>`).join("")}</g>`;
  // Four-point sparkle; `delay` staggers its twinkle so a cluster never pulses in unison.
  const spark = (x, y, r, delay) => `<path class="art-spark" style="--d:${delay}s" d="M${x} ${y - r}q${r * .18} ${r * .82} ${r} ${r}q-${r * .82} ${r * .18}-${r} ${r}q-${r * .18}-${r * .82}-${r}-${r}q${r * .82}-${r * .18} ${r}-${r}z"/>`;
  const die = `<rect width="34" height="34" rx="7" ${paper}/><path d="M9 9h.1m16 0h.1m-8 8h.1m-8 8h.1m16 0h.1" stroke-width="3.5"/>`;
  const pawn = `<path d="M-10 0h20l-2-4c-3-2-4-4-4-7a6 6 0 1 0-8 0c0 3-1 5-4 7z" ${paper}/>`;
  const house = `<path d="M-14 1v-16l14-10 14 10V1z" ${fill}/><path d="M-17-13 0-26l17 13M-4 1v-10h8V1"/>`;
  const hotel = `<rect x="-13" y="-24" width="26" height="25" rx="2" ${fill}/><path d="M-7-17h2m10 0h2m-14 6h2m10 0h2M-3 1v-6h6v6"/>`;
  const lock = `<path d="M-14-13 0-18l14 5v11Q13 8 0 14-13 8-14-2z" ${paper}/><rect x="-5" y="-4" width="10" height="8" rx="2" ${fill}/><path d="M-3-4v-3a3 3 0 0 1 6 0v3"/>`;
  const ramp = `<path d="M0 0v70h176"/><path d="M66 8h60v62H66z" ${fill} stroke="none"/><path d="M66 4v66m60-66v66" stroke-dasharray="2 5"/><path d="M14 60 112 20h51" stroke-width="3"/><path d="m112 20 49-20" stroke-dasharray="3 5"/>`;
  // Unit banner scenes (HYBRID): live's chunky glossy 3D game objects, at live's scale and depth,
  // arranged as one small story per unit. No unit repeats another's composition, and no line art
  // carries a scene: every main element is a projected object. app.js overlays Kubo inside each
  // scene (see kuboAnchors): his shape, colour, mood and position vary per banner, and both the
  // props and Kubo stay clear of the progress pill's bottom-right corner (x >= 150, y >= 80 here).
  const bannerScenes = {
    // RL Fundamentals: the loop board lies ahead, the world die has already been rolled, and the
    // reward bolt waits around the arc while Kubo sprints the loop's upper edge.
    M0: [
      ["unit-board", 2, 34, 96],
      ["unit-die", 130, 58, 42],
      ["bolt", 178, 30, 26],
    ],
    // Value Functions & Bellman: Kubo stacks the value bars into a staircase and climbs toward
    // the target - the best value - waiting at the top of the room.
    M1: [
      ["unit-bars", 4, 62, 48],
      ["unit-bars", 48, 46, 62],
      ["unit-bars", 92, 28, 78],
      ["target", 172, 30, 36],
    ],
    // Classical RL: the open book fills the desk, the study clock hangs over the session, and
    // Kubo leans over the pages.
    M6: [
      ["book", 0, 52, 88],
      ["clock", 146, 24, 50],
    ],
    // Policy Gradients & Masking: Kubo shoulders the big slider uphill toward the summit bolt,
    // the direction the policy is pushed in.
    M2: [
      ["sliders", 14, 44, 94],
      ["bolt", 148, 22, 42],
    ],
    // Actor-Critic & GAE: Kubo directs his two actors across the room toward the target they
    // are graded on.
    M3: [
      ["users", 0, 54, 66],
      ["target", 148, 30, 58],
    ],
    // PPO Deep Dive: the value bars pile up behind while Kubo works the clipping sliders, the
    // bolt above showing the pushed direction.
    M4: [
      ["unit-bars", 0, 26, 86],
      ["sliders", 116, 54, 70],
      ["bolt", 168, 14, 28],
    ],
    // Rewards & Evaluation: Kubo lifts the trophy overhead while the star waits above it, the
    // reward for a measured job.
    M5: [
      ["trophy", 44, 48, 90],
      ["star", 164, 12, 42],
    ],
    // Deep RL Evolution: the old code book rests open at the back while the new bolt sparks
    // ahead, and Kubo stirs the change between them.
    M7: [
      ["code", 0, 58, 78],
      ["bolt", 146, 32, 48],
    ],
    // Scaling Monopoly & Self-Play: one board between two squads, the die mid-pass above it and
    // the users on the far side, with Kubo refereeing.
    M8: [
      ["unit-board", 2, 56, 96],
      ["unit-die", 116, 62, 34],
      ["users", 146, 24, 58],
    ],
  };

  // Where the banner's Kubo stands for each scene: left and bottom edges as a percentage of the
  // art box, plus a scale factor. app.js reads this so Kubo lands inside his scene, and every
  // box stays clear of the progress badge's reserved corner.
  const kuboAnchors = {
    M0: { left: 30, bottom: 38, scale: 0.75 },  // sprinting along the board's upper edge
    M1: { left: 58, bottom: 36, scale: 0.78 },    // on the tallest bar of the staircase
    M6: { left: 22, bottom: 14, scale: 0.9 },    // bent over the open book
    M2: { left: 8, bottom: 30, scale: 0.8 },      // behind the slider, pushing
    M3: { left: 36, bottom: 40, scale: 0.72 },   // between his actors, pointing at the target
    M4: { left: 54, bottom: 14, scale: 0.7 },     // at the clipping sliders
    M5: { left: 18, bottom: 40, scale: 0.7 },    // beside the lifted trophy
    M7: { left: 40, bottom: 16, scale: 0.85 },   // between the old code and the new bolt
    M8: { left: 20, bottom: 10, scale: 0.9 },    // refereeing over the board
  };
  function unitMotifKuboAnchor(unitId) {
    return /^M[0-8]$/.test(unitId) ? kuboAnchors[unitId] : null;
  }

  function unitMotifSvg(unitId) {
    if (!/^M[0-8]$/.test(unitId)) return "";
    const object = (name, x, y, size) =>
      `<use href="#go-${name}-b" x="${x}" y="${y}" width="${size}" height="${size}" stroke="none"/>`;
    const art = (bannerScenes[unitId] || []).map(([name, x, y, size]) => object(name, x, y, size)).join("");
    return svg("0 0 220 120", `<g stroke="none">${art}</g>`, 'class="unit-motif"');
  }

  const wheel = Array.from({ length: 50 }, (_, i) => `<path transform="rotate(${i * 7.2})" d="M0-53v${i % 7 === 0 ? 13 : 7}" ${i % 7 === 0 ? 'opacity=".25"' : ""}/>`).join("");
  const scenes = [
    `<g transform="translate(195 24) rotate(-9)"><rect width="76" height="102" rx="8" ${paper}/><path d="M0 8q0-8 8-8h60q8 0 8 8v20H0z" ${fill}/><path d="M16 15h44m-44 43h44m-44 10h32m-32 10h40"/><g transform="translate(39 52) scale(.6)">${house}</g></g><path d="M273 107q43 12 68-22m-10 2 10-2-1 10" stroke-dasharray="3 5"/><g transform="translate(301 64) rotate(18)"><g class="art-tilt">${die}</g></g>${spark(352, 50, 5, .5)}<path d="M285 41c-1-12 18-13 18-3 0 6-9 5-9 12m0 7h.1"/>`,
    `<path d="M142 108h236" stroke-dasharray="2 6"/><path d="M165 92a48 48 0 0 1 96 0m18 0a48 48 0 0 1 96 0" ${fill}/><path d="M177 92a36 36 0 0 1 72 0m42 0a36 36 0 0 1 72 0" ${paper}/><path d="m213 91-23-12m137 12 20-26" stroke-width="3"/><circle cx="213" cy="91" r="4"/><circle cx="327" cy="91" r="4"/><text x="213" y="123" class="art-caption">Beginner</text><text x="327" y="123" class="art-caption">Master</text>`,
    `<g transform="translate(260 74)"><circle r="56" ${fill}/><circle r="36" ${paper}/>${wheel}<path d="M0 0 21-24M0 0l-27-7M0 0l9 31"/><circle r="5" ${fill}/><g transform="translate(43 26)">${lock}</g></g><path d="M185 60h-40m40 12h-22m172 12h40m-40 12h22" stroke-dasharray="2 5"/>`,
    `<rect x="154" y="24" width="212" height="100" rx="8" ${fill}/><path d="M260 24v100M166 62h188m-188 39h188" stroke-dasharray="2 5" opacity=".42"/><path d="M196 70h24m-12 0v-18m0 18-17 17m17-17 17 17m60-3 18-17 11 8 20-24m-49 41h56"/><circle cx="208" cy="52" r="6" ${paper}/><text x="208" y="112" class="art-caption">Actor</text><text x="312" y="112" class="art-caption">Critic</text>`,
    `<g transform="translate(154 18) scale(1.2)">${ramp}</g><text x="233" y="121" class="art-caption">1−ε</text><text x="305" y="121" class="art-caption">1+ε</text>`,
    `<path d="M184 43h17v34a19 19 0 0 0 38 0V43h17v34a36 36 0 0 1-72 0z" ${fill}/><path d="M184 57h17m38 0h17m11 15q24-19 51-9m-51 22q24 14 50 3" stroke-dasharray="3 5"/><path d="M309 103h62l-11 13h-51zM349 102l18-53m-44 48 14-22 22 12-8 15" ${fill}/><circle cx="343" cy="90" r="5" ${paper}/><path d="m363 50 8 3"/>${spark(220, 28, 5.5, 0)}${spark(262, 36, 3.5, 1.3)}`,
    `<rect x="166" y="24" width="112" height="96" rx="8" ${paper}/><path d="M203 24v96M241 24v96M166 56h112M166 88h112"/><rect x="243" y="26" width="33" height="28" rx="4" ${fill}/><path d="M178 104h14m-4-4 4 4-4 4m20-32h14m-4-4 4 4-4 4M222 79V65m-4 4 4-4 4 4"/><path d="M294 72h56m-10-8 10 8-10 8" stroke-dasharray="3 5"/><g transform="translate(356 44)"><rect width="48" height="56" rx="8" ${fill}/><path d="M12 20h24M12 34h16"/></g>${spark(332, 32, 4.5, .4)}`,
    `<rect x="150" y="34" width="68" height="72" rx="8" ${fill}/><path d="M184 34v72M150 70h68"/><path d="M232 70h32m-8-7 8 7-8 7"/><path d="M276 104c18-58 46-66 84-26" stroke-width="2.8"/><circle cx="310" cy="54" r="10" ${paper}/><g transform="translate(362 70) scale(.85)">${lock}</g><text x="184" y="124" class="art-caption">Table</text><text x="320" y="124" class="art-caption">Neural Net</text>`,
    `<polygon points="260,26 196,112 324,112" ${fill}/><circle cx="260" cy="26" r="12" ${paper}/><circle cx="196" cy="112" r="12" ${paper}/><circle cx="324" cy="112" r="12" ${paper}/><circle cx="260" cy="82" r="9" fill="var(--surface)"/><text x="260" y="130" class="art-caption">2P → 4P Pool</text>${spark(342, 44, 5, .3)}${spark(178, 48, 3.5, 1.4)}`,
  ];

  function lessonSceneSvg(stepId, kind) {
    const anchor = /^m([0-8])_(bet|s[01])$/.exec(stepId);
    if (!anchor) return "";
    const [, unit, step] = anchor;
    if (step === "bet" ? kind !== "bet" : step !== (unit === "2" ? "s0" : "s1")) return "";
    return svg("0 0 520 148", dots(87, 95) + dots(386, 36) + scenes[Number(unit)], `class="lesson-scene" data-art-unit="M${unit}"`);
  }

  const storefronts = {
    cafe: `<path d="M26 45h108v47H26z" ${paper}/><path d="M18 45l12-23h100l12 23q-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0-6 11-13 0z" ${fill}/><path d="m38 45 8-23m18 23 4-23m22 23v-23m26 23-5-23M46 92V61h24v31m18-12h26M94 63h14v5q0 7-7 7t-7-7zm14 2h4q4 5-4 6"/><g class="art-steam"><path class="art-wisp" d="M98 59q-3-4 0-7t0-7"/><path class="art-wisp w2" d="M104 59q-3-4 0-7t0-7"/></g>`,
    bistro: `<path d="M27 92V34h106v58z" ${paper}/><path d="M22 38h116v11H22zM40 25h80v13H40z" ${fill}/><path d="M53 31h54M42 92V59h26v33m17-14h37m-33-2q1-14 14-14t15 14m-15-15v-4m-20 28h40"/><path d="M31 92v-6m96 6v-6"/>${spark(116, 56, 4, .3)}`,
    diner: `<path d="M24 92V47h103l9 13v32z" ${paper}/><path d="M19 47h103l18 14H19z" ${fill}/><path d="M31 54h90m-85 38V69h32v23m11-23h42v14H79zm20 0v14M80 46V31"/><path class="art-twinkle" d="m80 15 4 8 9 1-7 6 2 9-8-4-8 4 2-9-7-6 9-1z" ${fill}/>`,
  };

  function restaurantSvg(name) {
    return Object.hasOwn(storefronts, name) ? svg("0 0 160 102", dots(109, 11) + storefronts[name] + '<path d="M17 92h126"/>', `class="restaurant-art" data-storefront="${name}"`) : "";
  }

  function boardTrackSvg() {
    const colors = ["go", "accent", "warn", "danger"];
    const tiles = colors.map((color, i) => `<g transform="translate(${6 + i * 32} 43)"><rect width="32" height="30" fill="var(--${color}-tint)"/><path d="M3 6h26" stroke="var(--${color})"/></g>`).join("");
    return svg("0 0 140 84", `${tiles}<g class="board-pawn"><g class="pawn-hop">${pawn}</g></g><g transform="translate(107 11) scale(.67)"><g class="board-die">${die}</g></g>`);
  }

  function robotGridSvg() {
    return svg("0 0 140 84", `<rect x="34" y="6" width="72" height="72" rx="4" ${paper}/><path d="M58 6v72M82 6v72M34 30h72M34 54h72"/><path d="M61 33h18v18H61z" ${fill}/><path d="m89 16 4 5 8-9" stroke="var(--go)"/><g class="grid-robot"><g class="pawn-hop"><rect width="14" height="12" rx="3" ${fill}/><path d="M4 5h.1m6 0h.1M7 0v-3"/></g></g>`);
  }

  function bellmanTileSvg(tile) {
    const art = { go: '<path d="M-15-11h30m-8-8 8 8-8 8"/>', safe: house, hotel };
    return Object.hasOwn(art, tile) ? svg("0 0 40 34", `<g transform="translate(20 29)">${art[tile]}</g>`) : "";
  }

  const rewardCoinSvg = () => svg("0 0 24 24", `<circle cx="12" cy="12" r="10" fill="var(--warn-tint)"/><circle cx="12" cy="12" r="6"/><path d="M12 9v6m-3-3h6"/><path d="M6.5 8.5q1.6-3 4.5-3.6" stroke="#fff" stroke-width="1.6" opacity=".75"/>`);
  window.Illustrations = Object.freeze({ unitMotifSvg, unitMotifKuboAnchor, lessonSceneSvg, restaurantSvg, boardTrackSvg, robotGridSvg, bellmanTileSvg, rewardCoinSvg });
})();

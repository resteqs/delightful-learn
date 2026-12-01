// Builds the app's game-object sprite from the approved style proposal (design/style-proposal/index.html, round 5).
//
//   node tests/objects_build.mjs --write   regenerate the sprite inside course_lib/static/illustrations.js
//   node tests/objects_build.mjs --check   exit 1 if illustrations.js is stale
//   node tests/objects_build.mjs --json    print { ids, boxes, medalFace } (used by tests/test_game_objects.py)
//
// The object drawing code (one camera, own-ink outlines, lit and shaded walls, hard casts down-right) is taken from
// the proposal file unchanged and run here. Kubo is skipped: the app keeps its rigged mascot. Each object becomes two
// <symbol>s: `go-<name>` with its floor shadow for large sizes, and `go-<name>-b`, body only, for 28-32px and inline use.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROPOSAL = join(ROOT, "design", "style-proposal", "index.html");
const TARGET = join(ROOT, "course_lib", "static", "illustrations.js");
const BEGIN = "// BEGIN GENERATED GAME OBJECTS (tests/objects_build.mjs --write)";
const END = "// END GENERATED GAME OBJECTS";

function proposalCode() {
  const html = readFileSync(PROPOSAL, "utf8");
  const a = html.indexOf("const TH = -25 * Math.PI / 180");
  const b = html.indexOf("// Frame every symbol on one shared scale");
  if (a < 0 || b < 0) throw new Error("proposal object code not found");
  let code = html.slice(a, b);
  // Drop Kubo: the app keeps its rigged mascot.
  const k = code.indexOf('SYMBOLS["o-kubo"]');
  const kEnd = code.indexOf("} }));", k) + "} }));".length;
  if (k < 0 || kEnd < k) throw new Error("Kubo block not found");
  code = code.slice(0, k) + code.slice(kEnd);
  // Medals without the printed star, so the app can put each achievement's own glyph on the coin.
  code += `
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
    \`<polygon points="\${onFront(at, circle(0, 7, 12.5))}" fill="none" stroke="\${lit}" stroke-width="1.4"/>\${streak(at, [-14.5, 10], [.5, 1], 2.5, lit, 1.8)}\` });
  SYMBOLS[\`o-medal-blank-\${tier}\`] = group(left, right, coin);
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
  const onBody = (list, col, sw = 1) => \`<polygon points="\${q(list)}" fill="\${col}" stroke="\${ink}" stroke-width="\${sw}" stroke-linejoin="round"/>\`;
  const band = (z0, z1, x0, x1, col) => onBody([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], col);
  const bandR = (z0, z1, col) => onBody([[W, 0, z0], [W, D, z0], [W, D, z1], [W, 0, z1]], col);
  const bandT = (x0, x1, col) => onBody([[x0, 0, H + L], [x1, 0, H + L], [x1, D, H + L], [x0, D, H + L]], col);
  const rim = 2.2, IN = "#4a2408", FLOORZ = 4;
  const innerFace = (list) => \`<polygon points="\${q(list)}" fill="\${IN}" stroke="\${ink}" stroke-width=".9" stroke-linejoin="round"/>\`;
  const interior = innerFace([[rim, rim, H], [W - rim, rim, H], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, D - rim, FLOORZ], [W - rim, D - rim, FLOORZ], [W - rim, D - rim, H], [rim, D - rim, H]])
    + innerFace([[rim, rim, FLOORZ], [rim, D - rim, FLOORZ], [rim, D - rim, H], [rim, rim, H]]);
  const disc = (x, y, z, fill) => { const top = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z)), bot = circle(0, 0, 3.4, 24).map(([a, b]) => P(x + a, y + b, z - 1.3));
    return \`<polygon points="\${pts(hull([...top, ...bot]))}" fill="#c99400" stroke="#6e4b00" stroke-width=".8" stroke-linejoin="round"/><polygon points="\${pts(top)}" fill="\${fill}" stroke="#6e4b00" stroke-width=".8"/>\`; };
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
    + \`<polygon points="\${q([[W / 2 - 2.5, D, H + 3], [W / 2 + 2.5, D, H + 3], [W / 2 + 2.5, D, H + D], [W / 2 - 2.5, D, H + D]])}" fill="#d9a800" stroke="\${ink}" stroke-width="1"/>\`;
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
  const stripe = (at, path, fill) => \`<polygon points="\${onFront(at, path)}" fill="\${fill}"/>\`;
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
      return \`<polyline points="\${onFront(at, face(ask))}" fill="none" stroke="#5e41aa" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/>\`
        + \`<polygon points="\${onFront(at, face(circle(0,-7.4,1.9,14)))}" fill="#5e41aa" stroke="#5e41aa" stroke-width=".6"/>\`
        + streak(at, face([[-8,-8]])[0], [.17,1], 6, "#ffffff", 1.6);
    }));
  SMALL_OBJECTS["recall-cards"] = { body: fan.shadow.replace(/var\\(--shadow,#[0-9a-f]{6}\\)/g, "var(--object-shadow,#0a0c13)") + fan.body };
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
return { SYMBOLS, RIG, SMALL_OBJECTS, medalFace: { x: cam(0, 0, 7 * S)[0], y: cam(0, 0, 7 * S)[1], r: 12.5 * S } };`;
  return code;
}

// Bounds from every coordinate in points="" and x1/y1/x2/y2, padded for outline strokes.
function bounds(svg, pad) {
  const xs = [], ys = [];
  for (const m of svg.matchAll(/points="([^"]+)"/g)) for (const pair of m[1].trim().split(/\s+/)) { const [x, y] = pair.split(",").map(Number); xs.push(x); ys.push(y); }
  for (const m of svg.matchAll(/\b([xy])([12])="(-?[\d.]+)"/g)) (m[1] === "x" ? xs : ys).push(Number(m[3]));
  return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, r: Math.max(...xs) + pad, b: Math.max(...ys) + pad };
}
const f2 = (n) => Number(n.toFixed(2));

// Objects the app shows. The starred medals and the heart stay in the proposal only.
const KEEP = ["bolt", "gem", "flame", "flask", "trophy", "chest", "chest-open", "ice", "medal-blank-bronze", "medal-blank-silver", "medal-blank-gold", "medal-blank-stone"];
const SHADOW_VAR = /var\(--shadow,#[0-9a-f]{6}\)/g;
const LIVE_SHADOW = "var(--object-shadow,#0a0c13)";

// Runs the proposal code and frames each object: a square viewBox around body plus cast, and one around the body.
export function buildObjects() {
  const { SYMBOLS, RIG, medalFace } = new Function(proposalCode())();
  const square = (bb) => { const side = Math.max(bb.r - bb.x, bb.b - bb.y), cx = (bb.x + bb.r) / 2, cy = (bb.y + bb.b) / 2; return [cx - side / 2, cy - side / 2, side, side].map(f2); };
  const boxes = {}, sprite = [];
  for (const name of KEEP) {
    const s = SYMBOLS["o-" + name];
    if (!s) throw new Error("missing object " + name);
    const shadow = s.shadow.replace(SHADOW_VAR, LIVE_SHADOW);
    boxes[name] = { full: square(bounds(shadow + s.body, 2)), body: square(bounds(s.body, 1.8)) };
    sprite.push(`<symbol id="go-${name}" viewBox="${boxes[name].full.join(" ")}">${shadow}${s.body}</symbol>`, `<symbol id="go-${name}-b" viewBox="${boxes[name].body.join(" ")}">${s.body}</symbol>`);
  }
  const rig = chestRig(RIG);
  sprite.push(rig.sprite);
  return { ids: KEEP, boxes, chestRig: rig.meta, medalFace: { x: f2(medalFace.x), y: f2(medalFace.y), r: f2(medalFace.r) }, sprite: sprite.join("").replace(/\s*\n\s*/g, "") };
}

// The chest rig's layers, all in one square frame (the union of every layer and both casts), so a layer swap or a
// lid transform never moves the base. Hinge and mouth are fractions of that frame for CSS transform-origins.
export const RIG_PARTS = ["shadow-closed", "shadow-open", "open-lid", "base", "lid"];
function chestRig(RIG) {
  const svg = { "shadow-closed": RIG.shadowClosed, "shadow-open": RIG.shadowOpen, "open-lid": RIG.openLid, base: RIG.base, lid: RIG.lid };
  for (const part of RIG_PARTS) svg[part] = svg[part].replace(SHADOW_VAR, LIVE_SHADOW);
  const bb = bounds(Object.values(svg).join(""), 2);
  const side = Math.max(bb.r - bb.x, bb.b - bb.y), x = (bb.x + bb.r) / 2 - side / 2, y = (bb.y + bb.b) / 2 - side / 2;
  const box = [x, y, side, side].map(f2);
  const frac = ([px, py]) => [f2((px - x) / side), f2((py - y) / side)];
  return {
    meta: { box, parts: RIG_PARTS, hinge: frac(RIG.hinge), mouth: frac(RIG.mouth) },
    sprite: RIG_PARTS.map((part) => `<symbol id="go-chest-rig-${part}" viewBox="${box.join(" ")}">${svg[part]}</symbol>`).join(""),
  };
}

// The runtime constructs the sprite once from the style proposal geometry.
function render() {
  const { ids, boxes, chestRig: rigMeta, medalFace } = buildObjects();
  return `${BEGIN}
// The approved style proposal's object code (design/style-proposal/index.html, round 5), run once on load to build
// an SVG sprite. Do not edit by hand: change the proposal, then run node tests/objects_build.mjs --write.
window.DL_GAME_OBJECTS = (function () {
  "use strict";
  const KEEP = ${JSON.stringify(ids)};
  const BOXES = ${JSON.stringify(boxes)};
  const { SYMBOLS, RIG, SMALL_OBJECTS } = (function () {
${proposalCode()}
  })();
  const CHEST_RIG = ${JSON.stringify(rigMeta)};
  const RIG_SVG = { "shadow-closed": RIG.shadowClosed, "shadow-open": RIG.shadowOpen, "open-lid": RIG.openLid, base: RIG.base, lid: RIG.lid };
  const rigSprite = CHEST_RIG.parts.map((part) => \`<symbol id="go-chest-rig-\${part}" viewBox="\${CHEST_RIG.box.join(" ")}">\${RIG_SVG[part].replace(${SHADOW_VAR}, ${JSON.stringify(LIVE_SHADOW)})}</symbol>\`).join("").replace(/\\s*\\n\\s*/g, "");
  const sprite = KEEP.map((name) => {
    const s = SYMBOLS["o-" + name], shadow = s.shadow.replace(${SHADOW_VAR}, ${JSON.stringify(LIVE_SHADOW)});
    return \`<symbol id="go-\${name}" viewBox="\${BOXES[name].full.join(" ")}">\${shadow}\${s.body}</symbol><symbol id="go-\${name}-b" viewBox="\${BOXES[name].body.join(" ")}">\${s.body}</symbol>\`;
  }).join("").replace(/\\s*\\n\\s*/g, "");

  const objectBounds = ${bounds.toString()};
  const squareView = (body) => {
    const box = objectBounds(body, 1.7);
    const side = Math.max(2 * Math.max(Math.abs(box.x), Math.abs(box.r)), box.b - box.y);
    return [-side / 2, (box.y + box.b - side) / 2, side, side].map((n) => n.toFixed(2)).join(" ");
  };

  const smallSprite = Object.entries(SMALL_OBJECTS).map(([id, object]) =>
    \`<symbol id="go-\${id}-b" viewBox="\${squareView(object.body)}">\${object.body}</symbol>\`).join("");

  return Object.freeze({ ids: KEEP, boxes: BOXES, chestRig: CHEST_RIG, medalFace: ${JSON.stringify(medalFace)}, sprite: sprite + rigSprite + smallSprite });
})();
${END}`;
}

const mode = process.argv[2];
if (mode === "--json") { const { sprite, ...meta } = buildObjects(); process.stdout.write(JSON.stringify({ ...meta, sprite })); }
else if (mode === "--write" || mode === "--check") {
  const src = readFileSync(TARGET, "utf8"), a = src.indexOf(BEGIN), b = src.indexOf(END);
  if (a < 0 || b < 0) throw new Error("illustrations.js has no generated game-object markers");
  const next = src.slice(0, a) + render() + src.slice(b + END.length);
  if (mode === "--write") { writeFileSync(TARGET, next); console.log("wrote", TARGET); }
  else if (next !== src) { console.error("illustrations.js game objects are stale: run node tests/objects_build.mjs --write"); process.exit(1); }
  else console.log("game objects up to date");
}

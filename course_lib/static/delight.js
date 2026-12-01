/* Optional browser effects. Load before app.js in both studio shells. */
window.Delight = (() => {
  const comboNotes = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
  const haptics = { tap: 8, correct: [12, 24, 16], wrong: [20, 20, 20], complete: [15, 30, 15, 30, 25] };
  let soundEnabled = () => false;
  let audio;
  let currentTransition;

  function prefersReducedMotion() {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  }

  function withViewTransition(updateFn, kind = "default") {
    const dataset = document.documentElement?.dataset;
    if (prefersReducedMotion() || !dataset || typeof document.startViewTransition !== "function") {
      return updateFn();
    }
    const token = {};
    currentTransition = token;
    dataset.vt = kind;
    const clear = () => {
      if (currentTransition !== token) return;
      delete dataset.vt;
      currentTransition = undefined;
    };
    let updating = false;
    let transition;
    try {
      transition = document.startViewTransition(() => {
        updating = true;
        return updateFn();
      });
    } catch (error) {
      clear();
      if (updating) throw error;
      return updateFn();
    }
    transition.finished.finally(clear).catch(() => {});
    return transition;
  }

  async function primeAudio() {
    if (!soundEnabled()) return null;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return null;
      audio ??= new Audio();
      if (audio.state === "suspended") await audio.resume();
      return audio.state === "running" ? audio : null;
    } catch (_) {
      return null;
    }
  }

  function tone(ctx, frequency, start, duration, volume, type) {
    const osc = ctx.createOscillator();
    const envelope = ctx.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    envelope.gain.setValueAtTime(0.001, start);
    envelope.gain.exponentialRampToValueAtTime(volume, start + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.001, start + duration);
    osc.connect(envelope);
    envelope.connect(ctx.destination);
    osc.onended = () => { osc.disconnect(); envelope.disconnect(); };
    osc.start(start);
    osc.stop(start + duration);
  }

  // Each note is [frequency, delay, duration, gain scale, optional voice]. Bells add a soft octave shimmer; wood adds a
  // short inharmonic partial (about 2.76x, like a struck wood block) that dies almost instantly.
  async function playNotes(notes, { bell, wood, volume }) {
    const ctx = await primeAudio();
    if (!ctx || !soundEnabled()) return false;
    try {
      const now = ctx.currentTime;
      for (const [frequency, delay, duration, gain = 1, voice] of notes) {
        tone(ctx, frequency, now + delay, duration, volume * gain, voice || (bell || wood ? "sine" : "triangle"));
        if (voice) continue;
        if (bell) tone(ctx, frequency * 2, now + delay, duration * 0.55, volume * gain * 0.22, "triangle");
        if (wood) tone(ctx, frequency * 2.76, now + delay, duration * 0.32, volume * gain * 0.3, "sine");
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function playComboChime(combo) {
    const rung = Math.max(0, Math.min(comboNotes.length - 1, (Math.floor(combo) || 1) - 1));
    // Bell root plus a quiet triangle fifth a beat later: the chime climbs with the combo and stays consonant.
    return playNotes([[comboNotes[rung], 0, 0.22], [comboNotes[rung] * 1.5, 0.045, 0.18, 0.35, "triangle"]], { bell: true, volume: 0.075 });
  }

  function playCompleteFanfare() {
    return playNotes([[523.25, 0, 0.29], [659.25, 0.07, 0.28], [783.99, 0.14, 0.26], [1174.66, 0.20, 0.22]],
      { bell: true, volume: 0.065 });
  }

  // A high, glassy arpeggio for a Streak Freeze rescue: crisp like ice, quieter than the fanfare.
  function playFrostChime() {
    return playNotes([[1318.51, 0, 0.16], [1567.98, 0.06, 0.16, 0.8], [2093, 0.12, 0.22, 0.6]], { bell: true, volume: 0.05 });
  }

  function playSoftNudge() {
    return playNotes([[329.63, 0, 0.085], [261.63, 0.07, 0.11, 0.85]], { wood: true, volume: 0.06 });
  }

  function triggerHaptic(kind) {
    if (prefersReducedMotion() || !Object.hasOwn(haptics, kind)) return;
    try { window.navigator?.vibrate?.(haptics[kind]); } catch (_) {}
  }

  function springCurve(name) {
    const styles = window.getComputedStyle?.(document.documentElement);
    return styles?.getPropertyValue(`--spring-${name}`).trim() || "ease-out";
  }

  // A burst of stars and a soft ring around a celebrating element (Kubo on a correct answer).
  function sparkleRing(anchor, count = 8) {
    const layer = document.getElementById("fx-layer");
    if (prefersReducedMotion() || !layer || !anchor?.getBoundingClientRect) return;
    const box = anchor.getBoundingClientRect();
    if (!box.width) return;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const radius = Math.max(box.width, box.height) * 0.62;
    const ring = document.createElement("span");
    ring.className = "fx-ring";
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    ring.style.width = ring.style.height = `${radius * 2}px`;
    layer.append(ring);
    const nodes = [ring];
    const pieces = [ring.animate?.([
      { transform: "translate(-50%, -50%) scale(.55)", opacity: 0.9 },
      { transform: "translate(-50%, -50%) scale(1.15)", opacity: 0 },
    ], { duration: 520, easing: "cubic-bezier(.23, 1, .32, 1)", fill: "both" })];
    for (let i = 0; i < count; i++) {
      const star = document.createElement("span");
      star.className = `fx-star tone-${i % 3}`;
      star.style.left = `${x}px`;
      star.style.top = `${y}px`;
      layer.append(star);
      nodes.push(star);
      const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
      const reach = radius * (i % 2 ? 1.05 : 1.3);
      const sx = Math.cos(angle) * reach;
      const sy = Math.sin(angle) * reach;
      pieces.push(star.animate?.([
        { transform: "translate(-50%, -50%) scale(.3) rotate(0deg)", opacity: 0 },
        { transform: `translate(calc(-50% + ${sx * 0.8}px), calc(-50% + ${sy * 0.8}px)) scale(1) rotate(45deg)`, opacity: 1, offset: 0.4 },
        { transform: `translate(calc(-50% + ${sx}px), calc(-50% + ${sy}px)) scale(.4) rotate(90deg)`, opacity: 0 },
      ], { duration: 560, delay: 60 + i * 12, easing: "cubic-bezier(.23, 1, .32, 1)", fill: "both" }));
    }
    Promise.all(pieces.map((animation) => animation?.finished)).catch(() => {}).finally(() => nodes.forEach((node) => node.remove()));
  }

  // XP travels as small lightning bolts (one bolt is a slice of the XP) and the badge counts up as each lands,
  // so the number visibly grows bolt by bolt instead of jumping once at the end.
  const BOLT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
  const GEM_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.5 3.5h11L22 9l-10 11.5L2 9z"/></svg>';
  // matchScale: bolts launch at the origin icon's own size and colour and land at the target icon's
  // size, so the first bolt leaves exactly where the icon sits instead of popping in at a fixed size.
  function flyXp(origin, target, { golden = false, duration = 640, amount = 0, counter = null, format = (n) => String(n), icon = "bolt", matchScale = false } = {}) {
    const layer = document.getElementById("fx-layer");
    if (!origin || !target?.animate) return;
    const end = counter ? Number(String(counter.textContent).replace(/[^\d]/g, "")) || 0 : 0;
    const start = Math.max(0, end - amount);
    if (prefersReducedMotion() || !layer) { if (counter) counter.textContent = format(end); return; }
    const count = Math.max(4, Math.min(12, Math.round(amount / 5) || 7));
    if (counter && amount > 0) counter.textContent = format(start);
    const from = origin.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    const x = from.left + from.width / 2;
    const y = from.top + from.height / 2;
    const targetIcon = matchScale ? target.querySelector?.("svg") || target : target;
    const toIcon = targetIcon.getBoundingClientRect();
    const dx = (matchScale ? toIcon.left + toIcon.width / 2 : to.left + to.width / 2) - x;
    const dy = (matchScale ? toIcon.top + toIcon.height / 2 : to.top + to.height / 2) - y;
    const BOLT_PX = 16;
    const fromScale = matchScale ? Math.max(0.5, Math.min(3, (from.width || BOLT_PX) / BOLT_PX)) : 0.6;
    const toScale = matchScale ? Math.max(0.5, Math.min(3, (toIcon.width || BOLT_PX) / BOLT_PX)) : 0.6;
    const tint = matchScale && !golden ? getComputedStyle(origin).color : "";
    let landed = 0;
    const animations = Array.from({ length: count }, (_, index) => {
      const bolt = document.createElement("span");
      bolt.className = icon === "gem" ? "fx-xp-bolt gem" : golden ? "fx-xp-bolt golden" : "fx-xp-bolt";
      // The proposal's game objects (body only, sprite from illustrations.js); the flat glyphs are a fallback.
      bolt.innerHTML = document.getElementById("dl-game-objects")
        ? `<svg aria-hidden="true" focusable="false"><use href="#go-${icon === "gem" ? "gem" : "bolt"}-b"/></svg>`
        : icon === "gem" ? GEM_SVG : BOLT_SVG;
      bolt.style.left = `${x}px`;
      bolt.style.top = `${y}px`;
      if (tint) bolt.style.color = tint;
      layer.append(bolt);
      // Bolts fan out on launch, then converge on the badge: a sideways bow that fades to zero and a
      // lift that peaks early, so the flight reads as thrown rather than slid.
      const spread = (index - (count - 1) / 2) * 12;
      const keyframes = Array.from({ length: 17 }, (_, step) => {
        const t = step / 16;
        const bow = Math.sin(Math.PI * t) * (1 - t * 0.35);
        const px = t * t * dx * 0.35 + t * dx * 0.65 + bow * spread;
        const py = t * dy - Math.sin(Math.PI * Math.min(1, t * 1.15)) * (36 + (index % 3) * 10);
        const scale = matchScale ? (fromScale + (toScale - fromScale) * t) * (1 + bow * 0.2) : 0.6 + bow * 0.6;
        const turn = matchScale ? Math.sin(Math.PI * t) * (index % 2 ? 14 : -14) : (1 - t) * (index % 2 ? 18 : -18);
        return { transform: `translate(${px}px, ${py}px) rotate(${turn}deg) scale(${scale})`, opacity: t < 0.86 ? 1 : (1 - t) / 0.14 };
      });
      const flight = bolt.animate(keyframes, { duration, delay: index * 70, easing: "cubic-bezier(.45, .05, .25, 1)", fill: "both" });
      return flight.finished.catch(() => {}).finally(() => {
        bolt.remove();
        landed++;
        if (counter && amount > 0 && counter.isConnected) counter.textContent = format(start + Math.round((amount * landed) / count));
        if (target.isConnected) {
          target.classList.remove("xp-catch");
          void target.offsetWidth;
          target.classList.add("xp-catch");
        }
        playBoltTick(landed, count);
      });
    });
    Promise.all(animations).then(() => {
      if (counter?.isConnected) counter.textContent = format(end);
      target.addEventListener("animationend", () => target.classList.remove("xp-catch"), { once: true });
    }).catch(() => {});
  }

  // A rising tick per landed bolt, quiet enough to stay pleasant across a dozen bolts.
  function playBoltTick(index, total) {
    if (!soundEnabled() || audio?.state !== "running") return;
    try { tone(audio, 880 + (index / total) * 660, audio.currentTime, 0.09, 0.05, "triangle"); } catch (_) {}
  }

  return {
    setSoundEnabled: (readPreference) => { soundEnabled = readPreference; },
    primeAudio, prefersReducedMotion, withViewTransition, springCurve,
    playComboChime, playCompleteFanfare, playFrostChime, playSoftNudge, triggerHaptic, flyXp, sparkleRing,
  };
})();

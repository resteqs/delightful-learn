const scope = new URL(self.registration.scope);
const CACHE_PREFIX = "delightful-learn-shell-" + scope.pathname + "-";
const CACHE = CACHE_PREFIX + "v12";
const shell = new URL("./", scope);
const appShellAssets = new Set([
  "index.html", "theme-init.js", "app-config.js", "style.css", "delight.js", "squircle.js", "illustrations.js", "app.js", "favicon.svg",
  "vendor/codemirror.bundle.mjs", "vendor/posthog-js.bundle.mjs",
  "vendor/katex/katex.min.css", "vendor/katex/katex.min.js", "vendor/katex/auto-render.min.js",
  "vendor/supabase-js/supabase.js",
  "python-runner.html", "python-runner.js",
  "privacy.html", "privacy-content.html", "privacy.js",
].map((path) => new URL(path, scope).href));
const localStudio = new URL(self.location.href).searchParams.has("studio");

self.addEventListener("install", (event) => {
  // Local Studio serves its own shell and has no generated app-config.js.
  const studioOnly = new Set(["index.html", "app-config.js"].map((path) => new URL(path, scope).href));
  // Cache the editor when a learner opens a code exercise.
  const editor = new URL("vendor/codemirror.bundle.mjs", scope).href;
  const precache = [...appShellAssets].filter((url) => url !== editor && (!localStudio || !studioOnly.has(url)));
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(precache))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE).map((key) => caches.delete(key)),
  )).then(() => self.clients.claim()));
});

// The shell's static screens are hidden by default and revealed by the stylesheet, so an index
// served without its CSS would render nothing at all. Offline, the cached pair is served
// together or a small self-contained styled page takes over. No scripts: the retry is a plain link.
const offlinePage = () => `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Delightful is offline</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #f6f7fb; color: #1c2434;
         font: 16px/1.5 system-ui, -apple-system, sans-serif; text-align: center; }
  main { max-width: 30rem; padding: 32px 24px; background: #fff; border: 1px solid #e3e6ee;
         border-radius: 20px; box-shadow: 0 12px 32px rgba(16, 24, 40, .08); }
  h1 { font-size: 22px; margin: 0 0 8px; } p { margin: 0 0 20px; color: #5b6472; }
  a.go { display: inline-block; text-decoration: none; border-radius: 999px; padding: 12px 28px;
         background: #4bc957; color: #000; font-weight: 700; font-size: 15px; box-shadow: 0 3px 0 #31983d; }
  a.go:active { transform: translateY(2px); box-shadow: 0 1px 0 #31983d; }
  @media (prefers-color-scheme: dark) {
    body { background: #11161f; color: #eef1f6; } main { background: #171e2b; border-color: #263244; }
    p { color: #a7b0c0; } }
</style></head>
<body><main><h1>You are offline</h1>
<p>Delightful could not load your course without a connection. Reconnect and try again.</p>
<a class="go" href=".">Try again</a></main></body></html>`;

function isImmutableAsset(url) {
  if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname)) {
    // Fonts and KaTeX glyph files are self-hosted with fixed names, so they never change.
    return /^(sfx\/[\w-]+\.wav|fonts\/[\w-]+\.(woff2|txt)|vendor\/katex\/fonts\/[\w-]+\.(woff2|woff|ttf))$/
      .test(url.pathname.slice(scope.pathname.length));
  }
  // Pyodide stays on its CDN: it is only fetched when a learner opens a code exercise.
  if (url.origin === "https://cdn.jsdelivr.net") {
    return url.pathname.startsWith("/pyodide/v0.26.4/full/");
  }
  return false;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin === scope.origin && url.pathname.includes("/api/")) return;

  // Authenticated Supabase reads and mutations require the network. Never store
  // account-specific responses, tokens, or curriculum in the app-shell cache.
  if (url.protocol === "https:" && url.hostname.endsWith(".supabase.co")) {
    event.respondWith(fetch(request, { cache: "no-store" }));
    return;
  }
  if (request.method !== "GET") return;

  if (!localStudio && request.mode === "navigate" && url.origin === shell.origin
      && (url.pathname === shell.pathname || url.pathname === new URL("index.html", shell).pathname)) {
    // A callback can contain auth parameters, so only the precached shell is an
    // offline fallback and callback URLs are never used as cache keys.
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE);
      const [index, css] = await Promise.all([
        cache.match(new URL("index.html", shell)),
        cache.match(new URL("style.css", shell)),
      ]);
      // Never serve the shell without its stylesheet: the page's static screens are
      // hidden by default and only the CSS reveals them.
      if (index && css) return index;
      return new Response(offlinePage(), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }));
    return;
  }

  // Same-origin app shell assets use network-first so fresh deployments appear
  // on the very first reload in Safari/Chrome while still working offline.
  if (appShellAssets.has(url.href)) {
    event.respondWith(
      fetch(request).then(async (response) => {
        if (response.ok) {
          const store = await caches.open(CACHE);
          await store.put(request, response.clone()).catch(() => {});
        }
        return response;
      }).catch(() => caches.open(CACHE).then((store) => store.match(request))),
    );
    return;
  }

  if (!isImmutableAsset(url)) return;

  const cache = caches.open(CACHE);
  const refresh = fetch(request).then(async (response) => {
    if (response.ok || response.type === "opaque") {
      await cache.then((store) => store.put(request, response.clone())).catch(() => {});
    }
    return response;
  });
  event.waitUntil(refresh.catch(() => {}));
  event.respondWith(cache.then((store) => store.match(request)).catch(() => null)
    .then((cached) => cached || refresh));
});

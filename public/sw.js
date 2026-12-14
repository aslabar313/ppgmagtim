// PPG Magtim Service Worker — Safe Versioning & AI Model Caching
// - NEVER caches /api/* requests (attendance, biometric sync, auth).
// - Uses NetworkFirst for HTML navigations so Vercel deployments take effect immediately.
// - Uses CacheFirst for /models/* (~6.71 MB Face-API weights) and hashed /assets/* so
//   smartphones do not re-download neural network weights on every session.

const MODELS_CACHE = "ppgmagtim-models-v1";
const ASSETS_CACHE = "ppgmagtim-assets-v1";
const ALLOWED_CACHES = new Set([MODELS_CACHE, ASSETS_CACHE]);

const CORE_FACE_MODEL_URLS = [
  "/models/tiny_face_detector_model-weights_manifest.json",
  "/models/tiny_face_detector_model.bin",
  "/models/face_landmark_68_tiny_model-weights_manifest.json",
  "/models/face_landmark_68_tiny_model.bin",
  "/models/face_recognition_model-weights_manifest.json",
  "/models/face_recognition_model.bin",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(MODELS_CACHE).then((cache) =>
      Promise.allSettled(
        CORE_FACE_MODEL_URLS.map((url) =>
          fetch(url, { cache: "no-cache" }).then((res) => {
            if (res.ok) return cache.put(url, res);
          }),
        ),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => !ALLOWED_CACHES.has(key)).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API endpoints, auth, or live sync requests
  if (url.pathname.startsWith("/api/")) return;

  // CacheFirst for Face-API neural network weights & manifests (/models/*)
  if (url.pathname.startsWith("/models/")) {
    event.respondWith(cacheFirst(request, MODELS_CACHE));
    return;
  }

  // CacheFirst for content-hashed build assets and local PWA icons
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(cacheFirst(request, ASSETS_CACHE));
    return;
  }

  // Always prioritize network for HTML navigation & manifests so updates apply immediately
  if (request.mode === "navigate" || url.pathname === "/manifest.json") {
    event.respondWith(
      fetch(request).catch(async () => {
        const fallback = await caches.match(request);
        return fallback || Response.error();
      }),
    );
  }
});

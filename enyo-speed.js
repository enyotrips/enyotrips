/**
 * enyo-speed.js — Ultra-Fast Mobile & Instant Package Loader for EnYo Trips
 * Features:
 * 1. Stale-While-Revalidate Cache (Packages 0ms me localStorage se load hote hain)
 * 2. Request Deduplicator (3-4 alag scripts ki duplicate packages.json fetch ko 1 fetch me merge karta hai)
 * 3. Instant Image Preload & Lazy Decoding
 * 4. Mobile GPU & Smooth Scroll Optimizer
 */
(function () {
  "use strict";

  var CACHE_KEY = "ey_fast_packages_cache_v1";
  var CACHE_TTL_MS = 1000 * 60 * 30; // 30 minutes fresh window
  var DB_URL = "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/packages.json";

  var isMobile = window.matchMedia("(max-width: 959px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  // ------------------------------------------------------------------------
  // 1. INSTANT CACHE HYDRATION (0ms — page khulte hi packages ready)
  // ------------------------------------------------------------------------
  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.data)) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function writeCache(list) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        ts: Date.now(),
        data: list
      }));
    } catch (e) {
      // Storage full ho toh purana clear kar do
      try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
    }
  }

  function normalizeList(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw)
      ? raw.filter(Boolean)
      : Object.keys(raw).map(function (k) {
          var v = raw[k] || {};
          if (!v.id) v.id = k;
          return v;
        });
    return arr.filter(function (p) {
      return p && p.active !== false && p.isActive !== false && p.status !== "draft" && p.status !== "archived";
    });
  }

  // Sabse pehle cache se window.EY_LIVE_PACKAGES bhar do
  var cached = readCache();
  if (cached && cached.data.length) {
    window.EY_LIVE_PACKAGES = cached.data;
    window.__EY_PACKAGES_RAW_PROMISE = Promise.resolve(cached.data);
  }

  // ------------------------------------------------------------------------
  // 2. SINGLE DEDUPLICATED FETCH (Multiple duplicate Firebase calls band)
  // ------------------------------------------------------------------------
  var _inFlightPromise = null;
  var _nativeFetch = window.fetch ? window.fetch.bind(window) : null;

  function fetchPackagesOnce() {
    if (_inFlightPromise) return _inFlightPromise;

    var fetcher = _nativeFetch || fetch;
    _inFlightPromise = fetcher(DB_URL, { cache: "default" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (raw) {
        if (!raw) return cached ? cached.data : null;
        var list = normalizeList(raw);
        if (list.length) {
          window.EY_LIVE_PACKAGES = list;
          writeCache(list);
          // App ko signal bhejo ki fresh data aa gaya
          window.dispatchEvent(new CustomEvent("ey:packages-updated", { detail: list }));
        }
        return raw;
      })
      .catch(function () {
        return cached ? cached.data : null;
      })
      .finally(function () {
        // 15 sec baad next fresh request allow karo
        setTimeout(function () { _inFlightPromise = null; }, 15000);
      });

    return _inFlightPromise;
  }

  // Intercept duplicate fetch(packages.json) calls from head/footer scripts
  if (_nativeFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url ? input.url : "");
      if (url.indexOf("enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/packages.json") !== -1) {
        // Agar cache fresh hai aur background refresh chalu nahi hai toh turant return karo
        if (cached && (Date.now() - cached.ts < CACHE_TTL_MS)) {
          // Background me silently refresh bhi kar do
          setTimeout(fetchPackagesOnce, 1200);
          return Promise.resolve(new Response(JSON.stringify(cached.data), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          }));
        }
        return fetchPackagesOnce().then(function (data) {
          return new Response(JSON.stringify(data || []), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        });
      }
      return _nativeFetch(input, init);
    };
  }

  // Agar cache nahi tha ya expire ho gaya, toh abhi background me fetch start karo
  if (!cached || (Date.now() - cached.ts >= CACHE_TTL_MS)) {
    fetchPackagesOnce();
  }

  // ------------------------------------------------------------------------
  // 3. MOBILE PERFORMANCE CSS (Heavy Blur, Shadows & Animations optimize)
  // ------------------------------------------------------------------------
  if (isMobile) {
    var style = document.createElement("style");
    style.id = "ey-mobile-speed-css";
    style.textContent = [
      // Heavy backdrop-filter phone ke GPU ko slow karta hai
      ".ey-header, .ixigo-bottom-dock, .drawer-panel, .cookie-banner, .toast {",
      "  backdrop-filter: blur(8px) !important;",
      "  -webkit-backdrop-filter: blur(8px) !important;",
      "}",
      ".hero-pill-badge, .hero-quick-chip, .hero-slide-caption, .hero-arrow-btn, .pkg-fav-btn, .pkg-duration-tag {",
      "  backdrop-filter: none !important;",
      "  -webkit-backdrop-filter: none !important;",
      "}",
      // Off-screen package cards browser ko render nahi karne padenge
      ".grid-cards > .card, .section-block {",
      "  content-visibility: auto;",
      "  contain-intrinsic-size: auto 360px;",
      "}",
      // Heavy box-shadow & will-change cleanup
      ".card { will-change: auto !important; }"
    ].join("\n");
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------------
  // 4. AUTO IMAGE OPTIMIZER (Lazy load + Async decode + Preconnect)
  // ------------------------------------------------------------------------
  function optimizeImages(root) {
    var scope = root || document;
    var imgs = scope.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (!img.hasAttribute("decoding")) img.setAttribute("decoding", "async");
      if (!img.closest(".hero-slide.active") && !img.closest(".ey-header") && !img.hasAttribute("loading")) {
        img.setAttribute("loading", "lazy");
      }
    }
  }

  // Pehle se preload hints add karo
  [
    "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app",
    "https://images.unsplash.com",
    "https://res.cloudinary.com"
  ].forEach(function (origin) {
    var link = document.createElement("link");
    link.rel = "preconnect";
    link.href = origin;
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
  });

  // DOM ready & dynamic SPA renders par images optimize karo
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { optimizeImages(document); });
  } else {
    optimizeImages(document);
  }

  // MutationObserver se naye render hue package cards ki images bhi fast karo
  var observerTimer = null;
  var mo = new MutationObserver(function () {
    if (observerTimer) return;
    observerTimer = setTimeout(function () {
      observerTimer = null;
      var appRoot = document.getElementById("app-root");
      if (appRoot) optimizeImages(appRoot);
    }, 120);
  });

  window.addEventListener("DOMContentLoaded", function () {
    var appRoot = document.getElementById("app-root");
    if (appRoot) {
      mo.observe(appRoot, { childList: true, subtree: true });
    }
  });
})();
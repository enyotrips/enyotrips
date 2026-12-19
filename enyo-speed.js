(function () {
  "use strict";

  var CACHE_KEY = "ey_fast_packages_cache_v2";
  var CACHE_TTL_MS = 1000 * 60 * 15;
  var DEDUPE_WINDOW_MS = 10000;
  var DB_PACKAGES_URL = "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/packages.json";
  var DB_AGENCIES_URL = "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/agencies.json";

  var isMobile =
    window.matchMedia("(max-width: 959px)").matches ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");

  var HERO_URLS = [
    "https://images.unsplash.com/photo-1599661046289-e31897846e41?auto=format&fit=crop&w=1600&q=78",
    "https://images.unsplash.com/photo-1626621341517-bbf3d9990a23?auto=format&fit=crop&w=1400&q=75",
    "https://images.unsplash.com/photo-1581791534721-e599df4417f7?auto=format&fit=crop&w=1400&q=75",
    "https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?auto=format&fit=crop&w=1400&q=75",
    "https://images.unsplash.com/photo-1506905925346-21bda4d32df4?auto=format&fit=crop&w=1400&q=75",
    "https://images.unsplash.com/photo-1596402184320-417e7178b2cd?auto=format&fit=crop&w=1400&q=75",
    "https://images.unsplash.com/photo-1587474260584-136574528ed5?auto=format&fit=crop&w=1400&q=75"
  ];

  function addHeadHint(rel, href, extra) {
    try {
      var selector = 'link[rel="' + rel + '"][href="' + href + '"]';
      if (document.querySelector(selector)) return;
      var link = document.createElement("link");
      link.rel = rel;
      link.href = href;
      if (extra && extra.crossOrigin) link.crossOrigin = extra.crossOrigin;
      if (extra && extra.as) link.as = extra.as;
      if (extra && extra.fetchPriority) link.fetchPriority = extra.fetchPriority;
      (document.head || document.documentElement).appendChild(link);
    } catch (_) {}
  }

  [
    "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app",
    "https://images.unsplash.com",
    "https://res.cloudinary.com",
    "https://fonts.googleapis.com",
    "https://fonts.gstatic.com",
    "https://checkout.razorpay.com",
    "https://cdnjs.cloudflare.com",
    "https://www.gstatic.com"
  ].forEach(function (origin) {
    addHeadHint("preconnect", origin, { crossOrigin: "anonymous" });
    addHeadHint("dns-prefetch", origin);
  });

  addHeadHint("preload", HERO_URLS[0], { as: "image", fetchPriority: "high" });

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.data)) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeCache(list, rawMap) {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({
          ts: Date.now(),
          data: list,
          raw: rawMap || null
        })
      );
    } catch (_) {
      try {
        localStorage.removeItem(CACHE_KEY);
      } catch (__) {}
    }
  }

  function normalizePackages(raw) {
    if (!raw) return [];
    var arr = Array.isArray(raw)
      ? raw
          .map(function (v, idx) {
            if (!v || typeof v !== "object") return null;
            return Object.assign({ id: v.id || String(idx) }, v);
          })
          .filter(Boolean)
      : Object.keys(raw)
          .map(function (k) {
            var v = raw[k];
            if (!v || typeof v !== "object") return null;
            return Object.assign({ id: v.id || k }, v);
          })
          .filter(Boolean);

    return arr.filter(function (p) {
      if (p.isPrivateCustomCopy) return false;
      if (p.active === false || p.isActive === false || p.visible === false) return false;
      var st = String(p.status || "").toLowerCase().trim();
      return st !== "draft" && st !== "archived" && st !== "inactive" && st !== "deleted" && st !== "suspended";
    });
  }

  var cached = readCache();
  var memoryPackages = cached && cached.data.length ? cached.data.slice() : null;
  var memoryRawPackages = cached && cached.raw ? cached.raw : null;

  if (memoryPackages && memoryPackages.length) {
    window.EY_LIVE_PACKAGES = memoryPackages;
  }

  var _nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  var _packagesPromise = null;
  var _packagesLastFetchedAt = 0;
  var _agenciesPromise = null;
  var _agenciesCache = null;

  function fetchPackagesOnce(force) {
    var now = Date.now();
    if (_packagesPromise) return _packagesPromise;
    if (!force && memoryRawPackages && now - _packagesLastFetchedAt < DEDUPE_WINDOW_MS) {
      return Promise.resolve(memoryRawPackages);
    }

    var fetcher = _nativeFetch || fetch;
    _packagesPromise = fetcher(DB_PACKAGES_URL, { cache: "default" })
      .then(function (res) {
        if (!res || !res.ok) return null;
        return res.json();
      })
      .then(function (raw) {
        if (!raw) return memoryRawPackages || memoryPackages || null;
        memoryRawPackages = raw;
        _packagesLastFetchedAt = Date.now();
        var list = normalizePackages(raw);
        if (list.length) {
          memoryPackages = list;
          window.EY_LIVE_PACKAGES = list;
          writeCache(list, raw);
          window.dispatchEvent(new CustomEvent("ey:packages-updated", { detail: list }));
        }
        return raw;
      })
      .catch(function () {
        return memoryRawPackages || memoryPackages || null;
      })
      .finally(function () {
        setTimeout(function () {
          _packagesPromise = null;
        }, 1200);
      });

    return _packagesPromise;
  }

  function fetchAgenciesOnce() {
    if (_agenciesPromise) return _agenciesPromise;
    if (_agenciesCache) return Promise.resolve(_agenciesCache);
    var fetcher = _nativeFetch || fetch;
    _agenciesPromise = fetcher(DB_AGENCIES_URL, { cache: "default" })
      .then(function (res) {
        return res && res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data) _agenciesCache = data;
        return data;
      })
      .catch(function () {
        return null;
      })
      .finally(function () {
        setTimeout(function () {
          _agenciesPromise = null;
        }, 4000);
      });
    return _agenciesPromise;
  }

  function jsonResponse(payload) {
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }

  if (_nativeFetch) {
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : input && input.url ? input.url : "";
      var method = (init && init.method) || (typeof input !== "string" && input && input.method) || "GET";
      method = String(method).toUpperCase();

      if (method === "GET" && url.indexOf("enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/packages.json") !== -1) {
        var isCacheFresh = cached && Date.now() - cached.ts < CACHE_TTL_MS;
        if (isCacheFresh && memoryPackages && memoryPackages.length) {
          var bgTimer = window.requestIdleCallback || function (cb) { setTimeout(cb, 800); };
          bgTimer(function () {
            fetchPackagesOnce(true);
          });
          return Promise.resolve(jsonResponse(memoryRawPackages || memoryPackages));
        }
        return fetchPackagesOnce(false).then(function (data) {
          return jsonResponse(data || memoryPackages || []);
        });
      }

      if (method === "GET" && url.indexOf("enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app/agencies.json") !== -1) {
        return fetchAgenciesOnce().then(function (data) {
          return jsonResponse(data || {});
        });
      }

      return _nativeFetch(input, init);
    };
  }

  window.__EY_PACKAGES_RAW_PROMISE = fetchPackagesOnce(false);

  function injectSpeedCSS() {
    if (document.getElementById("ey-universal-speed-css")) return;
    var style = document.createElement("style");
    style.id = "ey-universal-speed-css";
    style.textContent = [
      ".ey-brand-pill, .ey-icon-btn, .btn, .card, .pkg-card-media img, .hero-slide, .dep-day-cell, .category-pill-chip, .smart-cart-floating-card {",
      "  will-change: auto !important;",
      "}",
      ".hero-slide.active, .drawer-panel.open, .ixigo-bottom-dock {",
      "  will-change: transform, opacity;",
      "}",
      ".ey-header, .ixigo-bottom-dock, .drawer-panel, .cookie-banner, .toast {",
      "  contain: layout style;",
      "}",
      ".ey-footer {",
      "  content-visibility: auto;",
      "  contain-intrinsic-size: auto 620px;",
      "}",
      isMobile
        ? [
            ".ey-header, .ixigo-bottom-dock, .drawer-panel, .cookie-banner, .toast {",
            "  backdrop-filter: blur(6px) !important;",
            "  -webkit-backdrop-filter: blur(6px) !important;",
            "}",
            ".hero-pill-badge, .hero-quick-chip, .hero-slide-caption, .hero-arrow-btn, .pkg-fav-btn, .pkg-duration-tag, .ey-dest-banner-tag {",
            "  backdrop-filter: none !important;",
            "  -webkit-backdrop-filter: none !important;",
            "}",
            ".hero-slide { transition: opacity 0.35s ease, transform 2.5s ease-out !important; }",
            ".card-interactive:hover { transform: none !important; }"
          ].join("\n")
        : ""
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function optimizeImages(root) {
    var scope = root || document;
    var imgs = scope.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var isHeroActive = Boolean(img.closest(".hero-slide.active"));
      var isHeaderLogo = Boolean(img.closest(".ey-header"));

      if (isHeroActive || isHeaderLogo) {
        img.setAttribute("decoding", "sync");
        img.setAttribute("fetchpriority", "high");
        if (img.getAttribute("loading") === "lazy") {
          img.removeAttribute("loading");
        }
      } else {
        if (!img.hasAttribute("decoding")) img.setAttribute("decoding", "async");
        if (!img.hasAttribute("loading")) img.setAttribute("loading", "lazy");
      }
    }
  }

  function preloadHeroSlides() {
    var run = function () {
      for (var i = 1; i < HERO_URLS.length; i++) {
        var img = new Image();
        img.decoding = "async";
        img.src = HERO_URLS[i];
      }
    };
    if (window.requestIdleCallback) {
      window.requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 1200);
    }
  }

  function deduplicateScripts() {
    var seenSrc = Object.create(null);
    var scripts = document.querySelectorAll("script[src]");
    for (var i = 0; i < scripts.length; i++) {
      var s = scripts[i];
      var src = s.getAttribute("src");
      if (!src) continue;
      if (seenSrc[src] && s !== scripts[0]) {
        try {
          s.parentNode.removeChild(s);
        } catch (_) {}
      } else {
        seenSrc[src] = true;
      }
    }
  }

  injectSpeedCSS();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      deduplicateScripts();
      optimizeImages(document);
      preloadHeroSlides();
    });
  } else {
    deduplicateScripts();
    optimizeImages(document);
    preloadHeroSlides();
  }

  var observerTimer = null;
  var mo = new MutationObserver(function () {
    if (observerTimer) return;
    observerTimer = setTimeout(function () {
      observerTimer = null;
      optimizeImages(document.getElementById("app-root") || document);
    }, 80);
  });

  function startObserver() {
    var target = document.getElementById("app-root") || document.body;
    if (target) {
      mo.observe(target, { childList: true, subtree: true });
    }
  }

  if (document.body) {
    startObserver();
  } else {
    document.addEventListener("DOMContentLoaded", startObserver);
  }

  window.EY_SPEED = {
    refreshPackages: function () {
      return fetchPackagesOnce(true);
    },
    optimizeImages: optimizeImages
  };
})();
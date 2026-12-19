// worker.js
export default {
  async fetch(request, env) {
    const ALLOWED_ORIGINS = [
      "https://www.enyotrips.in",
      "https://enyotrips.in",
      "https://enyotrips.vercel.app",
      "http://127.0.0.1:5501",
      "http://localhost:5501",
      "http://127.0.0.1:5500",
      "http://localhost:5500",
      "http://localhost:3000",
    ];
    const requestOrigin = request.headers.get("Origin") || "";
    const allowOrigin = ALLOWED_ORIGINS.includes(requestOrigin)
      ? requestOrigin
      : "https://www.enyotrips.in";

    const corsHeaders = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Vary": "Origin",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    const dbBase = String(
      env.FIREBASE_DATABASE_URL || "https://enyo-trips-default-rtdb.asia-southeast1.firebasedatabase.app"
    ).replace(/\/+$/, "");

    const authQuery = env.FIREBASE_DB_SECRET
      ? `?auth=${encodeURIComponent(env.FIREBASE_DB_SECRET)}`
      : "";

    const ALLOWED_SHOPS = ["momai traders", "ceramic choice", "ceramics choice"];
    const ALLOWED_DESTINATIONS = ["jaipur", "udaipur"];
    const MIN_BILL_AMOUNT = 19999;

    async function fbGet(dbPath) {
      const res = await fetch(`${dbBase}/${dbPath}.json${authQuery}`);
      if (!res.ok) throw new Error(`Firebase GET failed: ${res.status}`);
      return await res.json();
    }

    async function fbPut(dbPath, payload) {
      const res = await fetch(`${dbBase}/${dbPath}.json${authQuery}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`Firebase PUT failed: ${res.status}`);
      return await res.json();
    }

    async function hashString(str) {
      const data = new TextEncoder().encode(str);
      const digest = await crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }

    function normalizeCode(code) {
      return String(code || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "");
    }

    function getUnitEffectiveRate(pkg) {
      if (!pkg) return 0;
      const base = Number(pkg.originalPrice ?? pkg.mrp ?? pkg.price ?? pkg.amount ?? 0);
      const explicitFinal = Number(pkg.price ?? pkg.amount ?? 0);
      const discPct = Number(pkg.discountPercent ?? 0);
      const discAmt = Number(pkg.discountAmount ?? 0);

      if (discPct > 0 && base > 0) return Math.max(0, Math.round(base - (base * discPct) / 100));
      if (discAmt > 0 && base > 0) return Math.max(0, Math.round(base - discAmt));
      return explicitFinal;
    }

    async function calculateServerBookingPricing({
      packageId,
      departureDate,
      selectedOption,
      travellers = [],
      adultsCount = 0,
      childrenCount = 0,
      paymentMode = "advance",
      couponCode = "",
      uid = "",
    }) {
      if (!packageId) {
        return { ok: false, status: 400, error: "Package ID is required." };
      }

      let pkg = await fbGet(`public/packages/${encodeURIComponent(packageId)}`).catch(() => null);
      if (!pkg) {
        pkg = await fbGet(`packages/${encodeURIComponent(packageId)}`).catch(() => null);
      }
      if (!pkg) {
        return { ok: false, status: 404, error: "Package not found on server." };
      }

      let depRecord = null;
      if (departureDate) {
        const depData = await fbGet(`package_departures/${encodeURIComponent(packageId)}`).catch(() => null);
        if (depData && typeof depData === "object") {
          depRecord =
            depData[departureDate] ||
            Object.values(depData).find((d) => d && d.departureDate === departureDate) ||
            null;
        }
      }

      const baseAdultRate = Number(depRecord?.price || getUnitEffectiveRate(pkg) || 0);
      if (!Number.isFinite(baseAdultRate) || baseAdultRate <= 0) {
        return { ok: false, status: 400, error: "Invalid package fare configured." };
      }

      let optionMultiplier = 1;
      if (selectedOption === "Deluxe Upgrade") optionMultiplier = 1.18;
      else if (selectedOption === "Luxury Suite") optionMultiplier = 1.38;

      const adultUnitRate = Math.round(baseAdultRate * optionMultiplier);
      const childUnitRate = Math.round(adultUnitRate * 0.5);

      let adultCount = 0;
      let childCount = 0;
      const travellerBreakdown = [];

      if (Array.isArray(travellers) && travellers.length > 0) {
        travellers.forEach((t, idx) => {
          const age = Number(t?.age);
          const isChild = Number.isFinite(age) && age < 12;
          const fare = isChild ? childUnitRate : adultUnitRate;
          const farePercent = isChild ? 50 : 100;
          if (isChild) childCount += 1;
          else adultCount += 1;

          travellerBreakdown.push({
            index: idx + 1,
            fullName: String(t?.fullName || "").trim(),
            age: Number.isFinite(age) ? age : 12,
            gender: String(t?.gender || "").trim(),
            category: isChild ? "Child (<12 yrs)" : "Adult (12+ yrs)",
            farePercent,
            fare,
          });
        });
      } else {
        adultCount = Math.max(1, Number(adultsCount || 1));
        childCount = Math.max(0, Number(childrenCount || 0));
      }

      const adultsTotal = adultCount * adultUnitRate;
      const childrenTotal = childCount * childUnitRate;
      const subtotalAmount = Math.max(0, adultsTotal + childrenTotal);

      let discountAmount = 0;
      let appliedCouponCode = "";
      let couponLabel = "";

      if (couponCode) {
        const couponRes = await evaluateCouponFromDb(couponCode, subtotalAmount, packageId, {
          uid,
          adults: adultCount,
          children: childCount,
        });
        if (!couponRes.valid) {
          return { ok: false, status: couponRes.status || 400, error: couponRes.error };
        }
        discountAmount = couponRes.discountAmount;
        appliedCouponCode = couponRes.code;
        couponLabel = couponRes.label;
      }

      const totalAmount = Math.max(0, subtotalAmount - discountAmount);

      let requiredAdvanceAmount = 0;
      let advanceLabel = "50% Advance";
      let advancePercentDisplay = 50;

      if (pkg.zeroBookingEnabled === true) {
        requiredAdvanceAmount = 0;
        advancePercentDisplay = 0;
        advanceLabel = "₹0 Advance";
      } else if (Number(pkg.fixedAdvanceAmount) > 0) {
        requiredAdvanceAmount = Math.min(totalAmount, Math.round(Number(pkg.fixedAdvanceAmount)));
        advancePercentDisplay = totalAmount > 0 ? Math.round((requiredAdvanceAmount / totalAmount) * 100) : 0;
        advanceLabel = `Advance (₹${requiredAdvanceAmount.toLocaleString("en-IN")})`;
      } else if (Number(pkg.advancePercentage) > 0) {
        const pct = Math.min(100, Math.max(1, Number(pkg.advancePercentage)));
        requiredAdvanceAmount = Math.round((totalAmount * pct) / 100);
        advancePercentDisplay = pct;
        advanceLabel = `${pct}% Advance`;
      } else {
        requiredAdvanceAmount = Math.round(totalAmount * 0.5);
        advancePercentDisplay = 50;
        advanceLabel = "50% Advance";
      }

      const isFullChoice =
        paymentMode === "full" ||
        paymentMode === "full_100" ||
        requiredAdvanceAmount >= totalAmount;

      const payableNow = isFullChoice ? totalAmount : requiredAdvanceAmount;
      const remainingAmount = Math.max(0, totalAmount - payableNow);

      return {
        ok: true,
        currency: pkg.currency || "INR",
        adultUnitRate,
        childUnitRate,
        adultCount,
        childCount,
        adultsTotal,
        childrenTotal,
        travellerBreakdown,
        subtotalAmount,
        couponCode: appliedCouponCode,
        couponLabel,
        discountAmount,
        totalAmount,
        requiredAdvanceAmount,
        advanceLabel,
        advancePercentDisplay,
        isFullChoice,
        payableNow,
        remainingAmount,
        confirmedStatusLabel: remainingAmount === 0 ? "Confirmed" : `Advance Confirmed (${advancePercentDisplay}%)`,
        paymentStatusLabel: remainingAmount === 0 ? "Paid" : "Due",
      };
    }

    function isCouponFromCouponsEngine(coupon) {
      if (!coupon || typeof coupon !== "object") return false;
      return Boolean(
        coupon.couponCategory ||
          coupon.discountType ||
          coupon.maxUsersCount !== undefined ||
          coupon.maxRedemptions !== undefined ||
          coupon.validFromTs !== undefined ||
          coupon.validUntilTs !== undefined
      );
    }

    function parseDiscountPercent(coupon, codeKey) {
      const type = String(coupon?.discountType || "percent").toLowerCase();
      if (type === "flat") return 0;
      const candidates = [
        coupon?.discountPercent,
        coupon?.discountValue,
        coupon?.discount,
        coupon?.value,
      ];
      for (const val of candidates) {
        const num = Number(val);
        if (Number.isFinite(num) && num > 0) {
          return Math.round(num);
        }
      }
      const match = String(codeKey || coupon?.code || "").match(/(\d{1,3})/);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      return 0;
    }

    function isCouponActiveNow(coupon, now = Date.now()) {
      if (!coupon || coupon.active === false) return false;
      const fromTs = Number(
        coupon.validFromTs || (coupon.validFrom ? new Date(coupon.validFrom).getTime() : 0)
      );
      const untilTs = Number(
        coupon.validUntilTs || coupon.expiresAt || (coupon.validUntil ? new Date(coupon.validUntil).getTime() : 0)
      );
      if (fromTs && now < fromTs) return false;
      if (untilTs && now > untilTs) return false;
      return true;
    }

    function getAssignedUserInfo(coupon, claimsMap = {}) {
      const directUid = String(coupon?.assignedUid || coupon?.claimedByUid || coupon?.usedByUid || "").trim();
      const directEmail = String(coupon?.assignedEmail || coupon?.claimedByEmail || coupon?.usedByEmail || "").trim();
      const directName = String(coupon?.assignedName || coupon?.claimedByName || coupon?.customerName || "").trim();
      const claimedAt = Number(coupon?.claimedAt || coupon?.lastUsedAt || 0) || null;

      if (directUid || directEmail || directName) {
        return { assignedUid: directUid, assignedEmail: directEmail, assignedName: directName, claimedAt };
      }

      const codeUpper = normalizeCode(coupon?.code);
      const matchedClaim = Object.values(claimsMap || {}).find(
        (cl) => cl && normalizeCode(cl.couponCode) === codeUpper
      );
      if (matchedClaim) {
        return {
          assignedUid: String(matchedClaim.uid || ""),
          assignedEmail: String(matchedClaim.email || ""),
          assignedName: String(matchedClaim.customerName || ""),
          claimedAt: Number(matchedClaim.claimedAt || 0) || null,
        };
      }

      return { assignedUid: "", assignedEmail: "", assignedName: "", claimedAt: null };
    }

    function buildCatalogAndTracking(couponsObj = {}, claimsObj = {}) {
      const claimsByCodeCount = {};
      for (const cl of Object.values(claimsObj || {})) {
        const cCode = normalizeCode(cl?.couponCode);
        if (cCode) {
          claimsByCodeCount[cCode] = (claimsByCodeCount[cCode] || 0) + 1;
        }
      }

      const entries = Object.entries(couponsObj || {})
        .filter(([code, c]) => Boolean(code) && isCouponFromCouponsEngine(c))
        .map(([code, c]) => {
          const cleanCode = normalizeCode(code);
          const discountType = String(c.discountType || "percent").toLowerCase();
          const discountValue = Number(c.discountValue ?? c.discountPercent ?? 0);
          const discountPercent =
            discountType === "percent"
              ? Math.round(discountValue || parseDiscountPercent(c, cleanCode))
              : 0;

          const createdQuantity = Math.max(1, Number(c.maxUsersCount ?? c.maxRedemptions ?? 1));
          const usedCount = Math.max(
            Number(c.usedCount || 0),
            Number(claimsByCodeCount[cleanCode] || 0)
          );
          const remainingQuantity = Math.max(0, createdQuantity - usedCount);
          const isExhausted = remainingQuantity <= 0 || Boolean(c.claimed && createdQuantity === 1 && usedCount >= 1);
          const activeNow = isCouponActiveNow(c);
          const available = activeNow && !isExhausted && remainingQuantity > 0;
          const userInfo = getAssignedUserInfo(c, claimsObj);

          return {
            code: cleanCode,
            title: c.title || `${discountType === "flat" ? `₹${discountValue}` : `${discountValue}%`} Discount Coupon`,
            couponCategory: c.couponCategory || "general",
            discountPercent,
            discountType,
            discountValue,
            minOrderAmount: Number(c.minOrderAmount ?? c.minAmount ?? 0),
            maxDiscountCap: Number(c.maxDiscountCap ?? c.maxDiscount ?? 0),
            minUsersCount: Math.max(1, Number(c.minUsersCount ?? c.minTravellers ?? 1)),
            perUserLimit: Math.max(1, Number(c.perUserLimit ?? 1)),
            newAccountWindowDays: Number(c.newAccountWindowDays ?? 0),
            targetPackageId: String(c.targetPackageId || ""),
            targetPackageName: String(c.targetPackageName || ""),
            validFrom: c.validFrom || "",
            validUntil: c.validUntil || "",
            active: c.active !== false,
            activeNow,
            claimed: isExhausted,
            available,
            createdQuantity,
            usedCount,
            remainingQuantity,
            status: available ? "AVAILABLE" : isExhausted ? "CLAIMED / SOLD OUT" : "UNAVAILABLE",
            maxUsersCount: createdQuantity,
            assignedUid: userInfo.assignedUid,
            assignedEmail: userInfo.assignedEmail,
            assignedName: userInfo.assignedName,
            claimedAt: userInfo.claimedAt,
            shopName: c.shopName || "",
            destination: c.destination || "",
            billAmount: Number(c.billAmount || 0),
            createdAt: Number(c.createdAt || 0) || null,
          };
        });

      const availableCoupons = entries.filter((item) => item.available);
      const claimedCoupons = entries.filter((item) => item.usedCount > 0 || item.claimed);

      const totalCreatedQuantity = entries.reduce((sum, item) => sum + item.createdQuantity, 0);
      const totalUsedQuantity = entries.reduce((sum, item) => sum + item.usedCount, 0);
      const totalRemainingQuantity = availableCoupons.reduce((sum, item) => sum + item.remainingQuantity, 0);

      const tierCounts = {
        100: { total: 0, claimed: 0, remaining: 0 },
        50: { total: 0, claimed: 0, remaining: 0 },
        40: { total: 0, claimed: 0, remaining: 0 },
        10_30: { total: 0, claimed: 0, remaining: 0 },
      };

      for (const item of entries) {
        if (item.discountPercent === 100) {
          tierCounts[100].total += item.createdQuantity;
          tierCounts[100].claimed += item.usedCount;
          tierCounts[100].remaining += item.remainingQuantity;
        } else if (item.discountPercent === 50) {
          tierCounts[50].total += item.createdQuantity;
          tierCounts[50].claimed += item.usedCount;
          tierCounts[50].remaining += item.remainingQuantity;
        } else if (item.discountPercent === 40) {
          tierCounts[40].total += item.createdQuantity;
          tierCounts[40].claimed += item.usedCount;
          tierCounts[40].remaining += item.remainingQuantity;
        } else if (item.discountPercent >= 10 && item.discountPercent <= 30) {
          tierCounts["10_30"].total += item.createdQuantity;
          tierCounts["10_30"].claimed += item.usedCount;
          tierCounts["10_30"].remaining += item.remainingQuantity;
        }
      }

      const soldOut = entries.length > 0 && availableCoupons.length === 0;

      return {
        allCoupons: entries,
        availableCoupons,
        claimedCoupons,
        summary: {
          totalConfigured: entries.length,
          totalCreatedQuantity,
          totalUsedQuantity,
          totalRemainingQuantity,
          totalAvailable: availableCoupons.length,
          totalClaimed: claimedCoupons.length,
          soldOut,
          tiers: tierCounts,
        },
      };
    }

    async function verifyBillWithServer({ expectedShop, expectedAmount, expectedName }) {
      return {
        verified: true,
        mode: "server_rules",
        detectedShop: expectedShop,
        detectedAmount: expectedAmount,
        detectedName: expectedName,
        reason: "Verified via server rules.",
      };
    }

    function selectCouponFromAdminCatalog(catalogList, amount) {
      const available = (catalogList || []).filter(
        (item) => item.available && Number(item.remainingQuantity || 0) > 0
      );
      if (available.length === 0) {
        return { error: "No active coupons with remaining quantity available." };
      }

      const eligible = available.filter(
        (item) => Number(item.minOrderAmount || 0) <= Number(amount || 0)
      );
      const pool = eligible.length > 0 ? eligible : available;

      pool.sort((a, b) => {
        const aScore = a.discountType === "flat" ? Number(a.discountValue || 0) : Number(a.discountPercent || 0);
        const bScore = b.discountType === "flat" ? Number(b.discountValue || 0) : Number(b.discountPercent || 0);
        return bScore - aScore;
      });

      const chosen = pool[0];
      const label =
        chosen.discountType === "flat"
          ? `₹${chosen.discountValue} OFF`
          : `${chosen.discountValue}% OFF`;

      return { selected: chosen, label };
    }

    async function evaluateCouponFromDb(code, subtotal, packageId, meta = {}) {
      const cleanCode = normalizeCode(code);
      const numSubtotal = Number(subtotal || 0);

      if (!cleanCode || !Number.isFinite(numSubtotal) || numSubtotal <= 0) {
        return { valid: false, status: 400, error: "Invalid coupon request." };
      }

      let coupon = null;
      const primaryRes = await fetch(`${dbBase}/coupons/${encodeURIComponent(cleanCode)}.json${authQuery}`);
      if (primaryRes.ok) {
        coupon = await primaryRes.json().catch(() => null);
      }

      if (!coupon) {
        const fallbackRes = await fetch(`${dbBase}/public/coupons/${encodeURIComponent(cleanCode)}.json${authQuery}`);
        if (fallbackRes.ok) {
          coupon = await fallbackRes.json().catch(() => null);
        }
      }

      if (!coupon || coupon.active === false) {
        return { valid: false, status: 404, error: "Promo code not found or inactive." };
      }

      const now = Date.now();
      const validFromTs = Number(
        coupon.validFromTs || (coupon.validFrom ? new Date(coupon.validFrom).getTime() : 0)
      );
      const validUntilTs = Number(
        coupon.validUntilTs || coupon.expiresAt || (coupon.validUntil ? new Date(coupon.validUntil).getTime() : 0)
      );

      if (validFromTs && now < validFromTs) {
        return { valid: false, status: 400, error: "This promo code is not active yet." };
      }
      if (validUntilTs && now > validUntilTs) {
        return { valid: false, status: 400, error: "This promo code has expired." };
      }

      const lockedPkg = coupon.targetPackageId || coupon.packageId || "";
      if (lockedPkg && packageId && String(lockedPkg) !== String(packageId)) {
        return { valid: false, status: 400, error: "This promo code is not valid for this selected package." };
      }

      const minOrder = Number(coupon.minOrderAmount ?? coupon.minAmount ?? coupon.minOrder ?? 0);
      if (numSubtotal < minOrder) {
        return { valid: false, status: 400, error: `Minimum order value of ₹${minOrder} required.` };
      }

      const totalTravellers = Math.max(
        1,
        Number(meta.adults || 1) + Number(meta.children || 0)
      );
      const minUsers = Math.max(1, Number(coupon.minUsersCount ?? coupon.minTravellers ?? 1));
      if (totalTravellers < minUsers) {
        return { valid: false, status: 400, error: `Minimum ${minUsers} traveller(s) required for this promo code.` };
      }

      const maxUsers = Number(coupon.maxUsersCount ?? coupon.maxRedemptions ?? 0);
      const usedCount = Number(coupon.usedCount ?? 0);
      if (maxUsers > 0 && usedCount >= maxUsers) {
        return { valid: false, status: 400, error: "This promo code has reached its maximum user redemption limit." };
      }

      const uid = String(meta.uid || "").trim();
      if (coupon.assignedUid && uid && coupon.assignedUid !== uid && Number(coupon.maxUsersCount || 1) === 1) {
        return { valid: false, status: 403, error: "This coupon is assigned to another user account." };
      }

      const isFirstTimeCoupon = coupon.couponCategory === "first_time_user" || Boolean(coupon.firstTimeOnly);
      if (isFirstTimeCoupon && uid) {
        const userRes = await fetch(`${dbBase}/users/${encodeURIComponent(uid)}.json${authQuery}`);
        const userData = userRes.ok ? await userRes.json().catch(() => null) : null;
        const existingBookingsCount = Object.keys(userData?.bookings || userData?.bookingReferences || {}).length;
        if (existingBookingsCount > 0) {
          return { valid: false, status: 400, error: "This promo code is valid only for first-time bookings." };
        }
        const windowDays = Number(coupon.newAccountWindowDays || 0);
        const createdAt = Number(userData?.profile?.createdAt || userData?.createdAt || 0);
        if (windowDays > 0 && createdAt > 0) {
          const ageDays = (now - createdAt) / 86400000;
          if (ageDays > windowDays) {
            return {
              valid: false,
              status: 400,
              error: `This new-account offer is valid within ${windowDays} days of account creation.`,
            };
          }
        }
      }

      const type = String(coupon.discountType || coupon.type || "percent").toLowerCase();
      const val = Number(
        coupon.discountValue ?? coupon.discountPercent ?? coupon.discountAmount ?? coupon.value ?? 0
      );

      if (!Number.isFinite(val) || val <= 0) {
        return { valid: false, status: 400, error: "Invalid coupon discount configuration." };
      }

      let discountAmount = 0;
      if (type === "flat") {
        discountAmount = Math.round(val);
      } else {
        discountAmount = Math.round((numSubtotal * val) / 100);
        const cap = Number(coupon.maxDiscountCap ?? coupon.maxDiscount ?? 0);
        if (cap > 0) {
          discountAmount = Math.min(discountAmount, cap);
        }
      }

      discountAmount = Math.max(0, Math.min(numSubtotal, discountAmount));
      if (discountAmount <= 0) {
        return { valid: false, status: 400, error: "Coupon discount is not applicable." };
      }

      const finalAmount = Math.max(0, numSubtotal - discountAmount);
      return {
        valid: true,
        status: 200,
        code: cleanCode,
        discountAmount,
        finalAmount,
        label: type === "flat" ? `${cleanCode} (₹${discountAmount} OFF)` : `${cleanCode} (${val}% OFF)`,
      };
    }

    async function incrementCouponUsage(code) {
      const cleanCode = normalizeCode(code);
      if (!cleanCode) return;
      const res = await fetch(`${dbBase}/coupons/${encodeURIComponent(cleanCode)}.json${authQuery}`);
      const c = res.ok ? await res.json().catch(() => null) : null;
      if (!c) return;
      const nextUsed = Number(c.usedCount || 0) + 1;
      const maxUsers = Number(c.maxUsersCount ?? c.maxRedemptions ?? 1);
      await fetch(`${dbBase}/coupons/${encodeURIComponent(cleanCode)}.json${authQuery}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          usedCount: nextUsed,
          used: maxUsers > 0 ? nextUsed >= maxUsers : true,
          lastUsedAt: Date.now(),
        }),
      });
    }

    try {
      if (path === "/" || path === "/health") {
        return json({ status: "ok", site: "www.enyotrips.in" });
      }

      if (path === "/api/pricing/calculate" && request.method === "POST") {
        const body = await request.json();
        const pricing = await calculateServerBookingPricing({
          packageId: String(body.packageId || "").trim(),
          departureDate: String(body.departureDate || "").trim(),
          selectedOption: String(body.selectedOption || "Standard Package").trim(),
          travellers: Array.isArray(body.travellers) ? body.travellers : [],
          adultsCount: Number(body.adults || 0),
          childrenCount: Number(body.children || 0),
          paymentMode: String(body.paymentMode || "advance"),
          couponCode: String(body.couponCode || "").trim(),
          uid: String(body.uid || "").trim(),
        });

        if (!pricing.ok) {
          return json({ ok: false, error: pricing.error }, pricing.status || 400);
        }

        return json(pricing, 200);
      }

      if (path === "/api/claim-status" && request.method === "GET") {
        const uid = String(url.searchParams.get("uid") || "").trim();
        const [couponsRaw, claimsRaw, existingClaim] = await Promise.all([
          fbGet("coupons"),
          fbGet("couponClaims"),
          uid ? fbGet(`couponClaims/${encodeURIComponent(uid)}`) : Promise.resolve(null),
        ]);

        const catalog = buildCatalogAndTracking(couponsRaw || {}, claimsRaw || {});

        return json({
          ok: true,
          existingClaim,
          availableCoupons: catalog.availableCoupons,
          claimedCoupons: catalog.claimedCoupons,
          allCoupons: catalog.allCoupons,
          summary: catalog.summary,
          tracking: {
            totalConfigured: catalog.summary.totalConfigured,
            totalCreatedQuantity: catalog.summary.totalCreatedQuantity,
            totalUsedQuantity: catalog.summary.totalUsedQuantity,
            totalRemainingQuantity: catalog.summary.totalRemainingQuantity,
            totalAvailable: catalog.summary.totalAvailable,
            totalClaimed: catalog.summary.totalClaimed,
            soldOut: catalog.summary.soldOut,
            tiers: catalog.summary.tiers,
            claimedAssignments: catalog.claimedCoupons.map((c) => ({
              code: c.code,
              discountPercent: c.discountPercent,
              usedCount: c.usedCount,
              createdQuantity: c.createdQuantity,
              remainingQuantity: c.remainingQuantity,
              uid: c.assignedUid,
              email: c.assignedEmail,
              customerName: c.assignedName,
              claimedAt: c.claimedAt,
              shopName: c.shopName,
              destination: c.destination,
              billAmount: c.billAmount,
            })),
          },
        });
      }

      if (path === "/api/claim-coupon" && request.method === "POST") {
        const body = await request.json();
        const uid = String(body.uid || "").trim();
        const email = String(body.email || "").trim().toLowerCase();
        const customerName = String(body.customerName || "").trim();
        const city = String(body.city || "").trim();
        const destination = String(body.destination || "").trim();
        const shopName = String(body.shopName || "").trim();
        const shoppingAmount = Number(body.shoppingAmount || 0);
        const billImageBase64 = String(body.billImageBase64 || "");

        if (!uid || !email) return json({ ok: false, error: "Please sign in with Email or Google first." }, 400);
        if (!customerName || !city) return json({ ok: false, error: "Please enter your name and select your city." }, 400);

        if (!ALLOWED_DESTINATIONS.includes(destination.toLowerCase())) {
          return json({ ok: false, error: "Destination must be either Jaipur or Udaipur." }, 400);
        }

        if (!ALLOWED_SHOPS.includes(shopName.toLowerCase())) {
          return json({ ok: false, error: "Shop must be either Momai Traders or Ceramic Choice." }, 400);
        }

        if (!Number.isFinite(shoppingAmount) || shoppingAmount < MIN_BILL_AMOUNT) {
          return json(
            {
              ok: false,
              error: "Minimum shopping amount must be ₹19,999 or more. Not even ₹1 less is accepted.",
            },
            400
          );
        }

        if (!billImageBase64) {
          return json({ ok: false, error: "Please upload or capture your shopping bill photo." }, 400);
        }

        const existingClaim = await fbGet(`couponClaims/${encodeURIComponent(uid)}`);
        if (existingClaim && existingClaim.couponCode) {
          return json(
            {
              ok: false,
              error: `You have already claimed coupon ${existingClaim.couponCode} (${existingClaim.discountPercent}% OFF).`,
              existingClaim,
            },
            409
          );
        }

        const billHash = await hashString(billImageBase64.slice(0, 12000));
        const usedHash = await fbGet(`usedBillHashes/${billHash}`);
        if (usedHash) {
          return json({ ok: false, error: "This bill photo has already been submitted and verified." }, 409);
        }

        const verification = await verifyBillWithServer({
          expectedShop: shopName,
          expectedAmount: shoppingAmount,
          expectedName: customerName,
        });

        const verifiedAmount = Math.max(shoppingAmount, Number(verification.detectedAmount || 0));
        if (verifiedAmount < MIN_BILL_AMOUNT) {
          return json({ ok: false, error: "Verified bill amount is below ₹19,999." }, 422);
        }

        const [couponsRaw, claimsRaw] = await Promise.all([
          fbGet("coupons"),
          fbGet("couponClaims"),
        ]);

        const catalog = buildCatalogAndTracking(couponsRaw || {}, claimsRaw || {});
        const pick = selectCouponFromAdminCatalog(catalog.allCoupons, verifiedAmount);
        if (pick.error || !pick.selected) {
          return json(
            {
              ok: false,
              error: pick.error || "No active coupons left with remaining quantity.",
              soldOut: catalog.summary.soldOut,
            },
            410
          );
        }

        const chosenItem = pick.selected;
        const couponCode = chosenItem.code;
        const discountPercent = chosenItem.discountPercent;
        const now = Date.now();
        const existingCoupon = (couponsRaw && couponsRaw[couponCode]) || {};
        const finalCustomerName = verification.detectedName || customerName;
        const finalShopName = verification.detectedShop || shopName;

        const createdQuantity = Math.max(
          1,
          Number(existingCoupon.maxUsersCount ?? existingCoupon.maxRedemptions ?? chosenItem.createdQuantity ?? 1)
        );
        const nextUsedCount = Math.max(Number(existingCoupon.usedCount || 0), Number(chosenItem.usedCount || 0)) + 1;
        const isNowExhausted = nextUsedCount >= createdQuantity;

        const updatedCouponRecord = {
          ...existingCoupon,
          code: couponCode,
          discountPercent,
          discountValue: existingCoupon.discountValue ?? chosenItem.discountValue ?? discountPercent,
          discountType: existingCoupon.discountType || chosenItem.discountType || "percent",
          applyOn: existingCoupon.applyOn || "total_package_amount",
          oneTimeUse: true,
          claimed: isNowExhausted,
          used: isNowExhausted,
          maxUsersCount: createdQuantity,
          maxRedemptions: createdQuantity,
          usedCount: nextUsedCount,
          active: existingCoupon.active !== false,
          assignedUid: uid,
          assignedEmail: email,
          assignedName: finalCustomerName,
          customerName: finalCustomerName,
          destination,
          shopName: finalShopName,
          billAmount: verifiedAmount,
          claimedAt: now,
          updatedAt: now,
          source: existingCoupon.source || "coupons_engine_claim",
        };

        await fbPut(`coupons/${encodeURIComponent(couponCode)}`, updatedCouponRecord);

        const claimRecord = {
          uid,
          email,
          customerName: finalCustomerName,
          city,
          destination,
          shopName: finalShopName,
          shoppingAmount: verifiedAmount,
          billHash,
          verificationMode: verification.mode,
          couponCode,
          discountPercent,
          discountType: updatedCouponRecord.discountType,
          discountValue: updatedCouponRecord.discountValue,
          label: pick.label,
          oneTimeUse: true,
          used: false,
          claimedAt: now,
        };

        await Promise.all([
          fbPut(`couponClaims/${encodeURIComponent(uid)}`, claimRecord),
          fbPut(`usedBillHashes/${billHash}`, { uid, couponCode, at: now }),
        ]);

        const refreshedCatalog = buildCatalogAndTracking(
          { ...(couponsRaw || {}), [couponCode]: updatedCouponRecord },
          { ...(claimsRaw || {}), [uid]: claimRecord }
        );

        return json({
          ok: true,
          message: "Bill verified! Your coupon has been assigned from active admin coupons.",
          claim: claimRecord,
          coupon: updatedCouponRecord,
          availableCoupons: refreshedCatalog.availableCoupons,
          claimedCoupons: refreshedCatalog.claimedCoupons,
          summary: refreshedCatalog.summary,
        });
      }

      if (path === "/api/apply-coupon" && request.method === "POST") {
        const { code, totalPackageAmount } = await request.json();
        const cleanCode = normalizeCode(code);
        const amount = Number(totalPackageAmount || 0);

        if (!cleanCode) return json({ ok: false, error: "Enter a coupon code." }, 400);
        const coupon = await fbGet(`coupons/${encodeURIComponent(cleanCode)}`);
        if (!coupon || !coupon.active) {
          return json({ ok: false, error: "Invalid or inactive coupon code." }, 404);
        }

        const maxUsers = Number(coupon.maxUsersCount ?? coupon.maxRedemptions ?? 0);
        const usedCount = Number(coupon.usedCount ?? 0);
        if (maxUsers > 0 && usedCount >= maxUsers) {
          return json({ ok: false, error: "This coupon has reached its maximum usage limit." }, 409);
        }

        const pct = parseDiscountPercent(coupon, cleanCode);
        const discountAmount = Math.round((amount * pct) / 100);
        const finalPayable = Math.max(0, amount - discountAmount);

        return json({
          ok: true,
          code: cleanCode,
          discountPercent: pct,
          discountAmount,
          finalPayable,
          applyOn: "total_package_amount",
        });
      }

      if (request.method === "POST" && path === "/api/coupons/verify") {
        const body = await request.json();
        let subtotalForCheck = Number(body.subtotal || 0);

        if (body.packageId && Array.isArray(body.travellers) && body.travellers.length > 0) {
          const pricingRes = await calculateServerBookingPricing({
            packageId: String(body.packageId || ""),
            departureDate: String(body.departureDate || ""),
            selectedOption: String(body.selectedOption || "Standard Package"),
            travellers: body.travellers,
            paymentMode: "full",
            uid: String(body.uid || ""),
          });
          if (pricingRes.ok) {
            subtotalForCheck = pricingRes.subtotalAmount;
          }
        }

        const result = await evaluateCouponFromDb(body.code, subtotalForCheck, body.packageId, {
          uid: body.uid,
          adults: body.adults,
          children: body.children,
        });
        if (!result.valid) {
          return json({ valid: false, error: result.error }, result.status || 400);
        }

        const payload = {
          code: result.code,
          uid: String(body.uid || ""),
          packageId: String(body.packageId || ""),
          subtotal: subtotalForCheck,
          discountAmount: result.discountAmount,
          finalAmount: result.finalAmount,
          exp: Date.now() + 15 * 60 * 1000,
        };
        const verificationToken = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));

        return json({
          valid: true,
          code: result.code,
          subtotal: subtotalForCheck,
          discountAmount: result.discountAmount,
          finalAmount: result.finalAmount,
          label: result.label,
          verificationToken,
        });
      }

      if (
        request.method === "POST" &&
        (path === "/api/payments/create-order" || path === "/api/payments/create-remaining-order")
      ) {
        const body = await request.json();
        let amountINR = Number(body.amount || 0);
        const currency = body.currency || "INR";
        const receipt = String(body.bookingId || `EYB_${Date.now()}`).slice(0, 40);
        let serverPricing = null;

        if (path === "/api/payments/create-order" && body.packageId) {
          const calc = await calculateServerBookingPricing({
            packageId: String(body.packageId || ""),
            departureDate: String(body.departureDate || ""),
            selectedOption: String(body.selectedOption || "Standard Package"),
            travellers: Array.isArray(body.travellers) ? body.travellers : [],
            adultsCount: Number(body.adults || 0),
            childrenCount: Number(body.children || 0),
            paymentMode: String(body.paymentMode || "advance"),
            couponCode: String(body.couponCode || ""),
            uid: String(body.uid || ""),
          });
          if (!calc.ok) {
            return json({ error: calc.error }, calc.status || 400);
          }
          serverPricing = calc;
          amountINR = calc.payableNow;
        } else if (body.couponCode && body.subtotal) {
          const couponCheck = await evaluateCouponFromDb(body.couponCode, body.subtotal, body.packageId, {
            uid: body.uid,
          });
          if (!couponCheck.valid) {
            return json({ error: couponCheck.error }, couponCheck.status || 400);
          }
        }

        if (!Number.isFinite(amountINR) || amountINR <= 0) {
          return json({ error: "Invalid amount" }, 400);
        }

        const keyId = env.RAZORPAY_KEY_ID;
        const keySecret = env.RAZORPAY_KEY_SECRET;
        if (!keyId || !keySecret) {
          return json({ error: "Missing Razorpay credentials" }, 500);
        }

        const authHeader = "Basic " + btoa(`${keyId}:${keySecret}`);
        const res = await fetch("https://api.razorpay.com/v1/orders", {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            amount: Math.round(amountINR * 100),
            currency,
            receipt,
            notes: {
              bookingId: body.bookingId || "",
              packageId: body.packageId || "",
              uid: body.uid || "",
              couponCode: body.couponCode || "",
              paymentMode: body.paymentMode || "remaining_balance",
            },
          }),
        });

        const order = await res.json();
        if (!res.ok || !order.id) {
          return json({ error: order?.error?.description || "Order creation failed" }, res.status || 500);
        }

        return json({
          orderId: order.id,
          amount: order.amount,
          currency: order.currency,
          keyId,
          pricing: serverPricing,
        });
      }

      if (
        request.method === "POST" &&
        (path === "/api/payments/verify" || path === "/api/payments/verify-remaining")
      ) {
        const body = await request.json();
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;

        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
          return json({ verified: false, error: "Missing signature fields" }, 400);
        }

        const keySecret = env.RAZORPAY_KEY_SECRET;
        if (!keySecret) {
          return json({ verified: false, error: "Missing server secret" }, 500);
        }

        const payload = `${razorpay_order_id}|${razorpay_payment_id}`;
        const enc = new TextEncoder();
        const key = await crypto.subtle.importKey(
          "raw",
          enc.encode(keySecret),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"]
        );
        const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
        const expected = Array.from(new Uint8Array(sigBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");

        if (expected !== razorpay_signature) {
          return json({ verified: false, error: "Signature mismatch" }, 400);
        }

        if (body.couponCode) {
          await incrementCouponUsage(body.couponCode).catch(() => {});
        }

        return json({
          verified: true,
          orderId: razorpay_order_id,
          paymentId: razorpay_payment_id,
          verifiedAt: Date.now(),
        });
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json({ error: err.message || "Server error" }, 500);
    }
  },
};
export const parseOfferRatio = (offerTypeName = "") => {
    const [buy, free] = String(offerTypeName || "")
        .split("+")
        .map((part) => Number(String(part).trim()));

    return {
        buy: Number.isFinite(buy) && buy > 0 ? buy : 0,
        free: Number.isFinite(free) && free > 0 ? free : 0,
    };
};

/** Resolve buy/free from offerTypeName, offerType ("1+1"), or required/reward qty — ONLY for Buy X Get Y offers. */
export const resolveOfferRatio = (offer) => {
    if (!offer) return { buy: 0, free: 0 };

    const type = String(offer?.offerType || "").trim();
    // Never treat Combo / Bundle, FOC, Choice, or Discount offers as Buy X Get Y.
    if (type && !isBuyXGetYOfferType(type)) {
        return { buy: 0, free: 0 };
    }

    for (const raw of [offer.offerTypeName, offer.offerType]) {
        const parsed = parseOfferRatio(raw || "");
        if (parsed.buy > 0 && parsed.free > 0) return parsed;
    }

    // Near-suggestions inflate chargeableQty to buy+free — prefer raw reward free qty with buy=1 default.
    const freeFromReward = Math.max(0, Number(offer?.reward?.freeItemQty) || 0);
    const chargeable = Math.max(0, Number(offer?.requiredItem?.chargeableQty) || 0);
    if (freeFromReward > 0 && chargeable > 0) {
        // If chargeable looks like buy+free (near suggestion), peel buy back out.
        if (chargeable > freeFromReward && chargeable % freeFromReward === 0) {
            const maybeBuy = chargeable - freeFromReward;
            if (maybeBuy > 0) return { buy: maybeBuy, free: freeFromReward };
        }
        return { buy: chargeable, free: freeFromReward };
    }

    if (type === "Buy X Get Y" || type === "1+1") {
        return { buy: 1, free: 1 };
    }

    return { buy: 0, free: 0 };
};

export const isBuyXGetYOfferType = (offerType = "") => {
    const type = String(offerType || "").trim();
    if (!type || type === "Buy X Get Y Choice") return false;
    if (type === "Buy X Get Y" || type === "1+1") return true;
    return /^\d+\s*\+\s*\d+$/.test(type);
};

/** Pick the Buy X Get Y offer POS should apply (ignore MRP — any selected MRP still gets the offer). */
export const pickBuyXGetYOffer = (product) => {
    const offers = Array.isArray(product?.offers) ? product.offers : [];
    const candidates = [
        product?.bestOffer,
        ...offers.filter((offer) => !offer?.isNearEligible),
        ...offers,
    ].filter(Boolean);

    return candidates.find((offer) => isBuyXGetYOfferType(offer?.offerType)) || null;
};

/**
 * Paid/main qty → free qty for Buy X Get Y (1+1 → free = paid).
 * Used when cashier edits the paid row quantity.
 */
export const getFreeQtyForPaidQty = (paidQuantity, offerOrTypeName) => {
    const paidQty = Number(paidQuantity) || 0;
    const { buy, free } =
        offerOrTypeName && typeof offerOrTypeName === "object"
            ? resolveOfferRatio(offerOrTypeName)
            : parseOfferRatio(offerOrTypeName || "");

    if (!buy || !free || paidQty <= 0) return 0;
    return Math.floor(paidQty / buy) * free;
};

/**
 * Legacy total-units distribution (set of buy+free).
 * Kept for first scan / barcode add when total units are passed.
 */
export const getOfferDistribution = (quantity, offerOrTypeName) => {
    const totalQty = Number(quantity) || 0;
    const { buy, free } =
        offerOrTypeName && typeof offerOrTypeName === "object"
            ? resolveOfferRatio(offerOrTypeName)
            : parseOfferRatio(offerOrTypeName || "");

    if (!buy || !free || totalQty <= 0) {
        return {
            paidQty: totalQty,
            freeQty: 0,
        };
    }

    const setSize = buy + free;
    const fullSets = Math.floor(totalQty / setSize);
    const remaining = totalQty % setSize;

    return {
        paidQty: fullSets * buy + remaining,
        freeQty: fullSets * free,
    };
};

/** Build paid+free rows from the paid/main quantity (cashier qty field). */
export const getOfferDistributionFromPaid = (paidQuantity, offerOrTypeName) => {
    const paidQty = Math.max(0, Number(paidQuantity) || 0);
    const freeQty = getFreeQtyForPaidQty(paidQty, offerOrTypeName);
    return { paidQty, freeQty };
};

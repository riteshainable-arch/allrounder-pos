export const parseOfferRatio = (offerTypeName = "") => {
    const [buy, free] = offerTypeName.split("+").map(Number);

    return {
        buy: buy || 0,
        free: free || 0,
    };
};

/** `quantity` is the paid/main qty. Free qty follows the buy+free ratio (e.g. 1+1 → free = paid). */
export const getOfferDistribution = (quantity, offerTypeName) => {
    const paidQty = Number(quantity) || 0;
    const { buy, free } = parseOfferRatio(offerTypeName);

    if (!buy || !free || paidQty <= 0) {
        return {
            paidQty,
            freeQty: 0,
        };
    }

    return {
        paidQty,
        freeQty: Math.floor(paidQty / buy) * free,
    };
};
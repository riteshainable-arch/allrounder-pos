import { useEffect, useMemo, useRef, useState } from "react";
import { IconButton, Rating, Tooltip, Typography } from "@mui/material";
import KitModal from "../../../../kit/components/KitModal";
import KitButton from "../../../../kit/components/KitButton/KitButton";
import KitTextField from "../../../../kit/components/KitTextField/KitTextField";
import {
    priceFinalAmountFormat,
    priceFormat,
    roundToDecimals,
    roundToWholeRupee,
    sanitizeWholeRupeeInput,
} from "../../../../kit/utils/priceFormat";
import { paymentMethodConst } from "../../../../kit/configs/general";
import { API_VERSION } from "../../../../kit/hooks/data/fetchers";
import API from "../../../../kit/hooks/data/services/axiosService";
import ShortcutBadge from "./ShortcutBadge";
import CloseIcon from "@mui/icons-material/Close";
import { useValidateCoupon } from "../../../../kit/hooks/data/coupon";
import { useGlobalCouponEvaluate } from "../../../../kit/hooks/data/globalCoupon";
import KitShow from "../../../../kit/components/KitShow/KitShow";
import SchemeModal from "./SchemeModal";
import { format } from "date-fns";
import KitIcon from "../../../../kit/components/KitIcon/KitIcon";
import WheelCouponPanel from "./WheelCouponPanel";
import WheelTicketModal from "./WheelTicketModal";
import { toast } from "react-toastify";

const createDefaultPaymentRows = (netPayable) => {
    const due = roundToWholeRupee(Math.max(0, Number(netPayable || 0)));
    return [
    {
        id: 1,
        mode: paymentMethodConst.CASH,
        amount: due > 0 ? due : "",
    },
    {
        id: 2,
        mode: paymentMethodConst.UPI,
        amount: "",
    },
    {
        id: 3,
        mode: paymentMethodConst.CREDIT_CARD,
        amount: "",
    },
    {
        id: 4,
        mode: paymentMethodConst.AMEX_SODEXO,
        amount: "",
    },
];
};

const baseChargedUnitPrice = (item) => {
    if (item.isOfferItem || item.isOfferFreeItem) return 0;
    if (item.schemeAdds || item.schemeUnitPrice != null) {
        return roundToDecimals(item.originalSalePrice ?? item.latestSalePrice ?? item.salePrice ?? item.price ?? 0);
    }
    const qty = Number(item.quantity || 0);
    const lineTotal = Number(item.totalPrice);
    if (qty > 0 && Number.isFinite(lineTotal)) return roundToDecimals(lineTotal / qty);
    return roundToDecimals(item.latestSalePrice ?? item.salePrice ?? item.price ?? 0);
};

// Evaluate must see original sale prices on scheme lines (not ₹0), otherwise free slabs cannot be priced.
const chargedUnitPrice = (item) => baseChargedUnitPrice(item);

const schemeGiftQtyOf = (item) =>
    Object.values(item.schemeAdds || {}).reduce((sum, q) => sum + (Number(q) || 0), 0);

const schemeAwareLineTotal = (item) => {
    if (item.isOfferItem || item.isOfferFreeItem) return 0;
    const qty = Number(item.quantity || 0);
    if (qty <= 0) return 0;
    const unit = baseChargedUnitPrice(item);
    const schemeAddQty = schemeGiftQtyOf(item);
    if (schemeAddQty <= 0 && item.schemeUnitPrice == null) return unit * qty;
    const originalQty = item.schemeAdds ? Math.max(0, Number(item.schemeBaseQty) || 0) : qty;
    const schemeUnit = item.schemeUnitPrice != null ? Number(item.schemeUnitPrice) : originalQty <= 0 ? 0 : unit;
    const giftQty = Math.min(qty, schemeAddQty || Math.max(0, qty - originalQty));
    const paidQty = Math.max(0, qty - giftQty);
    return paidQty * unit + giftQty * (Number.isFinite(schemeUnit) ? schemeUnit : 0);
};

const buildCouponItems = (cartRows) =>
    cartRows.map((item) => ({
        itemCode: item.itemCode || item.productCode,
        itemName: item.productName || item.itemName,
        qty: Number(item.quantity || 0),
        mrp: roundToDecimals(item.latestMRP ?? item.mrp ?? 0),
        salePrice: chargedUnitPrice(item),
        isOfferFreeItem: Boolean(item.isOfferItem || item.isOfferFreeItem),
    }));

const itemCodeKey = (item) => String(item?.itemCode || item?.productCode || "").trim().toLowerCase();

const appliedSchemeChecksFrom = (schemes) =>
    (Array.isArray(schemes) ? schemes : [])
        .filter((scheme) => scheme.status === "APPLIED")
        .map((scheme) => ({
            id: Number(scheme.id),
            schemeName: scheme.schemeName,
            schemeType: scheme.schemeType,
            minBillAmount: Number(scheme.minBillAmount || 0),
            appliedQty: Number(scheme.appliedQty || 0),
            qtyPerSlab: Math.max(1, Number(scheme.qtyPerSlab || 1)),
        }));

// After SRN, scheme eligibility uses the amount still left on the bill.
const schemesBrokenBySrn = (checks, remainingAfterSrn) => {
    const remaining = Math.max(0, Number(remainingAfterSrn || 0));
    let balance = remaining;
    const broken = [];
    (checks || []).forEach((scheme) => {
        const minBill = Number(scheme.minBillAmount || 0);
        if (minBill <= 0) return;
        if (scheme.schemeType === "ITEM_PRICE") {
            const perSlab = Math.max(1, Number(scheme.qtyPerSlab || 1));
            const slabsNeeded = Math.max(1, Math.ceil(Number(scheme.appliedQty || 0) / perSlab));
            const unlocked = Math.floor((balance + 0.0001) / minBill);
            if (unlocked < slabsNeeded) {
                broken.push(scheme);
                return;
            }
            balance = Math.max(0, balance - slabsNeeded * minBill);
            return;
        }
        if (remaining + 0.0001 < minBill) broken.push(scheme);
    });
    return broken;
};

// Free scheme rows are separate from cashier-scanned paid rows. Paid same-item lines must not be
// freed by evaluate just because itemCode matches the scheme reward.
export const buildEvaluateCouponItems = (cartRows) => {
    const schemeCodes = new Set(
        cartRows.filter((row) => schemeGiftQtyOf(row) > 0).map(itemCodeKey).filter(Boolean)
    );
    return cartRows.map((item) => {
        const qty = Number(item.quantity || 0);
        const unit = chargedUnitPrice(item);
        const schemeAddQty = schemeGiftQtyOf(item);
        const code = itemCodeKey(item);
        const base = {
            id: item.id,
            itemCode: item.itemCode || item.productCode,
            inventoryPriceLayerId: item.inventoryPriceLayerId,
            itemName: item.productName || item.itemName,
            qty,
            mrp: roundToDecimals(item.latestMRP ?? item.mrp ?? 0),
            // Send original sale price so backend can apply the scheme unit (₹0 for free).
            salePrice: unit,
            originalSalePrice: unit,
            isOfferFreeItem: Boolean(item.isOfferItem),
        };
        if (schemeAddQty > 0 || item.isBillingSchemeItem) {
            return {
                ...base,
                isBillingSchemeItem: true,
                billingSchemeId: item.schemeAdds ? Number(Object.keys(item.schemeAdds)[0]) : item.billingSchemeId,
            };
        }
        if (code && schemeCodes.has(code)) {
            return {
                ...base,
                isBillingSchemeItem: false,
                // Keep paid scanned same-item qty out of ITEM_PRICE allocation.
                excludeFromItemScheme: true,
            };
        }
        return {
            ...base,
            isBillingSchemeItem: false,
        };
    });
};

export default function PaymentCollectionModal({
    open,
    onClose,
    customerName,
    invoiceTotal,
    discount,
    loyaltyRedeemPoints = 0,
    loyaltyRedeemDiscount = 0,
    netPayable,
    onGenerateInvoice,
    isSaving,
    customerPhone = "",
    rating = 0,
    onRatingChange,
    remark = "",
    onRemarkChange,
    cartRows = [],
    storeId,
    onSyncSchemeItems,
    onApplySchemePrices,
    appliedSchemes = [],
    onAppliedSchemesChange,
    onEnsureWheelItem,
    onClearWheel,
    onWheelPicked,
    wheelSelection = null,
}) {
    const cashRef = useRef(null);
    const upiRef = useRef(null);
    const cardRef = useRef(null);
    const amexSodexoRef = useRef(null);
    const srnRef = useRef(null);
    const couponRef = useRef(null);
    const viewSchemeRef = useRef(null);
    const schemeEvaluationRequestRef = useRef(0);
    const couponValidationRequestRef = useRef(0);

    const [paymentRows, setPaymentRows] = useState(createDefaultPaymentRows(netPayable));
    const [srnAmount, setSrnAmount] = useState(0);
    const [srnInputValue, setSrnInputValue] = useState("");
    const [couponInputValue, setCouponInputValue] = useState("");
    const [couponValidation, setCouponValidation] = useState(null);
    const [couponMessage, setCouponMessage] = useState("");
    const [couponMessageIsError, setCouponMessageIsError] = useState(false);
    const [showWheelTicket, setShowWheelTicket] = useState(false);
    const [srnAdjustmentInput, setSrnAdjustmentInput] = useState("");
    const [walletDetails, setWalletDetails] = useState(null);
    const [srnLookupLoading, setSrnLookupLoading] = useState(false);
    const [srnLookupError, setSrnLookupError] = useState("");
    const [srnAdjustmentError, setSrnAdjustmentError] = useState("");
    const [showSchemeDialog, setShowSchemeDialog] = useState(false);
    const [schemeIds, setSchemeIds] = useState([]);
    const [draftSchemeIds, setDraftSchemeIds] = useState([]);
    const [totalSchemeDiscount, setTotalSchemeDiscount] = useState(null);
    // Invoice total after scheme prices and bill discounts (before loyalty, coupon and SRN).
    // Cash is taken from this, so the amount collected matches the printed net payable.
    const [schemePayable, setSchemePayable] = useState(null);
    // What the server evaluated for the chosen offer. It is sent with the bill so the discount is
    // recorded: item offers as tagged lines at the offer price, bill offers as `billingSchemeIds`.
    const [schemeBill, setSchemeBill] = useState(null);
    const [schemeEvaluationError, setSchemeEvaluationError] = useState("");
    const [appliedSchemeChecks, setAppliedSchemeChecks] = useState([]);
    const [srnSchemeAlert, setSrnSchemeAlert] = useState("");

    const { globalCouponEvaluate, isGlobalCouponEvaluate } = useGlobalCouponEvaluate();
    const { validateCoupon, isValidateCoupon } = useValidateCoupon();
    const couponItems = useMemo(() => buildCouponItems(cartRows), [cartRows]);
    const couponDiscountAmount = Number(couponValidation?.discountAmount || 0);
    // A wheel-ticket coupon is shown as "Wheel", separate from a normal coupon.
    const isWheelApplied = Boolean(couponValidation?.isValid && couponValidation?.wheelTicketNo);
    const schemeDiscountAmount = Number(totalSchemeDiscount || 0);
    // With a scheme evaluation, collect what the invoice will actually total.
    // The cart's own price can sit above that (the bill stores the evaluated sale price).
    const amountDueBeforeCoupon =
        schemePayable != null
            ? Math.max(0, Number(schemePayable) - Number(loyaltyRedeemDiscount || 0))
            : Number(netPayable || 0);
    const payableBeforeRounding = Math.max(0, amountDueBeforeCoupon - couponDiscountAmount);
    const payableAfterDiscounts = roundToWholeRupee(payableBeforeRounding);
    const paymentAdjustmentsRef = useRef({ couponDiscountAmount, srnAmount });
    paymentAdjustmentsRef.current = { couponDiscountAmount, srnAmount };
    // Invoice subtracts SRN in paise, then rounds once. Cash must follow that same payable.
    const amountAfterSrn = Math.max(0, payableBeforeRounding - Number(srnAmount || 0));
    const collectionPayable = useMemo(
        () => roundToWholeRupee(amountAfterSrn),
        [amountAfterSrn]
    );
    const roundedOffAmount = roundToDecimals(collectionPayable - amountAfterSrn);

    // Cart total after scheme-aware pricing (free scheme qty does not inflate payable).
    const rowsTotal = (rows) => rows.reduce((sum, item) => sum + schemeAwareLineTotal(item), 0);

    const resetState = () => {
        onSyncSchemeItems?.([]);
        schemeEvaluationRequestRef.current += 1;
        couponValidationRequestRef.current += 1;
        setPaymentRows(createDefaultPaymentRows(netPayable));
        setSrnAmount(0);
        setSrnInputValue("");
        setCouponInputValue("");
        setCouponValidation(null);
        setCouponMessage("");
        setCouponMessageIsError(false);
        setSrnAdjustmentInput("");
        setWalletDetails(null);
        setSrnLookupError("");
        setSrnLookupLoading(false);
        setSchemeIds([]);
        setDraftSchemeIds([]);
        setTotalSchemeDiscount(null);
        setSchemePayable(null);
        setSchemeBill(null);
        setSchemeEvaluationError("");
        setAppliedSchemeChecks([]);
        setSrnSchemeAlert("");
    };

    const toggleSchemeDialog = () => setShowSchemeDialog(!showSchemeDialog);

    const handleViewSchemes = () => {
        setDraftSchemeIds(schemeIds);
        setShowSchemeDialog(true);
    };

    const handleApplySchemeSelection = async (selectedIds, selectedSchemes = []) => {
        // Several offers can apply on one bill: item offers, and bill discounts stacked one after the other.
        const nextSchemeIds = [...new Set(selectedIds.map(Number))];
        setSchemeIds(nextSchemeIds);
        setTotalSchemeDiscount(null);
        setSchemeBill(null);
        setSchemeEvaluationError("");

        const requestId = ++schemeEvaluationRequestRef.current;
        // Item offers add their item to the bill when it is not there yet (or one more quantity when it is).
        const evaluationRows = onSyncSchemeItems
            ? await onSyncSchemeItems(
                  selectedSchemes.map((scheme) => ({
                      schemeId: Number(scheme.id),
                      autoAddItems: scheme?.autoAddItems?.length
                          ? scheme.autoAddItems
                          : scheme?.items?.[0]
                            ? [{ ...scheme.items[0], qty: scheme.eligibleQty || 1 }]
                            : [],
                  }))
              )
            : cartRows;
        // Remember the picked offers on the billing screen so they survive closing this popup.
        onAppliedSchemesChange?.(
            selectedSchemes.map((scheme) => ({
                id: scheme.id,
                schemeName: scheme.schemeName,
                schemeCode: scheme.schemeCode,
                schemeType: scheme.schemeType,
                eligibleQty: scheme.eligibleQty,
                autoAddItems: scheme.autoAddItems || [],
                items: scheme.items || [],
            }))
        );
        const estimatedNetPayable = Math.max(
            0,
            Number(netPayable || 0) + rowsTotal(evaluationRows) - rowsTotal(cartRows)
        );
        try {
            const response = await globalCouponEvaluate({
                storeId,
                cartItems: buildEvaluateCouponItems(evaluationRows),
                ...(customerPhone && { customerPhone }),
                ...(nextSchemeIds.length > 0 && { schemeIds: nextSchemeIds }),
                date: format(new Date(), "yyyy-MM-dd"),
            });

            if (requestId !== schemeEvaluationRequestRef.current) return;

            const rawSchemeDiscount = Number(response?.data?.totalSchemeDiscount ?? 0);
            const schemeDiscount = Number.isFinite(rawSchemeDiscount)
                ? Math.max(0, rawSchemeDiscount)
                : 0;
            const { couponDiscountAmount: currentCouponDiscount, srnAmount: currentSrnAmount } =
                paymentAdjustmentsRef.current;
            setTotalSchemeDiscount(schemeDiscount);
            const evaluation = response?.data ?? {};
            const rawPayable = Number(evaluation.payableAfterSchemes);
            const payableKnown = Number.isFinite(rawPayable);
            setSchemePayable(payableKnown ? rawPayable : null);
            // Write evaluated scheme unit prices (₹0 for free) back onto cart lines so Pay Amount
            // / net payable stay on the real bill, not the pre-scheme sale price.
            if (Array.isArray(evaluation.cartItems) && evaluation.cartItems.length) {
                onApplySchemePrices?.(evaluation.cartItems);
            }
            const hasItemSchemeCart =
                Number(evaluation.itemSchemeDiscount || 0) > 0 && Array.isArray(evaluation.cartItems);
            setAppliedSchemeChecks(appliedSchemeChecksFrom(evaluation.schemes));
            setSchemeBill(
                schemeDiscount > 0 || hasItemSchemeCart
                    ? {
                          // Every stacked bill discount, in the order they were taken off.
                          billingSchemeIds: (Array.isArray(evaluation.billDiscounts) ? evaluation.billDiscounts : [])
                              .map((bill) => Number(bill.schemeId))
                              .filter(Boolean),
                          cartItems: hasItemSchemeCart ? evaluation.cartItems : null,
                          // Every scheme that gave a discount, for the printed bill.
                          breakdown: (Array.isArray(evaluation.schemes) ? evaluation.schemes : [])
                              .filter((scheme) => scheme.status === "APPLIED" && Number(scheme.discountAmount) > 0)
                              .map((scheme) => ({
                                  schemeId: scheme.id,
                                  schemeName: scheme.schemeName,
                                  schemeType: scheme.schemeType,
                                  qty: Number(scheme.appliedQty || 0),
                                  discountAmount: roundToDecimals(Number(scheme.discountAmount)),
                              })),
                      }
                    : null
            );
            setPaymentRows(
                createDefaultPaymentRows(
                    payableKnown
                        ? Math.max(
                              0,
                              rawPayable -
                                  Number(loyaltyRedeemDiscount || 0) -
                                  currentCouponDiscount -
                                  currentSrnAmount
                          )
                        : Math.max(
                              0,
                              estimatedNetPayable -
                                  currentCouponDiscount -
                                  schemeDiscount -
                                  currentSrnAmount
                          )
                )
            );
            setSchemeEvaluationError("");
        } catch (error) {
            if (requestId !== schemeEvaluationRequestRef.current) return;

            const errorMessage = Array.isArray(error)
                ? error[0]?.detail || error[0]?.message
                : typeof error === "string"
                  ? error
                  : error?.response?.data?.message || error?.message;
            const { couponDiscountAmount: currentCouponDiscount, srnAmount: currentSrnAmount } =
                paymentAdjustmentsRef.current;
            setTotalSchemeDiscount(null);
            setSchemePayable(null);
            setPaymentRows(
                createDefaultPaymentRows(
                    Math.max(0, estimatedNetPayable - currentCouponDiscount - currentSrnAmount)
                )
            );
            setSchemeEvaluationError(errorMessage || "Unable to evaluate billing schemes.");
            setAppliedSchemeChecks([]);
        }
    };

    const handleRemoveScheme = async () => {
        schemeEvaluationRequestRef.current += 1;
        setSchemeIds([]);
        setDraftSchemeIds([]);
        setTotalSchemeDiscount(null);
        setSchemePayable(null);
        setSchemeBill(null);
        setSchemeEvaluationError("");
        setAppliedSchemeChecks([]);
        setSrnSchemeAlert("");

        // Take back any item the offer had added to the bill.
        onAppliedSchemesChange?.([]);
        const rowsWithoutSchemeItems = onSyncSchemeItems ? await onSyncSchemeItems([]) : cartRows;
        const estimatedNetPayable = Math.max(
            0,
            Number(netPayable || 0) + rowsTotal(rowsWithoutSchemeItems) - rowsTotal(cartRows)
        );

        const { couponDiscountAmount: currentCouponDiscount, srnAmount: currentSrnAmount } =
            paymentAdjustmentsRef.current;
        setPaymentRows(
            createDefaultPaymentRows(
                Math.max(0, estimatedNetPayable - currentCouponDiscount - currentSrnAmount)
            )
        );
    };

    const handleRemoveCoupon = () => {
        const wasWheel = Boolean(couponValidation?.wheelTicketNo || wheelSelection?.ticketNo);
        couponValidationRequestRef.current += 1;
        setCouponValidation(null);
        setCouponInputValue("");
        setCouponMessage("");
        setCouponMessageIsError(false);

        setPaymentRows(
            createDefaultPaymentRows(Math.max(0, amountDueBeforeCoupon - srnAmount))
        );
        // Wheel ticket remove → prize item + billing-screen selection clear.
        if (wasWheel) {
            onClearWheel?.();
        }
    };

    useEffect(() => {
        if (!open) {
            resetState();
        }
    }, [open]);

    // The billing screen unmounts this modal when it closes (KitShow), so the offers picked here live in the
    // billing screen (`appliedSchemes`). They stay on the bill after the popup is closed; when it is opened
    // again they are selected and evaluated afresh against the current cart.
    useEffect(() => {
        if (!open || !appliedSchemes?.length) return;
        const ids = appliedSchemes.map((scheme) => Number(scheme.id));
        setDraftSchemeIds(ids);
        handleApplySchemeSelection(ids, appliedSchemes);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    // A wheel ticket + coupon picked on the billing screen is applied as soon as Collect Payment opens.
    useEffect(() => {
        if (!open || !wheelSelection?.couponCode) return;
        handleApplyCoupon(wheelSelection.couponCode, { wheelTicketNo: wheelSelection.ticketNo });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const cashAmount = useMemo(
        () =>
            paymentRows
                .filter((row) => row.mode === paymentMethodConst.CASH)
                .reduce((sum, row) => sum + Number(row.amount || 0), 0),
        [paymentRows]
    );

    const isAutoCouponApplied = Boolean(couponValidation?.isAutoApplied);
    const hasCashPayment = cashAmount > 0;
    const hasNonCashPayment = paymentRows.some(
        (row) => row.mode !== paymentMethodConst.CASH && Number(row.amount || 0) > 0
    );
    const isCashOnlyPayment = hasCashPayment && !hasNonCashPayment;
    const hasCreditSale = paymentRows.some(
        (row) => row.mode === paymentMethodConst.CREDIT_SALE && Number(row.amount || 0) > 0
    );

    const totalReceived = useMemo(
        () => paymentRows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
        [paymentRows]
    );

    const remainingAmount = useMemo(() => {
        return Math.max(0, collectionPayable - totalReceived);
    }, [collectionPayable, totalReceived]);

    const balanceToReturn = useMemo(() => {
        if (isCashOnlyPayment) {
            return Math.max(0, cashAmount - collectionPayable);
        }

        return Math.max(0, totalReceived - collectionPayable);
    }, [isCashOnlyPayment, cashAmount, totalReceived, collectionPayable]);

    // Only cash can be handed back as change, so non-cash (UPI / card / Amex)
    // must never add up to more than what is payable.
    const nonCashReceived = totalReceived - cashAmount;
    const hasNonCashOverpayment = nonCashReceived > collectionPayable;

    const canReceivePayment = useMemo(() => {
        if (hasNonCashOverpayment) return false;
        if (collectionPayable === 0) return true;
        if (totalReceived <= 0) return false;
        if (hasCreditSale) return true;
        return totalReceived >= collectionPayable;
    }, [totalReceived, hasCreditSale, collectionPayable, hasNonCashOverpayment]);

    const canGenerateInvoice = canReceivePayment;

    const handleApplySrn = async () => {
        const trimmedValue = srnInputValue.trim();

        if (!trimmedValue) {
            setSrnLookupError("Please enter an SRN number.");
            return;
        }

        try {
            setSrnLookupLoading(true);
            setSrnLookupError("");

            const params = customerPhone ? { customerPhone } : {};
            const response = await API.get(
                `${API_VERSION}/admin/sale-return/wallet/${encodeURIComponent(trimmedValue)}`,
                params
            );
            setWalletDetails(response);
        } catch (error) {
            const errorMessage =
                error?.response?.data?.message || error?.message || "Unable to fetch SRN wallet details";
            setWalletDetails(null);
            setSrnLookupError(errorMessage);
        } finally {
            setSrnLookupLoading(false);
        }
    };

    // Cashier picked the coupon the customer won with a wheel ticket: add the prize item when it is
    // missing, then apply the coupon together with the ticket number.
    // Re-select replaces any previous wheel on this bill (old prize + coupon removed first).
    const handleWheelSelect = async ({ coupon, ticketNo, item }) => {
        setShowWheelTicket(false);
        const ticket = String(ticketNo || "").trim();
        const prizeOptions = coupon?.items?.length
            ? coupon.items
            : (coupon?.itemCodes || []).map((code) => ({ itemCode: code }));
        const prize = item?.itemCode || item?.barcodes?.length
            ? item
            : prizeOptions.length === 1
              ? prizeOptions[0]
              : null;
        if (prizeOptions.length > 1 && !prize) {
            toast.error("Select which wheel item the customer won.");
            return;
        }
        setCouponValidation(null);
        setCouponInputValue("");
        setCouponMessage("");
        setCouponMessageIsError(false);
        let rows = cartRows.filter((row) => !row.isWheelItem);
        if (prize && onEnsureWheelItem) {
            rows = (await onEnsureWheelItem(prize, ticket, coupon)) || rows;
        } else {
            onClearWheel?.();
        }
        onWheelPicked?.({ coupon, ticketNo: ticket });
        await handleApplyCoupon(coupon.code, { wheelTicketNo: ticketNo, items: buildCouponItems(rows) });
    };

    const handleApplyCoupon = async (codeOverride, options = {}) => {
        const wheelTicketNo = options?.wheelTicketNo || null;
        const requestId = ++couponValidationRequestRef.current;
        const trimmedValue = (typeof codeOverride === "string" ? codeOverride : couponInputValue).trim();
        // Wheel codes stay out of the normal coupon box — only typed coupons fill it.
        if (typeof codeOverride === "string" && !wheelTicketNo) {
            setCouponInputValue(trimmedValue);
        }

        if (!trimmedValue) {
            setCouponValidation(null);
            setCouponMessage("Please enter a coupon code.");
            setCouponMessageIsError(true);
            return;
        }

        try {
            setCouponMessage("");
            setCouponMessageIsError(false);
            const response = await validateCoupon({
                couponCode: trimmedValue,
                customerPhone,
                storeId,
                items: options?.items || buildCouponItems(cartRows),
                ...(wheelTicketNo && { wheelTicketNo }),
            });
            if (requestId !== couponValidationRequestRef.current) return;

            const validation = response?.data;

            if (!validation?.isValid) {
                setCouponValidation(null);
                if (!wheelTicketNo) setCouponInputValue(trimmedValue);
                setPaymentRows(
                    createDefaultPaymentRows(Math.max(0, amountDueBeforeCoupon - srnAmount))
                );
                setCouponMessage(
                    response?.message ||
                        validation?.errors?.[0] ||
                        "This coupon is not valid for the current cart."
                );
                setCouponMessageIsError(true);
                return;
            }

            if (wheelTicketNo) {
                setCouponInputValue("");
            }
            setCouponValidation(wheelTicketNo ? { ...validation, wheelTicketNo } : validation);
            // Wheel discount = salePrice − couponSalePrice (MRP % / sale print). May be the full sale when target is 0.
            setPaymentRows(
                createDefaultPaymentRows(
                    Math.max(
                        0,
                        amountDueBeforeCoupon - Number(validation.discountAmount || 0) - srnAmount
                    )
                )
            );
            setCouponMessage(
                wheelTicketNo
                    ? `Wheel applied (ticket ${wheelTicketNo}).`
                    : response?.message || "Coupon applied."
            );
            setCouponMessageIsError(false);
        } catch (error) {
            if (requestId !== couponValidationRequestRef.current) return;

            setCouponValidation(null);
            if (!wheelTicketNo) {
                // keep typed coupon code for retry
            } else {
                setCouponInputValue("");
            }
            setPaymentRows(
                createDefaultPaymentRows(Math.max(0, amountDueBeforeCoupon - srnAmount))
            );
            const errorMessage = Array.isArray(error)
                ? error[0]?.detail || error[0]?.message
                : typeof error === "string"
                  ? error
                  : error?.message;
            setCouponMessage(errorMessage || "Unable to validate coupon.");
            setCouponMessageIsError(true);
        }
    };

    useEffect(() => {
        if (srnAdjustmentInput === "") {
            setSrnAdjustmentError("");
            setSrnAmount(0);
            setPaymentRows(createDefaultPaymentRows(payableAfterDiscounts));
            return;
        }

        const amount = Number(srnAdjustmentInput);

        if (!Number.isFinite(amount) || amount < 0) {
            return;
        }

        const remaining = roundToDecimals(Number(walletDetails?.data?.adjustmentRemaining || 0));
        const appliedAmount = roundToDecimals(amount);
        const netAmount = roundToDecimals(payableBeforeRounding);

        if (appliedAmount > remaining + 0.001) {
            setSrnAdjustmentError(
                remaining <= 0
                    ? "No SRN adjustment remains; this balance has already been used."
                    : `Adjustment amount cannot exceed ${priceFormat(remaining)}`
            );
            setSrnAmount(0);
            setPaymentRows(createDefaultPaymentRows(payableAfterDiscounts));
            return;
        }

        if (appliedAmount > netAmount + 0.001) {
            setSrnAdjustmentError(`Adjustment amount cannot exceed Net Payable (${priceFormat(netAmount)})`);
            setSrnAmount(0);
            setPaymentRows(createDefaultPaymentRows(payableAfterDiscounts));
            return;
        }

        setSrnAdjustmentError("");
        setSrnAmount(appliedAmount);
        const payable = roundToWholeRupee(Math.max(0, netAmount - appliedAmount));
        setPaymentRows(createDefaultPaymentRows(payable));

    }, [srnAdjustmentInput, walletDetails, payableAfterDiscounts, payableBeforeRounding]);

    const updateRow = (id, value, payable = collectionPayable) => {
        const rows = [...paymentRows];
        const index = rows.findIndex((r) => r.id === id);
        if (index < 0) return;

        rows[index].amount =
            value === "" ? "" : roundToWholeRupee(Math.max(0, Number(value)));

        const toSplit = roundToWholeRupee(payable);

        const paid = (i) => roundToWholeRupee(Number(rows[i].amount || 0));
        if (index === 0) {
            const rest = Math.max(0, toSplit - paid(0));
            rows[1].amount = rest > 0 ? rest : "";
            rows[2].amount = "";
            rows[3].amount = "";
        }
        if (index > 0 && paid(0) > 0) {
            const rest = Math.max(0, toSplit - paid(1) - paid(2) - paid(3));
            rows[0].amount = rest > 0 ? rest : "";
        } else if (index === 1) {
            const rest = Math.max(0, toSplit - paid(0) - paid(1) - paid(3));
            rows[2].amount = rest > 0 ? rest : "";
        } else if (index === 2 || index === 3) {
            const rest = Math.max(0, toSplit - paid(0) - paid(2) - paid(3));
            rows[1].amount = rest > 0 ? rest : "";
        }

        setPaymentRows(rows);
    };

    const buildPaymentData = () => {
        const payments = paymentRows
            .filter((row) => Number(row.amount || 0) > 0)
            .map((row) => ({
                mode: row.mode,
                amount: roundToWholeRupee(Number(row.amount)),
            }));

        // Free / ₹0 bill (e.g. 100% wheel prize): still log a cash payment of 0.
        if (collectionPayable === 0 && payments.length === 0) {
            payments.push({
                mode: paymentMethodConst.CASH,
                amount: 0,
            });
        }

        if (srnAmount > 0 && walletDetails?.data?.srnNumber) {
            payments.push({
                paymentMode: "srn_adjustment",
                amount: Number(srnAmount),
                srnNumber: walletDetails.data.srnNumber,
            });
        }

        if (Number(loyaltyRedeemDiscount || 0) > 0) {
            payments.push({
                mode: "loyalty",
                paymentMode: "loyalty",
                amount: roundToWholeRupee(Number(loyaltyRedeemDiscount)),
                redeemedPoints: Number(loyaltyRedeemPoints || 0),
            });
        }

        const uniqueModes = [...new Set(payments.map((p) => p.mode).filter(Boolean))];
        let paymentMethod = paymentMethodConst.CASH;
        if (uniqueModes.length > 1) {
            paymentMethod = paymentMethodConst.MIXED;
        } else if (uniqueModes.length === 1) {
            paymentMethod = uniqueModes[0];
        }

        const wheelTicketNo =
            (couponValidation?.isValid && couponValidation?.wheelTicketNo) ||
            wheelSelection?.ticketNo ||
            null;
        const couponCode =
            couponValidation?.coupon?.code ||
            (wheelTicketNo ? wheelSelection?.couponCode : null) ||
            null;

        return {
            payments,
            paymentMethod,
            totalReceived: roundToWholeRupee(collectionPayable === 0 ? 0 : totalReceived),
            remainingAmount: roundToWholeRupee(remainingAmount),
            balanceToReturn: roundToWholeRupee(balanceToReturn),
            cashTendered: roundToWholeRupee(hasCashPayment ? cashAmount : 0),
            cashAmount: roundToWholeRupee(collectionPayable === 0 ? 0 : cashAmount),
            isCreditSale: hasCreditSale,
            loyaltyRedeem: Number(loyaltyRedeemPoints || 0),
            loyaltyRedeemPoints: Number(loyaltyRedeemPoints || 0),
            loyaltyRedeemed: roundToWholeRupee(Number(loyaltyRedeemDiscount || 0)),
            netPayable: roundToWholeRupee(collectionPayable),
            couponCode,
            wheelTicketNo,
            couponDiscountAmount: roundToWholeRupee(couponDiscountAmount),
            schemeDiscountAmount: roundToDecimals(schemeDiscountAmount),
            billingSchemeIds: schemeDiscountAmount > 0 ? schemeBill?.billingSchemeIds ?? [] : [],
            schemeCartItems: schemeDiscountAmount > 0 ? schemeBill?.cartItems ?? null : null,
            schemeBreakdown: schemeDiscountAmount > 0 ? schemeBill?.breakdown ?? [] : [],
        };
    };

    const adjustmentRemaining = roundToDecimals(Number(walletDetails?.data?.adjustmentRemaining || 0));
    const hasSrnAdjustmentError =
        Boolean(walletDetails) && adjustmentRemaining > roundToDecimals(payableBeforeRounding) + 0.001;
    const nextSlab = couponValidation?.nextSlab;
    const nextSlabQuantity = Number(nextSlab?.minQty || 0) - Number(couponValidation?.eligibleQty || 0);
    const nextSlabMessage =
        nextSlabQuantity > 0
            ? `Buy ${nextSlabQuantity} more eligible item${nextSlabQuantity === 1 ? "" : "s"} to unlock ${
                  nextSlab.discountType === "PERCENTAGE"
                      ? `${nextSlab.discountValue}%`
                      : priceFormat(nextSlab.discountValue || 0)
              } off.`
            : "";

    const handleGenerate = () => {
        if (
            !canGenerateInvoice ||
            isSaving ||
            isGlobalCouponEvaluate ||
            srnLookupLoading ||
            srnLookupError ||
            hasSrnAdjustmentError ||
            srnAdjustmentError
        ) {
            return;
        }
        if (srnAmount > 0 && appliedSchemeChecks.length) {
            const broken = schemesBrokenBySrn(appliedSchemeChecks, collectionPayable);
            if (broken.length) {
                const names = broken.map((scheme) => scheme.schemeName).filter(Boolean).join(", ");
                setSrnSchemeAlert(
                    `SRN Adjustment ke baad bacha amount ${priceFormat(collectionPayable)} hai. ${
                        names ? `${names} ` : "Billing scheme "
                    }is amount par eligible nahi hai. Sale Adjustment hata do, phir bill generate karo.`
                );
                return;
            }
        }
        onGenerateInvoice(buildPaymentData());
    };

    useEffect(() => {
        const netAmount = payableAfterDiscounts;
        if (!walletDetails) {
            setSrnAdjustmentInput("");
            setSrnAmount(0);
            setSrnAdjustmentError("");
            setPaymentRows(createDefaultPaymentRows(netAmount));
            return;
        }
        const remaining = roundToDecimals(Number(walletDetails?.data?.adjustmentRemaining || 0));
        if (remaining <= 0 || remaining > roundToDecimals(payableBeforeRounding) + 0.001) {
            setSrnAdjustmentInput("");
            setSrnAmount(0);
            setSrnAdjustmentError("");
            setPaymentRows(createDefaultPaymentRows(netAmount));
            return;
        }
        setSrnAdjustmentInput(String(remaining));
    }, [walletDetails, payableAfterDiscounts, payableBeforeRounding]);


    useEffect(() => {
        if (!open) return;

        const handleKeyDown = (e) => {
            const target = e.target;

            const isSrnInput = target === srnRef.current;
            const isCouponInput = target === couponRef.current;
            const isShortcutInput = isSrnInput || isCouponInput || Boolean(target?.closest?.("[data-shortcut-ignore]"));

            switch (e.key.toLowerCase()) {
                case "v":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    viewSchemeRef.current?.click();
                    return;

                case "c":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    cashRef.current?.focus();
                    return;

                case "u":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    upiRef.current?.focus();
                    return;

                case "k":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    cardRef.current?.focus();
                    return;

                case "a":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    amexSodexoRef.current?.focus();
                    return;

                case "o":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    couponRef.current?.focus();
                    return;

                case "s":
                    if (isShortcutInput) return;

                    e.preventDefault();
                    srnRef.current?.focus();
                    return;

                case "f2":
                    e.preventDefault();
                    handleGenerate();
                    return;

                case "escape":
                    e.preventDefault();
                    onClose?.();
                    return;
            }
        };

        window.addEventListener("keydown", handleKeyDown);

        return () => {
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [
        open,
        canGenerateInvoice,
        isSaving,
        paymentRows,
        netPayable,
    ]);

    const getAmountPlaceholder = (mode) =>
        mode === paymentMethodConst.CASH ? "Cash Received" : "Enter Amount";

    const summaryRow = (label, value, valueClass = "") => (
        <div className="flex items-center justify-between gap-2 py-0.5 text-xs leading-4">
            <span>{label}</span>
            <span className={`font-semibold ${valueClass}`}>{value}</span>
        </div>
    );

    return (
        <>
        <KitModal
            maxWidth="md"
            isOpen={open}
            onClose={onClose}
            title={
                <div className="min-w-0">
                    <div className="text-lg font-bold leading-tight text-third-950">Collect payment</div>
                    <div className="mt-0.5 truncate text-xs text-third-500">
                        Customer:<span className="font-semibold text-third-800 ml-1">{customerName || "Walk-in Customer"}</span>
                    </div>
                </div>
            }
            titleClass="px-4! py-2! border-b"
        >
            <div className="px-4 py-2 flex flex-col gap-1 max-h-[75vh] overflow-y-auto custom-scroll">            
                {/* <div className="rounded-xl border border-primary/20 bg-primary-hover px-3 py-1.5">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-third-500">
                                Amount Due:
                            </span>
                            <span className="text-lg font-bold leading-tight text-third-950">
                                {priceFinalAmountFormat(collectionPayable)}
                                {priceFinalAmountFormat(netPayable)}
                            </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 text-[10px]">
                            <span className="text-third-500">Invoice Total:</span>
                            <span className="font-semibold text-third-800">{priceFormat(invoiceTotal)}</span>
                        </div>
                    </div>

                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0 border-t border-primary/10 pt-1 text-[10px] leading-tight text-third-500">
                        <span>
                            Discount: <strong className="text-third-800">{priceFormat(discount)}</strong>
                        </span>

                        {Number(loyaltyRedeemDiscount) > 0 && (
                            <span className="text-green-700">
                                Loyalty: <strong>−{priceFormat(loyaltyRedeemDiscount)}</strong>
                            </span>
                        )}
                    </div>
                </div> */}

                <div className="rounded-xl border border-app-border bg-reverse p-3 py-1.5! pr-5!">
                    <div className="mb-3 flex items-center justify-between gap-2">
                        <div>
                            <Typography className="font-bold! text-third-950!">Payment details</Typography>
                            <div className="text-xs text-third-500">Enter the amount received for each method</div>
                        </div>
                        <div className="relative">
                            <ShortcutBadge shortcut="v" className="top-0 -right-4!" />
                            <KitButton ref={viewSchemeRef} variant="contained" className="w-auto!" size="small" onClick={handleViewSchemes}>
                                View Schemes{schemeIds.length > 0 ? ` (${schemeIds.length})` : ""}
                            </KitButton>
                        </div>
                    </div>

                    <div className="flex flex-col gap-2">
                        {paymentRows.map((row) => (
                            <div key={row.id} className="relative flex items-center gap-3 rounded-lg border border-app-border bg-app-paper px-3 py-2">
                                {row.mode === paymentMethodConst.CASH && (
                                    <ShortcutBadge shortcut="C" className="top-0 -right-4!" />
                                )}
                                {row.mode === paymentMethodConst.UPI && (
                                    <ShortcutBadge shortcut="U" className="top-0 -right-4!" />
                                )}
                                {row.mode === paymentMethodConst.CREDIT_CARD && (
                                    <ShortcutBadge shortcut="K" className="top-0 -right-4!" />
                                )}
                                {row.mode === paymentMethodConst.AMEX_SODEXO && (
                                    <ShortcutBadge shortcut="A" className="top-0 -right-4!" />
                                )}
                                <div className="w-28 shrink-0">
                                    <div className="text-sm font-semibold text-third-800">
                                        {row.mode === paymentMethodConst.AMEX_SODEXO ? "Amex / Sodexo" : row.mode}
                                    </div>
                                    <div className="text-[11px] text-third-500">
                                        {row.mode === paymentMethodConst.CASH
                                            ? "Cash received"
                                            : row.mode === paymentMethodConst.UPI
                                                ? "Digital payment"
                                                : row.mode === paymentMethodConst.AMEX_SODEXO
                                                    ? "Amex card / Sodexo"
                                                    : "Card payment"}
                                    </div>
                                </div>
                                <div className="flex-1">
                                    <KitTextField
                                        inputRef={
                                            row.mode === paymentMethodConst.CASH
                                                ? cashRef
                                                : row.mode === paymentMethodConst.UPI
                                                    ? upiRef
                                                    : row.mode === paymentMethodConst.CREDIT_CARD
                                                        ? cardRef
                                                        : row.mode === paymentMethodConst.AMEX_SODEXO
                                                            ? amexSodexoRef
                                                            : null
                                        }
                                        fullWidth
                                        size="small"
                                        height="32px"
                                        type="text"
                                        inputMode="numeric"
                                        aria-label={`${row.mode} amount received`}
                                        placeholder={getAmountPlaceholder(row.mode)}
                                        placeholderFontSize={14}
                                        value={row.amount}
                                        onKeyDown={(e) => {
                                            if (
                                                e.key === "-" ||
                                                e.key === "Minus" ||
                                                e.key === "." ||
                                                e.key === "," ||
                                                e.key === "e" ||
                                                e.key === "E"
                                            ) {
                                                e.preventDefault();
                                            }
                                        }}
                                        onWheel={(e) => e.target.blur()}
                                        onChange={(e) => {
                                            updateRow(row.id, sanitizeWholeRupeeInput(e.target.value));
                                        }}
                                    />
                                </div>
                            </div>
                        ))}
                        <div className="relative flex items-center gap-3 rounded-lg border border-dashed border-app-border bg-calendar-bg px-3 py-2">
                            <ShortcutBadge shortcut="S" className="top-0 -right-4!" />
                            <div className="w-28 shrink-0">
                                <div className="text-sm font-semibold text-third-800">SRN adjustment</div>
                                <div className="text-[11px] text-third-500">Optional wallet credit</div>
                            </div>
                            <div className="flex-1 flex gap-2">
                                <KitTextField
                                    inputRef={srnRef}
                                    fullWidth
                                    size="small"
                                    height="32px"
                                    placeholder="Enter SRN Number"
                                    placeholderFontSize={14}
                                    aria-label="SRN number"
                                    value={srnInputValue}
                                    onChange={(e) => setSrnInputValue(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            if (!srnLookupLoading && srnInputValue.trim()) {
                                                handleApplySrn();
                                            }
                                        }
                                    }}
                                />
                                <KitButton
                                    variant="contained"
                                    className="w-auto"
                                    size="small"
                                    onClick={handleApplySrn}
                                    disabled={srnLookupLoading}
                                >
                                    Apply
                                </KitButton>
                            </div>
                        </div>
                        {!isWheelApplied && !wheelSelection?.ticketNo && (
                        <div className="relative flex items-center gap-3 rounded-lg border border-dashed border-app-border bg-calendar-bg px-3 py-2">
                            <ShortcutBadge shortcut="o" className="top-0 -right-4!" />
                            <div className="w-28 shrink-0">
                                <div className="text-sm font-semibold text-third-800">Coupon</div>
                                <div className="text-[11px] text-third-500">Optional discount code</div>
                            </div>
                            <div className="flex-1 flex gap-2">
                                <KitTextField
                                    inputRef={couponRef}
                                    fullWidth
                                    size="small"
                                    height="32px"
                                    placeholder="Enter Coupon"
                                    placeholderFontSize={14}
                                    aria-label="Coupon"
                                    value={couponInputValue}
                                    disabled={isAutoCouponApplied}
                                    onChange={(e) => {
                                        setCouponInputValue(e.target.value);
                                        setCouponValidation(null);
                                        setCouponMessage("");
                                        setPaymentRows(
                                            createDefaultPaymentRows(
                                                Math.max(0, amountDueBeforeCoupon - srnAmount)
                                            )
                                        );
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            if (!isValidateCoupon && !isAutoCouponApplied) {
                                                handleApplyCoupon();
                                            }
                                        }
                                    }}
                                />
                                <KitButton
                                    variant="contained"
                                    className="w-auto"
                                    size="small"
                                    onClick={handleApplyCoupon}
                                    disabled={
                                        isValidateCoupon ||
                                        isAutoCouponApplied
                                    }
                                >
                                    Apply
                                </KitButton>
                            </div>
                        </div>
                        )}
                        <WheelCouponPanel
                            customerPhone={customerPhone}
                            storeId={storeId}
                            items={couponItems}
                            appliedCode={couponValidation?.isValid ? couponValidation?.coupon?.code : ""}
                            disabled={isAutoCouponApplied}
                            isApplying={isValidateCoupon}
                            onApply={handleApplyCoupon}
                            onOpenTicket={() => setShowWheelTicket(true)}
                            appliedTicketNo={couponValidation?.isValid ? couponValidation?.wheelTicketNo : ""}
                        />
                    </div>
                </div>

                {schemeEvaluationError && (
                    <div className="pl-1 text-xs text-red-600" role="alert">
                        {schemeEvaluationError}
                    </div>
                )}
                {couponMessage && (
                    <div className={`pl-1 text-xs ${couponMessageIsError ? "text-red-600" : "text-green-700"}`}>
                        {couponMessage}
                    </div>
                )}
                {nextSlabMessage && (
                    <div className="pl-1 text-xs text-third-500">{nextSlabMessage}</div>
                )}

                {srnLookupLoading && (
                    <div className="text-xs text-third-500 pl-1">Looking up SRN wallet…</div>
                )}
                {!srnLookupLoading && srnLookupError && (
                    <div className="text-xs text-red-600 pl-1">{srnLookupError}</div>
                )}

                {walletDetails && (
                    <div className="rounded-lg border border-app-border bg-calendar-bg px-3 py-1.5">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <div className="text-sm font-semibold text-third-800">SRN Wallet Details</div>
                            <div className="flex gap-2 items-center">
                                <div className="text-xs text-third-500">{walletDetails?.data?.srnNumber || "-"}</div>
                                <IconButton
                                    size="small"
                                    onClick={() => {
                                        setSrnInputValue("");
                                        setWalletDetails(null);
                                        setSrnAmount(0);
                                        setSrnAdjustmentInput("");
                                        setSrnAdjustmentError("");
                                        setSrnLookupError("");
                                        setSrnLookupLoading(false);
                                        setPaymentRows(createDefaultPaymentRows(payableAfterDiscounts));
                                    }}
                                    className="rounded! bg-app-border! p-0.5! text-red-600! hover:bg-app-border!"
                                    aria-label="Clear SRN adjustment"
                                    title="Clear SRN adjustment"
                                >
                                    <CloseIcon className="text-lg!" />
                                </IconButton>
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[13px]">
                            <div className="flex flex-wrap items-center gap-1">
                                <span className="text-third-500">Adjustment Amount:</span>
                                <span className="font-semibold text-third-800">
                                    {priceFormat(walletDetails?.data?.adjustmentAmount || 0)}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                                <span className="text-third-500">Adjustment Used:</span>
                                <span className="font-semibold text-third-800">
                                    {priceFormat(walletDetails?.data?.adjustmentUsed || 0)}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                                <span className="text-third-500">Adjustment Remaining:</span>
                                <span className="font-semibold text-third-800">
                                    {priceFormat(walletDetails?.data?.adjustmentRemaining || 0)}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                                <span className="text-third-500">Customer:</span>
                                <span className="font-semibold text-third-800">
                                    {walletDetails?.data?.customer?.phone || "-"}
                                </span>
                            </div>
                        </div>

                        <div className="mt-2">
                            <KitTextField
                                fullWidth
                                size="small"
                                height="32px"
                                type="number"
                                label="SRN Adjustment Amount"
                                placeholder="Enter amount"
                                placeholderFontSize={14}
                                value={srnAdjustmentInput}
                                disabled
                                helperText={
                                    srnAdjustmentError ||
                                    (hasSrnAdjustmentError
                                        ? `You cannot use the SRN adjustment because the remaining amount (${priceFormat(adjustmentRemaining)}) exceeds the net payable (${priceFormat(payableBeforeRounding)}).`
                                        : "SRN adjustment amount is applied automatically.")
                                }
                                error={Boolean(srnAdjustmentError) || hasSrnAdjustmentError}
                            />
                        </div>
                    </div>
                )}

                {/* <div className="rounded-xl border border-app-border bg-reverse p-3">
                    <div className="mb-3">
                        <Typography className="font-bold! text-third-950!">
                            Store feedback
                        </Typography>

                        <div className="text-xs text-third-500">
                            Rate the visit and add an optional customer remark
                        </div>
                    </div>

                    <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
                        <div className="flex w-full shrink-0 items-center gap-4 rounded-lg border border-app-border bg-app-paper px-4 py-3 sm:w-[240px]">
                            <div className="shrink-0">
                                <div className="text-xs font-medium text-third-500">
                                    Rating
                                </div>

                                <div className="mt-1 whitespace-nowrap text-lg font-bold text-third-800">
                                    {rating || 0}/5
                                </div>
                            </div>

                            <Rating
                                value={rating}
                                precision={0.5}
                                onChange={(event, newValue) =>
                                    onRatingChange?.(newValue ?? 0)
                                }
                                size="medium"
                            />
                        </div>

                        <div className="min-w-0 flex-1">
                            <KitTextField
                                fullWidth
                                size="small"
                                placeholder="Optional feedback"
                                value={remark}
                                onChange={(event) =>
                                    onRemarkChange?.(event.target.value)
                                }
                                multiline
                                minRows={3}
                            />
                        </div>
                    </div>
                </div> */}

                <div className="rounded-lg border border-app-border bg-third-50 px-3 py-1">
                    {summaryRow(
                        "Total Bill Amount",
                        priceFormat(schemePayable != null ? schemePayable : invoiceTotal)
                    )}
                    {Number(loyaltyRedeemDiscount) > 0 &&
                        summaryRow(
                            "Loyalty Redeemed",
                            `-${priceFormat(loyaltyRedeemDiscount)}`,
                            "text-green-700!"
                        )}
                    {(couponDiscountAmount !== 0 || isWheelApplied) && (
                        <div className="flex items-center justify-between gap-2 py-0.5 text-xs leading-4">
                            <span>{isWheelApplied ? "Wheel Discount" : "Coupon Discount"}</span>
                            <div className="flex items-center gap-1">
                                <Tooltip title={isWheelApplied ? "Remove wheel (and prize item)" : "Remove applied coupon"}>
                                    <IconButton
                                        size="small"
                                        onClick={handleRemoveCoupon}
                                        aria-label="Remove applied coupon"
                                        className="rounded! p-0.5! text-red-600! hover:bg-red-50!"
                                    >
                                        <KitIcon icon="tabler:trash" className="text-sm" />
                                    </IconButton>
                                </Tooltip>
                                <span className={`font-semibold ${couponDiscountAmount >= 0 ? "text-green-700!" : "text-amber-700!"}`}>
                                    {couponDiscountAmount >= 0 ? "-" : "+"}
                                    {priceFormat(Math.abs(couponDiscountAmount))}
                                </span>
                            </div>
                        </div>
                    )}
                    {isGlobalCouponEvaluate
                        ? summaryRow("Scheme Discount", "Calculating...")
                        : schemeDiscountAmount > 0 && (
                              <div className="flex items-center justify-between gap-2 py-0.5 text-xs leading-4">
                                  <span>Scheme Discount</span>
                                  <div className="flex items-center gap-1">
                                      <Tooltip title="Remove applied scheme">
                                          <IconButton
                                              size="small"
                                              onClick={handleRemoveScheme}
                                              aria-label="Remove applied scheme"
                                              className="rounded! p-0.5! text-red-600! hover:bg-red-50!"
                                          >
                                              <KitIcon icon="tabler:trash" className="text-sm" />
                                          </IconButton>
                                      </Tooltip>
                                      <span className="font-semibold text-green-700!">
                                          -{priceFormat(schemeDiscountAmount)}
                                      </span>
                                  </div>
                              </div>
                          )}
                    {summaryRow(
                        "SRN Adjustment Amount",
                        srnAmount > 0 ? `-${priceFormat(srnAmount)}` : priceFormat(0),
                        "text-green-700!"
                    )}
                    {summaryRow(
                        roundedOffAmount < 0 ? "Rounded Off (-)" : "Rounded Off (+)",
                        priceFormat(Math.abs(roundedOffAmount))
                    )}
                    <div className="my-1 border-t border-third-200" />
                    {summaryRow(
                        "Net Payable Amount",
                        priceFinalAmountFormat(collectionPayable),
                        "text-blue-700! text-sm!"
                    )}
                    {/* {summaryRow("Total Received", priceFinalAmountFormat(totalReceived))}
                    {summaryRow(
                        "Remaining Amount",
                        priceFinalAmountFormat(remainingAmount),
                        remainingAmount > 0 ? "text-red-600!" : ""
                    )} */}

                    {balanceToReturn > 0 &&
                        summaryRow("Balance to Return", priceFinalAmountFormat(balanceToReturn), "text-green-600!")}

                    {hasNonCashOverpayment && (
                        <div className="mt-0.5 text-center text-[11px] font-semibold text-red-600">
                            UPI / Card / Amex total exceeds payable amount ({priceFinalAmountFormat(collectionPayable)})
                        </div>
                    )}

                    {canGenerateInvoice && remainingAmount === 0 && (
                        <div className="mt-0.5 text-center text-[11px] font-semibold text-green-700">
                            Ready to Generate Invoice
                        </div>
                    )}

                    {canGenerateInvoice && hasCreditSale && remainingAmount > 0 && (
                        <div className="mt-0.5 text-center text-[11px] font-semibold text-amber-700">
                            Credit Sale — Remaining {priceFinalAmountFormat(remainingAmount)}
                        </div>
                    )}
                </div>
            </div>

            <div className="px-4 py-3 pt-6 flex justify-end gap-3 border-t">
                <KitButton variant="outlined" className="w-auto" size="small" onClick={onClose}>
                    Cancel
                </KitButton>
                <div className="relative">
                    <ShortcutBadge shortcut="F2" />
                    <KitButton
                        variant="contained"
                        className="w-auto"
                        size="small"
                        disabled={
                            !canGenerateInvoice ||
                            isSaving ||
                            isGlobalCouponEvaluate ||
                            Boolean(srnLookupError) ||
                            Boolean(srnAdjustmentError) ||
                            hasSrnAdjustmentError ||
                            srnLookupLoading
                        }
                        isLoading={isSaving}
                        onClick={handleGenerate}
                    >
                        Generate Invoice
                    </KitButton>
                </div>
            </div>
        </KitModal>

        <KitShow show={showSchemeDialog}>
            <SchemeModal
                open={showSchemeDialog}
                onClose={toggleSchemeDialog}
                storeId={storeId}
                selectedSchemeIds={draftSchemeIds}
                appliedSchemes={appliedSchemes}
                onSelectionChange={setDraftSchemeIds}
                onApply={handleApplySchemeSelection}
                items={cartRows}
                customerPhone={customerPhone}
            />
        </KitShow>

        {showWheelTicket && (
            <WheelTicketModal
                open
                onClose={() => setShowWheelTicket(false)}
                customerPhone={customerPhone}
                storeId={storeId}
                items={couponItems}
                cartItemCodes={cartRows.map((row) => String(row.itemCode ?? row.productCode ?? "").trim().toLowerCase())}
                onSelect={handleWheelSelect}
            />
        )}

        <KitModal
            isOpen={Boolean(srnSchemeAlert)}
            onClose={() => setSrnSchemeAlert("")}
            maxWidth="xs"
            title="Sale Adjustment"
            content={<div className="px-4 pb-2 text-sm text-third-700">{srnSchemeAlert}</div>}
            actions={
                <KitButton variant="contained" className="w-auto" size="small" onClick={() => setSrnSchemeAlert("")}>
                    OK
                </KitButton>
            }
        />
    </>
    );
}

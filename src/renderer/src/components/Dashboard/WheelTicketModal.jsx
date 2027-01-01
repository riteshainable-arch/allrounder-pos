import { useEffect, useRef, useState } from "react";
import KitModal from "../../../../kit/components/KitModal";
import KitButton from "../../../../kit/components/KitButton/KitButton";
import KitTextField from "../../../../kit/components/KitTextField/KitTextField";
import { API_VERSION } from "../../../../kit/hooks/data/fetchers";
import API from "../../../../kit/hooks/data/services/axiosService";
import { priceFormat } from "../../../../kit/utils/priceFormat";

const VERIFY_PATH = `${API_VERSION}/admin/coupons/wheel/ticket/verify`;
const PHONE_RE = /^[0-9]{10}$/;
const TICKET_PREFIX = "TKT";

// The "TKT" prefix is shown in the field already, so the cashier only types the rest (e.g. 1021).
// A pasted full ticket number ("TKT1021") is accepted too - the prefix is stripped.
const cleanTicketSuffix = (value) =>
    // Drops a typed / pasted "TKT" or "TKT-" (and a half-deleted "TK-" / "T-" left over from backspacing the prefix).
    String(value ?? "")
        .toUpperCase()
        .replace(/\s+/g, "")
        .replace(/^(TKT|TK|T)?-*/, "");

// Real ticket numbers are TKT1021 (numeric bill no) or TKT-<billNo> (other bill formats).
const buildTicketNo = (suffix) => (suffix ? `${TICKET_PREFIX}${/^\d/.test(suffix) ? "" : "-"}${suffix}` : "");

const errorText = (error, fallback) =>
    Array.isArray(error)
        ? error[0]?.detail || error[0]?.message || fallback
        : typeof error === "string"
          ? error
          : error?.response?.data?.message || error?.message || fallback;

const itemNeedles = (item) =>
    [item?.itemCode, ...(item?.barcodes || [])].map((value) => String(value || "").trim().toLowerCase()).filter(Boolean);

const couponMatchesScan = (coupon, scan) => {
    const query = String(scan || "").trim().toLowerCase();
    if (!query) return true;
    const onItems = (coupon.items || []).some((item) => itemNeedles(item).some((needle) => needle.includes(query)));
    const onCodes = (coupon.itemCodes || []).some((code) => String(code).trim().toLowerCase().includes(query));
    return onItems || onCodes;
};

const couponPrizeItems = (coupon) => {
    if (coupon?.items?.length) return coupon.items;
    return (coupon?.itemCodes || []).map((code) => ({ itemCode: code, itemName: code, barcodes: [] }));
};

const itemMatchesScan = (item, scan) => {
    const query = String(scan || "").trim().toLowerCase();
    if (!query) return false;
    return itemNeedles(item).some((needle) => needle === query || needle.includes(query));
};

const prizeKey = (item) => String(item?.itemCode || "").trim().toLowerCase();

const discountText = (c) =>
    c?.discountType === "PERCENTAGE"
        ? `${c.discountValue}% off${c.maxDiscountAmount ? ` (max ${priceFormat(c.maxDiscountAmount)})` : ""}`
        : `${priceFormat(c?.discountValue || 0)} off`;

/**
 * Wheel coupon bill. The customer shows the wheel ticket printed with an earlier bill. The cashier enters the
 * customer number + ticket number, the server checks them (own ticket, unused, valid today) and returns every
 * wheel coupon. The wheel itself is played offline - the cashier just picks the coupon the customer won.
 */
export default function WheelTicketModal({ open, onClose, customerPhone, storeId, items, cartItemCodes = [], onSelect }) {
    const billPhone = String(customerPhone || "").trim();
    const [phone, setPhone] = useState(PHONE_RE.test(billPhone) ? billPhone : "");
    const [ticketNo, setTicketNo] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [result, setResult] = useState(null);
    const [selectedId, setSelectedId] = useState(null);
    const [selectedItemCode, setSelectedItemCode] = useState(null);
    const [prizePickerOpen, setPrizePickerOpen] = useState(false);
    const [itemScan, setItemScan] = useState("");
    const phoneRef = useRef(null);
    const ticketRef = useRef(null);

    useEffect(() => {
        if (!open) {
            setPrizePickerOpen(false);
            return;
        }
        const timer = window.setTimeout(() => {
            (PHONE_RE.test(billPhone) ? ticketRef : phoneRef).current?.focus();
        }, 80);
        return () => window.clearTimeout(timer);
    }, [open, billPhone]);

    // The collect-payment screen closes itself on Escape / generates on F2; keep those inside this dialog.
    useEffect(() => {
        if (!open) return;
        const handler = (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (prizePickerOpen) {
                    setPrizePickerOpen(false);
                    return;
                }
                onClose?.();
            } else if (e.key === "F2") {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener("keydown", handler, true);
        return () => window.removeEventListener("keydown", handler, true);
    }, [open, onClose, prizePickerOpen]);

    const verify = async () => {
        const cleanPhone = phone.trim();
        const suffix = cleanTicketSuffix(ticketNo);
        const cleanTicket = buildTicketNo(suffix);
        setResult(null);
        setSelectedId(null);
        setSelectedItemCode(null);
        setPrizePickerOpen(false);
        setItemScan("");
        if (!PHONE_RE.test(cleanPhone)) return setError("Enter the customer's 10-digit mobile number.");
        if (!cleanTicket) return setError("Enter the ticket number.");
        if (!PHONE_RE.test(billPhone)) {
            return setError("Add this customer's number on the bill first, then use the ticket.");
        }
        if (cleanPhone !== billPhone) {
            return setError(`This bill is for ${billPhone}. The ticket must belong to the same customer.`);
        }
        setLoading(true);
        setError("");
        try {
            const res = await API.post(VERIFY_PATH, {
                ticketNo: cleanTicket,
                customerPhone: cleanPhone,
                storeId,
                items,
            });
            const data = res?.data ?? null;
            setResult(data);
            const first = (data?.coupons || []).find((c) => c.isApplicable) || data?.coupons?.[0];
            setSelectedId(first ? first.id : null);
            const firstItems = couponPrizeItems(first);
            setSelectedItemCode(firstItems.length === 1 ? firstItems[0].itemCode : null);
            setPrizePickerOpen(firstItems.length > 1);
            if (!data?.coupons?.length) setError("Ticket is valid, but no wheel coupon is active right now.");
        } catch (err) {
            setError(errorText(err, "Unable to verify the ticket."));
        } finally {
            setLoading(false);
        }
    };

    const visibleCoupons = (result?.coupons || []).filter((coupon) => couponMatchesScan(coupon, itemScan));
    const selected = visibleCoupons.find((c) => c.id === selectedId) || result?.coupons?.find((c) => c.id === selectedId) || null;
    const prizeOptions = couponPrizeItems(selected);
    const selectedPrize =
        prizeOptions.find((item) => prizeKey(item) === String(selectedItemCode || "").trim().toLowerCase()) ||
        (prizeOptions.length === 1 ? prizeOptions[0] : null);

    useEffect(() => {
        const query = itemScan.trim().toLowerCase();
        if (!query || !result?.coupons?.length) return;
        const exact = result.coupons.filter((coupon) =>
            couponPrizeItems(coupon).some((item) => itemNeedles(item).some((needle) => needle === query))
        );
        if (exact.length === 1) {
            setSelectedId(exact[0].id);
            const matched = couponPrizeItems(exact[0]).filter((item) =>
                itemNeedles(item).some((needle) => needle === query)
            );
            if (matched.length === 1) setSelectedItemCode(matched[0].itemCode);
        }
    }, [itemScan, result]);

    useEffect(() => {
        if (!selected) {
            setSelectedItemCode(null);
            return;
        }
        const options = couponPrizeItems(selected);
        if (options.length === 1) {
            setSelectedItemCode(options[0].itemCode);
            return;
        }
        const query = itemScan.trim();
        const scanned = query ? options.filter((item) => itemMatchesScan(item, query)) : [];
        if (scanned.length === 1) {
            setSelectedItemCode(scanned[0].itemCode);
            return;
        }
        setSelectedItemCode((current) =>
            options.some((item) => prizeKey(item) === String(current || "").trim().toLowerCase()) ? current : null
        );
    }, [selected, itemScan]);

    const chooseCoupon = (coupon) => {
        if (!coupon) return;
        setSelectedId(coupon.id);
        setError("");
        const options = couponPrizeItems(coupon);
        if (options.length === 1) {
            setSelectedItemCode(options[0].itemCode);
            setPrizePickerOpen(false);
            return;
        }
        const keepCurrent =
            coupon.id === selectedId &&
            options.some((item) => prizeKey(item) === String(selectedItemCode || "").trim().toLowerCase());
        if (!keepCurrent) setSelectedItemCode(null);
        setPrizePickerOpen(true);
    };

    const pickPrizeItem = (item) => {
        setSelectedItemCode(item?.itemCode || null);
        setPrizePickerOpen(false);
        setError("");
    };

    const confirm = () => {
        if (!selected || !result?.ticket) return;
        if (prizeOptions.length > 1 && !selectedPrize) {
            setPrizePickerOpen(true);
            setError("Select which item the customer won.");
            return;
        }
        onSelect?.({
            coupon: selected,
            ticketNo: result.ticket.ticketNo,
            item: selectedPrize || prizeOptions[0] || null,
        });
    };

    const onTicketKeyDown = (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (!loading) verify();
        }
    };

    return (
        <KitModal
            maxWidth="sm"
            isOpen={open}
            onClose={onClose}
            title={
                <div className="min-w-0">
                    <div className="text-lg font-bold leading-tight text-third-950">Wheel coupon bill</div>
                    <div className="mt-0.5 text-xs text-third-500">
                        Customer number + ticket number, then pick the coupon the customer won.
                    </div>
                </div>
            }
            titleClass="px-4! py-2! border-b"
        >
            <div data-shortcut-ignore className="flex flex-col gap-3 px-4 py-3">
                <div className="flex items-end gap-2">
                    <div className="w-40 shrink-0">
                        <KitTextField
                            inputRef={phoneRef}
                            fullWidth
                            size="small"
                            label="Customer number"
                            placeholder="10-digit mobile"
                            value={phone}
                            onChange={(e) => {
                                setPhone(e.target.value.replace(/\D/g, "").slice(0, 10));
                                setResult(null);
                            }}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    ticketRef.current?.focus();
                                }
                            }}
                        />
                    </div>
                    <div className="min-w-0 flex-1">
                        <KitTextField
                            inputRef={ticketRef}
                            fullWidth
                            size="small"
                            label="Ticket number"
                            placeholder="TKT-1021"
                            // "TKT-" is part of the value itself, so it always shows and the cashier only types the number.
                            value={`${TICKET_PREFIX}-${ticketNo}`}
                            onChange={(e) => {
                                setTicketNo(cleanTicketSuffix(e.target.value));
                                setResult(null);
                            }}
                            onKeyDown={onTicketKeyDown}
                        />
                    </div>
                    <KitButton variant="contained" size="small" className="w-auto" disabled={loading} isLoading={loading} onClick={verify}>
                        Verify
                    </KitButton>
                </div>

                {error && (
                    <div
                        className="flex items-start gap-2 rounded-md border-2 border-red-400 bg-red-50 px-3 py-2.5 text-red-700"
                        role="alert"
                    >
                        <i className="tabler-alert-circle mt-0.5 text-lg" />
                        <div className="min-w-0">
                            <div className="text-xs font-bold uppercase tracking-wide">Ticket not accepted</div>
                            <div className="text-sm font-semibold">{error}</div>
                        </div>
                    </div>
                )}

                {result?.ticket && (
                    <div className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800">
                        Ticket <b>{result.ticket.ticketNo}</b> · Bill {result.ticket.invoiceNo} · valid today
                        {result.ticket.customerName ? ` · ${result.ticket.customerName}` : ""}
                    </div>
                )}

                {result?.coupons?.length > 0 && (
                    <div className="flex max-h-96 flex-col gap-1.5 overflow-y-auto custom-scroll">
                        <KitTextField
                            label="Item barcode"
                            placeholder="Scan barcode or type item code"
                            value={itemScan}
                            onChange={(e) => setItemScan(e.target.value)}
                            fullWidth
                            size="small"
                        />
                        <div className="text-xs font-semibold text-third-700">Wheel coupons - select the one the customer won</div>
                        {!visibleCoupons.length && (
                            <div className="text-xs text-amber-700">No wheel item matches this barcode.</div>
                        )}
                        {visibleCoupons.map((c) => {
                            const isSelected = c.id === selectedId;
                            const codes = (c.itemCodes || []).map((code) => String(code).trim().toLowerCase());
                            const inCart = codes.some((code) => cartItemCodes.includes(code));
                            const prizeItems = couponPrizeItems(c);
                            const pickedItem =
                                isSelected && prizeItems.length > 1
                                    ? prizeItems.find((item) => prizeKey(item) === prizeKey(selectedPrize))
                                    : null;
                            return (
                                <label
                                    key={c.id}
                                    className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 ${
                                        isSelected ? "border-primary bg-primary/5" : "border-app-border bg-app-paper"
                                    }`}
                                    onClick={() => chooseCoupon(c)}
                                >
                                    <input
                                        type="radio"
                                        name="wheel-coupon"
                                        className="mt-1"
                                        checked={isSelected}
                                        onChange={() => chooseCoupon(c)}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 text-sm font-semibold text-third-800">
                                            <span>{c.code}</span>
                                            <span className="truncate font-normal text-third-500">{c.name}</span>
                                        </div>
                                        <div className="text-[11px] text-third-600">
                                            {(c.items || []).map((i) => [i.itemName, ...(i.barcodes || [])].filter(Boolean).join(" · ")).join(", ")} · {discountText(c)}
                                            {c.minBillAmount ? ` · min bill ${priceFormat(c.minBillAmount)}` : ""}
                                        </div>
                                        <div className={`text-[11px] ${pickedItem || inCart ? "text-green-700" : "text-amber-700"}`}>
                                            {prizeItems.length > 1
                                                ? pickedItem
                                                    ? `Selected item: ${pickedItem.itemName || pickedItem.itemCode}`
                                                    : "This coupon has more than one item — click to pick the one the customer won"
                                                : inCart
                                                  ? "Item is on the bill"
                                                  : "Item will be added to the bill"}
                                        </div>
                                    </div>
                                </label>
                            );
                        })}
                    </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                    <KitButton variant="outlined" size="small" className="w-auto" onClick={onClose}>
                        Cancel
                    </KitButton>
                    <KitButton
                        variant="contained"
                        size="small"
                        className="w-auto"
                        disabled={!selected}
                        onClick={confirm}
                    >
                        Use selected coupon
                    </KitButton>
                </div>
            </div>
            <KitModal
                maxWidth="xs"
                isOpen={prizePickerOpen}
                onClose={() => setPrizePickerOpen(false)}
                title={
                    <div className="min-w-0">
                        <div className="text-base font-bold leading-tight text-third-950">Select the item the customer won</div>
                        <div className="mt-0.5 text-xs text-third-500">{selected?.name || selected?.code}</div>
                    </div>
                }
                titleClass="px-4! py-2! border-b"
            >
                <div className="flex flex-col gap-1.5 px-4 py-3">
                    {prizeOptions.map((item) => {
                        const isItemSelected = prizeKey(item) === prizeKey(selectedPrize);
                        return (
                            <button
                                key={item.itemCode || item.itemName}
                                type="button"
                                className={`flex w-full cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 text-left ${
                                    isItemSelected ? "border-primary bg-primary/5" : "border-app-border bg-app-paper"
                                }`}
                                onClick={() => pickPrizeItem(item)}
                            >
                                <input
                                    type="radio"
                                    name="wheel-prize-item"
                                    className="mt-1"
                                    checked={isItemSelected}
                                    readOnly
                                />
                                <div className="min-w-0 flex-1">
                                    <div className="text-sm font-semibold text-third-800">
                                        {item.itemName || item.itemCode}
                                    </div>
                                    <div className="text-[11px] text-third-500">
                                        {[item.itemCode, ...(item.barcodes || [])].filter(Boolean).join(" · ")}
                                    </div>
                                </div>
                            </button>
                        );
                    })}
                    <div className="flex justify-end pt-1">
                        <KitButton variant="outlined" size="small" className="w-auto" onClick={() => setPrizePickerOpen(false)}>
                            Cancel
                        </KitButton>
                    </div>
                </div>
            </KitModal>
        </KitModal>
    );
}

import { createContext, useCallback, useContext, useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "react-toastify";
import useUser from "../hooks/useUser";
import { Role } from "../configs/general";
import { useAppBootstrapContext } from "./AppBootstrapProvider";
import {
    DEFAULT_STORE_ID,
    runEndDaySync,
    runPeriodicSync,
    syncCustomersLocal,
    syncChangedProducts,
    syncProducts,
    syncStores,
    syncCustomers,
    PRICE_CHECK_INTERVAL_MS,
    SYNC_INTERVAL_MS,
    isPosBillUiBusy,
} from "../utils/syncOperations";

const AutoSyncContext = createContext({
    triggerEndDaySync: async () => { },
});

export const useAutoSyncContext = () => useContext(AutoSyncContext);

export default function AutoSyncProvider({ children }) {
    const userData = useUser();
    const location = useLocation();
    const { isBootstrapReady } = useAppBootstrapContext();
    const isRunningRef = useRef(false);
    const priceCheckRef = useRef(false);
    const hasSyncedCustomersRef = useRef(false);
    const hasLoggedInSyncRef = useRef(false);
    const cashierId = userData?.userId ?? userData?.id ?? null;
    const isCashier =
        String(userData?.role || "").toLowerCase() === Role.CASHIER.toLowerCase();
    const isLoggedIn = location.pathname !== "/";

    const runLoginSync = useCallback(async () => {
        if (!isCashier || !isLoggedIn || !navigator.onLine || isRunningRef.current) {
            return;
        }

        isRunningRef.current = true;
        try {
            const hasProductStamp = Boolean(window.localStorage.getItem("posProductsSyncedAt"));
            const [, productResult] = await Promise.all([
                syncStores({ storeId: DEFAULT_STORE_ID }),
                hasProductStamp
                    ? syncChangedProducts({ storeId: DEFAULT_STORE_ID })
                    : syncProducts({ storeId: DEFAULT_STORE_ID, useChunks: true }),
                syncCustomers(),
            ]);
            if (productResult?.changed || productResult?.full || (productResult?.total > 0 && !hasProductStamp)) {
                window.dispatchEvent(
                    new CustomEvent("pos-products-updated", {
                        detail: { total: productResult?.total || 0, source: "login-sync" },
                    })
                );
            }
        } catch (error) {
            console.error("Login master-data sync failed:", error);
        } finally {
            isRunningRef.current = false;
        }
    }, [isCashier, isLoggedIn, userData]);

    const runBackgroundSync = useCallback(async () => {
        if (!isCashier || !isLoggedIn || !navigator.onLine || isRunningRef.current) {
            return;
        }

        isRunningRef.current = true;
        try {
            await runPeriodicSync({
                storeId: DEFAULT_STORE_ID,
                userData,
                includeProducts: false,
            });

            if (!hasSyncedCustomersRef.current) {
                hasSyncedCustomersRef.current = true;
                await syncCustomersLocal();
            }
        } catch (error) {
            console.error("Background sync failed:", error);
            hasSyncedCustomersRef.current = false;
        } finally {
            isRunningRef.current = false;
        }
    }, [isCashier, isLoggedIn, userData]);

    const runPriceCheck = useCallback(async () => {
        if (!isCashier || !isLoggedIn || !navigator.onLine || priceCheckRef.current || isRunningRef.current) {
            return;
        }

        priceCheckRef.current = true;
        try {
            const result = await syncChangedProducts({ storeId: DEFAULT_STORE_ID });
            // DB may have updated in background; refresh search list only when cashier is idle.
            if (result?.changed && !isPosBillUiBusy()) {
                window.dispatchEvent(
                    new CustomEvent("pos-products-updated", {
                        detail: { total: result.total || 0, source: "auto-sync" },
                    })
                );
            } else if (result?.changed && isPosBillUiBusy()) {
                window.__posProductsRefreshPending = true;
            }
        } catch (error) {
            console.error("Price check failed:", error);
        } finally {
            priceCheckRef.current = false;
        }
    }, [isCashier, isLoggedIn]);

    const triggerEndDaySync = useCallback(async () => {
        if (!isCashier || !cashierId) return;

        if (!navigator.onLine) {
            toast.message("No internet connection. End-day sync will retry when online.");
            return;
        }

        if (isRunningRef.current) return;

        isRunningRef.current = true;
        try {
            const results = await runEndDaySync({
                storeId: DEFAULT_STORE_ID,
                userData,
                cashierId,
            });

            const dayCount = results.dayBills?.totalItems ?? 0;
            const invoiceCount = results.invoices?.uploaded ?? 0;
            toast.success(
                `End-day sync completed.\nDay bills: ${dayCount}\nInvoices: ${invoiceCount}`
            );
        } catch (error) {
            toast.error(error?.message || "End-day sync failed.");
        } finally {
            isRunningRef.current = false;
        }
    }, [cashierId, isCashier, userData]);

    useEffect(() => {
        if (!isBootstrapReady || !isCashier || !isLoggedIn) {
            if (!isLoggedIn) {
                hasLoggedInSyncRef.current = false;
            }
            return undefined;
        }

        if (!hasLoggedInSyncRef.current) {
            hasLoggedInSyncRef.current = true;
            void runLoginSync();
        }

        void runBackgroundSync();
        const intervalId = setInterval(runBackgroundSync, SYNC_INTERVAL_MS);
        const priceIntervalId = setInterval(runPriceCheck, PRICE_CHECK_INTERVAL_MS);

        return () => {
            clearInterval(intervalId);
            clearInterval(priceIntervalId);
        };
    }, [isBootstrapReady, isCashier, isLoggedIn, runBackgroundSync, runLoginSync, runPriceCheck]);

    return (
        <AutoSyncContext.Provider value={{ triggerEndDaySync }}>
            {children}
        </AutoSyncContext.Provider>
    );
}

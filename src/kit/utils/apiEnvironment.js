import storage from "../hooks/data/services/storage";

export const API_MODE_LIVE = "live";
export const API_MODE_LOCAL = "local";

const MODE_KEY = "posApiMode";
const LOCAL_BASE_KEY = "posLocalApiBase";
const SYNC_AT_KEY = "posProductsSyncedAt";

/** Live = build-time env (production / cloud). */
export const LIVE_API_BASE = String(import.meta.env.VITE_BASE_URL || "")
  .trim()
  .replace(/\/$/, "");

/** Default local LAN backend — editable on login UI (not from .env). */
export const DEFAULT_LOCAL_API_BASE = "http://192.168.1.35:5000/api";

/**
 * Accepts IP, host:port, or full URL → `http://…:5000/api`.
 */
export const normalizeApiBase = (raw) => {
  let value = String(raw || "").trim();
  if (!value) return DEFAULT_LOCAL_API_BASE;

  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }

  try {
    const url = new URL(value);
    if (!url.port && (url.protocol === "http:" || url.protocol === "https:")) {
      // bare host/IP → POS backend default port
      if (url.protocol === "http:") url.port = "5000";
    }
    let path = url.pathname.replace(/\/$/, "");
    if (!path || path === "/") path = "/api";
    else if (!path.endsWith("/api")) path = `${path}/api`;
    return `${url.protocol}//${url.host}${path}`.replace(/\/$/, "");
  } catch {
    return DEFAULT_LOCAL_API_BASE;
  }
};

export const getStoredApiMode = () => {
  // Default Local (LAN) until the user picks Live in settings.
  const raw = storage.getItem(MODE_KEY);
  if (raw == null || raw === "") return API_MODE_LOCAL;
  const mode = String(raw).toLowerCase();
  return mode === API_MODE_LIVE ? API_MODE_LIVE : API_MODE_LOCAL;
};

export const getStoredLocalApiBase = () =>
  normalizeApiBase(storage.getItem(LOCAL_BASE_KEY) || DEFAULT_LOCAL_API_BASE);

export const getApiBaseUrl = () => {
  if (getStoredApiMode() === API_MODE_LOCAL) return getStoredLocalApiBase();
  return LIVE_API_BASE || DEFAULT_LOCAL_API_BASE;
};

export const getApiEnvironmentSnapshot = () => ({
  mode: getStoredApiMode(),
  localBase: getStoredLocalApiBase(),
  baseUrl: getApiBaseUrl(),
});

/**
 * Persist mode + optional local URL. Returns whether the effective base URL changed.
 */
export const saveApiEnvironment = ({ mode, localBase } = {}) => {
  const prev = getApiBaseUrl();
  const nextMode = mode === API_MODE_LOCAL ? API_MODE_LOCAL : API_MODE_LIVE;
  storage.setItem(MODE_KEY, nextMode);
  if (localBase != null && String(localBase).trim()) {
    storage.setItem(LOCAL_BASE_KEY, normalizeApiBase(localBase));
  }
  const next = getApiBaseUrl();
  return prev !== next;
};

/** Clear product sync stamp so POS re-downloads after env switch. */
export const clearApiSyncMarkers = () => {
  storage.removeItem(SYNC_AT_KEY);
};

/**
 * Resolves the backend API base URL safely across localhost and production deployments.
 * Uses VITE_API_URL when configured for the current environment, and returns "" (relative
 * same-origin /api/... paths) on non-localhost origins if VITE_API_URL is unset or localhost.
 */
export function isLocalHost() {
  if (typeof window === "undefined") return true;
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export function getApiBaseUrl() {
  const envUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");

  if (typeof window === "undefined") {
    return envUrl || "http://localhost:5000";
  }

  if (!isLocalHost()) {
    if (!envUrl || envUrl.includes("localhost") || envUrl.includes("127.0.0.1")) {
      return "";
    }
    return envUrl;
  }

  return envUrl || "http://localhost:5000";
}

export const API_BASE = getApiBaseUrl();

/**
 * Fetches an API path (e.g. "/api/groq-chat") using API_BASE, and automatically
 * falls back to relative same-origin path if a remote VITE_API_URL fails to fetch in production.
 */
export async function fetchApi(path, init = {}) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const primaryUrl = `${API_BASE}${normalizedPath}`;

  try {
    return await fetch(primaryUrl, init);
  } catch (err) {
    if (!isLocalHost() && API_BASE !== "") {
      return await fetch(normalizedPath, init);
    }
    throw err;
  }
}

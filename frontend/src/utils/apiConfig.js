/**
 * Resolves the backend API base URL safely across localhost and production deployments.
 * Uses VITE_API_URL when configured for the current environment, and never falls back to
 * http://localhost:5000 when running on a non-localhost production origin.
 */
export function getApiBaseUrl() {
  const envUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");

  if (typeof window === "undefined") {
    return envUrl || "http://localhost:5000";
  }

  const host = window.location.hostname;
  const isLocalHost =
    host === "localhost" || host === "127.0.0.1" || host === "[::1]";

  if (!isLocalHost) {
    if (!envUrl || envUrl.includes("localhost") || envUrl.includes("127.0.0.1")) {
      return window.location.origin;
    }
    return envUrl;
  }

  return envUrl || "http://localhost:5000";
}

export const API_BASE = getApiBaseUrl();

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
      const fallbackRes = await fetch(normalizedPath, init);
      const contentType = (fallbackRes.headers.get("content-type") || "").toLowerCase();
      if (normalizedPath.startsWith("/api/") && contentType.includes("text/html")) {
        throw new Error(
          `Backend server unreachable at ${primaryUrl} (${err?.message || "network error"}), and same-origin ${normalizedPath} returned HTML instead of JSON API.`
        );
      }
      return fallbackRes;
    }
    throw err;
  }
}

/**
 * Safely parses a chat/API Response object, extracting reply text across common schemas
 * and raising descriptive diagnostics if HTTP status is non-OK or body is empty/HTML.
 */
export async function parseChatApiResponse(response, fallbackError = "Could not reach VEXA backend server.") {
  const rawText = await response.text();
  let data = null;

  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  const trimmedRaw = (rawText || "").trim();
  const looksLikeHtml =
    contentType.includes("text/html") ||
    trimmedRaw.startsWith("<!DOCTYPE") ||
    trimmedRaw.startsWith("<!doctype") ||
    trimmedRaw.startsWith("<html");

  if (!response.ok) {
    const snippet = trimmedRaw ? trimmedRaw.slice(0, 200) : "empty body";
    console.error(`[VEXA API] HTTP ${response.status} from ${response.url}:`, snippet);
    const detail =
      data?.error ||
      data?.details ||
      (looksLikeHtml
        ? `Server returned HTML error page (HTTP ${response.status})`
        : `Server error (HTTP ${response.status}): ${snippet}`);
    throw new Error(detail);
  }

  if (looksLikeHtml) {
    const snippet = trimmedRaw.slice(0, 200);
    console.error(`[VEXA API] Received HTML instead of JSON from ${response.url}:`, snippet);
    throw new Error(`Received HTML instead of JSON from backend (HTTP ${response.status}).`);
  }

  const replyText =
    data?.reply ||
    data?.response ||
    data?.text ||
    data?.message ||
    data?.choices?.[0]?.message?.content ||
    "";

  if (!replyText || !String(replyText).trim()) {
    const snippet = trimmedRaw ? trimmedRaw.slice(0, 200) : "empty body";
    console.error(`[VEXA API] Empty reply payload from ${response.url} (HTTP ${response.status}):`, snippet);
    throw new Error(
      data?.error || `${fallbackError} (HTTP ${response.status}: ${snippet})`
    );
  }

  return {
    data: data || {},
    replyText: String(replyText),
  };
}

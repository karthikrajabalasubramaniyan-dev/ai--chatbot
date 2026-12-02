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

const RAW_ENV_API_URL = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");

function getConfiguredRemoteUrl() {
  if (!RAW_ENV_API_URL) return "";
  if (!isLocalHost() && (RAW_ENV_API_URL.includes("localhost") || RAW_ENV_API_URL.includes("127.0.0.1"))) {
    return "";
  }
  return RAW_ENV_API_URL;
}

export function getApiBaseUrl() {
  const remoteUrl = getConfiguredRemoteUrl();

  if (typeof window === "undefined") {
    return RAW_ENV_API_URL || "http://localhost:5000";
  }

  if (!isLocalHost()) {
    return remoteUrl || "";
  }

  return RAW_ENV_API_URL || "http://localhost:5000";
}

export const API_BASE = getApiBaseUrl();

async function inspectApiResponse(res) {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("audio/") && res.ok) {
    return { isEmpty: false, isHtml: false, snippet: "" };
  }

  const rawText = await res.clone().text().catch(() => "");
  const trimmed = (rawText || "").trim();
  const isEmpty = trimmed.length === 0;
  const isHtml =
    contentType.includes("text/html") ||
    trimmed.startsWith("<!DOCTYPE") ||
    trimmed.startsWith("<!doctype") ||
    trimmed.startsWith("<html");

  return {
    isEmpty,
    isHtml,
    snippet: trimmed ? trimmed.slice(0, 200) : "empty body",
  };
}

/**
 * Fetches an API path (e.g. "/api/groq-chat") using API_BASE, and automatically
 * retries against same-origin or configured VITE_API_URL if a response fails,
 * returns HTML, or returns an empty body (content-length: 0).
 */
export async function fetchApi(path, init = {}) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const isApiPath = normalizedPath.startsWith("/api/");
  const remoteUrl = getConfiguredRemoteUrl();
  const primaryUrl = `${API_BASE}${normalizedPath}`;
  const fallbackUrl =
    primaryUrl === normalizedPath
      ? remoteUrl
        ? `${remoteUrl}${normalizedPath}`
        : ""
      : normalizedPath;

  let primaryError = null;
  let primaryInspection = null;
  let primaryStatus = 0;

  try {
    const primaryRes = await fetch(primaryUrl, init);
    primaryStatus = primaryRes.status;

    if (!isApiPath) {
      return primaryRes;
    }

    primaryInspection = await inspectApiResponse(primaryRes);
    const shouldRetry =
      primaryInspection.isEmpty ||
      primaryInspection.isHtml ||
      primaryRes.status === 404 ||
      primaryRes.status === 405;

    if (!shouldRetry) {
      return primaryRes;
    }

    console.warn(
      `[VEXA API] Primary response invalid (${primaryRes.status}, empty=${primaryInspection.isEmpty}, html=${primaryInspection.isHtml}) from ${primaryUrl}`
    );
  } catch (err) {
    primaryError = err;
    console.warn(`[VEXA API] Primary fetch failed for ${primaryUrl}:`, err?.message || err);
  }

  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    const fallbackRes = await fetch(fallbackUrl, init);
    if (!isApiPath) {
      return fallbackRes;
    }

    const fallbackInspection = await inspectApiResponse(fallbackRes);
    if (!fallbackInspection.isEmpty && !fallbackInspection.isHtml) {
      return fallbackRes;
    }

    throw new Error(
      `Backend API invalid response from both ${primaryUrl} (` +
      (primaryError
        ? primaryError.message || "network error"
        : `HTTP ${primaryStatus}: ${primaryInspection?.snippet || "empty body"}`) +
      `) and ${fallbackUrl} (HTTP ${fallbackRes.status}: ${fallbackInspection.snippet}).`
    );
  }

  if (primaryError) {
    throw primaryError;
  }

  throw new Error(
    `Received invalid response from ${primaryUrl} (HTTP ${primaryStatus}: ${primaryInspection?.snippet || "empty body"}).`
  );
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

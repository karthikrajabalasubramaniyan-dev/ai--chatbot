import { API_BASE } from "./apiConfig";

const ACTION_MARKER_REGEX = /\[\[ACTION:OPEN_URL\|(https?:\/\/[^\]\s]+)\]\]/i;
const ANY_ACTION_MARKER_GLOBAL = /\[\[ACTION:[^\]]*\]\]/gi;
const PARTIAL_ACTION_TAIL_REGEX = /\[\[A(?:C(?:T(?:I(?:O(?:N(?::[^\]]*)?)?)?)?)?)?$/i;

/**
 * Removes completed [[ACTION:...]] markers (and optionally trailing partial markers during SSE streaming)
 * so UI captions and TTS speech never display or pronounce raw action tags.
 */
export function stripActionMarkers(text, { stripPartialTail = false } = {}) {
  if (!text || typeof text !== "string") return "";
  let cleaned = text.replace(ANY_ACTION_MARKER_GLOBAL, "");
  if (stripPartialTail) {
    cleaned = cleaned.replace(PARTIAL_ACTION_TAIL_REGEX, "");
  }
  return cleaned.replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * Extracts a safe http/https URL from an AI-emitted [[ACTION:OPEN_URL|<url>]] marker.
 */
export function extractActionFromText(aiReplyText) {
  if (!aiReplyText || typeof aiReplyText !== "string") return null;
  const match = aiReplyText.match(ACTION_MARKER_REGEX);
  if (!match || !match[1]) return null;
  try {
    const parsed = new URL(match[1].trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return {
      type: "OPEN_URL",
      url: parsed.toString()
    };
  } catch {
    return null;
  }
}

function cleanMediaQuery(rawQuery) {
  return String(rawQuery || "")
    .replace(/^(to|and|for|that|the)\s+/i, "")
    .replace(/\s+(on|in)\s+(youtube|spotify|google|maps)$/i, "")
    .replace(/[.!?]+$/g, "")
    .trim();
}

/**
 * Detects explicit user intent commands in English or Tanglish to open apps/sites,
 * play media on YouTube/Spotify, search Google, or open Google Maps.
 */
export function detectIntentUrlFromUserText(userText) {
  const raw = typeof userText === "string" ? userText.trim() : "";
  if (!raw) return null;
  const lower = raw.toLowerCase();

  // 1. YouTube Play / Search Intents
  // Examples: "open youtube and play tamil songs", "play anirudh hits on youtube", "youtube-la tamil songs podu"
  const ytOpenAndPlay = raw.match(
    /(?:open|launch|go to)\s+youtube(?:\s+and)?\s+(?:play|search(?:\s+for)?|watch|put)\s+(.+)/i
  );
  if (ytOpenAndPlay?.[1]) {
    const q = cleanMediaQuery(ytOpenAndPlay[1]);
    if (q) {
      return {
        type: "YOUTUBE_SEARCH",
        label: `YouTube: ${q}`,
        query: q,
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
      };
    }
  }

  const ytPlayOn = raw.match(
    /(?:play|watch|search(?:\s+for)?)\s+(.+?)\s+(?:on|in)\s+youtube\b/i
  );
  if (ytPlayOn?.[1]) {
    const q = cleanMediaQuery(ytPlayOn[1]);
    if (q) {
      return {
        type: "YOUTUBE_SEARCH",
        label: `YouTube: ${q}`,
        query: q,
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
      };
    }
  }

  const ytTanglish = raw.match(
    /youtube(?:-la|\s+la|\s+lo)\s+(.+?)(?:\s+(?:play\s+pannu|podu|vaai|search\s+pannu|kaatu|open\s+pannu|play))?$/i
  );
  if (ytTanglish?.[1]) {
    const q = cleanMediaQuery(ytTanglish[1]);
    if (q) {
      return {
        type: "YOUTUBE_SEARCH",
        label: `YouTube: ${q}`,
        query: q,
        url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`
      };
    }
  }

  if (/\b(?:open|launch|start|go to)\s+youtube\b/i.test(lower)) {
    return {
      type: "OPEN_URL",
      label: "YouTube",
      url: "https://www.youtube.com"
    };
  }

  // 2. Spotify
  const spotifyPlay =
    raw.match(/(?:open\s+spotify(?:\s+and)?\s+play|play)\s+(.+?)(?:\s+on\s+spotify)?$/i);
  if (lower.includes("spotify") && spotifyPlay?.[1] && !/^spotify$/i.test(spotifyPlay[1].trim())) {
    const q = cleanMediaQuery(spotifyPlay[1].replace(/\bspotify\b/gi, ""));
    if (q) {
      return {
        type: "OPEN_URL",
        label: `Spotify: ${q}`,
        url: `https://open.spotify.com/search/${encodeURIComponent(q)}`
      };
    }
  }
  if (/\b(?:open|launch)\s+spotify\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "Spotify", url: "https://open.spotify.com" };
  }

  // 3. Google Maps
  const mapsQueryMatch = raw.match(
    /(?:open|search|show|find)\s+(?:google\s+)?maps(?:\s+(?:for|to|of))?\s+(.+)/i
  );
  if (mapsQueryMatch?.[1]) {
    const place = cleanMediaQuery(mapsQueryMatch[1]);
    if (place) {
      return {
        type: "OPEN_URL",
        label: `Maps: ${place}`,
        url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`
      };
    }
  }
  if (/\b(?:open|launch)\s+(?:google\s+)?maps\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "Google Maps", url: "https://www.google.com/maps" };
  }

  // 4. Google Search
  const googleSearchMatch = raw.match(
    /(?:search\s+(?:on\s+)?google\s+(?:for\s+)?|google\s+search\s+(?:for\s+)?)(.+)/i
  );
  if (googleSearchMatch?.[1]) {
    const q = cleanMediaQuery(googleSearchMatch[1]);
    if (q) {
      return {
        type: "OPEN_URL",
        label: `Google Search: ${q}`,
        url: `https://www.google.com/search?q=${encodeURIComponent(q)}`
      };
    }
  }
  if (/\b(?:open|launch)\s+google\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "Google", url: "https://www.google.com" };
  }

  // 5. Common Apps & Websites
  if (/\b(?:open|launch)\s+whatsapp\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "WhatsApp Web", url: "https://web.whatsapp.com" };
  }
  if (/\b(?:open|launch)\s+instagram\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "Instagram", url: "https://www.instagram.com" };
  }
  if (/\b(?:open|launch)\s+github\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "GitHub", url: "https://github.com" };
  }
  if (/\b(?:open|launch)\s+gmail\b/i.test(lower)) {
    return { type: "OPEN_URL", label: "Gmail", url: "https://mail.google.com" };
  }

  return null;
}

/**
 * Optional YouTube Data API resolution helper when backend YOUTUBE_API_KEY is set.
 * Falls back cleanly to standard YouTube search results URL.
 */
export async function resolveOptionalYouTubeUrl(query) {
  const fallback = `https://www.youtube.com/results?search_query=${encodeURIComponent(query || "")}`;
  try {
    const res = await fetch(`${API_BASE}/api/youtube-search?q=${encodeURIComponent(query || "")}`);
    if (!res.ok) return fallback;
    const data = await res.json();
    return data?.url || fallback;
  } catch {
    return fallback;
  }
}

function openExternalUrlSafely(url) {
  if (typeof window === "undefined" || !url) return false;
  try {
    const win = window.open(url, "_blank", "noopener,noreferrer");
    return Boolean(win);
  } catch (err) {
    console.warn("[VEXA Action] window.open blocked or failed:", err?.message);
    return false;
  }
}

/**
 * Detects and executes a web/app action from either the AI's [[ACTION:OPEN_URL|<url>]]
 * marker or the user's explicit intent phrase, and strips markers from reply text.
 */
export function detectAndExecuteAction(userText = "", aiReplyText = "") {
  const cleanReply = stripActionMarkers(aiReplyText);
  const aiAction = extractActionFromText(aiReplyText);
  const userAction = aiAction ? null : detectIntentUrlFromUserText(userText);
  const resolved = aiAction || userAction;

  if (!resolved?.url) {
    return {
      executed: false,
      openedWindow: false,
      url: null,
      label: null,
      cleanReply
    };
  }

  const openedWindow = openExternalUrlSafely(resolved.url);
  console.log("[VEXA Action] Executing", {
    url: resolved.url,
    label: resolved.label || resolved.type,
    openedWindow
  });

  return {
    executed: true,
    openedWindow,
    url: resolved.url,
    label: resolved.label || resolved.url,
    cleanReply
  };
}

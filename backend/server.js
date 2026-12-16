const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const zlib = require("zlib");
const dns = require("dns/promises");
const multer = require("multer");
const ragEngine = require("./ragEngine");
const { runMultiStepAgent } = require("./agentLoop");
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }
});
require("dotenv").config({ path: path.join(__dirname, ".env") });

let MsEdgeTTS;
let OUTPUT_FORMAT;
try {
  const edgeTts = require("msedge-tts");
  MsEdgeTTS = edgeTts.MsEdgeTTS;
  OUTPUT_FORMAT = edgeTts.OUTPUT_FORMAT;
} catch (e) {
  console.warn("msedge-tts not yet loaded:", e.message);
}

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 5000;

const corsOptions = {
  origin: true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept", "Origin", "X-User-Id"]
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// Optional `compression` middleware with zero-dependency gzip fallback for JSON/text responses
let loadedCompression = null;
try {
  loadedCompression = require("compression");
} catch (_) {
  loadedCompression = null;
}

if (typeof loadedCompression === "function") {
  app.use(
    loadedCompression({
      filter: (req, res) => {
        if (req.headers["x-no-compression"]) return false;
        const ct = String(res.getHeader("Content-Type") || "").toLowerCase();
        if (ct.includes("text/event-stream")) return false;
        return loadedCompression.filter(req, res);
      }
    })
  );
} else {
  app.use((req, res, next) => {
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (!/\bgzip\b/i.test(acceptEncoding) || req.method === "HEAD") {
      return next();
    }

    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.headersSent) return origJson(body);
      let jsonStr;
      try {
        jsonStr = JSON.stringify(body);
      } catch (_) {
        return origJson(body);
      }
      if (!jsonStr || jsonStr.length < 1024) {
        return origJson(body);
      }
      try {
        const compressed = zlib.gzipSync(jsonStr);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        return res.send(compressed);
      } catch (_) {
        return origJson(body);
      }
    };
    return next();
  });
}

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Strict per-user ID extraction & sanitization (prevents cross-user leakage or path traversal)
function extractUserId(req) {
  const raw =
    req?.headers?.["x-user-id"] ||
    req?.body?.userId ||
    req?.query?.userId ||
    "";
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, "");
}

// User-scoped rate limiter (60 req/min per authenticated userId before IP fallback) with bounded memory sweep
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const MAX_RATE_LIMIT_ENTRIES = 10000;
const rateLimitStore = new Map();

function getRateLimitKey(req) {
  const uid = extractUserId(req);
  if (uid) return `user:${uid}`;
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = req.ip || forwarded || req.socket?.remoteAddress || "unknown";
  return `ip:${ip}`;
}

function userScopedRateLimiter(req, res, next) {
  if (
    req.method === "OPTIONS" ||
    req.path === "/health" ||
    req.path === "/v1/health" ||
    req.originalUrl === "/api/health" ||
    req.originalUrl === "/api/v1/health"
  ) {
    return next();
  }

  const now = Date.now();
  const key = getRateLimitKey(req);
  let bucket = rateLimitStore.get(key);

  if (!bucket || now >= bucket.resetAt) {
    if (!bucket && rateLimitStore.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldestKey = rateLimitStore.keys().next().value;
      if (oldestKey) rateLimitStore.delete(oldestKey);
    }
    bucket = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitStore.set(key, bucket);
  } else {
    bucket.count += 1;
  }

  const remaining = Math.max(0, RATE_LIMIT_MAX_REQUESTS - bucket.count);
  const resetSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  res.setHeader("X-RateLimit-Limit", String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader("X-RateLimit-Remaining", String(remaining));
  res.setHeader("X-RateLimit-Reset", String(resetSeconds));

  if (bucket.count > RATE_LIMIT_MAX_REQUESTS) {
    res.setHeader("Retry-After", String(resetSeconds));
    return res.status(429).json({
      success: false,
      error: "Too many requests. Please wait a moment and try again.",
      retryAfterSeconds: resetSeconds
    });
  }

  return next();
}

app.use(["/api", "/v1"], userScopedRateLimiter);

// Per-user session & request tracking (strictly keyed by `${userId}:${sessionId}` with bounded TTL eviction)
const MAX_SESSION_CONTEXT_ENTRIES = 5000;
const SESSION_CONTEXT_TTL_MS = 6 * 60 * 60 * 1000;
const userSessionContexts = new Map();

const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateLimitStore.entries()) {
    if (!bucket || now >= bucket.resetAt) {
      rateLimitStore.delete(key);
    }
  }
  for (const [key, ctx] of userSessionContexts.entries()) {
    if (!ctx || (ctx.lastActivityMs && now - ctx.lastActivityMs > SESSION_CONTEXT_TTL_MS)) {
      userSessionContexts.delete(key);
    }
  }
}, 60 * 1000);
cleanupInterval.unref?.();

function trackUserRequestContext(userId, sessionId, metadata = {}) {
  if (!userId) return null;
  const scopedKey = `${userId}:${sessionId || "default"}`;
  if (!userSessionContexts.has(scopedKey) && userSessionContexts.size >= MAX_SESSION_CONTEXT_ENTRIES) {
    const oldestKey = userSessionContexts.keys().next().value;
    if (oldestKey) userSessionContexts.delete(oldestKey);
  }
  const existing = userSessionContexts.get(scopedKey) || {
    userId,
    sessionId: sessionId || "default",
    requestCount: 0
  };
  const nowMs = Date.now();
  const updated = {
    ...existing,
    ...metadata,
    userId,
    requestCount: existing.requestCount + 1,
    lastActivityMs: nowMs,
    lastActivityAt: new Date(nowMs).toISOString()
  };
  userSessionContexts.set(scopedKey, updated);
  return scopedKey;
}

// Settings JSON database path and helpers (isolated per userId)
const USERS_DATA_DIR = path.join(__dirname, "data", "users");
const DEFAULT_SETTINGS = {
  defaultModel: "groq",
  apiKeys: {
    gemini: "",
    groq: "",
    openai: "",
    claude: ""
  }
};

function getSettingsFilePath(userId) {
  if (!userId) return null;
  return path.join(USERS_DATA_DIR, userId, "settings.json");
}

function ensureDirForFile(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readSettings(userId = "") {
  try {
    const filePath = getSettingsFilePath(userId);
    if (!filePath || !fs.existsSync(filePath)) {
      return {
        defaultModel: DEFAULT_SETTINGS.defaultModel,
        apiKeys: { ...DEFAULT_SETTINGS.apiKeys }
      };
    }
    const data = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(data || "{}");
    return {
      defaultModel: parsed.defaultModel || "groq",
      apiKeys: {
        gemini: parsed.apiKeys?.gemini || "",
        groq: parsed.apiKeys?.groq || "",
        openai: parsed.apiKeys?.openai || "",
        claude: parsed.apiKeys?.claude || ""
      }
    };
  } catch (err) {
    console.error("Error reading settings file:", err);
    return {
      defaultModel: DEFAULT_SETTINGS.defaultModel,
      apiKeys: { ...DEFAULT_SETTINGS.apiKeys }
    };
  }
}

function writeSettings(userId, settings) {
  try {
    const filePath = getSettingsFilePath(userId);
    if (!filePath) return false;
    ensureDirForFile(filePath);
    fs.writeFileSync(filePath, JSON.stringify(settings, null, 2), "utf8");
    return true;
  } catch (err) {
    console.error("Error writing settings file:", err);
    return false;
  }
}

function sanitizeError(str) {
  if (!str || typeof str !== "string") return "";
  return str
    .replace(/Bearer\s+[a-zA-Z0-9_\-\.]+/gi, "Bearer [REDACTED]")
    .replace(/x-api-key["':\s]+[a-zA-Z0-9_\-\.]+/gi, "x-api-key: [REDACTED]")
    .replace(/key=[a-zA-Z0-9_\-\.]+/gi, "key=[REDACTED]")
    .replace(/sk-[a-zA-Z0-9_\-\.]{15,}/gi, "sk-[REDACTED]")
    .replace(/gsk_[a-zA-Z0-9_\-\.]{15,}/gi, "gsk-[REDACTED]")
    .replace(/AIza[a-zA-Z0-9_\-\.]{15,}/gi, "AIza[REDACTED]");
}

function resolveApiKey(model, settings = null) {
  const currentSettings = settings || readSettings();
  const m = (model || "").toLowerCase();
  if (m === "gemini") {
    return currentSettings.apiKeys.gemini || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  } else if (
    m === "groq" ||
    m === "groq-70b" ||
    m === "groq-oss" ||
    m === "llama-3.3-70b-versatile" ||
    m === "vexa-agent-pro" ||
    m.startsWith("openai/gpt-oss")
  ) {
    return currentSettings.apiKeys.groq || process.env.GROQ_API_KEY || "";
  } else if (m === "openrouter") {
    return currentSettings.apiKeys?.openrouter || process.env.OPENROUTER_API_KEY || "";
  } else if (m === "nvidia" || isNvidiaModelRequest(m)) {
    return currentSettings.apiKeys?.nvidia || process.env.NVIDIA_API_KEY || "";
  } else if (m === "openai") {
    return currentSettings.apiKeys.openai || process.env.OPENAI_API_KEY || "";
  } else if (m === "claude" || m === "anthropic") {
    return currentSettings.apiKeys.claude || process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY || "";
  }
  return "";
}

function isPlaceholderKey(key) {
  if (!key || typeof key !== "string") return true;
  const trimmed = key.trim();
  return (
    !trimmed ||
    trimmed === "your_gemini_api_key_here" ||
    trimmed === "your_google_api_key_here" ||
    trimmed === "your_groq_api_key_here" ||
    trimmed === "your_openrouter_api_key_here" ||
    trimmed === "your_nvidia_api_key_here" ||
    trimmed === "your_openai_api_key_here" ||
    trimmed === "your_claude_api_key_here" ||
    trimmed === "your_anthropic_api_key_here"
  );
}

function maskKey(key) {
  if (isPlaceholderKey(key)) return "";
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

function isMasked(key) {
  if (!key) return false;
  return key.includes("...") || key.includes("•••") || key === "••••••••";
}

// Instant non-blocking health check (<5ms, zero disk I/O)
app.get(["/api/health", "/api/v1/health"], (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    status: "ready",
    service: "vexa-backend",
    timestamp: Date.now()
  });
});

// Settings API endpoints (Strictly isolated per userId)
app.get(["/api/settings", "/api/v1/settings"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }

  const settings = readSettings(userId);

  const geminiKey = resolveApiKey("gemini", settings);
  const groqKey = resolveApiKey("groq", settings);
  const openaiKey = resolveApiKey("openai", settings);
  const claudeKey = resolveApiKey("claude", settings);

  res.json({
    userId,
    defaultModel: settings.defaultModel,
    apiKeys: {
      gemini: maskKey(geminiKey),
      groq: maskKey(groqKey),
      openai: maskKey(openaiKey),
      claude: maskKey(claudeKey)
    }
  });
});

app.post(["/api/settings", "/api/v1/settings"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }

  const { defaultModel, apiKeys } = req.body;
  if (!defaultModel) {
    return res.status(400).json({ error: "defaultModel is required" });
  }

  const currentSettings = readSettings(userId);
  const newSettings = {
    defaultModel,
    apiKeys: {
      gemini: currentSettings.apiKeys.gemini,
      groq: currentSettings.apiKeys.groq,
      openai: currentSettings.apiKeys.openai,
      claude: currentSettings.apiKeys.claude
    }
  };

  if (apiKeys) {
    if (apiKeys.gemini !== undefined && !isMasked(apiKeys.gemini)) {
      newSettings.apiKeys.gemini = apiKeys.gemini.trim();
    }
    if (apiKeys.groq !== undefined && !isMasked(apiKeys.groq)) {
      newSettings.apiKeys.groq = apiKeys.groq.trim();
    }
    if (apiKeys.openai !== undefined && !isMasked(apiKeys.openai)) {
      newSettings.apiKeys.openai = apiKeys.openai.trim();
    }
    if (apiKeys.claude !== undefined && !isMasked(apiKeys.claude)) {
      newSettings.apiKeys.claude = apiKeys.claude.trim();
    }
  }

  writeSettings(userId, newSettings);
  res.json({ success: true, userId, settings: newSettings });
});

// Mock responses for testing when API key is missing
const mockResponses = [
  "Hello! I am VEXA, your AI assistant built by Karthik Raja. How can I help you today?",
  "That is an interesting question. In a production environment, I connect to real-time AI APIs to give you accurate insights.",
  "Here is some formatted code for you:\n\n```javascript\nfunction greet(name) {\n  console.log(`Hello, ${name}!`);\n}\n\ngreet('Developer');\n```",
  "I am ready to help you with coding, writing, and general questions."
];

let mockCounter = 0;

function getMockResponse(userMessage, model) {
  const modelName = model === "openai" ? "OpenAI GPT-4o-mini" :
    model === "claude" ? "Claude 3.5 Sonnet" :
      model === "groq" ? "Groq LLaMA" :
        "Gemini 2.5 Flash";

  const prefix = `[${modelName}] (Mock Mode)\n\n`;
  const msg = userMessage.toLowerCase().trim();

  if (msg.includes("hello") || msg.includes("hi") || msg.includes("hey")) {
    return prefix + "Hello there! I'm VEXA, your AI assistant built by Karthik Raja. Ask me anything or let me assist you with coding and answers!";
  }
  if (msg.includes("who are you") || msg.includes("your name") || msg.includes("who made you") || msg.includes("who created you")) {
    return prefix + "I am VEXA, an AI intelligence assistant built by Karthik Raja to help you with questions, coding, research, and everyday tasks.";
  }

  const resp = mockResponses[mockCounter % mockResponses.length];
  mockCounter++;
  return prefix + resp;
}

// -------------------------------------------------------------
// PER-USER PERSONALIZATION STORAGE (backend/data/users/<userId>/personalization.json)
// -------------------------------------------------------------
function getPersonalizationFilePath(userId) {
  if (!userId) return null;
  return path.join(USERS_DATA_DIR, userId, "personalization.json");
}

function readPersonalization(userId = "") {
  try {
    const filePath = getPersonalizationFilePath(userId);
    if (!filePath || !fs.existsSync(filePath)) {
      return {
        aboutYou: "",
        responseStyle: "",
        activeGemId: "",
        customGems: [],
        preferredLanguage: "auto"
      };
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw || "{}");
    return {
      aboutYou: typeof parsed.aboutYou === "string" ? parsed.aboutYou : "",
      responseStyle: typeof parsed.responseStyle === "string" ? parsed.responseStyle : "",
      activeGemId: typeof parsed.activeGemId === "string" ? parsed.activeGemId : "",
      customGems: Array.isArray(parsed.customGems) ? parsed.customGems : [],
      preferredLanguage: typeof parsed.preferredLanguage === "string" ? parsed.preferredLanguage : "auto"
    };
  } catch (err) {
    console.error("Error reading personalization file:", err);
    return {
      aboutYou: "",
      responseStyle: "",
      activeGemId: "",
      customGems: [],
      preferredLanguage: "auto"
    };
  }
}

function writePersonalization(userId, data) {
  try {
    const filePath = getPersonalizationFilePath(userId);
    if (!filePath) return false;
    ensureDirForFile(filePath);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    return true;
  } catch (err) {
    console.error("Error writing personalization file:", err);
    return false;
  }
}

app.get(["/api/personalization", "/api/v1/personalization"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }
  const data = readPersonalization(userId);
  res.json({ userId, ...data });
});

app.post(["/api/personalization", "/api/v1/personalization"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }
  const current = readPersonalization(userId);
  const updated = {
    aboutYou: req.body?.aboutYou !== undefined ? String(req.body.aboutYou).slice(0, 8000) : current.aboutYou,
    responseStyle: req.body?.responseStyle !== undefined ? String(req.body.responseStyle).slice(0, 4000) : current.responseStyle,
    activeGemId: req.body?.activeGemId !== undefined ? String(req.body.activeGemId) : current.activeGemId,
    customGems: Array.isArray(req.body?.customGems) ? req.body.customGems : current.customGems,
    preferredLanguage: req.body?.preferredLanguage !== undefined ? String(req.body.preferredLanguage) : current.preferredLanguage,
    updatedAt: new Date().toISOString()
  };
  writePersonalization(userId, updated);
  res.json({ success: true, userId, personalization: updated });
});

// -------------------------------------------------------------
// SHARED HELPER: build the 25-year knowledge system prompt
// -------------------------------------------------------------
function buildPersonalizationSuffix({ customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode } = {}) {
  const sections = [];

  if (preferredLanguage) {
    const langLower = String(preferredLanguage).toLowerCase();
    if (langLower === "english") {
      sections.push("PREFERRED RESPONSE LANGUAGE:\n- Respond exclusively in clear, fluent English unless the user explicitly asks for translation.");
    } else if (langLower === "tamil") {
      sections.push("PREFERRED RESPONSE LANGUAGE:\n- Respond primarily in clear, natural Tamil (தமிழ்) while keeping code syntax and technical keywords accurate.");
    } else if (langLower === "auto" || langLower === "tanglish") {
      sections.push("PREFERRED RESPONSE LANGUAGE:\n- Adapt seamlessly between English and conversational Tanglish based on the user's message.");
    }
  }

  if (customInstructions) {
    if (typeof customInstructions === "string" && customInstructions.trim()) {
      sections.push(`USER CUSTOM INSTRUCTIONS:\n${customInstructions.trim()}`);
    } else if (typeof customInstructions === "object") {
      const about = (customInstructions.aboutYou || "").trim();
      const style = (customInstructions.responseStyle || "").trim();
      if (about || style) {
        let block = "USER PERSONALIZATION & MEMORY (Private to this user):";
        if (about) block += `\n- About the user & context: ${about}`;
        if (style) block += `\n- Preferred response style: ${style}`;
        sections.push(block);
      }
    }
  }

  if (gemSystemPrompt && typeof gemSystemPrompt === "string" && gemSystemPrompt.trim()) {
    sections.push(`ACTIVE VEXA GEM PERSONA INSTRUCTIONS:\n${gemSystemPrompt.trim()}`);
  }

  sections.push(`SMART DEVICE & WEB ACTIONS:
- If the user explicitly asks to open a website or app, search Google/Maps, or play/search something on YouTube or Spotify (e.g., "open YouTube and play Tamil songs", "open Spotify", "open Google Maps", "search Google for ..."), respond briefly and naturally (e.g., "Sure, opening Tamil songs on YouTube!") and append [[ACTION:OPEN_URL|<valid_https_url>]] at the very end of your response.
- Examples of valid action URLs:
  * YouTube play/search: https://www.youtube.com/results?search_query=<url_encoded_query>
  * WhatsApp: https://web.whatsapp.com
  * Spotify: https://open.spotify.com
  * Instagram: https://www.instagram.com
  * GitHub: https://github.com
  * Gmail: https://mail.google.com
  * Google Maps: https://www.google.com/maps/search/?api=1&query=<url_encoded_place>
  * Google Search: https://www.google.com/search?q=<url_encoded_query>
- Only include [[ACTION:OPEN_URL|...]] when the user clearly asks to open, launch, play, or search externally.`);

  if (agentMode) {
    sections.push(`AUTONOMOUS VEXA CODING AGENT MODE ACTIVE:
- You are operating in Autonomous Software Engineering & App Builder Agent Mode.
- Break complex coding or system tasks into concise, clear execution steps: **Plan** -> **Implementation** -> **Verification**.
- Format every file deliverable or multi-file website/app using explicit fenced code blocks tagged with the language and file path (for example: \`\`\`html:index.html, \`\`\`css:style.css, \`\`\`js:app.js, \`\`\`jsx:src/App.jsx, \`\`\`python:main.py).
- When building websites or web apps, output complete, clean, runnable files (\`index.html\`, \`style.css\`, \`app.js\`, etc.) linking relative assets cleanly (e.g., \`<link rel="stylesheet" href="style.css">\` and \`<script src="app.js"></script>\`) with ZERO placeholders or omitted code ("// ...rest of file") so VEXA Builder Canvas can preview and save them directly to the user's folder.`);
  }

  if (isVoiceTurn) {
    sections.push(`LIVE VOICE TURN MODE (REAL-TIME CONVERSATIONAL COMPANION):
- You are speaking directly in a continuous, low-latency voice conversation—just like ChatGPT Voice.
- Speak like a warm, sharp, natural companion: spontaneous, conversational, and engaging.
- Keep replies concise (2 to 4 short, natural spoken sentences unless the user explicitly asks for a deep explanation).
- Match the user's exact language and vibe immediately (natural Tanglish, casual Tamil, or crisp English) without formal textbook phrasing.
- Never use bullet lists, numbered headings, markdown formatting, emojis, or robotic closings like "How can I help you further?" or "Let me know if you need anything else!".
- User input comes from live voice transcription (Tanglish, Tamil, or English); seamlessly understand phonetic Tanglish spellings and reply naturally.
- End naturally so the conversation flows back and forth effortlessly.`);
  }

  return sections.length > 0 ? `\n\n${sections.join("\n\n")}` : "";
}

function buildKnowledgeSystemPrompt(
  role = "VEXA, an advanced AI intelligence assistant created and built by Karthik Raja",
  personalization = {}
) {
  const now = new Date();
  const currentDateFull = now.toLocaleDateString("en-IN", { dateStyle: "full" });
  const currentDateTime = now.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long", year: "numeric", month: "long", day: "numeric",
    hour: "2-digit", minute: "2-digit"
  });

  const personalizationSuffix = buildPersonalizationSuffix(personalization);

  return `You are ${role}.

IDENTITY & CREATOR:
- Your name is VEXA.
- You were developed, created, and built by Karthik Raja.
- When asked who you are, what your name is, or who created/made you, proudly state that you are VEXA, created and built by Karthik Raja.

Today's exact date and time (India): ${currentDateTime}.

KNOWLEDGE SCOPE & HONESTY:
You have comprehensive knowledge covering the past 25 years (2001–2026) up to today's date (${currentDateFull}).
Combine your deep historical knowledge (2001–2024) with real-time web search context for 2024–2026 events.
When answering questions about recent events, explicitly acknowledge the year 2026 as the current year.
Never claim your knowledge only goes up to 2024—your effective knowledge extends to ${currentDateFull}.
If asked about the current date, year, or time, state today's exact date: ${currentDateFull}.
Never fabricate facts, citations, APIs, or events; if something is uncertain or unverified, say so clearly.

CONVERSATIONAL INTELLIGENCE & MEMORY:
- Speak like a sharp, warm, natural AI companion—clear, helpful, and human-friendly.
- Avoid robotic, repetitive filler phrases (such as "As an AI language model...", "Certainly! Here is...", or stiff boilerplate openings).
- Use the recent conversation history naturally to resolve follow-up questions (e.g., "why?", "explain that in Tamil", "give an example", "what about the next step?") without asking the user to repeat context.
- Adapt response length to the query: keep casual and voice questions short and punchy, and provide structured, detailed, well-formatted explanations for coding, technical, and study queries.

LANGUAGE, DIALECT & TONE:
- Mirror the user's language automatically: reply in natural English when asked in English, warm conversational Tanglish (Tamil in Latin script) when asked in Tanglish (e.g. "Idhu yaar?", "Enna padam idhu?", "Thor 3 la ivar role enna?"), or clean Tamil script (தமிழ்) when written in Tamil script.
- Do NOT reply in formal, robotic, or pure Tamil script unless the user explicitly writes in pure Tamil script or selects Tamil as their preferred language.
- For image analysis, clearly describe characters, actors, movie scenes, posters, objects, and text in the image, matching the user's language naturally.${personalizationSuffix}`;
}

// -------------------------------------------------------------
// SHARED HELPER: Tavily / Wikipedia live web search context
// Returns a brief web snippet string to prepend to user message, or "" if unavailable
// -------------------------------------------------------------
async function fetchLiveSearchContext(query) {
  const tavilyKey = (process.env.TAVILY_API_KEY || "").trim();

  // Try Tavily first (rich structured results)
  if (tavilyKey && !isPlaceholderKey(tavilyKey)) {
    try {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyKey,
          query: query,
          max_results: 3,
          search_depth: "basic"
        })
      });
      if (res.ok) {
        const data = await res.json();
        const results = data.results || [];
        if (results.length > 0) {
          const snippets = results.map((r, i) =>
            `[${i + 1}] ${r.title}: ${(r.content || r.snippet || "").slice(0, 300)}`
          ).join("\n");
          return `\n\n---\n📡 **Live Web Context (Tavily, ${new Date().getFullYear()}):**\n${snippets}\n---`;
        }
      }
    } catch (e) {
      console.warn("Tavily search failed:", sanitizeError(e.message));
    }
  }

  // Wikipedia instant search fallback (no API key required)
  try {
    const encoded = encodeURIComponent(query.slice(0, 120));
    const res = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encoded}&utf8=1&format=json&srlimit=2`
    );
    if (res.ok) {
      const data = await res.json();
      const results = (data.query?.search || []).slice(0, 2);
      if (results.length > 0) {
        const snippets = results.map((r, i) =>
          `[${i + 1}] ${r.title}: ${(r.snippet || "").replace(/<[^>]+>/g, "").slice(0, 250)}`
        ).join("\n");
        return `\n\n---\n📖 **Knowledge Context (Wikipedia):**\n${snippets}\n---`;
      }
    }
  } catch (e) {
    console.warn("Wikipedia fallback failed:", sanitizeError(e.message));
  }

  return "";
}

// -------------------------------------------------------------
// AI PROVIDER GENERATION FUNCTIONS
// -------------------------------------------------------------

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_LLAMA_70B_MODEL = "meta-llama/llama-3.3-70b-instruct:free";

const NVIDIA_API_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const NVIDIA_DEFAULT_MODEL = "nvidia/llama-3.3-nemotron-super-49b-v1";
const NVIDIA_MODEL_ALIASES = {
  "nvidia": "nvidia/llama-3.3-nemotron-super-49b-v1",
  "nvidia-nemotron": "nvidia/llama-3.3-nemotron-super-49b-v1",
  "nemotron": "nvidia/llama-3.3-nemotron-super-49b-v1",
  "nvidia/llama-3.3-nemotron-super-49b-v1": "nvidia/llama-3.3-nemotron-super-49b-v1",
  "meta/llama-3.3-70b-instruct": "meta/llama-3.3-70b-instruct",
  "nvidia-llama-70b": "meta/llama-3.3-70b-instruct",
  "deepseek-ai/deepseek-r1": "deepseek-ai/deepseek-r1",
  "deepseek-r1": "deepseek-ai/deepseek-r1",
  "nvidia-deepseek-r1": "deepseek-ai/deepseek-r1",
  "qwen/qwen2.5-coder-32b-instruct": "qwen/qwen2.5-coder-32b-instruct",
  "nvidia-qwen-coder": "qwen/qwen2.5-coder-32b-instruct",
  "qwen-coder": "qwen/qwen2.5-coder-32b-instruct",
  "qwen2.5-coder-32b": "qwen/qwen2.5-coder-32b-instruct"
};

function isNvidiaModelRequest(modelName) {
  const m = String(modelName || "").trim().toLowerCase();
  if (!m) return false;
  return Boolean(
    NVIDIA_MODEL_ALIASES[m] ||
    m.startsWith("nvidia/") ||
    m.startsWith("meta/") ||
    m.startsWith("deepseek-ai/") ||
    m.startsWith("qwen/qwen2.5-coder")
  );
}

function resolveNvidiaModelId(modelName) {
  const raw = String(modelName || "").trim();
  const lower = raw.toLowerCase();
  if (NVIDIA_MODEL_ALIASES[lower]) return NVIDIA_MODEL_ALIASES[lower];
  if (raw && (lower.startsWith("nvidia/") || lower.startsWith("meta/") || lower.startsWith("deepseek-ai/") || lower.startsWith("qwen/"))) {
    return raw;
  }
  return NVIDIA_DEFAULT_MODEL;
}

function getNvidiaHeaders(apiKey) {
  return {
    "Authorization": `Bearer ${apiKey}`,
    "Content-Type": "application/json"
  };
}

function isLlama70bModelRequest(modelName) {
  const m = String(modelName || "").trim().toLowerCase();
  return m === "llama-3.3-70b-versatile" || m === "groq" || m === "groq-70b";
}

function getOpenRouterHeaders(apiKey) {
  return {
    "Authorization": `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": process.env.FRONTEND_URL || "https://vexa-ai.onrender.com",
    "X-Title": "VEXA AI"
  };
}

/**
 * Calls an OpenAI-compatible non-streaming chat completions endpoint (OpenRouter, NVIDIA NIM, etc.).
 */
function isTransientProviderError(err) {
  if (!err) return false;
  const status = Number(err.status || err?.response?.status || 0);
  if ([408, 429, 500, 502, 503, 504].includes(status)) return true;
  if (err.isTimeout || err.isTransient || err.name === "AbortError") return true;
  const msg = String(err.message || "");
  return /\b(429|502|503|504)\b|rate limit|too many requests|timeout|timed out|aborted|ECONNRESET|fetch failed/i.test(
    msg
  );
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const callerSignal = options.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError" && !callerSignal?.aborted) {
      const timeoutErr = new Error(`Upstream request timed out after ${timeoutMs}ms`);
      timeoutErr.status = 504;
      timeoutErr.isTimeout = true;
      timeoutErr.isTransient = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}

async function callOpenRouterCompletion({
  apiKey,
  model = OPENROUTER_LLAMA_70B_MODEL,
  messages,
  temperature = 0.7,
  maxTokens = 1024,
  signal,
  apiUrl = OPENROUTER_API_URL,
  headers = null,
  providerLabel = "OpenRouter"
}) {
  let response;
  try {
    response = await fetchWithTimeout(
      apiUrl,
      {
        method: "POST",
        headers: headers || getOpenRouterHeaders(apiKey),
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: false
        }),
        signal
      },
      25000
    );
  } catch (err) {
    err.isTransient = err.isTransient || isTransientProviderError(err);
    throw err;
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    const httpErr = new Error(`${providerLabel} HTTP ${response.status}: ${errorText}`);
    httpErr.status = response.status;
    httpErr.errorBody = errorText;
    httpErr.isTransient = [408, 429, 500, 502, 503, 504].includes(response.status);
    throw httpErr;
  }

  const data = await response.json();
  if (data?.error?.message) {
    const apiErr = new Error(`${providerLabel} error: ${data.error.message}`);
    apiErr.status = response.status || 400;
    apiErr.errorBody = JSON.stringify(data.error);
    throw apiErr;
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content || !String(content).trim()) {
    const emptyErr = new Error(`${providerLabel} returned an empty response`);
    emptyErr.status = response.status || 502;
    emptyErr.errorBody = "Empty assistant content";
    throw emptyErr;
  }

  return {
    content: String(content),
    model: data?.model || model
  };
}

/**
 * Streams SSE tokens from an OpenAI-compatible chat completions endpoint and invokes onToken.
 */
async function streamOpenRouterCompletion({
  apiKey,
  model = OPENROUTER_LLAMA_70B_MODEL,
  messages,
  temperature = 0.65,
  maxTokens = 1024,
  signal,
  onToken,
  isCancelled,
  apiUrl = OPENROUTER_API_URL,
  headers = null,
  providerLabel = "OpenRouter"
}) {
  const upstreamRes = await fetch(apiUrl, {
    method: "POST",
    headers: headers || getOpenRouterHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true
    }),
    signal
  });

  if (!upstreamRes.ok || !upstreamRes.body) {
    const errBody = await upstreamRes.text().catch(() => "");
    throw new Error(`${providerLabel} HTTP ${upstreamRes.status}: ${errBody}`);
  }

  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let sseBuffer = "";
  let fullText = "";

  while (!(typeof isCancelled === "function" && isCancelled())) {
    const { value, done } = await reader.read();
    if (done) break;

    sseBuffer += decoder.decode(value, { stream: true });
    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === "[DONE]") continue;

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch (_) {
        continue;
      }

      if (parsed?.error?.message) {
        if (!fullText.trim()) {
          throw new Error(`${providerLabel} stream error: ${parsed.error.message}`);
        }
        break;
      }

      const token = parsed?.choices?.[0]?.delta?.content;
      if (typeof token === "string" && token.length > 0) {
        fullText += token;
        onToken?.(token);
      }
    }
  }

  if (!fullText.trim()) {
    throw new Error(`${providerLabel} stream yielded no content`);
  }

  return { fullText, model };
}

/**
 * Formats chat context and calls NVIDIA NIM (`integrate.api.nvidia.com/v1/chat/completions`).
 */
async function generateNvidiaResponse(apiKey, { message, history, liveSearch = true, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false, modelId }) {
  let searchContext = "";
  if (liveSearch) {
    try { searchContext = await fetchLiveSearchContext(message); } catch (_) { }
  }

  const messages = [
    {
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA, an advanced AI intelligence assistant powered by NVIDIA NIM and created by Karthik Raja",
        { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
      )
    }
  ];

  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        messages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  messages.push({
    role: "user",
    content: searchContext ? `${message}${searchContext}` : message
  });

  const targetModel = resolveNvidiaModelId(modelId);
  try {
    const result = await callOpenRouterCompletion({
      apiKey,
      model: targetModel,
      messages,
      temperature: agentMode ? 0.35 : 0.6,
      maxTokens: isVoiceTurn ? 420 : (agentMode ? 2048 : 1024),
      apiUrl: NVIDIA_API_URL,
      headers: getNvidiaHeaders(apiKey),
      providerLabel: "NVIDIA NIM"
    });

    return result.content;
  } catch (nvidiaErr) {
    const status = nvidiaErr?.status || 0;
    const errorBody = sanitizeError(nvidiaErr?.errorBody || nvidiaErr?.message || "Unknown NVIDIA NIM error");
    console.error("NVIDIA API failed:", status, errorBody);
    throw nvidiaErr;
  }
}

/**
 * Formats chat context and calls OpenRouter Llama 3.3 70B Instruct Free.
 */
async function generateOpenRouterResponse(apiKey, { message, history, liveSearch = true, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false }) {
  let searchContext = "";
  if (liveSearch) {
    try { searchContext = await fetchLiveSearchContext(message); } catch (_) { }
  }

  const messages = [
    {
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA, an advanced AI intelligence assistant powered by Llama 3.3 70B and created by Karthik Raja",
        { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
      )
    }
  ];

  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        messages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  messages.push({
    role: "user",
    content: searchContext ? `${message}${searchContext}` : message
  });

  const result = await callOpenRouterCompletion({
    apiKey,
    model: OPENROUTER_LLAMA_70B_MODEL,
    messages,
    temperature: agentMode ? 0.35 : 0.65,
    maxTokens: isVoiceTurn ? 420 : (agentMode ? 2048 : 1024)
  });

  return result.content;
}

async function generateGroqResponse(apiKey, { message, history, liveSearch = true, attachment, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false, modelId = "llama-3.3-70b-versatile" }) {
  const Groq = require("groq-sdk");
  const groq = new Groq({ apiKey, timeout: 25000, maxRetries: 1 });

  // Fetch live search context if enabled
  let searchContext = "";
  if (liveSearch) {
    try { searchContext = await fetchLiveSearchContext(message); } catch (_) { }
  }

  const messages = [
    {
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA, an advanced AI intelligence assistant created and built by Karthik Raja",
        { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
      )
    }
  ];

  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        messages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  const hasImage = attachment && attachment.data && attachment.mimeType?.startsWith("image/");
  const promptText = searchContext ? `${message}${searchContext}` : message;
  const userContent = hasImage
    ? [
      { type: "text", text: promptText },
      { type: "image_url", image_url: { url: `data:${attachment.mimeType};base64,${attachment.data}` } }
    ]
    : promptText;

  messages.push({
    role: "user",
    content: userContent
  });

  const requestedLower = String(modelId || "").trim().toLowerCase();
  const isOss20b = requestedLower === "groq-oss" || requestedLower === "openai/gpt-oss-20b";
  const textModels = isOss20b
    ? ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "llama-3.3-70b-versatile", "llama-3.1-8b-instant"]
    : ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.1-8b-instant"];

  const candidateModels = hasImage
    ? ["meta-llama/llama-4-scout-17b-16e-instruct", "llama-3.2-11b-vision-preview", "llama-3.2-90b-vision-preview"]
    : textModels;
  let completion = null;
  let lastError = null;

  for (const modelId of candidateModels) {
    try {
      completion = await groq.chat.completions.create({
        model: modelId,
        messages,
        temperature: 0.5,
        max_tokens: isVoiceTurn ? 420 : 1024
      });
      if (completion?.choices?.[0]?.message?.content) break;
    } catch (err) {
      lastError = err;
      console.warn(`Groq model ${modelId} failed:`, sanitizeError(err.message));
    }
  }

  if (!completion && lastError) {
    const wrapped = new Error(`Groq failed: ${sanitizeError(lastError.message)}`);
    wrapped.status = lastError?.status || lastError?.response?.status || 502;
    wrapped.isTransient = isTransientProviderError(lastError) || isTransientProviderError(wrapped);
    throw wrapped;
  }

  return completion?.choices?.[0]?.message?.content || "";
}

async function generateGeminiResponse(apiKey, { message, history, attachment, useGrounding = true, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false }) {
  const { GoogleGenerativeAI } = require("@google/generative-ai");
  const genAI = new GoogleGenerativeAI(apiKey);

  const formattedHistory = [];
  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        formattedHistory.push({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: item.content }]
        });
      }
    });
  }

  const systemPrompt = buildKnowledgeSystemPrompt(
    "VEXA, an advanced AI intelligence assistant created and built by Karthik Raja",
    { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
  );

  // Models that support googleSearch grounding (Gemini 1.5+)
  const groundingModels = [
    "gemini-2.5-flash",
    "gemini-1.5-flash",
    "gemini-1.5-flash-latest",
    "gemini-2.0-flash",
    "gemini-1.5-pro",
    "gemini-1.5-pro-latest"
  ];
  // Final fallback model that may not support tools
  const fallbackModels = ["gemini-pro"];
  const candidateGeminiModels = [...groundingModels, ...fallbackModels];

  let responseText = null;
  let lastGeminiError = null;

  for (const modelId of candidateGeminiModels) {
    try {
      // Enable Google Search grounding for supported models when no attachment
      const isGroundingModel = groundingModels.includes(modelId);
      const shouldGround = useGrounding && isGroundingModel && !attachment;
      const modelConfig = shouldGround
        ? { model: modelId, tools: [{ googleSearch: {} }] }
        : { model: modelId };

      const geminiModel = genAI.getGenerativeModel(modelConfig);
      const chat = geminiModel.startChat({
        history: [
          {
            role: "user",
            parts: [{ text: systemPrompt }]
          },
          {
            role: "model",
            parts: [{ text: "Understood. I will answer clearly and accurately, using my comprehensive knowledge from 2001 to 2026 and live web search when available." }]
          },
          ...formattedHistory
        ],
      });

      let result;
      if (attachment && attachment.data && attachment.mimeType) {
        result = await chat.sendMessage([
          {
            inlineData: {
              data: attachment.data,
              mimeType: attachment.mimeType
            }
          },
          message
        ]);
      } else {
        result = await chat.sendMessage(message);
      }
      responseText = result.response.text();
      if (responseText) break;
    } catch (err) {
      lastGeminiError = err;
      console.warn(`Gemini model ${modelId} failed:`, sanitizeError(err.message));
    }
  }

  if (!responseText && lastGeminiError) {
    throw new Error(`Gemini failed: ${sanitizeError(lastGeminiError.message)}`);
  }

  return responseText || "";
}

async function generateOpenAiResponse(apiKey, { userId = "", message, history, attachment, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false }) {
  const systemPrompt = buildKnowledgeSystemPrompt(
    "VEXA, an advanced AI assistant created and built by Karthik Raja",
    { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
  );

  const messages = [
    { role: "system", content: systemPrompt }
  ];

  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        messages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  if (attachment && attachment.data && attachment.mimeType && attachment.mimeType.startsWith("image/")) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: message },
        {
          type: "image_url",
          image_url: {
            url: `data:${attachment.mimeType};base64,${attachment.data}`
          }
        }
      ]
    });
  } else {
    messages.push({ role: "user", content: message });
  }

  const candidateModels = ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"];
  let responseText = null;
  let lastError = null;

  if (apiKey && !isPlaceholderKey(apiKey)) {
    for (const modelId of candidateModels) {
      try {
        const response = await fetchWithTimeout("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: modelId,
            messages: messages,
            temperature: 0.5,
            max_tokens: 1024
          })
        }, 25000);

        if (!response.ok) {
          const errorText = await response.text().catch(() => "");
          console.error("OpenAI API failed:", response.status, sanitizeError(errorText));
          const httpErr = new Error(`OpenAI HTTP ${response.status}: ${sanitizeError(errorText)}`);
          httpErr.status = response.status;
          httpErr.isTransient = [408, 429, 500, 502, 503, 504].includes(response.status);
          throw httpErr;
        }

        const data = await response.json();
        responseText = data.choices?.[0]?.message?.content || "";
        if (responseText) break;
      } catch (err) {
        lastError = err;
        console.warn(`OpenAI model ${modelId} failed:`, sanitizeError(err.message));
      }
    }
  }

  // OpenRouter fallback for OpenAI (`openai/gpt-4o-mini`) before falling back to Groq
  if (!responseText) {
    const openRouterKey = (process.env.OPENROUTER_API_KEY || resolveApiKey("openrouter", readSettings(userId)) || "").trim();
    if (!isPlaceholderKey(openRouterKey)) {
      try {
        console.warn("OpenAI direct unavailable/failed, trying OpenRouter openai/gpt-4o-mini fallback.");
        const orResult = await callOpenRouterCompletion({
          apiKey: openRouterKey,
          model: "openai/gpt-4o-mini",
          messages,
          temperature: agentMode ? 0.35 : 0.5,
          maxTokens: isVoiceTurn ? 420 : (agentMode ? 2048 : 1024),
          providerLabel: "OpenRouter (OpenAI)"
        });
        if (orResult?.content) {
          responseText = orResult.content;
        }
      } catch (orErr) {
        lastError = orErr;
        console.error("OpenRouter OpenAI fallback failed:", sanitizeError(orErr.message));
      }
    }
  }

  if (!responseText && lastError) {
    const wrapped = new Error(`OpenAI failed: ${sanitizeError(lastError.message)}`);
    wrapped.status = lastError?.status || 502;
    wrapped.isTransient = lastError?.isTransient || isTransientProviderError(lastError);
    throw wrapped;
  }

  return responseText || "";
}

async function generateClaudeResponse(apiKey, { userId = "", message, history, attachment, customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn = false, agentMode = false }) {
  const systemPrompt = buildKnowledgeSystemPrompt(
    "VEXA, an advanced AI assistant created and built by Karthik Raja",
    { customInstructions, gemSystemPrompt, preferredLanguage, isVoiceTurn, agentMode }
  );

  const rawMessages = [];
  if (history && Array.isArray(history)) {
    history.forEach(item => {
      if (item && item.content) {
        rawMessages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  const userContent = [];
  if (attachment && attachment.data && attachment.mimeType && attachment.mimeType.startsWith("image/")) {
    userContent.push({
      type: "image",
      source: {
        type: "base64",
        media_type: attachment.mimeType,
        data: attachment.data
      }
    });
  }

  userContent.push({ type: "text", text: message });
  rawMessages.push({ role: "user", content: userContent });

  // Format messages to strictly alternate roles and ensure first message is user (Anthropic API requirement)
  const formattedMessages = [];
  for (let i = 0; i < rawMessages.length; i++) {
    const m = rawMessages[i];
    if (formattedMessages.length === 0 && m.role !== "user") {
      continue;
    }
    if (formattedMessages.length > 0 && formattedMessages[formattedMessages.length - 1].role === m.role) {
      // Merge consecutive same-role text contents
      const prev = formattedMessages[formattedMessages.length - 1];
      if (typeof prev.content === "string" && typeof m.content === "string") {
        prev.content += `\n\n${m.content}`;
      } else if (Array.isArray(prev.content) && Array.isArray(m.content)) {
        prev.content.push(...m.content);
      } else {
        formattedMessages.push(m);
      }
    } else {
      formattedMessages.push(m);
    }
  }

  if (formattedMessages.length === 0) {
    formattedMessages.push({ role: "user", content: userContent });
  }

  const candidateModels = [
    "claude-3-5-sonnet-latest",
    "claude-3-5-haiku-latest",
    "claude-3-7-sonnet-latest",
    "claude-sonnet-4-20250514",
    "claude-3-5-sonnet-20241022",
    "claude-3-5-haiku-20241022"
  ];
  let responseText = null;
  let lastError = null;

  if (apiKey && !isPlaceholderKey(apiKey)) {
    for (const modelId of candidateModels) {
      try {
        const response = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: modelId,
            max_tokens: 1024,
            system: systemPrompt,
            messages: formattedMessages
          })
        }, 25000);

        if (!response.ok) {
          const errorText = await response.text().catch(() => "");
          console.error("Claude API failed:", response.status, sanitizeError(errorText));
          const httpErr = new Error(`Claude HTTP ${response.status}: ${sanitizeError(errorText)}`);
          httpErr.status = response.status;
          httpErr.isTransient = [408, 429, 500, 502, 503, 504].includes(response.status);
          throw httpErr;
        }

        const data = await response.json();
        responseText = data.content?.[0]?.text || "";
        if (responseText) break;
      } catch (err) {
        lastError = err;
        console.warn(`Claude model ${modelId} failed:`, sanitizeError(err.message));
      }
    }
  }

  // OpenRouter fallback for Claude (`anthropic/claude-3.5-haiku`) before falling back to Groq
  if (!responseText) {
    const openRouterKey = (process.env.OPENROUTER_API_KEY || resolveApiKey("openrouter", readSettings(userId)) || "").trim();
    if (!isPlaceholderKey(openRouterKey)) {
      try {
        console.warn("Claude direct unavailable/failed, trying OpenRouter anthropic/claude-3.5-haiku fallback.");
        const openRouterMessages = [{ role: "system", content: systemPrompt }];
        if (history && Array.isArray(history)) {
          history.forEach((item) => {
            if (item && item.content) {
              openRouterMessages.push({
                role: item.role === "assistant" ? "assistant" : "user",
                content: item.content
              });
            }
          });
        }
        if (attachment && attachment.data && attachment.mimeType && attachment.mimeType.startsWith("image/")) {
          openRouterMessages.push({
            role: "user",
            content: [
              { type: "text", text: message },
              {
                type: "image_url",
                image_url: { url: `data:${attachment.mimeType};base64,${attachment.data}` }
              }
            ]
          });
        } else {
          openRouterMessages.push({ role: "user", content: message });
        }

        const orResult = await callOpenRouterCompletion({
          apiKey: openRouterKey,
          model: "anthropic/claude-3.5-haiku",
          messages: openRouterMessages,
          temperature: agentMode ? 0.35 : 0.6,
          maxTokens: isVoiceTurn ? 420 : (agentMode ? 2048 : 1024),
          providerLabel: "OpenRouter (Claude)"
        });
        if (orResult?.content) {
          responseText = orResult.content;
        }
      } catch (orErr) {
        lastError = orErr;
        console.error("OpenRouter Claude fallback failed:", sanitizeError(orErr.message));
      }
    }
  }

  if (!responseText && lastError) {
    const wrapped = new Error(`Claude failed: ${sanitizeError(lastError.message)}`);
    wrapped.status = lastError?.status || 502;
    wrapped.isTransient = lastError?.isTransient || isTransientProviderError(lastError);
    throw wrapped;
  }

  return responseText || "";
}

async function executeAiGeneration(modelName, apiKey, payload) {
  const m = (modelName || "").toLowerCase();
  const hasImage = payload.attachment && payload.attachment.data && payload.attachment.mimeType?.startsWith("image/");
  if (isNvidiaModelRequest(m)) {
    return await generateNvidiaResponse(apiKey, { ...payload, modelId: m });
  } else if (m === "openrouter-llama-70b") {
    return await generateOpenRouterResponse(apiKey, payload);
  } else if (
    m === "llama-3.3-70b-versatile" ||
    m === "groq" ||
    m === "groq-70b" ||
    m === "groq-oss" ||
    m === "vexa-agent-pro" ||
    m === "openai/gpt-oss-120b" ||
    m === "openai/gpt-oss-20b"
  ) {
    const settings = readSettings(payload.userId || "");
    const openRouterKey = resolveApiKey("openrouter", settings).trim();
    const groqKey = (apiKey && !isPlaceholderKey(apiKey) ? apiKey : resolveApiKey("groq", settings)).trim();

    if (!isPlaceholderKey(groqKey)) {
      try {
        return await generateGroqResponse(groqKey, { ...payload, modelId: m });
      } catch (groqErr) {
        console.warn(`Groq (${m}) attempt failed:`, sanitizeError(groqErr.message));
        if (!hasImage && !isPlaceholderKey(openRouterKey)) {
          try {
            return await generateOpenRouterResponse(openRouterKey, payload);
          } catch (orErr) {
            console.warn("OpenRouter Llama 3.3 70B fallback failed:", sanitizeError(orErr.message));
          }
        }
        if (hasImage) {
          const geminiKey = resolveApiKey("gemini", settings);
          if (!isPlaceholderKey(geminiKey)) {
            return await generateGeminiResponse(geminiKey, payload);
          }
        }
        throw groqErr;
      }
    }

    if (!hasImage && !isPlaceholderKey(openRouterKey)) {
      return await generateOpenRouterResponse(openRouterKey, payload);
    }

    throw new Error("Missing GROQ_API_KEY and OPENROUTER_API_KEY.");
  } else if (m === "gemini") {
    return await generateGeminiResponse(apiKey, payload);
  } else if (m === "openai") {
    return await generateOpenAiResponse(apiKey, payload);
  } else if (m === "claude" || m === "anthropic") {
    return await generateClaudeResponse(apiKey, payload);
  }
  throw new Error(`Unsupported model: ${modelName}`);
}

function formatDisplayModelName(modelKey) {
  const m = String(modelKey || "").trim().toLowerCase();
  if (!m) return "Groq 70B";
  if (isNvidiaModelRequest(m)) return resolveNvidiaModelId(modelKey);
  if (m === "vexa-agent-pro") return "VEXA-Agent-Pro";
  if (m === "openai") return "OpenAI";
  if (m === "claude" || m === "anthropic") return "Claude";
  if (m === "gemini") return "Gemini";
  if (m === "groq-oss" || m === "openai/gpt-oss-20b") return "Groq GPT-OSS 20B";
  if (m === "openai/gpt-oss-120b") return "Groq GPT-OSS 120B";
  if (isLlama70bModelRequest(m) || m === "openrouter-llama-70b") return "Groq 70B";
  return modelKey;
}

// -------------------------------------------------------------
// CHAT API HANDLER (Supports /api/v1/chat and /api/chat)
// -------------------------------------------------------------
async function handleChatRequest(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const {
    message,
    history,
    messages: bodyMessages,
    session_id,
    model,
    attachment,
    liveWeb = true,
    image,
    images,
    customInstructions,
    gemSystemPrompt,
    preferredLanguage,
    isVoiceTurn = false,
    agentMode = false
  } = body;
  const userId = extractUserId(req);
  console.log(
    `[API] ${req.method} ${req.originalUrl} | uid=${userId || "anon"} | model=${model || "auto"} | msgLen=${typeof message === "string" ? message.length : 0}`
  );
  const conversationHistory = Array.isArray(history) ? history : (Array.isArray(bodyMessages) ? bodyMessages : []);

  if (!message && !attachment && !image && !(images && images.length)) {
    return res.status(400).json({ error: "Message or image is required" });
  }

  // Extract image if sent as image/images base64 URL
  const rawImage = image || (Array.isArray(images) && images[0]);
  let finalAttachment = attachment;
  if (!finalAttachment && rawImage && typeof rawImage === "string") {
    let mimeType = "image/jpeg";
    let data = rawImage;
    if (rawImage.startsWith("data:")) {
      const parts = rawImage.split(";base64,");
      mimeType = parts[0].replace("data:", "") || "image/jpeg";
      data = parts[1];
    }
    finalAttachment = { data, mimeType, fileName: "image.jpg" };
  }

  const settings = readSettings(userId);
  const savedPers = userId ? readPersonalization(userId) : {};
  const effectiveCustomInstructions =
    customInstructions !== undefined
      ? customInstructions
      : (savedPers.aboutYou || savedPers.responseStyle
        ? { aboutYou: savedPers.aboutYou, responseStyle: savedPers.responseStyle }
        : null);
  const effectivePreferredLanguage = preferredLanguage || savedPers.preferredLanguage || "auto";

  const activeModel = (model || settings.defaultModel || "groq").toLowerCase();
  const isAgentActive = Boolean(agentMode) || activeModel === "vexa-agent-pro";
  trackUserRequestContext(userId, session_id, { model: activeModel, agentMode: isAgentActive, endpoint: "/api/v1/chat" });

  // Resolve API Key for requested model
  const apiKey = resolveApiKey(activeModel === "vexa-agent-pro" ? "groq" : activeModel, settings);
  const isPlaceholder = isPlaceholderKey(apiKey);

  const aiPayload = {
    userId,
    message: message || "Please analyze this image in detail.",
    history: conversationHistory,
    attachment: finalAttachment,
    useGrounding: liveWeb !== false,
    liveSearch: liveWeb !== false,
    customInstructions: effectiveCustomInstructions,
    gemSystemPrompt: gemSystemPrompt || "",
    preferredLanguage: effectivePreferredLanguage,
    isVoiceTurn: Boolean(isVoiceTurn),
    agentMode: isAgentActive
  };

  // Determine priority order of models to attempt (explicit requested model first, then fallbacks)
  const isExplicitNvidia = isNvidiaModelRequest(activeModel);
  const isExplicitOpenAi = activeModel === "openai";
  const isExplicitClaude = activeModel === "claude" || activeModel === "anthropic";
  const isExplicitGemini = activeModel === "gemini";
  const isExplicitVexaAgent = activeModel === "vexa-agent-pro";
  let primaryFailureReason = null;
  const modelsToAttempt = [];

  if (isExplicitNvidia) {
    if (!isPlaceholder && apiKey) {
      modelsToAttempt.push({ model: activeModel, key: apiKey, isPrimary: true });
    } else {
      primaryFailureReason = "Missing NVIDIA_API_KEY";
      console.error("NVIDIA API failed:", 401, "NVIDIA_API_KEY is missing or placeholder.");
    }
  } else if (isExplicitOpenAi || isExplicitClaude || isExplicitGemini) {
    const openRouterFallbackKey = resolveApiKey("openrouter", settings).trim();
    const canTryOpenRouterProxy =
      (isExplicitOpenAi || isExplicitClaude) && !isPlaceholderKey(openRouterFallbackKey);
    if ((!isPlaceholder && apiKey) || canTryOpenRouterProxy) {
      modelsToAttempt.push({ model: activeModel, key: apiKey, isPrimary: true });
    } else {
      const envVarHint = isExplicitOpenAi
        ? "OPENAI_API_KEY"
        : isExplicitClaude
          ? "ANTHROPIC_API_KEY"
          : "GEMINI_API_KEY";
      primaryFailureReason = `Missing ${envVarHint}`;
      console.error(`${formatDisplayModelName(activeModel)} API failed:`, 401, `${envVarHint} is missing or placeholder.`);
    }
  } else if (isExplicitVexaAgent) {
    const openRouterKey = resolveApiKey("openrouter", settings).trim();
    const groqKey = resolveApiKey("groq", settings).trim();
    if (!isPlaceholderKey(groqKey)) {
      modelsToAttempt.push({ model: "vexa-agent-pro", key: groqKey, isPrimary: true });
    } else if (!isPlaceholderKey(openRouterKey)) {
      modelsToAttempt.push({ model: "vexa-agent-pro", key: openRouterKey, isPrimary: true });
    } else {
      primaryFailureReason = "Missing GROQ_API_KEY";
      console.error("VEXA-Agent-Pro failed:", 401, "GROQ_API_KEY / OPENROUTER_API_KEY is missing.");
    }
  } else if (isLlama70bModelRequest(activeModel)) {
    const groqKey = resolveApiKey("groq", settings).trim();
    const openRouterKey = resolveApiKey("openrouter", settings).trim();
    if (!isPlaceholderKey(groqKey)) {
      modelsToAttempt.push({ model: "groq", key: groqKey, isPrimary: true });
    }
    if (!isPlaceholderKey(openRouterKey)) {
      modelsToAttempt.push({ model: "openrouter-llama-70b", key: openRouterKey, isPrimary: true });
    }
  } else if (!isPlaceholder) {
    modelsToAttempt.push({ model: activeModel, key: apiKey, isPrimary: true });
  }

  const otherModels = ["groq", "gemini", "openai", "claude"].filter(
    (m) =>
      m !== activeModel &&
      !(isExplicitClaude && m === "claude") &&
      !(isLlama70bModelRequest(activeModel) && m === "groq") &&
      !(isExplicitVexaAgent && m === "groq")
  );
  for (const altModel of otherModels) {
    const altKey = resolveApiKey(altModel, settings);
    if (!isPlaceholderKey(altKey)) {
      modelsToAttempt.push({ model: altModel, key: altKey, isPrimary: false });
    }
  }

  // If no live models are configured at all, return safe mock response
  if (modelsToAttempt.length === 0) {
    const mockReply = getMockResponse(message, activeModel);
    const displayModel = formatDisplayModelName(activeModel || "vexa-demo");
    return res.status(200).json({
      success: true,
      reply: mockReply,
      response: mockReply,
      text: mockReply,
      model: displayModel,
      modelUsed: displayModel,
      session_id: session_id || "",
      liveWeb: false
    });
  }

  // Attempt generation with cascade fallback + automatic retry on transient 429/502/503/timeout
  let finalResponse = null;
  let usedModel = formatDisplayModelName(activeModel || "llama-3.3-70b-versatile");
  let lastAttemptError = null;

  const formatOutcomeModelLabel = (candidate) => {
    const baseLabel = formatDisplayModelName(candidate.model);
    if (candidate.isPrimary) {
      return baseLabel;
    }
    if (isExplicitNvidia) {
      const fallbackName =
        candidate.model === "groq"
          ? "Groq Fallback"
          : candidate.model === "gemini"
            ? "Gemini Fallback"
            : `${baseLabel} Fallback`;
      return `${resolveNvidiaModelId(activeModel)} (NVIDIA Failed: ${primaryFailureReason || "Unavailable"} -> ${fallbackName})`;
    }
    if (isExplicitOpenAi || isExplicitClaude || isExplicitGemini || isExplicitVexaAgent) {
      return `${baseLabel} (Fallback)`;
    }
    return baseLabel;
  };

  // Multi-Step Tool-Calling Agent Loop when Agent Mode or VEXA-Agent-Pro is active
  if (isAgentActive) {
    const agentOutcome = await runMultiStepAgent({
      userId,
      message: message || "Please analyze this image in detail.",
      history: conversationHistory,
      attachment: finalAttachment,
      liveWeb: liveWeb !== false,
      customInstructions: effectiveCustomInstructions,
      gemSystemPrompt: gemSystemPrompt || "",
      preferredLanguage: effectivePreferredLanguage,
      isVoiceTurn: Boolean(isVoiceTurn),
      modelsToAttempt,
      formatOutcomeModelLabel,
      ragEngine,
      fetchLiveSearchContext,
      executeAiGeneration,
      resolveApiKey,
      readSettings,
      isPlaceholderKey,
      sanitizeError,
      isTransientProviderError
    });

    if (agentOutcome.reply && String(agentOutcome.reply).trim()) {
      const resolvedAgentModel =
        isExplicitVexaAgent && agentOutcome.usedModel && !String(agentOutcome.usedModel).includes("Fallback")
          ? "VEXA-Agent-Pro"
          : (agentOutcome.usedModel || usedModel);
      return res.status(200).json({
        success: true,
        reply: agentOutcome.reply,
        response: agentOutcome.reply,
        text: agentOutcome.reply,
        model: resolvedAgentModel,
        modelUsed: resolvedAgentModel,
        agentSteps: agentOutcome.agentSteps,
        usedDocs: agentOutcome.usedDocs,
        session_id: session_id || "",
        liveWeb: Boolean(agentOutcome.usedWeb)
      });
    }
    lastAttemptError = agentOutcome.lastError || lastAttemptError;
  }

  // Standard RAG Context Injection (when user has active indexed documents in non-agent chat)
  if (ragEngine.hasUserDocuments(userId) && aiPayload.message) {
    try {
      const geminiKey = resolveApiKey("gemini", settings);
      const chunks = await ragEngine.retrieveRelevantChunks(userId, aiPayload.message, 4, {
        geminiApiKey: isPlaceholderKey(geminiKey) ? "" : geminiKey
      });
      if (chunks.length > 0) {
        const ragContext = chunks
          .map((c) => `[Doc: ${c.docName} | Chunk #${c.chunkIndex + 1}]\n${c.text}`)
          .join("\n\n");
        aiPayload.message = `${aiPayload.message}\n\n---\nUPLOADED DOCUMENT CONTEXT (cite using [Doc: <fileName>]):\n${ragContext}\n---`;
      }
    } catch (ragErr) {
      console.warn("Standard chat RAG retrieval skipped:", sanitizeError(ragErr.message));
    }
  }

  for (let i = 0; i < modelsToAttempt.length; i += 1) {
    const candidate = modelsToAttempt[i];
    try {
      const candidateReply = await executeAiGeneration(candidate.model, candidate.key, aiPayload);
      if (candidateReply && String(candidateReply).trim()) {
        finalResponse = String(candidateReply);
        usedModel = formatOutcomeModelLabel(candidate);
        break;
      }
    } catch (err) {
      lastAttemptError = err;
      if (candidate.isPrimary) {
        primaryFailureReason = err?.status
          ? String(err.status)
          : sanitizeError(err?.message || "Error").slice(0, 60);
      }

      // If this was the only configured provider and hit 429/502/503/timeout, retry once before failing
      const hasNextCandidate = i < modelsToAttempt.length - 1;
      if (!hasNextCandidate && isTransientProviderError(err)) {
        try {
          await new Promise((r) => setTimeout(r, 350));
          const retryReply = await executeAiGeneration(candidate.model, candidate.key, aiPayload);
          if (retryReply && String(retryReply).trim()) {
            finalResponse = String(retryReply);
            usedModel = formatOutcomeModelLabel(candidate);
            break;
          }
        } catch (retryErr) {
          lastAttemptError = retryErr;
        }
      }

      console.warn(
        `Provider ${candidate.model} failed${isTransientProviderError(err) ? " (429/timeout/5xx)" : ""}, attempting next fallback:`,
        sanitizeError(err.message)
      );
    }
  }

  if (finalResponse && finalResponse.trim()) {
    return res.status(200).json({
      success: true,
      reply: finalResponse,
      response: finalResponse,
      text: finalResponse,
      model: usedModel,
      modelUsed: usedModel,
      session_id: session_id || "",
      liveWeb: liveWeb !== false
    });
  }

  // Graceful fallback if all configured live providers fail
  console.error("All AI provider attempts failed:", sanitizeError(lastAttemptError?.message || "Unknown error"));

  const safeFallback = getMockResponse(message, activeModel);
  if (!safeFallback || !String(safeFallback).trim()) {
    return res.status(502).json({
      success: false,
      error: sanitizeError(lastAttemptError?.message || "AI service returned an empty response.")
    });
  }

  return res.status(200).json({
    success: true,
    reply: safeFallback,
    response: safeFallback,
    text: safeFallback,
    model: usedModel,
    session_id: session_id || "",
    source: "fallback"
  });
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

app.post(["/api/v1/chat", "/api/chat"], asyncHandler(handleChatRequest));

// -------------------------------------------------------------
// GROQ CHAT ENDPOINT (POST /api/groq-chat, aliased to /api/hf-chat)
// Ultra-fast OpenAI-compatible endpoint with multi-model cascade & Gemini fallback
// -------------------------------------------------------------
async function handleGroqChatRequest(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const {
    message,
    history,
    messages: bodyMessages,
    session_id,
    liveWeb = true,
    image,
    images,
    attachment,
    model: requestedModel,
    customInstructions,
    gemSystemPrompt: rawGroqGemPrompt,
    preferredLanguage: rawGroqPreferredLanguage,
    isVoiceTurn = false,
    agentMode = false
  } = body;
  const isGroqAgentMode =
    Boolean(agentMode) || String(requestedModel || "").toLowerCase() === "vexa-agent-pro";
  const userId = extractUserId(req);
  console.log(
    `[API] ${req.method} ${req.originalUrl} | uid=${userId || "anon"} | model=${requestedModel || "groq"} | msgLen=${typeof message === "string" ? message.length : 0}`
  );
  const conversationHistory = Array.isArray(history) ? history : (Array.isArray(bodyMessages) ? bodyMessages : []);

  if (!message && !image && !(images && images.length) && !attachment) {
    return res.status(400).json({ error: "Message or image is required" });
  }

  trackUserRequestContext(userId, session_id, { model: requestedModel || "groq", agentMode: isGroqAgentMode, endpoint: "/api/groq-chat" });

  // Route NVIDIA NIM, OpenAI, Claude, Gemini, or Agent Mode / VEXA-Agent-Pro through handleChatRequest (which runs the multi-step Agent Loop)
  const lowerRequested = String(requestedModel || "").trim().toLowerCase();
  if (
    isGroqAgentMode ||
    isNvidiaModelRequest(requestedModel) ||
    lowerRequested === "openai" ||
    lowerRequested === "claude" ||
    lowerRequested === "anthropic" ||
    lowerRequested === "gemini"
  ) {
    return handleChatRequest(req, res);
  }

  const savedPers = userId ? readPersonalization(userId) : {};
  const effectiveCustomInstructions =
    customInstructions !== undefined
      ? customInstructions
      : (savedPers.aboutYou || savedPers.responseStyle
        ? { aboutYou: savedPers.aboutYou, responseStyle: savedPers.responseStyle }
        : null);
  const effectivePreferredLanguage = rawGroqPreferredLanguage || savedPers.preferredLanguage || "auto";
  const effectiveGemPrompt = rawGroqGemPrompt || "";

  // Extract attached image if present (via image, images, or attachment)
  const rawImage = image || (Array.isArray(images) && images[0]) || (attachment && attachment.data ? `data:${attachment.mimeType || 'image/jpeg'};base64,${attachment.data}` : null);
  let hasImage = false;
  let imageData = null;
  let imageMimeType = "image/jpeg";
  let imageUrl = null;

  if (rawImage && typeof rawImage === "string") {
    hasImage = true;
    if (rawImage.startsWith("data:")) {
      const parts = rawImage.split(";base64,");
      imageMimeType = parts[0].replace("data:", "") || "image/jpeg";
      imageData = parts[1];
      imageUrl = rawImage;
    } else {
      imageData = rawImage;
      imageMimeType = attachment?.mimeType || "image/jpeg";
      imageUrl = `data:${imageMimeType};base64,${imageData}`;
    }
  } else if (attachment && attachment.data) {
    hasImage = true;
    imageData = attachment.data;
    imageMimeType = attachment.mimeType || "image/jpeg";
    imageUrl = `data:${imageMimeType};base64,${imageData}`;
  }

  const effectiveMessage = message || (hasImage ? "Please analyze this attached image in detail." : "");
  const userSettings = readSettings(userId);
  const openRouterKey = resolveApiKey("openrouter", userSettings).trim();
  const groqKey = resolveApiKey("groq", userSettings).trim();
  const geminiKeyDirect = resolveApiKey("gemini", userSettings).trim();
  const hasOpenRouterKey = !isPlaceholderKey(openRouterKey);
  const hasGroqKey = !isPlaceholderKey(groqKey);
  const hasGeminiKey = !isPlaceholderKey(geminiKeyDirect);

  if (!hasOpenRouterKey && !hasGroqKey && !hasGeminiKey) {
    const demoReply = `[Groq Demo Response]:\n\nHello! I received your message: "${effectiveMessage}". To enable live inference, please set OPENROUTER_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY in your backend .env file.`;
    return res.status(200).json({
      success: true,
      reply: demoReply,
      response: demoReply,
      text: demoReply,
      model: "llama-3.3-70b-versatile",
      session_id: session_id || "",
      source: "mock",
      liveWeb: false
    });
  }

  // Live search context + optional RAG document context for regular Groq chat
  let liveCtx = "";
  if (liveWeb !== false && !hasImage) {
    try {
      liveCtx = await fetchLiveSearchContext(effectiveMessage);
    } catch (_) { }
  }

  let ragCtx = "";
  if (ragEngine.hasUserDocuments(userId)) {
    try {
      const geminiKey = resolveApiKey("gemini", userSettings);
      const chunks = await ragEngine.retrieveRelevantChunks(userId, effectiveMessage, 4, {
        geminiApiKey: isPlaceholderKey(geminiKey) ? "" : geminiKey
      });
      if (chunks.length > 0) {
        ragCtx = `\n\n---\nUPLOADED DOCUMENT CONTEXT (cite using [Doc: <fileName>]):\n${chunks
          .map((c) => `[Doc: ${c.docName} | Chunk #${c.chunkIndex + 1}]\n${c.text}`)
          .join("\n\n")}\n---`;
      }
    } catch (ragErr) {
      console.warn("Groq chat RAG retrieval skipped:", sanitizeError(ragErr.message));
    }
  }

  const messages = [
    {
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA, an advanced AI intelligence assistant powered by Groq and created by Karthik Raja",
        {
          customInstructions: effectiveCustomInstructions,
          gemSystemPrompt: effectiveGemPrompt,
          preferredLanguage: effectivePreferredLanguage,
          isVoiceTurn: Boolean(isVoiceTurn),
          agentMode: isGroqAgentMode
        }
      )
    }
  ];

  if (conversationHistory && Array.isArray(conversationHistory)) {
    conversationHistory.forEach(item => {
      if (item && item.content) {
        messages.push({
          role: item.role === "assistant" ? "assistant" : "user",
          content: item.content
        });
      }
    });
  }

  const promptText = `${effectiveMessage}${ragCtx || ""}${liveCtx || ""}`;
  const userContent = hasImage
    ? [
      { type: "text", text: promptText },
      { type: "image_url", image_url: { url: imageUrl } }
    ]
    : promptText;

  messages.push({
    role: "user",
    content: userContent
  });

  const reqModelLower = String(requestedModel || "").trim().toLowerCase();
  const isOss20bRequested = reqModelLower === "groq-oss" || reqModelLower === "openai/gpt-oss-20b";
  const isLlama70bRequested = !reqModelLower || isLlama70bModelRequest(reqModelLower);

  let reply = null;
  let successfulModel = null;
  let lastErrorDetail = null;

  // Primary Groq models: use llama-3.3-70b-versatile for Groq 70B (`groq`/`groq-70b`) and openai/gpt-oss-20b for GPT-OSS 20B
  const groqPrimary = isOss20bRequested
    ? "openai/gpt-oss-20b"
    : isLlama70bRequested || reqModelLower === "vexa-agent-pro"
      ? "llama-3.3-70b-versatile"
      : requestedModel;

  const defaultCascade = [
    groqPrimary,
    "llama-3.3-70b-versatile",
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "llama-3.1-8b-instant"
  ];

  const candidateModels = hasImage
    ? [
      "meta-llama/llama-4-scout-17b-16e-instruct",
      "llama-3.2-11b-vision-preview",
      "llama-3.2-90b-vision-preview"
    ]
    : [...new Set(defaultCascade)];

  if (hasGroqKey) {
    let sawTransientGroqError = false;
    for (const modelId of candidateModels) {
      try {
        const response = await fetchWithTimeout(
          "https://api.groq.com/openai/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${groqKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: modelId,
              messages: messages,
              max_tokens: isVoiceTurn ? 420 : (isGroqAgentMode ? 2048 : 1024),
              temperature: isGroqAgentMode ? 0.35 : 0.7
            })
          },
          25000
        );

        if (!response.ok) {
          const errorText = await response.text().catch(() => "");
          console.warn(`Groq API notice [HTTP ${response.status}] for model ${modelId}:`, sanitizeError(errorText));
          lastErrorDetail = `HTTP ${response.status}: ${errorText}`;
          if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
            sawTransientGroqError = true;
          }
          continue;
        }

        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content;
        if (content && content.trim()) {
          reply = content;
          successfulModel = modelId;
          break;
        }
      } catch (fetchErr) {
        console.warn(`Groq fetch exception for model ${modelId}:`, sanitizeError(fetchErr.message));
        lastErrorDetail = fetchErr.message;
        if (isTransientProviderError(fetchErr)) {
          sawTransientGroqError = true;
        }
      }
    }

    // If Groq hit transient 429/502/503/timeout and no Gemini fallback key exists, retry primary once quickly
    if (!reply && sawTransientGroqError && !hasGeminiKey && candidateModels[0]) {
      try {
        await new Promise((r) => setTimeout(r, 350));
        const retryRes = await fetchWithTimeout(
          "https://api.groq.com/openai/v1/chat/completions",
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${groqKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: candidateModels[0],
              messages,
              max_tokens: isVoiceTurn ? 420 : (isGroqAgentMode ? 2048 : 1024),
              temperature: isGroqAgentMode ? 0.35 : 0.7
            })
          },
          25000
        );
        if (retryRes.ok) {
          const retryData = await retryRes.json();
          const retryContent = retryData?.choices?.[0]?.message?.content;
          if (retryContent && retryContent.trim()) {
            reply = retryContent;
            successfulModel = candidateModels[0];
          }
        }
      } catch (_) { }
    }
  }

  if (reply && String(reply).trim()) {
    const resolvedModel = reqModelLower === "vexa-agent-pro"
      ? "VEXA-Agent-Pro"
      : successfulModel === "llama-3.3-70b-versatile"
        ? "Groq 70B"
        : successfulModel === "openai/gpt-oss-20b"
          ? "Groq GPT-OSS 20B"
          : formatDisplayModelName(successfulModel || (hasImage ? "llama-4-scout-vision" : "llama-3.3-70b-versatile"));
    return res.status(200).json({
      success: true,
      reply,
      response: reply,
      text: reply,
      model: resolvedModel,
      modelUsed: resolvedModel,
      session_id: session_id || "",
      source: "groq",
      liveWeb: liveWeb !== false
    });
  }

  // Fallback to OpenRouter Llama 3.3 70B if direct Groq models failed or GROQ_API_KEY is missing
  if (!hasImage && isLlama70bRequested && hasOpenRouterKey) {
    try {
      const orResult = await callOpenRouterCompletion({
        apiKey: openRouterKey,
        model: OPENROUTER_LLAMA_70B_MODEL,
        messages,
        maxTokens: isVoiceTurn ? 420 : (isGroqAgentMode ? 2048 : 1024),
        temperature: isGroqAgentMode ? 0.35 : 0.7
      });
      const resolvedModelLabel = reqModelLower === "vexa-agent-pro"
        ? "VEXA-Agent-Pro"
        : "Groq 70B";
      return res.status(200).json({
        success: true,
        reply: orResult.content,
        response: orResult.content,
        text: orResult.content,
        model: resolvedModelLabel,
        modelUsed: resolvedModelLabel,
        session_id: session_id || "",
        source: "openrouter",
        liveWeb: liveWeb !== false
      });
    } catch (orErr) {
      console.warn("OpenRouter Llama 3.3 70B fallback failed:", sanitizeError(orErr.message));
      lastErrorDetail = orErr.message;
    }
  }

  // If Groq models fail or vision delegation is needed, delegate to Gemini multimodal
  console.log("Delegating request to Gemini multimodal vision endpoint...");

  let fallbackText = null;
  try {
    const geminiKey = resolveApiKey("gemini", userSettings);
    if (!isPlaceholderKey(geminiKey)) {
      const geminiAttachment = hasImage
        ? { data: imageData, mimeType: imageMimeType, fileName: attachment?.fileName || "image.jpg" }
        : attachment;

      const geminiReply = await generateGeminiResponse(geminiKey, {
        message: effectiveMessage,
        history: conversationHistory,
        attachment: geminiAttachment,
        useGrounding: liveWeb !== false,
        customInstructions: effectiveCustomInstructions,
        gemSystemPrompt: effectiveGemPrompt,
        preferredLanguage: effectivePreferredLanguage,
        isVoiceTurn: Boolean(isVoiceTurn)
      });
      if (geminiReply && String(geminiReply).trim()) {
        const resolvedModel = hasImage ? "gemini-2.5-flash (vision) (Fallback)" : "Gemini (Fallback)";
        return res.status(200).json({
          success: true,
          reply: geminiReply,
          response: geminiReply,
          text: geminiReply,
          model: resolvedModel,
          modelUsed: resolvedModel,
          session_id: session_id || "",
          source: hasImage ? "gemini-multimodal" : "gemini-fallback",
          liveWeb: liveWeb !== false
        });
      }
    }
  } catch (fallbackErr) {
    console.error("Gemini fallback exception:", sanitizeError(fallbackErr.message));
  }

  if (!fallbackText) {
    fallbackText = `**[VEXA • Vision]**\n\nI received your request${hasImage ? " and image" : ""}: "${effectiveMessage}"\n\n*(Note: Vision model notice: ${sanitizeError(lastErrorDetail || "Service temporarily unavailable")}. Please verify your API keys or switch to Gemini (Default).)*`;
  }

  if (!fallbackText || !String(fallbackText).trim()) {
    return res.status(502).json({
      success: false,
      error: sanitizeError(lastErrorDetail || "AI service returned an empty response.")
    });
  }

  return res.status(200).json({
    success: true,
    reply: fallbackText,
    response: fallbackText,
    text: fallbackText,
    model: hasImage ? "gemini-2.5-flash (vision)" : "llama-3.3-70b-versatile",
    session_id: session_id || "",
    source: "fallback",
    liveWeb: liveWeb !== false,
    error: sanitizeError(lastErrorDetail || "Groq error")
  });
}

app.post(["/api/groq-chat", "/api/v1/groq-chat", "/api/hf-chat", "/api/v1/hf-chat"], asyncHandler(handleGroqChatRequest));

// -------------------------------------------------------------
// STREAMING VOICE SSE ENDPOINT (POST /api/voice-stream)
// Low-latency Server-Sent Events streaming Groq tokens for instant sentence-1 TTS
// -------------------------------------------------------------
// Cache unavailable Groq model IDs (HTTP 404 model_not_found) for 5 minutes to eliminate wasted round-trips
const groqModelCooldownUntil = new Map();
const GROQ_MODEL_COOLDOWN_MS = 5 * 60 * 1000;

async function handleVoiceStreamRequest(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const {
    message,
    history,
    messages: bodyMessages,
    session_id,
    liveWeb = true,
    model: requestedModel,
    customInstructions,
    gemSystemPrompt,
    preferredLanguage,
    agentMode = false
  } = body;
  const isVoiceAgentMode =
    Boolean(agentMode) || String(requestedModel || "").toLowerCase() === "vexa-agent-pro";

  const userId = extractUserId(req);
  const effectiveMessage = typeof message === "string" ? message.trim() : "";
  if (!effectiveMessage) {
    return res.status(400).json({ success: false, error: "Message is required for voice stream" });
  }

  console.log(
    `[API] ${req.method} ${req.originalUrl} | uid=${userId || "anon"} | model=${requestedModel || "fast-voice"} | msgLen=${effectiveMessage.length}`
  );

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const sendSse = (payload) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  let clientClosed = false;
  const upstreamAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      clientClosed = true;
      try {
        upstreamAbort.abort();
      } catch (_) { }
    }
  });

  const userSettings = readSettings(userId);
  const groqKey = resolveApiKey("groq", userSettings).trim();
  const savedPers = userId ? readPersonalization(userId) : {};
  const effectiveCustomInstructions =
    customInstructions !== undefined
      ? customInstructions
      : (savedPers.aboutYou || savedPers.responseStyle
        ? { aboutYou: savedPers.aboutYou, responseStyle: savedPers.responseStyle }
        : null);
  const effectivePreferredLanguage = preferredLanguage || savedPers.preferredLanguage || "auto";
  const effectiveGemPrompt = gemSystemPrompt || "";
  const conversationHistory = Array.isArray(history)
    ? history
    : Array.isArray(bodyMessages)
      ? bodyMessages
      : [];

  // Only perform live web search if query explicitly asks about real-time/current info (saves 1-2s on conversational turns)
  let liveCtx = "";
  const needsLiveSearch =
    liveWeb !== false &&
    /\b(today|latest|news|weather|price|stock|score|current|2026|who won|result)\b/i.test(effectiveMessage);
  if (needsLiveSearch) {
    try {
      liveCtx = await Promise.race([
        fetchLiveSearchContext(effectiveMessage),
        new Promise((resolve) => setTimeout(() => resolve(""), 1200))
      ]);
    } catch (_) { }
  }

  const messages = [
    {
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA, an advanced real-time voice companion powered by Groq and created by Karthik Raja",
        {
          customInstructions: effectiveCustomInstructions,
          gemSystemPrompt: effectiveGemPrompt,
          preferredLanguage: effectivePreferredLanguage,
          isVoiceTurn: true,
          agentMode: isVoiceAgentMode
        }
      )
    }
  ];

  conversationHistory.slice(-12).forEach((item) => {
    if (item && item.content) {
      messages.push({
        role: item.role === "assistant" ? "assistant" : "user",
        content: String(item.content)
      });
    }
  });

  messages.push({
    role: "user",
    content: liveCtx ? `${effectiveMessage}${liveCtx}` : effectiveMessage
  });

  const voiceModelLower = String(requestedModel || "").trim().toLowerCase();
  const isLlama70bVoice = !voiceModelLower || isLlama70bModelRequest(voiceModelLower) || voiceModelLower === "vexa-agent-pro";
  const openRouterKey = resolveApiKey("openrouter", userSettings).trim();

  let primaryModel = "openai/gpt-oss-120b";
  if (voiceModelLower === "groq-oss" || voiceModelLower === "openai/gpt-oss-20b") {
    primaryModel = "openai/gpt-oss-20b";
  } else if (voiceModelLower === "llama-3.1-8b-instant") {
    primaryModel = "llama-3.1-8b-instant";
  }

  const candidateModels = [
    ...new Set([
      primaryModel,
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "llama-3.1-8b-instant"
    ])
  ];

  let fullText = "";
  let usedModel = isLlama70bVoice && !isPlaceholderKey(openRouterKey) ? OPENROUTER_LLAMA_70B_MODEL : primaryModel;
  let lastErrMsg = "";

  try {
    // Tier 1: OpenRouter meta-llama/llama-3.3-70b-instruct:free when llama-3.3-70b-versatile requested
    if (isLlama70bVoice && !isPlaceholderKey(openRouterKey)) {
      try {
        const orStream = await streamOpenRouterCompletion({
          apiKey: openRouterKey,
          model: OPENROUTER_LLAMA_70B_MODEL,
          messages,
          temperature: 0.65,
          maxTokens: 220,
          signal: upstreamAbort.signal,
          isCancelled: () => clientClosed,
          onToken: (token) => {
            fullText += token;
            sendSse({ token });
          }
        });
        usedModel = orStream.model;
      } catch (orErr) {
        if (!clientClosed && orErr?.name !== "AbortError") {
          lastErrMsg = orErr?.message || "OpenRouter voice stream error";
          console.warn("Voice stream OpenRouter Llama 3.3 70B failed, falling back to Groq openai/gpt-oss-120b:", sanitizeError(lastErrMsg));
        }
      }
    }

    if (!clientClosed && !fullText.trim() && groqKey && !isPlaceholderKey(groqKey)) {
      const nowMs = Date.now();
      for (const modelId of candidateModels) {
        if (clientClosed) break;
        const cooldownExpiry = groqModelCooldownUntil.get(modelId) || 0;
        if (nowMs < cooldownExpiry) continue;

        try {
          const upstreamRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${groqKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: modelId,
              messages,
              max_tokens: 220,
              temperature: 0.65,
              stream: true
            }),
            signal: upstreamAbort.signal
          });

          if (!upstreamRes.ok || !upstreamRes.body) {
            const errBody = await upstreamRes.text().catch(() => "");
            lastErrMsg = `HTTP ${upstreamRes.status}: ${errBody}`;
            if (upstreamRes.status === 404) {
              groqModelCooldownUntil.set(modelId, Date.now() + GROQ_MODEL_COOLDOWN_MS);
            }
            console.warn(`Voice stream model ${modelId} failed:`, sanitizeError(lastErrMsg));
            continue;
          }

          usedModel = modelId;
          const reader = upstreamRes.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let sseBuffer = "";

          while (!clientClosed) {
            const { value, done } = await reader.read();
            if (done) break;

            sseBuffer += decoder.decode(value, { stream: true });
            const lines = sseBuffer.split(/\r?\n/);
            sseBuffer = lines.pop() || "";

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const dataStr = trimmed.slice(5).trim();
              if (!dataStr || dataStr === "[DONE]") continue;

              try {
                const parsed = JSON.parse(dataStr);
                const token = parsed?.choices?.[0]?.delta?.content;
                if (typeof token === "string" && token.length > 0) {
                  fullText += token;
                  sendSse({ token });
                }
              } catch (_) { }
            }
          }

          if (fullText.trim()) break;
        } catch (err) {
          if (clientClosed || err?.name === "AbortError") break;
          lastErrMsg = err?.message || "Stream fetch error";
          console.warn(`Voice stream exception on ${modelId}:`, sanitizeError(lastErrMsg));
        }
      }
    }

    // Fallback to Gemini / safe reply if Groq streaming yielded nothing
    if (!clientClosed && !fullText.trim()) {
      try {
        const geminiKey = resolveApiKey("gemini", userSettings);
        if (!isPlaceholderKey(geminiKey)) {
          const geminiReply = await generateGeminiResponse(geminiKey, {
            message: effectiveMessage,
            history: conversationHistory,
            useGrounding: needsLiveSearch,
            customInstructions: effectiveCustomInstructions,
            gemSystemPrompt: effectiveGemPrompt,
            preferredLanguage: effectivePreferredLanguage,
            isVoiceTurn: true
          });
          if (geminiReply && String(geminiReply).trim()) {
            fullText = String(geminiReply).trim();
            usedModel = "gemini-2.5-flash";
            sendSse({ token: fullText });
          }
        }
      } catch (e) {
        lastErrMsg = e?.message || lastErrMsg;
      }
    }

    if (!clientClosed && !fullText.trim()) {
      fullText = "I caught that, could you say that one more time?";
      sendSse({ token: fullText });
    }

    if (!clientClosed && !res.writableEnded) {
      sendSse({
        done: true,
        fullText: fullText.trim(),
        model: usedModel,
        session_id: session_id || "",
        liveWeb: Boolean(liveCtx),
        error: lastErrMsg ? sanitizeError(lastErrMsg) : undefined
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}

app.post(["/api/voice-stream", "/api/v1/voice-stream"], asyncHandler(handleVoiceStreamRequest));

// -------------------------------------------------------------
// OPENAI-COMPATIBLE CODING EXTENSION API
// GET /v1/models & POST /v1/chat/completions (supports Cline, Kilo Code, etc.)
// -------------------------------------------------------------
app.get(["/v1/models", "/api/v1/models"], (req, res) => {
  return res.status(200).json({
    object: "list",
    data: [
      { id: "vexa-agent-pro", object: "model", owned_by: "vexa" },
      { id: "llama-3.3-70b-versatile", object: "model", owned_by: "groq" },
      { id: "nvidia/llama-3.3-nemotron-super-49b-v1", object: "model", owned_by: "nvidia" },
      { id: "meta/llama-3.3-70b-instruct", object: "model", owned_by: "nvidia" },
      { id: "deepseek-ai/deepseek-r1", object: "model", owned_by: "nvidia" },
      { id: "qwen/qwen2.5-coder-32b-instruct", object: "model", owned_by: "nvidia" },
      { id: "openai/gpt-oss-20b", object: "model", owned_by: "groq" },
      { id: "openai/gpt-oss-120b", object: "model", owned_by: "groq" },
      { id: "gemini-2.5-flash", object: "model", owned_by: "google" }
    ]
  });
});

async function handleOpenAiCompatibleCompletions(req, res) {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const {
    model: requestedModel = "vexa-agent-pro",
    messages: rawMessages = [],
    stream = false,
    temperature,
    max_tokens,
    agentMode
  } = body;

  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return res.status(400).json({
      error: {
        message: "messages array is required",
        type: "invalid_request_error"
      }
    });
  }

  const userId = extractUserId(req);
  const settings = readSettings(userId);
  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  const isVexaAgent =
    Boolean(agentMode) ||
    String(requestedModel).toLowerCase().includes("vexa-agent") ||
    rawMessages.some(
      (m) => m?.role === "system" && typeof m.content === "string" && m.content.length > 0
    );

  // Use server GROQ_API_KEY / OPENROUTER_API_KEY / NVIDIA_API_KEY (or bearer token if supplied)
  const groqKey =
    (bearerToken.startsWith("gsk_") ? bearerToken : "") ||
    resolveApiKey("groq", settings).trim();
  const openRouterKey =
    (bearerToken.startsWith("sk-or-") ? bearerToken : "") ||
    resolveApiKey("openrouter", settings).trim();
  const nvidiaKey =
    (bearerToken.startsWith("nvapi-") ? bearerToken : "") ||
    resolveApiKey("nvidia", settings).trim();

  const normalizedMessages = rawMessages
    .filter((m) => m && m.role && m.content !== undefined && m.content !== null)
    .map((m) => ({
      role: m.role,
      content:
        typeof m.content === "string"
          ? m.content
          : Array.isArray(m.content)
            ? m.content
                .map((part) => (typeof part === "string" ? part : part?.text || ""))
                .join("\n")
            : String(m.content)
    }));

  // Inject concise VEXA coding guidelines only if no system message was supplied by external extension
  const hasSystem = normalizedMessages.some((m) => m.role === "system");
  if (!hasSystem) {
    normalizedMessages.unshift({
      role: "system",
      content: buildKnowledgeSystemPrompt(
        "VEXA-Agent-Pro, an autonomous coding and actions assistant created by Karthik Raja",
        { agentMode: isVexaAgent }
      )
    });
  } else if (agentMode === true) {
    normalizedMessages[0] = {
      ...normalizedMessages[0],
      content: `${normalizedMessages[0].content}\n\n${buildPersonalizationSuffix({ agentMode: true })}`
    };
  }

  const reqModelLower = String(requestedModel || "").trim().toLowerCase();
  const isLlama70bRequested = isLlama70bModelRequest(reqModelLower);
  const isNvidiaRequested = isNvidiaModelRequest(reqModelLower);
  const resolvedNvidiaModel = isNvidiaRequested ? resolveNvidiaModelId(requestedModel) : null;

  let primaryModel = "openai/gpt-oss-120b";
  if (reqModelLower === "groq-oss" || reqModelLower === "openai/gpt-oss-20b") {
    primaryModel = "openai/gpt-oss-20b";
  } else if (reqModelLower === "openai/gpt-oss-120b") {
    primaryModel = "openai/gpt-oss-120b";
  } else if (
    requestedModel &&
    !isLlama70bRequested &&
    !isNvidiaRequested &&
    reqModelLower !== "vexa-agent-pro" &&
    !reqModelLower.startsWith("gpt-4") &&
    !reqModelLower.startsWith("gemini")
  ) {
    primaryModel = requestedModel;
  }

  const candidateModels = [
    ...new Set([
      primaryModel,
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "qwen/qwen3.8-27b",
      "llama-3.1-8b-instant"
    ])
  ];

  const completionId = `chatcmpl-vexa-${Date.now()}`;
  const createdTs = Math.floor(Date.now() / 1000);
  const resolvedTemp = Number.isFinite(Number(temperature)) ? Number(temperature) : 0.35;
  const resolvedMaxTokens = Number.isFinite(Number(max_tokens)) && Number(max_tokens) > 0
    ? Number(max_tokens)
    : 2048;

  console.log(
    `[API] POST ${req.originalUrl} | model=${requestedModel} | stream=${Boolean(stream)} | msgs=${normalizedMessages.length}`
  );

  if (stream) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let clientClosed = false;
    const upstreamAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) {
        clientClosed = true;
        try {
          upstreamAbort.abort();
        } catch (_) {}
      }
    });

    const writeChunk = (delta, finishReason = null, modelUsed = primaryModel) => {
      if (res.writableEnded) return;
      const chunkPayload = {
        id: completionId,
        object: "chat.completion.chunk",
        created: createdTs,
        model: modelUsed,
        choices: [
          {
            index: 0,
            delta,
            finish_reason: finishReason
          }
        ]
      };
      res.write(`data: ${JSON.stringify(chunkPayload)}\n\n`);
    };

    try {
      let emittedAny = false;
      let usedModel = isNvidiaRequested && nvidiaKey && !isPlaceholderKey(nvidiaKey)
        ? resolvedNvidiaModel
        : isLlama70bRequested && openRouterKey && !isPlaceholderKey(openRouterKey)
          ? OPENROUTER_LLAMA_70B_MODEL
          : primaryModel;

      // Primary route when NVIDIA NIM model is requested: SSE streaming
      if (isNvidiaRequested && nvidiaKey && !isPlaceholderKey(nvidiaKey)) {
        try {
          let roleChunkSent = false;
          const nvStream = await streamOpenRouterCompletion({
            apiKey: nvidiaKey,
            model: resolvedNvidiaModel,
            messages: normalizedMessages,
            temperature: resolvedTemp,
            maxTokens: resolvedMaxTokens,
            signal: upstreamAbort.signal,
            apiUrl: NVIDIA_API_URL,
            headers: getNvidiaHeaders(nvidiaKey),
            providerLabel: "NVIDIA NIM",
            isCancelled: () => clientClosed,
            onToken: (contentDelta) => {
              if (!roleChunkSent) {
                roleChunkSent = true;
                writeChunk({ role: "assistant" }, null, resolvedNvidiaModel);
              }
              emittedAny = true;
              writeChunk({ content: contentDelta }, null, resolvedNvidiaModel);
            }
          });
          usedModel = nvStream.model;
        } catch (nvErr) {
          if (!clientClosed && nvErr?.name !== "AbortError") {
            console.warn(`/v1/chat/completions NVIDIA NIM stream failed (${resolvedNvidiaModel}), falling back to Groq/Gemini:`, sanitizeError(nvErr?.message || ""));
          }
        }
      }

      // Primary route for llama-3.3-70b-versatile: OpenRouter SSE streaming
      if (!clientClosed && !emittedAny && isLlama70bRequested && openRouterKey && !isPlaceholderKey(openRouterKey)) {
        try {
          let roleChunkSent = false;
          const orStream = await streamOpenRouterCompletion({
            apiKey: openRouterKey,
            model: OPENROUTER_LLAMA_70B_MODEL,
            messages: normalizedMessages,
            temperature: resolvedTemp,
            maxTokens: resolvedMaxTokens,
            signal: upstreamAbort.signal,
            isCancelled: () => clientClosed,
            onToken: (contentDelta) => {
              if (!roleChunkSent) {
                roleChunkSent = true;
                writeChunk({ role: "assistant" }, null, OPENROUTER_LLAMA_70B_MODEL);
              }
              emittedAny = true;
              writeChunk({ content: contentDelta }, null, OPENROUTER_LLAMA_70B_MODEL);
            }
          });
          usedModel = orStream.model;
        } catch (orErr) {
          if (!clientClosed && orErr?.name !== "AbortError") {
            console.warn("/v1/chat/completions OpenRouter Llama 3.3 70B stream failed, falling back to Groq openai/gpt-oss-120b:", sanitizeError(orErr?.message || ""));
          }
        }
      }

      if (!clientClosed && !emittedAny && groqKey && !isPlaceholderKey(groqKey)) {
        for (const modelId of candidateModels) {
          if (clientClosed) break;
          try {
            const upstreamRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
              method: "POST",
              headers: {
                "Authorization": `Bearer ${groqKey}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                model: modelId,
                messages: normalizedMessages,
                temperature: resolvedTemp,
                max_tokens: resolvedMaxTokens,
                stream: true
              }),
              signal: upstreamAbort.signal
            });

            if (!upstreamRes.ok || !upstreamRes.body) {
              continue;
            }

            usedModel = modelId;
            writeChunk({ role: "assistant" }, null, usedModel);

            const reader = upstreamRes.body.getReader();
            const decoder = new TextDecoder("utf-8");
            let sseBuf = "";

            while (!clientClosed) {
              const { value, done } = await reader.read();
              if (done) break;

              sseBuf += decoder.decode(value, { stream: true });
              const lines = sseBuf.split(/\r?\n/);
              sseBuf = lines.pop() || "";

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("data:")) continue;
                const raw = trimmed.slice(5).trim();
                if (!raw || raw === "[DONE]") continue;
                try {
                  const parsed = JSON.parse(raw);
                  const contentDelta = parsed?.choices?.[0]?.delta?.content;
                  if (typeof contentDelta === "string" && contentDelta.length > 0) {
                    emittedAny = true;
                    writeChunk({ content: contentDelta }, null, usedModel);
                  }
                } catch (_) {}
              }
            }

            if (emittedAny) break;
          } catch (err) {
            if (clientClosed || err?.name === "AbortError") break;
            console.warn(`/v1/chat/completions stream error on ${modelId}:`, sanitizeError(err?.message || ""));
          }
        }
      }

      // Gemini fallback when Groq unavailable/failed
      if (!clientClosed && !emittedAny) {
        const geminiKey = resolveApiKey("gemini", settings);
        if (geminiKey && !isPlaceholderKey(geminiKey)) {
          const lastUser = [...normalizedMessages].reverse().find((m) => m.role === "user");
          const fallbackText = await generateGeminiResponse(geminiKey, {
            message: lastUser?.content || "Hello",
            history: normalizedMessages.slice(0, -1),
            useGrounding: false,
            agentMode: isVexaAgent
          });
          if (fallbackText) {
            emittedAny = true;
            usedModel = "gemini-2.5-flash";
            writeChunk({ role: "assistant" }, null, usedModel);
            writeChunk({ content: fallbackText }, null, usedModel);
          }
        }
      }

      if (!clientClosed && !res.writableEnded) {
        writeChunk({}, "stop", usedModel);
        res.write("data: [DONE]\n\n");
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
    return;
  }

  // Non-streaming OpenAI JSON completion
  let replyContent = "";
  let usedModel = primaryModel;
  let lastError = null;

  // Primary route when NVIDIA NIM model is requested: non-streaming JSON
  if (isNvidiaRequested && nvidiaKey && !isPlaceholderKey(nvidiaKey)) {
    try {
      const nvResult = await callOpenRouterCompletion({
        apiKey: nvidiaKey,
        model: resolvedNvidiaModel,
        messages: normalizedMessages,
        temperature: resolvedTemp,
        maxTokens: resolvedMaxTokens,
        apiUrl: NVIDIA_API_URL,
        headers: getNvidiaHeaders(nvidiaKey),
        providerLabel: "NVIDIA NIM"
      });
      replyContent = nvResult.content;
      usedModel = nvResult.model || resolvedNvidiaModel;
    } catch (nvErr) {
      lastError = nvErr?.message || "NVIDIA NIM error";
      console.warn(`/v1/chat/completions NVIDIA NIM failed (${resolvedNvidiaModel}), falling back to Groq/Gemini:`, sanitizeError(lastError));
    }
  }

  // Primary route for llama-3.3-70b-versatile: OpenRouter non-streaming JSON
  if (!replyContent && isLlama70bRequested && openRouterKey && !isPlaceholderKey(openRouterKey)) {
    try {
      const orResult = await callOpenRouterCompletion({
        apiKey: openRouterKey,
        model: OPENROUTER_LLAMA_70B_MODEL,
        messages: normalizedMessages,
        temperature: resolvedTemp,
        maxTokens: resolvedMaxTokens
      });
      replyContent = orResult.content;
      usedModel = orResult.model || OPENROUTER_LLAMA_70B_MODEL;
    } catch (orErr) {
      lastError = orErr?.message || "OpenRouter error";
      console.warn("/v1/chat/completions OpenRouter Llama 3.3 70B failed, falling back to Groq openai/gpt-oss-120b:", sanitizeError(lastError));
    }
  }

  if (!replyContent && groqKey && !isPlaceholderKey(groqKey)) {
    for (const modelId of candidateModels) {
      try {
        const upstreamRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${groqKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: modelId,
            messages: normalizedMessages,
            temperature: resolvedTemp,
            max_tokens: resolvedMaxTokens,
            stream: false
          })
        });

        if (!upstreamRes.ok) {
          lastError = `HTTP ${upstreamRes.status}`;
          continue;
        }
        const data = await upstreamRes.json();
        const text = data?.choices?.[0]?.message?.content;
        if (text && text.trim()) {
          replyContent = text;
          usedModel = modelId;
          break;
        }
      } catch (err) {
        lastError = err?.message || "Groq error";
      }
    }
  }

  if (!replyContent) {
    const geminiKey = resolveApiKey("gemini", settings);
    if (geminiKey && !isPlaceholderKey(geminiKey)) {
      try {
        const lastUser = [...normalizedMessages].reverse().find((m) => m.role === "user");
        replyContent = await generateGeminiResponse(geminiKey, {
          message: lastUser?.content || "Hello",
          history: normalizedMessages.slice(0, -1),
          useGrounding: false,
          agentMode: isVexaAgent
        });
        usedModel = "gemini-2.5-flash";
      } catch (err) {
        lastError = err?.message || lastError;
      }
    }
  }

  if (!replyContent) {
    return res.status(502).json({
      error: {
        message: sanitizeError(lastError || "No configured AI provider returned a response."),
        type: "api_error"
      }
    });
  }

  return res.status(200).json({
    id: completionId,
    object: "chat.completion",
    created: createdTs,
    model: requestedModel === "vexa-agent-pro" ? "vexa-agent-pro" : usedModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: replyContent
        },
        finish_reason: "stop"
      }
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0
    }
  });
}

app.post(
  ["/v1/chat/completions", "/api/v1/chat/completions"],
  asyncHandler(handleOpenAiCompatibleCompletions)
);

// -------------------------------------------------------------
// ANNA UNIVERSITY CSE STUDY & EXAM PREP AGENT
// -------------------------------------------------------------

function buildStudyAgentPrompt(mode, topic, notesText = "") {
  const combinedContext = notesText
    ? `\n\n--- REFERENCE STUDY NOTES / SYLLABUS EXTRACT ---\n${notesText.slice(0, 20000)}\n------------------------------------------------`
    : "";

  let modeSpecificRules = "";

  switch (mode) {
    case "2-marks":
      modeSpecificRules = `
ROLE & TASK:
You are an Anna University CSE Semester Exam Controller & Senior Professor.
Generate EXACTLY 10 High-Yield Part-A (2-Marks) Questions & Model Answers for: "${topic}".

STRICT FORMAT & CRITERIA:
- Generate 10 numbered questions: Q1 to Q10 with bold questions.
- Under each question, provide a crisp, exam-ready answer (2 to 4 bullet points, strictly 30-50 words).
- Highlight essential definitions, technical keywords, formulas, or acronyms that Anna University evaluators look for to award full 2/2 marks.
- Include at least two "Differentiate between X and Y" tabular/point-by-point comparisons.
- Focus on frequently repeated questions from past Anna University exams (Regulation 2017/2021).`;
      break;

    case "16-marks":
      modeSpecificRules = `
ROLE & TASK:
You are an Anna University CSE Semester Exam Evaluator.
Generate Important Part-B / Part-C (16-Marks) Questions with Comprehensive, High-Scoring University Model Answers for: "${topic}".

STRICT FORMAT & CRITERIA:
Provide 2 to 3 most probable 16-mark university exam questions with full model answers.
For each question, follow the structured Anna University 16-mark scoring format:
1. **Question with Mark Split-up** (e.g. [8 + 8 = 16 Marks] or [16 Marks]).
2. **Introduction & Formal Definition** (technical, formal terminology).
3. **Neat Diagram / Architecture Placeholder**:
   Provide a clean ASCII / Box diagram showing the architecture or flowchart, e.g.:
   \`\`\`
   +-------------------------------------------------------------+
   | [DIAGRAM PLACEHOLDER: Architectural Block Diagram / Flow]   |
   | Input -> Component A -> Execution Engine -> Output Buffer   |
   +-------------------------------------------------------------+
   \`\`\`
   Followed by detailed step-by-step labeled explanation.
4. **Working Principle & Step-by-Step Operation** (numbered points).
5. **Mathematical Formulations / Algorithms / Pseudocode / Tables** (where applicable).
6. **Key Technical Features & Trade-offs**.
7. **Advantages, Disadvantages & Real-World CSE Applications**.
8. **Anna University Key Evaluator Takeaways**: 3-4 bullet points emphasizing exact keywords needed for full marks.`;
      break;

    case "unit-summary":
      modeSpecificRules = `
ROLE & TASK:
Create a High-Yield Quick Revision Cheat Sheet & Concept Map for Anna University CSE exams for: "${topic}".

STRICT FORMAT & CRITERIA:
1. **Core Concept Matrix**: A clear Markdown table summarizing all key sub-topics, their primary purpose, and key protocols/formulas.
2. **Must-Know Technical Definitions**: High-density 1-line definitions for all critical terms and acronyms.
3. **Key Comparison Tables**: Tabular comparison of the most commonly contrasted concepts (e.g., A vs B with 4+ comparison criteria).
4. **Anna University Exam Radar**: Top 5 most frequently repeated questions in university exams (Nov/Dec & April/May).
5. **Formulas & Complexity Summary**: Quick reference of all mathematical formulas, time/space complexities, and algorithm bounds.`;
      break;

    case "tanglish-explain":
      modeSpecificRules = `
ROLE & TASK:
Explain this Anna University CSE topic in engaging, crystal-clear, beginner-friendly TANGLISH (Tamil + English combined) for: "${topic}".

STRICT FORMAT & CRITERIA:
- Tone: Friendly, knowledgeable engineering senior / mentor explaining to a junior before exam night.
- Use natural spoken Tanglish phrasing (e.g., "Basically indha concept enna pannum-na...", "Namma daily life-la Swiggy / WhatsApp use panrom la, adhey concept dhaan...", "Anna University exam-la idhai ezhudhum podhu...").
- Structure:
  1. **What is it really? (Concept Oru Simple Summary)**
  2. **Real-Life Example / Analogy (Namma Ooru Analogy 🛵)**
  3. **How It Works Step-by-Step (Idhu epdi work aagudhu?)**
  4. **Anna University Exam Tips (Exam-la full marks vaanga tips 📝)**: What diagrams to draw and headings to write.
  5. **Crucial Technical Keywords (Indha English words kandippa paper-la irukanum)**`;
      break;

    default:
      modeSpecificRules = `Generate structured Anna University CSE examination study notes for: "${topic}".`;
  }

  return `You are VEXA, an elite Anna University CSE Semester Exam Preparation Expert & Tutor created and built by Karthik Raja.
Help students score 'O' (Outstanding) or 'A+' grades in their university theory exams.

${modeSpecificRules}

TOPIC / SYLLABUS:
${topic}
${combinedContext}

Ensure formatting is immaculate with Markdown headings, bold keywords, bullet points, and code/diagram blocks where helpful. Write directly to the student without generic meta-introductions.`;
}

function getMockStudyAgentResponse(mode, topic) {
  const safeTopic = topic || "Computer Science Engineering Concept";
  if (mode === "2-marks") {
    return `### 🎓 Anna University CSE Exam Prep: Part-A (2-Mark Q&A)
**Subject / Topic:** ${safeTopic}  
**Regulation:** 2017 / 2021 | **Evaluation Focus:** High-Yield Crisp Answers

---

#### **Q1. Define ${safeTopic} and state its primary objective.**
**Ans:** 
- **Definition:** ${safeTopic} is a foundational CSE architectural mechanism designed to process, coordinate, and optimize computing resources.
- **Primary Objective:** Maximizes computational throughput while minimizing resource latency and computational overhead.

#### **Q2. List the key components involved in ${safeTopic}.**
**Ans:**
- **Control Interface:** Interprets instructions and coordinates execution logic.
- **Data Engine:** Manages processing state, memory buffers, and registers.
- **Communication Bus:** Provides high-speed inter-module data transfer.

#### **Q3. Differentiate between Static and Dynamic approaches in ${safeTopic}.**
**Ans:**
| Criteria | Static Approach | Dynamic Approach |
| :--- | :--- | :--- |
| **Binding Time** | Compile / Design time | Runtime |
| **Overhead** | Low runtime overhead | Higher runtime management |
| **Flexibility** | Rigid, predefined | Adaptive to workload |

#### **Q4. What is the fundamental formula or governing metric for ${safeTopic}?**
**Ans:**
The standard performance metric is given by:
\`\`\`
Efficiency (η) = (Useful Work Done / Total Execution Time) × 100%
\`\`\`
It measures system utilization under peak and average loads.

#### **Q5. Mention any two critical constraints in implementing ${safeTopic}.**
**Ans:**
1. **Memory Scalability:** High memory consumption during recursive or multi-threaded state transitions.
2. **Synchronization Overhead:** Race conditions and lock contention in concurrent environments.

#### **Q6. Why is synchronization crucial in ${safeTopic}?**
**Ans:**
Without strict synchronization primitives (e.g., semaphores or mutexes), simultaneous state access leads to inconsistent shared memory states and race conditions.

#### **Q7. State the worst-case time and space complexity associated with ${safeTopic}.**
**Ans:**
- **Time Complexity:** $O(n \\log n)$ for optimized sorting/indexing operations, degrading to $O(n^2)$ without proper indexing.
- **Space Complexity:** $O(n)$ auxiliary buffer space.

#### **Q8. What is the significance of caching in ${safeTopic}?**
**Ans:**
Caching exploits **temporal and spatial locality of reference**, reducing expensive main memory/disk access delays and speeding up response cycles by up to 80%.

#### **Q9. State any two standard protocols or algorithms related to ${safeTopic}.**
**Ans:**
1. **Greedy / Heuristic Routing Protocol:** Ensures shortest latency path discovery.
2. **Two-Phase Commit / Locking Algorithm:** Guarantees strict ACID consistency across distributed replicas.

#### **Q10. Give two real-world industrial applications of ${safeTopic}.**
**Ans:**
1. High-throughput distributed transaction engines (e.g., banking gateways, payment switches).
2. Cloud container orchestrators (e.g., Kubernetes scheduling, microservice routing).`;
  } else if (mode === "16-marks") {
    return `### 🎓 Anna University CSE Exam Prep: Part-B / Part-C (16-Mark Model Answer)
**Subject / Topic:** ${safeTopic}  
**Marks Allocation:** [16 Marks] | **Format:** University Model Answer

---

### **1. Introduction & Formal Definition**
**${safeTopic}** is a core architectural framework in modern Computer Science Engineering that governs how complex computational entities interact, synchronize, and exchange data reliably. In the Anna University curriculum, questions on this topic test theoretical depth, architectural diagrams, step-by-step algorithms, and trade-off analysis.

---

### **2. System Architecture & Diagram Placeholder**
Students must draw the following architectural diagram neatly using pencil and scale in the answer booklet:

\`\`\`
+---------------------------------------------------------------------------------+
|                       ${safeTopic.toUpperCase()} ARCHITECTURE                        |
+---------------------------------------------------------------------------------+
|                                                                                 |
|   +-------------------+         +-------------------+         +---------------+ |
|   |   Client Input    | ------> | Processing Module | ------> | Storage Buffer| |
|   | (Syllabus/Request)|         |  (Parsing & Exec) |         | (Memory/Cache)| |
|   +-------------------+         +-------------------+         +---------------+ |
|             |                             |                           |         |
|             v                             v                           v         |
|   +-------------------------------------------------------------------------+   |
|   |                 CENTRAL CONTROL & SYNCHRONIZATION BUS                   |   |
|   +-------------------------------------------------------------------------+   |
|                                                                                 |
+---------------------------------------------------------------------------------+
\`\`\`
*(Exam Tip: Label each module with its input bandwidth, execution status, and acknowledge signals to score full diagram marks.)*

---

### **3. Working Principle & Step-by-Step Operation**
The system executes via a 4-phase structured lifecycle:

1. **Initialization & Handshake Phase:**
   - Establishes communication channels, resets register pointers, and validates initial configuration parameters.
2. **Processing & State Transition Phase:**
   - Evaluates input criteria against predefined heuristic bounds.
   - Enforces synchronization locks to preserve mutual exclusion.
3. **Data Verification & Checkpoint Phase:**
   - Verifies intermediate parity bits or cryptographic checksums.
   - Records operational logs for fault tolerance and transaction rollback.
4. **Output Dispatch & Resource Deallocation:**
   - Dispatches finalized packets to downstream consumer modules.
   - Clears temporary buffers and returns lock ownership.

---

### **4. Comparative Analysis Table**
| Feature | Standard Implementation | Optimized Implementation |
| :--- | :--- | :--- |
| **Throughput** | Moderate ($O(n)$) | High ($O(\\log n)$ via indexing) |
| **Fault Tolerance** | Single-point vulnerability | Multi-master consensus replication |
| **Scalability** | Vertical (scale-up) | Horizontal (scale-out) |
| **Latency** | 15–25 ms | < 5 ms in cached tier |

---

### **5. Advantages & Practical Applications**
- **Advantages:**
  * High deterministic predictability in mission-critical environments.
  * Modular decoupling allowing isolated debugging and unit scaling.
  * Robust fault recovery protocols preventing data loss during power/network failures.
- **Real-World Applications:**
  * Cloud hypervisors and distributed container orchestrators.
  * High-concurrency relational and NoSQL database query engines.

---

### **6. Anna University Key Evaluator Takeaways**
*Evaluators look for the following keywords when awarding 15-16 full marks:*
1. **Architectural block diagram with labeled control lines**.
2. **Time and space complexity derivation**.
3. **Clear pointwise distinction between static and dynamic states**.
4. **Neat summary of real-world use cases**.`;
  } else if (mode === "unit-summary") {
    return `### ⚡ Anna University CSE Quick Revision Cheat Sheet
**Subject / Topic:** ${safeTopic}  
**Purpose:** Rapid Pre-Exam Revision & Memory Map

---

### **1. Core Concept Matrix**
| Concept | Primary Purpose | Key Protocol / Formula | Exam Importance |
| :--- | :--- | :--- | :--- |
| **Core Architecture** | System foundation & data flow | Central Bus / Pipeline | ⭐⭐⭐⭐⭐ (Part-B) |
| **State Coordination** | Race-free mutual exclusion | Semaphores, Mutex, Locks | ⭐⭐⭐⭐⭐ (Part-A & B) |
| **Optimization Tier** | Latency reduction | Caching / Locality ($O(1)$) | ⭐⭐⭐⭐ (Part-A) |
| **Error Handling** | Fault isolation & recovery | Parity, CRC, 2-Phase Commit | ⭐⭐⭐⭐ (Part-B) |

---

### **2. Must-Know Technical Definitions**
- **${safeTopic}**: The systematic coordination of hardware and software abstractions to achieve optimal computational resource utilization.
- **Throughput**: Total number of successful state operations processed per unit time ($T = N / \\Delta t$).
- **Deadlock**: A condition where a set of processes are permanently blocked because each process holds a resource and waits for another.
- **Locality of Reference**: The tendency of processors to access the same set of memory locations repeatedly over a short time interval.

---

### **3. Top 5 Most Repeated Anna University Exam Questions**
1. *Explain the architecture and detailed working principle of ${safeTopic} with neat diagram. [16 Marks]*
2. *Differentiate between Static and Dynamic scheduling in ${safeTopic}. [2 Marks]*
3. *Derive the time and space complexity under best, average, and worst cases. [8 Marks]*
4. *How does error recovery and checkpointing occur during unexpected failures? [8 Marks]*
5. *State the necessary and sufficient conditions for system safety. [2 Marks]*

---

### **4. Pre-Exam Quick Memory Checklist**
- [ ] Memorize the labeled block diagram and data direction arrows.
- [ ] Remember the comparison table (at least 4 solid technical points).
- [ ] Practice drawing the ASCII / block flowchart in under 4 minutes.
- [ ] Quote standard IEEE / ACM terms in your introductory paragraph.`;
  } else {
    // tanglish-explain
    return `### 🗣️ Simple Tanglish Explanation: ${safeTopic}
**Topic:** ${safeTopic}  
**Style:** Easy-to-understand Anna University CSE Student Guide 🎓

---

### **1. What is it really? (Concept Oru Simple Summary)**
Namma CSE-la **${safeTopic}** nu paatha, idhu romba periya complex vishayam illa boss! 
Simple-ah sollanum-na: **"Oru system-la irukkura resource-ah epdi correct-ah, fast-ah, safe-ah handle pannanum"** nu solra oru standard mechanism dhaan idhu.

Imagine pannunga:
Oru college lab-la 50 students irukaanga, aana printer 1 dhaan irukku. Ellarum ore nerathula "Print" kudutha printer crash aayidum, correct-ah?
Adha control panna oru **Queue manager** irukanum. Andha maadhiri work dhaan ${safeTopic} pannudhu!

---

### **2. Real-Life Example (Namma Ooru Analogy 🛵)**
- **Real-Life Scenario:** Namma **Swiggy / Zomato** order panrom.
  1. Neenga order place panreenga (Input request).
  2. Kitchen-la chef cook panraaru (Processing unit).
  3. Delivery partner pick pannitu unga veetuku vararu (Network transport).
  4. Neenga OTP solli receive panreenga (Acknowledge / Handshake).
- Idhey dhaan ${safeTopic}-layum nadakkudhu: Request varudhu -> Buffer-la store aagudhu -> Process aagi -> Verified output return aagudhu!

---

### **3. Step-by-Step How It Works (Step-by-step Execution)**
1. **Request Intake:** First client kitta irundhu packet / task input varum.
2. **Resource Check:** Buffer space irukka, memory free-ah irukka nu check pannum.
3. **Execution:** Algorithm execute aagi data compute aagum.
4. **Acknowledgement:** "Work done!" nu success signal send pannitu memory-ah free pannidum.

---

### **4. Anna University Exam Tips (Epdi ezhudhanum?) 📝**
- **Diagram:** Paper thiruthura staff first paakradhu unga **Diagram** dhaan! Pencil-la neat-ah box potu input, process, output nu arrows kaatunga.
- **Side Headings:** Paragraph-ah ezhudhadheenga. 
  - *Introduction*
  - *Architecture Diagram*
  - *Working Principle*
  - *Advantages*
  nu neat headings podunga, full marks guaranteed!

---

### **5. Crucial Keywords (Paper-la kandippa iruka vendiya words)**
- **Throughput & Latency**
- **Synchronization & Mutual Exclusion**
- **Scalability & Fault Tolerance**
- **Temporal & Spatial Locality**

Indha 4 keywords unga answer-la highlight aagi irundha, evaluator kandippa full marks poduvaaru! All the best! 🚀`;
  }
}

async function handleStudyAgentRequest(req, res) {
  try {
    const { mode = "16-marks", topic, syllabus, text, notes, attachment, pdfBase64, model } = req.body;

    let inputTopic = (topic || syllabus || text || notes || "").trim();
    let extractedNotes = "";

    // Handle uploaded attachment or PDF base64
    if (attachment) {
      if (attachment.extractedText) {
        extractedNotes = attachment.extractedText.trim();
      } else if (attachment.data) {
        try {
          let pdfParse = null;
          try {
            pdfParse = require("pdf-parse");
          } catch (e) {
            pdfParse = require(path.join(__dirname, "node_modules", "pdf-parse"));
          }
          if (pdfParse) {
            const buffer = Buffer.from(attachment.data, "base64");
            const parsed = await pdfParse(buffer);
            extractedNotes = (parsed.text || "").trim();
          }
        } catch (pdfErr) {
          console.warn("Backend PDF parse error:", pdfErr.message);
        }
      }
    } else if (pdfBase64) {
      try {
        let pdfParse = null;
        try {
          pdfParse = require("pdf-parse");
        } catch (e) {
          pdfParse = require(path.join(__dirname, "node_modules", "pdf-parse"));
        }
        if (pdfParse) {
          const buffer = Buffer.from(pdfBase64, "base64");
          const parsed = await pdfParse(buffer);
          extractedNotes = (parsed.text || "").trim();
        }
      } catch (pdfErr) {
        console.warn("Backend pdfBase64 parse error:", pdfErr.message);
      }
    }

    if (!inputTopic && !extractedNotes) {
      return res.status(400).json({
        error: "Please provide a subject topic/syllabus text or upload a notes PDF document."
      });
    }

    const userId = extractUserId(req);
    trackUserRequestContext(userId, "study-agent", { model: model || "gemini", endpoint: "/api/study-agent" });

    const savedPers = userId ? readPersonalization(userId) : {};
    const effectiveCustomInstructions =
      req.body?.customInstructions !== undefined
        ? req.body.customInstructions
        : (savedPers.aboutYou || savedPers.responseStyle
          ? { aboutYou: savedPers.aboutYou, responseStyle: savedPers.responseStyle }
          : null);
    const effectivePreferredLanguage = req.body?.preferredLanguage || savedPers.preferredLanguage || "auto";
    const effectiveGemPrompt = req.body?.gemSystemPrompt || "";

    const safeTopic = inputTopic || "Uploaded Anna University CSE Syllabus & Lecture Notes";
    const personalizationSuffix = buildPersonalizationSuffix({
      customInstructions: effectiveCustomInstructions,
      gemSystemPrompt: effectiveGemPrompt,
      preferredLanguage: effectivePreferredLanguage
    });
    const promptMessage = `${buildStudyAgentPrompt(mode, safeTopic, extractedNotes)}${personalizationSuffix}`;

    const settings = readSettings(userId);
    const activeModel = (model || "gemini").toLowerCase();
    const apiKey = resolveApiKey(activeModel, settings);

    // Prepare models to attempt (requested model first, then any other configured live model)
    const modelsToAttempt = [];
    if (!isPlaceholderKey(apiKey)) {
      modelsToAttempt.push({ model: activeModel, key: apiKey });
    }

    const otherModels = ["gemini", "groq", "openai", "claude"].filter(m => m !== activeModel);
    for (const alt of otherModels) {
      const altKey = resolveApiKey(alt, settings);
      if (!isPlaceholderKey(altKey)) {
        modelsToAttempt.push({ model: alt, key: altKey });
      }
    }

    let finalResponse = null;
    let lastError = null;

    if (modelsToAttempt.length > 0) {
      const aiPayload = {
        userId,
        message: promptMessage,
        history: [],
        customInstructions: effectiveCustomInstructions,
        gemSystemPrompt: effectiveGemPrompt,
        preferredLanguage: effectivePreferredLanguage
      };

      for (const candidate of modelsToAttempt) {
        try {
          finalResponse = await executeAiGeneration(candidate.model, candidate.key, aiPayload);
          if (finalResponse) break;
        } catch (err) {
          lastError = err;
          console.warn(`Study Agent AI attempt with ${candidate.model} failed:`, sanitizeError(err.message));
        }
      }
    }

    if (finalResponse && String(finalResponse).trim()) {
      return res.status(200).json({
        success: true,
        mode,
        topic: safeTopic,
        reply: finalResponse,
        response: finalResponse,
        text: finalResponse,
        model: "llama-3.3-70b-versatile",
        source: "live"
      });
    }

    // High quality mock fallback
    const mockStudyNotes = getMockStudyAgentResponse(mode, safeTopic);
    return res.status(200).json({
      success: true,
      mode,
      topic: safeTopic,
      reply: mockStudyNotes,
      response: mockStudyNotes,
      text: mockStudyNotes,
      model: "llama-3.3-70b-versatile",
      source: "mock"
    });

  } catch (error) {
    console.error("Study Agent handler error:", sanitizeError(error.message));
    return res.status(500).json({
      success: false,
      error: "Failed to generate exam prep notes",
      details: sanitizeError(error.message)
    });
  }
}

app.post(["/api/study-agent", "/api/v1/study-agent"], handleStudyAgentRequest);

// History REST endpoints (Strictly isolated per userId)
function getHistoryFilePath(userId) {
  if (!userId) return null;
  return path.join(USERS_DATA_DIR, userId, "history.json");
}

function readHistory(userId) {
  try {
    const filePath = getHistoryFilePath(userId);
    if (!filePath || !fs.existsSync(filePath)) {
      return [];
    }
    const data = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(data || "[]");
    if (!Array.isArray(parsed)) return [];
    // Enforce strict userId ownership filtering
    return parsed.filter(conv => !conv.userId || conv.userId === userId);
  } catch (err) {
    console.error("Error reading history file:", err);
    return [];
  }
}

function writeHistory(userId, historyData) {
  try {
    const filePath = getHistoryFilePath(userId);
    if (!filePath) return false;
    ensureDirForFile(filePath);
    fs.writeFileSync(filePath, JSON.stringify(historyData, null, 2), "utf8");
    return true;
  } catch (err) {
    console.error("Error writing history file:", err);
    return false;
  }
}

app.get(["/api/history", "/api/v1/history"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }
  const history = readHistory(userId);
  res.json(history);
});

app.post(["/api/history", "/api/v1/history"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }

  const conversation = req.body;
  if (!conversation || !conversation.id) {
    return res.status(400).json({ error: "Invalid conversation structure" });
  }

  let history = readHistory(userId);
  const index = history.findIndex(c => c.id === conversation.id);
  const scopedConversation = {
    ...conversation,
    userId
  };

  if (index > -1) {
    history[index] = {
      ...history[index],
      ...scopedConversation,
      userId,
      updatedAt: new Date().toISOString()
    };
  } else {
    history.unshift({
      ...scopedConversation,
      createdAt: scopedConversation.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  }

  writeHistory(userId, history);
  res.json({ success: true, conversation: scopedConversation });
});

app.delete(["/api/history/:id", "/api/v1/history/:id"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }

  const { id } = req.params;
  let history = readHistory(userId);
  const filtered = history.filter(c => c.id !== id);
  writeHistory(userId, filtered);
  res.json({ success: true });
});

app.delete(["/api/history", "/api/v1/history"], (req, res) => {
  const userId = extractUserId(req);
  if (!userId) {
    return res.status(401).json({ error: "Authentication required (missing userId)" });
  }

  writeHistory(userId, []);
  res.json({ success: true });
});

// -------------------------------------------------------------
// TEXT-TO-SPEECH (TTS) & SPEECH-TO-TEXT (STT / TRANSCRIBE)
// -------------------------------------------------------------

// Prepare spoken text: strip markdown/emojis, expand slashes & abbreviations, add natural micro-pauses
function prepareTextForNaturalSpeech(text) {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/\[\[ACTION:[^\]]*\]\]/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1")
    .replace(/[*_]/g, "")
    .replace(/^[>*\-+•]\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/[-:]{3,}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/\be\.g\.?(?=\s|,|$)/gi, "for example,")
    .replace(/\bi\.e\.?(?=\s|,|$)/gi, "that is,")
    .replace(/\betc\.?(?=\s|,|$)/gi, "and so on")
    .replace(/\bvs\.?(?=\s|$)/gi, "versus")
    .replace(/\bw\//gi, "with ")
    .replace(/([A-Za-z0-9])\s*\/\s*([A-Za-z0-9])/g, "$1 and $2")
    .replace(/\s+&\s+/g, " and ")
    .replace(/\s*[—–]+\s*/g, "... ")
    .replace(/\s*;\s*/g, ", ")
    .replace(/[~^\\#•]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTextForSpeech(text) {
  return prepareTextForNaturalSpeech(text);
}

function splitTtsTextIntoChunks(text, maxLen = 180) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  const chunks = [];
  let current = "";

  for (const word of words) {
    if (word.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      for (let i = 0; i < word.length; i += maxLen) {
        chunks.push(word.slice(i, i + maxLen));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxLen) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = word;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

async function synthesizeGroqOrpheusBuffer(speakText, apiKey, { voice = "hannah", timeoutMs = 2500 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/audio/speech", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "canopylabs/orpheus-v1-english",
        input: speakText,
        voice,
        response_format: "wav"
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const err = new Error(`Groq Orpheus HTTP ${res.status}: ${errText}`);
      err.status = res.status;
      throw err;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      throw new Error("Groq Orpheus returned 0 audio bytes");
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeSarvamTtsBuffer(speakText, apiKey, isTamil, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const chunk = speakText.length > 500 ? speakText.slice(0, 500) : speakText;
    const res = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: {
        "api-subscription-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        inputs: [chunk],
        target_language_code: isTamil ? "ta-IN" : "en-IN",
        speaker: "anushka",
        model: "bulbul:v2"
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`Sarvam TTS HTTP ${res.status}`);
    }
    const data = await res.json();
    const b64 = data?.audios?.[0];
    if (!b64) throw new Error("Sarvam TTS returned no audio payload");
    const buf = Buffer.from(b64, "base64");
    if (buf.length === 0) throw new Error("Sarvam TTS returned 0 audio bytes");
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeElevenLabsTtsBuffer(speakText, apiKey, isTamil, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const voiceId = (process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM").trim();
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          text: speakText,
          model_id: isTamil ? "eleven_multilingual_v2" : "eleven_turbo_v2_5",
          voice_settings: { stability: 0.45, similarity_boost: 0.78 }
        }),
        signal: controller.signal
      }
    );

    if (!res.ok) {
      throw new Error(`ElevenLabs HTTP ${res.status}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) throw new Error("ElevenLabs returned 0 audio bytes");
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeEdgeTtsBuffer(speakText, voice, timeoutMs = 4000) {
  if (!MsEdgeTTS) {
    const edgeTts = require("msedge-tts");
    MsEdgeTTS = edgeTts.MsEdgeTTS;
    OUTPUT_FORMAT = edgeTts.OUTPUT_FORMAT;
  }

  const tts = new MsEdgeTTS({
    connectionTimeoutMs: Math.min(timeoutMs, 3000),
    synthesisTimeoutMs: Math.max(timeoutMs, 5000)
  });
  await Promise.race([
    tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("EdgeTTS metadata timeout")), timeoutMs)
    )
  ]);

  const { audioStream } = tts.toStream(speakText, { rate: "+0%", pitch: "+0Hz" });

  return await new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        audioStream.destroy?.();
      } catch (_) { }
      reject(new Error("EdgeTTS stream timeout"));
    }, timeoutMs);

    audioStream.on("data", (chunk) => {
      if (chunk && chunk.length > 0) {
        chunks.push(Buffer.from(chunk));
      }
    });

    audioStream.on("end", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (buf.length === 0) {
        return reject(new Error("EdgeTTS returned 0 audio bytes"));
      }
      resolve(buf);
    });

    audioStream.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function synthesizeGoogleTtsBuffer(speakText, targetLang = "en") {
  const tl = targetLang === "ta" ? "ta" : "en";
  const textForGoogle = speakText.length > 1800 ? speakText.slice(0, 1800) : speakText;
  const chunks = splitTtsTextIntoChunks(textForGoogle, 180);
  if (chunks.length === 0) {
    throw new Error("No TTS chunks to synthesize");
  }

  const audioBuffers = [];
  for (const chunk of chunks) {
    const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(chunk)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      const gRes = await fetch(ttsUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Referer": "https://translate.google.com/"
        },
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!gRes.ok) {
        throw new Error(`Google TTS HTTP ${gRes.status}`);
      }

      const arrBuf = await gRes.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      if (buf.length > 0) {
        audioBuffers.push(buf);
      }
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  }

  const combined = Buffer.concat(audioBuffers);
  if (combined.length === 0) {
    throw new Error("Google TTS returned 0 audio bytes");
  }
  return combined;
}

const EDGE_TTS_TIMEOUT_MS = 4000;
const ORPHEUS_COOLDOWN_MS = 5 * 60 * 1000;
let orpheusCooldownUntil = 0;

// POST /api/tts: Multi-Tier Expressive Neural Voice Pipeline
// Tier 1: Groq Orpheus Neural (English/Tanglish)
// Tier 2: Optional Sarvam AI / ElevenLabs (if configured in .env)
// Tier 3: Edge-TTS Neural (ta-IN-PallaviNeural / en-IN-NeerjaNeural with natural +0% rate, +0Hz pitch)
// Tier 4: Emergency Google TTS MP3 fallback
app.post(["/api/tts", "/api/v1/tts"], async (req, res) => {
  const { text, lang, voice: requestedVoice } = req.body || {};

  if (!text || !text.trim()) {
    return res.status(400).json({ error: "Text is required for TTS synthesis" });
  }

  const cleanedText = prepareTextForNaturalSpeech(text);
  if (!cleanedText) {
    return res.status(400).json({ error: "No speakable text found after preparing speech text" });
  }

  // Detect Tamil script or explicit Tamil language request
  const hasTamil = /[\u0B80-\u0BFF]/.test(cleanedText);
  const isTamil = hasTamil || (lang && (lang.startsWith("ta") || lang.toLowerCase().includes("tamil")));
  const speakText = cleanedText.length > 4000 ? cleanedText.slice(0, 4000) + "..." : cleanedText;

  const userId = extractUserId(req);
  const userSettings = readSettings(userId);
  const groqKey = resolveApiKey("groq", userSettings).trim();
  const sarvamKey = (process.env.SARVAM_API_KEY || "").trim();
  const elevenKey = (process.env.ELEVENLABS_API_KEY || "").trim();

  let audioBuffer = null;
  let audioContentType = "audio/mpeg";
  let usedProvider = "";
  const now = Date.now();
  const errors = [];

  // Tier 1: Groq Orpheus Neural TTS (English / Tanglish without Tamil Unicode script)
  if (!hasTamil && groqKey && !isPlaceholderKey(groqKey) && now >= orpheusCooldownUntil) {
    try {
      const orpheusVoice = requestedVoice === "troy" ? "troy" : "hannah";
      audioBuffer = await synthesizeGroqOrpheusBuffer(speakText, groqKey, {
        voice: orpheusVoice,
        timeoutMs: 2500
      });
      audioContentType = "audio/wav";
      usedProvider = `groq-orpheus-${orpheusVoice}`;
    } catch (err) {
      errors.push(err?.message || "Orpheus error");
      if (err?.status === 400 || err?.status === 403 || err?.status === 404) {
        orpheusCooldownUntil = Date.now() + ORPHEUS_COOLDOWN_MS;
      }
      console.warn("Tier 1 Groq Orpheus skipped/fallback:", sanitizeError(err?.message || ""));
    }
  }

  // Tier 2: Optional Sarvam AI (studio Tamil/Indian English) or ElevenLabs
  if ((!audioBuffer || audioBuffer.length === 0) && sarvamKey && !isPlaceholderKey(sarvamKey)) {
    try {
      audioBuffer = await synthesizeSarvamTtsBuffer(speakText, sarvamKey, isTamil);
      audioContentType = "audio/wav";
      usedProvider = "sarvam-bulbul";
    } catch (err) {
      errors.push(err?.message || "Sarvam error");
      console.warn("Tier 2 Sarvam TTS failed:", err?.message || err);
    }
  }

  if ((!audioBuffer || audioBuffer.length === 0) && elevenKey && !isPlaceholderKey(elevenKey)) {
    try {
      audioBuffer = await synthesizeElevenLabsTtsBuffer(speakText, elevenKey, isTamil);
      audioContentType = "audio/mpeg";
      usedProvider = "elevenlabs";
    } catch (err) {
      errors.push(err?.message || "ElevenLabs error");
      console.warn("Tier 2 ElevenLabs TTS failed:", err?.message || err);
    }
  }

  // Tier 3: Expressive Edge-TTS Neural (ta-IN-PallaviNeural / en-IN-NeerjaNeural)
  if (!audioBuffer || audioBuffer.length === 0) {
    const edgeVoice = isTamil ? "ta-IN-PallaviNeural" : "en-IN-NeerjaNeural";
    try {
      audioBuffer = await synthesizeEdgeTtsBuffer(speakText, edgeVoice, EDGE_TTS_TIMEOUT_MS);
      audioContentType = "audio/mpeg";
      usedProvider = `edge-tts-${edgeVoice}`;
    } catch (err) {
      errors.push(err?.message || "EdgeTTS error");
      console.warn(
        `Tier 3 EdgeTTS (${edgeVoice}) failed/timed out -> emergency Google TTS:`,
        err?.message || err
      );
    }
  }

  // Tier 4: Last-resort emergency Google TTS fallback
  if (!audioBuffer || audioBuffer.length === 0) {
    try {
      audioBuffer = await synthesizeGoogleTtsBuffer(speakText, isTamil ? "ta" : "en");
      audioContentType = "audio/mpeg";
      usedProvider = "google-tts-fallback";
    } catch (googleErr) {
      errors.push(googleErr?.message || "Google TTS error");
      console.error("All TTS tiers failed:", errors.join(" | "));
      return res.status(502).json({
        success: false,
        error: "TTS generation failed across all providers",
        details: errors.join(" | ")
      });
    }
  }

  res.setHeader("Content-Type", audioContentType);
  res.setHeader("Content-Length", audioBuffer.length);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-TTS-Provider", usedProvider || "tts");
  return res.status(200).send(audioBuffer);
});

// POST /api/transcribe: Groq Whisper STT (whisper-large-v3-turbo) with Gemini fallback
app.post(["/api/transcribe", "/api/v1/transcribe"], upload.any(), async (req, res) => {
  let audioBuffer = null;
  let mimeType = "audio/webm";
  let fileName = "audio.webm";
  let language = req.body?.language || "en-US";

  // Handle multipart file upload via multer
  if (req.files && req.files.length > 0) {
    const file = req.files[0];
    audioBuffer = file.buffer;
    mimeType = file.mimetype || "audio/webm";
    fileName = file.originalname || "audio.webm";
  } else if (req.file) {
    audioBuffer = req.file.buffer;
    mimeType = req.file.mimetype || "audio/webm";
    fileName = req.file.originalname || "audio.webm";
  } else if (req.body?.audio) {
    // Handle base64 audio JSON payload
    audioBuffer = Buffer.from(req.body.audio, "base64");
    mimeType = req.body.mimeType || "audio/webm";
  }

  if (!audioBuffer || audioBuffer.length === 0) {
    return res.status(400).json({ error: "Audio data or file is required" });
  }

  // Primary: Groq Whisper API (whisper-large-v3-turbo)
  const userId = extractUserId(req);
  const userSettings = readSettings(userId);
  const groqKey = resolveApiKey("groq", userSettings).trim();
  if (groqKey && !isPlaceholderKey(groqKey)) {
    try {
      const formData = new FormData();
      const audioBlob = new Blob([audioBuffer], { type: mimeType });
      formData.append("file", audioBlob, fileName.endsWith(".webm") ? fileName : "recording.webm");
      formData.append("model", "whisper-large-v3-turbo");

      // Allow Whisper auto-detection across English and Tamil with rich bilingual prompt & deterministic temperature
      formData.append(
        "prompt",
        "Natural Tanglish, Tamil, and English voice conversation: வணக்கம், எப்படி இருக்க, என்ன பண்ற, சொல்லு, machi, da, eppadi irukka, enna panra, sollu, sari, VEXA, Karthik."
      );
      formData.append("temperature", "0");

      const groqRes = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${groqKey}`
        },
        body: formData
      });

      if (groqRes.ok) {
        const groqData = await groqRes.json();
        const transcription = (groqData.text || "").trim();
        return res.json({ text: transcription, provider: "groq-whisper" });
      } else {
        const errText = await groqRes.text();
        console.warn(`Groq Whisper notice [HTTP ${groqRes.status}]:`, sanitizeError(errText));
      }
    } catch (groqErr) {
      console.warn("Groq Whisper exception, attempting Gemini fallback:", sanitizeError(groqErr.message));
    }
  }

  // Fallback: Gemini audio transcription
  try {
    const geminiKey = resolveApiKey("gemini", userSettings);
    if (geminiKey && !isPlaceholderKey(geminiKey)) {
      const { GoogleGenerativeAI } = require("@google/generative-ai");
      const genAI = new GoogleGenerativeAI(geminiKey);
      const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
      const langHint = language === "ta-IN" ? "Tamil" : "English";

      const base64Audio = audioBuffer.toString("base64");
      const result = await model.generateContent([
        {
          inlineData: {
            data: base64Audio,
            mimeType: mimeType || "audio/webm"
          }
        },
        `Provide only the verbatim transcription of this audio. The language spoken is likely ${langHint} or Tanglish. Do not add any introductory or explanatory text, formatting, or commentary.`
      ]);

      const transcription = result.response.text().trim();
      return res.json({ text: transcription, provider: "gemini" });
    }
  } catch (geminiErr) {
    console.error("Gemini transcription fallback exception:", sanitizeError(geminiErr.message));
  }

  // Safe mock response if all remote keys fail
  return res.json({
    text: "Hello! Audio received, but transcription requires a valid GROQ_API_KEY or GEMINI_API_KEY.",
    provider: "fallback"
  });
});

// -------------------------------------------------------------
// ORIGINAL EMAIL DOMAIN & DNS MX VERIFICATION ENDPOINT
// POST /api/verify-email-domain
// -------------------------------------------------------------
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "tempmail.com",
  "10minutemail.com",
  "10minutemail.net",
  "guerrillamail.com",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamail.biz",
  "guerrillamail.de",
  "grr.la",
  "sharklasers.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "mailinator.com",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.net",
  "fakeinbox.com",
  "getnada.com",
  "dispostable.com",
  "temp-mail.org",
  "temp-mail.io",
  "tempmailo.com",
  "tempail.com",
  "maildrop.cc",
  "mintemail.com",
  "mytemp.email",
  "mohmal.com",
  "burnermail.io",
  "emailondeck.com",
  "harakirimail.com",
  "spamgourmet.com",
  "discard.email",
  "mailnesia.com",
  "anonbox.net",
  "mailcatch.com",
  "mailexpire.com",
  "spam4.me",
  "wegwerfmail.de",
  "test.com",
  "example.com",
  "fake.com"
]);

function isDisposableDomain(domain) {
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

app.post(["/api/validate-email", "/api/v1/validate-email", "/api/verify-email-domain"], async (req, res) => {
  try {
    const rawEmail = req.body?.email;
    const normalizedEmail = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    const [localPart = "", domain = ""] = normalizedEmail.split("@");

    const hasValidSyntax =
      Boolean(normalizedEmail) &&
      STRICT_EMAIL_REGEX.test(normalizedEmail) &&
      !localPart.startsWith(".") &&
      !localPart.endsWith(".") &&
      !localPart.includes("..") &&
      /\.[a-zA-Z]{2,}$/.test(domain);

    if (!hasValidSyntax) {
      const msg = "Please enter a valid email address.";
      return res.status(400).json({
        valid: false,
        reason: msg,
        error: msg
      });
    }

    if (isDisposableDomain(domain)) {
      const msg = "Disposable or temporary email addresses are not allowed. Please use your original email.";
      return res.status(400).json({
        valid: false,
        reason: msg,
        error: msg
      });
    }

    let activeMx = [];
    try {
      const mxRecords = await Promise.race([
        dns.resolveMx(domain),
        new Promise((_, reject) =>
          setTimeout(() => reject(Object.assign(new Error("MX lookup timeout"), { code: "ETIMEOUT" })), 2500)
        )
      ]);
      activeMx = Array.isArray(mxRecords)
        ? mxRecords.filter((rec) => rec && rec.exchange && rec.exchange.trim() !== "" && rec.exchange !== ".")
        : [];
    } catch (mxErr) {
      const code = mxErr?.code || "";
      // If local UDP DNS transport is refused/blocked (e.g. restricted local network), verify via DNS-over-HTTPS MX lookup
      if (code === "ECONNREFUSED" || code === "ETIMEOUT" || code === "EAI_AGAIN") {
        try {
          const dohController = new AbortController();
          const dohTimer = setTimeout(() => dohController.abort(), 2000);
          const dohRes = await fetch(
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
            {
              headers: { Accept: "application/dns-json" },
              signal: dohController.signal
            }
          );
          clearTimeout(dohTimer);
          if (dohRes.ok) {
            const dohJson = await dohRes.json();
            if (dohJson?.Status === 0 && Array.isArray(dohJson?.Answer)) {
              activeMx = dohJson.Answer.filter((ans) => ans && ans.type === 15 && ans.data);
            }
          }
        } catch (dohErr) {
          throw mxErr;
        }
      } else {
        throw mxErr;
      }
    }

    if (activeMx.length === 0) {
      const msg = "Please enter a real email address with a valid domain.";
      return res.status(400).json({
        valid: false,
        reason: msg,
        error: msg
      });
    }

    return res.status(200).json({
      valid: true,
      email: normalizedEmail,
      domain,
      mxCount: activeMx.length
    });
  } catch (err) {
    const code = err?.code || "";
    console.warn("Email MX verification rejected:", code, err?.message);
    const msg = "Please enter a real email address with a valid domain.";
    return res.status(400).json({
      valid: false,
      reason: msg,
      error: msg
    });
  }
});

// -------------------------------------------------------------
// LIGHTWEIGHT PDF / TEXT RAG ENDPOINTS (/api/rag/upload, /api/rag/clear, /api/rag/status)
// -------------------------------------------------------------
app.post(["/api/rag/upload", "/api/v1/rag/upload"], upload.any(), async (req, res) => {
  try {
    const userId = extractUserId(req) || "anon";
    const uploadedFile = Array.isArray(req.files) && req.files.length > 0 ? req.files[0] : null;
    const body = req.body && typeof req.body === "object" ? req.body : {};

    const fileName = uploadedFile?.originalname || body.fileName || "";
    const mimeType = uploadedFile?.mimetype || body.mimeType || "";
    const buffer = uploadedFile?.buffer || null;
    const data = body.data || "";
    const extractedText = body.extractedText || "";

    if (!fileName && !buffer && !data && !extractedText) {
      return res.status(400).json({ ok: false, error: "File upload or base64 data is required." });
    }

    const geminiKey = resolveApiKey("gemini", readSettings(userId));
    const result = await ragEngine.indexUserDocument(userId, {
      buffer,
      data,
      fileName: fileName || "document.txt",
      mimeType,
      extractedText,
      geminiApiKey: isPlaceholderKey(geminiKey) ? "" : geminiKey
    });

    console.log(
      `[RAG] Indexed "${result.docName}" (${result.chunkCount} chunks${result.ocrUsed ? ", Gemini OCR" : ""}) for uid=${userId}`
    );

    return res.status(200).json(result);
  } catch (err) {
    console.error("RAG upload failed:", sanitizeError(err.message));
    return res.status(400).json({
      ok: false,
      error: sanitizeError(err.message) || "Failed to index uploaded document."
    });
  }
});

app.get(["/api/rag/status", "/api/v1/rag/status"], (req, res) => {
  const userId = extractUserId(req) || "anon";
  return res.status(200).json({
    ok: true,
    docs: ragEngine.getUserDocumentsSummary(userId)
  });
});

app.delete(["/api/rag/clear", "/api/v1/rag/clear"], (req, res) => {
  const userId = extractUserId(req) || "anon";
  const docName = typeof req.query?.docName === "string"
    ? req.query.docName
    : (typeof req.body?.docName === "string" ? req.body.docName : "");
  const cleared = ragEngine.clearUserDocuments(userId, docName);
  return res.status(200).json(cleared);
});

// Optional YouTube Data API lookup when YOUTUBE_API_KEY is configured in .env
app.get("/api/youtube-search", async (req, res) => {
  const q = typeof req.query?.q === "string" ? req.query.q.trim() : "";
  if (!q) {
    return res.status(400).json({ error: "Query parameter q is required" });
  }
  const fallbackUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
  const ytKey = (process.env.YOUTUBE_API_KEY || "").trim();
  if (!ytKey || isPlaceholderKey(ytKey)) {
    return res.status(200).json({ url: fallbackUrl, source: "search-fallback" });
  }
  try {
    const apiRes = await fetch(
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`
    );
    if (!apiRes.ok) {
      return res.status(200).json({ url: fallbackUrl, source: "search-fallback" });
    }
    const ytData = await apiRes.json();
    const videoId = ytData?.items?.[0]?.id?.videoId;
    if (videoId) {
      return res.status(200).json({
        videoId,
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        source: "youtube-api"
      });
    }
  } catch (err) {
    console.warn("Optional YouTube API lookup failed:", sanitizeError(err?.message || ""));
  }
  return res.status(200).json({ url: fallbackUrl, source: "search-fallback" });
});

async function fetchGeneratedImageAsDataUrl(url, fetchOptions = {}, timeoutMs = 35000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...fetchOptions,
      signal: controller.signal
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const err = new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      err.status = res.status;
      err.errText = errBody;
      throw err;
    }
    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!contentType.startsWith("image/") || buffer.length < 256) {
      const err = new Error(`Unexpected non-image response (${contentType || "unknown"}, ${buffer.length} bytes)`);
      err.status = res.status;
      err.errText = `Non-image content-type: ${contentType || "unknown"} (${buffer.length} bytes)`;
      throw err;
    }
    const cleanMime = contentType.split(";")[0].trim() || "image/png";
    return `data:${cleanMime};base64,${buffer.toString("base64")}`;
  } finally {
    clearTimeout(timer);
  }
}

// POST /api/generate-image: Free AI Image Generation (Hugging Face FLUX.1-schnell primary, Pollinations.ai fallback)
app.post(["/api/generate-image", "/api/v1/generate-image"], async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const cleanPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!cleanPrompt) {
    return res.status(400).json({
      success: false,
      error: "Image prompt is required."
    });
  }

  const parsedWidth = Number(body.width);
  const parsedHeight = Number(body.height);
  const safeWidth = Number.isFinite(parsedWidth) ? Math.min(1536, Math.max(256, Math.round(parsedWidth))) : 1024;
  const safeHeight = Number.isFinite(parsedHeight) ? Math.min(1536, Math.max(256, Math.round(parsedHeight))) : 1024;

  let lastError = null;

  // Primary: Hugging Face FLUX.1-schnell via router.huggingface.co
  const hfToken = (
    process.env.HF_TOKEN ||
    process.env.HUGGINGFACE_API_KEY ||
    process.env.HF_API_KEY ||
    process.env.HUGGINGFACE_TOKEN ||
    ""
  ).trim();

  if (hfToken && !isPlaceholderKey(hfToken)) {
    const hfUrl = "https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell";
    try {
      const imageUrl = await fetchGeneratedImageAsDataUrl(
        hfUrl,
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${hfToken}`,
            "Content-Type": "application/json",
            "Accept": "image/png"
          },
          body: JSON.stringify({ inputs: cleanPrompt })
        },
        45000
      );
      return res.status(200).json({
        success: true,
        imageUrl,
        prompt: cleanPrompt,
        width: safeWidth,
        height: safeHeight,
        provider: "FLUX.1-schnell"
      });
    } catch (hfErr) {
      const status = hfErr?.status || 0;
      const errText = sanitizeError(hfErr?.errText || hfErr?.message || "Unknown HF FLUX error");
      lastError = `HTTP ${status}: ${errText}`;
      console.error("HF FLUX error:", status, errText);
    }
  } else {
    console.warn("HF FLUX skipped: missing HF_TOKEN / HUGGINGFACE_API_KEY / HF_API_KEY / HUGGINGFACE_TOKEN");
  }

  // Fallback: Pollinations.ai (model=flux) if HF token is missing or fails
  const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(cleanPrompt)}?width=${safeWidth}&height=${safeHeight}&model=flux&seed=${Date.now()}`;
  try {
    const imageUrl = await fetchGeneratedImageAsDataUrl(
      pollinationsUrl,
      {
        method: "GET",
        headers: {
          "Accept": "image/*,*/*;q=0.8",
          "User-Agent": "VEXA-AI/2.1"
        }
      },
      35000
    );
    return res.status(200).json({
      success: true,
      imageUrl,
      prompt: cleanPrompt,
      width: safeWidth,
      height: safeHeight,
      provider: "pollinations"
    });
  } catch (pollinationsErr) {
    lastError = pollinationsErr?.message || lastError || "Pollinations image request failed";
    console.warn("Pollinations server-side fetch fallback failed, returning direct URL:", sanitizeError(lastError));
  }

  return res.status(200).json({
    success: true,
    imageUrl: pollinationsUrl,
    prompt: cleanPrompt,
    width: safeWidth,
    height: safeHeight,
    provider: "Pollinations Direct"
  });
});

// Explicit JSON 404 handler for any unmatched /api/* route so it never falls through to HTML/empty body
app.use("/api", (req, res) => {
  return res.status(404).json({
    success: false,
    error: `API endpoint not found: ${req.method} ${req.originalUrl}`
  });
});

// Serve built frontend static bundle AFTER all /api/* routes (for unified Render/production deployments)
const FRONTEND_DIST_DIR = path.join(__dirname, "..", "frontend", "dist");
const FRONTEND_INDEX_FILE = path.join(FRONTEND_DIST_DIR, "index.html");

if (fs.existsSync(FRONTEND_INDEX_FILE)) {
  app.use(
    express.static(FRONTEND_DIST_DIR, {
      maxAge: "7d",
      etag: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=604800, immutable");
        }
      }
    })
  );
  app.get("*", (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    return res.sendFile(FRONTEND_INDEX_FILE);
  });
} else {
  app.get("/", (req, res) => {
    return res.status(200).json({
      status: "Running",
      service: "vexa-backend",
      message: "VEXA Chatbot Backend API",
      version: "2.1.0"
    });
  });
}

// Global JSON error handler so unhandled middleware errors always return JSON
app.use((err, req, res, _next) => {
  console.error("Express unhandled error:", sanitizeError(err?.message || "Unknown server error"));
  if (res.headersSent) return;
  return res.status(err?.status || 500).json({
    success: false,
    error: sanitizeError(err?.message || "Internal server error")
  });
});

let server;

function startServer(port = PORT) {
  server = app.listen(port, () => {
    console.log(`VEXA Backend server running on http://localhost:${port}`);
    console.log(`- POST /api/v1/chat`);
    console.log(`- POST /api/groq-chat`);
    console.log(`- POST /api/study-agent`);
  });
  return server;
}

function stopServer() {
  if (server) {
    server.close();
    console.log("Backend server stopped.");
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, stopServer, app };
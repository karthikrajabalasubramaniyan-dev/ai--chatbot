const path = require("path");

const MAX_RAG_USERS = 200;
const MAX_DOCS_PER_USER = 3;
const RAG_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 150;
const MAX_DOCUMENT_CHARS = 350000;

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".json",
  ".csv"
]);

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from",
  "has", "have", "in", "is", "it", "of", "on", "or", "that", "the",
  "this", "to", "was", "were", "what", "when", "where", "which", "who",
  "why", "will", "with", "about", "into", "your", "you", "can", "could",
  "would", "should", "please", "explain", "tell", "give", "me"
]);

// Map<userId, { docs: Array<{ docName, indexedAt, chunks }>, lastAccessMs: number }>
const userRagStore = new Map();

const ragCleanupTimer = setInterval(() => {
  pruneExpiredUsers();
}, 10 * 60 * 1000);
ragCleanupTimer.unref?.();

function normalizeUserKey(userId) {
  const clean = String(userId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return clean || "anon";
}

function pruneExpiredUsers(now = Date.now()) {
  for (const [uid, entry] of userRagStore.entries()) {
    if (!entry || now - entry.lastAccessMs > RAG_TTL_MS) {
      userRagStore.delete(uid);
      continue;
    }
    entry.docs = (entry.docs || []).filter((doc) => now - doc.indexedAt <= RAG_TTL_MS);
    if (entry.docs.length === 0) {
      userRagStore.delete(uid);
    }
  }
}

function tokenize(text) {
  if (!text || typeof text !== "string") return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u0B80-\u0BFF_]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length > 1 && !STOP_WORDS.has(tok));
}

function buildTermFreq(tokens) {
  const tf = new Map();
  for (const tok of tokens) {
    tf.set(tok, (tf.get(tok) || 0) + 1);
  }
  return tf;
}

async function parsePdfBuffer(buffer) {
  let pdfMod;
  try {
    pdfMod = require("pdf-parse");
  } catch (_) {
    pdfMod = require(path.join(__dirname, "node_modules", "pdf-parse"));
  }

  if (typeof pdfMod === "function") {
    const parsed = await pdfMod(buffer);
    return parsed?.text || "";
  }

  if (pdfMod && typeof pdfMod.PDFParse === "function") {
    const parser = new pdfMod.PDFParse({ data: buffer });
    try {
      const parsed = await parser.getText();
      return parsed?.text || "";
    } finally {
      await parser.destroy?.().catch?.(() => {});
    }
  }

  throw new Error("Unsupported pdf-parse module export.");
}

async function extractTextFromUpload({ buffer, data, fileName = "document.txt", mimeType = "" }) {
  const safeName = path.basename(String(fileName || "document.txt"));
  const ext = path.extname(safeName).toLowerCase();
  const mime = String(mimeType || "").toLowerCase();

  let fileBuffer = Buffer.isBuffer(buffer) ? buffer : null;
  if (!fileBuffer && typeof data === "string" && data.length > 0) {
    const base64Clean = data.includes(";base64,") ? data.split(";base64,")[1] : data;
    fileBuffer = Buffer.from(base64Clean, "base64");
  }

  if (!fileBuffer || fileBuffer.length === 0) {
    throw new Error("Uploaded file is empty.");
  }

  let rawText = "";
  if (mime === "application/pdf" || ext === ".pdf") {
    rawText = await parsePdfBuffer(fileBuffer);
  } else if (SUPPORTED_TEXT_EXTENSIONS.has(ext) || mime.startsWith("text/") || mime === "application/json") {
    rawText = fileBuffer.toString("utf8");
  } else {
    throw new Error(`Unsupported file type "${ext || mime || "unknown"}". Supported formats: PDF, TXT, MD, JS, PY, JSON.`);
  }

  const normalized = String(rawText || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized) {
    throw new Error(`No readable text could be extracted from ${safeName}.`);
  }

  return normalized.slice(0, MAX_DOCUMENT_CHARS);
}

function chunkDocumentText(text, docName) {
  const clean = String(text || "").trim();
  if (!clean) return [];

  const chunks = [];
  let start = 0;
  let chunkIndex = 0;

  while (start < clean.length) {
    let end = Math.min(start + CHUNK_SIZE, clean.length);

    if (end < clean.length) {
      const windowSlice = clean.slice(start, end);
      const minBreak = Math.floor(CHUNK_SIZE * 0.6);
      const newlineBreak = windowSlice.lastIndexOf("\n");
      const sentenceBreak = Math.max(windowSlice.lastIndexOf(". "), windowSlice.lastIndexOf("? "), windowSlice.lastIndexOf("! "));
      const spaceBreak = windowSlice.lastIndexOf(" ");

      if (newlineBreak >= minBreak) {
        end = start + newlineBreak + 1;
      } else if (sentenceBreak >= minBreak) {
        end = start + sentenceBreak + 2;
      } else if (spaceBreak >= minBreak) {
        end = start + spaceBreak + 1;
      }
    }

    const sliceText = clean.slice(start, end).trim();
    if (sliceText) {
      const tokens = tokenize(sliceText);
      chunks.push({
        docName,
        chunkIndex,
        text: sliceText,
        termFreq: buildTermFreq(tokens),
        tokenCount: tokens.length || 1
      });
      chunkIndex += 1;
    }

    if (end >= clean.length) break;
    const nextStart = Math.max(end - CHUNK_OVERLAP, start + 1);
    start = nextStart;
  }

  return chunks;
}

async function computeGeminiEmbedding(text, apiKey) {
  const key = String(apiKey || "").trim();
  if (!key || !text) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: { parts: [{ text: String(text).slice(0, 1200) }] }
        }),
        signal: controller.signal
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const values = data?.embedding?.values;
    return Array.isArray(values) && values.length > 0 ? values : null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function vectorCosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function indexUserDocument(userId, { buffer, data, fileName, mimeType, extractedText }) {
  pruneExpiredUsers();

  const uid = normalizeUserKey(userId);
  const safeDocName = path.basename(String(fileName || "document.txt"));

  let textContent = typeof extractedText === "string" ? extractedText.trim() : "";
  if (!textContent) {
    textContent = await extractTextFromUpload({ buffer, data, fileName: safeDocName, mimeType });
  } else {
    textContent = textContent.replace(/\u0000/g, "").replace(/\r\n/g, "\n").slice(0, MAX_DOCUMENT_CHARS);
  }

  const chunks = chunkDocumentText(textContent, safeDocName);
  if (chunks.length === 0) {
    throw new Error(`Document "${safeDocName}" yielded 0 indexable chunks.`);
  }

  if (!userRagStore.has(uid) && userRagStore.size >= MAX_RAG_USERS) {
    const oldestUid = userRagStore.keys().next().value;
    if (oldestUid) userRagStore.delete(oldestUid);
  }

  const now = Date.now();
  const existing = userRagStore.get(uid) || { docs: [], lastAccessMs: now };
  const filteredDocs = existing.docs.filter((d) => d.docName !== safeDocName);
  filteredDocs.push({
    docName: safeDocName,
    indexedAt: now,
    chunks
  });

  // Enforce max 3 active documents per user
  while (filteredDocs.length > MAX_DOCS_PER_USER) {
    filteredDocs.shift();
  }

  userRagStore.set(uid, {
    docs: filteredDocs,
    lastAccessMs: now
  });

  const preview = textContent.replace(/\s+/g, " ").slice(0, 180);
  return {
    ok: true,
    docName: safeDocName,
    chunkCount: chunks.length,
    preview,
    docs: filteredDocs.map((d) => ({
      docName: d.docName,
      chunkCount: d.chunks.length,
      indexedAt: d.indexedAt
    }))
  };
}

function getUserChunks(userId) {
  const uid = normalizeUserKey(userId);
  const now = Date.now();
  const entry = userRagStore.get(uid);
  if (!entry) return [];

  if (now - entry.lastAccessMs > RAG_TTL_MS) {
    userRagStore.delete(uid);
    return [];
  }

  entry.docs = entry.docs.filter((doc) => now - doc.indexedAt <= RAG_TTL_MS);
  if (entry.docs.length === 0) {
    userRagStore.delete(uid);
    return [];
  }

  entry.lastAccessMs = now;
  return entry.docs.flatMap((doc) => doc.chunks);
}

function hasUserDocuments(userId) {
  return getUserChunks(userId).length > 0;
}

function getUserDocumentsSummary(userId) {
  const uid = normalizeUserKey(userId);
  const now = Date.now();
  const entry = userRagStore.get(uid);
  if (!entry) return [];
  if (now - entry.lastAccessMs > RAG_TTL_MS) {
    userRagStore.delete(uid);
    return [];
  }
  return entry.docs
    .filter((doc) => now - doc.indexedAt <= RAG_TTL_MS)
    .map((d) => ({
      docName: d.docName,
      chunkCount: d.chunks.length,
      indexedAt: d.indexedAt
    }));
}

async function retrieveRelevantChunks(userId, query, topK = 4, options = {}) {
  const allChunks = getUserChunks(userId);
  if (allChunks.length === 0) return [];

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) {
    return allChunks.slice(0, topK).map((c) => ({
      docName: c.docName,
      chunkIndex: c.chunkIndex,
      text: c.text,
      score: 1
    }));
  }

  const docCount = allChunks.length;
  const docFreq = new Map();
  for (const tok of new Set(queryTokens)) {
    let df = 0;
    for (const chunk of allChunks) {
      if (chunk.termFreq.has(tok)) df += 1;
    }
    docFreq.set(tok, df);
  }

  const queryTf = buildTermFreq(queryTokens);
  const queryVec = new Map();
  let queryNormSq = 0;

  for (const [tok, count] of queryTf.entries()) {
    const tf = count / queryTokens.length;
    const idf = Math.log((docCount + 1) / ((docFreq.get(tok) || 0) + 1)) + 1;
    const weight = tf * idf;
    queryVec.set(tok, weight);
    queryNormSq += weight * weight;
  }
  const queryNorm = Math.sqrt(queryNormSq) || 1;
  const queryLower = String(query || "").toLowerCase();

  const scored = allChunks.map((chunk) => {
    let dot = 0;
    let chunkNormSq = 0;

    for (const [tok, count] of chunk.termFreq.entries()) {
      const tf = count / (chunk.tokenCount || 1);
      const idf = docFreq.has(tok)
        ? Math.log((docCount + 1) / ((docFreq.get(tok) || 0) + 1)) + 1
        : 1;
      const w = tf * idf;
      chunkNormSq += w * w;
      if (queryVec.has(tok)) {
        dot += w * queryVec.get(tok);
      }
    }

    const cosine = dot / ((Math.sqrt(chunkNormSq) || 1) * queryNorm);
    const phraseBoost = queryLower.length >= 8 && chunk.text.toLowerCase().includes(queryLower) ? 0.35 : 0;

    return {
      chunk,
      score: cosine + phraseBoost
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const topCandidates = scored.slice(0, Math.max(topK * 2, 6));

  // Optional Gemini embedding boost for top candidates when GEMINI_API_KEY is available
  const geminiKey = String(options.geminiApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
  if (geminiKey && topCandidates.some((item) => item.score > 0)) {
    try {
      const queryEmb = await computeGeminiEmbedding(query, geminiKey);
      if (queryEmb) {
        await Promise.all(
          topCandidates.slice(0, 4).map(async (item) => {
            if (!item.chunk.embedding) {
              item.chunk.embedding = await computeGeminiEmbedding(item.chunk.text, geminiKey);
            }
            if (item.chunk.embedding) {
              const semScore = vectorCosineSimilarity(queryEmb, item.chunk.embedding);
              item.score = item.score * 0.7 + Math.max(0, semScore) * 0.3;
            }
          })
        );
        topCandidates.sort((a, b) => b.score - a.score);
      }
    } catch (_) {
      // Non-fatal: TF-IDF cosine scores already computed
    }
  }

  const positiveMatches = topCandidates.filter((item) => item.score > 0).slice(0, topK);
  const finalMatches = positiveMatches.length > 0
    ? positiveMatches
    : allChunks.slice(0, topK).map((c) => ({ chunk: c, score: 0.01 }));

  return finalMatches.map((item) => ({
    docName: item.chunk.docName,
    chunkIndex: item.chunk.chunkIndex,
    text: item.chunk.text,
    score: Number(item.score.toFixed(4))
  }));
}

function clearUserDocuments(userId, docName = "") {
  const uid = normalizeUserKey(userId);
  const entry = userRagStore.get(uid);
  if (!entry) {
    return { ok: true, clearedCount: 0, remainingDocs: [] };
  }

  if (docName && typeof docName === "string" && docName.trim()) {
    const target = path.basename(docName.trim());
    const before = entry.docs.length;
    entry.docs = entry.docs.filter((d) => d.docName !== target);
    const clearedCount = Math.max(0, before - entry.docs.length);
    if (entry.docs.length === 0) {
      userRagStore.delete(uid);
      return { ok: true, clearedCount, remainingDocs: [] };
    }
    return {
      ok: true,
      clearedCount,
      remainingDocs: entry.docs.map((d) => ({
        docName: d.docName,
        chunkCount: d.chunks.length,
        indexedAt: d.indexedAt
      }))
    };
  }

  const clearedCount = entry.docs.length;
  userRagStore.delete(uid);
  return { ok: true, clearedCount, remainingDocs: [] };
}

module.exports = {
  indexUserDocument,
  retrieveRelevantChunks,
  hasUserDocuments,
  getUserDocumentsSummary,
  clearUserDocuments
};

const path = require("path");

const MAX_RAG_USERS = 200;
const MAX_DOCS_PER_USER = 3;
const RAG_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const CHUNK_SIZE = 800;
const CHUNK_OVERLAP = 150;
const MAX_DOCUMENT_CHARS = 350000;
const MIN_DIGITAL_PDF_CHARS = 150;
const MIN_DIGITAL_PDF_WORDS = 25;
const MAX_OCR_PDF_BYTES = 15 * 1024 * 1024; // 15 MB
const GEMINI_OCR_TIMEOUT_MS = 25000;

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

function normalizeExtractedText(rawText) {
  return String(rawText || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripPdfPageMarkers(rawText) {
  return String(rawText || "")
    .replace(/--\s*\d+\s*of\s*\d+\s*--/gi, " ")
    .replace(/\u000c/g, " ")
    .trim();
}

function measureMeaningfulPdfText(rawText) {
  const withoutMarkers = stripPdfPageMarkers(rawText);
  const alphaNumOnly = withoutMarkers.replace(/[^a-zA-Z0-9\u0B80-\u0BFF]/g, "");
  const realWords = withoutMarkers.match(/[a-zA-Z0-9\u0B80-\u0BFF]{2,}/g) || [];
  return {
    withoutMarkers: normalizeExtractedText(withoutMarkers),
    alphaNumChars: alphaNumOnly.length,
    wordCount: realWords.length
  };
}

async function extractPdfTextWithGeminiOcr(fileBuffer, geminiApiKey) {
  const apiKey = String(
    geminiApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ""
  ).trim();
  if (!apiKey) {
    console.error("Gemini PDF OCR failed: missing GEMINI_API_KEY.");
    return "";
  }
  if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    return "";
  }
  if (fileBuffer.length > MAX_OCR_PDF_BYTES) {
    console.error(`Gemini PDF OCR skipped: PDF size (${fileBuffer.length} bytes) exceeds 15MB limit.`);
    return "";
  }

  const base64Pdf = fileBuffer.toString("base64");
  const candidateOcrModels = ["gemini-2.5-flash", "gemini-2.0-flash"];

  for (const modelId of candidateOcrModels) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_OCR_TIMEOUT_MS);
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  {
                    inlineData: {
                      mimeType: "application/pdf",
                      data: base64Pdf
                    }
                  },
                  {
                    text: "Extract and transcribe all readable text, headings, questions, and tables from this scanned PDF verbatim. Do not summarize."
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.1
            }
          }),
          signal: controller.signal
        }
      );

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        console.error(`Gemini PDF OCR failed (${modelId} HTTP ${response.status}):`, errBody.slice(0, 300));
        if (response.status === 404 || response.status === 400) {
          continue;
        }
        return "";
      }

      const data = await response.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const ocrText = parts
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("\n")
        .trim();

      if (ocrText) {
        return ocrText;
      }
      console.error(`Gemini PDF OCR (${modelId}) returned empty candidate text.`);
    } catch (err) {
      console.error(
        `Gemini PDF OCR error (${modelId}):`,
        err?.name === "AbortError" ? "Timed out after 25000ms" : err?.message || err
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return "";
}

async function extractTextFromUpload({ buffer, data, fileName = "document.txt", mimeType = "", geminiApiKey = "" }) {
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

  const isPdf = mime === "application/pdf" || ext === ".pdf";
  let ocrUsed = false;
  let normalized = "";

  if (isPdf) {
    let rawDigital = "";
    try {
      rawDigital = await parsePdfBuffer(fileBuffer);
    } catch (pdfErr) {
      console.warn(`pdf-parse warning for ${safeName}:`, pdfErr?.message || pdfErr);
      rawDigital = "";
    }

    const digitalStats = measureMeaningfulPdfText(rawDigital);
    const needsOcr =
      digitalStats.alphaNumChars < MIN_DIGITAL_PDF_CHARS ||
      digitalStats.wordCount < MIN_DIGITAL_PDF_WORDS;

    if (needsOcr) {
      const ocrRaw = await extractPdfTextWithGeminiOcr(fileBuffer, geminiApiKey);
      const ocrNormalized = normalizeExtractedText(ocrRaw);
      if (ocrNormalized) {
        normalized = ocrNormalized;
        ocrUsed = true;
      } else if (digitalStats.alphaNumChars > 0 && digitalStats.wordCount >= 5) {
        normalized = digitalStats.withoutMarkers;
      }
    } else {
      normalized = normalizeExtractedText(stripPdfPageMarkers(rawDigital));
    }

    if (!normalized) {
      throw new Error("No readable text found in this scanned PDF.");
    }
  } else if (SUPPORTED_TEXT_EXTENSIONS.has(ext) || mime.startsWith("text/") || mime === "application/json") {
    normalized = normalizeExtractedText(fileBuffer.toString("utf8"));
    if (!normalized) {
      throw new Error(`No readable text could be extracted from ${safeName}.`);
    }
  } else {
    throw new Error(`Unsupported file type "${ext || mime || "unknown"}". Supported formats: PDF, TXT, MD, JS, PY, JSON.`);
  }

  return {
    text: normalized.slice(0, MAX_DOCUMENT_CHARS),
    ocrUsed
  };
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

async function indexUserDocument(userId, { buffer, data, fileName, mimeType, extractedText, geminiApiKey = "" }) {
  pruneExpiredUsers();

  const uid = normalizeUserKey(userId);
  const safeDocName = path.basename(String(fileName || "document.txt"));

  let textContent = typeof extractedText === "string" ? extractedText.trim() : "";
  let ocrUsed = false;

  if (!textContent) {
    const extracted = await extractTextFromUpload({
      buffer,
      data,
      fileName: safeDocName,
      mimeType,
      geminiApiKey
    });
    textContent = extracted.text;
    ocrUsed = Boolean(extracted.ocrUsed);
  } else {
    textContent = normalizeExtractedText(textContent).slice(0, MAX_DOCUMENT_CHARS);
  }

  const chunks = chunkDocumentText(textContent, safeDocName);
  if (chunks.length === 0) {
    throw new Error("No readable text found in this scanned PDF.");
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
    ocrUsed,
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
    ocrUsed,
    preview,
    docs: filteredDocs.map((d) => ({
      docName: d.docName,
      chunkCount: d.chunks.length,
      ocrUsed: Boolean(d.ocrUsed),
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
      ocrUsed: Boolean(d.ocrUsed),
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
        ocrUsed: Boolean(d.ocrUsed),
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

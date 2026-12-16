/**
 * Multi-step tool-calling agent loop (up to 3 bounded steps):
 *   Step 1: Intent & Tool Planner (decides search_docs / web_search / direct synthesis)
 *   Step 2: Tool Execution (RAG document retrieval + optional live web search)
 *   Step 3: Final Grounded Synthesis with [Doc: <fileName>] and [Web] citations
 */

function planAgentTools({ message, hasDocs, liveWebEnabled }) {
  const query = String(message || "").trim();
  const asksCurrentWeb =
    /\b(today|latest|news|weather|price|stock|score|current|recent|update|release|version|2025|2026|who won|result|trending|live|web|search online)\b/i.test(
      query
    );
  const asksAboutDocs =
    /\b(pdf|doc|document|file|notes|resume|paper|uploaded|summarize|summary|attachment|clause|section|page|explain this)\b/i.test(
      query
    );

  const searchDocs = Boolean(hasDocs);
  // When user has uploaded docs and explicitly asks about them (without asking for live web news), prioritize doc grounding
  const webSearch = Boolean(
    liveWebEnabled && (asksCurrentWeb || (!hasDocs && !asksAboutDocs))
  );

  return {
    searchDocs,
    webSearch,
    directOnly: !searchDocs && !webSearch
  };
}

async function runMultiStepAgent({
  userId,
  message,
  history = [],
  attachment = null,
  liveWeb = true,
  customInstructions = null,
  gemSystemPrompt = "",
  preferredLanguage = "auto",
  isVoiceTurn = false,
  modelsToAttempt = [],
  formatOutcomeModelLabel,
  ragEngine,
  fetchLiveSearchContext,
  executeAiGeneration,
  resolveApiKey,
  readSettings,
  isPlaceholderKey,
  sanitizeError,
  isTransientProviderError
}) {
  const agentSteps = [];
  const activeDocs = ragEngine.getUserDocumentsSummary(userId);
  const hasDocs = activeDocs.length > 0;

  // STEP 1: Intent & Tool Planner
  const plan = planAgentTools({
    message,
    hasDocs,
    liveWebEnabled: liveWeb !== false
  });

  const plannedTools = [];
  if (plan.searchDocs) plannedTools.push("search_docs");
  if (plan.webSearch) plannedTools.push("web_search");
  if (plannedTools.length === 0) plannedTools.push("direct_synthesis");

  // STEP 2: Tool Execution (max 2 tool calls in parallel/sequence, strictly bounded)
  const gatheredSections = [];
  let usedDocs = false;
  let usedWeb = false;

  if (plan.searchDocs) {
    try {
      const settings = readSettings ? readSettings(userId) : null;
      const geminiKey = resolveApiKey ? resolveApiKey("gemini", settings) : "";
      const chunks = await ragEngine.retrieveRelevantChunks(userId, message, 4, {
        geminiApiKey: isPlaceholderKey && isPlaceholderKey(geminiKey) ? "" : geminiKey
      });

      if (chunks.length > 0) {
        usedDocs = true;
        const uniqueNames = [...new Set(chunks.map((c) => c.docName))];
        const docContext = chunks
          .map(
            (c) =>
              `[Doc: ${c.docName} | Chunk #${c.chunkIndex + 1}]\n${c.text}`
          )
          .join("\n\n");

        gatheredSections.push(
          `RETRIEVED DOCUMENT CONTEXT (cite using [Doc: <fileName>]):\n${docContext}`
        );
        agentSteps.push(
          `Searched ${uniqueNames.join(", ")} (${chunks.length} match${chunks.length === 1 ? "" : "es"})`
        );
      } else {
        agentSteps.push(
          `Checked ${activeDocs.map((d) => d.docName).join(", ")} (0 direct matches)`
        );
      }
    } catch (docErr) {
      console.warn("Agent search_docs failed:", sanitizeError ? sanitizeError(docErr.message) : docErr.message);
    }
  }

  if (plan.webSearch) {
    try {
      const webSnippet = await Promise.race([
        fetchLiveSearchContext(message),
        new Promise((resolve) => setTimeout(() => resolve(""), 4000))
      ]);
      if (webSnippet && String(webSnippet).trim()) {
        usedWeb = true;
        gatheredSections.push(
          `LIVE WEB CONTEXT (cite using [Web]):\n${String(webSnippet).trim()}`
        );
        agentSteps.push("Verified latest info via Live Web");
      }
    } catch (webErr) {
      console.warn("Agent web_search failed:", sanitizeError ? sanitizeError(webErr.message) : webErr.message);
    }
  }

  if (agentSteps.length === 0) {
    agentSteps.push("Planned direct multi-step reasoning");
  }

  // STEP 3: Final Grounded Synthesis with Citations
  const citationInstructions = [
    usedDocs ? "Cite document facts inline as [Doc: <fileName>]." : "",
    usedWeb ? "Cite live search facts inline as [Web]." : ""
  ]
    .filter(Boolean)
    .join(" ");

  const synthesizedMessage =
    gatheredSections.length > 0
      ? `${message}\n\n---\nAGENT GROUNDED EVIDENCE:\n${gatheredSections.join("\n\n")}\n---\n${citationInstructions}`
      : message;

  const aiPayload = {
    userId,
    message: synthesizedMessage || "Please analyze this request.",
    history,
    attachment,
    useGrounding: usedWeb,
    liveSearch: false, // Already grounded in Step 2; prevent duplicate search
    customInstructions,
    gemSystemPrompt,
    preferredLanguage,
    isVoiceTurn: Boolean(isVoiceTurn),
    agentMode: true
  };

  let finalResponse = null;
  let usedModel = null;
  let lastAttemptError = null;

  for (let i = 0; i < modelsToAttempt.length; i += 1) {
    const candidate = modelsToAttempt[i];
    try {
      const reply = await executeAiGeneration(candidate.model, candidate.key, aiPayload);
      if (reply && String(reply).trim()) {
        finalResponse = String(reply);
        usedModel = typeof formatOutcomeModelLabel === "function"
          ? formatOutcomeModelLabel(candidate)
          : candidate.model;
        break;
      }
    } catch (err) {
      lastAttemptError = err;
      const hasNextCandidate = i < modelsToAttempt.length - 1;
      if (!hasNextCandidate && isTransientProviderError && isTransientProviderError(err)) {
        try {
          await new Promise((r) => setTimeout(r, 350));
          const retryReply = await executeAiGeneration(candidate.model, candidate.key, aiPayload);
          if (retryReply && String(retryReply).trim()) {
            finalResponse = String(retryReply);
            usedModel = typeof formatOutcomeModelLabel === "function"
              ? formatOutcomeModelLabel(candidate)
              : candidate.model;
            break;
          }
        } catch (retryErr) {
          lastAttemptError = retryErr;
        }
      }
      console.warn(
        `Agent synthesis failed on ${candidate.model}:`,
        sanitizeError ? sanitizeError(err.message) : err.message
      );
    }
  }

  agentSteps.push("Synthesized final answer");

  return {
    reply: finalResponse,
    usedModel,
    agentSteps,
    usedDocs,
    usedWeb,
    lastError: lastAttemptError
  };
}

module.exports = {
  runMultiStepAgent
};

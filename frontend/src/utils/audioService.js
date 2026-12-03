// Audio service for natural neural TTS playback, autoplay unlock, and speechSynthesis fallback
import { fetchApi } from "./apiConfig";

// Tiny 1-sample silent WAV used to unlock HTML5 Audio during a user gesture
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

let unlockedAudioEl = null;
let sharedAudioContext = null;
let currentBufferSource = null;
let currentAudio = null;
let currentBlobUrl = null;
let activeMessageId = null;
let preferredVoiceLang = "en-IN";
let preferredSpeechRate = 1.0;
let activeCompletionResolver = null;
let activeSynthKeepAlive = null;
let activeSynthStartTimer = null;
let activeSafetyTimer = null;
let pendingRetryPlayback = null;
let activeTurnToken = 0;
const activeTtsControllers = new Set();
const listeners = new Set();

function getSharedAudioContext() {
  if (typeof window === "undefined") return null;
  const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new AudioContextCtor();
  }
  return sharedAudioContext;
}

export function setPreferredVoiceLang(lang) {
  preferredVoiceLang = lang === "ta-IN" ? "ta-IN" : "en-IN";
}

export function getPreferredVoiceLang() {
  return preferredVoiceLang;
}

export function setPreferredSpeechRate(rate) {
  const num = Number(rate);
  preferredSpeechRate = Number.isFinite(num) && num >= 0.7 && num <= 1.6 ? num : 1.0;
}

export function getPreferredSpeechRate() {
  return preferredSpeechRate;
}

/**
 * Call synchronously inside a user click/tap gesture (e.g. clicking the Voice Waveform button)
 * to unlock HTML5 Audio, Web AudioContext, and window.speechSynthesis for later async TTS.
 */
export function unlockAudioPlayback() {
  try {
    if (!unlockedAudioEl) {
      unlockedAudioEl = new Audio();
      unlockedAudioEl.playsInline = true;
      unlockedAudioEl.preload = "auto";
    }
    unlockedAudioEl.src = SILENT_WAV_DATA_URI;
    unlockedAudioEl.muted = true;
    const playPromise = unlockedAudioEl.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          try {
            unlockedAudioEl.pause();
            unlockedAudioEl.currentTime = 0;
            unlockedAudioEl.muted = false;
            unlockedAudioEl.volume = 1;
          } catch (_) {}
        })
        .catch(() => {
          try {
            unlockedAudioEl.muted = false;
            unlockedAudioEl.volume = 1;
          } catch (_) {}
        });
    } else {
      unlockedAudioEl.muted = false;
      unlockedAudioEl.volume = 1;
    }
  } catch (_) {}

  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    }
  } catch (_) {}

  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const primer = new SpeechSynthesisUtterance(" ");
      primer.volume = 0;
      primer.rate = 10;
      window.speechSynthesis.speak(primer);
    }
  } catch (_) {}
}

function clearTimers() {
  if (activeSynthKeepAlive) {
    clearInterval(activeSynthKeepAlive);
    activeSynthKeepAlive = null;
  }
  if (activeSynthStartTimer) {
    clearTimeout(activeSynthStartTimer);
    activeSynthStartTimer = null;
  }
  if (activeSafetyTimer) {
    clearTimeout(activeSafetyTimer);
    activeSafetyTimer = null;
  }
}

function resolvePendingCompletion(result = { completed: true, interrupted: false }) {
  if (activeCompletionResolver) {
    const resolve = activeCompletionResolver;
    activeCompletionResolver = null;
    try {
      resolve(result);
    } catch (_) {}
  }
}

function notifyListeners() {
  const isPlaying = isAudioSpeaking();
  listeners.forEach((fn) => {
    try {
      fn(isPlaying, activeMessageId);
    } catch (e) {
      console.warn("audioService listener error:", e);
    }
  });
}

export function subscribeAudioState(fn) {
  listeners.add(fn);
  try {
    fn(isAudioSpeaking(), activeMessageId);
  } catch (_) {}
  return () => listeners.delete(fn);
}

export function isAudioSpeaking() {
  const isWebAudioPlaying = !!currentBufferSource;
  const isAudioPlaying = !!(currentAudio && !currentAudio.paused && !currentAudio.ended);
  const isSynthSpeaking = !!(window.speechSynthesis && window.speechSynthesis.speaking);
  return isWebAudioPlaying || isAudioPlaying || isSynthSpeaking;
}

export function getActiveSpeakingId() {
  return activeMessageId;
}

export function stopAudio() {
  activeTurnToken += 1;
  activeTtsControllers.forEach((ctrl) => {
    try {
      ctrl.abort();
    } catch (_) {}
  });
  activeTtsControllers.clear();

  clearTimers();
  if (currentBufferSource) {
    try {
      currentBufferSource.onended = null;
      currentBufferSource.stop(0);
    } catch (_) {}
    try {
      currentBufferSource.disconnect();
    } catch (_) {}
    currentBufferSource = null;
  }
  if (currentAudio) {
    try {
      currentAudio.onplay = null;
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.currentTime = 0;
    } catch (_) {}
    currentAudio = null;
  }
  if (currentBlobUrl) {
    try {
      URL.revokeObjectURL(currentBlobUrl);
    } catch (_) {}
    currentBlobUrl = null;
  }
  if (window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch (_) {}
  }
  pendingRetryPlayback = null;
  activeMessageId = null;
  resolvePendingCompletion({ completed: false, interrupted: true });
  notifyListeners();
}

export async function retryBlockedAudio() {
  unlockAudioPlayback();
  if (typeof pendingRetryPlayback === "function") {
    return await pendingRetryPlayback();
  }
  if (currentAudio && currentAudio.paused && currentAudio.src) {
    currentAudio.muted = false;
    currentAudio.volume = 1.0;
    await currentAudio.play();
    notifyListeners();
    return true;
  }
  return false;
}

export function prepareTextForNaturalSpeech(text) {
  if (!text || typeof text !== "string") return "";
  return text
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

function stripMarkdownForSpeech(text) {
  return prepareTextForNaturalSpeech(text);
}

export async function playNeuralTTS(text, lang = "en-IN", messageId = null) {
  stopAudio();

  const preparedText = prepareTextForNaturalSpeech(text);
  if (!preparedText) return false;

  activeMessageId = messageId || "global";
  notifyListeners();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    const response = await fetchApi("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: preparedText, lang }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`TTS server returned status ${response.status}`);
    }

    const audioBlob = await response.blob();
    if (!audioBlob || audioBlob.size === 0) {
      throw new Error("Received empty audio response");
    }

    const blobUrl = URL.createObjectURL(audioBlob);
    currentBlobUrl = blobUrl;

    const audio = unlockedAudioEl || new Audio();
    audio.src = blobUrl;
    audio.muted = false;
    audio.volume = 1;
    audio.defaultPlaybackRate = preferredSpeechRate || 1.0;
    audio.playbackRate = preferredSpeechRate || 1.0;
    currentAudio = audio;

    audio.onplay = () => notifyListeners();
    audio.onended = () => {
      stopAudio();
    };
    audio.onerror = (e) => {
      console.warn("Audio playback error, falling back to speech synthesis:", e);
      stopAudio();
      fallbackSpeechSynthesis(text, lang, messageId, null, preferredSpeechRate || 1.0);
    };

    await audio.play();
    notifyListeners();
    return true;
  } catch (err) {
    console.warn("Natural neural TTS unavailable, using browser speech synthesis fallback:", err.message);
    fallbackSpeechSynthesis(text, lang, messageId, null, preferredSpeechRate || 1.0);
    return false;
  }
}

export function splitIntoSpokenSentences(text) {
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return [];

  const rawParts = (clean.match(/[^.!?।]+[.!?।]*/g) || [clean])
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawParts.length <= 1) {
    return rawParts.length ? rawParts : [clean];
  }

  // Merge tiny trailing/short fragments so pipelined TTS requests stay natural and smooth
  const merged = [];
  for (const part of rawParts) {
    if (merged.length > 0 && (part.length < 18 || merged[merged.length - 1].length < 22)) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`.trim();
    } else {
      merged.push(part);
    }
  }
  return merged.length > 0 ? merged : [clean];
}

/**
 * Creates a pipelined Web Audio streaming TTS session so sentences can be enqueued
 * incrementally as LLM tokens arrive. Sentence #1 fetches, decodes, and starts playing
 * immediately while subsequent sentences prefetch & decode in parallel.
 */
export function createStreamingSpeechSession(optionsOrLang = "en-IN", legacyMessageId = null) {
  stopAudio();

  const options =
    typeof optionsOrLang === "object" && optionsOrLang !== null
      ? optionsOrLang
      : { lang: optionsOrLang, messageId: legacyMessageId };

  const defaultLang = options.lang || "en-IN";
  const messageId = options.messageId || "global";
  const timeoutMs = options.timeoutMs || 8000;
  const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;
  const rawSpeed = Number(options.speed);
  const resolvedSpeed =
    Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : preferredSpeechRate || 1.0;
  // Slightly crisp 1.02x pacing for ChatGPT-style natural conversational flow
  const playbackRate = resolvedSpeed === 1.0 ? 1.02 : resolvedSpeed;

  const myTurnToken = activeTurnToken;
  activeMessageId = messageId;
  notifyListeners();
  onStateChange?.("loading", "");

  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  } catch (_) {}

  let settled = false;
  let streamEnded = false;
  let isDraining = false;
  let nextIdx = 0;
  let cursor = 0;
  const queue = [];

  let resolveCompletion;
  const completionPromise = new Promise((resolve) => {
    resolveCompletion = resolve;
  });

  const finish = (outcome) => {
    if (settled) return;
    settled = true;
    pendingRetryPlayback = null;
    clearTimers();
    if (activeCompletionResolver === finish) {
      activeCompletionResolver = null;
    }
    console.log("[TTS] ended", outcome);
    onStateChange?.("ended", "");
    resolveCompletion(outcome);
  };

  activeCompletionResolver = finish;
  const isTurnCancelled = () => settled || myTurnToken !== activeTurnToken;

  const ctx = getSharedAudioContext();
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }

  const fetchAndDecodeSentence = async (sentenceText, idx, sentenceLang) => {
    if (isTurnCancelled()) return null;

    const controller = new AbortController();
    activeTtsControllers.add(controller);
    const fetchTimeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      console.log("[TTS] fetching", { idx, lang: sentenceLang, chars: sentenceText.length });
      const response = await fetchApi("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: sentenceText, lang: sentenceLang }),
        signal: controller.signal
      });
      clearTimeout(fetchTimeout);

      if (isTurnCancelled()) return null;
      if (!response.ok) {
        throw new Error(`TTS server returned status ${response.status}`);
      }

      const contentType = (response.headers.get("content-type") || "audio/mpeg").split(";")[0].trim();
      const arrayBuffer = await response.arrayBuffer();
      if (isTurnCancelled()) return null;
      if (!arrayBuffer || arrayBuffer.byteLength === 0) {
        throw new Error("Received empty audio ArrayBuffer");
      }

      let decodedBuffer = null;
      if (ctx) {
        try {
          if (ctx.state === "suspended") {
            await ctx.resume();
          }
          if (isTurnCancelled()) return null;
          decodedBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
          if (isTurnCancelled()) return null;
          console.log("[TTS] decoded bytes", {
            idx,
            contentType,
            byteLength: arrayBuffer.byteLength,
            duration: decodedBuffer.duration,
            sampleRate: decodedBuffer.sampleRate
          });
        } catch (decodeErr) {
          console.warn("[TTS] decodeAudioData failed for sentence", idx, decodeErr?.message);
        }
      }

      return { arrayBuffer, decodedBuffer, contentType, text: sentenceText, lang: sentenceLang };
    } finally {
      clearTimeout(fetchTimeout);
      activeTtsControllers.delete(controller);
    }
  };

  const playSingleHtmlAudio = (arrayBuffer, sentenceDurationFallbackMs, mimeType = "audio/mpeg") => {
    return new Promise((resolveHtml, rejectHtml) => {
      if (isTurnCancelled()) {
        return resolveHtml({ interrupted: true });
      }
      const audioBlob = new Blob([arrayBuffer], { type: mimeType || "audio/mpeg" });
      const blobUrl = URL.createObjectURL(audioBlob);
      currentBlobUrl = blobUrl;

      const audio = unlockedAudioEl || new Audio();
      audio.src = blobUrl;
      audio.muted = false;
      audio.volume = 1.0;
      audio.defaultPlaybackRate = playbackRate;
      audio.playbackRate = playbackRate;
      currentAudio = audio;

      const guard = setTimeout(() => {
        resolveHtml({ completed: true });
      }, sentenceDurationFallbackMs);

      audio.onplay = () => {
        onStateChange?.("playing", "HTML5 Audio");
        notifyListeners();
      };
      audio.onended = () => {
        clearTimeout(guard);
        if (currentBlobUrl === blobUrl) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch (_) {}
          currentBlobUrl = null;
        }
        resolveHtml({ completed: true });
      };
      audio.onerror = () => {
        clearTimeout(guard);
        rejectHtml(new Error("HTML5 Audio element error"));
      };

      audio
        .play()
        .then(() => {
          onStateChange?.("playing", "HTML5 Audio");
          notifyListeners();
        })
        .catch((playErr) => {
          clearTimeout(guard);
          if (playErr?.name === "NotAllowedError") {
            console.warn("HTML5 Audio blocked by autoplay policy — awaiting tap to unmute.");
            onStateChange?.("blocked", "Autoplay blocked — tap to unmute");
            pendingRetryPlayback = async () => {
              audio.muted = false;
              audio.volume = 1.0;
              audio.defaultPlaybackRate = playbackRate;
              audio.playbackRate = playbackRate;
              await audio.play();
              onStateChange?.("playing", "HTML5 Audio");
              notifyListeners();
              return true;
            };
          } else {
            rejectHtml(playErr);
          }
        });
    });
  };

  const playDecodedSentenceBuffer = (decodedBuffer, idx) => {
    return new Promise((resolvePlay) => {
      if (isTurnCancelled()) {
        return resolvePlay({ interrupted: true });
      }

      const startSource = async () => {
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        if (isTurnCancelled()) {
          return resolvePlay({ interrupted: true });
        }

        const source = ctx.createBufferSource();
        source.buffer = decodedBuffer;
        source.playbackRate.value = playbackRate;

        // Smooth fade-in and fade-out envelope prevents clicks/pops between pipelined sentences
        const gainNode = ctx.createGain();
        const nowTime = ctx.currentTime;
        const playDurationSec = Math.max(0.05, decodedBuffer.duration / playbackRate);
        const fadeInSec = Math.min(0.015, playDurationSec * 0.2);
        const fadeOutSec = Math.min(0.02, playDurationSec * 0.25);
        const fadeOutStart = Math.max(nowTime + fadeInSec, nowTime + playDurationSec - fadeOutSec);

        gainNode.gain.setValueAtTime(0.001, nowTime);
        gainNode.gain.linearRampToValueAtTime(1.0, nowTime + fadeInSec);
        gainNode.gain.setValueAtTime(1.0, fadeOutStart);
        gainNode.gain.linearRampToValueAtTime(0.001, nowTime + playDurationSec);

        source.connect(gainNode);
        gainNode.connect(ctx.destination);
        currentBufferSource = source;

        const safetyMs = Math.max(
          5000,
          Math.round((decodedBuffer.duration / playbackRate) * 1000) + 3000
        );
        clearTimers();
        activeSafetyTimer = setTimeout(() => {
          if (currentBufferSource === source) {
            currentBufferSource = null;
          }
          resolvePlay({ completed: true });
        }, safetyMs);

        source.onended = () => {
          clearTimers();
          if (currentBufferSource === source) {
            currentBufferSource = null;
          }
          resolvePlay({ completed: true });
        };

        if (ctx.state !== "running") {
          await ctx.resume().catch(() => {});
        }

        if (ctx.state !== "running") {
          console.warn("Web AudioContext suspended — awaiting tap to unmute.");
          onStateChange?.("blocked", "AudioContext suspended — tap to unmute");
          pendingRetryPlayback = async () => {
            await ctx.resume();
            console.log("[TTS] playing buffer", { idx, playbackRate, contextState: ctx.state });
            source.start(0);
            onStateChange?.("playing", "Web Audio MP3");
            notifyListeners();
            return true;
          };
          return;
        }

        console.log("[TTS] playing buffer", { idx, playbackRate, contextState: ctx.state });
        source.start(0);
        onStateChange?.("playing", "Web Audio MP3");
        notifyListeners();
      };

      startSource().catch(() => resolvePlay({ completed: true }));
    });
  };

  const playSentenceFallbackSynth = (sentenceText, sentenceLang, reason = "") => {
    return new Promise((resolveSynth) => {
      if (isTurnCancelled()) return resolveSynth({ interrupted: true });
      onStateChange?.("fallback", reason);
      fallbackSpeechSynthesis(
        sentenceText,
        sentenceLang,
        messageId,
        () => resolveSynth({ completed: true, fallback: true }),
        playbackRate
      );
    });
  };

  const drainQueue = async () => {
    if (isDraining || isTurnCancelled()) return;
    isDraining = true;

    try {
      while (!isTurnCancelled() && cursor < queue.length) {
        const item = queue[cursor];
        cursor += 1;

        const synthesized = await item.promise;
        if (isTurnCancelled()) break;

        if (synthesized && !synthesized.error) {
          if (ctx && synthesized.decodedBuffer) {
            await playDecodedSentenceBuffer(synthesized.decodedBuffer, item.idx);
          } else if (synthesized.arrayBuffer) {
            const estMs = Math.max(6000, item.text.length * 95 + 3000);
            try {
              await playSingleHtmlAudio(synthesized.arrayBuffer, estMs, synthesized.contentType);
            } catch (htmlErr) {
              await playSentenceFallbackSynth(item.text, item.lang, htmlErr?.message || "HTML5 fallback");
            }
          }
        } else {
          const reason = synthesized?.error?.message || "TTS fetch failed";
          console.warn("Sentence TTS fallback to browser speechSynthesis:", reason);
          await playSentenceFallbackSynth(item.text, item.lang, reason);
        }
      }
    } finally {
      isDraining = false;
    }

    if (!isTurnCancelled() && streamEnded && cursor >= queue.length) {
      finish({ completed: true, interrupted: false });
      if (myTurnToken === activeTurnToken) {
        clearTimers();
        currentBufferSource = null;
        currentAudio = null;
        activeMessageId = null;
        notifyListeners();
      }
    } else if (!isTurnCancelled() && cursor < queue.length) {
      drainQueue();
    }
  };

  const enqueueSentence = (sentenceText, langOverride = null) => {
    if (isTurnCancelled()) return;
    const clean = stripMarkdownForSpeech(sentenceText);
    if (!clean) return;

    const idx = nextIdx++;
    const sentenceLang =
      langOverride || (/[\u0B80-\u0BFF]/.test(clean) ? "ta-IN" : defaultLang);

    const promise = fetchAndDecodeSentence(clean, idx, sentenceLang).catch((err) => ({
      error: err,
      text: clean,
      lang: sentenceLang
    }));

    queue.push({ idx, text: clean, lang: sentenceLang, promise });
    drainQueue();
  };

  const finishStream = () => {
    streamEnded = true;
    if (!isTurnCancelled() && !isDraining && cursor >= queue.length) {
      finish({ completed: true, interrupted: false });
      if (myTurnToken === activeTurnToken) {
        clearTimers();
        currentBufferSource = null;
        currentAudio = null;
        activeMessageId = null;
        notifyListeners();
      }
    } else {
      drainQueue();
    }
    return completionPromise;
  };

  return {
    enqueueSentence,
    finishStream,
    abortStream: () => stopAudio()
  };
}

/**
 * Plays neural TTS using sentence-level pipelined fetching/decoding and Web Audio API
 * AudioBufferSourceNode playback so sentence #1 starts immediately while #2 and #3 prefetch.
 * Cancels all in-flight fetches immediately via stopAudio() on interruption.
 */
export async function playNeuralTTSUntilEnd(
  text,
  optionsOrLang = "en-IN",
  legacyMessageId = null
) {
  if (!text || !text.trim()) {
    stopAudio();
    return { completed: true, interrupted: false };
  }

  const sentences = splitIntoSpokenSentences(text);
  if (sentences.length === 0) {
    stopAudio();
    return { completed: true, interrupted: false };
  }

  const session = createStreamingSpeechSession(optionsOrLang, legacyMessageId);
  for (const sentence of sentences) {
    session.enqueueSentence(sentence);
  }
  return await session.finishStream();
}

function fallbackSpeechSynthesis(
  text,
  lang = "en-IN",
  messageId = null,
  onDone = null,
  rateOverride = null
) {
  if (!window.speechSynthesis) {
    onDone?.();
    return;
  }

  const cleanText = stripMarkdownForSpeech(text);
  if (!cleanText) {
    onDone?.();
    return;
  }

  const rate =
    Number.isFinite(Number(rateOverride)) && Number(rateOverride) > 0
      ? Number(rateOverride)
      : preferredSpeechRate || 1.0;

  const spokenText = cleanText.length > 1500 ? `${cleanText.slice(0, 1500)}...` : cleanText;
  const wordCount = spokenText.split(/\s+/).filter(Boolean).length;
  const safetyMs = Math.max(
    10000,
    Math.min(75000, Math.round((wordCount * 700) / rate) + 4000)
  );

  let doneCalled = false;
  const completeOnce = () => {
    if (doneCalled) return;
    doneCalled = true;
    clearTimers();
    if (onDone) {
      onDone();
    } else {
      stopAudio();
    }
  };

  try {
    window.speechSynthesis.cancel();
  } catch (_) {}

  const utterance = new SpeechSynthesisUtterance(spokenText);
  const hasTamil = /[\u0B80-\u0BFF]/.test(spokenText);
  const targetLang = hasTamil || (lang && lang.startsWith("ta")) ? "ta-IN" : "en-IN";
  utterance.lang = targetLang;
  utterance.volume = 1;
  utterance.rate = rate;

  try {
    const voices = window.speechSynthesis.getVoices() || [];
    const matchedVoice =
      voices.find((v) => v.lang?.toLowerCase() === targetLang.toLowerCase()) ||
      voices.find((v) => v.lang?.toLowerCase().startsWith(targetLang.split("-")[0].toLowerCase())) ||
      voices.find((v) => v.default) ||
      voices[0];
    if (matchedVoice) {
      utterance.voice = matchedVoice;
    }
  } catch (_) {}

  activeMessageId = messageId || "global";
  utterance.onstart = () => notifyListeners();
  utterance.onend = () => completeOnce();
  utterance.onerror = () => completeOnce();

  activeSynthKeepAlive = setInterval(() => {
    try {
      if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    } catch (_) {}
  }, 10000);

  activeSafetyTimer = setTimeout(() => {
    completeOnce();
  }, safetyMs);

  // Brief 60ms delay after cancel() prevents Chrome from cancelling the newly queued utterance
  activeSynthStartTimer = setTimeout(() => {
    try {
      window.speechSynthesis.speak(utterance);
      notifyListeners();
    } catch (_) {
      completeOnce();
    }
  }, 60);
}

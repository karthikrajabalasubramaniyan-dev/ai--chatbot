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

function stripMarkdownForSpeech(text) {
  if (!text || typeof text !== "string") return "";
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~#>|\\-]/g, " ")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function playNeuralTTS(text, lang = "en-IN", messageId = null) {
  stopAudio();

  if (!text || !text.trim()) return false;

  activeMessageId = messageId || "global";
  notifyListeners();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    const response = await fetchApi("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, lang }),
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

/**
 * Plays neural TTS (/api/tts MP3 ArrayBuffer) primarily via unlocked Web Audio API
 * AudioBufferSourceNode (immune to Android Chrome async <audio> autoplay blocks),
 * with automatic HTML5 <audio> and window.speechSynthesis fallbacks.
 */
export async function playNeuralTTSUntilEnd(
  text,
  optionsOrLang = "en-IN",
  legacyMessageId = null
) {
  stopAudio();

  if (!text || !text.trim()) {
    return { completed: true, interrupted: false };
  }

  const options =
    typeof optionsOrLang === "object" && optionsOrLang !== null
      ? optionsOrLang
      : { lang: optionsOrLang, messageId: legacyMessageId };

  const lang = options.lang || "en-IN";
  const messageId = options.messageId || "global";
  const timeoutMs = options.timeoutMs || 8000;
  const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;
  const playbackRate =
    Number.isFinite(Number(options.speed)) && Number(options.speed) > 0
      ? Number(options.speed)
      : preferredSpeechRate || 1.0;

  activeMessageId = messageId;
  notifyListeners();
  onStateChange?.("loading", "");

  // Clear any stuck browser speechSynthesis queue before starting playback
  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  } catch (_) {}

  return new Promise((resolve) => {
    let settled = false;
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
      resolve(outcome);
    };

    activeCompletionResolver = finish;

    const cleanWordCount = stripMarkdownForSpeech(text).split(/\s+/).filter(Boolean).length;
    const maxAudioDurationMs = Math.max(
      15000,
      Math.min(95000, Math.round((cleanWordCount * 750) / playbackRate) + 6000)
    );

    const startSpeechFallback = (reason = "") => {
      if (settled) return;
      clearTimers();
      onStateChange?.("fallback", reason);
      fallbackSpeechSynthesis(
        text,
        lang,
        messageId,
        () => {
          finish({ completed: true, interrupted: false, fallback: true });
          stopAudio();
        },
        playbackRate
      );
    };

    const playViaHtmlAudio = async (arrayBuffer) => {
      const audioBlob = new Blob([arrayBuffer], { type: "audio/mpeg" });
      const blobUrl = URL.createObjectURL(audioBlob);
      currentBlobUrl = blobUrl;

      const audio = unlockedAudioEl || new Audio();
      audio.src = blobUrl;
      audio.muted = false;
      audio.volume = 1.0;
      audio.defaultPlaybackRate = playbackRate;
      audio.playbackRate = playbackRate;
      currentAudio = audio;

      activeSafetyTimer = setTimeout(() => {
        if (!settled) {
          finish({ completed: true, interrupted: false });
          stopAudio();
        }
      }, maxAudioDurationMs);

      audio.onplay = () => {
        onStateChange?.("playing", "HTML5 Audio");
        notifyListeners();
      };
      audio.onended = () => {
        finish({ completed: true, interrupted: false });
        stopAudio();
      };
      audio.onerror = () => {
        if (settled) return;
        if (currentAudio) {
          currentAudio.onended = null;
          currentAudio.onerror = null;
          currentAudio = null;
        }
        startSpeechFallback("HTML5 Audio element error");
      };

      try {
        await audio.play();
        onStateChange?.("playing", "HTML5 Audio");
        notifyListeners();
      } catch (playErr) {
        if (settled) return;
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
          return;
        }
        throw playErr;
      }
    };

    (async () => {
      try {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), timeoutMs);

        console.log("[TTS] fetching", { lang, chars: text.length });
        const response = await fetchApi("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, lang }),
          signal: controller.signal
        });
        clearTimeout(fetchTimeout);

        if (settled) return;

        if (!response.ok) {
          throw new Error(`TTS server returned status ${response.status}`);
        }

        const arrayBuffer = await response.arrayBuffer();
        if (settled) return;

        if (!arrayBuffer || arrayBuffer.byteLength === 0) {
          throw new Error("Received empty audio ArrayBuffer");
        }

        const ctx = getSharedAudioContext();
        if (ctx) {
          try {
            if (ctx.state === "suspended") {
              await ctx.resume();
            }
            if (settled) return;

            // Decode on a sliced copy so original ArrayBuffer stays intact for fallback if decode throws
            const decodedBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
            if (settled) return;
            console.log("[TTS] decoded bytes", {
              byteLength: arrayBuffer.byteLength,
              duration: decodedBuffer.duration,
              sampleRate: decodedBuffer.sampleRate
            });

            if (ctx.state === "suspended") {
              await ctx.resume();
            }
            if (settled) return;

            const source = ctx.createBufferSource();
            source.buffer = decodedBuffer;
            source.playbackRate.value = playbackRate;
            source.connect(ctx.destination);
            currentBufferSource = source;

            const webAudioSafetyMs = Math.max(
              10000,
              Math.round((decodedBuffer.duration / playbackRate) * 1000) + 4000
            );
            activeSafetyTimer = setTimeout(() => {
              if (!settled) {
                finish({ completed: true, interrupted: false });
                stopAudio();
              }
            }, webAudioSafetyMs);

            source.onended = () => {
              if (currentBufferSource === source) {
                currentBufferSource = null;
              }
              finish({ completed: true, interrupted: false });
              stopAudio();
            };

            if (ctx.state !== "running") {
              await ctx.resume().catch(() => {});
            }

            if (ctx.state !== "running") {
              console.warn("Web AudioContext suspended — awaiting tap to unmute.");
              onStateChange?.("blocked", "AudioContext suspended — tap to unmute");
              pendingRetryPlayback = async () => {
                await ctx.resume();
                console.log("[TTS] playing buffer", { playbackRate, contextState: ctx.state });
                source.start(0);
                onStateChange?.("playing", "Web Audio MP3");
                notifyListeners();
                return true;
              };
              return;
            }

            console.log("[TTS] playing buffer", { playbackRate, contextState: ctx.state });
            source.start(0);
            onStateChange?.("playing", "Web Audio MP3");
            notifyListeners();
            return;
          } catch (webAudioErr) {
            if (settled) return;
            console.warn(
              "Web Audio playback unavailable, falling back to HTML5 Audio:",
              webAudioErr?.message || webAudioErr
            );
          }
        }

        await playViaHtmlAudio(arrayBuffer);
      } catch (err) {
        if (settled) return;
        const reason = err?.message || err?.name || "TTS request failed";
        console.warn("Neural TTS fallback to browser speechSynthesis:", reason);
        startSpeechFallback(reason);
      }
    })();
  });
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

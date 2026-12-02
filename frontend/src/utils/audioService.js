// Audio service for natural neural TTS playback, autoplay unlock, and speechSynthesis fallback
import { fetchApi } from "./apiConfig";

// Tiny 1-sample silent WAV used to unlock HTML5 Audio during a user gesture
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

let unlockedAudioEl = null;
let unlockedAudioCtx = null;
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
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (AudioContextCtor) {
      if (!unlockedAudioCtx) {
        unlockedAudioCtx = new AudioContextCtor();
      }
      if (unlockedAudioCtx.state === "suspended") {
        unlockedAudioCtx.resume().catch(() => {});
      }
      const buffer = unlockedAudioCtx.createBuffer(1, 1, 22050);
      const source = unlockedAudioCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(unlockedAudioCtx.destination);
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
  const isAudioPlaying = !!(currentAudio && !currentAudio.paused && !currentAudio.ended);
  const isSynthSpeaking = !!(window.speechSynthesis && window.speechSynthesis.speaking);
  return isAudioPlaying || isSynthSpeaking;
}

export function getActiveSpeakingId() {
  return activeMessageId;
}

export function stopAudio() {
  clearTimers();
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
 * Plays neural TTS (/api/tts with 5s timeout) and resolves only when playback finishes
 * (or when interrupted via stopAudio). Automatically falls back to window.speechSynthesis
 * with volume=1, rate=preferredSpeechRate, and a safety max-duration timer so the voice loop never freezes.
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
  onStateChange?.("loading");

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
      onStateChange?.("ended");
      resolve(outcome);
    };

    activeCompletionResolver = finish;

    const cleanWordCount = stripMarkdownForSpeech(text).split(/\s+/).filter(Boolean).length;
    const maxAudioDurationMs = Math.max(
      15000,
      Math.min(95000, Math.round((cleanWordCount * 750) / playbackRate) + 6000)
    );

    (async () => {
      try {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), timeoutMs);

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

        const audioBlob = await response.blob();
        if (settled) return;

        if (!audioBlob || audioBlob.size === 0) {
          throw new Error("Received empty audio response");
        }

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
          onStateChange?.("playing");
          notifyListeners();
        };
        audio.onended = () => {
          finish({ completed: true, interrupted: false });
          stopAudio();
        };
        audio.onerror = () => {
          if (settled) return;
          clearTimers();
          if (currentAudio) {
            currentAudio.onended = null;
            currentAudio.onerror = null;
            currentAudio = null;
          }
          onStateChange?.("playing");
          fallbackSpeechSynthesis(
            text,
            lang,
            messageId,
            () => {
              finish({ completed: true, interrupted: false });
              stopAudio();
            },
            playbackRate
          );
        };

        try {
          await audio.play();
          onStateChange?.("playing");
          notifyListeners();
        } catch (playErr) {
          if (settled) return;
          if (playErr?.name === "NotAllowedError") {
            console.warn("Audio play blocked by autoplay policy — awaiting tap to unmute.");
            onStateChange?.("blocked");
            pendingRetryPlayback = async () => {
              audio.muted = false;
              audio.volume = 1.0;
              audio.defaultPlaybackRate = playbackRate;
              audio.playbackRate = playbackRate;
              await audio.play();
              onStateChange?.("playing");
              notifyListeners();
              return true;
            };
            return;
          }
          throw playErr;
        }
      } catch (err) {
        if (settled) return;
        clearTimers();
        console.warn("Neural TTS fallback to browser speechSynthesis:", err?.name, err?.message);
        onStateChange?.("playing");
        fallbackSpeechSynthesis(
          text,
          lang,
          messageId,
          () => {
            finish({ completed: true, interrupted: false });
            stopAudio();
          },
          playbackRate
        );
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

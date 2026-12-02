// Audio service for natural neural TTS playback, autoplay unlock, and speechSynthesis fallback
const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";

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
let activeSafetyTimer = null;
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
          } catch (_) {}
        })
        .catch(() => {
          try {
            unlockedAudioEl.muted = false;
          } catch (_) {}
        });
    } else {
      unlockedAudioEl.muted = false;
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
  activeMessageId = null;
  resolvePendingCompletion({ completed: false, interrupted: true });
  notifyListeners();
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

    const response = await fetch(`${API_BASE}/api/tts`, {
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
    audio.defaultPlaybackRate = preferredSpeechRate;
    audio.playbackRate = preferredSpeechRate;
    currentAudio = audio;

    audio.onplay = () => notifyListeners();
    audio.onended = () => {
      stopAudio();
    };
    audio.onerror = (e) => {
      console.warn("Audio playback error, falling back to speech synthesis:", e);
      stopAudio();
      fallbackSpeechSynthesis(text, lang, messageId);
    };

    await audio.play();
    notifyListeners();
    return true;
  } catch (err) {
    console.warn("Natural neural TTS unavailable, using browser speech synthesis fallback:", err.message);
    fallbackSpeechSynthesis(text, lang, messageId);
    return false;
  }
}

/**
 * Plays neural TTS (/api/tts with 5s timeout) and resolves only when playback finishes
 * (or when interrupted via stopAudio). Automatically falls back to window.speechSynthesis
 * with a safety max-duration timer so the voice loop never freezes.
 *
 * Accepts either playNeuralTTSUntilEnd(text, { lang, messageId, timeoutMs })
 * or playNeuralTTSUntilEnd(text, langString, messageId).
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
  const timeoutMs = options.timeoutMs || 5000;
  const playbackRate =
    Number.isFinite(Number(options.speed)) && Number(options.speed) > 0
      ? Number(options.speed)
      : preferredSpeechRate;

  activeMessageId = messageId;
  notifyListeners();

  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (activeCompletionResolver === finish) {
        activeCompletionResolver = null;
      }
      resolve(outcome);
    };

    activeCompletionResolver = finish;

    // Overall safety ceiling based on text length and playback speed so playback can never hang
    const cleanWordCount = stripMarkdownForSpeech(text).split(/\s+/).filter(Boolean).length;
    const maxAudioDurationMs = Math.max(
      15000,
      Math.min(95000, Math.round((cleanWordCount * 750) / playbackRate) + 6000)
    );

    (async () => {
      try {
        const controller = new AbortController();
        const fetchTimeout = setTimeout(() => controller.abort(), timeoutMs);

        const response = await fetch(`${API_BASE}/api/tts`, {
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
        audio.defaultPlaybackRate = playbackRate;
        audio.playbackRate = playbackRate;
        currentAudio = audio;

        activeSafetyTimer = setTimeout(() => {
          if (!settled) {
            finish({ completed: true, interrupted: false });
            stopAudio();
          }
        }, maxAudioDurationMs);

        audio.onplay = () => notifyListeners();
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
          fallbackSpeechSynthesis(text, lang, messageId, () => {
            finish({ completed: true, interrupted: false });
            stopAudio();
          });
        };

        await audio.play();
        notifyListeners();
      } catch (err) {
        if (settled) return;
        clearTimers();
        console.warn("Neural TTS fallback to browser speechSynthesis:", err?.name, err?.message);
        fallbackSpeechSynthesis(text, lang, messageId, () => {
          finish({ completed: true, interrupted: false });
          stopAudio();
        });
      }
    })();
  });
}

function fallbackSpeechSynthesis(text, lang = "en-IN", messageId = null, onDone = null) {
  if (!window.speechSynthesis) {
    onDone?.();
    return;
  }

  const cleanText = stripMarkdownForSpeech(text);
  if (!cleanText) {
    onDone?.();
    return;
  }

  // Keep utterances concise if extraordinarily long and add safety max-duration timer
  const spokenText = cleanText.length > 1500 ? `${cleanText.slice(0, 1500)}...` : cleanText;
  const wordCount = spokenText.split(/\s+/).filter(Boolean).length;
  const safetyMs = Math.max(10000, Math.min(75000, wordCount * 700 + 4000));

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
  utterance.rate = preferredSpeechRate;

  // Pick matching voice if browser voices are loaded, else leave default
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

  // Chrome speechSynthesis watchdog (prevents Chrome pause bug on >15s speech)
  activeSynthKeepAlive = setInterval(() => {
    try {
      if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    } catch (_) {}
  }, 10000);

  // Safety max-duration timer so the voice loop NEVER freezes if browser drops onend
  activeSafetyTimer = setTimeout(() => {
    completeOnce();
  }, safetyMs);

  try {
    window.speechSynthesis.speak(utterance);
    notifyListeners();
  } catch (_) {
    completeOnce();
  }
}

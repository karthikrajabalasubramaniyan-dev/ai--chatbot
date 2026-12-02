import React, { useState, useEffect, useRef, useCallback } from "react";
import { Mic, MicOff, X, Globe, Sparkles } from "lucide-react";
import { playNeuralTTSUntilEnd, stopAudio } from "../utils/audioService";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";

const SILENCE_DURATION_MS = 1600;
const SPEECH_RMS_THRESHOLD = 0.015;
const BARGE_IN_RMS_THRESHOLD = 0.048;
const BARGE_IN_GRACE_MS = 450;
const BARGE_IN_CONSECUTIVE_FRAMES = 3;
const MAX_RECORDING_MS = 30000;

function formatModelBadge(model) {
  switch (model) {
    case "groq":
      return "Groq 70B";
    case "groq-oss":
      return "Groq GPT-OSS 20B";
    case "gemini":
      return "Gemini 2.5";
    case "openai":
      return "OpenAI";
    case "claude":
      return "Claude";
    default:
      return "Groq 70B";
  }
}

function formatLanguageBadge(lang) {
  if (lang === "english") return "English";
  if (lang === "tamil") return "Tamil";
  return "Auto / Tanglish / Tamil";
}

export default function VexaVoiceAgent({
  isOpen,
  onClose,
  userId,
  conversation,
  selectedModel = "groq",
  customInstructions,
  gemSystemPrompt = "",
  preferredLanguage = "auto",
  voiceSettings = { voice: "ta-IN" },
  onAppendVoiceTurn
}) {
  // States: "listening" | "transcribing" | "thinking" | "speaking" | "muted" | "error"
  const [agentState, setAgentState] = useState("listening");
  const [isMuted, setIsMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [userCaption, setUserCaption] = useState("");
  const [aiCaption, setAiCaption] = useState("");
  const [errorText, setErrorText] = useState("");

  // Refs for clean async lifecycle without stale closures
  const isActiveRef = useRef(false);
  const isMutedRef = useRef(false);
  const agentStateRef = useRef("listening");
  const mediaStreamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const rafIdRef = useRef(null);
  const bargeInRafRef = useRef(null);
  const discardRecordingRef = useRef(false);
  const speechDetectedRef = useRef(false);
  const lastSpeechAtRef = useRef(0);
  const recordStartedAtRef = useRef(0);
  const sessionTurnHistoryRef = useRef([]);
  const activeSessionIdRef = useRef(null);

  const updateState = (next) => {
    agentStateRef.current = next;
    setAgentState(next);
  };

  // Sync conversation history when modal opens
  useEffect(() => {
    if (isOpen) {
      activeSessionIdRef.current = conversation?.id || null;
      sessionTurnHistoryRef.current = (conversation?.messages || []).map((m) => ({
        role: m.role,
        content: m.content
      }));
    }
  }, [isOpen, conversation?.id]);

  const stopVadAndRecorder = useCallback((discard = true) => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (bargeInRafRef.current) {
      cancelAnimationFrame(bargeInRafRef.current);
      bargeInRafRef.current = null;
    }
    discardRecordingRef.current = discard;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch (_) { }
    }
    mediaRecorderRef.current = null;
    setAudioLevel(0);
  }, []);

  const teardownAllAudioResources = useCallback(() => {
    isActiveRef.current = false;
    stopVadAndRecorder(true);
    stopAudio();

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) { }
      });
      mediaStreamRef.current = null;
    }

    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch (_) { }
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
  }, [stopVadAndRecorder]);

  const ensureMicAndAnalyser = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      throw new Error("Microphone recording is not supported in this browser.");
    }

    if (!mediaStreamRef.current) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      mediaStreamRef.current = stream;
    }

    if (!audioCtxRef.current) {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContextCtor();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const source = ctx.createMediaStreamSource(mediaStreamRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
    } else if (audioCtxRef.current.state === "suspended") {
      await audioCtxRef.current.resume();
    }
  }, []);

  const processRecordedTurn = useCallback(
    async (audioBlob) => {
      if (!isActiveRef.current || isMutedRef.current) return;

      if (!audioBlob || audioBlob.size < 1200) {
        startListeningCycle();
        return;
      }

      updateState("transcribing");
      setErrorText("");

      try {
        const formData = new FormData();
        formData.append("file", audioBlob, "voice-turn.webm");
        if (preferredLanguage === "tamil") {
          formData.append("language", "ta-IN");
        } else if (preferredLanguage === "english") {
          formData.append("language", "en-US");
        }
        if (userId) {
          formData.append("userId", userId);
        }

        const sttRes = await fetch(`${API_BASE}/api/transcribe`, {
          method: "POST",
          headers: userId ? { "X-User-Id": userId } : undefined,
          body: formData
        });

        if (!isActiveRef.current) return;

        if (!sttRes.ok) {
          throw new Error(`Transcription failed (HTTP ${sttRes.status})`);
        }

        const sttData = await sttRes.json();
        const transcript = (sttData?.text || "").trim();

        if (!transcript) {
          // Empty audio / noise -> return smoothly to listening
          if (isActiveRef.current && !isMutedRef.current) {
            startListeningCycle();
          }
          return;
        }

        setUserCaption(transcript);
        setAiCaption("");
        updateState("thinking");

        // Route inference (Groq 70B / GPT-OSS via /api/groq-chat, or /api/v1/chat for others)
        const isGroq =
          selectedModel === "groq" ||
          selectedModel === "groq-oss" ||
          selectedModel === "hf";
        const endpoint = isGroq
          ? `${API_BASE}/api/groq-chat`
          : `${API_BASE}/api/v1/chat`;

        const groqModelParam =
          selectedModel === "groq-oss"
            ? "openai/gpt-oss-20b"
            : "llama-3.3-70b-versatile";

        const recentHistory = sessionTurnHistoryRef.current.slice(-16);

        const chatRes = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(userId ? { "X-User-Id": userId } : {})
          },
          body: JSON.stringify({
            userId,
            message: transcript,
            history: recentHistory,
            messages: recentHistory,
            session_id: activeSessionIdRef.current || "",
            model: isGroq ? groqModelParam : selectedModel,
            liveWeb: true,
            isVoiceTurn: true,
            customInstructions,
            gemSystemPrompt,
            preferredLanguage
          })
        });

        if (!isActiveRef.current) return;

        const chatData = await chatRes.json().catch(() => ({}));
        if (!chatRes.ok || !chatData?.response) {
          throw new Error(chatData?.error || "Failed to generate voice response.");
        }

        const replyText = chatData.response;
        setAiCaption(replyText);

        // Append both turns to active chat thread
        const savedConvId = onAppendVoiceTurn?.(
          transcript,
          replyText,
          {
            model: chatData.model || selectedModel,
            liveWeb: Boolean(chatData.liveWeb),
            source: chatData.source || "voice-agent"
          },
          activeSessionIdRef.current
        );
        if (savedConvId) {
          activeSessionIdRef.current = savedConvId;
        }

        sessionTurnHistoryRef.current = [
          ...sessionTurnHistoryRef.current,
          { role: "user", content: transcript },
          { role: "assistant", content: replyText }
        ];

        if (!isActiveRef.current) return;

        // Speak response via neural TTS (Pallavi Tamil / Tanglish or English, with 5s timeout & speechSynthesis fallback)
        updateState("speaking");
        const hasTamil = /[\u0B80-\u0BFF]/.test(replyText);
        const ttsLang =
          hasTamil || preferredLanguage === "tamil"
            ? "ta-IN"
            : voiceSettings?.voice || "ta-IN";

        // Hands-Free Voice Barge-In monitor while VEXA is speaking
        const bargeInEnabled = voiceSettings?.bargeIn !== false;
        if (bargeInEnabled && analyserRef.current) {
          const analyser = analyserRef.current;
          const bufferLen = analyser.fftSize;
          const dataArray = new Uint8Array(bufferLen);
          const speakingStartedAt = performance.now();
          let consecutiveHotFrames = 0;

          const monitorBargeIn = () => {
            if (
              !isActiveRef.current ||
              isMutedRef.current ||
              agentStateRef.current !== "speaking"
            ) {
              return;
            }

            if (performance.now() - speakingStartedAt > BARGE_IN_GRACE_MS) {
              analyser.getByteTimeDomainData(dataArray);
              let sumSq = 0;
              for (let i = 0; i < bufferLen; i++) {
                const norm = (dataArray[i] - 128) / 128;
                sumSq += norm * norm;
              }
              const rms = Math.sqrt(sumSq / bufferLen);
              if (rms > BARGE_IN_RMS_THRESHOLD) {
                consecutiveHotFrames += 1;
              } else {
                consecutiveHotFrames = 0;
              }

              if (consecutiveHotFrames >= BARGE_IN_CONSECUTIVE_FRAMES) {
                bargeInRafRef.current = null;
                stopAudio();
                startListeningCycle();
                return;
              }
            }

            bargeInRafRef.current = requestAnimationFrame(monitorBargeIn);
          };

          bargeInRafRef.current = requestAnimationFrame(monitorBargeIn);
        }

        const playbackResult = await playNeuralTTSUntilEnd(replyText, {
          lang: ttsLang,
          messageId: `voice-${Date.now()}`,
          timeoutMs: 5000,
          speed: Number(voiceSettings?.speed) || 1.0
        });

        if (bargeInRafRef.current) {
          cancelAnimationFrame(bargeInRafRef.current);
          bargeInRafRef.current = null;
        }

        // Once TTS finishes naturally, loop back to Listening for hands-free conversation
        if (
          isActiveRef.current &&
          !isMutedRef.current &&
          playbackResult?.completed &&
          !playbackResult?.interrupted
        ) {
          startListeningCycle();
        }
      } catch (err) {
        if (!isActiveRef.current) return;
        console.error("Live Voice Agent turn error:", err);
        setErrorText(err.message || "Voice turn error. Listening again...");
        updateState("error");
        setTimeout(() => {
          if (isActiveRef.current && !isMutedRef.current) {
            setErrorText("");
            startListeningCycle();
          }
        }, 2000);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      userId,
      selectedModel,
      customInstructions,
      gemSystemPrompt,
      preferredLanguage,
      voiceSettings,
      onAppendVoiceTurn
    ]
  );

  const startListeningCycle = useCallback(async () => {
    if (!isActiveRef.current || isMutedRef.current) return;

    stopVadAndRecorder(true);
    updateState("listening");
    setErrorText("");

    try {
      await ensureMicAndAnalyser();
      if (!isActiveRef.current || isMutedRef.current) return;

      const stream = mediaStreamRef.current;
      const mimeOptions = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
      const supportedMime = mimeOptions.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = supportedMime
        ? new MediaRecorder(stream, { mimeType: supportedMime })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      discardRecordingRef.current = false;
      speechDetectedRef.current = false;
      recordStartedAtRef.current = performance.now();
      lastSpeechAtRef.current = performance.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        if (rafIdRef.current) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        setAudioLevel(0);

        const shouldDiscard =
          discardRecordingRef.current ||
          !isActiveRef.current ||
          isMutedRef.current ||
          !speechDetectedRef.current;

        if (shouldDiscard) {
          audioChunksRef.current = [];
          return;
        }

        const blob = new Blob(audioChunksRef.current, {
          type: supportedMime || "audio/webm"
        });
        audioChunksRef.current = [];
        processRecordedTurn(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(200);

      // Web Audio VAD silence monitor loop
      const analyser = analyserRef.current;
      const bufferLen = analyser.fftSize;
      const dataArray = new Uint8Array(bufferLen);

      const monitorAudio = () => {
        if (
          !isActiveRef.current ||
          isMutedRef.current ||
          agentStateRef.current !== "listening"
        ) {
          return;
        }

        analyser.getByteTimeDomainData(dataArray);
        let sumSquares = 0;
        for (let i = 0; i < bufferLen; i++) {
          const norm = (dataArray[i] - 128) / 128;
          sumSquares += norm * norm;
        }
        const rms = Math.sqrt(sumSquares / bufferLen);
        const scaledLevel = Math.min(1, rms * 5.2);
        setAudioLevel(scaledLevel);

        const now = performance.now();
        if (rms > SPEECH_RMS_THRESHOLD) {
          speechDetectedRef.current = true;
          lastSpeechAtRef.current = now;
        }

        const elapsedSinceSpeech = now - lastSpeechAtRef.current;
        const totalElapsed = now - recordStartedAtRef.current;

        if (
          (speechDetectedRef.current && elapsedSinceSpeech >= SILENCE_DURATION_MS) ||
          (speechDetectedRef.current && totalElapsed >= MAX_RECORDING_MS)
        ) {
          if (recorder.state !== "inactive") {
            recorder.stop();
          }
          return;
        }

        rafIdRef.current = requestAnimationFrame(monitorAudio);
      };

      rafIdRef.current = requestAnimationFrame(monitorAudio);
    } catch (err) {
      console.error("Voice Agent mic init failed:", err);
      setErrorText(err.message || "Microphone access denied or unavailable.");
      updateState("error");
    }
  }, [ensureMicAndAnalyser, processRecordedTurn, stopVadAndRecorder]);

  // Mount/Open & Cleanup lifecycle
  useEffect(() => {
    if (!isOpen) {
      teardownAllAudioResources();
      return;
    }

    isActiveRef.current = true;
    isMutedRef.current = false;
    setIsMuted(false);
    setUserCaption("");
    setAiCaption("");
    setErrorText("");
    startListeningCycle();

    return () => {
      teardownAllAudioResources();
    };
  }, [isOpen, startListeningCycle, teardownAllAudioResources]);

  const handleToggleMute = () => {
    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);

    if (nextMuted) {
      stopVadAndRecorder(true);
      stopAudio();
      updateState("muted");
    } else {
      startListeningCycle();
    }
  };

  // Tap-to-Interrupt when speaking, Tap-to-Send during listening, or unmute when muted
  const handleOrbTap = () => {
    if (agentStateRef.current === "speaking") {
      stopAudio();
      if (!isMutedRef.current) {
        startListeningCycle();
      }
    } else if (agentStateRef.current === "muted") {
      handleToggleMute();
    } else if (agentStateRef.current === "listening") {
      // Allow tapping the orb anytime during Listening... to immediately stop & send audio
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        speechDetectedRef.current = true;
        discardRecordingRef.current = false;
        mediaRecorderRef.current.stop();
      }
    }
  };

  const handleEndSession = () => {
    teardownAllAudioResources();
    onClose?.();
  };

  if (!isOpen) return null;

  const statusLabel =
    agentState === "listening"
      ? "Listening..."
      : agentState === "transcribing"
        ? "Transcribing..."
        : agentState === "thinking"
          ? "Thinking..."
          : agentState === "speaking"
            ? "Speaking..."
            : agentState === "muted"
              ? "Microphone Muted"
              : "Audio Error";

  const orbScale =
    agentState === "listening"
      ? 1 + audioLevel * 0.24
      : agentState === "speaking"
        ? 1.08
        : 1;

  return (
    <div
      className="vexa-voice-overlay animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="VEXA Live Voice Agent"
    >
      {/* Top Status Bar */}
      <header className="vexa-voice-topbar">
        <div className="vexa-voice-brand">
          <span className="vexa-voice-dot" />
          <span className="vexa-voice-title">VEXA Live Voice</span>
        </div>

        <div className="vexa-voice-badges">
          <span className="vexa-voice-pill">
            <Globe size={12} />
            <span>{formatLanguageBadge(preferredLanguage)}</span>
          </span>
          <span className="vexa-voice-pill model">
            <Sparkles size={12} />
            <span>{formatModelBadge(selectedModel)}</span>
          </span>
        </div>
      </header>

      {/* Center Audio-Reactive Orb & Captions */}
      <main className="vexa-voice-center">
        <button
          type="button"
          className={`vexa-voice-orb-btn state-${agentState}`}
          onClick={handleOrbTap}
          style={{
            transform: `scale(${orbScale.toFixed(3)})`
          }}
          title={
            agentState === "speaking"
              ? "Tap to interrupt VEXA"
              : agentState === "muted"
                ? "Tap to unmute"
                : agentState === "listening"
                  ? "Tap to send voice immediately"
                  : "VEXA Live Voice Orb"
          }
          aria-label={statusLabel}
        >
          <span className="vexa-orb-halo" />
          <span className="vexa-orb-ring" />
          <span className="vexa-orb-core" />
        </button>

        <div className="vexa-voice-status-text">{statusLabel}</div>

        {agentState === "speaking" && (
          <div className="vexa-voice-interrupt-hint">Tap orb to interrupt</div>
        )}
        {agentState === "listening" && (
          <div className="vexa-voice-interrupt-hint">Tap orb anytime to send now</div>
        )}

        {/* Live Captions */}
        <div className="vexa-voice-captions">
          {errorText ? (
            <p className="vexa-caption-error">{errorText}</p>
          ) : (
            <>
              {userCaption && (
                <p className="vexa-caption-user">
                  <span className="vexa-caption-tag">You</span>
                  <span>{userCaption}</span>
                </p>
              )}
              {aiCaption && (
                <p className="vexa-caption-ai">
                  <span className="vexa-caption-tag emerald">VEXA</span>
                  <span>
                    {aiCaption.length > 260
                      ? `${aiCaption.slice(0, 260)}…`
                      : aiCaption}
                  </span>
                </p>
              )}
              {!userCaption && !aiCaption && (
                <p className="vexa-caption-placeholder">
                  Speak naturally in English, Tanglish, or Tamil — VEXA replies automatically after you pause.
                </p>
              )}
            </>
          )}
        </div>
      </main>

      {/* Bottom Controls */}
      <footer className="vexa-voice-controls">
        <button
          type="button"
          className={`vexa-voice-ctrl-btn mute ${isMuted ? "is-muted" : ""}`}
          onClick={handleToggleMute}
          title={isMuted ? "Unmute Microphone" : "Mute Microphone"}
          aria-label={isMuted ? "Unmute Microphone" : "Mute Microphone"}
        >
          {isMuted ? <MicOff size={22} /> : <Mic size={22} />}
        </button>

        <button
          type="button"
          className="vexa-voice-ctrl-btn end"
          onClick={handleEndSession}
          title="End Voice Session"
          aria-label="End Voice Session"
        >
          <X size={24} />
        </button>
      </footer>
    </div>
  );
}

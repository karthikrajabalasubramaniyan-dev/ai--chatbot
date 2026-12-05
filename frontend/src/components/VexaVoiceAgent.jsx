import React, { useState, useEffect, useRef, useCallback } from "react";
import { Mic, MicOff, X, Globe, Sparkles } from "lucide-react";
import {
  playNeuralTTSUntilEnd,
  createStreamingSpeechSession,
  stopAudio,
  retryBlockedAudio,
  unlockAudioPlayback
} from "../utils/audioService";
import { fetchApi, parseChatApiResponse } from "../utils/apiConfig";
import {
  detectAndExecuteAction,
  extractActionFromText,
  stripActionMarkers
} from "../utils/actionExecutor";

const SILENCE_DURATION_MS = 650;
const SPEECH_RMS_THRESHOLD = 0.015;
const MAX_RECORDING_MS = 30000;
const TRANSCRIBE_TIMEOUT_MS = 10000;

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
  voiceSettings = { voice: "ta-IN", speed: 1.0, bargeIn: true },
  agentMode = false,
  onAppendVoiceTurn
}) {
  // States: "listening" | "transcribing" | "thinking" | "speaking" | "muted" | "error"
  const [agentState, setAgentState] = useState("listening");
  const [isMuted, setIsMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [userCaption, setUserCaption] = useState("");
  const [aiCaption, setAiCaption] = useState("");
  const [statusNotice, setStatusNotice] = useState("");
  const [speakerStatus, setSpeakerStatus] = useState("idle");
  const [ttsDiagnostic, setTtsDiagnostic] = useState("");
  const lastReplyRef = useRef({ text: "", lang: "ta-IN" });

  const isActiveRef = useRef(false);
  const isMutedRef = useRef(false);
  const agentStateRef = useRef("listening");
  const mediaStreamRef = useRef(null);
  // Dedicated AudioContext strictly for microphone VAD analyser (never touches audioService sharedAudioContext)
  const micAudioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const analyserStreamRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const fallbackRecRef = useRef(null);
  const audioChunksRef = useRef([]);
  const rafIdRef = useRef(null);
  const retryTimerRef = useRef(null);
  const liveSpeechSilenceTimerRef = useRef(null);
  const orbDecayTimerRef = useRef(null);
  const liveTranscriptRef = useRef("");
  const preferRecorderFallbackRef = useRef(false);
  const activeStreamAbortRef = useRef(null);
  const discardRecordingRef = useRef(false);
  const speechDetectedRef = useRef(false);
  const firstSpeechAtRef = useRef(0);
  const lastSpeechAtRef = useRef(0);
  const recordStartedAtRef = useRef(0);
  const sessionTurnHistoryRef = useRef([]);
  const activeSessionIdRef = useRef(null);

  // Store changing callbacks and voice settings in refs so parent re-renders
  // (like appending a turn in App.jsx) never recreate lifecycle hooks or cancel TTS.
  const latestCallbacksRef = useRef({
    userId,
    selectedModel,
    customInstructions,
    gemSystemPrompt,
    preferredLanguage,
    agentMode,
    onAppendVoiceTurn
  });
  latestCallbacksRef.current = {
    userId,
    selectedModel,
    customInstructions,
    gemSystemPrompt,
    preferredLanguage,
    agentMode,
    onAppendVoiceTurn
  };

  const voiceSettingsRef = useRef(voiceSettings);
  voiceSettingsRef.current = voiceSettings;

  const updateState = (next) => {
    agentStateRef.current = next;
    setAgentState(next);
  };

  useEffect(() => {
    if (isOpen) {
      activeSessionIdRef.current = conversation?.id || null;
      sessionTurnHistoryRef.current = (conversation?.messages || []).map((m) => ({
        role: m.role,
        content: m.content
      }));
    }
  }, [isOpen, conversation?.id]);

  // Mute or unmute mic input tracks cleanly without tearing down AudioContext
  const setMicTracksEnabled = useCallback((enabled) => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = enabled;
      });
    }
  }, []);

  const stopFallbackRecognition = useCallback(() => {
    if (liveSpeechSilenceTimerRef.current) {
      clearTimeout(liveSpeechSilenceTimerRef.current);
      liveSpeechSilenceTimerRef.current = null;
    }
    if (orbDecayTimerRef.current) {
      clearTimeout(orbDecayTimerRef.current);
      orbDecayTimerRef.current = null;
    }
    if (fallbackRecRef.current) {
      try {
        fallbackRecRef.current.onresult = null;
        fallbackRecRef.current.onerror = null;
        fallbackRecRef.current.onend = null;
        fallbackRecRef.current.stop();
      } catch (_) { }
      fallbackRecRef.current = null;
    }
  }, []);

  const stopVadAndRecorder = useCallback(
    (discard = true) => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      stopFallbackRecognition();
      discardRecordingRef.current = discard;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch (_) { }
      }
      mediaRecorderRef.current = null;
      setAudioLevel(0);
    },
    [stopFallbackRecognition]
  );

  const teardownAllAudioResources = useCallback(() => {
    isActiveRef.current = false;
    if (activeStreamAbortRef.current) {
      try {
        activeStreamAbortRef.current.abort();
      } catch (_) {}
      activeStreamAbortRef.current = null;
    }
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

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch (_) { }
      sourceNodeRef.current = null;
    }
    analyserStreamRef.current = null;

    if (micAudioContextRef.current) {
      try {
        micAudioContextRef.current.close();
      } catch (_) { }
      micAudioContextRef.current = null;
    }
    analyserRef.current = null;
    setSpeakerStatus("idle");
  }, [stopVadAndRecorder]);

  // Keep warm pre-initialized mic stream & AudioContext during speech (tracks muted, VAD stopped)
  // so transitioning from Speaking... back to Listening... takes <150ms without hardware re-init delays.
  const releaseMicForSpeech = useCallback(async () => {
    stopVadAndRecorder(true);
    setMicTracksEnabled(false);

    if (micAudioContextRef.current && micAudioContextRef.current.state === "running") {
      try {
        await micAudioContextRef.current.suspend();
      } catch (_) { }
    }
  }, [setMicTracksEnabled, stopVadAndRecorder]);

  const ensureMicAndAnalyser = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      throw new Error("Microphone recording is not supported in this browser.");
    }

    const hasLiveTrack = mediaStreamRef.current
      ?.getAudioTracks()
      .some((track) => track.readyState === "live");

    if (!mediaStreamRef.current || !hasLiveTrack) {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) { }
        });
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      mediaStreamRef.current = stream;
    }

    setMicTracksEnabled(true);

    if (!micAudioContextRef.current || micAudioContextRef.current.state === "closed") {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContextCtor();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      micAudioContextRef.current = ctx;
      analyserRef.current = analyser;
    } else if (micAudioContextRef.current.state === "suspended") {
      await micAudioContextRef.current.resume();
    }

    if (analyserStreamRef.current !== mediaStreamRef.current) {
      if (sourceNodeRef.current) {
        try {
          sourceNodeRef.current.disconnect();
        } catch (_) { }
      }
      const source = micAudioContextRef.current.createMediaStreamSource(mediaStreamRef.current);
      source.connect(analyserRef.current);
      sourceNodeRef.current = source;
      analyserStreamRef.current = mediaStreamRef.current;
    }
  }, [setMicTracksEnabled]);

  const scheduleAutoRetryToListen = useCallback((noticeMsg = "") => {
    if (!isActiveRef.current || isMutedRef.current) return;
    if (noticeMsg) setStatusNotice(noticeMsg);
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = setTimeout(() => {
      if (isActiveRef.current && !isMutedRef.current) {
        setStatusNotice("");
        startListeningCycle();
      }
    }, 1200);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Invoked ONLY if backend /api/transcribe fails — never concurrently with MediaRecorder.
   */
  const trySpeechRecognitionFallback = useCallback(() => {
    const SpeechRecognitionCtor =
      typeof window !== "undefined" &&
      (window.SpeechRecognition || window.webkitSpeechRecognition);

    if (!SpeechRecognitionCtor || !isActiveRef.current || isMutedRef.current) {
      return Promise.resolve("");
    }

    return new Promise((resolve) => {
      let settled = false;
      let captured = "";
      const finish = (text) => {
        if (settled) return;
        settled = true;
        stopFallbackRecognition();
        resolve((text || "").trim());
      };

      try {
        const rec = new SpeechRecognitionCtor();
        rec.continuous = false;
        rec.interimResults = true;
        rec.lang = latestCallbacksRef.current.preferredLanguage === "tamil" ? "ta-IN" : "en-IN";

        const guardTimer = setTimeout(() => finish(captured), 4500);

        rec.onresult = (ev) => {
          let text = "";
          for (let i = 0; i < ev.results.length; i++) {
            text = `${text} ${ev.results[i]?.[0]?.transcript || ""}`.trim();
          }
          if (text) captured = text;
        };
        rec.onerror = () => {
          clearTimeout(guardTimer);
          finish(captured);
        };
        rec.onend = () => {
          clearTimeout(guardTimer);
          finish(captured);
        };

        fallbackRecRef.current = rec;
        rec.start();
      } catch (_) {
        finish("");
      }
    });
  }, [stopFallbackRecognition]);

  const transcribeAudioTurn = useCallback(
    async (audioBlob) => {
      const { userId: currentUserId, preferredLanguage: currentLang } = latestCallbacksRef.current;
      const fd = new FormData();
      fd.append("file", audioBlob, "voice-turn.webm");
      if (currentLang === "tamil") {
        fd.append("language", "ta-IN");
      } else if (currentLang === "english") {
        fd.append("language", "en-US");
      }
      if (currentUserId) {
        fd.append("userId", currentUserId);
      }

      const headers = currentUserId ? { "X-User-Id": currentUserId } : undefined;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);

        const sttRes = await fetchApi("/api/transcribe", {
          method: "POST",
          headers,
          body: fd,
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (sttRes.ok) {
          const sttData = await sttRes.json().catch(() => ({}));
          const backendText = (sttData?.text || "").trim();
          if (backendText) {
            return backendText;
          }
          return "";
        }
      } catch (err) {
        console.warn("Backend /api/transcribe failed, falling back to browser SpeechRecognition:", err?.message);
      }

      // Only invoke browser SpeechRecognition if /api/transcribe failed
      return await trySpeechRecognitionFallback();
    },
    [trySpeechRecognitionFallback]
  );

  const speakTextTurn = useCallback(
    async (textToSpeak, ttsLang = "ta-IN") => {
      if (!isActiveRef.current || !textToSpeak?.trim()) return;
      lastReplyRef.current = { text: textToSpeak, lang: ttsLang };

      // Release Android mic MediaStream & suspend micAudioContextRef before speaking
      await releaseMicForSpeech();
      if (!isActiveRef.current) return;

      setSpeakerStatus("playing");
      setTtsDiagnostic("");
      updateState("speaking");

      const playbackResult = await playNeuralTTSUntilEnd(textToSpeak, {
        lang: ttsLang,
        messageId: `voice-${Date.now()}`,
        timeoutMs: 8000,
        speed: Number(voiceSettingsRef.current?.speed) || 1.0,
        onStateChange: (audioState, detail) => {
          if (!isActiveRef.current) return;
          if (audioState === "blocked") {
            setSpeakerStatus("blocked");
            setTtsDiagnostic(detail || "Autoplay blocked — tap to unmute");
          } else if (audioState === "fallback") {
            console.warn("[VEXA Voice TTS Fallback]", detail);
            setSpeakerStatus("playing");
            setTtsDiagnostic(detail ? `Fallback voice (${detail})` : "Using device voice fallback");
          } else if (audioState === "playing") {
            setSpeakerStatus("playing");
            if (detail === "Web Audio MP3") {
              setTtsDiagnostic("");
            }
          } else if (audioState === "ended") {
            setSpeakerStatus("idle");
          }
        }
      });

      setSpeakerStatus("idle");

      // Re-acquire getUserMedia mic stream cleanly after TTS ends and resume Listening...
      if (isActiveRef.current) {
        if (isMutedRef.current) {
          updateState("muted");
        } else if (playbackResult?.completed && !playbackResult?.interrupted) {
          startListeningCycle();
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [releaseMicForSpeech]
  );

  const handleTranscriptTurn = useCallback(
    async (transcript) => {
      const spokenInput = (transcript || "").trim();
      if (!isActiveRef.current || isMutedRef.current) return;

      if (!spokenInput) {
        scheduleAutoRetryToListen("Didn't catch that — listening again...");
        return;
      }

      stopVadAndRecorder(true);
      liveTranscriptRef.current = "";
      setUserCaption(spokenInput);
      setAiCaption("");
      updateState("thinking");

      // Execute explicit device/web action intent immediately on user voice command (zero-delay, fires once per turn)
      let actionExecutedForTurn = detectAndExecuteAction(spokenInput, "").executed;

      const {
        userId: currentUserId,
        selectedModel: activeModel,
        customInstructions: activeInstructions,
        gemSystemPrompt: activeGemPrompt,
        preferredLanguage: activeLang,
        agentMode: activeAgentMode,
        onAppendVoiceTurn: appendTurnFn
      } = latestCallbacksRef.current;

      const isGroq =
        activeModel === "groq" ||
        activeModel === "groq-oss" ||
        activeModel === "vexa-agent-pro" ||
        activeModel === "hf";
      const groqModelParam =
        activeModel === "vexa-agent-pro"
          ? "vexa-agent-pro"
          : activeModel === "groq-oss"
            ? "openai/gpt-oss-20b"
            : "llama-3.3-70b-versatile";
      const effectiveVoiceAgentMode = Boolean(activeAgentMode || activeModel === "vexa-agent-pro");
      const recentHistory = sessionTurnHistoryRef.current.slice(-16);

      const handleTtsStateChange = (audioState, detail) => {
        if (!isActiveRef.current) return;
        if (audioState === "blocked") {
          setSpeakerStatus("blocked");
          setTtsDiagnostic(detail || "Autoplay blocked — tap to unmute");
        } else if (audioState === "fallback") {
          console.warn("[VEXA Voice TTS Fallback]", detail);
          setSpeakerStatus("playing");
          setTtsDiagnostic(detail ? `Fallback voice (${detail})` : "Using device voice fallback");
        } else if (audioState === "playing") {
          setSpeakerStatus("playing");
          if (detail === "Web Audio MP3") {
            setTtsDiagnostic("");
          }
        } else if (audioState === "ended") {
          setSpeakerStatus("idle");
        }
      };

      const commitVoiceTurnToChat = (finalReply, meta = {}) => {
        if (!finalReply) return;
        const savedConvId = appendTurnFn?.(
          spokenInput,
          finalReply,
          {
            model: meta.model || activeModel,
            liveWeb: Boolean(meta.liveWeb),
            source: meta.source || "voice-stream"
          },
          activeSessionIdRef.current
        );
        if (savedConvId) {
          activeSessionIdRef.current = savedConvId;
        }
        sessionTurnHistoryRef.current = [
          ...sessionTurnHistoryRef.current,
          { role: "user", content: spokenInput },
          { role: "assistant", content: finalReply }
        ];
      };

      // Primary Low-Latency Path: POST /api/voice-stream SSE -> Stream-to-Speech Sentence Pipeline
      if (activeStreamAbortRef.current) {
        try {
          activeStreamAbortRef.current.abort();
        } catch (_) {}
      }
      const streamAbort = new AbortController();
      activeStreamAbortRef.current = streamAbort;

      let speechSession = null;
      let speechSessionStarted = false;

      try {
        const defaultTtsLang =
          /[\u0B80-\u0BFF]/.test(spokenInput) || activeLang === "tamil"
            ? "ta-IN"
            : voiceSettingsRef.current?.voice || "en-IN";

        const streamRes = await fetchApi("/api/voice-stream", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(currentUserId ? { "X-User-Id": currentUserId } : {})
          },
          body: JSON.stringify({
            userId: currentUserId,
            message: spokenInput,
            history: recentHistory,
            messages: recentHistory,
            session_id: activeSessionIdRef.current || "",
            model: isGroq ? groqModelParam : activeModel,
            liveWeb: true,
            isVoiceTurn: true,
            agentMode: effectiveVoiceAgentMode,
            customInstructions: activeInstructions,
            gemSystemPrompt: activeGemPrompt,
            preferredLanguage: activeLang
          }),
          signal: streamAbort.signal
        });

        if (!isActiveRef.current) return;

        if (!streamRes.ok || !streamRes.body) {
          throw new Error(`Voice stream unavailable (HTTP ${streamRes.status})`);
        }

        const ensureSpeechSessionStarted = () => {
          if (speechSessionStarted) return;
          speechSessionStarted = true;
          releaseMicForSpeech();
          setSpeakerStatus("playing");
          setTtsDiagnostic("");
          updateState("speaking");
          speechSession = createStreamingSpeechSession({
            lang: defaultTtsLang,
            messageId: `voice-${Date.now()}`,
            timeoutMs: 8000,
            speed: Number(voiceSettingsRef.current?.speed) || 1.0,
            onStateChange: handleTtsStateChange
          });
        };

        let pendingSentenceBuf = "";
        let fullReply = "";
        let usedModel = isGroq ? groqModelParam : activeModel;
        let usedLiveWeb = false;
        let sseChunkBuf = "";

        const flushCompletedSentences = (finalFlush = false) => {
          if (!pendingSentenceBuf) return;
          if (!finalFlush) {
            while (pendingSentenceBuf) {
              // Hold back any incomplete [[ACTION:...]] marker before splitting sentences
              const markerStart = pendingSentenceBuf.search(/\[\[ACTION:/i);
              if (markerStart >= 0 && pendingSentenceBuf.indexOf("]]", markerStart) === -1) {
                const safePrefix = stripActionMarkers(pendingSentenceBuf.slice(0, markerStart)).trim();
                if (safePrefix) {
                  const prefixMatch = safePrefix.match(/^([\s\S]*?[.!?।])(?:\s+([\s\S]*))$/);
                  if (prefixMatch?.[1]) {
                    const candidate = prefixMatch[1].trim();
                    if (candidate.length >= 8) {
                      ensureSpeechSessionStarted();
                      const sentLang = /[\u0B80-\u0BFF]/.test(candidate) ? "ta-IN" : defaultTtsLang;
                      speechSession?.enqueueSentence(candidate, sentLang);
                      const remainderPrefix = prefixMatch[2] || "";
                      pendingSentenceBuf = `${remainderPrefix} ${pendingSentenceBuf.slice(markerStart)}`.trim();
                      continue;
                    }
                  }
                }
                break;
              }

              const sentenceMatch = pendingSentenceBuf.match(
                /^([\s\S]*?[.!?।])(?:\s+([\s\S]*))$/
              );
              if (!sentenceMatch) break;
              const rawCandidate = (sentenceMatch[1] || "").trim();
              const rest = sentenceMatch[2] || "";
              // Keep very tiny initials together unless sentence is meaningful
              if (rawCandidate.length < 8 && rest.length > 0) {
                break;
              }
              pendingSentenceBuf = rest;
              const candidate = stripActionMarkers(rawCandidate, { stripPartialTail: true });
              if (candidate) {
                ensureSpeechSessionStarted();
                const sentLang = /[\u0B80-\u0BFF]/.test(candidate) ? "ta-IN" : defaultTtsLang;
                speechSession?.enqueueSentence(candidate, sentLang);
              }
            }
          } else {
            const tail = stripActionMarkers(pendingSentenceBuf, { stripPartialTail: true });
            pendingSentenceBuf = "";
            if (tail) {
              ensureSpeechSessionStarted();
              const tailLang = /[\u0B80-\u0BFF]/.test(tail) ? "ta-IN" : defaultTtsLang;
              speechSession?.enqueueSentence(tail, tailLang);
            }
          }
        };

        const reader = streamRes.body.getReader();
        const decoder = new TextDecoder("utf-8");

        while (isActiveRef.current) {
          const { value, done } = await reader.read();
          if (done) break;

          sseChunkBuf += decoder.decode(value, { stream: true });
          const lines = sseChunkBuf.split(/\r?\n/);
          sseChunkBuf = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const jsonStr = trimmed.slice(5).trim();
            if (!jsonStr) continue;

            try {
              const evt = JSON.parse(jsonStr);
              if (typeof evt.token === "string" && evt.token.length > 0) {
                fullReply += evt.token;
                pendingSentenceBuf += evt.token;
                setAiCaption(stripActionMarkers(fullReply, { stripPartialTail: true }));
                if (!actionExecutedForTurn && extractActionFromText(fullReply)) {
                  actionExecutedForTurn = detectAndExecuteAction("", fullReply).executed;
                }
                flushCompletedSentences(false);
              }
              if (evt.done) {
                if (typeof evt.fullText === "string" && evt.fullText.trim()) {
                  fullReply = evt.fullText.trim();
                }
                if (evt.model) usedModel = evt.model;
                usedLiveWeb = Boolean(evt.liveWeb);
              }
            } catch (_) {}
          }
        }

        if (activeStreamAbortRef.current === streamAbort) {
          activeStreamAbortRef.current = null;
        }
        if (!isActiveRef.current) return;

        if (!actionExecutedForTurn && fullReply) {
          actionExecutedForTurn = detectAndExecuteAction("", fullReply).executed;
        }

        const finalReply = stripActionMarkers(fullReply) || fullReply.trim();
        if (!finalReply) {
          throw new Error("Voice stream finished without reply text.");
        }

        const finalLang =
          /[\u0B80-\u0BFF]/.test(finalReply) || activeLang === "tamil"
            ? "ta-IN"
            : voiceSettingsRef.current?.voice || "en-IN";
        lastReplyRef.current = { text: finalReply, lang: finalLang };
        setAiCaption(finalReply);
        flushCompletedSentences(true);

        commitVoiceTurnToChat(finalReply, {
          model: usedModel,
          liveWeb: usedLiveWeb,
          source: "voice-stream"
        });

        const playbackResult = speechSession
          ? await speechSession.finishStream()
          : { completed: true, interrupted: false };

        setSpeakerStatus("idle");
        if (isActiveRef.current) {
          if (isMutedRef.current) {
            updateState("muted");
          } else if (playbackResult?.completed && !playbackResult?.interrupted) {
            startListeningCycleRef.current();
          }
        }
        return;
      } catch (streamErr) {
        if (activeStreamAbortRef.current === streamAbort) {
          activeStreamAbortRef.current = null;
        }
        if (streamErr?.name === "AbortError" || !isActiveRef.current) return;
        console.warn("Voice stream fallback to standard chat endpoint:", streamErr?.message);
        if (speechSessionStarted) {
          stopAudio();
        }
      }

      // Fallback Path: standard non-streaming /api/groq-chat or /api/v1/chat
      try {
        const endpointPath = isGroq ? "/api/groq-chat" : "/api/v1/chat";
        const chatRes = await fetchApi(endpointPath, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(currentUserId ? { "X-User-Id": currentUserId } : {})
          },
          body: JSON.stringify({
            userId: currentUserId,
            message: spokenInput,
            history: recentHistory,
            messages: recentHistory,
            session_id: activeSessionIdRef.current || "",
            model: isGroq ? groqModelParam : activeModel,
            liveWeb: true,
            isVoiceTurn: true,
            agentMode: effectiveVoiceAgentMode,
            customInstructions: activeInstructions,
            gemSystemPrompt: activeGemPrompt,
            preferredLanguage: activeLang
          })
        });

        if (!isActiveRef.current) return;

        const { data: chatData, replyText } = await parseChatApiResponse(
          chatRes,
          "Could not reach VEXA response service."
        );

        const fallbackAction = !actionExecutedForTurn
          ? detectAndExecuteAction("", replyText)
          : { cleanReply: stripActionMarkers(replyText), executed: false };
        if (fallbackAction.executed) {
          actionExecutedForTurn = true;
        }
        const cleanReplyText = fallbackAction.cleanReply || stripActionMarkers(replyText) || replyText;

        setAiCaption(cleanReplyText);
        commitVoiceTurnToChat(cleanReplyText, {
          model: chatData?.model || activeModel,
          liveWeb: Boolean(chatData?.liveWeb),
          source: chatData?.source || "voice-agent"
        });

        if (!isActiveRef.current) return;

        const hasTamil = /[\u0B80-\u0BFF]/.test(cleanReplyText);
        const ttsLang =
          hasTamil || activeLang === "tamil"
            ? "ta-IN"
            : voiceSettingsRef.current?.voice || "ta-IN";

        await speakTextTurn(cleanReplyText, ttsLang);
      } catch (err) {
        if (!isActiveRef.current) return;
        console.warn("Voice turn transient issue, auto-retrying:", err?.message);
        setSpeakerStatus("idle");
        scheduleAutoRetryToListen("Connection hiccup — listening again...");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [releaseMicForSpeech, scheduleAutoRetryToListen, speakTextTurn, stopVadAndRecorder]
  );

  const processRecordedTurn = useCallback(
    async (audioBlob) => {
      if (!isActiveRef.current || isMutedRef.current) return;

      if (!audioBlob || audioBlob.size < 2500) {
        startListeningCycle();
        return;
      }

      updateState("transcribing");
      setStatusNotice("");

      try {
        const transcript = await transcribeAudioTurn(audioBlob);
        if (!isActiveRef.current) return;
        await handleTranscriptTurn(transcript);
      } catch (err) {
        if (!isActiveRef.current) return;
        console.warn("Voice turn transient issue, auto-retrying:", err?.message);
        setSpeakerStatus("idle");
        scheduleAutoRetryToListen("Connection hiccup — listening again...");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handleTranscriptTurn, scheduleAutoRetryToListen, transcribeAudioTurn]
  );

  const startRecorderListening = useCallback(async () => {
    if (!isActiveRef.current || isMutedRef.current) return;

    stopVadAndRecorder(true);
    updateState("listening");
    setStatusNotice("");

    try {
      await ensureMicAndAnalyser();
      if (!isActiveRef.current || isMutedRef.current) return;

      const stream = mediaStreamRef.current;
      const mimeOptions = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
      const supportedMime = mimeOptions.find((m) => MediaRecorder.isTypeSupported(m));
      let recorder;
      try {
        recorder = supportedMime
          ? new MediaRecorder(stream, { mimeType: supportedMime, audioBitsPerSecond: 64000 })
          : new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
      } catch (_) {
        recorder = supportedMime
          ? new MediaRecorder(stream, { mimeType: supportedMime })
          : new MediaRecorder(stream);
      }

      audioChunksRef.current = [];
      discardRecordingRef.current = false;
      speechDetectedRef.current = false;
      firstSpeechAtRef.current = 0;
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

        const speechDurationMs = firstSpeechAtRef.current
          ? Math.max(0, lastSpeechAtRef.current - firstSpeechAtRef.current)
          : 0;

        // Ignore tiny accidental noise bursts shorter than 450ms or smaller than 2500 bytes
        if (blob.size < 2500 || speechDurationMs < 450) {
          startListeningCycleRef.current();
          return;
        }

        processRecordedTurn(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(200);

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
          if (!speechDetectedRef.current) {
            firstSpeechAtRef.current = now;
          }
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
      setStatusNotice(err.message || "Microphone access denied or unavailable.");
      updateState("error");
    }
  }, [ensureMicAndAnalyser, processRecordedTurn, stopVadAndRecorder]);

  const startListeningCycle = useCallback(async () => {
    if (!isActiveRef.current || isMutedRef.current) return;
    // Always use compact 24kbps mono MediaRecorder + /api/transcribe Whisper primary;
    // browser SpeechRecognition is reserved strictly as backup inside transcribeAudioTurn.
    await startRecorderListening();
  }, [startRecorderListening]);

  const startListeningCycleRef = useRef(startListeningCycle);
  startListeningCycleRef.current = startListeningCycle;
  const teardownAllAudioResourcesRef = useRef(teardownAllAudioResources);
  teardownAllAudioResourcesRef.current = teardownAllAudioResources;

  useEffect(() => {
    if (!isOpen) {
      teardownAllAudioResourcesRef.current();
      return;
    }

    isActiveRef.current = true;
    isMutedRef.current = false;
    setIsMuted(false);
    setUserCaption("");
    setAiCaption("");
    setStatusNotice("");
    setTtsDiagnostic("");
    preferRecorderFallbackRef.current = false;
    liveTranscriptRef.current = "";
    lastReplyRef.current = { text: "", lang: voiceSettingsRef.current?.voice || "ta-IN" };
    startListeningCycleRef.current();
  }, [isOpen]);

  // Only stopAudio() & tear down mic resources on true component unmount
  useEffect(() => {
    return () => {
      teardownAllAudioResourcesRef.current();
    };
  }, []);

  const handleToggleMute = () => {
    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMuted(nextMuted);

    if (nextMuted) {
      if (activeStreamAbortRef.current) {
        try {
          activeStreamAbortRef.current.abort();
        } catch (_) {}
        activeStreamAbortRef.current = null;
      }
      releaseMicForSpeech();
      stopAudio();
      updateState("muted");
    } else {
      startListeningCycle();
    }
  };

  // Tap-to-Interrupt when speaking, Tap-to-Send during listening, or unmute when muted
  const handleOrbTap = () => {
    if (agentStateRef.current === "speaking") {
      if (activeStreamAbortRef.current) {
        try {
          activeStreamAbortRef.current.abort();
        } catch (_) {}
        activeStreamAbortRef.current = null;
      }
      stopAudio();
      if (!isMutedRef.current) {
        setMicTracksEnabled(true);
        startListeningCycle();
      }
    } else if (agentStateRef.current === "muted") {
      handleToggleMute();
    } else if (agentStateRef.current === "listening") {
      if (liveTranscriptRef.current.trim()) {
        const text = liveTranscriptRef.current.trim();
        stopFallbackRecognition();
        handleTranscriptTurn(text);
      } else if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        speechDetectedRef.current = true;
        discardRecordingRef.current = false;
        mediaRecorderRef.current.stop();
      }
    } else if (agentStateRef.current === "error") {
      setStatusNotice("");
      startListeningCycle();
    }
  };

  const handleSpeakTest = async () => {
    unlockAudioPlayback();
    const targetText =
      lastReplyRef.current?.text?.trim() ||
      aiCaption?.trim() ||
      "Hello! VEXA voice audio is active and working.";
    const targetLang =
      lastReplyRef.current?.lang ||
      (/[\u0B80-\u0BFF]/.test(targetText) ? "ta-IN" : voiceSettings?.voice || "en-IN");
    if (!aiCaption) {
      setAiCaption(targetText);
    }
    await speakTextTurn(targetText, targetLang);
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
              : "Microphone Unavailable";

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
          <div className="vexa-voice-speaking-meta">
            <button
              type="button"
              className={`vexa-voice-speaker-badge ${speakerStatus === "blocked" ? "is-blocked" : ""}`}
              onClick={async () => {
                try {
                  unlockAudioPlayback();
                  if (speakerStatus === "blocked") {
                    const resumed = await retryBlockedAudio();
                    if (resumed) {
                      setSpeakerStatus("playing");
                      setTtsDiagnostic("");
                    }
                  } else {
                    await handleSpeakTest();
                  }
                } catch (_) { }
              }}
              title={
                speakerStatus === "blocked"
                  ? "Tap to enable voice audio"
                  : "Tap to replay last VEXA reply"
              }
            >
              {speakerStatus === "blocked" ? "🔇 Tap to Unmute" : "🔊 Audio Playing"}
            </button>
            {ttsDiagnostic && (
              <div className="vexa-voice-tts-diagnostic">{ttsDiagnostic}</div>
            )}
            <div className="vexa-voice-interrupt-hint">Tap orb to interrupt</div>
          </div>
        )}
        {agentState === "listening" && (
          <div className="vexa-voice-interrupt-hint">Tap orb anytime to send now</div>
        )}

        {/* Live Captions */}
        <div className="vexa-voice-captions">
          {statusNotice ? (
            <p className={agentState === "error" ? "vexa-caption-error" : "vexa-caption-placeholder"}>
              {statusNotice}
            </p>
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
          className="vexa-voice-ctrl-btn speak-test"
          onClick={handleSpeakTest}
          title="Speak Test / Replay last VEXA reply"
          aria-label="Speak Test"
        >
          🔊 Speak Test
        </button>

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

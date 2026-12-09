import React, { useState, useRef, useEffect } from "react";
import {
  Send, Menu, Sparkles, Code, MessageSquare,
  Mic, MicOff, VolumeX, Globe, Paperclip, FileText, X, Bot,
  GraduationCap, BookOpen, Layers, Zap, Image as ImageIcon,
  Share2, Download, Printer, Check
} from "lucide-react";
import MessageItem from "./MessageItem";
import TypingIndicator from "./TypingIndicator";
import { stopAudio, subscribeAudioState, unlockAudioPlayback } from "../utils/audioService";
import { downloadConversationMarkdown, exportConversationPdf } from "../utils/chatExport";
import { API_BASE } from "../utils/apiConfig";

const STUDY_QUICK_CHIPS = [
  "CN: TCP vs UDP",
  "OS: Banker's Algorithm",
  "DBMS: BCNF Normalization",
  "CD: LL(1) vs LR(1) Parser",
  "DAA: Dynamic Programming",
  "AI: A* Search Algorithm"
];

export default function ChatArea({
  userId,
  conversation,
  onSendMessage,
  onStudyAgent,
  isLoading,
  onToggleSidebar,
  isSidebarOpen,
  activeModel,
  onChangeModel,
  activeWorkspace = "general",
  onSelectWorkspace,
  externalPrompt,
  onClearExternalPrompt,
  onOpenVoiceAgent,
  agentMode = false,
  onToggleAgentMode,
  onOpenBuilderCanvas,
  onWriteProjectFiles,
  onDownloadProjectZip,
  linkedFolderHandle,
  onShareConversation,
  isSharingChat = false,
  shareToast = ""
}) {
  const [input, setInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("idle");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [justShared, setJustShared] = useState(false);
  const exportMenuRef = useRef(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutsideClick = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [exportMenuOpen]);

  // Mode Toggle: "chat" or "study"
  const [appMode, setAppMode] = useState("chat");
  // Study Modes: "2-marks" | "16-marks" | "unit-summary" | "tanglish-explain"
  const [studyMode, setStudyMode] = useState("16-marks");

  // Sync workspace switch with appMode if study is selected
  useEffect(() => {
    if (activeWorkspace === "study") {
      setAppMode("study");
    } else if (activeWorkspace === "general" || activeWorkspace === "dsa") {
      setAppMode("chat");
    }
  }, [activeWorkspace]);

  // Handle external prompt insertion from Prompt Vault
  useEffect(() => {
    if (externalPrompt) {
      setInput(externalPrompt);
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
      onClearExternalPrompt?.();
    }
  }, [externalPrompt, onClearExternalPrompt]);

  // Selected Model for Chat Bar
  const [inputModel, setInputModel] = useState(() => {
    return activeModel === "hf" ? "groq" : (activeModel || "groq");
  });

  useEffect(() => {
    if (activeModel) {
      setInputModel(activeModel === "hf" ? "groq" : activeModel);
    }
  }, [activeModel]);

  const getModelStatusLabel = (model) => {
    switch (model) {
      case "vexa-agent-pro":
        return "VEXA-Agent-Pro (Coding & Actions)";
      case "groq":
        return "Groq Llama 3.3 70B";
      case "groq-oss":
        return "Groq GPT-OSS 20B";
      case "gemini":
        return "Gemini 2.5 Flash";
      case "openai":
        return "OpenAI GPT-4o-mini";
      case "claude":
        return "Claude 3.5 Sonnet";
      default:
        return "Groq Llama 3.3 70B";
    }
  };

  // Live Web (2001–2026) Grounding & Live Search toggle
  const [liveWebEnabled, setLiveWebEnabled] = useState(true);
  const [imageMode, setImageMode] = useState(false);
  const [localAgentMode, setLocalAgentMode] = useState(false);
  const effectiveAgentMode =
    typeof onToggleAgentMode === "function" ? agentMode : localAgentMode;
  const toggleAgentMode = () => {
    const nextActive = !effectiveAgentMode;
    if (nextActive) {
      setLiveWebEnabled(false);
    }
    if (typeof onToggleAgentMode === "function") {
      onToggleAgentMode();
    } else {
      setLocalAgentMode((prev) => !prev);
    }
  };

  useEffect(() => {
    if (effectiveAgentMode || inputModel === "vexa-agent-pro") {
      setLiveWebEnabled(false);
    }
  }, [effectiveAgentMode, inputModel]);

  // PDF & Image Attachment States
  const [selectedFile, setSelectedFile] = useState(null);
  const [isParsing, setIsParsing] = useState(false);
  const [extractedText, setExtractedText] = useState("");
  const [base64Data, setBase64Data] = useState("");

  const fileInputRef = useRef(null);
  const [voiceLanguage, setVoiceLanguage] = useState("en-US");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isVoiceInputSupported] = useState(() => {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  });
  const [voiceError, setVoiceError] = useState(null);

  const messagesEndRef = useRef(null);
  const textareaRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef(null);

  // Clean up media recorder on unmount
  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeAudioState((speaking) => {
      setIsSpeaking(speaking);
    });
    return unsubscribe;
  }, []);

  const startRecording = async () => {
    if (!isVoiceInputSupported) {
      setVoiceError("Audio recording is not supported in this environment.");
      setVoiceStatus("error");
      return;
    }

    try {
      setVoiceError(null);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());

        if (!audioChunksRef.current || audioChunksRef.current.length === 0) {
          setVoiceError("No audio captured.");
          setVoiceStatus("error");
          setTimeout(() => setVoiceStatus("idle"), 3000);
          return;
        }

        const audioBlob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        setVoiceStatus("processing");

        try {
          const formData = new FormData();
          formData.append("file", audioBlob, "recording.webm");
          formData.append("language", voiceLanguage);
          if (userId) {
            formData.append("userId", userId);
          }

          const response = await fetch(`${API_BASE}/api/transcribe`, {
            method: "POST",
            headers: userId ? { "X-User-Id": userId } : undefined,
            body: formData
          });

          if (!response.ok) throw new Error(`Server error: ${response.status}`);
          const data = await response.json();
          const transcriptionText = data.text || "";

          if (transcriptionText.trim()) {
            setInput(prev => (prev.trim() ? prev + " " + transcriptionText : transcriptionText));
            setVoiceStatus("idle");
          } else {
            setVoiceError("No speech detected. Please speak clearly.");
            setVoiceStatus("error");
            setTimeout(() => {
              setVoiceStatus("idle");
              setVoiceError(null);
            }, 3000);
          }
        } catch (err) {
          console.warn("Transcription failed:", err);
          setVoiceError("Transcription service failed.");
          setVoiceStatus("error");
          setTimeout(() => {
            setVoiceStatus("idle");
            setVoiceError(null);
          }, 3000);
        }
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start();
      setVoiceStatus("listening");

    } catch (err) {
      console.warn("Microphone access failed:", err);
      setVoiceError("Microphone permission denied.");
      setVoiceStatus("error");
      setTimeout(() => {
        setVoiceStatus("idle");
        setVoiceError(null);
      }, 3000);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch (err) {
        console.warn("Error stopping media recorder:", err);
        setVoiceStatus("idle");
      }
    }
  };

  const toggleListening = () => {
    if (voiceStatus === "listening") {
      stopRecording();
    } else if (voiceStatus === "idle" || voiceStatus === "error") {
      startRecording();
    }
  };

  const handleStopSpeaking = () => {
    stopAudio();
    setIsSpeaking(false);
  };

  const messages = conversation?.messages || [];

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [input]);

  const handleFileChange = async (file) => {
    if (!file) return;
    const isPdf = file.type === "application/pdf";
    const isImage = file.type.startsWith("image/");

    if (!isPdf && !isImage) {
      alert("Only PDF documents and image files are supported.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setSelectedFile(file);

    if (isImage) {
      setIsParsing(false);
      const reader = new FileReader();
      reader.onload = (e) => {
        const fullDataUrl = e.target.result;
        const base64 = fullDataUrl.includes(",") ? fullDataUrl.split(",")[1] : fullDataUrl;
        setBase64Data(base64);
      };
      reader.readAsDataURL(file);
      setExtractedText("");
    } else if (isPdf) {
      setIsParsing(true);
      const reader = new FileReader();
      reader.onload = (e) => {
        const base64 = e.target.result.split(",")[1];
        setBase64Data(base64);
      };
      reader.readAsDataURL(file);

      try {
        const arrayBuffer = await file.arrayBuffer();
        const pdfjsLib = window["pdfjs-dist/build/pdf"];
        if (!pdfjsLib) throw new Error("PDF.js library is not loaded.");
        pdfjsLib.GlobalWorkerOptions.workerSrc =
          "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        let text = "";
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          const strings = content.items.map((item) => item.str);
          text += strings.join(" ") + "\n";
        }
        setExtractedText(text);
      } catch (err) {
        console.error("PDF text extraction failed:", err);
      } finally {
        setIsParsing(false);
      }
    }
  };

  const handleRemoveFile = () => {
    setSelectedFile(null);
    setExtractedText("");
    setBase64Data("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSend = async () => {
    if ((!input.trim() && !selectedFile) || isLoading || isParsing) return;

    let rawData = base64Data;
    // Safety check: ensure file base64 data is resolved if file is selected
    if (selectedFile && !rawData) {
      try {
        rawData = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (e) => {
            const res = e.target.result;
            resolve(res.includes(",") ? res.split(",")[1] : res);
          };
          reader.onerror = reject;
          reader.readAsDataURL(selectedFile);
        });
        setBase64Data(rawData);
      } catch (err) {
        console.warn("Could not read attachment file:", err);
      }
    }

    const isImage = selectedFile && selectedFile.type?.startsWith("image/");
    const fullDataUrl = isImage && rawData
      ? (rawData.startsWith("data:") ? rawData : `data:${selectedFile.type};base64,${rawData}`)
      : null;

    const attachment = selectedFile ? {
      data: rawData,
      mimeType: isImage ? selectedFile.type : "application/pdf",
      extractedText: extractedText,
      fileName: selectedFile.name,
      image: fullDataUrl,
      images: fullDataUrl ? [fullDataUrl] : []
    } : null;

    if (appMode === "study" && !imageMode) {
      if (onStudyAgent) {
        onStudyAgent(input.trim(), studyMode, attachment);
      } else {
        onSendMessage(input.trim(), attachment, inputModel, liveWebEnabled, effectiveAgentMode, imageMode);
      }
    } else {
      onSendMessage(input.trim(), attachment, inputModel, liveWebEnabled, effectiveAgentMode, imageMode);
    }

    setInput("");
    handleRemoveFile();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleSuggestionClick = (prompt) => {
    if (isLoading) return;
    if (appMode === "study" && !imageMode && onStudyAgent) {
      onStudyAgent(prompt, studyMode, null);
    } else {
      onSendMessage(prompt, null, inputModel, liveWebEnabled, effectiveAgentMode, imageMode);
    }
  };

  const getStudyModeDescription = () => {
    switch (studyMode) {
      case "2-marks":
        return "Anna University Part-A Specialist: Generates 10 high-yield questions with crisp, full-mark answers.";
      case "16-marks":
        return "Part-B / Part-C Specialist: Structured headings, diagram placeholders, algorithms, and key takeaways.";
      case "unit-summary":
        return "Fast-Revision Cheat Sheet: Core concept matrices, formulas, definitions, and comparison tables.";
      case "tanglish-explain":
        return "Friendly Mentor: Explains complex CSE topics in simple Tanglish with real-world analogies.";
      default:
        return "Anna University CSE Semester Exam Preparation Expert.";
    }
  };

  return (
    <div className="chat-area">
      {/* Header */}
      <header className="chat-header glass-panel">
        <div className="header-left">
          <button className="menu-btn" onClick={onToggleSidebar} title="Toggle Sidebar">
            <Menu size={20} />
          </button>

          <div className="header-title-container">
            <h2 className="header-title">{conversation?.title || (appMode === "study" ? "Anna University CSE Exam Prep" : "VEXA")}</h2>
            <span className={`header-badge ${appMode === "study" ? "study-badge" : ""}`}>
              {isLoading ? "Thinking..." : appMode === "study" ? "🎓 Anna University CSE" : "VEXA Active"}
            </span>
          </div>
        </div>

        {/* Right Header Controls: Share, Export Menu & Mode Switch */}
        <div className="header-right">
          {messages.length > 0 && (
            <>
              <button
                type="button"
                className={`header-action-btn ${justShared ? "copied" : ""}`}
                onClick={async () => {
                  const res = await onShareConversation?.(conversation);
                  if (res) {
                    setJustShared(true);
                    setTimeout(() => setJustShared(false), 2400);
                  }
                }}
                disabled={isSharingChat}
                title="Create public shareable link"
              >
                {justShared ? <Check size={14} /> : <Share2 size={14} />}
                <span className="header-action-label">
                  {isSharingChat ? "Sharing..." : justShared ? "Copied" : "Share"}
                </span>
              </button>

              <div className="header-export-wrap" ref={exportMenuRef}>
                <button
                  type="button"
                  className="header-action-btn"
                  onClick={() => setExportMenuOpen((prev) => !prev)}
                  title="Export conversation"
                  aria-expanded={exportMenuOpen}
                >
                  <Download size={14} />
                  <span className="header-action-label">Export</span>
                </button>

                {exportMenuOpen && (
                  <div className="header-export-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="header-export-item"
                      onClick={() => {
                        downloadConversationMarkdown(conversation);
                        setExportMenuOpen(false);
                      }}
                    >
                      <FileText size={14} />
                      <span>Download Markdown (.md)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="header-export-item"
                      onClick={() => {
                        setExportMenuOpen(false);
                        exportConversationPdf(conversation);
                      }}
                    >
                      <Printer size={14} />
                      <span>Save as PDF</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Mode Switch Tabs */}
          <div className="app-mode-switch glass-panel">
            <button
              type="button"
              className={`mode-switch-btn ${appMode === "chat" ? "active" : ""}`}
              onClick={() => setAppMode("chat")}
              title="General AI Assistant"
            >
              <MessageSquare size={14} />
              <span>Chat</span>
            </button>
            <button
              type="button"
              className={`mode-switch-btn study ${appMode === "study" ? "active" : ""}`}
              onClick={() => setAppMode("study")}
              title="Anna University CSE Exam Prep Agent"
            >
              <GraduationCap size={15} />
              <span>Study Agent</span>
            </button>
          </div>
        </div>
      </header>

      {shareToast && (
        <div className="vexa-share-toast" role="status" aria-live="polite">
          <Check size={14} className="vexa-share-toast-icon" />
          <span>{shareToast}</span>
        </div>
      )}

      {/* Study Agent Navigation & Quick Mode Selector Bar */}
      {appMode === "study" && (
        <div className="study-agent-bar glass-panel animate-fade-in">
          <div className="study-modes-row">
            <span className="study-bar-label">
              <GraduationCap size={15} className="study-icon-grad" />
              <span>Exam Mode:</span>
            </span>
            <button
              type="button"
              className={`study-mode-pill ${studyMode === "2-marks" ? "active" : ""}`}
              onClick={() => setStudyMode("2-marks")}
              title="Generate 10 Part-A 2-mark questions and answers"
            >
              <FileText size={13} />
              <span>2-Mark Q&A</span>
            </button>
            <button
              type="button"
              className={`study-mode-pill ${studyMode === "16-marks" ? "active" : ""}`}
              onClick={() => setStudyMode("16-marks")}
              title="Generate high-scoring 16-mark structured answers with diagram placeholders"
            >
              <BookOpen size={13} />
              <span>16-Mark Q&A</span>
            </button>
            <button
              type="button"
              className={`study-mode-pill ${studyMode === "unit-summary" ? "active" : ""}`}
              onClick={() => setStudyMode("unit-summary")}
              title="Generate quick revision cheat sheet & concept matrix"
            >
              <Layers size={13} />
              <span>Quick Revision</span>
            </button>
            <button
              type="button"
              className={`study-mode-pill ${studyMode === "tanglish-explain" ? "active" : ""}`}
              onClick={() => setStudyMode("tanglish-explain")}
              title="Explain in beginner-friendly Tanglish with real-world analogies"
            >
              <Zap size={13} />
              <span>Tanglish Explain</span>
            </button>
          </div>

          <div className="study-bar-meta">
            <span className="study-desc-text">{getStudyModeDescription()}</span>
            <div className="study-chips-scroll">
              {STUDY_QUICK_CHIPS.map((chip, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="study-quick-chip"
                  onClick={() => setInput(chip)}
                  title={`Load topic: ${chip}`}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Main Message Stream */}
      <div className="message-stream-container">
        {messages.length === 0 ? (
          <div className="welcome-container animate-fade-in">
            {/* Top Status Pill */}
            <div className="bento-status-pill">
              <span className="status-dot"></span>
              <span>● {getModelStatusLabel(inputModel)} • 2001–2026 Live Grounding</span>
            </div>

            <h1 className="welcome-title">
              {appMode === "study" ? "Anna University CSE Exam Prep" : "What would you like to explore today?"}
            </h1>

            <p className="welcome-subtitle">
              {appMode === "study"
                ? "Tailored revision notes, 10 Part-A Q&As, 16-Mark structured answers with diagrams, cheat sheets, and simple Tanglish explanations."
                : "Supercharged by Groq & Gemini with 25-year knowledge grounding, voice intelligence, and multimodal vision."
              }
            </p>
          </div>
        ) : (
          <div className="message-list">
            <div className="print-only-header">
              <h1>{conversation?.title || "VEXA Conversation"}</h1>
              <p>Exported from VEXA AI • {new Date().toLocaleDateString()}</p>
            </div>
            {messages.map((msg) => (
              <MessageItem
                key={msg.id}
                message={msg}
                onOpenBuilderCanvas={onOpenBuilderCanvas}
                onWriteProjectFiles={onWriteProjectFiles}
                onDownloadProjectZip={onDownloadProjectZip}
                linkedFolderHandle={linkedFolderHandle}
              />
            ))}
            {isLoading && <TypingIndicator />}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Input Form Panel */}
      <footer className="chat-input-container">
        {selectedFile && (
          <div className="attachment-preview glass-panel animate-fade-in">
            <div className="attachment-info">
              {selectedFile.type.startsWith("image/") ? (
                <div className="image-preview-thumbnail-wrapper">
                  <img
                    src={base64Data ? `data:${selectedFile.type};base64,${base64Data}` : ""}
                    alt="Preview"
                    className="image-preview-thumbnail"
                  />
                </div>
              ) : (
                <FileText size={16} className="pdf-icon" />
              )}
              <span className="attachment-name">{selectedFile.name}</span>
              {selectedFile.type.startsWith("image/") ? (
                <span className="attachment-status ready">Image Ready</span>
              ) : isParsing ? (
                <span className="attachment-status">Indexing PDF...</span>
              ) : (
                <span className="attachment-status ready">
                  {appMode === "study" ? "Syllabus / Notes Ready" : "Parsed"}
                </span>
              )}
            </div>
            <button
              type="button"
              className="remove-attachment-btn"
              onClick={handleRemoveFile}
              title="Remove attachment"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {isSpeaking && (
          <div className="stop-speaking-bar animate-fade-in">
            <button className="stop-speaking-btn" onClick={handleStopSpeaking}>
              <VolumeX size={14} />
              <span>Stop Speaking</span>
            </button>
          </div>
        )}

        {/* Unified Command-Palette Input Dock */}
        <div className={`command-palette-card ${appMode === "study" ? "study-input-active" : ""}`}>
          <input
            type="file"
            ref={fileInputRef}
            onChange={(e) => {
              const file = e.target.files[0];
              if (file) handleFileChange(file);
            }}
            accept="application/pdf,image/*"
            style={{ display: "none" }}
          />

          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isParsing
                ? "Parsing syllabus/notes document..."
                : voiceStatus === "listening"
                  ? "Listening... Click microphone to finish speaking..."
                  : voiceStatus === "processing"
                    ? "Transcribing voice input..."
                    : imageMode
                      ? "Describe the image you want VEXA to generate..."
                      : appMode === "study"
                        ? `Enter topic (e.g. 'Operating Systems - Deadlocks') for ${studyMode === "2-marks" ? "2-Mark Q&A" : studyMode === "16-marks" ? "16-Mark Answers" : studyMode === "unit-summary" ? "Quick Revision" : "Tanglish Explanation"}...`
                        : "Ask VEXA anything or type /imagine <prompt>..."
            }
            className={`command-textarea ${voiceStatus === "listening" ? "textarea-listening" : ""} ${voiceStatus === "processing" ? "textarea-processing" : ""}`}
            disabled={isLoading || voiceStatus === "processing" || isParsing}
          />

          {/* Clean Bottom Action Bar */}
          <div className="command-action-bar">
            <div className="command-actions-left">
              {/* Model Selector Pill */}
              <div className="command-pill-model">
                <Bot size={13} className="command-pill-icon" />
                <select
                  value={inputModel}
                  onChange={(e) => {
                    const val = e.target.value;
                    setInputModel(val);
                    onChangeModel?.(val);
                    if (val === "vexa-agent-pro") {
                      setLiveWebEnabled(false);
                      if (!effectiveAgentMode) {
                        toggleAgentMode();
                      }
                    }
                  }}
                  className="command-model-select"
                  title="Select AI Model"
                  disabled={isLoading}
                  aria-label="Select AI Model"
                >
                  <option value="groq">Groq 70B</option>
                  <option value="groq-oss">Groq GPT-OSS 20B</option>
                  <option value="vexa-agent-pro">VEXA-Agent-Pro (Coding &amp; Actions)</option>
                  <option value="gemini">Gemini</option>
                  <option value="openai">OpenAI</option>
                  <option value="claude">Claude</option>
                </select>
              </div>

              {/* Autonomous Coding Agent Mode Pill */}
              <button
                type="button"
                className={`command-pill-btn agent-pill ${effectiveAgentMode || inputModel === "vexa-agent-pro" ? "active" : ""}`}
                onClick={toggleAgentMode}
                title={
                  effectiveAgentMode || inputModel === "vexa-agent-pro"
                    ? "VEXA Coding Agent Mode Active (Plan -> Implementation -> Multi-file Code)"
                    : "Enable Autonomous VEXA Coding Agent Mode"
                }
              >
                <Code size={13} className="command-pill-icon" />
                <span>Agent</span>
              </button>

              {/* AI Image Generation Toggle Pill */}
              <button
                type="button"
                className={`command-pill-btn image-pill ${imageMode ? "active" : ""}`}
                onClick={() => {
                  if (!imageMode && appMode === "study") {
                    setAppMode("chat");
                  }
                  setImageMode((prev) => !prev);
                }}
                title={imageMode ? "AI Image Generation Active (Pollinations / FLUX)" : "Generate AI Images (or type /imagine ...)"}
              >
                <ImageIcon size={13} className="command-pill-icon" />
                <span>Image</span>
              </button>

              {/* Live Web Toggle Pill */}
              <button
                type="button"
                className={`command-pill-btn live-web-pill ${liveWebEnabled ? "active" : ""}`}
                onClick={() => setLiveWebEnabled(prev => !prev)}
                title={liveWebEnabled ? "Live Web & Grounding Active (2001–2026)" : "Live Web Search Disabled"}
              >
                <Globe size={13} className="command-pill-icon" />
                <span>Live Web</span>
                <span className={`live-web-dot ${liveWebEnabled ? "on" : "off"}`}></span>
              </button>

              {/* Attach File Button */}
              <button
                type="button"
                className={`command-pill-btn attach-pill ${selectedFile ? "has-file" : ""}`}
                onClick={() => fileInputRef.current?.click()}
                title={appMode === "study" ? "Upload syllabus or lecture notes PDF" : "Upload PDF or image"}
                disabled={isLoading || isParsing || voiceStatus === "listening"}
              >
                <Paperclip size={13} />
                <span>{selectedFile ? (selectedFile.name.length > 10 ? selectedFile.name.slice(0, 8) + "..." : selectedFile.name) : "Attach"}</span>
              </button>
            </div>

            <div className="command-actions-right">
              {/* Language Toggle */}
              <button
                type="button"
                className={`command-pill-btn lang-pill ${voiceLanguage === "ta-IN" ? "tamil" : ""}`}
                onClick={() => setVoiceLanguage(prev => prev === "en-US" ? "ta-IN" : "en-US")}
                title={`Voice Language: ${voiceLanguage === "en-US" ? "English" : "Tamil (தமிழ்)"}`}
                disabled={voiceStatus !== "idle"}
              >
                <span>{voiceLanguage === "en-US" ? "EN" : "தமிழ்"}</span>
              </button>

              {/* Microphone Button */}
              <button
                type="button"
                className={`command-icon-btn mic-btn ${voiceStatus === "listening" ? "listening" : ""} ${voiceStatus === "processing" ? "processing" : ""} ${!isVoiceInputSupported ? "disabled" : ""}`}
                onClick={toggleListening}
                title={
                  !isVoiceInputSupported
                    ? (voiceError || "Audio input is not supported")
                    : voiceStatus === "listening"
                      ? "Stop listening & transcribe"
                      : voiceStatus === "processing"
                        ? "Processing transcription..."
                        : "Start voice input"
                }
                disabled={!isVoiceInputSupported || voiceStatus === "processing"}
              >
                {voiceStatus === "listening" ? <MicOff size={15} /> : <Mic size={15} />}
              </button>

              {/* Emerald Circular Send Button or ChatGPT-Style Voice Waveform Button */}
              {input.trim() || selectedFile ? (
                <button
                  type="button"
                  className={`command-send-btn active ${appMode === "study" ? "study-send" : ""}`}
                  onClick={handleSend}
                  disabled={isLoading || voiceStatus === "processing" || isParsing}
                  title={appMode === "study" ? "Generate Exam Material" : "Send message"}
                >
                  {appMode === "study" ? <GraduationCap size={16} /> : <Send size={15} />}
                </button>
              ) : (
                <button
                  type="button"
                  className="command-voice-wave-btn"
                  onClick={() => {
                    stopAudio();
                    unlockAudioPlayback();
                    onOpenVoiceAgent?.();
                  }}
                  disabled={isLoading || voiceStatus === "listening" || voiceStatus === "processing"}
                  title="VEXA Live Voice (Hands-Free Mode)"
                  aria-label="VEXA Live Voice"
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <line x1="4" y1="9" x2="4" y2="15" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    <line x1="8" y1="6" x2="8" y2="18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    <line x1="12" y1="3.5" x2="12" y2="20.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    <line x1="16" y1="6" x2="16" y2="18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    <line x1="20" y1="9" x2="20" y2="15" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>

        {voiceError ? (
          <p className="input-disclaimer voice-error-text">
            ⚠️ {voiceError}
          </p>
        ) : (
          <p className="input-disclaimer">
            {appMode === "study"
              ? "Anna University CSE Exam Specialist • Covers 2-Marks, 16-Marks with diagrams, Revision Cheat Sheets & Tanglish explanations."
              : "VEXA can make mistakes. Verify important code & info."
            }
          </p>
        )}
      </footer>

      <style dangerouslySetInnerHTML={{
        __html: `
        .chat-header {
          height: 60px;
          min-height: 60px;
          flex-shrink: 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 1.5rem;
          border-bottom: 1px solid var(--border-color);
          background-color: var(--bg-app);
          z-index: 10;
          width: 100%;
          max-width: 100%;
          box-sizing: border-box;
          gap: 12px;
        }
        
        .header-left {
          display: flex;
          align-items: center;
          gap: 12px;
          min-width: 0;
          flex: 1 1 auto;
        }

        .header-right {
          display: flex;
          align-items: center;
          gap: 12px;
          flex-shrink: 0;
        }

        .app-mode-switch {
          display: flex;
          align-items: center;
          gap: 3px;
          padding: 3px;
          border-radius: 12px;
          background-color: rgba(255, 255, 255, 0.04);
          border: 1px solid var(--border-color);
          flex-shrink: 0;
        }
        body.light-mode .app-mode-switch {
          background-color: rgba(0, 0, 0, 0.03);
        }

        .mode-switch-btn {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 5px 12px;
          border-radius: 9px;
          font-size: 0.8rem;
          font-weight: 550;
          color: var(--text-muted);
          background: transparent;
          border: none;
          cursor: pointer;
          transition: all 0.2s ease;
          white-space: nowrap;
        }
        .mode-switch-btn:hover {
          color: var(--text-main);
          background-color: rgba(255, 255, 255, 0.05);
        }
        .mode-switch-btn.active {
          color: #ffffff;
          background-color: var(--primary);
          box-shadow: 0 2px 8px var(--primary-glow);
        }
        .mode-switch-btn.study.active {
          background: linear-gradient(135deg, #0284c7, #2563eb);
          box-shadow: 0 2px 10px rgba(37, 99, 235, 0.3);
        }

        /* Study Bar */
        .study-agent-bar {
          padding: 8px 1.5rem;
          display: flex;
          flex-direction: column;
          gap: 6px;
          border-bottom: 1px solid var(--border-color);
          background-color: rgba(14, 23, 42, 0.6);
          position: relative;
          z-index: 15;
          width: 100%;
          box-sizing: border-box;
        }
        body.light-mode .study-agent-bar {
          background-color: rgba(241, 245, 249, 0.85);
        }

        .study-modes-row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .study-bar-label {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.78rem;
          font-weight: 600;
          color: var(--text-muted);
          margin-right: 4px;
        }

        .study-icon-grad {
          color: #38bdf8;
        }

        .study-mode-pill {
          display: flex;
          align-items: center;
          gap: 5px;
          padding: 4px 11px;
          border-radius: 8px;
          font-size: 0.76rem;
          font-weight: 550;
          color: var(--text-muted);
          background-color: rgba(255, 255, 255, 0.03);
          border: 1px solid var(--border-color);
          cursor: pointer;
          transition: all 0.2s ease;
          white-space: nowrap;
        }
        .study-mode-pill:hover {
          color: var(--text-main);
          background-color: rgba(255, 255, 255, 0.07);
          border-color: rgba(56, 189, 248, 0.4);
        }
        .study-mode-pill.active {
          color: #ffffff;
          background: linear-gradient(135deg, #0284c7, #0369a1);
          border-color: #38bdf8;
          box-shadow: 0 2px 10px rgba(56, 189, 248, 0.25);
        }

        .study-bar-meta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
        }

        .study-desc-text {
          font-size: 0.73rem;
          color: var(--text-muted);
          font-style: italic;
        }

        .study-chips-scroll {
          display: flex;
          align-items: center;
          gap: 6px;
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
          padding: 2px 0;
          max-width: 100%;
        }

        .study-quick-chip {
          padding: 2px 8px;
          border-radius: 9999px;
          font-size: 0.7rem;
          font-weight: 500;
          color: #38bdf8;
          background-color: rgba(56, 189, 248, 0.08);
          border: 1px solid rgba(56, 189, 248, 0.25);
          cursor: pointer;
          transition: all 0.15s ease;
          white-space: nowrap;
        }
        .study-quick-chip:hover {
          background-color: rgba(56, 189, 248, 0.18);
          border-color: #38bdf8;
          transform: translateY(-1px);
        }

        .study-badge {
          background: rgba(56, 189, 248, 0.12) !important;
          color: #38bdf8 !important;
          border-color: rgba(56, 189, 248, 0.3) !important;
        }

        .study-input-active {
          border-color: rgba(56, 189, 248, 0.35);
        }
        .study-input-active:focus-within {
          border-color: #38bdf8 !important;
          box-shadow: 0 0 16px rgba(56, 189, 248, 0.2) !important;
        }

        .study-send-btn.active {
          background: linear-gradient(135deg, #0284c7, #2563eb) !important;
          box-shadow: 0 4px 12px rgba(37, 99, 235, 0.3) !important;
        }

        .model-selector-wrapper {
          display: flex;
          align-items: center;
          min-width: 0;
        }

        .model-dropdown-select {
          padding: 6px 12px;
          border-radius: 10px;
          font-size: 0.85rem;
          font-weight: 550;
          color: var(--text-main);
          background-color: rgba(255, 255, 255, 0.03);
          border: 1px solid var(--border-color);
          outline: none;
          cursor: pointer;
          transition: all 0.2s;
          max-width: 220px;
          text-overflow: ellipsis;
        }
        body.light-mode .model-dropdown-select {
          background-color: rgba(0, 0, 0, 0.02);
          color: #1f2937;
        }
        .model-dropdown-select:hover {
          background-color: rgba(255, 255, 255, 0.06);
          border-color: var(--border-color-active);
        }
        body.light-mode .model-dropdown-select:hover {
          background-color: rgba(0, 0, 0, 0.04);
        }
        .model-dropdown-select:focus {
          border-color: var(--primary);
        }
        
        .menu-btn {
          width: 36px;
          height: 36px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 8px;
          color: var(--text-muted);
          flex-shrink: 0;
        }
        .menu-btn:hover {
          color: var(--text-main);
          background-color: rgba(255, 255, 255, 0.05);
        }
        body.light-mode .menu-btn:hover {
          background-color: rgba(0, 0, 0, 0.05);
        }
        
        .header-title-container {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        
        .header-title {
          font-size: 1rem;
          font-weight: 600;
          color: var(--text-main);
          white-space: nowrap;
          max-width: 250px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        
        .header-badge {
          font-size: 0.65rem;
          font-weight: 500;
          padding: 2px 8px;
          border-radius: 9999px;
          background: rgba(16, 185, 129, 0.1);
          color: #10b981;
          border: 1px solid rgba(16, 185, 129, 0.2);
          white-space: nowrap;
          flex-shrink: 0;
        }

        .stop-speaking-bar {
          display: flex;
          justify-content: center;
          margin-bottom: 2px;
        }

        .stop-speaking-btn {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 12px;
          border-radius: 20px;
          background-color: rgba(239, 68, 68, 0.15);
          border: 1px solid rgba(239, 68, 68, 0.3);
          color: #ef4444;
          font-size: 0.8rem;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.2s;
        }
        .stop-speaking-btn:hover {
          background-color: rgba(239, 68, 68, 0.25);
        }

        .attachment-preview {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 12px;
          border-radius: 12px;
          background-color: var(--bg-surface);
          border: 1px solid var(--border-color);
          width: fit-content;
          max-width: 100%;
          gap: 12px;
        }

        .attachment-info {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }

        .pdf-icon {
          color: #ef4444;
          flex-shrink: 0;
        }

        .attachment-name {
          font-size: 0.85rem;
          font-weight: 500;
          color: var(--text-main);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 250px;
        }

        .attachment-status {
          font-size: 0.72rem;
          padding: 2px 6px;
          border-radius: 4px;
          background-color: rgba(245, 158, 11, 0.15);
          color: #f59e0b;
        }

        .attachment-status.ready {
          background-color: rgba(16, 185, 129, 0.15);
          color: #10b981;
        }

        .remove-attachment-btn {
          width: 24px;
          height: 24px;
          border-radius: 6px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--text-muted);
          transition: all 0.2s;
          flex-shrink: 0;
        }
        .remove-attachment-btn:hover {
          color: #ef4444;
          background-color: rgba(239, 68, 68, 0.08);
        }

        .image-preview-thumbnail-wrapper {
          width: 28px;
          height: 28px;
          border-radius: 6px;
          overflow: hidden;
          border: 1px solid var(--border-color);
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .image-preview-thumbnail {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .input-disclaimer {
          font-size: 0.75rem;
          color: var(--text-muted);
          text-align: center;
          word-break: break-word;
        }

        .mic-btn, .lang-toggle-btn {
          width: 36px;
          height: 36px;
          border-radius: 12px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--text-muted);
          background-color: rgba(255, 255, 255, 0.02);
          transition: all 0.2s ease;
          flex-shrink: 0;
        }
        body.light-mode .mic-btn, body.light-mode .lang-toggle-btn {
          background-color: rgba(0, 0, 0, 0.02);
        }
        .mic-btn:hover, .lang-toggle-btn:hover {
          color: var(--text-main);
          background-color: rgba(255, 255, 255, 0.05);
        }
        body.light-mode .mic-btn:hover, body.light-mode .lang-toggle-btn:hover {
          background-color: rgba(0, 0, 0, 0.05);
        }

        .mic-btn.listening {
          color: #ffffff;
          background-color: #ef4444;
          box-shadow: 0 0 12px rgba(239, 68, 68, 0.5);
          animation: pulse 1.4s infinite ease-in-out;
        }

        .mic-btn.processing {
          color: #f59e0b;
          border-color: rgba(245, 158, 11, 0.5);
          animation: pulse 1s infinite ease-in-out;
        }

        @keyframes pulse {
          0% {
            transform: scale(1);
            box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7);
          }
          70% {
            transform: scale(1.08);
            box-shadow: 0 0 0 10px rgba(239, 68, 68, 0);
          }
          100% {
            transform: scale(1);
            box-shadow: 0 0 0 0 rgba(239, 68, 68, 0);
          }
        }

        .mic-btn.disabled {
          opacity: 0.4;
          cursor: not-allowed;
          background-color: rgba(255, 255, 255, 0.01) !important;
        }

        .lang-toggle-btn {
          width: auto;
          padding: 0 8px;
          gap: 6px;
          font-size: 0.75rem;
          font-weight: 600;
          color: var(--primary);
          border: 1px solid rgba(139, 92, 246, 0.2);
        }
        .lang-toggle-btn.tamil {
          color: #10b981;
          border-color: rgba(16, 185, 129, 0.2);
        }

        /* Responsive CSS Rules for Mobile & Tablet */
        @media (max-width: 768px) {
          .chat-header {
            height: 54px;
            min-height: 54px;
            padding: 0 0.75rem;
            gap: 8px;
          }
          .header-left {
            gap: 8px;
          }
          .header-title {
            font-size: 0.88rem;
            max-width: 110px;
          }
          .header-right {
            gap: 8px;
          }
          .model-dropdown-select {
            padding: 5px 8px;
            font-size: 0.78rem;
            max-width: 110px;
          }
          .mode-switch-btn {
            padding: 4px 8px;
            font-size: 0.75rem;
          }
          .study-agent-bar {
            padding: 6px 0.75rem;
            gap: 6px;
          }
          .study-mode-pill {
            padding: 3px 8px;
            font-size: 0.72rem;
          }
          .message-stream-container {
            padding: 1rem 0.75rem;
          }
          .welcome-container {
            margin: auto auto;
            padding: 0 0.5rem;
          }
          .welcome-title {
            font-size: 1.6rem;
          }
          .welcome-subtitle {
            font-size: 0.9rem;
            margin-bottom: 0;
          }
        }

        @media (max-width: 480px) {
          .chat-header {
            height: 50px;
            min-height: 50px;
            padding: 0 0.5rem;
            gap: 6px;
          }
          .header-left {
            gap: 6px;
          }
          .header-title {
            display: none;
          }
          .header-badge {
            display: none;
          }
          .header-right {
            gap: 6px;
          }
          .model-dropdown-select {
            padding: 4px 6px;
            font-size: 0.72rem;
            max-width: 90px;
          }
          .menu-btn {
            width: 32px;
            height: 32px;
          }
          .mode-switch-btn span {
            display: none;
          }
          .mode-switch-btn {
            padding: 6px 8px;
          }
          .study-agent-bar {
            padding: 6px 0.5rem;
          }
          .study-modes-row {
            gap: 4px;
          }
          .study-mode-pill {
            padding: 3px 6px;
            font-size: 0.68rem;
          }
          .study-bar-meta {
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
          }
          .study-desc-text {
            font-size: 0.68rem;
          }
          .welcome-container {
            margin: auto auto;
            padding: 1rem 0.25rem;
          }
          .welcome-title {
            font-size: 22px;
          }
          .welcome-subtitle {
            font-size: 0.85rem;
            margin-bottom: 0;
          }
          .bento-status-pill {
            font-size: 0.72rem;
            padding: 4px 10px;
            margin-bottom: 1rem;
          }
          .attachment-preview {
            padding: 6px 10px;
            border-radius: 10px;
          }
          .attachment-name {
            max-width: 140px;
            font-size: 0.78rem;
          }
        }
      `}} />
    </div>
  );
}

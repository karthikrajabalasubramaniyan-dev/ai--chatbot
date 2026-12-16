import React, { useState, useRef, useEffect } from "react";
import {
  Send, Menu, Code, Plus,
  Mic, MicOff, VolumeX, Globe, Paperclip, FileText, X, ChevronUp,
  Image as ImageIcon, Share2, Download, Printer, Check
} from "lucide-react";
import MessageItem from "./MessageItem";
import TypingIndicator from "./TypingIndicator";
import ModelPickerPopover, { ProviderIcon, findModelOption } from "./ModelPicker";
import { stopAudio, subscribeAudioState, unlockAudioPlayback } from "../utils/audioService";
import { downloadConversationMarkdown, exportConversationPdf } from "../utils/chatExport";
import { API_BASE } from "../utils/apiConfig";
import { getTranslation } from "../i18n/translations";

export default function ChatArea({
  userId,
  conversation,
  onSendMessage,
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
  shareToast = "",
  uiLanguage = "auto"
}) {
  const t = (key) => getTranslation(uiLanguage, key);
  const [input, setInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("idle");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [justShared, setJustShared] = useState(false);
  const [isModelPickerOpen, setIsModelPickerOpen] = useState(false);
  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const exportMenuRef = useRef(null);
  const modelPickerRef = useRef(null);
  const toolsMenuRef = useRef(null);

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

  useEffect(() => {
    if (!isModelPickerOpen && !isToolsMenuOpen) return;
    const handleOutside = (e) => {
      if (isModelPickerOpen && modelPickerRef.current && !modelPickerRef.current.contains(e.target)) {
        setIsModelPickerOpen(false);
      }
      if (isToolsMenuOpen && toolsMenuRef.current && !toolsMenuRef.current.contains(e.target)) {
        setIsToolsMenuOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setIsModelPickerOpen(false);
        setIsToolsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isModelPickerOpen, isToolsMenuOpen]);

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

  const activeModelOption = findModelOption(inputModel);
  const getModelStatusLabel = (model) => findModelOption(model).statusLabel;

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

  const isAgentActive = effectiveAgentMode || inputModel === "vexa-agent-pro";

  const handleTurnOffAgent = () => {
    if (inputModel === "vexa-agent-pro") {
      setInputModel("groq");
      onChangeModel?.("groq");
    }
    if (effectiveAgentMode) {
      toggleAgentMode();
    }
  };

  useEffect(() => {
    if (effectiveAgentMode || inputModel === "vexa-agent-pro") {
      setLiveWebEnabled(false);
    }
  }, [effectiveAgentMode, inputModel]);

  // PDF, Text RAG & Image Attachment States
  const [selectedFile, setSelectedFile] = useState(null);
  const [isParsing, setIsParsing] = useState(false);
  const [extractedText, setExtractedText] = useState("");
  const [base64Data, setBase64Data] = useState("");
  const [ragDocs, setRagDocs] = useState([]);
  const [isIndexingRag, setIsIndexingRag] = useState(false);
  const [ragError, setRagError] = useState("");

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/api/rag/status`, {
      headers: userId ? { "X-User-Id": userId } : undefined
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.ok && Array.isArray(data.docs)) {
          setRagDocs(data.docs);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [userId]);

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
    const lowerName = (file.name || "").toLowerCase();
    const isPdf = file.type === "application/pdf" || lowerName.endsWith(".pdf");
    const isImage = file.type.startsWith("image/");
    const isTextDoc =
      /\.(txt|md|markdown|js|jsx|ts|tsx|py|json|csv)$/i.test(lowerName) ||
      file.type.startsWith("text/") ||
      file.type === "application/json";

    if (!isPdf && !isImage && !isTextDoc) {
      alert("Supported formats: PDF, TXT, MD, JS, PY, JSON, or Images.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (isImage) {
      setSelectedFile(file);
      setIsParsing(false);
      const reader = new FileReader();
      reader.onload = (e) => {
        const fullDataUrl = e.target.result;
        const base64 = fullDataUrl.includes(",") ? fullDataUrl.split(",")[1] : fullDataUrl;
        setBase64Data(base64);
      };
      reader.readAsDataURL(file);
      setExtractedText("");
      return;
    }

    // Upload document (.pdf, .txt, .md, code, json) to lightweight backend RAG engine
    setRagError("");
    setIsIndexingRag(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (userId) formData.append("userId", userId);

      const res = await fetch(`${API_BASE}/api/rag/upload`, {
        method: "POST",
        headers: userId ? { "X-User-Id": userId } : undefined,
        body: formData
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `RAG upload failed (HTTP ${res.status})`);
      }

      if (Array.isArray(data.docs) && data.docs.length > 0) {
        setRagDocs(data.docs);
      } else {
        setRagDocs((prev) => [
          ...prev.filter((d) => d.docName !== data.docName),
          {
            docName: data.docName,
            chunkCount: data.chunkCount,
            ocrUsed: Boolean(data.ocrUsed),
            preview: data.preview
          }
        ].slice(-3));
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      console.warn("RAG upload failed:", err);
      const errMsg = err?.message || "Failed to index document.";
      setRagError(errMsg);
      setTimeout(() => setRagError(""), 5000);
      if (fileInputRef.current) fileInputRef.current.value = "";
    } finally {
      setIsIndexingRag(false);
    }
  };

  const handleRemoveRagDoc = async (docName) => {
    setRagDocs((prev) => prev.filter((d) => d.docName !== docName));
    try {
      await fetch(`${API_BASE}/api/rag/clear?docName=${encodeURIComponent(docName)}`, {
        method: "DELETE",
        headers: userId ? { "X-User-Id": userId } : undefined
      });
    } catch (err) {
      console.warn("Failed to clear RAG document:", err);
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

    onSendMessage(input.trim(), attachment, inputModel, liveWebEnabled, effectiveAgentMode, imageMode);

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
    onSendMessage(prompt, null, inputModel, liveWebEnabled, effectiveAgentMode, imageMode);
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
            <h2 className="header-title">{conversation?.title || "VEXA"}</h2>
            <span className="header-badge">
              {isLoading ? "Thinking..." : "VEXA Active"}
            </span>
          </div>
        </div>

        {/* Right Header Controls: Share & Export Menu */}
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
                  {isSharingChat ? "Sharing..." : justShared ? t("copied") : t("share")}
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
                  <span className="header-action-label">{t("export")}</span>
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
                      <span>{t("downloadMarkdown")}</span>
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
                      <span>{t("saveAsPdf")}</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </header>

      {shareToast && (
        <div className="vexa-share-toast" role="status" aria-live="polite">
          <Check size={14} className="vexa-share-toast-icon" />
          <span>{shareToast}</span>
        </div>
      )}

      {ragError && (
        <div
          className="vexa-share-toast"
          role="alert"
          style={{ borderColor: "rgba(239, 68, 68, 0.55)", color: "#fca5a5" }}
        >
          <span>⚠️ {ragError}</span>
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
              {t("welcomeTitle")}
            </h1>

            <p className="welcome-subtitle">
              {t("welcomeSubtitle")}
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
                userId={userId}
                onOpenBuilderCanvas={onOpenBuilderCanvas}
                onWriteProjectFiles={onWriteProjectFiles}
                onDownloadProjectZip={onDownloadProjectZip}
                linkedFolderHandle={linkedFolderHandle}
                uiLanguage={uiLanguage}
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
                <span className="attachment-status ready">Parsed</span>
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
        <div className="command-palette-card">
          <input
            type="file"
            ref={fileInputRef}
            onChange={(e) => {
              const file = e.target.files[0];
              if (file) handleFileChange(file);
            }}
            accept="application/pdf,.txt,.md,.js,.py,.json,image/*"
            style={{ display: "none" }}
          />

          {/* Active Tool & Indexed Document Chips (Dismissible) */}
          {(isAgentActive || imageMode || liveWebEnabled || ragDocs.length > 0 || isIndexingRag) && (
            <div className="composer-active-chips" role="list" aria-label="Active tools and documents">
              {isIndexingRag && (
                <span className="active-tool-chip rag-doc indexing" role="listitem">
                  <span>⏳ Indexing document...</span>
                </span>
              )}

              {ragDocs.map((doc) => (
                <span
                  key={doc.docName}
                  className="active-tool-chip rag-doc"
                  role="listitem"
                  title={doc.preview ? `Indexed preview: ${doc.preview}` : doc.docName}
                >
                  <span>
                    📄 {doc.docName} ({doc.ocrUsed ? "OCR • " : ""}{doc.chunkCount} {doc.chunkCount === 1 ? "chunk" : "chunks"})
                  </span>
                  <button
                    type="button"
                    className="active-tool-chip-dismiss"
                    onClick={() => handleRemoveRagDoc(doc.docName)}
                    title={`Remove ${doc.docName} from context`}
                    aria-label={`Remove ${doc.docName}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}

              {isAgentActive && (
                <span className="active-tool-chip agent" role="listitem">
                  <Code size={12} />
                  <span>{t("agent")}</span>
                  <button
                    type="button"
                    className="active-tool-chip-dismiss"
                    onClick={handleTurnOffAgent}
                    title="Turn off Agent Mode"
                    aria-label="Turn off Agent Mode"
                  >
                    <X size={11} />
                  </button>
                </span>
              )}

              {imageMode && (
                <span className="active-tool-chip image" role="listitem">
                  <ImageIcon size={12} />
                  <span>{t("image")}</span>
                  <button
                    type="button"
                    className="active-tool-chip-dismiss"
                    onClick={() => setImageMode(false)}
                    title="Turn off Image Generation"
                    aria-label="Turn off Image Generation"
                  >
                    <X size={11} />
                  </button>
                </span>
              )}

              {liveWebEnabled && (
                <span className="active-tool-chip live-web" role="listitem">
                  <Globe size={12} />
                  <span>{t("liveWeb")}</span>
                  <button
                    type="button"
                    className="active-tool-chip-dismiss"
                    onClick={() => setLiveWebEnabled(false)}
                    title="Turn off Live Web Search"
                    aria-label="Turn off Live Web Search"
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isIndexingRag
                ? "Indexing document for RAG..."
                : isParsing
                  ? "Parsing document..."
                  : voiceStatus === "listening"
                    ? "Listening... Click microphone to finish speaking..."
                    : voiceStatus === "processing"
                      ? "Transcribing voice input..."
                      : imageMode
                        ? "Describe the image you want VEXA to generate..."
                        : t("composerPlaceholder")
            }
            className={`command-textarea ${voiceStatus === "listening" ? "textarea-listening" : ""} ${voiceStatus === "processing" ? "textarea-processing" : ""}`}
            disabled={isLoading || voiceStatus === "processing" || isParsing || isIndexingRag}
          />

          {/* Clean Single-Row Bottom Action Bar */}
          <div className="command-action-bar">
            <div className="command-actions-left">
              {/* Compact '+' Tools & Attachments Button + Upward Popover */}
              <div className="tools-menu-wrap" ref={toolsMenuRef}>
                {isToolsMenuOpen && (
                  <div className="composer-tools-popover" role="menu" aria-label="Tools and attachments">
                    <button
                      type="button"
                      role="menuitem"
                      className={`composer-tools-item ${selectedFile ? "active" : ""}`}
                      onClick={() => {
                        setIsToolsMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      disabled={isLoading || isParsing || isIndexingRag || voiceStatus === "listening"}
                    >
                      <span className="composer-tools-item-icon">
                        <Paperclip size={15} />
                      </span>
                      <span className="composer-tools-item-body">
                        <span className="composer-tools-item-title">
                          {selectedFile ? selectedFile.name : "Attach File / Image"}
                        </span>
                        <span className="composer-tools-item-desc">PDF, TXT, MD, Code, or Image</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={imageMode}
                      className={`composer-tools-item ${imageMode ? "active" : ""}`}
                      onClick={() => {
                        setImageMode((prev) => !prev);
                        setIsToolsMenuOpen(false);
                      }}
                    >
                      <span className="composer-tools-item-icon">
                        <ImageIcon size={15} />
                      </span>
                      <span className="composer-tools-item-body">
                        <span className="composer-tools-item-title">Generate Image</span>
                        <span className="composer-tools-item-desc">/imagine mode with FLUX</span>
                      </span>
                      <span className={`tools-status-dot ${imageMode ? "on" : "off"}`} />
                    </button>

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isAgentActive}
                      className={`composer-tools-item ${isAgentActive ? "active" : ""}`}
                      onClick={() => {
                        if (isAgentActive) {
                          handleTurnOffAgent();
                        } else {
                          toggleAgentMode();
                        }
                        setIsToolsMenuOpen(false);
                      }}
                    >
                      <span className="composer-tools-item-icon">
                        <Code size={15} />
                      </span>
                      <span className="composer-tools-item-body">
                        <span className="composer-tools-item-title">Agent Mode</span>
                        <span className="composer-tools-item-desc">&lt;&gt; Multi-file code &amp; builder</span>
                      </span>
                      <span className={`tools-status-dot ${isAgentActive ? "on" : "off"}`} />
                    </button>

                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={liveWebEnabled}
                      className={`composer-tools-item ${liveWebEnabled ? "active" : ""}`}
                      onClick={() => {
                        setLiveWebEnabled((prev) => !prev);
                        setIsToolsMenuOpen(false);
                      }}
                    >
                      <span className="composer-tools-item-icon">
                        <Globe size={15} />
                      </span>
                      <span className="composer-tools-item-body">
                        <span className="composer-tools-item-title">Live Web Search</span>
                        <span className="composer-tools-item-desc">Real-time grounding (2001–2026)</span>
                      </span>
                      <span className={`tools-status-dot ${liveWebEnabled ? "on" : "off"}`} />
                    </button>

                    <div className="composer-tools-divider" />

                    <button
                      type="button"
                      role="menuitem"
                      className="composer-tools-item"
                      onClick={() => setVoiceLanguage((prev) => (prev === "en-US" ? "ta-IN" : "en-US"))}
                      disabled={voiceStatus !== "idle"}
                    >
                      <span className="composer-tools-item-icon">
                        <Mic size={15} />
                      </span>
                      <span className="composer-tools-item-body">
                        <span className="composer-tools-item-title">Voice Language</span>
                        <span className="composer-tools-item-desc">
                          {voiceLanguage === "en-US" ? "English (en-US)" : "Tamil (தமிழ்)"}
                        </span>
                      </span>
                      <span className={`tools-lang-badge ${voiceLanguage === "ta-IN" ? "tamil" : ""}`}>
                        {voiceLanguage === "en-US" ? "EN" : "TA"}
                      </span>
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  className={`composer-plus-btn ${isToolsMenuOpen ? "open" : ""}`}
                  onClick={() => {
                    setIsModelPickerOpen(false);
                    setIsToolsMenuOpen((prev) => !prev);
                  }}
                  title="Tools & attachments"
                  aria-label="Tools and attachments"
                  aria-haspopup="menu"
                  aria-expanded={isToolsMenuOpen}
                  disabled={isLoading}
                >
                  <Plus size={17} />
                </button>
              </div>

              {/* Custom Model Selector Pill Trigger */}
              <div className="model-picker-wrap" ref={modelPickerRef}>
                {isModelPickerOpen && (
                  <ModelPickerPopover
                    activeModelId={inputModel}
                    onSelect={(selectedItem) => {
                      const val = selectedItem.id;
                      setInputModel(val);
                      onChangeModel?.(val);
                      if (val === "vexa-agent-pro") {
                        setLiveWebEnabled(false);
                        if (!effectiveAgentMode) {
                          toggleAgentMode();
                        }
                      }
                      setIsModelPickerOpen(false);
                    }}
                  />
                )}

                <button
                  type="button"
                  className={`command-pill-model model-picker-trigger ${isModelPickerOpen ? "open" : ""}`}
                  onClick={() => {
                    setIsToolsMenuOpen(false);
                    setIsModelPickerOpen((prev) => !prev);
                  }}
                  title={`Select AI Model (${activeModelOption.label})`}
                  disabled={isLoading}
                  aria-label="Select AI Model"
                  aria-haspopup="listbox"
                  aria-expanded={isModelPickerOpen}
                >
                  <ProviderIcon modelId={activeModelOption.id} provider={activeModelOption.provider} size={17} />
                  <span className="command-model-trigger-label">{activeModelOption.label}</span>
                  <ChevronUp size={13} className={`model-picker-chevron ${isModelPickerOpen ? "open" : ""}`} />
                </button>
              </div>
            </div>

            <div className="command-actions-right">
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
                {voiceStatus === "listening" ? <MicOff size={16} /> : <Mic size={16} />}
              </button>

              {/* Emerald Circular Send Button or ChatGPT-Style Voice Waveform Button */}
              {input.trim() || selectedFile ? (
                <button
                  type="button"
                  className="command-send-btn active"
                  onClick={handleSend}
                  disabled={isLoading || voiceStatus === "processing" || isParsing}
                  title="Send message"
                >
                  <Send size={15} />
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

        {(voiceError || ragError) ? (
          <p className="input-disclaimer voice-error-text">
            ⚠️ {voiceError || ragError}
          </p>
        ) : (
          <p className="input-disclaimer">
            {t("disclaimer")}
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

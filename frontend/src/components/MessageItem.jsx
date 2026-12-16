import React, { useState, useEffect, useMemo, useRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Copy,
  Check,
  Volume2,
  VolumeX,
  Globe,
  Download,
  FileCode,
  MonitorPlay,
  FolderOpen,
  ThumbsUp,
  ThumbsDown,
  X,
  ChevronDown,
  ChevronRight,
  Sparkles
} from "lucide-react";
import { playNeuralTTS, stopAudio, subscribeAudioState, getPreferredVoiceLang } from "../utils/audioService";
import { extractProjectFiles } from "../utils/projectParser";
import { isFileSystemAccessSupported } from "../utils/localFolderSync";
import { getTranslation } from "../i18n/translations";
import { saveVexaFeedback } from "../firebase";

const DOWNVOTE_TAGS = [
  "Inaccurate",
  "Slow response",
  "Wrong language",
  "UI / Code bug"
];

// Preprocess markdown to ensure table blocks have proper newline boundaries, matching columns and blank lines
function preprocessMarkdown(content) {
  if (!content || typeof content !== "string") return "";

  const formatted = content.replace(/\r\n/g, "\n");
  const lines = formatted.split("\n");
  const processedLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trim = line.trim();

    const hasPipes = trim.includes("|");
    if (hasPipes && i + 1 < lines.length) {
      const nextTrim = lines[i + 1].trim();
      if (/^\|?(\s*:?-+:?\s*\|?)+\s*$/.test(nextTrim) && nextTrim.includes("-") && nextTrim.includes("|")) {
        let normalizedHeader = trim;
        if (!normalizedHeader.startsWith("|")) normalizedHeader = "| " + normalizedHeader;
        if (!normalizedHeader.endsWith("|")) normalizedHeader = normalizedHeader + " |";

        const headerCols = normalizedHeader
          .split("|")
          .filter((_, idx, arr) => idx > 0 && idx < arr.length - 1).length;

        if (processedLines.length > 0 && processedLines[processedLines.length - 1].trim() !== "") {
          processedLines.push("");
        }

        processedLines.push(normalizedHeader);

        const fixedSep = "| " + Array(Math.max(headerCols, 1)).fill("---").join(" | ") + " |";
        processedLines.push(fixedSep);

        i++;

        while (i + 1 < lines.length) {
          const nextRow = lines[i + 1];
          const nextRowTrim = nextRow.trim();
          if (nextRowTrim.includes("|") && !/^\|?(\s*:?-+:?\s*\|?)+\s*$/.test(nextRowTrim)) {
            let normRow = nextRowTrim;
            if (!normRow.startsWith("|")) normRow = "| " + normRow;
            if (!normRow.endsWith("|")) normRow = normRow + " |";
            processedLines.push(normRow);
            i++;
          } else {
            break;
          }
        }

        if (i + 1 < lines.length && lines[i + 1].trim() !== "") {
          processedLines.push("");
        }
        continue;
      }
    }

    processedLines.push(line);
  }

  return processedLines.join("\n");
}

function formatModelLabel(model) {
  if (!model || typeof model !== "string") return null;
  const lower = model.toLowerCase();
  if (lower.includes("fallback") || lower.includes("nvidia failed") || lower.includes("->")) {
    return model;
  }
  if (lower.includes("vexa-agent-pro")) return "VEXA-Agent-Pro";
  if (lower.includes("nemotron")) return "NVIDIA Nemotron";
  if (lower.includes("deepseek-r1")) return "DeepSeek R1";
  if (lower.includes("qwen2.5-coder") || lower.includes("qwen-coder")) return "Qwen 2.5 Coder";
  if (lower.includes("meta/llama-3.3-70b")) return "Llama 3.3 70B (NVIDIA)";
  if (lower.includes("llama-3.3-70b") || lower === "groq") return "Groq 70B";
  if (lower.includes("gpt-oss-20b") || lower === "groq-oss") return "Groq GPT-OSS 20B";
  if (lower.includes("gpt-oss-120b")) return "Groq GPT-OSS 120B";
  if (lower.includes("llama-4-scout")) return "Llama 4 Vision";
  if (lower.includes("gemini-2.5") || lower === "gemini") return "Gemini 2.5";
  if (lower.includes("gemini")) return "Gemini";
  if (lower.includes("openai") || lower.includes("gpt-4")) return model.includes("OpenAI") ? model : "OpenAI";
  if (lower.includes("claude")) return "Claude";
  return model;
}

function VexaMiniEmblem() {
  return (
    <span className="vexa-mini-emblem" aria-hidden="true">
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id="vexa-mini-grad" x1="4" y1="5" x2="20" y2="19" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="100%" stopColor="#06b6d4" />
          </linearGradient>
        </defs>
        <path
          d="M4.5 5.5L12 19.5L19.5 5.5"
          stroke="url(#vexa-mini-grad)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

// Parse markdown into normal markdown chunks and consecutive file-tagged code blocks (`lang:path/to/file.ext`)
function splitMarkdownAndFileGroups(content) {
  if (!content || typeof content !== "string") return [{ type: "markdown", content: "" }];
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const segments = [];
  let mdBuffer = [];
  let fileGroup = [];

  const flushMd = () => {
    if (mdBuffer.length > 0) {
      const text = mdBuffer.join("\n").trim();
      if (text) segments.push({ type: "markdown", content: mdBuffer.join("\n") });
      mdBuffer = [];
    }
  };

  const flushFileGroup = () => {
    if (fileGroup.length > 0) {
      segments.push({ type: "fileGroup", files: fileGroup });
      fileGroup = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^```([a-zA-Z0-9_+-]+):([^\s`]+)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1];
      const filePath = fenceMatch[2].trim();
      if (filePath.includes(".") || filePath.includes("/")) {
        flushMd();
        const codeLines = [];
        let j = i + 1;
        while (j < lines.length && !/^```\s*$/.test(lines[j])) {
          codeLines.push(lines[j]);
          j++;
        }
        fileGroup.push({
          language: lang,
          filePath,
          fileName: filePath.split("/").pop() || filePath,
          code: codeLines.join("\n")
        });
        i = j;
        continue;
      }
    }

    if (fileGroup.length > 0) {
      if (line.trim() === "") {
        continue;
      }
      flushFileGroup();
    }
    mdBuffer.push(line);
  }

  flushFileGroup();
  flushMd();

  return segments.length > 0 ? segments : [{ type: "markdown", content }];
}

function MultiFileCodeTabs({ files }) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [copiedIdx, setCopiedIdx] = useState(null);

  const safeIdx = activeIdx < files.length ? activeIdx : 0;
  const activeFile = files[safeIdx];

  const handleCopyFile = () => {
    if (!activeFile) return;
    navigator.clipboard.writeText(activeFile.code);
    setCopiedIdx(safeIdx);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  const handleDownloadFile = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = activeFile.fileName || "code.txt";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="code-block-wrapper multi-file-code-card multi-file-card">
      <div className="multi-file-header">
        <div className="multi-file-tabs" role="tablist">
          {files.map((file, idx) => (
            <button
              key={`${file.filePath}-${idx}`}
              type="button"
              role="tab"
              aria-selected={idx === safeIdx}
              className={`multi-file-tab ${idx === safeIdx ? "active" : ""}`}
              onClick={() => setActiveIdx(idx)}
              title={file.filePath}
            >
              <FileCode size={12} />
              <span>{file.filePath}</span>
            </button>
          ))}
        </div>

        <div className="multi-file-actions">
          <button
            type="button"
            onClick={handleCopyFile}
            className={`copy-code-btn ${copiedIdx === safeIdx ? "copied" : ""}`}
            title="Copy active file"
          >
            {copiedIdx === safeIdx ? <Check size={12} /> : <Copy size={12} />}
            <span>{copiedIdx === safeIdx ? "Copied" : "Copy File"}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadFile}
            className="copy-code-btn download-file-btn"
            title={`Download ${activeFile.fileName}`}
          >
            <Download size={12} />
            <span>Download File</span>
          </button>
        </div>
      </div>

      <pre>
        <code className={activeFile.language ? `language-${activeFile.language}` : undefined}>
          {activeFile.code}
        </code>
      </pre>
    </div>
  );
}

// CodeBlock helper for formatting code blocks with header bar and 1-click copy
function CodeBlock({ language, code }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="code-block-wrapper">
      <div className="code-block-header">
        <span className="code-block-lang">{language || "code"}</span>
        <button type="button" onClick={handleCopy} className={`copy-code-btn ${copied ? "copied" : ""}`}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre>
        <code className={language ? `language-${language}` : undefined}>{code}</code>
      </pre>
    </div>
  );
}

export default function MessageItem({
  message,
  userId = "",
  onOpenBuilderCanvas,
  onWriteProjectFiles,
  onDownloadProjectZip,
  linkedFolderHandle,
  uiLanguage = "auto"
}) {
  const t = (key) => getTranslation(uiLanguage, key);
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);
  const [isSpeakingThis, setIsSpeakingThis] = useState(false);
  const [genImgLoaded, setGenImgLoaded] = useState(false);
  const [feedbackRating, setFeedbackRating] = useState(null);
  const [showDownPopover, setShowDownPopover] = useState(false);
  const [downTags, setDownTags] = useState([]);
  const [downNote, setDownNote] = useState("");
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  const [showAgentSteps, setShowAgentSteps] = useState(false);
  const downPopoverRef = useRef(null);

  useEffect(() => {
    setGenImgLoaded(false);
  }, [message.generatedImage]);

  const handleDownloadGeneratedImage = async () => {
    if (!message.generatedImage) return;
    const rawSlug = (message.imagePrompt || "vexa-artwork")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36);
    const filename = `${rawSlug || "vexa-image"}.png`;

    try {
      let href = message.generatedImage;
      let objectUrlToRevoke = null;
      if (!href.startsWith("data:")) {
        const res = await fetch(href);
        const blob = await res.blob();
        href = URL.createObjectURL(blob);
        objectUrlToRevoke = href;
      }
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    } catch (err) {
      console.warn("Image download fallback:", err);
      window.open(message.generatedImage, "_blank", "noopener,noreferrer");
    }
  };

  const parsedProject = useMemo(
    () => (isUser ? { files: [], hasWebPreview: false } : extractProjectFiles(message.content)),
    [isUser, message.content]
  );
  const fsSupported = isFileSystemAccessSupported();

  useEffect(() => {
    const unsubscribe = subscribeAudioState((isSpeaking, activeId) => {
      setIsSpeakingThis(isSpeaking && activeId === message.id);
    });
    return unsubscribe;
  }, [message.id]);

  const handleReadAloud = () => {
    if (isSpeakingThis) {
      stopAudio();
      return;
    }

    const hasTamil = /[\u0B80-\u0BFF]/.test(message.content);
    const lang = hasTamil ? "ta-IN" : getPreferredVoiceLang();
    playNeuralTTS(message.content, lang, message.id);
  };

  const handleCopyMessage = () => {
    navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    if (!showDownPopover) return;
    const handleOutsideClick = (e) => {
      if (downPopoverRef.current && !downPopoverRef.current.contains(e.target)) {
        setShowDownPopover(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === "Escape") setShowDownPopover(false);
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [showDownPopover]);

  const handleThumbsUp = async () => {
    setShowDownPopover(false);
    setFeedbackRating("up");
    setFeedbackSaved(true);
    setTimeout(() => setFeedbackSaved(false), 2000);
    await saveVexaFeedback({
      type: "message_rating",
      rating: "up",
      model: message.model || "vexa",
      messageId: message.id,
      uid: userId || "guest",
      createdAt: new Date().toISOString()
    });
  };

  const handleToggleDownTag = (tag) => {
    setDownTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]
    );
  };

  const handleSubmitDownFeedback = async (e) => {
    e.preventDefault();
    if (submittingFeedback) return;
    setSubmittingFeedback(true);
    try {
      await saveVexaFeedback({
        type: "message_rating",
        rating: "down",
        model: message.model || "vexa",
        messageId: message.id,
        uid: userId || "guest",
        tags: downTags,
        note: downNote.trim(),
        createdAt: new Date().toISOString()
      });
      setFeedbackRating("down");
      setShowDownPopover(false);
      setDownNote("");
      setDownTags([]);
      setFeedbackSaved(true);
      setTimeout(() => setFeedbackSaved(false), 2200);
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const formattedTime = message.timestamp
    ? new Date(message.timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    })
    : "";

  const modelLabel = formatModelLabel(message.model);

  const markdownComponents = {
    table({ node, children, ...props }) {
      return (
        <div className="chat-table-container">
          <table className="chat-styled-table" {...props}>
            {children}
          </table>
        </div>
      );
    },
    thead({ node, children, ...props }) {
      return <thead className="chat-table-head" {...props}>{children}</thead>;
    },
    tbody({ node, children, ...props }) {
      return <tbody className="chat-table-body" {...props}>{children}</tbody>;
    },
    tr({ node, children, ...props }) {
      return <tr className="chat-table-row" {...props}>{children}</tr>;
    },
    th({ node, children, ...props }) {
      return <th className="chat-table-th" {...props}>{children}</th>;
    },
    td({ node, children, ...props }) {
      return <td className="chat-table-td" {...props}>{children}</td>;
    },
    code({ node, className, children, ...props }) {
      const match = /language-([^\s]+)/.exec(className || "");
      const codeStr = String(children).replace(/\n$/, "");
      const isBlock = Boolean(match) || codeStr.includes("\n");

      if (isBlock) {
        return <CodeBlock language={match?.[1] || "text"} code={codeStr} />;
      }
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
  };

  if (isUser) {
    return (
      <div className="message-row user-message-row animate-fade-in">
        <div className="user-pill-wrap">
          <div className="user-pill-bubble">
            {message.image && (
              <div className="user-message-image-container">
                <img
                  src={message.image}
                  alt={message.imageName || "Attached image"}
                  className="user-attached-image"
                />
              </div>
            )}
            {message.content && <div className="user-text">{message.content}</div>}
          </div>
          {formattedTime && <span className="message-hover-time user-time">{formattedTime}</span>}
        </div>
      </div>
    );
  }

  return (
    <div className="message-row ai-message-row animate-fade-in">
      <div className="ai-message-block">
        {/* Compact Top-Left Model Header Row */}
        <div className="ai-model-header">
          <VexaMiniEmblem />
          <span className="ai-brand-name">VEXA</span>
          {modelLabel && <span className="ai-meta-pill">{modelLabel}</span>}
          {message.liveWeb && (
            <span className="ai-meta-pill live-web" title="Grounded with live web search (2001–2026)">
              <Globe size={11} />
              <span>Live Web</span>
            </span>
          )}
        </div>

        {/* Collapsible Multi-Step Agent Execution Trace */}
        {Array.isArray(message.agentSteps) && message.agentSteps.length > 0 && (
          <div className="agent-steps-container">
            <button
              type="button"
              className={`agent-steps-toggle-pill ${showAgentSteps ? "open" : ""}`}
              onClick={() => setShowAgentSteps((prev) => !prev)}
              aria-expanded={showAgentSteps}
            >
              <Sparkles size={12} className="agent-steps-spark" />
              <span>Agent Steps ({message.agentSteps.length})</span>
              {showAgentSteps ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>

            {showAgentSteps && (
              <ol className="agent-steps-trace-list">
                {message.agentSteps.map((step, idx) => (
                  <li key={idx} className="agent-steps-trace-item">
                    <span className="agent-steps-check" aria-hidden="true">
                      <Check size={11} />
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {/* Borderless Editorial Markdown Body */}
        <div className="ai-response-content markdown-content">
          {splitMarkdownAndFileGroups(preprocessMarkdown(message.content)).map((segment, idx) =>
            segment.type === "fileGroup" ? (
              <MultiFileCodeTabs key={`fg-${idx}`} files={segment.files} />
            ) : (
              <ReactMarkdown
                key={`md-${idx}`}
                remarkPlugins={[remarkGfm]}
                components={markdownComponents}
              >
                {segment.content}
              </ReactMarkdown>
            )
          )}
        </div>

        {/* Generated AI Image Bubble with Loading Skeleton & Download Button */}
        {(message.imageLoading || message.generatedImage) && (
          <div className="ai-generated-image-card">
            {(message.imageLoading || (message.generatedImage && !genImgLoaded)) && (
              <div className="ai-image-skeleton" role="status" aria-label="Generating image">
                <span className="ai-image-skeleton-label">
                  {message.imageLoading ? "Creating image with AI..." : "Rendering image..."}
                </span>
              </div>
            )}

            {message.generatedImage && (
              <img
                src={message.generatedImage}
                alt={message.imagePrompt || "VEXA AI generated artwork"}
                className={`ai-generated-image ${genImgLoaded ? "is-loaded" : "is-hidden"}`}
                onLoad={() => setGenImgLoaded(true)}
                onError={() => setGenImgLoaded(true)}
              />
            )}

            {message.generatedImage && !message.imageLoading && (
              <div className="ai-generated-image-actions">
                <button
                  type="button"
                  className="ai-image-download-btn"
                  onClick={handleDownloadGeneratedImage}
                  title="Download generated image"
                >
                  <Download size={14} />
                  <span>Download Image</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* VEXA Builder Workspace Action Strip (shown when multi-file code is generated) */}
        {parsedProject.files.length > 0 && (onOpenBuilderCanvas || onWriteProjectFiles) && (
          <div className="vexa-builder-action-strip">
            <button
              type="button"
              className="vexa-builder-action-btn primary"
              onClick={() => onOpenBuilderCanvas?.(parsedProject.files)}
              title="Open side-by-side live preview and code workspace"
            >
              <MonitorPlay size={14} />
              <span>Open Live Canvas</span>
            </button>

            {fsSupported ? (
              <button
                type="button"
                className="vexa-builder-action-btn"
                onClick={() => onWriteProjectFiles?.(parsedProject.files)}
                title={
                  linkedFolderHandle
                    ? `Write ${parsedProject.files.length} files to "${linkedFolderHandle.name}"`
                    : `Select folder and write ${parsedProject.files.length} files`
                }
              >
                <FolderOpen size={14} />
                <span>
                  Write to Folder ({parsedProject.files.length}{" "}
                  {parsedProject.files.length === 1 ? "file" : "files"})
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="vexa-builder-action-btn"
                onClick={() => onDownloadProjectZip?.(parsedProject.files)}
                title={`Download ${parsedProject.files.length} files as a ZIP archive`}
              >
                <Download size={14} />
                <span>
                  Download ZIP ({parsedProject.files.length})
                </span>
              </button>
            )}
          </div>
        )}

        {/* Minimal Action Bar Below AI Response */}
        <div className="ai-action-bar">
          <button
            type="button"
            className={`ai-action-btn ${copied ? "active" : ""}`}
            onClick={handleCopyMessage}
            title="Copy response"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? t("copied") : t("copy")}</span>
          </button>

          <button
            type="button"
            className={`ai-action-btn ${isSpeakingThis ? "speaking" : ""}`}
            onClick={handleReadAloud}
            title={isSpeakingThis ? "Stop reading" : "Read aloud"}
          >
            {isSpeakingThis ? <VolumeX size={14} /> : <Volume2 size={14} />}
            <span>{isSpeakingThis ? t("stop") : t("read")}</span>
          </button>

          <button
            type="button"
            className={`ai-action-btn rating-up ${feedbackRating === "up" ? "active" : ""}`}
            onClick={handleThumbsUp}
            title="Helpful response"
            aria-label="Thumbs up"
            aria-pressed={feedbackRating === "up"}
          >
            <ThumbsUp size={14} />
          </button>

          <div className="ai-feedback-popover-wrap" ref={downPopoverRef}>
            <button
              type="button"
              className={`ai-action-btn rating-down ${feedbackRating === "down" ? "active" : ""}`}
              onClick={() => setShowDownPopover((prev) => !prev)}
              title="Report an issue with this reply"
              aria-label="Thumbs down"
              aria-expanded={showDownPopover}
              aria-pressed={feedbackRating === "down"}
            >
              <ThumbsDown size={14} />
            </button>

            {showDownPopover && (
              <form
                className="ai-downvote-popover"
                onSubmit={handleSubmitDownFeedback}
                role="dialog"
                aria-label="Response feedback"
              >
                <div className="ai-downvote-header">
                  <span>What could be improved?</span>
                  <button
                    type="button"
                    className="ai-downvote-close"
                    onClick={() => setShowDownPopover(false)}
                    aria-label="Close feedback popover"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div className="ai-downvote-tags">
                  {DOWNVOTE_TAGS.map((tag) => {
                    const selected = downTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`ai-downvote-tag ${selected ? "selected" : ""}`}
                        onClick={() => handleToggleDownTag(tag)}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>

                <input
                  type="text"
                  value={downNote}
                  onChange={(e) => setDownNote(e.target.value)}
                  placeholder="Optional note..."
                  className="ai-downvote-input"
                  maxLength={300}
                />

                <div className="ai-downvote-actions">
                  <button
                    type="submit"
                    className="ai-downvote-submit"
                    disabled={submittingFeedback || (downTags.length === 0 && !downNote.trim())}
                  >
                    {submittingFeedback ? "Saving..." : "Submit"}
                  </button>
                </div>
              </form>
            )}
          </div>

          {feedbackSaved && (
            <span className="ai-feedback-saved">Thanks!</span>
          )}

          {formattedTime && <span className="message-hover-time">{formattedTime}</span>}
        </div>
      </div>
    </div>
  );
}

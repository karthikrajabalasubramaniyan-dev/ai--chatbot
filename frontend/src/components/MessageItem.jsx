import React, { useState, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Copy, Check, Volume2, VolumeX, Globe } from "lucide-react";
import { playNeuralTTS, stopAudio, subscribeAudioState, getPreferredVoiceLang } from "../utils/audioService";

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
  if (lower.includes("llama-3.3-70b") || lower === "groq") return "Groq 70B";
  if (lower.includes("gpt-oss-20b") || lower === "groq-oss") return "Groq GPT-OSS 20B";
  if (lower.includes("gpt-oss-120b")) return "Groq GPT-OSS 120B";
  if (lower.includes("llama-4-scout")) return "Llama 4 Vision";
  if (lower.includes("gemini-2.5") || lower === "gemini") return "Gemini 2.5";
  if (lower.includes("gemini")) return "Gemini";
  if (lower.includes("openai") || lower.includes("gpt-4")) return "OpenAI";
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

export default function MessageItem({ message }) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);
  const [isSpeakingThis, setIsSpeakingThis] = useState(false);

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

        {/* Borderless Editorial Markdown Body */}
        <div className="ai-response-content markdown-content">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {preprocessMarkdown(message.content)}
          </ReactMarkdown>
        </div>

        {/* Minimal Action Bar Below AI Response */}
        <div className="ai-action-bar">
          <button
            type="button"
            className={`ai-action-btn ${copied ? "active" : ""}`}
            onClick={handleCopyMessage}
            title="Copy response"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>

          <button
            type="button"
            className={`ai-action-btn ${isSpeakingThis ? "speaking" : ""}`}
            onClick={handleReadAloud}
            title={isSpeakingThis ? "Stop reading" : "Read aloud"}
          >
            {isSpeakingThis ? <VolumeX size={14} /> : <Volume2 size={14} />}
            <span>{isSpeakingThis ? "Stop" : "Read"}</span>
          </button>

          {formattedTime && <span className="message-hover-time">{formattedTime}</span>}
        </div>
      </div>
    </div>
  );
}

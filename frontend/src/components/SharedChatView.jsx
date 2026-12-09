import React, { useEffect, useState } from "react";
import { Sparkles, ArrowRight, Download, Printer, FileText, AlertCircle } from "lucide-react";
import MessageItem from "./MessageItem";
import { getSharedChatSnapshot } from "../firebase";
import { downloadConversationMarkdown, exportConversationPdf } from "../utils/chatExport";

export default function SharedChatView({ shareId, onContinueHome }) {
  const [sharedChat, setSharedChat] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    let active = true;

    async function loadSharedChat() {
      setLoading(true);
      setErrorMsg("");
      try {
        const data = await getSharedChatSnapshot(shareId);
        if (!active) return;
        if (!data) {
          setErrorMsg("This shared conversation could not be found or has been removed.");
        } else {
          setSharedChat(data);
        }
      } catch (err) {
        if (!active) return;
        console.error("Failed to load shared chat:", err);
        setErrorMsg("Unable to load shared conversation right now.");
      } finally {
        if (active) setLoading(false);
      }
    }

    loadSharedChat();
    return () => {
      active = false;
    };
  }, [shareId]);

  const handleContinueClick = (e) => {
    if (typeof onContinueHome === "function") {
      e.preventDefault();
      onContinueHome();
    }
  };

  const normalizedConversation = sharedChat
    ? {
        ...sharedChat,
        messages: (sharedChat.messages || []).map((m, idx) => ({
          ...m,
          id: m.id || `shared-msg-${idx}`,
          generatedImage: m.role === "assistant" && m.imageUrl ? m.imageUrl : null,
          image: m.role === "user" && m.imageUrl ? m.imageUrl : null
        }))
      }
    : null;

  const formattedDate = sharedChat?.createdAt
    ? new Date(sharedChat.createdAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric"
      })
    : "";

  return (
    <div className="shared-chat-page">
      {/* Sticky Dark Top Bar */}
      <header className="shared-chat-header">
        <div className="shared-chat-brand">
          <div className="shared-chat-logo">
            <Sparkles size={16} />
          </div>
          <div className="shared-chat-heading">
            <span className="shared-chat-title">
              {sharedChat?.title || "Shared VEXA Conversation"}
            </span>
            <span className="shared-chat-meta">
              {sharedChat
                ? `Shared by ${sharedChat.sharedBy || "VEXA User"}${formattedDate ? ` • ${formattedDate}` : ""}`
                : "Read-Only Snapshot"}
            </span>
          </div>
        </div>

        <div className="shared-chat-actions">
          {normalizedConversation && (
            <>
              <button
                type="button"
                className="header-action-btn"
                onClick={() => downloadConversationMarkdown(normalizedConversation)}
                title="Download Markdown (.md)"
              >
                <FileText size={14} />
                <span>.md</span>
              </button>
              <button
                type="button"
                className="header-action-btn"
                onClick={() => exportConversationPdf(normalizedConversation)}
                title="Save as PDF"
              >
                <Printer size={14} />
                <span>PDF</span>
              </button>
            </>
          )}

          <a
            href="/"
            className="shared-continue-btn"
            onClick={handleContinueClick}
          >
            <span>Continue / Try VEXA AI</span>
            <ArrowRight size={15} />
          </a>
        </div>
      </header>

      {/* Main Read-Only Message Canvas */}
      <main className="shared-chat-main">
        {loading ? (
          <div className="shared-chat-state">
            <div className="shared-spinner" />
            <p>Loading shared conversation...</p>
          </div>
        ) : errorMsg || !normalizedConversation ? (
          <div className="shared-chat-state error">
            <AlertCircle size={32} />
            <h2>Conversation Unavailable</h2>
            <p>{errorMsg || "This link may have expired or been deleted."}</p>
            <a href="/" className="shared-continue-btn" onClick={handleContinueClick}>
              <span>Try VEXA AI</span>
              <ArrowRight size={15} />
            </a>
          </div>
        ) : (
          <div className="message-list shared-message-list">
            <div className="print-only-header">
              <h1>{normalizedConversation.title || "VEXA Conversation"}</h1>
              <p>
                Shared via VEXA AI {formattedDate ? `• ${formattedDate}` : ""}
              </p>
            </div>
            {normalizedConversation.messages.map((msg) => (
              <MessageItem key={msg.id} message={msg} />
            ))}
          </div>
        )}
      </main>

      {/* Sticky Footer CTA */}
      <footer className="shared-chat-footer">
        <span>Read-only snapshot from VEXA AI</span>
        <a href="/" className="shared-footer-link" onClick={handleContinueClick}>
          <Download size={13} style={{ display: "none" }} />
          Start your own chat on VEXA AI →
        </a>
      </footer>
    </div>
  );
}

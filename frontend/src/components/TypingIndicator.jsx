import React from "react";

export default function TypingIndicator() {
  return (
    <div className="message-row ai-message-row animate-fade-in">
      <div className="ai-message-block">
        <div className="ai-model-header">
          <span className="vexa-mini-emblem" aria-hidden="true">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <linearGradient id="vexa-typing-grad" x1="4" y1="5" x2="20" y2="19" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#10b981" />
                  <stop offset="100%" stopColor="#06b6d4" />
                </linearGradient>
              </defs>
              <path
                d="M4.5 5.5L12 19.5L19.5 5.5"
                stroke="url(#vexa-typing-grad)"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="ai-brand-name">VEXA</span>
          <span className="ai-meta-pill">Thinking</span>
        </div>

        <div className="typing-dots-row">
          <span className="typing-dot"></span>
          <span className="typing-dot"></span>
          <span className="typing-dot"></span>
        </div>
      </div>
    </div>
  );
}

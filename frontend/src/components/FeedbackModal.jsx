import React, { useState, useEffect } from "react";
import { X, Star, Send } from "lucide-react";
import { saveVexaFeedback } from "../firebase";

const FEEDBACK_CATEGORIES = [
  "Bug Report",
  "Feature Request",
  "Model Quality",
  "General"
];

const STAR_LABELS = {
  1: "Poor",
  2: "Fair",
  3: "Good",
  4: "Great",
  5: "Excellent"
};

export default function FeedbackModal({
  isOpen,
  onClose,
  user,
  onSubmitted
}) {
  const [stars, setStars] = useState(0);
  const [hoverStars, setHoverStars] = useState(0);
  const [category, setCategory] = useState("General");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setStars(0);
    setHoverStars(0);
    setCategory("General");
    setMessage("");
    setSubmitting(false);

    const handleEsc = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const displayedStars = hoverStars || stars;
  const canSubmit = (stars > 0 || message.trim().length > 0) && !submitting;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;

    setSubmitting(true);
    try {
      await saveVexaFeedback({
        type: "app_feedback",
        stars,
        category,
        message: message.trim(),
        uid: user?.uid || "guest",
        userEmail: user?.email || "",
        createdAt: new Date().toISOString()
      });
      onClose?.();
      onSubmitted?.("Thanks for helping improve VEXA!");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="vexa-feedback-overlay animate-fade-in"
      onClick={onClose}
    >
      <div
        className="vexa-feedback-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Feedback and Rating"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="vexa-feedback-header">
          <div className="vexa-feedback-title-wrap">
            <span className="vexa-feedback-badge-icon" aria-hidden="true">
              <Star size={16} />
            </span>
            <div>
              <h3>Feedback &amp; Rating</h3>
              <p>Help us make VEXA AI faster, smarter, and cleaner.</p>
            </div>
          </div>
          <button
            type="button"
            className="vexa-feedback-close"
            onClick={onClose}
            aria-label="Close feedback modal"
          >
            <X size={18} />
          </button>
        </header>

        <form className="vexa-feedback-body" onSubmit={handleSubmit}>
          {/* 1 to 5 Star Rating Selector */}
          <div className="vexa-feedback-section">
            <div className="vexa-feedback-label-row">
              <span className="vexa-feedback-label">Rate your experience</span>
              {displayedStars > 0 && (
                <span className="vexa-feedback-star-caption">
                  {displayedStars}/5 • {STAR_LABELS[displayedStars]}
                </span>
              )}
            </div>
            <div
              className="vexa-star-row"
              role="radiogroup"
              aria-label="Star rating from 1 to 5"
              onMouseLeave={() => setHoverStars(0)}
            >
              {[1, 2, 3, 4, 5].map((value) => {
                const isActive = value <= displayedStars;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={stars === value}
                    aria-label={`${value} star${value > 1 ? "s" : ""}`}
                    className={`vexa-star-btn ${isActive ? "active" : ""}`}
                    onMouseEnter={() => setHoverStars(value)}
                    onClick={() => setStars(value)}
                  >
                    <Star
                      size={24}
                      fill={isActive ? "currentColor" : "none"}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Category Pills */}
          <div className="vexa-feedback-section">
            <span className="vexa-feedback-label">Category</span>
            <div className="vexa-feedback-categories" role="group" aria-label="Feedback category">
              {FEEDBACK_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`vexa-feedback-cat-pill ${category === cat ? "active" : ""}`}
                  onClick={() => setCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Feedback Message */}
          <div className="vexa-feedback-section">
            <label htmlFor="vexa-feedback-note" className="vexa-feedback-label">
              Your feedback
            </label>
            <textarea
              id="vexa-feedback-note"
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Tell us what works well or what we should fix or add..."
              className="vexa-feedback-textarea"
              maxLength={1200}
            />
          </div>

          <footer className="vexa-feedback-footer">
            <button
              type="button"
              className="vexa-feedback-cancel-btn"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="vexa-feedback-submit-btn"
              disabled={!canSubmit}
            >
              <Send size={14} />
              <span>{submitting ? "Submitting..." : "Submit Feedback"}</span>
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}

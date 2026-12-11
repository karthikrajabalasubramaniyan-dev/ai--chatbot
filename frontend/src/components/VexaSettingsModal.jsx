import React, { useState, useEffect } from "react";
import {
  X, Sliders, Sparkles, Volume2, Database, ShieldCheck,
  Check, Plus, Trash2, Download, Upload, Link2, LogOut,
  Gem, Copy, ExternalLink, Moon, Sun, Star
} from "lucide-react";
import { SUPPORTED_UI_LANGUAGES, getTranslation } from "../i18n/translations";

export const DEFAULT_VEXA_GEMS = [
  {
    id: "anna-univ-exam-prep",
    name: "Anna Univ Exam Prep",
    description: "Structured 2-Mark & 16-Mark CSE answers with diagrams & Tanglish notes",
    systemPrompt:
      "You are the Anna University CSE Exam Prep Gem. Structure answers cleanly for university exams with definitions, numbered points, Mermaid/ASCII diagram outlines, time complexities, and simple Tanglish intuition when helpful.",
    isBuiltIn: true
  },
  {
    id: "dsa-placement-coach",
    name: "DSA & Placement Coach",
    description: "Optimal algorithms, Big-O trade-offs, Python/Java debugging & interview drills",
    systemPrompt:
      "You are the Placement & DSA Coach Gem. Guide with optimal algorithms, time and space complexity breakdowns, edge cases, clean Java/Python/C++ solutions, and crisp technical interview tips.",
    isBuiltIn: true
  },
  {
    id: "fullstack-code-reviewer",
    name: "Full-Stack Code Reviewer",
    description: "Production architecture, security checks, React/Node refactoring & bug fixes",
    systemPrompt:
      "You are the Full-Stack Code Reviewer Gem. Review code like a staff engineer: catch edge cases, race conditions, security vulnerabilities, and propose concise, maintainable refactors.",
    isBuiltIn: true
  }
];

const TABS = [
  { id: "general", labelKey: "general", label: "General", icon: Sliders },
  { id: "personalization", labelKey: "personalization", label: "Personalization", icon: Sparkles },
  { id: "speech", labelKey: "speechVoice", label: "Speech & Voice", icon: Volume2 },
  { id: "data", labelKey: "dataControls", label: "Data Controls", icon: Database },
  { id: "account", labelKey: "accountSecurity", label: "Account & Security", icon: ShieldCheck }
];

function getTodayDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function getProviderStatusLabel(user) {
  if (!user) return "Unauthenticated";
  const providers = (user.providerData || []).map((p) => p.providerId);
  if (providers.includes("google.com")) return "Google OAuth Verified";
  if (providers.includes("microsoft.com")) return "Microsoft OAuth Verified";
  if (providers.includes("github.com")) return "GitHub OAuth Verified";
  return user.emailVerified ? "Verified Email Account" : "Email Verification Pending";
}

export default function VexaSettingsModal({
  isOpen,
  initialTab = "general",
  onClose,
  user,
  theme,
  onChangeTheme,
  uiLanguage = "auto",
  onChangeUiLanguage,
  preferredLanguage,
  onChangePreferredLanguage,
  selectedModel,
  onChangeModel,
  memory,
  onSaveMemory,
  gemsState,
  onUpdateGems,
  voiceSettings,
  onUpdateVoiceSettings,
  dailyUsageCount = 0,
  sharedLinks = [],
  activeConversation,
  onCreateShareLink,
  onRevokeShareLink,
  conversations = [],
  onClearAllChats,
  onLogout,
  onOpenFeedback
}) {
  const [activeTab, setActiveTab] = useState(initialTab || "general");

  // Personalization drafts
  const [aboutYouDraft, setAboutYouDraft] = useState(memory?.aboutYou || "");
  const [responseStyleDraft, setResponseStyleDraft] = useState(memory?.responseStyle || "");
  const [memorySavedNotice, setMemorySavedNotice] = useState(false);

  // Import Memory panel
  const [showImportBox, setShowImportBox] = useState(false);
  const [importPasteText, setImportPasteText] = useState("");

  // Create Custom Gem panel
  const [showCreateGem, setShowCreateGem] = useState(false);
  const [newGemName, setNewGemName] = useState("");
  const [newGemDesc, setNewGemDesc] = useState("");
  const [newGemPrompt, setNewGemPrompt] = useState("");

  // Shared links copy feedback
  const [copiedLinkId, setCopiedLinkId] = useState(null);
  const [confirmClearChats, setConfirmClearChats] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab || "general");
      setAboutYouDraft(memory?.aboutYou || "");
      setResponseStyleDraft(memory?.responseStyle || "");
      setMemorySavedNotice(false);
      setShowImportBox(false);
      setImportPasteText("");
      setShowCreateGem(false);
      setConfirmClearChats(false);
    }
  }, [isOpen, initialTab, memory]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const t = (key) => getTranslation(uiLanguage, key);
  const allGems = [
    ...DEFAULT_VEXA_GEMS,
    ...(gemsState?.customGems || [])
  ];
  const activeGemId = gemsState?.activeGemId || "";

  const handleSaveMemoryClick = () => {
    onSaveMemory?.({
      aboutYou: aboutYouDraft.trim(),
      responseStyle: responseStyleDraft.trim()
    });
    setMemorySavedNotice(true);
    setTimeout(() => setMemorySavedNotice(false), 2200);
  };

  const handleAppendImportedMemory = () => {
    const pasted = importPasteText.trim();
    if (!pasted) return;
    const combinedAbout = aboutYouDraft.trim()
      ? `${aboutYouDraft.trim()}\n\n[Imported Memory]\n${pasted}`
      : `[Imported Memory]\n${pasted}`;
    setAboutYouDraft(combinedAbout);
    onSaveMemory?.({
      aboutYou: combinedAbout,
      responseStyle: responseStyleDraft.trim()
    });
    setImportPasteText("");
    setShowImportBox(false);
    setMemorySavedNotice(true);
    setTimeout(() => setMemorySavedNotice(false), 2200);
  };

  const handleSelectGem = (gemId) => {
    const nextId = activeGemId === gemId ? "" : gemId;
    onUpdateGems?.({
      ...gemsState,
      activeGemId: nextId
    });
  };

  const handleCreateCustomGem = (e) => {
    e.preventDefault();
    if (!newGemName.trim() || !newGemPrompt.trim()) return;
    const created = {
      id: `custom-gem-${Date.now()}`,
      name: newGemName.trim(),
      description: newGemDesc.trim() || "Custom user persona",
      systemPrompt: newGemPrompt.trim(),
      isBuiltIn: false
    };
    const nextCustom = [...(gemsState?.customGems || []), created];
    onUpdateGems?.({
      activeGemId: created.id,
      customGems: nextCustom
    });
    setNewGemName("");
    setNewGemDesc("");
    setNewGemPrompt("");
    setShowCreateGem(false);
  };

  const handleDeleteCustomGem = (gemId) => {
    const nextCustom = (gemsState?.customGems || []).filter((g) => g.id !== gemId);
    onUpdateGems?.({
      activeGemId: activeGemId === gemId ? "" : activeGemId,
      customGems: nextCustom
    });
  };

  const handleExportAllChats = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: "VEXA",
      userId: user?.uid || "",
      email: user?.email || "",
      conversationCount: conversations.length,
      conversations
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vexa-chats-${(user?.uid || "user").slice(0, 8)}-${getTodayDateKey()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopyShareLink = (link) => {
    navigator.clipboard.writeText(link.url);
    setCopiedLinkId(link.id);
    setTimeout(() => setCopiedLinkId(null), 1800);
  };

  const dailyLimit = 100;
  const usagePct = Math.min(100, Math.round((dailyUsageCount / dailyLimit) * 100));

  return (
    <div className="vexa-settings-overlay animate-fade-in" onClick={onClose}>
      <div
        className="vexa-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="VEXA Settings"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation Rail */}
        <aside className="vexa-settings-rail">
          <div className="vexa-settings-rail-header">
            <span className="vexa-settings-rail-title">{t("settings")}</span>
            <button
              type="button"
              className="vexa-settings-close mobile-rail-close"
              onClick={onClose}
              aria-label="Close settings"
            >
              <X size={18} />
            </button>
          </div>

          <nav className="vexa-settings-nav" aria-label="Settings sections">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`vexa-settings-nav-item ${isActive ? "active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <Icon size={16} />
                  <span>{t(tab.labelKey)}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Content Pane */}
        <section className="vexa-settings-content">
          <header className="vexa-settings-content-header">
            <h3>{t(TABS.find((tab) => tab.id === activeTab)?.labelKey || "general")}</h3>
            <button
              type="button"
              className="vexa-settings-close desktop-rail-close"
              onClick={onClose}
              aria-label="Close settings"
            >
              <X size={18} />
            </button>
          </header>

          <div className="vexa-settings-scroll">
            {/* TAB 1: GENERAL */}
            {activeTab === "general" && (
              <div className="vexa-tab-panel">
                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">
                      {t("appearanceTheme")}
                    </span>
                    <p className="vexa-setting-desc">
                      {t("appearanceDesc")}
                    </p>
                  </div>
                  <div className="vexa-theme-toggle-group" role="group" aria-label={t("appearanceTheme")}>
                    <button
                      type="button"
                      className={`vexa-theme-pill ${theme !== "light" ? "active" : ""}`}
                      onClick={() => onChangeTheme?.("dark")}
                      aria-pressed={theme !== "light"}
                    >
                      <Moon size={15} />
                      <span>{t("dark")}</span>
                    </button>
                    <button
                      type="button"
                      className={`vexa-theme-pill ${theme === "light" ? "active" : ""}`}
                      onClick={() => onChangeTheme?.("light")}
                      aria-pressed={theme === "light"}
                    >
                      <Sun size={15} />
                      <span>{t("light")}</span>
                    </button>
                  </div>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <label htmlFor="vexa-ui-lang-select" className="vexa-setting-label">
                      {t("language")}
                    </label>
                    <p className="vexa-setting-desc">
                      {t("languageDesc")}
                    </p>
                  </div>
                  <select
                    id="vexa-ui-lang-select"
                    value={uiLanguage}
                    onChange={(e) => onChangeUiLanguage?.(e.target.value)}
                    className="vexa-setting-select"
                  >
                    {SUPPORTED_UI_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <label htmlFor="vexa-lang-select" className="vexa-setting-label">
                      {t("preferredResponseLanguage")}
                    </label>
                    <p className="vexa-setting-desc">
                      {t("preferredResponseLangDesc")}
                    </p>
                  </div>
                  <select
                    id="vexa-lang-select"
                    value={preferredLanguage}
                    onChange={(e) => onChangePreferredLanguage?.(e.target.value)}
                    className="vexa-setting-select"
                  >
                    <option value="auto">Auto / Tanglish</option>
                    <option value="english">English</option>
                    <option value="tamil">Tamil</option>
                  </select>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <label htmlFor="vexa-model-select" className="vexa-setting-label">
                      {t("defaultAiModel")}
                    </label>
                    <p className="vexa-setting-desc">
                      {t("defaultAiModelDesc")}
                    </p>
                  </div>
                  <select
                    id="vexa-model-select"
                    value={selectedModel}
                    onChange={(e) => onChangeModel?.(e.target.value)}
                    className="vexa-setting-select"
                  >
                    <option value="groq">Groq 70B</option>
                    <option value="groq-oss">GPT-OSS 20B</option>
                    <option value="gemini">Gemini</option>
                    <option value="openai">OpenAI</option>
                    <option value="claude">Claude</option>
                  </select>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">
                      Feedback &amp; Rating
                    </span>
                    <p className="vexa-setting-desc">
                      Rate your experience, report bugs, or suggest features.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="vexa-outline-btn"
                    onClick={() => {
                      onClose?.();
                      onOpenFeedback?.();
                    }}
                  >
                    <Star size={14} />
                    <span>Feedback &amp; Rating</span>
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: PERSONALIZATION */}
            {activeTab === "personalization" && (
              <div className="vexa-tab-panel">
                <div className="vexa-section-head">
                  <div>
                    <h4 className="vexa-subhead">Custom Instructions & Memory</h4>
                    <p className="vexa-setting-desc">
                      Private context automatically injected into your VEXA sessions.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="vexa-outline-btn"
                    onClick={() => setShowImportBox((prev) => !prev)}
                  >
                    <Upload size={14} />
                    <span>Import Memory</span>
                  </button>
                </div>

                {showImportBox && (
                  <div className="vexa-import-box animate-fade-in">
                    <label className="vexa-field-label" htmlFor="vexa-import-memory">
                      Paste exported ChatGPT / Gemini memory notes
                    </label>
                    <textarea
                      id="vexa-import-memory"
                      rows={3}
                      value={importPasteText}
                      onChange={(e) => setImportPasteText(e.target.value)}
                      placeholder="Paste facts, preferences, or bio exported from ChatGPT / Gemini..."
                      className="vexa-textarea"
                    />
                    <div className="vexa-inline-actions">
                      <button
                        type="button"
                        className="vexa-ghost-small"
                        onClick={() => setShowImportBox(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="vexa-emerald-btn"
                        onClick={handleAppendImportedMemory}
                      >
                        Append to Memory
                      </button>
                    </div>
                  </div>
                )}

                <div className="vexa-field-block">
                  <label className="vexa-field-label" htmlFor="vexa-about-you">
                    About You
                  </label>
                  <textarea
                    id="vexa-about-you"
                    rows={3}
                    value={aboutYouDraft}
                    onChange={(e) => setAboutYouDraft(e.target.value)}
                    placeholder="e.g., Final-year CSE student at Anna University, preparing for software engineering placements, builds React & Node.js apps..."
                    className="vexa-textarea"
                  />
                </div>

                <div className="vexa-field-block">
                  <label className="vexa-field-label" htmlFor="vexa-response-style">
                    Response Style
                  </label>
                  <textarea
                    id="vexa-response-style"
                    rows={3}
                    value={responseStyleDraft}
                    onChange={(e) => setResponseStyleDraft(e.target.value)}
                    placeholder="e.g., Be concise and practical. Use clean bullet points, highlight edge cases, and include code examples."
                    className="vexa-textarea"
                  />
                </div>

                <div className="vexa-inline-actions">
                  {memorySavedNotice && (
                    <span className="vexa-saved-pill">
                      <Check size={13} /> Saved to private profile
                    </span>
                  )}
                  <button
                    type="button"
                    className="vexa-emerald-btn"
                    onClick={handleSaveMemoryClick}
                  >
                    Save Instructions
                  </button>
                </div>

                <div className="vexa-setting-divider" />

                {/* VEXA Gems */}
                <div className="vexa-section-head">
                  <div>
                    <h4 className="vexa-subhead">VEXA Gems</h4>
                    <p className="vexa-setting-desc">
                      Click a Gem persona to activate it across your chats (click again to deactivate).
                    </p>
                  </div>
                  <button
                    type="button"
                    className="vexa-outline-btn"
                    onClick={() => setShowCreateGem((prev) => !prev)}
                  >
                    <Plus size={14} />
                    <span>Create Custom Gem</span>
                  </button>
                </div>

                {showCreateGem && (
                  <form onSubmit={handleCreateCustomGem} className="vexa-import-box animate-fade-in">
                    <input
                      type="text"
                      value={newGemName}
                      onChange={(e) => setNewGemName(e.target.value)}
                      placeholder="Gem Name (e.g., System Design Mentor)"
                      className="vexa-input"
                      required
                    />
                    <input
                      type="text"
                      value={newGemDesc}
                      onChange={(e) => setNewGemDesc(e.target.value)}
                      placeholder="Short description"
                      className="vexa-input"
                    />
                    <textarea
                      rows={3}
                      value={newGemPrompt}
                      onChange={(e) => setNewGemPrompt(e.target.value)}
                      placeholder="System prompt instructions for this Gem..."
                      className="vexa-textarea"
                      required
                    />
                    <div className="vexa-inline-actions">
                      <button
                        type="button"
                        className="vexa-ghost-small"
                        onClick={() => setShowCreateGem(false)}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="vexa-emerald-btn">
                        Save Gem
                      </button>
                    </div>
                  </form>
                )}

                <div className="vexa-gems-list">
                  {allGems.map((gem) => {
                    const isSelected = activeGemId === gem.id;
                    return (
                      <div
                        key={gem.id}
                        className={`vexa-gem-card ${isSelected ? "active" : ""}`}
                        onClick={() => handleSelectGem(gem.id)}
                      >
                        <div className="vexa-gem-left">
                          <div className={`vexa-gem-icon ${isSelected ? "active" : ""}`}>
                            <Gem size={15} />
                          </div>
                          <div className="vexa-gem-meta">
                            <div className="vexa-gem-title-row">
                              <span className="vexa-gem-name">{gem.name}</span>
                              {isSelected && <span className="vexa-active-tag">Active</span>}
                            </div>
                            <span className="vexa-gem-desc">{gem.description}</span>
                          </div>
                        </div>

                        {!gem.isBuiltIn && (
                          <button
                            type="button"
                            className="vexa-gem-delete"
                            title="Delete custom Gem"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteCustomGem(gem.id);
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB 3: SPEECH & VOICE */}
            {activeTab === "speech" && (
              <div className="vexa-tab-panel">
                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <label htmlFor="vexa-voice-select" className="vexa-setting-label">
                      Neural TTS Voice
                    </label>
                    <p className="vexa-setting-desc">
                      Used when reading AI responses aloud or in Auto-Read mode.
                    </p>
                  </div>
                  <select
                    id="vexa-voice-select"
                    value={voiceSettings?.voice || "ta-IN"}
                    onChange={(e) =>
                      onUpdateVoiceSettings?.({
                        ...voiceSettings,
                        voice: e.target.value
                      })
                    }
                    className="vexa-setting-select"
                  >
                    <option value="ta-IN">Tamil / Tanglish (Pallavi Neural)</option>
                    <option value="en-IN">English Natural</option>
                  </select>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Auto-Read AI Responses</span>
                    <p className="vexa-setting-desc">
                      Automatically speak incoming VEXA replies using your selected neural voice.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(voiceSettings?.autoRead)}
                    className={`vexa-toggle-switch ${voiceSettings?.autoRead ? "on" : ""}`}
                    onClick={() =>
                      onUpdateVoiceSettings?.({
                        ...voiceSettings,
                        autoRead: !voiceSettings?.autoRead
                      })
                    }
                  >
                    <span className="vexa-toggle-thumb" />
                  </button>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <label htmlFor="vexa-voice-speed-select" className="vexa-setting-label">
                      Speaking Speed
                    </label>
                    <p className="vexa-setting-desc">
                      Controls playback pace for both neural TTS and browser voice fallback.
                    </p>
                  </div>
                  <select
                    id="vexa-voice-speed-select"
                    value={String(voiceSettings?.speed || 1.0)}
                    onChange={(e) =>
                      onUpdateVoiceSettings?.({
                        ...voiceSettings,
                        speed: Number(e.target.value)
                      })
                    }
                    className="vexa-setting-select"
                  >
                    <option value="0.9">0.9x</option>
                    <option value="1">1.0x Normal</option>
                    <option value="1.15">1.15x</option>
                    <option value="1.25">1.25x</option>
                  </select>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Hands-Free Voice Barge-In</span>
                    <p className="vexa-setting-desc">
                      Automatically interrupt VEXA and start listening whenever you speak during Live Voice Mode.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={voiceSettings?.bargeIn !== false}
                    className={`vexa-toggle-switch ${voiceSettings?.bargeIn !== false ? "on" : ""}`}
                    onClick={() =>
                      onUpdateVoiceSettings?.({
                        ...voiceSettings,
                        bargeIn: voiceSettings?.bargeIn === false
                      })
                    }
                  >
                    <span className="vexa-toggle-thumb" />
                  </button>
                </div>
              </div>
            )}

            {/* TAB 4: DATA CONTROLS */}
            {activeTab === "data" && (
              <div className="vexa-tab-panel">
                {/* Daily Usage Meter */}
                <div className="vexa-usage-card">
                  <div className="vexa-usage-top">
                    <span className="vexa-setting-label">Daily Activity & Usage</span>
                    <span className="vexa-usage-count">
                      {dailyUsageCount} / {dailyLimit} prompts today ({getTodayDateKey()})
                    </span>
                  </div>
                  <div className="vexa-usage-track">
                    <div className="vexa-usage-fill" style={{ width: `${usagePct}%` }} />
                  </div>
                </div>

                <div className="vexa-setting-divider" />

                {/* Shared Public Links */}
                <div className="vexa-section-head">
                  <div>
                    <h4 className="vexa-subhead">Shared Public Links</h4>
                    <p className="vexa-setting-desc">
                      Manage read-only snapshot links you&apos;ve created.
                    </p>
                  </div>
                  {activeConversation && (
                    <button
                      type="button"
                      className="vexa-outline-btn"
                      onClick={() => onCreateShareLink?.(activeConversation)}
                    >
                      <Link2 size={14} />
                      <span>Share Current Chat</span>
                    </button>
                  )}
                </div>

                {sharedLinks.length === 0 ? (
                  <div className="vexa-empty-box">
                    No active shared links for this account.
                  </div>
                ) : (
                  <div className="vexa-links-list">
                    {sharedLinks.map((link) => (
                      <div key={link.id} className="vexa-link-row">
                        <div className="vexa-link-meta">
                          <span className="vexa-link-title">{link.title}</span>
                          <span className="vexa-link-sub">
                            {new Date(link.createdAt).toLocaleDateString()} • {link.url}
                          </span>
                        </div>
                        <div className="vexa-link-actions">
                          <button
                            type="button"
                            className="vexa-icon-action"
                            onClick={() => handleCopyShareLink(link)}
                            title="Copy share URL"
                          >
                            {copiedLinkId === link.id ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                          <button
                            type="button"
                            className="vexa-revoke-btn"
                            onClick={() => onRevokeShareLink?.(link.id)}
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="vexa-setting-divider" />

                {/* Export & Clear */}
                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Export All Chats (JSON)</span>
                    <p className="vexa-setting-desc">
                      Download your {conversations.length} private conversation(s) as JSON.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="vexa-outline-btn"
                    onClick={handleExportAllChats}
                  >
                    <Download size={14} />
                    <span>Export JSON</span>
                  </button>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Clear All Chats</span>
                    <p className="vexa-setting-desc">
                      Permanently remove all conversations for this account.
                    </p>
                  </div>
                  {confirmClearChats ? (
                    <div className="vexa-inline-actions">
                      <button
                        type="button"
                        className="vexa-ghost-small"
                        onClick={() => setConfirmClearChats(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="vexa-danger-btn"
                        onClick={() => {
                          onClearAllChats?.();
                          setConfirmClearChats(false);
                        }}
                      >
                        Confirm Delete
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="vexa-danger-btn"
                      onClick={() => setConfirmClearChats(true)}
                      disabled={conversations.length === 0}
                    >
                      <Trash2 size={14} />
                      <span>Clear All</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* TAB 5: ACCOUNT & SECURITY */}
            {activeTab === "account" && (
              <div className="vexa-tab-panel">
                <div className="vexa-account-card">
                  <div className="vexa-account-avatar">
                    {(user?.displayName || user?.email || "V").charAt(0).toUpperCase()}
                  </div>
                  <div className="vexa-account-details">
                    <span className="vexa-account-name">
                      {user?.displayName || user?.email?.split("@")[0] || "VEXA User"}
                    </span>
                    <span className="vexa-account-email">{user?.email}</span>
                    <div className="vexa-account-badges">
                      <span className="vexa-verified-pill">
                        <ShieldCheck size={12} />
                        <span>{getProviderStatusLabel(user)}</span>
                      </span>
                      <span className="vexa-uid-badge" title={user?.uid}>
                        UID: {user?.uid?.slice(0, 14)}…
                      </span>
                    </div>
                  </div>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Full User Identifier</span>
                    <p className="vexa-setting-desc vexa-mono-text">{user?.uid}</p>
                  </div>
                </div>

                <div className="vexa-setting-divider" />

                <div className="vexa-setting-row">
                  <div className="vexa-setting-info">
                    <span className="vexa-setting-label">Session Control</span>
                    <p className="vexa-setting-desc">
                      Sign out and wipe local in-memory state from this browser session.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="vexa-danger-btn"
                    onClick={() => {
                      onClose?.();
                      onLogout?.();
                    }}
                  >
                    <LogOut size={14} />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

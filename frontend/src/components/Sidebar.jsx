import React, { useState, useRef, useEffect } from "react";
import {
  Plus, MessageSquare, Trash2, Edit2, Check, X, Moon, Sun,
  PanelLeftClose, Search, Pin, PinOff, Sparkles, GraduationCap,
  Code2, Bookmark, ChevronRight, LogOut, Lightbulb, Gem,
  Activity, Sliders, ChevronUp, Star
} from "lucide-react";
import { getTranslation } from "../i18n/translations";

const WORKSPACES = [
  {
    id: "general",
    label: "General Chat",
    badge: "Multi-Model",
    icon: Sparkles,
    color: "#10b981",
    desc: "Llama 3.3, Gemini & GPT-OSS"
  },
  {
    id: "study",
    label: "Anna Univ Study Agent",
    badge: "2M / 16M",
    icon: GraduationCap,
    color: "#06b6d4",
    desc: "CSE Syllabus & Tanglish Notes"
  },
  {
    id: "dsa",
    label: "Placement & DSA Coach",
    badge: "Code & Apti",
    icon: Code2,
    color: "#f59e0b",
    desc: "Algorithms, Java/Python & Tricks"
  },
  {
    id: "vault",
    label: "Prompt Vault",
    badge: "Quick 1-Click",
    icon: Bookmark,
    color: "#8b5cf6",
    desc: "Curated templates & formulas"
  }
];

const PROMPT_TEMPLATES = [
  {
    title: "16-Mark Exam Answer",
    category: "Anna University",
    prompt: "Provide a comprehensive 16-mark structured answer for [TOPIC]. Include: 1) Definition & Overview, 2) Key Principles/Architecture, 3) Step-by-Step Working with Mermaid Diagram placeholder, 4) Real-world Example, 5) Advantages & Limitations, 6) Summary Table."
  },
  {
    title: "10 Part-A 2-Mark Q&As",
    category: "Anna University",
    prompt: "Generate 10 high-frequency Anna University Part-A (2-mark) questions with crisp, point-wise 2-line answers for the topic: [TOPIC]."
  },
  {
    title: "Explain in Tanglish",
    category: "Study & Concepts",
    prompt: "Explain [TOPIC] in friendly, simple Tanglish (Tamil + English) using real-world everyday analogies, so anyone can understand the core intuition easily."
  },
  {
    title: "Optimize Code & Big-O",
    category: "DSA & Placement",
    prompt: "Analyze the following code for time and space complexity. Optimize it to the most efficient Big-O runtime and explain the trade-offs:\n\n```\n// Paste code here\n```"
  },
  {
    title: "Placement Mock Interview",
    category: "DSA & Placement",
    prompt: "Act as a Senior Tech Interviewer at a top product company. Ask me 3 progressive technical questions on [TOPIC / DATA STRUCTURE], evaluate my responses, and suggest optimal edge cases."
  },
  {
    title: "Debug & Fix Error",
    category: "Engineering",
    prompt: "Analyze the following error stack trace and snippet. Explain why it occurs and provide the exact production-ready fix:\n\n```\n// Paste error and code\n```"
  }
];

export default function Sidebar({
  conversations,
  currentConversationId,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  onTogglePinConversation,
  onNewChat,
  onClearAll,
  onLogout,
  theme,
  onToggleTheme,
  isOpen,
  onClose,
  user,
  activeWorkspace = "general",
  onSelectWorkspace,
  onSelectPromptTemplate,
  onOpenSettings,
  onOpenFeedback,
  uiLanguage = "auto"
}) {
  const t = (key) => getTranslation(uiLanguage, key);
  const [editingId, setEditingId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [showPromptVault, setShowPromptVault] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const accountMenuRef = useRef(null);

  useEffect(() => {
    if (!showAccountMenu) return;
    const handleOutside = (e) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target)) {
        setShowAccountMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === "Escape") setShowAccountMenu(false);
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [showAccountMenu]);

  const filteredConversations = conversations.filter((conv) => {
    const query = searchQuery.toLowerCase().trim();
    if (!query) return true;
    
    const titleMatches = conv.title.toLowerCase().includes(query);
    const messageMatches = conv.messages?.some((msg) =>
      msg.content.toLowerCase().includes(query)
    );
    return titleMatches || messageMatches;
  });

  const pinnedConversations = filteredConversations.filter(c => c.isPinned);
  const recentConversations = filteredConversations.filter(c => !c.isPinned);

  const handleStartRename = (e, id, currentTitle) => {
    e.stopPropagation();
    setEditingId(id);
    setEditTitle(currentTitle);
  };

  const handleSaveRename = (e, id) => {
    e.stopPropagation();
    if (editTitle.trim()) {
      onRenameConversation(id, editTitle.trim());
    }
    setEditingId(null);
  };

  const handleCancelRename = (e) => {
    e.stopPropagation();
    setEditingId(null);
  };

  const handleKeyDown = (e, id) => {
    if (e.key === "Enter") {
      handleSaveRename(e, id);
    } else if (e.key === "Escape") {
      handleCancelRename(e);
    }
  };

  const renderConversationItem = (conv) => {
    const isActive = conv.id === currentConversationId;
    const isEditing = conv.id === editingId;

    return (
      <div
        key={conv.id}
        className={`conv-item ${isActive ? "active" : ""} ${conv.isPinned ? "is-pinned" : ""}`}
        onClick={() => onSelectConversation(conv.id)}
      >
        <MessageSquare size={15} className="conv-icon" />
        
        {isEditing ? (
          <input
            type="text"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={(e) => handleSaveRename(e, conv.id)}
            onKeyDown={(e) => handleKeyDown(e, conv.id)}
            className="rename-input"
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span className="conv-title">{conv.title}</span>
        )}

        {/* Action buttons */}
        <div className="conv-actions">
          {isEditing ? (
            <>
              <button
                className="action-icon-btn check-btn"
                onClick={(e) => handleSaveRename(e, conv.id)}
                title="Save title"
              >
                <Check size={13} />
              </button>
              <button
                className="action-icon-btn cancel-btn"
                onClick={handleCancelRename}
                title="Cancel edit"
              >
                <X size={13} />
              </button>
            </>
          ) : (
            <>
              <button
                className={`action-icon-btn pin-btn ${conv.isPinned ? "active" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePinConversation?.(conv.id);
                }}
                title={conv.isPinned ? "Unpin chat" : "Pin chat to top"}
              >
                {conv.isPinned ? <PinOff size={13} /> : <Pin size={13} />}
              </button>
              <button
                className="action-icon-btn rename-btn"
                onClick={(e) => handleStartRename(e, conv.id, conv.title)}
                title="Rename chat"
              >
                <Edit2 size={13} />
              </button>
              <button
                className="action-icon-btn delete-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteConversation(conv.id);
                }}
                title="Delete chat"
              >
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const displayName = user?.displayName || (user?.email ? user.email.split("@")[0] : "Karthik Raja");
  const displayEmail = user?.email || "karthik@vexa.ai";
  const userInitial = displayName.charAt(0).toUpperCase();

  return (
    <>
      {/* Mobile / Tablet Overlay Backdrop */}
      {isOpen && <div className="sidebar-overlay" onClick={onClose} aria-label="Close sidebar overlay"></div>}

      <aside className={`sidebar ${isOpen ? "open" : "closed"}`}>
        {/* Header */}
        <div className="sidebar-header">
          <button className="new-chat-btn" onClick={onNewChat}>
            <Plus size={16} />
            <span>{t("newChat")}</span>
          </button>
          
          <button className="toggle-sidebar-btn desktop-close-btn" onClick={onClose} title="Close sidebar">
            <PanelLeftClose size={18} />
          </button>

          <button className="toggle-sidebar-btn mobile-close-btn" onClick={onClose} title="Close sidebar">
            <X size={18} />
          </button>
        </div>

        {/* Search Bar */}
        <div className="search-bar-container">
          <div className="search-input-wrapper">
            <Search size={14} className="search-icon" />
            <input
              type="text"
              placeholder={t("searchChats")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="search-input"
            />
            {searchQuery && (
              <button className="clear-search-btn" onClick={() => setSearchQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Center Body: Workspaces + Chat History */}
        <div className="sidebar-scrollable-body">
          {/* AI Workspaces Section */}
          <div className="sidebar-section workspaces-section">
            <div className="section-label-row">
              <span className="sidebar-section-label">WORKSPACES</span>
              <span className="sidebar-section-badge">4 READY</span>
            </div>

            <div className="workspaces-grid">
              {WORKSPACES.map((ws) => {
                const IconComponent = ws.icon;
                const isSelected = activeWorkspace === ws.id;

                return (
                  <button
                    key={ws.id}
                    type="button"
                    className={`workspace-item ${isSelected ? "selected" : ""}`}
                    onClick={() => {
                      if (ws.id === "vault") {
                        setShowPromptVault(prev => !prev);
                      } else {
                        onSelectWorkspace?.(ws.id);
                        if (ws.id === "dsa") {
                          onSelectPromptTemplate?.("Help me master Placement DSA and Algorithms. Ask me where to begin or choose a topic (Arrays, Dynamic Programming, Graphs, System Design)!");
                        }
                      }
                    }}
                  >
                    <div className="workspace-icon-wrap" style={{ color: ws.color, backgroundColor: `${ws.color}15` }}>
                      <IconComponent size={15} />
                    </div>
                    <div className="workspace-text-wrap">
                      <div className="workspace-top-line">
                        <span className="workspace-title">{ws.label}</span>
                        <span className="workspace-badge-tag">{ws.badge}</span>
                      </div>
                      <span className="workspace-desc">{ws.desc}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Prompt Vault Popover/Drawer */}
          {showPromptVault && (
            <div className="prompt-vault-drawer animate-fade-in">
              <div className="prompt-vault-header">
                <div className="prompt-vault-title">
                  <Lightbulb size={14} className="vault-header-icon" />
                  <span>Prompt Vault</span>
                </div>
                <button
                  type="button"
                  className="vault-close-btn"
                  onClick={() => setShowPromptVault(false)}
                >
                  <X size={13} />
                </button>
              </div>

              <div className="prompt-vault-list">
                {PROMPT_TEMPLATES.map((tmpl, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="prompt-template-card"
                    onClick={() => {
                      onSelectPromptTemplate?.(tmpl.prompt);
                      setShowPromptVault(false);
                    }}
                  >
                    <div className="template-top">
                      <span className="template-badge">{tmpl.category}</span>
                      <ChevronRight size={13} className="template-arrow" />
                    </div>
                    <span className="template-title">{tmpl.title}</span>
                    <p className="template-preview">{tmpl.prompt.slice(0, 75)}...</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="sidebar-divider"></div>

          {/* Chat History Section */}
          <div className="conversations-list-container">
            {/* Pinned Chats */}
            {pinnedConversations.length > 0 && (
              <div className="pinned-group">
                <div className="list-title">
                  <Pin size={12} className="pinned-title-icon" />
                  <span>PINNED</span>
                </div>
                <div className="conversations-list">
                  {pinnedConversations.map(renderConversationItem)}
                </div>
              </div>
            )}

            {/* Recent Chats */}
            <div className="recent-group">
              <div className="list-title">
                <span>RECENT CHATS</span>
              </div>
              {filteredConversations.length === 0 ? (
                <div className="empty-history">
                  {searchQuery ? "No matches found" : "No conversation history"}
                </div>
              ) : recentConversations.length === 0 && pinnedConversations.length > 0 ? (
                <div className="empty-history" style={{ padding: "0.75rem", fontSize: "0.8rem" }}>
                  All chats are pinned above
                </div>
              ) : (
                <div className="conversations-list">
                  {recentConversations.map(renderConversationItem)}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions & Gemini-Style Quick Menu Profile Pill */}
        <div className="sidebar-footer" ref={accountMenuRef}>
          {showAccountMenu && (
            <div className="account-quick-popover animate-fade-in" role="menu" aria-label="Account and Settings menu">
              <button
                type="button"
                className="quick-menu-item"
                onClick={() => {
                  setShowAccountMenu(false);
                  onOpenSettings?.("personalization");
                }}
              >
                <Gem size={15} className="quick-menu-icon emerald" />
                <span>VEXA Gems</span>
              </button>

              <button
                type="button"
                className="quick-menu-item"
                onClick={() => {
                  setShowAccountMenu(false);
                  onOpenSettings?.("personalization");
                }}
              >
                <Sparkles size={15} className="quick-menu-icon cyan" />
                <span>{t("personalization")}</span>
              </button>

              <button
                type="button"
                className="quick-menu-item"
                onClick={() => {
                  setShowAccountMenu(false);
                  onOpenSettings?.("data");
                }}
              >
                <Activity size={15} className="quick-menu-icon amber" />
                <span>Activity &amp; Usage</span>
              </button>

              <button
                type="button"
                className="quick-menu-item"
                onClick={() => {
                  setShowAccountMenu(false);
                  onOpenSettings?.("general");
                }}
              >
                <Sliders size={15} className="quick-menu-icon" />
                <span>{t("settings")}</span>
              </button>

              <div className="quick-menu-divider" />

              <button
                type="button"
                className="quick-menu-item logout"
                onClick={() => {
                  setShowAccountMenu(false);
                  onLogout?.();
                }}
              >
                <LogOut size={15} className="quick-menu-icon" />
                <span>Log out</span>
              </button>
            </div>
          )}

          <div className="footer-quick-actions">
            {conversations.length > 0 && (
              <button className="footer-icon-btn clear-all-btn" onClick={onClearAll} title="Clear all chats">
                <Trash2 size={15} />
              </button>
            )}

            <button
              className="footer-icon-btn theme-toggle-btn"
              onClick={onToggleTheme}
              title={theme === "light" ? "Switch to Dark theme" : "Switch to Light theme"}
              aria-label={theme === "light" ? "Switch to Dark theme" : "Switch to Light theme"}
            >
              {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
            </button>
          </div>

          <button
            type="button"
            className="sidebar-feedback-btn"
            onClick={() => onOpenFeedback?.()}
            title="Rate VEXA or send feedback"
          >
            <Star size={14} />
            <span>Feedback &amp; Rating</span>
          </button>

          {/* Clickable User Profile Pill */}
          <button
            type="button"
            className={`user-profile-card clickable ${showAccountMenu ? "menu-open" : ""}`}
            onClick={() => setShowAccountMenu((prev) => !prev)}
            aria-expanded={showAccountMenu}
            aria-haspopup="menu"
          >
            <div className="profile-avatar">{userInitial}</div>
            <div className="profile-details">
              <div className="profile-name-row">
                <span className="profile-name" title={displayEmail}>{displayName}</span>
              </div>
              <span className="profile-badge-vexa" title={displayEmail}>
                {user?.email || "VEXA v2.0 • Multi-Model"}
              </span>
            </div>
            <ChevronUp size={15} className={`profile-chevron ${showAccountMenu ? "rotated" : ""}`} />
          </button>
        </div>
      </aside>
    </>
  );
}

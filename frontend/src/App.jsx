import React, { useState, useEffect } from "react";
import Sidebar from "./components/Sidebar";
import ChatArea from "./components/ChatArea";
import SettingsModal from "./components/SettingsModal";
import { PanelLeft } from "lucide-react";
import { stopAudio } from "./utils/audioService";

import Login from "./components/Login";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { auth } from "./firebase";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";
const BACKEND_URL = `${API_BASE}/api/v1/chat`;
const GROQ_CHAT_URL = `${API_BASE}/api/groq-chat`;
const HF_CHAT_URL = `${API_BASE}/api/groq-chat`;
const STUDY_AGENT_URL = `${API_BASE}/api/study-agent`;
const HISTORY_URL = `${API_BASE}/api/v1/history`;
const SETTINGS_URL = `${API_BASE}/api/v1/settings`;

export default function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const [conversations, setConversations] = useState(() => {
    const saved = localStorage.getItem("ai_chatbot_conversations");
    return saved ? JSON.parse(saved) : [];
  });

  const [currentConversationId, setCurrentConversationId] = useState(() => {
    return localStorage.getItem("ai_chatbot_current_id") || null;
  });

  const [theme, setTheme] = useState(() => {
    return localStorage.getItem("ai_chatbot_theme") || "dark";
  });

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // AI Model States (Default to Gemini)
  const [selectedModel, setSelectedModel] = useState("gemini");
  const [activeWorkspace, setActiveWorkspace] = useState("general");
  const [externalPrompt, setExternalPrompt] = useState(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settings, setSettings] = useState({
    defaultModel: "gemini",
    apiKeys: { gemini: "", groq: "", openai: "", claude: "" }
  });

  // Fetch Settings from backend
  const fetchSettings = async () => {
    try {
      const response = await fetch(SETTINGS_URL);
      if (response.ok) {
        const data = await response.json();
        setSettings(data);
        if (data.defaultModel) {
          setSelectedModel(data.defaultModel);
        }
      }
    } catch (err) {
      console.warn("Could not load settings from backend.", err);
    }
  };

  useEffect(() => {
    fetchSettings();
  }, []);

  const handleSaveSettings = async (newSettings) => {
    try {
      const response = await fetch(SETTINGS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newSettings)
      });
      if (!response.ok) throw new Error("Failed to save settings");
      await fetchSettings();
    } catch (err) {
      console.error("Save settings error:", err);
      throw err;
    }
  };

  // Fetch history from backend on mount
  useEffect(() => {
    const fetchHistory = async () => {
      try {
        const response = await fetch(HISTORY_URL);
        if (!response.ok) throw new Error("Failed to load history");
        const data = await response.json();
        setConversations(data);
      } catch (err) {
        console.warn("Could not load history from backend. Using localStorage fallback.", err);
      }
    };
    fetchHistory();
  }, []);

  // Sync conversations to localStorage as a fallback
  useEffect(() => {
    localStorage.setItem("ai_chatbot_conversations", JSON.stringify(conversations));
  }, [conversations]);

  // Sync current conversation ID to localStorage
  useEffect(() => {
    if (currentConversationId) {
      localStorage.setItem("ai_chatbot_current_id", currentConversationId);
    } else {
      localStorage.removeItem("ai_chatbot_current_id");
    }
  }, [currentConversationId]);

  // Toggle Dark/Light mode body class
  useEffect(() => {
    if (theme === "light") {
      document.body.classList.add("light-mode");
    } else {
      document.body.classList.remove("light-mode");
    }
    localStorage.setItem("ai_chatbot_theme", theme);
  }, [theme]);

  // Backend persistence helpers
  const saveConversationToBackend = async (conversation) => {
    try {
      await fetch(HISTORY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(conversation)
      });
    } catch (err) {
      console.error("Failed to save conversation to backend:", err);
    }
  };

  const deleteConversationFromBackend = async (id) => {
    try {
      await fetch(`${HISTORY_URL}/${id}`, { method: "DELETE" });
    } catch (err) {
      console.error("Failed to delete conversation from backend:", err);
    }
  };

  const clearAllConversationsFromBackend = async () => {
    try {
      await fetch(HISTORY_URL, { method: "DELETE" });
    } catch (err) {
      console.error("Failed to clear history from backend:", err);
    }
  };

  // Get active conversation details
  const activeConversation = conversations.find(c => c.id === currentConversationId) || null;

  const speakText = (text) => {
    // Audio voice-over is available on-demand via the 'Read' button on each message bubble
  };

  // Handle sending a new message
  const handleSendMessage = async (text, attachment, modelOverride, liveWeb = true) => {
    if (!text.trim()) return;

    const isImage = attachment && attachment.mimeType?.startsWith("image/");
    const imageBase64Url = isImage
      ? (attachment.image || (attachment.data ? `data:${attachment.mimeType};base64,${attachment.data}` : null))
      : null;

    const userContent = attachment
      ? isImage
        ? (text ? text : `[Analyzing Image: ${attachment.fileName}]`)
        : `📎 **Document**: ${attachment.fileName}\n\n${text}`
      : text;

    const userMessage = {
      id: Date.now().toString(),
      role: "user",
      content: userContent,
      image: isImage ? imageBase64Url : null,
      imageName: isImage ? attachment.fileName : null,
      timestamp: new Date().toISOString()
    };

    let targetConvId = currentConversationId;
    let updatedConversations = [...conversations];
    let newConv = null;

    // 1. If starting a brand new chat
    if (!targetConvId || !conversations.some(c => c.id === targetConvId)) {
      targetConvId = Date.now().toString();
      setCurrentConversationId(targetConvId);

      newConv = {
        id: targetConvId,
        title: text.length > 30 ? text.substring(0, 30) + "..." : text,
        messages: [userMessage],
        createdAt: new Date().toISOString()
      };

      updatedConversations = [newConv, ...conversations];
      setConversations(updatedConversations);
      saveConversationToBackend(newConv);
    } else {
      // 2. Append user message to existing conversation
      let updatedConv = null;
      updatedConversations = conversations.map(c => {
        if (c.id === targetConvId) {
          updatedConv = {
            ...c,
            messages: [...c.messages, userMessage]
          };
          return updatedConv;
        }
        return c;
      });
      setConversations(updatedConversations);
      if (updatedConv) {
        saveConversationToBackend(updatedConv);
      }
    }

    setIsLoading(true);

    try {
      const activeConv = updatedConversations.find(c => c.id === targetConvId);
      const apiHistory = activeConv.messages.slice(0, -1).map(m => ({
        role: m.role,
        content: m.content
      }));

      const effectiveModel = modelOverride || selectedModel || "gemini";
      const isGroq = effectiveModel === "groq" || effectiveModel === "groq-oss" || effectiveModel === "hf" || effectiveModel === "huggingface";
      const targetEndpoint = isGroq ? GROQ_CHAT_URL : BACKEND_URL;

      let promptMessage = text;
      let payloadAttachment = null;

      if (attachment) {
        const isImage = attachment.mimeType?.startsWith("image/");
        if (isImage) {
          payloadAttachment = {
            data: attachment.data,
            mimeType: attachment.mimeType,
            fileName: attachment.fileName
          };
        } else {
          if (effectiveModel === "gemini") {
            payloadAttachment = {
              data: attachment.data,
              mimeType: attachment.mimeType,
              fileName: attachment.fileName
            };
          } else {
            promptMessage = `[Document Context: ${attachment.fileName}]\n---\nDOCUMENT TEXT:\n${attachment.extractedText || "No text extracted."}\n---\nUser Question:\n${text}`;
          }
        }
      }

      let groqModelParam = "llama-3.3-70b-versatile";
      if (effectiveModel === "groq-oss") {
        groqModelParam = "openai/gpt-oss-20b";
      } else if (effectiveModel === "groq" || effectiveModel === "groq-70b") {
        groqModelParam = "llama-3.3-70b-versatile";
      }

      const requestPayload = {
        message: promptMessage,
        history: apiHistory,
        session_id: targetConvId,
        model: isGroq ? groqModelParam : effectiveModel,
        attachment: payloadAttachment,
        image: isImage ? imageBase64Url : null,
        images: isImage && imageBase64Url ? [imageBase64Url] : [],
        liveWeb: liveWeb !== false
      };

      const response = await fetch(targetEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(requestPayload)
      });

      let data = null;
      try {
        data = await response.json();
      } catch (jsonErr) {
        data = null;
      }

      if (!response.ok) {
        const errorDetail = data?.error || data?.details || `Server error (HTTP ${response.status})`;
        throw new Error(errorDetail);
      }

      if (!data || !data.response) {
        throw new Error("Received empty response from backend server.");
      }

      speakText(data.response);

      const aiMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: data.response,
        timestamp: new Date().toISOString(),
        liveWeb: data.liveWeb || false,
        source: data.source || null,
        model: data.model || effectiveModel
      };

      setConversations(prev => {
        const target = prev.find(c => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          messages: [...target.messages, aiMessage]
        };
        saveConversationToBackend(updated);
        return prev.map(c => c.id === targetConvId ? updated : c);
      });

    } catch (error) {
      console.error("AI chat error:", error);
      const errorMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: `⚠️ **AI Service Error**\n\n${error.message || "Failed to generate AI response. Please verify your connection or model settings."}`,
        timestamp: new Date().toISOString()
      };

      setConversations(prev => {
        const target = prev.find(c => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          messages: [...target.messages, errorMessage]
        };
        saveConversationToBackend(updated);
        return prev.map(c => c.id === targetConvId ? updated : c);
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Study & Exam Prep Agent Requests
  const handleStudyAgent = async (topic, mode, attachment) => {
    if (!topic?.trim() && !attachment) return;

    const modeLabels = {
      "2-marks": "2-Mark Q&A (Part-A)",
      "16-marks": "16-Mark Q&A (Part-B/C)",
      "unit-summary": "Quick Revision Cheat Sheet",
      "tanglish-explain": "Tanglish Explanation"
    };

    const label = modeLabels[mode] || mode;
    const cleanTopic = topic?.trim() || attachment?.fileName || "CSE Topic";

    const userPrompt = attachment
      ? `🎓 **Anna University Exam Prep [${label}]**\n📌 **Topic**: ${cleanTopic}\n📎 **Attached Notes**: ${attachment.fileName}`
      : `🎓 **Anna University Exam Prep [${label}]**\n📌 **Topic**: ${cleanTopic}`;

    const userMessage = {
      id: Date.now().toString(),
      role: "user",
      content: userPrompt,
      timestamp: new Date().toISOString()
    };

    let targetConvId = currentConversationId;
    let updatedConversations = [...conversations];
    let newConv = null;

    if (!targetConvId || !conversations.some(c => c.id === targetConvId)) {
      targetConvId = Date.now().toString();
      setCurrentConversationId(targetConvId);

      newConv = {
        id: targetConvId,
        title: `[Exam Prep] ${cleanTopic.slice(0, 24)}`,
        messages: [userMessage],
        createdAt: new Date().toISOString()
      };

      updatedConversations = [newConv, ...conversations];
      setConversations(updatedConversations);
      saveConversationToBackend(newConv);
    } else {
      let updatedConv = null;
      updatedConversations = conversations.map(c => {
        if (c.id === targetConvId) {
          updatedConv = {
            ...c,
            messages: [...c.messages, userMessage]
          };
          return updatedConv;
        }
        return c;
      });
      setConversations(updatedConversations);
      if (updatedConv) {
        saveConversationToBackend(updatedConv);
      }
    }

    setIsLoading(true);

    try {
      const payloadAttachment = attachment ? {
        data: attachment.data,
        mimeType: attachment.mimeType,
        extractedText: attachment.extractedText,
        fileName: attachment.fileName
      } : null;

      const response = await fetch(STUDY_AGENT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: cleanTopic,
          mode: mode || "16-marks",
          attachment: payloadAttachment,
          model: selectedModel
        })
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Server error (${response.status})`);
      }

      const generatedNotes = data.response;
      speakText(generatedNotes);

      const aiMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: generatedNotes,
        timestamp: new Date().toISOString(),
        liveWeb: data.liveWeb || false
      };

      setConversations(prev => {
        const target = prev.find(c => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          messages: [...target.messages, aiMessage]
        };
        saveConversationToBackend(updated);
        return prev.map(c => c.id === targetConvId ? updated : c);
      });

    } catch (err) {
      console.error("Study Agent error:", err);
      const errorMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: `⚠️ **Study Agent Error**\n\n${err.message || "Failed to generate exam prep notes."}`,
        timestamp: new Date().toISOString()
      };

      setConversations(prev => {
        const target = prev.find(c => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          messages: [...target.messages, errorMessage]
        };
        saveConversationToBackend(updated);
        return prev.map(c => c.id === targetConvId ? updated : c);
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Switch conversation
  const handleSelectConversation = (id) => {
    stopAudio();
    setCurrentConversationId(id);
    setIsMobileSidebarOpen(false);
  };

  // Delete conversation
  const handleDeleteConversation = (id) => {
    stopAudio();
    const filtered = conversations.filter(c => c.id !== id);
    setConversations(filtered);
    deleteConversationFromBackend(id);

    if (currentConversationId === id) {
      setCurrentConversationId(filtered.length > 0 ? filtered[0].id : null);
    }
  };

  // Rename conversation
  const handleRenameConversation = (id, newTitle) => {
    setConversations(prev => {
      const target = prev.find(c => c.id === id);
      if (!target) return prev;
      const updated = { ...target, title: newTitle };
      saveConversationToBackend(updated);
      return prev.map(c => c.id === id ? updated : c);
    });
  };

  // Toggle pin conversation
  const handleTogglePinConversation = (id) => {
    setConversations(prev => {
      const target = prev.find(c => c.id === id);
      if (!target) return prev;
      const updated = { ...target, isPinned: !target.isPinned };
      saveConversationToBackend(updated);
      return prev.map(c => c.id === id ? updated : c);
    });
  };

  // Start a new blank chat
  const handleNewChat = () => {
    stopAudio();
    setCurrentConversationId(null);
    setIsMobileSidebarOpen(false);
  };

  // Clear all chats from history
  const handleClearAll = () => {
    if (window.confirm("Are you sure you want to clear your entire chat history? This cannot be undone.")) {
      setConversations([]);
      setCurrentConversationId(null);
      clearAllConversationsFromBackend();
    }
  };

  if (authLoading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", color: "var(--text-main)" }}>
        Loading VEXA...
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  return (
    <div className="app-container">
      {/* Sidebar */}
      <Sidebar
        conversations={conversations}
        currentConversationId={currentConversationId}
        onSelectConversation={handleSelectConversation}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
        onTogglePinConversation={handleTogglePinConversation}
        onNewChat={handleNewChat}
        onClearAll={handleClearAll}
        onLogout={handleLogout}
        theme={theme}
        onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
        isOpen={isMobileSidebarOpen}
        onClose={() => {
          setIsMobileSidebarOpen(false);
          setIsSidebarCollapsed(true);
        }}
        user={user}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={(ws) => {
          setActiveWorkspace(ws);
          setIsMobileSidebarOpen(false);
        }}
        onSelectPromptTemplate={(template) => {
          setExternalPrompt(template);
          setIsMobileSidebarOpen(false);
        }}
      />

      {/* Floating open sidebar button on desktop when sidebar is collapsed */}
      {isSidebarCollapsed && (
        <button
          className="open-sidebar-btn desktop-only"
          onClick={() => setIsSidebarCollapsed(false)}
          title="Open sidebar"
        >
          <PanelLeft size={18} />
        </button>
      )}

      {/* Main Chat Panel */}
      <ChatArea
        conversation={activeConversation}
        onSendMessage={handleSendMessage}
        isLoading={isLoading}
        onToggleSidebar={() => {
          if (window.innerWidth <= 768) {
            setIsMobileSidebarOpen(!isMobileSidebarOpen);
          } else {
            setIsSidebarCollapsed(!isSidebarCollapsed);
          }
        }}
        isSidebarOpen={!isSidebarCollapsed}
        activeModel={selectedModel}
        onChangeModel={setSelectedModel}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onStudyAgent={handleStudyAgent}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={setActiveWorkspace}
        externalPrompt={externalPrompt}
        onClearExternalPrompt={() => setExternalPrompt(null)}
      />

      {/* Glassmorphic Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onSave={handleSaveSettings}
      />

      <style dangerouslySetInnerHTML={{
        __html: `
        .open-sidebar-btn {
          position: absolute;
          top: 11px;
          left: 12px;
          width: 38px;
          height: 38px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 10px;
          border: 1px solid var(--border-color);
          background-color: var(--bg-sidebar);
          color: var(--text-muted);
          z-index: 40;
        }
        .open-sidebar-btn:hover {
          color: var(--text-main);
          background-color: var(--bg-surface-hover);
        }
        
        .desktop-only {
          display: flex;
        }
        
        @media (min-width: 769px) {
          .sidebar {
            display: ${isSidebarCollapsed ? "none" : "flex"};
          }
          .chat-area {
            margin-left: 0;
          }
          
          .menu-btn {
            display: ${isSidebarCollapsed ? "flex" : "none"} !important;
          }
        }
        
        @media (max-width: 768px) {
          .desktop-only {
            display: none !important;
          }
          .menu-btn {
            display: flex !important;
          }
        }
      `}} />
    </div>
  );
}

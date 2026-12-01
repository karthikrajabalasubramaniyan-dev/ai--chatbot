import React, { useState, useEffect, useRef } from "react";
import Sidebar from "./components/Sidebar";
import ChatArea from "./components/ChatArea";
import SettingsModal from "./components/SettingsModal";
import { stopAudio } from "./utils/audioService";

import Login from "./components/Login";
import { onAuthStateChanged, signOut } from "firebase/auth";
import {
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  where,
  writeBatch
} from "firebase/firestore";
import { auth, db, reload } from "./firebase";

const TRUSTED_OAUTH_PROVIDERS = ["google.com", "microsoft.com", "github.com"];

function isUserVerified(currentUser) {
  if (!currentUser) return false;
  if (currentUser.emailVerified === true) return true;
  return Boolean(
    currentUser.providerData?.some((provider) =>
      TRUSTED_OAUTH_PROVIDERS.includes(provider.providerId)
    )
  );
}

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";
const BACKEND_URL = `${API_BASE}/api/v1/chat`;
const GROQ_CHAT_URL = `${API_BASE}/api/groq-chat`;
const STUDY_AGENT_URL = `${API_BASE}/api/study-agent`;
const HISTORY_URL = `${API_BASE}/api/v1/history`;
const SETTINGS_URL = `${API_BASE}/api/v1/settings`;

const DEFAULT_SETTINGS = {
  defaultModel: "gemini",
  apiKeys: { gemini: "", groq: "", openai: "", claude: "" }
};

function getUserStorageKeys(uid) {
  return {
    conversations: `vexa_conversations_${uid}`,
    currentId: `vexa_current_id_${uid}`,
    pinned: `vexa_pinned_${uid}`,
    settings: `vexa_settings_${uid}`,
    theme: `vexa_theme_${uid}`
  };
}

function getAuthHeaders(uid) {
  return {
    "Content-Type": "application/json",
    "X-User-Id": uid
  };
}

function readScopedJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authVersion, setAuthVersion] = useState(0);

  const [conversations, setConversations] = useState([]);
  const [pinnedIds, setPinnedIds] = useState([]);
  const [currentConversationId, setCurrentConversationId] = useState(null);
  const [theme, setTheme] = useState("dark");

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  // AI Model States (Default to Gemini)
  const [selectedModel, setSelectedModel] = useState("gemini");
  const [activeWorkspace, setActiveWorkspace] = useState("general");
  const [externalPrompt, setExternalPrompt] = useState(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  const activeUidRef = useRef(null);
  const hydratedUidRef = useRef(null);

  const resetInMemoryUserState = () => {
    stopAudio();
    hydratedUidRef.current = null;
    setConversations([]);
    setPinnedIds([]);
    setCurrentConversationId(null);
    setSelectedModel("gemini");
    setActiveWorkspace("general");
    setExternalPrompt(null);
    setIsSettingsOpen(false);
    setIsLoading(false);
    setSettings(DEFAULT_SETTINGS);
  };

  const handleLogout = async () => {
    resetInMemoryUserState();
    activeUidRef.current = null;
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      if (currentUser && !isUserVerified(currentUser)) {
        try {
          await reload(currentUser);
        } catch {
          // Ignore network errors during initial reload check
        }
      }

      const resolvedUser = auth.currentUser || currentUser;
      const nextUid =
        resolvedUser && isUserVerified(resolvedUser) ? resolvedUser.uid : null;

      if (activeUidRef.current !== nextUid) {
        // Immediately wipe previous user's in-memory state before loading new user
        resetInMemoryUserState();
        activeUidRef.current = nextUid;
      }

      setUser(resolvedUser);
      setAuthVersion((v) => v + 1);
      setAuthLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const verifiedUid =
    (auth.currentUser || user) && isUserVerified(auth.currentUser || user)
      ? (auth.currentUser || user).uid
      : null;

  // Fetch private Settings scoped strictly to verifiedUid
  const fetchSettingsForUser = async (uid) => {
    if (!uid) return;
    try {
      const response = await fetch(
        `${SETTINGS_URL}?userId=${encodeURIComponent(uid)}`,
        {
          headers: getAuthHeaders(uid)
        }
      );
      if (!response.ok) return;
      const data = await response.json();
      if (activeUidRef.current !== uid) return;

      const scopedSettings = {
        defaultModel: data.defaultModel || "gemini",
        apiKeys: {
          gemini: data.apiKeys?.gemini || "",
          groq: data.apiKeys?.groq || "",
          openai: data.apiKeys?.openai || "",
          claude: data.apiKeys?.claude || ""
        }
      };
      setSettings(scopedSettings);
      if (scopedSettings.defaultModel) {
        setSelectedModel(scopedSettings.defaultModel);
      }
      localStorage.setItem(
        getUserStorageKeys(uid).settings,
        JSON.stringify(scopedSettings)
      );
    } catch (err) {
      console.warn("Could not load user settings from backend.", err);
    }
  };

  // Load strictly isolated per-user data whenever verifiedUid changes
  useEffect(() => {
    if (!verifiedUid) {
      resetInMemoryUserState();
      return;
    }

    let cancelled = false;
    activeUidRef.current = verifiedUid;
    resetInMemoryUserState();

    const keys = getUserStorageKeys(verifiedUid);

    // 1. Hydrate immediately from this user's own uid-scoped localStorage
    const savedTheme = localStorage.getItem(keys.theme);
    setTheme(savedTheme === "light" ? "light" : "dark");

    const savedPinned = readScopedJson(keys.pinned, []);
    const normalizedPinned = Array.isArray(savedPinned) ? savedPinned : [];
    setPinnedIds(normalizedPinned);

    const savedSettings = readScopedJson(keys.settings, null);
    if (savedSettings && typeof savedSettings === "object") {
      setSettings({
        defaultModel: savedSettings.defaultModel || "gemini",
        apiKeys: { ...DEFAULT_SETTINGS.apiKeys, ...(savedSettings.apiKeys || {}) }
      });
      if (savedSettings.defaultModel) {
        setSelectedModel(savedSettings.defaultModel);
      }
    }

    const savedConvs = readScopedJson(keys.conversations, []);
    const scopedLocalConvs = Array.isArray(savedConvs)
      ? savedConvs
          .filter((c) => c && c.id && (!c.userId || c.userId === verifiedUid))
          .map((c) => ({
            ...c,
            userId: verifiedUid,
            isPinned: c.isPinned || normalizedPinned.includes(c.id)
          }))
      : [];
    setConversations(scopedLocalConvs);

    const savedCurrentId = localStorage.getItem(keys.currentId);
    if (savedCurrentId && scopedLocalConvs.some((c) => c.id === savedCurrentId)) {
      setCurrentConversationId(savedCurrentId);
    } else {
      setCurrentConversationId(null);
    }

    hydratedUidRef.current = verifiedUid;

    // 2. Fetch authoritative per-user history & settings from backend and Firestore
    const loadRemoteUserData = async () => {
      await fetchSettingsForUser(verifiedUid);
      if (cancelled || activeUidRef.current !== verifiedUid) return;

      let loadedHistory = null;

      try {
        const response = await fetch(
          `${HISTORY_URL}?userId=${encodeURIComponent(verifiedUid)}`,
          { headers: getAuthHeaders(verifiedUid) }
        );
        if (response.ok) {
          const data = await response.json();
          if (Array.isArray(data)) {
            loadedHistory = data.filter(
              (c) => c && c.id && (!c.userId || c.userId === verifiedUid)
            );
          }
        }
      } catch (err) {
        console.warn("Backend history fetch fallback to local/Firestore.", err);
      }

      // Also query Firestore strictly under users/${uid}/conversations filtered by userId == uid
      try {
        const convQuery = query(
          collection(db, "users", verifiedUid, "conversations"),
          where("userId", "==", verifiedUid)
        );
        const snapshot = await getDocs(convQuery);
        if (!snapshot.empty) {
          const firestoreConvs = snapshot.docs.map((docSnap) => ({
            id: docSnap.id,
            ...docSnap.data(),
            userId: verifiedUid
          }));
          if (!loadedHistory || loadedHistory.length === 0) {
            loadedHistory = firestoreConvs;
          }
        }
      } catch {
        // Firestore offline or rules unavailable — backend & scoped localStorage handle persistence
      }

      if (cancelled || activeUidRef.current !== verifiedUid) return;

      if (loadedHistory) {
        const merged = loadedHistory.map((c) => ({
          ...c,
          userId: verifiedUid,
          isPinned: Boolean(c.isPinned || normalizedPinned.includes(c.id))
        }));
        setConversations(merged);
        setPinnedIds(merged.filter((c) => c.isPinned).map((c) => c.id));
      }
    };

    loadRemoteUserData();

    return () => {
      cancelled = true;
    };
  }, [verifiedUid]);

  // Persist user conversations strictly under vexa_conversations_${verifiedUid}
  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    const keys = getUserStorageKeys(verifiedUid);
    localStorage.setItem(keys.conversations, JSON.stringify(conversations));
  }, [conversations, verifiedUid]);

  // Persist pinned conversation IDs strictly under vexa_pinned_${verifiedUid}
  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    const keys = getUserStorageKeys(verifiedUid);
    localStorage.setItem(keys.pinned, JSON.stringify(pinnedIds));
  }, [pinnedIds, verifiedUid]);

  // Persist active conversation ID strictly under vexa_current_id_${verifiedUid}
  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    const keys = getUserStorageKeys(verifiedUid);
    if (currentConversationId) {
      localStorage.setItem(keys.currentId, currentConversationId);
    } else {
      localStorage.removeItem(keys.currentId);
    }
  }, [currentConversationId, verifiedUid]);

  // Toggle Dark/Light mode body class & persist under uid if logged in
  useEffect(() => {
    if (theme === "light") {
      document.body.classList.add("light-mode");
    } else {
      document.body.classList.remove("light-mode");
    }
    if (verifiedUid && hydratedUidRef.current === verifiedUid) {
      localStorage.setItem(getUserStorageKeys(verifiedUid).theme, theme);
    }
  }, [theme, verifiedUid]);

  const handleSaveSettings = async (newSettings) => {
    if (!verifiedUid) throw new Error("User authentication required");
    try {
      const response = await fetch(SETTINGS_URL, {
        method: "POST",
        headers: getAuthHeaders(verifiedUid),
        body: JSON.stringify({ ...newSettings, userId: verifiedUid })
      });
      if (!response.ok) throw new Error("Failed to save settings");
      await fetchSettingsForUser(verifiedUid);
    } catch (err) {
      console.error("Save settings error:", err);
      throw err;
    }
  };

  // Per-user Firestore & Backend persistence helpers
  const saveConversationToFirestore = async (uid, conversation) => {
    try {
      const sanitizedMessages = (conversation.messages || []).map((m) => {
        const copy = { ...m };
        // Guard Firestore 1MB document limit for large inline base64 images
        if (copy.image && copy.image.length > 250000) {
          copy.image = null;
        }
        return copy;
      });
      await setDoc(
        doc(db, "users", uid, "conversations", conversation.id),
        {
          ...conversation,
          messages: sanitizedMessages,
          userId: uid,
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    } catch {
      // Ignore Firestore write error if offline or rules disallow client writes
    }
  };

  const saveConversationToBackend = async (conversation, uid = verifiedUid) => {
    if (!uid) return;
    const scopedConv = { ...conversation, userId: uid };
    try {
      await fetch(HISTORY_URL, {
        method: "POST",
        headers: getAuthHeaders(uid),
        body: JSON.stringify(scopedConv)
      });
    } catch (err) {
      console.error("Failed to save conversation to backend:", err);
    }
    saveConversationToFirestore(uid, scopedConv);
  };

  const deleteConversationFromBackend = async (id, uid = verifiedUid) => {
    if (!uid) return;
    try {
      await fetch(`${HISTORY_URL}/${id}?userId=${encodeURIComponent(uid)}`, {
        method: "DELETE",
        headers: getAuthHeaders(uid),
        body: JSON.stringify({ userId: uid })
      });
    } catch (err) {
      console.error("Failed to delete conversation from backend:", err);
    }
    try {
      await deleteDoc(doc(db, "users", uid, "conversations", id));
    } catch {
      // Ignore Firestore delete error if unavailable
    }
  };

  const clearAllConversationsFromBackend = async (uid = verifiedUid) => {
    if (!uid) return;
    try {
      await fetch(`${HISTORY_URL}?userId=${encodeURIComponent(uid)}`, {
        method: "DELETE",
        headers: getAuthHeaders(uid),
        body: JSON.stringify({ userId: uid })
      });
    } catch (err) {
      console.error("Failed to clear history from backend:", err);
    }
    try {
      const convQuery = query(
        collection(db, "users", uid, "conversations"),
        where("userId", "==", uid)
      );
      const snap = await getDocs(convQuery);
      if (!snap.empty) {
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    } catch {
      // Ignore Firestore clear error if unavailable
    }
  };

  // Get active conversation details
  const activeConversation =
    conversations.find((c) => c.id === currentConversationId) || null;

  // Handle sending a new message
  const handleSendMessage = async (
    text,
    attachment,
    modelOverride,
    liveWeb = true
  ) => {
    if (!text.trim() || !verifiedUid) return;
    const requestUid = verifiedUid;

    const isImage = attachment && attachment.mimeType?.startsWith("image/");
    const imageBase64Url = isImage
      ? attachment.image ||
        (attachment.data
          ? `data:${attachment.mimeType};base64,${attachment.data}`
          : null)
      : null;

    const userContent = attachment
      ? isImage
        ? text
          ? text
          : `[Analyzing Image: ${attachment.fileName}]`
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

    if (!targetConvId || !conversations.some((c) => c.id === targetConvId)) {
      targetConvId = Date.now().toString();
      setCurrentConversationId(targetConvId);

      newConv = {
        id: targetConvId,
        userId: requestUid,
        title: text.length > 30 ? text.substring(0, 30) + "..." : text,
        messages: [userMessage],
        createdAt: new Date().toISOString()
      };

      updatedConversations = [newConv, ...conversations];
      setConversations(updatedConversations);
      saveConversationToBackend(newConv, requestUid);
    } else {
      let updatedConv = null;
      updatedConversations = conversations.map((c) => {
        if (c.id === targetConvId) {
          updatedConv = {
            ...c,
            userId: requestUid,
            messages: [...c.messages, userMessage]
          };
          return updatedConv;
        }
        return c;
      });
      setConversations(updatedConversations);
      if (updatedConv) {
        saveConversationToBackend(updatedConv, requestUid);
      }
    }

    setIsLoading(true);

    try {
      const activeConv = updatedConversations.find((c) => c.id === targetConvId);
      const apiHistory = activeConv.messages.slice(0, -1).map((m) => ({
        role: m.role,
        content: m.content
      }));

      const effectiveModel = modelOverride || selectedModel || "gemini";
      const isGroq =
        effectiveModel === "groq" ||
        effectiveModel === "groq-oss" ||
        effectiveModel === "hf" ||
        effectiveModel === "huggingface";
      const targetEndpoint = isGroq ? GROQ_CHAT_URL : BACKEND_URL;

      let promptMessage = text;
      let payloadAttachment = null;

      if (attachment) {
        if (isImage) {
          payloadAttachment = {
            data: attachment.data,
            mimeType: attachment.mimeType,
            fileName: attachment.fileName
          };
        } else if (effectiveModel === "gemini") {
          payloadAttachment = {
            data: attachment.data,
            mimeType: attachment.mimeType,
            fileName: attachment.fileName
          };
        } else {
          promptMessage = `[Document Context: ${attachment.fileName}]\n---\nDOCUMENT TEXT:\n${attachment.extractedText || "No text extracted."}\n---\nUser Question:\n${text}`;
        }
      }

      let groqModelParam = "llama-3.3-70b-versatile";
      if (effectiveModel === "groq-oss") {
        groqModelParam = "openai/gpt-oss-20b";
      } else if (effectiveModel === "groq" || effectiveModel === "groq-70b") {
        groqModelParam = "llama-3.3-70b-versatile";
      }

      const requestPayload = {
        userId: requestUid,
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
        headers: getAuthHeaders(requestUid),
        body: JSON.stringify(requestPayload)
      });

      if (activeUidRef.current !== requestUid) return;

      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (!response.ok) {
        const errorDetail =
          data?.error || data?.details || `Server error (HTTP ${response.status})`;
        throw new Error(errorDetail);
      }

      if (!data || !data.response) {
        throw new Error("Received empty response from backend server.");
      }

      const aiMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: data.response,
        timestamp: new Date().toISOString(),
        liveWeb: data.liveWeb || false,
        source: data.source || null,
        model: data.model || effectiveModel
      };

      setConversations((prev) => {
        const target = prev.find((c) => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          userId: requestUid,
          messages: [...target.messages, aiMessage]
        };
        saveConversationToBackend(updated, requestUid);
        return prev.map((c) => (c.id === targetConvId ? updated : c));
      });
    } catch (error) {
      if (activeUidRef.current !== requestUid) return;
      console.error("AI chat error:", error);
      const errorMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: `⚠️ **AI Service Error**\n\n${error.message || "Failed to generate AI response. Please verify your connection or model settings."}`,
        timestamp: new Date().toISOString()
      };

      setConversations((prev) => {
        const target = prev.find((c) => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          userId: requestUid,
          messages: [...target.messages, errorMessage]
        };
        saveConversationToBackend(updated, requestUid);
        return prev.map((c) => (c.id === targetConvId ? updated : c));
      });
    } finally {
      if (activeUidRef.current === requestUid) {
        setIsLoading(false);
      }
    }
  };

  // Handle Study & Exam Prep Agent Requests
  const handleStudyAgent = async (topic, mode, attachment) => {
    if ((!topic?.trim() && !attachment) || !verifiedUid) return;
    const requestUid = verifiedUid;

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

    if (!targetConvId || !conversations.some((c) => c.id === targetConvId)) {
      targetConvId = Date.now().toString();
      setCurrentConversationId(targetConvId);

      newConv = {
        id: targetConvId,
        userId: requestUid,
        title: `[Exam Prep] ${cleanTopic.slice(0, 24)}`,
        messages: [userMessage],
        createdAt: new Date().toISOString()
      };

      updatedConversations = [newConv, ...conversations];
      setConversations(updatedConversations);
      saveConversationToBackend(newConv, requestUid);
    } else {
      let updatedConv = null;
      updatedConversations = conversations.map((c) => {
        if (c.id === targetConvId) {
          updatedConv = {
            ...c,
            userId: requestUid,
            messages: [...c.messages, userMessage]
          };
          return updatedConv;
        }
        return c;
      });
      setConversations(updatedConversations);
      if (updatedConv) {
        saveConversationToBackend(updatedConv, requestUid);
      }
    }

    setIsLoading(true);

    try {
      const payloadAttachment = attachment
        ? {
            data: attachment.data,
            mimeType: attachment.mimeType,
            extractedText: attachment.extractedText,
            fileName: attachment.fileName
          }
        : null;

      const response = await fetch(STUDY_AGENT_URL, {
        method: "POST",
        headers: getAuthHeaders(requestUid),
        body: JSON.stringify({
          userId: requestUid,
          topic: cleanTopic,
          mode: mode || "16-marks",
          attachment: payloadAttachment,
          model: selectedModel
        })
      });

      if (activeUidRef.current !== requestUid) return;

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Server error (${response.status})`);
      }

      const generatedNotes = data.response;

      const aiMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: generatedNotes,
        timestamp: new Date().toISOString(),
        liveWeb: data.liveWeb || false
      };

      setConversations((prev) => {
        const target = prev.find((c) => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          userId: requestUid,
          messages: [...target.messages, aiMessage]
        };
        saveConversationToBackend(updated, requestUid);
        return prev.map((c) => (c.id === targetConvId ? updated : c));
      });
    } catch (err) {
      if (activeUidRef.current !== requestUid) return;
      console.error("Study Agent error:", err);
      const errorMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: `⚠️ **Study Agent Error**\n\n${err.message || "Failed to generate exam prep notes."}`,
        timestamp: new Date().toISOString()
      };

      setConversations((prev) => {
        const target = prev.find((c) => c.id === targetConvId);
        if (!target) return prev;
        const updated = {
          ...target,
          userId: requestUid,
          messages: [...target.messages, errorMessage]
        };
        saveConversationToBackend(updated, requestUid);
        return prev.map((c) => (c.id === targetConvId ? updated : c));
      });
    } finally {
      if (activeUidRef.current === requestUid) {
        setIsLoading(false);
      }
    }
  };

  // Switch conversation
  const handleSelectConversation = (id) => {
    stopAudio();
    setCurrentConversationId(id);
    if (window.innerWidth < 1024) {
      setIsSidebarOpen(false);
    }
  };

  // Delete conversation
  const handleDeleteConversation = (id) => {
    stopAudio();
    const filtered = conversations.filter((c) => c.id !== id);
    setConversations(filtered);
    setPinnedIds((prev) => prev.filter((pid) => pid !== id));
    deleteConversationFromBackend(id);

    if (currentConversationId === id) {
      setCurrentConversationId(filtered.length > 0 ? filtered[0].id : null);
    }
  };

  // Rename conversation
  const handleRenameConversation = (id, newTitle) => {
    setConversations((prev) => {
      const target = prev.find((c) => c.id === id);
      if (!target) return prev;
      const updated = { ...target, title: newTitle, userId: verifiedUid };
      saveConversationToBackend(updated);
      return prev.map((c) => (c.id === id ? updated : c));
    });
  };

  // Toggle pin conversation (persisted per user uid)
  const handleTogglePinConversation = (id) => {
    setConversations((prev) => {
      const target = prev.find((c) => c.id === id);
      if (!target) return prev;
      const nextPinned = !target.isPinned;
      const updated = { ...target, isPinned: nextPinned, userId: verifiedUid };
      setPinnedIds((oldPinned) =>
        nextPinned
          ? [...new Set([...oldPinned, id])]
          : oldPinned.filter((pid) => pid !== id)
      );
      saveConversationToBackend(updated);
      return prev.map((c) => (c.id === id ? updated : c));
    });
  };

  // Start a new blank chat
  const handleNewChat = () => {
    stopAudio();
    setCurrentConversationId(null);
    if (window.innerWidth < 1024) {
      setIsSidebarOpen(false);
    }
  };

  // Clear all chats from history
  const handleClearAll = () => {
    if (
      window.confirm(
        "Are you sure you want to clear your entire chat history? This cannot be undone."
      )
    ) {
      setConversations([]);
      setPinnedIds([]);
      setCurrentConversationId(null);
      clearAllConversationsFromBackend();
    }
  };

  if (authLoading) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          color: "var(--text-main)"
        }}
      >
        Loading VEXA...
      </div>
    );
  }

  const activeUser = auth.currentUser || user;

  if (!activeUser || !isUserVerified(activeUser)) {
    return (
      <Login
        key={authVersion}
        unverifiedUser={
          activeUser && !isUserVerified(activeUser) ? activeUser : null
        }
        onVerificationUpdated={() => {
          setUser(auth.currentUser);
          setAuthVersion((v) => v + 1);
        }}
      />
    );
  }

  return (
    <div className="app-container">
      {/* Sidebar scoped by active user uid */}
      <Sidebar
        key={`sidebar-${activeUser.uid}`}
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
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        user={activeUser}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={(ws) => {
          setActiveWorkspace(ws);
          if (window.innerWidth < 1024) {
            setIsSidebarOpen(false);
          }
        }}
        onSelectPromptTemplate={(template) => {
          setExternalPrompt(template);
          if (window.innerWidth < 1024) {
            setIsSidebarOpen(false);
          }
        }}
      />

      {/* Main Chat Panel scoped by active user uid */}
      <ChatArea
        key={`chat-${activeUser.uid}`}
        userId={activeUser.uid}
        conversation={activeConversation}
        onSendMessage={handleSendMessage}
        isLoading={isLoading}
        onToggleSidebar={() => setIsSidebarOpen((prev) => !prev)}
        isSidebarOpen={isSidebarOpen}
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
        key={`settings-${activeUser.uid}`}
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onSave={handleSaveSettings}
      />
    </div>
  );
}

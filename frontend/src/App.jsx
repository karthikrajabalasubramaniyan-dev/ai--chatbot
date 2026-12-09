import React, { useState, useEffect, useRef } from "react";
import Sidebar from "./components/Sidebar";
import ChatArea from "./components/ChatArea";
import BuilderCanvas from "./components/BuilderCanvas";
import SharedChatView from "./components/SharedChatView";
import VexaSettingsModal, { DEFAULT_VEXA_GEMS } from "./components/VexaSettingsModal";
import VexaVoiceAgent from "./components/VexaVoiceAgent";
import { playNeuralTTS, stopAudio, setPreferredVoiceLang, setPreferredSpeechRate } from "./utils/audioService";
import { API_BASE, fetchApi, parseChatApiResponse } from "./utils/apiConfig";
import { detectAndExecuteAction, stripActionMarkers } from "./utils/actionExecutor";
import { extractProjectFiles } from "./utils/projectParser";
import { pickLocalProjectFolder, writeProjectFilesToFolder, downloadProjectZip } from "./utils/localFolderSync";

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
import { auth, db, reload, saveSharedChatSnapshot, deleteSharedChatSnapshot } from "./firebase";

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

const BACKEND_URL = `${API_BASE}/api/v1/chat`;
const GROQ_CHAT_URL = `${API_BASE}/api/groq-chat`;
const STUDY_AGENT_URL = `${API_BASE}/api/study-agent`;
const HISTORY_URL = `${API_BASE}/api/v1/history`;
const PERSONALIZATION_URL = `${API_BASE}/api/personalization`;

const DEFAULT_MEMORY = { aboutYou: "", responseStyle: "" };
const DEFAULT_GEMS_STATE = { activeGemId: "", customGems: [] };
const DEFAULT_VOICE_SETTINGS = { voice: "ta-IN", autoRead: false, speed: 1.0, bargeIn: true };

function getTodayDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function getUserStorageKeys(uid) {
  return {
    conversations: `vexa_conversations_${uid}`,
    currentId: `vexa_current_id_${uid}`,
    pinned: `vexa_pinned_${uid}`,
    model: `vexa_model_${uid}`,
    theme: `vexa_theme_${uid}`,
    lang: `vexa_lang_${uid}`,
    memory: `vexa_memory_${uid}`,
    gems: `vexa_gems_${uid}`,
    voice: `vexa_voice_${uid}`,
    usageToday: `vexa_usage_${uid}_${getTodayDateKey()}`,
    sharedLinks: `vexa_shared_links_${uid}`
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
  const [theme, setTheme] = useState("obsidian-emerald");
  const [preferredLanguage, setPreferredLanguage] = useState("auto");

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // AI Model & Personalization States (Default to Groq 70B)
  const [selectedModel, setSelectedModel] = useState("groq");
  const [activeWorkspace, setActiveWorkspace] = useState("general");
  const [externalPrompt, setExternalPrompt] = useState(null);
  const [memory, setMemory] = useState(DEFAULT_MEMORY);
  const [gemsState, setGemsState] = useState(DEFAULT_GEMS_STATE);
  const [voiceSettings, setVoiceSettings] = useState(DEFAULT_VOICE_SETTINGS);
  const [dailyUsageCount, setDailyUsageCount] = useState(0);
  const [sharedLinks, setSharedLinks] = useState([]);

  // VEXA Tabbed Settings Modal & Live Voice Agent States
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("general");
  const [isVoiceAgentOpen, setIsVoiceAgentOpen] = useState(false);
  const [agentMode, setAgentMode] = useState(false);

  // VEXA Builder Workspace States (Live Canvas + Direct Local Folder Sync)
  const [builderFiles, setBuilderFiles] = useState([]);
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [linkedFolderHandle, setLinkedFolderHandle] = useState(null);
  const [autoSyncFolder, setAutoSyncFolder] = useState(true);
  const [builderSyncStatus, setBuilderSyncStatus] = useState(null);

  // Public Shared Chat route & toast state
  const [routePath, setRoutePath] = useState(() => window.location.pathname || "/");
  const [isSharingChat, setIsSharingChat] = useState(false);
  const [shareToast, setShareToast] = useState("");

  useEffect(() => {
    const handlePopState = () => setRoutePath(window.location.pathname || "/");
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const activeUidRef = useRef(null);
  const hydratedUidRef = useRef(null);

  const resetInMemoryUserState = () => {
    stopAudio();
    hydratedUidRef.current = null;
    setConversations([]);
    setPinnedIds([]);
    setCurrentConversationId(null);
    setSelectedModel("groq");
    setTheme("obsidian-emerald");
    setPreferredLanguage("auto");
    setActiveWorkspace("general");
    setExternalPrompt(null);
    setMemory(DEFAULT_MEMORY);
    setGemsState(DEFAULT_GEMS_STATE);
    setVoiceSettings(DEFAULT_VOICE_SETTINGS);
    setPreferredVoiceLang(DEFAULT_VOICE_SETTINGS.voice);
    setPreferredSpeechRate(DEFAULT_VOICE_SETTINGS.speed);
    setDailyUsageCount(0);
    setSharedLinks([]);
    setIsSettingsOpen(false);
    setSettingsTab("general");
    setIsVoiceAgentOpen(false);
    setIsLoading(false);
    setBuilderFiles([]);
    setIsBuilderOpen(false);
    setLinkedFolderHandle(null);
    setBuilderSyncStatus(null);
  };

  const handleOpenBuilderCanvas = (files) => {
    if (!Array.isArray(files) || files.length === 0) return;
    setBuilderFiles(files);
    setIsBuilderOpen(true);
    setBuilderSyncStatus(null);
  };

  const handleLinkFolder = async () => {
    try {
      const handle = await pickLocalProjectFolder();
      if (!handle) return null;
      setLinkedFolderHandle(handle);
      setBuilderSyncStatus({
        type: "success",
        text: `Linked local folder "${handle.name}".`
      });
      return handle;
    } catch (err) {
      setBuilderSyncStatus({
        type: "error",
        text: err?.message || "Could not link local folder."
      });
      return null;
    }
  };

  const handleWriteProjectFiles = async (filesToWrite = builderFiles, explicitHandle = null) => {
    if (!Array.isArray(filesToWrite) || filesToWrite.length === 0) return;
    let targetHandle = explicitHandle || linkedFolderHandle;
    if (!targetHandle) {
      targetHandle = await handleLinkFolder();
      if (!targetHandle) return;
    }

    setBuilderFiles(filesToWrite);
    setIsBuilderOpen(true);
    setBuilderSyncStatus({
      type: "syncing",
      text: `Writing ${filesToWrite.length} file(s) to "${targetHandle.name}"...`
    });

    try {
      const result = await writeProjectFilesToFolder(targetHandle, filesToWrite);
      if (result.errors.length > 0) {
        setBuilderSyncStatus({
          type: "error",
          text: `Synced ${result.writtenCount} file(s); ${result.errors.length} failed (${result.errors[0].filePath}: ${result.errors[0].error}).`
        });
      } else {
        setBuilderSyncStatus({
          type: "success",
          text: `Synced ${result.writtenCount} file(s) to "${targetHandle.name}".`
        });
      }
    } catch (err) {
      setBuilderSyncStatus({
        type: "error",
        text: err?.message || "Failed to write files to folder."
      });
    }
  };

  const handleDownloadProjectZip = (filesToZip = builderFiles) => {
    if (!Array.isArray(filesToZip) || filesToZip.length === 0) return;
    downloadProjectZip(filesToZip, "vexa-project.zip");
    setBuilderSyncStatus({
      type: "success",
      text: `Downloaded ${filesToZip.length} file(s) as vexa-project.zip.`
    });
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

  // Sync personalization (memory, gems, preferredLanguage) to backend per uid
  const syncPersonalizationToBackend = async (uid, partial) => {
    if (!uid) return;
    try {
      await fetch(PERSONALIZATION_URL, {
        method: "POST",
        headers: getAuthHeaders(uid),
        body: JSON.stringify({ userId: uid, ...partial })
      });
    } catch (err) {
      console.warn("Could not sync personalization to backend:", err);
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
    const validThemes = ["obsidian-emerald", "oled-black", "slate-dark", "light"];
    setTheme(validThemes.includes(savedTheme) ? savedTheme : "obsidian-emerald");

    const savedLang = localStorage.getItem(keys.lang);
    setPreferredLanguage(savedLang || "auto");

    const savedPinned = readScopedJson(keys.pinned, []);
    const normalizedPinned = Array.isArray(savedPinned) ? savedPinned : [];
    setPinnedIds(normalizedPinned);

    const savedModel = localStorage.getItem(keys.model);
    if (savedModel) {
      setSelectedModel(savedModel);
    }

    const savedMemory = readScopedJson(keys.memory, DEFAULT_MEMORY);
    setMemory({
      aboutYou: savedMemory?.aboutYou || "",
      responseStyle: savedMemory?.responseStyle || ""
    });

    const savedGems = readScopedJson(keys.gems, DEFAULT_GEMS_STATE);
    setGemsState({
      activeGemId: savedGems?.activeGemId || "",
      customGems: Array.isArray(savedGems?.customGems) ? savedGems.customGems : []
    });

    const savedVoice = readScopedJson(keys.voice, DEFAULT_VOICE_SETTINGS);
    const resolvedVoice = {
      voice: savedVoice?.voice || "ta-IN",
      autoRead: Boolean(savedVoice?.autoRead),
      speed: Number.isFinite(Number(savedVoice?.speed)) ? Number(savedVoice.speed) : 1.0,
      bargeIn: savedVoice?.bargeIn !== false
    };
    setVoiceSettings(resolvedVoice);
    setPreferredVoiceLang(resolvedVoice.voice);
    setPreferredSpeechRate(resolvedVoice.speed);

    const savedUsage = parseInt(localStorage.getItem(keys.usageToday) || "0", 10);
    setDailyUsageCount(Number.isFinite(savedUsage) ? savedUsage : 0);

    const savedLinks = readScopedJson(keys.sharedLinks, []);
    setSharedLinks(Array.isArray(savedLinks) ? savedLinks : []);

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

    // 2. Fetch authoritative per-user history & personalization from backend and Firestore
    const loadRemoteUserData = async () => {
      try {
        const persRes = await fetch(
          `${PERSONALIZATION_URL}?userId=${encodeURIComponent(verifiedUid)}`,
          { headers: getAuthHeaders(verifiedUid) }
        );
        if (persRes.ok && !cancelled && activeUidRef.current === verifiedUid) {
          const pers = await persRes.json();
          if (pers.aboutYou || pers.responseStyle) {
            setMemory({
              aboutYou: pers.aboutYou || "",
              responseStyle: pers.responseStyle || ""
            });
          }
          if (pers.activeGemId !== undefined || Array.isArray(pers.customGems)) {
            setGemsState((prev) => ({
              activeGemId: pers.activeGemId !== undefined ? pers.activeGemId : prev.activeGemId,
              customGems: Array.isArray(pers.customGems) && pers.customGems.length > 0
                ? pers.customGems
                : prev.customGems
            }));
          }
          if (pers.preferredLanguage) {
            setPreferredLanguage(pers.preferredLanguage);
          }
        }
      } catch {
        // Offline / localStorage fallback
      }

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
        // Firestore offline or rules unavailable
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
    localStorage.setItem(
      getUserStorageKeys(verifiedUid).conversations,
      JSON.stringify(conversations)
    );
  }, [conversations, verifiedUid]);

  // Persist pinned conversation IDs strictly under vexa_pinned_${verifiedUid}
  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(
      getUserStorageKeys(verifiedUid).pinned,
      JSON.stringify(pinnedIds)
    );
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

  // Apply appearance theme classes & persist per user uid
  useEffect(() => {
    document.body.classList.remove("light-mode", "theme-oled-black", "theme-slate-dark");
    if (theme === "light") {
      document.body.classList.add("light-mode");
    } else if (theme === "oled-black") {
      document.body.classList.add("theme-oled-black");
    } else if (theme === "slate-dark") {
      document.body.classList.add("theme-slate-dark");
    }
    if (verifiedUid && hydratedUidRef.current === verifiedUid) {
      localStorage.setItem(getUserStorageKeys(verifiedUid).theme, theme);
    }
  }, [theme, verifiedUid]);

  // Persist selected model, language, memory, gems, voice, sharedLinks per user uid
  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(getUserStorageKeys(verifiedUid).model, selectedModel);
  }, [selectedModel, verifiedUid]);

  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(getUserStorageKeys(verifiedUid).lang, preferredLanguage);
  }, [preferredLanguage, verifiedUid]);

  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(getUserStorageKeys(verifiedUid).memory, JSON.stringify(memory));
  }, [memory, verifiedUid]);

  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(getUserStorageKeys(verifiedUid).gems, JSON.stringify(gemsState));
  }, [gemsState, verifiedUid]);

  useEffect(() => {
    setPreferredVoiceLang(voiceSettings.voice);
    setPreferredSpeechRate(voiceSettings.speed || 1.0);
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(
      getUserStorageKeys(verifiedUid).voice,
      JSON.stringify(voiceSettings)
    );
  }, [voiceSettings, verifiedUid]);

  useEffect(() => {
    if (!verifiedUid || hydratedUidRef.current !== verifiedUid) return;
    localStorage.setItem(
      getUserStorageKeys(verifiedUid).sharedLinks,
      JSON.stringify(sharedLinks)
    );
  }, [sharedLinks, verifiedUid]);

  const incrementDailyUsage = (uid) => {
    if (!uid) return;
    const usageKey = getUserStorageKeys(uid).usageToday;
    setDailyUsageCount((prev) => {
      const next = prev + 1;
      localStorage.setItem(usageKey, String(next));
      return next;
    });
  };

  // Resolve active VEXA Gem system prompt if one is selected
  const activeGem =
    [...DEFAULT_VEXA_GEMS, ...(gemsState.customGems || [])].find(
      (g) => g.id === gemsState.activeGemId
    ) || null;

  // Per-user Firestore & Backend persistence helpers
  const saveConversationToFirestore = async (uid, conversation) => {
    try {
      const sanitizedMessages = (conversation.messages || []).map((m) => {
        const copy = { ...m };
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
      // Ignore Firestore error if offline/rules unavailable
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
      // Ignore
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
      // Ignore
    }
  };

  const activeConversation =
    conversations.find((c) => c.id === currentConversationId) || null;

  // Handle sending a new message
  const handleSendMessage = async (
    text,
    attachment,
    modelOverride,
    liveWeb = true,
    agentModeOverride,
    imageModeOverride = false
  ) => {
    const cleanText = (text || "").trim();
    const requestUid = verifiedUid || auth.currentUser?.uid;
    if ((!cleanText && !attachment) || !requestUid) {
      if (!requestUid) {
        console.warn("handleSendMessage aborted: missing authenticated user.");
      }
      return;
    }
    incrementDailyUsage(requestUid);

    const isImage = attachment && attachment.mimeType?.startsWith("image/");
    const imageBase64Url = isImage
      ? attachment.image ||
      (attachment.data
        ? `data:${attachment.mimeType};base64,${attachment.data}`
        : null)
      : null;

    const userContent = attachment
      ? isImage
        ? cleanText
          ? cleanText
          : `[Analyzing Image: ${attachment.fileName}]`
        : `📎 **Document**: ${attachment.fileName}\n\n${cleanText}`
      : cleanText;

    const effectivePromptText =
      cleanText || (attachment ? `Please analyze ${attachment.fileName || "this attachment"}.` : "");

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
        title:
          (cleanText || attachment?.fileName || "New Chat").length > 30
            ? (cleanText || attachment?.fileName || "New Chat").substring(0, 30) + "..."
            : cleanText || attachment?.fileName || "New Chat",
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

    // Check AI Image Generation intent (Image mode toggle ON or `/imagine ` prefix)
    const imagineMatch = /^\/imagine(?:\s+([\s\S]*))?$/i.exec(cleanText);
    const isImageGenerationTurn = Boolean(imagineMatch) || Boolean(imageModeOverride);

    if (isImageGenerationTurn) {
      const imagePrompt = (imagineMatch ? imagineMatch[1] : cleanText || "").trim();
      const pendingAiId = (Date.now() + 1).toString();

      if (!imagePrompt) {
        const hintMessage = {
          id: pendingAiId,
          role: "assistant",
          content: "Please enter a prompt after `/imagine `, for example: `/imagine A neon-lit cyberpunk street in Tokyo at night`.",
          timestamp: new Date().toISOString(),
          model: "Pollinations AI"
        };
        setConversations((prev) => {
          const target = prev.find((c) => c.id === targetConvId);
          if (!target) return prev;
          const updated = {
            ...target,
            userId: requestUid,
            messages: [...target.messages, hintMessage]
          };
          saveConversationToBackend(updated, requestUid);
          return prev.map((c) => (c.id === targetConvId ? updated : c));
        });
        setIsLoading(false);
        return;
      }

      // Immediately show assistant bubble with loading skeleton state
      const loadingImageMsg = {
        id: pendingAiId,
        role: "assistant",
        content: `Generating image for **"${imagePrompt}"**...`,
        generatedImage: null,
        imagePrompt,
        imageLoading: true,
        timestamp: new Date().toISOString(),
        model: "Pollinations AI"
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === targetConvId
            ? { ...c, userId: requestUid, messages: [...c.messages, loadingImageMsg] }
            : c
        )
      );

      try {
        const directPollinationsUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(imagePrompt)}?width=1024&height=1024&model=flux&seed=${Date.now()}`;
        let resolvedImageUrl = directPollinationsUrl;
        let resolvedPromptText = imagePrompt;
        let providerLabel = "Pollinations Direct";

        try {
          const imgRes = await fetchApi("/api/generate-image", {
            method: "POST",
            headers: getAuthHeaders(requestUid),
            body: JSON.stringify({
              prompt: imagePrompt,
              width: 1024,
              height: 1024
            })
          });

          if (activeUidRef.current !== requestUid) return;

          const imgData = await imgRes.json().catch(() => ({}));
          if (imgRes.ok && imgData?.imageUrl) {
            resolvedImageUrl = imgData.imageUrl;
            resolvedPromptText = imgData.prompt || imagePrompt;
            providerLabel =
              imgData.provider === "huggingface-flux" || imgData.provider === "FLUX.1-schnell"
                ? "FLUX.1-schnell"
                : imgData.provider === "Pollinations Direct"
                  ? "Pollinations Direct"
                  : "Pollinations AI";
          } else {
            console.warn(
              `Backend /api/generate-image fallback (${imgRes.status}): switching to client-side Pollinations direct URL.`
            );
          }
        } catch (fetchImgErr) {
          console.warn(
            "Backend /api/generate-image unreachable, falling back to direct Pollinations URL:",
            fetchImgErr?.message || fetchImgErr
          );
        }

        if (activeUidRef.current !== requestUid) return;

        setConversations((prev) => {
          const target = prev.find((c) => c.id === targetConvId);
          if (!target) return prev;
          const updatedMessages = target.messages.map((m) =>
            m.id === pendingAiId
              ? {
                ...m,
                content: `Generated image for **"${resolvedPromptText}"**`,
                generatedImage: resolvedImageUrl,
                imagePrompt: resolvedPromptText,
                imageLoading: false,
                model: providerLabel
              }
              : m
          );
          const updated = { ...target, userId: requestUid, messages: updatedMessages };
          saveConversationToBackend(updated, requestUid);
          return prev.map((c) => (c.id === targetConvId ? updated : c));
        });
      } finally {
        setIsLoading(false);
      }
      return;
    }

    let actionExecutedForTurn = false;
    if (cleanText) {
      const immediateAction = detectAndExecuteAction(cleanText, "");
      if (immediateAction.executed) {
        actionExecutedForTurn = true;
      }
    }

    try {
      const activeConv = updatedConversations.find((c) => c.id === targetConvId);
      const apiHistory = (activeConv?.messages || []).slice(0, -1).slice(-20).map((m) => ({
        role: m.role,
        content: m.content
      }));

      const effectiveModel = modelOverride || selectedModel || "groq";
      const effectiveAgentMode = Boolean(
        agentModeOverride ?? (agentMode || effectiveModel === "vexa-agent-pro")
      );
      const effectiveLiveWeb = (effectiveAgentMode || effectiveModel === "vexa-agent-pro")
        ? false
        : (liveWeb !== false);
      const isGroq =
        effectiveModel === "groq" ||
        effectiveModel === "groq-oss" ||
        effectiveModel === "vexa-agent-pro" ||
        effectiveModel === "hf" ||
        effectiveModel === "huggingface";
      const endpointPath = isGroq ? "/api/groq-chat" : "/api/v1/chat";

      let promptMessage = effectivePromptText;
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
          promptMessage = `[Document Context: ${attachment.fileName}]\n---\nDOCUMENT TEXT:\n${attachment.extractedText || "No text extracted."}\n---\nUser Question:\n${effectivePromptText}`;
        }
      }

      let groqModelParam = "llama-3.3-70b-versatile";
      if (effectiveModel === "vexa-agent-pro") {
        groqModelParam = "vexa-agent-pro";
      } else if (effectiveModel === "groq-oss") {
        groqModelParam = "openai/gpt-oss-20b";
      } else if (effectiveModel === "groq" || effectiveModel === "groq-70b") {
        groqModelParam = effectiveAgentMode ? "vexa-agent-pro" : "llama-3.3-70b-versatile";
      }

      const requestPayload = {
        userId: requestUid,
        message: promptMessage,
        history: apiHistory,
        messages: apiHistory,
        session_id: targetConvId,
        model: isGroq ? groqModelParam : effectiveModel,
        attachment: payloadAttachment,
        image: isImage ? imageBase64Url : null,
        images: isImage && imageBase64Url ? [imageBase64Url] : [],
        liveWeb: effectiveLiveWeb,
        webSearch: effectiveLiveWeb,
        agentMode: effectiveAgentMode,
        customInstructions: memory,
        gemSystemPrompt: activeGem?.systemPrompt || "",
        preferredLanguage
      };

      const response = await fetchApi(endpointPath, {
        method: "POST",
        headers: getAuthHeaders(requestUid),
        body: JSON.stringify(requestPayload)
      });

      if (activeUidRef.current !== requestUid) return;

      const { data, replyText } = await parseChatApiResponse(
        response,
        "Received empty response from backend server."
      );

      const postReplyAction = !actionExecutedForTurn
        ? detectAndExecuteAction("", replyText)
        : { cleanReply: stripActionMarkers(replyText), executed: false };
      if (postReplyAction.executed) {
        actionExecutedForTurn = true;
      }
      const finalReplyText = postReplyAction.cleanReply || stripActionMarkers(replyText) || replyText;

      const aiMessage = {
        id: (Date.now() + 1).toString(),
        role: "assistant",
        content: finalReplyText,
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

      if (effectiveAgentMode || effectiveModel === "vexa-agent-pro") {
        const parsedProject = extractProjectFiles(finalReplyText);
        if (parsedProject.files.length > 0 && (parsedProject.hasWebPreview || parsedProject.files.length >= 2)) {
          setBuilderFiles(parsedProject.files);
          setIsBuilderOpen(true);
          if (linkedFolderHandle && autoSyncFolder) {
            handleWriteProjectFiles(parsedProject.files, linkedFolderHandle);
          }
        }
      }

      if (voiceSettings.autoRead) {
        const hasTamil = /[\u0B80-\u0BFF]/.test(finalReplyText);
        const ttsLang = hasTamil ? "ta-IN" : voiceSettings.voice || "en-IN";
        playNeuralTTS(finalReplyText, ttsLang, aiMessage.id);
      }
    } catch (error) {
      console.error("AI chat error:", error);
      if (activeUidRef.current === requestUid) {
        const errorMessage = {
          id: (Date.now() + 1).toString(),
          role: "assistant",
          content: `⚠️ **AI Service Error**\n\n${error.message || "Failed to generate AI response. Please verify your connection or try again."}`,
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
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Study & Exam Prep Agent Requests
  const handleStudyAgent = async (topic, mode, attachment) => {
    if ((!topic?.trim() && !attachment) || !verifiedUid) return;
    const requestUid = verifiedUid;
    incrementDailyUsage(requestUid);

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

      const response = await fetchApi("/api/study-agent", {
        method: "POST",
        headers: getAuthHeaders(requestUid),
        body: JSON.stringify({
          userId: requestUid,
          topic: cleanTopic,
          mode: mode || "16-marks",
          attachment: payloadAttachment,
          model: selectedModel,
          customInstructions: memory,
          gemSystemPrompt: activeGem?.systemPrompt || "",
          preferredLanguage
        })
      });

      if (activeUidRef.current !== requestUid) return;

      const { data, replyText: generatedNotes } = await parseChatApiResponse(
        response,
        "Received empty Study Agent response from backend server."
      );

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

      if (effectiveAgentMode || effectiveModel === "vexa-agent-pro") {
        const parsedProject = extractProjectFiles(finalReplyText);
        if (parsedProject.files.length > 0 && (parsedProject.hasWebPreview || parsedProject.files.length >= 2)) {
          setBuilderFiles(parsedProject.files);
          setIsBuilderOpen(true);
          if (linkedFolderHandle && autoSyncFolder) {
            handleWriteProjectFiles(parsedProject.files, linkedFolderHandle);
          }
        }
      }

      if (voiceSettings.autoRead) {
        const hasTamil = /[\u0B80-\u0BFF]/.test(generatedNotes);
        const ttsLang = hasTamil ? "ta-IN" : voiceSettings.voice || "en-IN";
        playNeuralTTS(generatedNotes, ttsLang, aiMessage.id);
      }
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
      setIsLoading(false);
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

  // Clear all chats from history (with confirmation when called from sidebar, direct when confirmed in modal)
  const handleClearAll = (skipConfirm = false) => {
    if (
      skipConfirm === true ||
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

  const handleOpenSettings = (tab = "general") => {
    setSettingsTab(tab);
    setIsSettingsOpen(true);
  };

  const showShareToast = (msg) => {
    setShareToast(msg);
    setTimeout(() => {
      setShareToast((prev) => (prev === msg ? "" : prev));
    }, 2800);
  };

  const handleCreateShareLink = async (conv) => {
    if (!conv || !Array.isArray(conv.messages) || conv.messages.length === 0) return null;
    setIsSharingChat(true);
    try {
      const result = await saveSharedChatSnapshot(conv, "VEXA User");
      const linkObj = {
        id: result.id,
        conversationId: conv.id,
        title: conv.title || "VEXA Conversation",
        url: result.url,
        createdAt: result.snapshot.createdAt
      };
      if (verifiedUid) {
        setSharedLinks((prev) => [linkObj, ...prev]);
      }
      try {
        await navigator.clipboard.writeText(result.url);
      } catch (_) { }
      showShareToast("Share link copied!");
      return linkObj;
    } catch (err) {
      console.error("Failed to create share link:", err);
      showShareToast("Could not create share link.");
      return null;
    } finally {
      setIsSharingChat(false);
    }
  };

  const handleRevokeShareLink = (linkId) => {
    setSharedLinks((prev) => prev.filter((l) => l.id !== linkId));
    deleteSharedChatSnapshot(linkId).catch((err) =>
      console.warn("Could not delete shared snapshot:", err)
    );
  };

  // Append a completed Live Voice Agent turn (user + AI) to the active chat thread
  const handleAppendVoiceTurn = (userText, assistantText, meta = {}, explicitConvId = null) => {
    if (!verifiedUid || !userText?.trim() || !assistantText?.trim()) return null;
    const requestUid = verifiedUid;
    incrementDailyUsage(requestUid);

    const nowIso = new Date().toISOString();
    const userMessage = {
      id: Date.now().toString(),
      role: "user",
      content: userText.trim(),
      timestamp: nowIso
    };
    const aiMessage = {
      id: (Date.now() + 1).toString(),
      role: "assistant",
      content: assistantText,
      timestamp: nowIso,
      liveWeb: Boolean(meta.liveWeb),
      source: meta.source || "voice-agent",
      model: meta.model || selectedModel
    };

    let targetConvId = explicitConvId || currentConversationId;
    const existsInState = targetConvId && conversations.some((c) => c.id === targetConvId);

    if (!targetConvId || !existsInState) {
      targetConvId = targetConvId || Date.now().toString();
      setCurrentConversationId(targetConvId);

      const newConv = {
        id: targetConvId,
        userId: requestUid,
        title: userText.trim().length > 30 ? `${userText.trim().slice(0, 30)}...` : userText.trim(),
        messages: [userMessage, aiMessage],
        createdAt: nowIso
      };

      setConversations((prev) => {
        if (prev.some((c) => c.id === targetConvId)) {
          return prev.map((c) => {
            if (c.id !== targetConvId) return c;
            const updated = {
              ...c,
              userId: requestUid,
              messages: [...c.messages, userMessage, aiMessage]
            };
            saveConversationToBackend(updated, requestUid);
            return updated;
          });
        }
        saveConversationToBackend(newConv, requestUid);
        return [newConv, ...prev];
      });
    } else {
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== targetConvId) return c;
          const updated = {
            ...c,
            userId: requestUid,
            messages: [...c.messages, userMessage, aiMessage]
          };
          saveConversationToBackend(updated, requestUid);
          return updated;
        })
      );
    }

    return targetConvId;
  };

  const shareMatch = /^\/share\/([^/]+)\/?$/.exec(routePath || "");
  const activeShareId = shareMatch?.[1] ? decodeURIComponent(shareMatch[1]) : null;
  if (activeShareId) {
    return (
      <SharedChatView
        shareId={activeShareId}
        onContinueHome={() => {
          window.history.pushState({}, "", "/");
          setRoutePath("/");
        }}
      />
    );
  }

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
        onClearAll={() => handleClearAll(false)}
        onLogout={handleLogout}
        theme={theme}
        onToggleTheme={() =>
          setTheme((prev) =>
            prev === "obsidian-emerald"
              ? "oled-black"
              : prev === "oled-black"
                ? "slate-dark"
                : "obsidian-emerald"
          )
        }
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
        onOpenSettings={handleOpenSettings}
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
        agentMode={agentMode}
        onToggleAgentMode={() => setAgentMode((prev) => !prev)}
        onStudyAgent={handleStudyAgent}
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={setActiveWorkspace}
        externalPrompt={externalPrompt}
        onClearExternalPrompt={() => setExternalPrompt(null)}
        onOpenVoiceAgent={() => setIsVoiceAgentOpen(true)}
        onOpenBuilderCanvas={handleOpenBuilderCanvas}
        onWriteProjectFiles={handleWriteProjectFiles}
        onDownloadProjectZip={handleDownloadProjectZip}
        linkedFolderHandle={linkedFolderHandle}
        onShareConversation={handleCreateShareLink}
        isSharingChat={isSharingChat}
        shareToast={shareToast}
      />

      {/* Side-by-Side VEXA Builder Live Preview & Local Folder Sync Canvas */}
      <BuilderCanvas
        isOpen={isBuilderOpen}
        files={builderFiles}
        linkedFolderHandle={linkedFolderHandle}
        syncStatus={builderSyncStatus}
        autoSync={autoSyncFolder}
        onToggleAutoSync={() => setAutoSyncFolder((prev) => !prev)}
        onLinkFolder={handleLinkFolder}
        onSyncFiles={handleWriteProjectFiles}
        onDownloadZip={handleDownloadProjectZip}
        onClose={() => setIsBuilderOpen(false)}
      />

      {/* Full-Screen Hands-Free Live Voice Agent Overlay */}
      <VexaVoiceAgent
        key={`voice-${activeUser.uid}`}
        isOpen={isVoiceAgentOpen}
        onClose={() => setIsVoiceAgentOpen(false)}
        userId={activeUser.uid}
        conversation={activeConversation}
        selectedModel={selectedModel}
        customInstructions={memory}
        gemSystemPrompt={activeGem?.systemPrompt || ""}
        preferredLanguage={preferredLanguage}
        voiceSettings={voiceSettings}
        agentMode={agentMode || selectedModel === "vexa-agent-pro"}
        onAppendVoiceTurn={handleAppendVoiceTurn}
      />

      {/* ChatGPT-Style Multi-Tabbed Settings Modal */}
      <VexaSettingsModal
        key={`settings-${activeUser.uid}`}
        isOpen={isSettingsOpen}
        initialTab={settingsTab}
        onClose={() => setIsSettingsOpen(false)}
        user={activeUser}
        theme={theme}
        onChangeTheme={setTheme}
        preferredLanguage={preferredLanguage}
        onChangePreferredLanguage={(lang) => {
          setPreferredLanguage(lang);
          syncPersonalizationToBackend(activeUser.uid, { preferredLanguage: lang });
        }}
        selectedModel={selectedModel}
        onChangeModel={setSelectedModel}
        memory={memory}
        onSaveMemory={(nextMem) => {
          setMemory(nextMem);
          syncPersonalizationToBackend(activeUser.uid, nextMem);
        }}
        gemsState={gemsState}
        onUpdateGems={(nextGems) => {
          setGemsState(nextGems);
          syncPersonalizationToBackend(activeUser.uid, nextGems);
        }}
        voiceSettings={voiceSettings}
        onUpdateVoiceSettings={setVoiceSettings}
        dailyUsageCount={dailyUsageCount}
        sharedLinks={sharedLinks}
        activeConversation={activeConversation}
        onCreateShareLink={handleCreateShareLink}
        onRevokeShareLink={handleRevokeShareLink}
        conversations={conversations}
        onClearAllChats={() => handleClearAll(true)}
        onLogout={handleLogout}
      />
    </div>
  );
}

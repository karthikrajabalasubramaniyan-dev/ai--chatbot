import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  OAuthProvider,
  GithubAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  sendEmailVerification,
  reload
} from "firebase/auth";
import { getFirestore, doc, getDoc, setDoc, deleteDoc } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyCnkP5LUC3mRDAavMckNCGcaZRMQCvKuV0",
  authDomain: "karthik-ai-ebf94.firebaseapp.com",
  projectId: "karthik-ai-ebf94",
  storageBucket: "karthik-ai-ebf94.firebasestorage.app",
  messagingSenderId: "544474686026",
  appId: "1:544474686026:web:3d0ea3613cf352954bfcb3"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);

let persistenceSettled = false;

export const authPersistenceReady = (async () => {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch (err) {
    console.warn("browserLocalPersistence unavailable, falling back to inMemoryPersistence:", err);
    try {
      await setPersistence(auth, inMemoryPersistence);
    } catch (memErr) {
      console.warn("inMemoryPersistence fallback failed:", memErr);
    }
  } finally {
    persistenceSettled = true;
  }
})();

export function isAuthPersistenceReady() {
  return persistenceSettled;
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export const microsoftProvider = new OAuthProvider("microsoft.com");
microsoftProvider.setCustomParameters({ prompt: "select_account" });

export const githubProvider = new GithubAuthProvider();
githubProvider.addScope("user:email");

export {
  GoogleAuthProvider,
  OAuthProvider,
  GithubAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  sendEmailVerification,
  reload
};

const MAX_SHARED_DOC_BYTES = 850000;

function sanitizeSharedMessages(messages = [], stripLargeDataImages = false) {
  if (!Array.isArray(messages)) return [];
  return messages.map((msg, idx) => {
    const rawImg = msg?.generatedImage || msg?.imageUrl || msg?.image || null;
    let safeImageUrl = rawImg || null;

    if (
      stripLargeDataImages &&
      typeof safeImageUrl === "string" &&
      safeImageUrl.startsWith("data:") &&
      safeImageUrl.length > 60000
    ) {
      safeImageUrl = msg?.imagePrompt
        ? `https://image.pollinations.ai/prompt/${encodeURIComponent(msg.imagePrompt)}?width=1024&height=1024&model=flux`
        : null;
    }

    const entry = {
      id: msg?.id ? String(msg.id) : `msg-${idx}`,
      role: msg?.role === "assistant" ? "assistant" : "user",
      content: typeof msg?.content === "string" ? msg.content : String(msg?.content || ""),
      timestamp: msg?.timestamp || null
    };
    if (msg?.model) entry.model = String(msg.model);
    if (msg?.liveWeb) entry.liveWeb = true;
    if (msg?.imagePrompt) entry.imagePrompt = String(msg.imagePrompt);
    if (safeImageUrl) entry.imageUrl = safeImageUrl;
    return entry;
  });
}

/**
 * Saves a sanitized read-only snapshot of a conversation to Firestore `shared_chats`.
 */
export async function saveSharedChatSnapshot(conversation, sharedBy = "VEXA User", explicitShareId = null) {
  if (!conversation || !Array.isArray(conversation.messages) || conversation.messages.length === 0) {
    throw new Error("Cannot share an empty conversation.");
  }

  const shareId =
    explicitShareId ||
    `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString();
  const safeTitle = String(conversation.title || "VEXA Conversation").trim() || "VEXA Conversation";

  let sanitizedMessages = sanitizeSharedMessages(conversation.messages, false);
  let snapshot = {
    id: shareId,
    title: safeTitle,
    messages: sanitizedMessages,
    createdAt,
    sharedBy: sharedBy || "VEXA User"
  };

  if (JSON.stringify(snapshot).length > MAX_SHARED_DOC_BYTES) {
    sanitizedMessages = sanitizeSharedMessages(conversation.messages, true);
    snapshot = { ...snapshot, messages: sanitizedMessages };
  }

  await setDoc(doc(db, "shared_chats", shareId), snapshot);

  const shareUrl = `${window.location.origin}/share/${encodeURIComponent(shareId)}`;
  return { id: shareId, url: shareUrl, snapshot };
}

/**
 * Fetches a shared conversation snapshot from Firestore `shared_chats` (no auth required).
 */
export async function getSharedChatSnapshot(shareId) {
  if (!shareId || typeof shareId !== "string") return null;
  const cleanId = shareId.trim();
  if (!cleanId) return null;

  const snap = await getDoc(doc(db, "shared_chats", cleanId));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/**
 * Deletes a shared conversation snapshot from Firestore `shared_chats`.
 */
export async function deleteSharedChatSnapshot(shareId) {
  if (!shareId || typeof shareId !== "string") return;
  await deleteDoc(doc(db, "shared_chats", shareId.trim()));
}

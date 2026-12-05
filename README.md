# ⚡ VEXA AI — Real-Time Multimodal & Multilingual Voice Assistant

**VEXA AI** is a full-stack conversational AI web and Android application built for natural, low-latency interaction in **Tamil, Tanglish, and English**. Designed with a ChatGPT-inspired dark interface, VEXA combines streaming LLM intelligence, multimodal document/image understanding, and a real-time neural voice agent.

🌐 **Live Demo:** [https://karthikraja-ai.onrender.com](https://karthikraja-ai.onrender.com)  
👨‍💻 **Developer:** [B. Karthik Raja](https://www.linkedin.com/in/karthikraja-balasubramaniyan-1a293732b/)

---

## ✨ Key Features

- **🎙️ Real-Time ChatGPT-Style Voice Agent:**
  - **Crystal-Clear Speech Capture:** 64kbps mono Opus `MediaRecorder` with browser echo cancellation, noise suppression, VAD silence detection (`650ms`), and noise-burst gating.
  - **Multilingual Speech-to-Text:** Bilingual-prompted Groq `whisper-large-v3-turbo` (`temperature: 0`) accurately recognizing Tamil, Tanglish, and English.
  - **Sub-Second Streaming & Pipelined TTS:** Server-Sent Events (`/api/voice-stream`) stream tokens directly into a sentence-level prefetched Web Audio API (`AudioBufferSourceNode`) queue using `ta-IN-PallaviNeural` and `en-IN-NeerjaNeural` voices.
- **🧠 Multi-Model AI Routing & Fault Tolerance:**
  - Dynamic model orchestration across **Groq** and **Google Gemini** with model cooldown circuit breakers and automatic failover.
- **📄 Multimodal Chat & Persistent History:**
  - Supports text prompts, image analysis, PDF understanding, and real-time chat persistence powered by **Cloud Firestore**.
- **🔐 Production-Grade Authentication:**
  - Firebase Authentication supporting **Google, Microsoft, GitHub OAuth**, and **Email/Password**.
  - Custom backend **DNS MX record verification** (`/api/validate-email`), disposable domain blocking, mandatory email verification gates, and password reset flows.
- **📱 Cross-Platform Android Support:**
  - Packaged with **Capacitor** for native Android deployment alongside responsive web support.

---

## 🏗️ System Architecture

```text
[React + Vite Frontend / Capacitor Android]
   │
   ├── Auth & Sync ──────► Firebase Auth + Cloud Firestore
   │
   ├── Voice Pipeline ───► 64kbps Opus Mic ──► POST /api/transcribe (Groq Whisper)
   │                                              │
   │                                              ▼
   │                       AudioBufferQueue ◄── POST /api/tts (Edge Neural / Orpheus)
   │                              ▲               ▲
   │                              └── Sentence ───┴── POST /api/voice-stream (SSE LLM)
   │
   └── Security API ─────► POST /api/validate-email (DNS MX Verification)
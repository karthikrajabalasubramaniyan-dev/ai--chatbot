import React, { useId } from "react";
import { Check } from "lucide-react";

export const MODEL_GROUPS = [
  {
    group: "VEXA & GROQ",
    models: [
      {
        id: "groq",
        label: "Groq 70B",
        statusLabel: "Groq Llama 3.3 70B",
        provider: "groq",
        tag: "Fast",
        desc: "Ultra-fast general chat & reasoning"
      },
      {
        id: "groq-oss",
        label: "Groq GPT-OSS 20B",
        statusLabel: "Groq GPT-OSS 20B",
        provider: "groq",
        tag: "Instant",
        desc: "Lightweight low-latency replies"
      },
      {
        id: "vexa-agent-pro",
        label: "VEXA-Agent-Pro",
        statusLabel: "VEXA-Agent-Pro (Coding & Actions)",
        provider: "vexa",
        tag: "Coding & Actions",
        desc: "Multi-step builder & tool workflows"
      }
    ]
  },
  {
    group: "NVIDIA NIM",
    models: [
      {
        id: "nvidia/llama-3.3-nemotron-super-49b-v1",
        label: "NVIDIA Nemotron 49B",
        statusLabel: "NVIDIA Nemotron 49B",
        provider: "nvidia",
        tag: "Balanced",
        desc: "NVIDIA enterprise instruction model"
      },
      {
        id: "deepseek-ai/deepseek-r1",
        label: "DeepSeek R1 (NVIDIA)",
        statusLabel: "DeepSeek R1 (NVIDIA)",
        provider: "nvidia",
        tag: "Reasoning",
        desc: "Deep chain-of-thought problem solving"
      },
      {
        id: "meta/llama-3.3-70b-instruct",
        label: "Llama 3.3 70B (NVIDIA)",
        statusLabel: "Llama 3.3 70B (NVIDIA)",
        provider: "nvidia",
        tag: "General",
        desc: "Meta 70B hosted on NVIDIA NIM"
      },
      {
        id: "qwen/qwen2.5-coder-32b-instruct",
        label: "Qwen 2.5 Coder (NVIDIA)",
        statusLabel: "Qwen 2.5 Coder 32B (NVIDIA)",
        provider: "nvidia",
        tag: "Code",
        desc: "Specialized programming & debugging"
      }
    ]
  },
  {
    group: "FRONTIER MODELS",
    models: [
      {
        id: "gemini",
        label: "Gemini",
        statusLabel: "Gemini 2.5 Flash",
        provider: "gemini",
        tag: "Multimodal",
        desc: "Google Gemini 2.5 Flash"
      },
      {
        id: "openai",
        label: "OpenAI",
        statusLabel: "OpenAI GPT-4o-mini",
        provider: "openai",
        tag: "GPT",
        desc: "OpenAI flagship assistant"
      },
      {
        id: "claude",
        label: "Claude",
        statusLabel: "Claude 3.5 Sonnet",
        provider: "claude",
        tag: "Writing",
        desc: "Anthropic nuanced reasoning & prose"
      }
    ]
  }
];

export const ALL_MODEL_OPTIONS = MODEL_GROUPS.flatMap((g) => g.models);

export function findModelOption(modelId) {
  const normalized = modelId === "nvidia" ? "nvidia/llama-3.3-nemotron-super-49b-v1" : modelId;
  return (
    ALL_MODEL_OPTIONS.find((m) => m.id === normalized) ||
    ALL_MODEL_OPTIONS[0]
  );
}

export function resolveModelIconKey(modelId, provider) {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("deepseek")) return "deepseek";
  if (id.includes("qwen") && id.includes("coder")) return "qwen-coder";
  if (id.includes("vexa")) return "vexa";
  if (id.includes("nvidia") || id.startsWith("meta/")) return "nvidia";
  if (id.includes("groq")) return "groq";
  if (id.includes("gemini")) return "gemini";
  if (id.includes("openai")) return "openai";
  if (id.includes("claude")) return "claude";
  return provider || "groq";
}

/**
 * Unique, vibrant custom geometric SVG icons inside a 20x20 rounded-glass badge per model.
 */
export function ProviderIcon({ modelId, provider, size = 20 }) {
  const uid = useId().replace(/:/g, "");
  const iconKey = resolveModelIconKey(modelId, provider);

  const renderGlyph = () => {
    switch (iconKey) {
      case "vexa":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="3" x2="17" y2="17" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#10b981" />
                <stop offset="100%" stopColor="#06b6d4" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.45)" strokeWidth="1.15" />
            <path
              d="M4.8 6L10 15.2L15.2 6"
              stroke={`url(#g-${uid})`}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M14.8 3.2L15.3 4.7L16.8 5.2L15.3 5.7L14.8 7.2L14.3 5.7L12.8 5.2L14.3 4.7Z"
              fill="#34d399"
            />
          </>
        );

      case "groq":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="3" x2="16" y2="17" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#F55036" />
                <stop offset="100%" stopColor="#fb923c" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(245, 80, 54, 0.14)" stroke="rgba(245, 80, 54, 0.45)" strokeWidth="1.15" />
            <path
              d="M11.2 3.8L5.8 10.6H9.8L8.6 16.2L14.2 9.4H10.2L11.2 3.8Z"
              fill={`url(#g-${uid})`}
              stroke={`url(#g-${uid})`}
              strokeWidth="0.4"
              strokeLinejoin="round"
            />
          </>
        );

      case "deepseek":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="4" x2="17" y2="16" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#818cf8" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(56, 189, 248, 0.14)" stroke="rgba(56, 189, 248, 0.45)" strokeWidth="1.15" />
            <path
              d="M5.6 13.4L8.2 7.2L11.8 12.2L14.5 6.4"
              stroke={`url(#g-${uid})`}
              strokeWidth="1.45"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M5.6 13.4L11.8 12.2M8.2 7.2L14.5 6.4"
              stroke={`url(#g-${uid})`}
              strokeOpacity="0.55"
              strokeWidth="1.1"
              strokeLinecap="round"
            />
            <circle cx="5.6" cy="13.4" r="1.45" fill="#38bdf8" />
            <circle cx="8.2" cy="7.2" r="1.45" fill="#60a5fa" />
            <circle cx="11.8" cy="12.2" r="1.45" fill="#818cf8" />
            <circle cx="14.5" cy="6.4" r="1.45" fill="#a78bfa" />
          </>
        );

      case "qwen-coder":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="5" x2="17" y2="15" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#a855f7" />
                <stop offset="100%" stopColor="#ec4899" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(168, 85, 247, 0.14)" stroke="rgba(168, 85, 247, 0.45)" strokeWidth="1.15" />
            <path
              d="M6.8 7L4 10L6.8 13M13.2 7L16 10L13.2 13M11 6.2L9 13.8"
              stroke={`url(#g-${uid})`}
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        );

      case "nvidia":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="3" x2="16" y2="17" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#76B900" />
                <stop offset="100%" stopColor="#a3e635" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(118, 185, 0, 0.14)" stroke="rgba(118, 185, 0, 0.45)" strokeWidth="1.15" />
            <polygon
              points="10,4.1 15.1,7.05 15.1,12.95 10,15.9 4.9,12.95 4.9,7.05"
              stroke={`url(#g-${uid})`}
              strokeWidth="1.45"
              strokeLinejoin="round"
            />
            <path
              d="M4.9 7.05L10 10L15.1 7.05M10 10V15.9"
              stroke={`url(#g-${uid})`}
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        );

      case "gemini":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="3" y1="3" x2="17" y2="17" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#60a5fa" />
                <stop offset="100%" stopColor="#c084fc" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(96, 165, 250, 0.14)" stroke="rgba(96, 165, 250, 0.45)" strokeWidth="1.15" />
            <path
              d="M10 3.4C10.5 7.4 12.6 9.5 16.6 10C12.6 10.5 10.5 12.6 10 16.6C9.5 12.6 7.4 10.5 3.4 10C7.4 9.5 9.5 7.4 10 3.4Z"
              fill={`url(#g-${uid})`}
            />
          </>
        );

      case "openai":
        return (
          <>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(52, 211, 153, 0.14)" stroke="rgba(52, 211, 153, 0.45)" strokeWidth="1.15" />
            <circle cx="10" cy="10" r="5.3" stroke="#34d399" strokeWidth="1.3" />
            <path
              d="M10 4.8V15.2M5.5 7.4L14.5 12.6M14.5 7.4L5.5 12.6"
              stroke="#34d399"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
            <circle cx="10" cy="10" r="1.9" fill="#181818" stroke="#34d399" strokeWidth="1.25" />
          </>
        );

      case "claude":
        return (
          <>
            <defs>
              <linearGradient id={`g-${uid}`} x1="4" y1="4" x2="16" y2="16" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#fbbf24" />
                <stop offset="100%" stopColor="#f97316" />
              </linearGradient>
            </defs>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(251, 191, 36, 0.14)" stroke="rgba(251, 191, 36, 0.45)" strokeWidth="1.15" />
            <path
              d="M10 3.8V16.2M3.8 10H16.2M5.7 5.7L14.3 14.3M14.3 5.7L5.7 14.3"
              stroke={`url(#g-${uid})`}
              strokeWidth="1.55"
              strokeLinecap="round"
            />
            <circle cx="10" cy="10" r="2" fill={`url(#g-${uid})`} />
          </>
        );

      default:
        return (
          <>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="5.5" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.45)" strokeWidth="1.15" />
            <circle cx="10" cy="10" r="4" stroke="#10b981" strokeWidth="1.6" />
          </>
        );
    }
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="provider-svg-icon"
    >
      {renderGlyph()}
    </svg>
  );
}

export default function ModelPickerPopover({ activeModelId, onSelect }) {
  const normalizedActive =
    activeModelId === "nvidia" ? "nvidia/llama-3.3-nemotron-super-49b-v1" : activeModelId;

  return (
    <div
      className="model-picker-popover"
      role="listbox"
      aria-label="Choose AI Model"
    >
      {MODEL_GROUPS.map((section) => (
        <div key={section.group} className="model-picker-group">
          <div className="model-picker-group-label">{section.group}</div>
          <div className="model-picker-group-items">
            {section.models.map((item) => {
              const isSelected = item.id === normalizedActive;
              const iconKey = resolveModelIconKey(item.id, item.provider);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`model-picker-option icon-${iconKey} ${isSelected ? "is-selected" : ""}`}
                  onClick={() => onSelect?.(item)}
                >
                  <span className="model-picker-option-icon">
                    <ProviderIcon modelId={item.id} provider={item.provider} size={20} />
                  </span>

                  <span className="model-picker-option-body">
                    <span className="model-picker-option-top">
                      <span className="model-picker-option-title">{item.label}</span>
                      <span className={`model-picker-tag provider-${iconKey}`}>
                        {item.tag}
                      </span>
                    </span>
                    <span className="model-picker-option-desc">{item.desc}</span>
                  </span>

                  <span className="model-picker-option-check" aria-hidden="true">
                    {isSelected && <Check size={15} />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

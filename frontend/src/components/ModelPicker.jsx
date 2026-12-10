import React from "react";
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

const PROVIDER_ACCENTS = {
  nvidia: { dot: "#76B900", stroke: "rgba(118, 185, 0, 0.34)" },
  groq: { dot: "#F55036", stroke: "rgba(245, 80, 54, 0.34)" },
  gemini: { dot: "#60a5fa", stroke: "rgba(96, 165, 250, 0.34)" },
  vexa: { dot: "#10b981", stroke: "rgba(16, 185, 129, 0.34)" },
  openai: { dot: "#34d399", stroke: "rgba(52, 211, 153, 0.34)" },
  claude: { dot: "#fbbf24", stroke: "rgba(251, 191, 36, 0.34)" },
  default: { dot: "#38bdf8", stroke: "rgba(255, 255, 255, 0.16)" }
};

/**
 * Antigravity-style compact Hydrogen (H) element micro-badge with subtle provider accent.
 */
export function ProviderIcon({ provider, size = 18 }) {
  const palette = PROVIDER_ACCENTS[provider] || PROVIDER_ACCENTS.default;
  const borderStroke = size <= 16 ? "rgba(255, 255, 255, 0.16)" : palette.stroke;
  const dotColor = size <= 16 && !provider ? "#38bdf8" : palette.dot;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="provider-svg-icon"
    >
      <rect
        x="0.75"
        y="0.75"
        width="14.5"
        height="14.5"
        rx="4.5"
        fill="#1c1c20"
        stroke={borderStroke}
        strokeWidth="1.2"
      />
      {/* Subtle orbital arc */}
      <path
        d="M9.7 2.4C11.4 2.8 12.9 4.1 13.4 5.8"
        stroke="#a78bfa"
        strokeOpacity="0.45"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
      {/* Clean geometric H monogram */}
      <path
        d="M4.6 4.7V11.3M11.1 5.2V11.3M4.6 8H11.1"
        stroke="#e4e4e7"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Top-right electron accent dot */}
      <circle cx="12.2" cy="3.6" r="1.3" fill={dotColor} />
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
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`model-picker-option ${isSelected ? "is-selected" : ""}`}
                  onClick={() => onSelect?.(item)}
                >
                  <span className="model-picker-option-icon">
                    <ProviderIcon provider={item.provider} size={18} />
                  </span>

                  <span className="model-picker-option-body">
                    <span className="model-picker-option-top">
                      <span className="model-picker-option-title">{item.label}</span>
                      <span className={`model-picker-tag provider-${item.provider}`}>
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

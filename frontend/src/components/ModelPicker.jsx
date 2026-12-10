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

/**
 * Crisp inline SVG provider badges for Groq, NVIDIA, VEXA, Gemini, OpenAI, and Claude.
 */
export function ProviderIcon({ provider, size = 18 }) {
  switch (provider) {
    case "nvidia":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <rect x="2" y="4" width="20" height="16" rx="4" fill="rgba(118, 185, 0, 0.16)" stroke="#76B900" strokeWidth="1.6" />
          <path
            d="M5.5 12C7.4 8.9 10.6 7.5 13.8 8.3C16.1 8.9 17.7 10.6 18.2 12.6C16.7 15.1 13.8 16.5 10.7 15.8C8.8 15.4 7.3 14.1 6.7 12.4C7.9 10.9 9.8 10.3 11.7 10.8C13.2 11.2 14.1 12.3 14.3 13.4C13.2 14.2 11.6 14.4 10.3 13.8C9.6 13.4 9.2 12.9 9.1 12.3"
            stroke="#76B900"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "groq":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <circle cx="12" cy="12" r="9" fill="rgba(245, 80, 54, 0.14)" stroke="#F55036" strokeWidth="1.7" />
          <path
            d="M13.2 7L8.8 12.5H12.2L10.8 17L15.4 11.5H12L13.2 7Z"
            fill="#F55036"
            stroke="#F55036"
            strokeWidth="0.6"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "vexa":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.55)" strokeWidth="1.4" />
          <path
            d="M7 7.5L12 17L17 7.5"
            stroke="#10b981"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "gemini":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <defs>
            <linearGradient id={`gem-grad-${size}`} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#60a5fa" />
              <stop offset="100%" stopColor="#a855f7" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.5C12.7 7.9 16.1 11.3 21.5 12C16.1 12.7 12.7 16.1 12 21.5C11.3 16.1 7.9 12.7 2.5 12C7.9 11.3 11.3 7.9 12 2.5Z"
            fill={`url(#gem-grad-${size})`}
          />
        </svg>
      );

    case "openai":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <circle cx="12" cy="12" r="8.8" stroke="#10b981" strokeWidth="1.6" fill="rgba(16, 185, 129, 0.1)" />
          <path
            d="M12 6.5V17.5M7.2 9.2L16.8 14.8M16.8 9.2L7.2 14.8"
            stroke="#10b981"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.2" fill="#181818" stroke="#10b981" strokeWidth="1.4" />
        </svg>
      );

    case "claude":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <circle cx="12" cy="12" r="9" fill="rgba(245, 158, 11, 0.13)" />
          <path
            d="M12 4.5V19.5M4.5 12H19.5M6.7 6.7L17.3 17.3M17.3 6.7L6.7 17.3"
            stroke="#f59e0b"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="provider-svg-icon">
          <circle cx="12" cy="12" r="8" stroke="#10b981" strokeWidth="1.8" />
        </svg>
      );
  }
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

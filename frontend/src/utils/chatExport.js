// Markdown (.md) and PDF (Print) Export Utilities for VEXA AI

/**
 * Formats an active or shared conversation into clean Markdown,
 * preserving fenced code blocks and embedded/generated image links.
 */
export function buildConversationMarkdown(conversation) {
  if (!conversation) return "";
  const title = conversation.title || "VEXA Conversation";
  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  const exportedAt = new Date().toLocaleString();

  const sections = [
    `# ${title}`,
    "",
    `> Exported from **VEXA AI** on ${exportedAt}`,
    "",
    "---",
    ""
  ];

  messages.forEach((msg) => {
    const isAssistant = msg.role === "assistant";
    const speaker = isAssistant ? "VEXA" : "User";
    const metaParts = [];
    if (isAssistant && msg.model) metaParts.push(msg.model);
    if (msg.timestamp) {
      try {
        metaParts.push(new Date(msg.timestamp).toLocaleString());
      } catch (_) {}
    }

    sections.push(metaParts.length > 0 ? `### ${speaker} (${metaParts.join(" • ")})` : `### ${speaker}`);
    sections.push("");

    if (msg.content && String(msg.content).trim()) {
      sections.push(String(msg.content).trim());
      sections.push("");
    }

    const genImg = msg.generatedImage || msg.imageUrl;
    if (genImg) {
      const alt = (msg.imagePrompt || "Generated Image").replace(/[\[\]]/g, "");
      sections.push(`![${alt}](${genImg})`);
      sections.push("");
    }

    if (msg.image && msg.image !== genImg) {
      const attachAlt = (msg.imageName || "Attached Image").replace(/[\[\]]/g, "");
      sections.push(`![${attachAlt}](${msg.image})`);
      sections.push("");
    }

    sections.push("---");
    sections.push("");
  });

  return sections.join("\n").trim() + "\n";
}

/**
 * Triggers browser download of the formatted conversation as a `.md` file.
 */
export function downloadConversationMarkdown(conversation) {
  const markdown = buildConversationMarkdown(conversation);
  if (!markdown) return false;

  const slug = (conversation?.title || "vexa-chat")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${slug || "vexa-chat"}.md`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}

/**
 * Triggers browser print dialog formatted with @media print CSS for clean white-background PDFs.
 */
export function exportConversationPdf(conversation) {
  const prevTitle = document.title;
  const chatTitle = (conversation?.title || "VEXA Conversation").trim();
  document.title = `${chatTitle} - VEXA AI`;

  const restoreTitle = () => {
    document.title = prevTitle;
  };

  window.addEventListener("afterprint", restoreTitle, { once: true });
  window.print();
  // Fallback restore in case afterprint does not fire on some browsers
  setTimeout(restoreTitle, 1500);
}

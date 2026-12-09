// Multi-file code parser & single-HTML srcDoc bundler for VEXA Builder Workspace

const WEB_EXTENSIONS = new Set(["html", "htm", "css", "js", "mjs", "svg"]);

const EXT_TO_LANG = {
  html: "html",
  htm: "html",
  css: "css",
  js: "javascript",
  mjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  tsx: "tsx",
  json: "json",
  py: "python",
  md: "markdown",
  svg: "svg"
};

/**
 * Normalizes a relative project file path and blocks directory traversal.
 */
export function sanitizeProjectPath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return "";
  const cleaned = rawPath
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");

  const segments = cleaned
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s && s !== "." && s !== "..");

  return segments.join("/");
}

/**
 * Extracts a filename from the first header comment inside a fenced code block,
 * e.g. `// filename: app.js`, `/* filename: style.css * /`, `<!-- filename: index.html -->`, `# filename: main.py`.
 */
function extractHeaderFilename(codeLines) {
  if (!Array.isArray(codeLines) || codeLines.length === 0) {
    return { filePath: "", stripFirstLine: false };
  }
  const firstLine = codeLines[0].trim();
  const patterns = [
    /^\/\/\s*(?:filename|file|path)\s*:\s*([^\s*]+)\s*$/i,
    /^#\s*(?:filename|file|path)\s*:\s*([^\s]+)\s*$/i,
    /^\/\*\s*(?:filename|file|path)\s*:\s*([^\s*]+)\s*\*\/\s*$/i,
    /^<!--\s*(?:filename|file|path)\s*:\s*([^\s>]+)\s*-->$/i
  ];

  for (const re of patterns) {
    const match = re.exec(firstLine);
    if (match?.[1]) {
      const sanitized = sanitizeProjectPath(match[1]);
      if (sanitized && (sanitized.includes(".") || sanitized.includes("/"))) {
        return { filePath: sanitized, stripFirstLine: true };
      }
    }
  }
  return { filePath: "", stripFirstLine: false };
}

const KNOWN_EXT_REGEX = "[a-zA-Z0-9_\\-./]+\\.(?:html|htm|css|js|mjs|jsx|ts|tsx|json|py|svg)";

/**
 * Extracts a filename hint from a standalone line or inline code paragraph
 * right before a fenced code block, e.g. `### index.html`, `` `style.css` ``,
 * `**1. app.js**`, or `Create \`script.js\` below:`.
 */
function extractPrecedingLineFilename(prevLine) {
  if (!prevLine || typeof prevLine !== "string") return "";
  const trimmed = prevLine.trim();
  if (!trimmed || trimmed.length > 160) return "";

  // 1. Prefer inline backticked filename (e.g. "Update `style.css`:" or "`index.html`")
  const inlineMatches = [...trimmed.matchAll(/`([^`]+)`/g)];
  for (const m of inlineMatches) {
    const candidate = (m[1] || "").trim();
    if (/^[a-zA-Z0-9_\-./]+\.(?:html|htm|css|js|mjs|jsx|ts|tsx|json|py|svg)$/i.test(candidate)) {
      return sanitizeProjectPath(candidate);
    }
  }

  // 2. Match standalone / heading / numbered-list / labeled filename (ignore URLs like https://...)
  const cleanedLine = trimmed.replace(/https?:\/\/\S+/gi, "");
  const wordMatch = new RegExp(
    `(?:^|[\\s\\*#\\-:(\\[/"'])(${KNOWN_EXT_REGEX})(?=$|[\\s\\*):.,;"'\\]!?])`,
    "i"
  ).exec(cleanedLine);

  if (!wordMatch?.[1]) return "";
  return sanitizeProjectPath(wordMatch[1]);
}

function getExtension(filePath) {
  const parts = String(filePath).toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() : "";
}

function isHtmlLang(lang) {
  return lang === "html" || lang === "htm";
}

function isCssLang(lang) {
  return lang === "css";
}

function isJsLang(lang) {
  return lang === "js" || lang === "javascript" || lang === "mjs";
}

function claimDefaultWebPath(rawLang, usedPaths) {
  let candidates = [];
  if (isHtmlLang(rawLang)) {
    candidates = ["index.html"];
  } else if (isCssLang(rawLang)) {
    candidates = ["style.css"];
  } else if (isJsLang(rawLang)) {
    candidates = ["app.js", "script.js"];
  }

  for (const name of candidates) {
    if (!usedPaths.has(name)) {
      usedPaths.add(name);
      return name;
    }
  }

  if (isHtmlLang(rawLang)) {
    let idx = 2;
    while (usedPaths.has(`page-${idx}.html`)) idx += 1;
    const p = `page-${idx}.html`;
    usedPaths.add(p);
    return p;
  }
  if (isCssLang(rawLang)) {
    let idx = 2;
    while (usedPaths.has(`style-${idx}.css`)) idx += 1;
    const p = `style-${idx}.css`;
    usedPaths.add(p);
    return p;
  }
  if (isJsLang(rawLang)) {
    let idx = 2;
    while (usedPaths.has(`script-${idx}.js`)) idx += 1;
    const p = `script-${idx}.js`;
    usedPaths.add(p);
    return p;
  }
  return "";
}

/**
 * Extracts multi-file code deliverables from a VEXA markdown response.
 * Supports:
 * - ` ```lang:path/to/file.ext ` or ` ```lang path/to/file.ext `
 * - header comments (`// filename: path/to/file.ext`)
 * - standalone or inline-code filename hints before code fences (`` `style.css` ``)
 * - fallback defaults (`index.html`, `style.css`, `app.js`) when an HTML fence and CSS/JS fence appear without labels
 *
 * @param {string} markdownText
 * @returns {{ files: Array<{ filePath: string, fileName: string, language: string, code: string }>, hasWebPreview: boolean }}
 */
export function extractProjectFiles(markdownText) {
  if (!markdownText || typeof markdownText !== "string") {
    return { files: [], hasWebPreview: false };
  }

  const lines = markdownText.replace(/\r\n/g, "\n").split("\n");
  const parsedBlocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const fenceOpen = /^```([^\s:]+)(?:[:\s]+([^\n]+))?\s*$/.exec(line.trim());

    if (!fenceOpen) {
      i += 1;
      continue;
    }

    const rawLang = (fenceOpen[1] || "text").trim().toLowerCase();
    const rawMeta = (fenceOpen[2] || "").replace(/^(?:filename|file|path)\s*=\s*/i, "").trim();
    const taggedPath = rawMeta ? sanitizeProjectPath(rawMeta) : "";

    // Inspect up to 3 preceding lines for a non-empty filename heading/paragraph
    const precedingCandidates = [];
    for (let k = i - 1; k >= 0 && k >= i - 3; k -= 1) {
      const candidateTrimmed = lines[k].trim();
      if (candidateTrimmed.startsWith("```")) break;
      if (candidateTrimmed) {
        precedingCandidates.push(lines[k]);
        if (precedingCandidates.length >= 2) break;
      }
    }

    i += 1;
    const codeLines = [];
    while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
      codeLines.push(lines[i]);
      i += 1;
    }
    if (i < lines.length && /^```\s*$/.test(lines[i].trim())) {
      i += 1;
    }

    let resolvedPath = "";
    let finalCodeLines = codeLines;

    if (taggedPath && (taggedPath.includes(".") || taggedPath.includes("/"))) {
      resolvedPath = taggedPath;
    } else {
      const headerHit = extractHeaderFilename(codeLines);
      if (headerHit.filePath) {
        resolvedPath = headerHit.filePath;
        if (headerHit.stripFirstLine) {
          finalCodeLines = codeLines.slice(1);
        }
      } else {
        for (const candidateLine of precedingCandidates) {
          const hintPath = extractPrecedingLineFilename(candidateLine);
          if (hintPath) {
            resolvedPath = hintPath;
            break;
          }
        }
      }
    }

    parsedBlocks.push({
      rawLang,
      resolvedPath,
      code: finalCodeLines.join("\n").replace(/^\n+/, "")
    });
  }

  // Fallback bundling: if response has an HTML block plus a CSS or JS block without explicit filenames,
  // default unlabeled web blocks to index.html, style.css, and app.js so Open Live Canvas activates.
  const hasHtmlBlock = parsedBlocks.some(
    (b) => isHtmlLang(b.rawLang) || ["html", "htm"].includes(getExtension(b.resolvedPath))
  );
  const hasCssOrJsBlock = parsedBlocks.some(
    (b) =>
      isCssLang(b.rawLang) ||
      isJsLang(b.rawLang) ||
      ["css", "js", "mjs"].includes(getExtension(b.resolvedPath))
  );

  const usedDefaultPaths = new Set(
    parsedBlocks.map((b) => b.resolvedPath).filter(Boolean)
  );

  if (hasHtmlBlock && hasCssOrJsBlock) {
    for (const block of parsedBlocks) {
      if (!block.resolvedPath && (isHtmlLang(block.rawLang) || isCssLang(block.rawLang) || isJsLang(block.rawLang))) {
        block.resolvedPath = claimDefaultWebPath(block.rawLang, usedDefaultPaths);
      }
    }
  }

  const fileMap = new Map();
  for (const block of parsedBlocks) {
    if (!block.resolvedPath) continue;
    const ext = getExtension(block.resolvedPath);
    const language = EXT_TO_LANG[ext] || block.rawLang || "text";
    const fileName = block.resolvedPath.split("/").pop() || block.resolvedPath;

    fileMap.set(block.resolvedPath, {
      filePath: block.resolvedPath,
      fileName,
      language,
      code: block.code
    });
  }

  const files = Array.from(fileMap.values());
  const hasWebPreview = files.some((f) => {
    const ext = getExtension(f.filePath);
    return ext === "html" || ext === "htm";
  }) || (
    files.some((f) => WEB_EXTENSIONS.has(getExtension(f.filePath))) &&
    files.some((f) => ["css", "js", "html", "htm"].includes(getExtension(f.filePath)))
  );

  return { files, hasWebPreview };
}

function normalizeBasename(pathStr) {
  return sanitizeProjectPath(pathStr).split("/").pop()?.toLowerCase() || "";
}

function findMatchingAsset(files, refHref, targetExts) {
  const cleanRef = sanitizeProjectPath(String(refHref || "").split("?")[0].split("#")[0]);
  if (!cleanRef) return null;

  const exact = files.find(
    (f) => f.filePath.toLowerCase() === cleanRef.toLowerCase() && targetExts.includes(getExtension(f.filePath))
  );
  if (exact) return exact;

  const refBase = normalizeBasename(cleanRef);
  return (
    files.find(
      (f) => normalizeBasename(f.filePath) === refBase && targetExts.includes(getExtension(f.filePath))
    ) || null
  );
}

/**
 * Bundles extracted HTML, CSS, and JS files into a single runnable `srcDoc` HTML string
 * for sandboxed iframe live preview.
 *
 * @param {Array<{ filePath: string, fileName: string, language: string, code: string }>} files
 * @returns {{ srcDoc: string, hasPreview: boolean }}
 */
export function bundleProjectToHtml(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { srcDoc: "", hasPreview: false };
  }

  const htmlFile =
    files.find((f) => f.filePath.toLowerCase() === "index.html") ||
    files.find((f) => normalizeBasename(f.filePath) === "index.html") ||
    files.find((f) => ["html", "htm"].includes(getExtension(f.filePath)));

  const cssFiles = files.filter((f) => getExtension(f.filePath) === "css");
  const jsFiles = files.filter((f) => ["js", "mjs"].includes(getExtension(f.filePath)));

  if (!htmlFile && cssFiles.length === 0 && jsFiles.length === 0) {
    return { srcDoc: "", hasPreview: false };
  }

  const inlinedCssPaths = new Set();
  const inlinedJsPaths = new Set();

  let html = htmlFile ? htmlFile.code : "";

  if (html) {
    // Inline matching <link rel="stylesheet" href="..."> tags
    html = html.replace(/<link\b[^>]*>/gi, (tag) => {
      if (!/rel\s*=\s*["']?stylesheet["']?/i.test(tag) && !/href\s*=\s*["'][^"']+\.css["']/i.test(tag)) {
        return tag;
      }
      const hrefMatch = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
      if (!hrefMatch?.[1]) return tag;
      const matchedCss = findMatchingAsset(cssFiles, hrefMatch[1], ["css"]);
      if (!matchedCss) return tag;

      inlinedCssPaths.add(matchedCss.filePath);
      return `<style data-vexa-file="${matchedCss.filePath}">\n${matchedCss.code}\n</style>`;
    });

    // Inline matching <script src="..."></script> tags
    html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (fullTag, attrs) => {
      const srcMatch = /src\s*=\s*["']([^"']+)["']/i.exec(attrs || "");
      if (!srcMatch?.[1]) return fullTag;
      const matchedJs = findMatchingAsset(jsFiles, srcMatch[1], ["js", "mjs"]);
      if (!matchedJs) return fullTag;

      inlinedJsPaths.add(matchedJs.filePath);
      const isModule = /type\s*=\s*["']module["']/i.test(attrs || "");
      const safeJs = matchedJs.code.replace(/<\/script>/gi, "<\\/script>");
      return `<script${isModule ? ' type="module"' : ""} data-vexa-file="${matchedJs.filePath}">\n${safeJs}\n</script>`;
    });
  } else {
    html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>VEXA Live Preview</title>
</head>
<body>
  <div id="app"></div>
</body>
</html>`;
  }

  const remainingCss = cssFiles
    .filter((f) => !inlinedCssPaths.has(f.filePath))
    .map((f) => `<style data-vexa-file="${f.filePath}">\n${f.code}\n</style>`)
    .join("\n");

  const remainingJs = jsFiles
    .filter((f) => !inlinedJsPaths.has(f.filePath))
    .map((f) => {
      const safeJs = f.code.replace(/<\/script>/gi, "<\\/script>");
      return `<script data-vexa-file="${f.filePath}">\n${safeJs}\n</script>`;
    })
    .join("\n");

  if (remainingCss) {
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${remainingCss}\n</head>`);
    } else {
      html = `${remainingCss}\n${html}`;
    }
  }

  if (remainingJs) {
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${remainingJs}\n</body>`);
    } else {
      html = `${html}\n${remainingJs}`;
    }
  }

  return { srcDoc: html, hasPreview: true };
}

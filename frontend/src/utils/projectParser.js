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

/**
 * Extracts a filename hint from the line immediately preceding a code fence,
 * e.g. `### index.html`, `**style.css**`, or `` `app.js` ``.
 */
function extractPrecedingLineFilename(prevLine) {
  if (!prevLine || typeof prevLine !== "string") return "";
  const trimmed = prevLine.trim();
  if (trimmed.length > 100) return "";

  const match = /(?:^|[\s`*#\-:])([a-zA-Z0-9_\-./]+\.(?:html|htm|css|js|jsx|ts|tsx|json|py|svg))(?:[\s`*:]*)$/i.exec(trimmed);
  if (!match?.[1]) return "";
  return sanitizeProjectPath(match[1]);
}

function getExtension(filePath) {
  const parts = String(filePath).toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() : "";
}

/**
 * Extracts multi-file code deliverables from a VEXA markdown response.
 * Supports ` ```lang:path/to/file.ext `, `// filename: path/to/file.ext`,
 * and preceding-line filename headings.
 *
 * @param {string} markdownText
 * @returns {{ files: Array<{ filePath: string, fileName: string, language: string, code: string }>, hasWebPreview: boolean }}
 */
export function extractProjectFiles(markdownText) {
  if (!markdownText || typeof markdownText !== "string") {
    return { files: [], hasWebPreview: false };
  }

  const lines = markdownText.split("\n");
  const fileMap = new Map();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const fenceOpen = /^```([^\s:]+)(?::([^\n]+))?\s*$/.exec(line.trim());

    if (!fenceOpen) {
      i += 1;
      continue;
    }

    const rawLang = (fenceOpen[1] || "text").trim().toLowerCase();
    const taggedPath = fenceOpen[2] ? sanitizeProjectPath(fenceOpen[2]) : "";

    // Find non-empty preceding line for optional fallback hint
    let prevNonEmpty = "";
    for (let k = i - 1; k >= 0 && k >= i - 2; k -= 1) {
      if (lines[k].trim()) {
        prevNonEmpty = lines[k];
        break;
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
        const hintPath = extractPrecedingLineFilename(prevNonEmpty);
        if (hintPath) {
          resolvedPath = hintPath;
        }
      }
    }

    if (!resolvedPath) {
      continue;
    }

    const ext = getExtension(resolvedPath);
    const language = EXT_TO_LANG[ext] || rawLang || "text";
    const fileName = resolvedPath.split("/").pop() || resolvedPath;
    const code = finalCodeLines.join("\n").replace(/^\n+/, "");

    fileMap.set(resolvedPath, {
      filePath: resolvedPath,
      fileName,
      language,
      code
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

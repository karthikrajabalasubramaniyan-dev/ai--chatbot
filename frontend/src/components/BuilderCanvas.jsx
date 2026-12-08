import React, { useMemo, useState, useEffect } from "react";
import {
  FolderOpen,
  RefreshCw,
  Monitor,
  Smartphone,
  Eye,
  Code2,
  X,
  Copy,
  Check,
  Download,
  FileCode,
  Zap
} from "lucide-react";
import { bundleProjectToHtml } from "../utils/projectParser";
import { isFileSystemAccessSupported } from "../utils/localFolderSync";

export default function BuilderCanvas({
  isOpen,
  files = [],
  linkedFolderHandle = null,
  syncStatus = null,
  autoSync = false,
  onToggleAutoSync,
  onLinkFolder,
  onSyncFiles,
  onDownloadZip,
  onClose
}) {
  const { srcDoc, hasPreview } = useMemo(() => bundleProjectToHtml(files), [files]);
  const [activeTab, setActiveTab] = useState(hasPreview ? "preview" : "code");
  const [viewport, setViewport] = useState("desktop"); // "desktop" | "mobile"
  const [selectedFileIdx, setSelectedFileIdx] = useState(0);
  const [copiedFile, setCopiedFile] = useState(false);

  const fsSupported = isFileSystemAccessSupported();

  // Switch cleanly when new files arrive
  useEffect(() => {
    setSelectedFileIdx(0);
    if (!hasPreview) {
      setActiveTab("code");
    } else if (files.length > 0) {
      setActiveTab("preview");
    }
  }, [files, hasPreview]);

  if (!isOpen) return null;

  const safeIdx = selectedFileIdx < files.length ? selectedFileIdx : 0;
  const activeFile = files[safeIdx] || null;
  const isSyncing = syncStatus?.type === "syncing";

  const handleCopyCode = () => {
    if (!activeFile) return;
    navigator.clipboard.writeText(activeFile.code || "");
    setCopiedFile(true);
    setTimeout(() => setCopiedFile(false), 1800);
  };

  return (
    <aside className="vexa-builder-canvas" aria-label="VEXA Builder Workspace">
      {/* Top Toolbar */}
      <div className="builder-topbar">
        <div className="builder-topbar-left">
          <div className="builder-brand-badge">
            <span className="builder-dot" />
            <span>Builder</span>
          </div>

          {fsSupported ? (
            <>
              <button
                type="button"
                className={`builder-btn ${linkedFolderHandle ? "linked" : ""}`}
                onClick={onLinkFolder}
                title={linkedFolderHandle ? `Linked folder: ${linkedFolderHandle.name}` : "Link a local project folder on your laptop"}
              >
                <FolderOpen size={13} />
                <span className="builder-folder-label">
                  {linkedFolderHandle ? linkedFolderHandle.name : "Link Folder"}
                </span>
              </button>

              <button
                type="button"
                className="builder-btn primary"
                onClick={() => onSyncFiles?.(files)}
                disabled={files.length === 0 || isSyncing}
                title={
                  linkedFolderHandle
                    ? `Write ${files.length} files directly into "${linkedFolderHandle.name}"`
                    : "Link a folder and write generated files"
                }
              >
                <RefreshCw size={13} className={isSyncing ? "spin-icon" : ""} />
                <span>{isSyncing ? "Syncing..." : "Sync Files Now"}</span>
              </button>

              {linkedFolderHandle && typeof onToggleAutoSync === "function" && (
                <button
                  type="button"
                  className={`builder-btn compact ${autoSync ? "active" : ""}`}
                  onClick={onToggleAutoSync}
                  title="Automatically write new Agent files to your linked folder"
                >
                  <Zap size={12} />
                  <span>Auto</span>
                </button>
              )}
            </>
          ) : null}

          <button
            type="button"
            className="builder-btn compact"
            onClick={() => onDownloadZip?.(files)}
            disabled={files.length === 0}
            title="Download all generated files as a ZIP archive"
          >
            <Download size={13} />
            <span>ZIP</span>
          </button>
        </div>

        <div className="builder-topbar-right">
          {/* Preview / Code Tab Switcher */}
          <div className="builder-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "preview"}
              className={`builder-seg-btn ${activeTab === "preview" ? "active" : ""}`}
              onClick={() => setActiveTab("preview")}
              disabled={!hasPreview}
              title={hasPreview ? "Live HTML/CSS/JS Preview" : "No HTML preview available for these files"}
            >
              <Eye size={13} />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "code"}
              className={`builder-seg-btn ${activeTab === "code" ? "active" : ""}`}
              onClick={() => setActiveTab("code")}
              title="Inspect generated project files"
            >
              <Code2 size={13} />
              <span>Code</span>
            </button>
          </div>

          {/* Desktop / Mobile Viewport Toggle */}
          {activeTab === "preview" && hasPreview && (
            <div className="builder-segmented">
              <button
                type="button"
                className={`builder-seg-icon ${viewport === "desktop" ? "active" : ""}`}
                onClick={() => setViewport("desktop")}
                title="Desktop viewport"
                aria-label="Desktop viewport"
              >
                <Monitor size={13} />
              </button>
              <button
                type="button"
                className={`builder-seg-icon ${viewport === "mobile" ? "active" : ""}`}
                onClick={() => setViewport("mobile")}
                title="Mobile viewport (390px)"
                aria-label="Mobile viewport"
              >
                <Smartphone size={13} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="builder-close-btn"
            onClick={onClose}
            title="Close Builder Canvas"
            aria-label="Close Builder Canvas"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Sync / Folder Status Banner */}
      {syncStatus?.text && (
        <div className={`builder-status-banner ${syncStatus.type || "info"}`}>
          <span>{syncStatus.text}</span>
        </div>
      )}

      {/* Body: Live Sandboxed Preview or Multi-File Code Inspector */}
      <div className="builder-body">
        {activeTab === "preview" && hasPreview ? (
          <div className={`builder-preview-stage ${viewport === "mobile" ? "is-mobile" : ""}`}>
            <div className={`builder-iframe-frame ${viewport === "mobile" ? "mobile-frame" : "desktop-frame"}`}>
              <iframe
                title="VEXA Builder Live Preview"
                className="builder-preview-iframe"
                sandbox="allow-scripts allow-forms allow-modals"
                srcDoc={srcDoc}
              />
            </div>
          </div>
        ) : (
          <div className="builder-code-view">
            {/* File Tree Tabs */}
            <div className="builder-file-tabs-bar">
              <div className="builder-file-tabs" role="tablist">
                {files.map((file, idx) => (
                  <button
                    key={`${file.filePath}-${idx}`}
                    type="button"
                    role="tab"
                    aria-selected={idx === safeIdx}
                    className={`builder-file-tab ${idx === safeIdx ? "active" : ""}`}
                    onClick={() => setSelectedFileIdx(idx)}
                    title={file.filePath}
                  >
                    <FileCode size={12} />
                    <span>{file.filePath}</span>
                  </button>
                ))}
              </div>

              {activeFile && (
                <button
                  type="button"
                  className={`builder-copy-btn ${copiedFile ? "copied" : ""}`}
                  onClick={handleCopyCode}
                  title={`Copy ${activeFile.filePath}`}
                >
                  {copiedFile ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedFile ? "Copied" : "Copy"}</span>
                </button>
              )}
            </div>

            {/* Code Display */}
            {activeFile ? (
              <pre className="builder-code-pre">
                <code>{activeFile.code}</code>
              </pre>
            ) : (
              <div className="builder-empty-state">
                <Code2 size={28} />
                <p>No files loaded yet. Ask VEXA in Agent mode to build a website or app.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

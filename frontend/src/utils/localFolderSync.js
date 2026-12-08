// Local Folder Sync (File System Access API) & Zero-Dependency ZIP Fallback for VEXA Builder Workspace
import { sanitizeProjectPath } from "./projectParser";

/**
 * Checks whether the current browser supports the File System Access API (`showDirectoryPicker`).
 */
export function isFileSystemAccessSupported() {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

/**
 * Prompts the user to pick a local project folder with read-write access.
 * Returns null if cancelled; rethrows unexpected errors.
 */
export async function pickLocalProjectFolder() {
  if (!isFileSystemAccessSupported()) {
    throw new Error("File System Access API is not supported in this browser. Use Download ZIP instead.");
  }
  try {
    const dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    return dirHandle;
  } catch (err) {
    if (err?.name === "AbortError") {
      return null;
    }
    throw err;
  }
}

/**
 * Ensures read/write permission is granted on an existing FileSystemDirectoryHandle.
 */
export async function verifyFolderWritePermission(dirHandle) {
  if (!dirHandle) return false;
  const opts = { mode: "readwrite" };
  if (typeof dirHandle.queryPermission === "function") {
    const current = await dirHandle.queryPermission(opts);
    if (current === "granted") return true;
  }
  if (typeof dirHandle.requestPermission === "function") {
    const requested = await dirHandle.requestPermission(opts);
    return requested === "granted";
  }
  return true;
}

/**
 * Writes/overwrites all generated files (including nested subdirectories like `src/App.jsx`)
 * directly into the linked local `FileSystemDirectoryHandle`.
 *
 * @param {FileSystemDirectoryHandle} dirHandle
 * @param {Array<{ filePath: string, code: string }>} files
 * @returns {Promise<{ writtenCount: number, writtenPaths: string[], errors: Array<{ filePath: string, error: string }> }>}
 */
export async function writeProjectFilesToFolder(dirHandle, files) {
  if (!dirHandle) {
    throw new Error("No local project folder is linked.");
  }
  if (!Array.isArray(files) || files.length === 0) {
    return { writtenCount: 0, writtenPaths: [], errors: [] };
  }

  const permitted = await verifyFolderWritePermission(dirHandle);
  if (!permitted) {
    throw new Error("Write permission denied for the selected folder.");
  }

  const writtenPaths = [];
  const errors = [];

  for (const file of files) {
    const safePath = sanitizeProjectPath(file.filePath || file.fileName);
    if (!safePath) continue;

    try {
      const segments = safePath.split("/");
      const fileName = segments.pop();
      let currentDir = dirHandle;

      for (const dirName of segments) {
        currentDir = await currentDir.getDirectoryHandle(dirName, { create: true });
      }

      const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(file.code ?? "");
      await writable.close();

      writtenPaths.push(safePath);
    } catch (err) {
      errors.push({
        filePath: safePath,
        error: err?.message || "Failed to write file"
      });
    }
  }

  return {
    writtenCount: writtenPaths.length,
    writtenPaths,
    errors
  };
}

// ---------------------------------------------------------------------------
// Minimal CRC32 + Uncompressed ZIP Archive Builder (no external dependencies)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Downloads all generated project files as a standard `.zip` archive (mobile/unsupported browser fallback).
 */
export function downloadProjectZip(files, zipFileName = "vexa-project.zip") {
  if (!Array.isArray(files) || files.length === 0) return false;

  const encoder = new TextEncoder();
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const safePath = sanitizeProjectPath(file.filePath || file.fileName);
    if (!safePath) continue;

    const nameBytes = encoder.encode(safePath);
    const dataBytes = encoder.encode(file.code ?? "");
    const checksum = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + filename)
    const localHeader = new ArrayBuffer(30);
    const lv = new DataView(localHeader);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // store (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    localChunks.push(new Uint8Array(localHeader), nameBytes, dataBytes);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = new ArrayBuffer(46);
    const cv = new DataView(centralHeader);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);

    centralChunks.push(new Uint8Array(centralHeader), nameBytes);
    offset += 30 + nameBytes.length + size;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const entryCount = files.filter((f) => sanitizeProjectPath(f.filePath || f.fileName)).length;

  // End of Central Directory Record (22 bytes)
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entryCount, true);
  ev.setUint16(10, entryCount, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blob = new Blob([...localChunks, ...centralChunks, new Uint8Array(eocd)], {
    type: "application/zip"
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = zipFileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return true;
}

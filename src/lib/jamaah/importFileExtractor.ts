// ============================================================================
// REAL FILE EXTRACTION & LOCAL OCR ENGINE (EXCEL, CSV, PDF DIGITAL/SCAN, IMAGE)
// 100% Local Processing (xlsx + pdfjs-dist + tesseract.js) — Zero PII sent externally.
// ============================================================================

import * as XLSX from "xlsx";
import { parseFlexibleDateToIso, validateImportFileSecurity } from "./importColumnMapper";
import type { ImportFileType } from "./types";

export interface ExtractedSheetResult {
  name: string;
  rawRows: string[][];
  nonEmptyRowCount: number;
  pageSourceMap?: Record<number, string>; // 0-based rawRow index -> "Halaman 1" / "Halaman 2 (OCR)"
}

export interface FileExtractionResult {
  fileName: string;
  fileType: ImportFileType;
  fileMime: string;
  fileSizeBytes: number;
  checksumSha256: string;
  sheets: ExtractedSheetResult[];
  activeSheetIndex: number;
  pageCount?: number;
  digitalPages?: number;
  ocrPages?: number;
  ocrConfidenceAvg?: number;
  rawExtractedText?: string;
  extractionDurationMs?: number;
  warnings: string[];
}

export interface ExtractionProgressCallback {
  (progressPct: number, statusMessage: string): void;
}

interface PositionedToken {
  text: string;
  x0: number;
  x1: number;
  y: number;
  height: number;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

function detectCsvDelimiter(sample: string): "," | ";" | "\t" {
  const firstLines = sample.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (ch: string) => (firstLines.match(new RegExp(ch === "\t" ? "\\t" : `\\${ch}`, "g")) || []).length;
  const semi = count(";");
  const tab = count("\t");
  const comma = count(",");
  if (tab > comma && tab >= semi) return "\t";
  if (semi > comma) return ";";
  return ",";
}

export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, ""); // strip UTF-8 BOM
  if (!text.trim()) return [];
  const delimiter = detectCsvDelimiter(text);
  const lines: string[][] = [];
  let row: string[] = [];
  let fieldStart = 0;
  let fieldParts: string[] | null = null;
  let inQuotes = false;

  const pushCell = (endIdx: number) => {
    const tail = text.slice(fieldStart, endIdx);
    const val = fieldParts ? (fieldParts.push(tail), fieldParts.join("")) : tail;
    row.push(val.trim());
    fieldParts = null;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (!inQuotes && i === fieldStart && !fieldParts) {
        inQuotes = true;
        fieldStart = i + 1;
      } else if (inQuotes) {
        const nextChar = text[i + 1];
        if (nextChar === '"') {
          if (!fieldParts) fieldParts = [];
          fieldParts.push(text.slice(fieldStart, i), '"');
          i++;
          fieldStart = i + 1;
        } else {
          if (!fieldParts) fieldParts = [];
          fieldParts.push(text.slice(fieldStart, i));
          inQuotes = false;
          fieldStart = i + 1;
        }
      }
    } else if (char === delimiter && !inQuotes) {
      pushCell(i);
      fieldStart = i + 1;
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      pushCell(i);
      if (char === "\r" && text[i + 1] === "\n") i++;
      fieldStart = i + 1;
      if (row.some((c) => c !== "")) {
        lines.push(row);
      }
      row = [];
    }
  }

  pushCell(text.length);
  if (row.some((c) => c !== "")) {
    lines.push(row);
  }
  return lines;
}

function formatExcelCellSafely(cell: XLSX.CellObject | undefined): string {
  if (!cell) return "";

  if (cell.t === "d" && cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
    const y = cell.v.getFullYear();
    const m = String(cell.v.getMonth() + 1).padStart(2, "0");
    const d = String(cell.v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  if (cell.t === "n" && typeof cell.v === "number") {
    const fmt = String(cell.z || "");
    const looksLikeDateFmt =
      fmt !== "General" &&
      /[dmy]/i.test(fmt.replace(/"[^"]*"/g, "")) &&
      cell.v > 1000 &&
      cell.v < 100000;

    if (looksLikeDateFmt) {
      const parsed = XLSX.SSF.parse_date_code(cell.v);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
      }
    }

    // Preserve long integers (phones/NIS) without scientific notation
    if (cell.w && !/[eE][+-]?\d+/.test(cell.w)) {
      return cell.w.trim();
    }
    if (Number.isInteger(cell.v)) {
      return cell.v.toFixed(0);
    }
    return String(cell.v).trim();
  }

  if (cell.w !== undefined && cell.w !== null) {
    return String(cell.w).trim();
  }
  if (cell.v !== undefined && cell.v !== null) {
    return String(cell.v).trim();
  }
  return "";
}

export async function extractExcelOrCsvBuffer(
  bytes: Uint8Array,
  fileName: string,
  fileType: "EXCEL" | "CSV",
  fileMime = ""
): Promise<FileExtractionResult> {
  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  const checksumSha256 = await computeSha256Hex(bytes);
  const warnings: string[] = [];

  if (fileType === "CSV") {
    const text = new TextDecoder("utf-8").decode(bytes);
    const rows = parseCsvRows(text);
    if (rows.length === 0) {
      throw new Error("File CSV kosong atau tidak memiliki baris data yang valid.");
    }
    const elapsed = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs);
    return {
      fileName,
      fileType: "CSV",
      fileMime: fileMime || "text/csv",
      fileSizeBytes: bytes.byteLength,
      checksumSha256,
      sheets: [
        {
          name: "CSV",
          rawRows: rows,
          nonEmptyRowCount: Math.max(0, rows.length - 1),
        },
      ],
      activeSheetIndex: 0,
      extractionDurationMs: elapsed,
      warnings,
    };
  }

  if (
    fileName.toLowerCase().endsWith(".xlsx") &&
    (bytes.byteLength < 4 || !(bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)))
  ) {
    throw new Error("File Excel (.xlsx) rusak atau bukan arsip XLSX yang valid.");
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, {
      type: "array",
      cellDates: true,
      cellNF: true,
      cellText: true,
      raw: false,
    });
  } catch {
    throw new Error("File Excel rusak atau terenkripsi sehingga tidak dapat dibaca.");
  }

  if (!wb.SheetNames || wb.SheetNames.length === 0) {
    throw new Error("Workbook Excel tidak memiliki worksheet.");
  }

  const sheets: ExtractedSheetResult[] = [];
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws || !ws["!ref"]) continue;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    const rawRows: string[][] = [];

    // Precompute column letters once per sheet instead of calling encode_cell per cell
    const colLetters: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      colLetters.push(XLSX.utils.encode_col(c));
    }

    for (let r = range.s.r; r <= range.e.r; r++) {
      const rowNumStr = String(r + 1);
      const rowCells: string[] = new Array(colLetters.length);
      let hasContent = false;
      for (let i = 0; i < colLetters.length; i++) {
        const val = formatExcelCellSafely(ws[colLetters[i] + rowNumStr] as XLSX.CellObject | undefined);
        if (val !== "") hasContent = true;
        rowCells[i] = val;
      }
      if (hasContent) {
        rawRows.push(rowCells);
      }
    }

    if (rawRows.length > 0) {
      sheets.push({
        name: sheetName,
        rawRows,
        nonEmptyRowCount: Math.max(0, rawRows.length - 1),
      });
    }
  }

  if (sheets.length === 0) {
    throw new Error("Semua worksheet pada file Excel kosong.");
  }

  if (sheets.length > 1) {
    warnings.push(`Ditemukan ${sheets.length} worksheet. Pilih worksheet yang ingin diimpor.`);
  }

  const elapsed = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs);
  return {
    fileName,
    fileType: "EXCEL",
    fileMime: fileMime || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileSizeBytes: bytes.byteLength,
    checksumSha256,
    sheets,
    activeSheetIndex: 0,
    extractionDurationMs: elapsed,
    warnings,
  };
}

/**
 * Reconstructs tabular rows & columns from positioned tokens (PDF text or OCR words),
 * or falls back cleanly to delimited list / key-value record parsing.
 */
export function reconstructTableFromTokens(tokens: PositionedToken[]): string[][] {
  const cleanTokens = tokens.filter((t) => t.text && t.text.trim() !== "");
  if (cleanTokens.length === 0) return [];

  const heights = cleanTokens.map((t) => t.height).filter((h) => h > 0).sort((a, b) => a - b);
  const medianHeight = heights.length ? heights[Math.floor(heights.length / 2)] : 12;
  const yTolerance = Math.max(4, medianHeight * 0.6);

  // Sort by Y ascending, then X ascending
  const sorted = [...cleanTokens].sort((a, b) => (Math.abs(a.y - b.y) <= yTolerance ? a.x0 - b.x0 : a.y - b.y));

  // Cluster into lines
  const lines: PositionedToken[][] = [];
  for (const tok of sorted) {
    const lastLine = lines[lines.length - 1];
    if (lastLine && Math.abs(lastLine[0].y - tok.y) <= yTolerance) {
      lastLine.push(tok);
    } else {
      lines.push([tok]);
    }
  }

  lines.forEach((line) => line.sort((a, b) => a.x0 - b.x0));

  // Check if plain delimited lines (| or ;) dominate
  const joinedLines = lines.map((l) => l.map((t) => t.text.trim()).join(" "));
  const pipeLines = joinedLines.filter((l) => (l.match(/\|/g) || []).length >= 2);
  if (pipeLines.length >= 2) {
    return joinedLines
      .filter((l) => l.includes("|"))
      .map((l) =>
        l
          .split("|")
          .map((c) => c.trim())
          .filter((_, idx, arr) => !(idx === 0 && arr[0] === "") && !(idx === arr.length - 1 && arr[arr.length - 1] === ""))
      );
  }

  // Merge adjacent tokens on each line into cell segments using horizontal gap threshold
  const gapThreshold = Math.max(10, medianHeight * 1.15);
  const lineSegments: Array<Array<{ text: string; x0: number; x1: number }>> = lines.map((line) => {
    const segs: Array<{ text: string; x0: number; x1: number }> = [];
    for (const tok of line) {
      const prev = segs[segs.length - 1];
      if (prev && tok.x0 - prev.x1 <= gapThreshold) {
        prev.text = `${prev.text} ${tok.text.trim()}`.trim();
        prev.x1 = Math.max(prev.x1, tok.x1);
      } else {
        segs.push({ text: tok.text.trim(), x0: tok.x0, x1: tok.x1 });
      }
    }
    return segs;
  });

  // Build global column intervals from lines that look tabular (>= 2 segments)
  const tabularLines = lineSegments.filter((segs) => segs.length >= 2);
  if (tabularLines.length >= 2) {
    const colIntervals: Array<{ x0: number; x1: number }> = [];
    for (const segs of tabularLines) {
      for (const seg of segs) {
        const match = colIntervals.find(
          (iv) => Math.min(iv.x1, seg.x1) - Math.max(iv.x0, seg.x0) >= -Math.max(4, medianHeight * 0.3)
        );
        if (match) {
          match.x0 = Math.min(match.x0, seg.x0);
          match.x1 = Math.max(match.x1, seg.x1);
        } else {
          colIntervals.push({ x0: seg.x0, x1: seg.x1 });
        }
      }
    }

    colIntervals.sort((a, b) => a.x0 - b.x0);

    if (colIntervals.length >= 2) {
      const gridRows: string[][] = [];
      for (const segs of lineSegments) {
        if (segs.length === 0) continue;
        // Skip single-token page footers/banners if they span poorly, unless we keep all non-empty rows
        const row = Array(colIntervals.length).fill("");
        for (const seg of segs) {
          const segCenter = (seg.x0 + seg.x1) / 2;
          let bestCol = 0;
          let bestDist = Infinity;
          colIntervals.forEach((iv, idx) => {
            if (segCenter >= iv.x0 - 4 && segCenter <= iv.x1 + 4) {
              bestCol = idx;
              bestDist = 0;
            } else {
              const ivCenter = (iv.x0 + iv.x1) / 2;
              const d = Math.abs(segCenter - ivCenter);
              if (d < bestDist) {
                bestDist = d;
                bestCol = idx;
              }
            }
          });
          row[bestCol] = row[bestCol] ? `${row[bestCol]} ${seg.text}` : seg.text;
        }
        if (row.some((c) => c !== "")) {
          gridRows.push(row);
        }
      }
      if (gridRows.length >= 2) {
        return gridRows;
      }
    }
  }

  // Fallback: Key-Value block parser (for scanned forms / KK / Akta / bio lists)
  const kvRows = parseKeyValueLinesToTable(joinedLines);
  if (kvRows.length >= 2) return kvRows;

  // Last fallback: 2+ spaces split
  return joinedLines
    .map((l) => l.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean))
    .filter((r) => r.length > 0);
}

export function parseKeyValueLinesToTable(lines: string[]): string[][] {
  const keyMatchers: Array<{ regex: RegExp; canonical: string }> = [
    { regex: /^nama(\s+lengkap|\s+jama'?ah|\s+santri)?\s*[:=-]\s*(.+)$/i, canonical: "Nama Lengkap" },
    { regex: /^(jenis\s+kelamin|jk|gender)\s*[:=-]\s*(.+)$/i, canonical: "Jenis Kelamin" },
    { regex: /^(tanggal\s+lahir|tgl\s+lahir|ttl|dob)\s*[:=-]\s*(.+)$/i, canonical: "Tanggal Lahir" },
    { regex: /^(desa(\s+internal)?|wilayah)\s*[:=-]\s*(.+)$/i, canonical: "Desa Internal" },
    { regex: /^(kelompok(\s+binaan)?|grup)\s*[:=-]\s*(.+)$/i, canonical: "Kelompok" },
    { regex: /^(nama\s+sekolah|sekolah)\s*[:=-]\s*(.+)$/i, canonical: "Nama Sekolah" },
    { regex: /^(pendidikan|jenjang)\s*[:=-]\s*(.+)$/i, canonical: "Pendidikan" },
    { regex: /^(kelas)\s*[:=-]\s*(.+)$/i, canonical: "Kelas" },
    { regex: /^(status(\s+jama'?ah)?)\s*[:=-]\s*(.+)$/i, canonical: "Status" },
    { regex: /^(no\.?\s*hp|nomor\s*hp|whatsapp|wa|telepon|telp)\s*[:=-]\s*(.+)$/i, canonical: "No HP" },
    { regex: /^(alamat(\s+lengkap)?|domisili)\s*[:=-]\s*(.+)$/i, canonical: "Alamat" },
    { regex: /^(nama\s+orang\s+tua|orang\s+tua|wali|ortu)\s*[:=-]\s*(.+)$/i, canonical: "Nama Orang Tua" },
    { regex: /^(nis(\s+internal)?)\s*[:=-]\s*(.+)$/i, canonical: "NIS" },
  ];

  const records: Array<Record<string, string>> = [];
  let current: Record<string, string> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (Object.keys(current).length > 0) {
        records.push(current);
        current = {};
      }
      continue;
    }
    for (const km of keyMatchers) {
      const m = line.match(km.regex);
      if (m) {
        const val = m[m.length - 1].trim();
        if (km.canonical === "Nama Lengkap" && current["Nama Lengkap"]) {
          records.push(current);
          current = {};
        }
        current[km.canonical] = val;
        break;
      }
    }
  }
  if (Object.keys(current).length > 0) records.push(current);
  if (records.length === 0) return [];

  const allHeaders = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
  if (allHeaders.length < 2) return [];
  return [allHeaders, ...records.map((r) => allHeaders.map((h) => r[h] || ""))];
}

async function getPdfJsModule() {
  if (typeof window !== "undefined") {
    const pdfjs = await import("pdfjs-dist");
    if (pdfjs.GlobalWorkerOptions) {
      const workerMod = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
    }
    return pdfjs;
  }
  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

async function preprocessImageForOcr(
  imageBytes: Uint8Array,
  mimeType: string
): Promise<{ ocrSource: Blob | Uint8Array; previewNote?: string }> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { ocrSource: imageBytes };
  }

  const copy = new Uint8Array(imageBytes.byteLength);
  copy.set(imageBytes);
  const blob = new Blob([copy.buffer], { type: mimeType || "image/png" });
  const objectUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Gambar rusak atau tidak dapat didekode."));
      el.src = objectUrl;
    });

    // Upscale low-resolution photos for better Tesseract accuracy
    const scale = img.naturalWidth < 1200 ? Math.min(2.2, 1600 / Math.max(1, img.naturalWidth)) : 1;
    const width = Math.round(img.naturalWidth * scale);
    const height = Math.round(img.naturalHeight * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ocrSource: blob };

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    // Grayscale + mild contrast stretch to help with camera shadows/low contrast
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    let minLum = 255;
    let maxLum = 0;
    const lums = new Uint8Array(width * height);

    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      lums[p] = lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }

    const span = Math.max(1, maxLum - minLum);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const stretched = span < 220 ? Math.round(((lums[p] - minLum) / span) * 255) : lums[p];
      data[i] = stretched;
      data[i + 1] = stretched;
      data[i + 2] = stretched;
      data[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Gagal memproses canvas OCR"))), "image/png");
    });
    return { ocrSource: outBlob };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function runLocalTesseractOcr(
  source: Blob | Uint8Array | HTMLCanvasElement,
  onProgress?: ExtractionProgressCallback
): Promise<{
  text: string;
  confidence: number;
  tokens: PositionedToken[];
}> {
  const { createWorker } = await import("tesseract.js");
  onProgress?.(15, "Memuat model OCR lokal (Bahasa Indonesia & Inggris)...");

  const worker = await createWorker(["ind", "eng"], 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (m.status === "recognizing text" && typeof m.progress === "number") {
        onProgress?.(25 + Math.round(m.progress * 65), `Menjalankan OCR (${Math.round(m.progress * 100)}%)...`);
      }
    },
  });

  try {
    const result = await worker.recognize(source as Parameters<typeof worker.recognize>[0]);
    const data = result.data as {
      text?: string;
      confidence?: number;
      words?: Array<{
        text: string;
        bbox: { x0: number; y0: number; x1: number; y1: number };
      }>;
    };

    const tokens: PositionedToken[] = (data.words || [])
      .filter((w) => w.text && w.text.trim() !== "")
      .map((w) => ({
        text: w.text.trim(),
        x0: w.bbox.x0,
        x1: w.bbox.x1,
        y: (w.bbox.y0 + w.bbox.y1) / 2,
        height: Math.max(8, w.bbox.y1 - w.bbox.y0),
      }));

    return {
      text: (data.text || "").trim(),
      confidence: Math.round(data.confidence || 0),
      tokens,
    };
  } finally {
    await worker.terminate();
  }
}

export async function extractPdfBuffer(
  bytes: Uint8Array,
  fileName: string,
  options?: { onProgress?: ExtractionProgressCallback }
): Promise<FileExtractionResult> {
  const checksumSha256 = await computeSha256Hex(bytes);
  const warnings: string[] = [];
  const pdfjs = await getPdfJsModule();

  let pdfDoc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      disableWorker: typeof window === "undefined",
      useSystemFonts: true,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/password/i.test(msg)) {
      throw new Error("PDF dilindungi kata sandi dan tidak dapat dibaca.");
    }
    throw new Error("File PDF rusak atau formatnya tidak valid.");
  }

  const pageCount: number = pdfDoc.numPages || 0;
  if (pageCount === 0) {
    throw new Error("Dokumen PDF tidak memiliki halaman.");
  }

  const combinedRows: string[][] = [];
  const pageSourceMap: Record<number, string> = {};
  let headerSignature = "";
  let digitalPages = 0;
  let ocrPages = 0;
  const ocrConfidences: number[] = [];
  const textSnippets: string[] = [];

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const pctBase = Math.round(((pageNum - 1) / pageCount) * 85);
    options?.onProgress?.(10 + pctBase, `Membaca halaman PDF ${pageNum} dari ${pageCount}...`);

    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();

    const pdfTokens: PositionedToken[] = [];
    for (const item of textContent.items as Array<{
      str?: string;
      transform?: number[];
      width?: number;
      height?: number;
    }>) {
      const str = (item.str || "").trim();
      if (!str || !item.transform) continue;
      const x = item.transform[4];
      // Convert PDF bottom-up Y into top-down Y
      const y = viewport.height - item.transform[5];
      const h = Math.max(8, Math.abs(item.height || item.transform[3] || 10));
      const w = Math.max(4, item.width || str.length * (h * 0.5));
      pdfTokens.push({ text: str, x0: x, x1: x + w, y, height: h });
    }

    const totalDigitalChars = pdfTokens.reduce((acc, t) => acc + t.text.length, 0);
    let pageRows: string[][] = [];
    let pageTag = `Halaman ${pageNum}`;

    if (totalDigitalChars >= 15) {
      digitalPages++;
      pageRows = reconstructTableFromTokens(pdfTokens);
      textSnippets.push(pdfTokens.map((t) => t.text).join(" "));
    } else {
      // Scanned PDF page: render to canvas in browser and run local OCR
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        ocrPages++;
        pageTag = `Halaman ${pageNum} (OCR)`;
        const ocrViewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(ocrViewport.width);
        canvas.height = Math.round(ocrViewport.height);
        const ctx = canvas.getContext("2d");
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport: ocrViewport }).promise;
          const ocrRes = await runLocalTesseractOcr(canvas, (p, msg) =>
            options?.onProgress?.(p, `Hal ${pageNum}/${pageCount}: ${msg}`)
          );
          ocrConfidences.push(ocrRes.confidence);
          textSnippets.push(ocrRes.text);
          pageRows = reconstructTableFromTokens(ocrRes.tokens);
        }
      } else {
        warnings.push(`Halaman ${pageNum} berupa hasil scan dan memerlukan lingkungan browser untuk OCR.`);
      }
    }

    if (pageRows.length === 0) {
      warnings.push(`Halaman ${pageNum} tidak menghasilkan teks atau tabel yang terbaca.`);
      continue;
    }

    // Deduplicate repeated table header on subsequent pages
    const firstRowSig = pageRows[0].map((c) => c.toLowerCase().trim()).join("|");
    if (pageNum === 1) {
      headerSignature = firstRowSig;
    } else if (headerSignature && firstRowSig === headerSignature) {
      pageRows = pageRows.slice(1);
    }

    for (const r of pageRows) {
      const idx = combinedRows.length;
      combinedRows.push(r);
      pageSourceMap[idx] = pageTag;
    }
  }

  if (combinedRows.length === 0) {
    throw new Error(
      "Tidak ada teks atau tabel Jama'ah yang dapat diekstrak dari PDF ini. Pastikan dokumen jelas dan tidak terenkripsi."
    );
  }

  const ocrConfidenceAvg =
    ocrConfidences.length > 0
      ? Math.round(ocrConfidences.reduce((a, b) => a + b, 0) / ocrConfidences.length)
      : undefined;

  if (ocrConfidenceAvg !== undefined && ocrConfidenceAvg < 65) {
    warnings.push(
      `Akurasi OCR rata-rata ${ocrConfidenceAvg}% (dokumen scan kurang tajam). Periksa hasil pratinjau dengan teliti.`
    );
  }

  return {
    fileName,
    fileType: "PDF",
    fileMime: "application/pdf",
    fileSizeBytes: bytes.byteLength,
    checksumSha256,
    sheets: [
      {
        name: `PDF (${pageCount} Halaman)`,
        rawRows: combinedRows,
        nonEmptyRowCount: Math.max(0, combinedRows.length - 1),
        pageSourceMap,
      },
    ],
    activeSheetIndex: 0,
    pageCount,
    digitalPages,
    ocrPages,
    ocrConfidenceAvg,
    rawExtractedText: textSnippets.join("\n---\n").slice(0, 8000),
    warnings,
  };
}

export async function extractImageBuffer(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  options?: { onProgress?: ExtractionProgressCallback }
): Promise<FileExtractionResult> {
  const checksumSha256 = await computeSha256Hex(bytes);
  const warnings: string[] = [];

  options?.onProgress?.(10, "Menyiapkan prapemrosesan gambar untuk OCR...");
  const { ocrSource } = await preprocessImageForOcr(bytes, mimeType);
  const ocrRes = await runLocalTesseractOcr(ocrSource, options?.onProgress);

  const rows = reconstructTableFromTokens(ocrRes.tokens);
  if (rows.length === 0) {
    throw new Error(
      "OCR tidak berhasil menemukan teks terstruktur pada gambar. Pastikan foto tidak buram dan pencahayaan cukup."
    );
  }

  if (ocrRes.confidence < 65) {
    warnings.push(
      `Kepercayaan OCR ${ocrRes.confidence}% (gambar agak buram/miring). Harap periksa dan perbaiki kolom sebelum konfirmasi impor.`
    );
  }

  const pageSourceMap: Record<number, string> = {};
  rows.forEach((_, idx) => {
    pageSourceMap[idx] = `Gambar OCR (${ocrRes.confidence}%)`;
  });

  return {
    fileName,
    fileType: "IMAGE",
    fileMime: mimeType || "image/png",
    fileSizeBytes: bytes.byteLength,
    checksumSha256,
    sheets: [
      {
        name: `Hasil OCR Gambar (${ocrRes.confidence}%)`,
        rawRows: rows,
        nonEmptyRowCount: Math.max(0, rows.length - 1),
        pageSourceMap,
      },
    ],
    activeSheetIndex: 0,
    pageCount: 1,
    ocrPages: 1,
    ocrConfidenceAvg: ocrRes.confidence,
    rawExtractedText: ocrRes.text,
    warnings,
  };
}

export async function extractAnyImportFile(
  file: File,
  options?: { onProgress?: ExtractionProgressCallback }
): Promise<FileExtractionResult> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const sec = validateImportFileSecurity({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    headerBytes: bytes.slice(0, 16),
  });

  if (!sec.valid || !sec.fileType) {
    throw new Error(sec.error || "File tidak valid.");
  }

  options?.onProgress?.(5, `Memeriksa keamanan file (${sec.fileType})...`);

  if (sec.fileType === "EXCEL" || sec.fileType === "CSV") {
    options?.onProgress?.(40, "Membaca worksheet dan menormalisasi format...");
    const res = await extractExcelOrCsvBuffer(bytes, file.name, sec.fileType, file.type);
    options?.onProgress?.(100, "Selesai membaca file.");
    return res;
  }

  if (sec.fileType === "PDF") {
    const res = await extractPdfBuffer(bytes, file.name, options);
    options?.onProgress?.(100, "Ekstraksi PDF selesai.");
    return res;
  }

  const res = await extractImageBuffer(bytes, file.name, file.type || "image/png", options);
  options?.onProgress?.(100, "OCR gambar selesai.");
  return res;
}

/**
 * Real OCR extractor for single-record KK / Akta Kelahiran / KTP upload inside manual registration form.
 * Replaces simulated dummy timeout with genuine Tesseract OCR parsing.
 */
export async function extractSingleDocumentOcr(
  file: File,
  onProgress?: ExtractionProgressCallback
): Promise<{
  rawText: string;
  confidence: number;
  fields: {
    namaLengkap?: string;
    jenisKelamin?: "Laki-laki" | "Perempuan";
    tanggalLahir?: string;
    alamat?: string;
    namaOrangTua?: string;
  };
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sec = validateImportFileSecurity({
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    headerBytes: bytes.slice(0, 16),
  });
  if (!sec.valid || sec.fileType !== "IMAGE") {
    throw new Error(sec.error || "Pilih file gambar dokumen (.jpg, .png, .webp) yang valid.");
  }

  const { ocrSource } = await preprocessImageForOcr(bytes, file.type);
  const ocrRes = await runLocalTesseractOcr(ocrSource, onProgress);
  const text = ocrRes.text;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const fields: {
    namaLengkap?: string;
    jenisKelamin?: "Laki-laki" | "Perempuan";
    tanggalLahir?: string;
    alamat?: string;
    namaOrangTua?: string;
  } = {};

  for (const line of lines) {
    const namaM = line.match(/^nama(?:\s+lengkap)?\s*[:=-]\s*(.+)$/i);
    if (namaM && !fields.namaLengkap) fields.namaLengkap = namaM[1].trim();

    const jkM = line.match(/^(?:jenis\s+kelamin|kelamin|jk)\s*[:=-]\s*(.+)$/i);
    if (jkM && !fields.jenisKelamin) {
      const val = jkM[1].toLowerCase();
      if (val.includes("perempuan") || val.includes("wanita") || val === "p") fields.jenisKelamin = "Perempuan";
      else if (val.includes("laki") || val.includes("pria") || val === "l") fields.jenisKelamin = "Laki-laki";
    }

    const tglM = line.match(/^(?:tanggal\s+lahir|tgl\s+lahir|ttl|tempat.*lahir)\s*[:=-]\s*(.+)$/i);
    if (tglM && !fields.tanggalLahir) {
      const parsed = parseFlexibleDateToIso(tglM[1]);
      if (parsed.valid) fields.tanggalLahir = parsed.iso;
    }

    const alamatM = line.match(/^alamat\s*[:=-]\s*(.+)$/i);
    if (alamatM && !fields.alamat) fields.alamat = alamatM[1].trim();

    const ortuM = line.match(/^(?:nama\s+(?:ayah|ibu|orang\s+tua|wali))\s*[:=-]\s*(.+)$/i);
    if (ortuM && !fields.namaOrangTua) fields.namaOrangTua = ortuM[1].trim();
  }

  return {
    rawText: text,
    confidence: ocrRes.confidence,
    fields,
  };
}

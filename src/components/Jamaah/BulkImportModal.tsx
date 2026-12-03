import React, { useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileImage,
  FileSpreadsheet,
  FileText,
  History,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Upload,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchJamaahSnapshotFromServer,
  syncJamaahActionToServer,
  triggerBrowserDownload,
} from "@/lib/jamaah/actorClient";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import {
  autoMapColumns,
  IMPORT_TARGET_FIELDS,
  MAX_IMPORT_FILE_BYTES,
  type AutoColumnMappingResult,
  type ColumnMappingMap,
} from "@/lib/jamaah/importColumnMapper";
import {
  extractAnyImportFile,
  type FileExtractionResult,
} from "@/lib/jamaah/importFileExtractor";
import {
  buildAndValidateImportRows,
  computeImportValidationSummary,
  revalidateSinglePreparedRow,
  type ImportPreparedRow,
  type RawExtractedRow,
} from "@/lib/jamaah/importValidationEngine";
import {
  ALL_JAMAAH_STATUSES,
  type DesaInternalMaster,
  type ImportBatchItemResult,
  type ImportBatchRecord,
  type ImportDuplicateAction,
  type JamaahActorContext,
  type JamaahRecord,
  type JamaahStatus,
  type KelompokMaster,
} from "@/lib/jamaah/types";
import type { GenerusAppreciationPayload } from "./GenerusAppreciationModal";

interface BulkImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actor: JamaahActorContext;
  desas: DesaInternalMaster[];
  kelompoks: KelompokMaster[];
  existingJamaah: JamaahRecord[];
  importHistory: ImportBatchRecord[];
  onSwitchToManual?: () => void;
  onImportCompleted: (affectedIds?: string[]) => void;
  onAppreciationTriggered?: (payload: GenerusAppreciationPayload) => void;
}

type ImportStep = 1 | 2 | 3 | 4 | 5 | 6;
type Stage2Phase = "extracting" | "mapping";
type PreviewFilter = "ALL" | "VALID" | "INVALID" | "DUPLICATE" | "READY";

interface BulkImportApiResult {
  batch: ImportBatchRecord;
  isDuplicateRetry: boolean;
  persistedToSupabase: boolean;
  supabaseWarning?: string;
  dbRequestCount?: number;
  durationMs?: number;
  persistedRecords?: Array<{ rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" }>;
}

interface SaveProgressState {
  processed: number;
  total: number;
  percent: number;
  statusText: string;
  currentChunk: number;
  totalChunks: number;
}

interface ChunkResumeState {
  batchKey: string;
  nextChunkIndex: number;
  chunks: Array<Record<string, unknown>[]>;
  accumulatedInserted: number;
  accumulatedUpdated: number;
  accumulatedSkipped: number;
  accumulatedFailed: number;
  accumulatedErrors: string[];
  accumulatedItems: ImportBatchItemResult[];
  affectedIds: string[];
  persistedToSupabase: boolean;
  dbRequestCount: number;
  startedAtMs: number;
  errorMessage: string;
}

const CLIENT_IMPORT_CHUNK_SIZE = 100;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function BulkImportModal({
  open,
  onOpenChange,
  actor,
  desas,
  kelompoks,
  existingJamaah,
  importHistory,
  onSwitchToManual,
  onImportCompleted,
  onAppreciationTriggered,
}: BulkImportModalProps) {
  const activeKelompoks = useMemo(() => kelompoks.filter((k) => k.isActive), [kelompoks]);

  const [step, setStep] = useState<ImportStep>(1);
  const [stage2Phase, setStage2Phase] = useState<Stage2Phase>("extracting");
  const [showHistoryView, setShowHistoryView] = useState(false);

  // Step 1 & 2 state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [saveSourceFile, setSaveSourceFile] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressText, setProgressText] = useState("");
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extraction, setExtraction] = useState<FileExtractionResult | null>(null);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState(0);
  const [defaultKelompokId, setDefaultKelompokId] = useState<string>("");

  // Column Mapping state (inside Stage 2)
  const [headerRowIndex, setHeaderRowIndex] = useState(0);
  const [autoMapInfo, setAutoMapInfo] = useState<AutoColumnMappingResult | null>(null);
  const [columnMapping, setColumnMapping] = useState<ColumnMappingMap>({});

  // Stage 3 state (Validation + Preview + Duplicate review)
  const [preparedRows, setPreparedRows] = useState<ImportPreparedRow[]>([]);
  const [validationDurationMs, setValidationDurationMs] = useState<number | undefined>(undefined);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>("ALL");
  const [inspectDuplicateRow, setInspectDuplicateRow] = useState<ImportPreparedRow | null>(null);

  // Stage 4, 5 & 6 state (Confirm + Real Progress Save + DB Result)
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [saveProgress, setSaveProgress] = useState<SaveProgressState>({
    processed: 0,
    total: 0,
    percent: 0,
    statusText: "",
    currentChunk: 0,
    totalChunks: 0,
  });
  const [chunkResumeState, setChunkResumeState] = useState<ChunkResumeState | null>(null);
  const [finalResult, setFinalResult] = useState<{
    apiResult: BulkImportApiResult | null;
    localError?: string;
    synced: boolean;
    warning?: string;
    durationMs?: number;
    dbRequestCount?: number;
  } | null>(null);

  const resetAll = () => {
    setStep(1);
    setStage2Phase("extracting");
    setShowHistoryView(false);
    setSelectedFile(null);
    setProgressPct(0);
    setProgressText("");
    setExtractError(null);
    setExtraction(null);
    setSelectedSheetIndex(0);
    setHeaderRowIndex(0);
    setAutoMapInfo(null);
    setColumnMapping({});
    setPreparedRows([]);
    setValidationDurationMs(undefined);
    setPreviewFilter("ALL");
    setInspectDuplicateRow(null);
    setIsSubmitting(false);
    setIdempotencyKey("");
    setSaveProgress({ processed: 0, total: 0, percent: 0, statusText: "", currentChunk: 0, totalChunks: 0 });
    setChunkResumeState(null);
    setFinalResult(null);
  };

  const activeSheet = extraction?.sheets[selectedSheetIndex] || null;

  const applySheetAndDetectMapping = (
    ext: FileExtractionResult,
    sheetIdx: number,
    overrideHeaderIdx?: number
  ) => {
    const sheet = ext.sheets[sheetIdx];
    if (!sheet) return;
    const detected = autoMapColumns(sheet.rawRows, overrideHeaderIdx);
    setSelectedSheetIndex(sheetIdx);
    setHeaderRowIndex(detected.headerRowIndex);
    setAutoMapInfo(detected);
    setColumnMapping(detected.mapping);
  };

  const handleRunExtraction = async (fileToProcess: File) => {
    setSelectedFile(fileToProcess);
    setExtractError(null);
    setStep(2);
    setStage2Phase("extracting");
    setProgressPct(5);
    setProgressText("Memulai pembacaan file...");

    try {
      const res = await extractAnyImportFile(fileToProcess, {
        onProgress: (pct, msg) => {
          setProgressPct(pct);
          setProgressText(msg);
        },
      });
      setExtraction(res);
      applySheetAndDetectMapping(res, res.activeSheetIndex);
      setStage2Phase("mapping");
      const rowCount = res.sheets[res.activeSheetIndex]?.nonEmptyRowCount || 0;
      toast.success(`Berhasil membaca ${rowCount} baris data dari ${res.fileName}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal mengekstrak file.";
      setExtractError(msg);
      toast.error(msg);
    }
  };

  const handleFileInput = (file?: File | null) => {
    if (!file) return;
    void handleRunExtraction(file);
  };

  const missingRequiredTargets = useMemo(() => {
    return IMPORT_TARGET_FIELDS.filter((f) => {
      if (!f.required) return false;
      if (f.key === "kelompok" && (columnMapping.kelompok !== undefined || Boolean(defaultKelompokId))) {
        return false;
      }
      return columnMapping[f.key] === undefined;
    });
  }, [columnMapping, defaultKelompokId]);

  const handleBuildPreviewAndValidation = () => {
    if (!activeSheet || !extraction) return;
    const rawRows: RawExtractedRow[] = [];
    for (let i = headerRowIndex + 1; i < activeSheet.rawRows.length; i++) {
      const cells = activeSheet.rawRows[i] || [];
      if (!cells.some((c) => (c || "").trim() !== "")) continue;
      rawRows.push({
        rowIndex: i + 1,
        sourcePageOrSheet: activeSheet.pageSourceMap?.[i] || activeSheet.name,
        cells,
      });
    }

    if (rawRows.length === 0) {
      toast.error("Tidak ada baris data setelah baris header yang dipilih.");
      return;
    }

    const built = buildAndValidateImportRows({
      rawRows,
      mapping: columnMapping,
      actor,
      desas,
      kelompoks,
      existingJamaah,
      defaultKelompokId: defaultKelompokId || undefined,
    });

    setPreparedRows(built.rows);
    setValidationDurationMs(built.summary.validationDurationMs);
    setIdempotencyKey(`imp_${extraction.checksumSha256.slice(0, 16)}_${Date.now()}`);
    setStep(3);
  };

  const validationSummary = useMemo(
    () => computeImportValidationSummary(preparedRows),
    [preparedRows]
  );

  const filteredPreviewRows = useMemo(() => {
    switch (previewFilter) {
      case "VALID":
        return preparedRows.filter((r) => r.isValid);
      case "INVALID":
        return preparedRows.filter((r) => !r.isValid);
      case "DUPLICATE":
        return preparedRows.filter((r) => r.duplicateClass !== "NEW");
      case "READY":
        return preparedRows.filter((r) => r.included && r.isValid && r.duplicateAction !== "SKIP");
      default:
        return preparedRows;
    }
  }, [preparedRows, previewFilter]);

  const updatePreparedRowField = (
    rowId: string,
    patch: Partial<ImportPreparedRow>
  ) => {
    setPreparedRows((prev) => {
      const next = prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r));
      const target = next.find((r) => r.rowId === rowId);
      if (!target) return next;
      const revalidated = revalidateSinglePreparedRow({
        row: target,
        allRows: next,
        actor,
        desas,
        kelompoks,
        existingJamaah,
      });
      return next.map((r) => (r.rowId === rowId ? revalidated : r));
    });
  };

  const finishImportSuccessFlow = async (params: {
    apiResult: BulkImportApiResult;
    synced: boolean;
    warning?: string;
    durationMs: number;
    dbRequestCount: number;
    affectedIds?: string[];
  }) => {
    setFinalResult({
      apiResult: params.apiResult,
      synced: params.synced,
      warning: params.warning,
      durationMs: params.durationMs,
      dbRequestCount: params.dbRequestCount,
    });
    setChunkResumeState(null);
    setStep(6);

    const { batch, persistedToSupabase } = params.apiResult;
    await fetchJamaahSnapshotFromServer();
    onImportCompleted(params.affectedIds);

    if (!persistedToSupabase) {
      toast.warning(
        params.warning ||
          "Data tersimpan di server lokal, namun belum terkonfirmasi ke Supabase. Notifikasi sukses DB tidak ditampilkan."
      );
      return;
    }

    if (batch.status === "BERHASIL" && batch.insertedCount + batch.updatedCount > 0) {
      toast.success(
        `Tersimpan ke Supabase: ${batch.insertedCount} data baru, ${batch.updatedCount} diperbarui.`
      );
    } else if (batch.status === "BERHASIL_SEBAGIAN" && batch.insertedCount + batch.updatedCount > 0) {
      toast.warning(
        `Impor parsial di Supabase: ${batch.insertedCount + batch.updatedCount} tersimpan, ${batch.failedCount} gagal.`
      );
    } else {
      toast.error("Impor gagal disimpan ke Supabase.");
    }

    if (persistedToSupabase && batch.insertedCount + batch.updatedCount > 0) {
      onAppreciationTriggered?.({
        source: "FILE_IMPORT",
        fileName: batch.fileName,
        insertedCount: batch.insertedCount,
        updatedCount: batch.updatedCount,
        failedCount: batch.failedCount,
        skippedCount: batch.skippedCount,
        persistedToSupabase: true,
        actorName: actor.displayName || actor.username,
        actorScope: actor.scope,
        affectedIds: params.affectedIds,
        durationMs: params.durationMs,
      });
    }
  };

  const runChunkedImportFromState = async (state: ChunkResumeState) => {
    if (!extraction) return;
    setIsSubmitting(true);
    setChunkResumeState(null);
    setStep(5);

    const totalRows = preparedRows.length;
    const totalChunks = state.chunks.length;
    const affectedIds = [...state.affectedIds];
    let {
      accumulatedInserted,
      accumulatedUpdated,
      accumulatedSkipped,
      accumulatedFailed,
      accumulatedErrors,
      accumulatedItems,
      persistedToSupabase,
      dbRequestCount,
    } = state;

    try {
      for (let i = state.nextChunkIndex; i < totalChunks; i++) {
        const chunkRows = state.chunks[i];
        const processedBefore = Math.min(totalRows, i * CLIENT_IMPORT_CHUNK_SIZE);
        setSaveProgress({
          processed: processedBefore,
          total: totalRows,
          percent: Math.round((processedBefore / Math.max(1, totalRows)) * 100),
          statusText: `Mengirim batch ${i + 1} dari ${totalChunks} ke Supabase (${processedBefore}/${totalRows} data)...`,
          currentChunk: i + 1,
          totalChunks,
        });

        const chunkKey = `${state.batchKey}_c${i + 1}`;
        let res = await syncJamaahActionToServer<BulkImportApiResult>({
          action: "BULK_IMPORT_JAMAAH",
          idempotencyKey: chunkKey,
          recordBatchHistory: false,
          fileName: extraction.fileName,
          fileType: extraction.fileType,
          fileMime: extraction.fileMime,
          fileSizeBytes: extraction.fileSizeBytes,
          fileChecksumSha256: extraction.checksumSha256,
          sourceInfo: {
            sheetName: activeSheet?.name,
            chunkIndex: i + 1,
            totalChunks,
          },
          totalRowsRead: chunkRows.length,
          rows: chunkRows,
        });

        // Safe single retry for transient network / 5xx errors using the SAME idempotencyKey
        if (!res.ok && (res.networkError || (res.httpStatus && res.httpStatus >= 500))) {
          setSaveProgress((prev) => ({
            ...prev,
            statusText: `Koneksi melambat pada batch ${i + 1}/${totalChunks}, mencoba ulang dengan aman...`,
          }));
          await new Promise((r) => setTimeout(r, 400));
          res = await syncJamaahActionToServer<BulkImportApiResult>({
            action: "BULK_IMPORT_JAMAAH",
            idempotencyKey: chunkKey,
            recordBatchHistory: false,
            fileName: extraction.fileName,
            fileType: extraction.fileType,
            fileMime: extraction.fileMime,
            fileSizeBytes: extraction.fileSizeBytes,
            fileChecksumSha256: extraction.checksumSha256,
            sourceInfo: { sheetName: activeSheet?.name, chunkIndex: i + 1, totalChunks },
            totalRowsRead: chunkRows.length,
            rows: chunkRows,
          });
        }

        if (!res.ok || !res.result) {
          const errMsg = res.error || "Koneksi terputus saat menyimpan batch ke server.";
          setChunkResumeState({
            ...state,
            nextChunkIndex: i,
            accumulatedInserted,
            accumulatedUpdated,
            accumulatedSkipped,
            accumulatedFailed,
            accumulatedErrors,
            accumulatedItems,
            affectedIds,
            persistedToSupabase,
            dbRequestCount,
            errorMessage: errMsg,
          });
          toast.error(`Batch ${i + 1} gagal: ${errMsg}`);
          return;
        }

        const b = res.result.batch;
        accumulatedInserted += b.insertedCount;
        accumulatedUpdated += b.updatedCount;
        accumulatedSkipped += b.skippedCount;
        accumulatedFailed += b.failedCount;
        dbRequestCount += res.result.dbRequestCount || 1;
        if (Array.isArray(b.errorSummary)) {
          accumulatedErrors = [...accumulatedErrors, ...b.errorSummary].slice(0, 100);
        }
        if (Array.isArray(b.items)) {
          accumulatedItems = [...accumulatedItems, ...b.items];
        }
        if (Array.isArray(res.result.persistedRecords)) {
          affectedIds.push(...res.result.persistedRecords.map((p) => p.generusId));
        }
        if (res.result.persistedToSupabase) {
          persistedToSupabase = true;
        }

        const processedAfter = Math.min(totalRows, (i + 1) * CLIENT_IMPORT_CHUNK_SIZE);
        setSaveProgress({
          processed: processedAfter,
          total: totalRows,
          percent: Math.round((processedAfter / Math.max(1, totalRows)) * 100),
          statusText: `Batch ${i + 1} dari ${totalChunks} terkonfirmasi (${processedAfter}/${totalRows} data)`,
          currentChunk: i + 1,
          totalChunks,
        });
      }

      // Finalize single consolidated batch record & audit log
      const totalDurationMs = Date.now() - state.startedAtMs;
      setSaveProgress((prev) => ({
        ...prev,
        percent: 98,
        statusText: "Mencatat audit log & ringkasan batch di Supabase...",
      }));

      const finalRes = await syncJamaahActionToServer<BulkImportApiResult>({
        action: "FINALIZE_BULK_IMPORT",
        idempotencyKey: state.batchKey,
        fileName: extraction.fileName,
        fileType: extraction.fileType,
        fileMime: extraction.fileMime,
        fileSizeBytes: extraction.fileSizeBytes,
        fileChecksumSha256: extraction.checksumSha256,
        sourceInfo: {
          sheetName: activeSheet?.name,
          pageCount: extraction.pageCount,
          digitalPages: extraction.digitalPages,
          ocrPages: extraction.ocrPages,
          ocrConfidenceAvg: extraction.ocrConfidenceAvg,
          totalChunks,
          dbRequestCount,
        },
        totalRowsRead: totalRows,
        insertedCount: accumulatedInserted,
        updatedCount: accumulatedUpdated,
        skippedCount: accumulatedSkipped,
        failedCount: accumulatedFailed,
        durationMs: totalDurationMs,
        errorSummary: accumulatedErrors,
        items: accumulatedItems,
      });

      if (!finalRes.ok || !finalRes.result) {
        setFinalResult({
          apiResult: null,
          localError: finalRes.error || "Gagal memfinalisasi riwayat batch di server.",
          synced: false,
          warning: finalRes.warning,
          durationMs: totalDurationMs,
          dbRequestCount,
        });
        setStep(6);
        return;
      }

      setSaveProgress({
        processed: totalRows,
        total: totalRows,
        percent: 100,
        statusText: "Penyimpanan selesai dan terkonfirmasi.",
        currentChunk: totalChunks,
        totalChunks,
      });

      await finishImportSuccessFlow({
        apiResult: {
          ...finalRes.result,
          persistedToSupabase: persistedToSupabase && finalRes.result.persistedToSupabase,
        },
        synced: finalRes.synced,
        warning: finalRes.result.supabaseWarning || finalRes.warning,
        durationMs: totalDurationMs,
        dbRequestCount: dbRequestCount + 1,
        affectedIds,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Terjadi kesalahan saat menyimpan impor.";
      setFinalResult({ apiResult: null, localError: msg, synced: false });
      toast.error(msg);
      setStep(6);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmImportToServer = async () => {
    if (!extraction || preparedRows.length === 0) return;
    if (validationSummary.readyToImportCount === 0) {
      toast.error("Tidak ada baris valid yang siap diimpor.");
      return;
    }

    const startedAtMs = Date.now();
    const payloadRows = preparedRows.map((r) => ({
      rowIndex: r.rowIndex,
      sourcePageOrSheet: r.sourcePageOrSheet,
      included: r.included && r.isValid,
      duplicateClass: r.duplicateClass,
      duplicateAction: r.duplicateAction,
      targetExistingId: r.duplicateMatch?.existingId || null,
      namaLengkap: r.namaLengkap,
      jenisKelamin: r.jenisKelamin || "",
      tanggalLahir: r.tanggalLahir || "",
      desaId: r.desaId || undefined,
      kelompokId: r.kelompokId || "",
      namaSekolah: r.namaSekolah || undefined,
      pendidikan: r.pendidikan || undefined,
      kelas: r.kelas || undefined,
      statusJamaah: r.statusJamaah || "Aktif",
      whatsappOrangTua: r.whatsappOrangTua || undefined,
      alamat: r.alamat || undefined,
      namaOrangTua: r.namaOrangTua || undefined,
      nisInternal: r.nisInternal || undefined,
      rfidUid: r.rfidUid || undefined,
      catatan: r.catatan || undefined,
    }));

    // For > 100 rows, split into chunks of 100 with real progress & safe resume on disconnect
    if (payloadRows.length > CLIENT_IMPORT_CHUNK_SIZE) {
      const chunks: Array<Record<string, unknown>[]> = [];
      for (let i = 0; i < payloadRows.length; i += CLIENT_IMPORT_CHUNK_SIZE) {
        chunks.push(payloadRows.slice(i, i + CLIENT_IMPORT_CHUNK_SIZE));
      }
      await runChunkedImportFromState({
        batchKey: idempotencyKey,
        nextChunkIndex: 0,
        chunks,
        accumulatedInserted: 0,
        accumulatedUpdated: 0,
        accumulatedSkipped: 0,
        accumulatedFailed: 0,
        accumulatedErrors: [],
        accumulatedItems: [],
        affectedIds: [],
        persistedToSupabase: false,
        dbRequestCount: 0,
        startedAtMs,
        errorMessage: "",
      });
      return;
    }

    // Single-batch path for <= 100 rows (1 HTTP request)
    setIsSubmitting(true);
    setStep(5);
    setSaveProgress({
      processed: 0,
      total: payloadRows.length,
      percent: 10,
      statusText: `Menyimpan ${payloadRows.length} data ke database Supabase...`,
      currentChunk: 1,
      totalChunks: 1,
    });

    try {
      let sourceFileBase64: string | undefined;
      if (saveSourceFile && selectedFile && selectedFile.size <= 5 * 1024 * 1024) {
        const buf = new Uint8Array(await selectedFile.arrayBuffer());
        sourceFileBase64 = uint8ToBase64(buf);
      }

      let res = await syncJamaahActionToServer<BulkImportApiResult>({
        action: "BULK_IMPORT_JAMAAH",
        idempotencyKey,
        fileName: extraction.fileName,
        fileType: extraction.fileType,
        fileMime: extraction.fileMime,
        fileSizeBytes: extraction.fileSizeBytes,
        fileChecksumSha256: extraction.checksumSha256,
        sourceInfo: {
          sheetName: activeSheet?.name,
          pageCount: extraction.pageCount,
          digitalPages: extraction.digitalPages,
          ocrPages: extraction.ocrPages,
          ocrConfidenceAvg: extraction.ocrConfidenceAvg,
        },
        totalRowsRead: preparedRows.length,
        sourceFileBase64,
        rows: payloadRows,
      });

      if (!res.ok && (res.networkError || (res.httpStatus && res.httpStatus >= 500))) {
        setSaveProgress((prev) => ({
          ...prev,
          statusText: "Koneksi sempat terganggu, mencoba ulang secara idempoten...",
        }));
        await new Promise((r) => setTimeout(r, 350));
        res = await syncJamaahActionToServer<BulkImportApiResult>({
          action: "BULK_IMPORT_JAMAAH",
          idempotencyKey,
          fileName: extraction.fileName,
          fileType: extraction.fileType,
          fileMime: extraction.fileMime,
          fileSizeBytes: extraction.fileSizeBytes,
          fileChecksumSha256: extraction.checksumSha256,
          sourceInfo: {
            sheetName: activeSheet?.name,
            pageCount: extraction.pageCount,
            digitalPages: extraction.digitalPages,
            ocrPages: extraction.ocrPages,
            ocrConfidenceAvg: extraction.ocrConfidenceAvg,
          },
          totalRowsRead: preparedRows.length,
          sourceFileBase64,
          rows: payloadRows,
        });
      }

      const totalDurationMs = Date.now() - startedAtMs;
      if (!res.ok || !res.result) {
        setFinalResult({
          apiResult: null,
          localError: res.error || "Gagal menghubungi server untuk menyimpan data impor.",
          synced: false,
          warning: res.warning,
          durationMs: totalDurationMs,
        });
        toast.error(res.error || "Impor gagal disimpan di server.");
        setStep(6);
        return;
      }

      setSaveProgress({
        processed: payloadRows.length,
        total: payloadRows.length,
        percent: 100,
        statusText: "Penyimpanan selesai dan terkonfirmasi.",
        currentChunk: 1,
        totalChunks: 1,
      });

      const affectedIds = (res.result.persistedRecords || []).map((p) => p.generusId);
      await finishImportSuccessFlow({
        apiResult: res.result,
        synced: res.synced,
        warning: res.result.supabaseWarning || res.warning,
        durationMs: res.result.durationMs ?? totalDurationMs,
        dbRequestCount: res.result.dbRequestCount ?? 1,
        affectedIds,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Terjadi kesalahan saat menyimpan impor.";
      setFinalResult({ apiResult: null, localError: msg, synced: false });
      toast.error(msg);
      setStep(6);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadTemplate = () => {
    const wb = XLSX.utils.book_new();
    const headers = [
      "NIS Internal",
      "Nama Lengkap",
      "Jenis Kelamin",
      "Tanggal Lahir",
      "Desa Internal",
      "Kelompok",
      "Nama Sekolah",
      "Pendidikan",
      "Kelas",
      "Status Jama'ah",
      "Nomor HP",
      "Nama Orang Tua",
      "Alamat",
      "Catatan",
    ];
    const sampleKlp = activeKelompoks[0];
    const sampleDesa = desas.find((d) => d.id === sampleKlp?.desaId);
    const sample = [
      [
        "NIS-2026901",
        "Ahmad Fauzi Pratama",
        "Laki-laki",
        "2012-08-15",
        formatDesaDisplayName(sampleDesa?.nama) || "Selatan",
        formatKelompokDisplayName(sampleKlp?.namaKelompok) || "Karas",
        "SMPN 1 Karas",
        "SMP",
        "7A",
        "Aktif",
        "081234567890",
        "Budi Santoso",
        "Ds. Karas RT 02 RW 01",
        "",
      ],
    ];
    const ws = XLSX.utils.aoa_to_sheet([headers, ...sample]);
    ws["!cols"] = headers.map(() => ({ wch: 18 }));
    XLSX.utils.book_append_sheet(wb, ws, "Data Jamaah");
    XLSX.writeFile(wb, "templat_impor_jamaah_magtim.xlsx");
    toast.success("Template Excel (.xlsx) berhasil diunduh.");
  };

  const handleDownloadImportReport = () => {
    const batch = finalResult?.apiResult?.batch;
    if (!batch) return;
    const wb = XLSX.utils.book_new();
    const summaryRows = [
      ["ID Batch", batch.id],
      ["Nama File", batch.fileName],
      ["Format File", batch.fileType],
      ["Pengguna", `${batch.importedBy} (${batch.importedByRole})`],
      ["Waktu Impor", batch.createdAt],
      ["Status", batch.status],
      ["Total Terbaca", batch.totalRowsRead],
      ["Berhasil Baru", batch.insertedCount],
      ["Diperbarui", batch.updatedCount],
      ["Dilewati", batch.skippedCount],
      ["Gagal", batch.failedCount],
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
    XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan");

    const itemRows = [
      ["Baris", "Sumber Halaman/Sheet", "Nama Lengkap", "Aksi", "ID Jamaah", "Status Duplikat", "Keterangan Error"],
      ...(batch.items || []).map((it) => [
        it.rowIndex,
        it.sourcePageOrSheet || "-",
        it.namaLengkap || "-",
        it.actionTaken,
        it.generusId || "-",
        it.duplicateStatus || "-",
        it.errorMessage || "-",
      ]),
    ];
    const wsItems = XLSX.utils.aoa_to_sheet(itemRows);
    XLSX.utils.book_append_sheet(wb, wsItems, "Detail Baris");
    const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    triggerBrowserDownload(
      new Uint8Array(out),
      `laporan_impor_${batch.id}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  };

  const stepLabels: Array<{ num: ImportStep; label: string }> = [
    { num: 1, label: "1. Upload File" },
    { num: 2, label: "2. Membaca & Validasi" },
    { num: 3, label: "3. Preview Data" },
    { num: 4, label: "4. Konfirmasi" },
    { num: 5, label: "5. Menyimpan" },
    { num: 6, label: "6. Hasil" },
  ];

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) resetAll();
          onOpenChange(nextOpen);
        }}
      >
        <DialogContent className="w-[96vw] max-w-5xl rounded-2xl max-h-[92dvh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <DialogTitle className="font-display text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2">
                  <Upload className="h-5 w-5 text-emerald-600" />
                  Tambah Data Jama&apos;ah — Upload File (Excel / PDF / Gambar)
                </DialogTitle>
                <DialogDescription className="text-xs mt-1">
                  Ekstraksi &amp; OCR lokal, pemetaan kolom cerdas, deteksi duplikat, validasi, dan penyimpanan permanen ke Supabase.
                </DialogDescription>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onSwitchToManual && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onOpenChange(false);
                      onSwitchToManual();
                    }}
                    className="text-xs rounded-xl"
                  >
                    Beralih ke Input Manual
                  </Button>
                )}
                <Button
                  type="button"
                  variant={showHistoryView ? "default" : "outline"}
                  size="sm"
                  onClick={() => setShowHistoryView((v) => !v)}
                  className={`text-xs rounded-xl gap-1.5 ${
                    showHistoryView ? "bg-slate-900 text-white" : ""
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  Riwayat Impor ({importHistory.length})
                </Button>
              </div>
            </div>
          </DialogHeader>

          {/* Method & Stepper Bar */}
          {!showHistoryView && (
            <div className="flex items-center gap-1.5 overflow-x-auto py-2 border-y border-slate-200">
              {stepLabels.map((s) => (
                <div
                  key={s.num}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 ${
                    step === s.num
                      ? "bg-emerald-600 text-white"
                      : step > s.num
                      ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {s.label}
                </div>
              ))}
            </div>
          )}

          {/* IMPORT HISTORY VIEW */}
          {showHistoryView ? (
            <div className="space-y-3 py-2">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm text-slate-800">Riwayat Batch Impor Data Jama&apos;ah</h3>
                <Button type="button" size="sm" variant="outline" onClick={() => setShowHistoryView(false)} className="text-xs rounded-xl">
                  Kembali ke Proses Impor
                </Button>
              </div>
              {importHistory.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400 border border-dashed rounded-2xl">
                  Belum ada riwayat impor dokumen yang tercatat.
                </div>
              ) : (
                <div className="border rounded-xl overflow-x-auto max-h-[380px]">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b text-slate-600">
                      <tr>
                        <th className="p-2.5">Batch ID &amp; Waktu</th>
                        <th className="p-2.5">File</th>
                        <th className="p-2.5">Operator</th>
                        <th className="p-2.5">Ringkasan</th>
                        <th className="p-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {importHistory.map((b) => (
                        <tr key={b.id} className="hover:bg-slate-50">
                          <td className="p-2.5">
                            <div className="font-mono font-bold text-slate-800">{b.id}</div>
                            <div className="text-[10px] text-slate-500">{new Date(b.createdAt).toLocaleString("id-ID")}</div>
                          </td>
                          <td className="p-2.5">
                            <div className="font-semibold text-slate-800">{b.fileName}</div>
                            <Badge variant="outline" className="text-[10px] mt-0.5">{b.fileType}</Badge>
                          </td>
                          <td className="p-2.5">
                            <div className="font-semibold">{b.importedBy}</div>
                            <div className="text-[10px] text-slate-500">{b.importedByRole} • {b.importedByScope}</div>
                          </td>
                          <td className="p-2.5 text-[11px]">
                            <div>Terbaca: <strong>{b.totalRowsRead}</strong></div>
                            <div className="text-emerald-700">+{b.insertedCount} baru • ~{b.updatedCount} perbarui</div>
                            <div className="text-slate-500">{b.skippedCount} dilewati • <span className={b.failedCount > 0 ? "text-rose-600 font-bold" : ""}>{b.failedCount} gagal</span></div>
                          </td>
                          <td className="p-2.5">
                            <Badge
                              className={
                                b.status === "BERHASIL"
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : b.status === "BERHASIL_SEBAGIAN"
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : "bg-rose-50 text-rose-700 border-rose-200"
                              }
                            >
                              {b.status}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* LANGKAH 1 — PILIH FILE */}
              {step === 1 && (
                <div className="space-y-4 py-2">
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleFileInput(e.dataTransfer.files?.[0]);
                    }}
                    className="border-2 border-dashed border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50/70 transition-colors rounded-2xl p-6 sm:p-8 flex flex-col items-center justify-center text-center relative"
                  >
                    <input
                      type="file"
                      aria-label="Pilih File Impor"
                      accept=".xlsx,.xls,.csv,.pdf,.jpg,.jpeg,.png,.webp"
                      onChange={(e) => handleFileInput(e.target.files?.[0])}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                    <div className="h-12 w-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center mb-3 shadow-sm">
                      <Upload className="h-6 w-6" />
                    </div>
                    <p className="text-sm font-bold text-slate-900">
                      Seret &amp; lepas file ke sini, atau klik untuk Pilih File
                    </p>
                    <p className="text-xs text-slate-600 mt-1">
                      Mendukung <strong>Excel</strong> (.xlsx, .xls, .csv), <strong>PDF</strong> (teks digital &amp; hasil scan), dan <strong>Gambar</strong> (.jpg, .jpeg, .png, .webp)
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-3">
                      <Badge variant="outline" className="bg-white gap-1 text-[11px]"><FileSpreadsheet className="h-3 w-3 text-emerald-600" /> Multi-Worksheet Excel</Badge>
                      <Badge variant="outline" className="bg-white gap-1 text-[11px]"><FileText className="h-3 w-3 text-rose-600" /> PDF Digital &amp; Scan OCR</Badge>
                      <Badge variant="outline" className="bg-white gap-1 text-[11px]"><FileImage className="h-3 w-3 text-indigo-600" /> Foto / Scan Dokumen</Badge>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
                      <label className="font-bold text-slate-800 block">
                        Kelompok Default (Opsional jika file tidak memiliki kolom Kelompok)
                      </label>
                      <select
                        value={defaultKelompokId}
                        onChange={(e) => setDefaultKelompokId(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                      >
                        <option value="">-- Gunakan kolom Kelompok dari dalam file --</option>
                        {activeKelompoks.map((k) => {
                          const d = desas.find((x) => x.id === k.desaId);
                          return (
                            <option key={k.id} value={k.id}>
                              {formatKelompokDisplayName(k.namaKelompok)} ({formatDesaDisplayName(d?.nama) || "-"})
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2 flex flex-col justify-between">
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={saveSourceFile}
                          onChange={(e) => setSaveSourceFile(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>
                          <strong>Simpan arsip file sumber privat</strong> di Supabase Storage (akses privat, maks 5 MB).
                        </span>
                      </label>
                      <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 rounded-lg">
                        Keamanan &amp; Privasi: OCR &amp; ekstraksi berjalan 100% lokal (maks {(MAX_IMPORT_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB) tanpa mengirim data Jama&apos;ah ke AI eksternal.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Button type="button" variant="outline" size="sm" onClick={handleDownloadTemplate} className="text-xs gap-1.5 rounded-xl">
                      <Download className="h-3.5 w-3.5" /> Unduh Templat Excel (.xlsx)
                    </Button>
                    {selectedFile && (
                      <Button type="button" size="sm" onClick={() => handleRunExtraction(selectedFile)} className="bg-emerald-600 text-white text-xs rounded-xl">
                        Proses File
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {/* TAHAP 2 — MEMBACA & MEMVALIDASI (Ekstraksi + Pemetaan Kolom) */}
              {step === 2 && stage2Phase === "extracting" && (
                <div className="py-10 px-4 text-center space-y-4">
                  {extractError ? (
                    <div className="max-w-lg mx-auto space-y-3 bg-rose-50 border border-rose-200 p-5 rounded-2xl">
                      <XCircle className="h-8 w-8 text-rose-600 mx-auto" />
                      <div className="font-bold text-sm text-rose-900">Gagal Memproses File</div>
                      <p className="text-xs text-rose-700">{extractError}</p>
                      <div className="flex justify-center gap-2 pt-2">
                        <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)} className="text-xs rounded-xl">
                          Pilih File Lain
                        </Button>
                        {selectedFile && (
                          <Button type="button" size="sm" onClick={() => handleRunExtraction(selectedFile)} className="bg-emerald-600 text-white text-xs rounded-xl gap-1.5">
                            <RefreshCw className="h-3.5 w-3.5" /> Ulangi Ekstraksi
                          </Button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="max-w-md mx-auto space-y-3" role="status" aria-live="polite">
                      <Loader2 className="h-9 w-9 text-emerald-600 animate-spin mx-auto" />
                      <label htmlFor="extract-progress-bar" className="block text-sm font-bold text-slate-900">
                        {progressText || "Membaca & menormalisasi dokumen..."}
                      </label>
                      <progress
                        id="extract-progress-bar"
                        className="generus-progress"
                        value={Math.min(100, Math.max(0, progressPct))}
                        max={100}
                      />
                      <div className="text-xs text-slate-500">
                        {selectedFile?.name} • {progressPct}%
                      </div>
                    </div>
                  )}
                </div>
              )}

              {step === 2 && stage2Phase === "mapping" && extraction && activeSheet && (
                <div className="space-y-4 py-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 p-3 rounded-xl">
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900">{extraction.fileName}</div>
                      <div className="text-[11px] text-slate-600">
                        Format: <strong>{extraction.fileType}</strong> • Terbaca: <strong>{activeSheet.nonEmptyRowCount} baris data</strong> • Worksheet: <strong>{extraction.sheets.length} sheet</strong>
                        {extraction.pageCount ? ` • ${extraction.pageCount} halaman` : ""}
                        {extraction.ocrConfidenceAvg !== undefined ? ` • Akurasi OCR: ${extraction.ocrConfidenceAvg}%` : ""}
                        {extraction.extractionDurationMs !== undefined ? ` • Waktu baca: ${extraction.extractionDurationMs} ms` : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => selectedFile && handleRunExtraction(selectedFile)}
                      className="text-xs rounded-xl gap-1.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Ulangi Ekstraksi
                    </Button>
                  </div>

                  {extraction.warnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 p-3 rounded-xl text-amber-900 space-y-1">
                      {extraction.warnings.map((w, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Worksheet & Header Row Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {extraction.sheets.length > 1 && (
                      <div className="space-y-1">
                        <label className="font-bold text-slate-700">Pilih Worksheet *</label>
                        <select
                          value={selectedSheetIndex}
                          onChange={(e) => applySheetAndDetectMapping(extraction, Number(e.target.value))}
                          className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                        >
                          {extraction.sheets.map((sh, idx) => (
                            <option key={sh.name} value={idx}>
                              {sh.name} ({sh.nonEmptyRowCount} baris)
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="space-y-1">
                      <label className="font-bold text-slate-700">Baris Header Tabel</label>
                      <select
                        value={headerRowIndex}
                        onChange={(e) => applySheetAndDetectMapping(extraction, selectedSheetIndex, Number(e.target.value))}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                      >
                        {activeSheet.rawRows.slice(0, 12).map((row, rIdx) => (
                          <option key={rIdx} value={rIdx}>
                            Baris {rIdx + 1}: {row.filter(Boolean).slice(0, 3).join(" | ").slice(0, 50)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="font-bold text-slate-700">Kelompok Default (Opsional)</label>
                      <select
                        value={defaultKelompokId}
                        onChange={(e) => setDefaultKelompokId(e.target.value)}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                      >
                        <option value="">-- Dari kolom file --</option>
                        {activeKelompoks.map((k) => (
                          <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {missingRequiredTargets.length > 0 && (
                    <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3 rounded-xl flex items-start gap-2">
                      <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                      <div>
                        <strong>Kolom wajib belum terpenuhi:</strong>{" "}
                        {missingRequiredTargets.map((f) => f.label).join(", ")}. Silakan petakan secara manual di bawah ini.
                      </div>
                    </div>
                  )}

                  {autoMapInfo && autoMapInfo.ambiguousHeaders.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-900 p-2.5 rounded-xl">
                      Terdapat kolom ambigu ({autoMapInfo.ambiguousHeaders.map((a) => `"${a.header}"`).join(", ")}) yang tidak dipetakan otomatis agar tidak salah sasaran. Tentukan manual bila diperlukan.
                    </div>
                  )}

                  {/* Column Mapping Table */}
                  <div className="border rounded-xl overflow-x-auto max-h-[300px]">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b text-slate-600 sticky top-0">
                        <tr>
                          <th className="p-2.5">Field Tujuan (Jama&apos;ah)</th>
                          <th className="p-2.5">Kolom Sumber dari File</th>
                          <th className="p-2.5">Contoh Pembacaan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {IMPORT_TARGET_FIELDS.map((field) => {
                          const mappedIdx = columnMapping[field.key];
                          const sampleVals =
                            mappedIdx !== undefined
                              ? activeSheet.rawRows
                                  .slice(headerRowIndex + 1, headerRowIndex + 5)
                                  .map((r) => (r[mappedIdx] || "").trim())
                                  .filter(Boolean)
                                  .slice(0, 2)
                              : [];
                          const isMissingRequired =
                            field.required &&
                            mappedIdx === undefined &&
                            !(field.key === "kelompok" && defaultKelompokId);

                          return (
                            <tr key={field.key} className={isMissingRequired ? "bg-rose-50/50" : ""}>
                              <td className="p-2.5">
                                <div className="font-bold text-slate-800 flex items-center gap-1">
                                  <span>{field.label}</span>
                                  {field.required && <span className="text-rose-600">*</span>}
                                </div>
                                <div className="text-[10px] text-slate-500">{field.description}</div>
                              </td>
                              <td className="p-2.5">
                                <select
                                  aria-label={`Petakan ${field.label}`}
                                  value={mappedIdx === undefined ? "" : String(mappedIdx)}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setColumnMapping((prev) => {
                                      const next = { ...prev };
                                      if (val === "") delete next[field.key];
                                      else next[field.key] = Number(val);
                                      return next;
                                    });
                                  }}
                                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs ${
                                    isMissingRequired ? "border-rose-300 bg-white" : "border-slate-200 bg-white"
                                  }`}
                                >
                                  <option value="">-- Tidak dipetakan --</option>
                                  {(autoMapInfo?.headers || []).map((h, colIdx) => (
                                    <option key={colIdx} value={String(colIdx)}>
                                      Kolom {colIdx + 1}: {h}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="p-2.5 text-[11px] text-slate-600 font-mono">
                                {sampleVals.length > 0 ? sampleVals.join(" | ") : <span className="text-slate-400 italic">kosong</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-between gap-2 pt-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)} className="text-xs rounded-xl gap-1">
                      <ArrowLeft className="h-3.5 w-3.5" /> Pilih File Lain
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleBuildPreviewAndValidation}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs rounded-xl gap-1"
                    >
                      Validasi &amp; Lihat Preview Data <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              {/* TAHAP 3 — PREVIEW DATA */}
              {step === 3 && extraction && (
                <div className="space-y-3 py-2 text-xs">
                  {/* Validation & Duplicate Summary Cards (All 6 requested metrics + Siap Diimpor) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] text-slate-500">Total di File</div>
                      <div className="text-base font-extrabold text-slate-900">{validationSummary.totalRead}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                      <div className="text-[10px] text-emerald-700">Data Valid</div>
                      <div className="text-base font-extrabold text-emerald-800">{validationSummary.validCount}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
                      <div className="text-[10px] text-blue-700">Data Baru</div>
                      <div className="text-base font-extrabold text-blue-800">{validationSummary.newCount}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
                      <div className="text-[10px] text-indigo-700">Akan Diperbarui</div>
                      <div className="text-base font-extrabold text-indigo-800">{validationSummary.updateExistingCount}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                      <div className="text-[10px] text-amber-800">Duplikat</div>
                      <div className="text-base font-extrabold text-amber-900">
                        {validationSummary.possibleDuplicateCount + validationSummary.strongDuplicateCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200">
                      <div className="text-[10px] text-rose-700">Tidak Valid</div>
                      <div className="text-base font-extrabold text-rose-800">{validationSummary.invalidCount}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-600 text-white">
                      <div className="text-[10px] text-emerald-100">Siap Disimpan</div>
                      <div className="text-base font-extrabold">{validationSummary.readyToImportCount}</div>
                    </div>
                  </div>

                  {validationDurationMs !== undefined && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 px-1">
                      <span>
                        Waktu pembacaan: <strong>{extraction.extractionDurationMs ?? 0} ms</strong> • Waktu validasi &amp; deteksi duplikat: <strong>{validationDurationMs} ms</strong>
                      </span>
                      <span>Baris dengan kolom opsional kosong: <strong>{validationSummary.emptyOptionalCount}</strong> (tetap aman diimpor)</span>
                    </div>
                  )}

                  {validationSummary.invalidCount > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-[11px] text-rose-900">
                      <span>
                        Terdapat <strong>{validationSummary.invalidCount}</strong> baris tidak valid.
                        Anda dapat mengedit langsung di tabel preview atau mengunduh laporan error.
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px] bg-white border-rose-300 text-rose-800"
                        onClick={() => {
                          const badRows = preparedRows.filter((r) => !r.isValid);
                          const csvLines = [
                            ["Baris", "Sumber", "Nama", "TglLahir", "Desa", "Kelompok", "AlasanPenolakan"].join(","),
                            ...badRows.map((r) =>
                              [
                                r.rowIndex,
                                JSON.stringify(r.sourcePageOrSheet || ""),
                                JSON.stringify(r.namaLengkap || ""),
                                JSON.stringify(r.rawTanggalLahir || r.tanggalLahir || ""),
                                JSON.stringify(r.rawDesa || r.namaDesa || ""),
                                JSON.stringify(r.rawKelompok || r.namaKelompok || ""),
                                JSON.stringify(r.errors.join("; ")),
                              ].join(","),
                            ),
                          ].join("\n");
                          triggerBrowserDownload(
                            new TextEncoder().encode(csvLines),
                            `laporan_error_impor_${new Date().toISOString().slice(0, 10)}.csv`,
                            "text/csv;charset=utf-8;",
                          );
                        }}
                      >
                        <Download className="h-3 w-3 mr-1" /> Unduh Laporan Kesalahan (.csv)
                      </Button>
                    </div>
                  )}

                  {/* Preview Filter Tabs */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: "ALL", label: `Semua (${preparedRows.length})` },
                          { id: "VALID", label: `Valid (${validationSummary.validCount})` },
                          { id: "INVALID", label: `Tidak Valid (${validationSummary.invalidCount})` },
                          {
                            id: "DUPLICATE",
                            label: `Duplikat (${validationSummary.possibleDuplicateCount + validationSummary.strongDuplicateCount})`,
                          },
                          { id: "READY", label: `Siap Diimpor (${validationSummary.readyToImportCount})` },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setPreviewFilter(f.id)}
                          className={`px-2.5 py-1.5 rounded-lg font-bold border transition-all ${
                            previewFilter === f.id
                              ? "bg-slate-900 text-white border-slate-900"
                              : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Editable Preview Table */}
                  <div className="border rounded-xl overflow-x-auto max-h-[340px]">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-slate-50 border-b text-slate-600 sticky top-0 z-10">
                        <tr>
                          <th className="p-2">Impor</th>
                          <th className="p-2">Baris / Sumber</th>
                          <th className="p-2 min-w-[160px]">Nama Lengkap * &amp; NIS</th>
                          <th className="p-2 min-w-[110px]">Gender *</th>
                          <th className="p-2 min-w-[130px]">Tgl Lahir (Opsional)</th>
                          <th className="p-2 min-w-[150px]">Desa &amp; Kelompok *</th>
                          <th className="p-2 min-w-[120px]">Sekolah / Kelas</th>
                          <th className="p-2 min-w-[110px]">No HP &amp; Status</th>
                          <th className="p-2 min-w-[180px]">Validasi &amp; Duplikat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {filteredPreviewRows.map((row) => (
                          <tr
                            key={row.rowId}
                            className={
                              !row.included
                                ? "bg-slate-50 opacity-60"
                                : !row.isValid
                                ? "bg-rose-50/40"
                                : row.duplicateClass !== "NEW"
                                ? "bg-amber-50/40"
                                : ""
                            }
                          >
                            <td className="p-2 align-top">
                              <input
                                type="checkbox"
                                checked={row.included}
                                onChange={(e) => updatePreparedRowField(row.rowId, { included: e.target.checked })}
                              />
                            </td>
                            <td className="p-2 align-top text-slate-500">
                              <div className="font-mono font-bold">#{row.rowIndex}</div>
                              <div className="text-[10px]">{row.sourcePageOrSheet}</div>
                            </td>
                            <td className="p-2 align-top space-y-1">
                              <Input
                                value={row.namaLengkap}
                                onChange={(e) => updatePreparedRowField(row.rowId, { namaLengkap: e.target.value })}
                                className="h-7 text-[11px] px-2 bg-white"
                                placeholder="Nama lengkap..."
                              />
                              <Input
                                value={row.nisInternal}
                                onChange={(e) => updatePreparedRowField(row.rowId, { nisInternal: e.target.value })}
                                className="h-6 text-[10px] px-2 bg-white font-mono text-slate-600"
                                placeholder="NIS Internal (auto jika kosong)"
                              />
                              <Input
                                value={row.namaOrangTua}
                                onChange={(e) => updatePreparedRowField(row.rowId, { namaOrangTua: e.target.value })}
                                className="h-6 text-[10px] px-2 bg-white text-slate-600"
                                placeholder="Nama Wali (opsional)..."
                              />
                            </td>
                            <td className="p-2 align-top">
                              <select
                                value={row.jenisKelamin}
                                onChange={(e) =>
                                  updatePreparedRowField(row.rowId, {
                                    jenisKelamin: e.target.value as "Laki-laki" | "Perempuan" | "",
                                  })
                                }
                                className="w-full h-7 rounded-md border border-slate-200 bg-white px-1.5 text-[11px]"
                              >
                                <option value="">-- Pilih --</option>
                                <option value="Laki-laki">Laki-laki</option>
                                <option value="Perempuan">Perempuan</option>
                              </select>
                            </td>
                            <td className="p-2 align-top space-y-1">
                              <Input
                                type="date"
                                value={row.tanggalLahir}
                                onChange={(e) => updatePreparedRowField(row.rowId, { tanggalLahir: e.target.value })}
                                className="h-7 text-[11px] px-1.5 bg-white"
                              />
                              <div className="text-[10px] text-slate-600">
                                {row.usiaPreview !== null
                                  ? `${row.usiaPreview} th • ${row.kategoriUsiaPreview}`
                                  : row.rawTanggalLahir
                                    ? row.rawTanggalLahir
                                    : "Opsional (kosong)"}
                              </div>
                            </td>
                            <td className="p-2 align-top space-y-1">
                              <select
                                value={row.desaId}
                                onChange={(e) => {
                                  const nextDesaId = e.target.value;
                                  const firstKlp = activeKelompoks.find((k) => k.desaId === nextDesaId);
                                  updatePreparedRowField(row.rowId, {
                                    desaId: nextDesaId,
                                    namaDesa: desas.find((d) => d.id === nextDesaId)?.nama || "",
                                    kelompokId: firstKlp?.id || "",
                                    namaKelompok: firstKlp?.namaKelompok || "",
                                    rawDesa: "",
                                    rawKelompok: "",
                                  });
                                }}
                                className="w-full h-7 rounded-md border border-slate-200 bg-white px-1.5 text-[10px]"
                              >
                                <option value="">-- Pilih Desa --</option>
                                {desas.map((d) => (
                                  <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
                                ))}
                              </select>
                              <select
                                value={row.kelompokId}
                                onChange={(e) => {
                                  const klp = kelompoks.find((k) => k.id === e.target.value);
                                  const d = klp ? desas.find((x) => x.id === klp.desaId) : undefined;
                                  updatePreparedRowField(row.rowId, {
                                    kelompokId: e.target.value,
                                    namaKelompok: klp?.namaKelompok || "",
                                    desaId: d?.id || row.desaId,
                                    namaDesa: d?.nama || row.namaDesa,
                                    rawKelompok: "",
                                  });
                                }}
                                className="w-full h-7 rounded-md border border-slate-200 bg-white px-1.5 text-[10px]"
                              >
                                <option value="">-- Pilih Kelompok --</option>
                                {activeKelompoks
                                  .filter((k) => !row.desaId || k.desaId === row.desaId)
                                  .map((k) => (
                                    <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                                  ))}
                              </select>
                            </td>
                            <td className="p-2 align-top space-y-1">
                              <Input
                                value={row.namaSekolah}
                                onChange={(e) => updatePreparedRowField(row.rowId, { namaSekolah: e.target.value })}
                                className="h-7 text-[10px] px-1.5 bg-white"
                                placeholder="Sekolah..."
                              />
                              <Input
                                value={row.kelas}
                                onChange={(e) => updatePreparedRowField(row.rowId, { kelas: e.target.value })}
                                className="h-6 text-[10px] px-1.5 bg-white"
                                placeholder="Kelas / Pendidikan..."
                              />
                            </td>
                            <td className="p-2 align-top space-y-1">
                              <Input
                                value={row.whatsappOrangTua}
                                onChange={(e) => updatePreparedRowField(row.rowId, { whatsappOrangTua: e.target.value })}
                                className="h-7 text-[10px] px-1.5 bg-white font-mono"
                                placeholder="08..."
                              />
                              <select
                                value={row.statusJamaah}
                                onChange={(e) =>
                                  updatePreparedRowField(row.rowId, { statusJamaah: e.target.value as JamaahStatus })
                                }
                                className="w-full h-6 rounded-md border border-slate-200 bg-white px-1 text-[10px]"
                              >
                                {ALL_JAMAAH_STATUSES.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2 align-top space-y-1">
                              {row.isValid ? (
                                <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]">
                                  Valid
                                </Badge>
                              ) : (
                                <div className="space-y-0.5 text-[10px] text-rose-700 font-semibold">
                                  {row.errors.map((er, idx) => (
                                    <div key={idx}>• {er}</div>
                                  ))}
                                </div>
                              )}

                              {row.duplicateClass !== "NEW" && (
                                <div className="p-1.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1">
                                  <div className="font-bold text-[10px] text-amber-900">
                                    {row.duplicateClass === "STRONG" ? "Duplikat Kuat" : "Kemungkinan Duplikat"}
                                    {row.duplicateMatch ? ` (${row.duplicateMatch.similarityScore}%)` : ""}
                                  </div>
                                  {row.duplicateMatch && (
                                    <button
                                      type="button"
                                      onClick={() => setInspectDuplicateRow(row)}
                                      className="text-[10px] text-blue-700 underline inline-flex items-center gap-0.5 font-semibold"
                                    >
                                      <Eye className="h-3 w-3" /> Periksa Data Lama
                                    </button>
                                  )}
                                  <select
                                    value={row.duplicateAction}
                                    onChange={(e) =>
                                      updatePreparedRowField(row.rowId, {
                                        duplicateAction: e.target.value as ImportDuplicateAction,
                                      })
                                    }
                                    className="w-full h-6 rounded border border-amber-300 bg-white text-[10px] font-semibold"
                                  >
                                    <option value="SKIP">Lewati data ini</option>
                                    <option value="IMPORT_AS_NEW">Impor sebagai data baru</option>
                                    {row.duplicateMatch && (
                                      <option value="UPDATE_EXISTING">Perbarui data lama</option>
                                    )}
                                  </select>
                                </div>
                              )}

                              {row.warnings.length > 0 && (
                                <div className="text-[10px] text-amber-800">{row.warnings.join("; ")}</div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap justify-between gap-2 pt-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setStep(2);
                        setStage2Phase("mapping");
                      }}
                      className="text-xs rounded-xl gap-1"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" /> Ubah Pemetaan Kolom
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={validationSummary.readyToImportCount === 0}
                      onClick={() => setStep(4)}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs rounded-xl gap-1"
                    >
                      Lanjut Konfirmasi ({validationSummary.readyToImportCount}) <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              {/* TAHAP 4 — KONFIRMASI PENYIMPANAN */}
              {step === 4 && extraction && (
                <div className="space-y-4 py-3 text-xs">
                  <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/50 space-y-2">
                    <div className="font-bold text-sm text-slate-900">Konfirmasi Penyimpanan ke Database Supabase</div>
                    <p className="text-slate-600">
                      Periksa kembali ringkasan di bawah sebelum menekan <strong>Konfirmasi &amp; Simpan ke Supabase</strong>. Data lama tidak akan tertimpa kecuali Anda memilih aksi <em>Perbarui data lama</em>.
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                      <div className="p-3 bg-white rounded-xl border">
                        <div className="text-slate-500">Data Baru (Insert)</div>
                        <div className="text-lg font-extrabold text-emerald-700">
                          {preparedRows.filter((r) => r.included && r.isValid && r.duplicateAction === "IMPORT_AS_NEW").length}
                        </div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border">
                        <div className="text-slate-500">Perbarui Data Lama</div>
                        <div className="text-lg font-extrabold text-blue-700">
                          {preparedRows.filter((r) => r.included && r.isValid && r.duplicateAction === "UPDATE_EXISTING").length}
                        </div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border">
                        <div className="text-slate-500">Dilewati / Duplikat</div>
                        <div className="text-lg font-extrabold text-slate-700">
                          {preparedRows.filter((r) => !r.included || r.duplicateAction === "SKIP").length}
                        </div>
                      </div>
                      <div className="p-3 bg-white rounded-xl border">
                        <div className="text-slate-500">Tidak Valid (Tidak Diimpor)</div>
                        <div className="text-lg font-extrabold text-rose-700">{validationSummary.invalidCount}</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-between gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setStep(3)} disabled={isSubmitting} className="text-xs rounded-xl gap-1">
                      <ArrowLeft className="h-3.5 w-3.5" /> Kembali ke Preview
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={isSubmitting || validationSummary.readyToImportCount === 0}
                      onClick={handleConfirmImportToServer}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs rounded-xl gap-1.5 px-5 font-bold"
                    >
                      <Database className="h-4 w-4" />
                      Konfirmasi &amp; Simpan ke Supabase
                    </Button>
                  </div>
                </div>
              )}

              {/* TAHAP 5 — PROSES PENYIMPANAN (REAL PROGRESS & RESUME ON DISCONNECT) */}
              {step === 5 && (
                <div className="py-8 px-4 space-y-5 text-xs">
                  {chunkResumeState ? (
                    <div className="max-w-lg mx-auto p-5 rounded-2xl bg-amber-50 border border-amber-200 space-y-3 text-center">
                      <AlertTriangle className="h-8 w-8 text-amber-600 mx-auto" />
                      <div className="font-bold text-sm text-amber-950">Koneksi Terputus Saat Proses Penyimpanan</div>
                      <p className="text-amber-900">
                        {chunkResumeState.errorMessage}
                      </p>
                      <div className="p-3 rounded-xl bg-white border border-amber-200 text-left space-y-1">
                        <div>• Batch selesai terkonfirmasi: <strong>{chunkResumeState.nextChunkIndex}</strong> dari <strong>{chunkResumeState.chunks.length}</strong></div>
                        <div>• Tersimpan sejauh ini: <strong className="text-emerald-700">+{chunkResumeState.accumulatedInserted} baru</strong>, <strong className="text-blue-700">~{chunkResumeState.accumulatedUpdated} diperbarui</strong></div>
                        <div className="text-[11px] text-slate-500">Melanjutkan dari batch yang gagal bersifat idempoten dan tidak akan membuat data ganda.</div>
                      </div>
                      <div className="flex flex-wrap justify-center gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setFinalResult({
                              apiResult: null,
                              localError: `Proses dihentikan pada batch ${chunkResumeState.nextChunkIndex + 1} dari ${chunkResumeState.chunks.length}: ${chunkResumeState.errorMessage} (${chunkResumeState.accumulatedInserted} baru & ${chunkResumeState.accumulatedUpdated} perbarui sudah tersimpan sebelum putus).`,
                              synced: false,
                            });
                            setChunkResumeState(null);
                            setStep(6);
                          }}
                          className="text-xs rounded-xl"
                        >
                          Hentikan &amp; Lihat Ringkasan
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => void runChunkedImportFromState(chunkResumeState)}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs rounded-xl gap-1.5 font-bold"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Coba Ulang Batch Tertunda
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="max-w-lg mx-auto space-y-4 text-center" role="status" aria-live="polite">
                      <Loader2 className="h-9 w-9 text-emerald-600 animate-spin mx-auto" />
                      <div className="space-y-1">
                        <label htmlFor="save-progress-bar" className="block text-sm font-bold text-slate-900">
                          {saveProgress.statusText || "Menyimpan data ke database Supabase..."}
                        </label>
                        <p className="text-[11px] text-slate-500">
                          Mohon tunggu — sistem sedang memverifikasi konfirmasi penyimpanan langsung dari database.
                        </p>
                      </div>
                      <progress
                        id="save-progress-bar"
                        className="generus-progress"
                        value={saveProgress.processed}
                        max={Math.max(1, saveProgress.total)}
                      />
                      <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                        <div>
                          <div className="text-[10px] text-slate-500">Sudah Diproses</div>
                          <div className="font-extrabold text-slate-900">{saveProgress.processed}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">Total Data</div>
                          <div className="font-extrabold text-slate-900">{saveProgress.total}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">Progres</div>
                          <div className="font-extrabold text-emerald-700">{saveProgress.percent}%</div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAHAP 6 — HASIL PENYIMPANAN */}
              {step === 6 && finalResult && (
                <div className="space-y-4 py-3 text-xs">
                  {finalResult.localError && !finalResult.apiResult ? (
                    <div className="p-5 rounded-2xl bg-rose-50 border border-rose-200 space-y-2 text-center">
                      <XCircle className="h-8 w-8 text-rose-600 mx-auto" />
                      <div className="font-bold text-sm text-rose-900">Penyimpanan Gagal</div>
                      <p className="text-rose-700">{finalResult.localError}</p>
                    </div>
                  ) : (
                    finalResult.apiResult && (
                      <div className="space-y-3">
                        <div
                          className={`p-4 rounded-2xl border flex items-start gap-3 ${
                            !finalResult.apiResult.persistedToSupabase || finalResult.apiResult.batch.status === "GAGAL"
                              ? "bg-rose-50 border-rose-200"
                              : finalResult.apiResult.batch.status === "BERHASIL_SEBAGIAN"
                              ? "bg-amber-50 border-amber-200"
                              : "bg-emerald-50 border-emerald-200"
                          }`}
                        >
                          {finalResult.apiResult.persistedToSupabase && finalResult.apiResult.batch.status === "BERHASIL" ? (
                            <CheckCircle2 className="h-6 w-6 text-emerald-700 shrink-0 mt-0.5" />
                          ) : finalResult.apiResult.batch.status === "BERHASIL_SEBAGIAN" ? (
                            <AlertTriangle className="h-6 w-6 text-amber-700 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="h-6 w-6 text-rose-700 shrink-0 mt-0.5" />
                          )}
                          <div className="space-y-1 flex-1">
                            <div className="font-bold text-sm text-slate-900 flex flex-wrap items-center gap-2">
                              <span>Batch {finalResult.apiResult.batch.id} — {finalResult.apiResult.batch.status}</span>
                              <Badge
                                className={
                                  finalResult.apiResult.persistedToSupabase
                                    ? "bg-emerald-700 text-white"
                                    : "bg-amber-600 text-white"
                                }
                              >
                                {finalResult.apiResult.persistedToSupabase
                                  ? "Tersimpan Permanen di Supabase"
                                  : "Belum Terkonfirmasi ke Supabase"}
                              </Badge>
                            </div>
                            <div className="text-[11px] text-slate-600">
                              {finalResult.durationMs !== undefined && (
                                <span>Durasi simpan: <strong>{(finalResult.durationMs / 1000).toFixed(2)} dtk</strong></span>
                              )}
                              {finalResult.dbRequestCount !== undefined && (
                                <span> • Request DB: <strong>{finalResult.dbRequestCount}</strong></span>
                              )}
                            </div>
                            {finalResult.warning && (
                              <p className="text-amber-900 font-medium">{finalResult.warning}</p>
                            )}
                            {finalResult.apiResult.isDuplicateRetry && (
                              <p className="text-blue-800">
                                Permintaan berulang terdeteksi (idempoten): hasil batch sebelumnya dikembalikan tanpa membuat duplikat.
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="p-3 bg-white rounded-xl border">
                            <div className="text-slate-500">Data Baru Tersimpan</div>
                            <div className="text-lg font-extrabold text-emerald-700">{finalResult.apiResult.batch.insertedCount}</div>
                          </div>
                          <div className="p-3 bg-white rounded-xl border">
                            <div className="text-slate-500">Data Diperbarui</div>
                            <div className="text-lg font-extrabold text-blue-700">{finalResult.apiResult.batch.updatedCount}</div>
                          </div>
                          <div className="p-3 bg-white rounded-xl border">
                            <div className="text-slate-500">Dilewati</div>
                            <div className="text-lg font-extrabold text-slate-700">{finalResult.apiResult.batch.skippedCount}</div>
                          </div>
                          <div className="p-3 bg-white rounded-xl border">
                            <div className="text-slate-500">Gagal Disimpan</div>
                            <div className="text-lg font-extrabold text-rose-700">{finalResult.apiResult.batch.failedCount}</div>
                          </div>
                        </div>

                        {finalResult.apiResult.batch.errorSummary.length > 0 && (
                          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 max-h-[140px] overflow-y-auto space-y-1">
                            <div className="font-bold">Rincian Kegagalan Baris:</div>
                            {finalResult.apiResult.batch.errorSummary.map((e, i) => (
                              <div key={i}>• {e}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  )}

                  <div className="flex flex-wrap justify-between gap-2 pt-2">
                    <div className="flex gap-2">
                      {finalResult.apiResult && (
                        <Button type="button" variant="outline" size="sm" onClick={handleDownloadImportReport} className="text-xs rounded-xl gap-1.5">
                          <Download className="h-3.5 w-3.5" /> Unduh Laporan Hasil Impor
                        </Button>
                      )}
                      <Button type="button" variant="outline" size="sm" onClick={resetAll} className="text-xs rounded-xl">
                        Impor File Lain
                      </Button>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        resetAll();
                        onOpenChange(false);
                      }}
                      className="bg-emerald-600 text-white text-xs rounded-xl"
                    >
                      Lihat Data Jama&apos;ah
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Side-by-Side Duplicate Comparison Dialog ("Periksa Data Lama") */}
      <Dialog open={!!inspectDuplicateRow} onOpenChange={(o) => !o && setInspectDuplicateRow(null)}>
        <DialogContent className="sm:max-w-lg rounded-2xl text-xs">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">Perbandingan Data Duplikat</DialogTitle>
            <DialogDescription className="text-xs">
              Bandingkan data dari file impor dengan data lama di database sebelum menentukan tindakan.
            </DialogDescription>
          </DialogHeader>
          {inspectDuplicateRow && inspectDuplicateRow.duplicateMatch && (
            <div className="space-y-3">
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                <strong>Indikator:</strong> {inspectDuplicateRow.duplicateMatch.reasons.join(", ")} (Skor{" "}
                {inspectDuplicateRow.duplicateMatch.similarityScore}%)
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 rounded-xl border bg-slate-50 space-y-1.5">
                  <div className="font-bold text-slate-900">Data Baru (Dari File)</div>
                  <div><span className="text-slate-500">Nama:</span> <strong>{inspectDuplicateRow.namaLengkap}</strong></div>
                  <div><span className="text-slate-500">JK:</span> {inspectDuplicateRow.jenisKelamin || "-"}</div>
                  <div><span className="text-slate-500">Tgl Lahir:</span> {inspectDuplicateRow.tanggalLahir || "-"}</div>
                  <div><span className="text-slate-500">Kelompok:</span> {inspectDuplicateRow.namaKelompok || "-"}</div>
                  <div><span className="text-slate-500">HP:</span> {inspectDuplicateRow.whatsappOrangTua || "-"}</div>
                </div>
                <div className="p-3 rounded-xl border bg-blue-50/50 border-blue-200 space-y-1.5">
                  <div className="font-bold text-blue-900">Data Lama (Database)</div>
                  <div><span className="text-slate-500">Nama:</span> <strong>{inspectDuplicateRow.duplicateMatch.namaLengkap}</strong></div>
                  <div><span className="text-slate-500">NIS:</span> {inspectDuplicateRow.duplicateMatch.nisInternal}</div>
                  <div><span className="text-slate-500">JK:</span> {inspectDuplicateRow.duplicateMatch.jenisKelamin}</div>
                  <div><span className="text-slate-500">Tgl Lahir:</span> {inspectDuplicateRow.duplicateMatch.tanggalLahir}</div>
                  <div><span className="text-slate-500">Kelompok:</span> {inspectDuplicateRow.duplicateMatch.namaKelompok}</div>
                  <div><span className="text-slate-500">HP:</span> {inspectDuplicateRow.duplicateMatch.whatsappOrangTua || "-"}</div>
                  <div><span className="text-slate-500">Status:</span> {inspectDuplicateRow.duplicateMatch.statusJamaah}</div>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    updatePreparedRowField(inspectDuplicateRow.rowId, { duplicateAction: "SKIP" });
                    setInspectDuplicateRow(null);
                  }}
                >
                  Lewati
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    updatePreparedRowField(inspectDuplicateRow.rowId, { duplicateAction: "IMPORT_AS_NEW" });
                    setInspectDuplicateRow(null);
                  }}
                >
                  Impor Sebagai Data Baru
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-blue-600 text-white"
                  onClick={() => {
                    updatePreparedRowField(inspectDuplicateRow.rowId, { duplicateAction: "UPDATE_EXISTING" });
                    setInspectDuplicateRow(null);
                  }}
                >
                  Perbarui Data Lama
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

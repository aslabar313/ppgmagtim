// ============================================================================
// BULK IMPORT EXECUTION SERVICE, IDEMPOTENCY & IMPORT HISTORY
// Reuses existing Jama'ah domain rules, mutation trail & RBAC enforcement.
// ============================================================================

import { getJakartaTodayIso, validateOptionalDateOfBirth } from "./ageAndPeriod";
import { normalizePhoneValue, normalizeStatusValue } from "./importColumnMapper";
import {
  addAppNotification,
  canAccessKelompok,
  canMutateJamaah,
  changeJamaahStatus,
  createJamaahRecord,
  getJamaahStore,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  saveJamaahStore,
  transferJamaahGroup,
  updateJamaahBiodata,
} from "./jamaahService";
import type {
  ImportBatchItemResult,
  ImportBatchRecord,
  ImportBatchStatus,
  ImportDuplicateAction,
  ImportDuplicateClass,
  ImportFileType,
  JamaahActorContext,
  JamaahStatus,
} from "./types";

export interface BulkImportRowInput {
  rowIndex: number;
  sourcePageOrSheet?: string;
  included?: boolean;
  duplicateClass?: ImportDuplicateClass;
  duplicateAction?: ImportDuplicateAction;
  targetExistingId?: string | null;
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan" | string;
  tanggalLahir: string;
  desaId?: string;
  kelompokId: string;
  namaSekolah?: string;
  pendidikan?: string;
  kelas?: string;
  statusJamaah?: JamaahStatus | string;
  whatsappOrangTua?: string;
  alamat?: string;
  namaOrangTua?: string;
  nisInternal?: string;
  rfidUid?: string;
  catatan?: string;
}

export interface BulkImportExecutionInput {
  idempotencyKey: string;
  fileName: string;
  fileType: ImportFileType;
  fileMime?: string;
  fileSizeBytes: number;
  fileChecksumSha256?: string;
  sourceInfo?: Record<string, unknown>;
  totalRowsRead: number;
  rows: BulkImportRowInput[];
  allowInactiveGroupOverride?: boolean;
}

function combinePendidikanAndKelas(pendidikan?: string, kelas?: string): string | undefined {
  const p = (pendidikan || "").trim();
  const k = (kelas || "").trim();
  if (!p && !k) return undefined;
  if (p && !k) return p.slice(0, 50);
  if (!p && k) return k.slice(0, 50);
  if (k.toLowerCase().includes(p.toLowerCase())) return k.slice(0, 50);
  return `${p} - ${k}`.slice(0, 50);
}

function generateUniqueNis(existingNisSet: Set<string>, seedCounter: number): string {
  const year = new Date().getFullYear();
  let n = seedCounter;
  while (true) {
    const candidate = `NIS-${year}${String(n).padStart(4, "0")}`;
    if (!existingNisSet.has(candidate.toLowerCase())) {
      existingNisSet.add(candidate.toLowerCase());
      return candidate;
    }
    n++;
  }
}

export function executeJamaahBulkImport(
  actor: JamaahActorContext,
  input: BulkImportExecutionInput
): {
  batch: ImportBatchRecord;
  isDuplicateRetry: boolean;
  persistedRecords: Array<{ rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" }>;
} {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca dan tidak dapat mengimpor data.");
  }

  const store = getJamaahStore();
  const batches = store.importBatches || [];

  // Idempotency guard: never re-import the same confirmed batch key
  const existingBatch = batches.find(
    (b) =>
      b.idempotencyKey === input.idempotencyKey &&
      (b.status === "BERHASIL" || b.status === "BERHASIL_SEBAGIAN")
  );
  if (existingBatch) {
    return {
      batch: existingBatch,
      isDuplicateRetry: true,
      persistedRecords: (existingBatch.items || [])
        .filter((it) => (it.actionTaken === "INSERTED" || it.actionTaken === "UPDATED") && it.generusId)
        .map((it) => ({
          rowIndex: it.rowIndex,
          generusId: it.generusId as string,
          action: it.actionTaken as "INSERTED" | "UPDATED",
        })),
    };
  }

  const todayIso = getJakartaTodayIso();
  const now = new Date().toISOString();
  const batchId = `IMP-${todayIso.replace(/-/g, "")}-${Date.now().toString().slice(-5)}`;
  const existingNisSet = new Set(
    store.jamaah.filter((j) => !j.isMerged && j.nisInternal).map((j) => j.nisInternal.toLowerCase())
  );
  let nisCounter = store.jamaah.length + 1;

  const items: ImportBatchItemResult[] = [];
  const errorSummary: string[] = [];
  const persistedRecords: Array<{ rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" }> = [];

  let insertedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const row of input.rows) {
    if (row.included === false || row.duplicateAction === "SKIP") {
      skippedCount++;
      items.push({
        rowIndex: row.rowIndex,
        sourcePageOrSheet: row.sourcePageOrSheet,
        actionTaken: "SKIPPED",
        namaLengkap: row.namaLengkap,
        kelompokId: row.kelompokId,
        duplicateStatus: row.duplicateClass,
      });
      continue;
    }

    try {
      // Server/domain re-validation
      const cleanName = (row.namaLengkap || "").replace(/<[^>]*>/g, "").trim();
      if (cleanName.length < 2) {
        throw new Error("Nama lengkap wajib diisi minimal 2 karakter.");
      }

      if (row.jenisKelamin !== "Laki-laki" && row.jenisKelamin !== "Perempuan") {
        throw new Error(`Jenis kelamin '${row.jenisKelamin}' tidak valid.`);
      }

      const dobCheck = validateOptionalDateOfBirth(row.tanggalLahir, todayIso);
      if (!dobCheck.valid) {
        throw new Error(dobCheck.reason || "Tanggal lahir tidak valid.");
      }
      const normalizedDob = dobCheck.normalizedIso;

      const latestStore = getJamaahStore();
      const klp = latestStore.kelompoks.find((k) => k.id === row.kelompokId);
      if (!klp) {
        throw new Error(`Kelompok '${row.kelompokId}' tidak ditemukan di master database.`);
      }
      if (row.desaId && klp.desaId !== row.desaId) {
        throw new Error(`Kelompok '${klp.namaKelompok}' tidak berada di bawah desa internal yang dipilih.`);
      }
      if (!canAccessKelompok(actor, klp, latestStore.desas)) {
        throw new Error(`DENY: Tidak berwenang mengimpor ke ${klp.namaKelompok}.`);
      }
      if (!klp.isActive && !(isSuperadminActor(actor) && input.allowInactiveGroupOverride)) {
        throw new Error(`Kelompok '${klp.namaKelompok}' berstatus nonaktif.`);
      }

      const statusNorm = normalizeStatusValue(row.statusJamaah || "Aktif");
      if (!statusNorm.valid || !statusNorm.status) {
        throw new Error(`Status Jama'ah '${row.statusJamaah}' tidak valid.`);
      }

      const phoneCheck = normalizePhoneValue(row.whatsappOrangTua);
      if (!phoneCheck.valid) {
        throw new Error(phoneCheck.reason || "Nomor HP/WA tidak valid.");
      }

      const combinedKelas = combinePendidikanAndKelas(row.pendidikan, row.kelas);

      if (row.duplicateAction === "UPDATE_EXISTING" && row.targetExistingId) {
        const existingRec = latestStore.jamaah.find(
          (j) => j.id === row.targetExistingId && !j.isMerged
        );
        if (!existingRec) {
          throw new Error(`Data lama (${row.targetExistingId}) untuk pembaruan tidak ditemukan.`);
        }
        const existingKlp = latestStore.kelompoks.find((k) => k.id === existingRec.kelompokId);
        if (!existingKlp || !canAccessKelompok(actor, existingKlp, latestStore.desas)) {
          throw new Error("DENY: Tidak berwenang memperbarui data lama di luar wilayah Anda.");
        }

        const updated = updateJamaahBiodata(
          actor,
          existingRec.id,
          {
            namaLengkap: cleanName,
            jenisKelamin: row.jenisKelamin,
            tanggalLahir: normalizedDob || existingRec.tanggalLahir,
            alamat: row.alamat ?? existingRec.alamat,
            namaOrangTua: row.namaOrangTua ?? existingRec.namaOrangTua,
            whatsappOrangTua: phoneCheck.value || existingRec.whatsappOrangTua,
            namaSekolah: row.namaSekolah || existingRec.namaSekolah,
            kelas: combinedKelas || existingRec.kelas,
            rfidUid: row.rfidUid || existingRec.rfidUid,
            catatan: row.catatan ?? existingRec.catatan,
          },
          `Pembaruan eksplisit melalui Bulk Import (${input.fileName})`
        );

        if (row.kelompokId && row.kelompokId !== existingRec.kelompokId) {
          transferJamaahGroup(actor, {
            generusId: existingRec.id,
            targetKelompokId: row.kelompokId,
            reason: `Pembaruan kelompok melalui Bulk Import (${input.fileName})`,
          });
        }
        if (statusNorm.status !== existingRec.statusJamaah) {
          changeJamaahStatus(actor, {
            generusId: existingRec.id,
            newStatus: statusNorm.status,
            reason: `Pembaruan status melalui Bulk Import (${input.fileName})`,
          });
        }

        updatedCount++;
        persistedRecords.push({ rowIndex: row.rowIndex, generusId: updated.id, action: "UPDATED" });
        items.push({
          rowIndex: row.rowIndex,
          sourcePageOrSheet: row.sourcePageOrSheet,
          actionTaken: "UPDATED",
          generusId: updated.id,
          namaLengkap: updated.namaLengkap,
          kelompokId: row.kelompokId,
          duplicateStatus: row.duplicateClass,
        });
      } else {
        let nisToUse = (row.nisInternal || "").trim();
        if (!nisToUse) {
          nisToUse = generateUniqueNis(existingNisSet, nisCounter);
          nisCounter++;
        } else {
          if (existingNisSet.has(nisToUse.toLowerCase())) {
            throw new Error(`NIS Internal '${nisToUse}' sudah terdaftar pada jama'ah lain.`);
          }
          existingNisSet.add(nisToUse.toLowerCase());
        }

        const created = createJamaahRecord(actor, {
          namaLengkap: cleanName,
          nisInternal: nisToUse,
          kelompokId: row.kelompokId,
          jenisKelamin: row.jenisKelamin,
          tanggalLahir: normalizedDob,
          alamat: row.alamat,
          namaOrangTua: row.namaOrangTua,
          whatsappOrangTua: phoneCheck.value,
          namaSekolah: row.namaSekolah,
          kelas: combinedKelas,
          statusJamaah: statusNorm.status,
          rfidUid: row.rfidUid,
          catatan: row.catatan,
          allowInactiveGroupOverride: input.allowInactiveGroupOverride,
        });

        insertedCount++;
        persistedRecords.push({ rowIndex: row.rowIndex, generusId: created.id, action: "INSERTED" });
        items.push({
          rowIndex: row.rowIndex,
          sourcePageOrSheet: row.sourcePageOrSheet,
          actionTaken: "INSERTED",
          generusId: created.id,
          namaLengkap: created.namaLengkap,
          kelompokId: created.kelompokId,
          duplicateStatus: row.duplicateClass,
        });
      }
    } catch (err) {
      failedCount++;
      const msg = err instanceof Error ? err.message : "Gagal menyimpan baris data.";
      errorSummary.push(`Baris #${row.rowIndex} (${row.namaLengkap || "Tanpa Nama"}): ${msg}`);
      items.push({
        rowIndex: row.rowIndex,
        sourcePageOrSheet: row.sourcePageOrSheet,
        actionTaken: "FAILED",
        namaLengkap: row.namaLengkap,
        kelompokId: row.kelompokId,
        duplicateStatus: row.duplicateClass,
        errorMessage: msg,
      });
    }
  }

  let status: ImportBatchStatus = "BERHASIL";
  if (failedCount > 0 && insertedCount + updatedCount === 0) {
    status = "GAGAL";
  } else if (failedCount > 0) {
    status = "BERHASIL_SEBAGIAN";
  }

  const batch: ImportBatchRecord = {
    id: batchId,
    idempotencyKey: input.idempotencyKey,
    fileName: input.fileName,
    fileType: input.fileType,
    fileMime: input.fileMime,
    fileSizeBytes: input.fileSizeBytes,
    fileChecksumSha256: input.fileChecksumSha256,
    sourceInfo: input.sourceInfo,
    importedBy: actor.username,
    importedByRole: actor.role,
    importedByScope: actor.scope,
    totalRowsRead: input.totalRowsRead,
    insertedCount,
    updatedCount,
    skippedCount,
    failedCount,
    status,
    errorSummary: errorSummary.slice(0, 50),
    items,
    createdAt: now,
    completedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const finalStore = getJamaahStore();
  if (!Array.isArray(finalStore.importBatches)) finalStore.importBatches = [];
  finalStore.importBatches.unshift(batch);
  if (finalStore.importBatches.length > 100) {
    finalStore.importBatches = finalStore.importBatches.slice(0, 100);
  }
  saveJamaahStore(finalStore);

  addAppNotification({
    targetUsername: actor.username,
    targetRole: actor.role,
    targetScope: actor.scope,
    category: "DATA_QUALITY",
    severity: status === "GAGAL" ? "error" : status === "BERHASIL_SEBAGIAN" ? "warning" : "success",
    title: `Impor Data Jama'ah (${status})`,
    message: `File ${input.fileName}: ${insertedCount} baru, ${updatedCount} diperbarui, ${skippedCount} dilewati, ${failedCount} gagal.`,
  });

  return { batch, isDuplicateRetry: false, persistedRecords };
}

export function getScopedImportBatches(actor: JamaahActorContext): ImportBatchRecord[] {
  const store = getJamaahStore();
  const batches = store.importBatches || [];
  if (isGlobalOrDaerahAdmin(actor)) return batches;
  return batches.filter(
    (b) =>
      b.importedBy === actor.username ||
      b.importedByScope.toLowerCase() === actor.scope.toLowerCase()
  );
}

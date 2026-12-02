// ============================================================================
// BULK IMPORT EXECUTION SERVICE, IDEMPOTENCY & IMPORT HISTORY
// Reuses existing Jama'ah domain rules, mutation trail & RBAC enforcement.
// ============================================================================

import { getJakartaTodayIso, validateOptionalDateOfBirth } from "./ageAndPeriod";
import { normalizePhoneValue, normalizeStatusValue } from "./importColumnMapper";
import {
  canAccessKelompok,
  canMutateJamaah,
  getJamaahStore,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  saveJamaahStore,
} from "./jamaahService";
import type {
  AppNotification,
  ImportBatchItemResult,
  ImportBatchRecord,
  ImportBatchStatus,
  ImportDuplicateAction,
  ImportDuplicateClass,
  ImportFileType,
  JamaahActorContext,
  JamaahMutationRecord,
  JamaahRecord,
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
  /** Internal flag for chunked imports so intermediate chunks don't spam history/notifications */
  recordBatchHistory?: boolean;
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

function generateUniqueNis(existingNisSet: Set<string>, seedCounter: number): { nis: string; nextCounter: number } {
  const year = new Date().getFullYear();
  let n = seedCounter;
  while (true) {
    const candidate = `NIS-${year}${String(n).padStart(4, "0")}`;
    if (!existingNisSet.has(candidate.toLowerCase())) {
      existingNisSet.add(candidate.toLowerCase());
      return { nis: candidate, nextCounter: n + 1 };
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
  createdMutations: JamaahMutationRecord[];
  durationMs: number;
} {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca dan tidak dapat mengimpor data.");
  }

  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  const store = getJamaahStore();
  if (!Array.isArray(store.importBatches)) store.importBatches = [];
  const batches = store.importBatches;

  // Idempotency guard: never re-import the same confirmed batch/chunk key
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
      createdMutations: [],
      durationMs: Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs),
    };
  }

  const todayIso = getJakartaTodayIso();
  const now = new Date().toISOString();
  const batchId = `IMP-${todayIso.replace(/-/g, "")}-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

  // Pre-build O(1) lookup maps ONCE (eliminates O(N^2) store reads & legacy syncs inside the loop)
  const klpMap = new Map(store.kelompoks.map((k) => [k.id, k]));
  const desaMap = new Map(store.desas.map((d) => [d.id, d]));
  const activeJamaahMap = new Map<string, JamaahRecord>();
  const usedIds = new Set<string>();
  const existingNisSet = new Set<string>();
  for (const j of store.jamaah) {
    usedIds.add(j.id);
    if (!j.isMerged) {
      activeJamaahMap.set(j.id, j);
      if (j.nisInternal) existingNisSet.add(j.nisInternal.trim().toLowerCase());
    }
  }
  let nisCounter = store.jamaah.length + 1;
  let seqId = 1;

  const items: ImportBatchItemResult[] = [];
  const errorSummary: string[] = [];
  const persistedRecords: Array<{ rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" }> = [];
  const createdMutations: JamaahMutationRecord[] = [];
  const newRecords: JamaahRecord[] = [];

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
      const cleanName = (row.namaLengkap || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
      if (cleanName.length < 2) {
        throw new Error("Nama lengkap wajib diisi minimal 2 karakter.");
      }
      if (cleanName.length > 120) {
        throw new Error("Nama lengkap maksimal 120 karakter.");
      }

      if (row.jenisKelamin !== "Laki-laki" && row.jenisKelamin !== "Perempuan") {
        throw new Error(`Jenis kelamin '${row.jenisKelamin}' tidak valid.`);
      }

      const dobCheck = validateOptionalDateOfBirth(row.tanggalLahir, todayIso);
      if (!dobCheck.valid) {
        throw new Error(dobCheck.reason || "Tanggal lahir tidak valid.");
      }
      const normalizedDob = dobCheck.normalizedIso;

      const klp = klpMap.get(row.kelompokId);
      if (!klp) {
        throw new Error(`Kelompok '${row.kelompokId}' tidak ditemukan di master database.`);
      }
      if (row.desaId && klp.desaId !== row.desaId) {
        throw new Error(`Kelompok '${klp.namaKelompok}' tidak berada di bawah desa internal yang dipilih.`);
      }
      if (!canAccessKelompok(actor, klp, store.desas)) {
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
      const targetDesa = desaMap.get(klp.desaId);

      if (row.duplicateAction === "UPDATE_EXISTING" && row.targetExistingId) {
        const existingRec = activeJamaahMap.get(row.targetExistingId);
        if (!existingRec) {
          throw new Error(`Data lama (${row.targetExistingId}) untuk pembaruan tidak ditemukan.`);
        }
        const existingKlp = klpMap.get(existingRec.kelompokId);
        if (!existingKlp || !canAccessKelompok(actor, existingKlp, store.desas)) {
          throw new Error("DENY: Tidak berwenang memperbarui data lama di luar wilayah Anda.");
        }

        // Enforce transfer permission if kelompok changed during update
        if (row.kelompokId && row.kelompokId !== existingRec.kelompokId) {
          if (actor.level === "kelompok" && !canAccessKelompok(actor, klp, store.desas)) {
            throw new Error("DENY: Pengurus kelompok tidak dapat memindahkan jama'ah lintas kelompok.");
          }
          if (actor.level === "desa" && !canAccessKelompok(actor, klp, store.desas)) {
            throw new Error("DENY: Pengurus desa tidak dapat memindahkan jama'ah ke luar desa internalnya.");
          }
        }

        const fieldUpdates = {
          namaLengkap: cleanName,
          jenisKelamin: row.jenisKelamin as "Laki-laki" | "Perempuan",
          tanggalLahir: normalizedDob || existingRec.tanggalLahir,
          alamat: row.alamat !== undefined ? row.alamat.trim() : existingRec.alamat,
          namaOrangTua: row.namaOrangTua !== undefined ? row.namaOrangTua.trim() : existingRec.namaOrangTua,
          whatsappOrangTua: phoneCheck.value || existingRec.whatsappOrangTua,
          namaSekolah: row.namaSekolah?.trim() || existingRec.namaSekolah,
          kelas: combinedKelas || existingRec.kelas,
          rfidUid: row.rfidUid?.trim() || existingRec.rfidUid,
          catatan: row.catatan !== undefined ? row.catatan.trim() : existingRec.catatan,
        };

        const changedFields: Record<string, { oldValue: unknown; newValue: unknown }> = {};
        for (const [k, val] of Object.entries(fieldUpdates)) {
          const recAny = existingRec as unknown as Record<string, unknown>;
          if (val !== undefined && val !== recAny[k]) {
            changedFields[k] = { oldValue: recAny[k] ?? "", newValue: val };
            recAny[k] = val;
          }
        }

        const prevKlpId = existingRec.kelompokId;
        const prevStatus = existingRec.statusJamaah;
        existingRec.updatedAt = now;
        existingRec.updatedBy = actor.username;

        if (Object.keys(changedFields).length > 0) {
          createdMutations.push({
            id: `mut-${Date.now()}-${seqId++}`,
            generusId: existingRec.id,
            namaJamaahSnapshot: existingRec.namaLengkap,
            mutationType: "BIODATA_UPDATE",
            previousKelompokId: existingKlp.id,
            previousKelompokName: existingKlp.namaKelompok,
            targetKelompokId: existingKlp.id,
            targetKelompokName: existingKlp.namaKelompok,
            changedFields,
            effectiveDate: todayIso,
            reason: `Pembaruan eksplisit melalui Bulk Import (${input.fileName})`,
            changedBy: actor.username,
            changedByRole: actor.role,
            createdAt: now,
          });
        }

        if (row.kelompokId && row.kelompokId !== prevKlpId) {
          const prevDesa = desaMap.get(existingKlp.desaId);
          existingRec.kelompokId = klp.id;
          createdMutations.push({
            id: `mut-${Date.now()}-${seqId++}`,
            generusId: existingRec.id,
            namaJamaahSnapshot: existingRec.namaLengkap,
            mutationType: existingKlp.desaId !== klp.desaId ? "VILLAGE_TRANSFER" : "GROUP_TRANSFER",
            previousKelompokId: existingKlp.id,
            previousKelompokName: existingKlp.namaKelompok,
            targetKelompokId: klp.id,
            targetKelompokName: klp.namaKelompok,
            previousDesaId: prevDesa?.id,
            previousDesaName: prevDesa?.nama,
            targetDesaId: targetDesa?.id,
            targetDesaName: targetDesa?.nama,
            previousStatus: prevStatus,
            targetStatus: existingRec.statusJamaah,
            effectiveDate: todayIso,
            reason: `Pembaruan kelompok melalui Bulk Import (${input.fileName})`,
            changedBy: actor.username,
            changedByRole: actor.role,
            createdAt: now,
          });
        }

        if (statusNorm.status !== prevStatus) {
          existingRec.statusJamaah = statusNorm.status;
          createdMutations.push({
            id: `mut-${Date.now()}-${seqId++}`,
            generusId: existingRec.id,
            namaJamaahSnapshot: existingRec.namaLengkap,
            mutationType: "STATUS_CHANGE",
            previousKelompokId: klp.id,
            previousKelompokName: klp.namaKelompok,
            targetKelompokId: klp.id,
            targetKelompokName: klp.namaKelompok,
            previousDesaId: targetDesa?.id,
            previousDesaName: targetDesa?.nama,
            targetDesaId: targetDesa?.id,
            targetDesaName: targetDesa?.nama,
            previousStatus: prevStatus,
            targetStatus: statusNorm.status,
            effectiveDate: todayIso,
            reason: `Pembaruan status melalui Bulk Import (${input.fileName})`,
            changedBy: actor.username,
            changedByRole: actor.role,
            createdAt: now,
          });
        }

        updatedCount++;
        persistedRecords.push({ rowIndex: row.rowIndex, generusId: existingRec.id, action: "UPDATED" });
        items.push({
          rowIndex: row.rowIndex,
          sourcePageOrSheet: row.sourcePageOrSheet,
          actionTaken: "UPDATED",
          generusId: existingRec.id,
          namaLengkap: existingRec.namaLengkap,
          kelompokId: row.kelompokId,
          duplicateStatus: row.duplicateClass,
        });
      } else {
        let nisToUse = (row.nisInternal || "").trim();
        if (!nisToUse) {
          const gen = generateUniqueNis(existingNisSet, nisCounter);
          nisToUse = gen.nis;
          nisCounter = gen.nextCounter;
        } else {
          if (existingNisSet.has(nisToUse.toLowerCase())) {
            throw new Error(`NIS Internal '${nisToUse}' sudah terdaftar pada jama'ah lain.`);
          }
          existingNisSet.add(nisToUse.toLowerCase());
        }

        let newId = `g-${Date.now()}-${seqId++}-${Math.floor(Math.random() * 900 + 100)}`;
        while (usedIds.has(newId)) {
          newId = `g-${Date.now()}-${seqId++}-${Math.floor(Math.random() * 9000 + 1000)}`;
        }
        usedIds.add(newId);

        const created: JamaahRecord = {
          id: newId,
          nisInternal: nisToUse,
          kelompokId: klp.id,
          namaLengkap: cleanName,
          jenisKelamin: row.jenisKelamin,
          tanggalLahir: normalizedDob,
          alamat: (row.alamat || "").trim(),
          namaOrangTua: (row.namaOrangTua || "").trim(),
          whatsappOrangTua: phoneCheck.value,
          namaSekolah: row.namaSekolah?.trim() || undefined,
          kelas: combinedKelas,
          statusJamaah: statusNorm.status,
          rfidUid: row.rfidUid?.trim() || undefined,
          catatan: (row.catatan || "").trim(),
          isMerged: false,
          mergedIntoId: null,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.username,
          updatedBy: actor.username,
        };

        newRecords.push(created);
        activeJamaahMap.set(created.id, created);
        createdMutations.push({
          id: `mut-${Date.now()}-${seqId++}`,
          generusId: created.id,
          namaJamaahSnapshot: created.namaLengkap,
          mutationType: "CREATE",
          targetKelompokId: klp.id,
          targetKelompokName: klp.namaKelompok,
          targetDesaId: targetDesa?.id,
          targetDesaName: targetDesa?.nama,
          targetStatus: created.statusJamaah,
          effectiveDate: todayIso,
          reason: `Impor massal (${input.fileName})`,
          changedBy: actor.username,
          changedByRole: actor.role,
          createdAt: now,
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

  const completedAt = new Date().toISOString();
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
    completedAt,
    updatedAt: completedAt,
  };

  if (newRecords.length > 0) {
    store.jamaah.push(...newRecords);
  }
  if (createdMutations.length > 0) {
    store.mutations = [...createdMutations.reverse(), ...store.mutations];
  }

  if (input.recordBatchHistory !== false) {
    store.importBatches.unshift(batch);
    if (store.importBatches.length > 100) {
      store.importBatches = store.importBatches.slice(0, 100);
    }

    const notifEntry: AppNotification = {
      id: `ntf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      targetUsername: actor.username,
      targetRole: actor.role,
      targetScope: actor.scope,
      category: "DATA_QUALITY",
      severity: status === "GAGAL" ? "error" : status === "BERHASIL_SEBAGIAN" ? "warning" : "success",
      title: `Impor Data Generus (${status})`,
      message: `File ${input.fileName}: ${insertedCount} baru, ${updatedCount} diperbarui, ${skippedCount} dilewati, ${failedCount} gagal.`,
      isRead: false,
      createdAt: completedAt,
    };
    store.notifications.unshift(notifEntry);
    if (store.notifications.length > 200) {
      store.notifications = store.notifications.slice(0, 200);
    }
  } else {
    // Still track chunk idempotency key in a lightweight ring buffer of batches so retries are safe
    store.importBatches.unshift(batch);
    if (store.importBatches.length > 150) {
      store.importBatches = store.importBatches.slice(0, 150);
    }
  }

  saveJamaahStore(store);
  const durationMs = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs);

  return { batch, isDuplicateRetry: false, persistedRecords, createdMutations, durationMs };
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

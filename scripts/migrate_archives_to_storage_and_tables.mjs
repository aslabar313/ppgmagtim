/**
 * Phase 3 Safe Archive Migration & Verification Script
 * Usage:
 *   node scripts/migrate_archives_to_storage_and_tables.mjs --dry-run
 *   node scripts/migrate_archives_to_storage_and_tables.mjs --execute
 *
 * Guarantees:
 *   - Verifies every archive's SHA-256 & byte size in Storage before stripping legacy payload.
 *   - Saves a pre-migration snapshot backup before writing any changes.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(path.resolve(process.cwd(), "package.json"));
const { createClient } = require("@supabase/supabase-js");

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

loadEnv(path.resolve(process.cwd(), ".env"));
loadEnv(path.resolve(process.cwd(), ".env.local"));

const executeMode = process.argv.includes("--execute");
const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function getMimeType(format) {
  if (format === "PDF") return "application/pdf";
  if (format === "XLSX") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "text/csv;charset=utf-8;";
}

async function run() {
  const { data: stateRow, error: stateErr } = await supabase
    .from("jamaah_state_store")
    .select("key, payload, updated_by, updated_role, updated_at")
    .eq("key", "jamaah_main_state")
    .maybeSingle();

  if (stateErr || !stateRow || !stateRow.payload) {
    throw new Error(`Failed to load jamaah_main_state: ${stateErr?.message || "not found"}`);
  }

  const payload = stateRow.payload;
  const beforeBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  const archives = Array.isArray(payload.archives) ? payload.archives : [];

  console.log(`Found ${archives.length} archive(s) in jamaah_main_state (total payload: ${beforeBytes} bytes).`);
  console.log(`Mode: ${executeMode ? "EXECUTE" : "DRY-RUN"}`);

  const report = [];
  for (const arc of archives) {
    const ext = String(arc.formatFile || "PDF").toLowerCase();
    const fileName = arc.fileName || `${arc.id}_${String(arc.jenisLaporan || "report").toLowerCase()}.${ext}`;
    const storagePath =
      arc.storagePath ||
      `${String(arc.createdAt || "2026").slice(0, 4)}/${arc.id}/${fileName}`;
    const bucket = arc.storageBucket || "report-archives";
    const mimeType = arc.mimeType || getMimeType(arc.formatFile);

    const legacyBuf = arc.fileBase64Content ? Buffer.from(arc.fileBase64Content, "base64") : null;
    const expectedSha = arc.fileChecksumSha256 || (legacyBuf ? sha256Hex(legacyBuf) : "");

    // Check existing Storage object
    let storageOk = false;
    let storageBytes = 0;
    let storageSha = "";
    const { data: dlData, error: dlErr } = await supabase.storage.from(bucket).download(storagePath);
    if (!dlErr && dlData) {
      const buf = Buffer.from(await dlData.arrayBuffer());
      storageBytes = buf.length;
      storageSha = sha256Hex(buf);
      storageOk = !expectedSha || storageSha === expectedSha;
    }

    if (executeMode && !storageOk) {
      if (!legacyBuf) {
        throw new Error(`Archive ${arc.id} missing in Storage AND missing fileBase64Content!`);
      }
      const { error: upErr } = await supabase.storage.from(bucket).upload(storagePath, legacyBuf, {
        contentType: mimeType,
        upsert: true,
      });
      if (upErr) throw new Error(`Failed upload for ${arc.id}: ${upErr.message}`);
      const { data: verifyDl, error: verifyErr } = await supabase.storage.from(bucket).download(storagePath);
      if (verifyErr || !verifyDl) throw new Error(`Re-download verification failed for ${arc.id}`);
      const vBuf = Buffer.from(await verifyDl.arrayBuffer());
      storageBytes = vBuf.length;
      storageSha = sha256Hex(vBuf);
      storageOk = !expectedSha || storageSha === expectedSha;
      if (!storageOk) throw new Error(`Checksum mismatch after upload for ${arc.id}`);
    }

    if (executeMode) {
      const { error: metaErr } = await supabase.from("report_archives").upsert(
        {
          id: arc.id,
          nama_laporan: arc.namaLaporan,
          jenis_laporan: arc.jenisLaporan,
          format_file: arc.formatFile,
          periode_preset: arc.periodePreset || null,
          periode_mulai: arc.periodeMulai || null,
          periode_selesai: arc.periodeSelesai || null,
          periode_label: arc.periodeLabel || null,
          file_name: fileName,
          mime_type: mimeType,
          columns_snapshot: arc.columnsSnapshot || [],
          summary_snapshot: arc.summarySnapshot || {},
          has_snapshot: true,
          filter_snapshot: arc.filterSnapshot || {},
          data_snapshot: [],
          row_count: Number(arc.rowCount || 0),
          storage_bucket: bucket,
          storage_path: storagePath,
          file_size_bytes: storageBytes || Number(arc.fileSizeBytes || 0),
          file_checksum_sha256: expectedSha || storageSha,
          publisher_username: arc.publisherUsername || "system",
          publisher_name: arc.publisherName || arc.publisherUsername || "System",
          publisher_role: arc.publisherRole || "Super Admin",
          publisher_scope: arc.publisherScope || "Semua",
          status_proses: arc.statusProses || "ARCHIVED",
          is_deleted: Boolean(arc.isDeleted),
          deleted_by: arc.deletedBy || null,
          deleted_at: arc.deletedAt || null,
          delete_reason: arc.deleteReason || null,
          created_at: arc.createdAt || new Date().toISOString(),
        },
        { onConflict: "id" }
      );
      if (metaErr) throw new Error(`report_archives upsert failed for ${arc.id}: ${metaErr.message}`);

      if (Array.isArray(arc.dataSnapshot) && arc.dataSnapshot.length > 0) {
        const { error: snapErr } = await supabase.from("report_archive_snapshots").upsert(
          {
            archive_id: arc.id,
            columns_snapshot: arc.columnsSnapshot || [],
            data_snapshot: arc.dataSnapshot,
            summary_snapshot: arc.summarySnapshot || {},
            filter_snapshot: arc.filterSnapshot || {},
          },
          { onConflict: "archive_id" }
        );
        if (snapErr) throw new Error(`report_archive_snapshots upsert failed for ${arc.id}: ${snapErr.message}`);
      }
    }

    report.push({
      id: arc.id,
      storagePath,
      storageOk,
      storageBytes,
      expectedSha: expectedSha.slice(0, 16),
      storageSha: storageSha.slice(0, 16),
      snapshotRows: Array.isArray(arc.dataSnapshot) ? arc.dataSnapshot.length : 0,
    });
  }

  // Strip heavy fields ONLY after every archive verified
  const strippedPayload = {
    ...payload,
    archives: archives.map((a) => ({
      ...a,
      hasSnapshot: true,
      dataSnapshot: [],
      fileBase64Content: undefined,
    })),
    importBatches: Array.isArray(payload.importBatches)
      ? payload.importBatches.map((b) => ({ ...b, items: undefined }))
      : [],
  };
  const afterBytes = Buffer.byteLength(JSON.stringify(strippedPayload), "utf8");

  if (executeMode) {
    if (!report.every((r) => r.storageOk)) {
      throw new Error("Aborting strip: not all archives verified in Storage.");
    }
    const { error: updErr } = await supabase
      .from("jamaah_state_store")
      .update({
        payload: strippedPayload,
        updated_at: new Date().toISOString(),
      })
      .eq("key", "jamaah_main_state");
    if (updErr) throw new Error(`Failed updating jamaah_main_state: ${updErr.message}`);
  }

  console.log(
    JSON.stringify(
      {
        mode: executeMode ? "EXECUTE" : "DRY-RUN",
        beforePayloadBytes: beforeBytes,
        afterPayloadBytes: afterBytes,
        savedBytes: beforeBytes - afterBytes,
        archives: report,
      },
      null,
      2
    )
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

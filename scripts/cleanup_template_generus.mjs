import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire('C:/Users/HYPE/ppgmagtim-354/package.json');
const { createClient } = require('@supabase/supabase-js');

for (const f of ['C:/Users/HYPE/ppgmagtim-354/.env', 'C:/Users/HYPE/ppgmagtim-354/.env.local']) {
  if (!fs.existsSync(f)) continue;
  for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const t = l.trim();
    if (!t || t[0] === '#') continue;
    const i = t.indexOf('=');
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[k]) process.env[k] = v;
  }
}

const isExecute = process.argv.includes('--execute');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const SEED_IDS = new Set(['g-1', 'g-2', 'g-3', 'g-4', 'g-5', 'g-6', 'g-7']);
const FK_CHECKS = [
  ['presensi', 'generus_id'],
  ['kegiatan_peserta', 'generus_id'],
  ['jamaah_mutation_history', 'generus_id'],
  ['jamaah_id_aliases', 'primary_generus_id'],
  ['data_quality_issues', 'primary_generus_id'],
  ['rfid_scan_logs', 'generus_id'],
  ['face_enrollments', 'generus_id'],
  ['face_templates', 'generus_id'],
];

async function getRowRelations(generusId) {
  const hits = [];
  for (const [table, col] of FK_CHECKS) {
    const res = await db.from(table).select('id').eq(col, generusId).limit(1);
    if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
      hits.push(table);
    }
  }
  return hits;
}

const { data: generusRows, error: fetchErr } = await db
  .from('generus')
  .select('*')
  .order('created_at', { ascending: true })
  .range(0, 1999);

if (fetchErr) {
  console.error('Failed to load generus:', fetchErr.message);
  process.exit(1);
}

// 1. Verified system_seed rows vs uncertain manual-check rows
const confirmedTemplates = [];
const manualVerificationList = [];

for (const row of generusRows || []) {
  const isSeedCreator = String(row.created_by || '').toLowerCase() === 'system_seed';
  const isSeedId = SEED_IDS.has(String(row.id));
  const looksSuspiciousName = /e2e|dummy|demo|test|uji|template|contoh/i.test(String(row.nama_lengkap || ''));

  if (isSeedCreator && isSeedId) {
    const relations = await getRowRelations(row.id);
    confirmedTemplates.push({ row, relations });
  } else if (looksSuspiciousName) {
    const relations = await getRowRelations(row.id);
    manualVerificationList.push({
      id: row.id,
      nis_internal: row.nis_internal,
      nama_lengkap: row.nama_lengkap,
      created_by: row.created_by,
      created_at: row.created_at,
      relations,
      reason: 'Dibuat oleh akun pengurus/E2E (bukan system_seed) — wajib verifikasi manual sebelum tindakan',
    });
  }
}

// Check if soft-delete column is_deleted exists
const colProbe = await db.from('generus').select('id,is_deleted').limit(1);
const hasSoftDeleteColumn = !colProbe.error;

const report = {
  mode: isExecute ? 'EXECUTE' : 'DRY_RUN',
  hasSoftDeleteColumn,
  totalGenerusBefore: (generusRows || []).length,
  confirmedTemplateCount: confirmedTemplates.length,
  confirmedTemplates: confirmedTemplates.map((t) => ({
    id: t.row.id,
    nis_internal: t.row.nis_internal,
    nama_lengkap: t.row.nama_lengkap,
    created_by: t.row.created_by,
    relations: t.relations,
  })),
  manualVerificationCount: manualVerificationList.length,
  manualVerificationList,
  actionsTaken: [],
};

if (isExecute) {
  const scratchBackupRoot = 'C:/Users/HYPE/.gemini/antigravity-cli/brain/0df71e83-0d5b-4106-a304-d11ad12c2d5f/scratch/backups';
  const backupDir = fs.existsSync('C:/Users/HYPE/.gemini/antigravity-cli')
    ? scratchBackupRoot
    : path.join(os.tmpdir(), 'ppgmagtim-template-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  const { data: stateRow } = await db
    .from('jamaah_state_store')
    .select('payload')
    .eq('key', 'jamaah_main_state')
    .maybeSingle();

  const backupFile = path.join(backupDir, `template_cleanup_backup_${stamp}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        confirmedTemplates: confirmedTemplates.map((c) => c.row),
        manualVerificationList,
        stateStorePayload: stateRow?.payload || null,
      },
      null,
      2
    ),
    'utf8'
  );
  report.backupFile = backupFile;

  for (const item of confirmedTemplates) {
    const { row, relations } = item;
    if (relations.length === 0) {
      const { error: delErr } = await db.from('generus').delete().eq('id', row.id);
      report.actionsTaken.push({
        id: row.id,
        nama_lengkap: row.nama_lengkap,
        action: delErr ? 'ERROR' : 'HARD_DELETED_NO_RELATIONS',
        error: delErr?.message || null,
      });
    } else if (hasSoftDeleteColumn) {
      const nowIso = new Date().toISOString();
      const { error: softErr } = await db
        .from('generus')
        .update({
          is_deleted: true,
          deleted_at: nowIso,
          deleted_by: 'system_cleanup',
          delete_reason: 'Pembersihan data template system_seed (relasi historis dipertahankan)',
          updated_at: nowIso,
          updated_by: 'system_cleanup',
        })
        .eq('id', row.id);
      report.actionsTaken.push({
        id: row.id,
        nama_lengkap: row.nama_lengkap,
        relations,
        action: softErr ? 'ERROR' : 'SOFT_DELETED_RELATIONS_PRESERVED',
        error: softErr?.message || null,
      });
    } else {
      report.actionsTaken.push({
        id: row.id,
        nama_lengkap: row.nama_lengkap,
        relations,
        action: 'DEFERRED_PENDING_SOFT_DELETE_SQL',
        note: 'Jalankan 20261206_generus_soft_delete.sql lalu jalankan ulang script ini untuk soft-delete tanpa menyentuh relasi presensi/wajah',
      });
    }
  }

  // Strip confirmed system_seed IDs from jamaah_main_state blob so state store never re-introduces them
  if (stateRow?.payload && Array.isArray(stateRow.payload.jamaah)) {
    const cleanedIds = new Set(
      report.actionsTaken
        .filter((a) => a.action === 'HARD_DELETED_NO_RELATIONS' || a.action === 'SOFT_DELETED_RELATIONS_PRESERVED')
        .map((a) => a.id)
    );
    if (cleanedIds.size > 0) {
      const nextPayload = {
        ...stateRow.payload,
        jamaah: stateRow.payload.jamaah.filter((j) => !cleanedIds.has(j.id) && j.createdBy !== 'system_seed'),
        updatedAt: new Date().toISOString(),
      };
      await db
        .from('jamaah_state_store')
        .upsert({ key: 'jamaah_main_state', payload: nextPayload, updated_at: nextPayload.updatedAt });
      report.stateStoreCleanedCount = stateRow.payload.jamaah.length - nextPayload.jamaah.length;
    }
  }
}

console.log(JSON.stringify(report, null, 2));

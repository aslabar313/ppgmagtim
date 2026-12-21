-- ============================================================================
-- MIGRATION: 20261222_rfid_nfc_enterprise_upgrade.sql
-- Additive & Non-Destructive Upgrade for Dual-Frequency RFID/NFC (13.56 MHz + 125 kHz)
--   1. Adds uid_normalized, card_frequency, uid_format, card_type, reader_type,
--      deactivated_by, deactivated_at to public.rfid_cards
--   2. Backfills uid_normalized safely & adds unique partial index for ACTIVE UIDs
--   3. Creates public.rfid_card_history for immutable audit trail
--   4. Expands RLS policies so Admin Desa (desa_id) has scoped read access
--   5. Safely revokes anomalous seed card belonging to soft-deleted generus (is_deleted = true)
-- Rollback: docs/rollback_20261222_rfid_nfc_upgrade.sql
-- ============================================================================

-- 1. Tambah kolom metadata dual-frequency secara aditif
ALTER TABLE public.rfid_cards
  ADD COLUMN IF NOT EXISTS uid_normalized TEXT,
  ADD COLUMN IF NOT EXISTS card_frequency TEXT NOT NULL DEFAULT 'UNKNOWN'
    CHECK (card_frequency IN ('13.56MHZ', '125KHZ', 'UNKNOWN')),
  ADD COLUMN IF NOT EXISTS uid_format TEXT NOT NULL DEFAULT 'RAW'
    CHECK (uid_format IN ('HEX', 'DEC', 'RAW')),
  ADD COLUMN IF NOT EXISTS card_type TEXT,
  ADD COLUMN IF NOT EXISTS reader_type TEXT DEFAULT 'UNKNOWN',
  ADD COLUMN IF NOT EXISTS deactivated_by TEXT,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;

-- 2. Backfill uid_normalized & infer format awal secara aman tanpa mengubah card_uid asli
UPDATE public.rfid_cards
SET
  uid_normalized = UPPER(REGEXP_REPLACE(card_uid, '[^A-Za-z0-9]', '', 'g')),
  uid_format = CASE
    WHEN card_uid ~ '^[0-9]{8,12}$' THEN 'DEC'
    WHEN UPPER(REGEXP_REPLACE(card_uid, '[^A-Za-z0-9]', '', 'g')) ~ '^[0-9A-F]+$' THEN 'HEX'
    ELSE 'RAW'
  END,
  card_frequency = CASE
    WHEN card_uid ~ '^[0-9]{10}$' THEN '125KHZ'
    WHEN card_uid LIKE '%:%' OR UPPER(REGEXP_REPLACE(card_uid, '[^A-Za-z0-9]', '', 'g')) ~ '[A-F]' THEN '13.56MHZ'
    ELSE 'UNKNOWN'
  END
WHERE uid_normalized IS NULL OR uid_normalized = '';

-- 3. Indeks unik parsial pada uid_normalized aktif (cegah bentrok format/separator/huruf kecil)
CREATE UNIQUE INDEX IF NOT EXISTS uq_rfid_cards_active_uid_normalized
  ON public.rfid_cards (uid_normalized)
  WHERE status = 'ACTIVE' AND uid_normalized IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rfid_cards_uid_normalized
  ON public.rfid_cards (uid_normalized);

CREATE INDEX IF NOT EXISTS idx_generus_rfid_uid
  ON public.generus (rfid_uid)
  WHERE rfid_uid IS NOT NULL AND rfid_uid <> '';

-- 4. Tabel riwayat lifecycle kartu RFID/NFC (append-only audit trail)
CREATE TABLE IF NOT EXISTS public.rfid_card_history (
  id TEXT PRIMARY KEY,
  card_id TEXT REFERENCES public.rfid_cards(id) ON DELETE SET NULL,
  generus_id TEXT REFERENCES public.generus(id) ON DELETE SET NULL,
  uid_normalized TEXT,
  action TEXT NOT NULL CHECK (
    action IN ('REGISTERED', 'REPLACED', 'REVOKED', 'LOST', 'DEACTIVATED_OWNER_DELETED', 'UPDATED')
  ),
  old_status TEXT,
  new_status TEXT,
  performed_by TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_rfid_card_history_generus
  ON public.rfid_card_history (generus_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rfid_card_history_card
  ON public.rfid_card_history (card_id, created_at DESC);

ALTER TABLE public.rfid_card_history ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.rfid_card_history TO service_role;

-- 5. Perbarui RLS agar Admin Desa (desa_id) juga tercakup secara eksplisit
DROP POLICY IF EXISTS "rfid_cards_scoped_read" ON public.rfid_cards;
CREATE POLICY "rfid_cards_scoped_read" ON public.rfid_cards
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR EXISTS (
      SELECT 1 FROM public.generus g
      LEFT JOIN public.tpq_kelompok k ON k.id = g.kelompok_id
      WHERE g.id = rfid_cards.generus_id
        AND (
          g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
          OR k.desa_id = (auth.jwt() ->> 'desa_id')
        )
    )
  );

DROP POLICY IF EXISTS "rfid_card_history_scoped_read" ON public.rfid_card_history;
CREATE POLICY "rfid_card_history_scoped_read" ON public.rfid_card_history
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR EXISTS (
      SELECT 1 FROM public.generus g
      LEFT JOIN public.tpq_kelompok k ON k.id = g.kelompok_id
      WHERE g.id = rfid_card_history.generus_id
        AND (
          g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
          OR k.desa_id = (auth.jwt() ->> 'desa_id')
        )
    )
  );

-- 6. Nonaktifkan (BUKAN hapus!) kartu aktif milik Generus yang sudah soft-deleted (mis. g-1)
DO $$
DECLARE
  rec RECORD;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'generus' AND column_name = 'is_deleted'
  ) THEN
    FOR rec IN
      SELECT c.id, c.generus_id, c.uid_normalized, c.status
      FROM public.rfid_cards c
      JOIN public.generus g ON g.id = c.generus_id
      WHERE c.status = 'ACTIVE' AND g.is_deleted = true
    LOOP
      UPDATE public.rfid_cards
      SET
        status = 'REVOKED',
        revoked_at = timezone('utc'::text, now()),
        deactivated_at = timezone('utc'::text, now()),
        deactivated_by = 'migration-20261222',
        notes = CONCAT(COALESCE(notes, ''), ' [Dinonaktifkan otomatis: pemilik sudah dihapus]')
      WHERE id = rec.id;

      INSERT INTO public.rfid_card_history (
        id, card_id, generus_id, uid_normalized, action, old_status, new_status, performed_by, notes
      ) VALUES (
        'rhist-mig-' || rec.id,
        rec.id,
        rec.generus_id,
        rec.uid_normalized,
        'DEACTIVATED_OWNER_DELETED',
        rec.status,
        'REVOKED',
        'migration-20261222',
        'Kartu dinonaktifkan karena biodata pemilik berstatus terhapus (soft-delete).'
      ) ON CONFLICT (id) DO NOTHING;
    END LOOP;
  END IF;
END $$;

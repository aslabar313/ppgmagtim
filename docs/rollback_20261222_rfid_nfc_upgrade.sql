-- ============================================================================
-- ROLLBACK: docs/rollback_20261222_rfid_nfc_upgrade.sql
-- Safe rollback for 20261222_rfid_nfc_enterprise_upgrade.sql
-- ============================================================================

DROP POLICY IF EXISTS "rfid_card_history_scoped_read" ON public.rfid_card_history;
DROP TABLE IF EXISTS public.rfid_card_history;

DROP INDEX IF EXISTS public.uq_rfid_cards_active_uid_normalized;
DROP INDEX IF EXISTS public.idx_rfid_cards_uid_normalized;
DROP INDEX IF EXISTS public.idx_generus_rfid_uid;

-- Kembalikan policy rfid_cards_scoped_read ke versi sebelumnya
DROP POLICY IF EXISTS "rfid_cards_scoped_read" ON public.rfid_cards;
CREATE POLICY "rfid_cards_scoped_read" ON public.rfid_cards
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR EXISTS (
      SELECT 1 FROM public.generus g
      WHERE g.id = rfid_cards.generus_id
        AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
    )
  );

ALTER TABLE public.rfid_cards
  DROP COLUMN IF EXISTS uid_normalized,
  DROP COLUMN IF EXISTS card_frequency,
  DROP COLUMN IF EXISTS uid_format,
  DROP COLUMN IF EXISTS card_type,
  DROP COLUMN IF EXISTS reader_type,
  DROP COLUMN IF EXISTS deactivated_by,
  DROP COLUMN IF EXISTS deactivated_at;

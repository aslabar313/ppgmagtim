// ============================================================================
// WHATSAPP BUSINESS PLATFORM ABSTRACTION (Bagian 13)
// Menyediakan format laporan otomatis PPG Magtim & kontrak antrean webhook/API
// resmi tanpa mengklaim integrasi aktif sebelum kredensial API dikonfigurasi.
// ============================================================================

export type WhatsAppProviderStatus = "NOT_CONFIGURED" | "READY" | "ERROR";

export interface WhatsAppSessionSummaryInput {
  namaKegiatan: string;
  kelompokName: string;
  desaName: string;
  tanggalDisplay: string;
  totalGenerus: number;
  hadirCount: number;
  tidakHadirCount: number;
  statusText?: string;
}

export interface WhatsAppQueuePayload {
  recipientPhone: string;
  recipientRole: "ADMIN_KELOMPOK" | "ADMIN_DESA" | "ADMIN_DAERAH" | "SUPERADMIN" | "ORANG_TUA";
  messageType: "SESSION_SUMMARY" | "ATTENDANCE_ALERT";
  body: string;
  eventId?: string;
  sessionId?: string;
}

export function formatWhatsAppSessionReport(input: WhatsAppSessionSummaryInput): string {
  const pct =
    input.totalGenerus > 0
      ? ((input.hadirCount / input.totalGenerus) * 100).toFixed(2).replace(".", ",")
      : "0,00";

  return [
    "LAPORAN PRESENSI PPG MAGTIM",
    "",
    `Kegiatan: ${input.namaKegiatan}`,
    `Kelompok: ${input.kelompokName}`,
    `Desa: ${input.desaName}`,
    `Tanggal: ${input.tanggalDisplay}`,
    `Total Generus: ${input.totalGenerus}`,
    `Hadir: ${input.hadirCount}`,
    `Tidak Hadir: ${input.tidakHadirCount}`,
    "",
    `Persentase Kehadiran: ${pct}%`,
    "",
    `Status: ${input.statusText || "Presensi Selesai."}`,
  ].join("\n");
}

export interface WhatsAppDispatchResult {
  queued: boolean;
  providerStatus: WhatsAppProviderStatus;
  providerMessageId?: string;
  note: string;
}

/**
 * Abstraksi pengiriman laporan WhatsApp resmi.
 * Saat kredensial WhatsApp Business Platform API belum dikonfigurasi,
 * fungsi ini tidak berpura-pura mengirim pesan dan mengembalikan status jujur.
 */
export async function dispatchWhatsAppSummaryStub(
  _payload: WhatsAppQueuePayload,
): Promise<WhatsAppDispatchResult> {
  return {
    queued: false,
    providerStatus: "NOT_CONFIGURED",
    note: "WhatsApp Business Platform API belum dikonfigurasi (mode simulasi / siap integrasi).",
  };
}

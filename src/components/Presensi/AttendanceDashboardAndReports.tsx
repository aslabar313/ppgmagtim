import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Download, FileSpreadsheet, History, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  filterDashboardTransactions,
  formatDateDDMMYYYY,
  getEnrichedParticipantsPool,
  getPresensiStore,
  listActivityTypes,
} from "@/lib/presensi/presensiService";
import {
  downloadAttendanceExcel,
  downloadAttendancePdf,
  type AttendanceReportScopeMode,
} from "@/lib/presensi/reportExporter";
import {
  canActorAccessDesa,
  canActorAccessKelompok,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import {
  ATTENDANCE_STATUS_LABELS,
  type AttendanceEvent,
  type AttendanceMethod,
  type AttendanceStatus,
  type PresensiDashboardFilter,
  type ReportPeriodType,
} from "@/lib/presensi/types";

interface AttendanceDashboardAndReportsProps {
  actor: PresensiActor;
  events: AttendanceEvent[];
  selectedEventId: string;
}

function getPeriodDates(periodType: ReportPeriodType): { start: string; end: string } {
  const today = getJakartaTodayIso();
  const [y, m, d] = today.split("-").map(Number);
  const jakartaUtcMidnight = Date.UTC(y, m - 1, d);
  if (periodType === "HARIAN") return { start: today, end: today };
  if (periodType === "MINGGUAN") {
    const start = new Date(jakartaUtcMidnight - 6 * 86400000).toISOString().slice(0, 10);
    return { start, end: today };
  }
  if (periodType === "BULANAN") {
    return { start: `${today.slice(0, 7)}-01`, end: today };
  }
  if (periodType === "TAHUNAN") {
    return { start: `${today.slice(0, 4)}-01-01`, end: today };
  }
  return { start: `${today.slice(0, 7)}-01`, end: today };
}

export function AttendanceDashboardAndReports({
  actor,
  events,
  selectedEventId,
}: AttendanceDashboardAndReportsProps) {
  const store = getPresensiStore();
  const jamaahStore = getJamaahStore();
  const activityTypes = listActivityTypes({ includeInactive: true, includeDeleted: true });

  const [periodType, setPeriodType] = useState<ReportPeriodType>("BULANAN");
  const initialRange = getPeriodDates("BULANAN");
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [filterEventId, setFilterEventId] = useState(selectedEventId || "");
  const [filterActivityTypeId, setFilterActivityTypeId] = useState("");
  const [filterDesa, setFilterDesa] = useState("ALL");
  const [filterKelompok, setFilterKelompok] = useState("ALL");
  const [filterStatus, setFilterStatus] = useState<AttendanceStatus | "ALL">("ALL");
  const [filterMethod, setFilterMethod] = useState<AttendanceMethod | "ALL">("ALL");
  const [filterPetugas, setFilterPetugas] = useState("ALL");
  const [filterParticipantId, setFilterParticipantId] = useState("");
  const [reportScopeMode, setReportScopeMode] = useState<AttendanceReportScopeMode>("PER_KEGIATAN");

  const filter: PresensiDashboardFilter = {
    periodType,
    startDate,
    endDate,
    eventId: filterEventId || undefined,
    activityTypeId: filterActivityTypeId || undefined,
    desaName: filterDesa,
    kelompokName: filterKelompok,
    status: filterStatus,
    method: filterMethod,
    petugas: filterPetugas,
    participantId: filterParticipantId || undefined,
  };

  const { transactions, summary } = useMemo(
    () => filterDashboardTransactions(actor, filter),
    [
      actor,
      periodType,
      startDate,
      endDate,
      filterEventId,
      filterActivityTypeId,
      filterDesa,
      filterKelompok,
      filterStatus,
      filterMethod,
      filterPetugas,
      filterParticipantId,
    ],
  );

  const scopedDesas = jamaahStore.desas.filter((d) => canActorAccessDesa(actor, d.nama));
  const scopedKelompoks = jamaahStore.kelompoks.filter((k) =>
    canActorAccessKelompok(actor, k.namaKelompok),
  );
  const scopedParticipants = getEnrichedParticipantsPool().filter((j) =>
    canActorAccessKelompok(actor, j.namaKelompok),
  );
  const eventMap = new Map(events.map((e) => [e.id, e]));
  const distinctPetugas = Array.from(
    new Set(store.transactions.map((t) => t.petugasUserId).filter(Boolean) as string[]),
  ).sort();

  const handleExportExcel = () => {
    const res = downloadAttendanceExcel(actor, filter, reportScopeMode);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengekspor Excel.");
      return;
    }
    toast.success(`File ${res.filename} berhasil diunduh (${res.rowCount} baris).`);
  };

  const handleExportPdf = () => {
    const res = downloadAttendancePdf(actor, filter, reportScopeMode);
    if (!res.ok) {
      toast.error(res.error || "Gagal membuat laporan PDF.");
      return;
    }
    toast.success(`Laporan PDF ${res.filename} berhasil diunduh.`);
  };

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <Card className="rounded-2xl border-slate-200 bg-slate-50/70">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-black text-slate-800">
              Dashboard Monitoring & Ekspor Laporan ({actor.rawRole} — {actor.scopeLabel})
            </CardTitle>
            <div className="flex flex-wrap gap-2">
              <select
                value={reportScopeMode}
                onChange={(e) => setReportScopeMode(e.target.value as AttendanceReportScopeMode)}
                className="h-8 rounded-lg border border-slate-200 px-2 text-[11px] bg-white font-semibold"
              >
                <option value="PER_KEGIATAN">Laporan Per Kegiatan</option>
                <option value="PER_DESA">Laporan Per Desa</option>
                <option value="PER_KELOMPOK">Laporan Per Kelompok</option>
                <option value="PER_INDIVIDU">Laporan Per Individu</option>
              </select>
              {actor.permissions.canExportReports && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleExportExcel}
                    className="h-8 text-[11px] rounded-lg gap-1 bg-white font-bold"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                    Unduh Excel (.xlsx)
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleExportPdf}
                    className="h-8 text-[11px] rounded-lg gap-1 bg-slate-900 text-white font-bold"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-400" />
                    Unduh PDF
                  </Button>
                </>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2 text-xs">
          <select
            value={periodType}
            onChange={(e) => {
              const p = e.target.value as ReportPeriodType;
              setPeriodType(p);
              if (p !== "KUSTOM") {
                const r = getPeriodDates(p);
                setStartDate(r.start);
                setEndDate(r.end);
              }
            }}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="HARIAN">Harian</option>
            <option value="MINGGUAN">Mingguan</option>
            <option value="BULANAN">Bulanan</option>
            <option value="TAHUNAN">Tahunan</option>
            <option value="KUSTOM">Kustom</option>
          </select>
          <Input
            type="date"
            className="h-8 text-xs bg-white"
            value={startDate}
            onChange={(e) => {
              setPeriodType("KUSTOM");
              setStartDate(e.target.value);
            }}
          />
          <Input
            type="date"
            className="h-8 text-xs bg-white"
            value={endDate}
            onChange={(e) => {
              setPeriodType("KUSTOM");
              setEndDate(e.target.value);
            }}
          />
          <select
            value={filterEventId}
            onChange={(e) => setFilterEventId(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="">Semua Kegiatan</option>
            {events.map((evt) => (
              <option key={evt.id} value={evt.id}>
                {evt.namaKegiatan} ({evt.tanggal})
              </option>
            ))}
          </select>
          <select
            value={filterActivityTypeId}
            onChange={(e) => setFilterActivityTypeId(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="">Semua Jenis Kegiatan</option>
            {activityTypes.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nama}
              </option>
            ))}
          </select>
          <select
            value={filterDesa}
            onChange={(e) => setFilterDesa(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="ALL">Semua Desa (Sesuai Hak)</option>
            {scopedDesas.map((d) => (
              <option key={d.id} value={d.nama}>
                {d.nama}
              </option>
            ))}
          </select>
          <select
            value={filterKelompok}
            onChange={(e) => setFilterKelompok(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="ALL">Semua Kelompok</option>
            {scopedKelompoks.map((k) => (
              <option key={k.id} value={k.namaKelompok}>
                {k.namaKelompok}
              </option>
            ))}
          </select>
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value as AttendanceStatus | "ALL")}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="ALL">Semua Status</option>
            <option value="HADIR">Hadir</option>
            <option value="TERLAMBAT">Terlambat</option>
            <option value="IZIN">Izin</option>
            <option value="SAKIT">Sakit</option>
            <option value="ALPA">Alpa</option>
          </select>
          <select
            value={filterPetugas}
            onChange={(e) => setFilterPetugas(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="ALL">Semua Petugas</option>
            {distinctPetugas.map((ptg) => (
              <option key={ptg} value={ptg}>
                {ptg}
              </option>
            ))}
          </select>
          <select
            value={filterMethod}
            onChange={(e) => setFilterMethod(e.target.value as AttendanceMethod | "ALL")}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="ALL">Semua Metode</option>
            <option value="MANUAL">MANUAL</option>
            <option value="RFID">RFID</option>
            <option value="FACE_RECOGNITION">FACE_RECOGNITION</option>
          </select>
          <select
            value={filterParticipantId}
            onChange={(e) => setFilterParticipantId(e.target.value)}
            className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
          >
            <option value="">Semua Individu</option>
            {scopedParticipants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.namaLengkap}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      {/* Identitas Kegiatan Terpilih & Jadwal (WIB) */}
      {(() => {
        const selectedEvt = filterEventId ? eventMap.get(filterEventId) : events[0];
        if (!selectedEvt) return null;
        return (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-black text-slate-900">
                {selectedEvt.catalogSnapshotNama || selectedEvt.namaKegiatan}
              </div>
              <div className="text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                <span>Tingkat: {selectedEvt.cakupan}</span>
                {selectedEvt.desaName && <span>Desa: {selectedEvt.desaName}</span>}
                {selectedEvt.kelompokName && <span>Kelompok: {selectedEvt.kelompokName}</span>}
                <span>
                  Tanggal: {formatDateDDMMYYYY(selectedEvt.tanggal)}
                  {selectedEvt.isOvernight && selectedEvt.tanggalSelesai
                    ? ` s/d ${formatDateDDMMYYYY(selectedEvt.tanggalSelesai)}`
                    : ""}
                </span>
                <span className="font-mono">
                  Jam: {selectedEvt.waktuMulai} - {selectedEvt.waktuSelesai} WIB
                </span>
              </div>
            </div>
            <div className="text-[11px] font-bold text-slate-700">
              Terdaftar: {summary.totalTarget} • Hadir: {summary.hadir + summary.terlambat} • Tidak Hadir:{" "}
              {summary.izin + summary.sakit + summary.alpa + summary.belumPresensi} ({summary.persentaseKehadiran}%)
            </div>
          </div>
        );
      })()}

      {/* KPI Rekapitulasi */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
        <div className="bg-slate-900 text-white rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-300 font-bold">Sasaran</div>
          <div className="text-xl font-black">{summary.totalTarget}</div>
        </div>
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-emerald-700 font-bold">Hadir</div>
          <div className="text-xl font-black text-emerald-800">{summary.hadir}</div>
        </div>
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-amber-700 font-bold">Terlambat</div>
          <div className="text-xl font-black text-amber-800">{summary.terlambat}</div>
        </div>
        <div className="bg-sky-50 border border-sky-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-sky-700 font-bold">Izin</div>
          <div className="text-xl font-black text-sky-800">{summary.izin}</div>
        </div>
        <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-indigo-700 font-bold">Sakit</div>
          <div className="text-xl font-black text-indigo-800">{summary.sakit}</div>
        </div>
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-rose-700 font-bold">Alpa</div>
          <div className="text-xl font-black text-rose-800">{summary.alpa}</div>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-600 font-bold">Belum</div>
          <div className="text-xl font-black text-slate-700">{summary.belumPresensi}</div>
        </div>
        <div className="bg-emerald-600 text-white rounded-xl p-3">
          <div className="text-[10px] uppercase text-emerald-100 font-bold">% Hadir</div>
          <div className="text-xl font-black">{summary.persentaseKehadiran}%</div>
        </div>
      </div>

      {/* Breakdown Metode */}
      <div className="flex flex-wrap gap-2 text-[11px] bg-white border border-slate-200 rounded-xl p-3">
        <span className="font-bold text-slate-600 mr-2">Distribusi Metode Presensi:</span>
        <Badge variant="outline" className="font-mono">
          MANUAL: {summary.byMethod.MANUAL}
        </Badge>
        <Badge variant="outline" className="font-mono">
          RFID: {summary.byMethod.RFID}
        </Badge>
        <Badge variant="outline" className="font-mono">
          FACE_RECOGNITION: {summary.byMethod.FACE_RECOGNITION}
        </Badge>
      </div>

      {/* Tabel Riwayat Transaksi */}
      <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px] font-bold">
              <tr>
                <th className="px-4 py-3">Tanggal</th>
                <th className="px-4 py-3">Kegiatan</th>
                <th className="px-4 py-3">Peserta</th>
                <th className="px-4 py-3">Wilayah</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Metode & Waktu</th>
                <th className="px-4 py-3">Petugas / Catatan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    Tidak ada catatan presensi pada filter yang dipilih.
                  </td>
                </tr>
              ) : (
                transactions.slice(0, 100).map((tx) => {
                  const evt = eventMap.get(tx.eventId);
                  return (
                  <tr key={tx.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-slate-500">
                      {formatDateDDMMYYYY(tx.tanggal)}
                      {evt ? (
                        <div className="text-[10px] text-slate-400">
                          {evt.waktuMulai}-{evt.waktuSelesai} WIB
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-800">
                      <div>{evt?.catalogSnapshotNama || evt?.namaKegiatan || tx.eventId}</div>
                      {evt && (
                        <div className="text-[10px] font-normal text-slate-500">
                          Tingkat: {evt.cakupan}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-bold text-slate-800">{tx.participantName}</div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {tx.participantNis}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {tx.namaKelompokAtTime}
                      {tx.namaDesaAtTime ? ` (${tx.namaDesaAtTime})` : ""}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant="outline" className="text-[10px] font-bold">
                        {ATTENDANCE_STATUS_LABELS[tx.statusKehadiran]}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[10px]">
                      {tx.attendanceMethod} {tx.waktuTap ? `@ ${tx.waktuTap}` : ""}
                    </td>
                    <td className="px-4 py-2.5 text-[11px] text-slate-600">
                      {tx.petugasUserId || "-"} — {tx.keterangan}
                      {tx.correctionNote && (
                        <span className="block text-[10px] text-amber-700 font-semibold">
                          Koreksi ({tx.correctedBy}): {tx.correctionNote}
                        </span>
                      )}
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Riwayat Koreksi & Audit Trail */}
      {actor.permissions.canViewAuditTrail && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="rounded-2xl border-slate-200">
            <CardHeader className="pb-2">
              <CardTitle className="text-xs font-black flex items-center gap-1.5">
                <History className="h-3.5 w-3.5 text-amber-600" />
                Riwayat Koreksi Data (Immutable — {store.corrections.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 max-h-48 overflow-y-auto text-[11px]">
              {store.corrections.length === 0 ? (
                <div className="text-slate-400">Belum ada koreksi data.</div>
              ) : (
                store.corrections.slice(0, 15).map((c) => (
                  <div key={c.id} className="border-b border-slate-100 pb-1">
                    <strong>{c.participantName}</strong>: {c.oldStatus} →{" "}
                    <strong>{c.newStatus}</strong> • Alasan: {c.reason}{" "}
                    <span className="text-slate-400">
                      ({c.changedBy} @ {c.changedAt.slice(0, 16)})
                    </span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card className="rounded-2xl border-slate-200">
            <CardHeader className="pb-2">
              <CardTitle className="text-xs font-black flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                Audit Trail Sistem Presensi ({store.auditLogs.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 max-h-48 overflow-y-auto text-[11px]">
              {store.auditLogs.length === 0 ? (
                <div className="text-slate-400">Belum ada log audit.</div>
              ) : (
                store.auditLogs.slice(0, 15).map((a) => (
                  <div key={a.id} className="border-b border-slate-100 pb-1">
                    <Badge variant="outline" className="text-[9px] font-mono mr-1">
                      {a.action}
                    </Badge>
                    <span>{a.summary}</span>{" "}
                    <span className="text-slate-400">
                      ({a.actorUsername} / {a.actorRole})
                    </span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

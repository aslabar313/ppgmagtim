import React, { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Check, Clock, Edit3, Search, ShieldAlert, UserCheck, X } from "lucide-react";
import { toast } from "sonner";
import {
  syncAttendanceCorrectionToServer,
  syncAttendanceTransactionToServer,
} from "@/lib/presensi/presensiClient";
import {
  correctAttendanceRecord,
  getPresensiStore,
  recordUnifiedAttendance,
  resolveEventTargetParticipants,
  rollbackLocalTransaction,
} from "@/lib/presensi/presensiService";
import { canActorOperateEventAttendance, type PresensiActor } from "@/lib/presensi/rbac";
import {
  ATTENDANCE_STATUS_LABELS,
  type AttendanceEvent,
  type AttendanceStatus,
  type AttendanceTransaction,
} from "@/lib/presensi/types";

interface ManualAttendanceViewProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  transactions: AttendanceTransaction[];
  isOffline: boolean;
  onRefresh: () => void;
}

export function ManualAttendanceView({
  actor,
  event,
  transactions,
  isOffline,
  onRefresh,
}: ManualAttendanceViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<AttendanceStatus | "ALL">("ALL");
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [corrTargetId, setCorrTargetId] = useState("");
  const [corrTargetName, setCorrTargetName] = useState("");
  const [corrStatus, setCorrStatus] = useState<AttendanceStatus>("HADIR");
  const [corrKeterangan, setCorrKeterangan] = useState("");
  const [corrReason, setCorrReason] = useState("");

  const txMap = useMemo(() => {
    const map = new Map<string, AttendanceTransaction>();
    if (!event) return map;
    transactions.filter((t) => t.eventId === event.id).forEach((t) => map.set(t.participantId, t));
    return map;
  }, [event, transactions]);

  const participants = useMemo(() => {
    if (!event) return [];
    const list = resolveEventTargetParticipants(event);
    const q = searchQuery.trim().toLowerCase();
    return list.filter((p) => {
      const tx = txMap.get(p.id);
      const currentStatus: AttendanceStatus =
        tx?.statusKehadiran || (event.status === "COMPLETED" ? "ALPA" : "BELUM_ADA_KETERANGAN");
      if (statusFilter !== "ALL" && currentStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        p.namaLengkap.toLowerCase().includes(q) ||
        p.nisInternal.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.namaKelompok.toLowerCase().includes(q)
      );
    });
  }, [event, searchQuery, statusFilter, txMap]);

  if (!event) {
    return (
      <div className="p-8 text-center border border-dashed rounded-2xl text-slate-500 text-xs">
        Pilih atau buat kegiatan terlebih dahulu untuk melakukan pencatatan presensi manual.
      </div>
    );
  }

  const canOperate = canActorOperateEventAttendance(actor, event);

  const handleMark = async (
    participantId: string,
    status: AttendanceStatus,
    keterangan?: string,
  ) => {
    const res = recordUnifiedAttendance(actor, {
      eventId: event.id,
      participantId,
      method: "MANUAL",
      status,
      keterangan,
      isOffline,
    });
    if (!res.ok || !res.transaction) {
      toast.error(res.error || "Gagal mencatat presensi.");
      return;
    }
    const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
    if (syncRes.offline) {
      toast.info(
        `${res.transaction.participantName} dicatat ke antrean offline (${ATTENDANCE_STATUS_LABELS[res.transaction.statusKehadiran]}).`,
      );
      onRefresh();
      return;
    }
    if (!syncRes.ok) {
      rollbackLocalTransaction(res.transaction.idempotencyKey);
      toast.error(syncRes.error || "Gagal menyimpan presensi ke server Supabase.");
      onRefresh();
      return;
    }
    toast.success(
      `${res.transaction.participantName} tersimpan di database (${ATTENDANCE_STATUS_LABELS[res.transaction.statusKehadiran]}).`,
    );
    onRefresh();
  };

  const openCorrection = (
    participantId: string,
    participantName: string,
    currentStatus: AttendanceStatus,
  ) => {
    setCorrTargetId(participantId);
    setCorrTargetName(participantName);
    setCorrStatus(currentStatus === "BELUM_ADA_KETERANGAN" ? "HADIR" : currentStatus);
    setCorrKeterangan("");
    setCorrReason("");
    setCorrectionOpen(true);
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = correctAttendanceRecord(actor, {
      eventId: event.id,
      participantId: corrTargetId,
      newStatus: corrStatus,
      newKeterangan: corrKeterangan,
      reason: corrReason,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal melakukan koreksi.");
      return;
    }
    toast.success(`Koreksi presensi ${corrTargetName} tersimpan dengan audit trail.`);
    setCorrectionOpen(false);
    onRefresh();
    if (res.correction) {
      const updatedTx = getPresensiStore().transactions.find(
        (t) => t.id === res.correction?.attendanceId,
      );
      await syncAttendanceCorrectionToServer(actor, res.correction, updatedTx);
      onRefresh();
    }
  };

  return (
    <div className="space-y-4">
      {!canOperate && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex items-center gap-2 font-semibold">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          Mode lihat saja: peran Anda tidak ditugaskan sebagai petugas presensi pada kegiatan ini.
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 justify-between">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <Input
            className="pl-9 rounded-xl text-xs"
            placeholder="Cari nama peserta, NIS, ID peserta, atau kelompok..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as AttendanceStatus | "ALL")}
          className="h-9 rounded-xl border border-slate-200 px-3 text-xs bg-white font-semibold"
        >
          <option value="ALL">Semua Status ({resolveEventTargetParticipants(event).length})</option>
          <option value="HADIR">Hadir</option>
          <option value="TERLAMBAT">Terlambat</option>
          <option value="IZIN">Izin</option>
          <option value="SAKIT">Sakit</option>
          <option value="ALPA">Alpa</option>
          <option value="BELUM_ADA_KETERANGAN">Belum Ada Keterangan</option>
        </select>
      </div>

      <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px] font-bold">
              <tr>
                <th className="px-4 py-3">Peserta (Database Generus)</th>
                <th className="px-4 py-3">Kelompok / Kategori</th>
                <th className="px-4 py-3">Status & Metode</th>
                <th className="px-4 py-3 text-right">Aksi Petugas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {participants.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-slate-400 font-semibold">
                    Tidak ada peserta sasaran yang cocok dengan pencarian/filter.
                  </td>
                </tr>
              ) : (
                participants.map((p) => {
                  const tx = txMap.get(p.id);
                  const currentStatus: AttendanceStatus =
                    tx?.statusKehadiran ||
                    (event.status === "COMPLETED" ? "ALPA" : "BELUM_ADA_KETERANGAN");

                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-800">{p.namaLengkap}</div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {p.nisInternal} • ID: {p.id}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-700">{p.namaKelompok}</div>
                        <div className="text-[10px] text-slate-400">{p.kategoriUsia}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            className={`text-[10px] font-bold ${
                              currentStatus === "HADIR"
                                ? "bg-emerald-100 text-emerald-800"
                                : currentStatus === "TERLAMBAT"
                                  ? "bg-amber-100 text-amber-800"
                                  : currentStatus === "IZIN"
                                    ? "bg-sky-100 text-sky-800"
                                    : currentStatus === "SAKIT"
                                      ? "bg-indigo-100 text-indigo-800"
                                      : currentStatus === "ALPA"
                                        ? "bg-rose-100 text-rose-800"
                                        : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {ATTENDANCE_STATUS_LABELS[currentStatus]}
                          </Badge>
                          {tx && (
                            <Badge variant="outline" className="text-[9px] font-mono">
                              {tx.attendanceMethod}
                              {tx.waktuTap ? ` @ ${tx.waktuTap}` : ""}
                            </Badge>
                          )}
                          {tx?.syncStatus === "PENDING_SYNC" && (
                            <Badge
                              variant="outline"
                              className="text-[9px] text-amber-600 border-amber-300"
                            >
                              Antrean Sync
                            </Badge>
                          )}
                        </div>
                        {tx?.keterangan && (
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {tx.keterangan}
                            {tx.correctionNote && ` (Koreksi: ${tx.correctionNote})`}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-1">
                          {!tx && canOperate && event.status !== "COMPLETED" && (
                            <>
                              <Button
                                size="sm"
                                className="h-7 px-2 text-[10px] bg-emerald-600 hover:bg-emerald-700 text-white"
                                onClick={() => handleMark(p.id, "HADIR")}
                              >
                                <Check className="h-3 w-3 mr-0.5" /> Hadir
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[10px] border-amber-300 text-amber-700"
                                onClick={() =>
                                  handleMark(p.id, "TERLAMBAT", "Terlambat (Input Manual)")
                                }
                              >
                                <Clock className="h-3 w-3 mr-0.5" /> Telat
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[10px] border-sky-300 text-sky-700"
                                onClick={() => handleMark(p.id, "IZIN", "Izin")}
                              >
                                Izin
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[10px] border-indigo-300 text-indigo-700"
                                onClick={() => handleMark(p.id, "SAKIT", "Sakit")}
                              >
                                Sakit
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[10px] border-rose-300 text-rose-700"
                                onClick={() => handleMark(p.id, "ALPA", "Tanpa Keterangan")}
                              >
                                <X className="h-3 w-3 mr-0.5" /> Alpa
                              </Button>
                            </>
                          )}
                          {(tx || event.status === "COMPLETED") &&
                            (actor.permissions.canApplyDirectCorrection ||
                              (actor.roleLevel === "ADMIN_KELOMPOK" && canOperate)) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-[10px] gap-1"
                                onClick={() => openCorrection(p.id, p.namaLengkap, currentStatus)}
                              >
                                <Edit3 className="h-3 w-3" /> Koreksi
                              </Button>
                            )}
                          {!tx && !canOperate && (
                            <span className="text-[10px] text-slate-400 flex items-center gap-1">
                              <UserCheck className="h-3 w-3" /> Terkunci
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Koreksi Presensi Modal (Wajib Alasan) */}
      <Dialog open={correctionOpen} onOpenChange={setCorrectionOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Koreksi Status Kehadiran</DialogTitle>
            <DialogDescription>
              Perubahan data presensi untuk <strong>{corrTargetName}</strong> akan dicatat permanen
              ke riwayat koreksi & audit trail.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmitCorrection} className="space-y-3 text-xs">
            <div>
              <label className="font-bold text-slate-600 block mb-1">Status Baru</label>
              <select
                value={corrStatus}
                onChange={(e) => setCorrStatus(e.target.value as AttendanceStatus)}
                className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
              >
                <option value="HADIR">Hadir</option>
                <option value="TERLAMBAT">Terlambat</option>
                <option value="IZIN">Izin</option>
                <option value="SAKIT">Sakit</option>
                <option value="ALPA">Alpa</option>
              </select>
            </div>
            <div>
              <label className="font-bold text-slate-600 block mb-1">
                Keterangan Tambahan (Opsional)
              </label>
              <Input
                value={corrKeterangan}
                onChange={(e) => setCorrKeterangan(e.target.value)}
                placeholder="Contoh: Surat izin wali diterima"
              />
            </div>
            <div>
              <label className="font-bold text-slate-600 block mb-1">Alasan Koreksi (Wajib)</label>
              <Input
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="Jelaskan alasan koreksi (minimal 3 karakter)..."
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCorrectionOpen(false)}>
                Batal
              </Button>
              <Button type="submit" className="bg-slate-900 text-white">
                Simpan Koreksi
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

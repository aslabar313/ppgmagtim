import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Activity,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  Filter,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  computeEventSummary,
  listApprovalRequests,
  reviewApprovalRequest,
} from "@/lib/presensi/presensiService";
import { syncPresensiStateToServer } from "@/lib/presensi/presensiClient";
import type { PresensiActor } from "@/lib/presensi/rbac";
import {
  EVENT_STATUS_LABELS,
  normalizeEventStatus,
  type ActivityApprovalRequest,
  type AttendanceEvent,
  type EventScope,
} from "@/lib/presensi/types";

interface SuperadminMonitoringDashboardProps {
  actor: PresensiActor;
  events: AttendanceEvent[];
  onSelectEvent: (eventId: string) => void;
  onRefresh: () => void;
}

export function SuperadminMonitoringDashboard({
  actor,
  events,
  onSelectEvent,
  onRefresh,
}: SuperadminMonitoringDashboardProps) {
  const jamaahStore = getJamaahStore();
  const [scopeFilter, setScopeFilter] = useState<EventScope | "ALL">("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "READY" | "COMPLETED" | "CANCELLED" | "DRAFT">("ALL");
  const [desaFilter, setDesaFilter] = useState("ALL");
  const [kelompokFilter, setKelompokFilter] = useState("ALL");
  const [approvalFilter, setApprovalFilter] = useState<"ALL" | "PENDING" | "APPROVED" | "REJECTED">("ALL");

  const [detailReq, setDetailReq] = useState<ActivityApprovalRequest | null>(null);
  const [catatanInput, setCatatanInput] = useState("");

  const approvalRequests = useMemo(
    () => listApprovalRequests(actor, approvalFilter),
    [actor, approvalFilter, events],
  );
  const pendingCount = useMemo(
    () => listApprovalRequests(actor, "PENDING").length,
    [actor, events],
  );

  const filteredEvents = useMemo(() => {
    return events
      .filter((evt) => {
        const norm = normalizeEventStatus(evt.status);
        if (scopeFilter !== "ALL" && evt.cakupan !== scopeFilter) return false;
        if (statusFilter !== "ALL" && norm !== statusFilter) return false;
        if (desaFilter !== "ALL" && evt.desaName !== desaFilter) return false;
        if (kelompokFilter !== "ALL" && evt.kelompokName !== kelompokFilter) return false;
        return true;
      })
      .sort((a, b) => (b.updatedAt || b.tanggal).localeCompare(a.updatedAt || a.tanggal));
  }, [events, scopeFilter, statusFilter, desaFilter, kelompokFilter]);

  const stats = useMemo(() => {
    let active = 0;
    let ready = 0;
    let completed = 0;
    let cancelled = 0;
    let totalTarget = 0;
    let totalPresent = 0;

    events.forEach((evt) => {
      const norm = normalizeEventStatus(evt.status);
      if (norm === "ACTIVE") active++;
      else if (norm === "READY") ready++;
      else if (norm === "COMPLETED") completed++;
      else if (norm === "CANCELLED") cancelled++;

      const sum = computeEventSummary(evt);
      totalTarget += sum.totalTarget;
      totalPresent += sum.hadir + sum.terlambat;
    });

    const avgRate = totalTarget > 0 ? Math.round((totalPresent / totalTarget) * 100) : 0;
    return { total: events.length, active, ready, completed, cancelled, avgRate };
  }, [events]);

  const handleDecision = async (req: ActivityApprovalRequest, decision: "APPROVED" | "REJECTED") => {
    const note = catatanInput.trim() || (decision === "APPROVED" ? "Disetujui oleh Superadmin" : "");
    const res = reviewApprovalRequest(actor, req.id, decision, note);
    if (!res.ok) {
      toast.error(res.error || "Gagal memproses permohonan.");
      return;
    }
    try {
      await fetch("/api/presensi-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "REVIEW_APPROVAL",
          requestId: req.id,
          decision,
          catatanAdmin: note,
        }),
      });
    } catch {
      void syncPresensiStateToServer(actor);
    }
    toast.success(
      decision === "APPROVED"
        ? `Permohonan '${req.namaKegiatan}' disetujui.`
        : `Permohonan '${req.namaKegiatan}' ditolak.`,
    );
    setDetailReq(null);
    setCatatanInput("");
    onRefresh();
  };

  return (
    <div className="space-y-5">
      {/* KPI Monitoring Ringkas */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card className="rounded-xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500">Total Kegiatan</div>
          <div className="text-2xl font-black text-slate-900">{stats.total}</div>
        </Card>
        <Card className="rounded-xl border-emerald-200 bg-emerald-50/40 p-3">
          <div className="text-[11px] font-bold text-emerald-700">Sedang Aktif</div>
          <div className="text-2xl font-black text-emerald-800">{stats.active}</div>
        </Card>
        <Card className="rounded-xl border-sky-200 bg-sky-50/40 p-3">
          <div className="text-[11px] font-bold text-sky-700">Siap (READY)</div>
          <div className="text-2xl font-black text-sky-800">{stats.ready}</div>
        </Card>
        <Card className="rounded-xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500">Selesai</div>
          <div className="text-2xl font-black text-slate-800">{stats.completed}</div>
        </Card>
        <Card className="rounded-xl border-rose-200 bg-rose-50/40 p-3">
          <div className="text-[11px] font-bold text-rose-700">Dibatalkan</div>
          <div className="text-2xl font-black text-rose-800">{stats.cancelled}</div>
        </Card>
        <Card className="rounded-xl border-indigo-200 bg-indigo-50/40 p-3">
          <div className="text-[11px] font-bold text-indigo-700">Permohonan Pending</div>
          <div className="text-2xl font-black text-indigo-900">{pendingCount}</div>
        </Card>
      </div>

      {/* Monitoring Kegiatan Semua Wilayah */}
      <Card className="rounded-2xl border-slate-200">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-600" />
              Dashboard Monitoring Kegiatan &amp; Statistik Presensi ({stats.avgRate}% rata-rata hadir)
            </CardTitle>
            <div className="flex flex-wrap gap-2 text-xs">
              <div className="flex items-center gap-1 text-slate-500 font-bold">
                <Filter className="h-3.5 w-3.5" /> Filter:
              </div>
              <select
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value as EventScope | "ALL")}
                className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
              >
                <option value="ALL">Semua Tingkat</option>
                <option value="KELOMPOK">Kelompok</option>
                <option value="DESA">Desa</option>
                <option value="DAERAH">Daerah</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
                className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
              >
                <option value="ALL">Semua Status</option>
                <option value="ACTIVE">Aktif</option>
                <option value="READY">Siap</option>
                <option value="DRAFT">Draft</option>
                <option value="COMPLETED">Selesai</option>
                <option value="CANCELLED">Dibatalkan</option>
              </select>
              <select
                value={desaFilter}
                onChange={(e) => setDesaFilter(e.target.value)}
                className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
              >
                <option value="ALL">Semua Desa</option>
                {jamaahStore.desas.map((d) => (
                  <option key={d.id} value={d.nama}>
                    {d.nama}
                  </option>
                ))}
              </select>
              <select
                value={kelompokFilter}
                onChange={(e) => setKelompokFilter(e.target.value)}
                className="h-8 rounded-lg border border-slate-200 px-2 bg-white"
              >
                <option value="ALL">Semua Kelompok</option>
                {jamaahStore.kelompoks.map((k) => (
                  <option key={k.id} value={k.namaKelompok}>
                    {k.namaKelompok}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Kegiatan</th>
                <th className="py-2 pr-3">Tingkat &amp; Wilayah</th>
                <th className="py-2 pr-3">Tanggal &amp; Jam</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Statistik Presensi</th>
                <th className="py-2 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    Tidak ada kegiatan yang sesuai filter.
                  </td>
                </tr>
              ) : (
                filteredEvents.slice(0, 30).map((evt) => {
                  const norm = normalizeEventStatus(evt.status);
                  const sum = computeEventSummary(evt);
                  return (
                    <tr key={evt.id} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="py-2.5 pr-3">
                        <div className="font-bold text-slate-800">{evt.namaKegiatan}</div>
                        <div className="text-[11px] text-slate-500">
                          Dibuat oleh: {evt.createdBy}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        <Badge variant="outline" className="text-[10px] mr-1">
                          {evt.cakupan}
                        </Badge>
                        <span className="font-semibold text-slate-700">
                          {evt.kelompokName || evt.desaName || "Daerah Magetan Timur"}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-slate-600">
                        {evt.tanggal} • {evt.waktuMulai}–{evt.waktuSelesai}
                      </td>
                      <td className="py-2.5 pr-3">
                        <Badge
                          className={`text-[10px] ${
                            norm === "ACTIVE"
                              ? "bg-emerald-100 text-emerald-800"
                              : norm === "READY"
                                ? "bg-sky-100 text-sky-800"
                                : norm === "COMPLETED"
                                  ? "bg-slate-200 text-slate-700"
                                  : norm === "CANCELLED"
                                    ? "bg-rose-100 text-rose-700"
                                    : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {EVENT_STATUS_LABELS[norm]}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-3 font-semibold text-slate-700">
                        {sum.hadir + sum.terlambat}/{sum.totalTarget} hadir ({sum.persentaseKehadiran}%)
                      </td>
                      <td className="py-2.5 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px]"
                          onClick={() => onSelectEvent(evt.id)}
                        >
                          Pilih Sesi
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* Menu Permohonan Kegiatan Khusus */}
      <Card className="rounded-2xl border-slate-200">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4 text-indigo-600" />
                Permohonan Kegiatan Khusus / Lintas Wilayah
              </CardTitle>
              <p className="text-xs text-slate-500 mt-0.5">
                Kegiatan rutin langsung aktif tanpa permohonan. Daftar di bawah hanya untuk kegiatan bertanda khusus.
              </p>
            </div>
            <select
              value={approvalFilter}
              onChange={(e) => setApprovalFilter(e.target.value as typeof approvalFilter)}
              className="h-8 rounded-lg border border-slate-200 px-2 text-xs bg-white"
            >
              <option value="ALL">Semua Status</option>
              <option value="PENDING">Menunggu ({pendingCount})</option>
              <option value="APPROVED">Disetujui</option>
              <option value="REJECTED">Ditolak</option>
            </select>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {approvalRequests.length === 0 ? (
            <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-4 text-center">
              Tidak ada permohonan kegiatan khusus pada filter ini.
            </div>
          ) : (
            approvalRequests.map((req) => (
              <div
                key={req.id}
                className="flex flex-col md:flex-row md:items-center justify-between gap-3 border border-slate-200 rounded-xl p-3 bg-white text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">
                      {req.tingkatOrganisasi}
                    </Badge>
                    <Badge
                      className={`text-[10px] ${
                        req.status === "APPROVED"
                          ? "bg-emerald-100 text-emerald-800"
                          : req.status === "REJECTED"
                            ? "bg-rose-100 text-rose-700"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {req.status === "PENDING" ? (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-2.5 w-2.5" /> PENDING
                        </span>
                      ) : (
                        req.status
                      )}
                    </Badge>
                    <strong className="text-slate-900">{req.namaKegiatan}</strong>
                  </div>
                  <div className="text-slate-600">
                    Wilayah: <strong>{req.kelompokName || req.desaName || "Daerah Magetan Timur"}</strong> • Tanggal:{" "}
                    <strong>{req.tanggalKegiatan}</strong> • Pengaju: <strong>{req.adminPengaju}</strong> ({req.rolePengaju})
                  </div>
                  <div className="text-slate-500">
                    Jenis Akses: <span className="font-mono">{req.jenisAkses}</span> — Alasan: {req.alasanPermohonan}
                  </div>
                  {req.catatanAdmin && (
                    <div className="text-indigo-700 font-semibold">
                      Catatan Superadmin: {req.catatanAdmin}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px] gap-1"
                    onClick={() => {
                      setDetailReq(req);
                      setCatatanInput(req.catatanAdmin || "");
                    }}
                  >
                    <Eye className="h-3 w-3" /> Lihat Detail
                  </Button>
                  {actor.roleLevel === "SUPERADMIN" && req.status === "PENDING" && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                        onClick={() => handleDecision(req, "APPROVED")}
                      >
                        <CheckCircle2 className="h-3 w-3" /> Setujui
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        className="h-7 text-[11px] gap-1"
                        onClick={() => {
                          setDetailReq(req);
                          setCatatanInput(req.catatanAdmin || "");
                        }}
                      >
                        <XCircle className="h-3 w-3" /> Tolak
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Detail & Catatan Modal */}
      <Dialog open={Boolean(detailReq)} onOpenChange={(open) => !open && setDetailReq(null)}>
        <DialogContent className="max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-indigo-600" />
              Detail Permohonan Kegiatan
            </DialogTitle>
            <DialogDescription>
              Tinjau informasi permohonan dan berikan catatan administratif.
            </DialogDescription>
          </DialogHeader>
          {detailReq && (
            <div className="space-y-3 text-xs">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1">
                <div>
                  <strong>Nama Kegiatan:</strong> {detailReq.namaKegiatan}
                </div>
                <div>
                  <strong>Tingkat &amp; Wilayah:</strong> {detailReq.tingkatOrganisasi} —{" "}
                  {detailReq.kelompokName || detailReq.desaName || "Daerah Magetan Timur"}
                </div>
                <div>
                  <strong>Tanggal Kegiatan:</strong> {detailReq.tanggalKegiatan}
                </div>
                <div>
                  <strong>Admin Pengaju:</strong> {detailReq.adminPengaju} ({detailReq.rolePengaju})
                </div>
                <div>
                  <strong>Jenis Akses:</strong> {detailReq.jenisAkses}
                </div>
                <div>
                  <strong>Alasan Permohonan:</strong> {detailReq.alasanPermohonan}
                </div>
                <div>
                  <strong>Status Saat Ini:</strong> {detailReq.status}
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  Catatan Superadmin (Wajib diisi jika menolak)
                </label>
                <Input
                  value={catatanInput}
                  onChange={(e) => setCatatanInput(e.target.value)}
                  placeholder="Tuliskan catatan atau arahan administratif..."
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setDetailReq(null)}>
                  Tutup
                </Button>
                {actor.roleLevel === "SUPERADMIN" && (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={() => handleDecision(detailReq, "REJECTED")}
                    >
                      Tolak dengan Catatan
                    </Button>
                    <Button
                      type="button"
                      className="bg-emerald-600 hover:bg-emerald-700 text-white"
                      onClick={() => handleDecision(detailReq, "APPROVED")}
                    >
                      Setujui &amp; Beri Catatan
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FilePlus2,
  Lock,
  Send,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import {
  computeEffectiveMtStatus,
  isMtApplicationWindowOpen,
} from "@/lib/kemubalighan/kemubalighanService";
import { kemubalighanClient } from "@/lib/kemubalighan/kemubalighanClient";
import type {
  KemubalighanActorContext,
  KemubalighanStore,
  MtApplicationRecord,
  MtApplicationStatus,
} from "@/lib/kemubalighan/types";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";

interface PermohonanMtTabProps {
  store: KemubalighanStore;
  actor: KemubalighanActorContext;
  applications: MtApplicationRecord[];
  onStoreUpdated: (next: KemubalighanStore) => void;
}

export function PermohonanMtTab({
  store,
  actor,
  applications,
  onStoreUpdated,
}: PermohonanMtTabProps) {
  const jamaahStore = getJamaahStore();
  const todayIso = getJakartaTodayIso();
  const [busy, setBusy] = useState(false);

  const desaMap = useMemo(
    () => new Map(jamaahStore.desas.map((d) => [d.id, d])),
    [jamaahStore.desas]
  );
  const klpMap = useMemo(
    () => new Map(jamaahStore.kelompoks.map((k) => [k.id, k])),
    [jamaahStore.kelompoks]
  );
  const profileMap = useMemo(
    () => new Map(store.profiles.map((p) => [p.id, p])),
    [store.profiles]
  );

  const allowedKelompoks = useMemo(() => {
    return jamaahStore.kelompoks.filter((k) => {
      if (actor.isSuperAdmin || actor.isAdminDaerah) return true;
      if (actor.isAdminDesa && actor.desaId) return k.desaId === actor.desaId;
      if ((actor.isAdminKelompok || actor.isMubaligh) && actor.kelompokId) {
        return k.id === actor.kelompokId;
      }
      return false;
    });
  }, [jamaahStore.kelompoks, actor]);

  // --- Submit Form ---
  const [showNewForm, setShowNewForm] = useState(false);
  const [reqKelompokId, setReqKelompokId] = useState(
    actor.kelompokId || allowedKelompoks[0]?.id || ""
  );
  const [jumlahKebutuhan, setJumlahKebutuhan] = useState(1);
  const [needsCriteriaText, setNeedsCriteriaText] = useState("Putra / Lulusan Pondok");
  const [alasanPermohonan, setAlasanPermohonan] = useState("");
  const [catatanTambahan, setCatatanTambahan] = useState("");
  const [bypassReason, setBypassReason] = useState("");

  // Inspect selected kelompok's MT window
  const selectedKelompokWindowInfo = useMemo(() => {
    const activeMts = store.mtAssignments.filter((a) => {
      if (a.kelompokId !== reqKelompokId) return false;
      const eff = computeEffectiveMtStatus(a, store, todayIso);
      return ["AKTIF", "MENDEKATI_PURNA", "MENUNGGU_PENGGANTI", "DALAM_PROSES_PURNA"].includes(eff);
    });
    const openOnes = activeMts.filter((a) => isMtApplicationWindowOpen(a, store, todayIso).open);
    return {
      activeMts,
      hasOpenWindow: openOnes.length > 0 || activeMts.length === 0,
      firstActiveMt: activeMts[0],
      firstWindow: activeMts[0] ? isMtApplicationWindowOpen(activeMts[0], store, todayIso) : null,
    };
  }, [reqKelompokId, store, todayIso]);

  // --- Daerah Decision & Need Fulfillment ---
  const [decisionNoteMap, setDecisionNoteMap] = useState<Record<string, string>>({});
  const [calonMap, setCalonMap] = useState<Record<string, string>>({});
  const [startDateMap, setStartDateMap] = useState<Record<string, string>>({});

  const handleSubmitApp = async (isDraft: boolean) => {
    if (!reqKelompokId) {
      toast.error("Pilih kelompok pengaju terlebih dahulu.");
      return;
    }
    if (alasanPermohonan.trim().length < 5) {
      toast.error("Alasan permohonan MT wajib diisi (minimal 5 karakter).");
      return;
    }
    const critLines = needsCriteriaText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const needsCrit = Array.from({ length: jumlahKebutuhan }, (_, i) =>
      critLines[i] || critLines[0] || `Kebutuhan MT #${i + 1}`
    );

    setBusy(true);
    const res = await kemubalighanClient.createMtApplication({
      kelompokId: reqKelompokId,
      referensiMtAssignmentId: selectedKelompokWindowInfo.firstActiveMt?.id || null,
      jumlahKebutuhan,
      alasanPermohonan: alasanPermohonan.trim(),
      kriteriaKebutuhan: needsCrit.join("; "),
      catatanTambahan: catatanTambahan.trim(),
      needsKriteria: needsCrit,
      status: isDraft ? "DRAFT" : "DIAJUKAN",
      bypassWindowByDaerahReason: bypassReason.trim() || undefined,
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Permohonan MT tidak dapat diajukan.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success(
      isDraft
        ? "Draft permohonan MT disimpan."
        : "Permohonan MT berhasil diajukan langsung ke Daerah Magtim (tanpa alur ke Pusat)."
    );
    setShowNewForm(false);
    setAlasanPermohonan("");
    setCatatanTambahan("");
    setBypassReason("");
  };

  const handleDecide = async (
    app: MtApplicationRecord,
    decision: "DALAM_PEMERIKSAAN" | "PERLU_REVISI" | "DISETUJUI" | "DITOLAK" | "DIBATALKAN"
  ) => {
    const note = (decisionNoteMap[app.id] || "").trim();
    if (note.length < 3) {
      toast.error("Isi catatan keputusan Admin Daerah minimal 3 karakter.");
      return;
    }
    setBusy(true);
    const res = await kemubalighanClient.decideMtApplication({
      applicationId: app.id,
      decision,
      note,
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal memperbarui status permohonan.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success(`Status permohonan diperbarui menjadi ${decision.replace(/_/g, " ")}.`);
  };

  const handleAssignCalon = async (appId: string, needId: string) => {
    const calonId = calonMap[needId];
    if (!calonId) {
      toast.error("Pilih Calon MT terlebih dahulu.");
      return;
    }
    setBusy(true);
    const res = await kemubalighanClient.assignCalonMt({
      applicationId: appId,
      needId,
      calonMubalighId: calonId,
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal menetapkan calon MT.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Calon MT ditetapkan untuk kebutuhan ini (belum aktif sebelum penempatan resmi).");
  };

  const handleActivatePlacement = async (appId: string, needId: string, defaultCalonId?: string | null) => {
    const mubId = calonMap[needId] || defaultCalonId || "";
    const startDate = startDateMap[needId] || todayIso;
    if (!mubId) {
      toast.error("Pilih mubaligh yang akan diaktifkan penempatannya.");
      return;
    }
    setBusy(true);
    if (!defaultCalonId || defaultCalonId !== mubId) {
      const assignRes = await kemubalighanClient.assignCalonMt({
        applicationId: appId,
        needId,
        calonMubalighId: mubId,
      });
      if (!assignRes.ok) {
        setBusy(false);
        toast.error(assignRes.error || "Gagal menetapkan calon MT.");
        return;
      }
    }
    const res = await kemubalighanClient.activateMtPlacement({
      applicationId: appId,
      needId,
      tanggalMulai: startDate,
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengaktifkan penempatan MT.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Penempatan MT resmi diaktifkan & estimasi purna 18 bulan dihitung otomatis!");
  };

  return (
    <div className="space-y-4">
      {/* Header Banner (Strict Kelompok <-> Daerah Magtim Rule) */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <h3 className="text-sm font-black text-slate-900">
            Manajemen Permohonan MT (Alur Langsung: Kelompok → Daerah Magtim → Penempatan)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Akses permohonan kelompok otomatis terbuka <strong>{store.config.requestWindowBeforeMonths} bulan sebelum estimasi purna</strong> MT aktif di kelompok terkait dan tetap terbuka hingga penempatan terpenuhi.
          </p>
        </div>
        {actor.canSubmitRequests && !actor.isReadOnly && (
          <Button
            size="sm"
            onClick={() => setShowNewForm((v) => !v)}
            className="rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 gap-1.5"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            Buat Permohonan MT Baru
          </Button>
        )}
      </div>

      {/* Create Application Form */}
      {showNewForm && (
        <Card className="rounded-2xl border-emerald-200 bg-emerald-50/30">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-emerald-950">
              Formulir Pengajuan Kebutuhan Mubaligh Tugasan (MT)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Kelompok Pengaju *</label>
                <select
                  value={reqKelompokId}
                  onChange={(e) => setReqKelompokId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                >
                  {allowedKelompoks.map((k) => (
                    <option key={k.id} value={k.id}>
                      {formatDesaDisplayName(desaMap.get(k.desaId)?.nama || k.desaId)} — {formatKelompokDisplayName(k.namaKelompok)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Jumlah Kebutuhan MT dalam Pengajuan Ini *
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={jumlahKebutuhan}
                  onChange={(e) => setJumlahKebutuhan(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
            </div>

            {/* Automatic Window Status Indicator */}
            <div
              className={`rounded-xl border p-3 flex items-start gap-2.5 ${
                selectedKelompokWindowInfo.hasOpenWindow
                  ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              }`}
            >
              {selectedKelompokWindowInfo.hasOpenWindow ? (
                <Clock className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              ) : (
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              )}
              <div>
                <div className="font-bold">
                  {selectedKelompokWindowInfo.hasOpenWindow
                    ? "Jendela Permohonan Kelompok Terbuka"
                    : "Jendela Permohonan Kelompok Belum Terbuka"}
                </div>
                <div className="text-[11px] mt-0.5">
                  {selectedKelompokWindowInfo.firstWindow
                    ? selectedKelompokWindowInfo.firstWindow.reason
                    : "Belum ada MT aktif di kelompok ini sehingga pengajuan kebutuhan MT pertama/tambahan diperbolehkan."}
                </div>
              </div>
            </div>

            {!selectedKelompokWindowInfo.hasOpenWindow && actor.canDecideRequests && (
              <div>
                <label className="block font-bold text-amber-800 mb-1">
                  Alasan Khusus Admin Daerah (Kebutuhan Tambahan di Luar Jendela H-3)
                </label>
                <input
                  value={bypassReason}
                  onChange={(e) => setBypassReason(e.target.value)}
                  placeholder="Contoh: Kebutuhan darurat penambahan kelas tahfidz / jumlah generus meningkat"
                  className="w-full rounded-xl border border-amber-300 bg-white px-3 py-2"
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Alasan Permohonan *</label>
                <textarea
                  rows={3}
                  value={alasanPermohonan}
                  onChange={(e) => setAlasanPermohonan(e.target.value)}
                  placeholder="Jelaskan kondisi pengajaran dan kebutuhan MT pengganti/tambahan di kelompok..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Kriteria per Kebutuhan (pisahkan per baris jika lebih dari 1)
                </label>
                <textarea
                  rows={3}
                  value={needsCriteriaText}
                  onChange={(e) => setNeedsCriteriaText(e.target.value)}
                  placeholder="Putra TPQ&#10;Putri Remaja"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Catatan Tambahan Kelompok</label>
              <input
                value={catatanTambahan}
                onChange={(e) => setCatatanTambahan(e.target.value)}
                placeholder="Informasi ketersediaan tempat tinggal, jadwal ngaji, dll."
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowNewForm(false)}>
                Batal
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => handleSubmitApp(true)}
              >
                Simpan Draft
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => handleSubmitApp(false)}
                className="bg-emerald-600 hover:bg-emerald-700 gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Ajukan ke Daerah Magtim
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Applications List */}
      <div className="space-y-3">
        {applications.length === 0 ? (
          <Card className="rounded-2xl border-slate-200 p-8 text-center text-xs text-slate-400">
            Belum ada permohonan MT yang diajukan pada cakupan tampilan saat ini.
          </Card>
        ) : (
          applications.map((app) => {
            const klpName = formatKelompokDisplayName(
              klpMap.get(app.kelompokId)?.namaKelompok || app.kelompokId
            );
            const desaName = formatDesaDisplayName(
              desaMap.get(app.desaId)?.nama || app.desaId
            );
            const fulfilledCount = app.needs.filter((n) => n.status === "TERPENUHI").length;

            return (
              <Card key={app.id} className="rounded-2xl border-slate-200 overflow-hidden">
                <CardContent className="p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-black text-slate-900">
                          {app.nomorPermohonan}
                        </span>
                        <Badge className="bg-slate-900 text-white">
                          {app.status.replace(/_/g, " ")}
                        </Badge>
                        <Badge variant="outline">
                          Terpenuhi: {fulfilledCount}/{app.jumlahKebutuhan} Kebutuhan
                        </Badge>
                      </div>
                      <div className="text-slate-600 mt-1">
                        Kelompok <strong>{klpName}</strong> (Desa {desaName}) • Diajukan:{" "}
                        <strong>{formatDateDDMMYYYY(app.tanggalPengajuan)}</strong> oleh{" "}
                        <strong>{app.submittedBy}</strong>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
                    <div>
                      <strong>Alasan:</strong> {app.alasanPermohonan}
                    </div>
                    {app.catatanAdminDaerah && (
                      <div className="text-emerald-800">
                        <strong>Catatan Daerah Magtim:</strong> {app.catatanAdminDaerah}
                      </div>
                    )}
                  </div>

                  {/* Need Slots Table & Staged Placement */}
                  <div className="space-y-2">
                    <div className="font-black text-slate-700 text-[11px] uppercase">
                      Rincian Kebutuhan & Penempatan MT (Tanpa Auto-Aktif Sebelum Ditempatkan)
                    </div>
                    {app.needs.map((need) => {
                      const calonProf = need.calonMubalighId
                        ? profileMap.get(need.calonMubalighId)
                        : undefined;
                      const assignedMt = need.assignedMtId
                        ? store.mtAssignments.find((m) => m.id === need.assignedMtId)
                        : undefined;

                      return (
                        <div
                          key={need.id}
                          className="rounded-xl border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2 bg-white"
                        >
                          <div>
                            <div className="font-bold text-slate-800">
                              Kebutuhan #{need.urutan}: {need.kriteria}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Status: <strong>{need.status.replace(/_/g, " ")}</strong>
                              {calonProf && ` • Calon: ${calonProf.namaLengkap}`}
                              {assignedMt &&
                                ` • MT Aktif: ${assignedMt.kodePenugasan} (Mulai ${formatDateDDMMYYYY(assignedMt.tanggalMulai)} → Purna ${formatDateDDMMYYYY(assignedMt.estimasiPurna)})`}
                            </div>
                          </div>

                          {actor.canManagePlacements &&
                            !actor.isReadOnly &&
                            need.status !== "TERPENUHI" &&
                            need.status !== "DITOLAK" &&
                            need.status !== "DIBATALKAN" &&
                            ["DISETUJUI", "MENUNGGU_PENEMPATAN", "SEBAGIAN_TERPENUHI"].includes(
                              app.status
                            ) && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <select
                                  value={calonMap[need.id] ?? need.calonMubalighId ?? ""}
                                  onChange={(e) =>
                                    setCalonMap((prev) => ({ ...prev, [need.id]: e.target.value }))
                                  }
                                  className="rounded-lg border border-slate-300 px-2 py-1 text-[11px]"
                                >
                                  <option value="">-- Pilih Calon MT --</option>
                                  {store.profiles.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.namaLengkap} ({p.asalPondok || p.asalDaerah || "-"})
                                    </option>
                                  ))}
                                </select>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => handleAssignCalon(app.id, need.id)}
                                  className="h-7 px-2 text-[10px]"
                                >
                                  Tetapkan Calon
                                </Button>
                                <input
                                  type="date"
                                  value={startDateMap[need.id] || todayIso}
                                  onChange={(e) =>
                                    setStartDateMap((prev) => ({
                                      ...prev,
                                      [need.id]: e.target.value,
                                    }))
                                  }
                                  className="rounded-lg border border-slate-300 px-2 py-1 text-[11px]"
                                />
                                <Button
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    handleActivatePlacement(app.id, need.id, need.calonMubalighId)
                                  }
                                  className="h-7 px-2.5 text-[10px] bg-emerald-600 hover:bg-emerald-700"
                                >
                                  <UserCheck className="w-3 h-3 mr-1" />
                                  Aktifkan Penempatan
                                </Button>
                              </div>
                            )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Daerah Decision Controls */}
                  {actor.canDecideRequests &&
                    !actor.isReadOnly &&
                    !["TERPENUHI", "DITOLAK", "DIBATALKAN"].includes(app.status) && (
                      <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                        <input
                          value={decisionNoteMap[app.id] || ""}
                          onChange={(e) =>
                            setDecisionNoteMap((prev) => ({ ...prev, [app.id]: e.target.value }))
                          }
                          placeholder="Catatan keputusan Admin Daerah Magtim (wajib diisi)..."
                          className="flex-1 min-w-[220px] rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                        />
                        {app.status === "DIAJUKAN" && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => handleDecide(app, "DALAM_PEMERIKSAAN")}
                          >
                            Periksa
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => handleDecide(app, "PERLU_REVISI")}
                          className="border-amber-300 text-amber-800"
                        >
                          Minta Revisi
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleDecide(app, "DISETUJUI")}
                          className="bg-emerald-600 hover:bg-emerald-700"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                          Setujui → Menunggu Penempatan
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => handleDecide(app, "DITOLAK")}
                          className="border-rose-300 text-rose-700"
                        >
                          Tolak
                        </Button>
                      </div>
                    )}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}

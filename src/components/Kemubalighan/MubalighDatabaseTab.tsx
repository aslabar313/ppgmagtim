import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import {
  addMonthsExactIso,
  calculateMtDates,
  computeEffectiveMtStatus,
  isMtApplicationWindowOpen,
} from "@/lib/kemubalighan/kemubalighanService";
import { kemubalighanClient } from "@/lib/kemubalighan/kemubalighanClient";
import type {
  KemubalighanActorContext,
  KemubalighanStore,
  MsAssignmentRecord,
  MtAssignmentRecord,
  MubalighProfileRecord,
} from "@/lib/kemubalighan/types";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";

interface MubalighDatabaseTabProps {
  store: KemubalighanStore;
  actor: KemubalighanActorContext;
  mtList: MtAssignmentRecord[];
  msList: MsAssignmentRecord[];
  filterDesaId?: string;
  filterKelompokId?: string;
  onStoreUpdated: (next: KemubalighanStore) => void;
}

export function MubalighDatabaseTab({
  store,
  actor,
  mtList,
  msList,
  filterDesaId,
  filterKelompokId,
  onStoreUpdated,
}: MubalighDatabaseTabProps) {
  const [subMode, setSubMode] = useState<"mt" | "ms" | "profiles">("mt");
  const [busy, setBusy] = useState(false);

  const jamaahStore = getJamaahStore();
  const todayIso = getJakartaTodayIso();
  const profileMap = useMemo(
    () => new Map(store.profiles.map((p) => [p.id, p])),
    [store.profiles]
  );
  const desaMap = useMemo(
    () => new Map(jamaahStore.desas.map((d) => [d.id, d])),
    [jamaahStore.desas]
  );
  const klpMap = useMemo(
    () => new Map(jamaahStore.kelompoks.map((k) => [k.id, k])),
    [jamaahStore.kelompoks]
  );

  // Scoped kelompok options
  const allowedKelompoks = useMemo(() => {
    return jamaahStore.kelompoks.filter((k) => {
      if (actor.isSuperAdmin || actor.isAdminDaerah) {
        return !filterDesaId || k.desaId === filterDesaId;
      }
      if (actor.isAdminDesa && actor.desaId) return k.desaId === actor.desaId;
      if ((actor.isAdminKelompok || actor.isMubaligh) && actor.kelompokId) {
        return k.id === actor.kelompokId;
      }
      return false;
    });
  }, [jamaahStore.kelompoks, actor, filterDesaId]);

  // Quick Generus candidates (not archived/merged)
  const generusOptions = useMemo(() => {
    return jamaahStore.jamaah
      .filter((j) => !j.isMerged && j.statusJamaah === "Aktif")
      .filter((j) => !filterKelompokId || j.kelompokId === filterKelompokId)
      .slice(0, 120);
  }, [jamaahStore.jamaah, filterKelompokId]);

  // --- Form 1: Profile Registration ---
  const [showProfileForm, setShowProfileForm] = useState(false);
  const [profGenerusId, setProfGenerusId] = useState("");
  const [profNama, setProfNama] = useState("");
  const [profJk, setProfJk] = useState<"Laki-laki" | "Perempuan">("Laki-laki");
  const [profAsalDaerah, setProfAsalDaerah] = useState("Magetan Timur");
  const [profAsalPondok, setProfAsalPondok] = useState("");
  const [profWa, setProfWa] = useState("");
  const [profTahunLulus, setProfTahunLulus] = useState("");
  const [profCatatan, setProfCatatan] = useState("");

  // --- Form 2: New MT Assignment ---
  const [showMtForm, setShowMtForm] = useState(false);
  const [mtMubalighId, setMtMubalighId] = useState("");
  const [mtKelompokId, setMtKelompokId] = useState(
    filterKelompokId || actor.kelompokId || allowedKelompoks[0]?.id || ""
  );
  const [mtTanggalMulai, setMtTanggalMulai] = useState(todayIso);
  const [mtCatatan, setMtCatatan] = useState("");

  const mtDatePreview = useMemo(() => {
    try {
      return calculateMtDates(
        mtTanggalMulai,
        store.config.mtDurationMonths || 18,
        store.config.requestWindowBeforeMonths || 3
      );
    } catch {
      return null;
    }
  }, [mtTanggalMulai, store.config]);

  // --- Form 3: Action on existing MT (Transfer / Extend / Verify Purna) ---
  const [mtActionTarget, setMtActionTarget] = useState<{
    assignment: MtAssignmentRecord;
    mode: "PINDAH" | "PERPANJANG" | "PURNA";
  } | null>(null);
  const [mtActionKelompokId, setMtActionKelompokId] = useState("");
  const [mtActionDate, setMtActionDate] = useState(todayIso);
  const [mtActionReason, setMtActionReason] = useState("");

  // --- Form 4: New/Update MS Assignment ---
  const [showMsForm, setShowMsForm] = useState(false);
  const [msLinkMode, setMsLinkMode] = useState<"generus" | "existing_profile">("generus");
  const [msGenerusId, setMsGenerusId] = useState("");
  const [msMubalighId, setMsMubalighId] = useState("");
  const [msKelompokMengajarId, setMsKelompokMengajarId] = useState(
    filterKelompokId || actor.kelompokId || allowedKelompoks[0]?.id || ""
  );
  const [msTahunPondok, setMsTahunPondok] = useState("");
  const [msTahunMulai, setMsTahunMulai] = useState(String(new Date().getFullYear()));
  const [msCatatan, setMsCatatan] = useState("");

  const activeMtPeopleSet = useMemo(() => {
    const s = new Set<string>();
    for (const a of store.mtAssignments) {
      const eff = computeEffectiveMtStatus(a, store, todayIso);
      if (["AKTIF", "MENDEKATI_PURNA", "MENUNGGU_PENGGANTI", "DALAM_PROSES_PURNA"].includes(eff)) {
        s.add(a.mubalighId);
      }
    }
    return s;
  }, [store, todayIso]);

  const activeMsPeopleSet = useMemo(() => {
    return new Set(
      store.msAssignments.filter((a) => a.status === "AKTIF").map((a) => a.mubalighId)
    );
  }, [store.msAssignments]);

  const handleSelectGenerusForProfile = (gid: string) => {
    setProfGenerusId(gid);
    const g = jamaahStore.jamaah.find((j) => j.id === gid);
    if (g) {
      setProfNama(g.namaLengkap);
      setProfJk(g.jenisKelamin === "Perempuan" ? "Perempuan" : "Laki-laki");
      if (g.whatsappOrangTua) setProfWa(g.whatsappOrangTua);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profNama.trim()) {
      toast.error("Nama lengkap mubaligh wajib diisi.");
      return;
    }
    setBusy(true);
    const linkedGenerus = profGenerusId
      ? jamaahStore.jamaah.find((j) => j.id === profGenerusId)
      : undefined;
    const linkedDesaId = linkedGenerus
      ? klpMap.get(linkedGenerus.kelompokId)?.desaId || null
      : null;
    const res = await kemubalighanClient.upsertProfile({
      generusId: profGenerusId || null,
      namaLengkap: profNama.trim(),
      jenisKelamin: profJk,
      asalDaerah: profAsalDaerah.trim(),
      asalPondok: profAsalPondok.trim(),
      whatsapp: profWa.trim(),
      desaAsalId: linkedDesaId,
      kelompokAsalId: linkedGenerus?.kelompokId || null,
      tahunSelesaiPondok: profTahunLulus ? Number(profTahunLulus) : null,
      catatan: profCatatan.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan profil mubaligh.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Profil identitas mubaligh berhasil disimpan.");
    setShowProfileForm(false);
    setProfGenerusId("");
    setProfNama("");
    setProfAsalPondok("");
    setProfWa("");
    setProfCatatan("");
  };

  const handleCreateMt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mtMubalighId || !mtKelompokId) {
      toast.error("Pilih profil mubaligh dan kelompok penempatan.");
      return;
    }
    const klp = klpMap.get(mtKelompokId);
    setBusy(true);
    const res = await kemubalighanClient.createMtAssignment({
      mubalighId: mtMubalighId,
      desaId: klp?.desaId,
      kelompokId: mtKelompokId,
      tanggalMulai: mtTanggalMulai,
      durasiBulan: store.config.mtDurationMonths || 18,
      catatan: mtCatatan.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal membuat penugasan MT.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Penugasan MT 18 bulan berhasil ditambahkan.");
    setShowMtForm(false);
    setMtCatatan("");
  };

  const handleMtActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mtActionTarget) return;
    if (mtActionReason.trim().length < 3) {
      toast.error("Alasan audit perubahan wajib diisi (minimal 3 karakter).");
      return;
    }
    setBusy(true);
    if (mtActionTarget.mode === "PURNA") {
      const res = await kemubalighanClient.verifyPurnaMt({
        assignmentId: mtActionTarget.assignment.id,
        tanggalPurnaAktual: mtActionDate,
        reason: mtActionReason.trim(),
      });
      setBusy(false);
      if (!res.ok) {
        toast.error(res.error || "Gagal verifikasi purna.");
        return;
      }
      if (res.result) onStoreUpdated(res.result);
      toast.success("Verifikasi tanggal purna aktual berhasil dicatat.");
      setMtActionTarget(null);
      return;
    }

    const targetKlp =
      mtActionKelompokId || mtActionTarget.assignment.kelompokId;
    const res = await kemubalighanClient.transferOrExtendMt({
      assignmentId: mtActionTarget.assignment.id,
      mode: mtActionTarget.mode === "PINDAH" ? "MOVE_KELOMPOK" : "EXTEND",
      targetKelompokId: targetKlp,
      newStartDate: mtActionDate,
      reason: mtActionReason.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal memproses pemindahan/perpanjangan MT.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success(
      mtActionTarget.mode === "PINDAH"
        ? "MT berhasil dipindahkan ke kelompok baru dengan masa tugas 18 bulan."
        : "Perpanjangan tugas MT 18 bulan berhasil dibuat."
    );
    setMtActionTarget(null);
  };

  const handleSaveMs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msKelompokMengajarId) {
      toast.error("Kelompok mengajar MS wajib dipilih.");
      return;
    }
    if (msLinkMode === "generus" && !msGenerusId) {
      toast.error("Pilih data Generus dari database agar tidak terjadi duplikasi.");
      return;
    }
    if (msLinkMode === "existing_profile" && !msMubalighId) {
      toast.error("Pilih profil mubaligh yang akan diberi peran MS.");
      return;
    }

    const gen = msGenerusId
      ? jamaahStore.jamaah.find((j) => j.id === msGenerusId)
      : undefined;
    const genDesaId = gen ? klpMap.get(gen.kelompokId)?.desaId || null : null;

    setBusy(true);
    const res = await kemubalighanClient.upsertMsAssignment({
      mubalighId: msLinkMode === "existing_profile" ? msMubalighId : undefined,
      generusId: msLinkMode === "generus" ? msGenerusId : gen?.id || undefined,
      namaLengkap:
        gen?.namaLengkap ||
        profileMap.get(msMubalighId)?.namaLengkap ||
        "",
      jenisKelamin: gen?.jenisKelamin === "Perempuan" ? "Perempuan" : "Laki-laki",
      whatsapp: gen?.whatsappOrangTua,
      desaAsalId: genDesaId,
      kelompokAsalId: gen?.kelompokId || null,
      kelompokMengajarId: msKelompokMengajarId,
      tahunSelesaiPondok: msTahunPondok ? Number(msTahunPondok) : null,
      tahunMulaiMs: Number(msTahunMulai) || new Date().getFullYear(),
      status: "AKTIF",
      catatan: msCatatan.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan data Mubaligh Setempat.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Data Mubaligh Setempat (MS) berhasil disimpan & terhubung dengan identitas unik.");
    setShowMsForm(false);
    setMsCatatan("");
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSubMode("mt")}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
              subMode === "mt"
                ? "bg-emerald-600 text-white shadow-sm"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Mubaligh Tugasan (MT) • {mtList.length}
          </button>
          <button
            type="button"
            onClick={() => setSubMode("ms")}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
              subMode === "ms"
                ? "bg-teal-600 text-white shadow-sm"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Mubaligh Setempat (MS) • {msList.length}
          </button>
          <button
            type="button"
            onClick={() => setSubMode("profiles")}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
              subMode === "profiles"
                ? "bg-indigo-600 text-white shadow-sm"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            Identitas Unik Mubaligh • {store.profiles.length}
          </button>
        </div>

        {!actor.isReadOnly && (
          <div className="flex flex-wrap gap-2">
            {actor.canManageDatabase && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowProfileForm((v) => !v)}
                className="rounded-xl text-xs font-bold gap-1.5"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Daftar Biodata Unik
              </Button>
            )}
            {actor.canManagePlacements && (
              <Button
                size="sm"
                onClick={() => {
                  setSubMode("mt");
                  setShowMtForm((v) => !v);
                }}
                className="rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Penugasan MT (18 Bln)
              </Button>
            )}
            {actor.canManageDatabase && (
              <Button
                size="sm"
                onClick={() => {
                  setSubMode("ms");
                  setShowMsForm((v) => !v);
                }}
                className="rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Tambah MS (Generus / Rangkap)
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Form 1: Unique Mubaligh Biodata */}
      {showProfileForm && (
        <Card className="rounded-2xl border-indigo-200 bg-indigo-50/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-indigo-950">
              Registrasi Identitas Unik Mubaligh (MT / MS)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveProfile} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Tautkan Database Generus (Opsional, Anti-Duplikasi)
                </label>
                <select
                  value={profGenerusId}
                  onChange={(e) => handleSelectGenerusForProfile(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">-- Mubaligh Baru (Belum di Database Generus) --</option>
                  {generusOptions.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.namaLengkap} ({formatKelompokDisplayName(klpMap.get(g.kelompokId)?.namaKelompok || g.kelompokId)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Nama Lengkap *</label>
                <input
                  value={profNama}
                  onChange={(e) => setProfNama(e.target.value)}
                  placeholder="Contoh: Ust. Ahmad Fauzi"
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Jenis Kelamin</label>
                <select
                  value={profJk}
                  onChange={(e) => setProfJk(e.target.value as "Laki-laki" | "Perempuan")}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="Laki-laki">Laki-laki (MT / MS Putra)</option>
                  <option value="Perempuan">Perempuan (MT / MS Putri)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Asal Daerah</label>
                <input
                  value={profAsalDaerah}
                  onChange={(e) => setProfAsalDaerah(e.target.value)}
                  placeholder="Contoh: Kediri / Magetan Timur"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Asal Pondok</label>
                <input
                  value={profAsalPondok}
                  onChange={(e) => setProfAsalPondok(e.target.value)}
                  placeholder="Contoh: Wali Barokah / Gading Mangu"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Nomor WhatsApp</label>
                <input
                  value={profWa}
                  onChange={(e) => setProfWa(e.target.value)}
                  placeholder="0812xxxxxxxx"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Tahun Selesai Pondok</label>
                <input
                  type="number"
                  value={profTahunLulus}
                  onChange={(e) => setProfTahunLulus(e.target.value)}
                  placeholder="2025"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">Catatan</label>
                <input
                  value={profCatatan}
                  onChange={(e) => setProfCatatan(e.target.value)}
                  placeholder="Keterangan tambahan kompetensi / hafalan / kelas"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="md:col-span-3 flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowProfileForm(false)}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={busy} className="bg-indigo-600 hover:bg-indigo-700">
                  Simpan Identitas Unik
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Form 2: New MT Assignment */}
      {showMtForm && (
        <Card className="rounded-2xl border-emerald-200 bg-emerald-50/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-emerald-950">
              Tambah Penugasan Mubaligh Tugasan (Standar {store.config.mtDurationMonths} Bulan)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateMt} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Profil Mubaligh *</label>
                <select
                  value={mtMubalighId}
                  onChange={(e) => setMtMubalighId(e.target.value)}
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">-- Pilih Mubaligh --</option>
                  {store.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.namaLengkap} ({p.asalPondok || p.asalDaerah || p.kodeMubaligh})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Kelompok Penempatan *</label>
                <select
                  value={mtKelompokId}
                  onChange={(e) => setMtKelompokId(e.target.value)}
                  required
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
                <label className="block font-bold text-slate-700 mb-1">Tanggal Mulai Tugas *</label>
                <input
                  type="date"
                  value={mtTanggalMulai}
                  onChange={(e) => setMtTanggalMulai(e.target.value)}
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              {mtDatePreview && (
                <div className="md:col-span-3 rounded-xl bg-white border border-emerald-200 px-3 py-2 flex flex-wrap gap-4 text-[11px]">
                  <span>
                    Durasi Kebijakan: <strong>{mtDatePreview.durasiBulan} Bulan</strong>
                  </span>
                  <span>
                    Estimasi Purna Otomatis:{" "}
                    <strong className="text-emerald-700">
                      {formatDateDDMMYYYY(mtDatePreview.estimasiPurna)}
                    </strong>
                  </span>
                  <span>
                    Jendela Permohonan Pengganti Terbuka (H-{store.config.requestWindowBeforeMonths} Bln):{" "}
                    <strong className="text-amber-700">
                      {formatDateDDMMYYYY(mtDatePreview.tanggalBukaPermohonan)}
                    </strong>
                  </span>
                </div>
              )}
              <div className="md:col-span-3">
                <label className="block font-bold text-slate-700 mb-1">Catatan Penugasan</label>
                <input
                  value={mtCatatan}
                  onChange={(e) => setMtCatatan(e.target.value)}
                  placeholder="Catatan penugasan dari Daerah Magtim"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="md:col-span-3 flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowMtForm(false)}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700">
                  Aktifkan Penugasan MT
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Form 3: MT Lifecycle Action (Transfer / Extend / Verify Purna) */}
      {mtActionTarget && (
        <Card className="rounded-2xl border-amber-300 bg-amber-50/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-amber-950">
              {mtActionTarget.mode === "PINDAH"
                ? "Pindah Kelompok Tugas MT (18 Bulan Baru)"
                : mtActionTarget.mode === "PERPANJANG"
                ? "Perpanjangan Masa Tugas MT (+18 Bulan)"
                : "Verifikasi Tanggal Purna Aktual MT"}
              {" — "}
              {profileMap.get(mtActionTarget.assignment.mubalighId)?.namaLengkap}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleMtActionSubmit} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              {mtActionTarget.mode !== "PURNA" && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Kelompok Tujuan *</label>
                  <select
                    value={mtActionKelompokId || mtActionTarget.assignment.kelompokId}
                    onChange={(e) => setMtActionKelompokId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  >
                    {allowedKelompoks.map((k) => (
                      <option key={k.id} value={k.id}>
                        {formatDesaDisplayName(desaMap.get(k.desaId)?.nama || k.desaId)} — {formatKelompokDisplayName(k.namaKelompok)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  {mtActionTarget.mode === "PURNA" ? "Tanggal Purna Aktual *" : "Tanggal Mulai Baru *"}
                </label>
                <input
                  type="date"
                  value={mtActionDate}
                  onChange={(e) => setMtActionDate(e.target.value)}
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className={mtActionTarget.mode === "PURNA" ? "md:col-span-2" : ""}>
                <label className="block font-bold text-slate-700 mb-1">Alasan Resmi (Wajib Audit) *</label>
                <input
                  value={mtActionReason}
                  onChange={(e) => setMtActionReason(e.target.value)}
                  placeholder="Contoh: Purna tugas telah selesai dan serah terima terlaksana"
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="md:col-span-3 flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setMtActionTarget(null)}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={busy} className="bg-amber-600 hover:bg-amber-700">
                  Konfirmasi & Catat Riwayat
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Form 4: MS Assignment Form (Integrated Generus + Dual Role MT+MS) */}
      {showMsForm && (
        <Card className="rounded-2xl border-teal-200 bg-teal-50/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-teal-950">
              Tambah Mubaligh Setempat (Terhubung Generus — Mendukung Peran Ganda MT + MS)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveMs} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Sumber Identitas *</label>
                <select
                  value={msLinkMode}
                  onChange={(e) => setMsLinkMode(e.target.value as "generus" | "existing_profile")}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="generus">Ambil dari Database Generus (Tanpa Duplikasi)</option>
                  <option value="existing_profile">Dari Profil Mubaligh Eksisting (Rangkap MT + MS)</option>
                </select>
              </div>
              {msLinkMode === "generus" ? (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Pilih Generus *</label>
                  <select
                    value={msGenerusId}
                    onChange={(e) => setMsGenerusId(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">-- Pilih Generus --</option>
                    {generusOptions.map((g) => {
                      const gk = klpMap.get(g.kelompokId);
                      const gd = gk ? desaMap.get(gk.desaId)?.nama : "";
                      return (
                        <option key={g.id} value={g.id}>
                          {g.namaLengkap} ({formatDesaDisplayName(gd || "-")} / {formatKelompokDisplayName(gk?.namaKelompok || g.kelompokId)})
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Pilih Profil Mubaligh *</label>
                  <select
                    value={msMubalighId}
                    onChange={(e) => setMsMubalighId(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">-- Pilih Profil Mubaligh --</option>
                    {store.profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.namaLengkap} {activeMtPeopleSet.has(p.id) ? "(MT Aktif - Akan Rangkap MS)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Kelompok Mengajar (MS) *</label>
                <select
                  value={msKelompokMengajarId}
                  onChange={(e) => setMsKelompokMengajarId(e.target.value)}
                  required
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
                <label className="block font-bold text-slate-700 mb-1">Tahun Selesai Pondok</label>
                <input
                  type="number"
                  value={msTahunPondok}
                  onChange={(e) => setMsTahunPondok(e.target.value)}
                  placeholder="2024"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Tahun Mulai MS *</label>
                <input
                  type="number"
                  value={msTahunMulai}
                  onChange={(e) => setMsTahunMulai(e.target.value)}
                  required
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Catatan</label>
                <input
                  value={msCatatan}
                  onChange={(e) => setMsCatatan(e.target.value)}
                  placeholder="Kelas mengajar / amanah setempat"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div className="md:col-span-3 flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setShowMsForm(false)}>
                  Batal
                </Button>
                <Button type="submit" size="sm" disabled={busy} className="bg-teal-600 hover:bg-teal-700">
                  Simpan Mubaligh Setempat
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* DATA TABLES */}
      {subMode === "mt" && (
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black uppercase text-[10px]">
                <tr>
                  <th className="p-3">Mubaligh & Pondok</th>
                  <th className="p-3">Penempatan</th>
                  <th className="p-3">Mulai & Estimasi Purna (18 Bln)</th>
                  <th className="p-3">Jendela Permohonan (H-3)</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mtList.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-400">
                      Belum ada data Mubaligh Tugasan (MT) pada filter saat ini.
                    </td>
                  </tr>
                ) : (
                  mtList.map((a) => {
                    const p = profileMap.get(a.mubalighId);
                    const eff = computeEffectiveMtStatus(a, store, todayIso);
                    const win = isMtApplicationWindowOpen(a, store, todayIso);
                    const isDual = activeMsPeopleSet.has(a.mubalighId);
                    const desaName = formatDesaDisplayName(desaMap.get(a.desaId)?.nama || a.desaId);
                    const klpName = formatKelompokDisplayName(klpMap.get(a.kelompokId)?.namaKelompok || a.kelompokId);

                    return (
                      <tr key={a.id} className="hover:bg-slate-50/80">
                        <td className="p-3">
                          <div className="font-black text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{p?.namaLengkap || a.kodePenugasan}</span>
                            {isDual && (
                              <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[9px]">
                                MT + MS
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {p?.asalPondok || "-"} • {p?.asalDaerah || "-"} • WA: {p?.whatsapp || "-"}
                          </div>
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-800">{klpName}</div>
                          <div className="text-[11px] text-slate-500">Desa {desaName}</div>
                        </td>
                        <td className="p-3">
                          <div>
                            Mulai: <strong>{formatDateDDMMYYYY(a.tanggalMulai)}</strong>
                          </div>
                          <div className="text-emerald-700">
                            Est. Purna ({a.durasiBulan} bln): <strong>{formatDateDDMMYYYY(a.estimasiPurna)}</strong>
                          </div>
                          {a.tanggalPurnaAktual && (
                            <div className="text-[11px] text-slate-600">
                              Purna Aktual: <strong>{formatDateDDMMYYYY(a.tanggalPurnaAktual)}</strong>
                            </div>
                          )}
                        </td>
                        <td className="p-3">
                          <Badge
                            variant="outline"
                            className={
                              win.open
                                ? "bg-amber-50 text-amber-800 border-amber-300"
                                : "bg-slate-50 text-slate-600 border-slate-200"
                            }
                          >
                            {win.open ? "TERBUKA" : `Buka ${formatDateDDMMYYYY(win.windowOpenDate)}`}
                          </Badge>
                        </td>
                        <td className="p-3">
                          <Badge
                            className={
                              eff === "AKTIF"
                                ? "bg-emerald-100 text-emerald-800"
                                : eff === "MENDEKATI_PURNA"
                                ? "bg-amber-100 text-amber-800"
                                : eff === "MENUNGGU_PENGGANTI"
                                ? "bg-rose-100 text-rose-800"
                                : eff === "PURNA"
                                ? "bg-slate-200 text-slate-800"
                                : "bg-slate-100 text-slate-600"
                            }
                          >
                            {eff.replace(/_/g, " ")}
                          </Badge>
                        </td>
                        <td className="p-3 text-right">
                          {!actor.isReadOnly && eff !== "PURNA" && eff !== "NONAKTIF" && (
                            <div className="flex justify-end gap-1 flex-wrap">
                              {actor.canManagePlacements && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2 text-[10px]"
                                    onClick={() => {
                                      setMtActionTarget({ assignment: a, mode: "PINDAH" });
                                      setMtActionKelompokId(a.kelompokId);
                                      setMtActionDate(todayIso);
                                      setMtActionReason("");
                                    }}
                                  >
                                    <ArrowRightLeft className="w-3 h-3 mr-1" />
                                    Pindah
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2 text-[10px]"
                                    onClick={() => {
                                      setMtActionTarget({ assignment: a, mode: "PERPANJANG" });
                                      setMtActionKelompokId(a.kelompokId);
                                      setMtActionDate(a.estimasiPurna);
                                      setMtActionReason("");
                                    }}
                                  >
                                    <RefreshCw className="w-3 h-3 mr-1" />
                                    Perpanjang
                                  </Button>
                                </>
                              )}
                              {actor.canVerifyPurna && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-[10px] border-emerald-300 text-emerald-700"
                                  onClick={() => {
                                    setMtActionTarget({ assignment: a, mode: "PURNA" });
                                    setMtActionDate(todayIso);
                                    setMtActionReason("");
                                  }}
                                >
                                  <CheckCircle2 className="w-3 h-3 mr-1" />
                                  Verifikasi Purna
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {subMode === "ms" && (
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black uppercase text-[10px]">
                <tr>
                  <th className="p-3">Nama & Link Generus</th>
                  <th className="p-3">Asal Desa / Kelompok</th>
                  <th className="p-3">Kelompok Mengajar</th>
                  <th className="p-3">Pondok & Mulai MS</th>
                  <th className="p-3">Status & Peran</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {msList.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">
                      Belum ada data Mubaligh Setempat (MS) pada filter saat ini.
                    </td>
                  </tr>
                ) : (
                  msList.map((ms) => {
                    const p = profileMap.get(ms.mubalighId);
                    const isDual = activeMtPeopleSet.has(ms.mubalighId);
                    return (
                      <tr key={ms.id} className="hover:bg-slate-50/80">
                        <td className="p-3">
                          <div className="font-black text-slate-900">{p?.namaLengkap || "-"}</div>
                          <div className="text-[11px] text-slate-500">
                            {ms.generusId ? `Terhubung Generus (${ms.generusId})` : p?.kodeMubaligh}
                          </div>
                        </td>
                        <td className="p-3 text-slate-600">
                          {ms.desaAsalId ? formatDesaDisplayName(desaMap.get(ms.desaAsalId)?.nama) : "-"} /{" "}
                          {ms.kelompokAsalId
                            ? formatKelompokDisplayName(klpMap.get(ms.kelompokAsalId)?.namaKelompok)
                            : "-"}
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-800">
                            {formatKelompokDisplayName(klpMap.get(ms.kelompokMengajarId)?.namaKelompok || ms.kelompokMengajarId)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Desa {formatDesaDisplayName(desaMap.get(ms.desaMengajarId)?.nama || ms.desaMengajarId)}
                          </div>
                        </td>
                        <td className="p-3">
                          <div>Selesai Pondok: <strong>{ms.tahunSelesaiPondok || "-"}</strong></div>
                          <div>Mulai MS: <strong>{ms.tahunMulaiMs}</strong></div>
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge className={ms.status === "AKTIF" ? "bg-teal-100 text-teal-800" : "bg-slate-200 text-slate-700"}>
                              MS {ms.status}
                            </Badge>
                            {isDual && (
                              <Badge className="bg-purple-100 text-purple-800">
                                Rangkap MT Aktif
                              </Badge>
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
        </Card>
      )}

      {subMode === "profiles" && (
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black uppercase text-[10px]">
                <tr>
                  <th className="p-3">Kode Unik</th>
                  <th className="p-3">Nama Lengkap</th>
                  <th className="p-3">Asal Daerah & Pondok</th>
                  <th className="p-3">WhatsApp</th>
                  <th className="p-3">Peran Aktif</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {store.profiles.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">
                      Belum ada biodata mubaligh terdaftar.
                    </td>
                  </tr>
                ) : (
                  store.profiles.map((p: MubalighProfileRecord) => (
                    <tr key={p.id} className="hover:bg-slate-50/80">
                      <td className="p-3 font-mono text-[11px]">{p.kodeMubaligh}</td>
                      <td className="p-3 font-bold text-slate-900">{p.namaLengkap}</td>
                      <td className="p-3">
                        {p.asalDaerah || "-"} • {p.asalPondok || "-"}
                      </td>
                      <td className="p-3">{p.whatsapp || "-"}</td>
                      <td className="p-3">
                        <div className="flex gap-1 flex-wrap">
                          {activeMtPeopleSet.has(p.id) && (
                            <Badge className="bg-emerald-100 text-emerald-800">MT Aktif</Badge>
                          )}
                          {activeMsPeopleSet.has(p.id) && (
                            <Badge className="bg-teal-100 text-teal-800">MS Aktif</Badge>
                          )}
                          {!activeMtPeopleSet.has(p.id) && !activeMsPeopleSet.has(p.id) && (
                            <Badge variant="outline">Terdaftar / Calon</Badge>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

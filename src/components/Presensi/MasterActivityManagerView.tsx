import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  CheckCircle2,
  Edit3,
  Lock,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  getActivityTypeAllowedScopes,
  listActivityTypes,
} from "@/lib/presensi/presensiService";
import {
  deleteMasterActivityOnServer,
  saveMasterActivityOnServer,
  toggleMasterActivityOnServer,
} from "@/lib/presensi/presensiClient";
import { isSuperadminAldi, type PresensiActor } from "@/lib/presensi/rbac";
import type {
  ActivityMainCategory,
  AttendanceMethod,
  EventScope,
  MasterActivityType,
} from "@/lib/presensi/types";

interface MasterActivityManagerViewProps {
  actor: PresensiActor;
  onRefresh: () => void;
}

const ALL_SCOPES: { id: EventScope; label: string }[] = [
  { id: "KELOMPOK", label: "Admin Kelompok" },
  { id: "DESA", label: "Admin Desa" },
  { id: "DAERAH", label: "Admin Daerah" },
];

export function MasterActivityManagerView({
  actor,
  onRefresh,
}: MasterActivityManagerViewProps) {
  const authorized = isSuperadminAldi(actor);
  const [filterScope, setFilterScope] = useState<EventScope | "ALL">("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Form state
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [kode, setKode] = useState("");
  const [nama, setNama] = useState("");
  const [allowedScopes, setAllowedScopes] = useState<EventScope[]>(["KELOMPOK"]);
  const [isAdditional, setIsAdditional] = useState<boolean>(true);
  const [kategori, setKategori] = useState<ActivityMainCategory>("PENGAJIAN");
  const [toleransiMenit, setToleransiMenit] = useState<number>(15);
  const [urutan, setUrutan] = useState<number>(25);
  const [deskripsi, setDeskripsi] = useState<string>("");
  const [isActive, setIsActive] = useState<boolean>(true);
  const [saving, setSaving] = useState(false);

  const [localTick, setLocalTick] = useState(0);

  const items = useMemo(() => {
    void localTick;
    return listActivityTypes({
      includeInactive: true,
      includeDeleted: false,
    });
  }, [localTick]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const scopes = getActivityTypeAllowedScopes(item);
      if (filterScope !== "ALL" && !scopes.includes(filterScope)) return false;
      if (
        q &&
        !item.nama.toLowerCase().includes(q) &&
        !item.kode.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, filterScope, searchQuery]);

  if (!authorized) {
    return (
      <Card className="rounded-2xl border-rose-300 bg-rose-50/70">
        <CardContent className="p-6 flex items-start gap-3 text-rose-900">
          <Lock className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="text-sm font-black">
              Akses Terbatas — Khusus Super Admin Aldi
            </div>
            <p className="text-xs">
              Hanya akun <strong>superadminaldi</strong> yang berwenang menambahkan, mengubah,
              mengaktifkan, atau menghapus Master Kegiatan. Admin Daerah, Admin Desa, Admin
              Kelompok, dan pengawas lain hanya dapat memilih kegiatan yang sudah disediakan.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const resetForm = () => {
    setEditingId(undefined);
    setKode("");
    setNama("");
    setAllowedScopes(["KELOMPOK"]);
    setIsAdditional(true);
    setKategori("PENGAJIAN");
    setToleransiMenit(15);
    setUrutan(25);
    setDeskripsi("");
    setIsActive(true);
  };

  const startEdit = (item: MasterActivityType) => {
    setEditingId(item.id);
    setKode(item.kode);
    setNama(item.nama);
    setAllowedScopes(getActivityTypeAllowedScopes(item));
    setIsAdditional(Boolean(item.isAdditional));
    setKategori(item.kategori);
    setToleransiMenit(item.defaultToleransiMenit ?? 15);
    setUrutan(item.urutan ?? 50);
    setDeskripsi(item.deskripsi || "");
    setIsActive(item.isActive);
  };

  const toggleScope = (scope: EventScope) => {
    setAllowedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (allowedScopes.length === 0) {
      toast.error("Pilih minimal satu cakupan role (Admin Kelompok, Desa, atau Daerah).");
      return;
    }
    setSaving(true);
    try {
      const autoCode =
        kode.trim() ||
        `ADD-${nama
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, "-")
          .slice(0, 20)}`;
      const methods: AttendanceMethod[] = ["MANUAL", "RFID", "FACE_RECOGNITION"];
      const res = await saveMasterActivityOnServer(actor, {
        id: editingId,
        kode: autoCode,
        nama,
        tingkatOrganisasi: allowedScopes[0],
        allowedScopes,
        isAdditional,
        kategori,
        butuhPresensi: true,
        allowedMethods: methods,
        defaultToleransiMenit: toleransiMenit,
        urutan,
        isActive,
        deskripsi,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menyimpan Master Kegiatan.");
        return;
      }
      toast.success(
        editingId
          ? `Kegiatan '${res.data?.nama}' berhasil diperbarui.`
          : `Kegiatan baru '${res.data?.nama}' berhasil ditambahkan ke ${allowedScopes.join(", ")}.`,
      );
      resetForm();
      setLocalTick((t) => t + 1);
      onRefresh();
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (item: MasterActivityType) => {
    const res = await toggleMasterActivityOnServer(actor, item.id, !item.isActive);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengubah status kegiatan.");
      return;
    }
    toast.success(
      `'${item.nama}' sekarang ${!item.isActive ? "Aktif" : "Nonaktif (disembunyikan dari dropdown)"}.`,
    );
    setLocalTick((t) => t + 1);
    onRefresh();
  };

  const handleDelete = async (item: MasterActivityType) => {
    const res = await deleteMasterActivityOnServer(actor, item.id);
    if (!res.ok) {
      toast.error(res.error || "Gagal menghapus kegiatan.");
      return;
    }
    toast.success(
      res.softDeleted
        ? `'${item.nama}' diarsipkan (soft-delete) agar laporan riwayat presensi lama tetap utuh.`
        : `'${item.nama}' dihapus permanen.`,
    );
    if (editingId === item.id) resetForm();
    setLocalTick((t) => t + 1);
    onRefresh();
  };

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-indigo-200 bg-indigo-50/50">
        <CardContent className="p-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-black text-indigo-950 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-indigo-600" />
              Pengaturan Presensi &rarr; Manajemen Master Kegiatan
            </div>
            <p className="text-xs text-indigo-800 mt-0.5">
              Login aktif: <strong>{actor.username}</strong>. Anda dapat mengatur daftar kegiatan
              utama dan kegiatan tambahan (misal Pengajian Asrama Bukhori, Musyawarah Evaluasi
              Generus) beserta cakupan role-nya.
            </p>
          </div>
          <Badge className="bg-indigo-600 text-white text-[10px] font-bold">
            Eksklusif Super Admin Aldi
          </Badge>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Form tambah / ubah */}
        <Card className="lg:col-span-5 rounded-2xl border-slate-200">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-black text-slate-900">
              {editingId ? "Ubah Master Kegiatan" : "Tambah Kegiatan Baru"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Nama Kegiatan <span className="text-rose-600">*</span>
                </label>
                <Input
                  value={nama}
                  onChange={(e) => setNama(e.target.value)}
                  placeholder="Contoh: Musyawarah Evaluasi Generus"
                  required
                  minLength={3}
                  className="h-11 rounded-xl text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Kode Unik
                  </label>
                  <Input
                    value={kode}
                    onChange={(e) => setKode(e.target.value.toUpperCase())}
                    placeholder="Otomatis jika kosong"
                    className="h-10 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Kategori
                  </label>
                  <select
                    value={kategori}
                    onChange={(e) => setKategori(e.target.value as ActivityMainCategory)}
                    className="w-full h-10 rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  >
                    <option value="PENGAJIAN">Pengajian</option>
                    <option value="ORGANISASI">Musyawarah / Organisasi</option>
                    <option value="KEGIATAN_LAINNYA">Kegiatan Lainnya</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-slate-700">
                  Cakupan Role (bisa pilih lebih dari satu) <span className="text-rose-600">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {ALL_SCOPES.map((sc) => {
                    const checked = allowedScopes.includes(sc.id);
                    return (
                      <label
                        key={sc.id}
                        className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-bold cursor-pointer ${
                          checked
                            ? "bg-emerald-50 border-emerald-500 text-emerald-900"
                            : "bg-white border-slate-200 text-slate-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(sc.id)}
                          className="w-4 h-4 accent-emerald-600"
                        />
                        {sc.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Kelompok Daftar
                  </label>
                  <select
                    value={isAdditional ? "ADDITIONAL" : "PRIMARY"}
                    onChange={(e) => setIsAdditional(e.target.value === "ADDITIONAL")}
                    className="w-full h-10 rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-bold"
                  >
                    <option value="ADDITIONAL">Kegiatan Lainnya</option>
                    <option value="PRIMARY">Kegiatan Utama</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Urutan Tampil
                  </label>
                  <Input
                    type="number"
                    min={1}
                    value={urutan}
                    onChange={(e) => setUrutan(Number(e.target.value) || 25)}
                    className="h-10 rounded-xl text-xs"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600"
                />
                Aktif (tampil pada pilihan dropdown admin)
              </label>

              <div className="flex gap-2 pt-1">
                {editingId && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={resetForm}
                    className="h-11 rounded-xl text-xs font-bold flex-1"
                  >
                    Batal Ubah
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={saving}
                  className="h-11 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black gap-1.5 flex-[2]"
                >
                  <Plus className="w-4 h-4" />
                  {saving ? "Menyimpan..." : editingId ? "Simpan Perubahan" : "Tambah Kegiatan"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Daftar Master Kegiatan */}
        <Card className="lg:col-span-7 rounded-2xl border-slate-200">
          <CardHeader className="pb-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-black text-slate-900">
                Daftar Master Kegiatan ({filteredItems.length})
              </CardTitle>
              <div className="flex flex-wrap gap-1.5">
                {(["ALL", "KELOMPOK", "DESA", "DAERAH"] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => setFilterScope(sc)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                      filterScope === sc
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-white text-slate-600 border-slate-200"
                    }`}
                  >
                    {sc === "ALL" ? "Semua" : sc}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama atau kode kegiatan..."
                className="h-10 pl-9 rounded-xl text-xs"
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-2 max-h-[540px] overflow-y-auto">
            {filteredItems.map((item) => {
              const scopes = getActivityTypeAllowedScopes(item);
              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                    item.isActive ? "bg-white border-slate-200" : "bg-slate-50 border-slate-200 opacity-75"
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-black text-slate-900 truncate">
                        {item.nama}
                      </span>
                      <Badge
                        className={`text-[10px] font-bold ${
                          item.isAdditional
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-emerald-100 text-emerald-800"
                        }`}
                      >
                        {item.isAdditional ? "Kegiatan Lainnya" : "Utama"}
                      </Badge>
                      {!item.isActive && (
                        <Badge className="bg-slate-200 text-slate-700 text-[10px]">
                          Nonaktif
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                      <span className="font-mono">{item.kode}</span>
                      <span>•</span>
                      <span>Cakupan: {scopes.join(", ")}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => startEdit(item)}
                      className="h-8 px-2.5 rounded-lg text-[11px] font-bold gap-1"
                    >
                      <Edit3 className="w-3 h-3" /> Ubah
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleToggleActive(item)}
                      className="h-8 px-2.5 rounded-lg text-[11px] font-bold"
                    >
                      {item.isActive ? "Nonaktifkan" : "Aktifkan"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleDelete(item)}
                      className="h-8 px-2.5 rounded-lg text-[11px] font-bold text-rose-700 border-rose-200 hover:bg-rose-50 gap-1"
                    >
                      <Trash2 className="w-3 h-3" /> Hapus
                    </Button>
                  </div>
                </div>
              );
            })}
            {filteredItems.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-slate-400" />
                Tidak ada master kegiatan yang cocok dengan filter.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

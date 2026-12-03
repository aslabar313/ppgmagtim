import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Building2, Edit2, History, Layers, Plus, Power, PowerOff, ArrowRightLeft, Search } from "lucide-react";
import { toast } from "sonner";
import { getBrowserJamaahActor, syncJamaahActionToServer } from "@/lib/jamaah/actorClient";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import {
  addDesaInternal,
  addKelompok,
  getJamaahStore,
  getScopedDesas,
  getScopedJamaah,
  getScopedKelompoks,
  isSuperadminActor,
  renameDesaInternal,
  setKelompokActiveStatus,
  updateKelompokMaster,
} from "@/lib/jamaah/jamaahService";
import type { DesaInternalMaster, KelompokMaster } from "@/lib/jamaah/types";

interface WilayahManagementPanelProps {
  userRole: string;
}

export function WilayahManagementPanel({ userRole }: WilayahManagementPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const isSuper = isSuperadminActor(actor);

  const [tick, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);

  const store = useMemo(() => getJamaahStore(), [tick]);
  const desas = useMemo(() => getScopedDesas(actor, true), [actor, tick]);
  const kelompoks = useMemo(() => getScopedKelompoks(actor, true), [actor, tick]);
  const allJamaah = useMemo(() => getScopedJamaah(actor), [actor, tick]);

  const [selectedDesaFilter, setSelectedDesaFilter] = useState<string>("Semua");
  const [statusFilter, setStatusFilter] = useState<"Semua" | "Aktif" | "Nonaktif">("Semua");
  const [search, setSearch] = useState("");

  // Dialogs
  const [desaModalOpen, setDesaModalOpen] = useState(false);
  const [editingDesa, setEditingDesa] = useState<DesaInternalMaster | null>(null);
  const [desaNameInput, setDesaNameInput] = useState("");
  const [desaCodeInput, setDesaCodeInput] = useState("");

  const [klpModalOpen, setKlpModalOpen] = useState(false);
  const [editingKlp, setEditingKlp] = useState<KelompokMaster | null>(null);
  const [klpNameInput, setKlpNameInput] = useState("");
  const [klpDesaIdInput, setKlpDesaIdInput] = useState(desas[0]?.id || "desa-selatan");
  const [klpAlamatInput, setKlpAlamatInput] = useState("");
  const [klpReasonInput, setKlpReasonInput] = useState("");

  const [historyOpen, setHistoryOpen] = useState(false);

  const memberCountByKlp = useMemo(() => {
    const map = new Map<string, { aktif: number; total: number }>();
    for (const j of allJamaah) {
      const curr = map.get(j.kelompokId) || { aktif: 0, total: 0 };
      curr.total += 1;
      if (j.isActiveCounted) curr.aktif += 1;
      map.set(j.kelompokId, curr);
    }
    return map;
  }, [allJamaah]);

  const filteredKelompoks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return kelompoks.filter((k) => {
      if (selectedDesaFilter !== "Semua" && k.desaId !== selectedDesaFilter) return false;
      if (statusFilter === "Aktif" && !k.isActive) return false;
      if (statusFilter === "Nonaktif" && k.isActive) return false;
      if (q && !k.namaKelompok.toLowerCase().includes(q) && !k.kode.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [kelompoks, selectedDesaFilter, statusFilter, search]);

  const handleSaveDesa = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingDesa) {
        renameDesaInternal(actor, editingDesa.id, desaNameInput);
        void syncJamaahActionToServer({
          action: "WILAYAH_OP",
          op: "RENAME_DESA",
          desaId: editingDesa.id,
          nama: desaNameInput,
        });
        toast.success("Nama desa internal berhasil diperbarui (ID tetap terjaga).");
      } else {
        const created = addDesaInternal(actor, { nama: desaNameInput, kode: desaCodeInput });
        void syncJamaahActionToServer({
          action: "WILAYAH_OP",
          op: "ADD_DESA",
          nama: created.nama,
          kode: created.kode,
        });
        toast.success(`${created.nama} berhasil ditambahkan.`);
      }
      setDesaModalOpen(false);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan desa internal.");
    }
  };

  const handleSaveKelompok = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingKlp) {
        updateKelompokMaster(actor, editingKlp.id, {
          namaKelompok: klpNameInput,
          desaId: klpDesaIdInput,
          alamat: klpAlamatInput,
          reason: klpReasonInput,
        });
        void syncJamaahActionToServer({
          action: "WILAYAH_OP",
          op: "UPDATE_KELOMPOK",
          kelompokId: editingKlp.id,
          desaId: klpDesaIdInput,
          nama: klpNameInput,
          reason: klpReasonInput,
        });
        toast.success("Data kelompok berhasil diperbarui (ID kelompok tetap dipertahankan).");
      } else {
        const created = addKelompok(actor, {
          desaId: klpDesaIdInput,
          namaKelompok: klpNameInput,
          alamat: klpAlamatInput,
        });
        void syncJamaahActionToServer({
          action: "WILAYAH_OP",
          op: "ADD_KELOMPOK",
          desaId: klpDesaIdInput,
          nama: created.namaKelompok,
        });
        toast.success(`${created.namaKelompok} berhasil ditambahkan.`);
      }
      setKlpModalOpen(false);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan kelompok.");
    }
  };

  const handleToggleActive = (klp: KelompokMaster) => {
    try {
      const next = !klp.isActive;
      setKelompokActiveStatus(
        actor,
        klp.id,
        next,
        next ? "Diaktifkan kembali oleh Superadmin" : "Dinonaktifkan / diarsipkan oleh Superadmin"
      );
      void syncJamaahActionToServer({
        action: "WILAYAH_OP",
        op: "TOGGLE_KELOMPOK",
        kelompokId: klp.id,
        isActive: next,
      });
      toast.success(
        next
          ? `${klp.namaKelompok} diaktifkan kembali.`
          : `${klp.namaKelompok} dinonaktifkan (data jama'ah & presensi historis tetap aman).`
      );
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengubah status kelompok.");
    }
  };

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900">
            Struktur Wilayah Organisasi (Dinamis)
          </h2>
          <p className="text-slate-500 text-sm">
            Hierarki: Daerah Magetan Timur → Desa Internal ({desas.length}) → Kelompok ({kelompoks.filter((k) => k.isActive).length} aktif / {kelompoks.length} total). Perubahan nama tidak mengubah ID kelompok.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setHistoryOpen(true)}
            className="rounded-xl text-xs font-semibold gap-1.5 border-slate-200"
          >
            <History className="h-4 w-4 text-indigo-600" /> Riwayat Wilayah ({store.kelompokHistory.length})
          </Button>
          {isSuper && (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditingDesa(null);
                  setDesaNameInput("");
                  setDesaCodeInput("");
                  setDesaModalOpen(true);
                }}
                className="rounded-xl text-xs font-semibold gap-1.5 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
              >
                <Plus className="h-4 w-4" /> Tambah Desa Internal
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setEditingKlp(null);
                  setKlpNameInput("");
                  setKlpDesaIdInput(desas[0]?.id || "desa-selatan");
                  setKlpAlamatInput("");
                  setKlpReasonInput("");
                  setKlpModalOpen(true);
                }}
                className="rounded-xl text-xs font-semibold gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                <Plus className="h-4 w-4" /> Tambah Kelompok
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Desa Internal Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {desas.map((d) => {
          const klpInDesa = kelompoks.filter((k) => k.desaId === d.id);
          const aktifKlp = klpInDesa.filter((k) => k.isActive).length;
          const totalAktifJamaah = allJamaah.filter((j) => j.desaId === d.id && j.isActiveCounted).length;
          return (
            <Card key={d.id} className="rounded-2xl border-slate-200 shadow-sm">
              <CardHeader className="p-4 pb-2 flex flex-row items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <Building2 className="h-4 w-4 text-emerald-600" /> {formatDesaDisplayName(d.nama)}
                  </CardTitle>
                  <CardDescription className="text-[11px] font-mono text-slate-400">
                    ID: {d.id} • {d.kode}
                  </CardDescription>
                </div>
                {isSuper && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-slate-400 hover:text-emerald-600"
                    onClick={() => {
                      setEditingDesa(d);
                      setDesaNameInput(d.nama);
                      setDesaCodeInput(d.kode);
                      setDesaModalOpen(true);
                    }}
                    title="Ubah nama desa internal"
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </CardHeader>
              <CardContent className="p-4 pt-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-600">
                  {aktifKlp}/{klpInDesa.length} Kelompok Aktif
                </span>
                <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 font-bold">
                  {totalAktifJamaah} Jama'ah Aktif
                </Badge>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Filters */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 flex flex-col md:flex-row gap-3">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <Input
              placeholder="Cari nama kelompok atau kode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 rounded-xl border-slate-200 text-sm"
            />
          </div>
          <select
            value={selectedDesaFilter}
            onChange={(e) => setSelectedDesaFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
          >
            <option value="Semua">Semua Desa Internal ({desas.length})</option>
            {desas.map((d) => (
              <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "Semua" | "Aktif" | "Nonaktif")}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
          >
            <option value="Semua">Semua Status</option>
            <option value="Aktif">Aktif</option>
            <option value="Nonaktif">Nonaktif / Arsip</option>
          </select>
        </CardContent>
      </Card>

      {/* Kelompok Table */}
      <Card className="rounded-2xl border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left text-slate-700">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-center w-12">No</th>
                <th className="px-4 py-3">ID Stabil</th>
                <th className="px-4 py-3">Nama Kelompok</th>
                <th className="px-4 py-3">Desa Internal</th>
                <th className="px-4 py-3">Jama'ah Aktif / Total</th>
                <th className="px-4 py-3">Status</th>
                {isSuper && <th className="px-4 py-3 text-right">Kelola</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredKelompoks.map((klp, idx) => {
                const desa = desas.find((d) => d.id === klp.desaId);
                const counts = memberCountByKlp.get(klp.id) || { aktif: 0, total: 0 };
                return (
                  <tr key={klp.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 text-center font-mono text-xs font-bold text-slate-600">{idx + 1}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">{klp.id}</td>
                    <td className="px-4 py-3 font-bold text-slate-900">
                      <div className="flex items-center gap-2">
                        <Layers className="h-4 w-4 text-emerald-600 shrink-0" />
                        <span>{formatKelompokDisplayName(klp.namaKelompok)}</span>
                      </div>
                      {klp.alamat && <span className="text-[11px] text-slate-400 font-normal block">{klp.alamat}</span>}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold text-slate-700">{formatDesaDisplayName(desa?.nama) || "-"}</td>
                    <td className="px-4 py-3 text-xs">
                      <span className="font-bold text-emerald-700">{counts.aktif}</span> / {counts.total} jama'ah
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        className={
                          klp.isActive
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-slate-100 text-slate-500 border-slate-200"
                        }
                      >
                        {klp.isActive ? "Aktif" : "Nonaktif (Arsip)"}
                      </Badge>
                    </td>
                    {isSuper && (
                      <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2.5 text-xs text-slate-600 hover:text-emerald-700"
                          onClick={() => {
                            setEditingKlp(klp);
                            setKlpNameInput(klp.namaKelompok);
                            setKlpDesaIdInput(klp.desaId);
                            setKlpAlamatInput(klp.alamat || "");
                            setKlpReasonInput("");
                            setKlpModalOpen(true);
                          }}
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5 mr-1" /> Ubah / Pindah
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className={`h-8 px-2.5 text-xs ${
                            klp.isActive
                              ? "text-amber-700 hover:bg-amber-50"
                              : "text-emerald-700 hover:bg-emerald-50"
                          }`}
                          onClick={() => handleToggleActive(klp)}
                        >
                          {klp.isActive ? (
                            <>
                              <PowerOff className="h-3.5 w-3.5 mr-1" /> Nonaktifkan
                            </>
                          ) : (
                            <>
                              <Power className="h-3.5 w-3.5 mr-1" /> Aktifkan
                            </>
                          )}
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
              {filteredKelompoks.length === 0 && (
                <tr>
                  <td colSpan={isSuper ? 6 : 5} className="px-4 py-8 text-center text-slate-400 text-xs">
                    Tidak ada kelompok sesuai filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Modal Tambah / Ubah Desa */}
      <Dialog open={desaModalOpen} onOpenChange={setDesaModalOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>{editingDesa ? "Ubah Nama Desa Internal" : "Tambah Desa Internal Baru"}</DialogTitle>
            <DialogDescription className="text-xs">
              Perubahan nama tidak akan mengubah ID desa internal maupun relasi kelompok di bawahnya.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveDesa} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Nama Desa Internal *</label>
              <Input
                required
                placeholder="Contoh: Desa Barat"
                value={desaNameInput}
                onChange={(e) => setDesaNameInput(e.target.value)}
              />
            </div>
            {!editingDesa && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Kode Wilayah (Opsional)</label>
                <Input
                  placeholder="Contoh: BARAT"
                  value={desaCodeInput}
                  onChange={(e) => setDesaCodeInput(e.target.value)}
                />
              </div>
            )}
            <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl">
              Simpan Desa Internal
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Tambah / Ubah / Pindah Kelompok */}
      <Dialog open={klpModalOpen} onOpenChange={setKlpModalOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>{editingKlp ? "Ubah / Pindah Kelompok" : "Tambah Kelompok Baru"}</DialogTitle>
            <DialogDescription className="text-xs">
              ID kelompok ({editingKlp?.id || "otomatis"}) bersifat permanen agar data jama'ah dan riwayat presensi tetap utuh.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveKelompok} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Desa Internal Induk *</label>
              <select
                value={klpDesaIdInput}
                onChange={(e) => setKlpDesaIdInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              >
                {desas.map((d) => (
                  <option key={d.id} value={d.id}>{d.nama}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Nama Kelompok *</label>
              <Input
                required
                placeholder="Contoh: Kelompok Karas"
                value={klpNameInput}
                onChange={(e) => setKlpNameInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Alamat / Lokasi</label>
              <Input
                placeholder="Alamat sekretariat kelompok..."
                value={klpAlamatInput}
                onChange={(e) => setKlpAlamatInput(e.target.value)}
              />
            </div>
            {editingKlp && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Catatan Perubahan</label>
                <Input
                  placeholder="Alasan ubah nama / pindah desa internal..."
                  value={klpReasonInput}
                  onChange={(e) => setKlpReasonInput(e.target.value)}
                />
              </div>
            )}
            <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl">
              Simpan Kelompok
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Riwayat Perubahan Wilayah */}
      <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
        <DialogContent className="sm:max-w-xl rounded-2xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Riwayat Perubahan Struktur Wilayah</DialogTitle>
            <DialogDescription className="text-xs">
              Log penambahan, perubahan nama, pemindahan desa internal, dan penonaktifan kelompok.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2.5">
            {store.kelompokHistory.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-6">Belum ada riwayat perubahan struktur wilayah.</p>
            ) : (
              store.kelompokHistory.map((h) => (
                <div key={h.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <Badge variant="outline" className="font-bold text-[10px]">{h.actionType}</Badge>
                    <span className="text-[11px] text-slate-400 font-mono">{h.createdAt.slice(0, 10)}</span>
                  </div>
                  <div className="font-semibold text-slate-800">
                    ID: {h.kelompokId}{" "}
                    {h.previousName && h.newName ? `• ${h.previousName} → ${h.newName}` : ""}
                    {h.previousDesaName && h.newDesaName ? `• ${h.previousDesaName} → ${h.newDesaName}` : ""}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Oleh: {h.changedBy} {h.reason ? `• ${h.reason}` : ""}
                  </div>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

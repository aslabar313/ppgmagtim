import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  ArrowRightLeft,
  History,
  Home,
  Lock,
  Plus,
  Search,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { formatDateDDMMYYYY, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  canActorOperateKelompok,
  generateHouseholdSuggestions,
  getScopedHouseholds,
} from "@/lib/pendanaan/pendanaanService";
import {
  clientAddHouseholdMember,
  clientChangeHouseholdHead,
  clientCreateHousehold,
  clientMigrateLegacySiarToKk,
  clientMoveRemoveHouseholdMember,
} from "@/lib/pendanaan/pendanaanClient";
import type {
  HouseholdEnriched,
  HouseholdMemberRelation,
  PendanaanActorContext,
  PendanaanIntegratedStore,
} from "@/lib/pendanaan/types";

interface DatabaseKkPanelProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
  selectedKelompokId: string;
  onSelectKelompokId: (id: string) => void;
  onStoreChanged: () => void;
}

const RELATIONS: HouseholdMemberRelation[] = [
  "Kepala Keluarga",
  "Istri",
  "Anak",
  "Orang Tua",
  "Saudara",
  "Anggota",
];

export function DatabaseKkPanel({
  store,
  actor,
  selectedKelompokId,
  onSelectKelompokId,
  onStoreChanged,
}: DatabaseKkPanelProps) {
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newHeadId, setNewHeadId] = useState("");
  const [newMemberIds, setNewMemberIds] = useState<string[]>([]);
  const [newAlamat, setNewAlamat] = useState("");
  const [saving, setSaving] = useState(false);

  // Member management modal
  const [activeHh, setActiveHh] = useState<HouseholdEnriched | null>(null);
  const [addMemberId, setAddMemberId] = useState("");
  const [addRelation, setAddRelation] = useState<HouseholdMemberRelation>("Anggota");
  const [newHeadPickId, setNewHeadPickId] = useState("");
  const [changeReason, setChangeReason] = useState("");
  const [moveTargetHhId, setMoveTargetHhId] = useState("");
  const [historyHhId, setHistoryHhId] = useState<string | null>(null);

  const jStore = useMemo(() => getJamaahStore(), []);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );
  const jamaahMap = useMemo(() => new Map(jStore.jamaah.map((g) => [g.id, g])), [jStore.jamaah]);

  const effectiveKelompokId =
    selectedKelompokId && selectedKelompokId !== "ALL"
      ? selectedKelompokId
      : actor.kelompokId || sortedKelompoks[0]?.id || "klp-1";

  const canMutateThisKelompok =
    actor.canManageKk && canActorOperateKelompok(actor, effectiveKelompokId);

  const scopedHouseholds = useMemo(
    () =>
      getScopedHouseholds(store, actor, {
        kelompokId: selectedKelompokId === "ALL" ? undefined : effectiveKelompokId,
        search,
      }),
    [store, actor, selectedKelompokId, effectiveKelompokId, search]
  );

  const activeGroupedIds = useMemo(
    () => new Set(store.householdMembers.filter((m) => m.isActive).map((m) => m.generusId)),
    [store.householdMembers]
  );

  const ungroupedKelompokJamaah = useMemo(
    () =>
      jStore.jamaah.filter(
        (g) =>
          g.kelompokId === effectiveKelompokId &&
          !g.isMerged &&
          !g.isDeleted &&
          g.statusJamaah === "Aktif" &&
          !activeGroupedIds.has(g.id)
      ),
    [jStore.jamaah, effectiveKelompokId, activeGroupedIds]
  );

  const suggestions = useMemo(
    () => generateHouseholdSuggestions(store, actor, effectiveKelompokId),
    [store, actor, effectiveKelompokId]
  );

  const unmigratedLegacyCount = useMemo(
    () => store.siarTransactions.filter((t) => !t.householdId && t.statusRecord === "ACTIVE").length,
    [store.siarTransactions]
  );

  const handleConfirmSuggestion = async (
    headId: string,
    candidateIds: string[],
    reason: string
  ) => {
    setSaving(true);
    try {
      const res = await clientCreateHousehold({
        kelompokId: effectiveKelompokId,
        kepalaKeluargaId: headId,
        members: candidateIds.map((id) => ({
          generusId: id,
          hubungan: id === headId ? "Kepala Keluarga" : "Anggota",
        })),
        reason,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal membuat KK dari saran.");
        return;
      }
      toast.success("KK berhasil dikonfirmasi dan dibuat!");
      onStoreChanged();
    } finally {
      setSaving(false);
    }
  };

  const handleCreateManualKk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHeadId) {
      toast.error("Pilih Kepala Keluarga terlebih dahulu.");
      return;
    }
    setSaving(true);
    try {
      const res = await clientCreateHousehold({
        kelompokId: effectiveKelompokId,
        kepalaKeluargaId: newHeadId,
        alamat: newAlamat,
        members: [
          { generusId: newHeadId, hubungan: "Kepala Keluarga" },
          ...newMemberIds
            .filter((id) => id !== newHeadId)
            .map((id) => ({ generusId: id, hubungan: "Anggota" as const })),
        ],
        reason: "Pembuatan KK baru oleh Admin Kelompok",
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal membuat KK baru.");
        return;
      }
      toast.success("Kartu Keluarga baru berhasil dibuat.");
      setCreateOpen(false);
      setNewHeadId("");
      setNewMemberIds([]);
      setNewAlamat("");
      onStoreChanged();
    } finally {
      setSaving(false);
    }
  };

  const handleRunLegacyMigration = async () => {
    setSaving(true);
    try {
      const res = await clientMigrateLegacySiarToKk();
      if (!res.ok) {
        toast.error(res.error || "Gagal menjalankan pemetaan migrasi.");
        return;
      }
      const outcome = res.result as {
        migratedCount?: number;
        flaggedReviewCount?: number;
        allocationsBackfilled?: number;
      } | null;
      toast.success(
        `Pemetaan selesai: ${outcome?.migratedCount || 0} transaksi dipetakan ke KK, ${
          outcome?.flaggedReviewCount || 0
        } menunggu tinjauan Admin Kelompok.`
      );
      onStoreChanged();
    } finally {
      setSaving(false);
    }
  };

  const hhHistoryRows = useMemo(() => {
    if (!historyHhId) return [];
    return store.householdHistory.filter((h) => h.householdId === historyHhId);
  }, [store.householdHistory, historyHhId]);

  return (
    <div className="space-y-4 text-left">
      <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Home className="h-4 w-4 text-indigo-600" /> Database Kartu Keluarga (KK) — Satuan Utama Pendanaan
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Transaksi Siar-Siar & Dana PPG dicatat per <b>household_id</b> (bukan per individu), dikelola khusus oleh Admin Kelompok.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {(actor.isSuperAdmin || actor.isGlobalAdmin || actor.isDesaAdmin || actor.isDaerahTreasurer || actor.isDanaPpgAdmin) && (
            <select
              value={selectedKelompokId}
              onChange={(e) => onSelectKelompokId(e.target.value)}
              className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold"
            >
              <option value="ALL">Semua Kelompok ({sortedKelompoks.length})</option>
              {sortedKelompoks.map((k) => (
                <option key={k.id} value={k.id}>
                  {formatKelompokDisplayName(k.namaKelompok)}
                </option>
              ))}
            </select>
          )}
          {unmigratedLegacyCount > 0 && canMutateThisKelompok && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={handleRunLegacyMigration}
              className="rounded-xl text-xs font-bold border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100"
            >
              Petakan {unmigratedLegacyCount} Transaksi Legacy
            </Button>
          )}
          {canMutateThisKelompok ? (
            <Button
              type="button"
              size="sm"
              onClick={() => setCreateOpen(true)}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold gap-1.5"
            >
              <Plus className="h-4 w-4" /> Buat KK Baru
            </Button>
          ) : (
            <Badge variant="outline" className="text-[11px] bg-white text-slate-500 gap-1 py-1.5">
              <Lock className="h-3 w-3" /> Hanya Admin Kelompok yang dapat mengubah KK
            </Badge>
          )}
        </div>
      </div>

      {/* Advisory Suggestions (Non-Automatic Merge) */}
      {canMutateThisKelompok && suggestions.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/50 rounded-2xl">
          <CardHeader className="p-3.5 pb-2">
            <CardTitle className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-amber-600" /> Saran Pengelompokan KK ({suggestions.length} grup — wajib dikonfirmasi manual)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3.5 pt-1 grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {suggestions.slice(0, 6).map((s) => (
              <div
                key={s.suggestionKey}
                className="bg-white rounded-xl p-3 border border-amber-200/80 flex items-start justify-between gap-2"
              >
                <div className="text-xs">
                  <div className="font-bold text-slate-900">Calon Kepala: {s.suggestedHeadName}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5">
                    Anggota ({s.candidateNames.length}): {s.candidateNames.join(", ")}
                  </div>
                  <div className="text-[10px] text-amber-700 mt-0.5">{s.reason}</div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={() =>
                    handleConfirmSuggestion(
                      s.suggestedHeadGenerusId,
                      s.candidateGenerusIds,
                      `Konfirmasi saran Admin Kelompok (${s.reason})`
                    )
                  }
                  className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shrink-0"
                >
                  Konfirmasi KK
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Search & KK Table */}
      <Card className="border-slate-200 rounded-2xl overflow-hidden">
        <div className="p-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="relative flex-1 max-w-md">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari Kode KK, Kepala Keluarga, atau nama anggota..."
              className="pl-9 h-9 rounded-xl text-xs"
            />
          </div>
          <div className="text-xs text-slate-500">
            Total KK Terdaftar: <b>{scopedHouseholds.length}</b> • Belum Masuk KK:{" "}
            <b>{ungroupedKelompokJamaah.length}</b> jamaah aktif
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left text-slate-700">
            <thead className="bg-slate-100 text-slate-700 font-bold uppercase border-b border-slate-200">
              <tr>
                <th className="px-3 py-2.5">Kode KK</th>
                <th className="px-3 py-2.5">Kepala Keluarga</th>
                <th className="px-3 py-2.5">Kelompok</th>
                <th className="px-3 py-2.5">Anggota ({scopedHouseholds.reduce((a, h) => a + h.memberCount, 0)})</th>
                <th className="px-3 py-2.5 text-center">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scopedHouseholds.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                    Belum ada KK terdaftar untuk filter ini. Admin Kelompok dapat membuat KK baru dari data jamaah.
                  </td>
                </tr>
              ) : (
                scopedHouseholds.map((hh) => (
                  <tr key={hh.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5 font-mono font-bold text-indigo-700">{hh.kodeKk}</td>
                    <td className="px-3 py-2.5 font-bold text-slate-900">{hh.namaKepalaLive}</td>
                    <td className="px-3 py-2.5">
                      {formatKelompokDisplayName(
                        jStore.kelompoks.find((k) => k.id === hh.kelompokId)?.namaKelompok || hh.kelompokId
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-semibold text-slate-800">{hh.memberCount} jiwa</span>
                      <span className="block text-[11px] text-slate-500">
                        {hh.memberNames.join(", ")}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setHistoryHhId(hh.id)}
                          className="h-7 px-2 rounded-lg text-[11px] gap-1"
                        >
                          <History className="h-3 w-3" /> Riwayat
                        </Button>
                        {actor.canManageKk && canActorOperateKelompok(actor, hh.kelompokId) && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              setActiveHh(hh);
                              setAddMemberId("");
                              setNewHeadPickId(hh.kepalaKeluargaId || "");
                              setChangeReason("");
                            }}
                            className="h-7 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] gap-1"
                          >
                            <Users className="h-3 w-3" /> Kelola
                          </Button>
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

      {/* Create KK Modal */}
      {createOpen && canMutateThisKelompok && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateManualKk}
            className="bg-white rounded-2xl max-w-lg w-full max-h-[85dvh] overflow-y-auto p-5 space-y-4 shadow-2xl"
          >
            <h3 className="font-bold text-base text-slate-900">Buat Kartu Keluarga (KK) Baru</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700 block mb-1">Kepala Keluarga (Wajib)</label>
                <select
                  required
                  value={newHeadId}
                  onChange={(e) => setNewHeadId(e.target.value)}
                  className="w-full h-10 rounded-xl border border-slate-200 px-3 font-semibold"
                >
                  <option value="">-- Pilih Kepala Keluarga --</option>
                  {ungroupedKelompokJamaah.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.namaLengkap} ({g.nisInternal})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  Anggota Tambahan (Opsional, anggota baru bisa ditambah menyusul)
                </label>
                <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-xl p-2 space-y-1">
                  {ungroupedKelompokJamaah
                    .filter((g) => g.id !== newHeadId)
                    .map((g) => (
                      <label key={g.id} className="flex items-center gap-2 text-xs py-1 px-1.5 hover:bg-slate-50 rounded">
                        <input
                          type="checkbox"
                          checked={newMemberIds.includes(g.id)}
                          onChange={(e) =>
                            setNewMemberIds((prev) =>
                              e.target.checked ? [...prev, g.id] : prev.filter((id) => id !== g.id)
                            )
                          }
                        />
                        <span>{g.namaLengkap}</span>
                        {g.namaOrangTua && (
                          <span className="text-[10px] text-slate-400">(Ortu: {g.namaOrangTua})</span>
                        )}
                      </label>
                    ))}
                </div>
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">Alamat / Keterangan KK</label>
                <Input
                  value={newAlamat}
                  onChange={(e) => setNewAlamat(e.target.value)}
                  placeholder="Contoh: Dusun Karas RT 02"
                  className="h-9 rounded-xl text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} className="rounded-xl text-xs">
                Batal
              </Button>
              <Button type="submit" disabled={saving} className="rounded-xl bg-indigo-600 text-white text-xs font-bold">
                {saving ? "Menyimpan..." : "Simpan KK Baru"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Manage KK Members & Head Modal */}
      {activeHh && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full max-h-[88dvh] overflow-y-auto p-5 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-slate-900">
                Kelola {activeHh.kodeKk} — {activeHh.namaKepalaLive}
              </h3>
              <Button type="button" size="sm" variant="ghost" onClick={() => setActiveHh(null)}>
                Tutup
              </Button>
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">Alasan Perubahan (Wajib untuk Ganti Kepala / Pindah Anggota)</label>
              <Input
                value={changeReason}
                onChange={(e) => setChangeReason(e.target.value)}
                placeholder="Contoh: Kepala keluarga pindah/meninggal atau penyesuaian KK"
                className="h-9 rounded-xl text-xs"
              />
            </div>

            {/* Change Head */}
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <UserCheck className="h-4 w-4 text-emerald-600" /> Ganti Kepala Keluarga (Riwayat KK & Transaksi Tetap Utuh)
              </div>
              <div className="flex gap-2">
                <select
                  value={newHeadPickId}
                  onChange={(e) => setNewHeadPickId(e.target.value)}
                  className="flex-1 h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs"
                >
                  {activeHh.memberIds.map((id) => (
                    <option key={id} value={id}>
                      {jamaahMap.get(id)?.namaLengkap || id}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  onClick={async () => {
                    const res = await clientChangeHouseholdHead({
                      householdId: activeHh.id,
                      newHeadGenerusId: newHeadPickId,
                      reason: changeReason || "Pembaruan Kepala Keluarga oleh Admin Kelompok",
                    });
                    if (!res.ok) toast.error(res.error || "Gagal mengganti kepala keluarga.");
                    else {
                      toast.success("Kepala Keluarga diperbarui tanpa memutus riwayat KK.");
                      setActiveHh(null);
                      onStoreChanged();
                    }
                  }}
                  className="rounded-xl bg-emerald-600 text-white text-xs font-bold"
                >
                  Simpan Kepala
                </Button>
              </div>
            </div>

            {/* Add Member */}
            <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-2">
              <div className="font-bold text-indigo-900 flex items-center gap-1.5">
                <UserPlus className="h-4 w-4 text-indigo-600" /> Tambah Anggota ke KK Ini
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={addMemberId}
                  onChange={(e) => setAddMemberId(e.target.value)}
                  className="flex-1 h-9 rounded-xl border border-indigo-200 bg-white px-2.5 text-xs"
                >
                  <option value="">-- Pilih Jamaah Belum Ber-KK --</option>
                  {ungroupedKelompokJamaah.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.namaLengkap} ({g.nisInternal})
                    </option>
                  ))}
                </select>
                <select
                  value={addRelation}
                  onChange={(e) => setAddRelation(e.target.value as HouseholdMemberRelation)}
                  className="h-9 rounded-xl border border-indigo-200 bg-white px-2 text-xs"
                >
                  {RELATIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving || !addMemberId}
                  onClick={async () => {
                    const res = await clientAddHouseholdMember({
                      householdId: activeHh.id,
                      generusId: addMemberId,
                      hubungan: addRelation,
                      reason: changeReason || `Tambah anggota ${addRelation}`,
                    });
                    if (!res.ok) toast.error(res.error || "Gagal menambah anggota.");
                    else {
                      toast.success("Anggota berhasil ditambahkan ke KK.");
                      setActiveHh(null);
                      onStoreChanged();
                    }
                  }}
                  className="rounded-xl bg-indigo-600 text-white text-xs font-bold"
                >
                  Tambah
                </Button>
              </div>
            </div>

            {/* Current Members with Move/Remove */}
            <div className="space-y-2">
              <div className="font-bold text-slate-800">Daftar Anggota Aktif KK Ini:</div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[11px] text-slate-500">Tujuan Pindah KK (opsional):</span>
                <select
                  value={moveTargetHhId}
                  onChange={(e) => setMoveTargetHhId(e.target.value)}
                  className="h-8 rounded-lg border border-slate-200 px-2 text-xs"
                >
                  <option value="">(Keluarkan saja tanpa pindah)</option>
                  {scopedHouseholds
                    .filter((h) => h.id !== activeHh.id)
                    .map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.kodeKk} — {h.namaKepalaLive}
                      </option>
                    ))}
                </select>
              </div>
              {activeHh.memberIds.map((mId) => (
                <div key={mId} className="flex items-center justify-between p-2 rounded-xl border border-slate-200">
                  <div>
                    <span className="font-bold text-slate-900">{jamaahMap.get(mId)?.namaLengkap || mId}</span>
                    {mId === activeHh.kepalaKeluargaId && (
                      <Badge className="ml-2 bg-emerald-100 text-emerald-800 text-[10px]">Kepala KK</Badge>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={async () => {
                      const res = await clientMoveRemoveHouseholdMember({
                        sourceHouseholdId: activeHh.id,
                        targetHouseholdId: moveTargetHhId || null,
                        generusId: mId,
                        reason: changeReason || "Pembaruan keanggotaan KK",
                      });
                      if (!res.ok) toast.error(res.error || "Gagal memindahkan/mengeluarkan anggota.");
                      else {
                        toast.success(moveTargetHhId ? "Anggota dipindahkan ke KK tujuan." : "Anggota dinonaktifkan dari KK.");
                        setActiveHh(null);
                        onStoreChanged();
                      }
                    }}
                    className="h-7 px-2 rounded-lg text-[11px] gap-1"
                  >
                    <ArrowRightLeft className="h-3 w-3" /> {moveTargetHhId ? "Pindah KK" : "Keluarkan"}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* KK History Modal */}
      {historyHhId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[80dvh] overflow-y-auto p-5 space-y-3 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900">Riwayat Perubahan KK</h3>
              <Button type="button" size="sm" variant="ghost" onClick={() => setHistoryHhId(null)}>
                Tutup
              </Button>
            </div>
            {hhHistoryRows.length === 0 ? (
              <p className="text-slate-400">Belum ada catatan riwayat pada KK ini.</p>
            ) : (
              <div className="space-y-2">
                {hhHistoryRows.map((h) => (
                  <div key={h.id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center justify-between">
                      <Badge variant="outline" className="text-[10px] font-bold">
                        {h.actionType}
                      </Badge>
                      <span className="text-[10px] text-slate-500">
                        {formatDateDDMMYYYY(h.createdAt.slice(0, 10))} • {h.actorUsername}
                      </span>
                    </div>
                    <p className="text-slate-700 mt-1">{h.reason}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

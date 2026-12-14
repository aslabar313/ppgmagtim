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
  CalendarPlus,
  CheckCircle2,
  Lock,
  Play,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  changeEventStatus,
  completeEventAndFinalizeAlpa,
  createOrUpdateEvent,
  deleteActivityType,
  getActivityTypeAllowedScopes,
  getAllowedOrganizationScopesForActor,
  getPresensiStore,
  listActivityTypes,
  listScopedCatalogForActor,
  resolveEventTargetParticipants,
  saveActivityType,
} from "@/lib/presensi/presensiService";
import { canActorManageEvent, type PresensiActor } from "@/lib/presensi/rbac";
import {
  ACTIVITY_CATEGORY_LABELS,
  ATTENDANCE_METHOD_PRESET_MAP,
  EVENT_STATUS_LABELS,
  normalizeEventStatus,
  type ActivityMainCategory,
  type AttendanceDevice,
  type AttendanceEvent,
  type AttendanceMethod,
  type AttendanceMethodPreset,
  type EventScope,
  type EventStatus,
  type MasterActivityType,
} from "@/lib/presensi/types";

interface EventAndActivityManagerProps {
  actor: PresensiActor;
  events: AttendanceEvent[];
  devices: AttendanceDevice[];
  selectedEventId: string;
  onSelectEvent: (eventId: string) => void;
  onRefresh: () => void;
}

const SCOPE_LABELS: Record<EventScope, string> = {
  KELOMPOK: "Kelompok",
  DESA: "Desa",
  DAERAH: "Daerah",
};

export function EventAndActivityManager({
  actor,
  events,
  devices,
  selectedEventId,
  onSelectEvent,
  onRefresh,
}: EventAndActivityManagerProps) {
  const jamaahStore = getJamaahStore();
  const allCatalogItems = listActivityTypes({ includeInactive: true });
  const allowedScopes = useMemo(() => getAllowedOrganizationScopesForActor(actor), [actor]);
  const defaultScopeForActor: EventScope = allowedScopes[0] || "KELOMPOK";

  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | undefined>(undefined);
  const [cakupan, setCakupan] = useState<EventScope>(defaultScopeForActor);
  const [activityTypeId, setActivityTypeId] = useState("");
  const [deskripsi, setDeskripsi] = useState("");
  const [alasanPermohonan, setAlasanPermohonan] = useState("");
  const [tanggal, setTanggal] = useState(() => getJakartaTodayIso());
  const [waktuMulai, setWaktuMulai] = useState("16:00");
  const [waktuSelesai, setWaktuSelesai] = useState("17:30");
  const [toleransiMenit, setToleransiMenit] = useState(15);
  const [lokasi, setLokasi] = useState("");
  const [desaName, setDesaName] = useState(actor.desaName || jamaahStore.desas[0]?.nama || "");
  const [kelompokName, setKelompokName] = useState(
    actor.kelompokName || jamaahStore.kelompoks[0]?.namaKelompok || "",
  );
  const [penanggungJawab, setPenanggungJawab] = useState(actor.username);
  const [sasaranKategori, setSasaranKategori] = useState<string[]>([
    "Caberawit",
    "Pra Remaja",
    "Muda-mudi",
  ]);
  const [methodPreset, setMethodPreset] = useState<AttendanceMethodPreset>("ALL_METHODS");
  const [initialStatus, setInitialStatus] = useState<"DRAFT" | "READY" | "ACTIVE">("READY");
  const [faceApprovedForEvent, setFaceApprovedForEvent] = useState(true);
  const globalFaceApproved = getPresensiStore().config.faceRecognitionGlobalApproved;

  // Master Katalog Kegiatan modal (Super Admin)
  const [masterDialogOpen, setMasterDialogOpen] = useState(false);
  const [masterFilterScope, setMasterFilterScope] = useState<EventScope | "ALL">("ALL");
  const [masterId, setMasterId] = useState<string | undefined>(undefined);
  const [masterKode, setMasterKode] = useState("");
  const [masterNama, setMasterNama] = useState("");
  const [masterScope, setMasterScope] = useState<EventScope>("KELOMPOK");
  const [masterKategori, setMasterKategori] = useState<ActivityMainCategory>("PENGAJIAN");
  const [masterUrutan, setMasterUrutan] = useState(1);
  const [masterToleransi, setMasterToleransi] = useState(15);
  const [masterMethods, setMasterMethods] = useState<AttendanceMethod[]>([
    "MANUAL",
    "RFID",
    "FACE_RECOGNITION",
  ]);
  const [masterRequiresApproval, setMasterRequiresApproval] = useState(false);
  const [masterActive, setMasterActive] = useState(true);

  const scopedCatalogOptions = useMemo(
    () => listScopedCatalogForActor(actor, cakupan),
    [actor, cakupan],
  );

  const selectedCatalogItem = useMemo(
    () =>
      scopedCatalogOptions.find((a) => a.id === activityTypeId) ||
      allCatalogItems.find((a) => a.id === activityTypeId),
    [scopedCatalogOptions, allCatalogItems, activityTypeId],
  );

  const filteredKelompoksByDesa = useMemo(() => {
    const selectedDesa = jamaahStore.desas.find(
      (d) => d.nama.toLowerCase() === (desaName || "").toLowerCase(),
    );
    if (!selectedDesa) return jamaahStore.kelompoks;
    return jamaahStore.kelompoks.filter((k) => k.desaId === selectedDesa.id);
  }, [jamaahStore.desas, jamaahStore.kelompoks, desaName]);

  const handleScopeChange = (nextScope: EventScope) => {
    if (!allowedScopes.includes(nextScope)) return;
    setCakupan(nextScope);
    const catalogForScope = listScopedCatalogForActor(actor, nextScope);
    const first = catalogForScope[0];
    setActivityTypeId(first?.id || "");
    if (first) setToleransiMenit(first.defaultToleransiMenit);
  };

  const openNewEventDialog = () => {
    setEditingEventId(undefined);
    const scope = defaultScopeForActor;
    setCakupan(scope);
    const catalogForScope = listScopedCatalogForActor(actor, scope);
    const defaultType = catalogForScope[0];
    setActivityTypeId(defaultType?.id || "");
    setDeskripsi("");
    setAlasanPermohonan("");
    setTanggal(getJakartaTodayIso());
    setWaktuMulai("16:00");
    setWaktuSelesai("17:30");
    setToleransiMenit(defaultType?.defaultToleransiMenit ?? 15);
    setLokasi(
      actor.kelompokName
        ? `Masjid ${actor.kelompokName}`
        : actor.desaName
          ? `Masjid ${actor.desaName}`
          : "Masjid Daerah Magetan Timur",
    );
    setDesaName(actor.desaName || jamaahStore.desas[0]?.nama || "");
    setKelompokName(actor.kelompokName || jamaahStore.kelompoks[0]?.namaKelompok || "");
    setPenanggungJawab(actor.username);
    setMethodPreset("ALL_METHODS");
    setInitialStatus("READY");
    setFaceApprovedForEvent(globalFaceApproved);
    setEventDialogOpen(true);
  };

  const openEditEventDialog = (evt: AttendanceEvent) => {
    setEditingEventId(evt.id);
    setCakupan(evt.cakupan);
    setActivityTypeId(evt.activityTypeId);
    setDeskripsi(evt.deskripsi);
    setAlasanPermohonan("");
    setTanggal(evt.tanggal);
    setWaktuMulai(evt.waktuMulai);
    setWaktuSelesai(evt.waktuSelesai);
    setToleransiMenit(evt.toleransiMenit);
    setLokasi(evt.lokasi);
    setDesaName(evt.desaName || actor.desaName || jamaahStore.desas[0]?.nama || "");
    setKelompokName(
      evt.kelompokName || actor.kelompokName || jamaahStore.kelompoks[0]?.namaKelompok || "",
    );
    setPenanggungJawab(evt.penanggungJawab);
    setSasaranKategori(evt.sasaranKategori);
    setMethodPreset(evt.methodPreset);
    const norm = normalizeEventStatus(evt.status);
    setInitialStatus(norm === "DRAFT" || norm === "ACTIVE" ? norm : "READY");
    setFaceApprovedForEvent(evt.faceRecognitionApproved);
    setEventDialogOpen(true);
  };

  const handleSaveEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activityTypeId) {
      toast.error("Silakan pilih nama kegiatan dari dropdown katalog.");
      return;
    }
    const res = createOrUpdateEvent(actor, {
      id: editingEventId,
      namaKegiatan: selectedCatalogItem?.nama || "",
      activityTypeId,
      deskripsi,
      tanggal,
      waktuMulai,
      waktuSelesai,
      toleransiMenit,
      lokasi: lokasi || "Masjid / Sekretariat",
      cakupan,
      desaName,
      kelompokName,
      penanggungJawab,
      sasaranKategori,
      methodPreset,
      status: initialStatus,
      faceRecognitionApproved: faceApprovedForEvent,
      allowedDeviceIds: devices.filter((d) => d.isActive).map((d) => d.id),
      alasanPermohonan,
    });

    if (!res.ok || !res.data) {
      toast.error(res.error || "Gagal menyimpan kegiatan.");
      return;
    }
    if (res.approvalRequest) {
      toast.info(
        `Kegiatan khusus '${res.data.namaKegiatan}' disimpan sebagai Draft dan dikirim ke antrean Permohonan Superadmin.`,
      );
    } else {
      toast.success(
        `Kegiatan '${res.data.namaKegiatan}' berhasil disimpan (${EVENT_STATUS_LABELS[res.data.status]}) tanpa perlu menunggu approval.`,
      );
    }
    setEventDialogOpen(false);
    onSelectEvent(res.data.id);
    onRefresh();
  };

  const handleStatusChange = (evt: AttendanceEvent, nextStatus: EventStatus) => {
    const res = changeEventStatus(actor, evt.id, nextStatus);
    if (!res.ok) {
      toast.error(res.error || "Gagal mengubah status kegiatan.");
      return;
    }
    toast.success(`Status '${evt.namaKegiatan}' diubah menjadi ${EVENT_STATUS_LABELS[nextStatus]}.`);
    onRefresh();
  };

  const handleFinalizeEvent = (evt: AttendanceEvent) => {
    const res = completeEventAndFinalizeAlpa(actor, evt.id);
    if (!res.ok) {
      toast.error(res.error || "Gagal menutup kegiatan.");
      return;
    }
    toast.success(
      `Kegiatan '${evt.namaKegiatan}' selesai (COMPLETED). ${res.finalizedAlpaCount || 0} peserta belum presensi ditandai ALPA.`,
    );
    onRefresh();
  };

  const handleSaveMasterType = (e: React.FormEvent) => {
    e.preventDefault();
    const res = saveActivityType(actor, {
      id: masterId,
      kode: masterKode,
      nama: masterNama,
      tingkatOrganisasi: masterScope,
      kategori: masterKategori,
      butuhPresensi: true,
      allowedMethods: masterMethods,
      defaultToleransiMenit: masterToleransi,
      urutan: masterUrutan,
      requiresSpecialApproval: masterRequiresApproval,
      isActive: masterActive,
    });
    if (!res.ok || !res.data) {
      toast.error(res.error || "Gagal menyimpan Master Katalog Kegiatan.");
      return;
    }
    toast.success(`Katalog '${res.data.nama}' (${res.data.tingkatOrganisasi}) disimpan.`);
    setMasterId(undefined);
    setMasterKode("");
    setMasterNama("");
    setMasterRequiresApproval(false);
    onRefresh();
  };

  const handleDeleteMasterType = (item: MasterActivityType) => {
    const res = deleteActivityType(actor, item.id);
    if (!res.ok) {
      toast.error(res.error || "Gagal menghapus katalog.");
      return;
    }
    toast.success(`Katalog '${item.nama}' dihapus.`);
    onRefresh();
  };

  const toggleSasaran = (cat: string) => {
    setSasaranKategori((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const toggleMasterMethod = (m: AttendanceMethod) => {
    setMasterMethods((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));
  };

  const displayedCatalogs = allCatalogItems.filter((item) =>
    masterFilterScope === "ALL" ? true : getActivityTypeAllowedScopes(item).includes(masterFilterScope),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-2xl p-4">
        <div>
          <h3 className="text-sm font-black text-slate-800">
            Manajemen Kegiatan & Aktivasi Mandiri
          </h3>
          <p className="text-xs text-slate-500">
            Pilih nama kegiatan resmi sesuai tingkat organisasi ({allowedScopes.join(", ") || "Read-only"}). Kegiatan rutin langsung aktif tanpa menunggu approval Superadmin.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {actor.permissions.canManageMasterActivities && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setMasterDialogOpen(true)}
              className="rounded-xl text-xs font-bold gap-1.5"
            >
              <Settings2 className="h-3.5 w-3.5 text-indigo-600" />
              Master Katalog Kegiatan
            </Button>
          )}
          {actor.permissions.canManageEvents && allowedScopes.length > 0 && (
            <Button
              type="button"
              onClick={openNewEventDialog}
              className="rounded-xl text-xs font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <CalendarPlus className="h-3.5 w-3.5" />
              Tambah Kegiatan
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {events.map((evt) => {
          const isSelected = evt.id === selectedEventId;
          const targetCount = resolveEventTargetParticipants(evt).length;
          const normStatus = normalizeEventStatus(evt.status);
          const canManageThis = canActorManageEvent(actor, evt);

          return (
            <Card
              key={evt.id}
              className={`rounded-2xl transition-all cursor-pointer ${
                isSelected
                  ? "border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/20"
                  : "border-slate-200 hover:border-slate-300"
              }`}
              onClick={() => onSelectEvent(evt.id)}
            >
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Badge variant="outline" className="text-[10px] font-bold mb-1 mr-1">
                      {evt.cakupan}
                    </Badge>
                    <Badge
                      className={`text-[10px] font-bold mb-1 ${
                        normStatus === "COMPLETED"
                          ? "bg-slate-200 text-slate-700"
                          : normStatus === "CANCELLED"
                            ? "bg-rose-100 text-rose-700"
                            : normStatus === "ACTIVE"
                              ? "bg-emerald-100 text-emerald-800"
                              : normStatus === "READY"
                                ? "bg-sky-100 text-sky-800"
                                : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {EVENT_STATUS_LABELS[normStatus]}
                    </Badge>
                    {evt.requiresApproval && evt.approvalStatus === "PENDING" && (
                      <Badge className="ml-1 text-[10px] font-bold bg-amber-100 text-amber-800">
                        Menunggu Approval Khusus
                      </Badge>
                    )}
                    <CardTitle className="text-sm font-black text-slate-800">
                      {evt.namaKegiatan}
                    </CardTitle>
                    <p className="text-[11px] text-slate-500">
                      Katalog: {evt.catalogSnapshotNama || evt.jenisKegiatanNama} • {evt.tanggal} ({evt.waktuMulai}–{evt.waktuSelesai},
                      toleransi {evt.toleransiMenit}m)
                    </p>
                  </div>
                  {isSelected && <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />}
                </div>
              </CardHeader>
              <CardContent className="pt-0 space-y-2">
                <div className="text-[11px] text-slate-600">
                  Lokasi: <strong>{evt.lokasi}</strong> • Wilayah:{" "}
                  <strong>{evt.kelompokName || evt.desaName || "Daerah Magetan Timur"}</strong> •
                  Sasaran: <strong>{targetCount} peserta</strong>
                </div>
                <div className="flex flex-wrap gap-1">
                  {evt.enabledMethods.map((m) => (
                    <Badge key={m} variant="secondary" className="text-[10px] font-mono">
                      {m}
                    </Badge>
                  ))}
                  {!evt.faceRecognitionApproved && (
                    <Badge variant="outline" className="text-[10px] text-slate-400 gap-1">
                      <Lock className="h-2.5 w-2.5" /> Face Nonaktif
                    </Badge>
                  )}
                </div>

                {canManageThis && (
                  <div className="flex flex-wrap gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] rounded-lg"
                      onClick={() => openEditEventDialog(evt)}
                    >
                      <SlidersHorizontal className="h-3 w-3 mr-1" /> Edit / Metode
                    </Button>
                    {normStatus === "DRAFT" && (!evt.requiresApproval || evt.approvalStatus === "APPROVED" || actor.roleLevel === "SUPERADMIN") && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px] rounded-lg border-sky-300 text-sky-700"
                        onClick={() => handleStatusChange(evt, "READY")}
                      >
                        Siapkan (READY)
                      </Button>
                    )}
                    {(normStatus === "READY" || normStatus === "DRAFT") &&
                      (!evt.requiresApproval || evt.approvalStatus === "APPROVED" || actor.roleLevel === "SUPERADMIN") && (
                        <Button
                          size="sm"
                          className="h-7 text-[11px] rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                          onClick={() => handleStatusChange(evt, "ACTIVE")}
                        >
                          <Play className="h-3 w-3" /> Mulai Presensi
                        </Button>
                      )}
                    {normStatus !== "COMPLETED" && normStatus !== "CANCELLED" && (
                      <>
                        <Button
                          size="sm"
                          className="h-7 text-[11px] rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                          onClick={() => handleFinalizeEvent(evt)}
                        >
                          Tutup & Finalisasi ALPA
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-[11px] rounded-lg text-rose-600 hover:bg-rose-50"
                          onClick={() => handleStatusChange(evt, "CANCELLED")}
                        >
                          Batalkan
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Create / Edit Event Modal (Role-Based Master Catalog Dropdown + Auto-Filled Scope) */}
      <Dialog open={eventDialogOpen} onOpenChange={setEventDialogOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">
              {editingEventId ? "Ubah Pengaturan Kegiatan" : "Tambah Kegiatan Baru"}
            </DialogTitle>
            <DialogDescription>
              Tingkat organisasi dan wilayah terisi otomatis sesuai akun. Pilih nama kegiatan resmi dari dropdown katalog.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveEvent} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-600 block mb-1">Tingkat Organisasi</label>
                {actor.roleLevel === "SUPERADMIN" ? (
                  <select
                    value={cakupan}
                    onChange={(e) => handleScopeChange(e.target.value as EventScope)}
                    disabled={Boolean(editingEventId)}
                    className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white font-semibold"
                  >
                    <option value="KELOMPOK">Tingkat Kelompok</option>
                    <option value="DESA">Tingkat Desa</option>
                    <option value="DAERAH">Tingkat Daerah</option>
                  </select>
                ) : (
                  <Input
                    value={`Tingkat ${SCOPE_LABELS[cakupan]}`}
                    readOnly
                    className="bg-slate-100 font-bold text-slate-700"
                  />
                )}
              </div>

              <div>
                <label className="font-bold text-slate-600 block mb-1">
                  Nama Kegiatan (Dropdown Katalog {SCOPE_LABELS[cakupan]})
                </label>
                <select
                  value={activityTypeId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setActivityTypeId(id);
                    const found = scopedCatalogOptions.find((a) => a.id === id);
                    if (found) setToleransiMenit(found.defaultToleransiMenit);
                  }}
                  required
                  className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white font-semibold"
                >
                  <option value="" disabled>
                    -- Pilih Kegiatan {SCOPE_LABELS[cakupan]} --
                  </option>
                  {scopedCatalogOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.nama} [{ACTIVITY_CATEGORY_LABELS[a.kategori]}]
                      {a.requiresSpecialApproval ? " (Perlu Approval)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {cakupan === "DAERAH" && (
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Wilayah / Daerah</label>
                  <Input
                    value="Daerah Magetan Timur"
                    readOnly
                    className="bg-slate-100 font-semibold text-slate-700"
                  />
                </div>
              )}

              {(cakupan === "DESA" || cakupan === "KELOMPOK") && (
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Desa</label>
                  {actor.roleLevel === "SUPERADMIN" ? (
                    <select
                      value={desaName}
                      onChange={(e) => {
                        const nextDesa = e.target.value;
                        setDesaName(nextDesa);
                        const matchingDesa = jamaahStore.desas.find((d) => d.nama === nextDesa);
                        const firstKlp = matchingDesa
                          ? jamaahStore.kelompoks.find((k) => k.desaId === matchingDesa.id)
                          : undefined;
                        if (firstKlp) setKelompokName(firstKlp.namaKelompok);
                      }}
                      className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                    >
                      {jamaahStore.desas.map((d) => (
                        <option key={d.id} value={d.nama}>
                          {d.nama}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      value={actor.desaName || desaName || "-"}
                      readOnly
                      className="bg-slate-100 font-semibold text-slate-700"
                    />
                  )}
                </div>
              )}

              {cakupan === "KELOMPOK" && (
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Kelompok</label>
                  {actor.roleLevel === "SUPERADMIN" ? (
                    <select
                      value={kelompokName}
                      onChange={(e) => setKelompokName(e.target.value)}
                      className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                    >
                      {filteredKelompoksByDesa.map((k) => (
                        <option key={k.id} value={k.namaKelompok}>
                          {k.namaKelompok}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      value={actor.kelompokName || kelompokName || "-"}
                      readOnly
                      className="bg-slate-100 font-semibold text-slate-700"
                    />
                  )}
                </div>
              )}

              <div>
                <label className="font-bold text-slate-600 block mb-1">Lokasi Kegiatan</label>
                <Input
                  value={lokasi}
                  onChange={(e) => setLokasi(e.target.value)}
                  placeholder="Masjid / Aula"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label className="font-bold text-slate-600 block mb-1">Tanggal</label>
                <Input
                  type="date"
                  value={tanggal}
                  onChange={(e) => setTanggal(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="font-bold text-slate-600 block mb-1">Mulai</label>
                <Input
                  type="time"
                  value={waktuMulai}
                  onChange={(e) => setWaktuMulai(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="font-bold text-slate-600 block mb-1">Selesai</label>
                <Input
                  type="time"
                  value={waktuSelesai}
                  onChange={(e) => setWaktuSelesai(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="font-bold text-slate-600 block mb-1">Toleransi (mnt)</label>
                <Input
                  type="number"
                  min={0}
                  max={120}
                  value={toleransiMenit}
                  onChange={(e) => setToleransiMenit(Number(e.target.value) || 0)}
                />
              </div>
            </div>

            <div>
              <label className="font-bold text-slate-600 block mb-1">
                Catatan / Keterangan Tambahan (Opsional)
              </label>
              <Input
                value={deskripsi}
                onChange={(e) => setDeskripsi(e.target.value)}
                placeholder="Misal: Tema materi, pembicara, atau catatan sesi"
              />
            </div>

            <div>
              <label className="font-bold text-slate-600 block mb-1">Peserta Sasaran</label>
              <div className="flex flex-wrap gap-2">
                {[
                  "Caberawit",
                  "Pra Remaja",
                  "Muda-mudi",
                  "Usia Nikah",
                  "Jama'ah Dewasa",
                  "Belum Diisi",
                ].map((cat) => (
                  <button
                    type="button"
                    key={cat}
                    onClick={() => toggleSasaran(cat)}
                    className={`px-3 py-1 rounded-full border font-bold ${
                      sasaranKategori.includes(cat)
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-600 border-slate-200"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="font-bold text-slate-600 block mb-1">
                  Pengaturan Metode Presensi
                </label>
                <select
                  value={methodPreset}
                  onChange={(e) => {
                    const nextPreset = e.target.value as AttendanceMethodPreset;
                    setMethodPreset(nextPreset);
                    const presetHasFace =
                      ATTENDANCE_METHOD_PRESET_MAP[nextPreset].methods.includes("FACE_RECOGNITION");
                    setFaceApprovedForEvent(presetHasFace && globalFaceApproved);
                  }}
                  className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                >
                  {Object.entries(ATTENDANCE_METHOD_PRESET_MAP).map(([key, val]) => (
                    <option key={key} value={key}>
                      {val.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-600 block mb-1">
                  Status Awal Kegiatan
                </label>
                <select
                  value={initialStatus}
                  onChange={(e) => setInitialStatus(e.target.value as "DRAFT" | "READY" | "ACTIVE")}
                  className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                >
                  <option value="READY">READY — Siap Dilaksanakan</option>
                  <option value="ACTIVE">ACTIVE — Langsung Mulai Presensi</option>
                  <option value="DRAFT">DRAFT — Simpan Sementara</option>
                </select>
              </div>
            </div>

            {selectedCatalogItem?.requiresSpecialApproval && actor.roleLevel !== "SUPERADMIN" && (
              <div className="p-2.5 rounded-lg border border-amber-300 bg-amber-50 space-y-1.5">
                <p className="text-[11px] font-bold text-amber-900">
                  Kegiatan ini ditandai memerlukan persetujuan khusus Superadmin.
                </p>
                <Input
                  value={alasanPermohonan}
                  onChange={(e) => setAlasanPermohonan(e.target.value)}
                  placeholder="Tuliskan alasan permohonan izin kegiatan khusus..."
                  required
                />
              </div>
            )}

            {ATTENDANCE_METHOD_PRESET_MAP[methodPreset].methods.includes("FACE_RECOGNITION") && (
              <div className="p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/70 space-y-1">
                <label className="flex items-center gap-2 font-bold text-indigo-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={faceApprovedForEvent}
                    onChange={(e) => setFaceApprovedForEvent(e.target.checked)}
                  />
                  Aktifkan Metode Scan Wajah (Face Recognition) untuk kegiatan ini
                </label>
                {!globalFaceApproved && (
                  <p className="text-[11px] text-amber-800 font-medium">
                    Catatan: Fitur global Scan Wajah sedang dinonaktifkan oleh Superadmin di pengaturan sistem.
                  </p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setEventDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700 text-white">
                Simpan Kegiatan
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Master Katalog Kegiatan Modal (Super Admin) */}
      <Dialog open={masterDialogOpen} onOpenChange={setMasterDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">
              Master Katalog Kegiatan Berdasarkan Tingkat Organisasi
            </DialogTitle>
            <DialogDescription>
              Kelola katalog resmi untuk tingkat Kelompok, Desa, dan Daerah. Katalog yang sudah dipakai di riwayat tidak dapat dihapus (hanya dinonaktifkan).
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={handleSaveMasterType}
            className="space-y-3 border rounded-xl p-3 bg-slate-50 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
              <Input
                placeholder="Kode (KLP-01)"
                value={masterKode}
                onChange={(e) => setMasterKode(e.target.value)}
                required
              />
              <Input
                className="sm:col-span-2"
                placeholder="Nama Kegiatan"
                value={masterNama}
                onChange={(e) => setMasterNama(e.target.value)}
                required
              />
              <select
                value={masterScope}
                onChange={(e) => setMasterScope(e.target.value as EventScope)}
                className="h-9 rounded-md border border-slate-200 px-2 bg-white font-semibold"
              >
                <option value="KELOMPOK">KELOMPOK</option>
                <option value="DESA">DESA</option>
                <option value="DAERAH">DAERAH</option>
              </select>
              <select
                value={masterKategori}
                onChange={(e) => setMasterKategori(e.target.value as ActivityMainCategory)}
                className="h-9 rounded-md border border-slate-200 px-2 bg-white"
              >
                <option value="PENGAJIAN">PENGAJIAN</option>
                <option value="ORGANISASI">ORGANISASI</option>
                <option value="KEGIATAN_LAINNYA">LAINNYA</option>
              </select>
              <Input
                type="number"
                min={1}
                placeholder="Urutan"
                value={masterUrutan}
                onChange={(e) => setMasterUrutan(Number(e.target.value) || 1)}
                title="Urutan Dropdown"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5 items-center">
                <span className="font-bold text-slate-600">Metode:</span>
                {(["MANUAL", "RFID", "FACE_RECOGNITION"] as AttendanceMethod[]).map((m) => (
                  <button
                    type="button"
                    key={m}
                    onClick={() => toggleMasterMethod(m)}
                    className={`px-2 py-0.5 rounded border font-mono text-[10px] ${
                      masterMethods.includes(m)
                        ? "bg-slate-900 text-white border-slate-900"
                        : "bg-white text-slate-600"
                    }`}
                  >
                    {m}
                  </button>
                ))}
                <label className="ml-2 flex items-center gap-1 font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={masterRequiresApproval}
                    onChange={(e) => setMasterRequiresApproval(e.target.checked)}
                  />
                  Perlu Approval Khusus
                </label>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-bold">Toleransi:</span>
                <Input
                  type="number"
                  className="w-16 h-8"
                  value={masterToleransi}
                  onChange={(e) => setMasterToleransi(Number(e.target.value) || 0)}
                />
                <Button type="submit" size="sm" className="gap-1 bg-emerald-600 text-white">
                  <Plus className="h-3.5 w-3.5" /> {masterId ? "Update" : "Tambah"}
                </Button>
              </div>
            </div>
          </form>

          <div className="flex gap-1.5 text-xs">
            {(["ALL", "KELOMPOK", "DESA", "DAERAH"] as const).map((sc) => (
              <Button
                key={sc}
                type="button"
                size="sm"
                variant={masterFilterScope === sc ? "default" : "outline"}
                className="h-7 text-[11px]"
                onClick={() => setMasterFilterScope(sc)}
              >
                {sc === "ALL" ? `Semua (${allCatalogItems.length})` : sc}
              </Button>
            ))}
          </div>

          <div className="space-y-1.5 max-h-72 overflow-y-auto">
            {displayedCatalogs.map((item: MasterActivityType) => (
              <div
                key={item.id}
                className="flex items-center justify-between border rounded-xl px-3 py-2 text-xs bg-white"
              >
                <div>
                  <Badge variant="outline" className="mr-1.5 text-[9px] font-bold">
                    {item.tingkatOrganisasi}
                  </Badge>
                  <span className="font-mono text-[10px] text-slate-400 mr-2">
                    #{item.urutan} {item.kode}
                  </span>
                  <strong className="text-slate-800">{item.nama}</strong>
                  {item.requiresSpecialApproval && (
                    <Badge className="ml-1.5 text-[9px] bg-amber-100 text-amber-800">
                      Approval Khusus
                    </Badge>
                  )}
                  {!item.isActive && (
                    <Badge variant="destructive" className="ml-1 text-[9px]">
                      Nonaktif
                    </Badge>
                  )}
                </div>
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[10px]"
                    onClick={() => {
                      setMasterId(item.id);
                      setMasterKode(item.kode);
                      setMasterNama(item.nama);
                      setMasterScope(item.tingkatOrganisasi);
                      setMasterKategori(item.kategori);
                      setMasterUrutan(item.urutan ?? 1);
                      setMasterToleransi(item.defaultToleransiMenit);
                      setMasterMethods(item.allowedMethods);
                      setMasterRequiresApproval(Boolean(item.requiresSpecialApproval));
                      setMasterActive(item.isActive);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[10px]"
                    onClick={() => {
                      saveActivityType(actor, {
                        ...item,
                        isActive: !item.isActive,
                      });
                      onRefresh();
                    }}
                  >
                    {item.isActive ? "Nonaktifkan" : "Aktifkan"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 text-[10px] text-rose-600 hover:bg-rose-50"
                    onClick={() => handleDeleteMasterType(item)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

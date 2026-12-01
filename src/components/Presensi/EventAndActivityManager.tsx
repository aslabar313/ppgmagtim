import React, { useState } from "react";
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
import { CalendarPlus, CheckCircle2, Lock, Plus, Settings2, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  changeEventStatus,
  completeEventAndFinalizeAlpa,
  createOrUpdateEvent,
  getPresensiStore,
  listActivityTypes,
  resolveEventTargetParticipants,
  saveActivityType,
} from "@/lib/presensi/presensiService";
import type { PresensiActor } from "@/lib/presensi/rbac";
import {
  ACTIVITY_CATEGORY_LABELS,
  ATTENDANCE_METHOD_PRESET_MAP,
  EVENT_STATUS_LABELS,
  type ActivityMainCategory,
  type AttendanceDevice,
  type AttendanceEvent,
  type AttendanceMethod,
  type AttendanceMethodPreset,
  type EventScope,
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

export function EventAndActivityManager({
  actor,
  events,
  devices,
  selectedEventId,
  onSelectEvent,
  onRefresh,
}: EventAndActivityManagerProps) {
  const jamaahStore = getJamaahStore();
  const activityTypes = listActivityTypes(true);
  const activeActivityTypes = activityTypes.filter((a) => a.isActive);

  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | undefined>(undefined);
  const [namaKegiatan, setNamaKegiatan] = useState("");
  const [activityTypeId, setActivityTypeId] = useState(activeActivityTypes[0]?.id || "");
  const [deskripsi, setDeskripsi] = useState("");
  const [tanggal, setTanggal] = useState(() => getJakartaTodayIso());
  const [waktuMulai, setWaktuMulai] = useState("16:00");
  const [waktuSelesai, setWaktuSelesai] = useState("17:30");
  const [toleransiMenit, setToleransiMenit] = useState(10);
  const [lokasi, setLokasi] = useState("");
  const [cakupan, setCakupan] = useState<EventScope>(
    actor.roleLevel === "ADMIN_KELOMPOK"
      ? "KELOMPOK"
      : actor.roleLevel === "ADMIN_DESA"
        ? "DESA"
        : "KELOMPOK",
  );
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
  const [methodPreset, setMethodPreset] = useState<AttendanceMethodPreset>("MANUAL_RFID");
  const [faceApprovedForEvent, setFaceApprovedForEvent] = useState(false);
  const globalFaceApproved = getPresensiStore().config.faceRecognitionGlobalApproved;

  // Master Jenis Kegiatan modal (Super Admin)
  const [masterDialogOpen, setMasterDialogOpen] = useState(false);
  const [masterId, setMasterId] = useState<string | undefined>(undefined);
  const [masterKode, setMasterKode] = useState("");
  const [masterNama, setMasterNama] = useState("");
  const [masterKategori, setMasterKategori] = useState<ActivityMainCategory>("PENGAJIAN");
  const [masterToleransi, setMasterToleransi] = useState(10);
  const [masterMethods, setMasterMethods] = useState<AttendanceMethod[]>(["MANUAL", "RFID"]);
  const [masterActive, setMasterActive] = useState(true);

  const openNewEventDialog = () => {
    setEditingEventId(undefined);
    const defaultType = activeActivityTypes[0];
    setNamaKegiatan("");
    setActivityTypeId(defaultType?.id || "");
    setDeskripsi("");
    setTanggal(getJakartaTodayIso());
    setWaktuMulai("16:00");
    setWaktuSelesai("17:30");
    setToleransiMenit(defaultType?.defaultToleransiMenit ?? 10);
    setLokasi("");
    setCakupan(
      actor.roleLevel === "ADMIN_KELOMPOK"
        ? "KELOMPOK"
        : actor.roleLevel === "ADMIN_DESA"
          ? "DESA"
          : "KELOMPOK",
    );
    setMethodPreset("MANUAL_RFID");
    setFaceApprovedForEvent(false);
    setEventDialogOpen(true);
  };

  const openEditEventDialog = (evt: AttendanceEvent) => {
    setEditingEventId(evt.id);
    setNamaKegiatan(evt.namaKegiatan);
    setActivityTypeId(evt.activityTypeId);
    setDeskripsi(evt.deskripsi);
    setTanggal(evt.tanggal);
    setWaktuMulai(evt.waktuMulai);
    setWaktuSelesai(evt.waktuSelesai);
    setToleransiMenit(evt.toleransiMenit);
    setLokasi(evt.lokasi);
    setCakupan(evt.cakupan);
    setDesaName(evt.desaName || jamaahStore.desas[0]?.nama || "");
    setKelompokName(evt.kelompokName || jamaahStore.kelompoks[0]?.namaKelompok || "");
    setPenanggungJawab(evt.penanggungJawab);
    setSasaranKategori(evt.sasaranKategori);
    setMethodPreset(evt.methodPreset);
    setFaceApprovedForEvent(evt.faceRecognitionApproved);
    setEventDialogOpen(true);
  };

  const handleSaveEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!namaKegiatan.trim()) {
      toast.error("Nama kegiatan wajib diisi.");
      return;
    }
    const res = createOrUpdateEvent(actor, {
      id: editingEventId,
      namaKegiatan,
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
      faceRecognitionApproved: faceApprovedForEvent,
      allowedDeviceIds: devices.filter((d) => d.isActive).map((d) => d.id),
    });

    if (!res.ok || !res.data) {
      toast.error(res.error || "Gagal menyimpan kegiatan.");
      return;
    }
    toast.success(`Kegiatan '${res.data.namaKegiatan}' berhasil disimpan.`);
    setEventDialogOpen(false);
    onSelectEvent(res.data.id);
    onRefresh();
  };

  const handleFinalizeEvent = (evt: AttendanceEvent) => {
    const res = completeEventAndFinalizeAlpa(actor, evt.id);
    if (!res.ok) {
      toast.error(res.error || "Gagal menutup kegiatan.");
      return;
    }
    toast.success(
      `Kegiatan '${evt.namaKegiatan}' ditutup (COMPLETED). ${res.finalizedAlpaCount || 0} peserta belum presensi ditandai ALPA.`,
    );
    onRefresh();
  };

  const handleSaveMasterType = (e: React.FormEvent) => {
    e.preventDefault();
    const res = saveActivityType(actor, {
      id: masterId,
      kode: masterKode,
      nama: masterNama,
      kategori: masterKategori,
      butuhPresensi: true,
      allowedMethods: masterMethods,
      defaultToleransiMenit: masterToleransi,
      isActive: masterActive,
    });
    if (!res.ok || !res.data) {
      toast.error(res.error || "Gagal menyimpan Master Jenis Kegiatan.");
      return;
    }
    toast.success(`Jenis kegiatan '${res.data.nama}' disimpan.`);
    setMasterId(undefined);
    setMasterKode("");
    setMasterNama("");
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-2xl p-4">
        <div>
          <h3 className="text-sm font-black text-slate-800">
            Manajemen Kegiatan & Metode Presensi
          </h3>
          <p className="text-xs text-slate-500">
            Pilih kegiatan aktif atau buat jadwal baru dengan pengaturan metode Manual, RFID, atau
            Face Recognition.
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
              Master Jenis Kegiatan
            </Button>
          )}
          {actor.permissions.canManageEvents && (
            <Button
              type="button"
              onClick={openNewEventDialog}
              className="rounded-xl text-xs font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <CalendarPlus className="h-3.5 w-3.5" />
              Buat Kegiatan
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {events.map((evt) => {
          const isSelected = evt.id === selectedEventId;
          const targetCount = resolveEventTargetParticipants(evt).length;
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
                        evt.status === "COMPLETED"
                          ? "bg-slate-200 text-slate-700"
                          : evt.status === "CANCELLED"
                            ? "bg-rose-100 text-rose-700"
                            : "bg-emerald-100 text-emerald-800"
                      }`}
                    >
                      {EVENT_STATUS_LABELS[evt.status]}
                    </Badge>
                    <CardTitle className="text-sm font-black text-slate-800">
                      {evt.namaKegiatan}
                    </CardTitle>
                    <p className="text-[11px] text-slate-500">
                      {evt.jenisKegiatanNama} • {evt.tanggal} ({evt.waktuMulai}–{evt.waktuSelesai},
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
                      <Lock className="h-2.5 w-2.5" /> Face Gated
                    </Badge>
                  )}
                </div>

                {actor.permissions.canManageEvents && (
                  <div className="flex flex-wrap gap-1.5 pt-1" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px] rounded-lg"
                      onClick={() => openEditEventDialog(evt)}
                    >
                      <SlidersHorizontal className="h-3 w-3 mr-1" /> Edit / Metode
                    </Button>
                    {evt.status !== "COMPLETED" && evt.status !== "CANCELLED" && (
                      <>
                        {evt.status === "SCHEDULED" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-[11px] rounded-lg"
                            onClick={() => {
                              changeEventStatus(actor, evt.id, "OPEN");
                              onRefresh();
                            }}
                          >
                            Buka Sesi
                          </Button>
                        )}
                        <Button
                          size="sm"
                          className="h-7 text-[11px] rounded-lg bg-slate-900 text-white hover:bg-slate-800"
                          onClick={() => handleFinalizeEvent(evt)}
                        >
                          Tutup & Finalisasi ALPA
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

      {/* Create / Edit Event Modal */}
      <Dialog open={eventDialogOpen} onOpenChange={setEventDialogOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">
              {editingEventId ? "Ubah Pengaturan Kegiatan" : "Buat Kegiatan Baru"}
            </DialogTitle>
            <DialogDescription>
              Konfigurasikan jenis kegiatan, jadwal, sasaran wilayah, dan kombinasi metode presensi.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveEvent} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-600 block mb-1">Nama Kegiatan</label>
                <Input
                  value={namaKegiatan}
                  onChange={(e) => setNamaKegiatan(e.target.value)}
                  placeholder="Contoh: Pengajian Rutin Caberawit"
                  required
                />
              </div>
              <div>
                <label className="font-bold text-slate-600 block mb-1">Master Jenis Kegiatan</label>
                <select
                  value={activityTypeId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setActivityTypeId(id);
                    const found = activeActivityTypes.find((a) => a.id === id);
                    if (found) setToleransiMenit(found.defaultToleransiMenit);
                  }}
                  className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                >
                  {activeActivityTypes.map((a) => (
                    <option key={a.id} value={a.id}>
                      [{ACTIVITY_CATEGORY_LABELS[a.kategori]}] {a.nama}
                    </option>
                  ))}
                </select>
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

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="font-bold text-slate-600 block mb-1">Cakupan</label>
                <select
                  value={cakupan}
                  onChange={(e) => setCakupan(e.target.value as EventScope)}
                  className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                >
                  {(actor.roleLevel === "SUPERADMIN" || actor.roleLevel === "ADMIN_DAERAH") && (
                    <option value="DAERAH">DAERAH</option>
                  )}
                  {actor.roleLevel !== "ADMIN_KELOMPOK" && <option value="DESA">DESA</option>}
                  <option value="KELOMPOK">KELOMPOK</option>
                </select>
              </div>
              {cakupan === "DESA" && (
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Desa</label>
                  <select
                    value={desaName}
                    onChange={(e) => setDesaName(e.target.value)}
                    disabled={actor.roleLevel === "ADMIN_DESA"}
                    className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                  >
                    {jamaahStore.desas.map((d) => (
                      <option key={d.id} value={d.nama}>
                        {d.nama}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {cakupan === "KELOMPOK" && (
                <div>
                  <label className="font-bold text-slate-600 block mb-1">Kelompok</label>
                  <select
                    value={kelompokName}
                    onChange={(e) => setKelompokName(e.target.value)}
                    disabled={actor.roleLevel === "ADMIN_KELOMPOK"}
                    className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                  >
                    {jamaahStore.kelompoks.map((k) => (
                      <option key={k.id} value={k.namaKelompok}>
                        {k.namaKelompok}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="font-bold text-slate-600 block mb-1">Lokasi</label>
                <Input
                  value={lokasi}
                  onChange={(e) => setLokasi(e.target.value)}
                  placeholder="Masjid / Aula"
                />
              </div>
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
                  if (presetHasFace && globalFaceApproved) {
                    setFaceApprovedForEvent(true);
                  } else if (!presetHasFace) {
                    setFaceApprovedForEvent(false);
                  }
                }}
                className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
              >
                {Object.entries(ATTENDANCE_METHOD_PRESET_MAP).map(([key, val]) => (
                  <option key={key} value={key}>
                    {val.label}
                  </option>
                ))}
              </select>

              {ATTENDANCE_METHOD_PRESET_MAP[methodPreset].methods.includes("FACE_RECOGNITION") && (
                <div className="mt-2 p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/70 space-y-1">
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
                      Catatan: Super Admin perlu mengaktifkan persetujuan global Scan Wajah di tab{" "}
                      <strong>Presensi Scan Wajah</strong> agar kamera pemindai terbuka.
                    </p>
                  )}
                </div>
              )}
            </div>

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

      {/* Master Jenis Kegiatan Modal (Super Admin) */}
      <Dialog open={masterDialogOpen} onOpenChange={setMasterDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">
              Master Jenis Pengajian & Kegiatan (Super Admin)
            </DialogTitle>
            <DialogDescription>
              Kelola daftar jenis kegiatan yang dapat dipilih saat pembuatan jadwal presensi.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={handleSaveMasterType}
            className="space-y-3 border rounded-xl p-3 bg-slate-50 text-xs"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <Input
                placeholder="Kode (PGJ-01)"
                value={masterKode}
                onChange={(e) => setMasterKode(e.target.value)}
                required
              />
              <Input
                className="sm:col-span-2"
                placeholder="Nama Jenis Kegiatan"
                value={masterNama}
                onChange={(e) => setMasterNama(e.target.value)}
                required
              />
              <select
                value={masterKategori}
                onChange={(e) => setMasterKategori(e.target.value as ActivityMainCategory)}
                className="h-9 rounded-md border border-slate-200 px-2 bg-white"
              >
                <option value="PENGAJIAN">PENGAJIAN</option>
                <option value="ORGANISASI">ORGANISASI</option>
                <option value="KEGIATAN_LAINNYA">KEGIATAN LAINNYA</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5 items-center">
                <span className="font-bold text-slate-600">Metode Diizinkan:</span>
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
                  <Plus className="h-3.5 w-3.5" /> Simpan
                </Button>
              </div>
            </div>
          </form>

          <div className="space-y-1.5 max-h-72 overflow-y-auto">
            {activityTypes.map((item: MasterActivityType) => (
              <div
                key={item.id}
                className="flex items-center justify-between border rounded-xl px-3 py-2 text-xs bg-white"
              >
                <div>
                  <span className="font-mono text-[10px] text-slate-400 mr-2">{item.kode}</span>
                  <strong className="text-slate-800">{item.nama}</strong>
                  <Badge variant="outline" className="ml-2 text-[9px]">
                    {item.kategori}
                  </Badge>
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
                      setMasterKategori(item.kategori);
                      setMasterToleransi(item.defaultToleransiMenit);
                      setMasterMethods(item.allowedMethods);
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
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

import React, { useEffect, useRef, useState } from "react";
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
  AlertTriangle,
  CheckCircle2,
  Cpu,
  CreditCard,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Wifi,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { syncAttendanceTransactionToServer } from "@/lib/presensi/presensiClient";
import {
  getEnrichedParticipantsPool,
  processRfidScan,
  registerRfidCard,
  replaceRfidCard,
  revokeRfidCard,
  rollbackLocalTransaction,
  saveAttendanceDevice,
} from "@/lib/presensi/presensiService";
import { canActorAccessKelompok, type PresensiActor } from "@/lib/presensi/rbac";
import type {
  AttendanceDevice,
  AttendanceEvent,
  DeviceKind,
  EventScope,
  RfidCardRecord,
  RfidScanLog,
} from "@/lib/presensi/types";

interface RfidTerminalAndCardsViewProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  devices: AttendanceDevice[];
  cards: RfidCardRecord[];
  scanLogs: RfidScanLog[];
  isOffline: boolean;
  onRefresh: () => void;
}

export function RfidTerminalAndCardsView({
  actor,
  event,
  devices,
  cards,
  scanLogs,
  isOffline,
  onRefresh,
}: RfidTerminalAndCardsViewProps) {
  const jamaahStore = getJamaahStore();
  const [selectedDeviceId, setSelectedDeviceId] = useState(
    devices.find((d) => d.jenisPerangkat.startsWith("RFID") && d.isActive)?.id ||
      devices[0]?.id ||
      "",
  );
  const [uidInput, setUidInput] = useState("");
  const [lastResult, setLastResult] = useState<{
    status: "SUCCESS" | "DUPLICATE" | "ERROR";
    message: string;
    unregisteredUid?: string;
  } | null>(null);
  const usbInputRef = useRef<HTMLInputElement>(null);

  // Register / Link Card Dialog
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [cardUidToRegister, setCardUidToRegister] = useState("");
  const [selectedParticipantId, setSelectedParticipantId] = useState("");
  const [cardNotes, setCardNotes] = useState("");

  // Replace Card Dialog
  const [replaceDialogOpen, setReplaceDialogOpen] = useState(false);
  const [oldCardToReplace, setOldCardToReplace] = useState<RfidCardRecord | null>(null);
  const [replacementUid, setReplacementUid] = useState("");
  const [markAsLost, setMarkAsLost] = useState(true);

  // Device Management Dialog
  const [deviceDialogOpen, setDeviceDialogOpen] = useState(false);
  const [devCode, setDevCode] = useState("");
  const [devName, setDevName] = useState("");
  const [devKind, setDevKind] = useState<DeviceKind>("RFID_USB");
  const [devLocation, setDevLocation] = useState("");

  // Subscribe to server-validated Supabase Realtime RFID broadcast
  useEffect(() => {
    if (!event) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel("rfid-scans")
        .on("broadcast", { event: "scan" }, async ({ payload }) => {
          const p = payload as {
            uid?: string;
            deviceId?: string;
            eventId?: string | null;
            validatedByServer?: boolean;
          };
          if (!p?.uid || !p.validatedByServer) return;
          if (p.eventId && p.eventId !== event.id) return;

          const res = processRfidScan(actor, {
            cardUid: p.uid,
            eventId: event.id,
            deviceId: p.deviceId || selectedDeviceId,
            isOffline,
          });
          if (res.ok && res.transaction) {
            const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
            if (!syncRes.ok && !syncRes.offline) {
              rollbackLocalTransaction(res.transaction.idempotencyKey);
              const errMsg = syncRes.error || "Gagal menyimpan presensi RFID ke database.";
              setLastResult({ status: "ERROR", message: errMsg });
              toast.error(errMsg);
              onRefresh();
              return;
            }
          }
          handleScanOutcome(res);
          onRefresh();
        })
        .subscribe();
    } catch {
      // Realtime optional when offline
    }

    return () => {
      if (channel) {
        supabase.removeChannel(channel).catch(() => undefined);
      }
    };
  }, [actor, event?.id, isOffline, selectedDeviceId]);

  const handleScanOutcome = (res: ReturnType<typeof processRfidScan>) => {
    if (res.ok) {
      setLastResult({ status: "SUCCESS", message: res.message });
      toast.success(res.message);
    } else if (res.resultStatus === "DUPLICATE_REJECTED") {
      setLastResult({ status: "DUPLICATE", message: res.message });
      toast.warning(res.message);
    } else {
      setLastResult({
        status: "ERROR",
        message: res.message,
        unregisteredUid: res.unregisteredUid,
      });
      toast.error(res.message);
    }
  };

  const handleManualRfidSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event || !uidInput.trim()) return;
    const res = processRfidScan(actor, {
      cardUid: uidInput.trim(),
      eventId: event.id,
      deviceId: selectedDeviceId,
      isOffline,
    });
    setUidInput("");
    if (res.ok && res.transaction) {
      const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
      if (!syncRes.ok && !syncRes.offline) {
        rollbackLocalTransaction(res.transaction.idempotencyKey);
        const errMsg = syncRes.error || "Gagal menyimpan presensi RFID ke database.";
        setLastResult({ status: "ERROR", message: errMsg });
        toast.error(errMsg);
        onRefresh();
        usbInputRef.current?.focus();
        return;
      }
    }
    handleScanOutcome(res);
    onRefresh();
    usbInputRef.current?.focus();
  };

  const handleRegisterCard = (e: React.FormEvent) => {
    e.preventDefault();
    const res = registerRfidCard(actor, {
      cardUid: cardUidToRegister,
      generusId: selectedParticipantId,
      notes: cardNotes,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menautkan kartu RFID.");
      return;
    }
    toast.success("Kartu RFID berhasil didaftarkan & ditautkan.");
    setCardDialogOpen(false);
    setCardUidToRegister("");
    setSelectedParticipantId("");
    setCardNotes("");
    onRefresh();
  };

  const handleReplaceCardSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldCardToReplace) return;
    const res = replaceRfidCard(actor, {
      oldCardId: oldCardToReplace.id,
      newCardUid: replacementUid,
      markOldAsLost: markAsLost,
      reason: markAsLost ? "Kartu lama hilang" : "Penggantian kartu",
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengganti kartu.");
      return;
    }
    toast.success("Kartu berhasil diganti dan kartu lama dinonaktifkan.");
    setReplaceDialogOpen(false);
    setReplacementUid("");
    onRefresh();
  };

  const handleSaveDevice = (e: React.FormEvent) => {
    e.preventDefault();
    const cakupan: EventScope =
      actor.roleLevel === "ADMIN_DESA"
        ? "DESA"
        : actor.roleLevel === "ADMIN_KELOMPOK"
          ? "KELOMPOK"
          : "DAERAH";
    const res = saveAttendanceDevice(actor, {
      deviceCode: devCode,
      namaPerangkat: devName,
      jenisPerangkat: devKind,
      lokasi: devLocation,
      cakupan,
      desaName: actor.desaName,
      kelompokName: actor.kelompokName,
      isActive: true,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan perangkat.");
      return;
    }
    toast.success("Perangkat pembaca RFID berhasil ditambahkan.");
    setDeviceDialogOpen(false);
    setDevCode("");
    setDevName("");
    setDevLocation("");
    onRefresh();
  };

  const allParticipants = getEnrichedParticipantsPool();
  const scopedParticipants = allParticipants.filter(
    (j) =>
      (j.statusJamaah === "Aktif" || !j.statusJamaah) &&
      canActorAccessKelompok(actor, j.namaKelompok),
  );
  const participantMap = new Map(allParticipants.map((j) => [j.id, j]));

  return (
    <div className="space-y-5">
      {/* Terminal Scan RFID */}
      <Card className="rounded-2xl border-indigo-200 bg-indigo-50/30">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-indigo-600" />
                Terminal Scan RFID Terpadu
              </CardTitle>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Mendukung USB HID Reader, Network Reader, & Gateway IoT (`/api/rfid-scan`
                terautentikasi env server).
              </p>
            </div>
            <Badge variant="outline" className="font-mono text-[10px] bg-white">
              {event ? `Kegiatan: ${event.namaKegiatan}` : "Belum ada kegiatan dipilih"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {!event ? (
            <div className="text-xs text-slate-500">
              Pilih kegiatan yang mengaktifkan metode RFID terlebih dahulu.
            </div>
          ) : !event.enabledMethods.includes("RFID") ? (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Metode RFID tidak aktif pada kegiatan <strong>{event.namaKegiatan}</strong>. Aktifkan
              di Manajemen Kegiatan atau gunakan Input Manual.
            </div>
          ) : (
            <form
              onSubmit={handleManualRfidSubmit}
              className="grid grid-cols-1 sm:grid-cols-3 gap-2"
            >
              <select
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 px-3 text-xs bg-white font-semibold"
              >
                {devices
                  .filter((d) => d.jenisPerangkat.startsWith("RFID") && d.isActive)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.namaPerangkat} ({d.deviceCode})
                    </option>
                  ))}
              </select>
              <Input
                ref={usbInputRef}
                value={uidInput}
                onChange={(e) => setUidInput(e.target.value)}
                placeholder="Tempelkan kartu ke USB Reader / masukkan UID..."
                className="rounded-xl text-xs bg-white font-mono"
              />
              <Button
                type="submit"
                className="rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                Validasi & Catat Scan
              </Button>
            </form>
          )}

          {lastResult && (
            <div
              className={`rounded-xl p-3 text-xs flex flex-wrap items-center justify-between gap-2 border ${
                lastResult.status === "SUCCESS"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : lastResult.status === "DUPLICATE"
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-rose-50 border-rose-200 text-rose-800"
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                {lastResult.status === "SUCCESS" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : lastResult.status === "DUPLICATE" ? (
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{lastResult.message}</span>
              </div>
              {lastResult.unregisteredUid && actor.permissions.canManageRfidCards && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] bg-white"
                  onClick={() => {
                    setCardUidToRegister(lastResult.unregisteredUid || "");
                    setCardDialogOpen(true);
                  }}
                >
                  <Link2 className="h-3 w-3 mr-1" /> Daftarkan Kartu Ini
                </Button>
              )}
            </div>
          )}

          {/* Riwayat Scan Terbaru */}
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-black text-slate-600 mb-2">
              Log Pemindaian RFID & Deteksi Duplikasi / Kartu Tak Terdaftar
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto text-[11px]">
              {scanLogs.length === 0 ? (
                <div className="text-slate-400">Belum ada log scan RFID.</div>
              ) : (
                scanLogs.slice(0, 10).map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1"
                  >
                    <div>
                      <span className="font-mono font-bold text-slate-700 mr-2">{log.cardUid}</span>
                      <span className="text-slate-600">{log.message}</span>
                    </div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] font-mono ${
                        log.result === "SUCCESS"
                          ? "text-emerald-700 border-emerald-300"
                          : log.result === "DUPLICATE_REJECTED"
                            ? "text-amber-700 border-amber-300"
                            : "text-rose-700 border-rose-300"
                      }`}
                    >
                      {log.result}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Manajemen Kartu RFID & Perangkat Pembaca */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-black text-slate-800">
              Manajemen Kartu RFID Peserta ({cards.length})
            </CardTitle>
            {actor.permissions.canManageRfidCards && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px] gap-1"
                onClick={() => {
                  setCardUidToRegister("");
                  setCardDialogOpen(true);
                }}
              >
                <Plus className="h-3 w-3" /> Registrasi Kartu
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
            {cards.map((c) => {
              const participant = participantMap.get(c.generusId);
              if (participant && !canActorAccessKelompok(actor, participant.namaKelompok)) {
                return null;
              }
              return (
                <div
                  key={c.id}
                  className="border rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 bg-white"
                >
                  <div>
                    <div className="font-bold text-slate-800">
                      {participant?.namaLengkap || c.generusId}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      UID: {c.cardUid} • {participant?.namaKelompok || "-"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      className={`text-[9px] ${
                        c.status === "ACTIVE"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {c.status}
                    </Badge>
                    {c.status === "ACTIVE" && actor.permissions.canManageRfidCards && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px]"
                          onClick={() => {
                            setOldCardToReplace(c);
                            setReplaceDialogOpen(true);
                          }}
                        >
                          <RefreshCw className="h-2.5 w-2.5 mr-1" /> Ganti
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px] text-rose-700 border-rose-200"
                          onClick={() => {
                            revokeRfidCard(actor, c.id, "LOST", "Dilaporkan hilang");
                            toast.success("Kartu ditandai HILANG & dinonaktifkan.");
                            onRefresh();
                          }}
                        >
                          Hilang
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-slate-600" />
              Perangkat Integrasi Presensi ({devices.length})
            </CardTitle>
            {actor.permissions.canManageDevices && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px] gap-1"
                onClick={() => setDeviceDialogOpen(true)}
              >
                <Plus className="h-3 w-3" /> Tambah Perangkat
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
            {devices.map((d) => (
              <div
                key={d.id}
                className="border rounded-xl p-2.5 flex items-center justify-between gap-2 bg-white"
              >
                <div>
                  <div className="font-bold text-slate-800">{d.namaPerangkat}</div>
                  <div className="text-[10px] text-slate-500">
                    <span className="font-mono">{d.deviceCode}</span> • {d.jenisPerangkat} •{" "}
                    {d.lokasi}
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className="text-[9px] gap-1 text-emerald-700 border-emerald-200"
                >
                  <Wifi className="h-2.5 w-2.5" /> {d.connectivityStatus}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Register RFID Card Modal */}
      <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Registrasi & Tautkan Kartu RFID</DialogTitle>
            <DialogDescription>
              Satu kartu aktif hanya dapat terhubung ke satu peserta jamaah/generus.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRegisterCard} className="space-y-3 text-xs">
            <div>
              <label className="font-bold block mb-1">UID Kartu RFID</label>
              <Input
                value={cardUidToRegister}
                onChange={(e) => setCardUidToRegister(e.target.value)}
                placeholder="Contoh: 1020309999"
                required
              />
            </div>
            <div>
              <label className="font-bold block mb-1">Pilih Peserta (Database Generus)</label>
              <select
                value={selectedParticipantId}
                onChange={(e) => setSelectedParticipantId(e.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                required
              >
                <option value="">-- Pilih Peserta --</option>
                {scopedParticipants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.namaLengkap} ({p.nisInternal} - {p.namaKelompok})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-bold block mb-1">Catatan (Opsional)</label>
              <Input
                value={cardNotes}
                onChange={(e) => setCardNotes(e.target.value)}
                placeholder="Keterangan pendaftaran kartu"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCardDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" className="bg-indigo-600 text-white">
                Simpan Kartu
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Replace RFID Card Modal */}
      <Dialog open={replaceDialogOpen} onOpenChange={setReplaceDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Ganti Kartu RFID</DialogTitle>
            <DialogDescription>
              Kartu lama ({oldCardToReplace?.cardUid}) akan otomatis dinonaktifkan.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReplaceCardSubmit} className="space-y-3 text-xs">
            <div>
              <label className="font-bold block mb-1">UID Kartu Baru</label>
              <Input
                value={replacementUid}
                onChange={(e) => setReplacementUid(e.target.value)}
                required
              />
            </div>
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={markAsLost}
                onChange={(e) => setMarkAsLost(e.target.checked)}
              />
              Tandai kartu lama sebagai HILANG (LOST)
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReplaceDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" className="bg-slate-900 text-white">
                Ganti Kartu
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Device Modal */}
      <Dialog open={deviceDialogOpen} onOpenChange={setDeviceDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Daftarkan Perangkat Pembaca</DialogTitle>
            <DialogDescription>
              Pisahkan perangkat keras dari aplikasi melalui Device Registry.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveDevice} className="space-y-3 text-xs">
            <Input
              placeholder="Kode Perangkat (mis. RFID-USB-02)"
              value={devCode}
              onChange={(e) => setDevCode(e.target.value)}
              required
            />
            <Input
              placeholder="Nama Perangkat"
              value={devName}
              onChange={(e) => setDevName(e.target.value)}
              required
            />
            <select
              value={devKind}
              onChange={(e) => setDevKind(e.target.value as DeviceKind)}
              className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
            >
              <option value="RFID_USB">RFID Reader USB</option>
              <option value="RFID_NETWORK">RFID Reader Network</option>
              <option value="RFID_GATEWAY">RFID Gateway IoT (ESP32/MCU)</option>
              <option value="CAMERA_LOCAL">Kamera Perangkat</option>
              <option value="CAMERA_EXTERNAL">Kamera Eksternal</option>
              <option value="FACE_TERMINAL">Perangkat Pemroses Face Recognition</option>
            </select>
            <Input
              placeholder="Lokasi Pemasangan"
              value={devLocation}
              onChange={(e) => setDevLocation(e.target.value)}
              required
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDeviceDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" className="bg-emerald-600 text-white">
                Simpan Perangkat
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

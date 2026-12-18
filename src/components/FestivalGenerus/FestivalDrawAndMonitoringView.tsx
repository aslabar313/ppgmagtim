import React, { useState, useMemo } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  CompetitionRound,
  DrawScopeLevel,
  FestivalStoreState,
  FestivalSubPage,
} from "@/lib/festival/types";
import {
  CANONICAL_REGION_NAME,
  type CanonicalFestivalActor,
  canManageDrawSession,
  canPublishDrawResult,
  FESTIVAL_VILLAGE_GROUPS_MAP,
} from "@/lib/festival/festivalAuth";
import {
  cancelDrawSession,
  createOrPrepareDrawSession,
  executeRandomDraw,
  getDrawSessionsView,
  lockDrawParticipantList,
  publishDrawResults,
} from "@/lib/festival/drawEngine";
import { exportPublishedDrawStartList } from "@/lib/festival/reportingEngine";
import {
  sendFestivalMutationToServer,
  type FestivalRealtimeStatus,
} from "@/lib/festival/festivalClient";
import {
  CheckCircle2,
  Download,
  Lock,
  Printer,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Trophy,
  Users,
} from "lucide-react";
import { toast } from "sonner";

interface FestivalDrawAndMonitoringViewProps {
  activeSubPage: Extract<
    FestivalSubPage,
    "pengundian" | "monitoring_draw" | "hasil_pengundian"
  >;
  actor: CanonicalFestivalActor;
  store: FestivalStoreState;
  realtimeStatus: FestivalRealtimeStatus;
  onRefresh: () => void;
  onNavigate: (page: FestivalSubPage) => void;
}

const ROUND_LABELS: Record<CompetitionRound, string> = {
  PRELIMINARY: "Babak Penyisihan (Preliminary)",
  SEMIFINAL: "Babak Semifinal",
  FINAL: "Babak Final",
};

const DRAW_STATUS_COLORS: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700",
  READY: "bg-sky-100 text-sky-800",
  LOCKED: "bg-amber-100 text-amber-900",
  DRAWING: "bg-indigo-100 text-indigo-800 animate-pulse",
  COMPLETED: "bg-purple-100 text-purple-800",
  PUBLISHED: "bg-emerald-600 text-white",
  CANCELLED: "bg-rose-100 text-rose-700",
};

export function FestivalDrawAndMonitoringView({
  activeSubPage,
  actor,
  store,
  realtimeStatus,
  onRefresh,
  onNavigate,
}: FestivalDrawAndMonitoringViewProps) {
  const [selectedCompetitionId, setSelectedCompetitionId] = useState<string>(
    store.competitions[0]?.id || "fg-comp-tahfidz-sd"
  );
  const [selectedRound, setSelectedRound] = useState<CompetitionRound>("PRELIMINARY");
  const [drawScopeLevel, setDrawScopeLevel] = useState<DrawScopeLevel>("DAERAH");
  const [scopeVillage, setScopeVillage] = useState<string>("Desa Selatan");
  const [scopeGroup, setScopeGroup] = useState<string>("Kelompok Karas");
  const [isAnimatingDraw, setIsAnimatingDraw] = useState(false);
  const [cancelReasonInput, setCancelReasonInput] = useState("");
  const [cancellingSessionId, setCancellingSessionId] = useState<string | null>(null);

  // Filters for Hasil Pengundian
  const [resultFilterCompId, setResultFilterCompId] = useState<string>("ALL");
  const [resultFilterVillage, setResultFilterVillage] = useState<string>("Semua");
  const [resultFilterSearch, setResultFilterSearch] = useState<string>("");

  const canManageDraw = canManageDrawSession(actor);
  const canPublish = canPublishDrawResult(actor);

  const allSessionsView = useMemo(
    () =>
      getDrawSessionsView(actor, {
        includeCancelled: activeSubPage === "pengundian",
      }),
    [actor, activeSubPage, store]
  );

  const activeSessionEntry = useMemo(
    () =>
      allSessionsView.find(
        (item) =>
          item.session.competitionId === selectedCompetitionId &&
          item.session.roundLabel === selectedRound &&
          item.session.drawScopeLevel === drawScopeLevel &&
          item.session.status !== "CANCELLED"
      ) || null,
    [allSessionsView, selectedCompetitionId, selectedRound, drawScopeLevel]
  );

  const handlePrepareSession = async () => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "PREPARE_DRAW_SESSION",
        payload: {
          competitionId: selectedCompetitionId,
          roundLabel: selectedRound,
          drawScopeLevel,
          scopeVillageName: drawScopeLevel !== "DAERAH" ? scopeVillage : "Semua",
          scopeGroupName: drawScopeLevel === "KELOMPOK" ? scopeGroup : "Semua",
          markReady: true,
        },
      });
      if (!serverRes.ok && serverRes.error && !serverRes.error.includes("HTTP 401") && !serverRes.error.includes("Offline") && !serverRes.error.includes("Network")) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        createOrPrepareDrawSession(actor, {
          competitionId: selectedCompetitionId,
          roundLabel: selectedRound,
          drawScopeLevel,
          scopeVillageName: drawScopeLevel !== "DAERAH" ? scopeVillage : "Semua",
          scopeGroupName: drawScopeLevel === "KELOMPOK" ? scopeGroup : "Semua",
          markReady: true,
        });
      }
      toast.success("Sesi pengundian siap & daftar peserta tervalidasi.");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyiapkan sesi pengundian.");
    }
  };

  const handleLockParticipants = async (sessionId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "LOCK_DRAW_PARTICIPANTS",
        payload: { sessionId },
      });
      if (!serverRes.ok && serverRes.error && !serverRes.error.includes("HTTP 401") && !serverRes.error.includes("Offline") && !serverRes.error.includes("Network")) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        lockDrawParticipantList(actor, sessionId);
      }
      toast.success("Daftar peserta resmi DIKUNCI dengan hash SHA-256!");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunci peserta.");
    }
  };

  const handleExecuteRandomDraw = async (sessionId: string) => {
    try {
      setIsAnimatingDraw(true);
      await new Promise((resolve) => setTimeout(resolve, 650));

      const serverRes = await sendFestivalMutationToServer({
        action: "EXECUTE_RANDOM_DRAW",
        payload: { sessionId },
      });
      if (!serverRes.ok && serverRes.error && !serverRes.error.includes("HTTP 401") && !serverRes.error.includes("Offline") && !serverRes.error.includes("Network")) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        executeRandomDraw(actor, sessionId);
      }
      toast.success(
        "Pengundian CSPRNG selesai (COMPLETED)! Klik Publikasikan oleh Superadmin untuk mengesahkan urutan resmi."
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menjalankan pengundian.");
    } finally {
      setIsAnimatingDraw(false);
    }
  };

  const handlePublishResult = async (sessionId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer<{ syncedQueueCount?: number }>({
        action: "PUBLISH_DRAW_RESULT",
        payload: { sessionId },
      });
      if (!serverRes.ok && serverRes.error && !serverRes.error.includes("HTTP 401") && !serverRes.error.includes("Offline") && !serverRes.error.includes("Network")) {
        throw new Error(serverRes.error);
      }
      let count = serverRes.data?.syncedQueueCount || 0;
      if (!serverRes.serverSynced) {
        const res = publishDrawResults(actor, sessionId);
        count = res.syncedQueueCount;
      }
      toast.success(
        `HASIL PENGUNDIAN RESMI DIPUBLIKASIKAN! ${count} nomor tampil disinkronkan ke Jadwal & Dashboard Juri.`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mempublikasikan hasil.");
    }
  };

  const handleConfirmCancelDraw = async (sessionId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "CANCEL_DRAW_SESSION",
        payload: { sessionId, reason: cancelReasonInput },
      });
      if (!serverRes.ok && serverRes.error && !serverRes.error.includes("HTTP 401") && !serverRes.error.includes("Offline") && !serverRes.error.includes("Network")) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        cancelDrawSession(actor, { sessionId, reason: cancelReasonInput });
      }
      toast.success("Sesi dibatalkan dengan jejak audit tersimpan. Anda kini dapat menyiapkan undian ulang.");
      setCancellingSessionId(null);
      setCancelReasonInput("");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membatalkan pengundian.");
    }
  };

  if (activeSubPage === "pengundian") {
    const selectedComp = store.competitions.find((c) => c.id === selectedCompetitionId);
    const activeEntries = activeSessionEntry?.entries || [];
    const activeSession = activeSessionEntry?.session || null;

    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <CardHeader className="p-0">
              <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Shuffle className="h-5 w-5 text-emerald-600" />
                Pengundian Nomor Urut Digital (CSPRNG Fisher-Yates & Audit SHA-256)
              </CardTitle>
              <CardDescription className="text-xs text-slate-500">
                Alur wajib: Siapkan Peserta → Kunci Daftar (LOCK) → Eksekusi Undian Acak → Verifikasi & Publikasikan oleh Superadmin.
              </CardDescription>
            </CardHeader>
            <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
              CSPRNG OS Entropy • Anti-Bias Fisher-Yates
            </Badge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Cabang Perlombaan
              </label>
              <select
                value={selectedCompetitionId}
                onChange={(e) => setSelectedCompetitionId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                {store.competitions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.competitionType === "INDIVIDUAL" ? "Individu" : "Beregu"})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Babak / Putaran
              </label>
              <select
                value={selectedRound}
                onChange={(e) => setSelectedRound(e.target.value as CompetitionRound)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="PRELIMINARY">Preliminary (Penyisihan)</option>
                <option value="SEMIFINAL">Semifinal</option>
                <option value="FINAL">Final</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Cakupan Wilayah Undian
              </label>
              <select
                value={drawScopeLevel}
                onChange={(e) => setDrawScopeLevel(e.target.value as DrawScopeLevel)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="DAERAH">Tingkat Daerah ({CANONICAL_REGION_NAME})</option>
                <option value="DESA">Tingkat Desa</option>
                <option value="KELOMPOK">Tingkat Kelompok</option>
              </select>
            </div>

            <div className="flex items-end">
              {canManageDraw ? (
                <Button
                  onClick={handlePrepareSession}
                  disabled={Boolean(activeSession)}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                >
                  <Users className="h-3.5 w-3.5 mr-1.5" />
                  {activeSession ? `Sesi Aktif (${activeSession.status})` : "Siapkan Daftar Undian"}
                </Button>
              ) : (
                <Badge className="w-full justify-center py-2 bg-slate-200 text-slate-700 text-[10px]">
                  Mode Baca Saja ({actor.role})
                </Badge>
              )}
            </div>
          </div>

          {drawScopeLevel !== "DAERAH" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 px-4">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                  Pilih Desa Cakupan
                </label>
                <select
                  value={scopeVillage}
                  onChange={(e) => {
                    const v = e.target.value;
                    setScopeVillage(v);
                    setScopeGroup(FESTIVAL_VILLAGE_GROUPS_MAP[v]?.[0] || "Kelompok Karas");
                  }}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                >
                  {Object.keys(FESTIVAL_VILLAGE_GROUPS_MAP).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              {drawScopeLevel === "KELOMPOK" && (
                <div>
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Pilih Kelompok Cakupan
                  </label>
                  <select
                    value={scopeGroup}
                    onChange={(e) => setScopeGroup(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {(FESTIVAL_VILLAGE_GROUPS_MAP[scopeVillage] || []).map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {activeSession ? (
            <div className="border border-slate-200 rounded-2xl p-5 bg-white space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-black text-slate-900">
                      {activeSession.competitionName} — {ROUND_LABELS[activeSession.roundLabel]}
                    </h3>
                    <Badge
                      className={`text-[10px] font-bold border-none ${
                        DRAW_STATUS_COLORS[activeSession.status] || "bg-slate-100 text-slate-800"
                      }`}
                    >
                      STATUS: {activeSession.status}
                    </Badge>
                    <Badge className="bg-slate-900 text-white text-[10px] font-mono">
                      {activeSession.totalParticipants} {activeSession.entityType === "TEAM" ? "Tim" : "Peserta"}
                    </Badge>
                  </div>
                  <p className="text-[11px] font-mono text-slate-500 mt-1">
                    Snapshot SHA-256: {activeSession.participantSnapshotHash.slice(0, 24)}...
                    {activeSession.resultHash && (
                      <> • Result SHA-256: {activeSession.resultHash.slice(0, 24)}...</>
                    )}
                  </p>
                </div>

                {/* Stage-by-Stage Draw Control Buttons */}
                <div className="flex flex-wrap gap-2">
                  {canManageDraw && (activeSession.status === "DRAFT" || activeSession.status === "READY") && (
                    <Button
                      onClick={() => handleLockParticipants(activeSession.id)}
                      className="bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold rounded-xl"
                    >
                      <Lock className="h-3.5 w-3.5 mr-1.5" />
                      LOCK PARTICIPANT LIST
                    </Button>
                  )}

                  {canManageDraw && activeSession.status === "LOCKED" && (
                    <Button
                      onClick={() => handleExecuteRandomDraw(activeSession.id)}
                      disabled={isAnimatingDraw}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl"
                    >
                      <Shuffle className={`h-3.5 w-3.5 mr-1.5 ${isAnimatingDraw ? "animate-spin" : ""}`} />
                      {isAnimatingDraw ? "Mengundi Secara Kriptografis..." : "Mulai Pengundian Acak"}
                    </Button>
                  )}

                  {activeSession.status === "COMPLETED" && (
                    canPublish ? (
                      <Button
                        onClick={() => handlePublishResult(activeSession.id)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                        PUBLISH RESMI & SINKRON JADWAL
                      </Button>
                    ) : (
                      <Badge className="bg-purple-50 text-purple-800 border border-purple-200 px-3 py-1.5 text-[11px] font-bold">
                        Menunggu Verifikasi & Publikasi Superadmin
                      </Badge>
                    )
                  )}

                  {activeSession.status === "PUBLISHED" && (
                    <Button
                      variant="outline"
                      onClick={() => onNavigate("jadwal_arena")}
                      className="text-xs font-bold rounded-xl border-emerald-300 text-emerald-700"
                    >
                      Lihat Antrean & Jadwal Resmi →
                    </Button>
                  )}

                  {canPublish && activeSession.status !== "CANCELLED" && (
                    <Button
                      variant="outline"
                      onClick={() =>
                        setCancellingSessionId(
                          cancellingSessionId === activeSession.id ? null : activeSession.id
                        )
                      }
                      className="text-xs font-bold rounded-xl border-rose-200 text-rose-700 hover:bg-rose-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1" />
                      Batalkan / Undi Ulang
                    </Button>
                  )}
                </div>
              </div>

              {cancellingSessionId === activeSession.id && (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={cancelReasonInput}
                    onChange={(e) => setCancelReasonInput(e.target.value)}
                    placeholder="Wajib tulis alasan pembatalan / pengulangan undian (min. 5 karakter)..."
                    className="flex-1 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold"
                  />
                  <Button
                    size="sm"
                    onClick={() => handleConfirmCancelDraw(activeSession.id)}
                    className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg"
                  >
                    Konfirmasi Pembatalan Ber-Audit
                  </Button>
                </div>
              )}

              {/* Before draw completion: show locked snapshot; After completion: show CSPRNG drawn sequence */}
              {activeEntries.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                        <th className="py-2 px-3">Urutan Tampil</th>
                        <th className="py-2 px-3">Nomor Peserta</th>
                        <th className="py-2 px-3">Nama Peserta / Regu</th>
                        <th className="py-2 px-3">NIS / Kode</th>
                        <th className="py-2 px-3">Kelompok & Desa</th>
                        <th className="py-2 px-3">Urut Awal Snapshot</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeEntries.map((entry) => (
                        <tr key={entry.id} className="hover:bg-slate-50">
                          <td className="py-2 px-3">
                            <Badge className="bg-emerald-600 text-white font-black text-xs px-2.5">
                              #{entry.drawSequenceNumber}
                            </Badge>
                          </td>
                          <td className="py-2 px-3 font-mono font-bold text-indigo-700">
                            {entry.displayNumber}
                          </td>
                          <td className="py-2 px-3 font-bold text-slate-900">
                            {entry.displayName}
                            {entry.teamMemberNames && entry.teamMemberNames.length > 0 && (
                              <span className="block text-[10px] font-normal text-slate-500">
                                Anggota: {entry.teamMemberNames.join(", ")}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-600">{entry.nis}</td>
                          <td className="py-2 px-3 text-slate-700">
                            {entry.groupName} ({entry.villageName})
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-400">
                            Awal #{entry.initialOrder}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <div className="text-[11px] font-bold text-slate-600 mb-2">
                    Daftar Peserta Terverifikasi dalam Snapshot ({activeSession.participantSnapshot.length} Entri):
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                        <th className="py-2 px-3">No. Awal</th>
                        <th className="py-2 px-3">Nama Peserta / Regu</th>
                        <th className="py-2 px-3">NIS / Kode</th>
                        <th className="py-2 px-3">Kelompok & Desa</th>
                        <th className="py-2 px-3">Status Pendaftaran</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeSession.participantSnapshot.map((item) => (
                        <tr key={item.registrationId}>
                          <td className="py-2 px-3 font-mono text-slate-500">#{item.initialOrder}</td>
                          <td className="py-2 px-3 font-bold text-slate-900">{item.displayName}</td>
                          <td className="py-2 px-3 font-mono text-slate-600">{item.nis}</td>
                          <td className="py-2 px-3 text-slate-700">
                            {item.groupName} ({item.villageName})
                          </td>
                          <td className="py-2 px-3">
                            <Badge className="bg-emerald-50 text-emerald-700 border-none text-[10px]">
                              {item.registrationStatus}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Cryptographic Verification Evidence Card */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-600">
                <div>
                  <strong className="text-slate-800 block">Algoritma & Pengunci:</strong>
                  {activeSession.algorithm} • Kunci: {activeSession.lockedBy || "-"} ({(activeSession.lockedAt || "-").slice(0, 19).replace("T", " ")})
                </div>
                <div>
                  <strong className="text-slate-800 block">Eksekusi Pengundian:</strong>
                  Oleh {activeSession.drawnBy || "-"} ({(activeSession.drawnAt || "-").slice(0, 19).replace("T", " ")})
                </div>
                <div>
                  <strong className="text-slate-800 block">Pengesahan Publikasi:</strong>
                  Superadmin {activeSession.publishedBy || "Belum Publikasi"} ({(activeSession.publishedAt || "-").slice(0, 19).replace("T", " ")})
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center border border-dashed border-slate-300 rounded-2xl text-xs text-slate-500">
              Belum ada sesi pengundian aktif untuk <strong>{selectedComp?.name}</strong> ({ROUND_LABELS[selectedRound]}).
              {canManageDraw && " Klik 'Siapkan Daftar Undian' untuk mengunci daftar peserta tervalidasi."}
            </div>
          )}
        </Card>

        {/* Historical & Other Sessions Overview */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-3">
          <h4 className="text-sm font-bold text-slate-900">
            Riwayat Seluruh Sesi Pengundian (Termasuk Pembatalan Ber-Audit)
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                  <th className="py-2 px-3">Kategori</th>
                  <th className="py-2 px-3">Babak</th>
                  <th className="py-2 px-3">Entri</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Hash Snapshot / Hasil</th>
                  <th className="py-2 px-3">Catatan Audit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {allSessionsView.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-slate-400">
                      Belum ada sesi pengundian tercatat.
                    </td>
                  </tr>
                ) : (
                  allSessionsView.map(({ session }) => (
                    <tr key={session.id}>
                      <td className="py-2 px-3 font-bold text-slate-900">{session.competitionName}</td>
                      <td className="py-2 px-3">{session.roundLabel}</td>
                      <td className="py-2 px-3 font-mono">{session.totalParticipants}</td>
                      <td className="py-2 px-3">
                        <Badge className={`text-[10px] font-bold border-none ${DRAW_STATUS_COLORS[session.status]}`}>
                          {session.status}
                        </Badge>
                      </td>
                      <td className="py-2 px-3 font-mono text-[10px] text-slate-500">
                        {session.participantSnapshotHash.slice(0, 12)} / {session.resultHash ? session.resultHash.slice(0, 12) : "-"}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-600">
                        {session.cancellationReason
                          ? `Dibatalkan oleh ${session.cancelledBy}: ${session.cancellationReason}`
                          : session.publishedBy
                            ? `Disahkan resmi oleh ${session.publishedBy}`
                            : `Dibuat oleh ${session.createdBy}`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "monitoring_draw") {
    const liveSessions = allSessionsView.filter((s) => s.session.status !== "CANCELLED");
    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-slate-900 text-white rounded-2xl p-6 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Radio className="h-5 w-5 text-emerald-400 animate-pulse" />
                <h2 className="text-base font-black tracking-tight">
                  MONITORING LIVE DRAW PENGUNDIAN FESTIVAL GENERUS
                </h2>
              </div>
              <p className="text-xs text-slate-300 mt-1">
                Tampilan real-time tersinkron dengan server Supabase (Read-Only untuk Desa/Kelompok/Observer).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                className={`text-[10px] font-bold ${
                  realtimeStatus === "CONNECTED"
                    ? "bg-emerald-500 text-slate-950"
                    : realtimeStatus === "RECONNECTING"
                      ? "bg-amber-400 text-slate-950"
                      : "bg-slate-700 text-slate-200"
                }`}
              >
                Realtime: {realtimeStatus}
              </Badge>
              <Button
                size="sm"
                variant="outline"
                onClick={onRefresh}
                className="bg-slate-800 border-slate-700 text-white hover:bg-slate-700 text-xs rounded-xl"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1" /> Sinkronkan
              </Button>
            </div>
          </div>

          {liveSessions.length === 0 ? (
            <div className="p-8 text-center rounded-xl bg-slate-800/60 border border-slate-700 text-xs text-slate-300">
              Belum ada sesi pengundian aktif yang berlangsung saat ini. Halaman ini akan otomatis diperbarui ketika admin mengunci daftar atau memulai undian.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {liveSessions.map(({ session, entries }) => (
                <div
                  key={session.id}
                  className="p-4 rounded-2xl bg-slate-800/90 border border-slate-700 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-sm text-white">{session.competitionName}</div>
                      <div className="text-[11px] text-slate-400">
                        {ROUND_LABELS[session.roundLabel]} • {session.totalParticipants} Entri
                      </div>
                    </div>
                    <Badge className={`text-[10px] font-bold border-none ${DRAW_STATUS_COLORS[session.status]}`}>
                      {session.status}
                    </Badge>
                  </div>

                  {entries.length > 0 ? (
                    <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                      {entries.map((e) => (
                        <div
                          key={e.id}
                          className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-700/70 text-xs"
                        >
                          <div className="flex items-center gap-2.5">
                            <span className="h-6 w-6 rounded-lg bg-emerald-500 text-slate-950 font-black flex items-center justify-center text-[11px]">
                              {e.drawSequenceNumber}
                            </span>
                            <div>
                              <div className="font-bold text-white">{e.displayName}</div>
                              <div className="text-[10px] text-slate-400">
                                {e.groupName} ({e.villageName})
                              </div>
                            </div>
                          </div>
                          <span className="font-mono text-[11px] text-emerald-300 font-bold">
                            {e.displayNumber}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl bg-slate-900/70 text-[11px] text-amber-300 flex items-center gap-2">
                      <Sparkles className="h-4 w-4 shrink-0" />
                      Daftar peserta terkunci (SHA-256: {session.participantSnapshotHash.slice(0, 12)}...). Menunggu eksekusi pengundian server!
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    );
  }

  // Default: hasil_pengundian
  const publishedViews = getDrawSessionsView(actor, { onlyPublished: true }).filter(({ session }) => {
    if (resultFilterCompId !== "ALL" && session.competitionId !== resultFilterCompId) return false;
    return true;
  });

  const handlePrintPublishedStartList = (sessionTitle: string, entriesCount: number) => {
    if (typeof window !== "undefined") {
      toast.info(`Menyiapkan cetak ${entriesCount} urutan resmi untuk ${sessionTitle}...`);
      window.print();
    }
  };

  return (
    <div className="space-y-6 text-left animate-fade-in">
      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <CardHeader className="p-0">
            <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
              Dashboard Hasil Pengundian Resmi (PUBLISHED Official Start-List)
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Hanya menampilkan urutan tampil yang telah diverifikasi & dipublikasikan secara resmi oleh Superadmin.
            </CardDescription>
          </CardHeader>
          <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
            {publishedViews.length} Cabang Telah Publikasi Resmi
          </Badge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
          <select
            value={resultFilterCompId}
            onChange={(e) => setResultFilterCompId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            <option value="ALL">Semua Cabang Perlombaan</option>
            {store.competitions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={resultFilterVillage}
            onChange={(e) => setResultFilterVillage(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            <option value="Semua">Semua Desa</option>
            {Object.keys(FESTIVAL_VILLAGE_GROUPS_MAP).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={resultFilterSearch}
            onChange={(e) => setResultFilterSearch(e.target.value)}
            placeholder="Cari Nama, NIS, No. Peserta, atau Kelompok..."
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          />
        </div>

        {publishedViews.length === 0 ? (
          <div className="p-8 text-center border border-dashed border-slate-300 rounded-2xl text-xs text-slate-500">
            Belum ada hasil pengundian berstatus <strong>PUBLISHED</strong>. Pastikan Superadmin mempublikasikan hasil undian di tab Pengundian Nomor Urut.
          </div>
        ) : (
          <div className="space-y-5">
            {publishedViews.map(({ session, entries }) => {
              const filteredEntries = entries.filter((e) => {
                if (resultFilterVillage !== "Semua" && e.villageName !== resultFilterVillage) {
                  return false;
                }
                const q = resultFilterSearch.trim().toLowerCase();
                if (q) {
                  const hay = `${e.displayName} ${e.nis} ${e.displayNumber} ${e.groupName} ${e.villageName}`.toLowerCase();
                  if (!hay.includes(q)) return false;
                }
                return true;
              });

              return (
                <div key={session.id} className="border border-emerald-200 rounded-2xl p-5 bg-emerald-50/20 space-y-3">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Trophy className="h-4 w-4 text-emerald-600" />
                        <h4 className="font-black text-sm text-slate-900">
                          {session.competitionName} — {ROUND_LABELS[session.roundLabel]}
                        </h4>
                        <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
                          PUBLISHED
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Dipublikasikan oleh <strong>{session.publishedBy}</strong> • {(session.publishedAt || "").slice(0, 19).replace("T", " ")} • Result Hash: {session.resultHash?.slice(0, 16)}...
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() =>
                          exportPublishedDrawStartList({
                            competitionName: session.competitionName,
                            roundLabel: session.roundLabel,
                            entries: filteredEntries,
                            publishedBy: session.publishedBy,
                            publishedAt: session.publishedAt,
                            resultHash: session.resultHash,
                            format: "PDF",
                            download: true,
                          })
                        }
                        className="bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold rounded-xl"
                      >
                        <Download className="h-3.5 w-3.5 mr-1" /> Export PDF
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          exportPublishedDrawStartList({
                            competitionName: session.competitionName,
                            roundLabel: session.roundLabel,
                            entries: filteredEntries,
                            publishedBy: session.publishedBy,
                            publishedAt: session.publishedAt,
                            resultHash: session.resultHash,
                            format: "EXCEL",
                            download: true,
                          })
                        }
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold rounded-xl"
                      >
                        <Download className="h-3.5 w-3.5 mr-1" /> Export Excel
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handlePrintPublishedStartList(session.competitionName, filteredEntries.length)}
                        className="text-[11px] font-bold rounded-xl"
                      >
                        <Printer className="h-3.5 w-3.5 mr-1" /> Print
                      </Button>
                    </div>
                  </div>

                  <div className="overflow-x-auto bg-white rounded-xl border border-slate-200">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                          <th className="py-2 px-3">Urut Tampil</th>
                          <th className="py-2 px-3">No. Peserta</th>
                          <th className="py-2 px-3">Nama Peserta / Tim</th>
                          <th className="py-2 px-3">NIS / Kode</th>
                          <th className="py-2 px-3">Kelompok</th>
                          <th className="py-2 px-3">Desa</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredEntries.map((entry) => (
                          <tr key={entry.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-black text-emerald-700">#{entry.drawSequenceNumber}</td>
                            <td className="py-2 px-3 font-mono font-bold text-indigo-700">{entry.displayNumber}</td>
                            <td className="py-2 px-3 font-bold text-slate-900">
                              {entry.displayName}
                              {entry.teamMemberNames?.length ? (
                                <span className="block text-[10px] font-normal text-slate-500">
                                  Anggota: {entry.teamMemberNames.join(", ")}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600">{entry.nis}</td>
                            <td className="py-2 px-3 text-slate-700">{entry.groupName}</td>
                            <td className="py-2 px-3 text-slate-700">{entry.villageName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

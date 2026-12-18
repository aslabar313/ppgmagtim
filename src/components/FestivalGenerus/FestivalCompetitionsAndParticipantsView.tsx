import React, { useMemo, useState } from "react";
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ALL_EDUCATION_LEVELS,
  ArenaCallStatus,
  CompetitionRound,
  EducationLevel,
  FestivalStoreState,
  FestivalSubPage,
  FgCompetition,
  FgContingent,
  FgParticipant,
  FgRegistration,
  RegistrationStatus,
} from "@/lib/festival/types";
import {
  type CanonicalFestivalActor,
  hasFestivalPermission,
} from "@/lib/festival/festivalAuth";
import {
  completeParticipantBiodata,
  createCompetitionRegistration,
  detectScheduleConflicts,
  enrollParticipantFromGenerus,
  generateSafeEntryQrPayload,
  getEligibleGenerusDirectory,
  getFestivalVillageGroupDirectory,
  performQrCheckin,
  registerGenerusToCompetition,
  registerTeamForCompetition,
  removeFestivalRegistration,
  updateArenaParticipantQueue,
  updateCompetitionCategoryConfig,
  updateRegistrationStatus,
} from "@/lib/festival/festivalService";
import { getOfficialCompetitionQueue } from "@/lib/festival/drawEngine";
import { sendFestivalMutationToServer } from "@/lib/festival/festivalClient";
import {
  Trophy,
  Users,
  CheckCircle2,
  MapPin,
  Calendar,
  Plus,
  FileCheck,
  Clock,
  AlertTriangle,
  Palette,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

interface FestivalCompetitionsAndParticipantsViewProps {
  activeSubPage: FestivalSubPage;
  actor: CanonicalFestivalActor;
  store: FestivalStoreState;
  scopedCompetitions: FgCompetition[];
  scopedContingents: FgContingent[];
  scopedParticipants: FgParticipant[];
  scopedRegistrations: FgRegistration[];
  onRefresh: () => void;
}

export function FestivalCompetitionsAndParticipantsView({
  activeSubPage,
  actor,
  store,
  scopedCompetitions,
  scopedContingents,
  scopedParticipants,
  scopedRegistrations,
  onRefresh,
}: FestivalCompetitionsAndParticipantsViewProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("ALL");
  const [selectedGenerusId, setSelectedGenerusId] = useState<string>("");
  const [selectedEduLevel, setSelectedEduLevel] = useState<EducationLevel>("SD 4-6");
  const [selectedRegCompId, setSelectedRegCompId] = useState<string>("fg-comp-tahfidz-sd");
  const [selectedRegPartId, setSelectedRegPartId] = useState<string>("");

  // Hierarchical Org Wizard & Generus Single Source of Truth State
  const orgDirectory = useMemo(() => getFestivalVillageGroupDirectory(actor), [actor]);
  const [wizardEventId, setWizardEventId] = useState<string>(
    store.events[0]?.id || "fg-evt-2026"
  );
  const [wizardVillage, setWizardVillage] = useState<string>(
    actor.villageName !== "Semua" ? actor.villageName : "Semua"
  );
  const [wizardGroup, setWizardGroup] = useState<string>(
    actor.groupName !== "Semua" ? actor.groupName : "Semua"
  );
  const [wizardCompId, setWizardCompId] = useState<string>(
    store.competitions[0]?.id || "fg-comp-tahfidz-sd"
  );
  const [wizardSearch, setWizardSearch] = useState<string>("");
  const [wizardGender, setWizardGender] = useState<"Semua" | "Laki-laki" | "Perempuan">("Semua");
  const [wizardOnlyEligible, setWizardOnlyEligible] = useState<boolean>(false);

  // Team Registration State (configurable min-max members, directly from Master Generus)
  const [teamCompId, setTeamCompId] = useState<string>("fg-comp-cca-sd");
  const [teamNameInput, setTeamNameInput] = useState<string>("");
  const [teamMemberGenerusIds, setTeamMemberGenerusIds] = useState<string[]>([]);
  const [allowCrossGroupTeam, setAllowCrossGroupTeam] = useState<boolean>(true);
  const [qrInputToken, setQrInputToken] = useState<string>("REG-2026-MWR-001");
  const [qrCheckinStatus, setQrCheckinStatus] = useState<"PRESENT" | "LATE" | "ABSENT">("PRESENT");
  const [cameraScanActive, setCameraScanActive] = useState<boolean>(false);

  // Biodata Completion State for Override Enrollments
  const [editingBiodataPartId, setEditingBiodataPartId] = useState<string | null>(null);
  const [editBirthDateInput, setEditBirthDateInput] = useState<string>("");
  const [editBirthPlaceInput, setEditBirthPlaceInput] = useState<string>("");

  const canUseSuperadminOverride = hasFestivalPermission(
    actor,
    "festival.participant.register_without_birth_date"
  );

  // Official Published Queue Filter State
  const [queueCompId, setQueueCompId] = useState<string>("ALL");
  const [queueRound, setQueueRound] = useState<CompetitionRound>("PRELIMINARY");

  const effectiveWizardVillage =
    actor.villageName !== "Semua" ? actor.villageName : wizardVillage;
  const availableWizardGroups = useMemo(() => {
    if (effectiveWizardVillage === "Semua") {
      return orgDirectory.flatMap((v) => v.groups);
    }
    return orgDirectory.find((v) => v.villageName === effectiveWizardVillage)?.groups || [];
  }, [orgDirectory, effectiveWizardVillage]);

  const effectiveWizardGroup =
    actor.groupName !== "Semua"
      ? actor.groupName
      : wizardGroup !== "Semua" && availableWizardGroups.includes(wizardGroup)
        ? wizardGroup
        : "Semua";

  const generusDirectory = useMemo(
    () =>
      getEligibleGenerusDirectory(actor, {
        villageName: effectiveWizardVillage,
        groupName: effectiveWizardGroup,
        competitionId: wizardCompId,
        search: wizardSearch,
        gender: wizardGender,
        onlyEligible: wizardOnlyEligible,
      }),
    [
      actor,
      effectiveWizardVillage,
      effectiveWizardGroup,
      wizardCompId,
      wizardSearch,
      wizardGender,
      wizardOnlyEligible,
      store,
    ]
  );

  const allGenerusDirectoryUnfiltered = useMemo(
    () => getEligibleGenerusDirectory(actor, {}),
    [actor, store]
  );

  const scheduleConflicts = detectScheduleConflicts();

  const handleWizardRegisterGenerus = async (generusId: string, compId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer<{
        registration?: FgRegistration;
      }>({
        action: "REGISTER_GENERUS_TO_COMPETITION",
        payload: { generusId, competitionId: compId },
      });
      if (
        !serverRes.ok &&
        serverRes.error &&
        !serverRes.error.includes("HTTP 401") &&
        !serverRes.error.includes("Offline") &&
        !serverRes.error.includes("Network")
      ) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        registerGenerusToCompetition(actor, {
          generusId,
          competitionId: compId,
        });
      }
      toast.success(
        "Pendaftaran peserta berhasil. Peserta telah masuk dalam daftar Festival Generus. Kelengkapan biodata dapat diperbarui kemudian."
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mendaftarkan Generus ke lomba.");
    }
  };

  const handleSaveBiodataCompletion = async (participantId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "COMPLETE_PARTICIPANT_BIODATA",
        payload: {
          participantId,
          birthDate: editBirthDateInput.trim() || null,
          birthPlace: editBirthPlaceInput.trim() || null,
        },
      });
      if (
        !serverRes.ok &&
        serverRes.error &&
        !serverRes.error.includes("HTTP 401") &&
        !serverRes.error.includes("Offline") &&
        !serverRes.error.includes("Network")
      ) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        completeParticipantBiodata(actor, {
          participantId,
          birthDate: editBirthDateInput.trim() || null,
          birthPlace: editBirthPlaceInput.trim() || null,
        });
      }
      toast.success("Kelengkapan biodata peserta berhasil diperbarui dan diverifikasi ulang.");
      setEditingBiodataPartId(null);
      setEditBirthDateInput("");
      setEditBirthPlaceInput("");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan biodata peserta.");
    }
  };

  const handleRemoveRegistration = async (registrationId: string) => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "REMOVE_REGISTRATION",
        payload: { registrationId },
      });
      if (
        !serverRes.ok &&
        serverRes.error &&
        !serverRes.error.includes("HTTP 401") &&
        !serverRes.error.includes("Offline") &&
        !serverRes.error.includes("Network")
      ) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        removeFestivalRegistration(actor, registrationId);
      }
      toast.success("Pendaftaran berhasil ditarik/dibatalkan.");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menarik pendaftaran.");
    }
  };

  const handleQrCheckinSubmit = () => {
    try {
      const rec = performQrCheckin(actor, {
        qrTokenOrCode: qrInputToken,
        checkinStatus: qrCheckinStatus,
      });
      toast.success(
        `Check-in QR Berhasil! Token '${rec.qrTokenUsed}' tercatat (${rec.checkinStatus}) di ${rec.arenaId}.`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal melakukan QR Check-in.");
    }
  };

  const handleEnrollGenerus = () => {
    if (!selectedGenerusId) {
      toast.error("Pilih santri/generus terlebih dahulu.");
      return;
    }
    try {
      const p = enrollParticipantFromGenerus(
        actor,
        selectedGenerusId,
        undefined,
        selectedEduLevel
      );
      toast.success(
        `Peserta '${p.snapshotFullName}' (${p.snapshotEducationLevel} - ${p.snapshotGroupName}) berhasil didaftarkan!`
      );
      setSelectedGenerusId("");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mendaftarkan peserta.");
    }
  };

  const handleRegisterCompetition = () => {
    if (!selectedRegPartId) {
      toast.error("Pilih peserta untuk didaftarkan ke cabang lomba.");
      return;
    }
    try {
      const reg = createCompetitionRegistration(actor, {
        competitionId: selectedRegCompId,
        participantId: selectedRegPartId,
        teamId: null,
      });
      toast.success(
        `Registrasi lomba berhasil dibuat (${reg.registrationCode} • No. Peserta: ${reg.displayNumber})!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membuat registrasi.");
    }
  };

  const handleRegisterTeam = async () => {
    if (!teamNameInput.trim()) {
      toast.error("Masukkan nama regu/tim Cerdas Cermat.");
      return;
    }
    try {
      const memberGids = Array.from(new Set(teamMemberGenerusIds.filter(Boolean)));
      const serverRes = await sendFestivalMutationToServer<{
        team?: { teamName: string; memberCount: number };
        registration?: FgRegistration;
      }>({
        action: "REGISTER_TEAM",
        payload: {
          competitionId: teamCompId,
          teamName: teamNameInput,
          memberGenerusIds: memberGids,
          allowCrossGroup: canUseSuperadminOverride && allowCrossGroupTeam,
        },
      });
      if (
        !serverRes.ok &&
        serverRes.error &&
        !serverRes.error.includes("HTTP 401") &&
        !serverRes.error.includes("Offline") &&
        !serverRes.error.includes("Network")
      ) {
        throw new Error(serverRes.error);
      }
      if (!serverRes.serverSynced) {
        const team = registerTeamForCompetition(actor, {
          competitionId: teamCompId,
          teamName: teamNameInput,
          memberGenerusIds: memberGids,
          allowCrossGroup: canUseSuperadminOverride && allowCrossGroupTeam,
        });
        createCompetitionRegistration(actor, {
          competitionId: teamCompId,
          participantId: null,
          teamId: team.id,
        });
      }
      toast.success(
        "Pendaftaran peserta berhasil. Peserta telah masuk dalam daftar Festival Generus. Kelengkapan biodata dapat diperbarui kemudian."
      );
      setTeamNameInput("");
      setTeamMemberGenerusIds([]);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mendaftarkan tim beregu.");
    }
  };

  const handleStatusChange = (regId: string, newStatus: RegistrationStatus) => {
    try {
      const updated = updateRegistrationStatus(actor, {
        registrationId: regId,
        newStatus,
      });
      toast.success(`Status registrasi ${updated.registrationCode} diubah ke ${updated.status}.`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengubah status registrasi.");
    }
  };

  const handleQueueCall = async (regId: string, callStatus: ArenaCallStatus, elapsedSeconds?: number) => {
    try {
      const serverRes = await sendFestivalMutationToServer({
        action: "UPDATE_ARENA_QUEUE",
        payload: { registrationId: regId, callStatus, elapsedSeconds },
      });
      if (
        !serverRes.ok &&
        serverRes.error &&
        !serverRes.error.includes("HTTP 401") &&
        !serverRes.error.includes("Offline") &&
        !serverRes.error.includes("Network")
      ) {
        throw new Error(serverRes.error);
      }
      const q = updateArenaParticipantQueue(actor, {
        registrationId: regId,
        callStatus,
        elapsedSeconds,
      });
      toast.success(`Status arena ${q.displayNumber}: ${q.callStatus}${q.isOvertime ? " (OVERTIME)" : ""}`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memperbarui antrean arena.");
    }
  };

  const handleConfirmAsadRules = (compId: string) => {
    try {
      updateCompetitionCategoryConfig(actor, {
        competitionId: compId,
        rulesConfirmedByCommittee: true,
      });
      toast.success("Peraturan resmi ASAD Pasanggiri telah dikonfirmasi Panitia!");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengonfirmasi peraturan.");
    }
  };

  if (activeSubPage === "manajemen_festival") {
    const evt = store.events[0];
    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <CardHeader className="p-0">
            <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="h-4.5 w-4.5 text-emerald-600" />
              Manajemen Event & Tahapan Babak Festival Generus
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Konfigurasi utama pelaksanaan Festival Generus tingkat Daerah, Desa, dan Kelompok
            </CardDescription>
          </CardHeader>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-[10px] font-bold uppercase text-slate-400">Kode & Nama Festival</span>
              <p className="font-bold text-sm text-slate-900 mt-1">{evt.name}</p>
              <Badge className="mt-2 bg-emerald-100 text-emerald-800 border-none text-[10px] font-bold">
                {evt.code} • {evt.status}
              </Badge>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-[10px] font-bold uppercase text-slate-400">Lokasi & Tuan Rumah</span>
              <p className="font-bold text-sm text-slate-900 mt-1">{evt.locationName}</p>
              <span className="text-xs text-slate-500 block mt-1">
                Wilayah: {evt.regionName} (Tuan Rumah: {evt.hostVillageName})
              </span>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
              <span className="text-[10px] font-bold uppercase text-slate-400">Parameter Standar</span>
              <p className="font-bold text-sm text-slate-900 mt-1">
                {evt.totalCategories} Kategori Lomba • {evt.judgesPerCompetition} Juri / Lomba
              </p>
              <span className="text-xs text-slate-500 block mt-1">
                30 Kontingen Kelompok • 4 Desa Induk
              </span>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
              Tahapan Babak Perlombaan (fg_event_stages)
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {store.stages.map((stg) => (
                <div
                  key={stg.id}
                  className="p-4 rounded-xl border border-emerald-200/80 bg-emerald-50/30 flex items-center justify-between"
                >
                  <div>
                    <Badge className="bg-emerald-600 text-white text-[10px] font-bold mb-1">
                      Tahap #{stg.sequenceOrder} • {stg.stageCode}
                    </Badge>
                    <div className="font-bold text-sm text-slate-900">{stg.stageName}</div>
                  </div>
                  <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                </div>
              ))}
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "cabang_perlombaan") {
    const filteredComps =
      selectedCategoryId === "ALL"
        ? scopedCompetitions
        : scopedCompetitions.filter((c) => c.categoryId === selectedCategoryId);

    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Trophy className="h-4.5 w-4.5 text-emerald-600" />
                Master 17 Kategori Lomba Festival Generus (ID Internal Konsisten)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Dilengkapi bobot kriteria dinamis, durasi timer, karya fisik F4, peraturan ASAD, & konfigurasi bonus
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant={selectedCategoryId === "ALL" ? "default" : "outline"}
                onClick={() => setSelectedCategoryId("ALL")}
                className="text-xs rounded-xl font-bold h-8"
              >
                Semua ({scopedCompetitions.length})
              </Button>
              {store.categories.map((cat) => (
                <Button
                  key={cat.id}
                  size="sm"
                  variant={selectedCategoryId === cat.id ? "default" : "outline"}
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className="text-xs rounded-xl font-bold h-8"
                >
                  {cat.name.split(" (")[0]}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
            {filteredComps.map((comp) => {
              const arena = store.arenas.find((a) => a.id === comp.arenaId);
              const criteria = store.criteria.filter((cr) => cr.competitionId === comp.id);
              return (
                <div
                  key={comp.id}
                  className="p-4 rounded-2xl border border-slate-200 hover:border-emerald-300 bg-slate-50/50 transition-all space-y-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <Badge className="bg-slate-900 text-white text-[10px] font-mono">
                        {comp.id}
                      </Badge>
                      <Badge
                        className={
                          comp.competitionType === "INDIVIDUAL"
                            ? "bg-emerald-100 text-emerald-800 border-none text-[10px] font-bold"
                            : "bg-indigo-100 text-indigo-800 border-none text-[10px] font-bold"
                        }
                      >
                        {comp.competitionType === "INDIVIDUAL"
                          ? `Individu • ${comp.educationLevel}`
                          : `Beregu (${comp.minMembersPerTeam}-${comp.maxMembersPerTeam} Org) • ${comp.educationLevel}`}
                      </Badge>
                    </div>
                    <div className="font-bold text-sm text-slate-900">{comp.name}</div>
                    {comp.themeText && (
                      <div className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg">
                        Tema: {comp.themeText}
                      </div>
                    )}
                    {comp.materialText && (
                      <div className="text-[11px] text-slate-600">{comp.materialText}</div>
                    )}
                    {comp.equipmentNotes && (
                      <div className="text-[10px] text-slate-500 italic">{comp.equipmentNotes}</div>
                    )}

                    <div className="pt-1">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block mb-1">
                        Kriteria & Bobot Penilaian:
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {criteria.map((cr) => (
                          <span
                            key={cr.id}
                            className="text-[10px] bg-white border border-slate-200 px-2 py-0.5 rounded font-semibold text-slate-700"
                          >
                            {cr.name} ({cr.weightPercent}%)
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-200/70 space-y-1.5 text-[11px] text-slate-600">
                    <div className="flex items-center justify-between">
                      <span>Arena: {arena?.code || comp.arenaId}</span>
                      {comp.timerDurationMinutes && (
                        <span className="font-bold text-amber-700 flex items-center gap-1">
                          <Clock className="h-3 w-3" /> Maks {comp.timerDurationMinutes} Menit
                        </span>
                      )}
                    </div>
                    {comp.isPhysicalArtwork && (
                      <Badge className="bg-amber-100 text-amber-900 border-none text-[10px] font-bold">
                        <Palette className="h-3 w-3 mr-1 inline" /> Karya Fisik Kertas F4 (Foto + Penilaian Fisik)
                      </Badge>
                    )}
                    {comp.maleBonusConfig && (
                      <div className="text-[10px] bg-indigo-50 text-indigo-800 px-2 py-1 rounded font-semibold">
                        Bonus Peserta Laki-laki:{" "}
                        {comp.maleBonusConfig.approvedByCommittee
                          ? `+${comp.maleBonusConfig.bonusPoints} Poin (Disetujui)`
                          : "Menunggu Persetujuan Panitia (Nilai Belum Ditetapkan)"}
                      </div>
                    )}
                    {comp.isAsadOfficialRules && (
                      <div className="flex items-center justify-between bg-amber-50 px-2 py-1 rounded">
                        <span className="text-[10px] font-semibold text-amber-900">
                          Regulasi ASAD: {comp.rulesConfirmedByCommittee ? "Terkonfirmasi" : "Menunggu Konfirmasi"}
                        </span>
                        {!comp.rulesConfirmedByCommittee && (
                          <Button
                            size="sm"
                            onClick={() => handleConfirmAsadRules(comp.id)}
                            className="h-6 px-2 text-[9px] bg-amber-600 text-white rounded"
                          >
                            Konfirmasi
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "peserta_kontingen") {
    const selectedWizardComp = store.competitions.find((c) => c.id === wizardCompId);
    const selectedTeamComp = store.competitions.find((c) => c.id === teamCompId);
    const maxMembers = selectedTeamComp?.maxMembersPerTeam || 3;
    const minMembers = selectedTeamComp?.minMembersPerTeam || 2;

    return (
      <div className="space-y-6 text-left animate-fade-in">
        {/* Hierarchical Org Selection & Single-Source-of-Truth Generus Registration */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-600" />
                Pendaftaran Peserta Terintegrasi Database Generus (Single Source of Truth)
              </h3>
              <p className="text-xs text-slate-500">
                Seleksi berjenjang: Desa → Kelompok → Cabang Lomba → Cari Nama/NIS Generus. Tidak ada duplikasi biodata Generus.
              </p>
            </div>
            <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
              {generusDirectory.length} Generus Sesuai Filter & Hak Akses
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                1. Pilih Festival
              </label>
              <select
                value={wizardEventId}
                onChange={(e) => setWizardEventId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                {store.events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                2. Pilih Desa
              </label>
              <select
                value={effectiveWizardVillage}
                disabled={actor.villageName !== "Semua"}
                onChange={(e) => {
                  setWizardVillage(e.target.value);
                  setWizardGroup("Semua");
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold disabled:opacity-75"
              >
                {actor.villageName === "Semua" && <option value="Semua">Semua Desa</option>}
                {orgDirectory.map((v) => (
                  <option key={v.villageName} value={v.villageName}>
                    {v.villageName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                3. Pilih Kelompok
              </label>
              <select
                value={effectiveWizardGroup}
                disabled={actor.groupName !== "Semua"}
                onChange={(e) => setWizardGroup(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold disabled:opacity-75"
              >
                {actor.groupName === "Semua" && <option value="Semua">Semua Kelompok</option>}
                {availableWizardGroups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                4. Pilih Cabang Lomba ({selectedWizardComp?.competitionType || "INDIVIDUAL"})
              </label>
              <select
                value={wizardCompId}
                onChange={(e) => setWizardCompId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                {store.competitions
                  .filter((c) => c.eventId === wizardEventId && c.competitionType === "INDIVIDUAL")
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.educationLevel} • Usia {c.minAge}–{c.maxAge} thn)
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Filter Gender & Kelayakan
              </label>
              <div className="flex gap-1.5">
                <select
                  value={wizardGender}
                  onChange={(e) =>
                    setWizardGender(e.target.value as "Semua" | "Laki-laki" | "Perempuan")
                  }
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-2 py-2 text-xs font-semibold"
                >
                  <option value="Semua">L/P</option>
                  <option value="Laki-laki">Putra</option>
                  <option value="Perempuan">Putri</option>
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant={wizardOnlyEligible ? "default" : "outline"}
                  onClick={() => setWizardOnlyEligible(!wizardOnlyEligible)}
                  className="text-[10px] font-bold rounded-xl px-2.5"
                >
                  {wizardOnlyEligible ? "Layak Saja ✓" : "Semua"}
                </Button>
              </div>
            </div>
          </div>

          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={wizardSearch}
              onChange={(e) => setWizardSearch(e.target.value)}
              placeholder="Cari Nama Lengkap atau NIS Generus dari database induk..."
              className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs font-semibold"
            />
          </div>

          <div className="overflow-x-auto max-h-80 border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 z-10">
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                  <th className="py-2 px-3">NIS / ID</th>
                  <th className="py-2 px-3">Nama Generus</th>
                  <th className="py-2 px-3">L/P & Usia</th>
                  <th className="py-2 px-3">Kelompok & Desa</th>
                  <th className="py-2 px-3">Lomba Terdaftar</th>
                  <th className="py-2 px-3">Kelayakan & Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {generusDirectory.slice(0, 60).map((item) => (
                  <tr key={item.generusId} className="hover:bg-slate-50/90">
                    <td className="py-2 px-3 font-mono text-slate-600">{item.nisInternal}</td>
                    <td className="py-2 px-3 font-bold text-slate-900">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{item.fullName}</span>
                        {(!item.hasBirthDate || !item.hasBirthPlace) && (
                          <Badge className="bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-extrabold">
                            BIODATA BELUM LENGKAP
                          </Badge>
                        )}
                      </div>
                      <span className="block text-[10px] font-normal text-slate-500">
                        {item.educationLevel} • Wali: {item.parentName}
                      </span>
                      {!item.hasBirthDate && (
                        <span className="block text-[10px] font-medium text-amber-800 mt-0.5">
                          {canUseSuperadminOverride
                            ? "Tanggal lahir belum tersedia. Pendaftaran tetap dapat dilakukan menggunakan akses khusus Superadmin."
                            : "Tanggal lahir belum tersedia."}
                        </span>
                      )}
                      {!item.hasBirthPlace && (
                        <span className="block text-[10px] font-normal text-slate-500">
                          Tempat lahir belum tersedia. Data dapat dilengkapi kemudian.
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-slate-600">
                      {item.gender === "Laki-laki" ? "L" : "P"} •{" "}
                      {item.age !== null ? `${item.age} thn` : "Usia belum terverifikasi"}
                    </td>
                    <td className="py-2 px-3 text-slate-700">
                      {item.groupName} ({item.villageName})
                    </td>
                    <td className="py-2 px-3">
                      {item.existingRegistrations.length === 0 ? (
                        <span className="text-[10px] text-slate-400">Belum ada lomba</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {item.existingRegistrations.map((er) => (
                            <Badge
                              key={er.registrationId}
                              className="bg-indigo-50 text-indigo-800 border-none text-[9px]"
                            >
                              {er.competitionName} ({er.displayNumber})
                            </Badge>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Button
                          size="sm"
                          disabled={!item.canRegisterWithCurrentRole}
                          onClick={() => handleWizardRegisterGenerus(item.generusId, wizardCompId)}
                          className="h-7 px-2.5 text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-500 text-white rounded-lg"
                        >
                          {item.alreadyRegisteredInSelected
                            ? "Sudah Terdaftar"
                            : canUseSuperadminOverride && !item.eligibleForSelectedCompetition
                              ? "Daftarkan (Override)"
                              : "Daftarkan"}
                        </Button>
                        <span className="text-[10px] text-slate-500">{item.eligibilityReason}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Quick Manual Enroll + Competition Assignment */}
          <Card className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
            <CardHeader className="p-0">
              <CardTitle className="text-xs font-bold text-slate-900 flex items-center gap-2">
                <Plus className="h-4 w-4 text-emerald-600" />
                Tarik Snapshot Generus & Override Jenjang Pendidikan (Opsional)
              </CardTitle>
            </CardHeader>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={selectedGenerusId}
                onChange={(e) => setSelectedGenerusId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
              >
                <option value="">-- Pilih Data Generus --</option>
                {generusDirectory.map((g) => (
                  <option key={g.generusId} value={g.generusId}>
                    {g.fullName} ({g.age} Thn) — {g.groupName}
                  </option>
                ))}
              </select>
              <select
                value={selectedEduLevel}
                onChange={(e) => setSelectedEduLevel(e.target.value as EducationLevel)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
              >
                {ALL_EDUCATION_LEVELS.map((lv) => (
                  <option key={lv} value={lv}>
                    Jenjang Pendidikan: {lv}
                  </option>
                ))}
              </select>
              <Button
                onClick={handleEnrollGenerus}
                className="sm:col-span-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
              >
                Simpan Snapshot Peserta Terdaftar
              </Button>
            </div>
            <div className="pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={selectedRegPartId}
                onChange={(e) => setSelectedRegPartId(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold"
              >
                <option value="">-- Peserta Terdaftar --</option>
                {scopedParticipants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.snapshotFullName} ({p.snapshotEducationLevel})
                  </option>
                ))}
              </select>
              <select
                value={selectedRegCompId}
                onChange={(e) => setSelectedRegCompId(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold"
              >
                {store.competitions
                  .filter((c) => c.competitionType === "INDIVIDUAL")
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.educationLevel})
                    </option>
                  ))}
              </select>
              <Button
                onClick={handleRegisterCompetition}
                className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl"
              >
                Tambah Kategori
              </Button>
            </div>
          </Card>

          {/* Pendaftaran Tim Beregu Dinamis (Mempertahankan aturan Cerdas Cermat min..max anggota) */}
          <Card className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
            <CardHeader className="p-0">
              <CardTitle className="text-xs font-bold text-slate-900 flex items-center gap-2">
                <Trophy className="h-4 w-4 text-amber-600" />
                Pendaftaran Tim Beregu & Cerdas Cermat ({minMembers}–{maxMembers} Anggota)
              </CardTitle>
            </CardHeader>
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={teamCompId}
                  onChange={(e) => setTeamCompId(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold"
                >
                  {store.competitions
                    .filter((c) => c.competitionType !== "INDIVIDUAL")
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.minMembersPerTeam}–{c.maxMembersPerTeam} org)
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  placeholder="Nama Regu (mis. Regu Al-Hikmah)"
                  value={teamNameInput}
                  onChange={(e) => setTeamNameInput(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {Array.from({ length: maxMembers }).map((_, idx) => (
                  <select
                    key={idx}
                    value={teamMemberGenerusIds[idx] || ""}
                    onChange={(e) => {
                      const next = teamMemberGenerusIds.slice();
                      next[idx] = e.target.value;
                      setTeamMemberGenerusIds(next);
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-semibold"
                  >
                    <option value="">
                      Anggota {idx + 1} {idx < minMembers ? "(Wajib)" : "(Opsional)"}
                    </option>
                    {allGenerusDirectoryUnfiltered.map((g) => (
                      <option key={g.generusId} value={g.generusId}>
                        {g.fullName} ({g.age !== null ? `${g.age} thn` : "Tgl Lahir Kosong"} • {g.groupName.replace("Kelompok ", "")})
                      </option>
                    ))}
                  </select>
                ))}
              </div>
              {canUseSuperadminOverride && (
                <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowCrossGroupTeam}
                    onChange={(e) => setAllowCrossGroupTeam(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Izinkan Anggota Regu Lintas Kelompok (Khusus Superadmin)
                </label>
              )}
              <Button
                onClick={handleRegisterTeam}
                className="w-full bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold rounded-xl"
              >
                Daftarkan Tim Beregu ({minMembers}–{maxMembers} Anggota)
              </Button>
            </div>
          </Card>
        </div>

        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              Daftar Entri Pendaftaran Aktif ({scopedRegistrations.length} Entri • {scopedParticipants.length} Peserta • {scopedContingents.length} Kontingen)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                  <th className="py-2 px-3">No. Reg / Tampil</th>
                  <th className="py-2 px-3">Nama Peserta / Regu</th>
                  <th className="py-2 px-3">Cabang Lomba</th>
                  <th className="py-2 px-3">Kelompok & Desa</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedRegistrations.map((reg) => {
                  const comp = store.competitions.find((c) => c.id === reg.competitionId);
                  const part = reg.participantId
                    ? store.participants.find((p) => p.id === reg.participantId)
                    : null;
                  const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : null;
                  return (
                    <tr key={reg.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-mono font-bold text-indigo-700">
                        {reg.displayNumber || reg.registrationCode}
                      </td>
                      <td className="py-2 px-3 font-bold text-slate-900">
                        {part?.snapshotFullName || team?.teamName || reg.registrationCode}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{comp?.name || reg.competitionId}</td>
                      <td className="py-2 px-3 font-semibold text-emerald-700">
                        {reg.groupName} ({reg.villageName})
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex flex-col gap-1">
                          <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px] font-bold w-fit">
                            {reg.status}
                          </Badge>
                          {reg.eligibilityVerificationStatus &&
                            reg.eligibilityVerificationStatus !== "ELIGIBLE" && (
                              <Badge className="bg-amber-100 text-amber-900 border-none text-[9px] font-bold w-fit">
                                {reg.eligibilityVerificationStatus}
                              </Badge>
                            )}
                          {part &&
                            part.biodataCompletenessStatus &&
                            part.biodataCompletenessStatus !== "LENGKAP" && (
                              <Badge className="bg-slate-100 text-slate-700 border-none text-[9px] w-fit">
                                {part.biodataCompletenessStatus}
                              </Badge>
                            )}
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex flex-wrap gap-1">
                          {part && (part.snapshotBirthDate === null || !part.snapshotBirthPlace) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEditingBiodataPartId(part.id);
                                setEditBirthDateInput(part.snapshotBirthDate || "");
                                setEditBirthPlaceInput(part.snapshotBirthPlace || "");
                              }}
                              className="h-6 px-2 text-[10px] font-bold text-indigo-700 border-indigo-200 hover:bg-indigo-50 rounded"
                            >
                              Lengkapi Biodata
                            </Button>
                          )}
                          {reg.status !== "WITHDRAWN" && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleRemoveRegistration(reg.id)}
                              className="h-6 px-2 text-[10px] font-bold text-rose-700 border-rose-200 hover:bg-rose-50 rounded"
                            >
                              <Trash2 className="h-3 w-3 mr-1" /> Tarik
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {editingBiodataPartId && (
            <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 flex flex-col sm:flex-row gap-2 items-end">
              <div className="flex-1 w-full">
                <label className="text-[10px] font-bold uppercase text-indigo-900 block mb-1">
                  Tanggal Lahir (YYYY-MM-DD)
                </label>
                <input
                  type="date"
                  value={editBirthDateInput}
                  onChange={(e) => setEditBirthDateInput(e.target.value)}
                  className="w-full rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold"
                />
              </div>
              <div className="flex-1 w-full">
                <label className="text-[10px] font-bold uppercase text-indigo-900 block mb-1">
                  Tempat Lahir (Opsional)
                </label>
                <input
                  type="text"
                  value={editBirthPlaceInput}
                  onChange={(e) => setEditBirthPlaceInput(e.target.value)}
                  placeholder="Contoh: Magetan"
                  className="w-full rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold"
                />
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => handleSaveBiodataCompletion(editingBiodataPartId)}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg"
                >
                  Simpan & Verifikasi
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingBiodataPartId(null)}
                  className="text-xs rounded-lg bg-white"
                >
                  Batal
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    );
  }

  if (activeSubPage === "verifikasi_peserta") {
    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileCheck className="h-4 w-4 text-emerald-600" />
                Siklus Status Pendaftaran: DRAFT → SUBMITTED → VERIFIED → REJECTED → WITHDRAWN
              </h3>
              <p className="text-xs text-slate-500">
                Nomor peserta dihasilkan otomatis dan setiap entri divalidasi di tingkat server/database
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                  <th className="py-2.5 px-3">No. Peserta</th>
                  <th className="py-2.5 px-3">Kategori Lomba</th>
                  <th className="py-2.5 px-3">Peserta / Tim (XOR)</th>
                  <th className="py-2.5 px-3">Kelompok & Desa</th>
                  <th className="py-2.5 px-3">Status Saat Ini</th>
                  <th className="py-2.5 px-3">Aksi Verifikasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedRegistrations.map((reg) => {
                  const comp = store.competitions.find((c) => c.id === reg.competitionId);
                  const part = reg.participantId
                    ? store.participants.find((p) => p.id === reg.participantId)
                    : null;
                  const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : null;
                  return (
                    <tr key={reg.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 font-mono font-black text-indigo-700">
                        {reg.displayNumber || reg.registrationCode}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900">{comp?.name}</td>
                      <td className="py-2.5 px-3">
                        {part ? (
                          <span className="font-semibold text-emerald-700">
                            Individu: {part.snapshotFullName} ({part.snapshotEducationLevel})
                          </span>
                        ) : (
                          <span className="font-semibold text-indigo-700">
                             Beregu: {team?.teamName} ({team?.memberCount} Anggota)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">
                        {reg.groupName} • {reg.villageName}
                      </td>
                      <td className="py-2.5 px-3">
                        <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px] font-bold">
                          {reg.status}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 flex flex-wrap gap-1">
                        {(["VERIFIED", "REJECTED", "WITHDRAWN"] as RegistrationStatus[]).map((st) => (
                          <Button
                            key={st}
                            size="sm"
                            variant="outline"
                            onClick={() => handleStatusChange(reg.id, st)}
                            className="h-6 px-2 text-[9px] font-bold rounded"
                          >
                            {st}
                          </Button>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    );
  }

  // Default: jadwal_arena
  return (
    <div className="space-y-6 text-left animate-fade-in">
      {/* QR Code Check-in & Anti-Duplicate Guard (Part 3 Section 9 #9) */}
      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Meja Registrasi & QR Code Check-in Peserta (Anti-Check-in Ganda)
            </h3>
            <p className="text-xs text-slate-500">
              Setiap QR Code / Kode Registrasi hanya dapat digunakan untuk 1 kali check-in; percobaan kedua otomatis ditolak
            </p>
          </div>
          <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
            {(store.checkins || []).length} Peserta Sudah Check-in QR
          </Badge>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
          <select
            value={qrInputToken}
            onChange={(e) => setQrInputToken(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            {store.registrations.map((r) => (
              <option key={r.id} value={r.registrationCode}>
                {r.registrationCode} ({r.displayNumber} • {r.groupName}) — Status: {r.checkinStatus}
              </option>
            ))}
            {store.teams.map((t) => (
              <option key={t.id} value={(t as { qrCheckinToken?: string }).qrCheckinToken || `QR-TEAM-${t.teamCode}`}>
                [QR TIM] {t.teamCode} • {t.teamName} ({t.groupName})
              </option>
            ))}
          </select>
          <input
            type="text"
            value={qrInputToken}
            onChange={(e) => setQrInputToken(e.target.value)}
            placeholder="Scan / ketik Kode QR Peserta atau Tim..."
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono font-bold"
          />
          <select
            value={qrCheckinStatus}
            onChange={(e) => setQrCheckinStatus(e.target.value as "PRESENT" | "LATE" | "ABSENT")}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            <option value="PRESENT">Status: HADIR (PRESENT)</option>
            <option value="LATE">Status: TERLAMBAT (LATE)</option>
            <option value="ABSENT">Status: TIDAK HADIR (ABSENT)</option>
          </select>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => setCameraScanActive(!cameraScanActive)}
              className="text-xs font-bold rounded-xl"
            >
              {cameraScanActive ? "Tutup Kamera" : "Kamera HP"}
            </Button>
            <Button
              onClick={handleQrCheckinSubmit}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex-1"
            >
              Verifikasi QR
            </Button>
          </div>
        </div>

        {cameraScanActive && (
          <div className="p-4 rounded-xl bg-slate-900 text-white space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-400">
                Mode Pemindaian Kamera Smartphone Aktif (Non-Auth Safe QR Token)
              </span>
              <Badge className="bg-slate-800 text-slate-300 text-[10px]">
                Anti-Data Sensitif (Tanpa Tanggal Lahir / No WA Wali)
              </Badge>
            </div>
            <p className="text-[11px] text-slate-300">
              Arahkan kamera smartphone ke kartu QR Peserta/Tim atau klik salah satu kartu QR di bawah untuk simulasi scan instan:
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {store.registrations.slice(0, 5).map((r) => {
                const safeQr = generateSafeEntryQrPayload(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setQrInputToken(safeQr.qrToken);
                      toast.info(`QR Token '${safeQr.qrToken}' berhasil dipindai ke kolom verifikasi.`);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-left text-[10px] font-mono"
                  >
                    <div className="font-bold text-emerald-300">{safeQr.qrToken}</div>
                    <div className="text-slate-400">
                      {safeQr.displayNumber} • {safeQr.entryType}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Riwayat Check-in QR (Section 4) */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-bold text-slate-700">
            Riwayat Check-in Peserta & Tim ({(store.checkins || []).length} log tercatat):
          </p>
          <div className="overflow-x-auto max-h-44">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-400 uppercase text-[10px]">
                  <th className="py-1.5 px-2">Waktu Check-in</th>
                  <th className="py-1.5 px-2">Token QR</th>
                  <th className="py-1.5 px-2">No. Tampil & Kelompok</th>
                  <th className="py-1.5 px-2">Arena</th>
                  <th className="py-1.5 px-2">Status Kehadiran</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(store.checkins || []).map((chk) => {
                  const reg = store.registrations.find((r) => r.id === chk.registrationId);
                  return (
                    <tr key={chk.id}>
                      <td className="py-1.5 px-2 font-mono text-slate-500">
                        {chk.checkedInAt.slice(0, 19).replace("T", " ")}
                      </td>
                      <td className="py-1.5 px-2 font-mono font-bold text-slate-800">
                        {chk.qrTokenUsed}
                      </td>
                      <td className="py-1.5 px-2 font-semibold text-slate-700">
                        {reg?.displayNumber || chk.registrationId} ({reg?.groupName || "-"})
                      </td>
                      <td className="py-1.5 px-2 text-slate-600">{chk.arenaId}</td>
                      <td className="py-1.5 px-2">
                        <Badge
                          className={`text-[9px] font-bold ${
                            chk.checkinStatus === "PRESENT"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : chk.checkinStatus === "LATE"
                                ? "bg-amber-50 text-amber-800 border border-amber-200"
                                : "bg-rose-50 text-rose-700 border border-rose-200"
                          }`}
                        >
                          {chk.checkinStatus === "PRESENT"
                            ? "HADIR"
                            : chk.checkinStatus === "LATE"
                              ? "TERLAMBAT"
                              : "TIDAK HADIR"}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <MapPin className="h-4 w-4 text-emerald-600" />
              Jadwal, Urutan Tampil Resmi & Antrean Arena (Terintegrasi Hasil Pengundian)
            </h3>
            <p className="text-xs text-slate-500">
              Menggunakan urutan resmi hasil pengundian PUBLISHED. Mendukung WAITING → READY → PERFORMING → COMPLETED / ABSENT / DISQUALIFIED.
            </p>
          </div>
          <Badge className="bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
            {scheduleConflicts.length} Peringatan Bentrok Jadwal
          </Badge>
        </div>

        {/* Official Competition & Round Filter + Current / Next Performer Highlight */}
        {(() => {
          const officialQueue = getOfficialCompetitionQueue(actor, {
            competitionId: queueCompId === "ALL" ? undefined : queueCompId,
            roundLabel: queueRound,
          });
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <select
                  value={queueCompId}
                  onChange={(e) => setQueueCompId(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="ALL">Semua Cabang Lomba</option>
                  {store.competitions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={queueRound}
                  onChange={(e) => setQueueRound(e.target.value as CompetitionRound)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="PRELIMINARY">Babak Preliminary (Penyisihan)</option>
                  <option value="SEMIFINAL">Babak Semifinal</option>
                  <option value="FINAL">Babak Final</option>
                </select>
                <div className="flex items-center justify-end">
                  <Badge
                    className={
                      officialQueue.publishedDrawSession
                        ? "bg-emerald-600 text-white text-[10px] font-bold"
                        : "bg-slate-200 text-slate-700 text-[10px] font-bold"
                    }
                  >
                    {officialQueue.publishedDrawSession
                      ? `Urut Resmi PUBLISHED (${officialQueue.publishedDrawSession.totalParticipants} entri)`
                      : "Urutan Default / Belum Publikasi Undian"}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-[10px] font-bold uppercase text-emerald-700 block">
                    Sedang Tampil / Siap di Panggung
                  </span>
                  <div className="text-sm font-black text-slate-900 mt-0.5">
                    {officialQueue.currentPerformer
                      ? `#${officialQueue.currentPerformer.queueNumber} • ${officialQueue.currentPerformer.displayNumber} — ${officialQueue.currentPerformer.entryName}`
                      : "Belum ada peserta sedang tampil"}
                  </div>
                  {officialQueue.currentPerformer && (
                    <div className="text-[11px] text-emerald-800">
                      {officialQueue.currentPerformer.groupName} ({officialQueue.currentPerformer.villageName}) • Status: {officialQueue.currentPerformer.callStatus}
                    </div>
                  )}
                </div>
                <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200">
                  <span className="text-[10px] font-bold uppercase text-indigo-700 block">
                    Persiapan Berikutnya (NEXT UP)
                  </span>
                  <div className="text-sm font-black text-slate-900 mt-0.5">
                    {officialQueue.nextUpPerformer
                      ? `#${officialQueue.nextUpPerformer.queueNumber} • ${officialQueue.nextUpPerformer.displayNumber} — ${officialQueue.nextUpPerformer.entryName}`
                      : "Antrean tunggu kosong"}
                  </div>
                  {officialQueue.nextUpPerformer && (
                    <div className="text-[11px] text-indigo-800">
                      {officialQueue.nextUpPerformer.groupName} ({officialQueue.nextUpPerformer.villageName})
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {officialQueue.queues.map((q) => (
                  <div key={q.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between">
                      <Badge className="bg-slate-900 text-white text-[10px] font-mono">
                        Urut #{q.queueNumber} • {q.displayNumber}
                      </Badge>
                      <div className="flex items-center gap-1.5">
                        {q.drawSessionId && (
                          <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-bold">
                            Draw Resmi
                          </Badge>
                        )}
                        {q.isOvertime && (
                          <Badge className="bg-rose-600 text-white text-[10px] font-bold">
                            OVERTIME
                          </Badge>
                        )}
                        <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px] font-bold">
                          {q.callStatus}
                        </Badge>
                      </div>
                    </div>
                    <div className="font-bold text-sm text-slate-900">{q.entryName}</div>
                    <div className="text-xs text-slate-600">
                      {q.groupName} ({q.villageName}) • Durasi: {Math.round(q.timerDurationSeconds / 60)} Menit ({q.elapsedSeconds} dtk)
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <Button
                        size="sm"
                        onClick={() => handleQueueCall(q.registrationId, "READY")}
                        className="h-7 px-2.5 text-[10px] font-bold bg-sky-600 text-white rounded-lg"
                      >
                        Siapkan (READY)
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleQueueCall(q.registrationId, "PERFORMING", 120)}
                        className="h-7 px-2.5 text-[10px] font-bold bg-emerald-600 text-white rounded-lg"
                      >
                        Mulai Tampil
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => handleQueueCall(q.registrationId, "COMPLETED")}
                        className="h-7 px-2.5 text-[10px] font-bold bg-slate-800 text-white rounded-lg"
                      >
                        Selesai
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleQueueCall(q.registrationId, "ABSENT")}
                        className="h-7 px-2 text-[10px] font-bold text-amber-800 border-amber-300 rounded-lg"
                      >
                        Absen
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleQueueCall(q.registrationId, "DISQUALIFIED")}
                        className="h-7 px-2 text-[10px] font-bold text-rose-700 border-rose-300 rounded-lg"
                      >
                        Diskualifikasi
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {scheduleConflicts.length > 0 && (
          <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1.5">
            <div className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              Detektor Bentrok Jadwal Arena / Juri / Peserta ({scheduleConflicts.length} Terdeteksi)
            </div>
            {scheduleConflicts.slice(0, 3).map((cf, i) => (
              <div key={i} className="text-[11px] text-amber-800">
                • [{cf.conflictType}] {cf.description}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
